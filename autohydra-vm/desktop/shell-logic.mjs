// Decisions of the desktop shell that need no Electron: what closing the window
// does, and which runs deserve a Windows notification. Tested from
// ../platform/desktop-shell.test.mjs.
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
