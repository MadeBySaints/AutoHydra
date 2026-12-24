/**
 * The World pivot: one world record, the Architect's soul and the prompt
 * blocks that make them real.
 *
 * Pure module (Node built-ins only, no store access, no I/O):
 * - `world` lives in `store.data.world` (name, aim, architectId, workspaceId).
 * - `soul` lives on the agent (`agent.soul`: purpose, values, voice, boundaries).
 * - `soulText()` and `architectBlock()` are the two bounded blocks the operator
 *   adds to an agent's system prompt. Empty in, empty out: an agent without a
 *   soul or a world gets exactly the prompt it had before.
 *
 * `normalize*` is the forgiving read used on boot and for old stores;
 * `valid*` is the strict owner write and returns a 400 with a short sentence
 * that names the field. The world block never includes another agent's
 * instructions, memory, session, permissions or life record, and never a
 * secret: only the fields named in `architectBlock()`.
 */

export const WORLD_LIMITS = Object.freeze({
  NAME_CHARS: 80,
  AIM_CHARS: 600,
  GOAL_CHARS: 120,
  SOUL_PURPOSE_CHARS: 400,
  SOUL_VALUES_MAX: 8,
  SOUL_VALUE_CHARS: 60,
  SOUL_VOICE_CHARS: 200,
  SOUL_BOUNDARIES_CHARS: 400,
  SOUL_VALUES_TOTAL_CHARS: 480,
  WORLD_BLOCK_CHARS: 3200,
  WORLD_BLOCK_AGENTS: 24,
  WORLD_BLOCK_TASKS: 12,
  WORLD_BLOCK_RUNS: 5,
});

export const DEFAULT_WORLD_NAME = 'My world';

// The stations an Architect gets when the creator names none. Filtered
// against the store's live skill ids by the server, like every agent's list.
export const ARCHITECT_DEFAULT_SKILLS = Object.freeze([
  'files', 'web', 'memory', 'ask', 'deliver', 'runs', 'tasks', 'studio',
  'plan', 'notes', 'budget', 'schedule',
]);

const L = WORLD_LIMITS;
const ID_CHARS = 120;
const ACTIVE_RUN_STATUSES = new Set(['running', 'queued', 'waiting_approval', 'awaiting_input']);

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};

/** Strip control characters, collapse whitespace and trim; no truncation. */
const cleanRaw = (value) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const cleanText = (value, max) => cleanRaw(value).slice(0, max);

const isoOrEmpty = (value) => {
  if (typeof value !== 'string' || !value.trim()) return '';
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
};

const safeExists = (fn, id) => {
  if (typeof fn !== 'function') return true;
  try {
    return Boolean(fn(id));
  } catch {
    return false;
  }
};

/** A fresh empty world record. `name` stays '' until the owner or creator sets it. */
export function defaultWorld() {
  return { name: '', aim: '', architectId: '', workspaceId: '', createdAt: '', updatedAt: '' };
}

/**
 * Forgiving read for boot and old stores: bad shapes become the default and
 * ids that no longer point at a real agent or workspace are dropped.
 */
export function normalizeWorld(value, { agentExists = () => true, workspaceExists = () => true } = {}) {
  const input = isObject(value) ? value : {};
  const architect = cleanRaw(input.architectId);
  const workspace = cleanRaw(input.workspaceId);
  return {
    name: cleanText(input.name, L.NAME_CHARS),
    aim: cleanText(input.aim, L.AIM_CHARS),
    architectId: architect && architect.length <= ID_CHARS && safeExists(agentExists, architect) ? architect : '',
    workspaceId: workspace && workspace.length <= ID_CHARS && safeExists(workspaceExists, workspace) ? workspace : '',
    createdAt: isoOrEmpty(input.createdAt),
    updatedAt: isoOrEmpty(input.updatedAt),
  };
}

/**
 * Strict owner PATCH check (`PATCH /api/world`): omitted fields keep their
 * current value; an explicit bad value is a 400. An unchanged id that no
 * longer exists is cleaned to '' instead of blocking the save.
 */
export function validWorld(body, existing = {}, { agentExists = () => true, workspaceExists = () => true } = {}) {
  const input = isObject(body) ? body : {};
  const current = isObject(existing) ? existing : {};
  const given = (key) => Object.prototype.hasOwnProperty.call(input, key);

  let name = cleanRaw(given('name') ? input.name : current.name);
  if (given('name')) {
    if (!name || name.length > L.NAME_CHARS) fail(`\`name\` needs 1 to ${L.NAME_CHARS} characters.`);
  } else {
    name = name.slice(0, L.NAME_CHARS);
  }

  const aim = cleanRaw(given('aim') ? input.aim : current.aim);
  if (aim.length > L.AIM_CHARS) fail(`\`aim\` is limited to ${L.AIM_CHARS} characters.`);

  let architectId = cleanRaw(given('architectId') ? input.architectId : current.architectId);
  if (given('architectId')) {
    if (architectId && (architectId.length > ID_CHARS || !safeExists(agentExists, architectId))) {
      fail('That architect agent does not exist.');
    }
  } else if (architectId && (architectId.length > ID_CHARS || !safeExists(agentExists, architectId))) {
    architectId = '';
  }

  let workspaceId = cleanRaw(given('workspaceId') ? input.workspaceId : current.workspaceId);
  if (given('workspaceId')) {
    if (workspaceId && (workspaceId.length > ID_CHARS || !safeExists(workspaceExists, workspaceId))) {
      fail('That workspace does not exist.');
    }
  } else if (workspaceId && (workspaceId.length > ID_CHARS || !safeExists(workspaceExists, workspaceId))) {
    workspaceId = '';
  }

  return { name, aim, architectId, workspaceId };
}

/**
 * Strict soul write: `null`/undefined clears the soul, anything else needs a
 * purpose. Returns the four editable fields only; the server stamps
 * `updatedAt` when it saves a changed soul.
 */
export function validSoul(value) {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) fail('`soul` must be an object with a purpose.');

  const purpose = cleanRaw(value.purpose);
  if (!purpose || purpose.length > L.SOUL_PURPOSE_CHARS) {
    fail(`\`soul.purpose\` needs 1 to ${L.SOUL_PURPOSE_CHARS} characters.`);
  }

  const values = [];
  if (value.values !== undefined && value.values !== null) {
    if (!Array.isArray(value.values)) fail(`\`soul.values\` must be a list of up to ${L.SOUL_VALUES_MAX} values.`);
    for (const entry of value.values) {
      if (typeof entry !== 'string') fail(`\`soul.values\` must be a list of up to ${L.SOUL_VALUES_MAX} values.`);
      const text = cleanRaw(entry);
      if (!text) continue;
      if (text.length > L.SOUL_VALUE_CHARS) {
        fail(`\`soul.values\` entries are limited to ${L.SOUL_VALUE_CHARS} characters.`);
      }
      values.push(text);
    }
    if (values.length > L.SOUL_VALUES_MAX) fail(`\`soul.values\` holds at most ${L.SOUL_VALUES_MAX} values.`);
  }

  const voice = cleanRaw(value.voice);
  if (voice.length > L.SOUL_VOICE_CHARS) fail(`\`soul.voice\` is limited to ${L.SOUL_VOICE_CHARS} characters.`);

  const boundaries = cleanRaw(value.boundaries);
  if (boundaries.length > L.SOUL_BOUNDARIES_CHARS) {
    fail(`\`soul.boundaries\` is limited to ${L.SOUL_BOUNDARIES_CHARS} characters.`);
  }

  return { purpose, values, voice, boundaries };
}

/**
 * Forgiving soul read: truncates instead of throwing and returns null when
 * there is no purpose (a soul without a purpose is no soul).
 */
export function normalizeSoul(value) {
  if (!isObject(value)) return null;
  const purpose = cleanText(value.purpose, L.SOUL_PURPOSE_CHARS);
  if (!purpose) return null;
  const values = [];
  if (Array.isArray(value.values)) {
    for (const entry of value.values) {
      if (typeof entry !== 'string') continue;
      const text = cleanText(entry, L.SOUL_VALUE_CHARS);
      if (text) values.push(text);
      if (values.length >= L.SOUL_VALUES_MAX) break;
    }
  }
  return {
    purpose,
    values,
    voice: cleanText(value.voice, L.SOUL_VOICE_CHARS),
    boundaries: cleanText(value.boundaries, L.SOUL_BOUNDARIES_CHARS),
    updatedAt: isoOrEmpty(value.updatedAt),
  };
}

/** The soul as a prompt block, or '' when there is no soul. */
export function soulText(soul) {
  const clean = normalizeSoul(soul);
  if (!clean) return '';
  const lines = ['Your soul (who you are; keep it in every decision):', `Purpose: ${clean.purpose}`];
  if (clean.values.length) lines.push(`Values: ${clean.values.join('; ')}`);
  if (clean.voice) lines.push(`Voice: ${clean.voice}`);
  if (clean.boundaries) lines.push(`Boundaries: ${clean.boundaries}`);
  return lines.join('\n');
}

/** The Architect's first Agent Lives goal title from the world's aim. */
export function goalFromAim(aim) {
  const text = cleanRaw(aim);
  if (!text) return '';
  if (text.length <= L.GOAL_CHARS) return text;
  return `${text.slice(0, L.GOAL_CHARS - 1).trimEnd()}…`;
}

/**
 * The world block for the Architect's system prompt. Pure and bounded to
 * WORLD_BLOCK_CHARS; '' for every other agent and for a world without an
 * Architect. Only names, categories, models, statuses and task cadence leave
 * this function: never instructions, memory, sessions, goals, life data or
 * any other field.
 */
export function architectBlock({ world, architectId, agents = [], tasks = [], runs = [] } = {}) {
  if (!isObject(world)) return '';
  const me = typeof architectId === 'string' ? architectId.trim() : '';
  const owner = typeof world.architectId === 'string' ? world.architectId.trim() : '';
  if (!me || !owner || owner !== me) return '';

  const worldName = cleanText(world.name, L.NAME_CHARS) || DEFAULT_WORLD_NAME;
  const aim = cleanText(world.aim, L.AIM_CHARS);
  const agentList = (Array.isArray(agents) ? agents : []).filter(isObject);
  const taskList = (Array.isArray(tasks) ? tasks : []).filter((task) => isObject(task) && task.oneshot !== true);
  const runList = (Array.isArray(runs) ? runs : []).filter(isObject);

  const running = new Set();
  for (const run of runList) {
    const id = cleanRaw(run.agentId);
    if (id && ACTIVE_RUN_STATUSES.has(cleanRaw(run.status))) running.add(id);
  }
  const agentNames = new Map();
  for (const agent of agentList) {
    const id = cleanRaw(agent.id);
    if (id) agentNames.set(id, cleanText(agent.name, 80) || 'agent');
  }

  const lines = [];
  let size = 0;
  const push = (line) => {
    const extra = (lines.length ? 1 : 0) + line.length;
    if (size + extra > L.WORLD_BLOCK_CHARS) return false;
    lines.push(line);
    size += extra;
    return true;
  };

  push('You are the Architect of this world.');
  push(aim ? `World: "${worldName}". The owner's aim: "${aim}".` : `World: "${worldName}".`);
  push('- You are the ultimate coordinator and decision maker inside this aim. Decide what matters, assign work to the right agents, and keep everything running.');
  push('- Use your soul in every decision. Ask the owner only when a choice is truly theirs, or when a permission or approval needs them.');
  push('- You have create_task: name another agent (not yourself), give it a name and the whole job, and set start: true to start it now (only while automation is on and the emergency stop is off) or everyMinutes (15-1440) to let it repeat.');
  push('- Assign real work to the right agent. Never invent results, and never claim a task ran or finished unless the tool result says so.');

  // Add one titled section. The header only stays when at least one row (or
  // the empty line) fits inside the remaining budget.
  const addSection = (title, rows, emptyLine) => {
    const mark = lines.length;
    const markSize = size;
    if (!push(title)) return;
    let added = 0;
    for (const row of rows) {
      if (!push(row)) break;
      added += 1;
    }
    if (rows.length === 0) {
      if (!push(emptyLine)) {
        lines.length = mark;
        size = markSize;
      }
      return;
    }
    if (added === 0) {
      lines.length = mark;
      size = markSize;
      return;
    }
    if (added < rows.length) push('- ... (list shortened)');
  };

  // Agents: name, category, model, running status and the Architect mark.
  const agentRows = agentList.slice(0, L.WORLD_BLOCK_AGENTS).map((agent) => {
    const id = cleanRaw(agent.id);
    const name = cleanText(agent.name, 80) || 'agent';
    const category = cleanText(agent.category, 40) || 'agent';
    const model = cleanText(agent.model, 60) || 'model';
    const status = id && running.has(id) ? 'running' : 'idle';
    const star = id && id === me ? ' [Architect]' : '';
    return `- ${name} (${category}; ${model}) — ${status}${star}`;
  });
  if (agentList.length > L.WORLD_BLOCK_AGENTS) {
    agentRows.push(`- ... and ${agentList.length - L.WORLD_BLOCK_AGENTS} more.`);
  }

  // Open tasks: visible cards only (never a hidden one-shot task).
  const taskRows = taskList.slice(0, L.WORLD_BLOCK_TASKS).map((task) => {
    const name = cleanText(task.name, 120) || 'untitled';
    const agent = agentNames.get(cleanRaw(task.agentId)) || cleanText(task.agentName, 80) || 'unassigned';
    const every = Math.round(Number(task.everyMinutes) || 0);
    const cadence = task.enabled === true && every > 0 ? `every ${every} min` : 'manual';
    return `- ${name} — ${agent} — ${cadence}`;
  });

  // Recent runs: the last 5 non-life runs (by timestamp when the run has one).
  const nonLife = runList.filter((run) => cleanRaw(run.trigger) !== 'life');
  const stamped = nonLife.some((run) => Number.isFinite(Date.parse(run.endedAt || run.startedAt || '')));
  const ordered = stamped
    ? nonLife
      .map((run, index) => ({ run, index, at: Date.parse(run.endedAt || run.startedAt || '') }))
      .sort((a, b) => ((Number.isFinite(b.at) ? b.at : -Infinity) - (Number.isFinite(a.at) ? a.at : -Infinity)) || (a.index - b.index))
      .map((row) => row.run)
    : nonLife;
  const runRows = ordered.slice(0, L.WORLD_BLOCK_RUNS).map((run) => {
    const agent = cleanText(run.agentName, 80) || 'agent';
    const task = cleanText(run.taskName, 120) || 'run';
    const status = cleanText(run.status, 40) || 'unknown';
    return `- ${agent} · ${task} — ${status}`;
  });

  addSection('Agents in this world:', agentRows, '- (none yet)');
  addSection(`Open tasks (${taskList.length}):`, taskRows, '- (none)');
  addSection('Recent runs:', runRows, '- (none)');

  return lines.join('\n');
}
