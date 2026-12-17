/**
 * Two read-only readings for the Models tab: where model files live on this
 * computer, and what is holding its memory right now. Nothing here moves,
 * deletes or loads anything.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const MAX_ENTRIES = 20000;

/** Every file under `root`, bounded. Links are followed for files only. */
async function listFiles(root, maxDepth) {
  const files = [];
  let seen = 0;
  const walk = async (dir, depth) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++seen > MAX_ENTRIES) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) await walk(full, depth + 1);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        try {
          const stat = await fs.promises.stat(full);
          if (stat.isFile()) files.push({ path: full, bytes: stat.size });
        } catch { /* a dangling link */ }
      }
    }
  };
  await walk(root, 0);
  return files;
}

/** What one folder holds, or null when it holds no models. */
export async function inspectModelFolder(dir) {
  const manifests = path.join(dir, 'manifests');
  const blobs = path.join(dir, 'blobs');
  if (fs.existsSync(manifests) && fs.existsSync(blobs)) {
    const [tags, weights] = await Promise.all([listFiles(manifests, 6), listFiles(blobs, 1)]);
    if (!tags.length) return null;
    return {
      path: dir,
      kind: 'ollama',
      models: tags.length,
      bytes: weights.reduce((sum, file) => sum + file.bytes, 0),
    };
  }
  const gguf = (await listFiles(dir, 6)).filter((file) => /\.gguf$/i.test(file.path));
  if (!gguf.length) return null;
  return { path: dir, kind: 'gguf', models: gguf.length, bytes: gguf.reduce((sum, file) => sum + file.bytes, 0) };
}

function driveRoots() {
  if (process.platform !== 'win32') return [];
  return 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `${letter}:\\`).filter((root) => fs.existsSync(root));
}

export function candidateFolders({ home = os.homedir(), env = process.env, drives = driveRoots(), extra = [] } = {}) {
  const list = [
    ...extra,
    env.OLLAMA_MODELS,
    path.join(home, '.ollama', 'models'),
    path.join(home, '.lmstudio', 'models'),
    path.join(home, '.cache', 'lm-studio', 'models'),
    env.HF_HUB_CACHE || path.join(env.HF_HOME || path.join(home, '.cache', 'huggingface'), 'hub'),
    env.LLAMA_CACHE,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'llama.cpp'),
    env.APPDATA && path.join(env.APPDATA, 'Jan', 'data', 'models'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'nomic.ai', 'GPT4All'),
    ...drives.flatMap((root) => ['models', 'ollama-models', path.join('Ollama', 'models'), path.join('AI', 'models')]
      .map((tail) => path.join(root, tail))),
  ];
  const seen = new Map();
  for (const item of list) {
    if (!item) continue;
    const full = path.resolve(String(item));
    const key = process.platform === 'win32' ? full.toLowerCase() : full;
    if (!seen.has(key)) seen.set(key, full);
  }
  return [...seen.values()];
}

let locationCache = { at: 0, key: '', value: [] };

export async function modelLocations({ activeDir = '', refresh = false } = {}) {
  const active = activeDir ? path.resolve(activeDir) : '';
  if (!refresh && locationCache.key === active && Date.now() - locationCache.at < 60_000) return locationCache.value;
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const found = (await Promise.all(candidateFolders({ extra: [active] }).map(inspectModelFolder)))
    .filter(Boolean)
    .map((item) => ({ ...item, active: Boolean(active) && same(item.path, active) }))
    .sort((a, b) => Number(b.active) - Number(a.active) || b.bytes - a.bytes);
  locationCache = { at: Date.now(), key: active, value: found };
  return found;
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => resolve(error ? '' : String(stdout)));
  });
}

// Process names that mean nothing to a person, in words that do.
const FRIENDLY = {
  vmmemwsl: 'Docker / WSL (includes the agent VM)',
  vmmem: 'Docker / WSL (includes the agent VM)',
  'memory compression': 'Windows compressed memory',
  svchost: 'Windows services',
  code: 'VS Code',
  msedgewebview2: 'Edge WebView (used by other apps)',
  msedge: 'Edge',
  brave: 'Brave',
  chrome: 'Chrome',
  msmpeng: 'Windows Defender',
  explorer: 'Windows Explorer',
  steamwebhelper: 'Steam',
  steam: 'Steam',
  ollama: 'Ollama',
  'llama-server': 'Ollama',
};

/** "name<TAB>bytes" lines -> the largest apps, same-named processes added up. */
export function groupProcesses(text, limit = 10) {
  const groups = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const [raw, size] = line.split('\t');
    const bytes = Number(size);
    if (!raw || !Number.isFinite(bytes) || bytes <= 0) continue;
    const name = FRIENDLY[raw.trim().toLowerCase()] || raw.trim();
    const entry = groups.get(name) || { name, bytes: 0 };
    entry.bytes += bytes;
    groups.set(name, entry);
  }
  return [...groups.values()].sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}

async function processList() {
  if (process.platform === 'win32') {
    return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-Process | ForEach-Object { "$($_.ProcessName)`t$($_.WorkingSet64)" }']);
  }
  const out = await run('ps', ['-axo', 'rss=,comm=']);
  return out.split('\n').map((line) => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    return match ? `${path.basename(match[2])}\t${Number(match[1]) * 1024}` : '';
  }).join('\n');
}

async function loadedModels(ollamaUrl) {
  try {
    const res = await fetch(`${ollamaUrl}/api/ps`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return [];
    const json = await res.json();
    return (json.models || []).map((model) => ({
      name: String(model.name || ''),
      bytes: Number(model.size) || 0,
      vramBytes: Number(model.size_vram) || 0,
    }));
  } catch {
    return [];
  }
}

let appCache = { at: 0, value: [] };

export async function memoryUsage({ runs = [], ollamaUrl = 'http://127.0.0.1:11434' } = {}) {
  if (Date.now() - appCache.at > 8000) appCache = { at: Date.now(), value: groupProcesses(await processList()) };
  const loaded = await loadedModels(ollamaUrl);
  const agents = runs.map((item) => ({
    agent: item.agentName || item.taskName || 'agent',
    task: item.taskName || '',
    provider: item.provider || '',
    model: item.model || '',
    status: item.status || '',
  }));
  return {
    totalBytes: os.totalmem(),
    freeBytes: os.freemem(),
    models: loaded.map((model) => ({
      ...model,
      agents: agents.filter((item) => item.provider === 'local' && item.model === model.name).map((item) => item.agent),
    })),
    agents,
    apps: appCache.value,
  };
}
