/**
 * Import agent definitions from a StarNet export.
 *
 * StarNet writes two shapes that carry agents:
 *
 *   station backup  { starnetExport: 1, sections: { roster: [...] } }
 *                   Roster rows are `{agentId, name, model, provider, role, hasSystem}`
 *                   and deliberately never include the system prompt (hasSystem only
 *                   says one exists), so the role text is the most that can be kept.
 *   agent roster    { agents: [{ name, model, provider, system, ... }] }
 *                   The live `agent.roster.json`, which does carry `system`.
 *
 * Anything else (config exports, recovery archives, ad-hoc JSON/JSONL dumps) is walked
 * for objects that look like agents. Nothing here writes: the dashboard prefills the New
 * agent form and saving still goes through POST /api/agents.
 */

const NAME_KEYS = ['name', 'agentName', 'agent_name', 'displayName', 'display_name', 'title', 'label', 'role'];
const PROMPT_KEYS = [
  'instructions', 'systemPrompt', 'system_prompt', 'system', 'prompt', 'persona',
  'backstory', 'description', 'about', 'bio', 'charter', 'mandate',
];
const MODEL_KEYS = ['model', 'modelId', 'model_id', 'llm', 'modelName', 'model_name'];
const GOAL_KEYS = ['goal', 'mission', 'purpose', 'objective'];
// Transcripts are the biggest part of a StarNet backup and never hold agents.
const SKIP_KEYS = ['messages', 'transcript', 'transcripts', 'history', 'chats', 'runs', 'logs', 'events', 'usage', 'files'];
const AGENT_KEY = /^(agents?|crew|staff|members?|personas?|roles?|dossiers?|assistants?|characters?|operators?|team|roster)$/i;

// StarNet's provider names, mapped to the routes AutoHydra actually has. An unknown
// provider stays blank so the form keeps the user's default instead of guessing.
const PROVIDERS = {
  codex: 'codex',
  ollama: 'local',
  local: 'local',
  llamacpp: 'local',
  anthropic: 'anthropic',
  claude: 'anthropic',
  openrouter: 'openrouter',
  compatible: 'compatible',
  openai: 'compatible',
  lmstudio: 'compatible',
  vllm: 'compatible',
  groq: 'compatible',
};

const MAX_AGENTS = 50;
const MAX_DEPTH = 14;
const MAX_NODES = 40000;
const MAX_INSTRUCTIONS = 12000;
const MAX_ROLE = 4000;
const MAX_NAME = 80;
const MAX_MODEL = 120;

const text = (value) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '');

function pick(object, keys) {
  for (const key of keys) {
    const value = text(object[key]);
    if (value) return value;
  }
  return '';
}

function parseText(raw) {
  const body = String(raw).replace(/^\uFEFF/, '').trim();
  if (!body) throw Object.assign(new Error('Paste a StarNet export first.'), { status: 400 });
  try {
    return JSON.parse(body);
  } catch {
    // JSONL: one object per line, as some exporters write.
  }
  const rows = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      rows.length = 0;
      break;
    }
  }
  if (rows.length) return rows;
  throw Object.assign(
    new Error('That is not JSON or JSONL. StarNet writes its backup as JSON — paste the file contents.'),
    { status: 400 },
  );
}

function addAgent(state, agent) {
  const name = String(agent.name || '').trim().slice(0, MAX_NAME);
  if (!name) return;
  const instructions = String(agent.instructions || '').slice(0, MAX_INSTRUCTIONS);
  const key = `${name.toLowerCase()}\u0000${instructions.slice(0, 200).toLowerCase()}`;
  if (state.seen.has(key)) return;
  state.seen.add(key);
  state.agents.push({
    name,
    instructions,
    model: String(agent.model || '').trim().slice(0, MAX_MODEL),
    provider: agent.provider || '',
    missingPrompt: Boolean(agent.missingPrompt),
  });
}

/** Rows of a real station backup's `sections.roster`, or null when this is not one. */
function stationRoster(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  if (!(Number(doc.starnetExport) >= 1)) return null;
  const sections = doc.sections;
  if (!sections || typeof sections !== 'object' || Array.isArray(sections)) return null;
  const roster = sections.roster;
  if (!Array.isArray(roster)) return null;
  return roster;
}

function composeInstructions(object) {
  const prompt = pick(object, PROMPT_KEYS);
  const goal = pick(object, GOAL_KEYS);
  let body = prompt;
  if (goal && !prompt.includes(goal)) body = prompt ? `${prompt}\n\nGoal: ${goal}` : `Goal: ${goal}`;
  return body.slice(0, MAX_INSTRUCTIONS);
}

function visit(node, state, depth, inAgentSection) {
  if (state.nodes >= MAX_NODES || depth > MAX_DEPTH || node === null || typeof node !== 'object') return;
  state.nodes += 1;

  if (Array.isArray(node)) {
    for (const entry of node) visit(entry, state, depth + 1, inAgentSection);
    return;
  }

  const name = pick(node, NAME_KEYS).slice(0, MAX_NAME);
  const instructions = composeInstructions(node);
  // Under an agent list a short prompt is enough; elsewhere demand a real one
  // so a settings object with a `description` is not mistaken for an agent.
  if (name && instructions && (inAgentSection || instructions.length >= 12)) {
    addAgent(state, {
      name,
      instructions,
      model: pick(node, MODEL_KEYS),
      provider: PROVIDERS[String(node.provider || '').toLowerCase()] || '',
      missingPrompt: false,
    });
  }

  for (const [key, value] of Object.entries(node)) {
    if (!value || typeof value !== 'object') continue;
    if (SKIP_KEYS.includes(key.toLowerCase())) continue;
    visit(value, state, depth + 1, inAgentSection || AGENT_KEY.test(key));
  }
}

/**
 * Agent definitions found in a StarNet export. Throws a 400-shaped error when the
 * text is not a backup or holds no agents.
 */
export function parseStarNetBackup(input) {
  const parsed = typeof input === 'string' ? parseText(input) : input;
  if (parsed === null || parsed === undefined) {
    throw Object.assign(new Error('Paste a StarNet export first.'), { status: 400 });
  }

  const state = { agents: [], seen: new Set(), nodes: 0 };
  const roster = stationRoster(parsed);
  let format = 'json';

  if (roster) {
    // A station backup: roster metadata only, and the prompt was held back.
    format = 'station';
    for (const row of roster) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const role = text(row.role).slice(0, MAX_ROLE);
      const system = pick(row, PROMPT_KEYS);
      addAgent(state, {
        name: pick(row, NAME_KEYS),
        instructions: (system || (role ? `Role: ${role}` : '')).slice(0, MAX_INSTRUCTIONS),
        model: pick(row, MODEL_KEYS),
        provider: PROVIDERS[String(row.provider || '').toLowerCase()] || '',
        missingPrompt: !system,
      });
    }
  } else {
    visit(parsed, state, 0, false);
  }

  if (!state.agents.length) {
    throw Object.assign(
      new Error('No agent definitions found in that file. A StarNet station backup needs its "roster" section, and a settings-only or recovery archive has nothing to import — export the station (or its agent roster) and try again.'),
      { status: 400 },
    );
  }
  return {
    format,
    count: Math.min(state.agents.length, MAX_AGENTS),
    agents: state.agents.slice(0, MAX_AGENTS),
  };
}
