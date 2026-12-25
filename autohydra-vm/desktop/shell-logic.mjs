// Decisions of the desktop shell that need no Electron: what closing the window
// does, and which runs deserve a Windows notification. Tested from
// ../platform/desktop-shell.test.mjs.
import { spawnSync } from 'node:child_process';
import nodeFs from 'node:fs';
import nodePath from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';


export const DEFAULT_SETTINGS = Object.freeze({ closeToTray: true, notifications: true, trayHintShown: false });

function canBind(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

function ephemeralPort(host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(0));
    server.listen({ port: 0, host, exclusive: true }, () => {
      const port = server.address()?.port || 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * The port the desktop services will listen on for this launch: the preferred
 * one when it is free, the next free one after it when another process holds
 * it, and an OS-assigned loopback port as the last resort. Loopback only.
 */
export async function pickFreePort(preferred, { host = '127.0.0.1', attempts = 50, avoid = [] } = {}) {
  const start = Number.isInteger(Number(preferred)) && Number(preferred) > 0 ? Number(preferred) : 8791;
  const blocked = new Set((Array.isArray(avoid) ? avoid : []).map(Number));
  for (let offset = 0; offset < attempts; offset += 1) {
    const port = start + offset;
    if (port > 65535) break;
    if (blocked.has(port)) continue;
    if (await canBind(port, host)) return port;
  }
  const ephemeral = await ephemeralPort(host);
  if (ephemeral) return ephemeral;
  throw new Error(`No free loopback port near ${start}.`);
}

export const VM_CONTAINER = 'autohydra-vm';
export const DOCKER_CLI_PATHS = [
  'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
  'C:\\ProgramData\\DockerDesktop\\cli-bin\\docker.exe',
];

/** The docker CLI without an async lookup: quit handlers must be synchronous. */
export function findDockerCliSync({
  env = process.env,
  platform = process.platform,
  exists = nodeFs.existsSync,
  run = spawnSync,
} = {}) {
  const configured = String(env.DOCKER_EXE || '').trim();
  if (configured && exists(configured)) return configured;
  const known = DOCKER_CLI_PATHS.find((file) => exists(file));
  if (known) return known;
  try {
    const found = run(platform === 'win32' ? 'where.exe' : 'which', ['docker'], { timeout: 3000, windowsHide: true, encoding: 'utf8' });
    const line = String(found.stdout || '')
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find((value) => value && exists(value));
    if (line) return line;
    if (found.status === 0 && platform !== 'win32') return 'docker';
  } catch {
    /* not on PATH */
  }
  return '';
}

/** Marker written by a clean quit; mirrored in platform/vm-watchdog.mjs. */
export function vmWatchdogMarker(dataDir, watchPid) {
  return nodePath.join(dataDir, `vm-watchdog.${Number(watchPid) || 0}.stop`);
}

/** A marker older than this belongs to a launch that ended long ago. */
export const VM_MARKER_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Remove marker files from much earlier launches. A fresh marker is kept: the
 * previous launch's watchdog may not have read it yet.
 */
export function pruneVmWatchdogMarkers(dataDir, { now = Date.now(), maxAgeMs = VM_MARKER_MAX_AGE_MS } = {}) {
  try {
    for (const name of nodeFs.readdirSync(dataDir)) {
      if (!/^vm-watchdog\.\d+\.stop$/.test(name)) continue;
      const file = nodePath.join(dataDir, name);
      try {
        if (now - nodeFs.statSync(file).mtimeMs > maxAgeMs) nodeFs.rmSync(file, { force: true });
      } catch {
        /* gone or busy */
      }
    }
  } catch {
    /* no data folder yet */
  }
}

/** True when docker says the daemon is unreachable or the container does not exist. */
export function dockerNothingToStop(text) {
  return /no such (?:container|object)|cannot connect to the docker daemon|is the docker daemon running|docker daemon is not running|error during connect/i.test(String(text || ''));
}

/**
 * Stop the desktop container synchronously while the app quits, so no quit path
 * leaves the VM running. Returns { ok, stopped, reason }; never throws. `ok` also
 * means there was nothing to stop (Docker not running, container not running):
 * only a failed or timed-out inspect/stop is not ok, so the watchdog retries.
 */
export function stopVmOnQuit({
  container = VM_CONTAINER,
  docker = findDockerCliSync(),
  timeoutMs = 15000,
  inspectTimeoutMs = 5000,
  run = spawnSync,
  env = process.env,
} = {}) {
  if (!docker) return { ok: true, stopped: false, reason: 'Docker is not installed' };
  const clean = { ...env };
  delete clean.ELECTRON_RUN_AS_NODE;
  const call = (args, timeout) => run(docker, args, {
    timeout,
    windowsHide: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: clean,
  });
  try {
    const state = call(['inspect', '-f', '{{.State.Running}}', container], Math.min(inspectTimeoutMs, timeoutMs));
    if (state.error) {
      if (state.error.code === 'ENOENT') return { ok: true, stopped: false, reason: 'Docker is not installed' };
      return { ok: false, stopped: false, reason: `docker inspect failed: ${state.error.message}` };
    }
    if (state.status !== 0) {
      const detail = String(state.stderr || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (dockerNothingToStop(detail)) return { ok: true, stopped: false, reason: 'the VM is not available' };
      return { ok: false, stopped: false, reason: `docker inspect failed: ${detail || `exit ${state.status}`}` };
    }
    if (String(state.stdout || '').trim() !== 'true') return { ok: true, stopped: false, reason: 'the VM is not running' };
    const stop = call(['stop', '-t', '5', container], timeoutMs);
    if (!stop.error && stop.status === 0) return { ok: true, stopped: true };
    const reason = String(stop.stderr || stop.error?.message || `docker stop exited ${stop.status}`)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);
    return { ok: false, stopped: false, reason };
  } catch (error) {
    return { ok: false, stopped: false, reason: error.message };
  }
}

export function normalizeSettings(value) {
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (typeof value?.[key] === 'boolean') settings[key] = value[key];
  }
  return settings;
}

/** 'hide' keeps the app in the tray; 'close' lets the window close, which quits. */
export function closeAction({ quitting, closeToTray, trayReady, dashboardLoaded }) {
  if (quitting || !closeToTray || !trayReady || !dashboardLoaded) return 'close';
  return 'hide';
}

/** Model and task text can quote anything, so mask what looks like a credential and keep it short. */
export function safeText(value, max = 140) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
    .replace(/\b(bearer|basic)\s+\S+/gi, '$1 ***')
    .replace(/((?:password|passwd|pwd|secret|token|api[-_ ]?key|key)["']?\s*(?:[:=]|\bis\b)\s*)\S+/gi, '$1***')
    .replace(/\b(?:sk|pk|rk|ghp|gho|github_pat|xox[a-z]|AKIA|AIza)[-_]?[A-Za-z0-9_-]{12,}/g, '***')
    .replace(/(?=[A-Za-z0-9_+=-]*\d)[A-Za-z0-9_+=-]{28,}/g, '***')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Never the command line, the path or the arguments: only what kind of action it is.
function approvalAction(request) {
  const tool = /^[\w.-]{1,60}$/.test(request.tool || '') ? request.tool : '';
  const kind = /^[\w .-]{1,40}$/.test(request.kind || '') ? String(request.kind).replace(/_/g, ' ') : '';
  const what = tool ? `use ${tool.replace(/_/g, ' ')}` : kind ? `approve: ${kind}` : 'approve an action';
  const risk = safeText(request.riskLabel, 60);
  return risk ? `${what} (${risk})` : what;
}

/**
 * The notifications owed for one poll of `runs` (the summaries in /api/state).
 * `seen` is the Set of keys already handled, or null on the first poll; runs
 * that had already failed by then are history. Returns the new Set, pruned to
 * what still exists, so each pending item and each failure is reported once.
 * `throttle` (a Map the caller keeps) holds when each task last announced a failure:
 * a task that keeps failing is announced again after an hour or after it succeeded.
 */
export function notificationsFor(seen, runs, { windowVisible, throttle = new Map(), now = Date.now() }) {
  const next = new Set();
  const notices = [];
  const list = Array.isArray(runs) ? runs : [];
  for (const run of list) {
    if (run?.status !== 'completed' || !throttle.has(run.taskId)) continue;
    if (new Date(run.endedAt || 0).getTime() > throttle.get(run.taskId)) throttle.delete(run.taskId);
  }
  for (const run of list) {
    if (!run?.id) continue;
    const task = safeText(run.taskName, 70) || 'a task';
    const who = safeText(run.agentName, 50) || task;
    const subject = run.agentName ? `${task}: ` : '';
    let key = '';
    let notice = null;
    if (run.status === 'waiting_approval' && run.pendingApproval) {
      key = `approval:${run.id}:${run.pendingApproval.id}`;
      notice = { title: `${who} needs your approval`, body: `${subject}${approvalAction(run.pendingApproval)}` };
    } else if (run.status === 'awaiting_input' && run.pendingQuestion) {
      key = `question:${run.id}:${run.pendingQuestion.id}`;
      notice = { title: `${who} has a question`, body: `${subject}${safeText(run.pendingQuestion.question)}` };
    } else if (run.status === 'failed') {
      key = `failed:${run.id}`;
      const background = run.trigger !== 'manual';
      const last = background && run.taskId ? throttle.get(run.taskId) : undefined;
      if (seen && !seen.has(key) && (background || !windowVisible) && !(now - last < 3600000)) {
        if (background && run.taskId) throttle.set(run.taskId, now);
        notice = { title: `${who}: run failed`, body: `${task}. Open AutoHydra to see why.` };
      }
    } else continue;
    next.add(key);
    if (notice && !seen?.has(key)) notices.push({ key, runId: run.id, ...notice });
  }
  return { seen: next, notices };
}

/**
 * Ask the platform child to write its pending saves, and wait until it says it has.
 * Synchronous on purpose: a Windows session-end handler cannot await anything.
 * False means no answer in time; the caller kills the process either way.
 */
export function flushPlatform(child, dataDir, timeoutMs) {
  if (!child?.pid || child.exitCode !== null || !child.stdin?.writable) return false;
  const file = nodePath.join(dataDir, 'flush.ack');
  const nonce = randomUUID();
  try {
    child.stdin.write(`${JSON.stringify({ flush: nonce })}\n`);
  } catch {
    return false;
  }
  const clock = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (nodeFs.readFileSync(file, 'utf8') === nonce) {
        nodeFs.rmSync(file, { force: true });
        return true;
      }
    } catch {
      /* not written yet */
    }
    try {
      process.kill(child.pid, 0);
    } catch {
      return false; // it is already gone
    }
    Atomics.wait(clock, 0, 0, 20);
  }
  return false;
}
