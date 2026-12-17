/** Quitting the desktop app force-kills the platform; its batched step saves must be written first. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { flushPlatform } from '../desktop/shell-logic.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// Loaded into the real server: a save delay no test outlasts, and a message that leaves a save pending.
const hooks = `
  export async function load(url, context, next) {
    const result = await next(url, context);
    if (url.endsWith('/platform/store.mjs')) {
      return { ...result, source: String(result.source).replace('saveDelayMs = 400, saveMaxDelayMs = 2000', 'saveDelayMs = 600000, saveMaxDelayMs = 600000') };
    }
    if (url.endsWith('/platform/server.mjs')) {
      return { ...result, source: String(result.source) + \`
launchSecrets.onMessage((message) => {
  if (!message.dirty) return;
  store.data.quitFlushProbe = message.dirty;
  store.saveSoon();
  console.log('probe pending');
});\` };
    }
    return result;
  }`;
const register = `import { register } from 'node:module'; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)});`;

async function killedWithPendingSave(t, { flush }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-quit-'));
  const data = path.join(dir, 'data');
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(register)}`, path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      AUTOHYDRA_SECRETS_STDIN: '1',
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: data,
      PLATFORM_WORKSPACES_ROOT: path.join(dir, 'ws'),
      PLATFORM_NO_VM: '1',
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      VM_API_URL: 'http://127.0.0.1:9',
      FREELLMAPI_DB: path.join(dir, 'none.db'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  t.after(async () => {
    child.kill('SIGKILL');
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  const until = async (text) => {
    for (let n = 0; n < 300 && !output.includes(text); n++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(output.includes(text), `no "${text}" in:\n${output}`);
  };
  child.stdin.write(`${JSON.stringify({ ui: 'u'.repeat(43), vm: 'v'.repeat(43) })}\n`);
  await until('control plane on http');
  child.stdin.write(`${JSON.stringify({ dirty: 'last-step' })}\n`);
  await until('probe pending');
  if (flush) assert.equal(flushPlatform(child, data, 10000), true);
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else child.kill('SIGKILL');
  await exited;
  return JSON.parse(fs.readFileSync(path.join(data, 'platform.json'), 'utf8')).quitFlushProbe;
}

test('a forced kill alone loses a pending save', async (t) => {
  assert.equal(await killedWithPendingSave(t, { flush: false }), undefined);
});

test('the desktop flush request writes it before the forced kill', async (t) => {
  assert.equal(await killedWithPendingSave(t, { flush: true }), 'last-step');
});

test('a platform that does not answer only holds quitting up for the timeout', () => {
  const child = { pid: process.pid, exitCode: null, stdin: { writable: true, write() {} } };
  const began = Date.now();
  assert.equal(flushPlatform(child, os.tmpdir(), 200), false);
  assert.ok(Date.now() - began < 2000);
});
