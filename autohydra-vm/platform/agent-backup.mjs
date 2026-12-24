/**
 * The agent backup this app writes, and the only shape the backup importer
 * reads back.
 *
 * A StarNet backup is a recovery: whatever prompts the export still held, and
 * nothing else. This is the opposite. Every field an agent needs is in the file
 * — name, instructions, route, model, scope, workspace, effort, context tokens,
 * max steps, memory — so an import can rebuild the agent here or on another
 * install without a question. Skills travel with it when they are set.
 *
 * No secrets live in an agent, so the file holds none. Nothing here writes: the
 * dashboard saves each agent through POST /api/agents.
 */

import { DEFAULT_MAX_STEPS, MIN_STEPS, MAX_STEPS } from './limits.mjs';
import { REPLY_STYLES } from './operator.mjs';
import { validCharacter } from './characters.mjs';
import { normalizePermissions, validPermissions, validStrictAfterWeb } from './permissions.mjs';
import { normalizeSoul, validSoul } from './world.mjs';

export const BACKUP_FORMAT = 'autohydra-agents';
export const BACKUP_VERSION = 1;
// The fields an agent cannot be rebuilt without, in the order the docs list them.
export const BACKUP_FIELDS = [
  'name', 'instructions', 'route', 'model', 'scope', 'workspace',
  'effort', 'contextTokens', 'maxSteps', 'memory',
];
// Carried when set, never required: an agent's own endpoint, its stations, its
// reply style (a file from before styles imports as `normal`) and its Office
// look (a file from before characters gets the default from its new id) and the
// 3D character it wears on Watch. A soul (the World pivot) travels the same way.
export const BACKUP_EXTRAS = ['baseUrl', 'skills', 'style', 'category', 'character', 'avatar', 'permissions', 'strictAfterWeb', 'soul'];

const ROUTES = ['local', 'llamacpp', 'anthropic', 'openrouter', 'compatible', 'codex', 'opencode'];
const DELEGATES = ['codex', 'opencode'];
const SCOPES = ['machine', 'workspace'];
const EFFORTS = ['auto', 'low', 'medium', 'high'];
const MAX_AGENTS = 50;
const MAX_INSTRUCTIONS = 12000;
const MAX_MEMORY = 8000;

const text = (value) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '');

function fail(message) {
  return Object.assign(new Error(message), { status: 400 });
}

/** Workspace names may repeat across folders, so the id wins when it is given. */
function findWorkspace(value, workspaces) {
  const wanted = text(value).toLowerCase();
  if (!wanted) return null;
  const list = Array.isArray(workspaces) ? workspaces : [];
  return list.find((w) => text(w.id).toLowerCase() === wanted)
    || list.find((w) => text(w.name).toLowerCase() === wanted)
    || null;
}

function workspaceName(id, workspaces) {
  if (!id) return '';
  const found = (Array.isArray(workspaces) ? workspaces : []).find((w) => w.id === id);
  return found ? text(found.name) : '';
}

/** The four editable soul fields for a backup, or null when the agent has none. */
function backupSoul(value) {
  const soul = normalizeSoul(value);
  if (!soul) return null;
  return { purpose: soul.purpose, values: soul.values, voice: soul.voice, boundaries: soul.boundaries };
}

/**
 * The backup for the agents in this store. `workspace` travels as a name so the
 * file stays readable; the importer resolves it by name or by id.
 */
export function agentBackup(agents = [], workspaces = []) {
  const rows = (Array.isArray(agents) ? agents : []).map((agent) => {
    const soul = backupSoul(agent.soul);
    return {
      name: text(agent.name),
      instructions: text(agent.instructions),
      route: text(agent.provider) || 'local',
      model: text(agent.model),
      scope: text(agent.scope) || 'workspace',
      workspace: workspaceName(agent.workspaceId, workspaces),
      effort: text(agent.effort) || 'auto',
      contextTokens: Number(agent.contextTokens) || 32768,
      maxSteps: Number(agent.maxSteps) || DEFAULT_MAX_STEPS,
      memory: text(agent.memory),
      baseUrl: text(agent.baseUrl),
      skills: Array.isArray(agent.skills) ? agent.skills : null,
      style: text(agent.style) || 'normal',
      category: text(agent.category).slice(0, 40),
      avatar: text(agent.avatar),
      permissions: normalizePermissions(agent.permissions),
      strictAfterWeb: agent.strictAfterWeb !== false,
      ...(soul ? { soul } : {}),
      character: agent.character
        ? {
          sprite: text(agent.character.sprite),
          palette: text(agent.character.palette),
          accessory: text(agent.character.accessory),
        }
        : null,
    };
  });
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    workspaces: (Array.isArray(workspaces) ? workspaces : []).map((w) => ({ name: text(w.name), id: text(w.id) })),
    count: rows.length,
    agents: rows,
  };
}

function validRow(row, index, workspaces, knownAvatar) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    throw fail(`Agent ${index + 1} is not an object.`);
  }
  const who = `Agent ${index + 1}${text(row.name) ? ` (${text(row.name).slice(0, 40)})` : ''}`;

  const name = text(row.name);
  if (!name) throw fail(`${who}: \`name\` is required.`);
  if (name.length > 80) throw fail(`${who}: \`name\` is limited to 80 characters.`);

  const route = text(row.route);
  if (!route) throw fail(`${who}: \`route\` is required (one of ${ROUTES.join(', ')}).`);
  if (!ROUTES.includes(route)) throw fail(`${who}: unknown route "${route}" — use one of ${ROUTES.join(', ')}.`);

  const model = text(row.model);
  if (!model && !DELEGATES.includes(route)) {
    throw fail(`${who}: \`model\` is required for route ${route}.`);
  }

  const scope = text(row.scope);
  if (!scope) throw fail(`${who}: \`scope\` is required (machine or workspace).`);
  if (!SCOPES.includes(scope)) throw fail(`${who}: \`scope\` must be machine or workspace.`);

  // A machine-scope agent can still be assigned a workspace — its file tools then
  // use that folder — so the name is resolved for both scopes. Only a workspace
  // agent cannot live without one.
  const wantedWorkspace = text(row.workspace);
  const found = findWorkspace(row.workspace, workspaces);
  let warning = '';
  if (scope === 'workspace') {
    if (!wantedWorkspace) throw fail(`${who}: \`workspace\` is required for a workspace-scope agent.`);
    if (!found) {
      const names = (Array.isArray(workspaces) ? workspaces : []).map((w) => text(w.name)).filter(Boolean).slice(0, 8);
      throw fail(`${who}: no workspace named "${wantedWorkspace}". This install has: ${names.length ? names.join(', ') : 'none'}.`);
    }
  } else if (wantedWorkspace && !found) {
    warning = `${name} arrives without its workspace: this install has none named "${wantedWorkspace}".`;
  }
  const workspaceId = found ? found.id : '';

  const effort = text(row.effort);
  if (!effort) throw fail(`${who}: \`effort\` is required (auto, low, medium or high).`);
  if (!EFFORTS.includes(effort)) throw fail(`${who}: \`effort\` must be auto, low, medium or high.`);

  const contextTokens = Number(row.contextTokens);
  if (row.contextTokens === undefined || row.contextTokens === null || row.contextTokens === '') {
    throw fail(`${who}: \`contextTokens\` is required (4096 to 131072).`);
  }
  if (!Number.isFinite(contextTokens) || contextTokens < 4096 || contextTokens > 131072) {
    throw fail(`${who}: \`contextTokens\` must be between 4096 and 131072.`);
  }

  const maxSteps = Number(row.maxSteps);
  if (row.maxSteps === undefined || row.maxSteps === null || row.maxSteps === '') {
    throw fail(`${who}: \`maxSteps\` is required (${MIN_STEPS} to ${MAX_STEPS}).`);
  }
  if (!Number.isFinite(maxSteps) || maxSteps < MIN_STEPS || maxSteps > MAX_STEPS) {
    throw fail(`${who}: \`maxSteps\` must be between ${MIN_STEPS} and ${MAX_STEPS}.`);
  }

  // The field has to be there, but an agent with no instructions is a state the
  // app allows, so a backup of one must import again.
  if (row.instructions === undefined || row.instructions === null) {
    throw fail(`${who}: \`instructions\` is required (use "" for none).`);
  }
  const instructions = text(row.instructions);
  if (instructions.length > MAX_INSTRUCTIONS) {
    throw fail(`${who}: \`instructions\` is limited to ${MAX_INSTRUCTIONS} characters.`);
  }

  // Memory may be blank, but the field has to be there: an omitted memory reads
  // as "this agent had none", and that is a decision the backup must state.
  if (row.memory === undefined || row.memory === null) throw fail(`${who}: \`memory\` is required (use "" for none).`);
  const memory = text(row.memory);
  if (memory.length > MAX_MEMORY) throw fail(`${who}: \`memory\` is limited to ${MAX_MEMORY} characters.`);

  const skills = Array.isArray(row.skills) ? row.skills.map(text).filter(Boolean) : null;
  const style = text(row.style) || 'normal';
  if (!REPLY_STYLES.includes(style)) throw fail(`${who}: \`style\` must be normal, brief or terse.`);
  const category = text(row.category).slice(0, 40);
  // Per-agent permissions travel in a backup; an old file without them imports
  // with the Normal defaults (the 0.50.0 behavior).
  let permissions;
  let strictAfterWeb;
  try {
    permissions = validPermissions(row.permissions);
  } catch (error) {
    throw fail(`${who}: ${error.message}`);
  }
  try {
    strictAfterWeb = validStrictAfterWeb(row.strictAfterWeb);
  } catch (error) {
    throw fail(`${who}: ${error.message}`);
  }
  // The look is carried as a plain record. An id outside the catalog is an
  // error that names the agent, not a silent fallback to a different look.
  let character = null;
  if (row.character !== undefined && row.character !== null) {
    if (typeof row.character !== 'object' || Array.isArray(row.character)) {
      throw fail(`${who}: \`character\` must be an object.`);
    }
    try {
      character = validCharacter(row.character, null);
    } catch (error) {
      throw fail(`${who}: ${error.message}`);
    }
  }
  // A 3D character is a catalogue id. One this build does not ship is dropped
  // with a warning: a missing art pack must not stop an agent from importing.
  if (row.avatar !== undefined && row.avatar !== null && typeof row.avatar !== 'string') {
    throw fail(`${who}: \`avatar\` must be text.`);
  }
  let avatar = text(row.avatar);
  if (avatar && !(avatar === 'auto' || /^[\w.-]+\/[\w.-]+$/.test(avatar))) {
    throw fail(`${who}: \`avatar\` must be a character id like pack/name, or "auto".`);
  }
  if (avatar && knownAvatar && !knownAvatar(avatar)) {
    warning = [warning, `${name} arrives without its 3D character: this install has no "${avatar}".`].filter(Boolean).join(' ');
    avatar = '';
  }
  // A keyless local route or a saved gateway: only carried when it is written.
  const baseUrl = text(row.baseUrl);
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
    throw fail(`${who}: \`baseUrl\` must start with http:// or https://.`);
  }
  // The soul travels like instructions: an old backup without one imports
  // unchanged, a malformed one names the agent and the field.
  let soul = null;
  if (row.soul !== undefined && row.soul !== null) {
    try {
      soul = validSoul(row.soul);
    } catch (error) {
      throw fail(`${who}: ${error.message}`);
    }
  }

  return {
    warning,
    row: {
      name,
      instructions,
      route,
      provider: route,
      model,
      scope,
      workspaceId,
      workspace: workspaceId ? text(row.workspace) : '',
      effort,
      contextTokens: Math.round(contextTokens),
      maxSteps: Math.round(maxSteps),
      memory,
      baseUrl,
      skills,
      style,
      category,
      character,
      avatar,
      permissions,
      strictAfterWeb,
      soul,
    },
  };
}

/**
 * The agents in a backup, import-ready. Throws a 400-shaped error naming the
 * agent and the field when the file cannot be used, so nobody has to guess.
 */
export function parseAgentBackup(input, { workspaces = [], knownAvatar = null } = {}) {
  let parsed = input;
  if (typeof input === 'string') {
    const body = input.replace(/^\uFEFF/, '').trim();
    if (!body) throw fail('Paste an agent backup first.');
    try {
      parsed = JSON.parse(body);
    } catch {
      throw fail('That is not JSON. An agent backup is the JSON file the Export button writes.');
    }
  }
  if (parsed === null || parsed === undefined) throw fail('Paste an agent backup first.');

  const doc = Array.isArray(parsed) ? { agents: parsed } : parsed;
  if (!doc || typeof doc !== 'object') throw fail('An agent backup needs an "agents" list.');

  const format = text(doc.format);
  if (format && format !== BACKUP_FORMAT) {
    throw fail(`That is not an AutoHydra agent backup (it says format "${format}"). Use the StarNet importer for a StarNet export.`);
  }
  const version = Number(doc.version);
  if (Number.isFinite(version) && version > BACKUP_VERSION) {
    throw fail(`This backup is version ${version}; this build reads version ${BACKUP_VERSION}.`);
  }

  const rows = Array.isArray(doc.agents) ? doc.agents : null;
  if (!rows) throw fail('An agent backup needs an "agents" list.');
  if (!rows.length) throw fail('That backup holds no agents.');

  const results = rows.map((row, index) => validRow(row, index, workspaces, knownAvatar));
  const agents = results.map((result) => result.row);
  const warnings = results.map((result) => result.warning).filter(Boolean);
  const seen = new Set();
  for (const agent of agents) {
    const key = agent.name.toLowerCase();
    if (seen.has(key)) warnings.push(`Two agents are named ${agent.name}; both are kept.`);
    seen.add(key);
  }
  const known = new Set(BACKUP_FIELDS.concat(BACKUP_EXTRAS));
  for (const row of rows) {
    const extra = Object.keys(row || {}).filter((key) => !known.has(key));
    if (extra.length) warnings.push(`Ignored fields this build does not use: ${extra.join(', ')}.`);
  }

  return {
    format: format || BACKUP_FORMAT,
    version: Number.isFinite(version) ? version : BACKUP_VERSION,
    count: Math.min(agents.length, MAX_AGENTS),
    agents: agents.slice(0, MAX_AGENTS),
    warnings: [...new Set(warnings)].slice(0, 4),
  };
}
