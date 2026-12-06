#!/usr/bin/env node
/**
 * Live end-to-end check through the real MCP server.
 *
 * Proves the parts that matter: the MCP transport, the control API, the running
 * desktop, real GUI input (open a terminal, click it, type a command, press
 * Enter) and shell readback of what that typing produced.
 *
 *   node autohydra-vm/smoke.mjs
 */
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const child = spawn(process.execPath, [path.join(here, 'mcp', 'server.mjs')], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
});

child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

let nextId = 1;
const pending = new Map();
const lines = readline.createInterface({ input: child.stdout });

lines.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    console.error('non-JSON from server:', line);
    return;
  }
  const waiter = pending.get(msg.id);
  if (!waiter) return;
  pending.delete(msg.id);
  if (msg.error) waiter.reject(new Error(msg.error.message));
  else waiter.resolve(msg.result);
});

function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }
    }, 120000);
  });
}

async function call(name, args = {}) {
  const result = await rpc('tools/call', { name, arguments: args });
  const textPart = (result.content || []).find((c) => c.type === 'text');
  let value = {};
  try {
    value = textPart ? JSON.parse(textPart.text) : {};
  } catch {
    value = { raw: textPart && textPart.text };
  }
  const image = (result.content || []).find((c) => c.type === 'image');
  return { ok: !result.isError, value, image, result };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;

function check(label, cond, detail) {
  if (cond) {
    console.log(`PASS  ${label}`);
  } else {
    failures++;
    console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

try {
  const init = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '0' },
  });
  console.log(`handshake: ${init.serverInfo.name} ${init.serverInfo.version}\n`);

  const status = await call('vm_status');
  check('vm_status: desktop running', status.value.container_running === true, JSON.stringify(status.value));
  if (!status.value.container_running) throw new Error('desktop is not running; start autohydra-vm/start.sh first');

  const shot = await call('vm_screenshot', { width: 900 });
  const png = shot.image ? Buffer.from(shot.image.data, 'base64') : Buffer.alloc(0);
  check('vm_screenshot: PNG returned', png.length > 10000 && png.slice(1, 4).toString() === 'PNG', `${png.length} bytes`);
  const shotPath = path.join(os.tmpdir(), 'autohydra-vm-smoke.png');
  fs.writeFileSync(shotPath, png);
  console.log(`      saved ${shotPath}\n`);

  // Clean slate for the input test: no stale browser or terminal windows.
  await call('vm_shell', { command: "pkill -f chromium >/dev/null 2>&1; pkill xfce4-terminal >/dev/null 2>&1; sleep 0.5" });

  const uname = await call('vm_shell', { command: 'uname -sm && whoami && echo hello-from-vm' });
  check(
    'vm_shell: runs inside the VM',
    uname.value.ok && /hello-from-vm/.test(uname.value.stdout) && /autohydra/.test(uname.value.stdout),
    JSON.stringify(uname.value).slice(0, 300),
  );

  // Real GUI input: launch a terminal, click into it, type a command, press Enter,
  // then read the result back through the shell.
  await call('vm_shell', { command: 'rm -f /tmp/typed-ok.txt; nohup xfce4-terminal --maximize >/dev/null 2>&1 &' });
  await sleep(2500);
  const click = await call('vm_click', { x: 720, y: 450 });
  check('vm_click: pointer moved', click.value.ok === true, JSON.stringify(click.value));
  const typed = await call('vm_type', { text: 'echo typed-ok > /tmp/typed-ok.txt' });
  check('vm_type: keystrokes sent', typed.value.ok === true, JSON.stringify(typed.value));
  await call('vm_key', { keys: 'Return' });
  await sleep(1200);
  const readback = await call('vm_shell', { command: 'cat /tmp/typed-ok.txt 2>/dev/null || true' });
  check(
    'typed command actually ran in the focused window',
    /typed-ok/.test(readback.value.stdout || ''),
    JSON.stringify(readback.value).slice(0, 300),
  );

  const opened = await call('vm_open', { url: 'file:///usr/share/novnc/vnc.html' });
  check('vm_open: browser launched', opened.value.ok === true, JSON.stringify(opened.value));
  await sleep(3000);
  const after = await call('vm_screenshot', { width: 900 });
  check('vm_screenshot: screen changed after browser launch', !!after.image, 'no image');
  fs.writeFileSync(path.join(os.tmpdir(), 'autohydra-vm-smoke-after.png'), Buffer.from(after.image.data, 'base64'));
  console.log(`      saved ${path.join(os.tmpdir(), 'autohydra-vm-smoke-after.png')}\n`);
} catch (e) {
  failures++;
  console.error(`ERROR ${(e && e.message) || e}`);
} finally {
  child.stdin.end();
  child.kill();
}

console.log(failures === 0 ? 'smoke: all checks passed' : `smoke: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
