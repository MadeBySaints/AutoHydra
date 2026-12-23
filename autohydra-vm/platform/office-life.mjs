/** Small per-office Watch state: summons, placements, settings, ideas, conversations and usage. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const OFFICE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const MAX_SUMMONED = 64;
const MAX_IDEAS = 50;
const MAX_CONVERSATIONS = 40;
const MAX_TRANSCRIPT_LINES = 8;
const MAX_LINE_CHARS = 280;
const MOODS = new Set(['content', 'curious', 'tired', 'focused', 'proud']);
const DEFAULT_SETTINGS = Object.freeze({
  ideasEnabled: false,
  talkEnabled: false,
  paused: false,
  stillRoom: false,
  model: '',
  provider: 'local',
  everyMinutes: 45,
  idleAfterMinutes: 20,
  maxTurns: 6,
  dailyTokens: 20000,
  retentionDays: 14,
  allowHosted: false,
});
const CLEAN_LINE = (value, max = MAX_LINE_CHARS) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

const ideaText = (value, max, field) => {
  if (typeof value !== 'string') fail(`Idea ${field} must be text.`);
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || text.length > max) fail(`Idea ${field} must be 1 to ${max} characters.`);
  return text;
};

const emptySettings = () => ({
  ...DEFAULT_SETTINGS,
});

const empty = (officeId) => ({
  version: 2,
  officeId,
  summoned: [],
  positions: {},
  sprites: {},
  settings: emptySettings(),
  ideas: [],
  conversations: [],
  usage: { day: '', tokens: 0 },
  agents: {},
  updatedAt: '',
});

function intField(value, min, max, fallback, field, strict) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < min || number > max) {
    if (strict) fail(`Watch setting ${field} must be an integer from ${min} to ${max}.`);
    return fallback;
  }
  return number;
}

function normalizeSettings(input, strict) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (strict && input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input))) {
    fail('Watch settings must be an object.');
  }
  for (const field of ['ideasEnabled', 'talkEnabled', 'paused', 'stillRoom', 'allowHosted']) {
    if (raw[field] !== undefined && typeof raw[field] !== 'boolean') fail(`Watch setting ${field} must be true or false.`);
  }
  if (raw.allowHosted === true) fail('Hosted life dialogue is not available; use a local model.');
  if (raw.provider !== undefined && raw.provider !== 'local') fail('Life conversations use a local model only.');
  let model = '';
  if (raw.model !== undefined) {
    if (typeof raw.model !== 'string') fail('Watch setting model must be text.');
    model = raw.model.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
  }
  const rawTurns = raw.maxTurns === undefined ? DEFAULT_SETTINGS.maxTurns : Number(raw.maxTurns);
  if (![2, 4, 6].includes(rawTurns)) fail('Watch setting maxTurns must be 2, 4 or 6.');
  return {
    ideasEnabled: raw.ideasEnabled === true,
    talkEnabled: raw.talkEnabled === true,
    paused: raw.paused === true,
    stillRoom: raw.stillRoom === true,
    model,
    provider: 'local',
    everyMinutes: intField(raw.everyMinutes, 15, 360, DEFAULT_SETTINGS.everyMinutes, 'everyMinutes', strict),
    idleAfterMinutes: intField(raw.idleAfterMinutes, 5, 240, DEFAULT_SETTINGS.idleAfterMinutes, 'idleAfterMinutes', strict),
    maxTurns: rawTurns,
    dailyTokens: intField(raw.dailyTokens, 0, 50000, DEFAULT_SETTINGS.dailyTokens, 'dailyTokens', strict),
    retentionDays: intField(raw.retentionDays, 1, 30, DEFAULT_SETTINGS.retentionDays, 'retentionDays', strict),
    allowHosted: false,
  };
}

function normalizeIdea(raw, index, summoned, allowed, strict) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`Idea ${index + 1} must be an object.`);
  if (typeof raw.id !== 'string' || !AGENT_ID.test(raw.id)) fail(`Idea ${index + 1} has an invalid id.`);
  if (!['pending', 'accepted', 'dismissed'].includes(raw.status)) fail(`Idea ${index + 1} has an invalid status.`);
  if (raw.source !== 'local-model') fail(`Idea ${index + 1} has an invalid source.`);
  if (!Array.isArray(raw.participantIds) || raw.participantIds.length < 1 || raw.participantIds.length > 12) {
    fail(`Idea ${index + 1} must name 1 to 12 participants.`);
  }
  const participantIds = [...new Set(raw.participantIds)];
  if (participantIds.some((id) => typeof id !== 'string' || !summoned.includes(id) || !allowed.has(id))) {
    if (strict) fail(`Idea ${index + 1} participants must be summoned agents in this office.`);
  }
  const safeParticipants = participantIds.filter((id) => summoned.includes(id) && allowed.has(id));
  if (!safeParticipants.length) return null;
  if (typeof raw.createdAt !== 'string' || !Number.isFinite(Date.parse(raw.createdAt))) {
    fail(`Idea ${index + 1} has an invalid createdAt.`);
  }
  return {
    id: raw.id,
    createdAt: raw.createdAt,
    project: ideaText(raw.project, 120, 'project'),
    title: ideaText(raw.title, 120, 'title'),
    summary: ideaText(raw.summary, 1200, 'summary'),
    participantIds: safeParticipants,
    source: 'local-model',
    status: raw.status,
  };
}

function normalizeConversation(raw, { strict = false, allowed = null, summoned = null } = {}) {
  const drop = (message) => {
    if (strict) fail(message);
    return null;
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return drop('A life conversation must be an object.');
  if (typeof raw.id !== 'string' || !CONVERSATION_ID.test(raw.id)) return drop('A life conversation has an invalid id.');
  if (!Array.isArray(raw.participantIds) || raw.participantIds.length !== 2) return drop('A life conversation needs exactly two agents.');
  const participantIds = [...new Set(raw.participantIds)];
  if (participantIds.length !== 2 || participantIds.some((id) => typeof id !== 'string' || !AGENT_ID.test(id))) {
    return drop('A life conversation needs exactly two valid agents.');
  }
  const known = (id) => (!allowed || allowed.has(id)) && (!summoned || summoned.includes(id));
  if (participantIds.some((id) => !known(id))) {
    return drop('Life conversation participants must be summoned agents in this office.');
  }
  const startedAt = typeof raw.startedAt === 'string' && Number.isFinite(Date.parse(raw.startedAt)) ? raw.startedAt : '';
  const endedAt = typeof raw.endedAt === 'string' && Number.isFinite(Date.parse(raw.endedAt)) ? raw.endedAt : startedAt;
  if (!startedAt) return drop('A life conversation needs a valid startedAt time.');
  const source = raw.source === 'model' ? 'model' : raw.source === 'scripted' ? 'scripted' : null;
  if (!source) return drop('A life conversation source must be scripted or model.');
  let tokens = Math.round(Number(raw.tokens));
  if (!Number.isFinite(tokens) || tokens < 0) tokens = 0;
  tokens = Math.min(100000, tokens);
  if (!Array.isArray(raw.transcript)) return drop('A life conversation needs a transcript.');
  const transcript = [];
  for (const line of raw.transcript.slice(0, MAX_TRANSCRIPT_LINES)) {
    if (!line || typeof line !== 'object' || Array.isArray(line)) continue;
    if (!participantIds.includes(line.agentId)) continue;
    const text = CLEAN_LINE(line.text);
    if (!text) continue;
    const at = typeof line.at === 'string' && Number.isFinite(Date.parse(line.at)) ? line.at : endedAt;
    transcript.push({ at, agentId: line.agentId, text });
  }
  if (!transcript.length) return drop('A life conversation needs at least one valid line.');
  if (strict && Array.isArray(raw.transcript) && raw.transcript.length > MAX_TRANSCRIPT_LINES) {
    fail(`A life conversation can keep at most ${MAX_TRANSCRIPT_LINES} lines.`);
  }
  return { id: raw.id, startedAt, endedAt, participantIds, source, tokens, transcript };
}

function normalizeUsage(raw) {
  const day = typeof raw?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.day) ? raw.day : '';
  let tokens = Math.round(Number(raw?.tokens));
  if (!Number.isFinite(tokens) || tokens < 0) tokens = 0;
  return { day, tokens: Math.min(50000, tokens) };
}

function normalizeAgentState(source, summoned) {
  const out = {};
  const table = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
  for (const id of summoned) {
    const row = table[id] && typeof table[id] === 'object' && !Array.isArray(table[id]) ? table[id] : {};
    const energyRaw = Number(row.energy);
    const affinity = {};
    if (row.affinity && typeof row.affinity === 'object' && !Array.isArray(row.affinity)) {
      for (const [other, value] of Object.entries(row.affinity)) {
        if (other === id || !summoned.includes(other)) continue;
        const score = Math.round(Number(value));
        if (Number.isFinite(score)) affinity[other] = Math.max(0, Math.min(100, score));
      }
    }
    out[id] = {
      lastSeenAt: typeof row.lastSeenAt === 'string' && Number.isFinite(Date.parse(row.lastSeenAt)) ? row.lastSeenAt : '',
      mood: MOODS.has(row.mood) ? row.mood : 'content',
      energy: Number.isFinite(energyRaw) ? Math.round(Math.max(0, Math.min(1, energyRaw)) * 100) / 100 : 0.7,
      affinity,
      counts: {
        moments: Math.max(0, Math.round(Number(row.counts?.moments) || 0)),
        conversations: Math.max(0, Math.round(Number(row.counts?.conversations) || 0)),
      },
      lastMomentAt: typeof row.lastMomentAt === 'string' && Number.isFinite(Date.parse(row.lastMomentAt)) ? row.lastMomentAt : '',
    };
  }
  return out;
}

export function createOfficeLifeStore({ dir, officeExists, knownSprite = () => false }) {
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true });
  const fileFor = (officeId) => {
    if (!OFFICE_ID.test(String(officeId || ''))) fail('Office not found.', 404);
    return path.join(root, `${officeId}.json`);
  };
  const assertOffice = (id) => { if (!officeExists(id)) fail('Office not found.', 404); };

  function normalize(officeId, body, allowedAgents, { strict = true, preserved = {} } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Watch state must be an object.');
    if (!Array.isArray(body.summoned) || body.summoned.length > MAX_SUMMONED) fail(`Watch can show up to ${MAX_SUMMONED} agents.`);
    if (!body.positions || typeof body.positions !== 'object' || Array.isArray(body.positions)) fail('Watch positions must be an object.');
    const allowed = allowedAgents instanceof Set ? allowedAgents : new Set(allowedAgents || []);
    const unique = [...new Set(body.summoned)];
    if (unique.some((id) => typeof id !== 'string' || !AGENT_ID.test(id))) fail('Watch has an invalid agent id.');
    if (strict && unique.some((id) => !allowed.has(id))) fail('Every summoned agent must belong to this office.');
    const summoned = unique.filter((id) => allowed.has(id));
    const positions = {};
    for (const [id, point] of Object.entries(body.positions)) {
      if (!summoned.includes(id)) continue;
      if (!point || !Number.isInteger(point.u) || !Number.isInteger(point.v) || point.u < 0 || point.u > 95 || point.v < 0 || point.v > 95) {
        fail(`Position for ${id} must be a map cell from 0 to 95.`);
      }
      positions[id] = { u: point.u, v: point.v };
    }
    const sprites = {};
    if (body.sprites !== undefined && (!body.sprites || typeof body.sprites !== 'object' || Array.isArray(body.sprites))) fail('Watch sprites must be an object.');
    for (const [id, asset] of Object.entries(body.sprites || {})) {
      if (!summoned.includes(id)) continue;
      if (typeof asset !== 'string' || !knownSprite(asset)) {
        if (strict) fail(`Character assigned to ${id} is not a Mini Characters model.`);
        continue;
      }
      sprites[id] = asset;
    }
    const settings = normalizeSettings(body.settings, strict);

    const sourceIdeas = preserved.ideas ?? body.ideas ?? [];
    if (!Array.isArray(sourceIdeas) || sourceIdeas.length > MAX_IDEAS) fail(`Watch can keep up to ${MAX_IDEAS} ideas per office.`);
    const seenIdeas = new Set();
    const ideas = sourceIdeas.map((idea, index) => {
      if (!idea || typeof idea !== 'object' || Array.isArray(idea)) fail(`Idea ${index + 1} must be an object.`);
      if (seenIdeas.has(idea.id)) fail(`Idea ${index + 1} has an invalid id.`);
      seenIdeas.add(idea.id);
      return normalizeIdea(idea, index, summoned, allowed, strict);
    }).filter(Boolean);

    const sourceConversations = preserved.conversations ?? body.conversations ?? [];
    if (!Array.isArray(sourceConversations)) fail('Life conversations must be a list.');
    const cutoff = Date.now() - settings.retentionDays * 86400000;
    const conversations = sourceConversations
      .map((raw) => normalizeConversation(raw, { strict: false, allowed }))
      .filter(Boolean)
      .filter((row) => {
        const ended = Date.parse(row.endedAt || row.startedAt);
        return !Number.isFinite(ended) || ended >= cutoff;
      })
      .slice(-MAX_CONVERSATIONS);

    const usage = normalizeUsage(preserved.usage ?? body.usage);
    const agents = normalizeAgentState(preserved.agents ?? body.agents, summoned);

    return {
      version: 2,
      officeId,
      summoned,
      positions,
      sprites,
      settings,
      ideas,
      conversations,
      usage,
      agents,
      updatedAt: new Date().toISOString(),
    };
  }

  function read(officeId, allowedAgents) {
    assertOffice(officeId);
    const file = fileFor(officeId);
    if (!fs.existsSync(file)) return { life: empty(officeId), exists: false };
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
      const kept = `${file}.corrupt-${Date.now()}`;
      try { fs.copyFileSync(file, kept); } catch { /* preserve the original on disk */ }
      fail(`Watch state is unreadable${fs.existsSync(kept) ? `; a copy was kept as ${path.basename(kept)}` : ''}.`, 500);
    }
    const life = normalize(officeId, parsed, allowedAgents, { strict: false });
    life.updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '';
    return { life, exists: true };
  }

  function write(officeId, body, allowedAgents, preserved = {}) {
    const life = normalize(officeId, body, allowedAgents, { preserved });
    const file = fileFor(officeId);
    const temp = `${file}.tmp`;
    try {
      fs.writeFileSync(temp, `${JSON.stringify(life, null, 2)}\n`);
      if (fs.existsSync(file)) {
        try { fs.copyFileSync(file, `${file}.prev`); } catch { /* previous data is optional */ }
      }
      fs.renameSync(temp, file);
    } catch (error) {
      try { fs.unlinkSync(temp); } catch { /* no temporary file to remove */ }
      throw error;
    }
    return { life };
  }

  function preserveFrom(life) {
    return { ideas: life.ideas, conversations: life.conversations, usage: life.usage, agents: life.agents };
  }

  function save(officeId, body, allowedAgents) {
    assertOffice(officeId);
    const existing = fs.existsSync(fileFor(officeId)) ? read(officeId, allowedAgents).life : empty(officeId);
    const merged = { ...body, settings: body.settings === undefined ? existing.settings : body.settings };
    // Ideas, conversations, usage and life state are server-owned. A client may
    // change preferences, summons and placements, but not inject or overwrite them.
    return write(officeId, merged, allowedAgents, preserveFrom(existing));
  }

  function addIdea(officeId, proposal, allowedAgents) {
    assertOffice(officeId);
    const life = read(officeId, allowedAgents).life;
    if (!life.settings.ideasEnabled) fail('Enable Agent Life ideas before adding proposals.', 409);
    if (life.ideas.length >= MAX_IDEAS) fail(`The office idea queue is full (${MAX_IDEAS}).`, 409);
    if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) fail('Idea proposal must be an object.');
    if (!Array.isArray(proposal.participantIds) || proposal.participantIds.length < 1 || proposal.participantIds.length > 12) fail('Idea participants must be an array of 1 to 12 summoned agents.');
    const allowed = allowedAgents instanceof Set ? allowedAgents : new Set(allowedAgents || []);
    const participantIds = [...new Set(proposal.participantIds)];
    if (participantIds.some((id) => typeof id !== 'string' || !allowed.has(id) || !life.summoned.includes(id))) {
      fail('Idea participants must be summoned agents in this office.');
    }
    const createdAt = new Date().toISOString();
    const idea = {
      id: randomUUID().replace(/-/g, '').slice(0, 32),
      createdAt,
      project: ideaText(proposal.project, 120, 'project'),
      title: ideaText(proposal.title, 120, 'title'),
      summary: ideaText(proposal.summary, 1200, 'summary'),
      participantIds,
      source: 'local-model',
      status: 'pending',
    };
    life.ideas.push(idea);
    const saved = write(officeId, life, allowedAgents, preserveFrom(life)).life;
    return { life: saved, idea: saved.ideas.find((row) => row.id === idea.id) };
  }

  function resolveIdea(officeId, ideaId, action, allowedAgents) {
    assertOffice(officeId);
    if (!['accept', 'dismiss'].includes(action)) fail('Idea action must be accept or dismiss.');
    const life = read(officeId, allowedAgents).life;
    const idea = life.ideas.find((row) => row.id === ideaId);
    if (!idea) fail('Idea not found.', 404);
    idea.status = action === 'accept' ? 'accepted' : 'dismissed';
    const saved = write(officeId, life, allowedAgents, preserveFrom(life)).life;
    return { life: saved, idea: saved.ideas.find((row) => row.id === ideaId) };
  }

  function clearIdeas(officeId, allowedAgents) {
    assertOffice(officeId);
    const life = read(officeId, allowedAgents).life;
    life.ideas = [];
    return { life: write(officeId, life, allowedAgents, { ...preserveFrom(life), ideas: [] }).life };
  }

  /**
   * Append one bounded life conversation and update usage / life counts.
   * `conversation` carries id, startedAt, endedAt, participantIds, source,
   * tokens and transcript lines. Never touches an agent, task, run or map.
   */
  function addConversation(officeId, conversation, allowedAgents) {
    assertOffice(officeId);
    const allowed = allowedAgents instanceof Set ? allowedAgents : new Set(allowedAgents || []);
    const life = read(officeId, allowed).life;
    const candidate = normalizeConversation(conversation, { strict: true, allowed, summoned: life.summoned });
    if (candidate.transcript.length > MAX_TRANSCRIPT_LINES) fail(`A life conversation can keep at most ${MAX_TRANSCRIPT_LINES} lines.`);
    const today = new Date().toISOString().slice(0, 10);
    const usedToday = life.usage.day === today ? life.usage.tokens : 0;
    const usage = { day: today, tokens: Math.min(50000, usedToday + candidate.tokens) };
    const agents = { ...life.agents };
    for (const id of candidate.participantIds) {
      const current = agents[id] || normalizeAgentState({}, [id])[id];
      const affinity = { ...current.affinity };
      const other = candidate.participantIds.find((row) => row !== id);
      if (other) affinity[other] = Math.min(100, (Number(affinity[other]) || 0) + 1);
      agents[id] = {
        ...current,
        lastSeenAt: candidate.endedAt || candidate.startedAt,
        affinity,
        counts: { ...current.counts, conversations: current.counts.conversations + 1 },
      };
    }
    const next = {
      ...life,
      conversations: [...life.conversations, candidate].slice(-MAX_CONVERSATIONS),
      usage,
      agents,
    };
    const saved = write(officeId, next, allowed, { ideas: life.ideas, conversations: next.conversations, usage, agents }).life;
    return { life: saved, conversation: saved.conversations.find((row) => row.id === candidate.id) };
  }

  function removeConversation(officeId, conversationId, allowedAgents) {
    assertOffice(officeId);
    const life = read(officeId, allowedAgents).life;
    if (!life.conversations.some((row) => row.id === conversationId)) fail('Conversation not found.', 404);
    life.conversations = life.conversations.filter((row) => row.id !== conversationId);
    return { life: write(officeId, life, allowedAgents, { ...preserveFrom(life), conversations: [] }).life };
  }

  function clearConversations(officeId, allowedAgents) {
    assertOffice(officeId);
    const life = read(officeId, allowedAgents).life;
    return { life: write(officeId, life, allowedAgents, { ...preserveFrom(life), conversations: [] }).life };
  }

  function remove(officeId) {
    const file = fileFor(officeId);
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { ok: true };
  }

  function prune() {
    let removed = 0;
    for (const name of fs.readdirSync(root)) {
      const match = name.match(/^([A-Za-z0-9_-]{1,80})\.json$/);
      if (match && !officeExists(match[1])) {
        try { fs.unlinkSync(path.join(root, name)); removed += 1; } catch { /* retry on next boot */ }
      }
    }
    return removed;
  }

  return { read, save, addIdea, resolveIdea, clearIdeas, addConversation, removeConversation, clearConversations, remove, prune };
}
