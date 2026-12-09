/**
 * Lifetime counters for one agent.
 *
 * The run list is capped at 50, so an agent keeps its own totals instead:
 * runs by status, tool steps, tool calls per tool and per station, files
 * delivered and tokens spent. They live on the agent (`agent.stats`) and are
 * updated once per finished run, in `finishRun()` through
 * `updateAgentSession()`.
 *
 * Two rules make the numbers feed the agent's learning instead of decorating
 * the page:
 * - a finished run pays experience only when it completed, so a failure pays
 *   nothing, and the first use of a station pays a little;
 * - weak ratings or a run of failures raise a retraining suggestion. It is
 *   advice for the owner and never edits the agent by itself.
 *
 * Everything here is pure and bounded: counting a run never throws, the tool
 * and station lists never grow past `STAT_TOOL_LIMIT` names, and no counter can
 * go negative.
 */
export const STAT_TOOL_LIMIT = 40;
export const WORK_XP = 10;
export const NEW_TOOL_XP = 5;
export const NEW_TOOL_XP_MAX = 5;
export const RETRAIN_MIN_RUNS = 2;
export const RETRAIN_FAILURE_RATE = 0.5;
export const RETRAIN_BAD_RATINGS = 3;

const STATUSES = ['completed', 'failed', 'cancelled', 'capped'];
const count = (value) => Math.max(0, Math.round(Number(value) || 0));

function tally(input) {
  const pairs = Object.entries(input && typeof input === 'object' ? input : {})
    .filter(([key, value]) => typeof key === 'string' && key && count(value) > 0)
    .sort((a, b) => count(b[1]) - count(a[1]))
    .slice(0, STAT_TOOL_LIMIT);
  return Object.fromEntries(pairs.map(([key, value]) => [key, count(value)]));
}

/** Whatever an old store holds, read it as the shape the dashboard expects. */
export function normalizeStats(input) {
  const stats = input && typeof input === 'object' ? input : {};
  const out = {
    runs: count(stats.runs),
    completed: count(stats.completed),
    failed: count(stats.failed),
    cancelled: count(stats.cancelled),
    capped: count(stats.capped),
    steps: count(stats.steps),
    toolCalls: count(stats.toolCalls),
    tokens: count(stats.tokens),
    outbox: count(stats.outbox),
    tools: tally(stats.tools),
    skills: tally(stats.skills),
    firstAt: String(stats.firstAt || ''),
    lastAt: String(stats.lastAt || ''),
  };
  for (const status of STATUSES) out[status] = count(out[status]);
  return out;
}

/**
 * One finished run, counted onto the agent. `skillFor` maps a tool name to the
 * station that owns it, so the panel can show which powers the agent leans on.
 */
export function statsAfterRun(previous, run, skillFor = () => '') {
  const stats = normalizeStats(previous);
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  const calls = steps.filter((step) => step && step.type === 'tool' && step.tool);
  const tools = { ...stats.tools };
  const skills = { ...stats.skills };
  for (const call of calls) {
    tools[call.tool] = count(tools[call.tool]) + 1;
    const skill = skillFor(call.tool);
    if (skill) skills[skill] = count(skills[skill]) + 1;
  }
  const next = {
    ...stats,
    runs: stats.runs + 1,
    steps: stats.steps + steps.length,
    toolCalls: stats.toolCalls + calls.length,
    outbox: stats.outbox + (Array.isArray(run?.outbox) ? run.outbox.length : 0),
    tokens: stats.tokens + count(run?.usage?.total_tokens),
    tools: tally(tools),
    skills: tally(skills),
    firstAt: stats.firstAt || String(run?.startedAt || ''),
    lastAt: String(run?.endedAt || run?.startedAt || stats.lastAt),
  };
  if (STATUSES.includes(run?.status)) next[run.status] = stats[run.status] + 1;
  return normalizeStats(next);
}

/**
 * What one run is worth in experience. A completed run pays `WORK_XP`; the
 * first use of a station pays `NEW_TOOL_XP` too. A failed, cancelled or capped
 * run pays nothing, and nothing can take experience away.
 */
export function workXp(before, after) {
  const was = normalizeStats(before);
  const now = normalizeStats(after);
  if (now.completed <= was.completed) return 0;
  const fresh = Object.keys(now.tools).filter((tool) => !(tool in was.tools));
  return WORK_XP + Math.min(fresh.length, NEW_TOOL_XP_MAX) * NEW_TOOL_XP;
}

/**
 * Should the owner retrain this agent? Two signals, both readable from the
 * counters: the owner rated it weak too often, or most of its finished runs
 * failed. The answer only advises; the dashboard offers the edit form.
 */
export function retrainSuggestion(stats, learning) {
  const totals = normalizeStats(stats);
  const ratings = learning && typeof learning === 'object' && learning.ratings && typeof learning.ratings === 'object'
    ? learning.ratings
    : {};
  const weak = count(ratings.down) + count(ratings.puke);
  if (weak >= RETRAIN_BAD_RATINGS) {
    return {
      suggested: true,
      reason: `the owner rated ${weak} run${weak === 1 ? '' : 's'} as weak`,
      at: String(learning?.last?.at || totals.lastAt || ''),
    };
  }
  const judged = totals.completed + totals.failed;
  if (totals.failed >= 2 && judged >= RETRAIN_MIN_RUNS && totals.failed / judged >= RETRAIN_FAILURE_RATE) {
    return {
      suggested: true,
      reason: `${totals.failed} of ${judged} finished runs failed`,
      at: totals.lastAt,
    };
  }
  return { suggested: false, reason: '', at: '' };
}
