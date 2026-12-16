/**
 * Model providers.
 *
 *   local     OpenAI-compatible endpoint (Ollama by default), no key.
 *   anthropic Claude via the Anthropic Messages API, key from env or secrets.json.
 *   openrouter Any OpenRouter model, with the user's own OpenRouter key.
 *   codex     Delegates the whole run to the installed Codex CLI (ChatGPT login),
 *             with the VM MCP server attached as its tool surface.
 *   opencode  Delegates the whole run to the OpenCode CLI (its own sign-in, no
 *             API key here), VM MCP server attached, bundled by the desktop app.
 */
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { findOpencodeCli } from './runtime.mjs';

const run = promisify(execFile);

export const LOCAL_BASE = (process.env.PLATFORM_MODEL_URL || 'http://127.0.0.1:11434/v1').replace(/\/$/, '');
export const ANTHROPIC_BASE = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
export const LOCAL_DEFAULT_MODEL = process.env.PLATFORM_MODEL || 'qwen3:4b';
export const LLAMACPP_DEFAULT_MODEL = process.env.PLATFORM_LLAMACPP_MODEL || 'auto';
const LLAMACPP_ENV_BASE = String(process.env.LLAMACPP_BASE_URL || '').trim().replace(/\/$/, '');
export const LLAMACPP_DETECT_URLS = (process.env.LLAMACPP_DETECT_URLS || 'http://127.0.0.1:9931/v1,http://127.0.0.1:8080/v1')
  .split(',').map((value) => value.trim().replace(/\/$/, '')).filter(Boolean);
export const LLAMACPP_BASE = LLAMACPP_ENV_BASE || LLAMACPP_DETECT_URLS[0] || 'http://127.0.0.1:8080/v1';
export const ANTHROPIC_DEFAULT_MODEL = process.env.PLATFORM_ANTHROPIC_MODEL || 'claude-sonnet-4-5';
export const OPENROUTER_BASE = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
export const OPENROUTER_DEFAULT_MODEL = process.env.PLATFORM_OPENROUTER_MODEL || 'openrouter/auto';
// Any OpenAI-compatible gateway (FreeLLMAPI, LM Studio, vLLM, Groq, llama.cpp).
// The saved base URL wins. Without one the route looks for a local FreeLLMAPI:
// its desktop app listens on 31415, its self-hosted server on 3001. Its hosted
// endpoint is https://api.freellmapi.ai/v1.
const COMPATIBLE_ENV_BASE = String(process.env.COMPATIBLE_BASE_URL || '').trim().replace(/\/$/, '');
export const COMPATIBLE_DETECT_URLS = (process.env.COMPATIBLE_DETECT_URLS
  || 'http://127.0.0.1:31415/v1,http://127.0.0.1:3001/v1')
  .split(',').map((value) => value.trim().replace(/\/$/, '')).filter(Boolean);
export const COMPATIBLE_BASE = COMPATIBLE_ENV_BASE || COMPATIBLE_DETECT_URLS[0] || 'http://127.0.0.1:31415/v1';
export const COMPATIBLE_DEFAULT_MODEL = process.env.PLATFORM_COMPATIBLE_MODEL || 'auto';

export const PROVIDERS = {
  local: {
    id: 'local',
    label: 'Local LLM',
    hint: 'Ollama on this machine · free',
    kind: 'tool-loop',
    defaultModel: LOCAL_DEFAULT_MODEL,
    defaultBaseUrl: LOCAL_BASE,
  },
  llamacpp: {
    id: 'llamacpp',
    label: 'llama.cpp',
    hint: 'Local llama.cpp server · no key',
    kind: 'tool-loop',
    defaultModel: LLAMACPP_DEFAULT_MODEL,
    defaultBaseUrl: LLAMACPP_BASE,
  },
  anthropic: {
    id: 'anthropic',
    label: 'Claude',
    hint: 'Anthropic API key',
    kind: 'tool-loop',
    defaultModel: ANTHROPIC_DEFAULT_MODEL,
    defaultBaseUrl: ANTHROPIC_BASE,
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    hint: 'Your own OpenRouter key · any model behind it',
    kind: 'tool-loop',
    defaultModel: OPENROUTER_DEFAULT_MODEL,
    defaultBaseUrl: OPENROUTER_BASE,
  },
  compatible: {
    id: 'compatible',
    label: 'OpenAI-compatible',
    hint: 'FreeLLMAPI, LM Studio, vLLM · your own base URL and key',
    kind: 'tool-loop',
    defaultModel: COMPATIBLE_DEFAULT_MODEL,
    defaultBaseUrl: COMPATIBLE_BASE,
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    hint: 'Codex CLI sign-in · no API key',
    kind: 'delegate',
    defaultModel: '',
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    hint: 'OpenCode CLI sign-in · no API key',
    kind: 'delegate',
    defaultModel: '',
  },
};

export function anthropicKey(store) {
  const fromEnv = (process.env.ANTHROPIC_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };
  const saved = (store.secrets.anthropicKey || '').trim();
  if (saved) return { key: saved, source: 'saved' };
  return { key: '', source: null };
}

export function openRouterKey(store) {
  const fromEnv = (process.env.OPENROUTER_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };
  const saved = (store.secrets.openrouterKey || '').trim();
  if (saved) return { key: saved, source: 'saved' };
  return { key: '', source: null };
}

// FreeLLMAPI hands every client one key — its "unified API key" — and keeps it
// in the router's own SQLite store beside its config (Windows:
// %APPDATA%\FreeLLMAPI\freeapi.db, `settings.unified_api_key`). Reading it here
// beats asking the owner to paste a second copy, and reading it per call means
// regenerating the key in FreeLLMAPI is picked up without a save on our side.
// FREELLMAPI_DB points at another store; the tests use a fixture so they never
// touch this machine's.
export function freeLLMAPIStoreFile() {
  const configured = String(process.env.FREELLMAPI_DB || '').trim();
  if (configured) return configured;
  const home = os.homedir();
  const file = process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'FreeLLMAPI', 'freeapi.db')
    : process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'FreeLLMAPI', 'freeapi.db')
      : path.join(home, '.config', 'FreeLLMAPI', 'freeapi.db');
  return fs.existsSync(file) ? file : '';
}

// node:sqlite ships with the platform's Node and with Electron's; an older Node
// started without it only loses the automatic key, so load it on demand.
let sqliteModule;
function sqlite() {
  if (!sqliteModule) sqliteModule = createRequire(import.meta.url)('node:sqlite');
  return sqliteModule;
}

/** The router's own unified key, or '' when its store is missing or unreadable. */
export function freeLLMAPIUnifiedKey() {
  const file = freeLLMAPIStoreFile();
  if (!file) return '';
  try {
    const { DatabaseSync } = sqlite();
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db.prepare("select value from settings where key = 'unified_api_key'").get();
      return String(row?.value || '').trim();
    } finally {
      db.close();
    }
  } catch {
    return '';
  }
}

export function compatibleKey(store) {
  const fromEnv = (process.env.COMPATIBLE_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };
  const saved = (store.secrets.compatibleKey || '').trim();
  if (saved) return { key: saved, source: 'saved' };
  // Only the FreeLLMAPI desktop app's own address gets its key: a different
  // gateway on this computer (LM Studio, vLLM) must never receive it.
  if (compatibleTarget(compatibleBase(store)) === 'desktop') {
    const unified = freeLLMAPIUnifiedKey();
    if (unified) return { key: unified, source: 'freellmapi' };
  }
  return { key: '', source: null };
}

// Port search for the FreeLLMAPI desktop app: without a saved URL, the first
// candidate whose /models answers becomes the route's base. A 401 still counts —
// it proves a router is listening, only the key is missing. A saved URL or
// COMPATIBLE_BASE_URL skips the search entirely.
const COMPATIBLE_DETECT_TTL = 20000;
let detectedBase = '';
let detectedAt = 0;

/** The URL the user saved, with no detection fallback (empty when none). */
export function savedCompatibleBase(store) {
  return String(store?.data?.settings?.compatible?.baseUrl || '').trim().replace(/\/$/, '');
}

/** Base URL for the OpenAI-compatible route: saved, env, detected, then default. */
export function compatibleBase(store) {
  const saved = savedCompatibleBase(store);
  return (saved || COMPATIBLE_ENV_BASE || detectedBase || COMPATIBLE_BASE).replace(/\/$/, '');
}

export function resetCompatibleDetection() {
  detectedBase = '';
  detectedAt = 0;
}

export async function detectCompatibleBase(store, { force = false } = {}) {
  const saved = String(store?.data?.settings?.compatible?.baseUrl || '').trim();
  if (saved || COMPATIBLE_ENV_BASE) return compatibleBase(store);
  if (!force && detectedBase && Date.now() - detectedAt < COMPATIBLE_DETECT_TTL) return detectedBase;
  const { key } = compatibleKey(store);
  for (const base of COMPATIBLE_DETECT_URLS) {
    try {
      const res = await fetch(`${base}/models`, {
        headers: key ? { authorization: `Bearer ${key}` } : {},
        signal: AbortSignal.timeout(1200),
      });
      if (res.status < 500) {
        detectedBase = base;
        detectedAt = Date.now();
        return base;
      }
    } catch {
      // nothing on this port; try the next candidate
    }
  }
  detectedBase = '';
  detectedAt = Date.now();
  return compatibleBase(store);
}

/** The base URL the port search settled on (empty before the first search). */
export function detectedCompatible() {
  return { base: detectedBase, at: detectedAt };
}

/** Which FreeLLMAPI deployment a base URL points at, for the dashboard. */
export function compatibleTarget(baseUrl) {
  const base = String(baseUrl || '').toLowerCase();
  if (base.includes(':31415')) return 'desktop';
  if (base.includes(':3001')) return 'server';
  if (base.includes('api.freellmapi.ai')) return 'hosted';
  return 'custom';
}

let detectedLlamaCppBase = '';
let detectedLlamaCppAt = 0;
export function llamacppBase(store) {
  const saved = String(store?.data?.settings?.llamacpp?.baseUrl || '').trim();
  return (saved || LLAMACPP_ENV_BASE || detectedLlamaCppBase || LLAMACPP_BASE).replace(/\/$/, '');
}
export function resetLlamaCppDetection() { detectedLlamaCppBase = ''; detectedLlamaCppAt = 0; }
export async function detectLlamaCppBase(store, { force = false } = {}) {
  const saved = String(store?.data?.settings?.llamacpp?.baseUrl || '').trim();
  if (saved || LLAMACPP_ENV_BASE) return llamacppBase(store);
  if (!force && detectedLlamaCppBase && Date.now() - detectedLlamaCppAt < 20000) return detectedLlamaCppBase;
  for (const base of LLAMACPP_DETECT_URLS) {
    try {
      const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(1200) });
      if (!res.ok) continue;
      const payload = await res.json();
      if (!Array.isArray(payload?.data) || !payload.data.some((model) => typeof model?.id === 'string' && model.id.trim())) continue;
      detectedLlamaCppBase = base;
      detectedLlamaCppAt = Date.now();
      return base;
    } catch { /* try the next known server address */ }
  }
  detectedLlamaCppBase = '';
  detectedLlamaCppAt = Date.now();
  return llamacppBase(store);
}

async function fetchJson(url, { headers = {}, timeout = 4000 } = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

/** Models offered by a provider, for the UI datalist. */
/**
 * `opencode models` prints one `provider/model` per line. Keep only those, in
 * the order the CLI prints them (alphabetical), without duplicates.
 */
export function parseOpencodeModels(stdout) {
  return [...new Set(String(stdout || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(line)))];
}

export async function listModels(provider, { store, baseUrl } = {}) {
  if (provider === 'llamacpp') {
    const base = (baseUrl || await detectLlamaCppBase(store)).replace(/\/$/, '');
    let got;
    try { got = await fetchJson(`${base}/models`, { timeout: 6000 }); }
    catch { throw new Error(`Nothing answered at ${base}. Is the llama.cpp server running?`); }
    if (!got.ok) throw new Error(`llama.cpp did not list models at ${base} (${got.status}).`);
    return [...new Set((got.json?.data || []).map((model) => model.id).filter(Boolean))];
  }
  if (provider === 'local') {
    const base = (baseUrl || LOCAL_BASE).replace(/\/$/, '');
    // Prefer Ollama's native tags endpoint; fall back to the OpenAI-compatible list.
    const root = base.replace(/\/v1$/, '');
    const tags = await fetchJson(`${root}/api/tags`);
    if (tags.ok && Array.isArray(tags.json?.models) && tags.json.models.length) {
      return [...new Set(tags.json.models.map((m) => m.name || m.model).filter(Boolean))].sort();
    }
    const got = await fetchJson(`${base}/models`);
    if (!got.ok) throw new Error(`Ollama did not answer at ${base} (${got.status}). Is it running?`);
    return (got.json?.data || []).map((m) => m.id).filter(Boolean).sort();
  }

  if (provider === 'anthropic') {
    const { key } = anthropicKey(store);
    if (!key) throw new Error('No Claude API key saved. Paste one below or set ANTHROPIC_API_KEY.');
    const got = await fetchJson(`${baseUrl || ANTHROPIC_BASE}/v1/models?limit=50`, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    });
    if (!got.ok) {
      const detail = got.json?.error?.message || got.text.slice(0, 200);
      throw new Error(`Claude rejected the request (${got.status}): ${detail}`);
    }
    return (got.json?.data || []).map((m) => m.id).filter(Boolean);
  }

  if (provider === 'openrouter') {
    const { key } = openRouterKey(store);
    if (!key) throw new Error('No OpenRouter key saved. Paste one below or set OPENROUTER_API_KEY.');
    const base = (baseUrl || OPENROUTER_BASE).replace(/\/$/, '');
    const got = await fetchJson(`${base}/models`, {
      headers: { authorization: `Bearer ${key}` },
      timeout: 8000,
    });
    if (!got.ok) {
      const detail = got.json?.error?.message || got.text.slice(0, 200);
      throw new Error(`OpenRouter rejected the request (${got.status}): ${detail}`);
    }
    return [...new Set((got.json?.data || []).map((m) => m.id).filter(Boolean))];
  }

  if (provider === 'compatible') {
    const base = (baseUrl || (await detectCompatibleBase(store))).replace(/\/$/, '');
    const { key } = compatibleKey(store);
    let got;
    try {
      got = await fetchJson(`${base}/models`, {
        headers: key ? { authorization: `Bearer ${key}` } : {},
        timeout: 6000,
      });
    } catch {
      throw new Error(`Nothing answered at ${base}. Is that endpoint running?`);
    }
    if (!got.ok) {
      const detail = got.json?.error?.message || got.text.slice(0, 200);
      throw new Error(`The endpoint at ${base} did not list models (${got.status}). ${detail}`.trim());
    }
    return [...new Set((got.json?.data || []).map((m) => m.id).filter(Boolean))];
  }

  if (provider === 'codex') {
    return []; // Codex takes the model from its own config.
  }

  if (provider === 'opencode') {
    // The CLI reports its own config and providers as one provider/model per
    // line, in about 0.1 s. Blank in the UI still means its own default.
    const bin = process.env.PLATFORM_OPENCODE_BIN || findOpencodeCli();
    if (!bin) throw new Error('The OpenCode CLI was not found. Install the OpenCode desktop app.');
    let stdout;
    try {
      ({ stdout } = await run(bin, ['models'], { timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }));
    } catch (e) {
      const detail = String(e.stderr || e.message || '').trim().split('\n')[0].slice(0, 200);
      throw new Error(`OpenCode did not list its models: ${detail}`.trim());
    }
    return parseOpencodeModels(stdout);
  }

  throw new Error(`Unknown provider: ${provider}`);
}

/**
 * The Models tab's FreeLLMAPI section: which router answered, where the base
 * URL came from, and every model it lists. It reads the same /v1/models as the
 * compatible route, so a custom gateway (LM Studio, vLLM) appears here too.
 * `source` is saved | env | detected | default. Never returns the key.
 */
export async function freellmapiInfo(store, { refresh = false } = {}) {
  const saved = String(store?.data?.settings?.compatible?.baseUrl || '').trim();
  const baseUrl = await detectCompatibleBase(store, { force: refresh });
  const probe = detectedCompatible();
  const key = compatibleKey(store);
  const info = {
    baseUrl,
    target: compatibleTarget(baseUrl),
    source: saved ? 'saved' : COMPATIBLE_ENV_BASE ? 'env' : (probe.base && probe.base === baseUrl ? 'detected' : 'default'),
    hasKey: !!key.key,
    keySource: key.source,
    detectUrls: COMPATIBLE_DETECT_URLS,
    models: [],
    count: 0,
    ok: false,
    updatedAt: new Date().toISOString(),
  };
  const started = Date.now();
  try {
    const got = await fetchJson(`${baseUrl}/models`, {
      headers: key.key ? { authorization: `Bearer ${key.key}` } : {},
      timeout: 6000,
    });
    info.latencyMs = Date.now() - started;
    if (!got.ok) {
      info.error = got.status === 401
        ? `The router answered 401 at ${baseUrl} — save its key below.`
        : `The router answered ${got.status} at ${baseUrl}.`;
      return info;
    }
    const rows = Array.isArray(got.json?.data) ? got.json.data : [];
    const seen = new Set();
    for (const row of rows) {
      const id = String(row?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      info.models.push({ id, owner: String(row.owned_by || '') });
    }
    info.models.sort((a, b) => a.owner.localeCompare(b.owner) || a.id.localeCompare(b.id));
    info.count = info.models.length;
    info.ok = info.count > 0;
    if (!info.ok) info.error = 'The router answered but listed no models.';
  } catch {
    info.latencyMs = Date.now() - started;
    info.error = `Nothing answered at ${baseUrl}. Is the router running?`;
  }
  return info;
}

/** Lightweight status for the dashboard; never returns key values. */
export async function providerStatus(store) {
  const status = {
    local: { ok: false, baseUrl: LOCAL_BASE, defaultModel: LOCAL_DEFAULT_MODEL, models: [] },
    llamacpp: { ok: false, baseUrl: LLAMACPP_BASE, savedBaseUrl: String(store?.data?.settings?.llamacpp?.baseUrl || '').trim(), defaultModel: LLAMACPP_DEFAULT_MODEL, models: [] },
    anthropic: {
      ok: false,
      baseUrl: ANTHROPIC_BASE,
      defaultModel: ANTHROPIC_DEFAULT_MODEL,
      hasKey: false,
      keySource: null,
      models: [],
    },
    openrouter: {
      ok: false,
      baseUrl: OPENROUTER_BASE,
      defaultModel: OPENROUTER_DEFAULT_MODEL,
      hasKey: false,
      keySource: null,
      models: [],
    },
    compatible: {
      ok: false,
      baseUrl: COMPATIBLE_BASE,
      savedBaseUrl: savedCompatibleBase(store),
      defaultModel: COMPATIBLE_DEFAULT_MODEL,
      hasKey: false,
      keySource: null,
      models: [],
    },
    codex: { installed: false, version: '', loggedIn: false, loginLabel: '' },
    opencode: { installed: false, version: '', loggedIn: false, loginLabel: '', models: [] },
  };

  try {
    status.local.models = await listModels('local', { store });
    status.local.ok = status.local.models.length > 0;
  } catch (e) {
    status.local.error = e.message;
  }

  status.llamacpp.baseUrl = await detectLlamaCppBase(store);
  try {
    status.llamacpp.models = await listModels('llamacpp', { store, baseUrl: status.llamacpp.baseUrl });
    status.llamacpp.ok = status.llamacpp.models.length > 0;
  } catch (e) { status.llamacpp.error = e.message; }

  const key = anthropicKey(store);
  status.anthropic.hasKey = !!key.key;
  status.anthropic.keySource = key.source;
  // The Models tab shows a model count on every endpoint card, so the Claude row
  // asks its own list. One read per status cache window, and only with a key.
  if (key.key) {
    try {
      status.anthropic.models = await listModels('anthropic', { store });
      status.anthropic.ok = status.anthropic.models.length > 0;
    } catch (e) {
      status.anthropic.error = e.message;
    }
  }

  const orKey = openRouterKey(store);
  status.openrouter.hasKey = !!orKey.key;
  status.openrouter.keySource = orKey.source;
  if (orKey.key) {
    try {
      status.openrouter.models = await listModels('openrouter', { store });
      status.openrouter.ok = status.openrouter.models.length > 0;
    } catch (e) {
      status.openrouter.error = e.message;
    }
  }

  const compatKey = compatibleKey(store);
  // Lands on the port that is actually up: the desktop app on 31415 first.
  status.compatible.baseUrl = await detectCompatibleBase(store);
  status.compatible.hasKey = !!compatKey.key;
  status.compatible.keySource = compatKey.source;
  try {
    status.compatible.models = await listModels('compatible', { store, baseUrl: status.compatible.baseUrl });
    status.compatible.ok = status.compatible.models.length > 0;
  } catch (e) {
    status.compatible.error = e.message;
  }

  try {
    const { stdout } = await run('codex', ['--version'], { timeout: 8000, windowsHide: true });
    status.codex.installed = true;
    status.codex.version = stdout.trim();
  } catch {
    return status;
  }

  try {
    // `codex login status` writes its answer to stderr, so read both streams.
    const result = await run('codex', ['login', 'status'], { timeout: 8000, windowsHide: true });
    const line = `${result.stdout || ''}${result.stderr || ''}`.trim().split('\n')[0] || '';
    status.codex.loggedIn = /logged in/i.test(line);
    status.codex.loginLabel = line.replace(/^Logged in using\s*/i, '');
  } catch {
    status.codex.loggedIn = false;
  }

  // OpenCode is a desktop install with no `opencode` on PATH; its bundled CLI
  // answers --version and auth list in about 0.15 s each.
  const opencodeBin = findOpencodeCli();
  if (opencodeBin) {
    try {
      const { stdout } = await run(opencodeBin, ['--version'], { timeout: 8000, windowsHide: true });
      status.opencode.installed = true;
      status.opencode.version = String(stdout || '').trim().replace(/^opencode\s+/i, '');
    } catch {
      status.opencode.installed = false;
    }
  }
  if (status.opencode.installed) {
    try {
      const got = await run(opencodeBin, ['auth', 'list'], { timeout: 8000, windowsHide: true });
      const line = `${got.stdout || ''}${got.stderr || ''}`.trim().split('\n')[0] || '';
      status.opencode.loggedIn = /stored|signed in|logged in/i.test(line);
      status.opencode.loginLabel = line.replace(/^OpenCode\s*/i, '').replace(/\s+stored$/i, '').trim();
    } catch {
      status.opencode.loggedIn = false;
    }
    try {
      status.opencode.models = await listModels('opencode', { store });
    } catch (e) {
      status.opencode.error = e.message;
    }
  }

  return status;
}

/**
 * Sign a delegate out of its own account. Only Codex qualifies: its CLI keeps
 * the credentials and `codex logout` removes them. Claude has no session — its
 * saved key is cleared through POST /api/providers/anthropic with an empty key.
 */
export async function disconnectProvider(provider) {
  const name = String(provider || '').trim();
  if (name !== 'codex') {
    throw Object.assign(new Error('Only the codex route can be disconnected this way.'), { status: 400 });
  }
  try {
    const got = await run('codex', ['logout'], { timeout: 20000, windowsHide: true });
    const detail = `${got.stdout || ''}${got.stderr || ''}`.trim().split('\n')[0] || '';
    return { loggedIn: false, detail };
  } catch (e) {
    const detail = String(e.stderr || e.message || 'codex logout failed.').trim().split('\n')[0].slice(0, 200);
    throw Object.assign(new Error(`Codex did not sign out: ${detail}`), { status: 502 });
  }
}

export function maskKey(key) {
  if (!key) return '';
  return key.slice(0, 4) + '…' + key.slice(-4);
}
