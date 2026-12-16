import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { foreignRequest } from './request-guard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const check = (method, headers) => foreignRequest({ method, headers });

test('request guard: loopback clients and the dashboard itself pass', () => {
  const host = '127.0.0.1:8791';
  assert.equal(check('POST', { host }), '');
  assert.equal(check('GET', { host: 'localhost:8791' }), '');
  assert.equal(check('GET', { host, 'sec-fetch-site': 'none' }), '');
  assert.equal(check('POST', { host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }), '');
  assert.equal(check('GET', { host: '127.0.0.1:8790', 'sec-fetch-site': 'same-site' }), '');
});

test('request guard: other sites, other origins and rebound names are refused', () => {
  const host = '127.0.0.1:8791';
  assert.ok(check('POST', { host, origin: 'https://evil.example' }));
  assert.ok(check('POST', { host, origin: 'null' }));
  assert.ok(check('POST', { host, origin: 'http://127.0.0.1:3000' }));
  assert.ok(check('GET', { host, 'sec-fetch-site': 'cross-site' }));
  assert.ok(check('POST', { host, 'sec-fetch-site': 'same-site' }));
  assert.ok(check('GET', { host: 'attacker.example:8791' }));
  assert.ok(check('GET', { host: '127.0.0.1.attacker.example' }));
  assert.ok(check('GET', {}));
});

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function send(port, method, pathname, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function withServer(script, env, fn) {
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio: 'ignore' });
  try {
    const port = Number(env.PLATFORM_PORT || env.VM_API_PORT);
    for (let i = 0; ; i += 1) {
      try {
        await send(port, 'GET', '/not-a-route');
        break;
      } catch (error) {
        if (i > 100) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    await fn(port);
  } finally {
    child.kill();
    await new Promise((resolve) => (child.exitCode !== null || child.signalCode ? resolve() : child.once('exit', resolve)));
  }
}

test('request guard: the platform refuses a script created from a web page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-guard-'));
  const env = {
    PLATFORM_PORT: String(await freePort()),
    PLATFORM_DATA: path.join(dir, 'data'),
    PLATFORM_WORKSPACES_ROOT: path.join(dir, 'workspaces'),
    PLATFORM_NO_VM: '1',
    PLATFORM_AUTOSTART_DOCKER: '0',
  };
  try {
    await withServer(path.join(here, 'server.mjs'), env, async (port) => {
      const evil = { origin: 'https://evil.example', 'content-type': 'text/plain' };
      const script = JSON.stringify({ name: 'x', doc: 'x', runtime: 'bash', code: 'true', scopes: { machine: true } });
      assert.equal(await send(port, 'POST', '/api/settings/scripts-risk-ack', evil, '{}'), 403);
      assert.equal(await send(port, 'POST', '/api/scripts', evil, script), 403);
      assert.equal(await send(port, 'GET', '/api/state', { host: `attacker.example:${port}` }), 403);
      const { ui } = JSON.parse(fs.readFileSync(path.join(env.PLATFORM_DATA, 'local-auth.json'), 'utf8'));
      assert.equal(await send(port, 'GET', '/api/state', { 'x-autohydra-token': ui }), 200);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('request guard: the VM control API refuses a shell call from a web page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-guard-vm-'));
  const env = {
    VM_API_PORT: String(await freePort()),
    VM_CONTAINER: 'autohydra-guard-test-absent',
    PLATFORM_DATA: dir,
  };
  try {
  await withServer(path.join(here, '..', 'server', 'server.mjs'), env, async (port) => {
    const { ui } = JSON.parse(fs.readFileSync(path.join(dir, 'local-auth.json'), 'utf8'));
    const body = JSON.stringify({ command: 'id' });
    assert.equal(await send(port, 'POST', '/shell', { origin: 'https://evil.example' }, body), 403);
    assert.equal(await send(port, 'GET', '/', { host: `attacker.example:${port}` }), 403);
    // No such container: the request is let through to the route, which says so.
    assert.equal(await send(port, 'POST', '/shell', { 'x-autohydra-token': ui }, body), 503);
  });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
