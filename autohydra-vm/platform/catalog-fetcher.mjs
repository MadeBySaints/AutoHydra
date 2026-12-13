/**
 * Shared fetch/cache/validate machinery for a GitHub-raw-URL catalog: an
 * index (`catalog.json`) plus one `categories/<id>.json` at a time, cached to
 * disk so the feature built on top still works from the last fetch when
 * GitHub is unreachable.
 *
 * Three features share this exact shape today — downloadable agent profiles
 * (./library.mjs), downloadable scripts (./script-library.mjs) and
 * downloadable office prefabs (./prefab-library.mjs) — each with its own
 * entry validator. Scripts and prefabs share one repository
 * (`MadeBySaints/autohydra-addons`, each catalog under its own subfolder —
 * see `subpath` below); profiles still have their own
 * (`MadeBySaints/AutoHydra-Profiles`) until that content is migrated over
 * separately. Only the configured base URL (plus `subpath`, if any) is ever
 * fetched: a category id from a request can never become a path or a host,
 * and a response is capped before it is parsed.
 *
 * `createCatalogFetcher` is deliberately generic: it has no idea what a
 * "profile", a "script" or a "prefab" is. `validateEntry` (the caller's own
 * validator, e.g. `validProfile`) is what turns a raw JSON object into
 * something the rest of the app can trust, and `entryListKey` is the field
 * name holding the array of them inside a category file (`'profiles'`,
 * `'scripts'`, `'prefabs'`).
 */
import fs from 'node:fs';
import path from 'node:path';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const MAX_BYTES = 4 * 1024 * 1024;
const CATEGORY_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;

const text = (value) => String(value ?? '').trim();
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const upstream = (message) => Object.assign(new Error(message), { status: 502 });

/**
 * `config`:
 * - `cacheDir` — the full on-disk directory this catalog's files are cached
 *   under (the caller resolves this, e.g. `path.join(dataDir, 'library')`).
 * - `defaultUrl` — the GitHub raw base URL used when nothing else overrides it.
 *   This is the repository root — e.g. `.../MadeBySaints/autohydra-addons/main`
 *   — not yet the one catalog's own folder inside it.
 * - `envVarName` — an environment variable name that overrides `defaultUrl`
 *   (lower precedence than `config.url`, higher than `defaultUrl`). Like
 *   `defaultUrl`, this overrides the repository root, not the final path.
 * - `url` — an explicit override for the repository root (highest
 *   precedence); mainly for tests.
 * - `subpath` — optional folder inside the repository root this one catalog
 *   lives under (e.g. `'scripts'`, `'prefabs'`), when several catalogs share
 *   one repository. `catalog.json` and `categories/<id>.json` are then
 *   fetched from `<root>/<subpath>/...` instead of `<root>/...`. Omit it for
 *   a catalog that owns its whole repository.
 * - `validateEntry(raw)` — normalizes one entry from a category file; throws
 *   a 400 on anything malformed.
 * - `entryListKey` — the field inside a category file holding the array of
 *   entries, e.g. `'profiles'`.
 *
 * Returns `{ url, getCatalog, getCategory, install, lastError }`. `url` is
 * the fully resolved base this catalog actually fetches from — root plus
 * `subpath`, if any.
 */
export function createCatalogFetcher(config = {}) {
  const { cacheDir, defaultUrl, envVarName, subpath, validateEntry, entryListKey } = config;
  if (!cacheDir) throw new Error('createCatalogFetcher needs a cacheDir.');
  if (typeof validateEntry !== 'function') throw new Error('createCatalogFetcher needs a validateEntry function.');
  if (!entryListKey) throw new Error('createCatalogFetcher needs an entryListKey.');

  const root = String(config.url || (envVarName && process.env[envVarName]) || defaultUrl).replace(/\/+$/, '');
  const url = subpath ? `${root}/${String(subpath).replace(/^\/+|\/+$/g, '')}` : root;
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
      throw upstream(`Could not reach the catalog (${error.message}).`);
    }
    if (!response.ok) throw upstream(`The catalog answered ${response.status} for ${relative}.`);
    const body = await response.text();
    if (body.length > MAX_BYTES) throw upstream('That catalog file is too large.');
    try {
      return JSON.parse(body);
    } catch {
      throw upstream(`The catalog sent ${relative} that is not JSON.`);
    }
  };

  /** The index, from cache when it is fresh; `refresh` forces a fetch. */
  const getCatalog = async ({ refresh = false } = {}) => {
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
      if (!categories.length) throw upstream('The catalog has no categories.');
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

  /** One category file, with its entries validated. */
  const getCategory = async (id, { refresh = false } = {}) => {
    const key = text(id);
    if (!CATEGORY_RE.test(key)) throw badRequest('Unknown category.');
    const cached = readCache(`category-${key}`);
    const age = cached ? Date.now() - Date.parse(cached.fetchedAt) : Infinity;
    if (cached && !refresh && age < CACHE_TTL_MS) return { ...cached, stale: false };
    try {
      const data = await getJson(`categories/${key}.json`);
      const entries = (Array.isArray(data[entryListKey]) ? data[entryListKey] : []).map(validateEntry);
      if (!entries.length) throw upstream('That category has no entries.');
      const result = {
        data: { id: key, name: text(data.name) || key, icon: text(data.icon).slice(0, 4), [entryListKey]: entries },
        fetchedAt: new Date().toISOString(),
      };
      writeCache(`category-${key}`, result.data);
      return { ...result, stale: false };
    } catch (error) {
      if (cached) return { ...cached, stale: true, error: error.message };
      throw error;
    }
  };

  /**
   * Find one entry anywhere in the catalog, validated, along with the id of
   * the category it came from (so a caller can build a provenance URL out of
   * `url` + that category's file). Downloading an entry is not activating it
   * — this only locates and validates; what a caller does with the result
   * (stage it, store it, create something from it) is entirely up to them.
   */
  const install = async (entryId) => {
    const wanted = text(entryId);
    if (!ID_RE.test(wanted)) throw badRequest('Unknown entry.');
    const { data } = await getCatalog({});
    for (const categoryEntry of data.categories) {
      const found = await getCategory(categoryEntry.id, {});
      const entry = found.data[entryListKey].find((candidate) => candidate.id === wanted);
      if (entry) return { entry, categoryId: categoryEntry.id };
    }
    throw Object.assign(new Error('That item is not in the library any more.'), { status: 404 });
  };

  return { url, getCatalog, getCategory, install, lastError: () => lastError };
}
