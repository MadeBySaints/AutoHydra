/**
 * The World pivot API: the world record, the Architect and its soul, the
 * creator save with its Studio and Agent Lives seed, the soul in the backup and
 * the Architect's create_task tool (limits, start gates, permissions and the
 * autonomous allowlist). The real platform runs on a spare port with temp data;
 * the model is a fake OpenAI-compatible server on 127.0.0.1 whose next tool
 * call comes from a per-test plan.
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
import { ARCHITECT_DEFAULT_SKILLS } from './world.mjs';
import { canAutoRun } from './agent-lives.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = 'world-api-test-token';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const readBody = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => resolve(raw));
});
const DEAD_MODEL = 'http://127.0.0.1:1/v1';
const SOUL = {
  purpose: 'Keep the world moving toward what the owner is building.',
  values: ['Tell the truth about what was done', 'Small steps that finish'],
  voice: 'Calm, direct, no filler.',
  boundaries: 'Never spend money without asking.',
};
const DONE = 'All done.\nVERDICT: done - ok';

function architectBody(overrides = {}) {
  const base = {
    world: { name: 'Test World', aim: 'Write and publish a fantasy novel series' },
    agent: {
      name: 'Architect',
      soul: { ...SOUL },
      provider: 'compatible',
      model: 'fake-world-model',
      baseUrl: DEAD_MODEL,
      scope: 'workspace',
    },
    autonomy: { mode: 'assist' },
  };
  return {
    ...base,
    ...overrides,
    world: { ...base.world, ...(overrides.world || {}) },
    agent: { ...base.agent, ...(overrides.agent || {}) },
    autonomy: { ...base.autonomy, ...(overrides.autonomy || {}) },
  };
}

async function boot(t, { withModel = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-world-api-'));
  const dataDir = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'workspaces');
  fs.mkdirSync(wsRoot, { recursive: true });
  const authFile = path.join(dir, 'auth.json');
  fs.writeFileSync(authFile, JSON.stringify({ ui: TOKEN, vm: 'world-api-vm-token' }));

  const model = { plan: [], seen: [], calls: 0, server: null, base: '' };
  if (withModel) {
    model.server = http.createServer(async (req, res) => {
      const raw = await readBody(req);
      if (req.method !== 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'fake-world-model' }] }));
        return;
      }
      const json = JSON.parse(raw || '{}');
      model.seen.push(json);
      const reply = (message) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 9, completion_tokens: 5 } }));
      };
      const tools = Array.isArray(json.tools) ? json.tools : [];
      if (!tools.length) { reply({ role: 'assistant', content: 'VERDICT: done - ok' }); return; }
      const step = model.plan.shift();
      if (!step) { reply({ role: 'assistant', content: DONE }); return; }
      if (step.tool) {
        model.calls += 1;
        reply({
          role: 'assistant',
          content: '',
          tool_calls: [{
            id: 'call_' + model.calls,
            type: 'function',
            function: { name: step.tool, arguments: JSON.stringify(step.args || {}) },
          }],
        });
        return;
      }
      reply({ role: 'assistant', content: String(step.text || DONE) });
    });
    model.base = `http://127.0.0.1:${await listen(model.server)}/v1`;
  }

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
    VM_CONTAINER: 'autohydra-world-test-absent',
    AUTOHYDRA_AUTH_FILE: authFile,
    FREELLMAPI_DB: path.join(dir, 'no-freellmapi.db'),
  };
  delete env.AUTOHYDRA_SECRETS_STDIN;
  delete env.COMPATIBLE_API_KEY;

  let child = null;
  let logs = '';
  child = spawn(process.execPath, [path.join(here, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  t.after(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    if (model.server) { model.server.closeAllConnections(); model.server.close(); }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const base = `http://127.0.0.1:${port}`;
  const call = async (method, pathname, payload) => {
    const res = await fetch(base + pathname, {
      method,
      headers: { 'x-autohydra-token': TOKEN, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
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

  return { dir, dataDir, wsRoot, port, base, call, waitFor, model, getLogs: () => logs };
}

const finished = (run) => run && ['completed', 'failed', 'cancelled', 'capped'].includes(run.status);

async function waitCooked(call, waitFor, runId, label = 'run') {
  return waitFor(async () => {
    const got = (await call('GET', `/api/runs/${runId}`)).json.run;
    return finished(got) ? got : null;
  }, 20000, `${label} to finish`);
}

const toolSteps = (run, tool) => (run.steps || []).filter((step) => step && step.type === 'tool' && step.tool === tool);
const systemOf = (request) => String((request.messages || []).find((m) => m.role === 'system')?.content || '');
const toolNamesOf = (request) => (request.tools || []).map((tool) => tool.function?.name);

/* ------------------------------------------------------------------------- */
/* World record, adopt, soul, backup, delete                                  */
/* ------------------------------------------------------------------------- */

test('World API: record, PATCH, adopt, state boundary, soul, backup and delete', async (t) => {
  const { call, dataDir, base } = await boot(t);

  const fresh = (await call('GET', '/api/state')).json;
  assert.deepEqual(fresh.world, { name: '', aim: '', architectId: '', workspaceId: '', createdAt: '', updatedAt: '' });
  const freshWorld = await call('GET', '/api/world');
  assert.equal(freshWorld.status, 200);
  assert.deepEqual(freshWorld.json.world, fresh.world);
  assert.equal(freshWorld.json.architect, null);

  const badName = await call('PATCH', '/api/world', { name: '' });
  assert.equal(badName.status, 400, JSON.stringify(badName.json));
  assert.match(badName.json.error, /name/);
  assert.equal((await call('PATCH', '/api/world', { name: 'x'.repeat(81) })).status, 400);
  const badAim = await call('PATCH', '/api/world', { aim: 'x'.repeat(601) });
  assert.equal(badAim.status, 400);
  assert.match(badAim.json.error, /aim/);
  const badArchitect = await call('PATCH', '/api/world', { architectId: 'agent_missing' });
  assert.equal(badArchitect.status, 400);
  assert.match(badArchitect.json.error, /architect agent/);
  const badWorkspace = await call('PATCH', '/api/world', { workspaceId: 'ws_missing' });
  assert.equal(badWorkspace.status, 400);
  assert.match(badWorkspace.json.error, /workspace/);

  const patched = await call('PATCH', '/api/world', { name: 'Crownsworld', aim: 'Write the book' });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  assert.equal(patched.json.world.name, 'Crownsworld');
  assert.equal(patched.json.world.aim, 'Write the book');
  assert.ok(Date.parse(patched.json.world.createdAt), 'createdAt is an ISO stamp');
  assert.ok(Date.parse(patched.json.world.updatedAt), 'updatedAt is an ISO stamp');

  const ws = (await call('POST', '/api/workspaces', { name: 'Studio A' })).json.workspace;
  assert.ok(ws && ws.id, 'workspace created');
  const made = await call('POST', '/api/agents', {
    name: 'Ada', scope: 'workspace', workspaceId: ws.id,
    provider: 'compatible', model: 'fake-world-model', baseUrl: DEAD_MODEL,
  });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const ada = made.json.agent;
  assert.equal('soul' in ada, false, 'a plain agent has no soul');

  // A delegate CLI cannot be adopted as the Architect (it refused in the creator).
  const cliAgent = await call('POST', '/api/agents', {
    name: 'Codex Helper', scope: 'workspace', workspaceId: ws.id, provider: 'codex', model: 'gpt-5-codex',
  });
  assert.equal(cliAgent.status, 201, JSON.stringify(cliAgent.json));
  const refusedAdopt = await call('PATCH', '/api/world', { architectId: cliAgent.json.agent.id });
  assert.equal(refusedAdopt.status, 400, JSON.stringify(refusedAdopt.json));
  assert.match(String(refusedAdopt.json.error), /tool-loop/);
  assert.equal((await call('GET', '/api/world')).json.world.architectId, '', 'a refused adopt changes nothing');

  // Adopting an existing agent also adopts its studio when the world has none.
  const adopted = await call('PATCH', '/api/world', { architectId: ada.id });
  assert.equal(adopted.status, 200, JSON.stringify(adopted.json));
  assert.equal(adopted.json.world.architectId, ada.id);
  assert.equal(adopted.json.world.workspaceId, ws.id);
  const worldNow = await call('GET', '/api/world');
  assert.equal(worldNow.json.architect.id, ada.id);
  assert.equal('life' in worldNow.json, false, '/api/world never returns life data');
  assert.equal('life' in worldNow.json.architect, false, 'the architect record carries no life field');

  const cleared = await call('PATCH', '/api/world', { architectId: '' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.world.architectId, '');
  assert.equal((await call('PATCH', '/api/world', { architectId: ada.id })).status, 200, 're-adopt for the delete check');

  /* ---------------------------------- soul --------------------------------- */
  const souled = await call('PATCH', `/api/agents/${ada.id}`, { soul: SOUL });
  assert.equal(souled.status, 200, JSON.stringify(souled.json));
  assert.equal(souled.json.agent.soul.purpose, SOUL.purpose);
  assert.deepEqual(souled.json.agent.soul.values, SOUL.values);
  assert.equal(souled.json.agent.soul.voice, SOUL.voice);
  assert.equal(souled.json.agent.soul.boundaries, SOUL.boundaries);
  const soulStamp = souled.json.agent.soul.updatedAt;
  assert.ok(Date.parse(soulStamp), 'the soul gets an updatedAt stamp');

  const renamed = await call('PATCH', `/api/agents/${ada.id}`, { name: 'Ada L' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.agent.name, 'Ada L');
  assert.equal(renamed.json.agent.soul.purpose, SOUL.purpose, 'an unrelated PATCH keeps the soul');
  assert.equal(renamed.json.agent.soul.updatedAt, soulStamp, 'an unrelated PATCH keeps the soul timestamp');

  const badSouls = [
    [{ purpose: '' }, /soul\.purpose/],
    [{ purpose: 'ok', values: 'not-a-list' }, /soul\.values/],
    [{ purpose: 'ok', values: Array.from({ length: 9 }, (_, i) => 'v' + i) }, /at most 8/],
    [{ purpose: 'ok', values: ['x'.repeat(61)] }, /60 characters/],
    [{ purpose: 'ok', voice: 'v'.repeat(201) }, /soul\.voice/],
    [{ purpose: 'ok', boundaries: 'b'.repeat(401) }, /soul\.boundaries/],
  ];
  for (const [soul, pattern] of badSouls) {
    const res = await call('PATCH', `/api/agents/${ada.id}`, { soul });
    assert.equal(res.status, 400, JSON.stringify(soul));
    assert.match(String(res.json.error), pattern);
  }
  assert.equal((await call('PATCH', `/api/agents/${ada.id}`, { soul: SOUL })).json.agent.soul.purpose, SOUL.purpose, 'a bad soul changed nothing');

  const clearedSoul = await call('PATCH', `/api/agents/${ada.id}`, { soul: null });
  assert.equal(clearedSoul.status, 200);
  assert.equal('soul' in clearedSoul.json.agent, false, 'a cleared soul is removed from the record');
  assert.equal((await call('PATCH', `/api/agents/${ada.id}`, { soul: SOUL })).status, 200, 'soul back for the backup check');

  /* --------------------------------- state --------------------------------- */
  const state = (await call('GET', '/api/state')).json;
  assert.equal(state.world.architectId, ada.id);
  assert.equal('lives' in state, false, '/api/state still has no lives field');
  const stateAda = state.agents.find((row) => row.id === ada.id);
  assert.equal(stateAda.soul.purpose, SOUL.purpose, 'the soul is agent state in /api/state');
  assert.equal('life' in stateAda, false, 'the agent record carries no life field');
  assert.equal('goals' in stateAda, false, 'life goals never leak into the agent record');

  // The reduced CLI state stays { ok, agents }: no world, and no /api/world.
  const cliToken = fs.readFileSync(path.join(dataDir, 'cli.token'), 'utf8').trim();
  assert.ok(cliToken, 'the CLI token file is written at boot');
  const cliRes = await fetch(base + '/api/state', { headers: { 'x-autohydra-token': cliToken } });
  assert.equal(cliRes.status, 200);
  const cliJson = await cliRes.json();
  assert.deepEqual(Object.keys(cliJson).sort(), ['agents', 'ok'], 'the reduced CLI state stays only { ok, agents }');
  assert.equal('world' in cliJson, false, 'no world in the reduced CLI state');
  const cliWorld = await fetch(base + '/api/world', { headers: { 'x-autohydra-token': cliToken } });
  assert.equal(cliWorld.status, 403, 'the CLI token cannot read /api/world');

  /* -------------------------------- backup --------------------------------- */
  const exported = (await call('GET', '/api/export/agents')).json;
  const row = exported.agents.find((entry) => entry.name === 'Ada L');
  assert.deepEqual(row.soul, SOUL, 'the backup carries the four soul fields');
  assert.equal('updatedAt' in row.soul, false, 'the backup soul is plain text fields');

  const imported = await call('POST', '/api/import/agents', { backup: exported });
  assert.equal(imported.status, 200, JSON.stringify(imported.json));
  assert.deepEqual(imported.json.agents.find((entry) => entry.name === 'Ada L').soul, SOUL);
  assert.equal(imported.json.warnings.some((line) => /soul/i.test(line)), false, 'soul is a known backup field');

  // An old backup without a soul imports unchanged.
  const legacy = JSON.parse(JSON.stringify(exported));
  delete legacy.agents.find((entry) => entry.name === 'Ada L').soul;
  const legacyImport = await call('POST', '/api/import/agents', { backup: legacy });
  assert.equal(legacyImport.status, 200, JSON.stringify(legacyImport.json));
  assert.equal(legacyImport.json.agents.find((entry) => entry.name === 'Ada L').soul, null);

  // A malformed soul names the agent and the field.
  const broken = JSON.parse(JSON.stringify(exported));
  broken.agents.find((entry) => entry.name === 'Ada L').soul = { purpose: '' };
  const brokenImport = await call('POST', '/api/import/agents', { backup: broken });
  assert.equal(brokenImport.status, 400, JSON.stringify(brokenImport.json));
  assert.match(String(brokenImport.json.error), /Ada L.*soul\.purpose/);

  // Saving an imported agent through POST /api/agents keeps the soul.
  const souledCopy = await call('POST', '/api/agents', {
    name: 'Souled Copy', scope: 'workspace', workspaceId: ws.id,
    provider: 'compatible', model: 'fake-world-model', baseUrl: DEAD_MODEL, soul: SOUL,
  });
  assert.equal(souledCopy.status, 201, JSON.stringify(souledCopy.json));
  assert.equal(souledCopy.json.agent.soul.purpose, SOUL.purpose);
  assert.ok(Date.parse(souledCopy.json.agent.soul.updatedAt), 'POST stamps the soul');

  /* ------------------------- delete clears the link ------------------------ */
  const lifeSaved = await call('PUT', `/api/agents/${ada.id}/life`, {
    enabled: true, mode: 'draft', goals: [{ title: 'Check the journal', cadenceMinutes: 180 }],
  });
  assert.equal(lifeSaved.status, 200, JSON.stringify(lifeSaved.json));
  const lifeFile = path.join(dataDir, 'lives', `${ada.id}.json`);
  assert.equal(fs.existsSync(lifeFile), true, 'the life file exists before the delete');

  const deleted = await call('DELETE', `/api/agents/${ada.id}`);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
  const afterDelete = (await call('GET', '/api/world')).json;
  assert.equal(afterDelete.architect, null);
  assert.equal(afterDelete.world.architectId, '', 'deleting the Architect clears architectId');
  assert.equal(afterDelete.world.aim, 'Write the book', 'the aim stays');
  assert.equal(afterDelete.world.name, 'Crownsworld', 'the world name stays');
  assert.equal(fs.existsSync(lifeFile), false, 'deleting the Architect removes its life file');
});

/* ------------------------------------------------------------------------- */
/* Architect creator                                                          */
/* ------------------------------------------------------------------------- */

test('World API: POST /api/world/architect validates, creates and seeds the world', async (t) => {
  const { call, dataDir, wsRoot } = await boot(t);

  const validations = [
    [architectBody({ world: { aim: '   ' } }), /aim/i],
    [architectBody({ agent: { soul: undefined } }), /soul/i],
    [architectBody({ agent: { soul: { ...SOUL, values: 'nope' } } }), /soul\.values/],
    [architectBody({ agent: { name: '   ' } }), /name/i],
    [architectBody({ agent: { provider: 'codex', model: '' } }), /tool-loop/],
    [architectBody({ agent: { workspaceId: 'ws_missing' } }), /workspace/],
    [architectBody({ autonomy: { mode: 'boss' } }), /autonomy\.mode/],
    [architectBody({ world: { name: 'x'.repeat(81) } }), /80 characters/],
  ];
  for (const [body, pattern] of validations) {
    const res = await call('POST', '/api/world/architect', body);
    assert.equal(res.status, 400, `${JSON.stringify(body.agent?.name)}: ${JSON.stringify(res.json)}`);
    assert.match(String(res.json.error), pattern);
  }
  const untouched = (await call('GET', '/api/state')).json;
  assert.equal(untouched.agents.length, 0, 'a refused creator call creates nothing');
  assert.equal(untouched.world.architectId, '');
  assert.equal(untouched.settings.firstRun.done, false, 'firstRun stays undone when nothing was created');

  const created = await call('POST', '/api/world/architect', architectBody());
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const { world, agent, life, workspace } = created.json;
  assert.equal(world.name, 'Test World');
  assert.equal(world.aim, 'Write and publish a fantasy novel series');
  assert.equal(world.architectId, agent.id);
  assert.equal(world.workspaceId, workspace.id);
  assert.equal(workspace.name, 'Test World', 'an empty store gets a studio named after the world');
  assert.equal(fs.existsSync(workspace.hostPath), true, 'the studio folder exists');
  assert.ok(workspace.hostPath.startsWith(wsRoot), 'the studio lives under the workspaces root');

  assert.equal(agent.name, 'Architect');
  assert.equal(agent.scope, 'workspace');
  assert.equal(agent.workspaceId, workspace.id);
  assert.equal(agent.provider, 'compatible');
  assert.equal(agent.soul.purpose, SOUL.purpose);
  assert.deepEqual(agent.soul.values, SOUL.values);
  assert.equal(agent.soul.voice, SOUL.voice);
  assert.equal(agent.soul.boundaries, SOUL.boundaries);
  assert.ok(Date.parse(agent.soul.updatedAt), 'the creator stamps the soul');
  assert.deepEqual([...agent.skills].sort(), [...ARCHITECT_DEFAULT_SKILLS].sort(), 'the default Architect stations');
  assert.equal(agent.permissions.assign_tasks, 'ask', 'assist keeps assign_tasks at Ask me');

  assert.equal(life.enabled, true, 'assist enables the life record');
  assert.equal(life.mode, 'assist');
  assert.equal(life.bio, SOUL.purpose);
  assert.equal(life.goals.length, 1, 'one goal from the aim');
  assert.equal(life.goals[0].title, 'Write and publish a fantasy novel series');
  assert.equal(life.goals[0].cadenceMinutes, 240);
  assert.equal(life.goals[0].enabled, true);
  assert.deepEqual(life.allowedTools, []);
  assert.match(String(life.goals[0].id), /^goal_/);

  const state = (await call('GET', '/api/state')).json;
  assert.equal(state.world.architectId, agent.id);
  assert.deepEqual(state.settings.firstRun, { done: true, workspaceId: workspace.id }, 'firstRun is marked done');
  const stateAgent = state.agents.find((row) => row.id === agent.id);
  assert.ok(stateAgent, 'the Architect is an ordinary agent in state');
  assert.equal(stateAgent.soul.purpose, SOUL.purpose);
  assert.equal('life' in stateAgent, false, 'no life record in the agent');
  assert.equal('life' in state.world, false, 'no life record in the world');
  assert.equal('lives' in state, false, 'no lives field in state');

  const lives = (await call('GET', '/api/lives')).json.lives;
  assert.equal(lives.length, 1);
  assert.equal(lives[0].agentId, agent.id);
  assert.equal(lives[0].mode, 'assist');
  assert.equal(lives[0].goals[0].title, 'Write and publish a fantasy novel series');
  assert.equal(fs.existsSync(path.join(dataDir, 'lives', `${agent.id}.json`)), true, 'the life file lives in data/lives');

  const worldGet = (await call('GET', '/api/world')).json;
  assert.equal(worldGet.architect.id, agent.id);
  assert.equal('life' in worldGet, false);

  const second = await call('POST', '/api/world/architect', architectBody({ world: { name: 'Second' } }));
  assert.equal(second.status, 409, JSON.stringify(second.json));
  assert.match(String(second.json.error), /already has an Architect/);

  /* -------------------------------- rollback -------------------------------- */
  const other = await boot(t);
  fs.writeFileSync(path.join(other.dataDir, 'lives'), 'not a folder');
  const failed = await other.call('POST', '/api/world/architect', architectBody());
  assert.ok(failed.status >= 400, JSON.stringify(failed.json));
  const rolled = (await other.call('GET', '/api/state')).json;
  assert.equal(rolled.agents.length, 0, 'rollback removes the agent');
  assert.equal(rolled.workspaces.length, 0, 'rollback removes a studio created by the call');
  assert.equal(rolled.world.architectId, '', 'rollback restores the empty world');
  assert.equal(rolled.world.name, '', 'rollback restores the world name');
  assert.equal(rolled.settings.firstRun.done, false, 'rollback leaves firstRun alone');
  fs.rmSync(path.join(other.dataDir, 'lives'), { force: true });
  const retried = await other.call('POST', '/api/world/architect', architectBody());
  assert.equal(retried.status, 201, `a retry after the failure works: ${JSON.stringify(retried.json)}`);
  assert.equal((await other.call('GET', '/api/state')).json.agents.length, 1);
});

test('World API: creator maps autonomy modes to Agent Lives and assign_tasks', async (t) => {
  const auto = await boot(t);
  const created = await auto.call('POST', '/api/world/architect', architectBody({ autonomy: { mode: 'autonomous' } }));
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.life.mode, 'autonomous');
  assert.equal(created.json.life.enabled, true);
  assert.deepEqual(created.json.life.allowedTools, ['create_task']);
  assert.equal(created.json.agent.permissions.assign_tasks, 'auto', 'autonomous allows assign_tasks without a prompt');
  assert.equal(created.json.agent.permissions.read_workspace, 'auto', 'other permissions stay at their defaults');
  assert.equal(created.json.agent.permissions.shell_host, 'ask');
  const file = JSON.parse(fs.readFileSync(path.join(auto.dataDir, 'lives', `${created.json.agent.id}.json`), 'utf8'));
  assert.deepEqual(file.allowedTools, ['create_task']);

  // Draft: the life record is on so Run now works from the first minute, but
  // canAutoRun refuses it, so nothing ever starts on its own.
  const draft = await boot(t, { withModel: true });
  const quiet = await draft.call('POST', '/api/world/architect', architectBody({ autonomy: { mode: 'draft' }, agent: { baseUrl: draft.model.base } }));
  assert.equal(quiet.status, 201, JSON.stringify(quiet.json));
  assert.equal(quiet.json.life.mode, 'draft');
  assert.equal(quiet.json.life.enabled, true, 'draft is on so Run now works');
  assert.deepEqual(quiet.json.life.allowedTools, []);
  assert.equal(quiet.json.agent.permissions.assign_tasks, 'ask');
  assert.equal(canAutoRun(quiet.json.life, Date.now()).reason, 'draft', 'a draft life never auto-runs');
  const manual = await draft.call('POST', `/api/agents/${quiet.json.agent.id}/life/run`, {});
  assert.equal(manual.status, 200, JSON.stringify(manual.json));
  const manualRun = await waitCooked(draft.call, draft.waitFor, manual.json.run.id, 'draft life run');
  assert.equal(manualRun.status, 'completed', `${manualRun.error || ''}\n${draft.getLogs().slice(-600)}`);

  const omitted = await boot(t);
  const defaultBody = architectBody();
  delete defaultBody.autonomy;
  const defaulted = await omitted.call('POST', '/api/world/architect', defaultBody);
  assert.equal(defaulted.status, 201, JSON.stringify(defaulted.json));
  assert.equal(defaulted.json.life.mode, 'draft', 'an omitted autonomy mode is the safe draft');
  assert.equal(defaulted.json.life.enabled, true);
});

/* ------------------------------------------------------------------------- */
/* Architect prompt, create_task tool, limits, gates and permissions         */
/* ------------------------------------------------------------------------- */

test('World API: architect prompt, create_task tool, limits, start gating and permissions', async (t) => {
  const { call, waitFor, model, getLogs } = await boot(t, { withModel: true });

  // Serialize runs so a Worker run started by create_task waits its turn.
  const limit = await call('PATCH', '/api/settings', { maxConcurrentRuns: 1 });
  assert.equal(limit.status, 200, JSON.stringify(limit.json));

  const ws = (await call('POST', '/api/workspaces', { name: 'World Studio' })).json.workspace;
  const workerMade = await call('POST', '/api/agents', {
    name: 'Worker', scope: 'workspace', workspaceId: ws.id,
    provider: 'compatible', model: 'fake-world-model', baseUrl: model.base,
    instructions: 'Do the work you are given.',
  });
  assert.equal(workerMade.status, 201, JSON.stringify(workerMade.json));
  const worker = workerMade.json.agent;

  const seed = architectBody();
  const created = await call('POST', '/api/world/architect', {
    ...seed,
    agent: { ...seed.agent, baseUrl: model.base, workspaceId: ws.id },
    autonomy: { mode: 'draft' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const architect = created.json.agent;
  assert.equal(created.json.world.workspaceId, ws.id, 'the creator reuses the named studio');

  const setPermissions = async (assign) => {
    const res = await call('PATCH', `/api/agents/${architect.id}`, { permissions: { assign_tasks: assign } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
  };

  const startWork = async (agentId, plan, name) => {
    model.plan = plan.slice();
    const taskRes = await call('POST', '/api/tasks', { agentId, name, goal: 'Do the assigned work.' });
    assert.equal(taskRes.status, 201, JSON.stringify(taskRes.json));
    const runRes = await call('POST', `/api/tasks/${taskRes.json.task.id}/run`, {});
    assert.ok([200, 202].includes(runRes.status), JSON.stringify(runRes.json));
    const run = await waitCooked(call, waitFor, runRes.json.run_id, `${name} run`);
    return { task: taskRes.json.task, run, runId: runRes.json.run_id };
  };
  const stateTasks = async () => (await call('GET', '/api/state')).json.tasks || [];

  /* ------------------------- prompt, world block, tool ---------------------- */
  await setPermissions('auto');
  const first = await startWork(architect.id, [
    { tool: 'create_task', args: { agent: 'Worker', name: 'Draft the chapter', goal: 'Write chapter one.' } },
  ], 'Coordinate the next piece');
  assert.equal(first.run.status, 'completed', `${first.run.error || ''}\n${getLogs().slice(-1200)}`);

  const architectRequests = model.seen.filter((body) => toolNamesOf(body).includes('create_task'));
  assert.ok(architectRequests.length >= 1, 'the Architect run was offered create_task');
  const firstSystem = systemOf(architectRequests[0]);
  assert.match(firstSystem, /Your soul \(who you are; keep it in every decision\):/, 'soul block present');
  assert.match(firstSystem, /Purpose: Keep the world moving toward what the owner is building\./);
  assert.match(firstSystem, /Values: Tell the truth about what was done; Small steps that finish/);
  assert.match(firstSystem, /Voice: Calm, direct, no filler\./);
  assert.match(firstSystem, /Boundaries: Never spend money without asking\./);
  assert.match(firstSystem, /You are the Architect of this world\./, 'world block present');
  assert.match(firstSystem, /World: "Test World"\. The owner's aim: "Write and publish a fantasy novel series"\./);
  assert.match(firstSystem, /Agents in this world:/);
  // The snapshot is built as the run starts, before the run row exists, so the
  // Architect itself reads idle here; the other agent's state still shows.
  assert.match(firstSystem, /- Architect \(agent; fake-world-model\) — (idle|running) \[Architect\]/);
  assert.match(firstSystem, /- Worker \(agent; fake-world-model\) — idle/);
  assert.ok(toolNamesOf(architectRequests[0]).includes('create_task'), 'create_task is offered');

  const firstSteps = toolSteps(first.run, 'create_task');
  assert.equal(firstSteps.length, 1, 'one create_task step');
  assert.equal(firstSteps[0].result.ok, true, JSON.stringify(firstSteps[0].result));
  assert.equal(firstSteps[0].result.task.agent, 'Worker');
  assert.equal(firstSteps[0].result.task.name, 'Draft the chapter');
  assert.equal(firstSteps[0].result.task.started, false, 'no start flag means a manual card');

  const chapter = (await stateTasks()).find((task) => task.name === 'Draft the chapter');
  assert.ok(chapter, 'the task card is visible in Tasks');
  assert.equal(chapter.agentId, worker.id);
  assert.equal(chapter.goal, 'Write chapter one.');
  assert.equal(chapter.enabled, false);
  assert.equal(chapter.everyMinutes, 0);
  assert.notEqual(chapter.oneshot, true, 'never a hidden one-shot task');

  /* ---------------------------- non-architect run --------------------------- */
  const mark = model.seen.length;
  const workerRun = await startWork(worker.id, [
    { tool: 'create_task', args: { agent: 'Architect', name: 'Nope task', goal: 'Should not exist.' } },
  ], 'Worker tries to assign');
  assert.equal(workerRun.run.status, 'completed', workerRun.run.error);
  const workerRequests = model.seen.slice(mark).filter((body) => Array.isArray(body.tools) && body.tools.length);
  assert.ok(workerRequests.length >= 1);
  for (const request of workerRequests) {
    assert.equal(systemOf(request).includes('Your soul'), false, 'no soul block for a plain agent');
    assert.equal(systemOf(request).includes('You are the Architect of this world.'), false, 'no world block for a plain agent');
    assert.equal(toolNamesOf(request).includes('create_task'), false, 'create_task is not offered to a plain agent');
  }
  const refused = toolSteps(workerRun.run, 'create_task');
  assert.equal(refused.length, 1);
  assert.equal(refused[0].result.ok, false, 'a plain agent cannot create_task');
  assert.match(String(refused[0].result.error), /Only the Architect of the world can assign tasks/);
  assert.equal((await stateTasks()).some((task) => task.name === 'Nope task'), false, 'no card was created by the plain agent');
  assert.equal((await call('GET', `/api/runs/${workerRun.runId}`)).json.run.pendingApproval, null, 'no approval prompt for a tool the agent was never offered');

  /* ------------------------------ five per run ------------------------------ */
  const batch = Array.from({ length: 6 }, (_, i) => ({
    tool: 'create_task',
    args: { agent: 'Worker', name: 'Batch task ' + (i + 1), goal: 'Goal number ' + (i + 1) + '.' },
  }));
  const capped = await startWork(architect.id, batch, 'Assign six things');
  assert.equal(capped.run.status, 'completed', capped.run.error);
  const cappedSteps = toolSteps(capped.run, 'create_task');
  assert.equal(cappedSteps.length, 6, 'all six calls were attempted');
  assert.equal(cappedSteps.filter((step) => step.result.ok === true).length, 5, 'five succeed');
  assert.match(String(cappedSteps[5].result.error), /At most 5 tasks/);
  const afterBatch = await stateTasks();
  for (let i = 1; i <= 5; i += 1) assert.ok(afterBatch.some((task) => task.name === 'Batch task ' + i), 'card ' + i + ' exists');
  assert.equal(afterBatch.some((task) => task.name === 'Batch task 6'), false, 'the sixth card is not created');

  /* ----------------------------- self and unknown ---------------------------- */
  const wrong = await startWork(architect.id, [
    { tool: 'create_task', args: { agent: 'Architect', name: 'Self task', goal: 'x' } },
    { tool: 'create_task', args: { agent: 'Nobody', name: 'Ghost task', goal: 'x' } },
  ], 'Wrong targets');
  assert.equal(wrong.run.status, 'completed', wrong.run.error);
  const wrongSteps = toolSteps(wrong.run, 'create_task');
  assert.equal(wrongSteps.length, 2);
  assert.match(String(wrongSteps[0].result.error), /cannot assign work to itself/);
  assert.match(String(wrongSteps[1].result.error), /No other agent named "Nobody"/);
  const afterWrong = await stateTasks();
  assert.equal(afterWrong.some((task) => task.name === 'Self task' || task.name === 'Ghost task'), false);

  /* --------------------------------- cadence -------------------------------- */
  const repeating = await startWork(architect.id, [
    { tool: 'create_task', args: { agent: 'Worker', name: 'Repeating card', goal: 'Repeat it.', everyMinutes: 5 } },
  ], 'Set a cadence');
  assert.equal(repeating.run.status, 'completed', repeating.run.error);
  const repeatingTask = (await stateTasks()).find((task) => task.name === 'Repeating card');
  assert.ok(repeatingTask);
  assert.equal(repeatingTask.everyMinutes, 15, 'a cadence under 15 is clamped to 15');
  assert.equal(repeatingTask.enabled, true, 'a cadence makes the card live');

  /* --------------------------------- start ---------------------------------- */
  const runsWithName = async (name) => {
    const state = (await call('GET', '/api/state')).json;
    return (state.runs || []).filter((run) => run.taskName === name);
  };

  const stopped = await call('POST', '/api/automation/stop', {});
  assert.equal(stopped.status, 200, JSON.stringify(stopped.json));
  const blockedStart = await startWork(architect.id, [
    { tool: 'create_task', args: { agent: 'Worker', name: 'Stopped start', goal: 'Should not run.', start: true } },
  ], 'Start under e-stop');
  assert.equal(blockedStart.run.status, 'completed', blockedStart.run.error);
  const stoppedStep = toolSteps(blockedStart.run, 'create_task')[0];
  assert.equal(stoppedStep.result.ok, true, 'the card is still created under the e-stop');
  assert.equal(stoppedStep.result.task.started, false);
  assert.match(String(stoppedStep.result.note), /emergency stop/i);
  assert.equal((await stateTasks()).some((task) => task.name === 'Stopped start'), true, 'card exists after a refused start');
  assert.equal((await runsWithName('Stopped start')).length, 0, 'no run started under the e-stop');
  assert.equal((await call('POST', '/api/automation/resume', {})).status, 200);

  const switchedOff = await call('POST', '/api/automation', { enabled: false });
  assert.equal(switchedOff.status, 200, JSON.stringify(switchedOff.json));
  const pausedStart = await startWork(architect.id, [
    { tool: 'create_task', args: { agent: 'Worker', name: 'Paused start', goal: 'Should wait.', start: true } },
  ], 'Start with the switch off');
  assert.equal(pausedStart.run.status, 'completed', pausedStart.run.error);
  const pausedStep = toolSteps(pausedStart.run, 'create_task')[0];
  assert.equal(pausedStep.result.task.started, false);
  assert.match(String(pausedStep.result.note), /automation is paused/i);
  assert.equal((await runsWithName('Paused start')).length, 0);
  assert.equal((await call('POST', '/api/automation', { enabled: true })).status, 200);

  const started = await startWork(architect.id, [
    { tool: 'create_task', args: { agent: 'Worker', name: 'Start now', goal: 'Do the started job.', start: true } },
  ], 'Start with automation on');
  assert.equal(started.run.status, 'completed', started.run.error);
  const startedStep = toolSteps(started.run, 'create_task')[0];
  assert.equal(startedStep.result.ok, true, JSON.stringify(startedStep.result));
  assert.equal(startedStep.result.task.started, true, 'start: true starts a run when automation is on');
  const startedRunRow = await waitFor(async () => (await runsWithName('Start now'))[0] || null, 15000, 'the started Worker run to appear');
  assert.equal(startedRunRow.trigger, 'architect', 'the started run records trigger architect');
  assert.equal(startedRunRow.agentId, worker.id);
  const startedRun = await waitCooked(call, waitFor, startedRunRow.id, 'the started Worker run');
  assert.equal(startedRun.status, 'completed', startedRun.error);

  /* ------------------------------- permissions ------------------------------ */
  await setPermissions('block');
  const blocked = await startWork(architect.id, [
    { tool: 'create_task', args: { agent: 'Worker', name: 'Blocked task', goal: 'Never.' } },
  ], 'Assign under Never');
  assert.equal(blocked.run.status, 'completed', blocked.run.error);
  const blockedStep = toolSteps(blocked.run, 'create_task')[0];
  assert.equal(blockedStep.result.ok, false);
  assert.match(String(blockedStep.result.error), /set to Never/);
  assert.equal((await stateTasks()).some((task) => task.name === 'Blocked task'), false, 'Never creates nothing');

  await setPermissions('ask');
  model.plan = [{ tool: 'create_task', args: { agent: 'Worker', name: 'Ask task', goal: 'Only after approval.' } }];
  const askTask = await call('POST', '/api/tasks', { agentId: architect.id, name: 'Assign with approval', goal: 'Ask first.' });
  assert.equal(askTask.status, 201, JSON.stringify(askTask.json));
  const askStart = await call('POST', `/api/tasks/${askTask.json.task.id}/run`, {});
  assert.ok([200, 202].includes(askStart.status), JSON.stringify(askStart.json));
  const waiting = await waitFor(async () => {
    const got = (await call('GET', `/api/runs/${askStart.json.run_id}`)).json.run;
    return got && got.status === 'waiting_approval' ? got : null;
  }, 15000, 'assign_tasks to ask for approval');
  assert.ok(waiting.pendingApproval);
  assert.equal(waiting.pendingApproval.tool, 'create_task');
  assert.equal(waiting.pendingApproval.permissionAction, 'assign_tasks');
  assert.equal(waiting.pendingApproval.kind, 'permission');
  assert.equal((await stateTasks()).some((task) => task.name === 'Ask task'), false, 'nothing is created before approval');
  const approved = await call('POST', `/api/runs/${waiting.id}/approval`, { approve: true });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const askRun = await waitCooked(call, waitFor, waiting.id, 'the approved assign run');
  assert.equal(askRun.status, 'completed', askRun.error);
  const askStep = toolSteps(askRun, 'create_task')[0];
  assert.equal(askStep.result.ok, true, JSON.stringify(askStep.result));
  assert.equal((await stateTasks()).some((task) => task.name === 'Ask task'), true, 'the approved card exists');

  /* ------------------------ autonomous life allowlist ------------------------ */
  await setPermissions('ask');
  const lifeSaved = await call('PUT', `/api/agents/${architect.id}/life`, {
    enabled: true,
    mode: 'autonomous',
    goals: [{ title: 'Assign the next piece', cadenceMinutes: 240, enabled: true }],
    allowedTools: ['create_task'],
    budgets: { dailyRuns: 5, dailyTokens: 30000, dailyOutbound: 3 },
  });
  assert.equal(lifeSaved.status, 200, JSON.stringify(lifeSaved.json));
  assert.equal(lifeSaved.json.life.usage.outbound, 0, 'work runs never spent the life outbound budget');

  const lifeMark = model.seen.length;
  model.plan = [{ tool: 'create_task', args: { agent: 'Worker', name: 'Life task', goal: 'Work from the life run.' } }];
  const lifeStart = await call('POST', `/api/agents/${architect.id}/life/run`, {});
  assert.equal(lifeStart.status, 200, JSON.stringify(lifeStart.json));
  assert.equal(lifeStart.json.run.trigger, 'life');
  const lifeRun = await waitCooked(call, waitFor, lifeStart.json.run.id, 'the autonomous life run');
  assert.equal(lifeRun.status, 'completed', `${lifeRun.error || ''}\n${getLogs().slice(-1200)}`);
  const lifeStep = toolSteps(lifeRun, 'create_task')[0];
  assert.ok(lifeStep, 'the life run called create_task');
  assert.equal(lifeStep.result.ok, true, JSON.stringify(lifeStep.result));
  const lifeTask = (await stateTasks()).find((task) => task.name === 'Life task');
  assert.ok(lifeTask, 'the allowlisted call created the card without a prompt');
  assert.equal(lifeTask.agentId, worker.id);

  const lifeRequests = model.seen.slice(lifeMark).filter((body) => Array.isArray(body.tools) && body.tools.length);
  assert.ok(lifeRequests.length >= 1);
  const lifeSystem = systemOf(lifeRequests[0]);
  assert.match(lifeSystem, /Your own life \(Agent Lives\)/);
  assert.match(lifeSystem, /Your soul \(who you are; keep it in every decision\):/, 'life runs keep the soul');
  assert.match(lifeSystem, /You are the Architect of this world\./, 'life runs keep the world block');
  assert.ok(toolNamesOf(lifeRequests[0]).includes('journal_note'));
  assert.ok(toolNamesOf(lifeRequests[0]).includes('create_task'));

  const afterLife = (await call('GET', `/api/agents/${architect.id}/life`)).json.life;
  assert.equal(afterLife.usage.outbound, 1, 'one allowlisted Ask-me skip spends one outbound unit');
  assert.equal(afterLife.usage.runs, 1, 'only the life run counts in life usage');
  assert.equal(afterLife.backoff.failures, 0);
});
