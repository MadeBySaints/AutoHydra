/**
 * Agent Lives scheduler API: with the real 15-second scheduler timer enabled,
 * an `assist` life with a due goal starts by itself, finishes and writes its
 * journal, while a `draft` life on the same server never starts a run. The
 * platform runs on a spare port with temp data; the model is a fake
 * OpenAI-compatible server on 127.0.0.1. About 20 seconds (one tick).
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

test('Agent Lives scheduler: an assist goal runs by itself on the tick; a draft life does not', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-lives-tick-'));
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'workspaces');
  const host = path.join(dir, 'host');
  fs.mkdirSync(host, { recursive: true });
  fs.mkdirSync(wsRoot, { recursive: true });
  const authFile = path.join(dir, 'auth.json');
  const token = 'lives-tick-test-token';
  fs.writeFileSync(authFile, JSON.stringify({ ui: token, vm: 'lives-tick-vm-token' }));

  const requests = [];
  const model = http.createServer(async (req, res) => {
    const raw = await readBody(req);
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fake-tick-model' }] }));
      return;
    }
    const json = JSON.parse(raw || '{}');
    requests.push(json);
    const reply = (message) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 9, completion_tokens: 5 } }));
    };
    const msgs = Array.isArray(json.messages) ? json.messages : [];
    const tools = Array.isArray(json.tools) ? json.tools : [];
    if (!tools.length) {
      // The verdict self-check asks without tools.
      reply({ role: 'assistant', content: 'VERDICT: done - ok' });
      return;
    }
    const toolMsgs = msgs.filter((m) => m.role === 'tool');
    if (!toolMsgs.length) {
      reply({
        role: 'assistant',
        content: '',
        tool_calls: [{
          id: 'call_note_1',
          type: 'function',
          function: { name: 'journal_note', arguments: JSON.stringify({ note: 'The tick woke me.' }) },
        }],
      });
      return;
    }
    reply({ role: 'assistant', content: 'All quiet on the tick.\nVERDICT: done - ok' });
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
    // The scheduler stays ON here: the 15-second tick is what this test checks.
    PLATFORM_DISABLE_SCHEDULER: '',
    PLATFORM_DISABLE_TELEGRAM: '1',
    VM_API_URL: 'http://127.0.0.1:1',
    VM_CONTAINER: 'autohydra-lives-tick-absent',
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
  const waitFor = async (fn, timeoutMs, label) => {
    const startAt = Date.now();
    for (;;) {
      const got = await fn();
      if (got) return got;
      if (Date.now() - startAt > timeoutMs) throw new Error(`Timed out waiting for ${label}\n${logs.slice(-1500)}`);
      await sleep(100);
    }
  };

  await waitFor(async () => {
    try { return (await call('GET', '/api/state')).status === 200; } catch { return false; }
  }, 20000, 'platform boot');

  // A fresh data dir starts with automation on and the brake off.
  const automation = (await call('GET', '/api/automation')).json.automation;
  assert.equal(automation.enabled, true, 'scheduling starts on');
  assert.equal(automation.stopped, false, 'the brake starts off');

  const state = (await call('GET', '/api/state')).json;
  const office = state.offices[0];
  assert.ok(office, 'an office exists');
  const madeWs = await call('POST', '/api/workspaces', { name: 'Tick Studio', officeId: office.id, hostPath: host });
  assert.equal(madeWs.status, 201, JSON.stringify(madeWs.json));
  const workspaceId = madeWs.json.workspace.id;

  const makeAgent = async (name) => {
    const made = await call('POST', '/api/agents', {
      name,
      provider: 'compatible',
      model: 'fake-tick-model',
      baseUrl: modelBase,
      instructions: 'You are a careful helper.',
      scope: 'workspace',
      workspaceId,
    });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.agent;
  };
  const worker = await makeAgent('Tick Worker');
  const drafter = await makeAgent('Draft Writer');

  for (const [agent, mode, title] of [[worker, 'assist', 'Auto check'], [drafter, 'draft', 'Draft only']]) {
    const saved = await call('PUT', `/api/agents/${agent.id}/life`, {
      enabled: true,
      paused: false,
      mode,
      goals: [{ title, cadenceMinutes: 60, enabled: true }],
      budgets: { dailyRuns: 2, dailyTokens: 20000, dailyOutbound: 0 },
      quietHours: { start: '', end: '' },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
  }

  // One 15-second tick is enough; the timeout allows a second tick as slack.
  const ran = await waitFor(async () => {
    const life = (await call('GET', `/api/agents/${worker.id}/life`)).json.life;
    return life && life.usage.runs >= 1 && life.goals[0].lastRunId ? life : null;
  }, 45000, 'the assist life run to start and finish on the scheduler tick');
  assert.ok(ran.journal.some((entry) => entry.text === 'The tick woke me.'), 'journal_note wrote the journal line');
  assert.ok(ran.journal.some((entry) => entry.text.startsWith('Finished “Auto check”')), 'the finish line is in the journal');
  assert.ok(ran.usage.tokens > 0, 'usage counts the tick run tokens');
  assert.equal(ran.backoff.failures, 0);

  const runRes = await call('GET', `/api/runs/${ran.goals[0].lastRunId}`);
  assert.equal(runRes.status, 200, JSON.stringify(runRes.json));
  const run = runRes.json.run;
  assert.equal(run.trigger, 'life');
  assert.equal(run.life.manual, false, 'the scheduler started the run, not the owner');
  assert.equal(run.life.goalTitle, 'Auto check');
  assert.equal(run.status, 'completed', `${run.error || ''}\n${logs.slice(-1500)}`);

  const after = (await call('GET', '/api/state')).json;
  const workRecord = after.agents.find((row) => row.id === worker.id);
  assert.equal(workRecord.stats.runs, 0, 'the life run leaves work stats alone');
  assert.equal(workRecord.learning?.xp || 0, 0, 'the life run pays no work XP');
  assert.deepEqual(workRecord.session?.entries || [], [], 'the life run adds no work session entry');
  assert.equal(workRecord.spendTokensToday, 0, 'the life run spends the life budget, not the work token cap');

  const draft = (await call('GET', `/api/agents/${drafter.id}/life`)).json.life;
  assert.equal(draft.usage.runs, 0, 'a draft life never starts by itself');
  assert.equal(draft.goals[0].lastRunAt, '');
  assert.equal(draft.journal.length, 0);
  const draftRuns = after.runs.filter((row) => row.agentId === drafter.id);
  assert.equal(draftRuns.length, 0, 'no run exists for the draft agent');

  const tasks = after.tasks || [];
  assert.equal(tasks.some((task) => String(task.name || '').startsWith('Life:')), false, 'the hidden life task is gone');
  assert.ok(requests.length >= 2, 'the fake model was called');
});
