/**
 * The one screenshot coordinate space: a model sees 1280x800 and answers in those
 * pixels, the VM gets 1440x900. Hermetic: fake VM, fake vision model, and the real
 * platform server with runAgent() swapped for a script that calls the real executor.
 *
 *   node --test autohydra-vm/platform/screen.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SCREEN, SHOT, toScreen } from './screen.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const BASE64 = PNG.toString('base64');

function fakeVm() {
  const seen = { clicks: [], scrolls: [], shots: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/screenshot.png') {
      seen.shots.push(url.searchParams.get('width'));
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(PNG);
    }
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      if (url.pathname === '/click') seen.clicks.push(body);
      if (url.pathname === '/scroll') seen.scrolls.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(url.pathname === '/click'
        ? { ok: true, x: body.x, y: body.y }
        : { ok: true, container_running: true }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen })));
}

test('screen: screenshot points map to desktop points', () => {
  assert.deepEqual(toScreen(640, 400), { x: 720, y: 450 });
  assert.deepEqual(toScreen(0, 0), { x: 0, y: 0 });
  assert.deepEqual(toScreen(SHOT.width, SHOT.height), { x: SCREEN.width - 1, y: SCREEN.height - 1 });
  assert.deepEqual(toScreen(-5, -5), { x: 0, y: 0 });
});

test('screen: the MCP server captures at 1280 and scales click and scroll', async (t) => {
  const vm = await fakeVm();
  const child = spawn(process.execPath, [path.join(here, '..', 'mcp', 'server.mjs')], {
    env: { ...process.env, VM_API_URL: `http://127.0.0.1:${vm.server.address().port}`, VM_API_TOKEN_FILE: '' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  t.after(() => {
    child.kill();
    vm.server.close();
  });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg.result);
  });
  let nextId = 1;
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 15000);
    waiting.set(id, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = (name, args) => rpc('tools/call', { name, arguments: args });

  const init = await rpc('initialize', {});
  assert.match(init.instructions, /1280x800/);
  const { tools } = await rpc('tools/list', {});
  assert.match(tools.find((tool) => tool.name === 'vm_click').description, /1280x800/);

  const shot = await call('vm_screenshot', { width: 640 });
  assert.deepEqual(vm.seen.shots, ['1280'], 'a model-supplied width is ignored');
  assert.equal(shot.content.find((part) => part.type === 'image').data, BASE64);

  const click = await call('vm_click', { x: 640, y: 400, button: 3 });
  assert.deepEqual(vm.seen.clicks, [{ x: 720, y: 450, button: 3 }]);
  assert.deepEqual(JSON.parse(click.content[0].text), { ok: true, x: 640, y: 400 });

  assert.equal((await call('vm_click', {})).isError, true);
  assert.equal(vm.seen.clicks.length, 1, 'a click without a point never reaches the VM');

  await call('vm_scroll', { amount: 2, x: 320, y: 200 });
  await call('vm_scroll', { amount: 2 });
  assert.deepEqual(vm.seen.scrolls, [{ amount: 2, x: 360, y: 225 }, { amount: 2 }]);
});

test('screen: the platform executor scales clicks, carries the image off the record, and tells look the size', async (t) => {
  const vm = await fakeVm();
  const asked = [];
  const model = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (req.method === 'POST' && req.url.endsWith('/chat/completions')) asked.push(JSON.parse(raw));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'a desktop' } }], data: [] }));
    });
  });
  await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-screen-'));
  const data = path.join(dir, 'data');
  fs.mkdirSync(data);
  const image = path.join(dir, 'picture.png');
  fs.writeFileSync(image, PNG);
  const operatorUrl = pathToFileURL(path.join(here, 'operator.mjs')).href;
  // runAgent() is replaced; everything else in operator.mjs stays real.
  const stub = `
    export * from ${JSON.stringify(operatorUrl + '?real')};
    export async function runAgent({ execute, record }) {
      const key = Symbol.for('autohydra.screenshot');
      const out = {};
      for (const [label, tool, args] of [
        ['screenshot', 'screenshot', { width: 400 }],
        ['vm_screenshot', 'vm_screenshot', { width: 400 }],
        ['click', 'click', { x: 640, y: 400 }],
        ['badClick', 'click', {}],
        ['look', 'look', { source: 'vm', question: 'Where is the button?' }],
      ]) {
        const result = await execute(tool, args);
        out[label] = { json: JSON.stringify(result), image: result[key] || null };
        record({ type: 'tool', tool, args, result, screenshot: result.screenshot });
      }
      fs.writeFileSync(process.env.SCREEN_TEST_OUT, JSON.stringify(out));
      return { output: 'done\\nVERDICT: done - stub', usage: null };
    }
    import fs from 'node:fs';
  `;
  const hook = `
    export async function resolve(spec, context, next) {
      if (spec === './operator.mjs' && String(context.parentURL).endsWith('/platform/server.mjs')) {
        return { url: ${JSON.stringify(operatorUrl + '?stub')}, shortCircuit: true };
      }
      return next(spec, context);
    }
    export async function load(url, context, next) {
      if (url === ${JSON.stringify(operatorUrl + '?stub')}) return { format: 'module', source: ${JSON.stringify(stub)}, shortCircuit: true };
      return next(url, context);
    }
  `;
  fs.writeFileSync(path.join(dir, 'hook.mjs'), hook);
  fs.writeFileSync(path.join(dir, 'register.mjs'),
    `import { register } from 'node:module';\nregister('./hook.mjs', import.meta.url);\n`);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ ui: 'screen-test-token', vm: 'screen-vm-token' }));

  const port = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const modelBase = `http://127.0.0.1:${model.address().port}/v1`;
  const outFile = path.join(dir, 'out.json');
  const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(dir, 'register.mjs')).href, path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: data,
      PLATFORM_WORKSPACES_ROOT: path.join(dir, 'workspaces'),
      VM_API_URL: `http://127.0.0.1:${vm.server.address().port}`,
      PLATFORM_MODEL_URL: modelBase,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      AUTOHYDRA_AUTH_FILE: path.join(dir, 'auth.json'),
      FREELLMAPI_DB: path.join(dir, 'no-freellmapi.db'),
      SCREEN_TEST_OUT: outFile,
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    const exited = child.exitCode === null ? new Promise((resolve) => child.once('exit', resolve)) : null;
    child.kill();
    await exited;
    vm.server.close();
    model.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const api = async (route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'x-autohydra-token': 'screen-test-token' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return res.json();
  };
  const waitFor = async (fn, label) => {
    const start = Date.now();
    for (;;) {
      const value = await fn().catch(() => null);
      if (value) return value;
      if (Date.now() - start > 30000) throw new Error(`Timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  await waitFor(async () => (await api('/api/state')).ok !== false, 'platform boot');
  const created = await api('/api/tasks', { name: 'screen test', goal: 'x', provider: 'local', model: 'llava', baseUrl: modelBase });
  const started = await api(`/api/tasks/${created.task.id}/run`, {});
  const done = await waitFor(async () => {
    const got = await api(`/api/runs/${started.run_id}`);
    return got.run && !['queued', 'running'].includes(got.run.status) ? got.run : null;
  }, 'run');
  assert.equal(done.status, 'completed', JSON.stringify(done));
  const out = JSON.parse(fs.readFileSync(outFile, 'utf8'));

  for (const tool of ['screenshot', 'vm_screenshot']) {
    assert.deepEqual(out[tool].image, { mediaType: 'image/png', data: BASE64 }, `${tool} carries the image`);
    assert.ok(!out[tool].json.includes(BASE64), `${tool} serialises without the bytes`);
    const result = JSON.parse(out[tool].json);
    assert.equal(result.width, 1280);
    assert.equal(result.height, 800);
    assert.ok(fs.existsSync(path.join(data, 'runs', started.run_id, result.screenshot)));
  }
  assert.deepEqual(vm.seen.shots, ['1280', '1280', '1280'], 'screenshot, vm_screenshot and look all capture at 1280');

  assert.equal(vm.seen.clicks.length, 1, 'a click without a point never reaches the VM');
  assert.equal(vm.seen.clicks[0].x, 720);
  assert.equal(vm.seen.clicks[0].y, 450);
  assert.deepEqual(JSON.parse(out.click.json), { ok: true, x: 640, y: 400 });
  assert.equal(JSON.parse(out.badClick.json).ok, false);

  assert.equal(asked.length, 1);
  const prompt = asked[0].messages[0].content.find((part) => part.type === 'text').text;
  assert.match(prompt, /^Where is the button\?/);
  assert.match(prompt, /1280x800 pixels/);

  // Nothing persisted or served holds the bytes.
  assert.ok(!JSON.stringify(done).includes(BASE64), 'run API');
  assert.ok(!JSON.stringify(await api('/api/state')).includes(BASE64), 'state API');
  const walk = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (
    entry.isDirectory() ? walk(path.join(folder, entry.name)) : [path.join(folder, entry.name)]));
  const files = walk(data).filter((file) => !file.endsWith('.png'));
  assert.ok(files.some((file) => file.endsWith('platform.json')), 'the store was written');
  for (const file of files) {
    assert.ok(!fs.readFileSync(file, 'utf8').includes(BASE64), `no base64 in ${path.relative(data, file)}`);
  }
});

test('screen: look adds no size note to an image that is not the screen', async (t) => {
  const { describeImage } = await import('./vision.mjs');
  let prompt = '';
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      prompt = JSON.parse(raw).messages[0].content[0].text;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'a cat' } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const ask = { provider: 'local', baseUrl: `http://127.0.0.1:${server.address().port}`, model: 'llava', bytes: PNG, question: 'What is this?' };
  await describeImage(ask);
  assert.equal(prompt, 'What is this?');
});

test('a model that points on a 0-1000 grid is converted to screenshot pixels', async () => {
  const { fromModelPoint } = await import('./screen.mjs');
  assert.deepEqual(fromModelPoint('gemma4:12b', { x: 791, y: 680 }), { x: 1012, y: 544 });
  assert.deepEqual(fromModelPoint('qwen2.5vl:7b', { x: 791, y: 680 }), { x: 791, y: 680 });
  assert.deepEqual(fromModelPoint('gemma4:12b', {}), {});
});
