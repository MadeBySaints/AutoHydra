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
 *
 * The actual fetch/cache/validate machinery (timeout, size cap, cache TTL,
 * cache-fallback-on-fetch-failure) is shared with two other downloadable
 * catalogs — scripts (./script-library.mjs) and office prefabs
 * (./prefab-library.mjs) — through ./catalog-fetcher.mjs. This module is a
 * thin wrapper around it: the profile-specific pieces are `validProfile` and
 * this feature's own cache folder, env var and default URL. Profiles are not
 * on the shared `autohydra-addons` repository those two use — this module
 * can move there later (pass `subpath: 'profiles'` the same way the other
 * two do) without any caller of `createLibrary` noticing.
 */
import path from 'node:path';
import { DEFAULT_MAX_STEPS, MIN_STEPS, MAX_STEPS } from './limits.mjs';
import { createCatalogFetcher } from './catalog-fetcher.mjs';

// Migrated from its own former repository (AutoHydra-Profiles, kept for history) into the
// profiles/ subfolder of the combined autohydra-addons repo, alongside the sibling scripts/ and
// prefabs/ catalogs.
export const DEFAULT_LIBRARY_URL = 'https://raw.githubusercontent.com/MadeBySaints/autohydra-addons/main';
const SCOPES = ['workspace', 'machine'];
const EFFORTS = ['low', 'medium', 'high'];
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;

const text = (value) => String(value ?? '').trim();
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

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
    maxSteps: Math.max(MIN_STEPS, Math.min(MAX_STEPS, Number(raw.maxSteps) || DEFAULT_MAX_STEPS)),
    tags: (Array.isArray(raw.tags) ? raw.tags : []).map(text).filter(Boolean).slice(0, 6),
    starters: (Array.isArray(raw.starters) ? raw.starters : []).map(text).filter(Boolean).slice(0, 5),
    instructions,
  };
}

export function createLibrary(dir, options = {}) {
  const fetcher = createCatalogFetcher({
    cacheDir: path.join(dir, 'library'),
    defaultUrl: DEFAULT_LIBRARY_URL,
    envVarName: 'PROFILE_LIBRARY_URL',
    url: options.url,
    subpath: 'profiles',
    validateEntry: validProfile,
    entryListKey: 'profiles',
  });
  return {
    url: fetcher.url,
    catalog: fetcher.getCatalog,
    category: fetcher.getCategory,
    // `find` keeps its old name and its old return shape (the bare profile,
    // not `{ entry, categoryId }`) — nothing that already calls `library.find`
    // needs to change.
    find: (id) => fetcher.install(id).then((result) => result.entry),
    lastError: fetcher.lastError,
  };
}
