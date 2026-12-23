/**
 * Workspaces, file tools and shell scopes.
 *
 * A workspace is a real directory on the host. Agents get two views of it:
 *   /workspace/...            read-write
 *   /context/<name>/...       read-only directories attached to the workspace
 *
 * File tools enforce those boundaries with realpath checks. Workspace shell
 * commands run in a small, reused Docker container whose only host mounts are
 * the workspace (rw) and the read-only context directories. Machine-scope host
 * commands are executed by the platform only after a user approval.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

export const SANDBOX_IMAGE = process.env.PLATFORM_SANDBOX_IMAGE || 'autohydra-vm:latest';
export const WORKSPACE_ROOT = '/workspace';
export const CONTEXT_ROOT = '/context';

const MAX_READ = 1024 * 1024;
const MAX_WRITE = 2 * 1024 * 1024;
const MAX_LIST = 500;
const MAX_OUTPUT = 100000;

export function slugify(value, fallback = 'item') {
  const out = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return out || fallback;
}

function lower(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

export function isInside(root, target) {
  const r = lower(path.resolve(root));
  const t = lower(path.resolve(target));
  const rel = path.relative(r, t);
  if (!rel) return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

export function samePath(a, b) {
  return lower(path.resolve(a)) === lower(path.resolve(b));
}

function realOrResolve(value) {
  try {
    return fs.realpathSync.native(value);
  } catch {
    return path.resolve(value);
  }
}

function nearestExisting(value) {
  let current = path.resolve(value);
  for (;;) {
    if (fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

function assertContained(root, target, { write = false } = {}) {
  const realRoot = realOrResolve(root);
  const anchor = nearestExisting(target);
  const realAnchor = realOrResolve(anchor);
  if (!isInside(realRoot, realAnchor)) {
    throw Object.assign(new Error('Path escapes the workspace.'), { status: 400 });
  }
  if (write && fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
    throw Object.assign(new Error('Symbolic links are not allowed for writes.'), { status: 400 });
  }
}

function cleanDirList(input) {
  if (!Array.isArray(input)) return [];
  return input
    .map((item) => {
      if (typeof item === 'string') return { name: path.basename(item), hostPath: item };
      return { name: item?.name || '', hostPath: item?.hostPath || item?.path || '' };
    })
    .filter((item) => String(item.hostPath || '').trim());
}

/** Validate and normalize a workspace record. Throws a 400 on bad input. */
export function validateWorkspaceInput(input = {}, { defaultRoot } = {}) {
  const name = String(input.name ?? '').trim();
  if (!name) throw Object.assign(new Error('`name` is required.'), { status: 400 });
  if (name.length > 80) throw Object.assign(new Error('`name` is limited to 80 characters.'), { status: 400 });

  const rawHost = String(input.hostPath ?? '').trim();
  let hostPath = rawHost ? path.resolve(rawHost) : '';
  if (!hostPath && defaultRoot) hostPath = path.resolve(defaultRoot, slugify(name));
  if (!hostPath) throw Object.assign(new Error('`hostPath` is required.'), { status: 400 });
  if (!path.isAbsolute(hostPath)) throw Object.assign(new Error('`hostPath` must be absolute.'), { status: 400 });

  const parsed = path.parse(hostPath);
  if (samePath(hostPath, parsed.root)) {
    throw Object.assign(new Error('A workspace cannot be a drive root.'), { status: 400 });
  }
  if (samePath(hostPath, os.homedir())) {
    throw Object.assign(new Error('A workspace cannot be your home directory itself; choose a folder inside it.'), { status: 400 });
  }

  fs.mkdirSync(hostPath, { recursive: true });
  const stat = fs.statSync(hostPath);
  if (!stat.isDirectory()) throw Object.assign(new Error('`hostPath` must be a directory.'), { status: 400 });
  hostPath = realOrResolve(hostPath);

  const dirs = cleanDirList(input.readOnlyDirs);
  const used = new Set();
  const readOnlyDirs = [];
  for (const item of dirs) {
    const raw = String(item.hostPath || '').trim();
    if (!path.isAbsolute(raw)) {
      throw Object.assign(new Error(`Read-only directory must be absolute: ${raw}`), { status: 400 });
    }
    const resolved = path.resolve(raw);
    if (!fs.existsSync(resolved)) {
      throw Object.assign(new Error(`Read-only directory does not exist: ${resolved}`), { status: 400 });
    }
    if (!fs.statSync(resolved).isDirectory()) {
      throw Object.assign(new Error(`Read-only path is not a directory: ${resolved}`), { status: 400 });
    }
    const real = realOrResolve(resolved);
    if (isInside(hostPath, real) || samePath(hostPath, real)) {
      throw Object.assign(new Error('Read-only directories must be outside the workspace.'), { status: 400 });
    }
    if (readOnlyDirs.some((d) => samePath(d.hostPath, real))) continue;

    const base = slugify(item.name || path.basename(real), 'context');
    let slug = base;
    let n = 2;
    while (used.has(slug)) slug = `${base}-${n++}`;
    used.add(slug);
    readOnlyDirs.push({ name: String(item.name || path.basename(real)).trim() || path.basename(real), slug, hostPath: real });
  }

  return { name, hostPath, readOnlyDirs };
}

function contextRoots(workspace) {
  return Array.isArray(workspace?.readOnlyDirs) ? workspace.readOnlyDirs : [];
}

/**
 * Resolve a virtual path (/workspace/... or /context/<name>/...) to a host
 * path. In machine scope, absolute host paths are also accepted.
 */
export function resolveToolPath(workspace, virtualPath, { write = false, allowAbsolute = false } = {}) {
  const raw = String(virtualPath ?? '').trim();
  if (!raw) throw Object.assign(new Error('`path` is required.'), { status: 400 });
  const normalized = raw.replace(/\\/g, '/');

  if (normalized === WORKSPACE_ROOT || normalized.startsWith(`${WORKSPACE_ROOT}/`)) {
    if (!workspace) throw Object.assign(new Error('No workspace is assigned to this agent.'), { status: 400 });
    const rel = normalized.slice(WORKSPACE_ROOT.length).replace(/^\/+/, '');
    const hostPath = path.resolve(workspace.hostPath, rel);
    if (!isInside(workspace.hostPath, hostPath)) {
      throw Object.assign(new Error('Path escapes the workspace.'), { status: 400 });
    }
    assertContained(workspace.hostPath, hostPath, { write });
    return { hostPath, root: workspace.hostPath, readOnly: false, virtual: normalized };
  }

  if (normalized === CONTEXT_ROOT || normalized.startsWith(`${CONTEXT_ROOT}/`)) {
    if (!workspace) throw Object.assign(new Error('No workspace is assigned to this agent.'), { status: 400 });
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length === 1) return { contextRoot: true, virtual: normalized };
    const slug = parts[1];
    const ctx = contextRoots(workspace).find((d) => d.slug === slug || d.name === slug);
    if (!ctx) throw Object.assign(new Error(`Unknown context directory: ${slug}`), { status: 400 });
    if (write) throw Object.assign(new Error('Context directories are read-only.'), { status: 400 });
    const rel = parts.slice(2).join('/');
    const hostPath = path.resolve(ctx.hostPath, rel);
    if (!isInside(ctx.hostPath, hostPath)) {
      throw Object.assign(new Error('Path escapes the context directory.'), { status: 400 });
    }
    assertContained(ctx.hostPath, hostPath, { write });
    return { hostPath, root: ctx.hostPath, readOnly: true, virtual: normalized };
  }

  if (allowAbsolute && path.isAbsolute(raw)) {
    const hostPath = path.resolve(raw);
    return { hostPath, root: null, readOnly: false, virtual: raw, absolute: true };
  }

  throw Object.assign(
    new Error('Paths must start with /workspace or /context/<name>' + (allowAbsolute ? ', or be absolute.' : '.')),
    { status: 400 },
  );
}

function virtualJoin(base, name) {
  return `${base.replace(/\/$/, '')}/${name}`.replace(/\/+/g, '/');
}

export async function listDir(workspace, virtualPath) {
  const resolved = resolveToolPath(workspace, virtualPath);
  if (resolved.contextRoot) {
    return {
      ok: true,
      path: CONTEXT_ROOT,
      read_only: true,
      entries: contextRoots(workspace).map((d) => ({ name: d.name, type: 'dir', path: virtualJoin(CONTEXT_ROOT, d.slug), read_only: true })),
    };
  }
  const stat = await fsp.stat(resolved.hostPath);
  if (!stat.isDirectory()) {
    return { ok: true, path: resolved.virtual, type: 'file', bytes: stat.size, read_only: resolved.readOnly };
  }
  const entries = await fsp.readdir(resolved.hostPath, { withFileTypes: true });
  const out = [];
  for (const entry of entries.slice(0, MAX_LIST)) {
    let size;
    try {
      size = (await fsp.stat(path.join(resolved.hostPath, entry.name))).size;
    } catch {
      size = undefined;
    }
    out.push({
      name: entry.name,
      type: entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? 'symlink' : 'file',
      path: virtualJoin(resolved.virtual, entry.name),
      bytes: size,
      read_only: resolved.readOnly,
    });
  }
  out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  return { ok: true, path: resolved.virtual, read_only: resolved.readOnly, entries: out, truncated: entries.length > MAX_LIST };
}

export async function readTextFile(workspace, virtualPath) {
  const resolved = resolveToolPath(workspace, virtualPath);
  if (resolved.contextRoot) throw Object.assign(new Error('Choose a file inside a context directory.'), { status: 400 });
  const stat = await fsp.stat(resolved.hostPath);
  if (stat.isDirectory()) throw Object.assign(new Error('That is a directory; use list_files.'), { status: 400 });
  if (stat.size > MAX_READ) throw Object.assign(new Error(`File is too large (${stat.size} bytes, max ${MAX_READ}).`), { status: 400 });
  const content = await fsp.readFile(resolved.hostPath, 'utf8');
  return { ok: true, path: resolved.virtual, read_only: resolved.readOnly, bytes: stat.size, content };
}

export async function writeTextFile(workspace, virtualPath, content) {
  const text = String(content ?? '');
  if (Buffer.byteLength(text) > MAX_WRITE) throw Object.assign(new Error(`Content is too large (max ${MAX_WRITE} bytes).`), { status: 400 });
  const resolved = resolveToolPath(workspace, virtualPath, { write: true });
  if (resolved.readOnly) throw Object.assign(new Error('Context directories are read-only.'), { status: 400 });
  if (resolved.contextRoot) throw Object.assign(new Error('Choose a file inside /workspace or a context directory.'), { status: 400 });
  const parent = path.dirname(resolved.hostPath);
  assertContained(workspace.hostPath, parent, { write: true });
  await fsp.mkdir(parent, { recursive: true });
  await fsp.writeFile(resolved.hostPath, text, 'utf8');
  return { ok: true, path: resolved.virtual, bytes: Buffer.byteLength(text) };
}

export async function replaceInFile(workspace, virtualPath, find, replace, all = false) {
  if (!find) throw Object.assign(new Error('`find` is required.'), { status: 400 });
  const read = await readTextFile(workspace, virtualPath);
  if (read.read_only) throw Object.assign(new Error('Context directories are read-only.'), { status: 400 });
  if (!read.content.includes(find)) throw Object.assign(new Error('`find` was not found in the file.'), { status: 400 });
  const content = all ? read.content.split(find).join(String(replace ?? '')) : read.content.replace(find, String(replace ?? ''));
  const wrote = await writeTextFile(workspace, virtualPath, content);
  return { ...wrote, replacements: all ? read.content.split(find).length - 1 : 1 };
}

export async function listHostPath(hostPath) {
  const resolved = path.resolve(String(hostPath || ''));
  const stat = await fsp.stat(resolved);
  if (!stat.isDirectory()) return { ok: true, path: resolved, type: 'file', bytes: stat.size };
  const entries = await fsp.readdir(resolved, { withFileTypes: true });
  const out = [];
  for (const entry of entries.slice(0, MAX_LIST)) {
    let size;
    try {
      size = (await fsp.stat(path.join(resolved, entry.name))).size;
    } catch {
      size = undefined;
    }
    out.push({ name: entry.name, type: entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? 'symlink' : 'file', path: path.join(resolved, entry.name), bytes: size });
  }
  return { ok: true, path: resolved, entries: out, truncated: entries.length > MAX_LIST };
}

export async function readHostText(hostPath) {
  const resolved = path.resolve(String(hostPath || ''));
  const stat = await fsp.stat(resolved);
  if (stat.isDirectory()) throw Object.assign(new Error('That is a directory; use list_files.'), { status: 400 });
  if (stat.size > MAX_READ) throw Object.assign(new Error(`File is too large (${stat.size} bytes, max ${MAX_READ}).`), { status: 400 });
  const content = await fsp.readFile(resolved, 'utf8');
  return { ok: true, path: resolved, bytes: stat.size, content };
}

export async function writeHostText(hostPath, content) {
  const resolved = path.resolve(String(hostPath || ''));
  const text = String(content ?? '');
  if (Buffer.byteLength(text) > MAX_WRITE) throw Object.assign(new Error(`Content is too large (max ${MAX_WRITE} bytes).`), { status: 400 });
  await fsp.mkdir(path.dirname(resolved), { recursive: true });
  await fsp.writeFile(resolved, text, 'utf8');
  return { ok: true, path: resolved, bytes: Buffer.byteLength(text) };
}

/* ------------------------------- sandbox -------------------------------- */

const dockerPromises = new Map();

function docker(args, { timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('docker', args, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* gone */
      }
      finish(124);
    }, timeout);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      stderr += String(e && e.message ? e.message : e);
      finish(-1);
    });
    child.on('close', (code) => finish(code == null ? -1 : code));
  });
}

function mountArg(source, target, readOnly = false) {
  const normalized = String(source).replace(/\\/g, '/').replace(/"/g, '');
  return `type=bind,source=${normalized},target=${target}${readOnly ? ',readonly' : ''}`;
}

function sandboxName(workspace) {
  return `autohydra-ws-${workspace.id}`.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 60);
}

function mountsHash(workspace) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ root: workspace.hostPath, context: contextRoots(workspace).map((d) => [d.slug, d.hostPath]) }))
    .digest('hex')
    .slice(0, 16);
}

async function createSandbox(workspace) {
  const name = sandboxName(workspace);
  const hash = mountsHash(workspace);
  const inspected = await docker(['inspect', '-f', '{{.State.Running}}|{{index .Config.Labels "autohydra.mounts"}}', name], { timeout: 15000 });
  if (inspected.code === 0) {
    const [running, existing] = inspected.stdout.trim().split('|');
    if (existing === hash) {
      if (running === 'true') return name;
      const started = await docker(['start', name], { timeout: 20000 });
      if (started.code === 0) return name;
    }
    await docker(['rm', '-f', name], { timeout: 20000 });
  }

  const args = [
    'run', '-d', '--name', name, '--pull', 'never',
    '--label', `autohydra.mounts=${hash}`,
    '--entrypoint', '/bin/sleep',
    '--mount', mountArg(workspace.hostPath, WORKSPACE_ROOT, false),
    '-w', WORKSPACE_ROOT,
  ];
  for (const ctx of contextRoots(workspace)) {
    args.push('--mount', mountArg(ctx.hostPath, `${CONTEXT_ROOT}/${ctx.slug}`, true));
  }
  args.push(SANDBOX_IMAGE, 'infinity');

  const created = await docker(args, { timeout: 60000 });
  if (created.code !== 0) {
    const detail = created.stderr.trim() || `exit ${created.code}`;
    throw new Error(
      `Could not start the workspace sandbox (${SANDBOX_IMAGE}). ${detail}\n` +
        'Run `bash autohydra-vm/start.sh` once to build the image, or use a machine-scope agent.',
    );
  }
  return name;
}

export function ensureSandbox(workspace) {
  if (!workspace || !workspace.id) return Promise.reject(new Error('No workspace is assigned to this agent.'));
  if (!dockerPromises.has(workspace.id)) {
    const promise = createSandbox(workspace).finally(() => dockerPromises.delete(workspace.id));
    dockerPromises.set(workspace.id, promise);
  }
  return dockerPromises.get(workspace.id);
}

export async function runSandboxShell(workspace, command, timeoutSeconds = 30) {
  const name = await ensureSandbox(workspace);
  const timeout = Math.max(1000, Math.min(120000, Number(timeoutSeconds) * 1000 || 30000));
  const got = await docker(
    ['exec', '-w', WORKSPACE_ROOT, '-e', 'HOME=/tmp', '-e', 'TMPDIR=/tmp', '-e', 'TERM=dumb', name, 'bash', '-lc', String(command)],
    { timeout },
  );
  return {
    ok: got.code === 0,
    exit_code: got.code === 124 ? null : got.code,
    timed_out: got.code === 124,
    stdout: got.stdout.length > MAX_OUTPUT ? got.stdout.slice(0, MAX_OUTPUT) + '\n… [truncated]' : got.stdout,
    stderr: got.stderr.length > MAX_OUTPUT ? got.stderr.slice(0, MAX_OUTPUT) + '\n… [truncated]' : got.stderr,
  };
}

/* ------------------------------ host shell ------------------------------ */

const SAFE_ENV = [
  'PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'WINDIR',
  'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES', 'SYSTEMDRIVE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'SHELL', 'MSYSTEM', 'TERM',
];

function safeEnv() {
  const env = {};
  for (const key of SAFE_ENV) {
    for (const actual of Object.keys(process.env)) {
      if (actual.toLowerCase() === key.toLowerCase() && process.env[actual] !== undefined) env[actual] = process.env[actual];
    }
  }
  env.TERM = 'dumb';
  return env;
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    /* gone */
  }
}

export function runHostShell(command, { cwd, timeoutSeconds = 30 } = {}) {
  return new Promise((resolve) => {
    const timeout = Math.max(1000, Math.min(120000, Number(timeoutSeconds) * 1000 || 30000));
    const shell = process.env.PLATFORM_HOST_SHELL || 'bash';
    let child;
    try {
      child = spawn(shell, ['-lc', String(command)], {
        cwd: cwd && fs.existsSync(cwd) ? cwd : os.homedir(),
        env: safeEnv(),
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      resolve({ ok: false, error: `Could not start the host shell (${shell}): ${e.message}` });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killTree(child.pid);
      finish({ ok: false, exit_code: null, timed_out: true, stdout, stderr: stderr + '\nTimed out.' });
    }, timeout);
    child.stdout.on('data', (d) => {
      stdout += d;
      if (stdout.length > MAX_OUTPUT) stdout = stdout.slice(0, MAX_OUTPUT) + '\n… [truncated]';
    });
    child.stderr.on('data', (d) => {
      stderr += d;
      if (stderr.length > MAX_OUTPUT) stderr = stderr.slice(0, MAX_OUTPUT) + '\n… [truncated]';
    });
    child.on('error', (e) => finish({ ok: false, error: `Could not start the host shell (${shell}): ${e.message}` }));
    child.on('close', (code) => finish({ ok: code === 0, exit_code: code, timed_out: false, stdout, stderr }));
  });
}

export function stopSandbox(workspace) {
  if (!workspace?.id) return Promise.resolve();
  return docker(['rm', '-f', sandboxName(workspace)], { timeout: 20000 });
}

const SANDBOX_PREFIX = 'autohydra-ws-';
const SANDBOX_IDLE_DEFAULT_HOURS = 12;

function sandboxStartedMs(value) {
  const text = String(value || '').trim();
  if (!text) return NaN;
  // Docker prints nanoseconds; JS Date reads milliseconds.
  const ms = Date.parse(text.replace(/\.(\d{3})\d+/, '.$1'));
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Which sandbox containers are stale: exited, owned by a workspace that no
 * longer exists, or idle past the cutoff. Only labelled `autohydra-ws-*`
 * containers are considered, so another project's container is never touched.
 */
export function staleSandboxNames(containers, workspaceIds, {
  activeWorkspaceIds = new Set(),
  now = Date.now(),
  idleMs = SANDBOX_IDLE_DEFAULT_HOURS * 60 * 60 * 1000,
} = {}) {
  const live = workspaceIds instanceof Set ? workspaceIds : new Set(workspaceIds || []);
  const active = activeWorkspaceIds instanceof Set ? activeWorkspaceIds : new Set(activeWorkspaceIds || []);
  const out = [];
  for (const row of Array.isArray(containers) ? containers : []) {
    const name = String(row?.name || '');
    if (!name.startsWith(SANDBOX_PREFIX) || !row.label) continue;
    const id = name.slice(SANDBOX_PREFIX.length);
    if (row.status !== 'running') { out.push(name); continue; }
    if (!live.has(id)) { out.push(name); continue; }
    if (active.has(id)) continue;
    const started = sandboxStartedMs(row.startedAt);
    if (Number.isFinite(started) && now - started >= idleMs) out.push(name);
  }
  return out;
}

/**
 * Remove stale workspace sandboxes. Safe: each sandbox is a reusable `sleep
 * infinity` container over a host workspace folder, and the next run recreates
 * it on demand. Returns `{removed, failed, skipped?}` and never throws on a
 * Docker error.
 */
export async function pruneSandboxes({
  workspaceIds = [],
  activeWorkspaceIds = new Set(),
  idleHours = SANDBOX_IDLE_DEFAULT_HOURS,
  now = Date.now(),
} = {}) {
  const listed = await docker(['ps', '-a', '--filter', `name=^/${SANDBOX_PREFIX}`, '--format', '{{.Names}}'], { timeout: 15000 });
  if (listed.code !== 0) return { removed: [], failed: [], skipped: listed.stderr.trim() || `docker exit ${listed.code}` };
  const names = listed.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!names.length) return { removed: [], failed: [] };
  const inspected = await docker(
    ['inspect', '-f', '{{.Name}}|{{.State.Status}}|{{.State.StartedAt}}|{{index .Config.Labels "autohydra.mounts"}}', ...names],
    { timeout: 20000 },
  );
  if (inspected.code !== 0) return { removed: [], failed: [], skipped: inspected.stderr.trim() || `docker inspect exit ${inspected.code}` };
  const containers = inspected.stdout.split(/\r?\n/).map((line) => {
    const [rawName, status, startedAt, label] = line.split('|');
    return { name: String(rawName || '').replace(/^\/+/, ''), status, startedAt, label };
  }).filter((row) => row.name);
  const stale = staleSandboxNames(containers, workspaceIds, {
    activeWorkspaceIds,
    now,
    idleMs: Math.max(1, Number(idleHours) || SANDBOX_IDLE_DEFAULT_HOURS) * 60 * 60 * 1000,
  });
  const removed = [];
  const failed = [];
  for (const name of stale) {
    const result = await docker(['rm', '-f', name], { timeout: 20000 });
    if (result.code === 0) removed.push(name);
    else failed.push({ name, error: result.stderr.trim() || `docker exit ${result.code}` });
  }
  return { removed, failed };
}