/**
 * Agent Lives v1: one small, bounded life record per agent.
 *
 * A life record holds the agent's own switches, goals, memories, journal,
 * allowed tools and budgets. It is opt-in (`enabled: false`), lives in
 * `data/lives/<agentId>.json`, and is never part of `platform.json`, an agent
 * backup, `/api/state` or another agent's prompt. The Watch/Agent Life modules
 * stay cosmetic; this module never starts a run and never reaches the network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const AGENT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const GOAL_ID = /^goal_[A-Za-z0-9_-]{1,64}$/;
const MEMORY_ID = /^mem_[A-Za-z0-9_-]{1,64}$/;
const TOOL_NAME = /^[a-z0-9_]{1,64}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const RUN_STATUSES = ['completed', 'failed', 'capped', 'cancelled'];

export const AGENT_LIFE_MODES = ['draft', 'assist', 'autonomous'];

export const AGENT_LIFE_LIMITS = Object.freeze({
  MAX_GOALS: 10,
  GOAL_TITLE_CHARS: 120,
  MIN_GOAL_MINUTES: 60,
  MAX_GOAL_MINUTES: 1440,
  DEFAULT_CADENCE_MINUTES: 240,
  MAX_MEMORIES: 40,
  MEMORY_CHARS: 240,
  MAX_MEMORY_TOTAL_CHARS: 8000,
  MAX_JOURNAL: 200,
  JOURNAL_CHARS: 280,
  BIO_CHARS: 400,
  MAX_ALLOWED_TOOLS: 24,
  TOOL_NAME_CHARS: 64,
  MIN_DAILY_RUNS: 1,
  MAX_DAILY_RUNS: 48,
  MIN_DAILY_TOKENS: 1000,
  MAX_DAILY_TOKENS: 500000,
  MIN_DAILY_OUTBOUND: 0,
  MAX_DAILY_OUTBOUND: 100,
  DEFAULT_DAILY_RUNS: 6,
  DEFAULT_DAILY_TOKENS: 50000,
  DEFAULT_DAILY_OUTBOUND: 10,
  PROMPT_CHARS: 6000,
  PROMPT_JOURNAL_LINES: 12,
  SUMMARY_CHARS: 200,
  RUN_ID_CHARS: 100,
  BACKOFF_MINUTES: [15, 60, 240],
  MAX_FAILURES: 3,
});

const L = AGENT_LIFE_LIMITS;

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};

/** Strip control characters, collapse whitespace and trim; no truncation. */
const cleanRaw = (value) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const cleanText = (value, max) => cleanRaw(value).slice(0, max);

const cleanId = (value) => (typeof value === 'string' ? cleanText(value, L.RUN_ID_CHARS) : '');

const isoOrEmpty = (value) => {
  if (typeof value !== 'string' || !value.trim()) return '';
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
};

const plusMinutes = (iso, minutes) => new Date(Date.parse(iso) + minutes * 60000).toISOString();

const dayOf = (value) => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
};

const intIn = (value, min, max, fallback) =>
  (Number.isInteger(value) && value >= min && value <= max ? value : fallback);

const defaultNewId = (prefix) => `${prefix}_${randomBytes(6).toString('hex')}`;

export function defaultAgentLife(agentId) {
  return {
    version: 1,
    agentId: String(agentId || ''),
    enabled: false,
    paused: false,
    mode: 'draft',
    bio: '',
    goals: [],
    memories: [],
    journal: [],
    allowedTools: [],
    quietHours: { start: '', end: '' },
    budgets: {
      dailyRuns: L.DEFAULT_DAILY_RUNS,
      dailyTokens: L.DEFAULT_DAILY_TOKENS,
      dailyOutbound: L.DEFAULT_DAILY_OUTBOUND,
    },
    usage: { day: '', runs: 0, tokens: 0, outbound: 0 },
    backoff: { failures: 0, nextAt: '' },
    lastRunAt: '',
    lastRunId: '',
    updatedAt: '',
  };
}

function normalizeUsage(raw) {
  const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const day = typeof row.day === 'string' && DAY_RE.test(row.day) ? row.day : '';
  const count = (value, max) => {
    const number = Math.round(Number(value));
    return Number.isFinite(number) && number > 0 ? Math.min(max, number) : 0;
  };
  return {
    day,
    runs: count(row.runs, 1000000),
    tokens: count(row.tokens, 1000000000),
    outbound: count(row.outbound, 1000000),
  };
}

function normalizeBackoff(raw) {
  const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const failures = Number.isInteger(row.failures) ? Math.max(0, Math.min(L.MAX_FAILURES, row.failures)) : 0;
  return { failures, nextAt: isoOrEmpty(row.nextAt) };
}

function normalizeJournalEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const text = cleanText(raw.text, L.JOURNAL_CHARS);
  if (!text) return null;
  return {
    at: isoOrEmpty(raw.at),
    text,
    goalId: cleanId(raw.goalId),
    runId: cleanId(raw.runId),
  };
}

/** Forgiving normalize of a stored record (never throws for bad values). */
function normalizeStored(raw, agentId, newId) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const goalIds = new Set();
  const freshId = (prefix, used, pattern) => {
    let id = '';
    for (let tries = 0; tries < 100; tries += 1) {
      const candidate = String(newId(prefix));
      if (!used.has(candidate) && pattern.test(candidate)) {
        used.add(candidate);
        id = candidate;
        break;
      }
    }
    if (!id) {
      id = `${prefix}_${randomBytes(6).toString('hex')}`;
      used.add(id);
    }
    return id;
  };

  const goals = [];
  if (Array.isArray(source.goals)) {
    for (const row of source.goals) {
      if (goals.length >= L.MAX_GOALS) break;
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const title = cleanText(row.title, L.GOAL_TITLE_CHARS);
      if (!title) continue;
      const cadence = intIn(row.cadenceMinutes, L.MIN_GOAL_MINUTES, L.MAX_GOAL_MINUTES, L.DEFAULT_CADENCE_MINUTES);
      const id = typeof row.id === 'string' && GOAL_ID.test(row.id) && !goalIds.has(row.id)
        ? (goalIds.add(row.id), row.id)
        : freshId('goal', goalIds, GOAL_ID);
      goals.push({
        id,
        title,
        cadenceMinutes: cadence,
        enabled: row.enabled !== false,
        lastRunAt: isoOrEmpty(row.lastRunAt),
        lastRunId: cleanId(row.lastRunId),
        nextRunAt: isoOrEmpty(row.nextRunAt),
      });
    }
  }

  const memories = [];
  const memoryIds = new Set();
  let memoryChars = 0;
  if (Array.isArray(source.memories)) {
    for (let index = source.memories.length - 1; index >= 0; index -= 1) {
      const row = source.memories[index];
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const text = cleanText(row.text, L.MEMORY_CHARS);
      if (!text) continue;
      if (memories.length >= L.MAX_MEMORIES || memoryChars + text.length > L.MAX_MEMORY_TOTAL_CHARS) break;
      const id = typeof row.id === 'string' && MEMORY_ID.test(row.id) && !memoryIds.has(row.id)
        ? (memoryIds.add(row.id), row.id)
        : freshId('mem', memoryIds, MEMORY_ID);
      memories.unshift({ id, text, at: isoOrEmpty(row.at) });
      memoryChars += text.length;
    }
  }

  const journal = [];
  if (Array.isArray(source.journal)) {
    for (const row of source.journal) {
      const entry = normalizeJournalEntry(row);
      if (entry) journal.push(entry);
    }
  }

  const allowedTools = [];
  if (Array.isArray(source.allowedTools)) {
    for (const item of source.allowedTools) {
      if (allowedTools.length >= L.MAX_ALLOWED_TOOLS) break;
      if (typeof item !== 'string' || !TOOL_NAME.test(item) || allowedTools.includes(item)) continue;
      allowedTools.push(item);
    }
  }

  let quietHours = { start: '', end: '' };
  if (source.quietHours && typeof source.quietHours === 'object' && !Array.isArray(source.quietHours)) {
    const start = typeof source.quietHours.start === 'string' ? source.quietHours.start : '';
    const end = typeof source.quietHours.end === 'string' ? source.quietHours.end : '';
    if ((start === '' && end === '') || (TIME_RE.test(start) && TIME_RE.test(end))) {
      quietHours = { start, end };
    }
  }

  const rawBudgets = source.budgets && typeof source.budgets === 'object' && !Array.isArray(source.budgets)
    ? source.budgets
    : {};

  return {
    version: 1,
    agentId,
    enabled: source.enabled === true,
    paused: source.paused === true,
    mode: AGENT_LIFE_MODES.includes(source.mode) ? source.mode : 'draft',
    bio: cleanText(source.bio, L.BIO_CHARS),
    goals,
    memories,
    journal: journal.slice(-L.MAX_JOURNAL),
    allowedTools,
    quietHours,
    budgets: {
      dailyRuns: intIn(rawBudgets.dailyRuns, L.MIN_DAILY_RUNS, L.MAX_DAILY_RUNS, L.DEFAULT_DAILY_RUNS),
      dailyTokens: intIn(rawBudgets.dailyTokens, L.MIN_DAILY_TOKENS, L.MAX_DAILY_TOKENS, L.DEFAULT_DAILY_TOKENS),
      dailyOutbound: intIn(rawBudgets.dailyOutbound, L.MIN_DAILY_OUTBOUND, L.MAX_DAILY_OUTBOUND, L.DEFAULT_DAILY_OUTBOUND),
    },
    usage: normalizeUsage(source.usage),
    backoff: normalizeBackoff(source.backoff),
    lastRunAt: isoOrEmpty(source.lastRunAt),
    lastRunId: cleanId(source.lastRunId),
    updatedAt: isoOrEmpty(source.updatedAt),
  };
}

/* ----------------------------- strict validation ---------------------------- */

function strictGoals(input, existingGoals, newId) {
  if (!Array.isArray(input)) fail('Agent life goals must be a list.');
  if (input.length > L.MAX_GOALS) fail(`Agent life goals can keep at most ${L.MAX_GOALS} entries.`);
  const used = new Set();
  const nextId = (prefix) => {
    let id = '';
    for (let tries = 0; tries < 100; tries += 1) {
      const candidate = String(newId(prefix));
      if (!used.has(candidate)) {
        used.add(candidate);
        id = candidate;
        break;
      }
    }
    if (!id) {
      id = `${prefix}_${randomBytes(6).toString('hex')}`;
      used.add(id);
    }
    return id;
  };
  return input.map((raw, index) => {
    const where = `goals[${index}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`Agent life ${where} must be an object.`);
    if (typeof raw.title !== 'string') fail(`Agent life ${where}.title must be text.`);
    const title = cleanRaw(raw.title);
    if (!title || title.length > L.GOAL_TITLE_CHARS) {
      fail(`Agent life ${where}.title must be 1 to ${L.GOAL_TITLE_CHARS} characters.`);
    }
    let cadenceMinutes = L.DEFAULT_CADENCE_MINUTES;
    if (raw.cadenceMinutes !== undefined) {
      if (!Number.isInteger(raw.cadenceMinutes)
        || raw.cadenceMinutes < L.MIN_GOAL_MINUTES || raw.cadenceMinutes > L.MAX_GOAL_MINUTES) {
        fail(`Agent life ${where}.cadenceMinutes must be an integer from ${L.MIN_GOAL_MINUTES} to ${L.MAX_GOAL_MINUTES}.`);
      }
      cadenceMinutes = raw.cadenceMinutes;
    }
    let enabled = true;
    if (raw.enabled !== undefined) {
      if (typeof raw.enabled !== 'boolean') fail(`Agent life ${where}.enabled must be true or false.`);
      enabled = raw.enabled;
    }
    const known = typeof raw.id === 'string' && !used.has(raw.id)
      ? existingGoals.find((goal) => goal.id === raw.id)
      : null;
    const id = known ? (used.add(known.id), known.id) : nextId('goal');
    return {
      id,
      title,
      cadenceMinutes,
      enabled,
      lastRunAt: known ? known.lastRunAt : '',
      lastRunId: known ? known.lastRunId : '',
      nextRunAt: known ? known.nextRunAt : '',
    };
  });
}

function strictMemories(input, existingMemories, newId, at) {
  if (!Array.isArray(input)) fail('Agent life memories must be a list.');
  if (input.length > L.MAX_MEMORIES) fail(`Agent life memories can keep at most ${L.MAX_MEMORIES} entries.`);
  const used = new Set();
  const nextId = (prefix) => {
    let id = '';
    for (let tries = 0; tries < 100; tries += 1) {
      const candidate = String(newId(prefix));
      if (!used.has(candidate)) {
        used.add(candidate);
        id = candidate;
        break;
      }
    }
    if (!id) {
      id = `${prefix}_${randomBytes(6).toString('hex')}`;
      used.add(id);
    }
    return id;
  };
  let total = 0;
  const out = input.map((raw, index) => {
    const where = `memories[${index}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`Agent life ${where} must be an object.`);
    if (typeof raw.text !== 'string') fail(`Agent life ${where}.text must be text.`);
    const text = cleanRaw(raw.text);
    if (!text || text.length > L.MEMORY_CHARS) {
      fail(`Agent life ${where}.text must be 1 to ${L.MEMORY_CHARS} characters.`);
    }
    total += text.length;
    const known = typeof raw.id === 'string' && !used.has(raw.id)
      ? existingMemories.find((memory) => memory.id === raw.id)
      : null;
    const id = known ? (used.add(known.id), known.id) : nextId('mem');
    return { id, text, at: known ? known.at : at };
  });
  if (total > L.MAX_MEMORY_TOTAL_CHARS) {
    fail(`Agent life memories can keep at most ${L.MAX_MEMORY_TOTAL_CHARS} characters in total.`);
  }
  return out;
}

function strictAllowedTools(input) {
  if (!Array.isArray(input)) fail('Agent life allowedTools must be a list of tool names.');
  if (input.length > L.MAX_ALLOWED_TOOLS) {
    fail(`Agent life allowedTools can name at most ${L.MAX_ALLOWED_TOOLS} tools.`);
  }
  const seen = new Set();
  return input.map((raw, index) => {
    if (typeof raw !== 'string' || !TOOL_NAME.test(raw) || raw.length > L.TOOL_NAME_CHARS) {
      fail(`Agent life allowedTools[${index}] must be a tool name: lowercase letters, digits and underscores, up to ${L.TOOL_NAME_CHARS} characters.`);
    }
    if (seen.has(raw)) fail(`Agent life allowedTools must not repeat the tool name ${raw}.`);
    seen.add(raw);
    return raw;
  });
}

function strictQuietHours(input, existing) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('Agent life quietHours must be an object with start and end.');
  }
  const start = input.start === undefined ? existing.start : input.start;
  const end = input.end === undefined ? existing.end : input.end;
  if (typeof start !== 'string' || (start !== '' && !TIME_RE.test(start))) {
    fail('Agent life quietHours.start must be HH:MM or empty.');
  }
  if (typeof end !== 'string' || (end !== '' && !TIME_RE.test(end))) {
    fail('Agent life quietHours.end must be HH:MM or empty.');
  }
  if ((start === '') !== (end === '')) {
    fail('Agent life quietHours.start and quietHours.end must both be set or both be empty.');
  }
  return { start, end };
}

function strictBudgets(input, existing) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('Agent life budgets must be an object.');
  }
  const out = { ...existing };
  const rules = [
    ['dailyRuns', L.MIN_DAILY_RUNS, L.MAX_DAILY_RUNS],
    ['dailyTokens', L.MIN_DAILY_TOKENS, L.MAX_DAILY_TOKENS],
    ['dailyOutbound', L.MIN_DAILY_OUTBOUND, L.MAX_DAILY_OUTBOUND],
  ];
  for (const [key, min, max] of rules) {
    if (input[key] === undefined) continue;
    if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max) {
      fail(`Agent life budgets.${key} must be an integer from ${min} to ${max}.`);
    }
    out[key] = input[key];
  }
  return out;
}

function mergeStrict(existing, body, agentId, { newId, at }) {
  const next = {
    version: 1,
    agentId,
    enabled: existing.enabled,
    paused: existing.paused,
    mode: existing.mode,
    bio: existing.bio,
    goals: existing.goals.map((goal) => ({ ...goal })),
    memories: existing.memories.map((memory) => ({ ...memory })),
    journal: existing.journal.map((entry) => ({ ...entry })),
    allowedTools: [...existing.allowedTools],
    quietHours: { ...existing.quietHours },
    budgets: { ...existing.budgets },
    usage: { ...existing.usage },
    backoff: { ...existing.backoff },
    lastRunAt: existing.lastRunAt,
    lastRunId: existing.lastRunId,
    updatedAt: existing.updatedAt,
  };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') fail('Agent life enabled must be true or false.');
    next.enabled = body.enabled;
  }
  if (body.paused !== undefined) {
    if (typeof body.paused !== 'boolean') fail('Agent life paused must be true or false.');
    next.paused = body.paused;
  }
  if (body.mode !== undefined) {
    if (!AGENT_LIFE_MODES.includes(body.mode)) fail('Agent life mode must be draft, assist or autonomous.');
    next.mode = body.mode;
  }
  if (body.bio !== undefined) {
    if (typeof body.bio !== 'string') fail('Agent life bio must be text.');
    const bio = cleanRaw(body.bio);
    if (bio.length > L.BIO_CHARS) fail(`Agent life bio must be ${L.BIO_CHARS} characters or fewer.`);
    next.bio = bio;
  }
  if (body.goals !== undefined) {
    next.goals = strictGoals(body.goals, existing.goals, newId);
  }
  if (body.memories !== undefined) {
    next.memories = strictMemories(body.memories, existing.memories, newId, at);
  }
  if (body.allowedTools !== undefined) {
    next.allowedTools = strictAllowedTools(body.allowedTools);
  }
  if (body.quietHours !== undefined) {
    next.quietHours = strictQuietHours(body.quietHours, existing.quietHours);
  }
  if (body.budgets !== undefined) {
    next.budgets = strictBudgets(body.budgets, existing.budgets);
  }
  next.updatedAt = at;
  return next;
}

/* -------------------------------- pure helpers ------------------------------- */

export function inQuietHours(quietHours, date = new Date()) {
  const start = quietHours && typeof quietHours === 'object' ? quietHours.start : '';
  const end = quietHours && typeof quietHours === 'object' ? quietHours.end : '';
  if (typeof start !== 'string' || typeof end !== 'string') return false;
  if (!TIME_RE.test(start) || !TIME_RE.test(end) || start === end) return false;
  const moment = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(moment.getTime())) return false;
  const minutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const nowMinutes = moment.getHours() * 60 + moment.getMinutes();
  const startMinutes = minutes(start);
  const endMinutes = minutes(end);
  return startMinutes > endMinutes
    ? nowMinutes >= startMinutes || nowMinutes < endMinutes
    : nowMinutes >= startMinutes && nowMinutes < endMinutes;
}

export function effectiveUsage(life, date = new Date()) {
  const moment = date instanceof Date ? date : new Date(date);
  const day = Number.isFinite(moment.getTime())
    ? moment.toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const usage = life && life.usage && typeof life.usage === 'object' ? life.usage : {};
  if (usage.day !== day) return { day, runs: 0, tokens: 0, outbound: 0 };
  const count = (value, max) => {
    const number = Math.round(Number(value));
    return Number.isFinite(number) && number > 0 ? Math.min(max, number) : 0;
  };
  return {
    day,
    runs: count(usage.runs, 1000000),
    tokens: count(usage.tokens, 1000000000),
    outbound: count(usage.outbound, 1000000),
  };
}

export function canAutoRun(life, nowMs, { autoEnabled = true, stopped = false } = {}) {
  if (stopped) return { ok: false, reason: 'stopped' };
  if (!autoEnabled) return { ok: false, reason: 'switch' };
  if (!life || life.enabled !== true) return { ok: false, reason: 'disabled' };
  if (life.paused === true) return { ok: false, reason: 'paused' };
  if (life.mode !== 'assist' && life.mode !== 'autonomous') return { ok: false, reason: 'draft' };
  const nextAt = Date.parse(life.backoff && life.backoff.nextAt ? life.backoff.nextAt : '');
  if (Number.isFinite(nextAt) && nextAt > nowMs) return { ok: false, reason: 'backoff' };
  if (inQuietHours(life.quietHours, new Date(nowMs))) return { ok: false, reason: 'quiet' };
  const usage = effectiveUsage(life, new Date(nowMs));
  const budgets = life.budgets && typeof life.budgets === 'object' ? life.budgets : {};
  const maxRuns = intIn(budgets.dailyRuns, L.MIN_DAILY_RUNS, L.MAX_DAILY_RUNS, L.DEFAULT_DAILY_RUNS);
  if (usage.runs >= maxRuns) return { ok: false, reason: 'runs-budget' };
  const maxTokens = intIn(budgets.dailyTokens, L.MIN_DAILY_TOKENS, L.MAX_DAILY_TOKENS, L.DEFAULT_DAILY_TOKENS);
  if (usage.tokens >= maxTokens) return { ok: false, reason: 'tokens-budget' };
  return { ok: true, reason: '' };
}

export function nextDueGoal(life, nowMs) {
  const goals = life && Array.isArray(life.goals) ? life.goals : [];
  let best = null;
  goals.forEach((goal, index) => {
    if (!goal || typeof goal !== 'object' || goal.enabled === false) return;
    if (!cleanRaw(goal.title)) return;
    const cadence = intIn(goal.cadenceMinutes, L.MIN_GOAL_MINUTES, L.MAX_GOAL_MINUTES, L.DEFAULT_CADENCE_MINUTES);
    const last = Date.parse(goal.lastRunAt || '');
    const next = Date.parse(goal.nextRunAt || '');
    let dueAt = 0;
    if (Number.isFinite(last)) dueAt = Number.isFinite(next) ? next : last + cadence * 60000;
    if (dueAt > nowMs) return;
    if (!best || dueAt < best.dueAt) best = { goal, dueAt, index };
  });
  return best ? best.goal : null;
}

export function goalById(life, id) {
  const goals = life && Array.isArray(life.goals) ? life.goals : [];
  return goals.find((goal) => goal && goal.id === id) || null;
}

export function lifeToolAllowed(life, name) {
  return Boolean(life)
    && life.mode === 'autonomous'
    && Array.isArray(life.allowedTools)
    && typeof name === 'string'
    && life.allowedTools.includes(name);
}

export function lifePrompt(life, goal, { nowMs } = {}) {
  const title = cleanText(goal && goal.title, L.GOAL_TITLE_CHARS) || 'My goal';
  const bio = cleanText(life && life.bio, L.BIO_CHARS);
  const header = [
    'Your own life (Agent Lives):',
    `- This run is your own time, not a task from the owner. Your goal is: “${title}”.`,
    '- You may use your own tools to take one small, useful step toward it. The same safety rules and permissions still apply.',
    '- Do not claim work you did not do. This run is shown in the activity log.',
    '- Before you finish, call journal_note once with one short line about what you did or learned. Use its remember field only for a durable fact worth keeping.',
    '- If you cannot make progress, write one short journal_note about what blocked you and finish.',
  ];
  if (Number.isFinite(Number(nowMs))) header.push(`- Today is ${new Date(Number(nowMs)).toISOString().slice(0, 10)} (UTC).`);

  const sections = [header.join('\n')];
  const used = () => sections.join('\n\n').length;

  if (bio) sections.push(`Your bio: ${bio}`);

  const goals = (life && Array.isArray(life.goals) ? life.goals : [])
    .filter((row) => row && typeof row === 'object' && row.enabled !== false && cleanRaw(row.title))
    .slice(0, L.MAX_GOALS)
    .map((row) => {
      const cadence = intIn(row.cadenceMinutes, L.MIN_GOAL_MINUTES, L.MAX_GOAL_MINUTES, L.DEFAULT_CADENCE_MINUTES);
      return `- ${cleanText(row.title, L.GOAL_TITLE_CHARS)} (about every ${cadence} minutes)`;
    });
  if (goals.length) sections.push(`Your goals:\n${goals.join('\n')}`);

  const journalLines = (life && Array.isArray(life.journal) ? life.journal : [])
    .slice(-L.PROMPT_JOURNAL_LINES)
    .map((row) => {
      const entry = normalizeJournalEntry(row);
      if (!entry) return '';
      const day = entry.at ? `${entry.at.slice(0, 10)} ` : '';
      return `- ${day}${entry.text}`;
    })
    .filter(Boolean);
  if (journalLines.length) {
    const heading = 'Your journal (newest last):';
    const full = `${heading}\n${journalLines.join('\n')}`;
    const reserve = 240;
    if (used() + 2 + full.length <= L.PROMPT_CHARS - reserve) {
      sections.push(full);
    } else {
      const kept = [];
      let size = used() + 2 + heading.length + 1;
      for (let index = journalLines.length - 1; index >= 0; index -= 1) {
        const line = journalLines[index];
        if (size + line.length + 1 > L.PROMPT_CHARS - reserve) break;
        kept.unshift(line);
        size += line.length + 1;
      }
      if (kept.length) sections.push(`${heading}\n${kept.join('\n')}`);
    }
  }

  const memoryLines = (life && Array.isArray(life.memories) ? life.memories : [])
    .map((row) => {
      const text = cleanText(row && row.text, L.MEMORY_CHARS);
      return text ? `- ${text}` : '';
    })
    .filter(Boolean);
  if (memoryLines.length) {
    const heading = 'What you remember (newest last):';
    const kept = [];
    let size = used() + 2 + heading.length + 1;
    for (let index = memoryLines.length - 1; index >= 0; index -= 1) {
      const line = memoryLines[index];
      if (size + line.length + 1 > L.PROMPT_CHARS) break;
      kept.unshift(line);
      size += line.length + 1;
    }
    if (kept.length) sections.push(`${heading}\n${kept.join('\n')}`);
  }

  let system = sections.join('\n\n');
  if (system.length > L.PROMPT_CHARS) system = `${system.slice(0, L.PROMPT_CHARS - 1)}…`;

  const goalText = [
    `This is your own Agent Lives run for your goal: “${title}”.`,
    'Take one small, useful step toward this goal with your own tools, or finish it.',
    'Then call journal_note once with a short line about what you did or learned, and reply with a two-sentence summary.',
    'If something needs the owner, such as an approval or a missing tool or permission, write it in journal_note and say so in your reply. Do not claim anything you did not do.',
  ].join(' ');

  return { system, goal: goalText };
}

/* ----------------------------------- store ---------------------------------- */

export function createAgentLivesStore({
  dir,
  agentExists = () => true,
  now = () => new Date().toISOString(),
  newId = defaultNewId,
} = {}) {
  if (typeof dir !== 'string' || !dir.trim()) throw new TypeError('Agent Lives store requires a directory.');
  const root = path.resolve(dir);
  const idFactory = typeof newId === 'function' ? newId : defaultNewId;
  const stampNow = () => isoOrEmpty(now()) || new Date().toISOString();

  const fileFor = (agentId) => {
    if (typeof agentId !== 'string' || !AGENT_ID.test(agentId)) {
      fail('Agent id must use 1 to 100 letters, digits, dashes or underscores.');
    }
    return path.join(root, `${agentId}.json`);
  };

  const assertAgent = (agentId) => {
    const file = fileFor(agentId);
    if (!agentExists(agentId)) fail('Agent not found.', 404);
    return file;
  };

  // Polling reads a corrupt file again every few seconds. Reuse a copy that
  // already holds the same bytes so one bad file never fills the folder; a
  // changed bad file gets its own new copy.
  const setAside = (file) => {
    let bytes;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      return '';
    }
    try {
      for (const name of fs.readdirSync(root)) {
        if (!name.startsWith(`${path.basename(file)}.corrupt-`)) continue;
        const known = path.join(root, name);
        try {
          if (fs.readFileSync(known).equals(bytes)) return known;
        } catch {
          /* try the next copy */
        }
      }
    } catch {
      /* no folder to scan yet: fall through and copy */
    }
    const base = `${file}.corrupt-${Date.now()}`;
    let kept = base;
    let suffix = 1;
    while (fs.existsSync(kept) && suffix < 50) {
      kept = `${base}-${suffix}`;
      suffix += 1;
    }
    try {
      fs.copyFileSync(file, kept);
      return kept;
    } catch {
      return '';
    }
  };

  const unreadable = (file) => {
    const kept = setAside(file);
    fail(`Agent life data is unreadable${kept ? `; a copy was kept as ${path.basename(kept)}` : ''}.`, 500);
  };

  function read(agentId) {
    const file = assertAgent(agentId);
    if (!fs.existsSync(file)) return { exists: false, life: defaultAgentLife(agentId) };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      unreadable(file);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1) {
      unreadable(file);
    }
    return { exists: true, life: normalizeStored(parsed, agentId, idFactory) };
  }

  function writeLife(agentId, life) {
    const file = fileFor(agentId);
    const temp = `${file}.tmp`;
    fs.mkdirSync(root, { recursive: true });
    try {
      fs.writeFileSync(temp, `${JSON.stringify(life, null, 2)}\n`);
      if (fs.existsSync(file)) {
        try {
          fs.copyFileSync(file, `${file}.prev`);
        } catch {
          /* the previous copy is optional */
        }
      }
      fs.renameSync(temp, file);
    } catch (error) {
      try {
        fs.unlinkSync(temp);
      } catch {
        /* nothing left to remove */
      }
      throw error;
    }
  }

  function loadForWrite(agentId) {
    const file = assertAgent(agentId);
    if (!fs.existsSync(file)) return defaultAgentLife(agentId);
    return read(agentId).life;
  }

  function save(agentId, body) {
    assertAgent(agentId);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      fail('Agent life settings must be an object.');
    }
    const existing = loadForWrite(agentId);
    const at = stampNow();
    const life = mergeStrict(existing, body, agentId, { newId: idFactory, at });
    writeLife(agentId, life);
    return { life };
  }

  function remove(agentId) {
    const file = fileFor(agentId);
    for (const name of [file, `${file}.prev`, `${file}.tmp`]) {
      try {
        fs.unlinkSync(name);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return { ok: true };
  }

  function prune(knownIds) {
    const known = knownIds instanceof Set
      ? knownIds
      : new Set(Array.isArray(knownIds) ? knownIds : []);
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch (error) {
      if (error.code === 'ENOENT') return 0;
      throw error;
    }
    let removed = 0;
    for (const name of names) {
      const match = name.match(/^([A-Za-z0-9_-]{1,100})\.json(\.prev|\.tmp)?$/);
      if (!match || known.has(match[1])) continue;
      try {
        fs.unlinkSync(path.join(root, name));
        removed += 1;
      } catch {
        /* retry on the next boot */
      }
    }
    return removed;
  }

  function note(agentId, { text, remember = '', goalId = '', runId = '', at } = {}) {
    const file = assertAgent(agentId);
    const noteText = cleanText(text, L.JOURNAL_CHARS);
    if (!noteText) fail('Agent life note is required.');
    // A life the owner cleared stays cleared: a run that is still active
    // cannot write a journal line or memory back into a fresh record.
    if (!fs.existsSync(file)) fail('Agent Lives is not set up for this agent.', 409);
    const existing = read(agentId).life;
    const when = isoOrEmpty(at) || stampNow();
    const entry = {
      at: when,
      text: noteText,
      goalId: cleanId(goalId),
      runId: cleanId(runId),
    };
    const journal = [...existing.journal, entry].slice(-L.MAX_JOURNAL);

    const memories = existing.memories.map((memory) => ({ ...memory }));
    let remembered = false;
    const rememberText = cleanText(remember, L.MEMORY_CHARS);
    if (rememberText && !memories.some((memory) => memory.text === rememberText)) {
      const used = new Set(memories.map((memory) => memory.id));
      let id = String(idFactory('mem'));
      let tries = 0;
      while (used.has(id) && tries < 100) {
        id = String(idFactory('mem'));
        tries += 1;
      }
      if (used.has(id)) id = `mem_${randomBytes(6).toString('hex')}`;
      memories.push({ id, text: rememberText, at: when });
      const total = () => memories.reduce((sum, memory) => sum + memory.text.length, 0);
      while (memories.length > L.MAX_MEMORIES || total() > L.MAX_MEMORY_TOTAL_CHARS) memories.shift();
      remembered = true;
    }

    const life = { ...existing, journal, memories, updatedAt: when };
    writeLife(agentId, life);
    return { life, entry, remembered };
  }

  function rollUsage(usage, day) {
    const current = usage && typeof usage === 'object' && !Array.isArray(usage) ? usage : {};
    const counts = normalizeUsage(current);
    return current.day === day
      ? { day, runs: counts.runs, tokens: counts.tokens, outbound: counts.outbound }
      : { day, runs: 0, tokens: 0, outbound: 0 };
  }

  function recordRun(agentId, { runId = '', goalId = '', status, tokens = 0, summary = '', at } = {}) {
    const file = assertAgent(agentId);
    if (!RUN_STATUSES.includes(status)) {
      fail('Agent life run status must be completed, failed, capped or cancelled.');
    }
    // A cleared life stays cleared; finishing an older run must not recreate it.
    if (!fs.existsSync(file)) return { life: null, skipped: true };
    const existing = read(agentId).life;
    const when = isoOrEmpty(at) || stampNow();
    const day = dayOf(when);
    const cleanRunId = cleanId(runId);
    const cleanGoalId = cleanId(goalId);
    const summaryText = cleanText(summary, L.SUMMARY_CHARS);

    const usage = rollUsage(existing.usage, day);
    usage.runs = Math.min(1000000, usage.runs + 1);
    usage.tokens = Math.min(1000000000, usage.tokens + Math.max(0, Math.round(Number(tokens) || 0)));

    const goals = existing.goals.map((goal) => ({ ...goal }));
    const goal = cleanGoalId ? goals.find((row) => row.id === cleanGoalId) : null;

    let { failures, nextAt } = existing.backoff;
    const failed = status === 'failed' || status === 'capped';
    let autoPaused = false;
    if (status === 'completed') {
      failures = 0;
      nextAt = '';
    } else if (failed) {
      failures = Math.min(L.MAX_FAILURES, failures + 1);
      if (failures >= L.MAX_FAILURES) {
        nextAt = '';
        autoPaused = true;
      } else {
        nextAt = plusMinutes(when, L.BACKOFF_MINUTES[failures - 1]);
      }
    }

    if (goal) {
      goal.lastRunAt = when;
      goal.lastRunId = cleanRunId;
      let next = plusMinutes(when, goal.cadenceMinutes);
      if (failed && nextAt && Date.parse(nextAt) > Date.parse(next)) next = nextAt;
      goal.nextRunAt = next;
    }

    const added = [];
    const pushLine = (line) => {
      const cleaned = cleanText(line, L.JOURNAL_CHARS);
      if (cleaned) added.push({ at: when, text: cleaned, goalId: cleanGoalId, runId: cleanRunId });
    };
    const label = goal && goal.title ? goal.title : '';
    if (status === 'completed') {
      pushLine(label ? `Finished “${label}”${summaryText ? `: ${summaryText}` : ''}` : `Finished a life goal${summaryText ? `: ${summaryText}` : ''}`);
    } else if (failed) {
      pushLine(label ? `“${label}” ${status}${summaryText ? `: ${summaryText}` : ''}` : `Life run ${status}${summaryText ? `: ${summaryText}` : ''}`);
    } else {
      pushLine(label ? `“${label}” was stopped.` : 'Life run was stopped.');
    }
    if (autoPaused) {
      pushLine('Paused after 3 failed runs. Check the run log, then turn Agent Lives back on.');
    }

    const life = {
      ...existing,
      paused: autoPaused ? true : existing.paused,
      goals,
      journal: [...existing.journal, ...added].slice(-L.MAX_JOURNAL),
      usage,
      backoff: { failures, nextAt },
      lastRunAt: when,
      lastRunId: cleanRunId,
      updatedAt: when,
    };
    writeLife(agentId, life);
    return { life };
  }

  function useOutbound(agentId, { at } = {}) {
    const file = assertAgent(agentId);
    // No life file means nothing is allowed; do not create one.
    if (!fs.existsSync(file)) return { ok: false };
    const existing = read(agentId).life;
    const when = isoOrEmpty(at) || stampNow();
    const day = dayOf(when);
    const usage = rollUsage(existing.usage, day);
    const limit = intIn(existing.budgets.dailyOutbound, L.MIN_DAILY_OUTBOUND, L.MAX_DAILY_OUTBOUND, L.DEFAULT_DAILY_OUTBOUND);
    if (usage.outbound >= limit) return { ok: false };
    usage.outbound += 1;
    const life = { ...existing, usage, updatedAt: when };
    writeLife(agentId, life);
    return { ok: true };
  }

  function setPaused(agentId, paused) {
    assertAgent(agentId);
    if (typeof paused !== 'boolean') fail('Agent life paused must be true or false.');
    const existing = loadForWrite(agentId);
    const when = stampNow();
    const life = { ...existing, paused, updatedAt: when };
    writeLife(agentId, life);
    return { life };
  }

  return { read, save, remove, prune, note, recordRun, useOutbound, setPaused };
}
