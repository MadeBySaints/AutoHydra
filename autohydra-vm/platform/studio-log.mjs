/**
 * A studio's permanent run log.
 *
 * The dashboard keeps the last 50 runs in memory, so a studio also writes every
 * finished run to its own folder on disk, one JSON line per run. The folder is
 * named after the studio, so a studio's history is one folder the owner can read
 * or copy. A run with no studio goes to `unassigned`, because a run that ran
 * nowhere is still history.
 *
 * A file is closed at `STUDIO_LOG_MAX_BYTES` or `STUDIO_LOG_MAX_RUNS`, whichever
 * comes first, and the next one is numbered after it. Reading is paged and
 * newest first, because the owner looks for the last thing that happened.
 * Cleanup is opt-in and never touches the current (highest-numbered) file, so a
 * running studio cannot lose the log it is writing to.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  STUDIO_LOG_MAX_BYTES,
  STUDIO_LOG_MAX_RUNS,
  STUDIO_LOG_OUTPUT_CHARS,
  STUDIO_LOG_KEEP_DAYS,
} from './limits.mjs';

const UNASSIGNED = 'unassigned';
const FILE_RE = /^runs-(\d+)\.jsonl$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What the module remembers about each folder, so a write does not re-read it. */
const cache = new Map();

export function _resetLogCache() {
  cache.clear();
}

export function studioLogDir(dataDir) {
  return path.join(String(dataDir || '.'), 'studio-logs');
}

function folderName(workspaceId) {
  const clean = String(workspaceId || '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return clean || UNASSIGNED;
}

function studioFolder(dataDir, workspaceId) {
  return path.join(studioLogDir(dataDir), folderName(workspaceId));
}

/** A run's own line. A malformed run returns null, and its file writes nothing. */
function logLine(run) {
  if (!run || typeof run !== 'object' || !run.id) return null;
  const steps = Array.isArray(run.steps) ? run.steps.length : Math.max(0, Math.round(Number(run.steps) || 0));
  return {
    id: String(run.id),
    taskId: String(run.taskId || ''),
    taskName: String(run.taskName || ''),
    agentId: String(run.agentId || ''),
    agentName: String(run.agentName || ''),
    status: String(run.status || ''),
    trigger: String(run.trigger || ''),
    steps,
    startedAt: String(run.startedAt || ''),
    endedAt: String(run.endedAt || ''),
    error: String(run.error || '').slice(0, 2000),
    output: String(run.output || '').slice(0, STUDIO_LOG_OUTPUT_CHARS),
    ...(run.verdict ? { verdict: run.verdict } : {}),
  };
}

function ensureFolder(folder) {
  try {
    fs.mkdirSync(folder, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/** Every log file in one folder, oldest number first. */
function filesIn(folder) {
  let names = [];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const match = name.match(FILE_RE);
      if (!match) return null;
      let bytes = 0;
      let mtime = '';
      try {
        const stat = fs.statSync(path.join(folder, name));
        bytes = stat.size;
        mtime = new Date(stat.mtimeMs).toISOString();
      } catch {
        /* gone between readdir and stat */
      }
      return { name, file: Number(match[1]), bytes, mtime };
    })
    .filter(Boolean)
    .sort((a, b) => a.file - b.file);
}

function linesOf(folder, name) {
  try {
    return fs.readFileSync(path.join(folder, name), 'utf8').split('\n').filter((line) => line.trim());
  } catch {
    return [];
  }
}

/** Cache the current file, its size and its run count, reading it once. */
function stateFor(folder) {
  const cached = cache.get(folder);
  if (cached) return cached;
  const files = filesIn(folder);
  const current = files.length ? files[files.length - 1] : null;
  const state = {
    file: current ? current.name : 'runs-0001.jsonl',
    bytes: current ? current.bytes : 0,
    runs: current ? linesOf(folder, current.name).length : 0,
  };
  cache.set(folder, state);
  return state;
}

function nextName(current) {
  const match = String(current || '').match(FILE_RE);
  const next = (match ? Number(match[1]) : 0) + 1;
  return `runs-${String(next).padStart(4, '0')}.jsonl`;
}

/**
 * Write one finished run. Rotation is checked before the write, so a file never
 * grows past the cap by more than the one line that closed it. This never
 * throws: a failed write must not fail the run that produced it.
 */
export function appendRunLog(dataDir, run) {
  const line = logLine(run);
  if (!line) return { file: '', bytes: 0, rotated: false };
  const folder = studioFolder(dataDir, run.workspaceId);
  if (!ensureFolder(folder)) return { file: '', bytes: 0, rotated: false };

  const state = stateFor(folder);
  let rotated = false;
  if (state.bytes >= STUDIO_LOG_MAX_BYTES || state.runs >= STUDIO_LOG_MAX_RUNS) {
    state.file = nextName(state.file);
    state.bytes = 0;
    state.runs = 0;
    rotated = true;
  }

  const text = `${JSON.stringify(line)}\n`;
  try {
    fs.appendFileSync(path.join(folder, state.file), text, 'utf8');
  } catch {
    return { file: '', bytes: 0, rotated: false };
  }
  state.bytes += Buffer.byteLength(text);
  state.runs += 1;
  return { file: state.file, bytes: state.bytes, rotated };
}

/** The log files of one studio, newest file first. */
export function listLogFiles(dataDir, workspaceId) {
  const folder = studioFolder(dataDir, workspaceId);
  return filesIn(folder)
    .reverse()
    .map(({ name, bytes, mtime }) => ({ name, bytes, mtime, runs: linesOf(folder, name).length }));
}

function parseLine(raw) {
  try {
    const entry = JSON.parse(raw);
    return entry && typeof entry === 'object' && entry.id ? entry : null;
  } catch {
    return null;
  }
}

function matches(entry, q) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [entry.taskName, entry.agentName, entry.status, entry.error, entry.output]
    .some((value) => String(value || '').toLowerCase().includes(needle));
}

/**
 * One page of a studio's history. Newest run first by default: the newest file
 * is read first and its lines are walked backwards, which is the order the owner
 * reads them in. `file` narrows the page to one log file.
 */
export function readRunLogs(dataDir, workspaceId, options = {}) {
  const folder = studioFolder(dataDir, workspaceId);
  const files = listLogFiles(dataDir, workspaceId);
  if (!files.length) return { total: 0, entries: [], file: '', files: [] };

  const wanted = String(options.file || '').trim();
  const chosen = wanted ? files.filter((item) => item.name === wanted) : files;
  const limit = Math.max(1, Math.min(200, Math.round(Number(options.limit) || 50)));
  const offset = Math.max(0, Math.round(Number(options.offset) || 0));
  const q = String(options.q || '').trim();
  const oldestFirst = options.order === 'oldest';

  const entries = [];
  const ordered = oldestFirst ? [...chosen].reverse() : chosen;
  for (const item of ordered) {
    const lines = linesOf(folder, item.name);
    const walk = oldestFirst ? lines : [...lines].reverse();
    for (const raw of walk) {
      const entry = parseLine(raw);
      if (!entry || !matches(entry, q)) continue;
      entries.push({ ...entry, file: item.name });
    }
  }

  return {
    total: entries.length,
    entries: entries.slice(offset, offset + limit),
    file: wanted || '',
    files,
  };
}

function cutoffFor(days) {
  const span = Math.max(0, Number(days) || 0);
  if (span < 1) return 0;
  return Date.now() - span * DAY_MS;
}

/**
 * Remove closed log files older than `days`. The current file always stays: a
 * live studio keeps writing to it. `days < 1` removes nothing — a mistyped
 * schedule must not delete a history.
 */
export function cleanupRunLogs(dataDir, workspaceId, options = {}) {
  const days = options.days === undefined ? STUDIO_LOG_KEEP_DAYS : Number(options.days);
  const cutoff = cutoffFor(days);
  if (!cutoff) return { removed: [], kept: 0 };

  const folder = studioFolder(dataDir, workspaceId);
  const files = filesIn(folder);
  if (!files.length) return { removed: [], kept: 0 };

  const current = files[files.length - 1];
  const removed = [];
  for (const item of files) {
    if (item.name === current.name) continue;
    const stamp = Date.parse(item.mtime);
    if (!stamp || stamp >= cutoff) continue;
    try {
      fs.rmSync(path.join(folder, item.name), { force: true });
      removed.push(item.name);
    } catch {
      /* locked or gone: leave it for the next sweep */
    }
  }
  if (removed.length) cache.delete(folder);
  return { removed, kept: removed.length ? 1 : 0 };
}

/** The same sweep over every studio's folder, for the cleanup scheduler. */
export function cleanupAll(dataDir, options = {}) {
  let folders = [];
  try {
    folders = fs.readdirSync(studioLogDir(dataDir), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return { removed: [], studios: 0 };
  }
  const removed = [];
  let studios = 0;
  for (const name of folders) {
    const got = cleanupRunLogs(dataDir, name, options);
    if (got.removed.length) {
      removed.push(...got.removed.map((file) => `${name}/${file}`));
      studios += 1;
    }
  }
  return { removed, studios };
}

/** How much history one studio holds, for the logs page header. */
export function studioLogBytes(dataDir, workspaceId) {
  return filesIn(studioFolder(dataDir, workspaceId)).reduce((total, item) => total + item.bytes, 0);
}
