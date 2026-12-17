import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = 'run-claim-test-token';
const MAP_ASSET = 'tiny-factory/tile-0000';
const SETTLED = ['completed', 'failed', 'cancelled', 'capped'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => resolve(raw));
  });
}

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, timeoutMs = 15000, label = 'condition') {
  const start = Date.now();
  for (;;) {
    let value = null;
    try {
      value = await fn();
    } catch {
      value = null;
    }
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(100);
  }
}

async function requestJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'x-autohydra-token': TOKEN, ...(options.headers || {}) },
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function api(platform, pathname, { method = 'GET', payload, headers = {} } = {}) {
  return requestJson(platform.base + pathname, {
    method,
    headers: {
      ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
}

async function startPlatform(t, { gateModel = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-run-claim-'));
  const dataDir = path.join(root, 'data');
  const spacesDir = path.join(root, 'spaces');
  fs.mkdirSync(spacesDir, { recursive: true });
  const authFile = path.join(root, 'local-auth.json');
  fs.writeFileSync(authFile, JSON.stringify({ ui: TOKEN, vm: 'test-vm-token' }));

  const vmServer = await listen((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, container_running: true, novnc: true, stdout: '', stderr: '', exit_code: 0 }));
  });

  let releaseModel = () => {};
  let gate = null;
  if (gateModel) {
    gate = new Promise((resolve) => { releaseModel = resolve; });
  }
  let resolveModelHit;
  const modelHit = new Promise((resolve) => { resolveModelHit = resolve; });
  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    await readBody(req);
    resolveModelHit();
    if (gate) await gate;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Done.' } }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    }));
  });
  const modelUrl = `http://127.0.0.1:${modelServer.address().port}/v1`;
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: spacesDir,
      PLATFORM_MODEL_URL: modelUrl,
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      AUTOHYDRA_AUTH_FILE: authFile,
      FREELLMAPI_DB: path.join(root, 'no-freellmapi', 'freeapi.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  child.on('error', () => {});

  t.after(async () => {
    releaseModel();
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
          resolve();
        }, 1500);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill();
      });
    }
    await new Promise((resolve) => vmServer.close(resolve));
    await new Promise((resolve) => modelServer.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await requestJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');
  return {
    root,
    dataDir,
    base,
    modelUrl,
    stderr: () => stderr,
    stdout: () => stdout,
    logText: () => stderr + stdout,
    modelHit: () => modelHit,
    releaseModel: () => releaseModel(),
  };
}

async function createOfficeAgent(platform, name) {
  const officeRes = await api(platform, '/api/offices', { method: 'POST', payload: { name: `Claim ${name}` } });
  assert.equal(officeRes.status, 201, JSON.stringify(officeRes.json));
  const officeId = officeRes.json.office.id;
  const hostPath = fs.mkdtempSync(path.join(platform.root, 'ws-'));
  const wsRes = await api(platform, '/api/workspaces', {
    method: 'POST',
    payload: { name: `Claim ${name} studio`, hostPath, officeId },
  });
  assert.equal(wsRes.status, 201, JSON.stringify(wsRes.json));
  const workspaceId = wsRes.json.workspace.id;
  const agentRes = await api(platform, '/api/agents', {
    method: 'POST',
    payload: {
      name: `Claim ${name} agent`,
      provider: 'local',
      model: 'fake-local',
      baseUrl: platform.modelUrl,
      scope: 'workspace',
      workspaceId,
    },
  });
  assert.equal(agentRes.status, 201, JSON.stringify(agentRes.json));
  return { officeId, workspaceId, agentId: agentRes.json.agent.id };
}

const mapItem = (id, u, v, station) => ({
  id,
  asset: MAP_ASSET,
  u,
  v,
  layer: 'props',
  ...(station ? { station } : {}),
});

async function saveMap(platform, officeId, items) {
  const res = await api(platform, `/api/offices/${officeId}/map`, {
    method: 'PUT',
    payload: { backdrop: 'space', size: 32, items },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json.map;
}

async function waitSettled(platform, runId) {
  return waitFor(async () => {
    const got = await api(platform, `/api/runs/${runId}`);
    return got.status === 200 && SETTLED.includes(got.json.run?.status) ? got.json.run : null;
  }, 15000, `run ${runId}`);
}

test('office run claim: manual run keeps one snapshot, writes no map or agent, and survives later station edits', async (t) => {
  const platform = await startPlatform(t, { gateModel: true });
  const { officeId, agentId } = await createOfficeAgent(platform, 'manual');
  await saveMap(platform, officeId, [
    mapItem('a1b2c3d4', 4, 5, { name: 'Front counter', type: 'counter', agentId, interactive: true }),
    mapItem('a2b2c3d4', 6, 5, { name: 'Other desk', type: 'desk', agentId: 'agent_other', interactive: false }),
  ]);
  const mapFile = path.join(platform.dataDir, 'maps', `${officeId}.json`);
  const mapBefore = fs.readFileSync(mapFile, 'utf8');

  const taskRes = await api(platform, '/api/tasks', {
    method: 'POST',
    payload: { name: 'Serve the counter', goal: 'Say hello.', agentId },
  });
  assert.equal(taskRes.status, 201, JSON.stringify(taskRes.json));
  const taskId = taskRes.json.task.id;
  const agentsBefore = await api(platform, '/api/agents');
  const tasksBefore = await api(platform, '/api/tasks');

  const started = await api(platform, `/api/tasks/${taskId}/run`, { method: 'POST', payload: {} });
  assert.equal(started.status, 202, JSON.stringify(started.json));
  const runId = started.json.run_id;
  assert.ok(runId, 'start returned a run id');

  await waitFor(() => platform.logText().includes(`station claim for ${runId}:`), 5000, 'claim log line');

  const detail = await api(platform, `/api/runs/${runId}`);
  assert.equal(detail.status, 200);
  const station = detail.json.run.station;
  assert.deepEqual(station, {
    officeId,
    itemId: 'a1b2c3d4',
    name: 'Front counter',
    type: 'counter',
    interactive: true,
    claimedAt: station.claimedAt,
  });
  assert.deepEqual(Object.keys(station), ['officeId', 'itemId', 'name', 'type', 'interactive', 'claimedAt']);
  assert.ok(!Number.isNaN(Date.parse(station.claimedAt)), 'claimedAt is an ISO timestamp');

  const state = await api(platform, '/api/state');
  assert.equal(state.status, 200);
  const summary = state.json.runs.find((run) => run.id === runId);
  assert.ok(summary, 'run is in state');
  assert.deepEqual(summary.station, station, 'state carries the same small snapshot');
  assert.equal(Object.hasOwn(state.json, 'map'), false, 'state has no map document');
  assert.equal(Object.hasOwn(state.json, 'maps'), false, 'state has no map list');
  assert.equal(Object.hasOwn(state.json, 'items'), false, 'state has no map items');
  assert.equal(JSON.stringify(state.json).includes('"layer":"props"'), false, 'no map item leaks into state');
  assert.equal(JSON.stringify(state.json).includes('a2b2c3d4'), false, 'other map items do not leak into state');

  assert.equal(fs.readFileSync(mapFile, 'utf8'), mapBefore, 'claim did not change the map file');
  const agentsAfter = await api(platform, '/api/agents');
  assert.deepEqual(agentsAfter.json.agents, agentsBefore.json.agents, 'claim did not change any agent record');
  const tasksAfter = await api(platform, '/api/tasks');
  const beforeTask = tasksBefore.json.tasks.find((task) => task.id === taskId);
  const afterTask = tasksAfter.json.tasks.find((task) => task.id === taskId);
  for (const key of ['name', 'goal', 'agentId', 'provider', 'model', 'baseUrl', 'everyMinutes', 'enabled', 'maxSteps', 'effort', 'nextTaskId', 'departmentId']) {
    assert.deepEqual(afterTask[key], beforeTask[key], `claim did not change task ${key}`);
  }

  const log = platform.logText();
  assert.equal((log.match(new RegExp(`station claim for ${runId}:`, 'g')) || []).length, 1, 'exactly one claim log line');
  assert.ok(log.includes(`station claim for ${runId}: Front counter (a1b2c3d4) in ${officeId}`), log);

  // A second run of the same agent while the first is live queues and carries
  // the same station snapshot; a claim is not a lock.
  const queuedStart = await api(platform, `/api/tasks/${taskId}/run`, { method: 'POST', payload: {} });
  assert.equal(queuedStart.status, 202, JSON.stringify(queuedStart.json));
  assert.equal(queuedStart.json.status, 'queued', 'the second run waits for the run limit');
  const secondId = queuedStart.json.run_id;
  const secondDetail = await api(platform, `/api/runs/${secondId}`);
  assert.deepEqual(
    secondDetail.json.run.station,
    { ...station, claimedAt: secondDetail.json.run.station.claimedAt },
    'two runs of one agent may carry the same station',
  );
  assert.equal((platform.logText().match(new RegExp(`station claim for ${runId}:`, 'g')) || []).length, 1, 'the first run still logged once');
  assert.equal((platform.logText().match(new RegExp(`station claim for ${secondId}:`, 'g')) || []).length, 1, 'the queued run logs once');

  // The owner renames the station, then deletes it. Both runs keep their snapshots.
  await saveMap(platform, officeId, [
    mapItem('a1b2c3d4', 4, 5, { name: 'Renamed counter', type: 'counter', agentId, interactive: true }),
  ]);
  const renamed = await api(platform, `/api/runs/${runId}`);
  assert.equal(renamed.json.run.station.name, 'Front counter', 'rename does not rewrite the run snapshot');
  await saveMap(platform, officeId, []);
  const deleted = await api(platform, `/api/runs/${runId}`);
  assert.deepEqual(deleted.json.run.station, station, 'deleting the station keeps the earlier snapshot');
  const secondAfterDelete = await api(platform, `/api/runs/${secondId}`);
  assert.deepEqual(secondAfterDelete.json.run.station, secondDetail.json.run.station, 'the queued run keeps its snapshot too');

  platform.releaseModel();
  const done = await waitSettled(platform, runId);
  assert.equal(done.status, 'completed', JSON.stringify(done.error));
  const secondDone = await waitSettled(platform, secondId);
  assert.equal(secondDone.status, 'completed', JSON.stringify(secondDone.error));
  assert.deepEqual(secondDone.station, secondDetail.json.run.station);
});

test('office run claim: missing map, no station, duplicates and corrupt map skip the claim and continue', async (t) => {
  const platform = await startPlatform(t);

  async function runScenario(label, { items, corrupt = false } = {}) {
    const { officeId, agentId } = await createOfficeAgent(platform, label);
    const mapFile = path.join(platform.dataDir, 'maps', `${officeId}.json`);
    const builtItems = typeof items === 'function' ? items(agentId) : items;
    if (builtItems) await saveMap(platform, officeId, builtItems);
    if (corrupt) {
      fs.mkdirSync(path.dirname(mapFile), { recursive: true });
      fs.writeFileSync(mapFile, '{not json');
    }
    const mapBefore = fs.existsSync(mapFile) ? fs.readFileSync(mapFile, 'utf8') : null;
    const res = await api(platform, '/api/runs', {
      method: 'POST',
      payload: { goal: `Say hello for ${label}`, agentId },
    });
    assert.equal(res.status, 202, JSON.stringify(res.json));
    const runId = res.json.run_id;
    const done = await waitSettled(platform, runId);
    return { officeId, agentId, mapFile, mapBefore, runId, done };
  }

  const noStation = await runScenario('no station', {
    items: [mapItem('b1b2c3d4', 2, 2, { name: 'Unassigned counter', type: 'counter', interactive: true })],
  });
  assert.equal(noStation.done.station, undefined, 'no station gives no snapshot');
  assert.equal(fs.readFileSync(noStation.mapFile, 'utf8'), noStation.mapBefore, 'no-station read did not change the map');

  const missing = await runScenario('missing map');
  assert.equal(missing.done.station, undefined, 'missing map gives no snapshot');
  assert.equal(fs.existsSync(missing.mapFile), false, 'missing map is not created');

  const duplicate = await runScenario('duplicate', {
    items: (agentId) => [
      mapItem('c1b2c3d4', 2, 2, { name: 'Desk one', type: 'desk', agentId }),
      mapItem('c2b2c3d4', 3, 3, { name: 'Desk two', type: 'desk', agentId }),
    ],
  });
  assert.equal(duplicate.done.station, undefined, 'duplicate assignment gives no snapshot');
  assert.equal(fs.readFileSync(duplicate.mapFile, 'utf8'), duplicate.mapBefore, 'duplicate read did not change the map');

  const corrupt = await runScenario('corrupt', { corrupt: true });
  assert.equal(corrupt.done.station, undefined, 'corrupt map gives no snapshot');
  assert.equal(fs.readFileSync(corrupt.mapFile, 'utf8'), '{not json', 'the corrupt original file is unchanged');
  const mapFiles = fs.readdirSync(path.dirname(corrupt.mapFile));
  assert.ok(
    mapFiles.some((name) => name.startsWith(`${corrupt.officeId}.json.corrupt-`)),
    'the existing corrupt copy behavior is preserved',
  );

  const log = platform.logText();
  const expected = [
    [noStation, `none (no station in ${noStation.officeId})`],
    [missing, `none (no map in ${missing.officeId})`],
    [duplicate, `none (duplicate assignment in ${duplicate.officeId})`],
  ];
  for (const [row, phrase] of expected) {
    assert.equal((log.match(new RegExp(`station claim for ${row.runId}:`, 'g')) || []).length, 1, `one log line for ${row.runId}`);
    assert.ok(log.includes(`station claim for ${row.runId}: ${phrase}`), `expected ${phrase} in ${log}`);
  }
  assert.equal((log.match(new RegExp(`station claim for ${corrupt.runId}:`, 'g')) || []).length, 1, 'one log line for corrupt run');
  assert.match(log, new RegExp(`station claim for ${corrupt.runId}: none \\(The map file for this office is unreadable`));

  const state = await api(platform, '/api/state');
  assert.equal(state.status, 200);
  for (const row of [noStation, missing, duplicate, corrupt]) {
    const summary = state.json.runs.find((run) => run.id === row.runId);
    assert.ok(summary, `state summary for ${row.runId}`);
    assert.equal(summary.station, null, `state summary has null station for ${row.runId}`);
  }
  assert.equal(Object.hasOwn(state.json, 'map'), false, 'state still carries no map');
});
