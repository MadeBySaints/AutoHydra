const MIN_INTERVAL_MS = 15 * 60 * 1000;
const MAX_LOGS_PER_AGENT = 3;
const SUMMARY_CHARS = 240;
const LOCAL_PROVIDERS = new Set(['local', 'llamacpp']);
const PATH_LIKE = /(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s,;]+/g;

function safeLogSummaries(entries, agentId, redact) {
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry && entry.agentId === agentId)
    .slice(0, MAX_LOGS_PER_AGENT)
    .map((entry) => {
      const status = ['completed', 'failed', 'cancelled', 'capped'].includes(entry.status) ? entry.status : 'finished';
      const taskLabel = String(redact(String(entry.taskName || '')) || '')
        .replace(PATH_LIKE, '[path]')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      return (taskLabel ? `${status} task: ${taskLabel}` : `recent task ${status}`).slice(0, SUMMARY_CHARS);
    });
}

function placed(position) {
  return position && Number.isInteger(position.u) && Number.isInteger(position.v)
    && position.u >= 0 && position.u <= 95 && position.v >= 0 && position.v <= 95;
}

function selectProjectGroup(officeId, state, isAgentBusy) {
  const life = state?.life;
  if (life?.settings?.ideasEnabled !== true) return null;
  const summoned = new Set(Array.isArray(life.summoned) ? life.summoned : []);
  const groups = new Map();
  for (const agent of Array.isArray(state.agents) ? state.agents : []) {
    if (agent.officeId !== officeId || !summoned.has(agent.id) || !placed(life.positions?.[agent.id])) continue;
    if (!agent.workspaceId || !String(agent.workspaceName || '').trim()) continue;
    if (!LOCAL_PROVIDERS.has(agent.provider) || typeof agent.model !== 'string' || !agent.model.trim()) continue;
    if (isAgentBusy(agent.id)) continue;
    const group = groups.get(agent.workspaceId) || { project: agent.workspaceName, agents: [] };
    group.agents.push({ id: agent.id, name: agent.name, provider: agent.provider, model: agent.model, workspaceId: agent.workspaceId });
    groups.set(agent.workspaceId, group);
  }
  return [...groups.entries()]
    .filter(([, group]) => group.agents.length >= 2)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, group]) => ({ project: String(group.project).slice(0, 120), agents: group.agents.slice(0, 8) }))[0] || null;
}

/**
 * In-memory timer/cooldown for office-local idea rounds. The caller supplies
 * already scoped office data and reserves shared run capacity before a model
 * call. No prompts, logs, or transcripts are stored here.
 */
export function createOfficeLifeScheduler({
  listOfficeIds,
  getOfficeState,
  readAgentLogs,
  brainstorm,
  isStopped,
  reserveCapacity,
  isAgentBusy = () => false,
  redact = (value) => value,
  now = () => Date.now(),
  intervalMs = MIN_INTERVAL_MS,
  failureCooldownMs = MIN_INTERVAL_MS,
  onError = () => {},
}) {
  for (const [name, value] of Object.entries({ listOfficeIds, getOfficeState, readAgentLogs, isStopped, reserveCapacity })) {
    if (typeof value !== 'function') throw new TypeError(`Office Life scheduler requires ${name}.`);
  }
  if (!brainstorm || typeof brainstorm.run !== 'function') throw new TypeError('Office Life scheduler requires a brainstorm engine.');

  const nextAllowedAt = new Map();
  const activeOffices = new Set();
  let selecting = false;
  const interval = Math.max(MIN_INTERVAL_MS, Number(intervalMs) || MIN_INTERVAL_MS);
  const failureCooldown = Math.max(interval, Number(failureCooldownMs) || MIN_INTERVAL_MS);

  async function runOffice(officeId, group, release) {
    try {
      if (isStopped()) return { officeId, status: 'skipped', reason: 'stopped' };
      let state = getOfficeState(officeId);
      if (state?.life?.settings?.ideasEnabled !== true) return { officeId, status: 'skipped', reason: 'disabled' };
      const latestGroup = selectProjectGroup(officeId, state, isAgentBusy);
      if (!latestGroup || latestGroup.project !== group.project
        || latestGroup.agents.map((agent) => agent.id).join('|') !== group.agents.map((agent) => agent.id).join('|')) {
        return { officeId, status: 'skipped', reason: 'participants-changed' };
      }
      const logSummaries = {};
      for (const agent of latestGroup.agents) {
        if (isStopped()) return { officeId, status: 'skipped', reason: 'stopped' };
        const entries = readAgentLogs(agent.workspaceId, agent.id, agent.name);
        logSummaries[agent.id] = safeLogSummaries(entries, agent.id, redact);
      }
      // Re-read both stop and opt-in immediately before the model round. The
      // injected addIdea callback performs the same check again before writing.
      if (isStopped()) return { officeId, status: 'skipped', reason: 'stopped' };
      state = getOfficeState(officeId);
      if (state?.life?.settings?.ideasEnabled !== true) return { officeId, status: 'skipped', reason: 'disabled' };
      const finalGroup = selectProjectGroup(officeId, state, isAgentBusy);
      if (!finalGroup || finalGroup.project !== group.project
        || finalGroup.agents.map((agent) => agent.id).join('|') !== group.agents.map((agent) => agent.id).join('|')) {
        return { officeId, status: 'skipped', reason: 'participants-changed' };
      }
      const result = await brainstorm.run({ officeId, life: state.life, project: finalGroup.project, agents: finalGroup.agents, logSummaries });
      if (result?.status === 'created') nextAllowedAt.set(officeId, now() + interval);
      return { officeId, ...(result || { status: 'skipped', reason: 'no-result' }) };
    } catch (error) {
      nextAllowedAt.set(officeId, now() + failureCooldown);
      try { onError(officeId, error); } catch { /* logging must not block release */ }
      return { officeId, status: 'failed', error: error?.message || String(error) };
    } finally {
      activeOffices.delete(officeId);
      try { release(); } catch { /* release callbacks are best effort */ }
    }
  }

  async function tick() {
    if (selecting) return [];
    selecting = true;
    const running = [];
    try {
      if (isStopped()) return [];
      for (const officeId of listOfficeIds()) {
        if (isStopped()) break;
        if (activeOffices.has(officeId) || Number(nextAllowedAt.get(officeId) || 0) > now()) continue;
        let state;
        let group;
        try {
          state = getOfficeState(officeId);
          group = selectProjectGroup(officeId, state, isAgentBusy);
        } catch (error) {
          nextAllowedAt.set(officeId, now() + failureCooldown);
          try { onError(officeId, error); } catch { /* keep trying other offices */ }
          continue;
        }
        if (!group) continue;
        const release = reserveCapacity(officeId);
        if (typeof release !== 'function') continue;
        activeOffices.add(officeId);
        running.push(runOffice(officeId, group, release));
      }
    } finally {
      selecting = false;
    }
    return Promise.all(running);
  }

  return { tick };
}
