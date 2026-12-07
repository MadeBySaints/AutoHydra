/**
 * Import agent definitions from a StarNet export.
 *
 * StarNet calls them agents; a backup is JSON (or JSONL) with the agent
 * section somewhere inside — an `agents`/`crew`/`staff` array, or one object
 * per line. This reads the shape it is given instead of one fixed schema: any
 * object with a name and a prompt-like field counts, and an object that sits
 * under an agent-ish key only needs a short prompt. It never writes anything;
 * the dashboard prefills the New agent form with what it finds, and nothing
 * exists until the user presses Save.
 */

const NAME_KEYS = ['name', 'agentName', 'agent_name', 'displayName', 'display_name', 'title', 'label', 'role'];
const PROMPT_KEYS = [
  'instructions', 'systemPrompt', 'system_prompt', 'system', 'prompt', 'persona',
  'backstory', 'description', 'about', 'bio', 'charter', 'mandate',
];
const MODEL_KEYS = ['model', 'modelId', 'model_id', 'llm', 'modelName', 'model_name'];
const GOAL_KEYS = ['goal', 'mission', 'purpose', 'objective'];
// Transcripts are the biggest part of a StarNet backup and never hold agents.
const SKIP_KEYS = ['messages', 'transcript', 'transcripts', 'history', 'chats', 'runs', 'logs', 'events', 'usage'];
const AGENT_KEY = /^(agents?|crew|staff|members?|personas?|roles?|dossiers?|assistants?|characters?|operators?|team)$/i;

const MAX_AGENTS = 50;
const MAX_DEPTH = 14;
const MAX_NODES = 40000;
const MAX_INSTRUCTIONS = 12000;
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
    const key = `${name.toLowerCase()}\u0000${instructions.slice(0, 200).toLowerCase()}`;
    if (!state.seen.has(key)) {
      state.seen.add(key);
      state.agents.push({
        name,
        instructions,
        model: pick(node, MODEL_KEYS).slice(0, MAX_MODEL),
      });
    }
  }

  for (const [key, value] of Object.entries(node)) {
    if (!value || typeof value !== 'object') continue;
    if (SKIP_KEYS.includes(key.toLowerCase())) continue;
    visit(value, state, depth + 1, inAgentSection || AGENT_KEY.test(key));
  }
}

/**
 * Agent definitions found in a StarNet backup. Throws a 400-shaped error when
 * the text is not a backup or holds no agents.
 */
export function parseStarNetBackup(input) {
  const parsed = typeof input === 'string' ? parseText(input) : input;
  if (parsed === null || parsed === undefined) {
    throw Object.assign(new Error('Paste a StarNet export first.'), { status: 400 });
  }
  const state = { agents: [], seen: new Set(), nodes: 0 };
  visit(parsed, state, 0, false);
  if (!state.agents.length) {
    throw Object.assign(
      new Error('No agent definitions found in that file. Export the agents (or the whole station) from StarNet — a settings-only backup has nothing to import.'),
      { status: 400 },
    );
  }
  return {
    format: 'json',
    count: Math.min(state.agents.length, MAX_AGENTS),
    agents: state.agents.slice(0, MAX_AGENTS),
  };
}
