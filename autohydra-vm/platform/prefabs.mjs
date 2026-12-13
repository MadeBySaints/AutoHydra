/**
 * Office prefabs: a template for a whole Office -> Studio(s) -> Department(s)
 * -> Crew(s) -> Agent(s) structure, applied on demand to actually build that
 * structure. `BUILTIN_PREFABS` (./builtin-prefabs.mjs) ships with the
 * platform; the owner's own (installed from the prefab library — see
 * ./prefab-library.mjs — or exported from one of their own offices, see
 * `POST /api/offices/:id/export-prefab` in server.mjs) live in the store's
 * `prefabs`, tagged `source: 'library'` or `source: 'user'`. `listPrefabs()`
 * merges the two, the same way `scripts.mjs`'s `listScripts()` merges
 * built-in and owned scripts.
 *
 * A crew's `agents` array holds two kinds of slot: `{ profileId, count }`
 * hires fresh from a known library profile (or reuses a bench agent — see
 * `applyPrefab`'s own doc comment); `{ agentSnapshot }` instead carries one
 * whole agent — the exact no-secrets shape `agentBackup()` (./agent-backup.mjs)
 * already produces for a real agent — and always creates exactly one brand
 * new agent built from it. A crew may also carry a sibling `tasks` array,
 * each entry naming an `agentSlotIndex` into that same crew's `agents` array,
 * for the agent that slot produces to be given that task once the prefab is
 * applied.
 *
 * Applying a prefab is not editing the template: `applyPrefab` reads it and
 * creates real offices/studios/departments/crews/agents/tasks from it. None
 * of the office/studio/department/crew/task creation rules, or the
 * profile-hiring rule, are re-implemented here — `server.mjs` already owns
 * all of that (the same validation `POST /api/offices` etc. use, and the same
 * "hire from a profile" step a studio's own auto-staffing uses), so it is
 * passed in as `deps` (see `applyPrefab`'s own doc comment) instead of
 * duplicated.
 */
import { BUILTIN_PREFABS } from './builtin-prefabs.mjs';
import { parseAgentBackup } from './agent-backup.mjs';
import { MIN_STEPS, MAX_STEPS } from './limits.mjs';

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;
const NAME_MAX = 80;
const SUMMARY_MAX = 200;
const DOC_MAX = 6000;
const CATEGORY_MAX = 40;
const SEAT_COUNT_MAX = 20;
const TASK_GOAL_MAX = 12000;
const TASK_EVERY_MINUTES_MAX = 1440;
export const SOURCES = ['builtin', 'library', 'user'];
// Mirrors server.mjs's own OFFICE_ACCENTS constant. Kept as its own local
// copy rather than imported — this module is validation-only and must never
// import server.mjs (server.mjs is the one that imports *this*); the same
// per-module small-enum duplication already exists between library.mjs's
// EFFORTS and server.mjs's own (different) EFFORTS list.
export const OFFICE_ACCENTS = ['cyan', 'violet', 'ember', 'moss', 'slate'];
// Mirrors server.mjs's own (also locally duplicated) EFFORTS list, for a
// crew-level task template's `effort`.
const EFFORTS = ['auto', 'low', 'medium', 'high'];
// Mirrors agent-backup.mjs's own (unexported) SCOPES, for an agentSnapshot's `scope`.
const SNAPSHOT_SCOPES = ['machine', 'workspace'];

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

// A placeholder studio, used only to satisfy `parseAgentBackup`'s own rule
// that a workspace-scope row names a studio that exists in the install it is
// checked against. That rule is meaningless for a template snapshot:
// `applyPrefab` never reads this field back out to find a studio — the agent
// it creates from a snapshot is always seated in whichever studio its own
// crew belongs to once applied (`assignAgentToCrew` sets its real scope and
// workspace itself). So validation always runs the row through as
// workspace-scope, against a workspace guaranteed to resolve, and the
// snapshot's own `scope` (and `workspace` name) are kept exactly as given
// rather than this placeholder.
const SNAPSHOT_PLACEHOLDER_WORKSPACE = { id: 'prefab-template-workspace', name: 'Prefab template workspace' };

/**
 * The second agent-slot shape a crew's `agents` array may hold: one whole
 * agent, not a profile to hire from. `raw` is exactly `agentBackup()`'s own
 * per-agent shape (name, instructions, route, model, scope, workspace,
 * effort, contextTokens, maxSteps, memory, and the optional baseUrl/skills/
 * style/category) — reusing `parseAgentBackup`'s field validation instead of
 * re-deriving it by hand.
 */
function validAgentSnapshot(raw, crewName) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest(`The agent snapshot in "${crewName}" must be an object.`);
  }
  const scope = text(raw.scope) || 'workspace';
  if (!SNAPSHOT_SCOPES.includes(scope)) {
    throw badRequest(`The agent snapshot in "${crewName}" needs \`scope\` to be machine or workspace.`);
  }
  let fields;
  try {
    fields = parseAgentBackup(
      { agents: [{ ...raw, scope: 'workspace', workspace: SNAPSHOT_PLACEHOLDER_WORKSPACE.name }] },
      { workspaces: [SNAPSHOT_PLACEHOLDER_WORKSPACE] },
    ).agents[0];
  } catch (error) {
    throw badRequest(`Bad agent snapshot in "${crewName}": ${error.message}`);
  }
  return {
    name: fields.name,
    instructions: fields.instructions,
    route: fields.route,
    model: fields.model,
    scope,
    workspace: text(raw.workspace),
    effort: fields.effort,
    contextTokens: fields.contextTokens,
    maxSteps: fields.maxSteps,
    memory: fields.memory,
    baseUrl: fields.baseUrl,
    skills: fields.skills,
    style: fields.style,
    category: fields.category,
  };
}

/**
 * One entry in a crew's `agents` array: either a profile-hire seat
 * (`{ profileId, count }`) or a full agent snapshot (`{ agentSnapshot }`) —
 * exactly one of the two, never neither, never both.
 */
function validAgentSlot(raw, crewName) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest(`Each agent seat in "${crewName}" must be an object.`);
  }
  const hasProfile = raw.profileId !== undefined;
  const hasSnapshot = raw.agentSnapshot !== undefined;
  if (hasProfile && hasSnapshot) {
    throw badRequest(`Each agent seat in "${crewName}" must be a profile hire OR an agent snapshot, not both.`);
  }
  if (hasSnapshot) return { agentSnapshot: validAgentSnapshot(raw.agentSnapshot, crewName) };
  if (hasProfile) return validAgentSeat(raw, crewName);
  throw badRequest(`Each agent seat in "${crewName}" needs either \`profileId\` (with an optional \`count\`) or \`agentSnapshot\`.`);
}

/**
 * One entry in a crew's optional `tasks` array: a task card to create once
 * the prefab is applied, assigned to whichever agent `agentSlotIndex` (an
 * index into that same crew's `agents` array) ends up producing — when that
 * slot's `count` is more than 1, the first agent it creates. `slotCount` is
 * that crew's own `agents.length`, so a bad index is caught here rather than
 * at apply time.
 */
function validCrewTask(raw, crewName, slotCount) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest(`Each task in "${crewName}" must be an object.`);
  }
  const name = text(raw.name).slice(0, NAME_MAX);
  const goal = text(raw.goal);
  if (!goal) throw badRequest(`Each task in "${crewName}" needs a \`goal\`.`);
  if (goal.length > TASK_GOAL_MAX) throw badRequest(`A task's \`goal\` in "${crewName}" is limited to ${TASK_GOAL_MAX} characters.`);

  const rawIndex = raw.agentSlotIndex;
  const agentSlotIndex = Math.round(Number(rawIndex));
  if (rawIndex === undefined || rawIndex === null || rawIndex === ''
    || !Number.isFinite(agentSlotIndex) || agentSlotIndex < 0 || agentSlotIndex >= slotCount) {
    throw badRequest(`Each task in "${crewName}" needs an \`agentSlotIndex\` naming one of that crew's agent slots (0 to ${Math.max(slotCount - 1, 0)}).`);
  }

  const effort = raw.effort === undefined || raw.effort === null || raw.effort === '' ? 'auto' : text(raw.effort).toLowerCase();
  if (!EFFORTS.includes(effort)) throw badRequest(`A task's \`effort\` in "${crewName}" must be one of ${EFFORTS.join(', ')}.`);

  let maxSteps = 12;
  if (raw.maxSteps !== undefined && raw.maxSteps !== null && raw.maxSteps !== '') {
    maxSteps = Math.round(Number(raw.maxSteps));
    if (!Number.isFinite(maxSteps) || maxSteps < MIN_STEPS || maxSteps > MAX_STEPS) {
      throw badRequest(`A task's \`maxSteps\` in "${crewName}" must be between ${MIN_STEPS} and ${MAX_STEPS}.`);
    }
  }

  let everyMinutes = 0;
  if (raw.everyMinutes !== undefined && raw.everyMinutes !== null && raw.everyMinutes !== '') {
    everyMinutes = Math.round(Number(raw.everyMinutes));
    if (!Number.isFinite(everyMinutes) || everyMinutes < 0 || everyMinutes > TASK_EVERY_MINUTES_MAX) {
      throw badRequest(`A task's \`everyMinutes\` in "${crewName}" must be between 0 and ${TASK_EVERY_MINUTES_MAX}.`);
    }
  }

  return { name, goal, agentSlotIndex, effort, maxSteps, everyMinutes };
}

function validCrewTemplate(raw) {
  const name = text(raw?.name);
  if (!name) throw badRequest('Each crew in a prefab needs a `name`.');
  const agents = (Array.isArray(raw?.agents) ? raw.agents : []).map((seat) => validAgentSlot(seat, name));
  const tasks = (Array.isArray(raw?.tasks) ? raw.tasks : []).map((task) => validCrewTask(task, name, agents.length));
  return { name: name.slice(0, NAME_MAX), agents, tasks };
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
 * The built-in catalog plus the owner's own prefabs — arriving either via the
 * prefab library's install route, or exported straight from one of the
 * owner's own offices (`POST /api/offices/:id/export-prefab` in server.mjs)
 * — in that order.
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
 * A unique kebab-case id from a display name — the same slugify-and-dedupe
 * `slugifyScriptId` (./scripts.mjs) already does for a script's id, forced
 * into the same two-word shape `ID_RE` requires here too.
 */
export function slugifyPrefabId(name, usedIds = []) {
  const used = new Set(usedIds);
  let base = String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  if (!base) base = 'prefab';
  if (!ID_RE.test(base)) base = `${base}-prefab`;
  let id = base;
  let n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  return id;
}

/**
 * Apply a prefab: build its whole office -> studio -> department -> crew ->
 * agent -> task tree for real, in the store. `options.targetOfficeId` reuses
 * an existing office instead of creating a new one named after the prefab's
 * own `office.name`; `options.useBenchAgents` tries reassigning idle agents
 * before hiring fresh ones from a profile (every seat is hired fresh when it
 * is false, or once the bench runs out) — bench reuse never applies to an
 * `agentSnapshot` slot, which always creates a brand-new agent: there is no
 * "find an existing idle copy of this custom agent" concept.
 *
 * `deps` — the server.mjs primitives this calls into rather than
 * duplicating (mirrors how `runScript` in ./scripts.mjs takes its
 * `hostShell`/`vmShell` runners as options instead of importing them):
 * - `officeById(id)` -> office | undefined
 * - `createOffice(fields)` -> office                 (validates + pushes to the store)
 * - `createWorkspace(fields)` -> workspace            (a studio; validates + pushes)
 * - `createDepartment(fields)` -> department          (validates + pushes)
 * - `createCrew(fields)` -> crew                      (validates + pushes)
 * - `allProfiles()` -> profile[]                      (built-in + installed library profiles)
 * - `unemployedAgents()` -> `{ id, name, reason }[]`  (reason: 'no studio' | 'no task')
 * - `agentById(id)` -> agent | undefined
 * - `hireFromProfile(profile, workspace)` -> agent    (creates + pushes a fresh agent)
 * - `createAgentFromSnapshot(snapshot, workspace)` -> agent (creates + pushes a fresh agent from an `agentSnapshot` slot)
 * - `assignAgentToCrew(agent, crew, workspace)`       (reassigns an existing or just-hired agent into one crew)
 * - `createTask(fields)` -> task                      (validates + pushes a task card)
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
 * After a crew's agents are all created, its `tasks` are created too, each
 * pointed at whichever agent its `agentSlotIndex`'d slot produced (the first
 * agent that slot created, when its `count` is more than 1).
 *
 * Returns `{ office, studiosCreated, departmentsCreated, crewsCreated,
 * agentsHired, agentsReassigned, tasksCreated }`.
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
  let tasksCreated = 0;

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
        // One entry per agent slot, holding the first agent that slot
        // produced — a crew's `tasks` point `agentSlotIndex` into this array.
        const slotAgents = [];
        for (const seat of crewTpl.agents) {
          if (seat.agentSnapshot) {
            const agent = deps.createAgentFromSnapshot(seat.agentSnapshot, workspace);
            agentsHired += 1;
            deps.assignAgentToCrew(agent, crew, workspace);
            slotAgents.push(agent);
            continue;
          }
          const profile = profiles.find((entry) => entry.id === seat.profileId);
          if (!profile) throw badRequest(`Unknown profile "${seat.profileId}" in "${crewTpl.name}".`);
          let firstAgent = null;
          for (let i = 0; i < seat.count; i += 1) {
            let agent = useBenchAgents ? claimBenchAgent(profile) : null;
            if (agent) {
              agentsReassigned += 1;
            } else {
              agent = deps.hireFromProfile(profile, workspace);
              agentsHired += 1;
            }
            deps.assignAgentToCrew(agent, crew, workspace);
            if (!firstAgent) firstAgent = agent;
          }
          slotAgents.push(firstAgent);
        }
        for (const taskTpl of crewTpl.tasks) {
          const agent = slotAgents[taskTpl.agentSlotIndex];
          deps.createTask({
            name: taskTpl.name,
            goal: taskTpl.goal,
            agentId: agent ? agent.id : '',
            departmentId: department.id,
            effort: taskTpl.effort,
            maxSteps: taskTpl.maxSteps,
            everyMinutes: taskTpl.everyMinutes,
            enabled: Number(taskTpl.everyMinutes) > 0,
          });
          tasksCreated += 1;
        }
      }
    }
  }

  return { office, studiosCreated, departmentsCreated, crewsCreated, agentsHired, agentsReassigned, tasksCreated };
}
