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

test('architect creator: the payload builder builds the one save call', () => {
  const payload = uiFunction('architectCreatorPayload');
  const base = {
    worldName: '',
    agentName: ' Architect ',
    aim: ' Write and publish my novel ',
    purpose: ' Keep the world moving. ',
    values: 'Truth first, Small steps\nFinish what matters',
    voice: ' Calm ',
    boundaries: 'Never spend money.',
    choice: { provider: 'llamacpp', model: 'qwen' },
    mode: 'assist',
  };
  const ok = payload(base);
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(ok.body, {
    world: { name: 'My world', aim: 'Write and publish my novel' },
    agent: {
      name: 'Architect',
      soul: {
        purpose: 'Keep the world moving.',
        values: ['Truth first', 'Small steps', 'Finish what matters'],
        voice: 'Calm',
        boundaries: 'Never spend money.',
      },
      provider: 'llamacpp',
      model: 'qwen',
      scope: 'workspace',
    },
    autonomy: { mode: 'assist' },
  });
  assert.equal(payload({ ...base, worldName: 'Crownsworn' }).body.world.name, 'Crownsworn');
  assert.equal(payload({ ...base, mode: undefined }).body.autonomy.mode, 'assist', 'default independence is assist');
  for (const mode of ['draft', 'assist', 'autonomous']) {
    assert.equal(payload({ ...base, mode }).body.autonomy.mode, mode, mode);
  }
  assert.deepEqual(payload({ ...base, values: '' }).body.agent.soul.values, []);
  assert.deepEqual(payload({ ...base, values: ['one', '', 'two'] }).body.agent.soul.values, ['one', 'two']);
});

test('architect creator: bad input names the field instead of saving', () => {
  const payload = uiFunction('architectCreatorPayload');
  const base = {
    worldName: 'W', agentName: 'A', aim: 'Build it', purpose: 'Help', values: '', voice: '', boundaries: '',
    choice: { provider: 'local', model: 'm' }, mode: 'assist',
  };
  const err = (patch) => payload({ ...base, ...patch });
  assert.match(err({ aim: '' }).error, /world to become/i);
  assert.match(err({ purpose: '   ' }).error, /purpose/i);
  assert.match(err({ agentName: '' }).error, /name/i);
  assert.match(err({ choice: null }).error, /model/i);
  assert.match(err({ choice: { provider: 'local', model: '' } }).error, /model/i);
  for (const patch of [
    { mode: 'wild' },
    { values: '1\n2\n3\n4\n5\n6\n7\n8\n9' },
    { values: 'x'.repeat(61) },
    { aim: 'x'.repeat(601) },
    { purpose: 'x'.repeat(401) },
    { voice: 'x'.repeat(201) },
    { boundaries: 'x'.repeat(401) },
    { worldName: 'x'.repeat(81) },
    { agentName: 'x'.repeat(81) },
  ]) {
    assert.equal(err(patch).ok, false, JSON.stringify(patch).slice(0, 60));
  }
  assert.equal(payload(null).ok, false);
});

test('first run: the intro tells the user to create the Architect', () => {
  const start = html.indexOf('<section class="fr" id="first-run"');
  assert.ok(start > 0, 'the first-run intro exists');
  const intro = html.slice(start, html.indexOf('</section>', start));
  assert.match(intro, /You are building a world\./);
  assert.match(intro, /id="fr-create"[^>]*>Create the Architect</);
  assert.match(intro, /id="fr-skip"[^>]*>I'll do this later</);
  assert.doesNotMatch(intro, /What would you like done|fr-goal|fr-form|fr-run/);
  assert.doesNotMatch(html, /FIRST_RUN_AGENT|FIRST_RUN_EXAMPLES|firstRunSubmit|firstRunProblem|firstRunRenderRun/);
  assert.match(html, /\$\('fr-create'\)\.addEventListener\('click', \(\) => openArchitectCreator\(\{ mode: 'create' \}\)\)/);
});

test('first run: the Architect Creator has the fields and the World tab is home', () => {
  const start = html.indexOf('id="architect-creator"');
  assert.ok(start > 0, 'the Architect Creator exists');
  const creator = html.slice(start, html.indexOf('</section>', start));
  for (const id of ['ac-world', 'ac-name', 'ac-aim', 'ac-purpose', 'ac-values', 'ac-voice', 'ac-boundaries', 'ac-model', 'ac-autonomy', 'ac-save', 'ac-back', 'ac-close', 'ac-error']) {
    assert.ok(creator.includes(`id="${id}"`), `creator has #${id}`);
  }
  assert.match(creator, /option value="draft">Only when I ask/);
  assert.match(creator, /option value="assist">Work with my approval/);
  assert.match(creator, /option value="autonomous">Decide and act on its own/);
  assert.match(creator, /Awaken the Architect/);
  assert.match(html, /<main id="view-world" hidden/);
  assert.match(html, /id="world-root"/);
  const nav = html.match(/^const NAV = (\{[\s\S]*?^\});/m)[1];
  assert.match(nav, /^  world: \[\['world', 'World'\]\],/m, 'World is the first nav entry');
  assert.match(html, /setView\('world'\);\nrefreshState\(\);/, 'the app opens on the World tab');
  assert.doesNotMatch(html, /setView\('office'\);\nrefreshState\(\);/, 'Office is no longer the landing view');
});

test('first run: the guide leads through the World and the Architect', () => {
  const start = html.indexOf('const TOUR_STEPS = [');
  assert.ok(start > 0, 'TOUR_STEPS lives in ui.html');
  const block = html.slice(start, html.indexOf('let tourStep = -1;', start));
  assert.equal([...block.matchAll(/title: '/g)].length, 15, 'fifteen stops: welcome, the Architect, then one per feature area');
  assert.equal([...block.matchAll(/target: '/g)].length, 14, 'every stop but the welcome points somewhere');
  assert.match(block, /title: 'Welcome to your world'/);
  assert.match(block, /title: '1 · Your Architect',\n    view: 'world',\n    target: '#world-architect'/);
  const states = [...block.matchAll(/title: '(\d+) · /g)].map((m) => Number(m[1]));
  assert.deepEqual(states, Array.from({ length: 14 }, (_, i) => i + 1), 'the numbered stops run 1 to 14 in order');
});

test('first run: the creator owns the screen while it is open or setting up a model', () => {
  const open = html.slice(html.indexOf('function openArchitectCreator('), html.indexOf('function closeArchitectCreator('));
  assert.match(open, /creator\.returnToIntro = mode === 'create' && !\$\('first-run'\)\.hidden;/);
  assert.match(open, /if \(creator\.returnToIntro\) \$\('first-run'\)\.hidden = true;/, 'the intro steps aside before the creator shows');
  const close = html.slice(html.indexOf('function closeArchitectCreator('), html.indexOf('function creatorGoSetUp('));
  assert.match(close, /\$\('first-run'\)\.hidden = false;/, 'cancelling returns to the intro');
  const setup = html.slice(html.indexOf('function creatorGoSetUp('), html.indexOf('async function creatorSave('));
  assert.doesNotMatch(setup, /\$\('first-run'\)\.hidden = false;/, 'model setup never brings the intro back over Models or Runtime');
  const load = html.slice(html.indexOf('async function creatorLoadModels('), html.indexOf('function openArchitectCreator('));
  assert.match(load, /if \(creator\.mode !== 'create'\) return/, 'a late model load never rewrites the edit-mode select');
  const creatorTag = html.match(/<section class="ac" id="architect-creator"[^>]*>/)[0];
  assert.match(creatorTag, /role="dialog" aria-modal="true"/);
  const hints = html.match(/const AUTONOMY_HINTS = \{[\s\S]*?\n\};/)[0];
  assert.match(hints, /draft: 'Only when I ask: nothing runs on its own\. Talk to it, or press Run now/);
  const save = html.slice(html.indexOf('async function creatorSave('), html.indexOf("$('architect-creator').addEventListener('click'"));
  assert.match(save, /const check = architectCreatorPayload\(\{[\s\S]*?if \(!check\.ok\) \{ \$\('ac-error'\)\.textContent = check\.error; return; \}/, 'edit save validates with the one builder before the first PATCH');
});

test('first run: the World shows waiting approvals and stays live after a tab switch', () => {
  const status = html.slice(html.indexOf('function worldStatusText('), html.indexOf('function worldSignature('));
  assert.match(status, /if \(waiting\) parts\.push\('waiting for you'\);/);
  const hero = html.slice(html.indexOf('function worldArchitectHtml('), html.indexOf('function renderWorld('));
  assert.match(hero, /const waitingRun = \(state\?\.runs \|\| \[\]\)\.find/);
  assert.match(hero, /data-world="review">Review request</);
  const act = html.slice(html.indexOf('async function worldAct('), html.indexOf("$('world-root').addEventListener('click'"));
  assert.match(act, /if \(action === 'review'\) \{[\s\S]*?setView\('runs'\);[\s\S]*?selected = run\.id;/);
  const nav = html.slice(html.indexOf('function setView(view) {'), html.indexOf('function setView(view) {') + 1400);
  assert.match(nav, /if \(view !== 'world' && worldDirty\) \{ worldDirty = false; worldSig = ''; \}/, 'leaving the World tab discards unsaved aim edits');
  const click = html.slice(html.indexOf("$('world-root').addEventListener('click'"), html.indexOf("(\n/* ---------------------------- architect creator"));
  assert.match(click, /if \(button\.dataset\.world !== 'save-aim'\) \{ worldDirty = false; worldSig = ''; \}/);
  const empty = html.slice(html.indexOf('function worldEmptyHtml('), html.indexOf('function worldArchitectHtml('));
  assert.match(empty, /agent\.provider !== 'codex' && agent\.provider !== 'opencode'/, 'delegate CLIs are not offered for adoption');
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
