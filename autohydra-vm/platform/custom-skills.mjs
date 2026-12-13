/**
 * Custom skills: the two tiers a skill can have beyond the built-in stations in
 * ./operator.mjs's `SKILLS`.
 *
 * - Library: downloaded from `MadeBySaints/autohydra-addons/skills/` by
 *   ./skill-library.mjs, stored as `source: 'library'`.
 * - User: the owner ticks tools in the dashboard, stored as `source: 'user'`.
 *
 * Both are one record in `store.data.customSkills`. `listSkills()` merges the
 * built-ins (tagged `source: 'builtin'`) with them, in that order, and every
 * route and the state payload read that one function.
 *
 * There is no risk acknowledgement here, on purpose. A script carries `code`,
 * which is new and arbitrary, so `POST /api/scripts` needs
 * `settings.scriptsRiskAckAt`. A skill has no code: it only names tools this
 * build already has, and each of those keeps its own approval and danger policy
 * (./guard.mjs) and its own station gate. A `RISK_ACK_REQUIRED` check here
 * would claim a risk that does not exist — do not add one.
 *
 * A skill may not define a new tool, either. New capability is a Script
 * (./scripts.mjs); a skill only narrows what an agent is offered.
 */
import { SKILLS, TOOLS } from './operator.mjs';

export const SOURCES = ['builtin', 'library', 'user'];
export const MAX_SKILL_TOOLS = 24;
export const SKILL_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;

const NAME_MAX = 60;
const BLURB_MAX = 200;
const CATEGORY_MAX = 40;
const SUMMARY_MAX = 200;
const TAGS_MAX = 6;

const text = (value) => String(value ?? '').trim();
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const now = () => new Date().toISOString();

/**
 * Every static tool this build has, with the station that offers it and the
 * tool's real description, so the dashboard's picker never keeps a second copy
 * that can drift. Connector tools are not here: they exist only while a
 * connection is open, and they are granted by the Connections station alone.
 */
export function toolCatalog() {
  return TOOLS.map((tool) => {
    const name = text(tool && tool.function && tool.function.name);
    const station = SKILLS.find((skill) => skill.tools.includes(name));
    return {
      name,
      station: station ? station.id : '',
      description: text(tool && tool.function && tool.function.description).replace(/\s+/g, ' '),
    };
  }).filter((tool) => tool.name);
}

/** The tool names a custom skill is allowed to name: the live registry, nothing else. */
export function liveToolNames() {
  return toolCatalog().map((tool) => tool.name);
}

export function customSkillsOf(store) {
  const list = store && store.data ? store.data.customSkills : null;
  return Array.isArray(list) ? list : [];
}

/** Built-in ids first, then every custom id — the one id list `normalizeSkills` needs. */
export function skillIds(store) {
  return [...SKILLS.map((skill) => skill.id), ...customSkillsOf(store).map((skill) => skill.id)];
}

/** The built-in catalog plus the owner's own skills, in that order. */
export function listSkills(store) {
  return [
    ...SKILLS.map((skill) => ({ ...skill, source: 'builtin', originUrl: '' })),
    ...customSkillsOf(store),
  ];
}

export function customSkillById(store, id) {
  const wanted = text(id);
  if (!wanted) return null;
  return customSkillsOf(store).find((skill) => skill.id === wanted) || null;
}

function normalizeTags(value) {
  return (Array.isArray(value) ? value : []).map(text).filter(Boolean).slice(0, TAGS_MAX);
}

/**
 * One custom skill, normalized; throws a 400 on bad input. `body` may be
 * partial — a field it omits falls back to `existing` — the same merge
 * `validScript` uses, so a one-field PATCH is safe.
 *
 * `ids` is every id already taken (built-in and custom, minus the record being
 * edited); `tools` is the live registry, defaulting to `liveToolNames()`. A tool
 * name that is not in the live registry can never pass, which is the point:
 * `login`, a driver's own tool, or anything a future build dropped is refused by
 * name, not by shape.
 */
export function validCustomSkill(raw, { existing = null, ids = [], tools = null } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('A skill must be an object.');
  const current = existing && typeof existing === 'object' ? existing : {};

  const id = text(raw.id ?? current.id);
  if (!SKILL_ID_RE.test(id)) {
    throw badRequest(`"${id || 'that id'}" is not a valid skill id (e.g. "read-only-analyst").`);
  }
  if (current.id && id !== current.id) throw badRequest(`A skill's id cannot change ("${current.id}").`);
  const builtin = SKILLS.find((skill) => skill.id === id);
  if (builtin) throw badRequest(`"${id}" is the built-in skill "${builtin.name}". Choose another id.`);
  const reserved = new Set((Array.isArray(ids) ? ids : []).filter((taken) => taken !== current.id));
  if (reserved.has(id)) throw badRequest(`"${id}" is already used by another skill. Choose another id.`);

  const name = text(raw.name ?? current.name);
  if (!name) throw badRequest('`name` is required.');
  if (name.length > NAME_MAX) throw badRequest(`\`name\` is limited to ${NAME_MAX} characters.`);

  const blurb = text(raw.blurb ?? current.blurb ?? '');
  if (blurb.length > BLURB_MAX) throw badRequest(`\`blurb\` is limited to ${BLURB_MAX} characters.`);

  const live = new Set(Array.isArray(tools) && tools.length ? tools : liveToolNames());
  const asked = raw.tools !== undefined ? raw.tools : current.tools;
  const wanted = [...new Set((Array.isArray(asked) ? asked : []).map(text).filter(Boolean))];
  if (!wanted.length) throw badRequest('`tools` needs at least one tool.');
  if (wanted.length > MAX_SKILL_TOOLS) throw badRequest(`A skill is limited to ${MAX_SKILL_TOOLS} tools.`);
  const unknown = wanted.filter((tool) => !live.has(tool));
  if (unknown.some((tool) => tool.startsWith('custom_'))) {
    throw badRequest('Connections are granted by the Connections skill, not by a bundle.');
  }
  if (unknown.length) {
    throw badRequest(`Unknown tool(s): ${unknown.join(', ')}. A skill can only name tools this app has.`);
  }
  // Registry order, so two skills naming the same tools read the same way.
  const order = toolCatalog().map((tool) => tool.name);
  const selected = wanted.filter((tool) => live.has(tool));
  const ordered = order.filter((tool) => selected.includes(tool))
    .concat(selected.filter((tool) => !order.includes(tool)));

  const source = text(raw.source ?? current.source) || 'user';
  if (!SOURCES.includes(source) || source === 'builtin') {
    throw badRequest(`\`source\` must be one of ${SOURCES.filter((one) => one !== 'builtin').join(', ')}.`);
  }
  const library = source === 'library';
  return {
    id,
    name,
    blurb,
    tools: ordered,
    // Browsing fields belong to a downloaded card; a hand-made skill has none.
    category: library ? text(raw.category ?? current.category).slice(0, CATEGORY_MAX) : '',
    summary: library ? text(raw.summary ?? current.summary).slice(0, SUMMARY_MAX) : '',
    tags: library ? normalizeTags(raw.tags ?? current.tags) : [],
    source,
    originUrl: library ? text(raw.originUrl ?? current.originUrl) : '',
  };
}

/**
 * A unique kebab-case id from a display name — the same slugify-and-dedupe
 * `slugifyScriptId` does, forced into the two-word shape `validCustomSkill`
 * requires.
 */
export function slugifyCustomSkillId(name, usedIds = []) {
  const used = new Set(usedIds);
  let base = String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  if (!base) base = 'skill';
  if (!SKILL_ID_RE.test(base)) base = `${base}-skill`;
  let id = base;
  let n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  return id;
}

/**
 * Build and append one custom skill record, then save — the one "create a
 * skill" step shared by `POST /api/skills/custom` (the owner ticks tools) and the
 * skill library's install route (the entry comes from a downloaded catalog
 * instead). `overrides` wins over `fields`, so a caller can pin what the creator
 * never chooses for themselves: `source`, and (for a library install) `id` and
 * `originUrl`.
 */
export function createCustomSkill(store, fields = {}, overrides = {}) {
  const usedIds = skillIds(store);
  // An id the caller pins is never overwritten: `validCustomSkill` refuses it
  // when it is taken. Otherwise a fresh one is slugified from the name.
  const id = text(overrides.id || fields.id) || slugifyCustomSkillId(fields.name, usedIds);
  const normalized = validCustomSkill({ ...fields, ...overrides, id }, { ids: usedIds });
  const stamp = now();
  const skill = { ...normalized, createdAt: stamp, updatedAt: stamp };
  if (!Array.isArray(store.data.customSkills)) store.data.customSkills = [];
  store.data.customSkills.push(skill);
  store.save();
  return skill;
}

/**
 * Drop every tool name the live registry no longer has, and remember that it
 * was dropped (`droppedTools`) so the card can say so. Runs at boot, and a store
 * never fails to open because of a skill: a stale name grants nothing at use
 * time anyway, because the gate reads the live registry.
 */
export function pruneCustomSkills(store) {
  const live = new Set(liveToolNames());
  const dropped = [];
  for (const skill of customSkillsOf(store)) {
    const tools = Array.isArray(skill.tools) ? skill.tools.map(text).filter(Boolean) : [];
    const gone = tools.filter((tool) => !live.has(tool));
    if (!gone.length) continue;
    skill.tools = tools.filter((tool) => live.has(tool));
    skill.droppedTools = [...new Set([...(Array.isArray(skill.droppedTools) ? skill.droppedTools : []), ...gone])];
    skill.updatedAt = now();
    dropped.push({ id: skill.id, tools: skill.droppedTools });
  }
  return dropped;
}

/**
 * A library skill is read-only in place: its name, blurb and tools come from a
 * published catalog, so it is updated by reinstalling, never by a PATCH. A user
 * skill is fully editable.
 */
export function assertCustomSkillEditable(skill) {
  if (skill && skill.source === 'library') {
    throw badRequest(`"${skill.name || skill.id}" came from the library and is read-only here. Reinstall it to update it.`);
  }
}
