/**
 * Downloadable skills — the library that lives in the shared
 * `MadeBySaints/autohydra-addons` repository, under its `skills/` subfolder
 * (`autohydra-addons/main/skills/catalog.json` +
 * `autohydra-addons/main/skills/categories/<id>.json`), the fourth catalog
 * alongside `profiles/`, `scripts/` and `prefabs/`.
 *
 * Built on the same fetch/cache/validate machinery as the other three, through
 * ./catalog-fetcher.mjs — same timeout, size cap, cache TTL and
 * cache-fallback-on-fetch-failure, just pointed at this repository's `skills/`
 * subpath and validating with this file's own `validLibrarySkill`.
 *
 * A skill is a named set of tool names, so a catalog entry is checked for shape
 * here and for real tool names at install time, by `validCustomSkill`
 * (./custom-skills.mjs) against this build's live tool registry. Installing a
 * skill creates a `source: 'library'` record; it grants nothing until the owner
 * switches it on for an agent, exactly like a skill they made themselves.
 */
import path from 'node:path';
import { createCatalogFetcher } from './catalog-fetcher.mjs';
import { DEFAULT_ADDONS_URL } from './script-library.mjs';
import { MAX_SKILL_TOOLS, SKILL_ID_RE } from './custom-skills.mjs';

export { DEFAULT_ADDONS_URL };

const NAME_MAX = 60;
const BLURB_MAX = 200;
const SUMMARY_MAX = 200;
const CATEGORY_MAX = 40;
const TAGS_MAX = 6;

const text = (value) => String(value ?? '').trim();
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * One skill from the catalog, normalized; throws a 400 when the file is
 * malformed. This is the shape a browsing card needs (`category`, `summary`,
 * `tags`), not yet a stored record: `source` and `originUrl` are added by the
 * install route, and the tool names are checked against the live registry
 * there, by `validCustomSkill`.
 */
export function validLibrarySkill(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('That skill is not an object.');
  const id = text(raw.id);
  if (!SKILL_ID_RE.test(id)) throw badRequest('That skill has no usable id.');
  const name = text(raw.name);
  if (!name) throw badRequest(`Skill ${id} has no usable name.`);
  if (name.length > NAME_MAX) throw badRequest(`Skill ${id} has a name longer than ${NAME_MAX} characters.`);
  const tools = [...new Set((Array.isArray(raw.tools) ? raw.tools : []).map(text).filter(Boolean))];
  if (!tools.length) throw badRequest(`Skill ${id} names no tools.`);
  if (tools.length > MAX_SKILL_TOOLS) throw badRequest(`Skill ${id} names more than ${MAX_SKILL_TOOLS} tools.`);
  return {
    id,
    name,
    blurb: text(raw.blurb).slice(0, BLURB_MAX),
    category: text(raw.category).slice(0, CATEGORY_MAX) || 'Library',
    summary: text(raw.summary).slice(0, SUMMARY_MAX),
    tools,
    tags: (Array.isArray(raw.tags) ? raw.tags : []).map(text).filter(Boolean).slice(0, TAGS_MAX),
  };
}

export function createSkillLibrary(dir, options = {}) {
  const fetcher = createCatalogFetcher({
    cacheDir: path.join(dir, 'skill-library'),
    defaultUrl: DEFAULT_ADDONS_URL,
    envVarName: 'SKILL_LIBRARY_URL',
    url: options.url,
    subpath: 'skills',
    validateEntry: validLibrarySkill,
    entryListKey: 'skills',
  });
  return {
    url: fetcher.url,
    catalog: fetcher.getCatalog,
    category: fetcher.getCategory,
    // Keeps `categoryId` alongside the entry, like script-library.mjs's `find`:
    // the install route uses it to build the installed skill's `originUrl`.
    find: fetcher.install,
    lastError: fetcher.lastError,
  };
}
