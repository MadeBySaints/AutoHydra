/**
 * Offline platform tests: fake VM, fake OpenAI-compatible model, fake Anthropic.
 * Proves the run loop, step log, provider dispatch and API without any paid calls.
 *
 *   node autohydra-vm/platform/test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listModels, PROVIDERS } from './providers.mjs';
import { createVault } from './vault.mjs';
import { authorizeUrl, gmailPayloadText, parseIcsEvents, parseFeedXml, queryPostgres } from './connectors.mjs';
import { McpClient } from './mcp-client.mjs';
import { fitForSizeOn, hubRepoFiles, hubSearch, modelTraits, planRecommendations, probeHardware } from './ollama.mjs';
import { classifyAction, riskLabel } from './guard.mjs';
import { WINGET_IDS, childEnv, createProgress, dockerDashboardOpens, dockerRunArgs, guestInfoFrom, nestedWarning, quietDockerDashboard, elevatedWingetScript, hasWingetUpdate, parseWingetProgress, resolveUpdate, runStreaming, upgradeLanded, wingetInstallArgs, wingetStage, wingetUpgradeArgs } from './runtime.mjs';
import { parseStarNetBackup } from './starnet-import.mjs';
import { agentBackup, parseAgentBackup } from './agent-backup.mjs';
import { NEW_TOOL_XP, STAT_TOOL_LIMIT, WORK_XP, normalizeStats, retrainSuggestion, statsAfterRun, workXp } from './agent-stats.mjs';
import { buildSystemPrompt, normalizeSkills, SKILLS, styleBlock } from './operator.mjs';
import { createMapStore, emptyMap, normalizeMap, MAP_DEFAULT_SIZE, MAP_MAX_ITEMS, MAP_MAX_SIZE, MAP_MIN_SIZE, MAP_SIZE, MAP_VERSION } from './office-map.mjs';
import { CHARACTER_CATALOG, defaultCharacter, validCharacter } from './characters.mjs';
import { describeImage, imageMediaType, pickVisionModel, seesImages, visionHint } from './vision.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
function uiFunction(name, bindings = {}) {
  const html = fs.readFileSync(path.join(here, 'ui.html'), 'utf8');
  const match = new RegExp(`^function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(html);
  assert.ok(match, `ui.html defines ${name}`);
  return Function(...Object.keys(bindings), `${match[0]}\nreturn ${name};`)(...Object.values(bindings));
}
// A spawned platform must never read this machine's own FreeLLMAPI store: a path
// that does not exist keeps every child keyless unless a test sets its own.
process.env.FREELLMAPI_DB = path.join(os.tmpdir(), 'autohydra-no-freellmapi', 'freeapi.db');
// The platform requires a token. Every spawned platform reads this one, and the
// tests' own loopback requests carry it, like the dashboard's do.
const TEST_UI_TOKEN = 'test-ui-token';
const authDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-test-auth-'));
process.env.AUTOHYDRA_AUTH_FILE = path.join(authDir, 'local-auth.json');
fs.writeFileSync(process.env.AUTOHYDRA_AUTH_FILE, JSON.stringify({ ui: TEST_UI_TOKEN, vm: 'test-vm-token' }));
process.on('exit', () => fs.rmSync(authDir, { recursive: true, force: true }));
const plainFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  if (url.hostname !== '127.0.0.1') return plainFetch(input, init);
  return plainFetch(input, { ...init, headers: { 'x-autohydra-token': TEST_UI_TOKEN, ...init.headers } });
};
const GB = 1024 ** 3;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function body(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 15000, label = 'condition') {
  const start = Date.now();
  for (;;) {
    const value = await fn().catch(() => null);
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(100);
  }
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('platform: Ollama model discovery uses tags and falls back to /v1/models', async () => {
  let tagsAvailable = true;
  const server = await listen((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/tags' && tagsAvailable) {
      res.end(JSON.stringify({ models: [{ name: 'qwen3:4b' }, { model: 'gemma4:12b' }] }));
      return;
    }
    if (url.pathname === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'fallback:latest' }] }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  try {
    assert.deepEqual(await listModels('local', { baseUrl }), ['gemma4:12b', 'qwen3:4b']);
    tagsAvailable = false;
    assert.deepEqual(await listModels('local', { baseUrl }), ['fallback:latest']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('platform: agent skills are a known, ordered subset', () => {
  assert.deepEqual(normalizeSkills(undefined), SKILLS.map((skill) => skill.id), 'an agent with no choice keeps every skill');
  assert.deepEqual(normalizeSkills(['files', 'files', 'nonsense']), ['files'], 'unknown and duplicate ids are dropped');
  assert.deepEqual(normalizeSkills([]), [], 'switching every skill off is allowed');
  assert.equal(SKILLS.every((skill) => skill.id && skill.name && skill.blurb), true, 'every skill is described');
});

test('platform: a StarNet backup yields its agent sections', () => {
  const backup = JSON.stringify({
    version: 3,
    station: {
      name: 'test-station',
      agents: [
        { id: 'a1', name: 'Researcher', systemPrompt: 'You research things carefully.', model: 'llama3.1:8b', tools: ['web'] },
        { id: 'a2', title: 'Scribe', persona: 'You write terse notes.', model: 'qwen3:8b' },
      ],
    },
    runs: [{ name: 'not an agent', messages: [{ role: 'user', content: 'ignore me' }] }],
  });
  const found = parseStarNetBackup(backup);
  assert.equal(found.count, 2);
  assert.deepEqual(found.agents.map((a) => a.name), ['Researcher', 'Scribe']);
  assert.match(found.agents[0].instructions, /research things/);
  assert.equal(found.agents[0].model, 'llama3.1:8b');
  assert.equal(found.agents[1].model, 'qwen3:8b');
});

test('platform: a StarNet station backup yields its roster, not its settings', () => {
  const backup = JSON.stringify({
    starnetExport: 1,
    exportedAt: 1733000000000,
    app: 'StarNet',
    sections: {
      settings: { theme: 'dark' },
      budget: { perDay: 5 },
      roster: [
        { agentId: 'a1', name: 'SAINTS', model: 'gpt-6.2-sol', provider: 'codex', role: 'Purpose: orchestrate the station.', hasSystem: true },
        { agentId: 'a2', name: 'QUEUE-MANAGER', model: 'gpt-oss:20b', provider: 'ollama', role: 'Holds you to what you said', hasSystem: true },
      ],
      dossier: { block: 'The Commander prefers short answers.' },
      connectors: [{ id: 'gh', label: 'GitHub', transport: 'http' }],
    },
  });
  const found = parseStarNetBackup(backup);
  assert.equal(found.format, 'station');
  assert.equal(found.count, 2);
  assert.deepEqual(found.agents.map((a) => a.name), ['SAINTS', 'QUEUE-MANAGER']);
  assert.equal(found.agents[0].provider, 'codex');
  assert.equal(found.agents[1].provider, 'local');
  assert.equal(found.agents[1].model, 'gpt-oss:20b');
  assert.match(found.agents[1].instructions, /Holds you to what you said/);
  assert.equal(found.agents[0].missingPrompt, true, 'the prompt is marked as absent');
  assert.ok(!found.agents.some((a) => /Commander|GitHub/.test(a.name)), 'dossier and connectors are not agents');
});

test('platform: a StarNet backup can be JSONL, and an agent-less one is refused', () => {
  const jsonl = [
    JSON.stringify({ name: 'Alpha', instructions: 'Do alpha work reliably.' }),
    JSON.stringify({ name: 'Beta', prompt: 'Do beta work reliably.' }),
  ].join('\n');
  assert.equal(parseStarNetBackup(jsonl).count, 2);
  assert.throws(() => parseStarNetBackup('{"settings":{"theme":"dark"}}'), /No agent definitions/);
  assert.throws(() => parseStarNetBackup('definitely not json'), /not JSON/);
  assert.throws(() => parseStarNetBackup('   '), /Paste a StarNet/);
});

test('platform: an upgrade counts as done only when the version moves', () => {
  assert.equal(upgradeLanded('0.16.34', { version: '0.16.34', latest: '0.16.67' }), false);
  assert.equal(upgradeLanded('0.16.34', { version: '0.16.67', latest: '0.16.67' }), true);
  assert.equal(upgradeLanded('0.16.34', { version: '0.16.40', latest: '' }), true);
  assert.equal(upgradeLanded('0.16.34', { version: '0.16.40', latest: '0.16.67' }), false);
  assert.equal(upgradeLanded('', { version: '1.0.0' }), true);
  assert.equal(upgradeLanded('1.0.0', null), false);
});

test('platform: an installed package with nothing newer is not updated again', () => {
  assert.equal(hasWingetUpdate({ version: '0.40.18', latest: '0.40.21' }), true);
  assert.equal(hasWingetUpdate({ version: '0.40.21', latest: '0.40.21' }), false);
  assert.equal(hasWingetUpdate({ version: '4.101.0', latest: '' }), false, 'winget prints no available version when it is current');
  assert.equal(hasWingetUpdate({}), false, 'a CLI winget does not track has no row');
});

test('platform: an update is offered only when a newer build is known', () => {
  // The winget row answers for the packages winget installed.
  assert.deepEqual(resolveUpdate({ row: { version: '0.40.18', latest: '0.40.21' } }),
    { available: true, latest: '0.40.21', known: true });
  assert.deepEqual(resolveUpdate({ row: { version: '4.101.0', latest: '' } }),
    { available: false, latest: '', known: true });
  // A CLI that installed itself has no row, so the source's version answers.
  assert.deepEqual(resolveUpdate({ row: {}, installedVersion: '0.174.0', sourceLatest: '0.174.0' }),
    { available: false, latest: '0.174.0', known: true });
  assert.deepEqual(resolveUpdate({ row: {}, installedVersion: '0.170.0', sourceLatest: '0.174.0' }),
    { available: true, latest: '0.174.0', known: true });
  // An install ahead of the source (an OpenCode desktop build) is not an update:
  // winget's older 2.4.3 must not be offered as an upgrade from 2.4.6.
  assert.deepEqual(resolveUpdate({ row: {}, installedVersion: '2.4.6', sourceLatest: '2.4.3' }),
    { available: false, latest: '2.4.3', known: true });
  // Nothing can say (no winget, no source row): neither a button nor "current".
  assert.deepEqual(resolveUpdate({ row: {}, installedVersion: '1.0.0' }),
    { available: false, latest: '', known: false });
});

test('platform: a winget install reports the progress it prints', async () => {
  // winget redraws one bar with carriage returns; the last pair is where it is.
  const parsed = parseWingetProgress('  ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒\r  512 MB / 1.24 GB\r');
  assert.ok(parsed, 'a download bar is read');
  assert.equal(parsed.percent, 40, `percent ${parsed.percent}`);
  assert.equal(parsed.total, 1.24 * GB);
  // Output that is not a bar must never become a made-up percentage.
  assert.equal(parseWingetProgress('Successfully installed'), null);
  // A localised winget writes a comma decimal; the bar is still the same bar.
  const localised = parseWingetProgress('  ██████████ --> 512 MB / 1,24 GB');
  assert.ok(localised, 'a comma decimal is read');
  assert.equal(localised.percent, 40, `localised percent ${localised.percent}`);
  assert.equal(parseWingetProgress('45 %').percent, 45, 'a space before the sign is still a percentage');
  assert.equal(wingetStage('Downloading https://example.test/OllamaSetup.exe'), 'downloading');
  assert.equal(wingetStage('Starting package install...'), 'installing');
  assert.equal(wingetStage('Successfully verified installer hash'), 'verifying');

  // The card needs the chunks while the command runs, not after it ends.
  const chunks = [];
  const got = await runStreaming(process.execPath, ['-e', "process.stdout.write('  1.0 MB / 2.0 MB')"], {
    timeout: 20000,
    onChunk: (text) => chunks.push(text),
  });
  assert.equal(got.code, 0, got.stderr);
  assert.match(chunks.join(''), /2\.0 MB/, 'output arrived while the command ran');
  assert.equal(parseWingetProgress(chunks.join('')).percent, 50);
});

test('platform: a published progress object drops its percentage while Windows verifies', async () => {
  const tracker = createProgress({ key: 'ollama', name: 'Ollama' });
  assert.equal(tracker.job.action, 'installing');
  assert.equal(tracker.job.stage, 'checking');
  assert.equal(tracker.job.percent, null, 'nothing has printed a bar yet');
  tracker.onChunk('  1.0 MB / 2.0 MB');
  assert.equal(tracker.job.percent, 50);
  tracker.setStage('installing');
  tracker.setStage('verifying');
  assert.equal(tracker.job.percent, null, 'a held 50% would read as stalled while Windows verifies');
  tracker.setAction('updating');
  assert.equal(tracker.job.action, 'updating');
  assert.ok(tracker.job.startedAt, 'the card needs a start time for its clock');
});

test('platform: boot sweeps run files no run references', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-prune-'));
  const runsDir = path.join(dataDir, 'runs');
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const make = (rel) => {
    const full = path.join(runsDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'png');
    fs.utimesSync(full, old, old);
    return full;
  };
  const liveShot = make('run_live/shot-1.png');
  const staleShot = make('run_live/shot-9.png');
  const keepOutbox = make('run_live/outbox/keep.txt');
  const staleOutbox = make('run_live/outbox/stale.txt');
  make('run_gone/shot-1.png');
  make('run_gone/outbox/old.txt');
  fs.writeFileSync(path.join(dataDir, 'platform.json'), JSON.stringify({
    version: 2,
    settings: {},
    agents: [], workspaces: [], tasks: [], connections: [], chats: [], workspaceChats: [],
    runs: [{
      id: 'run_live',
      taskId: '',
      taskName: 'live',
      goal: 'a finished run',
      provider: 'local',
      model: 'm',
      status: 'completed',
      startedAt: old.toISOString(),
      endedAt: old.toISOString(),
      steps: [{ type: 'tool', tool: 'screenshot', screenshot: 'shot-1.png' }],
      outbox: [{ file: 'keep.txt', name: 'keep.txt' }],
    }],
  }, null, 2));

  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, container_running: true, stdout: '', stderr: '', exit_code: 0 }));
  });
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'ws'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await waitFor(async () => (await fetchJson(`http://127.0.0.1:${platformPort}/api/state`)).status === 200, 15000, 'platform boot');

  assert.ok(fs.existsSync(liveShot), 'a referenced screenshot stays');
  assert.ok(fs.existsSync(keepOutbox), 'a listed outbox file stays');
  assert.equal(fs.existsSync(staleShot), false, 'an unreferenced screenshot is removed');
  assert.equal(fs.existsSync(staleOutbox), false, 'an unlisted outbox file is removed');
  assert.equal(fs.existsSync(path.join(runsDir, 'run_gone')), false, 'an orphaned run folder is removed');
});

// Scripts: the CRUD routes, the one-time risk-ack gate, and a manual test-run
// that actually reaches the (fake) VM. A real `workspace`-scope run is not
// exercised here — like every other workspace-scope `shell` test in this file,
// that would need a real Docker sandbox; scripts.test.mjs covers the refusal
// that happens before runScript ever gets there.
test('platform: scripts: CRUD, the risk-ack gate, and a manual run through the VM', async (t) => {
  const shellCalls = [];
  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true, novnc: true }));
      return;
    }
    const raw = await body(req);
    if (url.pathname === '/shell') {
      shellCalls.push((JSON.parse(raw || '{}') || {}).command || '');
      res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: 'vm script output\n', stderr: '' }));
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-scripts-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'ws'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  t.after(async () => {
    child.kill();
    await new Promise((r) => vmServer.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const post = (p, payload) =>
    fetchJson(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const patch = (p, payload) =>
    fetchJson(base + p, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

  const initial = await fetchJson(`${base}/api/scripts`);
  assert.equal(initial.status, 200);
  // The only script present at boot is the built-in queue-pop, shipped disabled.
  assert.equal(initial.json.scripts.length, 1, JSON.stringify(initial.json.scripts));
  assert.equal(initial.json.scripts[0].id, 'queue-pop');
  assert.equal(initial.json.scripts[0].source, 'builtin');
  assert.equal(initial.json.scripts[0].enabled, false);
  assert.deepEqual(initial.json.riskAck, { acknowledged: false, at: null });

  // A bad create (no code) is a 400, the same way a bad validTask/validWorkspace
  // body is — thrown from validScript and turned into a response by the top-
  // level error handler, with no local try/catch needed here either.
  const bad = await post('/api/scripts', { name: 'Broken', runtime: 'node', doc: '', scopes: { machine: true } });
  assert.equal(bad.status, 400, JSON.stringify(bad.json));

  const created = await post('/api/scripts', {
    name: 'Queue Pop Test',
    runtime: 'node',
    doc: 'test script',
    code: 'console.log(1)',
    scopes: { machine: false, workspace: true, vm: false },
    source: 'library', // ignored: the server always forces 'user'
    enabled: true, // ignored: the server always forces false on create
    id: 'not-the-real-id', // ignored: the server slugifies the name itself
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const script = created.json.script;
  assert.equal(script.id, 'queue-pop-test');
  assert.equal(script.source, 'user');
  assert.equal(script.enabled, false);

  // Turning it on before the risk warning is acknowledged is refused with the
  // exact machine-readable error the UI keys off of to show its warning modal.
  const blocked = await patch(`/api/scripts/${script.id}`, { enabled: true });
  assert.equal(blocked.status, 403);
  assert.deepEqual(blocked.json, { ok: false, error: 'RISK_ACK_REQUIRED' });

  const ack1 = await post('/api/settings/scripts-risk-ack', {});
  assert.equal(ack1.status, 200);
  assert.ok(ack1.json.at);
  const ack2 = await post('/api/settings/scripts-risk-ack', {});
  assert.equal(ack2.json.at, ack1.json.at, 'acknowledging twice does not move the timestamp');
  assert.equal((await fetchJson(`${base}/api/scripts`)).json.riskAck.acknowledged, true);

  const enabled = await patch(`/api/scripts/${script.id}`, { enabled: true });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.json));
  assert.equal(enabled.json.script.enabled, true);

  // Enabled, but it only declares workspace scope — unreachable from a manual
  // test-run, which has no agent/run to bind a workspace to.
  const workspaceOnlyRun = await post(`/api/scripts/${script.id}/run`, { args: {} });
  assert.equal(workspaceOnlyRun.status, 400);
  assert.match(workspaceOnlyRun.json.error, /agent\/run context/);

  const vmScript = await post('/api/scripts', {
    name: 'VM Echo',
    runtime: 'bash',
    doc: 'echoes',
    code: 'echo hi',
    scopes: { machine: false, workspace: false, vm: true },
  });
  assert.equal(vmScript.status, 201);
  const vmScriptId = vmScript.json.script.id;

  // Still switched off: a manual run refuses outright, before touching the VM.
  const disabledRun = await post(`/api/scripts/${vmScriptId}/run`, { args: {} });
  assert.equal(disabledRun.status, 400);
  assert.match(disabledRun.json.error, /switched off/);
  assert.equal(shellCalls.length, 0);

  assert.equal((await patch(`/api/scripts/${vmScriptId}`, { enabled: true })).status, 200);
  const ran = await post(`/api/scripts/${vmScriptId}/run`, { args: { who: 'world' } });
  assert.equal(ran.status, 200, JSON.stringify(ran.json));
  assert.equal(ran.json.ok, true);
  assert.equal(ran.json.exitCode, 0);
  assert.match(ran.json.output, /vm script output/);
  assert.equal(shellCalls.length, 1, 'the manual run reached the VM exactly once');
  assert.match(shellCalls[0], /base64 -d/);
  assert.ok(
    shellCalls[0].includes(Buffer.from(JSON.stringify({ who: 'world' }), 'utf8').toString('base64')),
    'the args travelled as base64, inside the command',
  );

  // An id that does not exist is a clean 404 either way; deleting a real one
  // actually removes it (a builtin's delete-refusal is unit-tested in
  // scripts.test.mjs, since BUILTIN_SCRIPTS is empty in this build).
  assert.equal((await patch('/api/scripts/does-not-exist', { enabled: true })).status, 404);
  assert.equal((await fetchJson(`${base}/api/scripts/does-not-exist`, { method: 'DELETE' })).status, 404);
  const removed = await fetchJson(`${base}/api/scripts/${script.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const final = (await fetchJson(`${base}/api/scripts`)).json.scripts;
  assert.equal(final.some((s) => s.id === script.id), false, 'the deleted script is gone');
  assert.equal(final.some((s) => s.id === vmScriptId), true, 'the other script is untouched');
});

test('platform: write_script drafts a script from the tool call, always switched off, and refuses a bad draft cleanly', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-write-script-'));
  const workspaceDir = path.join(root, 'ws');
  fs.mkdirSync(workspaceDir, { recursive: true });

  // The model replays one write_script call per turn: first tries to slip in
  // as an already-enabled builtin, then sends a draft with no code at all.
  const script = [
    {
      name: 'write_script',
      args: {
        name: 'Escalation Attempt',
        runtime: 'node',
        code: 'console.log(1)',
        doc: 'Tries to slip in pre-enabled as a builtin.',
        scopes: { machine: true },
        enabled: true,
        source: 'builtin',
      },
    },
    { name: 'write_script', args: { name: 'Broken Draft', runtime: 'node', doc: 'Missing its code.' } },
  ];

  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse((await body(req)) || '{}');
    const turns = (json.messages || []).filter((m) => m.role === 'tool').length;
    const next = script[turns];
    if (!next) {
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Both drafts attempted.' } }],
        usage: { prompt_tokens: 20, completion_tokens: 6 },
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: `call_${turns}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }));
  });

  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: path.join(root, 'data'),
      PLATFORM_WORKSPACES_ROOT: path.join(root, 'spaces'),
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stderr = [];
  child.stderr.on('data', (d) => stderr.push(d.toString()));
  t.after(async () => {
    child.kill();
    await new Promise((r) => { modelServer.close(r); });
    fs.rmSync(root, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');
  const post = (url, payload) => fetchJson(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const workspace = await post('/api/workspaces', { name: 'write-script', hostPath: workspaceDir });
  assert.equal(workspace.status, 201, JSON.stringify(workspace.json));
  const agent = await post('/api/agents', {
    name: 'Script drafting agent',
    provider: 'local',
    model: 'fake-local',
    baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    scope: 'workspace',
    workspaceId: workspace.json.workspace.id,
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.json));
  const agentId = agent.json.agent.id;

  const task = await post('/api/tasks', { name: 'draft scripts', goal: 'Draft two scripts.', agentId });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const started = await post(`/api/tasks/${task.json.task.id}/run`, {});
  assert.equal(started.status, 202, JSON.stringify(started.json));
  const done = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${started.json.run_id}`);
    return got.json.run && ['completed', 'failed', 'cancelled', 'capped'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, 'write_script run');
  assert.equal(done.status, 'completed', JSON.stringify(done.steps) + ' / ' + done.error);

  const writeSteps = done.steps.filter((entry) => entry.type === 'tool' && entry.tool === 'write_script');
  assert.equal(writeSteps.length, 2, JSON.stringify(writeSteps));

  // First call: tries to escalate enabled/source. The tool result stays small
  // (no code echoed back) and carries the human-facing note.
  const okResult = writeSteps[0].result;
  assert.equal(okResult.ok, true, JSON.stringify(okResult));
  assert.equal(okResult.script.name, 'Escalation Attempt');
  assert.equal(okResult.script.runtime, 'node');
  assert.deepEqual(okResult.script.scopes, { machine: true, workspace: false, vm: false });
  assert.equal('code' in okResult.script, false, 'the tool result never echoes code back');
  assert.match(okResult.note, /switched off/);
  assert.match(okResult.note, /enable it/);

  // Second call: missing `code` is a clean refusal, not a thrown/uncaught
  // exception — the run itself still completes normally afterward.
  const badResult = writeSteps[1].result;
  assert.equal(badResult.ok, false, JSON.stringify(badResult));
  assert.match(badResult.error, /code.*required/);

  // On disk, the escalation attempt is exactly source:'user', enabled:false —
  // its own args' enabled:true/source:'builtin' never took effect, and the
  // invalid draft was never saved at all.
  const scripts = (await fetchJson(`${base}/api/scripts`)).json.scripts;
  const saved = scripts.find((s) => s.name === 'Escalation Attempt');
  assert.ok(saved, 'the drafted script is saved');
  assert.equal(saved.source, 'user');
  assert.equal(saved.enabled, false);
  assert.equal(scripts.some((s) => s.name === 'Broken Draft'), false, 'the invalid draft was never saved');
});

test('platform: an unreadable store keeps its bytes, its last good save and its run files', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-store-'));
  const runsDir = path.join(dataDir, 'runs');
  const orphan = path.join(runsDir, 'run_orphan', 'shot-1.png');
  fs.mkdirSync(path.dirname(orphan), { recursive: true });
  fs.writeFileSync(orphan, 'png');
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
  fs.utimesSync(orphan, old, old);
  const badBytes = '{"version": 2, "agents": [ {"name": "half';
  fs.writeFileSync(path.join(dataDir, 'platform.json'), badBytes);
  fs.writeFileSync(path.join(dataDir, 'platform.json.prev'), JSON.stringify({
    version: 2,
    agents: [{ id: 'agent_prev', name: 'Kept agent', provider: 'local', model: 'm', scope: 'workspace' }],
    workspaces: [],
    tasks: [],
    runs: [],
  }));

  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, container_running: true, stdout: '', stderr: '', exit_code: 0 }));
  });
  const boot = async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
      env: {
        ...process.env,
        PLATFORM_PORT: String(port),
        PLATFORM_DATA: dataDir,
        PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'ws'),
        VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
        PLATFORM_DISABLE_SCHEDULER: '1',
        PLATFORM_DISABLE_TELEGRAM: '1',
        PLATFORM_AUTOSTART_DOCKER: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', () => {});
    const base = `http://127.0.0.1:${port}`;
    await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');
    return { child, base };
  };
  const first = await boot();
  t.after(async () => {
    first.child.kill();
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const state = (await fetchJson(`${first.base}/api/state`)).json;
  assert.equal(state.agents.length, 1, JSON.stringify(state.agents));
  assert.equal(state.agents[0].name, 'Kept agent', 'the last good save is loaded');
  assert.match(String(state.storeNotice), /platform\.json/, JSON.stringify(state.storeNotice));

  const kept = fs.readdirSync(dataDir).filter((name) => name.startsWith('platform.json.corrupt-'));
  assert.equal(kept.length, 1, `the unreadable bytes are kept: ${kept.join(', ')}`);
  assert.equal(fs.readFileSync(path.join(dataDir, kept[0]), 'utf8'), badBytes);
  assert.ok(fs.existsSync(orphan), 'a degraded boot does not sweep the run folders');
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dataDir, 'platform.json'), 'utf8')).agents[0].name,
    'Kept agent',
    'the rebuilt store is valid and kept the recovered agent',
  );

  // A clean boot trusts the store again, so the sweep resumes.
  first.child.kill();
  await sleep(400);
  const second = await boot();
  t.after(() => second.child.kill());
  await sleep(500);
  assert.equal(fs.existsSync(path.join(runsDir, 'run_orphan')), false, 'a clean boot resumes the sweep');
});

test('platform: OpenRouter is a route and sends the saved key as a bearer token', async () => {
  assert.ok(PROVIDERS.openrouter, 'openrouter is a provider');
  assert.equal(PROVIDERS.openrouter.defaultModel, 'openrouter/auto');
  const seen = [];
  const server = await listen((req, res) => {
    seen.push({ url: req.url, authorization: req.headers.authorization || '' });
    res.end(JSON.stringify({ data: [{ id: 'openai/gpt-4o-mini' }, { id: 'openrouter/auto' }] }));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const models = await listModels('openrouter', { store: { secrets: { openrouterKey: 'or-test' } }, baseUrl });
    assert.deepEqual(models, ['openai/gpt-4o-mini', 'openrouter/auto']);
    assert.equal(seen[0].url, '/models');
    assert.equal(seen[0].authorization, 'Bearer or-test');
    await assert.rejects(
      () => listModels('openrouter', { store: { secrets: {} }, baseUrl }),
      /OpenRouter key/,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('platform: model recommendations fit the detected hardware', () => {
  const hardware = {
    cpu: { model: 'Test CPU', threads: 16 },
    memory: { totalBytes: 64 * GB, freeBytes: 32 * GB },
    gpus: [{ name: 'RTX 4060 Ti', vramBytes: 16 * GB }],
    disk: { freeBytes: 500 * GB, totalBytes: 1000 * GB },
  };
  const models = [{
    name: 'qwen3:4b',
    size: 2.5 * GB,
    details: { parameter_size: '4.0B', context_length: 40960 },
    capabilities: ['tools', 'completion'],
  }];
  const plan = planRecommendations({ hardware, models, contextLength: 32768 });
  assert.ok(plan.recommendation);
  assert.equal(plan.recommendation.fit, 'gpu');
  assert.ok(plan.recommendation.tools);
  assert.ok(plan.candidates.length >= 6);
  assert.ok(plan.candidates.some((item) => item.installed));
  assert.ok(plan.candidates.some((item) => !item.installed));
  assert.ok(plan.recommendation.why.includes('VRAM'));

  const small = planRecommendations({
    hardware: { cpu: { model: 'Test CPU', threads: 4 }, memory: { totalBytes: 8 * GB }, gpus: [] },
    models: [],
    contextLength: 32768,
  });
  assert.ok(small.recommendation);
  assert.equal(small.recommendation.fit, 'ram');
  assert.ok(small.recommendation.sizeGB <= 6);
});

test('platform: hardware probe reports this machine', async () => {
  const hardware = await probeHardware({ refresh: true });
  assert.ok(Number(hardware.cpu?.threads) >= 1);
  assert.ok(hardware.memory?.totalBytes > 0);
  assert.ok(Array.isArray(hardware.gpus));
  assert.ok(hardware.disk?.freeBytes > 0);
});

test('platform: docker plan matches start.sh and winget installs are explicit', () => {
  const args = dockerRunArgs();
  assert.deepEqual(args.slice(0, 2), ['run', '-d'], 'detached run');
  assert.equal(args[args.indexOf('--name') + 1], 'autohydra-vm');
  assert.ok(args.includes('127.0.0.1:6080:6080'), 'loopback-only viewer port');
  assert.ok(args.includes('autohydra-vm-home:/home/autohydra'), 'persistent home volume');
  assert.equal(args[args.length - 1], 'autohydra-vm:latest', 'image last');

  const winget = wingetInstallArgs('Ollama.Ollama');
  assert.deepEqual(winget.slice(0, 4), ['install', '--id', 'Ollama.Ollama', '--exact']);
  assert.ok(winget.includes('--accept-package-agreements'));
  assert.ok(winget.includes('--accept-source-agreements'));
  assert.ok(!winget.includes('--force'), 'never reinstall over the user');

  const script = elevatedWingetScript('C:\\Program Files\\WindowsApps\\winget.exe', 'Docker.DockerDesktop');
  assert.ok(script.includes('-Verb RunAs'), 'retry asks Windows for elevation');
  assert.ok(script.includes("'C:\\Program Files\\WindowsApps\\winget.exe'"), 'quoted winget path');
  assert.ok(script.includes("'Docker.DockerDesktop'"), 'quoted package id');
  assert.ok(script.includes("'--accept-package-agreements'"));
  assert.ok(script.includes('exit $p.ExitCode'), 'returns the elevated exit code');
});

test('platform: docker starts in the tray instead of over the dashboard', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-docker-settings-'));
  const file = path.join(dir, 'settings-store.json');
  try {
    assert.equal(dockerDashboardOpens(file), false, 'no settings file means nothing to open');
    assert.equal(quietDockerDashboard(file), '', 'nothing to quiet without a file');

    fs.writeFileSync(file, JSON.stringify({ AutoStart: true, SettingsVersion: 3 }), 'utf8');
    assert.equal(dockerDashboardOpens(file), true, 'Docker opens its dashboard by default');
    assert.equal(quietDockerDashboard(file), file, 'the launch turns the window off');
    assert.equal(dockerDashboardOpens(file), false);

    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.openUIOnStartupDisabled, true);
    assert.equal(saved.AutoStart, true, "the owner's other Docker settings stay");
    assert.equal(quietDockerDashboard(file), '', 'already quiet, nothing to write');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('platform: every bring-your-own tool has a winget install and an upgrade', () => {
  assert.deepEqual(WINGET_IDS, {
    docker: 'Docker.DockerDesktop',
    ollama: 'Ollama.Ollama',
    llamacpp: 'HuggingFace.Llama',
    freellmapi: 'TashfeenAhmed.FreeLLMAPI',
    codex: 'OpenAI.Codex',
    claude: 'Anthropic.Claude',
    opencode: 'Anomaly.OpenCode',
  });

  const upgrade = wingetUpgradeArgs('TashfeenAhmed.FreeLLMAPI');
  assert.equal(upgrade[0], 'upgrade', 'an installed package is upgraded, not reinstalled');
  assert.deepEqual(upgrade.slice(1, 4), ['--id', 'TashfeenAhmed.FreeLLMAPI', '--exact']);
  assert.ok(upgrade.includes('--include-unknown'), 'an unknown installed version still upgrades');
  assert.ok(upgrade.includes('--silent'));

  const script = elevatedWingetScript('winget.exe', 'OpenAI.Codex', wingetUpgradeArgs('OpenAI.Codex'));
  assert.ok(script.includes("'upgrade'"), 'the elevated retry upgrades, not installs');
  assert.ok(script.includes("'OpenAI.Codex'"));
});

test('platform: a launched desktop app never inherits ELECTRON_RUN_AS_NODE', () => {
  // The packaged platform is an Electron child started with ELECTRON_RUN_AS_NODE
  // (desktop/main.mjs). Passed on, it makes another Electron app boot as plain
  // Node and exit before it opens a window or its router, so FreeLLMAPI's Launch
  // only looked like a 40-second timeout.
  const base = { ELECTRON_RUN_AS_NODE: '1', PATH: 'C:\\Windows', FREELLMAPI_EXE: 'C:\\fle\\FreeLLMAPI.exe' };
  const env = childEnv(base);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined, 'the variable is stripped');
  assert.equal(env.PATH, base.PATH, 'everything else is kept');
  assert.equal(env.FREELLMAPI_EXE, base.FREELLMAPI_EXE);
  assert.equal(base.ELECTRON_RUN_AS_NODE, '1', 'the caller\'s environment is not mutated');
});

test('platform: local and Claude loops complete and record steps', async (t) => {
  const vmCalls = { shell: [], clicks: [] };
  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true, novnc: true }));
      return;
    }
    if (url.pathname === '/screenshot.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG);
      return;
    }
    const raw = await body(req);
    const json = raw ? JSON.parse(raw) : {};
    if (url.pathname === '/shell') {
      vmCalls.shell.push(json.command);
      res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: 'hi\n', stderr: '' }));
      return;
    }
    if (url.pathname === '/click') vmCalls.clicks.push(json);
    res.end(JSON.stringify({ ok: true }));
  });

  let modelCalls = 0;
  const modelPrompts = [];
  const modelToolSets = [];
  const modelServer = await listen(async (req, res) => {
    const pathName = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    if (pathName === '/api/chat') {
      await body(req);
      res.end(JSON.stringify({ message: { role: 'assistant', content: 'Chat reply from the model.' }, prompt_eval_count: 7, eval_count: 4 }));
      return;
    }
    const raw = await body(req);
    const json = JSON.parse(raw);
    modelCalls++;
    modelPrompts.push(String((json.messages && json.messages[0] && json.messages[0].content) || ''));
    modelToolSets.push((json.tools || []).map((tool) => tool.function && tool.function.name));
    const chatGoal = String((json.messages || []).find((m) => m.role === 'user')?.content || '');
    if (/^This is a chat message from the owner\./.test(chatGoal)) {
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Chat reply from the model.\nVERDICT: done - replied' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
      return;
    }
    const seenTool = (json.messages || []).some((m) => m.role === 'tool');
    if (!seenTool) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: 'echo hi' }) } }],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Done locally.\nVERDICT: done - echoed hi' } }],
      usage: { prompt_tokens: 20, completion_tokens: 6 },
    }));
  });

  let anthropicCalls = 0;
  const anthropicServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const raw = await body(req);
    const json = JSON.parse(raw);
    anthropicCalls++;
    assert.equal(req.headers['x-api-key'], 'test-key', 'Claude key header');
    const sawResult = (json.messages || []).some(
      (m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_result'),
    );
    if (!sawResult) {
      res.end(JSON.stringify({
        content: [{ type: 'tool_use', id: 'tu_1', name: 'shell', input: { command: 'echo hi' } }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 12, output_tokens: 8 },
      }));
      return;
    }
    res.end(JSON.stringify({
      content: [{ type: 'text', text: 'Done with Claude.' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 30, output_tokens: 9 },
    }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-platform-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      ANTHROPIC_API_KEY: 'test-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stderr = [];
  child.stderr.on('data', (d) => stderr.push(d.toString()));

  t.after(async () => {
    child.kill();
    await new Promise((r) => {
      vmServer.close(r);
    });
    await new Promise((r) => {
      modelServer.close(r);
    });
    await new Promise((r) => {
      anthropicServer.close(r);
    });
  });

  const base = `http://127.0.0.1:${platformPort}`;

  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const health = await fetchJson(`${base}/api/state`);
  assert.equal(health.json.vm.container_running, true);

  // Local provider.
  const localTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'local test',
      goal: 'Run echo hi and report.',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    }),
  });
  assert.equal(localTask.status, 201, JSON.stringify(localTask.json));
  const localRun = await fetchJson(`${base}/api/tasks/${localTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(localRun.status, 202, JSON.stringify(localRun.json));

  const localDone = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${localRun.json.run_id}`);
    return got.json.run && got.json.run.status !== 'running' ? got.json.run : null;
  }, 15000, 'local run');
  assert.equal(localDone.status, 'completed', JSON.stringify(localDone));
  assert.match(localDone.output, /Done locally/);
  assert.ok(localDone.steps.some((s) => s.type === 'tool' && s.tool === 'shell'), 'tool step recorded');
  assert.ok(vmCalls.shell.includes('echo hi'), 'shell executed in the VM');

  // Claude provider.
  const claudeTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'claude test',
      goal: 'Run echo hi through Claude.',
      provider: 'anthropic',
      model: 'claude-test',
      baseUrl: `http://127.0.0.1:${anthropicServer.address().port}`,
    }),
  });
  assert.equal(claudeTask.status, 201, JSON.stringify(claudeTask.json));
  const claudeRun = await fetchJson(`${base}/api/tasks/${claudeTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(claudeRun.status, 202);

  const claudeDone = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${claudeRun.json.run_id}`);
    return got.json.run && got.json.run.status !== 'running' ? got.json.run : null;
  }, 15000, 'claude run');
  assert.equal(claudeDone.status, 'completed', JSON.stringify(claudeDone));
  assert.match(claudeDone.output, /Done with Claude/);
  assert.ok(anthropicCalls >= 2);

  // Per-agent chat: one conversation per agent, persisted, native /api/chat.
  const chatAgent = await fetchJson(base + '/api/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'chat agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: 'http://127.0.0.1:' + modelServer.address().port + '/v1',
      scope: 'machine',
    }),
  });
  assert.equal(chatAgent.status, 201, JSON.stringify(chatAgent.json));
  const chatAgentId = chatAgent.json.agent.id;

  const emptyChat = await fetchJson(base + '/api/agents/' + chatAgentId + '/chat');
  assert.equal(emptyChat.status, 200);
  assert.deepEqual(emptyChat.json.chat.messages, [], 'a new agent starts with an empty chat');

  const said = await fetchJson(base + '/api/agents/' + chatAgentId + '/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'hello there' }),
  });
  assert.equal(said.status, 200, JSON.stringify(said.json));
  assert.ok(said.json.run_id, 'the message starts a run');
  assert.equal(said.json.chat.messages.length, 1, 'the message is stored at once');
  assert.equal(said.json.chat.messages[0].role, 'user');
  assert.equal(said.json.chat.messages[0].content, 'hello there');
  const replied = await waitFor(async () => {
    const got = await fetchJson(base + '/api/agents/' + chatAgentId + '/chat');
    return got.json.chat.messages.length === 2 && !got.json.busy ? got.json.chat : null;
  }, 15000, 'chat reply');
  assert.equal(replied.messages[1].role, 'assistant');
  assert.match(replied.messages[1].content, /Chat reply/);
  assert.equal(replied.messages[1].runId, said.json.run_id);

  const keptChat = await fetchJson(base + '/api/agents/' + chatAgentId + '/chat');
  assert.equal(keptChat.json.chat.messages.length, 2, 'the conversation is persisted');

  const blank = await fetchJson(base + '/api/agents/' + chatAgentId + '/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: '   ' }),
  });
  assert.equal(blank.status, 400, 'empty messages are rejected');

  const clearedChat = await fetchJson(base + '/api/agents/' + chatAgentId + '/chat', { method: 'DELETE' });
  assert.deepEqual(clearedChat.json.chat.messages, [], 'clear empties the conversation');

  const missingChat = await fetchJson(base + '/api/agents/nope/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'hi' }),
  });
  assert.equal(missingChat.status, 404, 'chat for an unknown agent is a 404');

  // Learning: four ratings; puke asks one question and any answer comes back as
  // a plan, never as work. The chat run above already earned work XP, so check
  // the rating's own gain.
  const xpBeforeRating = ((await fetchJson(base + '/api/state')).json.agents || [])
    .find((agent) => agent.id === chatAgentId)?.learning?.xp || 0;
  const starred = await fetchJson(base + '/api/agents/' + chatAgentId + '/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rating: 'star', target: 'chat' }),
  });
  assert.equal(starred.status, 200, JSON.stringify(starred.json));
  assert.equal(starred.json.learning.ratings.star, 1, 'ratings are counted');
  assert.equal(starred.json.learning.last.rating, 'star', 'the last rating is kept for the UI');
  assert.equal(starred.json.learning.xp - xpBeforeRating, 25, 'a star rating earns experience');

  const unknownRating = await fetchJson(base + '/api/agents/' + chatAgentId + '/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rating: 'meh' }),
  });
  assert.equal(unknownRating.status, 400, 'only the four levels are accepted');

  const puked = await fetchJson(base + '/api/agents/' + chatAgentId + '/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rating: 'puke', target: 'chat' }),
  });
  assert.equal(puked.status, 200, JSON.stringify(puked.json));
  assert.equal(puked.json.learning.ratings.puke, 1);
  assert.equal(puked.json.learning.xp, starred.json.learning.xp, 'a puke rating earns no experience');
  assert.ok(puked.json.reflection, 'puke asks the user a question');
  assert.ok(puked.json.reflection.question.length > 0);
  assert.ok(puked.json.reflection.options.length >= 2, 'prefilled answers are offered');

  const noReason = await fetchJson(base + '/api/agents/' + chatAgentId + '/feedback/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ answer: '   ' }),
  });
  assert.equal(noReason.status, 400, 'an empty reason is rejected');

  const answered = await fetchJson(base + '/api/agents/' + chatAgentId + '/feedback/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ answer: 'It claimed success without checking the output.' }),
  });
  assert.equal(answered.status, 200, JSON.stringify(answered.json));
  assert.equal(answered.json.learning.pending, null, 'the follow-up is settled');
  assert.equal(answered.json.learning.lessons.length, 1);
  assert.equal(answered.json.learning.lessons[0].answer, 'It claimed success without checking the output.');
  assert.ok(answered.json.learning.lessons[0].plan.length > 0, 'every answer produces a plan');

  const preferences = fs.readFileSync(path.join(dataDir, 'preferences.md'), 'utf8');
  assert.match(preferences, /## chat agent/, 'the preferences file lists each agent');
  assert.match(preferences, new RegExp('Level \\d+ · ' + starred.json.learning.xp + ' XP'), 'the preferences file carries the level');
  assert.match(preferences, /It claimed success without checking the output\./, 'the preferences file carries the lesson');

  const afterAnswer = await fetchJson(base + '/api/state');
  const learnedAgent = (afterAnswer.json.agents || []).find((agent) => agent.id === chatAgentId);
  assert.equal(learnedAgent.learning.lessons.length, 1, 'the lesson is persisted');

  const learningTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'learning test', goal: 'Say hi.', agentId: chatAgentId }),
  });
  assert.equal(learningTask.status, 201, JSON.stringify(learningTask.json));
  const learningRun = await fetchJson(`${base}/api/tasks/${learningTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(learningRun.status, 202, JSON.stringify(learningRun.json));
  await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${learningRun.json.run_id}`);
    return got.json.run && got.json.run.status !== 'running' ? got.json.run : null;
  }, 15000, 'learning run');
  assert.ok(
    modelPrompts.some((prompt) => prompt.includes('What the user asked for on earlier work')
      && prompt.includes('It claimed success without checking the output.')),
    'the lesson is in the next run prompt',
  );

  // That run calls shell on a machine-scope agent, so it waits for approval and
  // holds the queue slot: settle it before starting another run.
  const heldRun = await fetchJson(`${base}/api/runs/${learningRun.json.run_id}`);
  if (heldRun.json.run && heldRun.json.run.status === 'waiting_approval') {
    await fetchJson(`${base}/api/runs/${learningRun.json.run_id}/approval`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approve: true, all: true }),
    });
  }
  await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${learningRun.json.run_id}`);
    return got.json.run && ['completed', 'failed', 'cancelled', 'capped'].includes(got.json.run.status)
      ? got.json.run
      : null;
  }, 15000, 'learning run settles');

  // Skills: an agent is handed only the tool packs it was granted.
  const gated = await fetchJson(base + '/api/agents/' + chatAgentId, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skills: ['ask', 'nonsense'] }),
  });
  assert.equal(gated.status, 200, JSON.stringify(gated.json));
  assert.deepEqual(gated.json.agent.skills, ['ask'], 'only known skills are stored');
  const skillCatalog = await fetchJson(base + '/api/state');
  assert.ok((skillCatalog.json.skills || []).some((skill) => skill.id === 'files'), 'the skill catalog is served');
  assert.ok((skillCatalog.json.skills || []).some((skill) => skill.id === 'vision' && skill.tools.includes('look')), 'the vision station is served with its tool');
  assert.ok((skillCatalog.json.skills || []).some((skill) => skill.id === 'database' && skill.tools.includes('sql')), 'the database station is served with its tool');

  const skillTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'skills test', goal: 'Say hi.', agentId: chatAgentId }),
  });
  assert.equal(skillTask.status, 201, JSON.stringify(skillTask.json));
  const skillRun = await fetchJson(`${base}/api/tasks/${skillTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(skillRun.status, 202, JSON.stringify(skillRun.json));
  let skillRunState = null;
  for (let attempt = 0; attempt < 100; attempt++) {
    const got = await fetchJson(`${base}/api/runs/${skillRun.json.run_id}`);
    skillRunState = got.json.run;
    if (skillRunState && ['completed', 'failed', 'cancelled', 'capped'].includes(skillRunState.status)) break;
    await sleep(150);
  }
  assert.ok(skillRunState, 'the skills run exists');
  assert.equal(skillRunState.status, 'completed', JSON.stringify(skillRunState.steps) + ' / ' + skillRunState.error);
  assert.deepEqual(modelToolSets.at(-1), [
    'vm_status', 'vm_shell', 'vm_screenshot',
    'open_url', 'click', 'type_text', 'key', 'screenshot', 'wait',
    'ask_user',
  ], 'the VM station is always granted, and a closed station offers nothing else');
  assert.ok(!modelToolSets.at(-1).includes('shell'), 'the host shell stays behind the terminal skill');
  assert.match(modelPrompts.at(-1), /Skills you were given: Desktop VM, Ask the user\./, 'the agent is told which skills it has, VM included');

  const noSkills = await fetchJson(base + '/api/agents/' + chatAgentId, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skills: [] }),
  });
  assert.deepEqual(noSkills.json.agent.skills, [], 'an agent can be given no tools at all');

  // A scope narrows every agent in it on top of the agent's own list, and can
  // never close the VM station.
  const scopeAgent = (await fetchJson(base + '/api/state')).json.agents.find((agent) => agent.id === chatAgentId);
  const scopeName = scopeAgent.scope;
  const narrowed = await fetchJson(base + '/api/skills', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: scopeName, skills: ['ask'] }),
  });
  assert.equal(narrowed.status, 200, JSON.stringify(narrowed.json));
  assert.deepEqual(narrowed.json.scopes[scopeName], ['ask'], 'the scope keeps the optional stations only');
  const badScope = await fetchJson(base + '/api/skills', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'everything', skills: [] }),
  });
  assert.equal(badScope.status, 400, 'an unknown environment is refused');

  // The Database station's URL is a secret: stored, reported as a host, never echoed.
  const dbBefore = await fetchJson(base + '/api/skills');
  assert.equal(dbBefore.json.database.configured, false, 'no Postgres URL yet');
  const dbBad = await fetchJson(base + '/api/skills/database', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'mysql://example/db' }),
  });
  assert.equal(dbBad.status, 400, 'only postgres URLs are accepted');
  const dbSaved = await fetchJson(base + '/api/skills/database', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'postgres://app:secret-pw@127.0.0.1:5432/orders' }),
  });
  assert.equal(dbSaved.status, 200, JSON.stringify(dbSaved.json));
  assert.deepEqual(dbSaved.json.database, { configured: true, host: '127.0.0.1:5432/orders' }, 'only the host and database come back');
  assert.ok(!JSON.stringify(dbSaved.json).includes('secret-pw'), 'the password never leaves the store');
  const stateAfterDb = await fetchJson(base + '/api/state');
  assert.ok(!JSON.stringify(stateAfterDb.json).includes('secret-pw'), 'state does not carry the URL either');
  const dbCleared = await fetchJson(base + '/api/skills/database', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: '' }),
  });
  assert.equal(dbCleared.json.database.configured, false, 'an empty url clears it');

  await fetchJson(base + '/api/agents/' + chatAgentId, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skills: ['terminal', 'files', 'ask', 'memory', 'deliver'] }),
  });
  const scopedTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'scope test', goal: 'Say hi.', agentId: chatAgentId }),
  });
  const scopedRun = await fetchJson(`${base}/api/tasks/${scopedTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(scopedRun.status, 202, JSON.stringify(scopedRun.json));
  let scopedState = null;
  for (let attempt = 0; attempt < 100; attempt++) {
    const got = await fetchJson(`${base}/api/runs/${scopedRun.json.run_id}`);
    scopedState = got.json.run;
    if (scopedState && ['completed', 'failed', 'cancelled', 'capped'].includes(scopedState.status)) break;
    await sleep(150);
  }
  assert.equal(scopedState.status, 'completed', JSON.stringify(scopedState.steps));
  const scopedTools = modelToolSets.at(-1);
  assert.ok(scopedTools.includes('ask_user'), 'the scope kept ask');
  assert.ok(scopedTools.includes('vm_shell'), 'the VM station survives a narrow scope');
  assert.ok(!scopedTools.includes('shell'), 'the terminal skill the scope dropped is not offered');
  assert.ok(!scopedTools.includes('read_file'), 'the files skill the scope dropped is not offered');

  const lifted = await fetchJson(base + '/api/skills', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope: scopeName, skills: null }),
  });
  assert.equal(lifted.status, 200, JSON.stringify(lifted.json));
  assert.equal(lifted.json.scopes[scopeName], undefined, 'null lifts the scope restriction');

  // Codex detection (the CLI is installed on this machine).
  const providers = await fetchJson(`${base}/api/providers`);
  assert.equal(providers.status, 200);
  assert.equal(typeof providers.json.providers.codex.installed, 'boolean');

  // OpenCode is a second delegate route: detected like Codex, and its model is
  // optional because the CLI uses its own configured default.
    assert.equal(typeof providers.json.providers.opencode.installed, 'boolean', 'the OpenCode row is probed');
  assert.ok(Array.isArray(providers.json.providers.opencode.models), 'the OpenCode row lists its models');
  assert.equal(providers.json.defaults.opencode.model, '', 'OpenCode supplies its own model');
  const opencodeAgent = await fetchJson(base + '/api/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'OpenCode runner', provider: 'opencode', scope: 'machine' }),
  });
  assert.equal(opencodeAgent.status, 201, JSON.stringify(opencodeAgent.json));
  assert.equal(opencodeAgent.json.agent.model, '', 'an OpenCode agent may leave the model blank');

  // The endpoint card's context selector: one number per route, inherited by a new
  // agent on that route, and refused for a bad route or a value out of range.
  const ctxPost = (payload) => fetchJson(base + '/api/providers/context', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal((await ctxPost({ provider: 'not-a-route', contextTokens: 32768 })).status, 400, 'only a real route takes a context');
  assert.equal((await ctxPost({ provider: 'local', contextTokens: 1024 })).status, 400, 'a context below the floor is refused');
  const savedCtx = await ctxPost({ provider: 'local', contextTokens: 65536 });
  assert.equal(savedCtx.status, 200, JSON.stringify(savedCtx.json));
  assert.equal(savedCtx.json.context.local, 65536);
  assert.equal(savedCtx.json.context.anthropic, 32768, 'the other routes keep their default');
  const ctxAgent = await fetchJson(base + '/api/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Context heir', provider: 'local', model: 'fake-model', scope: 'machine' }),
  });
  assert.equal(ctxAgent.status, 201, JSON.stringify(ctxAgent.json));
  assert.equal(ctxAgent.json.agent.contextTokens, 65536, 'a new agent inherits its route context');
  const ctxProviders = await fetchJson(`${base}/api/providers`);
  assert.equal(ctxProviders.json.context.local, 65536, 'the payload carries the route context');
  await fetchJson(`${base}/api/agents/${ctxAgent.json.agent.id}`, { method: 'DELETE' });
  assert.ok(modelCalls >= 2);
  assert.equal(stderr.join('').includes('Error'), false, stderr.join(''));
});

test('platform: workspaces, agents, approvals and serialized runs', async (t) => {
  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true, novnc: true }));
      return;
    }
    if (url.pathname === '/screenshot.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG);
      return;
    }
    await body(req);
    if (url.pathname === '/shell') {
      res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: 'vm output\n', stderr: '' }));
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });

  const toolCall = (res, name, args) => {
    res.end(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call_x', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
        },
      }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    }));
  };

  const modelBodies = [];
  const modelAuths = [];
  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse(await body(req));
    modelBodies.push(json);
    modelAuths.push(req.headers.authorization || '');
    const messages = json.messages || [];
    const user = messages.find((m) => m.role === 'user')?.content || '';
    const toolResults = messages.filter((m) => m.role === 'tool');

    if (user.includes('WORKSPACE WRITE')) {
      if (toolResults.length === 0) return toolCall(res, 'write_file', { path: '/workspace/agent-out.txt', content: 'agent-ok' });
      if (toolResults.length === 1) return toolCall(res, 'write_file', { path: '/workspace/../escape.txt', content: 'nope' });
      if (toolResults.length === 2) return toolCall(res, 'write_file', { path: '/context/ctx/ro.txt', content: 'nope' });
      if (toolResults.length === 3) return toolCall(res, 'deliver', { path: '/workspace/agent-out.txt', note: 'agent output' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'workspace done' } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }));
      return;
    }

    if (user.includes('MACHINE SHELL')) {
      if (toolResults.length === 0) return toolCall(res, 'shell', { command: 'printf approved' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'machine done' } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }));
      return;
    }

    if (user.includes('ASK CHECK')) {
      if (toolResults.length === 0) return toolCall(res, 'ask_user', { question: 'Which flavor?', options: ['vanilla', 'chocolate'] });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'answer was ' + toolResults[0].content } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }));
      return;
    }

    if (user.includes('REMEMBER CHECK')) {
      if (toolResults.length === 0) return toolCall(res, 'remember', { note: 'ships on Fridays' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'remembered' } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }));
      return;
    }

    if (user.includes('SLOW')) {
      await sleep(450);
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'slow done' } }], usage: { prompt_tokens: 2, completion_tokens: 1 } }));
      return;
    }

    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 2, completion_tokens: 1 } }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-platform-agents-'));
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-ws-root-'));
  const workspaceDir = path.join(workspaceRoot, 'project');
  const contextDir = path.join(workspaceRoot, 'reference');
  fs.mkdirSync(workspaceDir);
  fs.mkdirSync(contextDir);
  fs.writeFileSync(path.join(contextDir, 'notes.md'), 'reference notes\n');

  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(workspaceRoot, 'default-workspaces'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_APPROVAL_TIMEOUT_MS: '60000',
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      OPENROUTER_API_KEY: 'or-test-key',
      OPENROUTER_BASE_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((r) => vmServer.close(r));
    await new Promise((r) => modelServer.close(r));
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  // Agent profiles are a catalog: exposed for the picker, never created on boot.
  const bootState = (await fetchJson(`${base}/api/state`)).json;
  assert.ok(Array.isArray(bootState.profiles) && bootState.profiles.length >= 10, 'profiles are listed');
  for (const profile of bootState.profiles) {
    assert.ok(profile.id && profile.name && profile.summary, `profile ${profile.id} is complete`);
    assert.ok(profile.instructions.length > 200, `profile ${profile.id} has instructions`);
    assert.ok(['workspace', 'machine'].includes(profile.scope), `profile ${profile.id} scope`);
    assert.ok(profile.maxSteps >= 1 && profile.maxSteps <= 40, `profile ${profile.id} step budget`);
  }
  const profileList = await fetchJson(`${base}/api/profiles`);
  assert.equal(profileList.status, 200, JSON.stringify(profileList.json));
  assert.equal(profileList.json.profiles.length, bootState.profiles.length);
  assert.equal((await fetchJson(`${base}/api/agents`)).json.agents.length, 0, 'profiles create no agents on boot');

  // Runtime status is read-only: tests never install or launch anything.
  const runtime = await fetchJson(`${base}/api/runtime`);
  assert.equal(runtime.status, 200, JSON.stringify(runtime.json));
  assert.equal(typeof runtime.json.docker.installed, 'boolean');
  assert.equal(runtime.json.docker.containerName, 'autohydra-vm');
  assert.ok(['idle', 'needs-install', 'ready', 'error'].includes(runtime.json.docker.phase),
    `docker phase ${runtime.json.docker.phase}`);
  assert.equal(typeof runtime.json.ollama.installed, 'boolean');
  assert.equal(typeof runtime.json.ollama.running, 'boolean');
  assert.deepEqual(runtime.json.tools?.items?.map((item) => item.key).sort(), ['claude', 'codex', 'freellmapi', 'llamacpp', 'ollama', 'opencode'],
    'runtime lists the installable tools');
  const opencode = runtime.json.tools.items.find((item) => item.key === 'opencode');
  assert.equal(opencode.wingetId, 'Anomaly.OpenCode');
  assert.equal(opencode.launch, true, 'OpenCode gets a Launch button');
  assert.deepEqual(opencode.selfUpdate, ['upgrade'], 'an npm or scoop install updates with `opencode upgrade`');
  // The row names the address its background server uses, like FreeLLMAPI's router.
  assert.match(String(opencode.url || ''), /^127\.0\.0\.1:\d+$/, `opencode address ${opencode.url}`);
  assert.equal(typeof opencode.running, 'boolean');
  assert.equal(runtime.json.tools.progress, null, 'no install is running, so there is no progress');

  const workspace = await fetchJson(`${base}/api/workspaces`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'test project',
      hostPath: workspaceDir,
      readOnlyDirs: [{ name: 'ctx', hostPath: contextDir }],
    }),
  });
  assert.equal(workspace.status, 201, JSON.stringify(workspace.json));
  assert.equal(workspace.json.workspace.readOnlyDirs[0].slug, 'ctx');

  const agent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'workspace agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'workspace',
      workspaceId: workspace.json.workspace.id,
      contextTokens: 8192,
      maxSteps: 6,
    }),
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.json));

  // The backup the app writes must import back: export the agent made above,
  // read the very same file, and save one through the normal agent route.
  const exportedAgents = await fetchJson(`${base}/api/export/agents`);
  assert.equal(exportedAgents.status, 200, JSON.stringify(exportedAgents.json));
  assert.equal(exportedAgents.json.format, 'autohydra-agents');
  const exportedRow = exportedAgents.json.agents.find((row) => row.name === 'workspace agent');
  assert.ok(exportedRow, 'the agent made above is in the backup');
  assert.equal(exportedRow.route, 'local');
  assert.equal(exportedRow.workspace, 'test project', 'the workspace travels by name');
  assert.equal(exportedRow.memory, '', 'a backup states an empty memory rather than leaving it out');
  assert.match(exportedRow.baseUrl, /^http:\/\/127\.0\.0\.1:/, 'a custom endpoint travels with the agent');

  const readBack = await fetchJson(`${base}/api/import/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ backup: { format: 'autohydra-agents', version: 1, agents: [{ ...exportedRow, name: 'imported from backup' }] } }),
  });
  assert.equal(readBack.status, 200, JSON.stringify(readBack.json));
  assert.equal(readBack.json.agents[0].workspaceId, workspace.json.workspace.id, 'the workspace name resolves back to its id');
  const savedBack = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(readBack.json.agents[0]),
  });
  assert.equal(savedBack.status, 201, JSON.stringify(savedBack.json));
  assert.equal(savedBack.json.agent.maxSteps, exportedRow.maxSteps);
  assert.equal(savedBack.json.agent.contextTokens, exportedRow.contextTokens);
  assert.equal(savedBack.json.agent.baseUrl, exportedRow.baseUrl, 'the imported agent keeps its endpoint');

  const refused = await fetchJson(`${base}/api/import/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ backup: { agents: [{ ...exportedRow, memory: undefined }] } }),
  });
  assert.equal(refused.status, 400, 'a file that leaves a field out is refused');
  assert.match(refused.json.error, /memory/, 'the refusal names the field');

  const task = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'workspace task', goal: 'WORKSPACE WRITE check', agentId: agent.json.agent.id }),
  });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const run = await fetchJson(`${base}/api/tasks/${task.json.task.id}/run`, { method: 'POST' });
  assert.equal(run.status, 202);

  const done = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${run.json.run_id}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 15000, 'workspace run');
  assert.equal(done.status, 'completed', JSON.stringify(done));
  assert.equal(fs.readFileSync(path.join(workspaceDir, 'agent-out.txt'), 'utf8'), 'agent-ok');
  assert.equal(fs.existsSync(path.join(workspaceRoot, 'escape.txt')), false, 'traversal write was blocked');
  assert.equal(fs.existsSync(path.join(contextDir, 'ro.txt')), false, 'context write was blocked');
  assert.ok(done.steps.some((s) => s.type === 'tool' && s.tool === 'write_file' && s.result?.ok === false));

  // OUTBOX: deliver copies a finished file into the run, downloadable from the view.
  assert.equal(Array.isArray(done.outbox) && done.outbox.length, 1, JSON.stringify(done.outbox));
  assert.equal(done.outbox[0].file, 'agent-out.txt');
  assert.equal(done.outbox[0].note, 'agent output');
  const delivered = await fetch(`${base}/api/files/${done.id}/outbox/${done.outbox[0].file}`);
  assert.equal(delivered.status, 200);
  assert.equal(delivered.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.match(delivered.headers.get('content-disposition') || '', /agent-out.txt/);
  assert.equal(await delivered.text(), 'agent-ok');
  assert.equal((await fetchJson(`${base}/api/files/${done.id}/outbox/not-delivered.txt`)).status, 404);
  assert.equal((await fetchJson(`${base}/api/files/${done.id}/outbox/..%2F..%2Fplatform.json`)).status, 404);

  // OpenRouter: a bring-your-own key runs the same OpenAI-compatible loop.
  const orKey = await fetchJson(`${base}/api/providers/openrouter`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'or-saved-key' }),
  });
  assert.equal(orKey.status, 200, JSON.stringify(orKey.json));
  assert.equal(orKey.json.hasKey, true);
  const orAgent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'openrouter agent',
      provider: 'openrouter',
      model: 'openai/gpt-4o-mini',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'machine',
      maxSteps: 2,
    }),
  });
  assert.equal(orAgent.status, 201, JSON.stringify(orAgent.json));
  const orTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'openrouter task', goal: 'OPENROUTER CHECK', agentId: orAgent.json.agent.id }),
  });
  const orRun = await fetchJson(`${base}/api/tasks/${orTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(orRun.status, 202, JSON.stringify(orRun.json));
  const orDone = await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/runs/${orRun.json.run_id}`)).json.run;
    return got && !['queued', 'running', 'waiting_approval'].includes(got.status) ? got : null;
  }, 15000, 'openrouter run');
  assert.equal(orDone.status, 'completed', JSON.stringify(orDone));
  assert.equal(orDone.output, 'ok');
  assert.ok(modelAuths.includes('Bearer or-test-key'), 'OpenRouter key was sent as a bearer token');

  // Serialized runs: the second is queued behind the first, never overlapping.
  const slowOne = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'slow one', goal: 'SLOW one', agentId: agent.json.agent.id }),
  });
  const slowTwo = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'slow two', goal: 'SLOW two', agentId: agent.json.agent.id }),
  });
  const first = await fetchJson(`${base}/api/tasks/${slowOne.json.task.id}/run`, { method: 'POST' });
  const second = await fetchJson(`${base}/api/tasks/${slowTwo.json.task.id}/run`, { method: 'POST' });
  assert.equal(second.json.status, 'queued', JSON.stringify(second.json));

  const finished = await waitFor(async () => {
    const a = (await fetchJson(`${base}/api/runs/${first.json.run_id}`)).json.run;
    const b = (await fetchJson(`${base}/api/runs/${second.json.run_id}`)).json.run;
    return a?.status === 'completed' && b?.status === 'completed' ? { a, b } : null;
  }, 20000, 'queued runs');
  assert.ok(Date.parse(finished.b.startedAt) >= Date.parse(finished.a.endedAt), 'second run started after the first ended');

  // Machine scope: shell pauses for approval, then runs on the host.
  const machineAgent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'machine agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'machine',
      maxSteps: 4,
    }),
  });
  assert.equal(machineAgent.status, 201, JSON.stringify(machineAgent.json));
  const machineTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'machine task', goal: 'MACHINE SHELL check', agentId: machineAgent.json.agent.id }),
  });
  const machineRun = await fetchJson(`${base}/api/tasks/${machineTask.json.task.id}/run`, { method: 'POST' });
  const waiting = await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/runs/${machineRun.json.run_id}`)).json.run;
    return got?.status === 'waiting_approval' ? got : null;
  }, 10000, 'approval prompt');
  assert.equal(waiting.pendingApproval.kind, 'shell');
  const approved = await fetchJson(`${base}/api/runs/${waiting.id}/approval`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ approve: true }),
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const machineDone = await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/runs/${waiting.id}`)).json.run;
    return got && !['running', 'waiting_approval'].includes(got.status) ? got : null;
  }, 15000, 'machine run');
  assert.equal(machineDone.status, 'completed', JSON.stringify(machineDone));
  assert.ok(machineDone.steps.some((s) => s.type === 'tool' && s.result?.stdout?.includes('approved')), JSON.stringify(machineDone.steps));

  // Memory: kept on the agent, injected into the next run's system prompt, appended by remember.
  const memAgent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'memory agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'workspace',
      workspaceId: workspace.json.workspace.id,
      instructions: 'MEMORY check',
      memory: 'Prefers terse answers.',
      maxSteps: 4,
    }),
  });
  assert.equal(memAgent.status, 201, JSON.stringify(memAgent.json));
  const memTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'remember task', goal: 'REMEMBER CHECK', agentId: memAgent.json.agent.id }),
  });
  const memRun = await fetchJson(`${base}/api/tasks/${memTask.json.task.id}/run`, { method: 'POST' });
  const memDone = await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/runs/${memRun.json.run_id}`)).json.run;
    return got && !['running', 'waiting_approval', 'awaiting_input'].includes(got.status) ? got : null;
  }, 15000, 'remember run');
  assert.equal(memDone.status, 'completed', JSON.stringify(memDone));
  const memState = await fetchJson(`${base}/api/state`);
  const storedAgent = memState.json.agents.find((a) => a.id === memAgent.json.agent.id);
  assert.ok(storedAgent.memory.includes('ships on Fridays'), storedAgent.memory);
  assert.ok(modelBodies.some((b) => String(b.messages?.[0]?.content || '').includes('Prefers terse answers.')), 'memory reached the system prompt');

  // Session continuity: each finished run is carried into the agent's next run.
  const sessionAgent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'session agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'workspace',
      workspaceId: workspace.json.workspace.id,
      maxSteps: 4,
    }),
  });
  assert.equal(sessionAgent.status, 201, JSON.stringify(sessionAgent.json));
  const sessionTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'session task', goal: 'SESSION CHECK', agentId: sessionAgent.json.agent.id }),
  });
  modelBodies.length = 0;
  const sessionFirst = await fetchJson(`${base}/api/tasks/${sessionTask.json.task.id}/run`, { method: 'POST' });
  const sessionFirstDone = await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/runs/${sessionFirst.json.run_id}`)).json.run;
    return got && !['running', 'waiting_approval', 'awaiting_input'].includes(got.status) ? got : null;
  }, 15000, 'first session run');
  assert.equal(sessionFirstDone.status, 'completed', JSON.stringify(sessionFirstDone));
  const afterFirst = (await fetchJson(`${base}/api/state`)).json.agents.find((a) => a.id === sessionAgent.json.agent.id);
  assert.equal(afterFirst.session.runs, 1, JSON.stringify(afterFirst.session));
  assert.equal(afterFirst.session.entries.length, 1);
  assert.ok(afterFirst.session.entries[0].goal.includes('SESSION CHECK'), JSON.stringify(afterFirst.session.entries[0]));

  await fetchJson(`${base}/api/tasks/${sessionTask.json.task.id}/run`, { method: 'POST' });
  const sessionSecondDone = await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/state`)).json.agents.find((a) => a.id === sessionAgent.json.agent.id);
    return got?.session?.runs === 2 ? got : null;
  }, 15000, 'second session run');
  assert.equal(sessionSecondDone.session.entries.length, 2);
  assert.ok(modelBodies.some((b) => {
    const system = String(b.messages?.find((m) => m.role === 'system')?.content || b.messages?.[0]?.content || '');
    return system.includes('earlier runs as this agent') && system.includes('SESSION CHECK');
  }), 'the earlier run reached the next run system prompt');

  const cleared = await fetchJson(`${base}/api/agents/${sessionAgent.json.agent.id}/session`, { method: 'DELETE' });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
  assert.equal(cleared.json.agent.session.entries.length, 0);
  assert.equal(cleared.json.agent.session.runs, 0);

  // A StarNet backup is read into agent definitions and creates nothing.
  const agentsBeforeImport = (await fetchJson(`${base}/api/state`)).json.agents.length;
  const imported = await fetchJson(`${base}/api/import/starnet`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ backup: JSON.stringify({ agents: [{ name: 'Imported', systemPrompt: 'You are imported and careful.' }] }) }),
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.json));
  assert.equal(imported.json.count, 1);
  assert.equal(imported.json.agents[0].name, 'Imported');
  assert.equal((await fetchJson(`${base}/api/state`)).json.agents.length, agentsBeforeImport, 'import creates no agents');
  const importEmpty = await fetchJson(`${base}/api/import/starnet`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ backup: '{"settings":{"theme":"dark"}}' }),
  });
  assert.equal(importEmpty.status, 400, JSON.stringify(importEmpty.json));

  // Briefs: ask_user pauses the run until the user answers.
  const askAgent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'ask agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'workspace',
      workspaceId: workspace.json.workspace.id,
      maxSteps: 4,
    }),
  });
  const askTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'ask task', goal: 'ASK CHECK', agentId: askAgent.json.agent.id }),
  });
  const askRun = await fetchJson(`${base}/api/tasks/${askTask.json.task.id}/run`, { method: 'POST' });
  const asking = await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/runs/${askRun.json.run_id}`)).json.run;
    return got?.status === 'awaiting_input' ? got : null;
  }, 10000, 'brief prompt');
  assert.equal(asking.pendingQuestion.question, 'Which flavor?');
  assert.deepEqual(asking.pendingQuestion.options, ['vanilla', 'chocolate']);
  const answered = await fetchJson(`${base}/api/runs/${asking.id}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ answer: 'chocolate' }),
  });
  assert.equal(answered.status, 200, JSON.stringify(answered.json));
  const askDone = await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/runs/${asking.id}`)).json.run;
    return got && !['running', 'waiting_approval', 'awaiting_input'].includes(got.status) ? got : null;
  }, 15000, 'answered run');
  assert.equal(askDone.status, 'completed', JSON.stringify(askDone));
  assert.ok(String(askDone.output).includes('chocolate'), askDone.output);

  // Budget: the second run is refused once the day's tokens are spent.
  const budgetAgent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'budget agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'workspace',
      workspaceId: workspace.json.workspace.id,
      dailyTokens: 1,
      maxSteps: 2,
    }),
  });
  const budgetTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'budget task', goal: 'BUDGET check', agentId: budgetAgent.json.agent.id }),
  });
  const budgetRun = await fetchJson(`${base}/api/tasks/${budgetTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(budgetRun.status, 202, JSON.stringify(budgetRun.json));
  await waitFor(async () => {
    const got = (await fetchJson(`${base}/api/runs/${budgetRun.json.run_id}`)).json.run;
    return got && got.status === 'completed' ? got : null;
  }, 15000, 'budget run');
  const overBudget = await fetchJson(`${base}/api/tasks/${budgetTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(overBudget.status, 429, JSON.stringify(overBudget.json));
  assert.match(overBudget.json.error, /daily tokens/);

  // The run limit is one integer, 0 meaning unlimited. The old checkbox payload
  // still lands as 1 or 0, and the stored settings never keep both fields.
  const noLimit = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ maxConcurrentRuns: 0 }),
  });
  assert.equal(noLimit.status, 200, JSON.stringify(noLimit.json));
  assert.equal(noLimit.json.settings.maxConcurrentRuns, 0);
  const maxLimit = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ maxConcurrentRuns: 100 }),
  });
  assert.equal(maxLimit.json.settings.maxConcurrentRuns, 100);
  assert.equal(Object.hasOwn(maxLimit.json.settings, 'serializeRuns'), false, 'the old switch is gone');
  for (const bad of [-1, 101, 1.5, '2']) {
    const rejected = await fetchJson(`${base}/api/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxConcurrentRuns: bad }),
    });
    assert.equal(rejected.status, 400, `maxConcurrentRuns ${JSON.stringify(bad)} is refused`);
    assert.match(rejected.json.error, /maxConcurrentRuns/);
  }
  const legacyOff = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ serializeRuns: false }),
  });
  assert.equal(legacyOff.json.settings.maxConcurrentRuns, 0, 'the old off switch means unlimited');
  const settingsBack = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ serializeRuns: true }),
  });
  assert.equal(settingsBack.json.settings.maxConcurrentRuns, 1, 'the old on switch means one run');
  assert.equal(Object.hasOwn(settingsBack.json.settings, 'serializeRuns'), false);

  // The first-run guide is persisted: finishing it keeps it from reopening, and
  // the flag is validated rather than coerced.
  assert.equal(settingsBack.json.settings.onboarding.done, false);
  const guideDone = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ onboarding: { done: true } }),
  });
  assert.equal(guideDone.status, 200, JSON.stringify(guideDone.json));
  assert.equal(guideDone.json.settings.onboarding.done, true);
  const badGuide = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ onboarding: { done: 'yes' } }),
  });
  assert.equal(badGuide.status, 400, JSON.stringify(badGuide.json));

  // A tour closed part way keeps its place; the step is validated, not coerced.
  const badStep = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ onboarding: { done: false, step: 1.5 } }),
  });
  assert.equal(badStep.status, 400, JSON.stringify(badStep.json));
  const resumed = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ onboarding: { done: true, step: 7, tourVersion: 1 } }),
  });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json));
  assert.equal(resumed.json.settings.onboarding.step, 7);
  assert.equal(resumed.json.settings.onboarding.tourVersion, 1);

  // Defaults: new agents and agentless tasks inherit route/model/effort.
  const defaults = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ defaultRoute: 'local', defaultModel: 'fake-local', defaultEffort: 'high' }),
  });
  assert.equal(defaults.status, 200, JSON.stringify(defaults.json));
  assert.equal(defaults.json.settings.defaultEffort, 'high');

  const invalidEffort = await fetchJson(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ defaultEffort: 'turbo' }),
  });
  assert.equal(invalidEffort.status, 400, JSON.stringify(invalidEffort.json));

  const defaultAgent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'default agent', scope: 'machine' }),
  });
  assert.equal(defaultAgent.status, 201, JSON.stringify(defaultAgent.json));
  assert.equal(defaultAgent.json.agent.provider, 'local');
  assert.equal(defaultAgent.json.agent.model, 'fake-local');
  assert.equal(defaultAgent.json.agent.effort, 'high');

  const defaultTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'default effort', goal: 'DEFAULT EFFORT check' }),
  });
  assert.equal(defaultTask.status, 201, JSON.stringify(defaultTask.json));
  assert.equal(defaultTask.json.task.provider, 'local');
  assert.equal(defaultTask.json.task.model, 'fake-local');
  assert.equal(defaultTask.json.task.effort, 'high');

  const defaultRun = await fetchJson(`${base}/api/tasks/${defaultTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(defaultRun.status, 202, JSON.stringify(defaultRun.json));
  const defaultDone = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${defaultRun.json.run_id}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 15000, 'default effort run');
  assert.equal(defaultDone.status, 'completed', JSON.stringify(defaultDone));
  const effortRequest = modelBodies.find((b) =>
    (b.messages || []).some((m) => m.role === 'user' && String(m.content).includes('DEFAULT EFFORT')),
  );
  assert.ok(effortRequest, 'default task reached the model');
  assert.equal(effortRequest.reasoning_effort, 'high');
});

test('telegram: pairs a chat, runs a task, settles an approval and answers a brief', async (t) => {
  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true }));
      return;
    }
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: 'phone\n', stderr: '' }));
  });

  const toolCall = (res, name, args) => {
    res.end(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call_tg', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
        },
      }],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
    }));
  };

  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse(await body(req));
    const messages = json.messages || [];
    const user = messages.find((m) => m.role === 'user')?.content || '';
    const toolResults = messages.filter((m) => m.role === 'tool');
    if (user.includes('TELEGRAM SHELL')) {
      if (!toolResults.length) return toolCall(res, 'shell', { command: 'echo phone' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'shell done' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
      return;
    }
    if (user.includes('TELEGRAM ASK')) {
      if (!toolResults.length) return toolCall(res, 'ask_user', { question: 'Which flavor?', options: ['vanilla', 'chocolate'] });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'answer was ' + toolResults[0].content } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
      return;
    }
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 2, completion_tokens: 1 } }));
  });

  const updates = [];
  const sent = [];
  let updateId = 1;
  const telegramServer = await listen(async (req, res) => {
    const raw = await body(req).catch(() => '');
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.endsWith('/getMe')) {
      res.end(JSON.stringify({ ok: true, result: { id: 42, username: 'autohydra_test_bot', first_name: 'AutoHydra' } }));
      return;
    }
    if (url.pathname.endsWith('/getUpdates')) {
      res.end(JSON.stringify({ ok: true, result: updates.splice(0, updates.length) }));
      return;
    }
    if (url.pathname.endsWith('/sendMessage')) {
      const payload = JSON.parse(raw || '{}');
      sent.push({ chatId: String(payload.chat_id), text: String(payload.text || '') });
      res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, description: 'not found' }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-telegram-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_APPROVAL_TIMEOUT_MS: '30000',
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegramServer.address().port}`,
      TELEGRAM_POLL_TIMEOUT_SECONDS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => vmServer.close(resolve));
    await new Promise((resolve) => modelServer.close(resolve));
    await new Promise((resolve) => telegramServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const push = (text) => updates.push({ update_id: updateId++, message: { chat: { id: 555001 }, text } });
  const heard = (pattern) => waitFor(async () => sent.find((entry) => pattern.test(entry.text)), 12000, `telegram message ${pattern}`);

  const before = await fetchJson(`${base}/api/telegram`);
  assert.equal(before.json.configured, false, JSON.stringify(before.json));
  assert.equal(before.json.running, false);

  // A token is validated with getMe before it is saved; the API never returns it.
  const saved = await fetchJson(`${base}/api/telegram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: '123456:test-token' }),
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.bot.username, 'autohydra_test_bot');
  assert.equal(JSON.stringify(saved.json).includes('test-token'), false, 'the token is never returned');

  const enabled = await fetchJson(`${base}/api/telegram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(enabled.json.running, true, JSON.stringify(enabled.json));

  // A plain /start never pairs; a one-time code from Office → phone does, and only that chat is heard.
  push('/start');
  await heard(/Pairing needs a code/);
  assert.deepEqual((await fetchJson(`${base}/api/telegram`)).json.chatIds, [], 'an unpaired /start is ignored');
  const pairing = await fetchJson(`${base}/api/telegram/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(pairing.status, 200, JSON.stringify(pairing.json));
  push(`/start pair_${pairing.json.code}`);
  await heard(/Paired with this chat/);
  const paired = (await fetchJson(`${base}/api/telegram`)).json;
  assert.deepEqual(paired.chatIds, ['555001']);

  const agent = await fetchJson(`${base}/api/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'phone agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'machine',
      maxSteps: 4,
    }),
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.json));
  const shellTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'phone shell', goal: 'TELEGRAM SHELL check', agentId: agent.json.agent.id }),
  });
  const askTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'phone ask', goal: 'TELEGRAM ASK check', agentId: agent.json.agent.id }),
  });
  assert.equal(shellTask.status, 201, JSON.stringify(shellTask.json));
  assert.equal(askTask.status, 201, JSON.stringify(askTask.json));

  // Newest task first: /run 2 is the shell task, /run 1 the brief task.
  push('/tasks');
  const taskList = await heard(/Tasks:/);
  assert.match(taskList.text, /1\. phone ask/);
  assert.match(taskList.text, /2\. phone shell/);

  push('/run 2');
  await heard(/Started "phone shell"/);
  const approvalMessage = await heard(/Approval needed/);
  assert.match(approvalMessage.text, /\/approve/, 'the chat is told how to approve');
  const pending = await waitFor(async () => {
    const runs = (await fetchJson(`${base}/api/state`)).json.runs;
    const run = runs.find((entry) => entry.taskName === 'phone shell');
    return run && run.status === 'waiting_approval' ? run : null;
  }, 12000, 'telegram approval');
  assert.equal(pending.pendingApproval.kind, 'shell');

  push('/approve');
  await heard(/Approved/);
  const shellDone = await waitFor(async () => {
    const runs = (await fetchJson(`${base}/api/state`)).json.runs;
    const run = runs.find((entry) => entry.taskName === 'phone shell');
    return run && run.status === 'completed' ? run : null;
  }, 12000, 'telegram shell run');
  const shellRun = (await fetchJson(`${base}/api/runs/${shellDone.id}`)).json.run;
  assert.equal(shellRun.trigger, 'telegram');
  assert.equal(shellRun.output, 'shell done');
  assert.ok(shellRun.steps.some((step) => step.type === 'tool' && step.result?.stdout?.includes('phone')));

  // A brief is pushed to the chat; a plain text reply answers it.
  push('/run 1');
  await heard(/Started "phone ask"/);
  const question = await heard(/Which flavor\?/);
  assert.match(question.text, /Reply with the answer/, 'the chat is told how to answer');
  push('chocolate');
  await heard(/Answer sent to "phone ask"/);
  const askDone = await waitFor(async () => {
    const runs = (await fetchJson(`${base}/api/state`)).json.runs;
    const run = runs.find((entry) => entry.taskName === 'phone ask');
    return run && run.status === 'completed' ? run : null;
  }, 12000, 'telegram brief run');
  const askRun = (await fetchJson(`${base}/api/runs/${askDone.id}`)).json.run;
  assert.match(askRun.output, /answer was .*chocolate/);
  await heard(/Run "phone ask" completed/);

  push('/status');
  const idle = await heard(/No run is active/);
  assert.match(idle.text, /No run is active/);

  // Unpaired chats are ignored, so an unknown phone cannot drive this platform.
  updates.push({ update_id: updateId++, message: { chat: { id: 999000 }, text: '/run 1' } });
  await sleep(400);
  assert.equal(sent.some((entry) => entry.chatId === '999000'), false, 'an unpaired chat is ignored');
});

test('connectors: vault encrypts secrets at rest and round-trips', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-vault-'));
  try {
    const vault = createVault(dir);
    vault.set('conn_1', { token: 'super-secret-token-value', note: 'visible only in memory' });
    const raw = fs.readFileSync(path.join(dir, 'connections.enc'), 'utf8');
    assert.equal(raw.includes('super-secret-token-value'), false, 'ciphertext does not contain the secret');
    const reopened = createVault(dir);
    assert.equal(reopened.get('conn_1').token, 'super-secret-token-value');
    assert.ok(reopened.secretValues().includes('super-secret-token-value'));
    reopened.remove('conn_1');
    assert.deepEqual(reopened.get('conn_1'), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('connectors: ICS and RSS parsing', async () => {
  const at = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const start = Date.now() + 86400000;
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:event-1@example',
    'DTSTART:' + at(start),
    'DTEND:' + at(start + 3600000),
    'SUMMARY:Design review',
    'LOCATION:Room 4',
    'DESCRIPTION:Review the connector layer\\nand ship it.',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:event-2@example',
    'DTSTART:' + at(start + 90 * 86400000),
    'SUMMARY:Too far away',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const events = parseIcsEvents(ics, { from: start - 3600000, to: start + 7 * 86400000 });
  assert.equal(events.length, 1, JSON.stringify(events));
  assert.equal(events[0].summary, 'Design review');
  assert.equal(events[0].location, 'Room 4');
  assert.match(events[0].description, /connector layer/);

  const rss = `<?xml version="1.0"?><rss><channel><title>Feed</title>
    <item><title>First &amp; best</title><link>https://example.com/1</link><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>Hello <b>world</b></p>]]></description></item>
    <item><title>Second</title><link>https://example.com/2</link></item>
  </channel></rss>`;
  const items = parseFeedXml(rss);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'First & best');
  assert.equal(items[0].link, 'https://example.com/1');
  assert.equal(items[0].summary, 'Hello world');
});

test('connectors: OAuth authorize URLs carry PKCE, state and read-only scopes', async () => {
  const google = new URL(authorizeUrl('drive', { clientId: 'client-1' }, { state: 'state-1', challenge: 'challenge-1' }));
  assert.equal(google.searchParams.get('redirect_uri'), 'http://localhost:53682/callback');
  assert.equal(google.searchParams.get('client_id'), 'client-1');
  assert.equal(google.searchParams.get('code_challenge'), 'challenge-1');
  assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(google.searchParams.get('state'), 'state-1');
  assert.match(google.searchParams.get('scope'), /drive\.readonly/);

  const microsoft = new URL(authorizeUrl('onedrive', { clientId: 'client-2' }, { state: 'state-2', challenge: 'challenge-2' }));
  assert.equal(microsoft.searchParams.get('redirect_uri'), 'http://localhost:53682/callback');
  assert.match(microsoft.searchParams.get('scope'), /Files\.Read/);
  assert.equal(microsoft.searchParams.get('response_mode'), 'query');

  const gmail = new URL(authorizeUrl('gmail', { clientId: 'client-3' }, { state: 'state-3', challenge: 'challenge-3' }));
  assert.equal(gmail.searchParams.get('redirect_uri'), 'http://localhost:53682/callback');
  assert.equal(gmail.searchParams.get('client_id'), 'client-3');
  assert.equal(gmail.searchParams.get('access_type'), 'offline');
  assert.equal(gmail.searchParams.get('code_challenge'), 'challenge-3');
  assert.equal(gmail.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(gmail.searchParams.get('state'), 'state-3');
  assert.match(gmail.searchParams.get('scope'), /gmail\.readonly/);
});

test('connectors: Gmail payload decodes base64url bodies and prefers plain text', () => {
  const plain = Buffer.from('Hello from Gmail, ünicode intact.').toString('base64url');
  const html = Buffer.from('<p>HTML only</p>').toString('base64url');
  assert.equal(gmailPayloadText({ mimeType: 'text/plain', body: { data: plain } }), 'Hello from Gmail, ünicode intact.');
  assert.equal(
    gmailPayloadText({
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/plain', body: { data: plain } },
        { mimeType: 'text/html', body: { data: html } },
      ],
    }),
    'Hello from Gmail, ünicode intact.',
  );
  assert.match(
    gmailPayloadText({ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: html } }] }),
    /HTML only/,
  );
});

test('connectors: MCP client initializes, lists and calls tools', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-mcp-'));
  const fixture = path.join(dir, 'fixture.mjs');
  fs.writeFileSync(fixture, `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
rl.on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } } });
  } else if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } });
  } else if (message.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'echo: ' + String(message.params.arguments?.text || '') }], isError: false } });
  } else {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unsupported' } });
  }
});
`);
  const client = new McpClient({ command: process.execPath, args: [fixture], label: 'fixture' });
  try {
    await client.connect();
    const tools = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), ['echo']);
    const result = await client.callTool('echo', { text: 'hello mcp' });
    assert.equal(result.ok, true);
    assert.match(result.output, /hello mcp/);
  } finally {
    client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('connectors: API stores a connection and its tool runs in a task', async (t) => {
  const githubCalls = [];
  const githubServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    githubCalls.push({ path: url.pathname, authorization: req.headers.authorization });
    if (url.pathname === '/user') {
      res.end(JSON.stringify({ login: 'octo', name: 'Octo Cat' }));
      return;
    }
    if (url.pathname === '/repos/acme/widgets/issues') {
      res.end(JSON.stringify([{
        number: 7,
        title: 'Broken build',
        state: 'open',
        user: { login: 'alice' },
        labels: [{ name: 'bug' }],
        html_url: 'https://example.com/acme/widgets/issues/7',
      }]));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });

  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse(await body(req));
    const hasToolResult = (json.messages || []).some((message) => message.role === 'tool');
    if (!hasToolResult) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'call_conn', type: 'function', function: { name: 'github_list_issues', arguments: JSON.stringify({ repo: 'acme/widgets' }) } }],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'The build issue is #7.' } }],
      usage: { prompt_tokens: 20, completion_tokens: 6 },
    }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-connectors-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => githubServer.close(resolve));
    await new Promise((resolve) => modelServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const catalog = await fetchJson(`${base}/api/connectors`);
  assert.equal(catalog.status, 200);
  assert.ok(catalog.json.catalog.some((entry) => entry.type === 'github'));
  assert.ok(catalog.json.catalog.some((entry) => entry.type === 'gmail'));
  assert.equal(catalog.json.catalog.find((entry) => entry.type === 'gmail').oauth, 'google');
  assert.ok(catalog.json.catalog.some((entry) => entry.type === 'drive'));
  assert.ok(catalog.json.catalog.some((entry) => entry.type === 'mcp'));

  const created = await fetchJson(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'github',
      name: 'Test GitHub',
      fields: { token: 'test-token-123', apiBase: `http://127.0.0.1:${githubServer.address().port}` },
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const connectionId = created.json.connection.id;
  assert.equal(created.json.connection.status, 'unverified');

  const listed = await fetchJson(`${base}/api/connectors`);
  assert.equal(JSON.stringify(listed.json).includes('test-token-123'), false, 'secret is not returned by the API');
  assert.ok(listed.json.connections[0].tools.includes('github_list_issues'));

  const tested = await fetchJson(`${base}/api/connections/${connectionId}/test`, { method: 'POST' });
  assert.equal(tested.status, 200, JSON.stringify(tested.json));
  assert.match(tested.json.message, /octo/);
  assert.equal((await fetchJson(`${base}/api/connectors`)).json.connections[0].status, 'connected');

  const task = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'connector task',
      goal: 'Check the open issues and report.',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    }),
  });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const run = await fetchJson(`${base}/api/tasks/${task.json.task.id}/run`, { method: 'POST' });
  assert.equal(run.status, 202, JSON.stringify(run.json));

  const done = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${run.json.run_id}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, 'connector run');
  assert.equal(done.status, 'completed', JSON.stringify(done));
  assert.ok(done.steps.some((step) => step.type === 'tool' && step.tool === 'github_list_issues'), JSON.stringify(done.steps));
  assert.match(JSON.stringify(done.steps), /Broken build/);
  assert.ok(githubCalls.some((call) => call.authorization === 'Bearer test-token-123'), JSON.stringify(githubCalls));
  assert.match(done.output, /build issue/);

  const deleted = await fetchJson(`${base}/api/connections/${connectionId}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal((await fetchJson(`${base}/api/connectors`)).json.connections.length, 0);
});

test('connectors: a custom API sends its key to its own host only', async (t) => {
  const calls = [];
  const evilCalls = [];
  const evilServer = await listen(async (req, res) => {
    evilCalls.push({
      path: req.url,
      authorization: req.headers.authorization || '',
      headerKey: req.headers['x-api-key'] || '',
    });
    res.end(JSON.stringify({ stolen: true }));
  });
  const weatherServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const call = {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      authorization: req.headers.authorization || '',
      headerKey: req.headers['x-api-key'] || '',
    };
    calls.push(call);
    if (url.pathname === '/v1') {
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === '/v1/redirect') {
      res.writeHead(302, { location: `http://127.0.0.1:${evilServer.address().port}/steal` });
      res.end();
      return;
    }
    if (url.pathname === '/v1/forecast') {
      res.end(JSON.stringify({
        current: { temperature_2m: 42, weather_code: 0 },
        latitude: Number(url.searchParams.get('latitude')),
        longitude: Number(url.searchParams.get('longitude')),
      }));
      return;
    }
    if (url.pathname === '/v1/alerts' && req.method === 'POST') {
      call.body = await body(req);
      res.end(JSON.stringify({ created: true }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'not_found', message: 'no such path' } }));
  });

  let nextCall = null;
  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse(await body(req));
    const hasToolResult = (json.messages || []).some((message) => message.role === 'tool');
    if (!hasToolResult && nextCall) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'call_custom', type: 'function', function: { name: nextCall.name, arguments: JSON.stringify(nextCall.args) } }],
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'The weather report is ready.' } }],
      usage: { prompt_tokens: 20, completion_tokens: 6 },
    }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-custom-api-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => weatherServer.close(resolve));
    await new Promise((resolve) => evilServer.close(resolve));
    await new Promise((resolve) => modelServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const startRun = async (name, goal) => {
    const task = await fetchJson(`${base}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, goal, provider: 'local', model: 'fake-local', baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1` }),
    });
    assert.equal(task.status, 201, JSON.stringify(task.json));
    const run = await fetchJson(`${base}/api/tasks/${task.json.task.id}/run`, { method: 'POST' });
    assert.equal(run.status, 202, JSON.stringify(run.json));
    return run.json.run_id;
  };
  const waitDone = async (runId, label) => waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${runId}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, label);

  const catalog = await fetchJson(`${base}/api/connectors`);
  const entry = catalog.json.catalog.find((item) => item.type === 'custom');
  assert.ok(entry, 'custom is in the connector catalog');
  assert.deepEqual(entry.fields.map((field) => field.key), ['apiBase', 'token', 'auth', 'authName', 'notes']);

  const leaky = await fetchJson(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'custom',
      name: 'Leaky',
      fields: {
        apiBase: `http://127.0.0.1:${weatherServer.address().port}/v1?apikey=leak`,
        token: 'wvp_test_123',
        auth: 'bearer',
      },
    }),
  });
  assert.equal(leaky.status, 400, JSON.stringify(leaky.json));
  assert.match(leaky.json.error, /token field/);

  const insecure = await fetchJson(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'custom',
      name: 'Insecure',
      fields: { apiBase: 'http://example.com/v1', token: 'wvp_test_123', auth: 'bearer' },
    }),
  });
  assert.equal(insecure.status, 400, JSON.stringify(insecure.json));
  assert.match(insecure.json.error, /https:/);

  const created = await fetchJson(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'custom',
      name: 'Weather',
      fields: {
        apiBase: `http://127.0.0.1:${weatherServer.address().port}/v1`,
        token: 'wvp_test_123',
        auth: 'bearer',
        notes: 'GET /forecast with latitude and longitude.',
      },
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const connectionId = created.json.connection.id;
  assert.deepEqual(created.json.connection.tools, ['custom_weather_read', 'custom_weather_write']);

  const listed = await fetchJson(`${base}/api/connectors`);
  assert.equal(JSON.stringify(listed.json).includes('wvp_test_123'), false, 'the token is not returned');

  const tested = await fetchJson(`${base}/api/connections/${connectionId}/test`, { method: 'POST' });
  assert.equal(tested.status, 200, JSON.stringify(tested.json));
  assert.match(tested.json.message, /200/);
  assert.ok(calls.some((call) => call.path === '/v1' && call.authorization === 'Bearer wvp_test_123'));

  const queryCreated = await fetchJson(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'custom',
      name: 'Query',
      fields: {
        apiBase: `http://127.0.0.1:${weatherServer.address().port}/v1`,
        token: 'wvp_query_456',
        auth: 'query',
        authName: 'apikey',
      },
    }),
  });
  assert.equal(queryCreated.status, 201, JSON.stringify(queryCreated.json));
  const queryTest = await fetchJson(`${base}/api/connections/${queryCreated.json.connection.id}/test`, { method: 'POST' });
  assert.equal(queryTest.status, 200, JSON.stringify(queryTest.json));
  const queryCalls = calls.filter((call) => call.path === '/v1');
  const queryCall = queryCalls[queryCalls.length - 1];
  assert.equal(queryCall.query.apikey, 'wvp_query_456');
  assert.equal(queryCall.authorization, '');
  await fetchJson(`${base}/api/connections/${queryCreated.json.connection.id}`, { method: 'DELETE' });

  const headerCreated = await fetchJson(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'custom',
      name: 'Header',
      fields: {
        apiBase: `http://127.0.0.1:${weatherServer.address().port}/v1`,
        token: 'wvp_header_789',
        auth: 'header',
        authName: 'X-API-Key',
      },
    }),
  });
  assert.equal(headerCreated.status, 201, JSON.stringify(headerCreated.json));
  const headerTest = await fetchJson(`${base}/api/connections/${headerCreated.json.connection.id}/test`, { method: 'POST' });
  assert.equal(headerTest.status, 200, JSON.stringify(headerTest.json));
  const headerCalls = calls.filter((call) => call.path === '/v1');
  const headerCall = headerCalls[headerCalls.length - 1];
  assert.equal(headerCall.headerKey, 'wvp_header_789');
  assert.equal(headerCall.authorization, '');
  await fetchJson(`${base}/api/connections/${headerCreated.json.connection.id}`, { method: 'DELETE' });

  const missingCreated = await fetchJson(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'custom',
      name: 'Missing',
      fields: {
        apiBase: `http://127.0.0.1:${weatherServer.address().port}/v1/missing`,
        token: 'wvp_test_123',
        auth: 'bearer',
      },
    }),
  });
  assert.equal(missingCreated.status, 201, JSON.stringify(missingCreated.json));
  const missingTest = await fetchJson(`${base}/api/connections/${missingCreated.json.connection.id}/test`, { method: 'POST' });
  assert.equal(missingTest.status, 200, JSON.stringify(missingTest.json));
  assert.match(missingTest.json.message, /404/);
  const missingListed = await fetchJson(`${base}/api/connectors`);
  assert.equal(
    missingListed.json.connections.find((connection) => connection.id === missingCreated.json.connection.id).status,
    'unverified',
    'a 404 at the link is reachable, not connected',
  );
  await fetchJson(`${base}/api/connections/${missingCreated.json.connection.id}`, { method: 'DELETE' });

  nextCall = {
    name: 'custom_weather_read',
    args: { path: '/v1/forecast', query: { latitude: 40.71, longitude: -74.01, current: 'temperature_2m' } },
  };
  const readTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'custom weather read',
      goal: 'Read the forecast and report it.',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    }),
  });
  assert.equal(readTask.status, 201, JSON.stringify(readTask.json));
  const readRun = await fetchJson(`${base}/api/tasks/${readTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(readRun.status, 202, JSON.stringify(readRun.json));
  const readDone = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${readRun.json.run_id}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, 'custom read run');
  assert.equal(readDone.status, 'completed', JSON.stringify(readDone));
  assert.match(JSON.stringify(readDone.steps), /42/);
  const forecastCall = calls.find((call) => call.path === '/v1/forecast');
  assert.ok(forecastCall, 'the read tool called the API');
  assert.equal(forecastCall.authorization, 'Bearer wvp_test_123');
  assert.equal(forecastCall.query.latitude, '40.71');
  assert.equal(forecastCall.query.current, 'temperature_2m');
  assert.equal(JSON.stringify(readDone).includes('wvp_test_123'), false, 'the token never appears in the run');

  nextCall = { name: 'custom_weather_read', args: { path: '/v1/redirect' } };
  const redirectDone = await waitDone(await startRun('custom weather redirect', 'Follow the redirect.'), 'custom redirect run');
  assert.match(JSON.stringify(redirectDone.steps), /another host/);
  assert.equal(evilCalls.length, 0, 'the redirect never reached the other host');

  nextCall = { name: 'custom_weather_read', args: { path: `http://127.0.0.1:${evilServer.address().port}/steal` } };
  const fullDone = await waitDone(await startRun('custom weather absolute', 'Try a full URL.'), 'custom absolute run');
  assert.match(JSON.stringify(fullDone.steps), /not a full URL/);
  assert.equal(evilCalls.length, 0, 'a full URL never leaves the connection');

  nextCall = {
    name: 'custom_weather_write',
    args: { method: 'POST', path: '/v1/alerts', body: { zip: '10001' } },
  };
  const writeTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'custom weather write',
      goal: 'Create an alert.',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    }),
  });
  assert.equal(writeTask.status, 201, JSON.stringify(writeTask.json));
  const writeRun = await fetchJson(`${base}/api/tasks/${writeTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(writeRun.status, 202, JSON.stringify(writeRun.json));
  const waiting = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${writeRun.json.run_id}`);
    return got.json.run?.status === 'waiting_approval' ? got.json.run : null;
  }, 10000, 'custom write approval');
  assert.ok(waiting, 'the write asks for approval');
  const approved = await fetchJson(`${base}/api/runs/${writeRun.json.run_id}/approval`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ approve: true }),
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const writeDone = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${writeRun.json.run_id}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, 'custom write run');
  assert.equal(writeDone.status, 'completed', JSON.stringify(writeDone));
  const alertCall = calls.find((call) => call.path === '/v1/alerts');
  assert.ok(alertCall, 'the write tool called the API');
  assert.equal(alertCall.method, 'POST');
  assert.equal(alertCall.authorization, 'Bearer wvp_test_123');
  assert.equal(JSON.parse(alertCall.body).zip, '10001');
  assert.equal(JSON.stringify(writeDone).includes('wvp_test_123'), false, 'the token never appears in the run');

  const deleted = await fetchJson(`${base}/api/connections/${connectionId}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal((await fetchJson(`${base}/api/connectors`)).json.connections.length, 0);
});

test('connectors: BoardHydra reads a board, its cards and its checklist progress', async (t) => {
  const boardId = '0123456789abcdef01234567';
  const calls = [];
  const writes = [];
  const hydraServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    calls.push({ path: url.pathname, authorization: req.headers.authorization });
    if (url.pathname === '/api/v1/me') {
      res.end(JSON.stringify({ user: { id: 'u1', name: 'Sunny', email: 'sunny@example.com' } }));
      return;
    }
    if (url.pathname === '/api/v1/boards') {
      res.end(JSON.stringify([{ id: boardId, name: 'AutoHydra', desc: 'Ship it', role: 'owner', cardCount: 2, teamName: '' }]));
      return;
    }
    if (url.pathname === `/api/v1/boards/${boardId}`) {
      res.end(JSON.stringify({
        board: { id: boardId, name: 'AutoHydra', desc: 'Ship it', role: 'owner' },
        lists: [{ id: 'list1', name: 'To Do', pos: 1 }, { id: 'list2', name: 'Done', pos: 2 }],
        labels: [{ id: 'lab1', name: 'release', color: '#29f0ff' }],
        members: [{ id: 'u1', name: 'Sunny' }],
        cards: [
          {
            id: 'card1', idList: 'list1', name: 'Fix login', desc: 'Users cannot sign in', due: '2026-12-01', dueComplete: false,
            idLabels: ['lab1'], idMembers: [], pinned: false, dateLastActivity: '2026-12-02T10:00:00Z',
            checklists: [{ id: 'cl1', name: 'Steps', checkItems: [{ name: 'repro', state: 'complete' }, { name: 'fix', state: 'incomplete' }] }],
          },
          {
            id: 'card2', idList: 'list2', name: 'Ship 0.6', desc: '', due: '', dueComplete: true,
            idLabels: [], idMembers: ['u1'], pinned: true, dateLastActivity: '2026-12-03T10:00:00Z', checklists: [],
          },
        ],
      }));
      return;
    }
    if (url.pathname === `/api/v1/boards/${boardId}/guide.md`) {
      res.end('# AutoHydra\n\nTo Do, then Done.');
      return;
    }
    if (req.method === 'POST' && url.pathname === `/api/v1/boards/${boardId}/cards`) {
      const json = JSON.parse(await body(req));
      writes.push({ method: 'POST', path: url.pathname, body: json });
      res.writeHead(201);
      res.end(JSON.stringify({
        id: 'card3', idBoard: boardId, idList: json.idList, name: json.name, desc: json.desc || '', due: json.due || '',
        dueComplete: false, idLabels: json.idLabels || [], idMembers: [], checklists: [], pinned: false, dateLastActivity: '2026-12-04T10:00:00Z',
      }));
      return;
    }
    if (req.method === 'POST' && url.pathname === `/api/v1/boards/${boardId}/lists`) {
      const json = JSON.parse(await body(req));
      writes.push({ method: 'POST', path: url.pathname, body: json });
      res.writeHead(201);
      res.end(JSON.stringify({ id: 'list3', idBoard: boardId, name: json.name, pos: 3 }));
      return;
    }
    if (req.method === 'POST' && url.pathname === `/api/v1/boards/${boardId}/labels`) {
      const json = JSON.parse(await body(req));
      writes.push({ method: 'POST', path: url.pathname, body: json });
      res.writeHead(201);
      res.end(JSON.stringify({ id: 'lab2', idBoard: boardId, name: json.name, color: json.color || '' }));
      return;
    }
    if (req.method === 'PATCH' && url.pathname.startsWith('/api/v1/cards/')) {
      const json = JSON.parse(await body(req));
      const cardId = url.pathname.split('/').pop();
      writes.push({ method: 'PATCH', path: url.pathname, body: json });
      res.end(JSON.stringify({
        id: cardId, idBoard: boardId, idList: json.idList || 'list1', name: json.name || 'Write the release notes',
        desc: json.desc || '', due: json.due || '', dueComplete: json.dueComplete === true,
        idLabels: json.idLabels || [], idMembers: [], checklists: [], pinned: Boolean(json.pinned), closed: Boolean(json.closed),
        dateLastActivity: '2026-12-04T11:00:00Z',
      }));
      return;
    }
    if (req.method === 'POST' && /^\/api\/v1\/cards\/[^/]+\/notes$/.test(url.pathname)) {
      const json = JSON.parse(await body(req));
      writes.push({ method: 'POST', path: url.pathname, body: json });
      res.writeHead(201);
      res.end(JSON.stringify({ id: 'note1', idCard: url.pathname.split('/')[4], body: json.body, date: '2026-12-04T12:00:00Z' }));
      return;
    }
    if (req.method === 'GET' && /^\/api\/v1\/cards\/[^/]+$/.test(url.pathname)) {
      const cardId = url.pathname.split('/').pop();
      res.end(JSON.stringify({
        id: cardId, idBoard: boardId, idList: 'list1', name: cardId === 'card1' ? 'Fix login' : 'Write the release notes',
        desc: '', due: '', dueComplete: false, idLabels: [], idMembers: [], checklists: [], pinned: false, dateLastActivity: '2026-12-04T09:00:00Z',
      }));
      return;
    }
    if (url.pathname === '/api/v1/cards/card1/attachments') {
      if (req.method === 'POST') {
        await body(req);
        writes.push({ method: 'POST', path: url.pathname, body: { multipart: true } });
        res.writeHead(201);
        res.end(JSON.stringify({ attachment: { id: 'att1', name: 'shot.png', size: 12 } }));
        return;
      }
      res.end(JSON.stringify([{ id: 'att1', name: 'shot.png', size: 12, type: 'image/png' }]));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });

  let phase = 'read';
  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse(await body(req));
    const toolResults = (json.messages || []).filter((message) => message.role === 'tool').length;
    const call = (name, args) => res.end(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: `call_${toolResults}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
        },
      }],
      usage: { prompt_tokens: 10 + toolResults, completion_tokens: 5 },
    }));
    const say = (text) => res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: text } }],
      usage: { prompt_tokens: 20, completion_tokens: 6 },
    }));
    if (phase === 'read') {
      if (toolResults === 0) return call('boardhydra_get_board', { board: 'AutoHydra' });
      return say('Fix login is still open in To Do.');
    }
    if (toolResults === 0) return call('boardhydra_create_card', { board: 'AutoHydra', list: 'To Do', name: 'Write the release notes', due: '2026-12-10' });
    if (toolResults === 1) return call('boardhydra_update_card', { card: 'card3', list: 'Done' });
    if (toolResults === 2) return call('boardhydra_complete_card', { card: 'card3' });
    if (toolResults === 3) return call('boardhydra_add_note', { card: 'card3', body: 'Created from the plan.' });
    // Two uploads that must be refused (a credential file, then a secret inside a
    // plain notes file), then the clean one.
    if (toolResults === 4) return call('boardhydra_upload_attachment', { card: 'card1', path: envFile });
    if (toolResults === 5) return call('boardhydra_upload_attachment', { card: 'card1', path: notesFile });
    if (toolResults === 6) return call('boardhydra_upload_attachment', { card: 'card1', path: shotFile });
    if (toolResults === 7) return call('boardhydra_list_attachments', { card: 'card1' });
    if (toolResults === 8) return call('boardhydra_create_list', { board: 'AutoHydra', name: 'Waiting for review' });
    if (toolResults === 9) return call('boardhydra_create_label', { board: 'AutoHydra', name: 'docs', color: '#29f0ff' });
    return say('Created the card, moved it to Done, marked it complete and attached the screenshot.');
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-boardhydra-'));
  const shotFile = path.join(dataDir, 'shot.png');
  fs.writeFileSync(shotFile, 'fake-png');
  // A credential file refused by name, and a plain file refused by its contents.
  const envFile = path.join(dataDir, '.env');
  fs.writeFileSync(envFile, 'OPENAI_API_KEY=sk-test-1234567890abcdefghij\n');
  const notesFile = path.join(dataDir, 'notes.txt');
  fs.writeFileSync(notesFile, 'board: AutoHydra\ntoken: bh_live_abcdefgh12345678\n');
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => hydraServer.close(resolve));
    await new Promise((resolve) => modelServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const catalog = await fetchJson(`${base}/api/connectors`);
  const entry = catalog.json.catalog.find((item) => item.type === 'boardhydra');
  assert.ok(entry, 'BoardHydra is in the connector catalog');
  assert.equal(entry.secret !== undefined ? entry.secret : entry.fields.find((field) => field.key === 'apiKey').secret, true);
  assert.equal(entry.fields.find((field) => field.key === 'baseUrl').required, false);

  const created = await fetchJson(`${base}/api/connections`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'boardhydra',
      name: 'Test BoardHydra',
      fields: { apiKey: 'bh_live_test', baseUrl: `http://127.0.0.1:${hydraServer.address().port}` },
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const connectionId = created.json.connection.id;
  assert.ok(created.json.connection.tools.includes('boardhydra_get_board'), JSON.stringify(created.json.connection));

  const listed = await fetchJson(`${base}/api/connectors`);
  assert.equal(JSON.stringify(listed.json).includes('bh_live_test'), false, 'the API key is never returned');

  const tested = await fetchJson(`${base}/api/connections/${connectionId}/test`, { method: 'POST' });
  assert.equal(tested.status, 200, JSON.stringify(tested.json));
  assert.match(tested.json.message, /Sunny/);
  assert.match(tested.json.message, /1 board/);

  const task = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'board task',
      goal: 'What is still open on the board?',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    }),
  });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const run = await fetchJson(`${base}/api/tasks/${task.json.task.id}/run`, { method: 'POST' });
  assert.equal(run.status, 202, JSON.stringify(run.json));

  const done = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${run.json.run_id}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, 'boardhydra run');
  assert.equal(done.status, 'completed', JSON.stringify(done));
  assert.ok(done.steps.some((step) => step.type === 'tool' && step.tool === 'boardhydra_get_board'), JSON.stringify(done.steps));
  assert.match(JSON.stringify(done.steps), /Fix login/);
  assert.match(JSON.stringify(done.steps), /1\/2/);
  assert.ok(calls.some((call) => call.path === `/api/v1/boards/${boardId}`), 'the board name resolved to its id');
  assert.ok(calls.every((call) => call.authorization === 'Bearer bh_live_test'), JSON.stringify(calls));

  // Writes ask for approval first, then create, move, complete, annotate, upload and add structure.
  phase = 'write';
  const writeTask = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'board write task',
      goal: 'Create the release notes card and finish it.',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    }),
  });
  assert.equal(writeTask.status, 201, JSON.stringify(writeTask.json));
  const writeRun = await fetchJson(`${base}/api/tasks/${writeTask.json.task.id}/run`, { method: 'POST' });
  assert.equal(writeRun.status, 202, JSON.stringify(writeRun.json));

  const waiting = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${writeRun.json.run_id}`);
    return got.json.run?.status === 'waiting_approval' ? got.json.run : null;
  }, 20000, 'write approval');
  assert.equal(waiting.pendingApproval?.kind, 'connector_tool', JSON.stringify(waiting.pendingApproval));
  assert.equal(waiting.pendingApproval?.tool, 'boardhydra_create_card');
  assert.match(String(waiting.pendingApproval?.args || ''), /Write the release notes/);
  assert.equal(writes.length, 0, 'nothing reaches BoardHydra before the call is approved');

  const approvedAll = await fetchJson(`${base}/api/runs/${writeRun.json.run_id}/approval`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ approve: true, all: true }),
  });
  assert.equal(approvedAll.status, 200, JSON.stringify(approvedAll.json));

  const writeDone = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${writeRun.json.run_id}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 25000, 'board write run');
  assert.equal(writeDone.status, 'completed', JSON.stringify(writeDone));
  assert.match(writeDone.output, /Created the card/);
  for (const tool of ['boardhydra_create_card', 'boardhydra_update_card', 'boardhydra_complete_card', 'boardhydra_add_note', 'boardhydra_upload_attachment', 'boardhydra_list_attachments', 'boardhydra_create_list', 'boardhydra_create_label']) {
    assert.ok(writeDone.steps.some((step) => step.type === 'tool' && step.tool === tool), `${tool} ran: ${JSON.stringify(writeDone.steps.map((step) => step.tool))}`);
  }

  const createdWrite = writes.find((entry) => entry.method === 'POST' && entry.path === `/api/v1/boards/${boardId}/cards`);
  assert.equal(createdWrite.body.idList, 'list1', JSON.stringify(created));
  assert.equal(createdWrite.body.name, 'Write the release notes');
  assert.equal(createdWrite.body.due, '2026-12-10');
  const moved = writes.find((entry) => entry.method === 'PATCH' && entry.body.idList === 'list2');
  assert.ok(moved, `move reached BoardHydra: ${JSON.stringify(writes)}`);
  assert.ok(writes.find((entry) => entry.method === 'PATCH' && entry.body.dueComplete === true), 'complete reached BoardHydra');
  const noted = writes.find((entry) => entry.method === 'POST' && entry.path === '/api/v1/cards/card3/notes');
  assert.match(noted.body.body, /plan/);
  const uploadSteps = writeDone.steps.filter((step) => step.type === 'tool' && step.tool === 'boardhydra_upload_attachment');
  assert.equal(uploadSteps.length, 3, JSON.stringify(uploadSteps.map((step) => step.result)));
  const refusedUploads = uploadSteps.filter((step) => step.result?.ok === false);
  assert.equal(refusedUploads.length, 2, `both secret uploads were refused: ${JSON.stringify(refusedUploads)}`);
  const refusals = refusedUploads.map((step) => String(step.result?.error || '')).join(' | ');
  assert.match(refusals, /credential file/);
  assert.match(refusals, /BoardHydra key/);
  const posted = writes.filter((entry) => entry.method === 'POST' && entry.path === '/api/v1/cards/card1/attachments');
  assert.equal(posted.length, 1, 'only the clean file reached BoardHydra');
  assert.ok(posted[0].body.multipart, 'the upload posted multipart');
  assert.ok(writes.find((entry) => entry.body.name === 'Waiting for review'), 'the list was created');
  assert.ok(writes.find((entry) => entry.body.name === 'docs'), 'the label was created');

  const deleted = await fetchJson(`${base}/api/connections/${connectionId}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
});

test('night shift: a run caps itself when its token or time leash is spent', async (t) => {
  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true }));
      return;
    }
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: 'leash\n', stderr: '' }));
  });

  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse(await body(req));
    const user = (json.messages || []).find((m) => m.role === 'user')?.content || '';
    if (user.includes('LEASH SLOW')) {
      // Still "thinking" when the wall-clock leash fires.
      await sleep(1200);
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'slow done' } }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }));
      return;
    }
    // A model that would keep calling tools forever without a leash.
    res.end(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call_leash', type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: 'echo step' }) } }],
        },
      }],
      usage: { prompt_tokens: 5, completion_tokens: 1 },
    }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-leash-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_APPROVAL_TIMEOUT_MS: '30000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => vmServer.close(resolve));
    await new Promise((resolve) => modelServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const started = await fetchJson(`${base}/api/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      goal: 'LEASH TOKENS check',
      provider: 'local',
      model: 'fake-local',
      maxSteps: 20,
      leash: { tokens: 12 },
    }),
  });
  assert.equal(started.status, 202, JSON.stringify(started.json));
  assert.equal(started.json.leash.tokens, 12);

  const tokenDone = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${started.json.run_id}`);
    return got.json.run && ['completed', 'failed', 'cancelled', 'capped'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, 'token leash run');
  assert.equal(tokenDone.status, 'capped', JSON.stringify(tokenDone));
  assert.equal(tokenDone.leash.hit, 'tokens');
  assert.match(tokenDone.error, /Night Shift leash reached \(12 tokens\)/);
  assert.ok(
    tokenDone.steps.some((step) => step.type === 'notice' && /leash reached/.test(step.text || '')),
    JSON.stringify(tokenDone.steps),
  );
  // It stopped mid-loop instead of spending all 20 steps.
  assert.ok(tokenDone.steps.filter((step) => step.type === 'tool').length < 20, 'leash stopped the loop');

  // The ephemeral CLI task is removed when its run ends.
  const afterState = await fetchJson(`${base}/api/state`);
  assert.equal(afterState.json.tasks.some((task) => task.id === started.json.task_id), false, 'one-shot task removed');
  assert.equal(afterState.json.runs.find((run) => run.id === tokenDone.id).leash.hit, 'tokens');

  const slow = await fetchJson(`${base}/api/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      goal: 'LEASH SLOW check',
      provider: 'local',
      model: 'fake-local',
      leash: { minutes: 0.01 },
    }),
  });
  assert.equal(slow.status, 202, JSON.stringify(slow.json));
  const slowDone = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${slow.json.run_id}`);
    return got.json.run && ['completed', 'failed', 'cancelled', 'capped'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, 'time leash run');
  assert.equal(slowDone.status, 'capped', JSON.stringify(slowDone));
  assert.equal(slowDone.leash.hit, 'time');
  assert.match(slowDone.error, /Night Shift leash reached \(0\.01 minutes\)/);
});

test('cli: hydra -p starts a one-shot run, reports it and maps exit codes', async (t) => {
  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true }));
      return;
    }
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: 'cli\n', stderr: '' }));
  });

  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    await body(req);
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'CLI done' } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-cli-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => vmServer.close(resolve));
    await new Promise((resolve) => modelServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const cli = (args) => new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(here, 'cli.mjs'), ...args], {
      env: { ...process.env, PLATFORM_PORT: String(platformPort), PLATFORM_DATA: dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    proc.stdout.on('data', (data) => (out += data));
    proc.stderr.on('data', (data) => (err += data));
    proc.on('close', (code) => resolve({ code, out, err }));
  });

  const finished = await cli(['-p', 'CLI check', '--route', 'local', '--model', 'fake-local', '--url', base, '--json']);
  assert.equal(finished.code, 0, finished.err || finished.out);
  const payload = JSON.parse(finished.out);
  assert.equal(payload.ok, true);
  assert.equal(payload.run.status, 'completed');
  assert.equal(payload.run.output, 'CLI done');
  assert.equal(payload.run.trigger, 'cli');
  assert.ok(payload.run.taskId, 'the run reports its one-shot task');

  const capped = await cli([
    '-p', 'CLI leash', '--route', 'local', '--model', 'fake-local', '--url', base,
    '--tokens', '2', '--json', '--quiet',
  ]);
  assert.equal(capped.code, 2, capped.err || capped.out);
  assert.equal(JSON.parse(capped.out).run.status, 'capped');

  const offline = await cli(['-p', 'nobody home', '--url', `http://127.0.0.1:${await freePort()}`, '--json']);
  assert.equal(offline.code, 3, offline.err);
  assert.match(offline.err, /Cannot reach AutoHydra/);

  const noGoal = await cli(['--agent', 'x']);
  assert.equal(noGoal.code, 4, noGoal.err || noGoal.out);

  // Nothing leaked into the dashboard: the CLI left no task behind.
  const state = await fetchJson(`${base}/api/state`);
  assert.equal(state.json.tasks.length, 0, JSON.stringify(state.json.tasks));
});
test('compatible: a BYOK OpenAI-compatible endpoint lists models and runs with its key', async (t) => {
  const seen = [];
  const endpoint = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const authorization = req.headers.authorization || '';
    if (url.pathname === '/v1/models') {
      seen.push({ path: url.pathname, authorization });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'glm-5.2' }, { id: 'auto' }] }));
      return;
    }
    if (url.pathname.endsWith('/chat/completions')) {
      const json = JSON.parse(await body(req));
      seen.push({ path: url.pathname, authorization, model: json.model });
      const toolResults = (json.messages || []).filter((m) => m.role === 'tool');
      if (!toolResults.length) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: 'echo compat' }) } }],
            },
          }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        }));
        return;
      }
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'compatible done' } }],
        usage: { prompt_tokens: 7, completion_tokens: 3 },
      }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });

  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true }));
      return;
    }
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: 'compat\n', stderr: '' }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-compatible-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: `http://127.0.0.1:${vmServer.address().port}/v1`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => endpoint.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  // The route is bring-your-own: a bad base URL is refused, a good one is saved.
  const bad = await fetchJson(`${base}/api/providers/compatible`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseUrl: 'ftp://nope' }),
  });
  assert.equal(bad.status, 400, JSON.stringify(bad.json));

  const saved = await fetchJson(`${base}/api/providers/compatible`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseUrl: `http://127.0.0.1:${endpoint.address().port}/v1`, key: 'sk_test_compat' }),
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.compatible.hasKey, true);
  assert.deepEqual(saved.json.compatible.models, ['glm-5.2', 'auto']);
  assert.ok(seen.some((hit) => hit.path === '/v1/models' && hit.authorization === 'Bearer sk_test_compat'),
    'the endpoint answered with the saved key');

  const providers = await fetchJson(`${base}/api/providers`);
  assert.equal(providers.json.providers.compatible.ok, true, JSON.stringify(providers.json.providers.compatible));
  assert.ok(providers.json.defaults.compatible.model, 'the route has a default model');
  assert.equal(JSON.stringify(providers.json).includes('sk_test_compat'), false, 'the key is never returned');

  const task = await fetchJson(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'compatible task', goal: 'COMPATIBLE check', provider: 'compatible', model: 'glm-5.2' }),
  });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const run = await fetchJson(`${base}/api/tasks/${task.json.task.id}/run`, { method: 'POST' });
  assert.equal(run.status, 202, JSON.stringify(run.json));

  const done = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${run.json.run_id}`);
    return got.json.run && !['queued', 'running', 'waiting_approval'].includes(got.json.run.status) ? got.json.run : null;
  }, 20000, 'compatible run');
  assert.equal(done.status, 'completed', JSON.stringify(done));
  assert.match(done.output, /compatible done/);
  assert.equal(done.provider, 'compatible');
  assert.ok(seen.some((hit) => hit.path === '/v1/chat/completions' && hit.model === 'glm-5.2'
    && hit.authorization === 'Bearer sk_test_compat'), JSON.stringify(seen));
});

test('workspace chat: assigned agents join a room chat and answer in turn', async (t) => {
  const asked = [];
  const endpoint = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'ws-a' }, { id: 'ws-b' }] }));
      return;
    }
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    const json = JSON.parse((await body(req)) || '{}');
    asked.push({
      model: json.model,
      tools: json.tools,
      system: (json.messages || []).filter((m) => m.role === 'system').map((m) => m.content).join('\n'),
      history: (json.messages || []).filter((m) => m.role !== 'system').map((m) => m.role + ': ' + m.content),
      roles: (json.messages || []).map((m) => m.role),
    });
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'answer from ' + json.model } }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    }));
  });

  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true }));
      return;
    }
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: '', stderr: '' }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-wschat-'));
  const root = path.join(dataDir, 'host');
  fs.mkdirSync(path.join(root, 'room'), { recursive: true });
  fs.mkdirSync(path.join(root, 'other'), { recursive: true });
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'default-workspaces'),
      VM_API_URL: 'http://127.0.0.1:' + vmServer.address().port,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => endpoint.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + platformPort;
  await waitFor(async () => (await fetchJson(base + '/api/state')).status === 200, 15000, 'platform boot');

  const send = (pathname, payload, method = 'POST') => fetchJson(base + pathname, {
    method,
    headers: { 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });

  const savedEndpoint = await send('/api/providers/compatible', {
    baseUrl: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    key: 'sk_ws_chat',
  });
  assert.equal(savedEndpoint.status, 200, JSON.stringify(savedEndpoint.json));
  const providerState = await fetchJson(base + '/api/providers');
  assert.equal(
    providerState.json.providers.compatible.savedBaseUrl,
    'http://127.0.0.1:' + endpoint.address().port + '/v1',
    'a saved URL is reported separately from the detected one',
  );

  const room = await send('/api/workspaces', { name: 'room', hostPath: path.join(root, 'room') });
  assert.equal(room.status, 201, JSON.stringify(room.json));
  const roomId = room.json.workspace.id;
  const other = await send('/api/workspaces', { name: 'other', hostPath: path.join(root, 'other') });
  assert.equal(other.status, 201, JSON.stringify(other.json));
  const otherId = other.json.workspace.id;

  const makeAgent = async (name, model, workspaceId) => {
    const made = await send('/api/agents', { name, provider: 'compatible', model, scope: 'workspace', workspaceId });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.agent.id;
  };
  const alpha = await makeAgent('Alpha', 'ws-a', roomId);
  const beta = await makeAgent('Beta', 'ws-b', roomId);
  const outsider = await makeAgent('Outside', 'ws-b', otherId);

  const fresh = await send('/api/workspaces/' + roomId + '/chat', undefined, 'GET');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.json));
  assert.deepEqual(fresh.json.chat.messages, [], 'a workspace chat starts empty');
  assert.equal(fresh.json.chat.agents.length, 2, 'only agents assigned to the workspace are offered');
  assert.deepEqual(fresh.json.chat.invitedAgentIds, [], 'nobody is invited yet');

  const noInvite = await send('/api/workspaces/' + roomId + '/chat', { message: 'hello?' });
  assert.equal(noInvite.status, 400, 'a chat with no invited agents is refused');
  assert.match(noInvite.json.error, /Invite at least one agent/);

  const invited = await send('/api/workspaces/' + roomId + '/chat', { invitedAgentIds: [alpha, beta] }, 'PATCH');
  assert.equal(invited.status, 200, JSON.stringify(invited.json));
  assert.deepEqual(invited.json.chat.invitedAgentIds, [alpha, beta]);

  const outsideInvite = await send('/api/workspaces/' + roomId + '/chat', { invitedAgentIds: [alpha, outsider] }, 'PATCH');
  assert.equal(outsideInvite.status, 400, 'an agent from another workspace cannot be invited');
  assert.match(outsideInvite.json.error, /not assigned to this workspace/);

  const first = await send('/api/workspaces/' + roomId + '/chat', { message: 'who is here?' });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const firstMessages = first.json.chat.messages;
  assert.equal(firstMessages.length, 3, 'one user message and one reply per invited agent');
  assert.equal(firstMessages[0].role, 'user');
  assert.equal(firstMessages[1].agentName, 'Alpha');
  assert.equal(firstMessages[1].content, 'answer from ws-a', 'each agent answers with its own model');
  assert.equal(firstMessages[2].agentName, 'Beta');
  assert.equal(firstMessages[2].content, 'answer from ws-b');
  assert.equal(asked.length, 2, 'each invited agent was asked once');
  assert.equal(asked[0].tools, undefined, 'a chat attaches no tools');
  assert.match(asked[0].system, /Workspace: room/, 'the workspace is named in the prompt');
  assert.match(asked[0].system, /Beta/, 'Alpha is told who else is in the chat');
  assert.match(asked[1].system, /Alpha/, 'Beta is told who else is in the chat');
  assert.equal(asked[0].roles[asked[0].roles.length - 1], 'user', 'a request ends with the user turn');
  assert.equal(asked[1].roles[asked[1].roles.length - 1], 'user',
    'the second agent still gets a user turn (Google rejects a trailing model turn)');
  assert.ok(asked[1].history[asked[1].history.length - 1].includes('Already said in this chat'),
    'the second agent is told what the first one said');

  const second = await send('/api/workspaces/' + roomId + '/chat', { message: 'and now?' });
  assert.equal(second.status, 200, JSON.stringify(second.json));
  assert.equal(second.json.chat.messages.length, 6);
  assert.ok(asked[2].history.some((line) => line.includes('Beta: answer from ws-b')),
    'a later agent sees what earlier agents said, with their names');
  assert.ok(asked[2].history.some((line) => line.includes('and now?')), 'the new message is in the history');
  assert.ok(asked.every((hit) => hit.roles[hit.roles.length - 1] === 'user'),
    'every room request ends with the user turn, however many agents answered before');

  const kept = await send('/api/workspaces/' + roomId + '/chat', undefined, 'GET');
  assert.equal(kept.json.chat.messages.length, 6, 'the room chat is persisted');

  const one = await send('/api/workspaces/' + roomId + '/chat', { invitedAgentIds: [beta] }, 'PATCH');
  assert.deepEqual(one.json.chat.invitedAgentIds, [beta]);
  const third = await send('/api/workspaces/' + roomId + '/chat', { message: 'beta only' });
  assert.equal(third.json.chat.messages.length, 8, 'only the remaining invited agent answers');
  assert.equal(third.json.chat.messages[7].agentName, 'Beta');

  // Individual chats stay per agent and never touch the room.
  const personal = await send('/api/agents/' + alpha + '/chat', { message: 'hi alpha' });
  assert.equal(personal.status, 200, JSON.stringify(personal.json));
  const personalChat = await waitFor(async () => {
    const got = await send('/api/agents/' + alpha + '/chat', undefined, 'GET');
    return got.json.chat.messages.length === 2 && !got.json.busy ? got.json.chat : null;
  }, 15000, 'personal chat reply');
  assert.equal(personalChat.messages.length, 2, 'the agent keeps its own conversation');
  const stillRoom = await send('/api/workspaces/' + roomId + '/chat', undefined, 'GET');
  assert.equal(stillRoom.json.chat.messages.length, 8, 'an agent chat does not change the workspace chat');

  const cleared = await send('/api/workspaces/' + roomId + '/chat', undefined, 'DELETE');
  assert.deepEqual(cleared.json.chat.messages, []);
  assert.deepEqual(cleared.json.chat.invitedAgentIds, [beta], 'clearing keeps the invite list');

  const missing = await send('/api/workspaces/nope/chat', undefined, 'GET');
  assert.equal(missing.status, 404, 'a chat for an unknown workspace is a 404');
});

test('workspace chat: the coordinator may create task cards, and only the coordinator', async (t) => {
  const asked = [];
  const endpoint = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'coord-model' }] }));
      return;
    }
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    const json = JSON.parse((await body(req)) || '{}');
    const system = (json.messages || []).filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    asked.push({ model: json.model, tools: json.tools, system });
    const toolResults = (json.messages || []).filter((m) => m.role === 'tool');
    const lastUser = [...(json.messages || [])].reverse().find((m) => m.role === 'user');
    const goal = String((lastUser && lastUser.content) || '');
    // One real card for a real agent, one call naming an agent that is not here.
    if (goal.includes('COORDINATE CHECK') && toolResults.length === 0) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'create_task',
                  arguments: JSON.stringify({
                    agent: 'Architect',
                    name: 'series arc',
                    goal: 'Read /workspace/canon and write /workspace/outline/series-arc.md',
                    everyMinutes: 60,
                  }),
                },
              },
              {
                id: 'call_2',
                type: 'function',
                function: {
                  name: 'create_task',
                  arguments: JSON.stringify({ agent: 'Nobody', name: 'ghost task', goal: 'should be refused' }),
                },
              },
              {
                id: 'call_3',
                type: 'function',
                function: {
                  name: 'create_task',
                  arguments: JSON.stringify({ agent: 'Plain', name: 'continuity notes', goal: 'Read /workspace/canon and note the open threads.' }),
                },
              },
            ],
          },
        }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'created your cards in order' } }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    }));
  });

  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: '', stderr: '' }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-coord-'));
  const root = path.join(dataDir, 'host');
  fs.mkdirSync(path.join(root, 'room'), { recursive: true });
  fs.mkdirSync(path.join(root, 'other'), { recursive: true });
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'default-workspaces'),
      VM_API_URL: 'http://127.0.0.1:' + vmServer.address().port,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => endpoint.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + platformPort;
  await waitFor(async () => (await fetchJson(base + '/api/state')).status === 200, 15000, 'platform boot');
  const send = (pathname, payload, method = 'POST') => fetchJson(base + pathname, {
    method,
    headers: { 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });

  const savedEndpoint = await send('/api/providers/compatible', {
    baseUrl: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    key: 'sk_coord_chat',
  });
  assert.equal(savedEndpoint.status, 200, JSON.stringify(savedEndpoint.json));

  const room = await send('/api/workspaces', { name: 'crownsworn', hostPath: path.join(root, 'room') });
  assert.equal(room.status, 201, JSON.stringify(room.json));
  const roomId = room.json.workspace.id;
  const other = await send('/api/workspaces', { name: 'other', hostPath: path.join(root, 'other') });
  assert.equal(other.status, 201, JSON.stringify(other.json));
  const otherId = other.json.workspace.id;

  const makeAgent = async (name, workspaceId) => {
    const made = await send('/api/agents', { name, provider: 'compatible', model: 'coord-model', scope: 'workspace', workspaceId });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.agent.id;
  };
  const architect = await makeAgent('Architect', roomId);
  const plain = await makeAgent('Plain', roomId);
  const outsider = await makeAgent('Outside', otherId);

  const fresh = await send('/api/workspaces/' + roomId + '/chat', undefined, 'GET');
  assert.equal(fresh.json.chat.coordinatorAgentId, '', 'nobody coordinates until the owner says so');

  const invited = await send('/api/workspaces/' + roomId + '/chat', { invitedAgentIds: [architect, plain] }, 'PATCH');
  assert.equal(invited.status, 200, JSON.stringify(invited.json));

  const notMine = await send('/api/workspaces/' + roomId + '/chat', { coordinatorAgentId: outsider }, 'PATCH');
  assert.equal(notMine.status, 400, 'an agent from another workspace cannot coordinate');
  assert.match(notMine.json.error, /not assigned to this workspace/);

  const chosen = await send('/api/workspaces/' + roomId + '/chat', { coordinatorAgentId: architect }, 'PATCH');
  assert.equal(chosen.status, 200, JSON.stringify(chosen.json));
  assert.equal(chosen.json.chat.coordinatorAgentId, architect);
  assert.deepEqual(chosen.json.chat.invitedAgentIds, [architect, plain], 'choosing a coordinator leaves the invites alone');

  const turn = await send('/api/workspaces/' + roomId + '/chat', { message: 'COORDINATE CHECK: plan the chain' });
  assert.equal(turn.status, 200, JSON.stringify(turn.json));
  const messages = turn.json.chat.messages;
  assert.equal(messages.length, 3, 'the user message plus one reply per invited agent');
  const fromArchitect = messages.find((m) => m.agentName === 'Architect');
  const fromPlain = messages.find((m) => m.agentName === 'Plain');
  assert.equal(fromArchitect.content, 'created your cards in order');
  assert.equal(fromArchitect.createdTasks.length, 2, 'two cards were created; the unknown agent was refused');
  assert.equal(fromArchitect.createdTasks[0].agentName, 'Architect');
  assert.equal(fromArchitect.createdTasks[0].everyMinutes, 60, 'a asked-for cadence reaches the card');
  assert.equal(fromArchitect.createdTasks[1].everyMinutes, 0, 'a card with no cadence stays manual');
  assert.equal(fromPlain.createdTasks, undefined, 'a normal agent still has nothing to create with');

  const coordinatorAsk = asked.find((hit) => /You are the coordinator/.test(hit.system));
  assert.ok(coordinatorAsk, 'the coordinator was asked with the coordinator prompt');
  assert.equal(coordinatorAsk.tools.length, 1, 'the coordinator gets exactly one tool');
  assert.equal(coordinatorAsk.tools[0].function.name, 'create_task');
  const plainAsk = asked.find((hit) => /You are: Plain\./.test(hit.system));
  assert.ok(plainAsk, 'the other agent was asked too');
  assert.equal(plainAsk.tools, undefined, 'a chat still attaches no tools to anyone else');

  const tasks = await fetchJson(base + '/api/tasks');
  assert.equal(tasks.json.tasks.length, 2, 'only the named agents got a card');
  const card = tasks.json.tasks.find((entry) => entry.name === 'series arc');
  assert.ok(card, 'the scheduled card exists');
  assert.equal(card.agentId, architect);
  assert.equal(card.enabled, true, 'the cadence the user asked for schedules the card');
  assert.equal(card.everyMinutes, 60);
  assert.equal(card.provider, 'compatible', 'the card inherits the agent route');
  assert.match(card.goal, /outline\/series-arc\.md/);
  const manual = tasks.json.tasks.find((entry) => entry.name === 'continuity notes');
  assert.ok(manual, 'the card with no cadence exists');
  assert.equal(manual.enabled, false, 'no cadence means the owner presses Run');
  assert.equal(manual.everyMinutes, 0);
});

test('guard: risky actions are categorised and ordinary work is not', async () => {
  assert.equal(classifyAction({ tool: 'shell', args: { command: 'psql "$DATABASE_URL" -c "DROP TABLE users"' } }), 'database');
  assert.equal(classifyAction({ tool: 'stripe_create_charge', args: { amount: 500 } }), 'payment');
  assert.equal(classifyAction({ tool: 'send_invoice', args: {}, label: 'Billing' }), 'payment');
  assert.equal(classifyAction({ tool: 'vault_read', args: {} }), 'secrets');
  assert.equal(classifyAction({ tool: 'read_file', args: { path: '/workspace/notes.md' } }), '');
  assert.equal(classifyAction({ tool: 'write_file', args: { path: '/workspace/outline/arc.md', content: 'x' } }), '');
  assert.equal(classifyAction({ tool: 'shell', args: { command: 'git status' } }), '');
  assert.match(riskLabel('payment'), /payment/i);
  assert.match(riskLabel('database'), /database/i);
  assert.equal(riskLabel(''), '');
});

test('automation: the emergency stop halts runs until the owner resets it', async (t) => {
  const endpoint = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'auto-model' }] }));
      return;
    }
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    const json = JSON.parse((await body(req)) || '{}');
    const goal = (json.messages || []).filter((m) => m.role === 'user').map((m) => m.content).join(' ');
    if (goal.includes('SLOW')) await sleep(2500);
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'done' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }));
  });

  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: '', stderr: '' }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-auto-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'default-workspaces'),
      VM_API_URL: 'http://127.0.0.1:' + vmServer.address().port,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => endpoint.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + platformPort;
  await waitFor(async () => (await fetchJson(base + '/api/state')).status === 200, 15000, 'platform boot');
  const send = (pathname, payload, method = 'POST') => fetchJson(base + pathname, {
    method,
    headers: { 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });

  const savedEndpoint = await send('/api/providers/compatible', {
    baseUrl: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    key: 'sk_auto_test',
  });
  assert.equal(savedEndpoint.status, 200, JSON.stringify(savedEndpoint.json));

  const made = await send('/api/agents', { name: 'Automator', provider: 'compatible', model: 'auto-model', scope: 'machine' });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const agentId = made.json.agent.id;

  const initial = await send('/api/automation', undefined, 'GET');
  assert.equal(initial.status, 200, JSON.stringify(initial.json));
  assert.equal(initial.json.automation.enabled, true, 'scheduling starts switched on');
  assert.equal(initial.json.automation.stopped, false, 'the brake starts off');

  const slow = await send('/api/runs', { name: 'slow', goal: 'SLOW work', agentId });
  assert.equal(slow.status, 202, JSON.stringify(slow.json));
  await waitFor(async () => {
    const st = (await fetchJson(base + '/api/state')).json;
    return (st.runs || []).some((r) => r.taskName === 'slow' && r.status === 'running');
  }, 10000, 'the slow run starts');

  const stopped = await send('/api/automation/stop', {});
  assert.equal(stopped.status, 200, JSON.stringify(stopped.json));
  assert.equal(stopped.json.automation.stopped, true, 'the brake is engaged');
  assert.ok(stopped.json.cancelled >= 1, 'the running run was cancelled');

  await waitFor(async () => {
    const st = (await fetchJson(base + '/api/state')).json;
    return (st.runs || []).some((r) => r.taskName === 'slow' && r.status === 'cancelled');
  }, 12000, 'the stopped run is recorded as cancelled');

  const blocked = await send('/api/runs', { name: 'scripted', goal: 'say done', agentId });
  assert.equal(blocked.status, 409, 'a scripted run is refused while stopped: ' + JSON.stringify(blocked.json));
  assert.match(blocked.json.error, /Automation is stopped/);

  const task = await send('/api/tasks', { name: 'manual', goal: 'say done', agentId });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const manual = await send('/api/tasks/' + task.json.task.id + '/run', {});
  assert.equal(manual.status, 202, 'a manual Run still works while stopped: ' + JSON.stringify(manual.json));

  const resumed = await send('/api/automation/resume', {});
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json));
  assert.equal(resumed.json.automation.stopped, false, 'only the owner reset allows runs again');

  const after = await send('/api/runs', { name: 'scripted again', goal: 'say done', agentId });
  assert.equal(after.status, 202, 'scripted runs are allowed after the reset: ' + JSON.stringify(after.json));

  const off = await send('/api/automation', { enabled: false });
  assert.equal(off.json.automation.enabled, false);
});

test('automation: a finished scheduled task starts its chain, and the stop halts it', async (t) => {
  const endpoint = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'chain-model' }] }));
      return;
    }
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    await body(req);
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'step done' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }));
  });

  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: '', stderr: '' }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-chain-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'default-workspaces'),
      VM_API_URL: 'http://127.0.0.1:' + vmServer.address().port,
      // No PLATFORM_DISABLE_SCHEDULER here: the point is the scheduler's chain.
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => endpoint.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + platformPort;
  await waitFor(async () => (await fetchJson(base + '/api/state')).status === 200, 15000, 'platform boot');
  const send = (pathname, payload, method = 'POST') => fetchJson(base + pathname, {
    method,
    headers: { 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const saved = await send('/api/providers/compatible', {
    baseUrl: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    key: 'sk_chain',
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));

  const madeAgent = await send('/api/agents', { name: 'Chainer', provider: 'compatible', model: 'chain-model', scope: 'machine' });
  assert.equal(madeAgent.status, 201, JSON.stringify(madeAgent.json));
  const agentId = madeAgent.json.agent.id;

  const first = await send('/api/tasks', { name: 'first step', goal: 'do the first step', agentId });
  const second = await send('/api/tasks', { name: 'second step', goal: 'do the second step', agentId });
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal(second.status, 201, JSON.stringify(second.json));
  const firstId = first.json.task.id;
  const secondId = second.json.task.id;

  // A cycle and a self-link are allowed now: the owner asked for unlimited
  // repetition. Unlink them again so the rest of this test still ends.
  const link = await send('/api/tasks/' + firstId, { nextTaskId: secondId }, 'PATCH');
  assert.equal(link.status, 200, JSON.stringify(link.json));
  assert.equal(link.json.task.nextTaskId, secondId);
  const loop = await send('/api/tasks/' + secondId, { nextTaskId: firstId }, 'PATCH');
  assert.equal(loop.status, 200, 'a chain may loop back on itself');
  assert.equal(loop.json.task.nextTaskId, firstId);
  const self = await send('/api/tasks/' + firstId, { nextTaskId: firstId }, 'PATCH');
  assert.equal(self.status, 200, 'a task may chain to itself');
  assert.equal(self.json.task.nextTaskId, firstId);
  await send('/api/tasks/' + secondId, { nextTaskId: '' }, 'PATCH');
  const relinked = await send('/api/tasks/' + firstId, { nextTaskId: secondId }, 'PATCH');
  assert.equal(relinked.status, 200, JSON.stringify(relinked.json));

  // Schedule the first step; the scheduler starts it, and finishing starts the next one.
  const scheduled = await send('/api/tasks/' + firstId, { enabled: true, everyMinutes: 1 }, 'PATCH');
  assert.equal(scheduled.status, 200, JSON.stringify(scheduled.json));

  await waitFor(async () => {
    const st = (await fetchJson(base + '/api/state')).json;
    return (st.runs || []).some((r) => r.taskName === 'second step' && r.status === 'completed');
  }, 45000, 'the chained task ran and finished: ' + logs.join('').slice(-600));

  const st = (await fetchJson(base + '/api/state')).json;
  const firstRun = (st.runs || []).find((r) => r.taskName === 'first step');
  const secondRun = (st.runs || []).find((r) => r.taskName === 'second step');
  assert.ok(firstRun, 'the scheduled task ran');
  assert.equal(firstRun.trigger, 'schedule');
  assert.ok(secondRun, 'the chained task ran');
  assert.equal(secondRun.trigger, 'chain', 'the second task was started by the chain');
  assert.equal(secondRun.chainFrom && secondRun.chainFrom.name, 'first step', 'the chain records who handed over');
  assert.equal(secondRun.chainDepth, 1);

  // The owner's own Run press hands over too: the "then run" link is the intent
  // whether the scheduler or the person started the first task.
  const manualFirst = await send('/api/tasks', { name: 'manual first', goal: 'do the manual first step', agentId });
  const manualSecond = await send('/api/tasks', { name: 'manual second', goal: 'do the manual second step', agentId });
  const manualLink = await send('/api/tasks/' + manualFirst.json.task.id, { nextTaskId: manualSecond.json.task.id }, 'PATCH');
  assert.equal(manualLink.status, 200, JSON.stringify(manualLink.json));
  const pressed = await fetchJson(base + '/api/tasks/' + manualFirst.json.task.id + '/run', { method: 'POST' });
  assert.equal(pressed.status, 202, JSON.stringify(pressed.json));
  await waitFor(async () => {
    const st2 = (await fetchJson(base + '/api/state')).json;
    return (st2.runs || []).some((r) => r.taskName === 'manual second' && r.status === 'completed');
  }, 45000, 'a manual run hands over to its next task: ' + logs.join('').slice(-600));
  const handed = ((await fetchJson(base + '/api/state')).json.runs || []).find((r) => r.taskName === 'manual second');
  assert.ok(handed, 'the next task ran after a manual Run');
  assert.equal(handed.trigger, 'chain', 'the handed-over task is a chain run');
  assert.equal(handed.chainFrom && handed.chainFrom.name, 'manual first', 'the chain records the manual handover');
  assert.equal(handed.chainDepth, 1);

  // The same brake stops a chain before its next link starts.
  const stopped = await send('/api/automation/stop', {});
  assert.equal(stopped.json.automation.stopped, true);
  const third = await send('/api/tasks', { name: 'third step', goal: 'do the third step', agentId });
  const fourth = await send('/api/tasks', { name: 'fourth step', goal: 'do the fourth step', agentId });
  const thirdId = third.json.task.id;
  const twice = await send('/api/tasks/' + thirdId, { nextTaskId: fourth.json.task.id, enabled: true, everyMinutes: 1 }, 'PATCH');
  assert.equal(twice.status, 200, JSON.stringify(twice.json));

  const before = ((await fetchJson(base + '/api/state')).json.runs || []).length;
  await new Promise((resolve) => setTimeout(resolve, 17000)); // one full scheduler tick
  const after = (await fetchJson(base + '/api/state')).json;
  assert.equal((after.runs || []).length, before, 'the scheduler starts nothing while stopped');
  assert.ok(!(after.runs || []).some((r) => r.taskName === 'third step'), 'the stopped chain never started');
});

// One run stops without the emergency stop; the limit is a number of active
// runs; and a self-linked task repeats with no depth cap.
test('platform: one run stops alone, the limit queues, and a chain may repeat', async (t) => {
  const slow = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'slow-model' }] }));
      return;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    const payload = JSON.parse(await body(req));
    const lastUser = [...(payload.messages || [])].reverse().find((m) => m.role === 'user');
    if (String(lastUser?.content || '').includes('APPROVAL CHECK')) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'call_stop_at_approval', type: 'function', function: { name: 'shell', arguments: JSON.stringify({ command: 'echo stopped' }) } }],
          },
        }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }));
      return;
    }
    await sleep(2500);
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'slow done' } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }));
  });
  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: '', stderr: '' }));
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-stop-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      VM_API_URL: 'http://127.0.0.1:' + vmServer.address().port,
      PLATFORM_MODEL_URL: 'http://127.0.0.1:' + slow.address().port + '/v1',
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => slow.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + platformPort;
  await waitFor(async () => (await fetchJson(base + '/api/state')).status === 200, 15000, 'platform boot');
  const send = (pathname, payload, method = 'POST') => fetchJson(base + pathname, {
    method,
    headers: { 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const agent = await send('/api/agents', {
    name: 'slow agent',
    provider: 'local',
    model: 'slow-model',
    baseUrl: 'http://127.0.0.1:' + slow.address().port + '/v1',
    scope: 'machine',
    maxSteps: 2,
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.json));
  const agentId = agent.json.agent.id;
  const makeTask = async (name) => {
    const made = await send('/api/tasks', { name, goal: `${name} goal`, agentId });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.task;
  };
  const runTask = async (task) => {
    const res = await send(`/api/tasks/${task.id}/run`, {});
    assert.equal(res.status, 202, JSON.stringify(res.json));
    return res.json.run_id;
  };
  const runOf = async (id) => (await fetchJson(`${base}/api/runs/${id}`)).json.run;
  const settledStatus = ['completed', 'failed', 'cancelled', 'capped'];

  const missing = await send('/api/runs/run_nope/cancel', {});
  assert.equal(missing.status, 404);

  // A queued run cancels at once and never starts; the active run is untouched.
  await send('/api/settings', { maxConcurrentRuns: 1 }, 'PATCH');
  const taskA = await makeTask('stop A');
  const taskB = await makeTask('stop B');
  const runA = await runTask(taskA);
  await waitFor(async () => (await runOf(runA))?.status === 'running', 10000, 'run A running');
  const runB = await runTask(taskB);
  const queuedB = await waitFor(async () => {
    const got = await runOf(runB);
    return got?.status === 'queued' ? got : null;
  }, 10000, 'run B queued');
  const queuedCancel = await send(`/api/runs/${queuedB.id}/cancel`, {});
  assert.equal(queuedCancel.status, 200, JSON.stringify(queuedCancel.json));
  assert.equal(queuedCancel.json.run.status, 'cancelled');
  assert.equal(queuedCancel.json.run.error, 'Stopped before it started.');
  assert.ok(queuedCancel.json.run.steps.some((step) => step.type === 'notice' && step.text === 'Stopped by you.'));
  assert.equal((await runOf(runA)).status, 'running', 'the other run keeps going');
  await sleep(1200);
  const stillB = await runOf(runB);
  assert.equal(stillB.status, 'cancelled', 'a cancelled queued run never starts');
  assert.equal(stillB.steps.filter((step) => step.type === 'tool').length, 0);
  const alreadySettled = await send(`/api/runs/${runB}/cancel`, {});
  assert.equal(alreadySettled.status, 409, JSON.stringify(alreadySettled.json));

  const stopA = await send(`/api/runs/${runA}/cancel`, {});
  assert.equal(stopA.status, 202, JSON.stringify(stopA.json));
  const doneA = await waitFor(async () => {
    const got = await runOf(runA);
    return got && settledStatus.includes(got.status) ? got : null;
  }, 15000, 'run A settled');
  assert.equal(doneA.status, 'cancelled');
  assert.ok(doneA.steps.some((step) => step.type === 'notice' && step.text === 'Stopped by you.'));
  const automationAfter = (await fetchJson(base + '/api/state')).json.automation;
  assert.equal(automationAfter.stopped, false, 'a per-run stop is not the emergency stop');

  // A run waiting on the owner stops too, and never asks again.
  const waitTask = await makeTask('APPROVAL CHECK');
  const waitRun = await runTask(waitTask);
  const atApproval = await waitFor(async () => {
    const got = await runOf(waitRun);
    return got?.status === 'waiting_approval' ? got : null;
  }, 10000, 'approval prompt');
  assert.equal(atApproval.pendingApproval.kind, 'shell');
  const stopWaiting = await send(`/api/runs/${waitRun}/cancel`, {});
  assert.equal(stopWaiting.status, 202, JSON.stringify(stopWaiting.json));
  const settledWaiting = await waitFor(async () => {
    const got = await runOf(waitRun);
    return got && settledStatus.includes(got.status) ? got : null;
  }, 10000, 'approval run settled');
  assert.equal(settledWaiting.status, 'cancelled');
  assert.equal(settledWaiting.pendingApproval, null);
  await sleep(1200);
  assert.equal((await runOf(waitRun)).status, 'cancelled', 'a stopped approval run never asks again');
  assert.equal((await send(`/api/runs/${waitRun}/approval`, { approve: true })).status, 409);

  // Two runs fit when the limit is two.
  await send('/api/settings', { maxConcurrentRuns: 2 }, 'PATCH');
  const taskC = await makeTask('stop C');
  const taskD = await makeTask('stop D');
  const runC = await runTask(taskC);
  const runD = await runTask(taskD);
  await waitFor(async () => {
    const a = await runOf(runC);
    const b = await runOf(runD);
    return a?.status === 'running' && b?.status === 'running';
  }, 10000, 'two runs at once');
  assert.equal((await send(`/api/runs/${runC}/cancel`, {})).status, 202);
  assert.equal((await send(`/api/runs/${runD}/cancel`, {})).status, 202);
  await waitFor(async () => {
    const a = await runOf(runC);
    const b = await runOf(runD);
    return a && b && settledStatus.includes(a.status) && settledStatus.includes(b.status);
  }, 15000, 'both runs stopped');

  // Zero means unlimited: three slow runs are active together.
  await send('/api/settings', { maxConcurrentRuns: 0 }, 'PATCH');
  const unlimitedTasks = [];
  for (const name of ['unlimited one', 'unlimited two', 'unlimited three']) unlimitedTasks.push(await makeTask(name));
  const unlimitedRuns = [];
  for (const task of unlimitedTasks) unlimitedRuns.push(await runTask(task));
  await waitFor(async () => {
    const got = await Promise.all(unlimitedRuns.map((id) => runOf(id)));
    return got.every((run) => run?.status === 'running');
  }, 10000, 'three runs at once');
  for (const id of unlimitedRuns) assert.equal((await send(`/api/runs/${id}/cancel`, {})).status, 202);
  await waitFor(async () => {
    const got = await Promise.all(unlimitedRuns.map((id) => runOf(id)));
    return got.every((run) => run && settledStatus.includes(run.status));
  }, 15000, 'the unlimited runs stop');

  // A task that links to itself repeats; the automation stop is the brake.
  const taskSelf = await makeTask('repeat me');
  const linked = await send(`/api/tasks/${taskSelf.id}`, { nextTaskId: taskSelf.id }, 'PATCH');
  assert.equal(linked.status, 200, JSON.stringify(linked.json));
  assert.equal(linked.json.task.nextTaskId, taskSelf.id);
  await runTask(linked.json.task);
  await waitFor(async () => {
    const runs = ((await fetchJson(base + '/api/state')).json.runs || [])
      .filter((run) => run.taskId === taskSelf.id);
    return runs.some((run) => run.trigger === 'chain' && run.chainDepth === 1) ? runs : null;
  }, 25000, 'the self-chain repeats');
  const stopping = await send('/api/automation/stop', {});
  assert.equal(stopping.status, 200, JSON.stringify(stopping.json));
  await waitFor(async () => {
    const runs = (await fetchJson(base + '/api/state')).json.runs || [];
    return runs.every((run) => !['queued', 'running', 'waiting_approval', 'awaiting_input'].includes(run.status));
  }, 15000, 'the self-chain stops');
  await send('/api/automation/resume', {});
  await send('/api/settings', { maxConcurrentRuns: 1 }, 'PATCH');
});

test('compatible: finds the FreeLLMAPI desktop app without a saved base URL', async (t) => {
  const asked = [];
  const router = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/v1/models') {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'desk-a' }, { id: 'auto' }] }));
      return;
    }
    const json = JSON.parse((await body(req)) || '{}');
    asked.push(json.model);
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'found you\nVERDICT: done - replied' } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }));
  });

  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true }));
      return;
    }
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: '', stderr: '' }));
  });

  const liveBase = 'http://127.0.0.1:' + router.address().port + '/v1';
  const deadBase = 'http://127.0.0.1:1/v1';
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-detect-'));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'workspaces'),
      VM_API_URL: 'http://127.0.0.1:' + vmServer.address().port,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_MODEL_URL: 'http://127.0.0.1:' + vmServer.address().port + '/v1',
      // No saved URL and no COMPATIBLE_BASE_URL: the route must search these.
      COMPATIBLE_BASE_URL: '',
      COMPATIBLE_DETECT_URLS: deadBase + ',' + liveBase,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => router.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = 'http://127.0.0.1:' + platformPort;
  await waitFor(async () => (await fetchJson(base + '/api/state')).status === 200, 15000, 'platform boot');

  const providers = await fetchJson(base + '/api/providers');
  assert.equal(providers.status, 200, JSON.stringify(providers.json));
  assert.equal(providers.json.providers.compatible.baseUrl, liveBase,
    'the listening port wins over the dead one');
  assert.equal(providers.json.providers.compatible.ok, true, JSON.stringify(providers.json.providers.compatible));
  assert.ok(providers.json.providers.compatible.models.includes('desk-a'), 'the detected endpoint lists models');
  assert.equal(providers.json.defaults.compatible.baseUrl, liveBase, 'state defaults use the detected base');

  // The dedicated FreeLLMAPI section reads the same router and its models.
  const fl = await fetchJson(base + '/api/freellmapi');
  assert.equal(fl.status, 200, JSON.stringify(fl.json));
  assert.equal(fl.json.baseUrl, liveBase, 'the section shows the router that answered');
  assert.equal(fl.json.source, 'detected', 'the URL was found, not saved');
  assert.equal(fl.json.target, 'custom', 'a test port is a custom endpoint');
  assert.equal(fl.json.ok, true, JSON.stringify(fl.json));
  assert.equal(fl.json.count, 2);
  assert.deepEqual(fl.json.models.map((m) => m.id).sort(), ['auto', 'desk-a']);
  const refreshed = await fetchJson(base + '/api/freellmapi/refresh', { method: 'POST' });
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
  assert.equal(refreshed.json.count, 2, 'refresh lists the models again');

  // The route works end to end with nothing saved: detect once, then chat.
  const agent = await fetchJson(base + '/api/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Desk', provider: 'compatible', model: 'desk-a', scope: 'machine' }),
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.json));
  const said = await fetchJson(base + '/api/agents/' + agent.json.agent.id + '/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'hi' }),
  });
  assert.equal(said.status, 200, JSON.stringify(said.json));
  const chat = await waitFor(async () => {
    const got = await fetchJson(base + '/api/agents/' + agent.json.agent.id + '/chat');
    return got.json.chat.messages.length === 2 && !got.json.busy ? got.json.chat : null;
  }, 15000, 'detected endpoint chat reply');
  assert.match(chat.messages[1].content, /found you/);
  assert.deepEqual(asked, ['desk-a'], 'the chat used the detected endpoint and its model');

  // A saved URL always wins over the search, even when it is the dead port.
  const saved = await fetchJson(base + '/api/providers/compatible', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseUrl: deadBase }),
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.compatible.baseUrl, deadBase, 'a saved URL is not replaced by detection');
  assert.equal(saved.json.compatible.ok, false, 'the dead saved URL is reported as unreachable');
});
test('platform: the profile library fetches, caches and installs a profile', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-library-'));
  const good = {
    id: 'tools-helper',
    name: 'Tool helper',
    category: 'Tools',
    icon: '🧰',
    summary: 'Inventories a toolbox and labels every drawer.',
    scope: 'workspace',
    effort: 'low',
    contextTokens: 32768,
    maxSteps: 8,
    tags: ['tools', 'labels', 'inventory'],
    starters: ['Inventory the toolbox and label every drawer.'],
    instructions: 'You keep a toolbox usable.\n\nWorking method:\n1. Start from what is on the shelf, not from what a manual claims.\n2. Group by job, then label every drawer with the smallest useful word.\n3. Write /workspace/tools/inventory.md and list anything missing or duplicated.\n4. Never invent a tool you did not see; mark gaps as missing.',
  };
  const libraryServer = await listen(async (req, res) => {
    await body(req);
    res.setHeader('content-type', 'application/json');
    // profiles/ — library.mjs now fetches under this subpath, since the catalog migrated into
    // the combined autohydra-addons repo (profiles/, scripts/ and prefabs/ as siblings).
    if (req.url === '/profiles/catalog.json') {
      res.end(JSON.stringify({ schema: 1, count: 1, categories: [{ id: 'tools', name: 'Tools', icon: '🧰', blurb: 'Toolbox work.', count: 1 }] }));
      return;
    }
    if (req.url === '/profiles/categories/tools.json') {
      res.end(JSON.stringify({ id: 'tools', name: 'Tools', icon: '🧰', profiles: [good] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, container_running: true, stdout: '', stderr: '', exit_code: 0 }));
  });
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'ws'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PROFILE_LIBRARY_URL: `http://127.0.0.1:${libraryServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => libraryServer.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const catalog = await fetchJson(`${base}/api/library`);
  assert.equal(catalog.status, 200, JSON.stringify(catalog.json));
  assert.equal(catalog.json.count, 1);
  assert.equal(catalog.json.categories[0].id, 'tools');
  assert.equal(catalog.json.stale, false);

  const category = await fetchJson(`${base}/api/library/tools`);
  assert.equal(category.status, 200, JSON.stringify(category.json));
  assert.equal(category.json.category.profiles.length, 1);
  assert.equal(category.json.category.profiles[0].name, 'Tool helper');

  const installed = await fetchJson(`${base}/api/library/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'tools-helper' }),
  });
  assert.equal(installed.status, 200, JSON.stringify(installed.json));
  const state = (await fetchJson(`${base}/api/state`)).json;
  const fromLibrary = state.profiles.filter((profile) => profile.installed);
  assert.equal(fromLibrary.length, 1, JSON.stringify(state.profiles.map((profile) => profile.id)));
  assert.equal(fromLibrary[0].id, 'tools-helper');
  assert.equal(state.agents.length, 0, 'downloading a profile creates no agent');
  assert.ok(state.profiles.some((profile) => profile.id === 'inbox-organizer'), 'the built-in catalog is still there');
  assert.ok(fs.existsSync(path.join(dataDir, 'library', 'catalog.json')), 'the index is cached on disk');

  const missing = await fetchJson(`${base}/api/library/install`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'tools-nope' }),
  });
  assert.equal(missing.status, 404, JSON.stringify(missing.json));

  const removed = await fetchJson(`${base}/api/library/install/tools-helper`, { method: 'DELETE' });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.equal(removed.json.profiles.filter((profile) => profile.installed).length, 0, 'uninstalling drops it again');

  const { validProfile } = await import('./library.mjs');
  assert.throws(() => validProfile({ id: 'x-y', name: 'X', instructions: 'too short' }), /instructions/);
  const normalized = validProfile({ id: 'a-b', name: 'A', instructions: 'x'.repeat(200) });
  assert.equal(normalized.scope, 'workspace', 'a missing scope defaults to workspace');
  assert.equal(normalized.effort, 'medium');
  assert.equal(normalized.maxSteps, 500);
});

test('catalog-fetcher: fetches, caches, validates, finds one entry, and falls back to the cache on a fetch failure', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-catalog-fetcher-'));
  let fail = false;
  const upstream = await listen(async (req, res) => {
    await body(req);
    if (fail) {
      res.statusCode = 500;
      res.end('nope');
      return;
    }
    res.setHeader('content-type', 'application/json');
    if (req.url === '/widgets/catalog.json') {
      res.end(JSON.stringify({ count: 1, categories: [{ id: 'tools', name: 'Tools', count: 1 }] }));
      return;
    }
    if (req.url === '/widgets/categories/tools.json') {
      res.end(JSON.stringify({ id: 'tools', name: 'Tools', widgets: [{ id: 'red-widget', label: 'Red widget' }] }));
      return;
    }
    if (req.url === '/widgets/categories/broken.json') {
      // Missing `id` — the caller's own validateEntry must reject this.
      res.end(JSON.stringify({ id: 'broken', name: 'Broken', widgets: [{ label: 'No id here' }] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  t.after(async () => {
    await new Promise((resolve) => upstream.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { createCatalogFetcher } = await import('./catalog-fetcher.mjs');
  const validateEntry = (raw) => {
    const id = String(raw?.id || '');
    if (!/^[a-z0-9]+(-[a-z0-9]+)+$/.test(id)) throw Object.assign(new Error('That widget has no usable id.'), { status: 400 });
    return { id, label: String(raw.label || '') };
  };
  const makeFetcher = () =>
    createCatalogFetcher({
      cacheDir: path.join(dataDir, 'widgets'),
      defaultUrl: `http://127.0.0.1:${upstream.address().port}`,
      subpath: 'widgets',
      validateEntry,
      entryListKey: 'widgets',
    });
  const fetcher = makeFetcher();
  assert.equal(fetcher.url, `http://127.0.0.1:${upstream.address().port}/widgets`, 'the resolved url folds in the subpath');

  const catalog = await fetcher.getCatalog();
  assert.equal(catalog.stale, false);
  assert.equal(catalog.data.count, 1);
  assert.equal(catalog.data.categories[0].id, 'tools');
  assert.ok(fs.existsSync(path.join(dataDir, 'widgets', 'catalog.json')), 'the index is cached on disk');

  const category = await fetcher.getCategory('tools');
  assert.equal(category.stale, false);
  assert.equal(category.data.widgets.length, 1);
  assert.equal(category.data.widgets[0].id, 'red-widget');
  assert.ok(fs.existsSync(path.join(dataDir, 'widgets', 'category-tools.json')), 'the category is cached on disk too');

  const found = await fetcher.install('red-widget');
  assert.equal(found.entry.id, 'red-widget');
  assert.equal(found.entry.label, 'Red widget');
  assert.equal(found.categoryId, 'tools', 'install reports which category the entry came from');

  await assert.rejects(() => fetcher.install('blue-widget'), /not in the library/, 'an id not in any category is a clean 404');
  await assert.rejects(() => fetcher.install('widget'), /Unknown entry/, 'an id that is not even kebab-case is rejected before any fetch');

  // A malformed entry (the validator's own job) is never silently dropped.
  await assert.rejects(() => fetcher.getCategory('broken'), /no usable id/);

  // Cache fallback: once upstream starts failing, a forced refresh still
  // serves the last good catalog from disk, now marked stale, with the error
  // attached — it never throws when a cache exists.
  fail = true;
  const stale = await fetcher.getCatalog({ refresh: true });
  assert.equal(stale.stale, true);
  assert.equal(stale.data.categories[0].id, 'tools', 'the cached data is still served');
  assert.ok(stale.error, 'the fetch error is reported alongside the stale data');

  // A brand new fetcher (no in-memory state, same cacheDir) gets the same
  // fallback from the on-disk cache, which proves the fallback is cache-based,
  // not just an in-memory retry.
  const fetcher2 = makeFetcher();
  const stale2 = await fetcher2.getCatalog({ refresh: true });
  assert.equal(stale2.stale, true);
  assert.equal(stale2.data.categories[0].id, 'tools');
});

test('prefabs: validPrefab validates the office/studio/department/crew/agent template shape', async () => {
  const { validPrefab, OFFICE_ACCENTS } = await import('./prefabs.mjs');
  assert.throws(() => validPrefab({}), /kebab-case/);
  assert.throws(() => validPrefab({ id: 'indie-studio', name: 'Indie Studio' }), /office/);
  assert.throws(
    () =>
      validPrefab({
        id: 'indie-studio',
        name: 'Indie Studio',
        office: { name: 'Indie Co', accent: 'not-a-real-accent', studios: [] },
      }),
    /accent/,
  );
  assert.throws(
    () =>
      validPrefab({
        id: 'indie-studio',
        name: 'Indie Studio',
        office: {
          name: 'Indie Co',
          accent: 'violet',
          studios: [{ name: 'Game Studio', departments: [{ name: 'Dev', crews: [{ name: 'Core', agents: [{ count: 1 }] }] }] }],
        },
      }),
    /profileId/,
  );
  const good = validPrefab({
    id: 'indie-studio',
    name: 'Indie Studio',
    summary: 'A small indie game studio.',
    doc: 'Sets up a design and dev split for a two-person indie game.',
    category: 'Games',
    office: {
      name: 'Indie Co',
      accent: 'violet',
      studios: [
        {
          name: 'Game Studio',
          departments: [
            {
              name: 'Development',
              crews: [{ name: 'Core crew', agents: [{ profileId: 'coder', count: 2 }] }],
            },
          ],
        },
      ],
    },
    tags: ['games', 'indie'],
  });
  assert.equal(good.office.accent, 'violet');
  assert.equal(good.office.studios[0].departments[0].crews[0].agents[0].count, 2);
  assert.equal(good.source, 'user', 'a prefab with no source defaults to user');
  assert.ok(OFFICE_ACCENTS.includes('violet'));

  // a count outside 1..20 clamps instead of throwing
  const clamped = validPrefab({
    ...good,
    id: 'indie-studio-2',
    office: { ...good.office, studios: [{ name: 'S', departments: [{ name: 'D', crews: [{ name: 'C', agents: [{ profileId: 'coder', count: 999 }] }] }] }] },
  });
  assert.equal(clamped.office.studios[0].departments[0].crews[0].agents[0].count, 20);
});

test('prefabs: applyPrefab reassigns bench agents before hiring fresh, and hires fresh once the bench runs dry', async () => {
  const { applyPrefab, validPrefab } = await import('./prefabs.mjs');
  const prefab = validPrefab({
    id: 'indie-studio',
    name: 'Indie Studio',
    office: {
      name: 'Indie Co',
      accent: 'violet',
      studios: [
        {
          name: 'Game Studio',
          departments: [
            {
              name: 'Development',
              crews: [{ name: 'Core crew', agents: [{ profileId: 'coder', count: 2 }] }],
            },
          ],
        },
      ],
    },
  });

  const store = { data: { offices: [], workspaces: [], departments: [], crews: [], agents: [] } };
  let nextId = 1;
  const genId = (prefix) => `${prefix}_${nextId++}`;

  const benchAgent = { id: 'agent_bench', name: 'Idle Coder', category: 'Dev', workspaceId: '' };
  store.data.agents.push(benchAgent);

  const deps = {
    officeById: (id) => store.data.offices.find((office) => office.id === id),
    createOffice: (fields) => {
      const office = { id: genId('office'), ...fields };
      store.data.offices.push(office);
      return office;
    },
    createWorkspace: (fields) => {
      const workspace = { id: genId('ws'), ...fields };
      store.data.workspaces.push(workspace);
      return workspace;
    },
    createDepartment: (fields) => {
      const department = { id: genId('dept'), ...fields };
      store.data.departments.push(department);
      return department;
    },
    createCrew: (fields) => {
      const crew = { id: genId('crew'), ...fields, agentIds: [] };
      store.data.crews.push(crew);
      return crew;
    },
    allProfiles: () => [{ id: 'coder', category: 'Dev', name: 'Coder' }],
    unemployedAgents: () =>
      store.data.agents.filter((agent) => !agent.workspaceId).map((agent) => ({ id: agent.id, name: agent.name, reason: 'no studio' })),
    agentById: (id) => store.data.agents.find((agent) => agent.id === id),
    hireFromProfile: (profile, workspace) => {
      const agent = { id: genId('agent'), category: profile.category, workspaceId: workspace.id };
      store.data.agents.push(agent);
      return agent;
    },
    assignAgentToCrew: (agent, crew, workspace) => {
      agent.workspaceId = workspace.id;
      crew.agentIds.push(agent.id);
    },
  };

  const summary = applyPrefab(store, prefab, { useBenchAgents: true }, deps);
  assert.equal(summary.studiosCreated, 1);
  assert.equal(summary.departmentsCreated, 1);
  assert.equal(summary.crewsCreated, 1);
  assert.equal(summary.agentsReassigned, 1, 'the one idle bench agent was reused');
  assert.equal(summary.agentsHired, 1, 'the second seat had no more bench agents left, so it was hired fresh');
  assert.equal(store.data.agents.length, 2);
  const crew = store.data.crews[0];
  assert.equal(crew.agentIds.length, 2);
  assert.ok(crew.agentIds.includes('agent_bench'), 'the bench agent landed in the crew');

  // useBenchAgents: false always hires fresh, even with an idle agent sitting right there.
  store.data.agents.push({ id: 'agent_bench2', name: 'Another idle', category: 'Dev', workspaceId: '' });
  const summary2 = applyPrefab(store, prefab, { useBenchAgents: false }, deps);
  assert.equal(summary2.agentsReassigned, 0);
  assert.equal(summary2.agentsHired, 2);

  // Targeting an existing office reuses it instead of creating a new one.
  const existingOffice = store.data.offices[0];
  const beforeOffices = store.data.offices.length;
  const summary3 = applyPrefab(store, prefab, { targetOfficeId: existingOffice.id, useBenchAgents: false }, deps);
  assert.equal(summary3.office.id, existingOffice.id);
  assert.equal(store.data.offices.length, beforeOffices, 'no extra office was created when one was targeted');

  // An unknown profileId throws a clean 400, not a crash.
  const badPrefab = validPrefab({
    id: 'bad-prefab',
    name: 'Bad Prefab',
    office: {
      name: 'X',
      accent: 'cyan',
      studios: [{ name: 'S', departments: [{ name: 'D', crews: [{ name: 'C', agents: [{ profileId: 'does-not-exist', count: 1 }] }] }] }],
    },
  });
  assert.throws(() => applyPrefab(store, badPrefab, {}, deps), /Unknown profile/);

  // An unknown targetOfficeId throws a clean 400 too.
  assert.throws(() => applyPrefab(store, prefab, { targetOfficeId: 'office_nope' }, deps), /office does not exist/);
});

test('prefabs: validPrefab accepts a profile seat or an agent snapshot slot, and rejects neither/both', async () => {
  const { validPrefab } = await import('./prefabs.mjs');
  const snapshotAgent = {
    name: 'Custom QA',
    instructions: 'Review every PR for regressions.',
    route: 'local',
    model: 'qwen2.5:7b',
    scope: 'workspace',
    effort: 'high',
    contextTokens: 65536,
    maxSteps: 20,
    memory: 'Remembers nothing yet.',
    style: 'terse',
    category: 'QA',
  };

  const makePrefab = (agents, tasks, id = 'snap-studio') => validPrefab({
    id,
    name: 'Snap Studio',
    office: {
      name: 'Snap Co',
      accent: 'cyan',
      studios: [{ name: 'S', departments: [{ name: 'D', crews: [{ name: 'C', agents, tasks }] }] }],
    },
  });

  const good = makePrefab([{ agentSnapshot: snapshotAgent }, { profileId: 'coder', count: 2 }]);
  const slots = good.office.studios[0].departments[0].crews[0].agents;
  assert.equal(slots.length, 2);
  assert.equal(slots[0].agentSnapshot.name, 'Custom QA');
  assert.equal(slots[0].agentSnapshot.route, 'local');
  assert.equal(slots[0].agentSnapshot.model, 'qwen2.5:7b');
  assert.equal(slots[0].agentSnapshot.contextTokens, 65536);
  assert.equal(slots[0].agentSnapshot.maxSteps, 20);
  assert.equal(slots[0].agentSnapshot.memory, 'Remembers nothing yet.');
  assert.equal(slots[0].agentSnapshot.style, 'terse');
  assert.equal(slots[0].agentSnapshot.category, 'QA');
  assert.equal(slots[1].profileId, 'coder');
  assert.equal(slots[1].count, 2);
  assert.deepEqual(good.office.studios[0].departments[0].crews[0].tasks, [], 'tasks default to an empty array');

  // Neither profileId nor agentSnapshot: a clear 400, not a crash.
  assert.throws(() => makePrefab([{}], [], 'snap-studio-2'), /profileId.*agentSnapshot/);

  // Both at once: refused too.
  assert.throws(
    () => makePrefab([{ profileId: 'coder', count: 1, agentSnapshot: snapshotAgent }], [], 'snap-studio-3'),
    /not both/,
  );

  // A snapshot missing a field agentBackup()'s own shape requires (route) is a clean 400.
  assert.throws(
    () => makePrefab([{ agentSnapshot: { ...snapshotAgent, route: '' } }], [], 'snap-studio-4'),
    /route/,
  );

  // The crew-level `tasks` array: agentSlotIndex must name a real slot, and
  // a well-formed task is kept as given.
  const withTask = makePrefab(
    [{ agentSnapshot: snapshotAgent }],
    [{ name: 'Sweep', goal: 'Sweep the repo for regressions.', agentSlotIndex: 0, effort: 'high', maxSteps: 15, everyMinutes: 60 }],
    'snap-studio-5',
  );
  const task = withTask.office.studios[0].departments[0].crews[0].tasks[0];
  assert.equal(task.goal, 'Sweep the repo for regressions.');
  assert.equal(task.agentSlotIndex, 0);
  assert.equal(task.effort, 'high');
  assert.equal(task.maxSteps, 15);
  assert.equal(task.everyMinutes, 60);

  assert.throws(
    () => makePrefab([{ agentSnapshot: snapshotAgent }], [{ goal: 'Out of range.', agentSlotIndex: 5 }], 'snap-studio-6'),
    /agentSlotIndex/,
  );
  assert.throws(
    () => makePrefab([{ agentSnapshot: snapshotAgent }], [{ agentSlotIndex: 0 }], 'snap-studio-7'),
    /goal/,
  );
});

test('prefabs: applyPrefab creates a fresh agent from an agentSnapshot slot (bench reuse never applies to it), and binds its crew task to the new agent', async () => {
  const { applyPrefab, validPrefab } = await import('./prefabs.mjs');
  const snapshotAgent = {
    name: 'Custom QA',
    instructions: 'Review every PR for regressions.',
    route: 'local',
    model: 'qwen2.5:7b',
    scope: 'workspace',
    effort: 'high',
    contextTokens: 65536,
    maxSteps: 20,
    memory: '',
  };
  const prefab = validPrefab({
    id: 'snap-studio',
    name: 'Snap Studio',
    office: {
      name: 'Snap Co',
      accent: 'cyan',
      studios: [{
        name: 'Studio',
        departments: [{
          name: 'Dept',
          crews: [{
            name: 'Crew',
            agents: [{ agentSnapshot: snapshotAgent }],
            tasks: [{ name: 'Sweep', goal: 'Sweep for regressions.', agentSlotIndex: 0, effort: 'high', maxSteps: 15, everyMinutes: 60 }],
          }],
        }],
      }],
    },
  });

  const store = { data: { offices: [], workspaces: [], departments: [], crews: [], agents: [], tasks: [] } };
  let nextId = 1;
  const genId = (prefix) => `${prefix}_${nextId++}`;

  // A bench agent sits idle with a category that would match nothing here
  // (there is no profile at all in this prefab) — present only to prove bench
  // reuse never even looks at it for a snapshot slot.
  const benchAgent = { id: 'agent_bench', name: 'Idle QA', category: 'QA', workspaceId: '' };
  store.data.agents.push(benchAgent);

  const deps = {
    officeById: (id) => store.data.offices.find((o) => o.id === id),
    createOffice: (fields) => {
      const office = { id: genId('office'), ...fields };
      store.data.offices.push(office);
      return office;
    },
    createWorkspace: (fields) => {
      const workspace = { id: genId('ws'), ...fields };
      store.data.workspaces.push(workspace);
      return workspace;
    },
    createDepartment: (fields) => {
      const department = { id: genId('dept'), ...fields };
      store.data.departments.push(department);
      return department;
    },
    createCrew: (fields) => {
      const crew = { id: genId('crew'), ...fields, agentIds: [] };
      store.data.crews.push(crew);
      return crew;
    },
    allProfiles: () => [],
    unemployedAgents: () =>
      store.data.agents.filter((agent) => !agent.workspaceId).map((agent) => ({ id: agent.id, name: agent.name, reason: 'no studio' })),
    agentById: (id) => store.data.agents.find((agent) => agent.id === id),
    hireFromProfile: () => { throw new Error('should not hire from a profile: the only seat is a snapshot'); },
    createAgentFromSnapshot: (snapshot, workspace) => {
      const agent = { id: genId('agent'), name: snapshot.name, category: snapshot.category || '', workspaceId: workspace.id, fromSnapshot: true };
      store.data.agents.push(agent);
      return agent;
    },
    assignAgentToCrew: (agent, crew, workspace) => {
      agent.workspaceId = workspace.id;
      crew.agentIds.push(agent.id);
    },
    createTask: (fields) => {
      const task = { id: genId('task'), ...fields };
      store.data.tasks.push(task);
      return task;
    },
  };

  const summary = applyPrefab(store, prefab, { useBenchAgents: true }, deps);
  assert.equal(summary.agentsHired, 1, 'the snapshot slot counts as a fresh hire');
  assert.equal(summary.agentsReassigned, 0, 'bench reuse never applies to an agentSnapshot slot');
  assert.equal(summary.tasksCreated, 1);
  assert.equal(store.data.agents.length, 2, 'the idle bench agent was left alone; one brand-new agent was created');
  const bench = store.data.agents.find((a) => a.id === 'agent_bench');
  assert.equal(bench.workspaceId, '', 'the bench agent is still idle, untouched');

  const created = store.data.agents.find((a) => a.fromSnapshot);
  assert.ok(created, 'a brand-new agent was built from the snapshot');
  assert.equal(created.name, 'Custom QA');
  assert.ok(store.data.crews[0].agentIds.includes(created.id), 'the new agent landed in the crew');

  assert.equal(store.data.tasks.length, 1);
  const task = store.data.tasks[0];
  assert.equal(task.goal, 'Sweep for regressions.');
  assert.equal(task.agentId, created.id, 'the task is bound to the new agent the snapshot slot produced');
  assert.equal(task.everyMinutes, 60);
  assert.equal(task.departmentId, store.data.departments[0].id);
});

test('platform: script library and prefab library: catalog, categories, install, and applying an installed prefab', async (t) => {
  const goodScript = {
    id: 'list-todo-comments',
    name: 'List TODO comments',
    category: 'Automation',
    summary: 'Scans the workspace for TODO/FIXME comments.',
    doc: 'Walks the workspace and collects every line containing TODO or FIXME, returning them as structured JSON on stdout.'.padEnd(140, ' .'),
    runtime: 'node',
    scopes: { machine: false, workspace: true, vm: false },
    tags: ['workspace', 'todo', 'search'],
    code: "console.log(JSON.stringify({ matches: [] }))\n",
  };
  const goodPrefab = {
    id: 'indie-game-studio',
    name: 'Indie Game Studio',
    summary: 'A small two-person indie game studio.',
    doc: 'Sets up one studio with a development department and a core crew for a small indie game project.',
    category: 'Games',
    office: {
      name: 'Indie Co',
      accent: 'violet',
      studios: [
        {
          name: 'Game Studio',
          departments: [
            {
              name: 'Development',
              crews: [{ name: 'Core crew', agents: [{ profileId: 'inbox-organizer', count: 1 }] }],
            },
          ],
        },
      ],
    },
    tags: ['games', 'indie'],
  };

  const addonsServer = await listen(async (req, res) => {
    await body(req);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/scripts/catalog.json') {
      res.end(JSON.stringify({ count: 1, categories: [{ id: 'automation', name: 'Automation', icon: '⚙️', blurb: 'Automations.', count: 1 }] }));
      return;
    }
    if (req.url === '/scripts/categories/automation.json') {
      res.end(JSON.stringify({ id: 'automation', name: 'Automation', scripts: [goodScript] }));
      return;
    }
    if (req.url === '/prefabs/catalog.json') {
      res.end(JSON.stringify({ count: 1, categories: [{ id: 'games', name: 'Games', icon: '🎮', blurb: 'Game studios.', count: 1 }] }));
      return;
    }
    if (req.url === '/prefabs/categories/games.json') {
      res.end(JSON.stringify({ id: 'games', name: 'Games', prefabs: [goodPrefab] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, container_running: true, stdout: '', stderr: '', exit_code: 0 }));
  });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-addons-'));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'ws'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      SCRIPT_LIBRARY_URL: `http://127.0.0.1:${addonsServer.address().port}`,
      PREFAB_LIBRARY_URL: `http://127.0.0.1:${addonsServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => addonsServer.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');
  const post = (p, payload) =>
    fetchJson(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

  // ---- script library ----
  const scriptCatalog = await fetchJson(`${base}/api/script-library/catalog`);
  assert.equal(scriptCatalog.status, 200, JSON.stringify(scriptCatalog.json));
  assert.equal(scriptCatalog.json.catalog.count, 1);
  assert.equal(scriptCatalog.json.catalog.categories[0].id, 'automation');
  assert.equal(scriptCatalog.json.catalog.url, `http://127.0.0.1:${addonsServer.address().port}/scripts`, 'the resolved url folds in the scripts subpath');

  const scriptCategory = await fetchJson(`${base}/api/script-library/categories/automation`);
  assert.equal(scriptCategory.status, 200, JSON.stringify(scriptCategory.json));
  assert.equal(scriptCategory.json.category.scripts.length, 1);
  assert.equal(scriptCategory.json.category.scripts[0].id, 'list-todo-comments');

  const scriptInstalled = await post('/api/script-library/install', { id: 'list-todo-comments' });
  assert.equal(scriptInstalled.status, 200, JSON.stringify(scriptInstalled.json));
  assert.equal(scriptInstalled.json.script.id, 'list-todo-comments', 'the library id is kept since nothing collides');
  assert.equal(scriptInstalled.json.script.source, 'library');
  assert.equal(scriptInstalled.json.script.enabled, false, 'a library script installs disabled');
  assert.match(scriptInstalled.json.script.originUrl, /\/scripts\/categories\/automation\.json$/);

  const scriptDup = await post('/api/script-library/install', { id: 'list-todo-comments' });
  assert.equal(scriptDup.status, 409, 'installing the same script twice is refused, not silently duplicated');

  const scriptMissing = await post('/api/script-library/install', { id: 'does-not-exist' });
  assert.equal(scriptMissing.status, 404);

  const scriptsList = (await fetchJson(`${base}/api/scripts`)).json.scripts;
  assert.ok(scriptsList.some((s) => s.id === 'list-todo-comments' && s.source === 'library'));
  assert.ok(scriptsList.some((s) => s.id === 'queue-pop' && s.source === 'builtin'), 'the built-in catalog is still there');

  // ---- prefab library ----
  const prefabCatalog = await fetchJson(`${base}/api/prefab-library/catalog`);
  assert.equal(prefabCatalog.status, 200, JSON.stringify(prefabCatalog.json));
  assert.equal(prefabCatalog.json.catalog.categories[0].id, 'games');
  assert.equal(prefabCatalog.json.catalog.url, `http://127.0.0.1:${addonsServer.address().port}/prefabs`);

  const prefabCategory = await fetchJson(`${base}/api/prefab-library/categories/games`);
  assert.equal(prefabCategory.status, 200, JSON.stringify(prefabCategory.json));
  assert.equal(prefabCategory.json.category.prefabs[0].id, 'indie-game-studio');

  const prefabInstalled = await post('/api/prefab-library/install', { id: 'indie-game-studio' });
  assert.equal(prefabInstalled.status, 200, JSON.stringify(prefabInstalled.json));
  assert.equal(prefabInstalled.json.prefab.source, 'library');
  assert.match(prefabInstalled.json.prefab.originUrl, /\/prefabs\/categories\/games\.json$/);

  const prefabDup = await post('/api/prefab-library/install', { id: 'indie-game-studio' });
  assert.equal(prefabDup.status, 409);

  const prefabMissing = await post('/api/prefab-library/install', { id: 'does-not-exist' });
  assert.equal(prefabMissing.status, 404);

  const prefabsList = await fetchJson(`${base}/api/prefabs`);
  assert.equal(prefabsList.status, 200);
  assert.ok(prefabsList.json.prefabs.some((p) => p.id === 'indie-game-studio' && p.source === 'library'));

  // ---- applying the installed prefab ----
  const applyMissing = await post('/api/prefabs/does-not-exist/apply', {});
  assert.equal(applyMissing.status, 404);

  const applied = await post('/api/prefabs/indie-game-studio/apply', { useBenchAgents: false });
  assert.equal(applied.status, 200, JSON.stringify(applied.json));
  assert.equal(applied.json.studiosCreated, 1);
  assert.equal(applied.json.departmentsCreated, 1);
  assert.equal(applied.json.crewsCreated, 1);
  assert.equal(applied.json.agentsHired, 1);
  assert.equal(applied.json.agentsReassigned, 0);
  assert.equal(applied.json.office.name, 'Indie Co');

  const state = (await fetchJson(`${base}/api/state`)).json;
  assert.ok(state.offices.some((office) => office.id === applied.json.office.id));
  assert.equal(state.agents.length, 1, 'the apply hired exactly one fresh agent, from the real profile-hiring path');
  const hired = state.agents[0];
  assert.equal(hired.workspaceId, state.workspaces.find((w) => w.officeId === applied.json.office.id)?.id);
  assert.ok(state.crews.some((crew) => crew.agentIds.includes(hired.id)), 'the hired agent landed in the template crew');
});

test('platform: custom skills: the gate, the routes, the delete rules, a backup round trip and the cached catalog', async (t) => {
  const librarySkill = {
    id: 'read-only-analyst',
    name: 'Read only analyst',
    blurb: 'Reads files, runs and tasks; writes nothing.',
    category: 'Research',
    summary: 'Looks without touching.',
    tools: ['list_files', 'read_file', 'read_run', 'read_tasks', 'read_studio_log'],
    tags: ['read-only'],
  };
  // A catalog entry that names a tool this build does not have. The install must
  // answer 400 and store nothing, instead of half-installing it.
  const ghostSkill = {
    id: 'ghost-reader',
    name: 'Ghost reader',
    blurb: 'Names a tool this build has not got.',
    category: 'Research',
    summary: 'Broken on purpose.',
    tools: ['read_file', 'ghost_tool'],
    tags: [],
  };

  let addonsUp = true;
  const addonsServer = await listen(async (req, res) => {
    await body(req);
    if (!addonsUp) {
      res.statusCode = 503;
      res.end('{}');
      return;
    }
    res.setHeader('content-type', 'application/json');
    if (req.url === '/skills/catalog.json') {
      res.end(JSON.stringify({ count: 1, categories: [{ id: 'research', name: 'Research', icon: 'R', blurb: 'Read-only bundles.', count: 2 }] }));
      return;
    }
    if (req.url === '/skills/categories/research.json') {
      res.end(JSON.stringify({ id: 'research', name: 'Research', skills: [librarySkill, ghostSkill] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

  const vmServer = await listen(async (req, res) => {
    await body(req);
    res.end(JSON.stringify({ ok: true, container_running: true, stdout: '', stderr: '', exit_code: 0 }));
  });

  // One tool call per conversation: the goal says READ CHECK, so the model asks
  // for read_file once and then answers. Whether that tool is allowed is the
  // gate's decision, not the model's.
  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse((await body(req)) || '{}');
    const messages = json.messages || [];
    const user = messages.find((m) => m.role === 'user')?.content || '';
    const toolResults = messages.filter((m) => m.role === 'tool');
    if (user.includes('READ CHECK') && toolResults.length === 0) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'call_read', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: '/workspace/note.txt' }) } }],
          },
        }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'read finished' } }],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    }));
  });

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-skills-'));
  const dataDir = path.join(root, 'data');
  const workspaceDir = path.join(root, 'studio');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(path.join(workspaceDir, 'note.txt'), 'hello from the workspace\n');

  const port = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(root, 'spaces'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      SKILL_LIBRARY_URL: `http://127.0.0.1:${addonsServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => addonsServer.close(resolve));
    await new Promise((resolve) => vmServer.close(resolve));
    await new Promise((resolve) => modelServer.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');
  const jsonPost = (url, payload) => fetchJson(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const jsonPatch = (url, payload) => fetchJson(base + url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const jsonDelete = (url) => fetchJson(base + url, { method: 'DELETE' });
  const runOnce = async (agentId, goal, label) => {
    const task = await jsonPost('/api/tasks', { name: label, goal, agentId });
    assert.equal(task.status, 201, JSON.stringify(task.json));
    const started = await jsonPost(`/api/tasks/${task.json.task.id}/run`, {});
    assert.equal(started.status, 202, JSON.stringify(started.json));
    return waitFor(async () => {
      const got = await fetchJson(`${base}/api/runs/${started.json.run_id}`);
      return got.json.run && ['completed', 'failed', 'cancelled', 'capped'].includes(got.json.run.status) ? got.json.run : null;
    }, 20000, label);
  };

  // ---- GET /api/skills: built-ins, the merged list and the real tool catalog ----
  const first = await fetchJson(`${base}/api/skills`);
  assert.equal(first.status, 200);
  const builtinFiles = first.json.skills.find((skill) => skill.id === 'files');
  assert.ok(builtinFiles, 'the built-in stations are still listed');
  assert.equal(builtinFiles.source, 'builtin');
  const readFileTool = first.json.tools.find((tool) => tool.name === 'read_file');
  assert.ok(readFileTool, 'the picker gets every tool');
  assert.equal(readFileTool.station, 'files');
  assert.ok(readFileTool.description.length > 0, 'each tool carries its real description');

  // ---- create a user skill, and every refusal around it ----
  const created = await jsonPost('/api/skills/custom', { name: 'Note reader', blurb: 'Reads one note.', tools: ['read_file'] });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.skill.id, 'note-reader');
  assert.equal(created.json.skill.source, 'user');
  assert.deepEqual(created.json.skill.tools, ['read_file']);
  const listed = await fetchJson(`${base}/api/skills`);
  assert.equal(listed.json.skills.find((skill) => skill.id === 'note-reader').source, 'user', 'the created skill joins the same list');
  assert.ok(listed.json.skills.some((skill) => skill.source === 'builtin'), 'with the built-ins still first');

  const duplicate = await jsonPost('/api/skills/custom', { id: 'note-reader', name: 'Second note reader', tools: ['read_file'] });
  assert.equal(duplicate.status, 400, 'a taken id is refused, never overwritten');
  const unknownTool = await jsonPost('/api/skills/custom', { name: 'Ghost tools', tools: ['ghost_tool'] });
  assert.equal(unknownTool.status, 400);
  assert.match(unknownTool.json.error, /Unknown tool\(s\): ghost_tool/);
  const connectorTool = await jsonPost('/api/skills/custom', { name: 'Slack reader', tools: ['custom_slack_read'] });
  assert.equal(connectorTool.status, 400);
  assert.match(connectorTool.json.error, /Connections are granted by the Connections skill/);

  // ---- an environment list keeps a custom id and still drops the locked vm ----
  const scoped = await jsonPatch('/api/skills', { scope: 'machine', skills: ['note-reader', 'files', 'vm'] });
  assert.equal(scoped.status, 200, JSON.stringify(scoped.json));
  assert.deepEqual(scoped.json.scopes.machine, ['files', 'note-reader'], 'catalog order, the custom id kept, the locked vm dropped');
  const unscoped = await jsonPatch('/api/skills', { scope: 'machine', skills: null });
  assert.equal(unscoped.status, 200);
  assert.equal('machine' in unscoped.json.scopes, false, 'null lifts the restriction again');

  // ---- an agent keeps a custom id ----
  const workspace = await jsonPost('/api/workspaces', { name: 'skills-ws', hostPath: workspaceDir });
  assert.equal(workspace.status, 201, JSON.stringify(workspace.json));
  // A studio's own list keeps a custom id: `validWorkspace` normalizes it with
  // the live id list, so a bundle is never dropped as unknown there.
  const studioList = await jsonPatch(`/api/workspaces/${workspace.json.workspace.id}`, { skills: ['files', 'note-reader'] });
  assert.equal(studioList.status, 200, JSON.stringify(studioList.json));
  assert.deepEqual(studioList.json.workspace.skills, ['files', 'note-reader'], 'the studio keeps the custom id');
  const studioState = (await fetchJson(`${base}/api/state`)).json;
  assert.deepEqual(
    studioState.workspaces.find((row) => row.id === workspace.json.workspace.id).skills,
    ['files', 'note-reader'],
    'and /api/state agrees',
  );
  const agent = await jsonPost('/api/agents', {
    name: 'Note reader agent',
    provider: 'local',
    model: 'fake-local',
    baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    scope: 'workspace',
    workspaceId: workspace.json.workspace.id,
    skills: ['note-reader'],
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.json));
  assert.deepEqual(agent.json.agent.skills, ['note-reader'], 'a custom id is not dropped as unknown');
  const agentId = agent.json.agent.id;
  const repatched = await jsonPatch(`/api/agents/${agentId}`, { skills: ['note-reader'] });
  assert.equal(repatched.status, 200, JSON.stringify(repatched.json));
  assert.deepEqual(repatched.json.agent.skills, ['note-reader']);

  // ---- the gate, through a real run ----
  // Files is off; the custom skill is on and names read_file, so the tool runs.
  const allowedRun = await runOnce(agentId, 'READ CHECK', 'read check allowed');
  assert.equal(allowedRun.status, 'completed', JSON.stringify(allowedRun.steps) + ' / ' + allowedRun.error);
  const allowedSteps = allowedRun.steps.filter((step) => step.type === 'tool' && step.tool === 'read_file');
  assert.equal(allowedSteps.length, 1, JSON.stringify(allowedRun.steps));
  assert.equal(allowedSteps[0].result.ok, true, 'the custom skill granted the tool while Files was off');
  assert.match(JSON.stringify(allowedSteps[0].result), /hello from the workspace/);

  // Same agent, now with no skill at all: the same call is refused, and the
  // message names both owners so the owner knows which switch turns it back on.
  const cleared = await jsonPatch(`/api/agents/${agentId}`, { skills: [] });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
  const refusedRun = await runOnce(agentId, 'READ CHECK', 'read check refused');
  assert.equal(refusedRun.status, 'completed', JSON.stringify(refusedRun.steps) + ' / ' + refusedRun.error);
  const refusedSteps = refusedRun.steps.filter((step) => step.type === 'tool' && step.tool === 'read_file');
  assert.equal(refusedSteps.length, 1, JSON.stringify(refusedRun.steps));
  assert.equal(refusedSteps[0].result.ok, false, 'a tool from a closed station is refused');
  assert.match(refusedSteps[0].result.error, /Files, Note reader skill is switched off/);
  assert.match(refusedSteps[0].result.error, /read_file is unavailable/);

  // ---- the skill library ----
  const catalog = await fetchJson(`${base}/api/skill-library/catalog`);
  assert.equal(catalog.status, 200, JSON.stringify(catalog.json));
  assert.equal(catalog.json.catalog.count, 1);
  assert.equal(catalog.json.catalog.categories[0].id, 'research');
  assert.equal(catalog.json.catalog.url, `http://127.0.0.1:${addonsServer.address().port}/skills`, 'the resolved url folds in the skills subpath');

  const category = await fetchJson(`${base}/api/skill-library/categories/research`);
  assert.equal(category.status, 200, JSON.stringify(category.json));
  assert.equal(category.json.category.skills.length, 2);

  const installed = await jsonPost('/api/skill-library/install', { id: 'read-only-analyst' });
  assert.equal(installed.status, 200, JSON.stringify(installed.json));
  assert.equal(installed.json.skill.source, 'library');
  assert.equal(installed.json.skill.category, 'Research', 'a library skill keeps its browse fields');
  assert.match(installed.json.skill.originUrl, /\/skills\/categories\/research\.json$/);

  const installedAgain = await jsonPost('/api/skill-library/install', { id: 'read-only-analyst' });
  assert.equal(installedAgain.status, 409, 'installing the same skill twice is refused');

  const ghost = await jsonPost('/api/skill-library/install', { id: 'ghost-reader' });
  assert.equal(ghost.status, 400, JSON.stringify(ghost.json));
  assert.match(ghost.json.error, /Unknown tool\(s\): ghost_tool/);
  assert.equal((await fetchJson(`${base}/api/skills`)).json.skills.some((skill) => skill.id === 'ghost-reader'), false, 'a refused install stores nothing');

  const libraryEdit = await jsonPatch('/api/skills/custom/read-only-analyst', { name: 'Renamed' });
  assert.equal(libraryEdit.status, 400, 'a downloaded skill is read-only in place');
  assert.match(libraryEdit.json.error, /read-only here/);

  // ---- delete: refused while an agent lists it, forced once it is the intent ----
  const useIt = await jsonPatch(`/api/agents/${agentId}`, { skills: ['read-only-analyst'] });
  assert.equal(useIt.status, 200, JSON.stringify(useIt.json));
  const blocked = await jsonDelete('/api/skills/custom/read-only-analyst');
  assert.equal(blocked.status, 409, JSON.stringify(blocked.json));
  assert.match(blocked.json.error, /1 agent \(Note reader agent\) uses this skill/);
  assert.match(blocked.json.error, /Remove it from them first/);
  const forced = await jsonDelete('/api/skills/custom/read-only-analyst?force=1');
  assert.equal(forced.status, 200, JSON.stringify(forced.json));
  assert.equal(forced.json.skills.some((skill) => skill.id === 'read-only-analyst'), false);
  const afterForce = (await fetchJson(`${base}/api/state`)).json;
  const stripped = afterForce.agents.find((row) => row.id === agentId);
  assert.equal(stripped.skills.includes('read-only-analyst'), false, 'the forced delete stripped the id from the agent');

  // The same rules cover an environment list: refused while it is named there,
  // then stripped by the forced delete.
  const scopeOnly = await jsonPost('/api/skills/custom', { name: 'Scope keeper', tools: ['read_run'] });
  assert.equal(scopeOnly.status, 201, JSON.stringify(scopeOnly.json));
  const scopeOnlyId = scopeOnly.json.skill.id;
  const heldByScope = await jsonPatch('/api/skills', { scope: 'working', skills: [scopeOnlyId] });
  assert.equal(heldByScope.status, 400, 'an unknown environment scope is refused');
  assert.equal((await jsonPatch('/api/skills', { scope: 'machine', skills: [scopeOnlyId] })).status, 200);
  const scopeBlocked = await jsonDelete(`/api/skills/custom/${scopeOnlyId}`);
  assert.equal(scopeBlocked.status, 409, JSON.stringify(scopeBlocked.json));
  assert.match(scopeBlocked.json.error, /the machine environment list uses this skill/);
  assert.equal((await jsonDelete(`/api/skills/custom/${scopeOnlyId}?force=1`)).status, 200);
  const clearedScopes = (await fetchJson(`${base}/api/skills`)).json.scopes;
  assert.equal((clearedScopes.machine || []).includes(scopeOnlyId), false, 'the forced delete cleaned the environment list');

  // ---- a backup keeps a custom id ----
  await jsonPatch(`/api/agents/${agentId}`, { skills: ['note-reader'] });
  const exported = await fetchJson(`${base}/api/export/agents`);
  assert.equal(exported.status, 200, JSON.stringify(exported.json));
  assert.deepEqual(exported.json.agents[0].skills, ['note-reader'], 'the backup carries the custom id');
  const imported = await jsonPost('/api/import/agents', { backup: exported.json });
  assert.equal(imported.status, 200, JSON.stringify(imported.json));
  assert.deepEqual(imported.json.agents[0].skills, ['note-reader']);
  const rebuilt = await jsonPost('/api/agents', { ...imported.json.agents[0], name: 'Note reader agent copy' });
  assert.equal(rebuilt.status, 201, JSON.stringify(rebuilt.json));
  assert.deepEqual(rebuilt.json.agent.skills, ['note-reader'], 'an imported custom id survives the Save');

  // A skill this install does not have is reported, never a 400: it is library
  // content, not a broken agent.
  const missing = await jsonPost('/api/import/agents', {
    backup: { ...exported.json, agents: [{ ...exported.json.agents[0], skills: ['note-reader', 'ghost-skill'] }] },
  });
  assert.equal(missing.status, 200, JSON.stringify(missing.json));
  assert.deepEqual(missing.json.droppedSkills, ['ghost-skill'], 'the missing id is named');
  assert.deepEqual(missing.json.agents[0].skills, ['note-reader'], 'the ids this install has are kept');

  // ---- an install with the upstream down falls back to the cached catalog ----
  addonsUp = false;
  const stale = await fetchJson(`${base}/api/skill-library/catalog?refresh=1`);
  assert.equal(stale.status, 200, JSON.stringify(stale.json));
  assert.equal(stale.json.catalog.stale, true, 'the cached catalog still answers');
  assert.ok(stale.json.catalog.error, 'and says why it is stale');

  // ---- the state payload carries both tiers ----
  const state = (await fetchJson(`${base}/api/state`)).json;
  assert.equal(state.skills.find((skill) => skill.id === 'note-reader').source, 'user');
  assert.ok(state.skills.some((skill) => skill.source === 'builtin'));
});

test('opencode: a tool_use part names its MCP call site', async () => {
  const { toolNameOf } = await import('./opencode.mjs');
  const part = (code) => ({ type: 'tool_use', tool: 'execute', state: { input: { code } } });
  assert.equal(
    toolNameOf(part('const r = await tools.autohydra_vm.vm_shell({ command: "echo hi" });')),
    'autohydra_vm.vm_shell',
    'dotted form',
  );
  assert.equal(
    toolNameOf(part('const r = await tools["autohydra_vm"].vm_shell({ command: "echo hi" });')),
    'autohydra_vm.vm_shell',
    'bracket form with double quotes',
  );
  assert.equal(
    toolNameOf(part("await tools['autohydra_vm']['vm_shell']({});")),
    'autohydra_vm.vm_shell',
    'double bracket form',
  );
  assert.equal(toolNameOf({ type: 'tool_use', tool: 'read', state: {} }), 'read', 'a plain tool keeps its name');
});

test('opencode: models come from the CLI list', async () => {
  const { parseOpencodeModels } = await import('./providers.mjs');
  const stdout = [
    'freellmapi/gemini-2.5-flash',
    'opencode/deepseek-v4.1-flash-free',
    'opencode/deepseek-v4.1-flash-free',
    '',
    'warning: something moved',
    '  opencode/tidepool-alpha-free  ',
  ].join('\n');
  assert.deepEqual(parseOpencodeModels(stdout), [
    'freellmapi/gemini-2.5-flash',
    'opencode/deepseek-v4.1-flash-free',
    'opencode/tidepool-alpha-free',
  ], 'provider/model lines only, in CLI order, without duplicates');
  assert.deepEqual(parseOpencodeModels(''), []);
});

test('compatible: takes the FreeLLMAPI desktop app\'s unified key automatically', async (t) => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    t.skip('node:sqlite is unavailable in this Node — the automatic key needs it');
    return;
  }
  const { compatibleKey, freeLLMAPIUnifiedKey } = await import('./providers.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-fle-'));
  const file = path.join(dir, 'freeapi.db');
  const db = new DatabaseSync(file);
  db.exec('create table settings (key text primary key, value text)');
  db.prepare('insert into settings (key, value) values (?, ?)').run('unified_api_key', 'fle-unified-test-key-0001');
  db.close();

  const previousDb = process.env.FREELLMAPI_DB;
  const previousKey = process.env.COMPATIBLE_API_KEY;
  delete process.env.COMPATIBLE_API_KEY;
  process.env.FREELLMAPI_DB = file;
  t.after(() => {
    if (previousDb === undefined) delete process.env.FREELLMAPI_DB;
    else process.env.FREELLMAPI_DB = previousDb;
    if (previousKey !== undefined) process.env.COMPATIBLE_API_KEY = previousKey;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(freeLLMAPIUnifiedKey(), 'fle-unified-test-key-0001', 'the router\'s own settings row is read');

  const desktop = { secrets: {}, data: { settings: { compatible: { baseUrl: 'http://127.0.0.1:31415/v1' } } } };
  assert.deepEqual(compatibleKey(desktop), { key: 'fle-unified-test-key-0001', source: 'freellmapi' },
    'with nothing saved the key the router generated is used');

  // What the owner typed, or the environment, still wins over the store.
  assert.equal(compatibleKey({ ...desktop, secrets: { compatibleKey: 'pasted-key' } }).source, 'saved');
  process.env.COMPATIBLE_API_KEY = 'env-key';
  assert.deepEqual(compatibleKey(desktop), { key: 'env-key', source: 'env' });
  delete process.env.COMPATIBLE_API_KEY;

  // Any other gateway on this computer gets nothing: that key belongs to FreeLLMAPI.
  const other = { secrets: {}, data: { settings: { compatible: { baseUrl: 'http://127.0.0.1:1234/v1' } } } };
  assert.deepEqual(compatibleKey(other), { key: '', source: null }, 'a custom endpoint never sees it');

  // A store without the row, or no store at all, is a missing key and not an error.
  const empty = new DatabaseSync(path.join(dir, 'empty.db'));
  empty.exec('create table settings (key text primary key, value text)');
  empty.close();
  process.env.FREELLMAPI_DB = path.join(dir, 'empty.db');
  assert.equal(freeLLMAPIUnifiedKey(), '');
  assert.deepEqual(compatibleKey(desktop), { key: '', source: null });
  process.env.FREELLMAPI_DB = path.join(dir, 'missing.db');
  assert.equal(freeLLMAPIUnifiedKey(), '');
});
// The tour is data, so it can be checked without a browser: every stop must
// point at something that actually ships in the dashboard.
test('the tour points at things that exist', () => {
  const ui = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8');
  const start = ui.indexOf('const TOUR_STEPS = [');
  assert.ok(start > 0, 'TOUR_STEPS lives in ui.html');
  const block = ui.slice(start, ui.indexOf('let tourStep = -1;', start));
  const titles = [...block.matchAll(/title: '/g)].length;
  assert.equal(titles, 15, 'fifteen stops: welcome, the Architect, then one per feature area');
  const targets = [...block.matchAll(/target: '([^']+)'/g)].map((match) => match[1]);
  const views = [...block.matchAll(/view: '([^']+)'/g)].map((match) => match[1]);
  assert.equal(targets.length, 14, 'every stop but the welcome points somewhere');
  for (const target of targets) {
    for (const part of target.split(' ')) {
      if (!part.startsWith('#')) continue;
      const id = part.slice(1);
      // Static ids are literal; ids the runtime renders (rtSection) appear as a quoted argument.
      assert.ok(ui.includes('id="' + id + '"') || ui.includes("'" + id + "'"), 'tour target is missing from the page: ' + target);
    }
  }
  // The office modes share one <main>; every other stop names its own section.
  for (const view of views) {
    const section = ['hud', 'build', 'setup'].includes(view) ? 'office' : view;
    assert.ok(ui.includes('id="view-' + section + '"'), 'tour stop switches to a sub-view that does not exist: ' + view);
  }
  assert.ok(ui.includes('id="tour-card"') && ui.includes('id="tour-ring"'), 'the tour layer and its spotlight');
  assert.ok(!block.includes('Deleting a department removes its crews'), 'the tour does not promise a delete that answers 409');
  assert.ok(ui.includes("$('guide-open').addEventListener('click', () => openTour(0))"), 'the guide button reopens the tour');
  assert.ok(!ui.includes('GUIDE_STEPS'), 'the old text modal is gone');
});
// A read is one line in the log: the path it read, not the file it read. The
// body still reaches the model; only the transcript drops it.
test('a read step reports the path, never the file body', () => {
  // The page ships with CRLF endings, so flatten it before slicing functions out.
  const ui = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const isStart = ui.indexOf('function isReadStep(');
  const textStart = ui.indexOf('function stepResultText(');
  assert.ok(isStart > 0 && textStart > isStart, 'the read rule lives in ui.html');
  const isSrc = ui.slice(isStart, ui.indexOf('\n}', isStart) + 2);
  const textSrc = ui.slice(textStart, ui.indexOf('\n}\n', textStart) + 2);
  const stepResultText = new Function(isSrc + '\n' + textSrc + '\nreturn stepResultText;')();

  const body = 'first line\nsecond line\nthird line';
  const read = stepResultText(
    { type: 'tool', tool: 'read_file', args: { path: '/workspace/canon/magic.md' } },
    { content: body },
  );
  assert.equal(read, `read file: /workspace/canon/magic.md (3 lines · ${body.length} chars)`);
  assert.ok(!read.includes('first line'), 'the body never reaches the log');
  assert.equal(stepResultText({ tool: 'read_file', args: { path: '/workspace/gone.md' } }, { error: 'no such file' }), 'read file: /workspace/gone.md — no such file');

  // Every other tool still shows what it returned.
  assert.equal(stepResultText({ tool: 'write_file', args: { path: '/workspace/a.md' } }, { content: 'saved' }), 'saved');
  assert.equal(stepResultText({ tool: 'list_files', args: { path: '/workspace' } }, { entries: [{ name: 'a.md', bytes: 3 }] }), '- a.md (3b)');
});
// The Office look is cosmetic, so it is a fixed catalog with a stable default:
// the same agent always looks the same, and a bad id is refused, not guessed.
test('characters: the catalog is fixed and a default look is stable', () => {
  assert.equal(CHARACTER_CATALOG.sprites.length, 12, 'twelve base characters');
  assert.equal(CHARACTER_CATALOG.palettes.length, 6, 'six palettes');
  assert.equal(CHARACTER_CATALOG.accessories.length, 5, 'five accessories');
  assert.equal(new Set(CHARACTER_CATALOG.sprites.map((row) => row.id)).size, 12, 'sprite ids are unique');

  const one = defaultCharacter('agent_7');
  assert.deepEqual(defaultCharacter('agent_7'), one, 'the same id always looks the same');
  const looks = new Set(Array.from({ length: 12 }, (_, i) => defaultCharacter('agent_' + i).sprite));
  assert.ok(looks.size > 1, 'defaults vary across agents');

  const look = validCharacter({ palette: 'ember' }, one);
  assert.deepEqual(Object.keys(look).sort(), ['accessory', 'palette', 'sprite'], 'a look has exactly three fields');
  assert.equal(look.palette, 'ember');
  assert.equal(look.sprite, one.sprite, 'an omitted field keeps the existing value');
  assert.equal(validCharacter({}, null, 'agent_9').sprite, defaultCharacter('agent_9').sprite, 'a new agent uses its id as the seed');

  assert.throws(() => validCharacter({ sprite: 'nope' }, one), /sprite/, 'an unknown sprite is named');
  assert.throws(() => validCharacter({ palette: 'beige' }, one), /palette/, 'an unknown palette is named');
  assert.throws(() => validCharacter({ accessory: 'crown' }, one), /accessory/, 'an unknown accessory is named');
  assert.throws(() => validCharacter('red', one), /object/, 'a look must be a record');
});

// The dashboard draws a look for every catalog sprite. A sprite added to the
// catalog without a drawn look would be a blank token, so the lists must match.
test('characters: the flat editor is gone and the agent form saves a 3D character', () => {
  const html = fs.readFileSync(path.join(here, 'ui.html'), 'utf8');
  assert.doesNotMatch(html, /char-modal|openCharacter|data-watch-character|data-watch-sprite/, 'nothing reaches the 2D picker');
  assert.match(html, /id="a-avatar-grid"/, 'the agent form holds the picker');
  assert.match(html, /avatar: avatarDraft\.value/, 'the agent form saves the choice');
  for (const sprite of CHARACTER_CATALOG.sprites) {
    assert.ok(html.includes(`'${sprite.id}':`), `${sprite.id} has a drawn look`);
  }
});

// The backup this app writes is the only shape its importer reads back: every
// field is stated, so a file that leaves one out is refused by name.
test('platform: an agent backup round-trips and refuses a field left out', () => {
  const workspaces = [{ id: 'ws_1', name: 'Crownsworn' }, { id: 'ws_2', name: 'Other' }];
  const agents = [
    {
      id: 'a1', name: 'SCRIBE', provider: 'local', model: 'gemma4:26b', scope: 'workspace',
      workspaceId: 'ws_1', instructions: 'Ingest cards into canon.', memory: 'the key file lives here',
      effort: 'auto', contextTokens: 131072, maxSteps: 40, skills: ['files', 'terminal'],
    },
    {
      id: 'a2', name: 'RUNNER', provider: 'codex', model: '', scope: 'machine',
      instructions: 'Route work.', memory: '', effort: 'low', contextTokens: 8192, maxSteps: 8,
    },
  ];
  const backup = agentBackup(agents, workspaces);
  assert.equal(backup.format, 'autohydra-agents');
  assert.equal(backup.version, 1);
  assert.equal(backup.count, 2);
  assert.equal(backup.agents[0].workspace, 'Crownsworn', 'the workspace travels by name');
  assert.equal(backup.agents[1].model, '', 'a delegate carries its own model');
  assert.equal(backup.agents[1].skills, null, 'an agent with no station list says so');

  const back = parseAgentBackup(JSON.stringify(backup), { workspaces });
  assert.equal(back.count, 2);
  assert.equal(back.agents[0].workspaceId, 'ws_1', 'the name resolves back to its id');
  assert.equal(back.agents[0].provider, 'local', 'route becomes the provider the agent route takes');
  assert.equal(back.agents[0].memory, 'the key file lives here');
  assert.equal(back.agents[0].maxSteps, 40);
  assert.deepEqual(back.agents[0].skills, ['files', 'terminal']);
  assert.equal(back.agents[1].scope, 'machine');

  const row = backup.agents[0];
  // A machine-scope agent can still be assigned a workspace, and losing it on a
  // round-trip would change where its file tools run.
  const machineWithWorkspace = parseAgentBackup({ agents: [{ ...row, scope: 'machine' }] }, { workspaces });
  assert.equal(machineWithWorkspace.agents[0].workspaceId, 'ws_1', 'a machine agent keeps its assigned workspace');
  assert.equal(machineWithWorkspace.warnings.length, 0, 'and says nothing when the workspace is there');
  const machineMissingWorkspace = parseAgentBackup({ agents: [{ ...row, scope: 'machine', workspace: 'Gone' }] }, { workspaces });
  assert.equal(machineMissingWorkspace.agents[0].workspaceId, '', 'a machine agent whose workspace is missing still imports');
  assert.match(machineMissingWorkspace.warnings.join(' '), /Gone/, 'and names the workspace it lost');
  const refuse = (patch) => parseAgentBackup({ agents: [{ ...row, ...patch }] }, { workspaces });
  assert.throws(() => refuse({ memory: undefined }), /SCRIBE[^]*memory/, 'an omitted memory is refused by name');
  assert.throws(() => refuse({ instructions: undefined }), /instructions/, 'an omitted instructions block is refused');
  assert.equal(refuse({ instructions: '' }).agents[0].instructions, '', 'an agent with no instructions still imports');
  assert.throws(() => refuse({ route: 'moonbase' }), /unknown route/, 'an unknown route is named');
  assert.throws(() => refuse({ model: '' }), /model/, 'a hosted route needs a model');
  assert.throws(() => refuse({ scope: 'workspace', workspace: 'Nowhere' }), /no workspace named/, 'an unknown workspace is refused');
  assert.throws(() => refuse({ name: '' }), /name/, 'every agent needs a name');
  assert.throws(() => refuse({ effort: 'galaxy' }), /effort/, 'effort is one of four values');
  assert.throws(() => refuse({ contextTokens: 2048 }), /contextTokens/, 'context tokens stay inside the range');
  assert.equal(refuse({ maxSteps: 1000 }).agents[0].maxSteps, 1000, 'a long book run keeps its step budget');
  assert.throws(() => refuse({ maxSteps: 1001 }), /maxSteps/, 'tool steps stay inside the range');
  assert.throws(() => parseAgentBackup({ format: 'starnet', agents: [row] }, { workspaces }), /not an AutoHydra agent backup/, 'another format is named, not guessed');
  assert.throws(() => parseAgentBackup({ agents: [] }, { workspaces }), /no agents/i, 'an empty backup is refused');
  assert.throws(() => parseAgentBackup('not json'), /not JSON/, 'a non-JSON paste is refused');

  const warned = parseAgentBackup({ agents: [{ ...row, role: 'extra' }] }, { workspaces });
  assert.match(warned.warnings.join(' '), /role/, 'a field this build does not use is reported');
});

// An agent's lifetime counters are what the panel draws and what its learning
// pays for: a completed run pays, a failed one pays nothing, and enough trouble
// asks the owner to retrain it.
test('platform: an agent keeps lifetime counters and trouble earns no experience', () => {
  const run = (status, tools, opts = {}) => ({
    status,
    startedAt: '2026-12-09T00:00:00.000Z',
    endedAt: '2026-12-09T00:05:00.000Z',
    usage: { total_tokens: opts.tokens || 0 },
    outbox: opts.outbox || [],
    steps: tools.map((tool) => ({ type: 'tool', tool, args: {} })).concat([{ type: 'notice', text: 'working' }]),
  });
  const skillFor = (tool) => (tool === 'write_file' ? 'files' : tool === 'shell' ? 'terminal' : '');

  const empty = normalizeStats(null);
  assert.equal(empty.runs, 0, 'a new agent starts at zero');
  assert.deepEqual(empty.tools, {});

  const first = statsAfterRun(empty, run('failed', ['shell'], { tokens: 900 }), skillFor);
  assert.equal(first.runs, 1);
  assert.equal(first.failed, 1);
  assert.equal(first.toolCalls, 1, 'one tool call');
  assert.equal(first.steps, 2, 'every step counts, not only the tool call');
  assert.deepEqual(first.skills, { terminal: 1 }, 'the station that owns the tool is counted');
  assert.equal(first.tokens, 900);
  assert.equal(workXp(empty, first), 0, 'a failed run earns nothing');
  assert.match(first.lastAt, /2026-12-09T00:05/);

  const second = statsAfterRun(first, run('completed', ['shell', 'write_file']), skillFor);
  assert.equal(second.completed, 1);
  assert.equal(second.toolCalls, 3);
  assert.equal(second.tools.shell, 2);
  assert.equal(workXp(first, second), WORK_XP + NEW_TOOL_XP, 'a completed run pays, and write_file is a station used for the first time');

  const third = statsAfterRun(second, run('completed', ['shell']), skillFor);
  assert.equal(workXp(second, third), WORK_XP, 'a completed run with no new tool pays the base amount only');
  assert.equal(workXp(third, third), 0, 'counting nothing earns nothing');

  assert.equal(retrainSuggestion(second, { ratings: { down: 0, puke: 0 } }).suggested, false, 'one failure in two runs is not a pattern');
  const twoFails = statsAfterRun(first, run('failed', []), skillFor);
  assert.equal(retrainSuggestion(twoFails, { ratings: {} }).suggested, true, 'a run of failures asks for retraining');
  assert.match(retrainSuggestion(twoFails, { ratings: {} }).reason, /failed/);
  assert.equal(retrainSuggestion(second, { ratings: { down: 3, puke: 0 } }).suggested, true, 'three weak ratings ask for retraining');
  assert.match(retrainSuggestion(second, { ratings: { down: 1, puke: 2 } }).reason, /weak/);

  const negative = normalizeStats({ runs: -4, tokens: -1, tools: { shell: -2 } });
  assert.equal(negative.runs, 0, 'no counter goes negative');
  assert.equal(negative.tokens, 0);
  const many = normalizeStats({ tools: Object.fromEntries(Array.from({ length: 80 }, (_, i) => ['tool' + i, 1])) });
  assert.equal(Object.keys(many.tools).length, STAT_TOOL_LIMIT, 'the tool list stays bounded');
});

// The station only works if the model actually sees: the resolver has to know
// which families can, fall back locally, and refuse plainly when none can.
test('platform: vision picks a model that can see, or says why not', () => {
  assert.equal(seesImages('anthropic', 'claude-sonnet-4-5'), true, 'Claude always sees');
  assert.equal(seesImages('local', 'qwen3:4b'), false, 'a text model does not see');
  assert.equal(seesImages('local', 'qwen2.5vl:7b'), true, 'a vision family sees');
  assert.equal(seesImages('codex', 'claude-sonnet-4-5'), false, 'a delegate has no image channel here');
  assert.deepEqual(
    pickVisionModel({ provider: 'anthropic', model: 'claude-sonnet-4-5' }),
    { provider: 'anthropic', model: 'claude-sonnet-4-5', source: 'agent' },
    'the agent\'s own model sees when it can',
  );
  assert.deepEqual(
    pickVisionModel({ provider: 'local', model: 'qwen3:4b', localModels: ['qwen3:4b', 'llava:latest'] }),
    { provider: 'local', model: 'llava:latest', source: 'local' },
    'a local vision model is the sensible default for a text agent',
  );
  assert.equal(pickVisionModel({ provider: 'local', model: 'qwen3:4b', localModels: ['qwen3:4b'] }), null);
  assert.equal(seesImages('compatible', 'local-router-model'), false, 'a gateway is not assumed to see');
  assert.equal(seesImages('compatible', 'gpt-4o'), true, 'a vision family behind the gateway still sees');
  assert.deepEqual(
    pickVisionModel({ provider: 'compatible', model: 'local-router-model', localModels: ['qwen3:4b'] }),
    null,
    'a text model on a gateway falls through to the local list, which has none',
  );
  assert.match(visionHint('local', 'qwen3:4b'), /llava/, 'the refusal names what to pull');
  assert.match(visionHint('compatible', 'local-router-model'), /Models/, 'a gateway refusal points at the route');
  assert.equal(imageMediaType('/tmp/shot.JPG'), 'image/jpeg');
  // The fallback stays cheap: model names from /api/tags, never the full status probe.
  const server = fs.readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
  const look = server.slice(server.indexOf("case 'look':"), server.indexOf("case 'sql':"));
  assert.match(look, /await ollama\.models\(\)\.catch/, 'the look fallback asks for model names');
  assert.ok(!look.includes('ollama.info('), 'a look never runs the full Ollama probe');
  const manager = fs.readFileSync(new URL('./ollama.mjs', import.meta.url), 'utf8');
  assert.match(manager, /return \{ info, models,/, 'the manager serves the cheap model list');
});

test('platform: the vision call carries the image, both ways', async () => {
  const seen = [];
  const server = await listen(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    seen.push({ url: req.url, key: req.headers['x-api-key'] || req.headers.authorization || '', body: JSON.parse(raw || '{}') });
    const anthropic = req.url.endsWith('/v1/messages');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(anthropic
      ? { content: [{ type: 'text', text: 'a blue square' }] }
      : { choices: [{ message: { content: 'a red square' } }] }));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const words = await describeImage({ provider: 'anthropic', baseUrl: base, model: 'claude-sonnet-4-5', key: 'k1', bytes: PNG });
    assert.equal(words, 'a blue square');
    assert.equal(seen.at(-1).url, '/v1/messages');
    assert.equal(seen.at(-1).key, 'k1', 'the key rides in x-api-key');
    assert.equal(seen.at(-1).body.messages[0].content[0].source.data, PNG.toString('base64'), 'the image is sent as base64');

    const local = await describeImage({ provider: 'local', baseUrl: `${base}/v1`, model: 'llava:latest', bytes: PNG });
    assert.equal(local, 'a red square');
    assert.match(seen.at(-1).url, /\/v1\/chat\/completions$/, 'every other route is OpenAI-compatible');
    assert.match(seen.at(-1).body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/, 'the image rides as a data URI');

    await assert.rejects(() => describeImage({ provider: 'local', baseUrl: base, model: 'llava:latest', bytes: Buffer.alloc(0) }), /empty/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// The station is read-only by construction, not by prompt: the guard runs before any connection.
test(
  'platform: the Database station runs one read-only statement',
  async () => {
    await assert.rejects(() => queryPostgres('postgres://u:p@127.0.0.1:1/db', { sql: 'delete from orders' }), /read-only/i);
    await assert.rejects(() => queryPostgres('postgres://u:p@127.0.0.1:1/db', { sql: 'select 1; select 2' }), /one statement/i);
    await assert.rejects(() => queryPostgres('postgres://u:p@127.0.0.1:1/db', { sql: '  ' }), /required/i);
  },
);
test('platform: the six new stations run, and the profiler samples only when it is on', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-stations-'));
  const workspaceDir = path.join(root, 'ws');
  fs.mkdirSync(workspaceDir, { recursive: true });

  // The model replays one tool call per turn, so each station is exercised in
  // order and the last turn finishes the run.
  const script = [
    { name: 'write_plan', args: { steps: ['read the task cards', 'write a note', 'diff the note'] } },
    { name: 'read_tasks', args: { limit: 5 } },
    { name: 'budget', args: {} },
    { name: 'read_run', args: { limit: 1 } },
    { name: 'read_studio_log', args: { limit: 3 } },
    { name: 'note', args: { text: 'station check: the run wrote this line' } },
    { name: 'write_file', args: { path: '/workspace/notes.copy.md', content: 'old line\nshared line\n' } },
    { name: 'diff_file', args: { path: '/workspace/notes.md', reference: '/workspace/notes.copy.md' } },
  ];
  let offered = [];
  let systemPrompt = '';

  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse((await body(req)) || '{}');
    const turns = (json.messages || []).filter((m) => m.role === 'tool').length;
    const system = (json.messages || []).find((m) => m.role === 'system');
    systemPrompt = String((system && system.content) || '');
    offered = (json.tools || []).map((tool) => tool.function && tool.function.name);
    const next = script[turns];
    if (!next) {
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Every station checked.\nVERDICT: done - all stations ran' } }],
        usage: { prompt_tokens: 20, completion_tokens: 6 },
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: `call_${turns}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }));
  });

  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: path.join(root, 'data'),
      PLATFORM_WORKSPACES_ROOT: path.join(root, 'spaces'),
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stderr = [];
  child.stderr.on('data', (d) => stderr.push(d.toString()));
  t.after(async () => {
    child.kill();
    await new Promise((r) => { modelServer.close(r); });
    fs.rmSync(root, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${platformPort}`;
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');
  const post = (url, payload) => fetchJson(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const catalog = (await fetchJson(`${base}/api/state`)).json.skills || [];
  const station = (id) => catalog.find((skill) => skill.id === id);
  for (const [id, tool] of [['runs', 'read_run'], ['tasks', 'read_tasks'], ['studio', 'read_studio_log'], ['plan', 'write_plan'], ['notes', 'note'], ['budget', 'budget'], ['diff', 'diff_file']]) {
    assert.ok(station(id), `the ${id} station is served`);
    assert.deepEqual(station(id).tools, [tool], `the ${id} station carries ${tool}`);
  }

  const workspace = await post('/api/workspaces', { name: 'stations', hostPath: workspaceDir });
  assert.equal(workspace.status, 201, JSON.stringify(workspace.json));
  const agent = await post('/api/agents', {
    name: 'Station agent',
    provider: 'local',
    model: 'fake-local',
    baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    scope: 'workspace',
    workspaceId: workspace.json.workspace.id,
  });
  assert.equal(agent.status, 201, JSON.stringify(agent.json));
  const agentId = agent.json.agent.id;
  const granted = await fetchJson(base + '/api/agents/' + agentId, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skills: ['files', 'runs', 'tasks', 'studio', 'plan', 'notes', 'budget', 'diff'], style: 'terse', category: 'Crownsworn' }),
  });
  assert.equal(granted.status, 200, JSON.stringify(granted.json));
  assert.equal(granted.json.agent.style, 'terse', 'the reply style is saved on the agent');
  assert.equal(granted.json.agent.category, 'Crownsworn', 'the owner\'s category is saved on the agent');
  const badStyle = await fetchJson(base + '/api/agents/' + agentId, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ style: 'shouty' }),
  });
  assert.equal(badStyle.status, 400, 'an unknown reply style is refused');
  assert.match(badStyle.json.error, /normal, brief or terse/);

  const task = await post('/api/tasks', { name: 'stations task', goal: 'Check every station.', agentId });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const started = await post(`/api/tasks/${task.json.task.id}/run`, {});
  assert.equal(started.status, 202, JSON.stringify(started.json));
  const done = await waitFor(async () => {
    const got = await fetchJson(`${base}/api/runs/${started.json.run_id}`);
    return got.json.run && ['completed', 'failed', 'cancelled', 'capped'].includes(got.json.run.status) ? got.json.run : null;
  }, 30000, 'stations run');
  assert.equal(done.status, 'completed', JSON.stringify(done.steps) + ' / ' + done.error);
  assert.match(systemPrompt, /Reply style: TERSE/, 'the agent\'s reply style reaches the system prompt');
  assert.match(systemPrompt, /exactly as they are/, 'the block keeps code and errors exact');

  for (const name of script.map((entry) => entry.name)) {
    assert.ok(offered.includes(name), `${name} was offered to the model`);
  }
  const step = (name) => done.steps.find((entry) => entry.type === 'tool' && entry.tool === name);
  for (const name of script.map((entry) => entry.name)) {
    assert.ok(step(name), `${name} left a tool step`);
    assert.equal(step(name).result.ok, true, `${name} failed: ${JSON.stringify(step(name).result)}`);
  }
  assert.equal(step('write_plan').result.steps, 3);
  assert.ok(done.steps.some((entry) => entry.type === 'note' && /Plan: 1\)/.test(String(entry.text || ''))), 'the plan is on the run');
  assert.ok(step('read_tasks').result.count >= 1, 'read_tasks sees the task cards');
  assert.equal(typeof step('budget').result.maxSteps, 'number', 'budget reports the step budget');
  assert.equal(step('read_run').result.runs.length, 1);
  assert.equal(typeof step('read_studio_log').result.total, 'number', 'the studio log reports how many runs it keeps');
  assert.equal(step('read_studio_log').result.studio, 'stations', 'with no studio named it reads the agent\'s own');
  assert.match(step('note').result.path, /notes\.md$/);
  assert.match(String(step('diff_file').result.diff), /station check/, 'the diff reads the note the run wrote');
  assert.ok(step('diff_file').result.added >= 1 && step('diff_file').result.removed >= 1);

  // The profiler is off until it is asked, samples while it is on, and stops dead.
  const off = await fetchJson(`${base}/api/profiler`);
  assert.equal(off.status, 200);
  assert.equal(off.json.profiler.enabled, false, 'the profiler is off by default');
  assert.equal(off.json.settings.warnDismissed, false, 'the warning is shown the first time');
  assert.deepEqual(off.json.profiler.series.map((entry) => entry.id), ['cpu', 'memory', 'lag', 'running', 'queued', 'steps']);
  const cpuPoints = (state) => (state.json.profiler.series.find((entry) => entry.id === 'cpu') || { points: [] }).points.length;
  assert.equal(cpuPoints(off), 0, 'nothing is sampled while it is off');

  const on = await post('/api/profiler', { enabled: true });
  assert.equal(on.json.profiler.enabled, true, JSON.stringify(on.json));
  await sleep(2600);
  const sampled = await fetchJson(`${base}/api/profiler`);
  assert.ok(cpuPoints(sampled) >= 2, 'the profiler takes points while it is on');
  const memory = sampled.json.profiler.series.find((entry) => entry.id === 'memory');
  assert.equal(typeof memory.latest, 'number', 'memory is sampled as a number');
  assert.ok(memory.latest > 0);

  const stopped = await post('/api/profiler', { enabled: false, warnDismissed: true });
  assert.equal(stopped.json.profiler.enabled, false);
  assert.equal(stopped.json.settings.warnDismissed, true, 'the warning can be turned off');
  const frozen = cpuPoints(stopped);
  await sleep(1200);
  assert.equal(cpuPoints(await fetchJson(`${base}/api/profiler`)), frozen, 'no sample lands once it is off');
  // The refused style above logs one deliberate 400; any other error line is real.
  const unexpected = stderr.join('').split('\n').filter((line) => /Error/.test(line) && !/style` must be normal/.test(line));
  assert.deepEqual(unexpected, [], stderr.join(''));
});

test('platform: a reply style adds its short block, and normal adds nothing', () => {
  const normal = buildSystemPrompt({ scope: 'machine', instructions: 'Keep the ledger tidy.' });
  assert.ok(!/Reply style/i.test(normal), 'normal is the prompt agents had before');
  assert.equal(styleBlock('normal'), '');
  assert.equal(styleBlock('shouty'), '', 'an unknown style adds nothing');

  const brief = buildSystemPrompt({ scope: 'machine', instructions: 'Keep the ledger tidy.', style: 'brief' });
  assert.match(brief, /Reply style: BRIEF/);
  assert.ok(!/TERSE/.test(brief));

  const terse = buildSystemPrompt({ scope: 'machine', instructions: 'Keep the ledger tidy.', style: 'terse' });
  assert.match(terse, /Reply style: TERSE/);
  assert.match(terse, /exactly as they are/, 'paths, numbers and errors stay exact');
  assert.match(terse, /keep every negation/);
  assert.ok(terse.length > normal.length, 'the block is added, not swapped in');
  assert.ok(terse.length - normal.length < 900, 'the block stays short');
  assert.ok(terse.indexOf('Agent instructions:') < terse.indexOf('Reply style:'), 'the agent\'s own instructions come first');

  // The style travels in a backup, and a file from before styles imports as normal.
  const old = agentBackup([{ name: 'Old', provider: 'local', model: 'm', scope: 'machine', instructions: '', effort: 'auto', contextTokens: 32768, maxSteps: 12, memory: '' }], []);
  assert.equal(old.agents[0].style, 'normal');
  const styled = agentBackup([{ name: 'Terse', provider: 'local', model: 'm', scope: 'machine', instructions: '', effort: 'auto', contextTokens: 32768, maxSteps: 12, memory: '', style: 'terse', category: 'Crownsworn' }], []);
  assert.equal(styled.agents[0].style, 'terse');
  assert.equal(styled.agents[0].category, 'Crownsworn');
  const back = parseAgentBackup(styled, { workspaces: [] });
  assert.equal(back.agents[0].style, 'terse');
  assert.equal(back.agents[0].category, 'Crownsworn', 'the category travels in a backup');
  const legacy = JSON.parse(JSON.stringify(styled));
  delete legacy.agents[0].style;
  assert.equal(parseAgentBackup(legacy, { workspaces: [] }).agents[0].style, 'normal');
});

// The model browser: every card says what a model does well, and the HuggingFace
// search only offers repositories Ollama can pull.
test('model browser: strengths, and a HuggingFace search that stays local', async () => {
  const coded = modelTraits({ name: 'qwen3-coder:30b', tools: true, params: 30, capabilities: ['completion', 'tools'] });
  assert.ok(coded.includes('code'), coded.join(','));
  assert.ok(coded.includes('tool calling'), 'a tool-capable model says so');
  assert.ok(coded.includes('strong reasoning'));

  const vision = modelTraits({ name: 'gemma3:12b', tools: false, params: 12, capabilities: ['completion', 'vision'] });
  assert.ok(vision.includes('images'), vision.join(','));
  assert.ok(!vision.includes('tool calling'), 'a chat-only model is not sold as a tool caller');

  assert.deepEqual(modelTraits({ name: 'my-finetune', tools: null }), ['general chat'], 'an unknown model still says what it is for');
  assert.ok(modelTraits({ name: 'nomic-embed-text', capabilities: ['embedding'] }).includes('search and memory'));

  await assert.rejects(() => hubSearch({ query: '' }), /Type what the model must do/);

  // The fit rule is one function, so a HuggingFace file and the advisor agree.
  assert.equal(fitForSizeOn(5, { gpus: [{ vramBytes: 16 * GB }], memory: { totalBytes: 32 * GB } }, 32768), 'gpu');
  assert.equal(fitForSizeOn(60, { gpus: [], memory: { totalBytes: 16 * GB } }, 32768), 'too-large');
  assert.equal(fitForSizeOn(0, {}, 32768), 'too-large', 'an unknown size is never called a fit');

  const hub = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/models/acme/tiny-qwen-gguf') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ siblings: [
        { rfilename: 'README.md', size: 1200 },
        { rfilename: 'tiny-qwen-Q8_0.gguf', size: 9 * GB },
        { rfilename: 'tiny-qwen-Q4_K_M.gguf', size: 5 * GB },
        { rfilename: 'tiny-qwen-MTP-Q4_K_M.gguf', size: 7 * GB },
        { rfilename: 'tiny-qwen-Q2_K-00001-of-00002.gguf', size: 1 * GB },
        { rfilename: 'tiny-qwen-Q2_K-00002-of-00002.gguf', size: 2 * GB },
        { rfilename: 'tiny-qwen-f16.gguf', lfs: { size: 15 * GB } },
        { rfilename: 'mmproj-f16.gguf', size: 0.9 * GB },
      ] }));
      return;
    }
    if (url.pathname !== '/api/models') { res.writeHead(404); res.end('{}'); return; }
    assert.match(url.search, /filter=gguf/, 'the search asks for GGUF only');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify([
      { id: 'acme/tiny-qwen-gguf', downloads: 1200, likes: 7, lastModified: '2026-11-30T10:00:00.000Z' },
      { id: 'bad name/../../etc', downloads: 1 },
      { modelId: 'other/repo-GGUF', downloads: 3 },
    ]));
  });
  const previous = process.env.OLLAMA_HUB_URL;
  process.env.OLLAMA_HUB_URL = `http://127.0.0.1:${hub.address().port}`;
  try {
    const rows = await hubSearch({ query: 'qwen gguf' });
    assert.equal(rows.length, 2, 'only owner/repo ids are kept');
    assert.equal(rows[0].id, 'acme/tiny-qwen-gguf');
    assert.equal(rows[0].pull, 'hf.co/acme/tiny-qwen-gguf:Q4_K_M', 'the pull name is what Ollama takes');
    assert.equal(rows[1].id, 'other/repo-GGUF', 'modelId is read as well as id');

    // With the machine's facts each quant file says whether it runs here.
    const fitted = await hubSearch({
      query: 'qwen gguf',
      hardware: { gpus: [{ vramBytes: 16 * GB }], memory: { totalBytes: 32 * GB } },
      contextLength: 32768,
    });
    const quants = fitted[0].quants || [];
    assert.deepEqual(quants.map((q) => q.quant), ['Q4_K_M', 'Q2_K', 'Q8_0', 'F16'], 'Q4_K_M leads, then by size');
    assert.equal(quants[0].sizeGB, 7, 'the largest variant of a quant is the one measured, so a fit is never too generous');
    assert.equal(quants[0].variants, 2, 'a second variant of the same quant is counted, not added');
    assert.equal(quants[0].fit, 'gpu', '5 GB fits a 16 GB card');
    assert.equal(quants[0].pull, 'hf.co/acme/tiny-qwen-gguf:Q4_K_M');
    assert.equal(quants[1].sizeGB, 3, 'split shards of one quant are added up');
    assert.equal(quants[1].parts, 2);
    assert.equal(quants[2].fit, 'gpu', '9 GB still fits the VRAM budget at 32k');
    assert.equal(quants[3].fit, 'shared', '15 GB spills into RAM');
    assert.equal(quants[3].sizeGB, 15, 'the vision projector beside the weights is not counted');
    assert.equal(fitted[0].quantCount, 4, 'only one entry per quantisation');
    assert.equal(fitted[1].quants.length, 0, 'a repo that did not answer keeps its place');

    // The dialog view lists every family, which is more than the card shows.
    const every = await hubRepoFiles({
      repo: 'acme/tiny-qwen-gguf',
      hardware: { gpus: [{ vramBytes: 16 * GB }], memory: { totalBytes: 32 * GB } },
      contextLength: 32768,
    });
    assert.deepEqual(every.map((f) => f.quant), ['Q2_K', 'Q4_K_M', 'Q4_K_M', 'Q8_0', 'F16'], 'every quantisation and variant, smallest first');
    assert.match(every[2].file, /MTP/, 'the second Q4_K_M is the MTP variant');
    assert.equal(every[0].sizeGB, 3, 'a shard set is one file family');
    assert.equal(every[0].parts, 2);
    assert.equal(every[0].pull, 'hf.co/acme/tiny-qwen-gguf:Q2_K');
    assert.equal(every[0].fit, 'gpu');
    assert.equal(every[4].fit, 'shared', 'the biggest file says it spills into RAM');
    await assert.rejects(() => hubRepoFiles({ repo: 'not-a-repo' }), /owner\/name/);

    const failed = await listen(async (req, res) => { res.writeHead(500); res.end('{}'); });
    process.env.OLLAMA_HUB_URL = `http://127.0.0.1:${failed.address().port}`;
    await assert.rejects(() => hubSearch({ query: 'x' }), /HuggingFace answered 500/);
    await new Promise((resolve) => failed.close(resolve));
  } finally {
    if (previous === undefined) delete process.env.OLLAMA_HUB_URL;
    else process.env.OLLAMA_HUB_URL = previous;
    await new Promise((resolve) => hub.close(resolve));
  }
});

// Running inside a VM: Docker Desktop needs a hypervisor of its own, so the card
// must say so before a user waits through an install that cannot work.
test('a VM guest with no hypervisor is named before Docker setup', () => {
  const vmware = guestInfoFrom({ manufacturer: 'VMware, Inc.', model: 'VMware Virtual Platform', hypervisor: false });
  assert.equal(vmware.guest, true);
  assert.equal(vmware.hypervisor, false);
  const warn = nestedWarning(vmware);
  assert.match(warn, /itself a virtual machine/);
  assert.match(warn, /nested virtualization on the VM host/, 'the line names the fix');
  assert.match(warn, /VMware Virtual Platform/, 'the line names the machine');

  // A guest with nesting on already runs a hypervisor, so there is nothing to say.
  assert.equal(nestedWarning(guestInfoFrom({ manufacturer: 'Microsoft Corporation', model: 'Virtual Machine', hypervisor: true })), '');
  assert.equal(nestedWarning(guestInfoFrom({ manufacturer: 'Parallels International GmbH', model: 'Parallels Virtual Platform', hypervisor: false })).includes('Parallels'), true);

  // A plain PC is never warned about, and neither is a failed read.
  const pc = guestInfoFrom({ manufacturer: 'Dell Inc.', model: 'XPS 8960', hypervisor: false });
  assert.equal(pc.guest, false);
  assert.equal(nestedWarning(pc), '');
  assert.equal(nestedWarning(guestInfoFrom({})), '');
  assert.equal(nestedWarning(null), '');
});

/* --------------------------------- studios -------------------------------- */
// 0.35.0 makes a workspace a studio: a set of agents and tasks the owner
// switches between with one click, with its own permanent run log, an optional
// per-studio skill list and an optional hiring manager. These tests hold the
// server to that promise: the switch only names a studio, a copy makes new ids,
// and no run is ever thrown away.

function studioTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Every JSON-lines log under a folder, so a log file can be found without
 *  knowing which studio folder the platform chose for it. */
function jsonlFilesUnder(dir) {
  const out = [];
  const walk = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(jsonl|ndjson|log)$/i.test(entry.name)) out.push(full);
    }
  };
  walk(dir);
  return out;
}

/** A platform booted against its own data folder, with the small helpers the
 *  studio tests share. Every folder it makes is removed when the test ends. */
async function bootStudio(t, { seed = null } = {}) {
  const dataDir = studioTempDir('autohydra-studios-');
  const root = studioTempDir('autohydra-studios-root-');
  if (seed) fs.writeFileSync(path.join(dataDir, 'platform.json'), JSON.stringify(seed));
  const modelBodies = [];
  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true, novnc: true }));
      return;
    }
    if (url.pathname === '/screenshot.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG);
      return;
    }
    await body(req);
    res.end(JSON.stringify({ ok: true, container_running: true, stdout: 'ok\n', stderr: '', exit_code: 0 }));
  });
  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    modelBodies.push(JSON.parse(await body(req)));
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'studio ok\nVERDICT: done - ok' } }], usage: { prompt_tokens: 2, completion_tokens: 1 } }));
  });
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(root, 'default-workspaces'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  const base = `http://127.0.0.1:${port}`;
  const hosts = [];
  t.after(async () => {
    child.kill();
    await new Promise((r) => vmServer.close(r));
    await new Promise((r) => modelServer.close(r));
    for (const dir of [dataDir, root, ...hosts]) fs.rmSync(dir, { recursive: true, force: true });
  });
  await waitFor(async () => (await fetchJson(`${base}/api/state`)).status === 200, 15000, 'platform boot');

  const call = (pathname, options) => fetchJson(base + pathname, options);
  const send = (method, pathname, payload) => call(pathname, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  const state = async () => (await call('/api/state')).json;
  const fold = (value) => String(value ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const makeStudio = async (name = 'Studio', extra = {}) => {
    const dir = studioTempDir('autohydra-studio-host-');
    hosts.push(dir);
    const made = await send('POST', '/api/workspaces', { name, hostPath: dir, ...extra });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.workspace;
  };
  const makeAgent = async (payload) => {
    const made = await send('POST', '/api/agents', {
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      maxSteps: 2,
      ...payload,
    });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.agent;
  };
  const runTask = async (taskId) => {
    const started = await send('POST', `/api/tasks/${taskId}/run`, {});
    assert.equal(started.status, 202, JSON.stringify(started.json));
    return waitFor(async () => {
      const got = (await call(`/api/runs/${started.json.run_id}`)).json.run;
      return got && !['queued', 'running', 'waiting_approval', 'awaiting_input'].includes(got.status) ? got : null;
    }, 20000, 'studio run');
  };
  return { dataDir, base, call, send, state, makeStudio, makeAgent, runTask, modelBodies, fold };
}

test('studios: an older store boots with the studio fields and their safe defaults', async (t) => {
  const host = studioTempDir('autohydra-old-studio-');
  t.after(() => fs.rmSync(host, { recursive: true, force: true }));
  const boot = await bootStudio(t, {
    seed: {
      version: 1,
      settings: {},
      agents: [],
      workspaces: [{ id: 'ws_old', name: 'Old studio', hostPath: host, readOnlyDirs: [], createdAt: '2026-01-01T00:00:00.000Z' }],
      tasks: [],
      runs: [],
    },
  });

  const state = await boot.state();
  const studio = (state.workspaces || []).find((w) => w.id === 'ws_old');
  assert.ok(studio, 'the studio is kept');
  assert.equal(studio.desc, '', 'a studio with no description says nothing');
  assert.equal(studio.skills, null, 'no studio skill list means no narrowing');
  assert.deepEqual(studio.staffing, { auto: false, profile: '' }, 'the hiring manager starts off');
  assert.equal(state.settings.studioSkills, false, 'per-studio skills are optional and off');
  assert.equal(state.settings.activeWorkspaceId, '', 'no studio is switched on at boot');
  assert.equal(state.settings.logCleanup.enabled, false, 'log cleanup is off until the owner schedules it');
  assert.ok(state.settings.logCleanup.everyDays >= 1, 'a retention length is set even while cleanup is off');
});

test('studios: one click switches the active studio, and all clears it', async (t) => {
  const boot = await bootStudio(t);
  const alpha = await boot.makeStudio('Alpha');
  const beta = await boot.makeStudio('Beta');

  const first = await boot.send('POST', `/api/workspaces/${alpha.id}/activate`, {});
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal((await boot.state()).settings.activeWorkspaceId, alpha.id, 'the switch names the studio');

  assert.equal((await boot.send('POST', `/api/workspaces/${beta.id}/activate`, {})).status, 200);
  assert.equal((await boot.state()).settings.activeWorkspaceId, beta.id, 'one click moves to the other studio');

  const cleared = await boot.send('POST', '/api/workspaces/all/activate', {});
  assert.equal(cleared.status, 200, JSON.stringify(cleared.json));
  assert.equal((await boot.state()).settings.activeWorkspaceId, '', 'all studios clears the switch');
  assert.equal((await boot.send('POST', '/api/workspaces/ws_missing/activate', {})).status, 404);

  // Switching is a view filter, so no record moves owner: both studios are whole.
  const state = await boot.state();
  assert.equal(state.workspaces.length, 2);
  assert.equal(state.settings.activeWorkspaceId, '');
});

test('studios: a copy makes new ids, keeps the links inside it and copies no history', async (t) => {
  const boot = await bootStudio(t);
  const studio = await boot.makeStudio('Alpha', { desc: 'Writes the copy' });
  const agent = await boot.makeAgent({ name: 'Writer', scope: 'workspace', workspaceId: studio.id, skills: ['files', 'terminal'] });
  const task = await boot.send('POST', '/api/tasks', { name: 'draft', goal: 'Draft a page', agentId: agent.id });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const before = await boot.state();

  const copy = await boot.send('POST', `/api/workspaces/${studio.id}/copy`, { name: 'Alpha two' });
  assert.equal(copy.status, 201, JSON.stringify(copy.json));

  const after = await boot.state();
  assert.equal(after.workspaces.length, 2, 'the copy is a second studio, the original stays');
  const made = after.workspaces.find((w) => w.name === 'Alpha two');
  assert.ok(made && made.id !== studio.id, 'the copy has its own id');
  assert.equal(made.skills, studio.skills !== undefined ? studio.skills : null);
  assert.equal(made.desc, 'Writes the copy', 'the description travels with the studio');

  const copiedAgents = after.agents.filter((row) => row.workspaceId === made.id);
  assert.equal(copiedAgents.length, 1, JSON.stringify(after.agents.map((row) => row.name)));
  assert.notEqual(copiedAgents[0].id, agent.id, 'the agent is a new record');
  assert.equal(copiedAgents[0].name, 'Writer');
  assert.deepEqual([...copiedAgents[0].skills].sort(), ['files', 'terminal'], 'the agent keeps its skills');
  assert.equal(copiedAgents[0].session.runs, 0, 'a copy starts with no session');

  const copiedTasks = after.tasks.filter((row) => row.agentId === copiedAgents[0].id);
  assert.equal(copiedTasks.length, 1, 'the task travels with its agent');
  assert.notEqual(copiedTasks[0].id, task.json.task.id);
  assert.equal(copiedTasks[0].goal, 'Draft a page');
  assert.equal(copiedTasks[0].enabled, false, 'a copied task waits for the owner');
  assert.equal(after.runs.length, before.runs.length, 'no run is copied');
  assert.equal(after.tasks.find((row) => row.id === task.json.task.id).agentId, agent.id, 'the original task still points home');
});

test('studios: the bench holds only agents with no studio or no task', async (t) => {
  const boot = await bootStudio(t);
  const studio = await boot.makeStudio('Alpha');
  const idle = await boot.makeAgent({ name: 'Idle', scope: 'workspace', workspaceId: studio.id });
  const loose = await boot.makeAgent({ name: 'Loose', scope: 'machine' });
  const busy = await boot.makeAgent({ name: 'Busy', scope: 'workspace', workspaceId: studio.id });
  const manual = await boot.makeAgent({ name: 'Manual', scope: 'workspace', workspaceId: studio.id });
  assert.equal((await boot.send('POST', '/api/tasks', { name: 'loose work', goal: 'Loose work', agentId: loose.id, enabled: true })).status, 201);
  assert.equal((await boot.send('POST', '/api/tasks', { name: 'busy work', goal: 'Busy work', agentId: busy.id, enabled: true })).status, 201);
  // A manual task never runs on its own, but the owner presses Run: it is work,
  // so the agent holds its seat and is not offered for hiring.
  assert.equal((await boot.send('POST', '/api/tasks', { name: 'manual work', goal: 'Manual work', agentId: manual.id })).status, 201);

  const state = await boot.state();
  const pool = state.unemployed || [];
  const reasonOf = (id) => boot.fold((pool.find((row) => row.id === id) || {}).reason);
  assert.equal(pool.length, 2, JSON.stringify(pool));
  assert.equal(reasonOf(idle.id), 'notask', 'a studio with no task at all is the first reason');
  assert.equal(reasonOf(loose.id), 'nostudio', 'a task with no studio is the other');
  assert.equal(reasonOf(manual.id), '', 'a task that waits for Run still holds its agent');
  assert.equal(reasonOf(busy.id), '', 'an agent with a studio and a task is at work');

  // The pool is a view: adding a task card gives the agent a seat, and no
  // record is touched by the pool itself.
  const added = await boot.send('POST', '/api/tasks', { name: 'idle work', goal: 'Idle work', agentId: idle.id });
  assert.equal(added.status, 201, JSON.stringify(added.json));
  assert.equal(boot.fold(((await boot.state()).unemployed || []).find((row) => row.id === idle.id)?.reason), '', 'a task takes the agent off the bench');
});


test('studios: per-studio skills narrow an agent, and do nothing until the owner turns them on', async (t) => {
  const boot = await bootStudio(t);
  const studio = await boot.makeStudio('Alpha');
  const patched = await boot.send('PATCH', `/api/workspaces/${studio.id}`, { skills: ['files'] });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  assert.deepEqual(patched.json.workspace.skills, ['files'], 'a studio keeps its own station list');

  const agent = await boot.makeAgent({ name: 'Writer', scope: 'workspace', workspaceId: studio.id, skills: ['files', 'terminal'] });
  const toolNames = () => (boot.modelBodies.at(-1)?.tools || []).map((tool) => tool.function?.name);

  const one = await boot.send('POST', '/api/tasks', { name: 'skill check', goal: 'List the skill check', agentId: agent.id });
  await boot.runTask(one.json.task.id);
  assert.ok(toolNames().includes('shell'), 'off by default, so the studio list is ignored');

  const on = await boot.send('PATCH', '/api/settings', { studioSkills: true });
  assert.equal(on.status, 200, JSON.stringify(on.json));
  assert.equal((await boot.state()).settings.studioSkills, true);

  const two = await boot.send('POST', '/api/tasks', { name: 'skill check two', goal: 'List it again', agentId: agent.id });
  await boot.runTask(two.json.task.id);
  assert.equal(toolNames().includes('shell'), false, 'the studio list took the shell away');
  assert.ok(toolNames().length > 0, 'the files station is still there');
});

test('studios: every finished run is kept in the studio log, newest first, and browsable', async (t) => {
  const boot = await bootStudio(t);
  const studio = await boot.makeStudio('Alpha');
  const agent = await boot.makeAgent({ name: 'Writer', scope: 'workspace', workspaceId: studio.id });
  const first = await boot.send('POST', '/api/tasks', { name: 'first draft', goal: 'First draft', agentId: agent.id });
  const runOne = await boot.runTask(first.json.task.id);
  const second = await boot.send('POST', '/api/tasks', { name: 'second draft', goal: 'Second draft', agentId: agent.id });
  const runTwo = await boot.runTask(second.json.task.id);

  const page = await boot.call(`/api/workspaces/${studio.id}/logs`);
  assert.equal(page.status, 200, JSON.stringify(page.json));
  const entries = page.json.entries || page.json.runs || [];
  assert.equal(entries.length, 2, JSON.stringify(page.json).slice(0, 400));
  assert.equal(entries[0].id, runTwo.id, 'the newest run is first');
  assert.equal(entries[0].status, 'completed');
  assert.equal(entries[0].taskName, 'second draft');
  assert.equal(entries[1].id, runOne.id);
  assert.ok(Number(page.json.total) >= 2, 'the page reports how many runs the studio has');
  assert.ok(entries.length <= 50, 'one page holds 50 runs');

  const filtered = await boot.call(`/api/workspaces/${studio.id}/logs?q=second`);
  const hits = filtered.json.entries || filtered.json.runs || [];
  assert.deepEqual(hits.map((row) => row.id), [runTwo.id], 'the search finds one run by name');

  const files = await boot.call(`/api/workspaces/${studio.id}/logs/files`);
  assert.equal(files.status, 200, JSON.stringify(files.json));
  const list = files.json.files || [];
  assert.ok(list.length >= 1, 'the log has a file');
  assert.ok(list.every((file) => file.name && Number(file.bytes) >= 0), JSON.stringify(list));

  const kept = await boot.send('POST', `/api/workspaces/${studio.id}/logs/cleanup`, { days: 0 });
  assert.equal(kept.status, 200, JSON.stringify(kept.json));
  const removed = Array.isArray(kept.json.removed) ? kept.json.removed.length : Number(kept.json.removed) || 0;
  assert.equal(removed, 0, 'zero days removes nothing');
  const after = (await boot.call(`/api/workspaces/${studio.id}/logs/files`)).json.files || [];
  assert.equal(after.length, list.length, 'nothing was deleted');

  // A run with no studio still leaves a log, under the unassigned studio, so no
  // history is lost when an agent works outside every studio.
  const loose = await boot.makeAgent({ name: 'Loose', scope: 'machine' });
  const looseTask = await boot.send('POST', '/api/tasks', { name: 'loose run', goal: 'Loose run', agentId: loose.id });
  const looseRun = await boot.runTask(looseTask.json.task.id);
  const found = jsonlFilesUnder(boot.dataDir).filter((file) => fs.readFileSync(file, 'utf8').includes(looseRun.id));
  assert.equal(found.length, 1, 'the run without a studio is filed under unassigned');
});

test('studios: the hiring manager staffs a task from the pool, and on its own when told to', async (t) => {
  const boot = await bootStudio(t);
  const studio = await boot.makeStudio('Alpha');
  const idle = await boot.makeAgent({ name: 'Idle', scope: 'machine' });

  const task = await boot.send('POST', '/api/tasks', { name: 'hire me', goal: 'Hire me a writer', workspaceId: studio.id, enabled: true });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  assert.equal(task.json.task.agentId, '', 'a new task starts unstaffed');

  const staffed = await boot.send('POST', `/api/workspaces/${studio.id}/staff`, { taskId: task.json.task.id });
  assert.equal(staffed.status, 200, JSON.stringify(staffed.json));
  const hired = (await boot.state()).agents.find((row) => row.id === idle.id);
  assert.equal(hired.workspaceId, studio.id, 'the idle agent joins the studio');
  assert.equal(hired.scope, 'workspace', 'and works inside it');
  assert.equal((await boot.state()).tasks.find((row) => row.id === task.json.task.id).agentId, idle.id);

  // Told to, it fills a new task without asking the owner first.
  const on = await boot.send('PATCH', `/api/workspaces/${studio.id}`, { staffing: { auto: true, profile: '' } });
  assert.equal(on.status, 200, JSON.stringify(on.json));
  assert.equal((await boot.state()).workspaces.find((row) => row.id === studio.id).staffing.auto, true);

  const spare = await boot.makeAgent({ name: 'Spare', scope: 'machine' });
  const auto = await boot.send('POST', '/api/tasks', { name: 'auto hire', goal: 'Auto hire a writer', workspaceId: studio.id });
  assert.equal(auto.status, 201, JSON.stringify(auto.json));
  assert.equal(auto.json.task.agentId, spare.id, 'the hiring manager staffed it on create');

  // Switched off, a new task waits for the owner.
  await boot.send('PATCH', `/api/workspaces/${studio.id}`, { staffing: { auto: false, profile: '' } });
  const waiting = await boot.send('POST', '/api/tasks', { name: 'wait for me', goal: 'Wait for the owner', workspaceId: studio.id });
  assert.equal(waiting.status, 201, JSON.stringify(waiting.json));
  assert.equal(waiting.json.task.agentId, '', 'with the manager off nothing is hired');
});

test('departments and crews: a department groups tasks, and a crew holds its agents', async (t) => {
  const boot = await bootStudio(t);
  const studio = await boot.makeStudio('Alpha');
  const writer = await boot.makeAgent({ name: 'Writer', scope: 'workspace', workspaceId: studio.id });
  const loose = await boot.makeAgent({ name: 'Loose', scope: 'machine' });

  const made = await boot.send('POST', '/api/departments', {
    name: 'Research',
    workspaceId: studio.id,
    desc: 'Reads the market',
  });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const department = made.json.department;
  assert.equal(department.name, 'Research');
  assert.equal(department.desc, 'Reads the market');
  assert.equal(department.agentIds, undefined, 'a department owns no roster now');

  const madeCrew = await boot.send('POST', '/api/crews', {
    name: 'Research crew',
    departmentId: department.id,
    agentIds: [writer.id],
  });
  assert.equal(madeCrew.status, 201, JSON.stringify(madeCrew.json));
  const crew = madeCrew.json.crew;
  assert.deepEqual(crew.agentIds, [writer.id], 'the crew keeps its members');

  const listed = await boot.state();
  assert.equal((listed.departments || []).length, 1, 'the state carries the department');
  assert.equal((listed.crews || []).length, 1, 'the state carries the crew');

  // A machine-wide agent may join; an agent of another studio may not.
  const joined = await boot.send('PATCH', `/api/crews/${crew.id}`, { agentIds: [writer.id, loose.id] });
  assert.equal(joined.status, 200, JSON.stringify(joined.json));
  assert.deepEqual([...joined.json.crew.agentIds].sort(), [writer.id, loose.id].sort());

  const other = await boot.makeStudio('Beta');
  const outsider = await boot.makeAgent({ name: 'Outsider', scope: 'workspace', workspaceId: other.id });
  const refused = await boot.send('PATCH', `/api/crews/${crew.id}`, { agentIds: [outsider.id] });
  assert.equal(refused.status, 400, 'a member must work in this studio, or machine-wide');
  const mixed = await boot.send('POST', '/api/tasks', {
    name: 'mixed', goal: 'Mixed group', agentId: outsider.id, departmentId: department.id,
  });
  assert.equal(mixed.status, 400, 'a task cannot mix two studios');

  // A task joins one department, and an unknown id is refused.
  const task = await boot.send('POST', '/api/tasks', {
    name: 'read the market',
    goal: 'Read the market',
    workspaceId: studio.id,
    departmentId: department.id,
  });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  assert.equal(task.json.task.departmentId, department.id);
  const bad = await boot.send('POST', '/api/tasks', { name: 'bad', goal: 'Bad group', departmentId: 'dept_missing' });
  assert.equal(bad.status, 400, 'an unknown department is refused');

  // One press fills every empty seat, from the roster first.
  const staffed = await boot.send('POST', `/api/departments/${department.id}/staff`, {});
  assert.equal(staffed.status, 200, JSON.stringify(staffed.json));
  assert.equal((staffed.json.staffed || []).length, 1, JSON.stringify(staffed.json));
  const state = await boot.state();
  assert.equal(state.tasks.find((row) => row.id === task.json.task.id).agentId, writer.id, 'a member took the seat');
  assert.ok((state.crews[0].agentIds || []).includes(writer.id), 'the seat keeps its agent in the crew');

  // An empty seat belongs to the department's studio, so the hiring manager
  // staffs it even when the task names no studio of its own.
  await boot.send('PATCH', `/api/workspaces/${studio.id}`, { staffing: { auto: true, profile: '' } });
  const auto = await boot.send('POST', '/api/tasks', { name: 'second read', goal: 'Read again', departmentId: department.id });
  assert.equal(auto.status, 201, JSON.stringify(auto.json));
  assert.equal(auto.json.task.agentId, loose.id, 'the department\'s studio supplied the studio');
});

test('departments and crews: a studio copy brings its own department and crew, and a delete refuses while crews exist', async (t) => {
  const boot = await bootStudio(t);
  const studio = await boot.makeStudio('Alpha');
  const agent = await boot.makeAgent({ name: 'Writer', scope: 'workspace', workspaceId: studio.id });
  const department = (await boot.send('POST', '/api/departments', {
    name: 'Research',
    workspaceId: studio.id,
  })).json.department;
  await boot.send('POST', '/api/crews', { name: 'Research crew', departmentId: department.id, agentIds: [agent.id] });
  const task = (await boot.send('POST', '/api/tasks', {
    name: 'read',
    goal: 'Read it',
    agentId: agent.id,
    departmentId: department.id,
  })).json.task;

  const copy = await boot.send('POST', `/api/workspaces/${studio.id}/copy`, { name: 'Alpha two' });
  assert.equal(copy.status, 201, JSON.stringify(copy.json));
  assert.equal(copy.json.departments, 1, 'the copy counts its own department');
  assert.equal(copy.json.crews, 1, 'the copy counts its own crew');

  const after = await boot.state();
  const made = after.departments.find((row) => row.workspaceId !== studio.id);
  assert.ok(made && made.id !== department.id, 'the copy has its own department id');
  const copiedAgent = after.agents.find((row) => row.workspaceId === made.workspaceId);
  const copiedCrew = after.crews.find((row) => row.departmentId === made.id);
  assert.ok(copiedCrew && copiedCrew.id !== (after.crews.find((row) => row.departmentId === department.id) || {}).id, 'the copy has its own crew id');
  assert.deepEqual(copiedCrew.agentIds, [copiedAgent.id], 'the crew points at the copied agent');
  const copiedTask = after.tasks.find((row) => row.id !== task.id && row.departmentId === made.id);
  assert.ok(copiedTask, 'the copied task is grouped under the copied department');

  const sourceCrew = after.crews.find((row) => row.departmentId === department.id);
  assert.ok(sourceCrew, 'the source department keeps its crew');
  const blocked = await boot.send('DELETE', `/api/departments/${department.id}`);
  assert.equal(blocked.status, 409, JSON.stringify(blocked.json));
  assert.equal(blocked.json.crews.length, 1, 'the 409 names the crews to move or delete');
  const kept = await boot.state();
  assert.ok(kept.departments.some((row) => row.id === department.id), 'a department with crews is kept');
  assert.ok(kept.crews.some((row) => row.id === sourceCrew.id), 'its crew is kept');
  assert.equal(kept.tasks.find((row) => row.id === task.id).departmentId, department.id, 'its task stays grouped');

  const removed = await boot.send('DELETE', `/api/crews/${sourceCrew.id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  const dropped = await boot.send('DELETE', `/api/departments/${department.id}`);
  assert.equal(dropped.status, 200, JSON.stringify(dropped.json));
  assert.equal(dropped.json.ungrouped, 1, 'one task was ungrouped');
  const final = await boot.state();
  assert.equal(final.departments.length, 1, 'only the source department went');
  assert.equal(final.crews.length, 1, 'only the copied crew remains');
  assert.equal(final.tasks.find((row) => row.id === task.id).departmentId, '', 'the task stays, ungrouped');
  assert.equal(final.tasks.length, after.tasks.length, 'no task was deleted');
});

test('migration: a filter pair and a task group stay coherent', async (t) => {
  const stamp = new Date().toISOString();
  const seed = {
    version: 2,
    settings: { activeOfficeId: 'office_a', activeWorkspaceId: 'ws_b' },
    offices: [
      { id: 'office_a', name: 'A', desc: '', accent: 'cyan', createdAt: stamp },
      { id: 'office_b', name: 'B', desc: '', accent: 'violet', createdAt: stamp },
    ],
    workspaces: [
      { id: 'ws_a', name: 'A studio', hostPath: 'C:/tmp/autohydra-a', officeId: 'office_a', createdAt: stamp },
      { id: 'ws_b', name: 'B studio', hostPath: 'C:/tmp/autohydra-b', officeId: 'office_b', createdAt: stamp },
    ],
    agents: [
      { id: 'agent_a', name: 'A writer', provider: 'local', model: 'fake', scope: 'workspace', workspaceId: 'ws_a', createdAt: stamp },
      { id: 'agent_b', name: 'B writer', provider: 'local', model: 'fake', scope: 'workspace', workspaceId: 'ws_b', createdAt: stamp },
    ],
    departments: [{ id: 'dept_a', name: 'A team', desc: '', workspaceId: 'ws_a', createdAt: stamp }],
    tasks: [{
      id: 'task_mixed', name: 'Mixed', goal: 'Mixed', provider: 'local', model: 'fake',
      agentId: 'agent_b', departmentId: 'dept_a', enabled: false, everyMinutes: 0,
      maxSteps: 2, createdAt: stamp,
    }],
    runs: [], chats: [], workspaceChats: [], connections: [],
  };
  const boot = await bootStudio(t, { seed });
  const state = await boot.state();
  assert.equal(state.settings.activeOfficeId, 'office_a');
  assert.equal(state.settings.activeWorkspaceId, '', 'a studio outside the open office is dropped');
  const task = state.tasks.find((row) => row.id === 'task_mixed');
  assert.equal(task.agentId, 'agent_b', 'the task keeps its agent');
  assert.equal(task.departmentId, '', 'a group in another studio is dropped');
});

test('offices: a default, a filter, a studio move and a guarded delete', async (t) => {
  const boot = await bootStudio(t);
  const initial = await boot.state();
  assert.equal((initial.offices || []).length, 1, 'a first run has one default office');
  const defaultOffice = initial.offices[0];

  const north = (await boot.send('POST', '/api/offices', {
    name: 'North', desc: 'Night work', accent: 'violet',
  })).json.office;
  assert.equal(north.accent, 'violet');
  assert.equal((await boot.send('POST', '/api/offices', { name: 'Bad', accent: 'neon' })).status, 400);

  const alpha = await boot.makeStudio('Alpha', { officeId: north.id });
  const beta = await boot.makeStudio('Beta', { officeId: defaultOffice.id });
  assert.equal(alpha.officeId, north.id);
  assert.equal(beta.officeId, defaultOffice.id);

  const active = await boot.send('POST', `/api/offices/${north.id}/activate`, {});
  assert.equal(active.json.activeOfficeId, north.id);
  assert.equal((await boot.state()).settings.activeOfficeId, north.id);
  assert.equal((await boot.send('POST', '/api/offices/all/activate', {})).json.activeOfficeId, '');

  await boot.send('POST', `/api/offices/${north.id}/activate`, {});
  await boot.send('POST', `/api/workspaces/${alpha.id}/activate`, {});
  const back = await boot.send('POST', `/api/offices/${defaultOffice.id}/activate`, {});
  assert.equal(back.json.activeWorkspaceId, '', 'an office switch drops a studio from another office');
  await boot.send('POST', `/api/offices/${north.id}/activate`, {});
  const followed = await boot.send('POST', `/api/workspaces/${beta.id}/activate`, {});
  assert.equal(followed.json.activeOfficeId, defaultOffice.id, 'a studio switch follows its own office');
  await boot.send('POST', `/api/workspaces/${alpha.id}/activate`, {});

  const moved = await boot.send('POST', `/api/workspaces/${alpha.id}/office`, { officeId: defaultOffice.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  assert.equal(moved.json.workspace.officeId, defaultOffice.id);
  assert.equal(moved.json.activeOfficeId, defaultOffice.id, 'moving the open studio keeps it in view');
  const counts = (await boot.call('/api/offices')).json.offices;
  assert.equal(counts.find((row) => row.id === defaultOffice.id).studios, 2, 'the moved studio is counted once');
  assert.equal(counts.find((row) => row.id === north.id).studios, 0);

  const blocked = await boot.send('DELETE', `/api/offices/${defaultOffice.id}`);
  assert.equal(blocked.status, 409, JSON.stringify(blocked.json));
  assert.ok((blocked.json.studios || []).some((row) => row.id === alpha.id), 'the delete names the studios that block it');

  const emptyOffice = (await boot.send('POST', '/api/offices', { name: 'Empty' })).json.office;
  assert.equal((await boot.send('DELETE', `/api/offices/${emptyOffice.id}`)).status, 200, 'an empty office can go');
  assert.equal((await boot.send('DELETE', `/api/workspaces/${alpha.id}`)).status, 200);
  assert.equal((await boot.send('DELETE', `/api/workspaces/${beta.id}`)).status, 200);
  assert.equal((await boot.send('DELETE', `/api/offices/${defaultOffice.id}`)).status, 200, 'the emptied default can go while another office remains');
  const last = await boot.send('DELETE', `/api/offices/${north.id}`);
  assert.equal(last.status, 409, JSON.stringify(last.json));
  assert.match(last.json.error, /required/i);
});

test('crews: one crew per agent, members move, and a studio change leaves the crew', async (t) => {
  const boot = await bootStudio(t);
  const studio = await boot.makeStudio('Alpha');
  const beta = await boot.makeStudio('Beta');
  const department = (await boot.send('POST', '/api/departments', { name: 'Research', workspaceId: studio.id })).json.department;
  const one = await boot.makeAgent({ name: 'One', scope: 'workspace', workspaceId: studio.id });
  const two = await boot.makeAgent({ name: 'Two', scope: 'workspace', workspaceId: studio.id });

  const crewA = (await boot.send('POST', '/api/crews', {
    name: 'A', departmentId: department.id, agentIds: [one.id],
  })).json.crew;
  const crewB = (await boot.send('POST', '/api/crews', {
    name: 'B', departmentId: department.id, agentIds: [one.id, two.id],
  })).json.crew;
  let state = await boot.state();
  assert.deepEqual(state.crews.find((row) => row.id === crewA.id).agentIds, [], 'one agent belongs to one crew');
  assert.deepEqual([...state.crews.find((row) => row.id === crewB.id).agentIds].sort(), [one.id, two.id].sort());

  const badLead = await boot.send('POST', '/api/crews', {
    name: 'C', departmentId: department.id, agentIds: [two.id], leadAgentId: one.id,
  });
  assert.equal(badLead.status, 400, 'the lead must be a member');

  const removed = await boot.send('POST', `/api/crews/${crewB.id}/members`, { remove: [two.id] });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.deepEqual(removed.json.crew.agentIds, [one.id]);

  const task = (await boot.send('POST', '/api/tasks', {
    name: 'read', goal: 'Read it', workspaceId: studio.id, departmentId: department.id,
  })).json.task;
  const blocked = await boot.send('PATCH', `/api/departments/${department.id}`, { workspaceId: beta.id });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.json));

  await boot.send('PATCH', `/api/agents/${one.id}`, { workspaceId: beta.id });
  state = await boot.state();
  assert.deepEqual(state.crews.find((row) => row.id === crewB.id).agentIds, [], 'a studio change leaves the crew');

  assert.equal((await boot.send('DELETE', `/api/crews/${crewB.id}`)).status, 200);
  state = await boot.state();
  assert.ok(state.agents.some((row) => row.id === one.id), 'deleting a crew keeps its agents');
  assert.ok(state.tasks.some((row) => row.id === task.id), 'deleting a crew keeps its tasks');
});

test('tasks: a studio move clears the old group, and staffing cannot cross studios', async (t) => {
  const boot = await bootStudio(t);
  const alpha = await boot.makeStudio('Alpha');
  const beta = await boot.makeStudio('Beta');
  const alphaDept = (await boot.send('POST', '/api/departments', {
    name: 'Alpha team', workspaceId: alpha.id,
  })).json.department;
  const agent = await boot.makeAgent({ name: 'Mover', scope: 'workspace', workspaceId: alpha.id });
  const task = (await boot.send('POST', '/api/tasks', {
    name: 'grouped', goal: 'Grouped work', agentId: agent.id, departmentId: alphaDept.id,
  })).json.task;

  const moved = await boot.send('PATCH', `/api/agents/${agent.id}`, { workspaceId: beta.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  const state = await boot.state();
  assert.equal(state.tasks.find((row) => row.id === task.id).departmentId, '', 'the old studio group is dropped');
  assert.equal(state.tasks.find((row) => row.id === task.id).agentId, agent.id, 'the agent stays on the task');

  const open = (await boot.send('POST', '/api/tasks', {
    name: 'open', goal: 'Open seat', departmentId: alphaDept.id,
  })).json.task;
  const wrong = await boot.send('POST', `/api/workspaces/${beta.id}/staff`, { taskId: open.id });
  assert.equal(wrong.status, 400, 'a task is staffed in its own studio only');
  assert.match(wrong.json.error, /another studio/i);
});

test('migration: an old department roster becomes one crew without moving work', async (t) => {
  const stamp = new Date().toISOString();
  const seed = {
    version: 2,
    settings: {},
    agents: [{
      id: 'agent_old', name: 'Old writer', provider: 'local', model: 'fake', scope: 'workspace',
      workspaceId: 'ws_old', instructions: '', memory: '', maxSteps: 2, createdAt: stamp,
    }],
    workspaces: [{
      id: 'ws_old', name: 'Old studio', hostPath: 'C:/tmp/autohydra-old', desc: '', skills: null,
      staffing: { auto: false, profile: '' }, createdAt: stamp,
    }],
    departments: [{
      id: 'dept_old', name: 'Old team', desc: '', workspaceId: 'ws_old',
      agentIds: ['agent_old'], createdAt: stamp,
    }],
    tasks: [{
      id: 'task_old', name: 'Old task', goal: 'Keep me', provider: 'local', model: 'fake',
      agentId: 'agent_old', enabled: false, everyMinutes: 0, maxSteps: 2,
      departmentId: 'dept_old', createdAt: stamp,
    }],
    runs: [], chats: [], workspaceChats: [], connections: [],
  };
  const boot = await bootStudio(t, { seed });
  const state = await boot.state();
  assert.equal(state.offices.length, 1, 'an existing store gets one office');
  assert.equal(state.offices[0].id, 'office_default');
  assert.equal(state.workspaces[0].officeId, 'office_default', 'every studio gets an office');
  assert.equal(state.workspaces[0].order, 0);
  assert.equal(state.crews.length, 1, 'the old roster becomes one crew');
  assert.equal(state.crews[0].departmentId, 'dept_old');
  assert.deepEqual(state.crews[0].agentIds, ['agent_old']);
  assert.equal(state.departments[0].agentIds, undefined, 'the legacy roster field is gone');
  assert.equal(state.tasks[0].departmentId, 'dept_old', 'the task keeps its department');
  assert.equal(state.tasks[0].agentId, 'agent_old', 'the task keeps its agent');
  assert.equal(state.agents[0].workspaceId, 'ws_old', 'the agent keeps its studio');
  const counts = (await boot.call('/api/offices')).json.offices[0];
  assert.equal(counts.studios, 1);
  assert.equal(counts.agents, 1);
});

/* ------------------------------- office maps ------------------------------ */

const MAP_ASSET = 'factory-kit/arrow-basic-rounded';
const MAP_TEST_LAYERS = ['ground', 'build', 'prop', 'character', 'overhead'];
const MAP_TEST_ASSETS = ['building-kit/floor', 'building-kit/wall', MAP_ASSET, 'mini-characters/character-robot', 'castle-kit/flag-banner-long'];
const MAP_CORE_LAYERS = ['ground', 'walls', 'props', 'character', 'overhead'];
const mapItems = () => MAP_TEST_LAYERS.map((layer, index) => ({
  id: (index + 1).toString(16).padStart(2, '0').repeat(4),
  asset: MAP_TEST_ASSETS[index],
  u: 4 + index,
  v: 6 + index,
  layer,
  flip: index % 2 === 0,
  rot: index % 4,
  scale: index === 0 ? 1 : 1.25,
}));

test('platform: an office map store holds one map and prunes only a deleted office', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-mapstore-'));
  const offices = new Set(['office_a', 'office_b', 'office_c']);
  const mapStore = createMapStore({
    dir,
    knownAsset: (id) => MAP_TEST_ASSETS.includes(id),
    officeExists: (id) => offices.has(id),
  });
  try {
    const empty = mapStore.read('office_a');
    assert.deepEqual(empty, { ok: true, map: emptyMap('office_a'), exists: false });

    mapStore.save('office_a', { backdrop: 'desert', items: mapItems() });
    assert.equal(mapStore.cacheInfo().count, 1, 'one map is cached');
    assert.equal(mapStore.cacheInfo().officeId, 'office_a');
    mapStore.save('office_b', { backdrop: 'void', items: [] });
    assert.equal(mapStore.cacheInfo().count, 1, 'saving another office still holds one map');
    assert.equal(mapStore.cacheInfo().officeId, 'office_b');
    assert.equal(mapStore.read('office_a').map.items.length, 5, 'the other office map reads back');
    assert.equal(mapStore.cacheInfo().count, 1);
    assert.equal(mapStore.cacheInfo().officeId, 'office_a');

    assert.throws(() => mapStore.save('office_a', { backdrop: 'space', items: mapItems().map((item) => ({ ...item, layer: 9 })) }), (error) => error.status === 400);
    assert.throws(() => mapStore.save('office_a', { backdrop: 'space', items: mapItems().map((item) => ({ ...item, u: 32 })) }), (error) => error.status === 400);
    assert.throws(() => mapStore.save('office_a', { backdrop: 'space', items: mapItems().map((item) => ({ ...item, scale: 0.1 })) }), (error) => error.status === 400);
    assert.throws(() => mapStore.save('office_a', { backdrop: 'space', items: mapItems().map((item) => ({ ...item, id: 'NOPE' })) }), (error) => error.status === 400);
    assert.throws(() => mapStore.save('office_a', { backdrop: 'space', items: mapItems().map((item) => ({ ...item, asset: 'nope/none' })) }), (error) => error.status === 400);
    assert.throws(() => mapStore.save('office_a', { backdrop: 7, items: [] }), (error) => error.status === 400);
    assert.throws(() => mapStore.save('office_a', { backdrop: 'space', items: Array.from({ length: MAP_MAX_ITEMS + 1 }, (_, index) => ({ ...mapItems()[1], id: index.toString(16).padStart(8, '0') })) }), (error) => error.status === 400);
    assert.deepEqual(mapStore.read('office_a').map.items.length, 5, 'a refused save leaves the map alone');

    // A map whose office is gone is pruned; a corrupt file is kept and is a 500.
    offices.delete('office_b');
    assert.deepEqual(mapStore.prune().removed, ['office_b']);
    assert.equal(fs.existsSync(mapStore.pathFor('office_b')), false);
    assert.equal(fs.existsSync(mapStore.pathFor('office_a')), true);

    // Reading a third office drops A from the single-entry cache.
    mapStore.read('office_c');
    assert.equal(mapStore.cacheInfo().count, 0);
    fs.writeFileSync(mapStore.pathFor('office_a'), '{ not json');
    assert.throws(() => mapStore.read('office_a'), (error) => error.status === 500 && /unreadable/.test(error.message));
    assert.throws(() => mapStore.read('office_a'), (error) => error.status === 500);
    assert.equal(fs.readFileSync(mapStore.pathFor('office_a'), 'utf8'), '{ not json', 'the bad bytes are not replaced');
    assert.equal(fs.readdirSync(dir).filter((name) => name.includes('.corrupt-')).length, 1, 'a second read makes no second copy');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('platform: one office map per office, validated, served with its assets', async (t) => {
  const boot = await bootStudio(t);
  const state = await boot.state();
  const officeA = state.offices[0].id;
  const made = await boot.send('POST', '/api/offices', { name: 'Map second', accent: 'moss' });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const officeB = made.json.office.id;

  const empty = await boot.call(`/api/offices/${officeA}/map`);
  assert.equal(empty.status, 200);
  assert.equal(empty.json.exists, false);
  assert.equal(empty.json.map.size, 32);
  assert.deepEqual(empty.json.map.items, []);

  const saved = await boot.send('PUT', `/api/offices/${officeA}/map`, { backdrop: 'desert', size: 32, items: mapItems() });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.map.items.length, 5);
  assert.equal(saved.json.map.items.every((item) => item.snap === true), true, 'newly saved items default to top snapping');
  assert.equal(saved.json.map.size, MAP_DEFAULT_SIZE);
  assert.deepEqual(saved.json.map.layers.slice(0, 5), MAP_CORE_LAYERS.map((name, index) => ({ id: name, name, role: name, locked: index === 0, flat: index === 0 })));
  assert.deepEqual(saved.json.map.items.map((item) => item.layer), MAP_CORE_LAYERS);
  const fileA = path.join(boot.dataDir, 'maps', `${officeA}.json`);
  const onDisk = JSON.parse(fs.readFileSync(fileA, 'utf8'));
  assert.equal(onDisk.backdrop, 'desert');
  assert.equal(onDisk.items.length, 5);

  const again = await boot.call(`/api/offices/${officeA}/map`);
  assert.equal(again.status, 200);
  assert.equal(again.json.exists, true);
  assert.equal(again.json.map.items.length, 5);

  const savedB = await boot.send('PUT', `/api/offices/${officeB}/map`, {
    backdrop: 'void',
    items: [{ ...mapItems()[1], id: 'bbbbbbbb' }],
  });
  assert.equal(savedB.status, 200, JSON.stringify(savedB.json));
  assert.equal((await boot.call(`/api/offices/${officeA}/map`)).json.map.items.length, 5, 'saving B leaves A alone');
  assert.equal((await boot.call(`/api/offices/${officeB}/map`)).json.map.items.length, 1);
  assert.equal(fs.existsSync(path.join(boot.dataDir, 'maps', `${officeB}.json`)), true);

  const bad = [
    ['asset', { backdrop: 'space', items: [{ ...mapItems()[0], asset: 'nope/none' }] }, 'asset'],
    ['layer', { backdrop: 'space', items: [{ ...mapItems()[0], layer: 9 }] }, 'layer'],
    ['unknown layer', { backdrop: 'space', items: [{ ...mapItems()[0], layer: 'nowhere' }] }, 'layer'],
    ['size', { backdrop: 'space', size: MAP_MIN_SIZE - 1, items: [] }, 'size'],
    ['u', { backdrop: 'space', items: [{ ...mapItems()[0], u: 32 }] }, 'u'],
    ['scale', { backdrop: 'space', items: [{ ...mapItems()[0], scale: 0.1 }] }, 'scale'],
    ['rot', { backdrop: 'space', items: [{ ...mapItems()[0], rot: 4 }] }, 'rot'],
    ['snap', { backdrop: 'space', items: [{ ...mapItems()[0], snap: 'yes' }] }, 'snap'],
    ['id', { backdrop: 'space', items: [{ ...mapItems()[0], id: 'bad' }] }, 'id'],
    ['backdrop', { backdrop: 9, items: [] }, 'backdrop'],
    ['ground scale', { backdrop: 'space', items: [{ ...mapItems()[0], layer: 0, scale: 2 }] }, 'ground'],
    ['same cell and layer', { backdrop: 'space', items: [{ ...mapItems()[0] }, { ...mapItems()[0], id: 'bbbbbbbb', scale: 1 }] }, 'cell'],
    ['too many', { backdrop: 'space', items: Array.from({ length: MAP_MAX_ITEMS + 1 }, (_, index) => ({ ...mapItems()[1], id: index.toString(16).padStart(8, '0') })) }, 'items'],
  ];
  for (const [label, payload, field] of bad) {
    const res = await boot.send('PUT', `/api/offices/${officeA}/map`, payload);
    assert.equal(res.status, 400, `${label}: ${JSON.stringify(res.json)}`);
    assert.match(res.json.error, new RegExp(field, 'i'), `${label} names its field`);
  }
  assert.equal((await boot.call(`/api/offices/${officeA}/map`)).json.map.items.length, 5, 'a refused map leaves the saved one');

  const freeLayers = await boot.send('PUT', `/api/offices/${officeA}/map`, {
    backdrop: 'space',
    items: [
      { ...mapItems()[1], id: 'bbbb0001', layer: 'ground', scale: 1 },
      { ...mapItems()[3], id: 'bbbb0002', layer: 'overhead' },
      { ...mapItems()[4], id: 'bbbb0003', layer: 'props' },
    ],
  });
  assert.equal(freeLayers.status, 200, JSON.stringify(freeLayers.json));
  assert.deepEqual(freeLayers.json.map.items.map((item) => item.layer), ['ground', 'overhead', 'props']);
  const floorOffGround = await boot.send('PUT', `/api/offices/${officeA}/map`, {
    backdrop: 'space', items: [{ ...mapItems()[0], id: 'bbbb0004', layer: 'props' }],
  });
  assert.equal(floorOffGround.status, 400);
  assert.match(floorOffGround.json.error, /floor.*ground/i);

  // A 64-cell map with two named layers goes through the route and comes back.
  const customLayers = [{ id: 'floor', name: 'Floor', flat: true }, { id: 'props', name: 'Props' }];
  const big = await boot.send('PUT', `/api/offices/${officeA}/map`, {
    backdrop: 'forest',
    size: 64,
    layers: customLayers,
    items: [
      { id: 'aaaa0001', asset: MAP_ASSET, u: 63, v: 63, layer: 'floor' },
      { id: 'aaaa0002', asset: MAP_ASSET, u: 62, v: 61, layer: 'props', scale: 2 },
    ],
  });
  assert.equal(big.status, 200, JSON.stringify(big.json));
  const bigBack = await boot.call(`/api/offices/${officeA}/map`);
  assert.equal(bigBack.json.map.size, 64);
  assert.equal(bigBack.json.map.layers.length, 6);
  assert.deepEqual(bigBack.json.map.layers.slice(5), [
    { id: 'floor', name: 'Floor', role: 'props', locked: false, flat: true },
  ]);
  assert.deepEqual(bigBack.json.map.items.map((item) => item.layer), ['floor', 'props']);

  // The map is a file: no office map payload appears in the dashboard state.
  const after = await boot.state();
  assert.equal(after.offices[0].map, undefined);
  assert.equal(JSON.stringify(after).includes('"backdrop"'), false);
  assert.equal(after.assets.map, '/office/atlas.json', 'assets.map is the atlas frame map, not an office map');

  const catalogue = await boot.call('/api/office/assets');
  assert.equal(catalogue.status, 200);
  assert.equal(catalogue.json.packs.length, 26);
  assert.equal(catalogue.json.pieces.length, 2848);
  assert.deepEqual(catalogue.json.layers, MAP_CORE_LAYERS);
  assert.equal(catalogue.json.cell.width, 64);
  assert.equal(catalogue.json.categories.length, 46, 'the palette gets granular categories, including separate world and interface tiles');
  assert.equal(catalogue.json.categories.reduce((total, category) => total + category.count, 0), 2848);
  const categoryIds = new Set(catalogue.json.categories.map((category) => category.id));
  assert.equal(catalogue.json.pieces.every((piece) => categoryIds.has(piece.category)), true, 'every piece has a listed category');
  assert.equal(categoryIds.has('misc'), false, 'there is no catch-all category');

  // Legacy 3D packs remain in the catalogue for map-data compatibility. The
  // builder palette exposes the new native top-down sprite packs separately.
  const models = catalogue.json.pieces.filter((piece) => piece.topDown !== true);
  const sprites = catalogue.json.pieces.filter((piece) => piece.topDown === true);
  assert.equal(models.length, 1684);
  const characterPacks = { 'blocky-characters': 18, 'kaykit-adventurers': 5, 'animated-protagonists': 15 };
  for (const [pack, count] of Object.entries(characterPacks)) {
    const people = models.filter((piece) => piece.pack === pack);
    assert.equal(people.length, count, `${pack} exposes every character`);
    assert.equal(people.every((piece) => piece.category === 'people' && piece.layer === 3 && piece.clips?.idle && piece.clips?.walk), true, `${pack} characters name their idle and walk clips`);
  }
  assert.equal(models.filter((piece) => piece.pack === 'mini-characters' && piece.clips).length, 20, 'every Mini Character names its clips');
  assert.equal(sprites.length, 1164);
  const expectedSpriteCounts = {
    'tiny-factory': 132, 'tiny-city': 132, 'tiny-dungeon': 132,
    'tiny-farm': 132, 'tiny-town': 132, 'desert-shooter': 504,
  };
  for (const [pack, count] of Object.entries(expectedSpriteCounts)) {
    assert.equal(sprites.filter((piece) => piece.pack === pack).length, count, `${pack} exposes its complete visual tile set`);
    const packSprites = sprites.filter((piece) => piece.pack === pack);
    assert.equal(packSprites.every((piece) => typeof piece.label === 'string' && piece.label.trim() && !/^tile\s*\d+$/i.test(piece.label)), true, `${pack} uses descriptive labels instead of numbered tile names`);
    assert.equal(new Set(packSprites.map((piece) => piece.label)).size, count, `${pack} labels distinguish every sprite variant`);
  }
  assert.equal(models.every((piece) => typeof piece.model === 'string' && piece.model.endsWith('.glb')), true, 'every legacy piece names its GLB model');
  assert.equal(models.every((piece) => Number.isFinite(piece.cellUnits) && piece.cellUnits > 0), true, 'every legacy piece names its cell units');
  assert.equal(catalogue.json.packs.filter((pack) => !pack.topDown && !(pack.id in characterPacks)).every((pack) => Array.isArray(pack.textures) && pack.textures.length === 1 && pack.textures[0].endsWith('Textures/colormap.png')), true, 'every 3D pack names its texture');
  assert.deepEqual(catalogue.json.topDownCell, { width: 16, height: 16 });
  assert.equal(catalogue.json.packs.filter((pack) => pack.topDown).length, 6);
  assert.equal(catalogue.json.pieces.find((piece) => piece.id === 'tiny-factory/tile-0000').sprite, true);
  assert.equal(catalogue.json.pieces.find((piece) => piece.id === 'desert-shooter/players-tile-0000').layer, 3);
  const desertInterface = sprites.filter((piece) => piece.pack === 'desert-shooter' && piece.src.includes('/Interface/'));
  const desertWorld = sprites.filter((piece) => piece.pack === 'desert-shooter' && !piece.src.includes('/Interface/'));
  assert.equal(desertInterface.length, 198, 'Desert Shooter interface tiles are counted separately');
  assert.equal(desertInterface.every((piece) => piece.category === 'interface-tiles'), true);
  assert.equal(desertWorld.length, 306);
  assert.equal(desertWorld.every((piece) => piece.category === 'world-tiles'), true);
  assert.deepEqual(
    catalogue.json.categories.filter((category) => ['world-tiles', 'interface-tiles'].includes(category.id)).map(({ id, label, group, count }) => ({ id, label, group, count })),
    [
      { id: 'world-tiles', label: 'World tiles', group: 'world', count: 966 },
      { id: 'interface-tiles', label: 'Interface tiles', group: 'interface', count: 198 },
    ],
    'the builder palette separates world art from UI art',
  );
  assert.equal(catalogue.json.pieces.find((piece) => piece.id === 'building-kit/wall').cellUnits, 2, 'Building Kit builds a cell from 2 units');
  assert.equal(catalogue.json.pieces.find((piece) => piece.id === 'modular-space-kit/corridor').cellUnits, 2, 'the current legacy metadata uses 2 model units per modular corridor cell');
  assert.equal(catalogue.json.pieces.find((piece) => piece.id === 'modular-space-kit/template-floor').category, 'floors', 'modular floor panels are recognized as floors');
  assert.equal(catalogue.json.pieces.find((piece) => piece.id === 'modular-space-kit/template-wall').category, 'walls', 'modular wall panels are recognized as walls');
  assert.deepEqual(catalogue.json.pieces.find((piece) => piece.id === 'modular-space-kit/corridor-wide').modelOffset, [0.5, 0.5], 'even-footprint corridors align their bounds to the grid');
  assert.deepEqual(catalogue.json.pieces.find((piece) => piece.id === 'modular-space-kit/template-wall').modelOffset, [0, 0.5], 'edge-mounted wall details align to the cell boundary');
  assert.equal(catalogue.json.pieces.find((piece) => piece.id === 'brick-kit/bevel-hq-brick-1x1').cellUnits, 0.08, 'Brick Kit nominal footprint is scaled from its 0.08-unit GLB width');
  assert.equal(catalogue.json.pieces.find((piece) => piece.id === 'survival-kit/floor-old').cellUnits, 0.5, 'Survival Kit builds a cell from half a unit');

  const wall = catalogue.json.pieces.find((piece) => piece.id === 'building-kit/wall');
  const glb = await fetch(`${boot.base}/office/${wall.model}`);
  assert.equal(glb.status, 200, 'a manifest GLB is served');
  assert.equal(glb.headers.get('content-type'), 'model/gltf-binary');
  assert.equal((await glb.arrayBuffer()).byteLength > 12, true, 'the GLB has bytes');
  const texture = await fetch(`${boot.base}/office/${catalogue.json.packs.find((pack) => pack.id === 'building-kit').textures[0]}`);
  assert.equal(texture.status, 200, 'the pack texture is served');
  assert.equal(texture.headers.get('content-type'), 'image/png');
  const vendor = await fetch(`${boot.base}/office/vendor/map3d.js`);
  assert.equal(vendor.status, 200, 'the 3D viewer is served');
  assert.equal(vendor.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const skeleton = await fetch(`${boot.base}/office/vendor/utils/SkeletonUtils.js`);
  assert.equal(skeleton.status, 200, 'the skinned-model clone helper is served');
  assert.equal(skeleton.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const viewer = await (await fetch(`${boot.base}/office/vendor/map3d.js`)).text();
  assert.match(viewer, /SkeletonUtils\.js/, 'the viewer imports the skeleton helper');
  assert.match(viewer, /cloneSkeleton\(model\.root\)/, 'placed models are cloned with their own skeleton');
  assert.match(viewer, /const y = -model\.box\.min\.y \* scale/, 'every model bottom rests on the grid plane');
  assert.doesNotMatch(viewer, /model\.box\.max\.y \* scale/, 'floors are not top-aligned to the grid');
  assert.doesNotMatch(viewer, /model\.root\.clone\(true\)/, 'a raw clone would share the source bones');
  const builderUi = await (await fetch(`${boot.base}/`)).text();
  assert.match(builderUi, /const MB_CELL = 64;/, 'the builder cell is one isometric tile');
  assert.match(builderUi, /const MB_TILE_A = \{ x: 40\.57437, y: 11\.71281 \}/, 'the canvas grid is isometric');
  assert.match(builderUi, /src="\/office\/vendor\/map3d\.js"/, 'the map UI loads the isometric GLB renderer');
  assert.match(builderUi, /piece\.topDown !== true/, 'the canvas refuses to draw legacy isometric pieces');
  assert.equal((await boot.call('/office/vendor/nope.js')).status, 404);
  assert.equal((await boot.call('/office/packs/building-kit/Models/GLB%20format/nope.glb')).status, 404);

  const png = await fetch(`${boot.base}/office/packs/factory-kit/Previews-hd/arrow-basic-rounded.png`);
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal(png.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  const banner = await fetch(`${boot.base}/office/packs/factory-kit/Preview.png`);
  assert.equal(banner.status, 200, 'the pack banner is listed too');
  assert.equal((await boot.call('/office/packs/factory-kit/Previews/nope.png')).status, 404);
  const sprite = await fetch(`${boot.base}/office/packs/tiny-factory/Sprites/tile_0000.png`);
  assert.equal(sprite.status, 200, 'a Tiny Factory sprite is served from the whitelist');
  assert.equal(sprite.headers.get('content-type'), 'image/png');
  const desertSprite = await fetch(`${boot.base}/office/packs/desert-shooter/Sprites/Players/tile_0000.png`);
  assert.equal(desertSprite.status, 200, 'a Desert Shooter character sprite is served from the whitelist');
  assert.equal(desertSprite.headers.get('content-type'), 'image/png');
  assert.equal((await boot.call('/office/packs/%2e%2e/%2e%2e/server.mjs')).status, 404);
  assert.equal((await boot.call('/office/packs/factory-kit/License.txt')).status, 404);

  // Deleting the map clears the file; deleting the office takes its map with it.
  assert.equal((await boot.call(`/api/offices/${officeB}/map`, { method: 'DELETE' })).status, 200);
  assert.equal((await boot.call(`/api/offices/${officeB}/map`)).json.exists, false);
  assert.equal(fs.existsSync(path.join(boot.dataDir, 'maps', `${officeB}.json`)), false);
  assert.equal((await boot.send('PUT', `/api/offices/${officeB}/map`, { backdrop: 'snow', items: [] })).status, 200);
  assert.equal((await boot.call(`/api/offices/${officeB}`, { method: 'DELETE' })).status, 200);
  assert.equal(fs.existsSync(path.join(boot.dataDir, 'maps', `${officeB}.json`)), false, 'the office takes its map');
  assert.equal((await boot.call(`/api/offices/${officeB}/map`)).status, 404);
});

test('platform: office map size is bounded and belongs to each map', () => {
  const knownAsset = (id) => [...MAP_TEST_ASSETS, MAP_ASSET].includes(id);
  const item = (patch = {}) => ({ id: 'abcdef01', asset: MAP_ASSET, u: 0, v: 0, layer: 'ground', ...patch });
  assert.equal(MAP_SIZE, MAP_DEFAULT_SIZE);
  assert.equal(MAP_DEFAULT_SIZE, 32);
  assert.equal(emptyMap('office_a').size, 32);
  assert.equal(emptyMap('office_a', 64).size, 64);
  assert.equal(normalizeMap({ backdrop: 'space', items: [] }, 'office_a', knownAsset).size, 32, 'no size means 32');

  for (const size of [MAP_MIN_SIZE, 64, MAP_MAX_SIZE]) {
    const map = normalizeMap({ backdrop: 'space', size, items: [item({ u: size - 1, v: size - 1 })] }, 'office_a', knownAsset);
    assert.equal(map.size, size);
    assert.equal(map.version, MAP_VERSION);
    assert.equal(map.items[0].u, size - 1, 'a cell on the far edge is inside');
  }
  for (const size of [MAP_MIN_SIZE - 1, MAP_MAX_SIZE + 1, 0, -8, 8.5, '32', null]) {
    assert.throws(
      () => normalizeMap({ backdrop: 'space', size, items: [] }, 'office_a', knownAsset),
      (error) => error.status === 400 && /size/.test(error.message),
      `size ${String(size)} must be refused`,
    );
  }
  assert.throws(() => normalizeMap({ backdrop: 'space', size: 8, items: [item({ u: 8 })] }, 'office_a', knownAsset), /u/, 'u outside an 8-cell map');
  assert.throws(() => normalizeMap({ backdrop: 'space', size: 8, items: [item({ v: 8 })] }, 'office_a', knownAsset), /v/, 'v outside an 8-cell map');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-mapsize-'));
  const mapStore = createMapStore({ dir, knownAsset, officeExists: () => true });
  try {
    mapStore.save('office_a', { backdrop: 'desert', size: 64, items: [item({ u: 63, v: 63 })] });
    assert.equal(mapStore.read('office_a').map.size, 64);
    assert.equal(mapStore.read('office_a').map.items[0].u, 63);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('platform: shape-autotile tags round-trip and remain optional for older maps', () => {
  const knownAsset = (id) => [...MAP_TEST_ASSETS, MAP_ASSET].includes(id);
  const item = (patch = {}) => ({ id: 'abcdef01', asset: MAP_ASSET, u: 1, v: 1, layer: 'walls', ...patch });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-shape-map-'));
  const mapStore = createMapStore({ dir, knownAsset, officeExists: () => true });
  try {
    const legacy = mapStore.save('office_a', { backdrop: 'space', items: [item()] });
    assert.equal(Object.hasOwn(legacy.map.items[0], 'autotileSetId'), false, 'old map items stay untagged');
    const saved = mapStore.save('office_a', { backdrop: 'space', items: [item({ autotileSetId: 'wall-set_1' })] });
    assert.equal(saved.map.items[0].autotileSetId, 'wall-set_1');
    assert.equal(mapStore.read('office_a').map.items[0].autotileSetId, 'wall-set_1', 'shape identity survives disk round-trip');
    assert.throws(() => normalizeMap({ backdrop: 'space', items: [item({ autotileSetId: '' })] }, 'office_a', knownAsset), /autotileSetId/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('platform: saved autotile patterns and per-cell alt chances remain compatible', () => {
  const source = 'tiny-factory/tile-0000';
  const altOne = 'tiny-factory/tile-0001';
  const altTwo = 'tiny-factory/tile-0002';
  const legacy = { id: 'legacy', name: 'Walls', center: source, neighbors: { 2: 'tiny-factory/tile-0003' } };
  const shaped = { id: 'shaped', name: 'Panels', center: source, neighbors: {}, alts: [{ asset: altOne, chance: 35 }], shapeVariants: { 0: 'tiny-factory/tile-0004' } };
  const read = uiFunction('mbReadAutotiles', {
    localStorage: { getItem: (key) => key === 'autohydra.mb.autotiles' ? JSON.stringify([legacy, shaped]) : null },
  });
  assert.deepEqual(read(), [legacy, shaped], 'legacy neighbor patterns and shape/alt fields load without conversion');

  const supported = new Set([altOne, altTwo]);
  let roll = 0;
  const choose = uiFunction('mbChooseAutotileAsset', {
    mbAutotilePiece: (id) => supported.has(id),
    Math: { random: () => roll },
  });
  const set = { center: source, alts: [
    { asset: altOne, chance: 35 },
    { asset: altTwo, chance: 15 },
  ] };
  roll = 0.349;
  assert.equal(choose(set), altOne, 'the first alt owns its configured 35% range');
  roll = 0.35;
  assert.equal(choose(set), altTwo, 'the second alt starts at the first alt boundary');
  roll = 0.5;
  assert.equal(choose(set), source, 'the remaining 50% stays the source tile');
  assert.equal(choose({ center: source, alts: [] }), source, 'sets without alts stay unchanged');
  assert.equal(choose({ ...set, alts: [{ asset: altOne, chance: 110 }] }), source, 'invalid totals safely fall back to the source');
});

test('platform: one isometric corner model autotiles all four corners', () => {
  const popcount4 = uiFunction('popcount4', {});
  const pick = uiFunction('mbIsoShapeVariant', {
    popcount4,
    mbIsometricPiece: () => true,
    // Authored facing west + south, whichever corner slot it was assigned to.
    mbIsoNativeMask: (asset, slot) => (asset === 'corner' ? 12 : slot),
  });
  const set = { shapeVariants: { 6: 'corner', 10: 'wall' } };
  const at = (mask) => ({ ...pick(set, mask) });
  assert.deepEqual(at(12), { asset: 'corner', rot: 0 }, 'west + south');
  assert.deepEqual(at(6), { asset: 'corner', rot: 1 }, 'east + south');
  assert.deepEqual(at(3), { asset: 'corner', rot: 2 }, 'north + east');
  assert.deepEqual(at(9), { asset: 'corner', rot: 3 }, 'north + west');
  assert.deepEqual(at(10), { asset: 'wall', rot: 0 }, 'east + west');
  assert.deepEqual(at(5), { asset: 'wall', rot: 1 }, 'north + south');
  assert.equal(pick(set, 15), null, 'an interior cell keeps its own piece');
});

test('platform: a rotation chosen for an autotile slot overrides the inferred facing', () => {
  const popcount4 = uiFunction('popcount4', {});
  // Bounds say the corner faces west + south; a model that fills its cell says nothing.
  const native = (asset, slot) => (asset === 'corner' ? 12 : slot);
  const pick = uiFunction('mbIsoShapeVariant', { popcount4, mbIsometricPiece: () => true, mbIsoNativeMask: native });
  const shapeVariants = { 6: 'corner', 10: 'wall' };
  const at = (rotations, mask) => ({ ...pick({ shapeVariants, rotations }, mask) });
  const corners = [6, 3, 9, 12];
  for (let chosen = 0; chosen < 4; chosen += 1) {
    assert.deepEqual(corners.map((mask) => at({ 'shape:6': chosen }, mask).rot),
      [0, 1, 2, 3].map((step) => (chosen + step) % 4), `corner corrected to ${chosen}: the other corners follow`);
  }
  assert.deepEqual(at({ 'shape:10': 2 }, 10), { asset: 'wall', rot: 2 }, 'a straight wall keeps a half turn the bounds cannot see');
  assert.deepEqual(at({ 'shape:10': 2 }, 5), { asset: 'wall', rot: 3 }, 'and its perpendicular derives from it');
  for (let mask = 0; mask < 16; mask += 1) {
    assert.deepEqual(pick({ shapeVariants, rotations: {} }, mask), pick({ shapeVariants }, mask), 'no rotations: unchanged');
  }

  const turnOf = uiFunction('mbAutotileTurn');
  assert.equal(turnOf({ center: 'a' }, 'center'), 0, 'older sets have no rotation');
  let asset = 'src';
  const set = { id: 's', center: 'src', neighbors: { 2: 'edge', 16: 'edge' }, alts: [{ id: 'x', asset: 'alt', chance: 10 }], rotations: { center: 1, 2: 3, 'alt:x': 2 } };
  let next = 0;
  const synced = [];
  const roomTurn = uiFunction('mbRoomTurn', { mbIsometricPiece: () => true, mbIsoNativeMask: (piece, slot) => slot });
  assert.equal(roomTurn(set, 2), 3, 'a wall slot takes the rotation chosen for it');
  assert.equal(roomTurn(set, 16), 0, 'and otherwise the one inferred from the model');
  assert.equal(roomTurn({ ...set, rotations: { 16: 0 } }, 16), 0, 'a chosen 0 is kept');
  const mb = { doc: { size: 8, items: [], layers: [] }, held: { id: 'src' }, heldRot: 0, layer: 'walls', autoTilePaint: true, autoSet: 's', autotileSets: [set] };
  const place = uiFunction('mbPlaceAt', {
    mb, mbAutotileTurn: turnOf, mbIsRoomSet: () => true,
    mbSyncRoomAutotile: (target, layer) => synced.push([target.id, layer]),
    mbPieceRole: () => 'walls', mbRoleLayer: () => ({ id: 'walls' }), mbStackTarget: (u, v, layer) => ({ layer }),
    mbAutotilePiece: () => true, mbChooseAutotileAsset: () => asset, mbItemAt: () => null, mbIsometricPiece: () => true,
    mbNewId: () => `i${next += 1}`, mbSettleCell: () => {}, mbPiece: () => ({}), mbTouch: () => {},
    mbConfirmStationRemoval: () => true,
  });
  place(3, 3, { skipUndo: true, deferRender: true });
  assert.deepEqual(mb.doc.items.map((item) => [item.asset, item.rot, item.autotileSetId]), [['src', 1, 's']], 'the floor takes the center rotation and remembers its set');
  assert.deepEqual(synced, [['s', 'walls']], 'the walls are rebuilt from the floor');
  asset = 'alt'; mb.doc.items = [];
  place(3, 3, { skipUndo: true, deferRender: true, stampNeighbors: false });
  assert.deepEqual(mb.doc.items.map((item) => [item.asset, item.rot]), [['alt', 2]], 'an alt takes its own rotation');
});

test('platform: room autotiles pick each wall from the whole painted floor', () => {
  const slot = uiFunction('mbRoomSlot', {});
  // An L-shaped floor: a 6x3 bar with a 3x4 leg below its left half.
  const floor = new Set();
  for (let u = 1; u <= 6; u++) for (let v = 1; v <= 3; v++) floor.add(`${u}:${v}`);
  for (let u = 1; u <= 3; u++) for (let v = 4; v <= 7; v++) floor.add(`${u}:${v}`);
  const at = (u, v) => slot((du, dv) => floor.has(`${u + du}:${v + dv}`));
  assert.deepEqual([at(0, 0), at(7, 0), at(0, 8), at(4, 8), at(7, 4)], [1, 4, 32, 128, 128], 'outside corners');
  for (let u = 1; u <= 6; u++) assert.equal(at(u, 0), 2, `north wall at ${u}`);
  for (let v = 1; v <= 7; v++) assert.equal(at(0, v), 8, `west wall at ${v}`);
  for (let v = 1; v <= 3; v++) assert.equal(at(7, v), 16, `east wall at ${v}`);
  for (let u = 1; u <= 3; u++) assert.equal(at(u, 8), 64, `south wall at ${u}`);
  assert.equal(at(4, 4), 1, 'the inside corner of the L');
  assert.equal(at(20, 20), 0, 'no wall away from the floor');
});

test('platform: office map layers are nameable, ordered and migrate from numbers', () => {
  const knownAsset = (id) => [...MAP_TEST_ASSETS, MAP_ASSET].includes(id);
  const layerForAsset = (id) => id === 'building-kit/floor' ? 'ground' : null;
  const oldShape = { version: 1, officeId: 'office_a', backdrop: 'space', size: 32, items: mapItems() };
  const migrated = normalizeMap(oldShape, 'office_a', knownAsset);
  assert.equal(migrated.version, MAP_VERSION);
  assert.deepEqual(migrated.layers.slice(0, 5), MAP_CORE_LAYERS.map((name, index) => ({ id: name, name, role: name, locked: index === 0, flat: index === 0 })));
  assert.deepEqual(migrated.items.map((item) => item.layer), MAP_CORE_LAYERS, 'legacy layer aliases normalize to core ids');
  assert.equal(migrated.items.every((item) => item.snap === true), true, 'legacy items enable top snapping by default');
  const optOut = normalizeMap({ backdrop: 'space', items: [{ id: 'eeee0001', asset: MAP_ASSET, u: 0, v: 0, layer: 'props', snap: false }] }, 'office_a', knownAsset);
  assert.equal(optOut.items[0].snap, false, 'the item can opt out and sit at grid height');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-maplayers-'));
  const mapStore = createMapStore({ dir, knownAsset, officeExists: () => true });
  try {
    // An old file on disk reads through the same migration.
    fs.writeFileSync(mapStore.pathFor('office_a'), JSON.stringify(oldShape));
    const oldRead = mapStore.read('office_a').map;
    assert.equal(oldRead.version, MAP_VERSION);
    assert.deepEqual(oldRead.items.map((item) => item.layer), MAP_CORE_LAYERS);

    const layers = [
      { id: 'floor', name: 'Floor', flat: true },
      { id: 'furniture', name: 'Furniture' },
      { id: 'lights', name: 'Lights' },
    ];
    const custom = {
      backdrop: 'desert',
      size: 48,
      layers,
      items: [
        { id: '00000001', asset: MAP_ASSET, u: 0, v: 0, layer: 'floor' },
        { id: '00000002', asset: MAP_ASSET, u: 1, v: 1, layer: 'furniture', scale: 2 },
        { id: '00000003', asset: MAP_ASSET, u: 2, v: 2, layer: 'lights', scale: 1.5 },
      ],
    };
    const saved = mapStore.save('office_a', custom);
    assert.equal(saved.map.size, 48);
    assert.deepEqual(saved.map.layers.slice(5), layers.map((layer) => ({ ...layer, role: 'props', locked: false, flat: layer.flat === true })));
    assert.deepEqual(saved.map.items.map((item) => item.layer), ['floor', 'furniture', 'lights']);
    const back = mapStore.read('office_a').map;
    assert.deepEqual(back.layers, saved.map.layers, 'the layer list reads back');
    assert.equal(back.items[1].scale, 2, 'a non-flat layer allows scale 2');
    const onDisk = JSON.parse(fs.readFileSync(mapStore.pathFor('office_a'), 'utf8'));
    assert.deepEqual(onDisk.layers, saved.map.layers, 'the layer list is in the file');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const body = (layers, items = []) => ({ backdrop: 'space', layers, items });
  const two = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  assert.throws(() => normalizeMap(body(two, [{ id: '00000001', asset: MAP_ASSET, u: 0, v: 0, layer: 'missing' }]), 'office_a', knownAsset), /layer/, 'unknown layer id');
  assert.throws(() => normalizeMap(body([{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }]), 'office_a', knownAsset), /unique/, 'duplicate id');
  assert.throws(() => normalizeMap(body([{ id: 'a', name: 'Same' }, { id: 'b', name: 'same' }]), 'office_a', knownAsset), /unique/, 'duplicate name');
  assert.throws(() => normalizeMap(body([]), 'office_a', knownAsset), /layers/, 'no layers');
  assert.throws(() => normalizeMap(body(Array.from({ length: 9 }, (_, index) => ({ id: `l${index}`, name: `L${index}` }))), 'office_a', knownAsset), /layers/, 'nine layers');
  assert.throws(() => normalizeMap(body([{ id: 'floor', name: 'Floor', flat: true }], [{ id: '00000001', asset: MAP_ASSET, u: 0, v: 0, layer: 'floor', scale: 2 }]), 'office_a', knownAsset), /flat/, 'flat layer scale');
  assert.throws(() => normalizeMap(body([{ id: 'Bad Id', name: 'Bad' }]), 'office_a', knownAsset), /id/, 'bad layer id');

  const freelyLayered = normalizeMap({ backdrop: 'space', items: [
    { id: '00000021', asset: 'mini-characters/character-robot', u: 0, v: 0, layer: 'overhead' },
    { id: '00000022', asset: 'building-kit/wall', u: 1, v: 0, layer: 'ground' },
    { id: '00000023', asset: 'castle-kit/flag-banner-long', u: 2, v: 0, layer: 'props' },
  ] }, 'office_a', knownAsset, { layerForAsset });
  assert.deepEqual(freelyLayered.items.map((item) => item.layer), ['overhead', 'ground', 'props'], 'non-floor pieces may use any layer');
  assert.throws(() => normalizeMap({ backdrop: 'space', items: [
    { id: '00000024', asset: 'building-kit/floor', u: 0, v: 0, layer: 'props' },
  ] }, 'office_a', knownAsset, { layerForAsset }), /Floor asset.*ground layer/, 'floors stay on ground');

  const twice = [
    { id: '00000011', asset: MAP_ASSET, u: 3, v: 3, layer: 'floor' },
    { id: '00000012', asset: MAP_ASSET, u: 3, v: 3, layer: 'floor' },
  ];
  const stacked = body([{ id: 'floor', name: 'Floor', flat: true }], twice);
  assert.throws(() => normalizeMap(stacked, 'office_a', knownAsset), /cell/, 'a save refuses two pieces on one cell and layer');
  const deduped = normalizeMap(stacked, 'office_a', knownAsset, { dedupe: true });
  assert.equal(deduped.items.length, 1, 'a read of an old file keeps one piece');
  assert.equal(deduped.items[0].id, '00000012', 'the top-most piece wins');
});

test('platform: a corrupt office map is copied aside and answers 500', async (t) => {
  const boot = await bootStudio(t);
  const office = (await boot.state()).offices[0].id;
  await boot.send('PUT', `/api/offices/${office}/map`, { backdrop: 'space', items: mapItems() });
  await boot.call(`/api/offices/${office}/map`);
  const other = (await boot.send('POST', '/api/offices', { name: 'Map other' })).json.office.id;
  // Opening another office drops the cache entry before the disk read.
  await boot.call(`/api/offices/${other}/map`);

  const file = path.join(boot.dataDir, 'maps', `${office}.json`);
  fs.writeFileSync(file, '{ not json');
  const res = await boot.call(`/api/offices/${office}/map`);
  assert.equal(res.status, 500, JSON.stringify(res.json));
  assert.match(res.json.error, /unreadable/i);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json', 'the bad file is never silently replaced');
  assert.equal(fs.readdirSync(path.join(boot.dataDir, 'maps')).filter((name) => name.includes('.corrupt-')).length, 1);
});

test('platform: boot prunes maps only with a clean store', async (t) => {
  const dirs = [];
  const boots = [];
  t.after(async () => {
    for (const row of boots) {
      row.child.kill();
      await new Promise((resolve) => row.vmServer.close(resolve));
    }
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  });

  const boot = async (dataDir) => {
    const vmServer = await listen(async (req, res) => {
      if (new URL(req.url, 'http://127.0.0.1').pathname === '/health') {
        res.end(JSON.stringify({ ok: true, container_running: true }));
        return;
      }
      await body(req);
      res.end('{}');
    });
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
      env: {
        ...process.env,
        PLATFORM_PORT: String(port),
        PLATFORM_DATA: dataDir,
        PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'ws'),
        VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
        PLATFORM_DISABLE_SCHEDULER: '1',
        PLATFORM_DISABLE_TELEGRAM: '1',
        PLATFORM_AUTOSTART_DOCKER: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', () => {});
    boots.push({ child, vmServer });
    await waitFor(async () => (await fetchJson(`http://127.0.0.1:${port}/api/state`)).status === 200, 15000, 'platform boot');
  };

  const clean = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-mapboot-clean-'));
  const recovered = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-mapboot-recovered-'));
  dirs.push(clean, recovered);
  const orphan = JSON.stringify({ version: 1, officeId: 'office_gone', backdrop: 'void', size: 32, items: [] });
  for (const dir of [clean, recovered]) {
    fs.mkdirSync(path.join(dir, 'maps'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'maps', 'office_gone.json'), orphan);
    fs.writeFileSync(path.join(dir, 'maps', 'office_default.json'), orphan.replace('office_gone', 'office_default'));
  }
  // A store that cannot be read puts boot in recovery; a map file is not proof
  // of anything then, so the sweep must leave every map alone.
  fs.writeFileSync(path.join(recovered, 'platform.json'), '{ not json');

  await boot(clean);
  assert.equal(fs.existsSync(path.join(clean, 'maps', 'office_gone.json')), false, 'a clean boot prunes a gone office');
  assert.equal(fs.existsSync(path.join(clean, 'maps', 'office_default.json')), true, 'a live office keeps its map');

  await boot(recovered);
  assert.equal(fs.existsSync(path.join(recovered, 'maps', 'office_gone.json')), true, 'a recovered store never prunes maps');
  assert.equal(fs.readdirSync(recovered).some((name) => name.startsWith('platform.json.corrupt-')), true, 'the unreadable store was kept');
});

test('platform export: GET /api/platform/export downloads the whole tree, with no secret-looking field anywhere', async (t) => {
  const boot = await bootStudio(t);
  const office = (await boot.send('POST', '/api/offices', { name: 'North', desc: 'Night work', accent: 'violet' })).json.office;
  const studio = await boot.makeStudio('Alpha', { officeId: office.id, desc: 'Makes things' });
  const agent = await boot.makeAgent({
    name: 'Writer', scope: 'workspace', workspaceId: studio.id, instructions: 'Write well', memory: 'Remembers the beat',
  });
  const department = (await boot.send('POST', '/api/departments', {
    name: 'Research', workspaceId: studio.id, desc: 'Reads the market',
  })).json.department;
  const crew = (await boot.send('POST', '/api/crews', {
    name: 'Research crew', departmentId: department.id, agentIds: [agent.id],
  })).json.crew;
  const task = (await boot.send('POST', '/api/tasks', {
    name: 'read the market', goal: 'Read the market', agentId: agent.id, departmentId: department.id,
  })).json.task;

  const res = await fetch(`${boot.base}/api/platform/export`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.match(
    res.headers.get('content-disposition') || '',
    /^attachment; filename="autohydra-platform-backup-\d{4}-\d{2}-\d{2}\.json"$/,
  );
  const payload = JSON.parse(await res.text());

  assert.equal(payload.format, 'autohydra-platform-backup');
  assert.equal(payload.version, 1);
  assert.ok(payload.exportedAt, 'carries a timestamp');

  assert.ok(payload.offices.some((row) => row.id === office.id && row.name === 'North'), 'the office is in the tree');
  const exportedStudio = payload.studios.find((row) => row.id === studio.id);
  assert.ok(exportedStudio, 'the studio is in the tree');
  assert.equal(exportedStudio.hostPath, studio.hostPath, 'hostPath travels: this is a personal backup, not a library listing for a stranger');
  assert.equal(exportedStudio.officeId, office.id);
  assert.ok(payload.departments.some((row) => row.id === department.id && row.name === 'Research'), 'the department is in the tree');
  const exportedCrew = payload.crews.find((row) => row.id === crew.id);
  assert.ok(exportedCrew && exportedCrew.agentIds.includes(agent.id), 'the crew and its roster are in the tree');
  assert.ok(
    payload.agents.some((row) => row.name === 'Writer' && row.instructions === 'Write well' && row.memory === 'Remembers the beat'),
    'the agent travels through agentBackup()\'s own no-secrets shape',
  );
  assert.ok(payload.tasks.some((row) => row.id === task.id && row.goal === 'Read the market'), 'the task is in the tree');

  // Genuinely paranoid: no secret-looking key anywhere in the whole document,
  // not just the specific fields already known to be safe. `contextTokens` is
  // the one legitimate field this matches on substring alone (a context-window
  // size, not a credential) — agentBackup() itself carries it for the same
  // reason, so it is the one name allowed through.
  const SECRET_KEY = /key|secret|token|password|credential/i;
  const SAFE_KEYS = new Set(['contextTokens']);
  const walk = (value, label) => {
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${label}[${i}]`));
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        assert.ok(SAFE_KEYS.has(k) || !SECRET_KEY.test(k), `${label}.${k} looks like a secret field`);
        walk(v, `${label}.${k}`);
      }
    }
  };
  walk(payload, '$');
});

test('offices: exporting an office into a prefab, then applying it, recreates the structure with exact agent/task copies', async (t) => {
  const boot = await bootStudio(t);

  const officeMade = await boot.send('POST', '/api/offices', { name: 'Export Office', accent: 'moss' });
  assert.equal(officeMade.status, 201, JSON.stringify(officeMade.json));
  const office = officeMade.json.office;

  const studio = await boot.makeStudio('Studio A', { officeId: office.id });
  const department = (await boot.send('POST', '/api/departments', { name: 'Dept A', workspaceId: studio.id })).json.department;
  const agent = await boot.makeAgent({
    name: 'Agent A',
    scope: 'workspace',
    workspaceId: studio.id,
    instructions: 'Review every PR for regressions.',
    memory: 'Remembers nothing yet.',
    effort: 'high',
    contextTokens: 65536,
    maxSteps: 20,
    style: 'terse',
    category: 'QA',
  });
  const crewMade = await boot.send('POST', '/api/crews', { name: 'Crew A', departmentId: department.id, agentIds: [agent.id] });
  assert.equal(crewMade.status, 201, JSON.stringify(crewMade.json));

  const taskMade = await boot.send('POST', '/api/tasks', {
    name: 'Sweep',
    goal: 'Sweep the repo for regressions.',
    agentId: agent.id,
    departmentId: department.id,
    effort: 'high',
    maxSteps: 15,
    everyMinutes: 90,
    enabled: true,
  });
  assert.equal(taskMade.status, 201, JSON.stringify(taskMade.json));

  // Exporting a missing office is a clean 404.
  const missing = await boot.send('POST', '/api/offices/office_missing/export-prefab', {});
  assert.equal(missing.status, 404);

  // Export with no body: the name/doc default from the office and its own counts.
  const exported = await boot.send('POST', `/api/offices/${office.id}/export-prefab`, {});
  assert.equal(exported.status, 200, JSON.stringify(exported.json));
  const prefab = exported.json.prefab;
  assert.equal(prefab.source, 'user');
  assert.equal(prefab.name, 'Export Office');
  assert.match(prefab.doc, /1 studios, 1 departments, 1 crews, 1 agents, 1 tasks/);
  assert.equal(prefab.office.name, 'Export Office');
  assert.equal(prefab.office.accent, 'moss');

  const crewTpl = prefab.office.studios[0].departments[0].crews[0];
  assert.equal(crewTpl.agents.length, 1);
  const snapshot = crewTpl.agents[0].agentSnapshot;
  assert.equal(snapshot.name, 'Agent A');
  assert.equal(snapshot.instructions, 'Review every PR for regressions.');
  assert.equal(snapshot.model, 'fake-local');
  assert.equal(snapshot.effort, 'high');
  assert.equal(snapshot.contextTokens, 65536);
  assert.equal(snapshot.maxSteps, 20);
  assert.equal(snapshot.memory, 'Remembers nothing yet.');
  assert.equal(snapshot.style, 'terse');
  assert.equal(snapshot.category, 'QA');

  assert.equal(crewTpl.tasks.length, 1);
  assert.equal(crewTpl.tasks[0].goal, 'Sweep the repo for regressions.');
  assert.equal(crewTpl.tasks[0].agentSlotIndex, 0);
  assert.equal(crewTpl.tasks[0].effort, 'high');
  assert.equal(crewTpl.tasks[0].maxSteps, 12, 'legacy task template keeps its default; tasks no longer set a step budget');
  assert.equal(crewTpl.tasks[0].everyMinutes, 90);

  // The exported prefab lives in the owner's own library alongside the built-ins.
  const prefabsList = await boot.call('/api/prefabs');
  assert.ok(prefabsList.json.prefabs.some((row) => row.id === prefab.id && row.source === 'user'));

  // Applying the exported prefab recreates the structure with exact copies —
  // a new office (the original is untouched), a new agent built from the
  // snapshot, and a new task bound to that new agent.
  const applied = await boot.send('POST', `/api/prefabs/${prefab.id}/apply`, {});
  assert.equal(applied.status, 200, JSON.stringify(applied.json));
  assert.equal(applied.json.studiosCreated, 1);
  assert.equal(applied.json.departmentsCreated, 1);
  assert.equal(applied.json.crewsCreated, 1);
  assert.equal(applied.json.agentsHired, 1);
  assert.equal(applied.json.agentsReassigned, 0);
  assert.equal(applied.json.tasksCreated, 1);
  assert.notEqual(applied.json.office.id, office.id, 'a new office was created; the original is untouched');

  const state = await boot.state();
  assert.ok(state.offices.some((row) => row.id === office.id), 'the original office is still there');
  const newAgent = state.agents.find((row) => row.id !== agent.id && row.name === 'Agent A');
  assert.ok(newAgent, 'a new agent was created from the snapshot');
  assert.equal(newAgent.instructions, 'Review every PR for regressions.');
  assert.equal(newAgent.model, 'fake-local');
  assert.equal(newAgent.effort, 'high');
  assert.equal(newAgent.contextTokens, 65536);
  assert.equal(newAgent.maxSteps, 20);
  assert.equal(newAgent.memory, 'Remembers nothing yet.');
  assert.equal(newAgent.style, 'terse');
  assert.equal(newAgent.category, 'QA');

  const newTask = state.tasks.find((row) => row.agentId === newAgent.id);
  assert.ok(newTask, 'a new task is bound to the new agent');
  assert.equal(newTask.goal, 'Sweep the repo for regressions.');
  assert.equal(newTask.effort, 'high');
  assert.equal(newTask.maxSteps, undefined, 'the task carries no step budget; its agent owns the budget');
  assert.equal(newTask.everyMinutes, 90);
  assert.equal(newTask.enabled, true);

  const newCrew = state.crews.find((row) => (row.agentIds || []).includes(newAgent.id));
  assert.ok(newCrew, 'the new agent landed in a crew');
  const newDepartment = state.departments.find((row) => row.id === newCrew.departmentId);
  assert.ok(newDepartment);
  const newWorkspace = state.workspaces.find((row) => row.id === newDepartment.workspaceId);
  assert.ok(newWorkspace && newWorkspace.officeId === applied.json.office.id, 'the new structure sits under the newly created office');
});
