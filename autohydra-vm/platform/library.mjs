/**
 * Downloadable agent profiles — the library that lives in its own repository
 * (`MadeBySaints/AutoHydra-Profiles`).
 *
 * The app never bundles the catalog: it fetches `catalog.json` (the index) and one
 * `categories/<id>.json` at a time, and caches both under `platform/data/library/` so the
 * Profiles view still works from the last fetch when GitHub is unreachable. Only the
 * configured base URL is ever fetched — a category id from a request can never become a
 * path or a host, and a response is capped before it is parsed.
 *
 * Downloading a profile is not creating an agent: `install()` validates the profile and
 * puts it in the store's `installedProfiles`, and the dashboard then treats it exactly like
 * a built-in profile — clicking it prefills the New agent form, and only Save writes an agent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MIN_STEPS, MAX_STEPS } from './limits.mjs';

export const DEFAULT_LIBRARY_URL = 'https://raw.githubusercontent.com/MadeBySaints/AutoHydra-Profiles/main';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const MAX_BYTES = 4 * 1024 * 1024;
const SCOPES = ['workspace', 'machine'];
const EFFORTS = ['low', 'medium', 'high'];
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;
const CATEGORY_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const text = (value) => String(value ?? '').trim();
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const upstream = (message) => Object.assign(new Error(message), { status: 502 });

/** One profile, normalized; throws a 400 when the file is malformed. */
export function validProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('That profile is not an object.');
  const id = text(raw.id);
  if (!ID_RE.test(id)) throw badRequest('That profile has no usable id.');
  const name = text(raw.name);
  if (!name || name.length > 80) throw badRequest(`Profile ${id} has no usable name.`);
  const instructions = text(raw.instructions);
  if (instructions.length < 100) throw badRequest(`Profile ${id} has no instructions.`);
  if (instructions.length > 12000) throw badRequest(`Profile ${id} has more than 12,000 characters of instructions.`);
  const scope = SCOPES.includes(raw.scope) ? raw.scope : 'workspace';
  return {
    id,
    name,
    category: text(raw.category) || 'Library',
    icon: text(raw.icon).slice(0, 4) || '•',
    summary: text(raw.summary).slice(0, 200),
    scope,
    effort: EFFORTS.includes(raw.effort) ? raw.effort : 'medium',
    contextTokens: Math.max(4096, Math.min(131072, Number(raw.contextTokens) || 32768)),
    maxSteps: Math.max(MIN_STEPS, Math.min(MAX_STEPS, Number(raw.maxSteps) || 12)),
    tags: (Array.isArray(raw.tags) ? raw.tags : []).map(text).filter(Boolean).slice(0, 6),
    starters: (Array.isArray(raw.starters) ? raw.starters : []).map(text).filter(Boolean).slice(0, 5),
    instructions,
  };
}

export function createLibrary(dir, options = {}) {
  const url = String(options.url || process.env.PROFILE_LIBRARY_URL || DEFAULT_LIBRARY_URL).replace(/\/+$/, '');
  const cacheDir = path.join(dir, 'library');
  fs.mkdirSync(cacheDir, { recursive: true });
  let lastError = '';

  const readCache = (name) => {
    const file = path.join(cacheDir, `${name}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || !parsed.data) return null;
      return { data: parsed.data, fetchedAt: text(parsed.fetchedAt) };
    } catch {
      return null;
    }
  };

  const writeCache = (name, data) => {
    try {
      const file = path.join(cacheDir, `${name}.json`);
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ fetchedAt: new Date().toISOString(), data }));
      fs.renameSync(`${file}.tmp`, file);
    } catch {
      /* a cache that cannot be written still leaves the fetch usable */
    }
  };

  const getJson = async (relative) => {
    const target = `${url}/${relative}`;
    let response;
    try {
      response = await fetch(target, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
    } catch (error) {
      throw upstream(`Could not reach the profile library (${error.message}).`);
    }
    if (!response.ok) throw upstream(`The profile library answered ${response.status} for ${relative}.`);
    const body = await response.text();
    if (body.length > MAX_BYTES) throw upstream('That catalog file is too large.');
    try {
      return JSON.parse(body);
    } catch {
      throw upstream(`The profile library sent ${relative} that is not JSON.`);
    }
  };

  /** The index, from cache when it is fresh; `refresh` forces a fetch. */
  const catalog = async ({ refresh = false } = {}) => {
    const cached = readCache('catalog');
    const age = cached ? Date.now() - Date.parse(cached.fetchedAt) : Infinity;
    if (cached && !refresh && age < CACHE_TTL_MS) return { ...cached, stale: false };
    try {
      const data = await getJson('catalog.json');
      const categories = (Array.isArray(data.categories) ? data.categories : [])
        .map((category) => ({
          id: text(category.id),
          name: text(category.name),
          icon: text(category.icon).slice(0, 4),
          blurb: text(category.blurb).slice(0, 200),
          count: Math.max(0, Number(category.count) || 0),
        }))
        .filter((category) => CATEGORY_RE.test(category.id) && category.name);
      if (!categories.length) throw upstream('The profile library catalog has no categories.');
      const result = { data: { count: Math.max(0, Number(data.count) || 0), categories }, fetchedAt: new Date().toISOString() };
      writeCache('catalog', result.data);
      lastError = '';
      return { ...result, stale: false };
    } catch (error) {
      lastError = error.message;
      if (cached) return { ...cached, stale: true, error: error.message };
      throw error;
    }
  };

  /** One category file, with the profiles in it. */
  const category = async (id, { refresh = false } = {}) => {
    const key = text(id);
    if (!CATEGORY_RE.test(key)) throw badRequest('Unknown category.');
    const cached = readCache(`category-${key}`);
    const age = cached ? Date.now() - Date.parse(cached.fetchedAt) : Infinity;
    if (cached && !refresh && age < CACHE_TTL_MS) return { ...cached, stale: false };
    try {
      const data = await getJson(`categories/${key}.json`);
      const profiles = (Array.isArray(data.profiles) ? data.profiles : []).map(validProfile);
      if (!profiles.length) throw upstream('That category has no profiles.');
      const result = { data: { id: key, name: text(data.name) || key, icon: text(data.icon).slice(0, 4), profiles }, fetchedAt: new Date().toISOString() };
      writeCache(`category-${key}`, result.data);
      return { ...result, stale: false };
    } catch (error) {
      if (cached) return { ...cached, stale: true, error: error.message };
      throw error;
    }
  };

  /** Find one profile anywhere in the catalog and return it validated. */
  const find = async (profileId) => {
    const wanted = text(profileId);
    if (!ID_RE.test(wanted)) throw badRequest('Unknown profile.');
    const { data } = await catalog({});
    for (const entry of data.categories) {
      const found = await category(entry.id, {});
      const profile = found.data.profiles.find((candidate) => candidate.id === wanted);
      if (profile) return profile;
    }
    throw Object.assign(new Error('That profile is not in the library any more.'), { status: 404 });
  };

  return { url, catalog, category, find, lastError: () => lastError };
}
