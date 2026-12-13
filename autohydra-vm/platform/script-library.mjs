/**
 * Downloadable scripts — the library that lives in the shared
 * `MadeBySaints/autohydra-addons` repository, under its `scripts/` subfolder
 * (`autohydra-addons/main/scripts/catalog.json` +
 * `autohydra-addons/main/scripts/categories/<id>.json`; see ../scripts-library
 * SCHEMA.md, the not-yet-pushed scaffold this shape was drafted from).
 *
 * Built on the same fetch/cache/validate machinery as the profile library
 * (./library.mjs) and the prefab library (./prefab-library.mjs), through
 * ./catalog-fetcher.mjs — same timeout, size cap, cache TTL and
 * cache-fallback-on-fetch-failure, just pointed at this repo's `scripts/`
 * subpath and validating with this file's own `validLibraryScript`.
 *
 * Downloading a script is not enabling it: installing a catalog entry only
 * creates a disabled `source: 'library'` script record, through
 * `createScriptRecord` (./scripts.mjs) — the exact same "build and append a
 * script" step `POST /api/scripts` uses for a hand-written one. The owner
 * still has to switch it on, exactly like a script they wrote themselves.
 */
import path from 'node:path';
import { createCatalogFetcher } from './catalog-fetcher.mjs';

export const DEFAULT_ADDONS_URL = 'https://raw.githubusercontent.com/MadeBySaints/autohydra-addons/main';

const RUNTIMES = ['node', 'bash', 'cmd'];
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;
const DOC_MIN = 100;
const DOC_MAX = 6000;
const CODE_MAX = 20000;

const text = (value) => String(value ?? '').trim();
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

function validLibraryScopes(raw, id) {
  const scopes = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const normalized = { machine: Boolean(scopes.machine), workspace: Boolean(scopes.workspace), vm: Boolean(scopes.vm) };
  if (!normalized.machine && !normalized.workspace && !normalized.vm) {
    throw badRequest(`Script ${id} declares no scope.`);
  }
  return normalized;
}

/**
 * One script from the catalog, normalized; throws a 400 when the file is
 * malformed. Per SCHEMA.md this is a slightly different shape than a
 * stored script record (./scripts.mjs's `validScript`): a catalog entry also
 * carries `category`, `summary` and `tags` for browsing the library, none of
 * which `validScript` tracks — those three are dropped when a catalog entry
 * becomes an installed script record.
 */
export function validLibraryScript(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('That script is not an object.');
  const id = text(raw.id);
  if (!ID_RE.test(id)) throw badRequest('That script has no usable id.');
  const name = text(raw.name);
  if (!name) throw badRequest(`Script ${id} has no usable name.`);
  const doc = text(raw.doc);
  if (doc.length < DOC_MIN) throw badRequest(`Script ${id} has no doc.`);
  if (doc.length > DOC_MAX) throw badRequest(`Script ${id} has more than ${DOC_MAX} characters of doc.`);
  const runtime = text(raw.runtime);
  if (!RUNTIMES.includes(runtime)) throw badRequest(`Script ${id} has no usable runtime.`);
  const code = String(raw.code ?? '');
  if (!code.trim()) throw badRequest(`Script ${id} has no code.`);
  if (code.length > CODE_MAX) throw badRequest(`Script ${id} has more than ${CODE_MAX} characters of code.`);
  const scopes = validLibraryScopes(raw.scopes, id);
  return {
    id,
    name: name.slice(0, 80),
    category: text(raw.category).slice(0, 40) || 'Library',
    summary: text(raw.summary).slice(0, 200),
    doc,
    runtime,
    code,
    scopes,
    tags: (Array.isArray(raw.tags) ? raw.tags : []).map(text).filter(Boolean).slice(0, 6),
  };
}

export function createScriptLibrary(dir, options = {}) {
  const fetcher = createCatalogFetcher({
    cacheDir: path.join(dir, 'script-library'),
    defaultUrl: DEFAULT_ADDONS_URL,
    envVarName: 'SCRIPT_LIBRARY_URL',
    url: options.url,
    subpath: 'scripts',
    validateEntry: validLibraryScript,
    entryListKey: 'scripts',
  });
  return {
    url: fetcher.url,
    catalog: fetcher.getCatalog,
    category: fetcher.getCategory,
    // Unlike library.mjs's `find`, this keeps `categoryId` alongside the
    // entry: the install route needs it to build the installed script's
    // `originUrl` (there is no per-script raw file to point at, only the
    // category file it lives in).
    find: fetcher.install,
    lastError: fetcher.lastError,
  };
}
