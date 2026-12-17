/** Store save batching, the conditional /api/state poll, and the capped model lists. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-perf-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stored = (store) => JSON.parse(fs.readFileSync(store.file, 'utf8')).tasks.length;

test('saveSoon coalesces, and flush writes what is waiting', () => {
  const dir = temp();
  const store = createStore(dir, { saveDelayMs: 60000, saveMaxDelayMs: 60000 });
  store.save();
  for (let n = 0; n < 50; n++) { store.data.tasks.push({ n }); store.saveSoon(); }
  assert.equal(stored(store), 0, 'nothing is written per call');
  store.flush();
  assert.equal(stored(store), 50);
  assert.equal(JSON.parse(fs.readFileSync(`${store.file}.prev`, 'utf8')).tasks.length, 0, '.prev is the previous save');
  assert.equal(fs.existsSync(`${store.file}.tmp`), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an immediate save covers a waiting one', () => {
  const dir = temp();
  const store = createStore(dir, { saveDelayMs: 60000, saveMaxDelayMs: 60000 });
  store.data.tasks.push({});
  store.saveSoon();
  store.save();
  assert.equal(stored(store), 1);
  fs.rmSync(store.file);
  store.flush();
  assert.equal(fs.existsSync(store.file), false, 'flush had nothing left to write');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('saveSoon never waits past the max delay while calls keep coming', async () => {
  const dir = temp();
  const store = createStore(dir, { saveDelayMs: 500, saveMaxDelayMs: 700 });
  store.save();
  const keepAlive = setInterval(() => { store.data.tasks.push({}); store.saveSoon(); }, 50);
  await sleep(1400);
  clearInterval(keepAlive);
  assert.ok(stored(store) > 0, 'written although there was never a quiet period');
  store.flush();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a pending save is flushed when the process exits', async () => {
  const dir = temp();
  const script = `
    import { createStore } from ${JSON.stringify(new URL('./store.mjs', import.meta.url).href)};
    const store = createStore(${JSON.stringify(dir)}, { saveDelayMs: 60000, saveMaxDelayMs: 60000 });
    process.on('exit', () => store.flush());
    store.data.tasks.push({});
    store.saveSoon();
    process.exit(0);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit' });
  assert.equal(await new Promise((resolve) => child.on('exit', resolve)), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'platform.json'), 'utf8')).tasks.length, 1);
  const server = fs.readFileSync(path.join(here, 'server.mjs'), 'utf8');
  assert.match(server, /process\.on\('exit', \(\) => store\.flush\(\)\)/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('/api/state answers 304 while unchanged and leaves out a catalog the client holds', async (t) => {
  const dir = temp();
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const token = 'perf-test-' + 'x'.repeat(32);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ ui: token, vm: `${token}vm` }));
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: path.join(dir, 'data'),
      PLATFORM_WORKSPACES_ROOT: path.join(dir, 'ws'),
      PLATFORM_NO_VM: '1',
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      VM_API_URL: 'http://127.0.0.1:9',
      FREELLMAPI_DB: path.join(dir, 'none.db'),
      AUTOHYDRA_AUTH_FILE: path.join(dir, 'auth.json'),
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    child.kill();
    if (child.exitCode === null) await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  const get = (suffix = '', headers = {}) => fetch(`${base}/api/state${suffix}`, {
    headers: { cookie: `autohydra_ui=${token}`, ...headers },
  });
  let first = null;
  for (let n = 0; n < 100 && !first; n++) {
    first = await get().catch(() => null);
    if (!first) await sleep(150);
  }
  assert.equal(first?.status, 200);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const body = await first.json();
  assert.ok(Array.isArray(body.profiles), 'a plain request still carries the catalog');

  const same = await get('', { 'if-none-match': etag });
  assert.equal(same.status, 304);
  assert.equal(await same.text(), '');

  const lean = await (await get(`?profiles=${encodeURIComponent(body.profilesTag)}`)).json();
  assert.equal(lean.profiles, undefined);
  assert.equal(lean.profilesTag, body.profilesTag);
  const stale = await (await get('?profiles=old')).json();
  assert.deepEqual(stale.profiles, body.profiles);

  const patched = await fetch(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { cookie: `autohydra_ui=${token}`, origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ maxConcurrentRuns: 7 }),
  });
  assert.equal(patched.status, 200);
  const changed = await get('', { 'if-none-match': etag });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).settings.maxConcurrentRuns, 7);
});

test('a model list draws 20, filters, opens in full and keeps the default visible', () => {
  const html = fs.readFileSync(path.join(here, 'ui.html'), 'utf8').replace(/\r\n/g, '\n');
  const source = html.slice(html.indexOf('const MODEL_LIST_CAP'), html.indexOf('function pinnedModels'));
  const { modelListSlice, modelListState } = new Function('esc', `${source}; return { modelListSlice, modelListState };`)(String);
  const models = Array.from({ length: 300 }, (_, i) => `m-${String(i).padStart(3, '0')}`);
  const first = modelListSlice('a', models, []);
  assert.deepEqual(first.shown, models.slice(0, 20));
  assert.match(first.more, /show all \(300\)/);
  assert.deepEqual(modelListSlice('a', models, ['m-250']).shown, ['m-250', ...models.slice(0, 20)]);
  modelListState('a').filter = 'M-29';
  assert.deepEqual(modelListSlice('a', models, []).shown, models.slice(290));
  assert.deepEqual(modelListSlice('a', models, ['m-005']).shown, ['m-005', ...models.slice(290)]);
  modelListState('a').filter = '';
  modelListState('a').all = true;
  assert.equal(modelListSlice('a', models, []).shown.length, 300);
  assert.equal(modelListSlice('b', models, []).shown.length, 20, 'each list has its own state');
  assert.equal(modelListSlice('b', models.slice(0, 8), []).more, '');
});
