/**
 * Agent Lives API: per-agent life records, the hidden one-shot life run with
 * journal_note, the autonomous allowlist, and the `/api/state` boundary. The
 * real platform runs on a spare port with temp data; the model is a fake
 * OpenAI-compatible server on 127.0.0.1.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const readBody = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => resolve(raw));
});

test('Agent Lives API: records, manual life run with journal_note, allowlist and /api/state boundary', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-lives-api-'));
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'workspaces');
  const host1 = path.join(dir, 'host-one');
  const host2 = path.join(dir, 'host-two');
  const host3 = path.join(dir, 'host-three');
  for (const folder of [host1, host2, host3]) fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(wsRoot, { recursive: true });
  const authFile = path.join(dir, 'auth.json');
  const token = 'lives-api-test-token';
  fs.writeFileSync(authFile, JSON.stringify({ ui: token, vm: 'lives-api-vm-token' }));

  const requests = [];
  const model = http.createServer(async (req, res) => {
    const raw = await readBody(req);
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fake-life-model' }] }));
      return;
    }
    const json = JSON.parse(raw || '{}');
    requests.push(json);
    const reply = (message) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 11, completion_tokens: 7 } }));
    };
    const msgs = Array.isArray(json.messages) ? json.messages : [];
    const tools = Array.isArray(json.tools) ? json.tools : [];
    if (!tools.length) {
      // The verdict self-check (completeText) asks without tools.
      reply({ role: 'assistant', content: 'VERDICT: done - ok' });
      return;
    }
    const goal = String(msgs.find((m) => m.role === 'user')?.content || '');
    const toolMsgs = msgs.filter((m) => m.role === 'tool');
    if (!toolMsgs.length) {
      if (/write a test file/i.test(goal)) {
        reply({
          role: 'assistant',
          content: '',
          tool_calls: [{
            id: 'call_write_1',
            type: 'function',
            function: { name: 'write_file', arguments: JSON.stringify({ path: '/workspace/hello.txt', content: 'hello from life' }) },
          }],
        });
        return;
      }
      reply({
        role: 'assistant',
        content: '',
        tool_calls: [{
          id: 'call_note_1',
          type: 'function',
          function: {
            name: 'journal_note',
            arguments: JSON.stringify({ note: 'Tested the day.', remember: 'I like tests.' }),
          },
        }],
      });
      return;
    }
    const last = JSON.parse(String(toolMsgs.at(-1).content || '{}'));
    const done = last.ok === false ? `Tool said: ${last.error}` : 'I wrote my note.';
    reply({ role: 'assistant', content: `${done}\nVERDICT: done - ok` });
  });
  const modelPort = await listen(model);
  const modelBase = `http://127.0.0.1:${modelPort}/v1`;

  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));

  const env = {
    ...process.env,
    PLATFORM_DATA: dataDir,
    PLATFORM_WORKSPACES_ROOT: wsRoot,
    PLATFORM_PORT: String(port),
    PLATFORM_NO_VM: '1',
    PLATFORM_AUTOSTART_DOCKER: '0',
    PLATFORM_DISABLE_SCHEDULER: '1',
    PLATFORM_DISABLE_TELEGRAM: '1',
    VM_API_URL: 'http://127.0.0.1:1',
    VM_CONTAINER: 'autohydra-lives-test-absent',
    AUTOHYDRA_AUTH_FILE: authFile,
    FREELLMAPI_DB: path.join(dir, 'no-freellmapi.db'),
  };
  delete env.AUTOHYDRA_SECRETS_STDIN;
  delete env.COMPATIBLE_API_KEY;

  let child = null;
  let logs = '';
  const stop = async () => {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  };
  child = spawn(process.execPath, [path.join(here, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  t.after(async () => {
    await stop();
    model.closeAllConnections();
    model.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const base = `http://127.0.0.1:${port}`;
  const call = async (method, pathname, payload) => {
    const res = await fetch(base + pathname, {
      method,
      headers: { 'x-autohydra-token': token, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, json };
  };
  const waitFor = async (fn, timeoutMs = 20000, label = 'condition') => {
    const startAt = Date.now();
    for (;;) {
      const got = await fn();
      if (got) return got;
      if (Date.now() - startAt > timeoutMs) throw new Error(`Timed out waiting for ${label}\n${logs.slice(-1500)}`);
      await sleep(40);
    }
  };

  await waitFor(async () => {
    try { return (await call('GET', '/api/state')).status === 200; } catch { return false; }
  }, 20000, 'platform boot');

  const state = (await call('GET', '/api/state')).json;
  assert.equal(state.vm.url, 'http://127.0.0.1:1', 'state carries the VM API URL for the dashboard');
  const office = state.offices[0];
  assert.ok(office, 'an office exists');

  const makeWorkspace = async (name, hostPath) => {
    const made = await call('POST', '/api/workspaces', { name, officeId: office.id, hostPath });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.workspace.id;
  };
  const ws1 = await makeWorkspace('Life One', host1);
  const ws2 = await makeWorkspace('Life Two', host2);
  const ws3 = await makeWorkspace('Life Three', host3);

  const makeAgent = async (fields) => {
    const made = await call('POST', '/api/agents', {
      name: 'Agent',
      provider: 'compatible',
      model: 'fake-life-model',
      baseUrl: modelBase,
      instructions: 'You are a careful helper.',
      ...fields,
    });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.agent;
  };

  const ada = await makeAgent({ name: 'Ada', scope: 'workspace', workspaceId: ws1 });

  /* ------------------------------ default record ---------------------------- */
  const initial = await call('GET', `/api/agents/${ada.id}/life`);
  assert.equal(initial.status, 200, JSON.stringify(initial.json));
  assert.equal(initial.json.exists, false, 'no life file yet');
  assert.equal(initial.json.life.enabled, false, 'Agent Lives is opt-in');
  assert.equal(initial.json.life.mode, 'draft');
  assert.equal(initial.json.running, false);

  /* --------------------------------- PUT ----------------------------------- */
  const saved = await call('PUT', `/api/agents/${ada.id}/life`, {
    enabled: true,
    paused: false,
    mode: 'draft',
    bio: 'A careful tester.',
    goals: [{ title: 'Check the journal', cadenceMinutes: 180, enabled: true }],
    memories: [],
    allowedTools: [],
    quietHours: { start: '', end: '' },
    budgets: { dailyRuns: 3, dailyTokens: 20000, dailyOutbound: 5 },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.life.enabled, true);
  assert.equal(saved.json.life.mode, 'draft');
  assert.equal(saved.json.life.goals.length, 1);
  const goalId = saved.json.life.goals[0].id;
  assert.match(goalId, /^goal_/, 'the server assigns the goal id');
  assert.equal(saved.json.life.goals[0].title, 'Check the journal');

  const badPut = await call('PUT', `/api/agents/${ada.id}/life`, { goals: [{ title: 'Bad', cadenceMinutes: 5 }] });
  assert.equal(badPut.status, 400, JSON.stringify(badPut.json));
  assert.match(String(badPut.json.error), /cadenceMinutes/, 'the error names the field');
  const afterBad = await call('GET', `/api/agents/${ada.id}/life`);
  assert.equal(afterBad.json.life.goals.length, 1, 'a rejected PUT changes nothing');
  assert.equal(afterBad.json.life.goals[0].id, goalId);

  const list = await call('GET', '/api/lives');
  assert.equal(list.status, 200, JSON.stringify(list.json));
  assert.equal(list.json.lives.length, 1);
  assert.equal(list.json.lives[0].agentId, ada.id);
  assert.equal(list.json.lives[0].running, false);
  assert.ok(list.json.lives[0].goals.some((goal) => goal.id === goalId));

  /* --------------------------- /api/state boundary -------------------------- */
  const freshState = (await call('GET', '/api/state')).json;
  assert.equal('lives' in freshState, false, '/api/state has no lives field');
  assert.equal(JSON.stringify(freshState).includes('Check the journal'), false, 'life goals do not leak into /api/state');
  const stateAgent = freshState.agents.find((row) => row.id === ada.id);
  assert.ok(stateAgent);
  assert.equal('life' in stateAgent, false, 'the agent record carries no life field');

  /* ------------------------------ manual run -------------------------------- */
  const started = await call('POST', `/api/agents/${ada.id}/life/run`, {});
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const runId = started.json.run.id;
  assert.equal(started.json.run.trigger, 'life');
  assert.equal(started.json.run.life.manual, true);
  assert.equal(started.json.run.life.goalId, goalId);

  const run = await waitFor(async () => {
    const got = (await call('GET', `/api/runs/${runId}`)).json.run;
    return got && ['completed', 'failed', 'cancelled', 'capped'].includes(got.status) ? got : null;
  }, 20000, 'manual life run to finish');
  assert.equal(run.status, 'completed', `${run.error || ''}\n${logs.slice(-1200)}`);

  const steps = Array.isArray(run.steps) ? run.steps : [];
  const noteStep = steps.find((step) => step && step.tool === 'journal_note');
  assert.ok(noteStep, 'the life run called journal_note');
  assert.notEqual(noteStep.result?.ok, false, JSON.stringify(noteStep.result || {}));
  assert.ok(requests.length >= 2, 'the fake model was called');
  const lifePromptSeen = requests.some((body) => {
    const system = String((body.messages || []).find((m) => m.role === 'system')?.content || '');
    const names = (body.tools || []).map((tool) => tool.function?.name);
    return /Your own life \(Agent Lives\)/.test(system)
      && /Check the journal/.test(system)
      && /A careful tester\./.test(system)
      && names.includes('journal_note');
  });
  assert.ok(lifePromptSeen, 'the model saw the life block, the goal and the journal_note tool');

  const afterRun = await call('GET', `/api/agents/${ada.id}/life`);
  const life = afterRun.json.life;
  assert.ok(life.journal.some((entry) => entry.text === 'Tested the day.'), 'journal_note wrote the journal line');
  assert.ok(life.journal.some((entry) => entry.text.startsWith('Finished “Check the journal”')), 'the finish line is in the journal');
  assert.ok(life.memories.some((memory) => memory.text === 'I like tests.'), 'the remembered fact is stored');
  assert.equal(life.usage.runs, 1);
  assert.ok(life.usage.tokens > 0, 'usage counts the real run tokens');
  assert.equal(life.backoff.failures, 0);
  assert.ok(life.goals[0].lastRunAt, 'the goal records when it ran');
  assert.equal(life.goals[0].lastRunId, runId);
  assert.ok(life.goals[0].nextRunAt, 'the goal schedules its next run');

  // The life run is the agent's own time: it must not touch the work record.
  const workAfterManual = (await call('GET', '/api/state')).json.agents.find((row) => row.id === ada.id);
  assert.equal(workAfterManual.stats.runs, 0, 'a life run adds no lifetime work stats');
  assert.equal(workAfterManual.stats.completed, 0);
  assert.equal(workAfterManual.stats.tokens, 0);
  assert.deepEqual(workAfterManual.session?.entries || [], [], 'a life run adds no work session entry');
  assert.equal(workAfterManual.session?.runs || 0, 0);
  assert.equal(workAfterManual.learning?.xp || 0, 0, 'a life run pays no work XP');
  assert.equal(workAfterManual.spendTokensToday, 0, 'a life run spends the life budget, not the work daily token cap');

  const tasks = (await call('GET', '/api/tasks')).json.tasks || [];
  assert.equal(tasks.some((task) => String(task.name || '').startsWith('Life:')), false, 'the hidden life task is gone');
  const stateTasks = (await call('GET', '/api/state')).json.tasks || [];
  assert.equal(stateTasks.some((task) => String(task.name || '').startsWith('Life:')), false, 'the hidden life task never shows in state');

  /* -------------------------- unknown things & delete ------------------------ */
  assert.equal((await call('GET', '/api/agents/agent_missing/life')).status, 404);
  assert.equal((await call('POST', '/api/agents/agent_missing/life/run', {})).status, 404);
  assert.equal((await call('POST', `/api/agents/${ada.id}/life/run`, { goalId: 'goal_missing' })).status, 400);

  const cleared = await call('DELETE', `/api/agents/${ada.id}/life`);
  assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
  const gone = await call('GET', `/api/agents/${ada.id}/life`);
  assert.equal(gone.json.exists, false);
  const stillThere = (await call('GET', '/api/state')).json.agents.some((row) => row.id === ada.id);
  assert.equal(stillThere, true, 'clearing life never deletes the agent');

  /* ------------------------ autonomous allowlist ---------------------------- */
  const makeLife = async (agentId, payload) => {
    const res = await call('PUT', `/api/agents/${agentId}/life`, {
      enabled: true,
      mode: 'autonomous',
      bio: '',
      quietHours: { start: '', end: '' },
      ...payload,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    return res.json.life;
  };

  const grace = await makeAgent({
    name: 'Grace',
    scope: 'workspace',
    workspaceId: ws2,
    permissions: { write_workspace: 'ask' },
  });
  await makeLife(grace.id, {
    goals: [{ title: 'Write a test file', cadenceMinutes: 120 }],
    allowedTools: ['journal_note', 'write_file'],
    budgets: { dailyRuns: 2, dailyTokens: 20000, dailyOutbound: 5 },
  });
  const allowedStart = await call('POST', `/api/agents/${grace.id}/life/run`, {});
  assert.equal(allowedStart.status, 200, JSON.stringify(allowedStart.json));
  const allowedRun = await waitFor(async () => {
    const got = (await call('GET', `/api/runs/${allowedStart.json.run.id}`)).json.run;
    return got && ['completed', 'failed', 'cancelled', 'capped'].includes(got.status) ? got : null;
  }, 20000, 'allowlisted life run to finish');
  assert.equal(allowedRun.status, 'completed', `${allowedRun.error || ''}\n${logs.slice(-1200)}`);
  assert.equal(fs.existsSync(path.join(host2, 'hello.txt')), true, 'the allowlisted write_file ran without a prompt');
  assert.equal(fs.readFileSync(path.join(host2, 'hello.txt'), 'utf8'), 'hello from life');
  const graceLife = (await call('GET', `/api/agents/${grace.id}/life`)).json.life;
  assert.equal(graceLife.usage.outbound, 1, 'an allowlisted Ask-me call spends one outbound unit');

  const hedy = await makeAgent({
    name: 'Hedy',
    scope: 'workspace',
    workspaceId: ws3,
    permissions: { write_workspace: 'ask' },
  });
  await makeLife(hedy.id, {
    goals: [{ title: 'Write a test file', cadenceMinutes: 120 }],
    allowedTools: ['journal_note'],
    budgets: { dailyRuns: 2, dailyTokens: 20000, dailyOutbound: 5 },
  });
  const blockedStart = await call('POST', `/api/agents/${hedy.id}/life/run`, {});
  assert.equal(blockedStart.status, 200, JSON.stringify(blockedStart.json));
  const waiting = await waitFor(async () => {
    const got = (await call('GET', `/api/runs/${blockedStart.json.run.id}`)).json.run;
    return got && got.status === 'waiting_approval' ? got : null;
  }, 15000, 'the non-allowlisted write to ask for approval');
  assert.ok(waiting.pendingApproval, 'the approval prompt is waiting for the owner');
  assert.equal(waiting.pendingApproval.tool, 'write_file');
  assert.equal(waiting.pendingApproval.permissionAction, 'write_workspace');
  assert.equal(fs.existsSync(path.join(host3, 'hello.txt')), false, 'nothing was written before approval');
  const cancelled = await call('POST', `/api/runs/${waiting.id}/cancel`, {});
  assert.ok([200, 202].includes(cancelled.status), JSON.stringify(cancelled.json));
  const stopped = await waitFor(async () => {
    const got = (await call('GET', `/api/runs/${waiting.id}`)).json.run;
    return got && got.status === 'cancelled' ? got : null;
  }, 15000, 'the waiting run to stop');
  assert.equal(stopped.status, 'cancelled');
  const hedyLife = (await call('GET', `/api/agents/${hedy.id}/life`)).json.life;
  assert.equal(hedyLife.backoff.failures, 0, 'a cancelled run is not a failure');
  assert.equal(hedyLife.paused, false);
  assert.ok(hedyLife.journal.some((entry) => entry.text === '“Write a test file” was stopped.'));

  /* --------------------------- delegate refusal ----------------------------- */
  const codexAgent = await makeAgent({ name: 'Codex Helper', provider: 'codex', model: '', scope: 'workspace', workspaceId: ws1 });
  const codexLife = await call('PUT', `/api/agents/${codexAgent.id}/life`, {
    enabled: true,
    mode: 'draft',
    goals: [{ title: 'Check the journal', cadenceMinutes: 180 }],
  });
  assert.equal(codexLife.status, 200, JSON.stringify(codexLife.json));
  const codexRun = await call('POST', `/api/agents/${codexAgent.id}/life/run`, {});
  assert.equal(codexRun.status, 409, JSON.stringify(codexRun.json));
  assert.match(String(codexRun.json.error), /tool-loop route/);
});
