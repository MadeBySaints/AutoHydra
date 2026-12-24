#!/usr/bin/env node
/**
 * stdio MCP server exposing the autohydra-vm desktop as tools.
 *
 * The desktop lives in Docker; this process only speaks to the host control API
 * (autohydra-vm/server/server.mjs) over 127.0.0.1. Nothing here needs a model
 * provider, an account, or the network.
 */
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Ships beside this folder in the packaged app too (desktop extraResources).
import { SHOT, toScreen } from '../platform/screen.mjs';
import { permissionLabel } from '../platform/permissions.mjs';
import { isInsideReal } from '../platform/secret-guard.mjs';

function dataDirs() {
  return [
    process.env.PLATFORM_DATA,
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'platform', 'data'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'AutoHydra', 'data'),
  ].filter(Boolean);
}

/** The VM control API for this launch: env first, then the desktop app's ports file, then 8790. */
function vmApiOrigin() {
  if (process.env.VM_API_URL) return process.env.VM_API_URL.replace(/\/$/, '');
  for (const dir of dataDirs()) {
    try {
      const ports = JSON.parse(fs.readFileSync(path.join(dir, 'service-ports.json'), 'utf8'));
      const port = Number(ports.vm);
      if (Number.isInteger(port) && port > 0 && port < 65536) return `http://127.0.0.1:${port}`;
    } catch {
      /* try the next data folder */
    }
  }
  return 'http://127.0.0.1:8790';
}

let API = vmApiOrigin();
function refreshApi() {
  API = vmApiOrigin();
  return API;
}
const SERVER_INFO = { name: 'autohydra-vm', version: '0.52.0' };
const LATEST_PROTOCOL = '2025-06-18';
const SUPPORTED = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const PROTO_RE = /^\d{4}-\d{2}-\d{2}$/;

function log(line) {
  try {
    process.stderr.write(`[autohydra-vm] ${line}\n`);
  } catch {
    /* stderr closed */
  }
}

function send(msg) {
  if (!msg) return;
  try {
    process.stdout.write(JSON.stringify(msg) + '\n');
  } catch {
    /* client closed the pipe */
  }
}

const isPoint = (x, y) => [x, y].every((n) => n != null && n !== '' && Number.isFinite(Number(n)));

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

const TOOLS = [
  {
    name: 'vm_status',
    description:
      'Check whether the local virtual computer is running, plus its viewer URL. Call this first; every other tool ' +
      'returns a setup hint when the container is down.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'vm_screenshot',
    description:
      'Capture the current desktop as a 1280x800 PNG image. Returns the image itself, so you can see the screen before ' +
      'clicking; vm_click and vm_scroll take pixel coordinates of this image. This is a real X11 desktop, not a mock.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'vm_click',
    description:
      'Move the real mouse pointer to (x, y) and click. Coordinates are pixels of the 1280x800 vm_screenshot image, ' +
      'from its top-left corner.',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'integer', minimum: 0, maximum: SHOT.width - 1 },
        y: { type: 'integer', minimum: 0, maximum: SHOT.height - 1 },
        button: { type: 'integer', enum: [1, 2, 3], description: '1 left, 2 middle, 3 right (default 1).' },
        click_count: { type: 'integer', minimum: 1, maximum: 3, description: '1 single, 2 double (default 1).' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'vm_type',
    description: 'Type text into the focused window with real key events. Use vm_click first to focus a field.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Literal text to type (up to 20000 chars).' },
        press_enter: { type: 'boolean', description: 'Press Enter after typing (default false).' },
      },
      required: ['text'],
    },
  },
  {
    name: 'vm_key',
    description: 'Press a key or chord, e.g. "Return", "Escape", "ctrl+l", "alt+F4", "super".',
    inputSchema: {
      type: 'object',
      properties: { keys: { type: 'string', description: 'xdotool key combo.' } },
      required: ['keys'],
    },
  },
  {
    name: 'vm_scroll',
    description: 'Scroll the focused window with the mouse wheel. Positive scrolls down, negative up.',
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'integer', minimum: -30, maximum: 30, description: 'Wheel steps (default 3).' },
        x: { type: 'integer', description: 'Optional pointer x before scrolling, in pixels of the 1280x800 screenshot.' },
        y: { type: 'integer', description: 'Optional pointer y before scrolling, in pixels of the 1280x800 screenshot.' },
      },
    },
  },
  {
    name: 'vm_shell',
    description:
      'Run a shell command inside the virtual computer (as user autohydra, working dir /home/autohydra). Use it to ' +
      'install packages, move files, read logs or drive CLI tools; use vm_screenshot + vm_click for GUI work.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Bash command line, run with `bash -lc`.' },
        timeout_seconds: { type: 'integer', minimum: 1, maximum: 120, description: 'Default 30.' },
      },
      required: ['command'],
    },
  },
  {
    name: 'vm_open',
    description: 'Open a URL in the virtual computer\u2019s browser (chromium), e.g. a local file or a website.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'http://, https:// or file:// URL.' } },
      required: ['url'],
    },
  },
  {
    name: 'list_files',
    description: 'List a folder inside this run \u2014 its own scratch folder or its workspace.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Folder to list.' } },
      required: ['path'],
    },
  },
  {
    name: 'read_file',
    description: 'Read a UTF-8 text file inside this run (scratch folder or workspace).',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file inside this run (scratch folder or workspace).',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'replace_in_file',
    description: 'Replace an exact string in a file inside this run (scratch folder or workspace).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        find: { type: 'string' },
        replace: { type: 'string' },
        all: { type: 'boolean', description: 'Replace every occurrence; default false.' },
      },
      required: ['path', 'find', 'replace'],
    },
  },
];

const INSTRUCTIONS =
  'Tools for driving a real Linux desktop running in a local container: an XFCE session with Chromium, a ' +
  'terminal and normal desktop apps. Take vm_screenshot before acting so you click the right place, then vm_click / ' +
  'vm_type / vm_key. vm_screenshot is 1280x800, and every coordinate you give is a pixel of that image. Use vm_shell for files and CLI work. The viewer URL from vm_status opens the same screen in a ' +
  'browser. Everything is local: the container has no model key, no accounts and no access to the host filesystem.';

// A delegated run is told which token file is its own and uses nothing else.
// A client you registered yourself uses the VM-only token AutoHydra leaves in
// its data folder. Read per call: both change between launches.
function tokenFiles() {
  if (process.env.VM_API_TOKEN_FILE !== undefined) return [process.env.VM_API_TOKEN_FILE];
  const here = path.dirname(fileURLToPath(import.meta.url));
  return [
    process.env.PLATFORM_DATA,
    path.join(here, '..', 'platform', 'data'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'AutoHydra', 'data'),
  ].filter(Boolean).map((dir) => path.join(dir, 'vm-client.token'));
}

function readTokens() {
  const tokens = [];
  for (const file of tokenFiles()) {
    try {
      const token = fs.readFileSync(file, 'utf8').trim();
      if (token) tokens.push(token);
    } catch {
      /* not this one */
    }
  }
  return tokens;
}

async function authedFetch(url, init) {
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
  const tokens = loopback ? readTokens() : [];
  let res = null;
  for (const token of tokens.length ? tokens : ['']) {
    res = await fetch(url, {
      ...init,
      headers: { ...init?.headers, ...(token ? { 'x-autohydra-token': token } : {}) },
      redirect: 'error',
      signal: AbortSignal.timeout(130000),
    });
    if (res.status !== 401) break;
  }
  return res;
}

async function api(path, init) {
  try {
    const res = await authedFetch(`${refreshApi()}${path}`, init);
    const type = res.headers.get('content-type') || '';
    if (type.startsWith('image/')) {
      const buf = Buffer.from(await res.arrayBuffer());
      return { ok: res.ok, status: res.status, image: buf };
    }
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok && json.ok !== false, status: res.status, json };
  } catch (e) {
    return {
      ok: false,
      error: `Cannot reach the VM control API at ${API}. Start it with \`bash autohydra-vm/start.sh\`.`,
      detail: (e && e.message) || String(e),
    };
  }
}

// The file tools may only touch the folders the platform passed in: the run's
// scratch folder and its workspace. Anything else is refused, so a delegate can
// never wander into the user's own files through the MCP server.
const ROOTS = String(process.env.MCP_FILES_ROOTS || '')
  .split(path.delimiter)
  .map((entry) => entry.trim())
  .filter(Boolean)
  .map((entry) => path.resolve(entry));

function inRoots(target) {
  const wanted = path.resolve(String(target || ''));
  // Compare real paths, so a symlink, junction or ".." inside a root cannot
  // step outside it to the user's files.
  const root = ROOTS.find((base) => isInsideReal(base, wanted));
  if (!root) {
    throw new Error(`That path is outside this run's folders (${ROOTS.join(', ') || 'none set'}).`);
  }
  return wanted;
}

// Per-agent permissions passed by the platform for a delegated run. Base64 keeps
// the JSON safe inside Codex's -c overrides. Tools without an action here
// (vm_status, vm_screenshot) stay open like before.
function loadPermissions() {
  const raw = process.env.MCP_PERMISSIONS_B64
    ? Buffer.from(process.env.MCP_PERMISSIONS_B64, 'base64').toString('utf8')
    : (process.env.MCP_PERMISSIONS || '');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { __invalid: true };
  } catch {
    // The platform always sends valid JSON. If the value is present but
    // unreadable, fail closed for gated tools instead of allowing everything.
    return { __invalid: true };
  }
}
const PERMISSIONS = loadPermissions();
const TOOL_ACTIONS = {
  list_files: 'read_workspace',
  read_file: 'read_workspace',
  write_file: 'write_workspace',
  replace_in_file: 'write_workspace',
  vm_shell: 'shell_vm',
  vm_open: 'vm_open',
  vm_click: 'vm_input',
  vm_type: 'vm_input',
  vm_key: 'vm_input',
  vm_scroll: 'vm_input',
};

function permissionRefusal(name) {
  const action = TOOL_ACTIONS[name];
  if (!action) return '';
  if (PERMISSIONS.__invalid) {
    return `This run's permissions could not be read, so ${name} is unavailable.`;
  }
  const mode = PERMISSIONS[action];
  if (mode !== 'block' && mode !== 'ask') return '';
  const label = permissionLabel(action);
  if (mode === 'block') {
    return `This agent's permission for "${label}" is set to Never, so ${name} is unavailable. Ask the user to change it under Agents → Permissions.`;
  }
  return `This agent's permission for "${label}" is set to Ask me, but this delegate CLI cannot pause for approval, so ${name} is unavailable. Change it to Allow automatically or Never under Agents → Permissions.`;
}

const IMPLS = {
  async list_files(args) {
    const dir = inRoots(args.path);
    const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 500).map((entry) => ({
      name: entry.name,
      dir: entry.isDirectory(),
      bytes: entry.isDirectory() ? 0 : (() => { try { return fs.statSync(path.join(dir, entry.name)).size; } catch { return 0; } })(),
    }));
    return { ok: true, path: dir, entries };
  },

  async read_file(args) {
    const file = inRoots(args.path);
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error('That is not a file.');
    if (stat.size > 2 * 1024 * 1024) throw new Error('File is too large to read here (max 2 MB).');
    return { ok: true, path: file, text: fs.readFileSync(file, 'utf8').slice(0, 120000) };
  },

  async write_file(args) {
    const file = inRoots(args.path);
    const content = String(args.content ?? '');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    return { ok: true, path: file, bytes: Buffer.byteLength(content) };
  },

  async replace_in_file(args) {
    const file = inRoots(args.path);
    const find = String(args.find ?? '');
    const replace = String(args.replace ?? '');
    if (!find) throw new Error('`find` is required.');
    const existing = fs.readFileSync(file, 'utf8');
    if (!existing.includes(find)) throw new Error('`find` was not found in the file.');
    const content = args.all ? existing.split(find).join(replace) : existing.replace(find, replace);
    fs.writeFileSync(file, content, 'utf8');
    return { ok: true, path: file, replacements: args.all ? existing.split(find).length - 1 : 1 };
  },

  async vm_status() {
    const got = await api('/health');
    if (got.json) return got.json;
    return { ok: false, error: got.error, detail: got.detail };
  },

  async vm_screenshot() {
    const got = await api(`/screenshot.png?width=${SHOT.width}`);
    if (!got.ok || !got.image) return { ok: false, ...(got.json || {}), error: got.json?.error || got.error };
    return { ok: true, image: got.image, mimeType: 'image/png', width: SHOT.width, height: SHOT.height };
  },

  async vm_click(args) {
    if (!isPoint(args.x, args.y)) return { ok: false, error: '`x` and `y` are required numbers.' };
    const got = await api('/click', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...args, ...toScreen(args.x, args.y) }),
    });
    if (!got.json) return { ok: false, error: got.error };
    // Answer in the space the model asked in, not in desktop pixels.
    return got.ok ? { ...got.json, x: Number(args.x), y: Number(args.y) } : got.json;
  },

  async vm_type(args) {
    const got = await api('/type', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    return got.json || { ok: false, error: got.error };
  },

  async vm_key(args) {
    const got = await api('/key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    return got.json || { ok: false, error: got.error };
  },

  async vm_scroll(args) {
    const point = isPoint(args.x, args.y) ? toScreen(args.x, args.y) : {};
    const got = await api('/scroll', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...args, ...point }),
    });
    return got.json || { ok: false, error: got.error };
  },

  async vm_shell(args) {
    const got = await api('/shell', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    return got.json || { ok: false, error: got.error };
  },

  async vm_open(args) {
    const got = await api('/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    return got.json || { ok: false, error: got.error };
  },
};

function toolResult(id, value) {
  const content = [];
  if (value && value.image) {
    content.push({ type: 'image', data: value.image.toString('base64'), mimeType: value.mimeType || 'image/png' });
    content.push({ type: 'text', text: JSON.stringify({ ok: value.ok !== false, width: value.width, height: value.height }, null, 2) });
  } else {
    content.push({ type: 'text', text: JSON.stringify(value, null, 2) });
  }
  return ok(id, { content, isError: value && value.ok === false });
}

async function dispatch(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return null;
  const method = msg.method;
  const id = msg.id;
  const isNotification = id == null;

  try {
    if (method === 'initialize') {
      const want = String((msg.params && msg.params.protocolVersion) || '');
      const protocolVersion = SUPPORTED.has(want) || PROTO_RE.test(want) ? want : LATEST_PROTOCOL;
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;
    if (method === 'ping') return isNotification ? null : ok(id, {});
    if (method === 'tools/list') return ok(id, { tools: TOOLS });
    if (method === 'tools/call') {
      const name = String((msg.params && msg.params.name) || '');
      const args = (msg.params && msg.params.arguments) || {};
      const impl = IMPLS[name];
      if (!impl) return toolResult(id, { ok: false, error: `Unknown tool: ${name}` });
      const refusal = permissionRefusal(name);
      if (refusal) return toolResult(id, { ok: false, error: refusal });
      // A refusal is a tool result the model can read and adapt to, never a
      // protocol error that aborts the call.
      const value = await impl(args).catch((e) => ({ ok: false, error: (e && e.message) || String(e) }));
      return toolResult(id, value);
    }
    if (isNotification) return null;
    return fail(id, -32601, `Method not found: ${method}`);
  } catch (e) {
    const message = (e && e.message) || String(e);
    log(`dispatch error: ${message}`);
    return isNotification ? null : fail(id, -32603, message);
  }
}

const rl = readline.createInterface({ input: process.stdin });
let chain = Promise.resolve();
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  chain = chain
    .then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        log('ignored a non-JSON line on stdin');
        return;
      }
      send(await dispatch(msg));
    })
    .catch((e) => log(`line failed: ${(e && e.message) || e}`));
});

rl.on('close', () => {
  chain.finally(() => {
    log('stdin closed, exiting');
    process.exit(0);
  });
});

process.stdout.on('error', (e) => {
  if (e && e.code === 'EPIPE') process.exit(0);
});

log(`ready (api ${API})`);
