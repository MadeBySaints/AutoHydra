/**
 * Local model advisor and Ollama runtime control.
 *
 *   probeHardware      CPU, RAM, GPU/VRAM and free disk, cached for a few minutes.
 *   planRecommendations ranks Ollama models that fit this machine and support tools.
 *   createOllamaManager  status, model pulls into a chosen folder, and a controlled
 *                        `ollama serve` restart with a larger default context.
 *
 * Only the local Ollama API is used; nothing leaves this computer.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { WINGET_IDS, createProgress, wingetInstallWithRetry } from './runtime.mjs';

const exec = promisify(execFile);
const GB = 1024 ** 3;
const DEFAULT_CONTEXT = 32768;

export const OLLAMA_BASE = 'http://127.0.0.1:11434';

/**
 * Curated Ollama library entries. Sizes are approximate download sizes; an
 * installed copy always replaces them with the exact size Ollama reports.
 * `tools` matters because an agent that cannot call tools cannot act.
 */
export const MODEL_CATALOG = [
  { model: 'qwen3:4b', label: 'Qwen3 4B', params: 4, sizeGB: 2.5, context: 40960, tools: true, tier: 2, note: 'Fast and light', good: ['quick answers', 'tool calling', 'small and fast'] },
  { model: 'qwen3:8b', label: 'Qwen3 8B', params: 8, sizeGB: 5.2, context: 40960, tools: true, tier: 2, note: 'Everyday agent work', good: ['everyday agent work', 'tool calling'] },
  { model: 'qwen3:14b', label: 'Qwen3 14B', params: 14, sizeGB: 9.3, context: 40960, tools: true, tier: 3, note: 'Stronger reasoning on a 12 GB+ GPU', good: ['reasoning', 'tool calling'] },
  { model: 'qwen3:30b', label: 'Qwen3 30B (MoE)', params: 30, active: 3.3, sizeGB: 19, context: 262144, tools: true, tier: 4, note: 'MoE: fast for its size, wants 24 GB VRAM', good: ['reasoning', 'tool calling', 'long context'] },
  { model: 'qwen3-coder:30b', label: 'Qwen3 Coder 30B', params: 30, active: 3.3, sizeGB: 18.5, context: 262144, tools: true, tier: 4, note: 'Coding specialist', good: ['code', 'long files', 'tool calling'] },
  { model: 'gpt-oss:20b', label: 'GPT-OSS 20B', params: 20, active: 3.6, sizeGB: 13.8, context: 131072, tools: true, tier: 4, note: 'Reliable tool calling; 16 GB VRAM recommended', good: ['tool calling', 'reasoning'] },
  { model: 'mistral-small3.2:24b', label: 'Mistral Small 3.2 24B', params: 24, sizeGB: 15, context: 131072, tools: true, tier: 3, note: 'Long context, good tool use', good: ['long context', 'tool calling', 'writing'] },
  { model: 'gemma3:12b', label: 'Gemma 3 12B', params: 12, sizeGB: 8.1, context: 131072, tools: false, tier: 1, note: 'Chat only, no tool calling', good: ['writing', 'images', 'chat'] },
  { model: 'gemma3:27b', label: 'Gemma 3 27B', params: 27, sizeGB: 17, context: 131072, tools: false, tier: 1, note: 'Chat only, no tool calling', good: ['writing', 'images', 'chat'] },
  { model: 'llama3.3:70b', label: 'Llama 3.3 70B', params: 70, sizeGB: 43, context: 131072, tools: true, tier: 3, note: 'Needs a 48 GB GPU or heavy RAM offload', good: ['long documents', 'general work'] },
  { model: 'deepseek-r1:14b', label: 'DeepSeek R1 14B', params: 14, sizeGB: 9, context: 131072, tools: false, tier: 1, note: 'Reasoning chat, no tool calling', good: ['step-by-step reasoning', 'maths'] },
  { model: 'qwen2.5-coder:14b', label: 'Qwen2.5 Coder 14B', params: 14, sizeGB: 9, context: 32768, tools: true, tier: 2, note: 'Older coding model', good: ['code'] },
  { model: 'llama3.2:3b', label: 'Llama 3.2 3B', params: 3, sizeGB: 2, context: 131072, tools: true, tier: 1, note: 'Smallest useful tool caller', good: ['fast tool calling', 'small and fast'] },
  { model: 'phi4:14b', label: 'Phi 4 14B', params: 14, sizeGB: 9.1, context: 16384, tools: false, tier: 1, note: 'Chat only, no tool calling', good: ['maths', 'compact reasoning'] },
  { model: 'llama3.1:8b', label: 'Llama 3.1 8B', params: 8, sizeGB: 4.9, context: 131072, tools: true, tier: 2, note: 'Steady general tool caller', good: ['general work', 'tool calling'] },
  { model: 'mistral-nemo:12b', label: 'Mistral Nemo 12B', params: 12, sizeGB: 7.1, context: 131072, tools: true, tier: 2, note: 'Long context in a small download', good: ['long context', 'writing'] },
  { model: 'deepseek-r1:8b', label: 'DeepSeek R1 8B', params: 8, sizeGB: 4.9, context: 131072, tools: false, tier: 1, note: 'Reasoning chat, no tool calling', good: ['step-by-step reasoning', 'small and fast'] },
  { model: 'qwen3:32b', label: 'Qwen3 32B', params: 32, sizeGB: 20, context: 40960, tools: true, tier: 4, note: 'Dense 32B: wants 24 GB VRAM', good: ['reasoning', 'tool calling'] },
  { model: 'gpt-oss:120b', label: 'GPT-OSS 120B', params: 120, active: 5.1, sizeGB: 65, context: 131072, tools: true, tier: 4, note: 'MoE: server-class memory', good: ['reasoning', 'tool calling', 'long context'] },
];

/**
 * What a model is good at, in words the owner can act on. Ollama reports
 * capabilities (`tools`, `vision`, `thinking`, `embedding`) and the name fills in
 * the rest. The point is to say what the model does, not only what it cannot do.
 */
const GOOD_HINTS = [
  [/coder|codellama|starcoder|code[-_]/i, 'code'],
  [/vl\b|vision|llava|moondream|minicpm-v|gemma3/i, 'images'],
  [/embed|bge[-_]|nomic/i, 'search and memory'],
  [/r1|reason|qwq|think/i, 'step-by-step reasoning'],
  [/math|phi/i, 'maths'],
];

export function modelTraits(raw = {}) {
  const name = String(raw.name || raw.model || '');
  const capabilities = Array.isArray(raw.capabilities) ? raw.capabilities : [];
  const good = [];
  const add = (label) => {
    if (label && !good.includes(label)) good.push(label);
  };
  if (raw.tools === true || capabilities.includes('tools')) add('tool calling');
  if (capabilities.includes('vision')) add('images');
  if (capabilities.includes('thinking')) add('step-by-step reasoning');
  if (capabilities.includes('embedding')) add('search and memory');
  for (const [pattern, label] of GOOD_HINTS) if (pattern.test(name)) add(label);
  const params = Number(raw.params) || 0;
  if (params && params <= 8) add('small and fast');
  if (params >= 30) add('strong reasoning');
  if (!good.length) add('general chat');
  return good;
}

/**
 * Ollama-compatible GGUF repositories on HuggingFace. Read-only search: Ollama
 * pulls one with `hf.co/<repo>:<quant>`, so the tag is part of the answer.
 * `OLLAMA_HUB_URL` points the search at another host (the tests use a fake one).
 */
const HUB_REPO = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
// How many results get their file list read. Each one is a second request, so the
// search stays one press, not a crawl of the whole site.
const HUB_FILE_LOOKUPS = 12;
// A GGUF file name ends with its quantisation: -Q4_K_M.gguf, -IQ3_XS.gguf, -F16.gguf.
const QUANT_PATTERN = /(IQ\d+_[A-Z]+|Q\d+_K_[A-Z]+|Q\d+_K|Q\d+_\d|Q\d+|BF16|F16|F32)/i;

/**
 * The GGUF files in one HuggingFace repository, with their exact sizes. Read-only:
 * this is what tells a user whether a download can run before it starts.
 */
export async function hubFiles(repo) {
  const id = String(repo || '').trim();
  if (!HUB_REPO.test(id)) {
    throw Object.assign(new Error('`repo` must look like owner/name.'), { status: 400 });
  }
  const base = (process.env.OLLAMA_HUB_URL || 'https://huggingface.co').replace(/\/$/, '');
  const response = await fetch(`${base}/api/models/${id}?blobs=true`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) {
    throw Object.assign(new Error(`HuggingFace answered ${response.status} for ${id}.`), { status: 502 });
  }
  const json = await response.json().catch(() => ({}));
  const siblings = Array.isArray(json?.siblings) ? json.siblings : [];
  const grouped = new Map();
  for (const entry of siblings) {
    const file = String(entry?.rfilename || '');
    if (!/\.gguf$/i.test(file)) continue;
    // A vision projector or a tokenizer ships beside the weights. It is not a
    // quantisation of the model, so it must not change the size estimate.
    if (/mmproj|vocab|tokenizer/i.test(file)) continue;
    const sizeBytes = Number(entry.size || entry?.lfs?.size) || 0;
    const match = file.match(QUANT_PATTERN);
    if (!sizeBytes || !match) continue;
    const quant = match[1].toUpperCase();
    // A large model is split into `…-00001-of-00003.gguf` files. They are one
    // download and their total is what has to fit in memory. A repository may also
    // ship several variants of the same quant (MTP, low-MTP…), and beside them small
    // draft or projector files. Group by file family and keep the LARGEST family for
    // each quant: a fit badge must never promise more room than the model needs. The
    // variant count says the others exist.
    const family = file.replace(/-\d{5}-of-\d{5}\.gguf$/i, '.gguf');
    const row = grouped.get(family) || { quant, family, sizeBytes: 0, parts: 0 };
    row.sizeBytes += sizeBytes;
    row.parts += 1;
    grouped.set(family, row);
  }
  return [...grouped.values()].sort((a, b) => a.sizeBytes - b.sizeBytes);
}

/** One entry per quantisation, measuring the largest variant of each. */
function groupQuants(files) {
  const byQuant = new Map();
  for (const family of files) {
    const best = byQuant.get(family.quant);
    if (!best) {
      byQuant.set(family.quant, { ...family, variants: 1 });
      continue;
    }
    const variants = best.variants + 1;
    if (family.sizeBytes > best.sizeBytes) byQuant.set(family.quant, { ...family, variants });
    else best.variants = variants;
  }
  return [...byQuant.values()].sort((a, b) => a.sizeBytes - b.sizeBytes);
}

/**
 * Every GGUF file family in one repository, with its size and fit. This is what
 * the model dialog lists: all quantisations and all variants, not the five the
 * card has room for.
 */
export async function hubRepoFiles({ repo, hardware = null, contextLength = DEFAULT_CONTEXT } = {}) {
  const id = String(repo || '').trim();
  const files = await hubFiles(id);
  return files
    .map((file) => ({
      quant: file.quant,
      file: file.family,
      sizeGB: Math.round((file.sizeBytes / GB) * 10) / 10,
      parts: file.parts,
      pull: `hf.co/${id}:${file.quant}`,
      fit: hardware ? fitForSizeOn(file.sizeBytes / GB, hardware, contextLength) : '',
    }))
    .sort((a, b) => a.sizeGB - b.sizeGB || a.file.localeCompare(b.file));
}

/**
 * Ollama-compatible GGUF repositories on HuggingFace. Read-only search. With the
 * machine's facts it also says, per quant file, whether that download runs on this
 * computer (`fit`) — the same rule the advisor uses.
 * `OLLAMA_HUB_URL` points the search at another host (the tests use a fake one).
 */
export async function hubSearch({ query = '', limit = 24, hardware = null, contextLength = DEFAULT_CONTEXT } = {}) {
  const term = String(query || '').trim().slice(0, 80);
  if (!term) throw Object.assign(new Error('Type what the model must do, for example qwen3 coder.'), { status: 400 });
  const base = (process.env.OLLAMA_HUB_URL || 'https://huggingface.co').replace(/\/$/, '');
  const size = Math.max(1, Math.min(50, Number(limit) || 24));
  const url = `${base}/api/models?search=${encodeURIComponent(term)}&filter=gguf&sort=downloads&direction=-1&limit=${size}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Object.assign(new Error(`HuggingFace answered ${response.status}.`), { status: 502 });
  const rows = await response.json().catch(() => []);
  const found = (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const id = String(row?.id || row?.modelId || '').trim();
      // Only `owner/repo` is pullable; anything else is not a model name.
      if (!HUB_REPO.test(id)) return null;
      return {
        id,
        pull: `hf.co/${id}:Q4_K_M`,
        quant: 'Q4_K_M',
        downloads: Number(row.downloads) || 0,
        likes: Number(row.likes) || 0,
        updated: String(row.lastModified || ''),
        quants: [],
      };
    })
    .filter(Boolean);

  // No machine facts means no promise: the caller gets the names only.
  if (!hardware) return found;

  return Promise.all(found.map(async (row, index) => {
    if (index >= HUB_FILE_LOOKUPS) return row;
    try {
      const files = groupQuants(await hubFiles(row.id));
      const quants = files.map((file) => ({
        quant: file.quant,
        sizeGB: Math.round((file.sizeBytes / GB) * 10) / 10,
        parts: file.parts,
        variants: file.variants,
        pull: `hf.co/${row.id}:${file.quant}`,
        fit: fitForSizeOn(file.sizeBytes / GB, hardware, contextLength),
      }));
      if (!quants.length) return row;
      // Q4_K_M is the usual quality/size choice, so it leads; the rest go by size,
      // because the smaller a quant is the more likely it is to run here.
      quants.sort((a, b) => (b.quant === 'Q4_K_M' ? 1 : 0) - (a.quant === 'Q4_K_M' ? 1 : 0) || a.sizeGB - b.sizeGB);
      const shown = quants.slice(0, 5);
      return {
        ...row,
        quants: shown,
        quantCount: quants.length,
        pull: shown[0].pull,
        quant: shown[0].quant,
        sizeGB: shown[0].sizeGB,
      };
    } catch {
      // A file list that did not answer must not lose the search result.
      return row;
    }
  }));
}

export function defaultModelsDir() {
  const configured = String(process.env.OLLAMA_MODELS || '').trim();
  return path.resolve(configured || path.join(os.homedir(), '.ollama', 'models'));
}

function normalizeModel(name) {
  return String(name || '').trim().toLowerCase().replace(/:latest$/, '');
}

function sameDir(a, b) {
  const left = path.resolve(String(a || ''));
  const right = path.resolve(String(b || ''));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function parseParams(value) {
  const parsed = Number.parseFloat(String(value || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function guessTier(name, params, tools) {
  const lower = String(name || '').toLowerCase();
  let tier = 1;
  if (params >= 7) tier = 2;
  if (params >= 13) tier = 3;
  if (params >= 30) tier = 4;
  if (/gpt-oss/.test(lower)) tier = Math.max(tier, 4);
  if (/qwen3|coder/.test(lower)) tier = Math.max(tier, 3);
  if (/gemma|phi|llama3\.2/.test(lower)) tier = Math.min(tier, 2);
  if (!tools) tier = Math.min(tier, 2);
  return tier;
}

function isChatModel(raw) {
  const name = String(raw?.name || raw?.model || '');
  if (/embed|image|clip|whisper|audio|tts|rerank|vision-encoder/i.test(name)) return false;
  const capabilities = Array.isArray(raw?.capabilities) ? raw.capabilities : [];
  if (capabilities.length) return capabilities.includes('completion');
  return true;
}

function modelFromTag(raw) {
  const details = raw?.details || {};
  const capabilities = Array.isArray(raw?.capabilities) ? raw.capabilities : [];
  const name = String(raw?.name || raw?.model || '');
  return {
    name,
    sizeBytes: Number(raw?.size) || 0,
    params: parseParams(details.parameter_size),
    context: Number(details.context_length) || 0,
    capabilities,
    // null means this Ollama version did not report capabilities; the catalog
    // entry can then supply the expected tool support.
    tools: capabilities.length ? capabilities.includes('tools') : null,
    chat: isChatModel(raw),
  };
}

function nearestExisting(target) {
  let current = path.resolve(target);
  for (;;) {
    if (fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return os.homedir();
    current = parent;
  }
}

async function probeNvidia() {
  try {
    const { stdout } = await exec(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 6000, windowsHide: true },
    );
    const gpus = [];
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const [name, megabytes] = line.split(',').map((part) => part.trim());
      if (!name || !/^\d+$/.test(megabytes || '')) continue;
      gpus.push({ name, vramBytes: Number(megabytes) * 1024 * 1024, source: 'nvidia-smi' });
    }
    return gpus;
  } catch {
    return [];
  }
}

async function probeGpus() {
  const nvidia = await probeNvidia();
  if (nvidia.length) return nvidia;
  if (process.platform !== 'win32') return [];
  try {
    const script = 'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress';
    const { stdout } = await exec(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 10000, windowsHide: true },
    );
    const parsed = JSON.parse(String(stdout || '[]'));
    return (Array.isArray(parsed) ? parsed : [parsed])
      .filter((item) => item && item.Name && !/microsoft basic|remote display|virtual/i.test(item.Name))
      .map((item) => ({ name: item.Name, vramBytes: Number(item.AdapterRAM) || 0, source: 'wmi' }));
  } catch {
    return [];
  }
}

let hardwareCache = { at: 0, dir: '', value: null };

/** CPU, memory, GPU and disk facts. Hardware rarely changes, so cache for 5 minutes. */
export async function probeHardware({ refresh = false, modelsDir = '' } = {}) {
  const dir = path.resolve(String(modelsDir || '').trim() || defaultModelsDir());
  if (!refresh && hardwareCache.value && hardwareCache.dir === dir && Date.now() - hardwareCache.at < 5 * 60_000) {
    return hardwareCache.value;
  }

  const [gpus, cpus] = await Promise.all([probeGpus(), Promise.resolve(os.cpus() || [])]);
  let disk = null;
  try {
    const stat = fs.statfsSync(nearestExisting(dir));
    disk = {
      path: dir,
      freeBytes: Number(stat.bavail) * Number(stat.bsize),
      totalBytes: Number(stat.blocks) * Number(stat.bsize),
    };
  } catch {
    disk = null;
  }

  const value = {
    os: { platform: os.platform(), release: os.release(), arch: os.arch() },
    cpu: {
      model: cpus[0]?.model || 'unknown',
      cores: os.availableParallelism(),
      threads: cpus.length || os.availableParallelism(),
    },
    memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
    gpus,
    disk,
    probedAt: new Date().toISOString(),
  };
  hardwareCache = { at: Date.now(), dir, value };
  return value;
}

function formatGB(value) {
  return value >= 10 ? String(Math.round(value)) : value.toFixed(1);
}

/**
 * Where a model of this size runs: `gpu`, `shared` (GPU + RAM), `ram` only, or
 * `too-large`. One rule for the advisor and for a HuggingFace file, so a card can
 * never promise a fit the advisor would refuse.
 */
export function fitForSizeOn(sizeGB, hardware = {}, contextLength = DEFAULT_CONTEXT) {
  const ctx = Math.max(4096, Math.min(131072, Number(contextLength) || DEFAULT_CONTEXT));
  const vramGB = Math.max(0, ...(hardware.gpus || []).map((gpu) => Number(gpu.vramBytes) / GB || 0));
  const ramGB = Math.max(0, Number(hardware.memory?.totalBytes) || 0) / GB;
  const vramBudget = vramGB * 0.88;
  const ramBudget = ramGB * 0.65;
  const overhead = ctx >= 65536 ? 4 : ctx >= 32768 ? 2.2 : ctx >= 16384 ? 1.6 : 1.2;
  const size = Number(sizeGB) || 0;
  if (size <= 0) return 'too-large';
  if (vramGB > 0) {
    if (size + overhead <= vramBudget) return 'gpu';
    if (size + overhead <= vramBudget + ramBudget) return 'shared';
    return 'too-large';
  }
  return size + overhead <= ramBudget ? 'ram' : 'too-large';
}

/**
 * Rank models for this machine. A model must fit (GPU first, then RAM), support
 * tools for agent work, and be reasonable for the chosen context window.
 */
export function planRecommendations({ hardware = {}, models = [], contextLength = DEFAULT_CONTEXT } = {}) {
  const ctx = Math.max(4096, Math.min(131072, Number(contextLength) || DEFAULT_CONTEXT));
  const vramGB = Math.max(0, ...(hardware.gpus || []).map((gpu) => Number(gpu.vramBytes) / GB || 0));
  const ramGB = Math.max(0, Number(hardware.memory?.totalBytes) || 0) / GB;
  const vramBudget = vramGB * 0.88;
  const ramBudget = ramGB * 0.65;

  const fitForSize = (sizeGB) => fitForSizeOn(sizeGB, hardware, ctx);

  const installed = new Map();
  for (const raw of models) {
    const name = raw?.name || raw?.model;
    if (name) installed.set(normalizeModel(name), modelFromTag(raw));
  }

  const seen = new Set();
  const candidates = [];
  for (const entry of MODEL_CATALOG) {
    const hit = installed.get(normalizeModel(entry.model));
    seen.add(normalizeModel(entry.model));
    const sizeGB = hit?.sizeBytes ? hit.sizeBytes / GB : entry.sizeGB;
    const tools = hit?.tools === null || hit?.tools === undefined ? entry.tools !== false : hit.tools;
    candidates.push({
      model: entry.model,
      label: entry.label || entry.model,
      params: hit?.params || entry.params || 0,
      sizeGB,
      sizeBytes: sizeGB * GB,
      context: hit?.context || entry.context || 0,
      tools,
      tier: entry.tier || guessTier(entry.model, entry.params, tools),
      installed: Boolean(hit),
      curated: true,
      note: entry.note || '',
      good: entry.good || modelTraits({ name: entry.model, tools, params: entry.params }),
    });
  }

  for (const [key, hit] of installed) {
    if (seen.has(key) || !hit.chat || !hit.sizeBytes) continue;
    candidates.push({
      model: hit.name,
      label: hit.name,
      params: hit.params,
      sizeGB: hit.sizeBytes / GB,
      sizeBytes: hit.sizeBytes,
      context: hit.context,
      tools: hit.tools,
      // Custom fine-tunes get a conservative tier: the name alone is a weak signal.
      tier: Math.min(guessTier(hit.name, hit.params, hit.tools === true), 3),
      installed: true,
      curated: false,
      note: 'Installed on this machine',
      good: modelTraits({ ...hit, tools: hit.tools }),
    });
  }

  const scored = candidates
    .filter((candidate) => candidate.sizeGB > 0)
    .map((candidate) => {
      const fit = fitForSize(candidate.sizeGB);
      const fitScore = { gpu: 45, shared: 18, ram: 10, 'too-large': -200 }[fit];
      const score = fitScore
        + candidate.tier * 10
        + (candidate.tools ? 8 : -25)
        + (candidate.installed ? 6 : 0)
        + Math.min(candidate.params, 40) * 0.3
        + (candidate.curated ? 2 : 0);
      const parts = [];
      if (fit === 'gpu') parts.push(`${formatGB(candidate.sizeGB)} GB fits in your ${formatGB(vramGB)} GB VRAM with a ${Math.round(ctx / 1024)}k context`);
      else if (fit === 'shared') parts.push(`${formatGB(candidate.sizeGB)} GB is larger than ${formatGB(vramGB)} GB VRAM, so Ollama splits it across GPU and RAM (slower)`);
      else if (fit === 'ram') parts.push(`${formatGB(candidate.sizeGB)} GB fits in system RAM at a ${Math.round(ctx / 1024)}k context (CPU inference is slow)`);
      else parts.push(`${formatGB(candidate.sizeGB)} GB is too large for this machine's ${formatGB(ramGB)} GB RAM`);
      if (candidate.installed) parts.push('already installed');
      parts.push(candidate.tools ? 'supports tool calling' : 'no tool calling, so agents can chat but not act');
      if (candidate.note && candidate.note !== 'Installed on this machine') parts.push(candidate.note);
      return {
        ...candidate,
        fit,
        score: Math.round(score * 10) / 10,
        why: parts.join(' · '),
      };
    })
    .sort((a, b) => b.score - a.score || b.params - a.params || a.model.localeCompare(b.model));

  const alternatives = scored.slice(1, 6);
  if (alternatives.length && alternatives.every((item) => item.installed)) {
    const downloadable = scored.slice(1).find((item) => !item.installed);
    if (downloadable) alternatives[alternatives.length - 1] = downloadable;
  }

  return {
    recommendation: scored[0] || null,
    alternatives,
    // Every candidate, so the dashboard can list all installed models and still
    // show a few download options; truncating here made installed models vanish.
    candidates: scored,
    fit: {
      vramGB: Math.round(vramGB * 10) / 10,
      ramGB: Math.round(ramGB * 10) / 10,
      vramBudgetGB: Math.round(vramBudget * 10) / 10,
      ramBudgetGB: Math.round(ramBudget * 10) / 10,
      contextLength: ctx,
    },
  };
}

async function fetchJson(url, { method = 'GET', body, timeout = 2500 } = {}) {
  const response = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body,
    signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: response.ok, status: response.status, json, text };
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function waitFor(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return true;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return Boolean(await check().catch(() => false));
}

async function findOllamaExe() {
  const fromEnv = String(process.env.OLLAMA_EXE || '').trim();
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  try {
    const command = process.platform === 'win32' ? 'where.exe' : 'which';
    const { stdout } = await exec(command, ['ollama'], { timeout: 5000, windowsHide: true });
    const found = String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fs.existsSync(line));
    if (found) return found;
  } catch {
    /* not on PATH */
  }
  const candidates = process.platform === 'win32'
    ? [
        path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Ollama', 'ollama.exe'),
        'C:\\Program Files\\Ollama\\ollama.exe',
        'C:\\Program Files (x86)\\Ollama\\ollama.exe',
      ]
    : ['/usr/local/bin/ollama', '/usr/bin/ollama', '/opt/homebrew/bin/ollama'];
  return candidates.find((candidate) => fs.existsSync(candidate)) || '';
}

/** Stop the Ollama server and tray app, but never a `ollama run` client. */
async function stopServers() {
  if (process.platform === 'win32') {
    const script = [
      '$targets = Get-CimInstance Win32_Process | Where-Object {',
      "  ($_.Name -eq 'ollama app.exe') -or",
      "  ($_.Name -eq 'ollama.exe' -and ($_.CommandLine -match '\\bserve\\b' -or [string]::IsNullOrWhiteSpace($_.CommandLine)))",
      '}',
      'foreach ($target in $targets) { Stop-Process -Id $target.ProcessId -Force -ErrorAction SilentlyContinue }',
    ].join('\n');
    await exec(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 20000, windowsHide: true },
    ).catch(() => {});
    return;
  }
  const { stdout } = await exec('pgrep', ['-x', 'ollama'], { timeout: 5000 }).catch(() => ({ stdout: '' }));
  const pids = String(stdout || '').split(/\s+/).filter(Boolean).map(Number).filter(Number.isFinite);
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 800));
}

export function createOllamaManager({ store, dataDir, log = () => {}, onModelsChanged = () => {} }) {
  let pullState = null;
  let pullRunning = false;
  let installing = false;
  // The same progress shape the tools manager publishes, so "Set up Ollama" shows
  // the bar too instead of a single static "installing" line.
  let progress = null;
  let exeCache = { at: 0, value: '' };

  async function installedExe({ refresh = false } = {}) {
    if (!refresh && exeCache.value && Date.now() - exeCache.at < 60000) return exeCache.value;
    const exe = await findOllamaExe();
    exeCache = { at: Date.now(), value: exe };
    return exe;
  }

  const settings = () => {
    if (!store.data.settings.ollama || typeof store.data.settings.ollama !== 'object') {
      store.data.settings.ollama = {};
    }
    const current = store.data.settings.ollama;
    current.modelsDir = String(current.modelsDir || '');
    current.contextLength = Math.max(4096, Math.min(131072, Number(current.contextLength) || DEFAULT_CONTEXT));
    return current;
  };

  const currentModelsDir = () => {
    const current = settings();
    return path.resolve(String(current.modelsDir || '').trim() || defaultModelsDir());
  };

  async function version() {
    try {
      const got = await fetchJson(`${OLLAMA_BASE}/api/version`, { timeout: 2000 });
      return { ok: got.ok, version: String(got.json?.version || '') };
    } catch {
      return { ok: false, version: '' };
    }
  }

  async function tags() {
    try {
      const got = await fetchJson(`${OLLAMA_BASE}/api/tags`, { timeout: 2500 });
      return got.ok && Array.isArray(got.json?.models) ? got.json.models : [];
    } catch {
      return [];
    }
  }

  async function info({ refresh = false } = {}) {
    const current = settings();
    const dir = path.resolve(String(current.modelsDir || '').trim() || defaultModelsDir());
    const [ver, rawModels, hardware, exe] = await Promise.all([
      version(),
      tags(),
      probeHardware({ refresh, modelsDir: dir }),
      installedExe(),
    ]);
    const plan = planRecommendations({ hardware, models: rawModels, contextLength: current.contextLength });
    return {
      running: ver.ok,
      installed: Boolean(exe),
      exePath: exe,
      installable: process.platform === 'win32',
      installing,
      progress: progress ? { ...progress } : null,
      version: ver.version,
      baseUrl: OLLAMA_BASE,
      modelsDir: dir,
      defaultModelsDir: defaultModelsDir(),
      modelsDirSource: String(current.modelsDir || '').trim() ? 'configured' : 'default',
      contextLength: current.contextLength,
      logFile: path.join(dataDir, 'ollama.log'),
      models: rawModels.map((raw) => {
        const shaped = modelFromTag(raw);
        return {
          name: shaped.name,
          sizeBytes: shaped.sizeBytes,
          parameterSize: raw?.details?.parameter_size || '',
          quantization: raw?.details?.quantization_level || '',
          contextLength: shaped.context,
          capabilities: shaped.capabilities,
          good: modelTraits(shaped),
        };
      }),
      hardware,
      recommendation: plan.recommendation,
      alternatives: plan.alternatives,
      candidates: plan.candidates,
      fit: plan.fit,
      pull: pullState,
      error: ver.ok ? null : `Ollama is not answering on ${OLLAMA_BASE}. Start it or press Restart Ollama.`,
    };
  }

  // Model names only, straight from /api/tags — never info(), which also probes
  // hardware, looks for the exe and plans downloads. `look` asks this when the
  // agent's own model is text-only, so the answer is reused for a minute; an
  // empty or failed read is not cached, so starting Ollama shows up next call.
  let tagCache = { at: 0, value: [] };
  async function models({ refresh = false } = {}) {
    if (!refresh && tagCache.value.length && Date.now() - tagCache.at < 60000) return tagCache.value;
    const names = (await tags())
      .map((raw) => String(raw?.name || raw?.model || '').trim())
      .filter(Boolean);
    if (names.length) tagCache = { at: Date.now(), value: names };
    return names;
  }

  function spawnServer(exe, dir, ctx) {
    fs.mkdirSync(dataDir, { recursive: true });
    const logFile = path.join(dataDir, 'ollama.log');
    const env = {
      ...process.env,
      OLLAMA_HOST: '127.0.0.1:11434',
      OLLAMA_MODELS: dir,
      OLLAMA_CONTEXT_LENGTH: String(ctx),
    };
    const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;

    // ollama.exe is a console program. Started with `detached: true` it gets
    // DETACHED_PROCESS, so Windows allocates a *new* console for it and Windows
    // Terminal flashes a window — plus one for each of ollama's GPU/device probe
    // children. Start-Process in a short-lived hidden PowerShell gives it a hidden
    // console instead, and the server still outlives this process.
    if (process.platform === 'win32') {
      const script = [
        `$env:OLLAMA_HOST=${quote(env.OLLAMA_HOST)}`,
        `$env:OLLAMA_MODELS=${quote(dir)}`,
        `$env:OLLAMA_CONTEXT_LENGTH=${quote(ctx)}`,
        `Start-Process -FilePath ${quote(exe)} -ArgumentList 'serve' -WorkingDirectory ${quote(path.dirname(exe))} -WindowStyle Hidden -RedirectStandardOutput ${quote(path.join(dataDir, 'ollama.out.log'))} -RedirectStandardError ${quote(logFile)}`,
      ].join('; ');
      const launcher = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { windowsHide: true, stdio: 'ignore' },
      );
      launcher.on('error', (error) => log(`could not start ollama: ${error.message}`));
      launcher.unref();
      return;
    }

    const out = fs.openSync(logFile, 'a');
    try {
      const child = spawn(exe, ['serve'], {
        cwd: path.dirname(exe),
        env,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', out, out],
      });
      child.unref();
    } finally {
      fs.closeSync(out);
    }
  }

  async function restart({ contextLength, modelsDir } = {}) {
    if (pullRunning) throw httpError(409, 'Wait for the model download to finish before restarting Ollama.');
    const current = settings();
    const ctx = Math.max(4096, Math.min(131072, Number(contextLength) || current.contextLength || DEFAULT_CONTEXT));
    const dir = path.resolve(String(modelsDir || '').trim() || currentModelsDir());
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (!fs.statSync(dir).isDirectory()) throw new Error('not a folder');
    } catch (error) {
      throw httpError(400, `Cannot use ${dir} as a models folder: ${error.message}`);
    }

    const exe = await findOllamaExe();
    if (!exe) throw httpError(500, 'Ollama is not installed, or its executable was not found.');

    log(`restarting ollama (${exe}) · models ${dir} · context ${ctx}`);
    await stopServers();
    const stopped = await waitFor(() => version().then((value) => !value.ok), 10000);
    if (!stopped) {
      throw httpError(502, 'Ollama did not stop. Quit it from the tray, then try again.');
    }

    spawnServer(exe, dir, ctx);
    const up = await waitFor(() => version().then((value) => value.ok), 30000);
    if (!up) {
      throw httpError(502, `Ollama did not start. See ${path.join(dataDir, 'ollama.log')}.`);
    }

    current.modelsDir = dir;
    current.contextLength = ctx;
    store.save();
    tagCache = { at: 0, value: [] };
    onModelsChanged();
    log(`ollama ready · models ${dir} · context ${ctx}`);
    return { modelsDir: dir, contextLength: ctx };
  }

  /** Start `ollama serve` with the stored models folder and context. */
  async function start() {
    const ver = await version();
    if (ver.ok) return info({ refresh: true });
    const exe = await installedExe({ refresh: true });
    if (!exe) throw httpError(500, 'Ollama is not installed. Press Set up Ollama to install it, or install it from ollama.com.');
    const current = settings();
    const dir = currentModelsDir();
    fs.mkdirSync(dir, { recursive: true });
    log(`starting ollama (${exe}) · models ${dir} · context ${current.contextLength}`);
    spawnServer(exe, dir, current.contextLength);
    const up = await waitFor(() => version().then((value) => value.ok), 30000);
    if (!up) throw httpError(502, `Ollama did not start. See ${path.join(dataDir, 'ollama.log')}.`);
    log('ollama ready');
    return info({ refresh: true });
  }

  /** Stop the Ollama server and tray app; `ollama run` clients are left alone. */
  async function stop() {
    await stopServers();
    const down = await waitFor(() => version().then((value) => !value.ok), 15000);
    if (!down) throw httpError(502, 'Ollama is still answering. Quit it from the tray, then try again.');
    log('ollama stopped');
    return info({ refresh: true });
  }

  /** Install Ollama with winget (Windows only), then start it. */
  async function install() {
    if (installing) throw httpError(409, 'Ollama is already being installed.');
    if (await findOllamaExe()) return start();
    if (process.platform !== 'win32') {
      throw httpError(400, 'Automatic install is Windows-only. Install Ollama from ollama.com, then press Launch Ollama.');
    }
    installing = true;
    const tracker = createProgress({ key: 'ollama', name: 'Ollama', action: 'installing' });
    progress = tracker.job;
    try {
      log('installing ollama with winget');
      const result = await wingetInstallWithRetry(WINGET_IDS.ollama, {
        log,
        onChunk: tracker.onChunk,
        onStage: tracker.setStage,
        verify: async () => {
          tracker.setStage('verifying');
          return Boolean(await installedExe({ refresh: true }));
        },
      });
      const exe = await installedExe({ refresh: true });
      if (!exe) {
        throw httpError(502, `Ollama is still not on this computer: ${result.detail}. Install it from ollama.com, then press Launch Ollama.`);
      }
      // winget is done, but the first start still takes a moment; say so instead
      // of dropping the bar while `ollama serve` comes up.
      tracker.setStage('starting');
      return await start();
    } finally {
      installing = false;
      progress = null;
    }
  }

  async function runPull(name, dir) {
    const layers = new Map();
    const response = await fetch(`${OLLAMA_BASE}/api/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: name, stream: true }),
      signal: AbortSignal.timeout(60 * 60 * 1000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Ollama rejected the download (${response.status}): ${text.slice(0, 300)}`);
    }
    if (!response.body) throw new Error('Ollama returned no download stream.');

    const apply = (event) => {
      if (event.error) throw new Error(event.error);
      if (event.status) pullState.status = event.status;
      if (event.digest && event.total) {
        layers.set(event.digest, { total: Number(event.total) || 0, completed: Number(event.completed) || 0 });
      } else if (event.digest && event.completed && layers.has(event.digest)) {
        layers.get(event.digest).completed = Number(event.completed) || 0;
      }
      if (layers.size) {
        let total = 0;
        let completed = 0;
        for (const layer of layers.values()) {
          total += layer.total;
          completed += Math.min(layer.completed, layer.total);
        }
        pullState.total = total;
        pullState.completed = completed;
        pullState.percent = total ? Math.min(99, Math.round((completed / total) * 100)) : pullState.percent;
      }
    };

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        try {
          apply(JSON.parse(line));
        } catch (error) {
          if (error instanceof SyntaxError) continue;
          throw error;
        }
      }
    }

    pullState.active = false;
    pullState.done = true;
    pullState.percent = 100;
    pullState.status = 'success';
    pullState.finishedAt = new Date().toISOString();
    settings().modelsDir = dir;
    store.save();
    log(`ollama pull ${name} finished in ${dir}`);
  }

  async function pull({ model, modelsDir, contextLength, restart: allowRestart = false } = {}) {
    if (pullRunning) throw httpError(409, 'A model download is already running.');
    const name = String(model || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._/@:-]{0,120}$/.test(name)) {
      throw httpError(400, 'Enter a valid Ollama model name, for example qwen3:14b.');
    }

    const current = settings();
    const ctx = Math.max(4096, Math.min(131072, Number(contextLength) || current.contextLength || DEFAULT_CONTEXT));
    const dir = path.resolve(String(modelsDir || '').trim() || currentModelsDir());
    const folderChanged = !sameDir(dir, currentModelsDir());
    if (folderChanged && !allowRestart) {
      throw httpError(409, `Ollama is serving models from ${currentModelsDir()}. Restart it with ${dir} before downloading there.`);
    }

    if (folderChanged) {
      await restart({ contextLength: ctx, modelsDir: dir });
    } else {
      const ver = await version();
      if (!ver.ok) throw httpError(502, 'Ollama is not running. Start it or press Restart Ollama.');
      if (ctx !== current.contextLength) {
        current.contextLength = ctx;
        store.save();
      }
    }

    pullState = {
      active: true,
      model: name,
      status: 'starting',
      completed: 0,
      total: 0,
      percent: 0,
      modelsDir: dir,
      startedAt: new Date().toISOString(),
      finishedAt: '',
      error: null,
      done: false,
    };
    pullRunning = true;
    runPull(name, dir)
      .catch((error) => {
        pullState = {
          ...pullState,
          active: false,
          error: error.message,
          finishedAt: new Date().toISOString(),
        };
        log(`ollama pull ${name} failed: ${error.message}`);
      })
      .finally(() => {
        pullRunning = false;
        tagCache = { at: 0, value: [] };
        onModelsChanged();
      });
    log(`ollama pull ${name} started in ${dir}`);
    return pullState;
  }

  function getPull() {
    return pullState;
  }

  return { info, models, version, pull, restart, start, stop, install, getPull, currentModelsDir, defaultModelsDir };
}
