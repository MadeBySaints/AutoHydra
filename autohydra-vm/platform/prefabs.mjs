/**
 * Office prefabs: a template for a whole Office -> Studio(s) -> Department(s)
 * -> Crew(s) -> Agent(s) structure, applied on demand to actually build that
 * structure. `BUILTIN_PREFABS` (./builtin-prefabs.mjs) ships with the
 * platform; the owner's own (today, only ever installed from the prefab
 * library — see ./prefab-library.mjs) live in the store's `prefabs`, tagged
 * `source: 'library'` or `source: 'user'`. `listPrefabs()` merges the two,
 * the same way `scripts.mjs`'s `listScripts()` merges built-in and owned
 * scripts.
 *
 * Applying a prefab is not editing the template: `applyPrefab` reads it and
 * creates real offices/studios/departments/crews/agents from it. None of the
 * office/studio/department/crew creation rules, or the profile-hiring rule,
 * are re-implemented here — `server.mjs` already owns all of that (the same
 * validation `POST /api/offices` etc. use, and the same "hire from a
 * profile" step a studio's own auto-staffing uses), so it is passed in as
 * `deps` (see `applyPrefab`'s own doc comment) instead of duplicated.
 */
import { BUILTIN_PREFABS } from './builtin-prefabs.mjs';

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;
const NAME_MAX = 80;
const SUMMARY_MAX = 200;
const DOC_MAX = 6000;
const CATEGORY_MAX = 40;
const SEAT_COUNT_MAX = 20;
export const SOURCES = ['builtin', 'library', 'user'];
// Mirrors server.mjs's own OFFICE_ACCENTS constant. Kept as its own local
// copy rather than imported — this module is validation-only and must never
// import server.mjs (server.mjs is the one that imports *this*); the same
// per-module small-enum duplication already exists between library.mjs's
// EFFORTS and server.mjs's own (different) EFFORTS list.
export const OFFICE_ACCENTS = ['cyan', 'violet', 'ember', 'moss', 'slate'];

const text = (value) => String(value ?? '').trim();
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

function validAgentSeat(raw, crewName) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest(`Each agent seat in "${crewName}" must be an object.`);
  }
  const profileId = text(raw.profileId);
  if (!profileId) throw badRequest(`Each agent seat in "${crewName}" needs a \`profileId\`.`);
  const rawCount = Math.round(Number(raw.count));
  const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(SEAT_COUNT_MAX, rawCount)) : 1;
  return { profileId, count };
}

function validCrewTemplate(raw) {
  const name = text(raw?.name);
  if (!name) throw badRequest('Each crew in a prefab needs a `name`.');
  const agents = (Array.isArray(raw?.agents) ? raw.agents : []).map((seat) => validAgentSeat(seat, name));
  return { name: name.slice(0, NAME_MAX), agents };
}

function validDepartmentTemplate(raw) {
  const name = text(raw?.name);
  if (!name) throw badRequest('Each department in a prefab needs a `name`.');
  const crews = (Array.isArray(raw?.crews) ? raw.crews : []).map(validCrewTemplate);
  return { name: name.slice(0, NAME_MAX), crews };
}

function validStudioTemplate(raw) {
  const name = text(raw?.name);
  if (!name) throw badRequest('Each studio in a prefab needs a `name`.');
  const departments = (Array.isArray(raw?.departments) ? raw.departments : []).map(validDepartmentTemplate);
  return { name: name.slice(0, NAME_MAX), departments };
}

function validOfficeTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('A prefab needs an `office`.');
  const name = text(raw.name);
  if (!name) throw badRequest('`office.name` is required.');
  const accent = text(raw.accent).toLowerCase();
  if (!OFFICE_ACCENTS.includes(accent)) throw badRequest(`\`office.accent\` must be one of ${OFFICE_ACCENTS.join(', ')}.`);
  const studios = (Array.isArray(raw.studios) ? raw.studios : []).map(validStudioTemplate);
  return { name: name.slice(0, NAME_MAX), accent, studios };
}

/**
 * One prefab, normalized; throws a 400 when the file is malformed. `body` may
 * be partial — a field it omits falls back to `existing` — the same merge
 * `validScript`/`validTask` already use, so a one-field PATCH is safe (even
 * though nothing patches a prefab today; kept for the same reason those do).
 */
export function validPrefab(body = {}, existing = null) {
  const current = existing && typeof existing === 'object' ? existing : {};

  const id = text(body.id ?? current.id);
  if (!ID_RE.test(id)) throw badRequest('`id` must be kebab-case with at least two words, e.g. "indie-game-studio".');

  const name = text(body.name ?? current.name);
  if (!name) throw badRequest('`name` is required.');
  if (name.length > NAME_MAX) throw badRequest(`\`name\` is limited to ${NAME_MAX} characters.`);

  const summary = text(body.summary ?? current.summary ?? '');
  if (summary.length > SUMMARY_MAX) throw badRequest(`\`summary\` is limited to ${SUMMARY_MAX} characters.`);

  const doc = text(body.doc ?? current.doc ?? '');
  if (doc.length > DOC_MAX) throw badRequest(`\`doc\` is limited to ${DOC_MAX} characters.`);

  const category = text(body.category ?? current.category ?? '').slice(0, CATEGORY_MAX) || 'Prefab';

  const office = validOfficeTemplate(body.office ?? current.office);

  const rawTags = body.tags !== undefined ? body.tags : current.tags;
  const tags = (Array.isArray(rawTags) ? rawTags : []).map(text).filter(Boolean).slice(0, 6);

  const source = text(body.source ?? current.source) || 'user';
  if (!SOURCES.includes(source)) throw badRequest(`\`source\` must be one of ${SOURCES.join(', ')}.`);
  const originUrl = source === 'library' ? text(body.originUrl ?? current.originUrl) : '';

  return { id, name, summary, doc, category, office, tags, source, originUrl };
}

/**
 * The built-in catalog plus the owner's own prefabs (today, only ever
 * arriving via the prefab library's install route), in that order.
 */
export function listPrefabs(store) {
  const builtins = BUILTIN_PREFABS.map((prefab) => ({ ...prefab, source: 'builtin', originUrl: '' }));
  const owned = Array.isArray(store?.data?.prefabs) ? store.data.prefabs : [];
  return [...builtins, ...owned];
}

export function prefabById(store, id) {
  const wanted = text(id);
  if (!wanted) return null;
  return listPrefabs(store).find((prefab) => prefab.id === wanted) || null;
}

/**
 * Apply a prefab: build its whole office -> studio -> department -> crew ->
 * agent tree for real, in the store. `options.targetOfficeId` reuses an
 * existing office instead of creating a new one named after the prefab's own
 * `office.name`; `options.useBenchAgents` tries reassigning idle agents
 * before hiring fresh ones from a profile (every seat is hired fresh when it
 * is false, or once the bench runs out).
 *
 * `deps` — the server.mjs primitives this calls into rather than
 * duplicating (mirrors how `runScript` in ./scripts.mjs takes its
 * `hostShell`/`vmShell` runners as options instead of importing them):
 * - `officeById(id)` -> office | undefined
 * - `createOffice(fields)` -> office                (validates + pushes to the store)
 * - `createWorkspace(fields)` -> workspace           (a studio; validates + pushes)
 * - `createDepartment(fields)` -> department         (validates + pushes)
 * - `createCrew(fields)` -> crew                     (validates + pushes)
 * - `allProfiles()` -> profile[]                     (built-in + installed library profiles)
 * - `unemployedAgents()` -> `{ id, name, reason }[]` (reason: 'no studio' | 'no task')
 * - `agentById(id)` -> agent | undefined
 * - `hireFromProfile(profile, workspace)` -> agent   (creates + pushes a fresh agent)
 * - `assignAgentToCrew(agent, crew, workspace)`      (reassigns an existing or just-hired agent into one crew)
 *
 * Bench reuse (`useBenchAgents: true`) only ever claims an agent whose
 * `unemployedAgents()` reason is `'no studio'` — exactly the "free to hire"
 * agents a studio's own auto-staffing (`staffTask` in server.mjs) would pull
 * from for a *new* workspace; an agent idling on an existing studio's roster
 * (`'no task'`) is left alone. There is no stored field linking an agent back
 * to the profile it was hired from, so "built from that same profileId" is
 * approximated by matching `agent.category` against `profile.category`
 * (`agentFromProfile` sets exactly that field) before falling back to
 * whichever idle agent is next.
 *
 * Returns `{ office, studiosCreated, departmentsCreated, crewsCreated,
 * agentsHired, agentsReassigned }`.
 */
export function applyPrefab(store, prefab, options = {}, deps) {
  if (!prefab || typeof prefab !== 'object') throw badRequest('That prefab does not exist.');
  if (!deps) throw new Error('applyPrefab needs its deps.');
  const useBenchAgents = Boolean(options.useBenchAgents);
  const targetOfficeId = text(options.targetOfficeId);

  let office = null;
  if (targetOfficeId) {
    office = deps.officeById(targetOfficeId);
    if (!office) throw badRequest('That office does not exist.');
  } else {
    office = deps.createOffice({ name: prefab.office.name, accent: prefab.office.accent });
  }

  const profiles = deps.allProfiles();
  let studiosCreated = 0;
  let departmentsCreated = 0;
  let crewsCreated = 0;
  let agentsHired = 0;
  let agentsReassigned = 0;

  // Bench candidates are claimed as they are used, so two seats in the same
  // apply (even across crews) never fight over the same idle agent.
  const bench = useBenchAgents ? deps.unemployedAgents().filter((entry) => entry.reason === 'no studio') : [];
  const claimBenchAgent = (profile) => {
    if (!bench.length) return null;
    let index = bench.findIndex((entry) => {
      const agent = deps.agentById(entry.id);
      return agent && profile && agent.category && agent.category === profile.category;
    });
    if (index === -1) index = 0;
    const [claimed] = bench.splice(index, 1);
    return deps.agentById(claimed.id);
  };

  for (const studioTpl of prefab.office.studios) {
    const workspace = deps.createWorkspace({ name: studioTpl.name, officeId: office.id });
    studiosCreated += 1;
    for (const deptTpl of studioTpl.departments) {
      const department = deps.createDepartment({ name: deptTpl.name, workspaceId: workspace.id });
      departmentsCreated += 1;
      for (const crewTpl of deptTpl.crews) {
        const crew = deps.createCrew({ name: crewTpl.name, departmentId: department.id });
        crewsCreated += 1;
        for (const seat of crewTpl.agents) {
          const profile = profiles.find((entry) => entry.id === seat.profileId);
          if (!profile) throw badRequest(`Unknown profile "${seat.profileId}" in "${crewTpl.name}".`);
          for (let i = 0; i < seat.count; i += 1) {
            let agent = useBenchAgents ? claimBenchAgent(profile) : null;
            if (agent) {
              agentsReassigned += 1;
            } else {
              agent = deps.hireFromProfile(profile, workspace);
              agentsHired += 1;
            }
            deps.assignAgentToCrew(agent, crew, workspace);
          }
        }
      }
    }
  }

  return { office, studiosCreated, departmentsCreated, crewsCreated, agentsHired, agentsReassigned };
}
