/**
 * Downloadable office prefabs — the library that lives in the shared
 * `MadeBySaints/autohydra-addons` repository, under its `prefabs/` subfolder
 * (`autohydra-addons/main/prefabs/catalog.json` +
 * `autohydra-addons/main/prefabs/categories/<id>.json`), the same repository
 * the script library (./script-library.mjs) fetches its own `scripts/`
 * subfolder from.
 *
 * Built on the same fetch/cache/validate machinery as the profile library
 * (./library.mjs) and the script library, through ./catalog-fetcher.mjs —
 * same timeout, size cap, cache TTL and cache-fallback-on-fetch-failure,
 * just pointed at this repo's `prefabs/` subpath.
 *
 * A catalog entry here is a full prefab object (id/name/summary/doc/
 * category/office/tags — see ./prefabs.mjs's doc comment for the exact
 * shape), so this module validates with `validPrefab` itself rather than
 * keeping a second, parallel validator in sync with it.
 *
 * Downloading a prefab is not applying it: installing a catalog entry only
 * adds it to the store's `prefabs` (tagged `source: 'library'`), the same
 * catalog `GET /api/prefabs` already lists built-ins from. The owner still
 * has to call `POST /api/prefabs/:id/apply` to actually build anything.
 */
import path from 'node:path';
import { createCatalogFetcher } from './catalog-fetcher.mjs';
import { validPrefab } from './prefabs.mjs';
import { DEFAULT_ADDONS_URL } from './script-library.mjs';

export { DEFAULT_ADDONS_URL };

export function createPrefabLibrary(dir, options = {}) {
  const fetcher = createCatalogFetcher({
    cacheDir: path.join(dir, 'prefab-library'),
    defaultUrl: DEFAULT_ADDONS_URL,
    envVarName: 'PREFAB_LIBRARY_URL',
    url: options.url,
    subpath: 'prefabs',
    validateEntry: validPrefab,
    entryListKey: 'prefabs',
  });
  return {
    url: fetcher.url,
    catalog: fetcher.getCatalog,
    category: fetcher.getCategory,
    // Keeps `categoryId` alongside the entry, like script-library.mjs's
    // `find` — the install route uses it to build the installed prefab's
    // `originUrl` (there is no per-prefab raw file, only the category file
    // it lives in).
    find: fetcher.install,
    lastError: fetcher.lastError,
  };
}
