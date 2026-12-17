/** The first-run screen: who sees it, what model it picks and how it explains a failure. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, 'ui.html'), 'utf8').replace(/\r\n/g, '\n');
function uiFunction(name) {
  const match = new RegExp(`^function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(html);
  assert.ok(match, `ui.html defines ${name}`);
  return Function(`${match[0]}\nreturn ${name};`)();
}

test('first run: shown only for an empty store that has not skipped or used it', () => {
  const show = uiFunction('firstRunShouldShow');
  const empty = { settings: { firstRun: { done: false } }, agents: [], tasks: [], runs: [] };
  assert.equal(show(empty), true);
  assert.equal(show(null), false);
  assert.equal(show({ ...empty, settings: {} }), false);
  assert.equal(show({ ...empty, settings: { firstRun: { done: true } } }), false);
  for (const key of ['agents', 'tasks', 'runs']) assert.equal(show({ ...empty, [key]: [{}] }), false, key);
});

test('first run: the helper folder does not reveal the office concepts', () => {
  const inUse = uiFunction('officeConceptsInUse');
  const settings = { firstRun: { workspaceId: 'ws_first' } };
  assert.equal(inUse({ settings, workspaces: [{ id: 'ws_first' }] }), false);
  assert.equal(inUse({ settings, workspaces: [{ id: 'ws_first' }, { id: 'ws_mine' }] }), true);
});

test('first run: model choice wants tools, prefers a saved key, then the smallest capable local model', () => {
  const choices = uiFunction('firstRunChoices');
  const local = { ok: true, models: ['big:26b', 'tiny:0.6b', 'small:4b', 'chat:7b', 'nomic-embed-text', 'huge:cloud'] };
  const info = [
    { name: 'big:26b', sizeBytes: 17e9, capabilities: ['completion', 'tools'] },
    { name: 'tiny:0.6b', sizeBytes: 5e8, capabilities: ['completion', 'tools'] },
    { name: 'small:4b', sizeBytes: 2.6e9, capabilities: ['completion', 'tools'] },
    { name: 'chat:7b', sizeBytes: 4e9, capabilities: ['completion'] },
  ];
  assert.deepEqual(choices({ providers: { local } }, info).map((c) => c.model), ['small:4b', 'big:26b', 'tiny:0.6b']);
  assert.deepEqual(choices({ providers: { local: { ok: true, models: ['chat:7b'] } } }, info), []);
  assert.deepEqual(choices({ providers: {} }, []), []);
  assert.deepEqual(choices({ providers: { anthropic: { ok: false, hasKey: true, models: [] } } }, []), [], 'a key the provider refused is not usable');
  const keyed = choices({
    providers: { local, anthropic: { ok: true, hasKey: true, models: ['claude-a', 'claude-b'] } },
    defaults: { anthropic: { model: 'claude-b' } },
  }, info);
  assert.deepEqual([keyed[0].provider, keyed[0].model], ['anthropic', 'claude-b']);
});

test('first run: failures are explained in plain words with the button that helps', () => {
  const problem = uiFunction('firstRunProblem');
  const failed = (error) => problem({ status: 'failed', error });
  assert.equal(problem({ status: 'completed', verdict: { result: 'done' }, steps: [] }), null);
  assert.equal(problem({ status: 'completed', verdict: { result: 'partly' }, steps: [] }), null);
  const vmStep = { type: 'tool', tool: 'open_url', result: { ok: false, error: 'fetch failed' } };
  assert.equal(problem({ status: 'completed', verdict: { result: 'couldnt' }, steps: [vmStep] }).action, 'docker');
  assert.equal(problem({ status: 'completed', verdict: { result: 'done' }, steps: [vmStep] }), null);
  assert.equal(failed('Cannot reach the model endpoint at http://127.0.0.1:11434: fetch failed').action, 'model');
  assert.equal(failed('The model endpoint rejected the API key (401/403).').action, 'key');
  assert.match(failed('Model request failed (400). qwen does not support tools').text, /can't use tools/);
  assert.match(failed('Model request failed (500). model requires more system memory').text, /too big/);
  assert.match(failed('Stopped after 12 tool steps without finishing.').text, /smaller/);
  assert.match(problem({ status: 'cancelled' }).text, /Stopped/);
  assert.match(failed('who knows').text, /Something went wrong/);
});

test('first run: the starter helper is never machine scope and has no shell', () => {
  const block = html.match(/^const FIRST_RUN_AGENT = \{[\s\S]*?^\};/m)[0];
  const agent = Function(`${block}\nreturn FIRST_RUN_AGENT;`)();
  assert.equal(agent.scope, 'workspace');
  assert.deepEqual(agent.skills, ['files', 'web', 'ask', 'deliver']);
});

test('first run: the tour waits for it and the copy file is gone', () => {
  assert.match(html, /firstRunSync\(\);[\s\S]{0,300}if \(!tourWasShown && !fr\.seen/);
  assert.ok(!fs.existsSync(path.join(here, '..', 'docs', 'first-run-copy.md')));
});

async function boot(t, seed, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-firstrun-'));
  if (seed) fs.writeFileSync(path.join(dir, 'platform.json'), JSON.stringify(seed));
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ ui: 'firstrun-token', vm: 'firstrun-vm' }));
  const port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)); });
  });
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env, PLATFORM_PORT: String(port), PLATFORM_DATA: dir, PLATFORM_WORKSPACES_ROOT: path.join(dir, 'ws'),
      PLATFORM_NO_VM: '1', PLATFORM_DISABLE_SCHEDULER: '1', PLATFORM_AUTOSTART_DOCKER: '0', VM_API_URL: 'http://127.0.0.1:1',
      AUTOHYDRA_AUTH_FILE: path.join(dir, 'auth.json'), FREELLMAPI_DB: path.join(dir, 'no.db'), ...extraEnv,
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => (child.exitCode !== null || child.signalCode ? resolve() : child.once('exit', resolve)));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: { 'content-type': 'application/json', 'x-autohydra-token': 'firstrun-token' }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };
  for (let i = 0; i < 100; i++) {
    try { if ((await call('GET', '/api/settings')).status === 200) return call; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the platform did not start');
}

test('first run: an empty store is offered it, and dismissal is saved and validated', async (t) => {
  const call = await boot(t);
  assert.deepEqual((await call('GET', '/api/settings')).json.settings.firstRun, { done: false, workspaceId: '' });
  assert.equal((await call('PATCH', '/api/settings', { firstRun: { done: 'yes' } })).status, 400);
  assert.equal((await call('PATCH', '/api/settings', { firstRun: { workspaceId: 'ws_nope' } })).status, 400);
  const saved = await call('PATCH', '/api/settings', { firstRun: { done: true } });
  assert.equal(saved.json.settings.firstRun.done, true);
});

test('first run: a store that already holds work never gets it', async (t) => {
  const call = await boot(t, { version: 1, tasks: [], runs: [], agents: [{ id: 'agent_old', name: 'Old' }] });
  assert.equal((await call('GET', '/api/settings')).json.settings.firstRun.done, true);
});

test('first run: an owner who finished the tour never gets it', async (t) => {
  const call = await boot(t, { version: 1, tasks: [], runs: [], settings: { onboarding: { done: true } } });
  assert.equal((await call('GET', '/api/settings')).json.settings.firstRun.done, true);
});

test('first run: the helper reads a web page without the desktop (fetch_url reaches the model)', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<html><body>The moon has 1737 km of radius.</body></html>');
    }
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const messages = JSON.parse(raw || '{}').messages || [];
      seen.push(...messages.filter((m) => m.role === 'tool').map((m) => m.content));
      const message = messages.some((m) => m.role === 'tool')
        ? { content: 'Read it.\nVERDICT: done' }
        : { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fetch_url', arguments: JSON.stringify({ url: base + '/page' }) } }] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(() => { server.close(); server.closeAllConnections(); });
  const call = await boot(t, null, { PLATFORM_MODEL_URL: base + '/v1', PLATFORM_OLLAMA_NATIVE: '0', PLATFORM_TEST_FETCH_ALLOW: new URL(base).host });
  const workspaceId = (await call('POST', '/api/workspaces', { name: 'fetch check' })).json.workspace.id;
  const agentId = (await call('POST', '/api/agents', { name: 'Helper', scope: 'workspace', workspaceId, provider: 'local', model: 'fake', skills: ['web'] })).json.agent.id;
  const taskId = (await call('POST', '/api/tasks', { agentId, goal: 'read the page', name: 'read' })).json.task.id;
  const runId = (await call('POST', '/api/tasks/' + taskId + '/run', {})).json.run_id;
  let run;
  for (let i = 0; i < 100; i++) {
    run = (await call('GET', '/api/runs/' + runId)).json.run;
    if (!['queued', 'running'].includes(run.status)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(run.status, 'completed', run.error);
  assert.match(seen.join('\n'), /1737 km of radius/);
});
