/**
 * The loopback APIs require a token. These boot the real servers on spare ports
 * with temp data, and speak raw HTTP so a test can claim any Host it likes, as
 * a non-browser client can.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sameToken } from './local-auth.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PLATFORM = path.join(here, 'server.mjs');
const VM = path.join(here, '..', 'server', 'server.mjs');
const MCP = path.join(here, '..', 'mcp', 'server.mjs');
const HEADER = 'x-autohydra-token';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const as = (token) => ({ [HEADER]: token });

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function call(port, method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not json */
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    // Node sends a DELETE body unframed unless it is told the length.
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) req.setHeader('content-length', Buffer.byteLength(payload));
    req.end(payload);
  });
}

/** Start one server. With `secrets`, the way the desktop app does: over stdin. */
async function boot(t, script, { secrets = null, env = {}, cwd } = {}) {
  const dir = env.PLATFORM_DATA || fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-auth-'));
  const port = await freePort();
  const childEnv = {
    ...process.env,
    PLATFORM_DATA: dir,
    PLATFORM_WORKSPACES_ROOT: path.join(dir, 'workspaces'),
    PLATFORM_PORT: String(port),
    VM_API_PORT: String(port),
    VM_CONTAINER: 'autohydra-auth-test-absent',
    PLATFORM_NO_VM: '1',
    PLATFORM_AUTOSTART_DOCKER: '0',
    PLATFORM_DISABLE_SCHEDULER: '1',
    ...env,
  };
  delete childEnv.AUTOHYDRA_AUTH_FILE;
  if (secrets) childEnv.AUTOHYDRA_SECRETS_STDIN = '1';
  const child = spawn(process.execPath, [script], { env: childEnv, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const server = { port, dir, child, output: '' };
  child.stdout.on('data', (chunk) => (server.output += chunk));
  child.stderr.on('data', (chunk) => (server.output += chunk));
  server.exited = new Promise((resolve) => child.once('exit', resolve));
  if (secrets) child.stdin.write(`${JSON.stringify(secrets)}\n`);
  t.after(async () => {
    child.kill();
    await server.exited;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  for (let i = 0; !/control (plane|API) on http/.test(server.output); i += 1) {
    if (child.exitCode !== null || i > 300) throw new Error(`${script} did not start:\n${server.output}`);
    await sleep(100);
  }
  return server;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readText = (file) => fs.readFileSync(file, 'utf8').trim();

test('local auth: token comparison', () => {
  assert.equal(sameToken('abc', 'abc'), true);
  assert.equal(sameToken('abc', 'abd'), false);
  assert.equal(sameToken('abc', 'abcd'), false);
  assert.equal(sameToken('', ''), false);
  assert.equal(sameToken(undefined, undefined), false);
});

test('local auth: every platform route refuses a request without a valid token', async (t) => {
  const s = await boot(t, PLATFORM);
  const { ui, vm } = readJson(path.join(s.dir, 'local-auth.json'));
  const spoofed = { host: `127.0.0.1:${s.port}`, 'content-type': 'application/json' };
  const routes = [
    ['GET', '/'], ['GET', '/ui'], ['GET', '/api/state'], ['GET', '/api/scripts'],
    ['POST', '/api/scripts'], ['PATCH', '/api/scripts/x'], ['POST', '/api/scripts/x/run'],
    ['POST', '/api/settings/scripts-risk-ack'], ['POST', '/api/runs'], ['POST', '/api/agents'],
    ['GET', '/api/office/assets'], ['GET', '/api/platform/export'], ['POST', '/api/auth/code'],
    ['POST', '/api/runtime/docker/install'], ['GET', '/no/such/route'],
  ];
  for (const [method, route] of routes) {
    for (const headers of [{}, spoofed, as('wrong'), as(vm)]) {
      const got = await call(s.port, method, route, { headers });
      assert.equal(got.status, 401, `${method} ${route} with ${JSON.stringify(Object.keys(headers))}`);
    }
  }
  assert.equal((await call(s.port, 'GET', `/api/state?token=${ui}`)).status, 401, 'no token in a query string');
  assert.equal((await call(s.port, 'GET', '/api/state', { headers: as(ui) })).status, 200);
  assert.equal((await call(s.port, 'GET', '/', { headers: as(ui) })).status, 200);
  assert.ok(!s.output.includes(ui) && !s.output.includes(vm), 'tokens are not logged');
});

test('local auth: a valid token does not override the Origin and Host checks', async (t) => {
  const s = await boot(t, PLATFORM);
  const { ui } = readJson(path.join(s.dir, 'local-auth.json'));
  assert.equal((await call(s.port, 'GET', '/api/state', { headers: { ...as(ui), origin: 'https://example.com' } })).status, 403);
  assert.equal((await call(s.port, 'GET', '/api/state', { headers: { ...as(ui), host: 'example.com' } })).status, 403);
});

test('local auth: the command-line token reaches only what hydra needs', async (t) => {
  const s = await boot(t, PLATFORM);
  const cli = as(readText(path.join(s.dir, 'cli.token')));
  const state = await call(s.port, 'GET', '/api/state', { headers: cli });
  assert.equal(state.status, 200);
  assert.deepEqual(Object.keys(state.json).sort(), ['agents', 'ok']);
  assert.equal((await call(s.port, 'GET', '/api/runs/nope', { headers: cli })).status, 404);
  for (const [method, route] of [
    ['GET', '/'], ['GET', '/api/scripts'], ['POST', '/api/scripts'], ['POST', '/api/agents'],
    ['GET', '/api/platform/export'], ['POST', '/api/automation'], ['POST', '/api/auth/code'],
  ]) {
    assert.equal((await call(s.port, method, route, { headers: cli })).status, 403, `${method} ${route}`);
  }
});

test('local auth: from source, a one-time code signs a browser in with an HttpOnly cookie', async (t) => {
  const s = await boot(t, PLATFORM);
  const { ui } = readJson(path.join(s.dir, 'local-auth.json'));
  const minted = await call(s.port, 'POST', '/api/auth/code', { headers: as(ui) });
  assert.equal(minted.status, 200);
  assert.equal((await call(s.port, 'GET', '/auth?code=wrong')).status, 401);
  const signedIn = await call(s.port, 'GET', `/auth?code=${minted.json.code}`);
  assert.equal(signedIn.status, 200);
  const cookie = String(signedIn.headers['set-cookie']);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal((await call(s.port, 'GET', '/api/state', { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  assert.equal((await call(s.port, 'GET', `/auth?code=${minted.json.code}`)).status, 401, 'a code works once');
});

test('local auth: an app-launched platform keeps its secrets off disk, ignores cookies and dies with the app', async (t) => {
  const secrets = { ui: 'ui-'.padEnd(43, 'a'), vm: 'vm-'.padEnd(43, 'b'), vaultKey: Buffer.alloc(32, 7).toString('base64') };
  const s = await boot(t, PLATFORM, { secrets });
  assert.equal((await call(s.port, 'GET', '/api/state', { headers: as(secrets.ui) })).status, 200);
  assert.equal((await call(s.port, 'GET', '/api/state', { headers: { cookie: `autohydra_ui=${secrets.ui}` } })).status, 401);
  assert.equal(fs.existsSync(path.join(s.dir, 'local-auth.json')), false);
  for (const entry of fs.readdirSync(s.dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const text = fs.readFileSync(path.join(entry.parentPath ?? entry.path, entry.name), 'utf8');
    for (const value of Object.values(secrets)) assert.ok(!text.includes(value), `a launch secret is in ${entry.name}`);
  }
  for (const value of Object.values(secrets)) assert.ok(!s.output.includes(value), 'a launch secret was logged');
  s.child.stdin.end();
  const code = await Promise.race([s.exited.then(() => 'exited'), sleep(15000).then(() => 'still running')]);
  assert.equal(code, 'exited');
});

test('local auth: an app-launched service runs its close cleanup before exiting on stdin end', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-auth-close-'));
  const marker = path.join(dir, 'stopped.txt');
  const moduleUrl = pathToFileURL(path.join(here, 'local-auth.mjs')).href;
  const script = [
    `import { loadLaunchSecrets } from ${JSON.stringify(moduleUrl)};`,
    `import fs from 'node:fs';`,
    `const launch = await loadLaunchSecrets(${JSON.stringify(dir)});`,
    `launch.onClose(async () => {`,
    `  await new Promise((resolve) => setTimeout(resolve, 300));`,
    `  fs.writeFileSync(${JSON.stringify(marker)}, 'stopped');`,
    `});`,
    `process.stdout.write('ready\\n');`,
  ].join('\n');
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, AUTOHYDRA_SECRETS_STDIN: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  t.after(async () => {
    try { child.kill(); } catch { /* already gone */ }
    await exited;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  child.stdin.write(`${JSON.stringify({ ui: 'u'.repeat(43), vm: 'v'.repeat(43) })}\n`);
  for (let i = 0; !output.includes('ready') && i < 100; i += 1) await sleep(50);
  assert.ok(output.includes('ready'), output);
  child.stdin.end();
  const code = await Promise.race([exited, sleep(6000).then(() => 'still running')]);
  assert.notEqual(code, 'still running', 'the service exits after its cleanup');
  assert.equal(fs.readFileSync(marker, 'utf8'), 'stopped');
});

test('local auth: VM control API roles and run grants', async (t) => {
  const secrets = { ui: 'ui-'.padEnd(43, 'a'), vm: 'vm-'.padEnd(43, 'b') };
  const s = await boot(t, VM, { secrets });
  const get = (headers, route = '/health') => call(s.port, 'GET', route, { headers });
  const spoofed = { host: `127.0.0.1:${s.port}` };
  for (const headers of [{}, spoofed, as('wrong')]) {
    assert.equal((await get(headers)).status, 401);
    assert.equal((await get(headers, '/')).status, 401);
    assert.equal((await get(headers, '/screenshot.png')).status, 401);
    assert.equal((await call(s.port, 'POST', '/shell', { headers, body: { command: 'id' } })).status, 401);
  }
  assert.equal((await get(as(secrets.ui))).status, 200);
  assert.equal((await get(as(secrets.vm))).status, 200);

  const client = as(readText(path.join(s.dir, 'vm-client.token')));
  assert.equal((await get(client)).status, 200);
  assert.equal((await get(client, '/')).status, 403, 'the viewer page carries the VNC password');

  const grant = 'g'.repeat(43);
  assert.equal((await get(as(grant))).status, 401);
  for (const headers of [client, as(secrets.ui)]) {
    assert.equal((await call(s.port, 'POST', '/grants', { headers, body: { token: grant } })).status, 403);
  }
  assert.equal((await call(s.port, 'POST', '/grants', { headers: as(secrets.vm), body: { token: grant } })).status, 200);
  assert.equal((await get(as(grant))).status, 200);
  assert.equal((await get(as(grant), '/')).status, 403);
  assert.equal((await call(s.port, 'POST', '/grants', { headers: as(grant), body: { token: 'h'.repeat(43) } })).status, 403);
  assert.equal((await call(s.port, 'DELETE', '/grants', { headers: as(secrets.vm), body: { token: grant } })).status, 200);
  assert.equal((await get(as(grant))).status, 401);
});

test('local auth: the MCP server sends only the token file it was given', async (t) => {
  const s = await boot(t, VM);
  const status = (tokenFile) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP], {
      env: { ...process.env, PLATFORM_DATA: s.dir, VM_API_URL: `http://127.0.0.1:${s.port}`, ...(tokenFile ? { VM_API_TOKEN_FILE: tokenFile } : {}) },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('error', reject);
    child.on('close', () => resolve(out));
    child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'vm_status', arguments: {} } })}\n`);
  });
  assert.match(await status(null), /container_running/);
  // A revoked run token must not fall back to the client token next to it.
  assert.match(await status(path.join(s.dir, 'revoked.token')), /Not authorised/);
});

test('local auth: a delegated agent run gets a VM-only grant, no launch secrets, and loses the grant afterwards', async (t) => {
  const secrets = { ui: 'ui-'.padEnd(43, 'a'), vm: 'vm-'.padEnd(43, 'b'), vaultKey: Buffer.alloc(32, 7).toString('base64') };
  const vm = await boot(t, VM, { secrets: { ui: secrets.ui, vm: secrets.vm } });

  // Stands in for the Codex CLI: `node exec --json …` runs the file named "exec".
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-fake-codex-'));
  const report = path.join(cwd, 'report.json');
  fs.writeFileSync(path.join(cwd, 'exec'), `
    const fs = require('fs'), http = require('http'), path = require('path');
    const argv = process.argv.join('\\n');
    const file = argv.match(/VM_API_TOKEN_FILE="([^"]+)"/)[1];
    const token = fs.readFileSync(file, 'utf8');
    const ask = (port, method, route, body) => new Promise((done) => {
      const req = http.request({ host: '127.0.0.1', port, path: route, method, agent: false,
        headers: { 'x-autohydra-token': token } }, (res) => { res.resume(); done(res.statusCode); });
      req.end(body);
    });
    (async () => {
      const scratch = argv.match(/MCP_FILES_ROOTS="([^";:]*(?::[^";]*)?)/)[1];
      fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({
        argv, env: JSON.stringify(process.env), token, file, scratch,
        tool: await ask(${vm.port}, 'GET', '/health'),
        viewer: await ask(${vm.port}, 'GET', '/'),
        grants: await ask(${vm.port}, 'POST', '/grants', JSON.stringify({ token: 'x'.repeat(43) })),
        platform: await ask(Number(process.env.PLATFORM_PORT), 'GET', '/api/state'),
      }));
      console.log(JSON.stringify({ type: 'agent_message', item: { type: 'agent_message', text: 'done' } }));
    })();
  `);

  const s = await boot(t, PLATFORM, {
    secrets,
    cwd,
    env: { VM_API_URL: `http://127.0.0.1:${vm.port}`, PLATFORM_CODEX_BIN: process.execPath },
  });
  // After boot's own hook: the platform has this folder as its working directory until it exits.
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const started = await call(s.port, 'POST', '/api/runs', {
    headers: { ...as(secrets.ui), 'content-type': 'application/json' },
    body: { goal: 'check what a delegate can see', provider: 'codex' },
  });
  assert.ok(started.json?.run_id, started.text);
  let run = null;
  for (let i = 0; i < 150; i += 1) {
    run = (await call(s.port, 'GET', `/api/runs/${started.json.run_id}`, { headers: as(secrets.ui) })).json?.run;
    if (run && ['completed', 'failed', 'cancelled', 'capped'].includes(run.status)) break;
    await sleep(200);
  }
  assert.equal(run?.status, 'completed', JSON.stringify(run));

  const seen = readJson(report);
  for (const value of Object.values(secrets)) {
    assert.ok(!seen.env.includes(value), 'a launch secret reached the agent environment');
    assert.ok(!seen.argv.includes(value), 'a launch secret reached the agent argv');
  }
  assert.ok(!seen.env.includes(seen.token) && !seen.argv.includes(seen.token), 'the grant itself is only in its file');
  assert.equal(path.dirname(path.resolve(seen.file)), path.join(s.dir, 'run-grants'), 'the grant file is outside the run folders');
  assert.equal(seen.tool, 200, 'the grant opens the desktop tools');
  assert.equal(seen.viewer, 403, 'but not the viewer page');
  assert.equal(seen.grants, 403, 'or grant management');
  assert.equal(seen.platform, 401, 'or the platform');

  assert.equal(fs.existsSync(seen.file), false, 'the grant file is removed with the run');
  assert.equal((await call(vm.port, 'GET', '/health', { headers: as(seen.token) })).status, 401, 'and the grant is revoked');
});
