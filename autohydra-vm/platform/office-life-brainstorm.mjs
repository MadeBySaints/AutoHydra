const LOCAL_PROVIDERS = new Set(['local', 'llamacpp']);
const MAX_PARTICIPANTS = 8;
const MAX_LOG_LINES = 3;
const MAX_LOG_CHARS = 500;
const MAX_TURN_CHARS = 500;
const MAX_TITLE_CHARS = 120;
const MAX_SUMMARY_CHARS = 1200;

const clean = (value, max) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

function outputText(result) {
  if (typeof result === 'string') return result;
  if (result && typeof result.text === 'string') return result.text;
  throw new Error('Local model returned no text.');
}

function dialogueLines(result) {
  const text = clean(outputText(result), MAX_TURN_CHARS);
  if (!text) throw new Error('Local model returned an empty turn.');
  return text;
}

function parseProposal(result) {
  const text = outputText(result).trim();
  let proposal;
  try { proposal = JSON.parse(text); }
  catch { throw new Error('Final brainstorm turn must be a JSON proposal.'); }
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)
    || Object.keys(proposal).some((key) => !['title', 'summary'].includes(key))) {
    throw new Error('Final brainstorm turn must contain only title and summary.');
  }
  if (typeof proposal.title !== 'string' || typeof proposal.summary !== 'string'
    || proposal.title.length > MAX_TITLE_CHARS || proposal.summary.length > MAX_SUMMARY_CHARS) {
    throw new Error('Final brainstorm proposal has invalid or oversized text.');
  }
  const title = clean(proposal.title, MAX_TITLE_CHARS);
  const summary = clean(proposal.summary, MAX_SUMMARY_CHARS);
  if (!title || !summary) throw new Error('Final brainstorm proposal needs a title and summary.');
  return { title, summary };
}

function validateParticipants(agents) {
  if (!Array.isArray(agents) || agents.length < 2) throw new Error('A brainstorm needs at least two eligible agents.');
  if (agents.length > MAX_PARTICIPANTS) throw new Error(`A brainstorm can include up to ${MAX_PARTICIPANTS} agents.`);
  const ids = new Set();
  return agents.map((agent) => {
    if (!agent || typeof agent !== 'object' || typeof agent.id !== 'string' || !agent.id.trim()) {
      throw new Error('A brainstorm participant has an invalid id.');
    }
    if (ids.has(agent.id)) throw new Error('A brainstorm cannot repeat a participant.');
    ids.add(agent.id);
    if (!LOCAL_PROVIDERS.has(agent.provider) || typeof agent.model !== 'string' || !agent.model.trim()) {
      throw new Error(`${agent.name || agent.id} needs a configured local model.`);
    }
    return { id: agent.id, name: clean(agent.name || agent.id, 80), provider: agent.provider, model: agent.model.trim() };
  });
}

function summariesFor(agentId, summaries) {
  const rows = summaries?.[agentId];
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, MAX_LOG_LINES).map((row) => clean(row, MAX_LOG_CHARS)).filter(Boolean);
}

/**
 * Creates an in-memory, tool-free idea round. The caller owns agent scoping,
 * log selection, local model invocation, and persistence; this module keeps
 * only an ephemeral transcript and forwards a validated proposal to addIdea.
 */
export function createOfficeLifeBrainstorm({ generate, addIdea, getConcurrencyLimit = () => 1 }) {
  if (typeof generate !== 'function' || typeof addIdea !== 'function') {
    throw new TypeError('Brainstorm requires injected generate and addIdea functions.');
  }
  if (typeof getConcurrencyLimit !== 'function') throw new TypeError('Brainstorm concurrency limit must be a function.');
  let activeRounds = 0;

  async function run({ officeId, life, project, agents, logSummaries }) {
    if (!officeId || typeof officeId !== 'string') throw new Error('A brainstorm needs an office id.');
    if (life?.settings?.ideasEnabled !== true) return { status: 'skipped', reason: 'disabled' };
    const participants = validateParticipants(agents);
    const projectName = clean(project, 120);
    if (!projectName) throw new Error('A brainstorm needs a project name.');
    const configuredLimit = Number(getConcurrencyLimit());
    const limit = Number.isInteger(configuredLimit) && configuredLimit >= 0 ? configuredLimit : 1;
    if (limit > 0 && activeRounds >= limit) {
      throw Object.assign(new Error(`The global run limit (${limit}) is already in use by brainstorms.`), { code: 'BRAINSTORM_BUSY' });
    }
    activeRounds += 1;
    try {
      const transcript = [];
      const dialogueTurns = Math.min(8, participants.length * 2);
      for (let index = 0; index < dialogueTurns; index += 1) {
        const speaker = participants[index % participants.length];
        const ownLogs = summariesFor(speaker.id, logSummaries);
        const prompt = [
          'You are one participant in a private, read-only office brainstorm.',
          'Discuss one useful, concrete idea for the named project. Use only the approved summary lines below and the conversation so far.',
          'Do not request actions, run tools, change tasks, or claim that work has been done. Keep this turn to two short sentences.',
          `Project: ${projectName}`,
          `Your name: ${speaker.name}`,
          `Your approved recent work summaries: ${ownLogs.length ? ownLogs.map((line) => `- ${line}`).join('\n') : '(none)'}`,
          `Conversation so far:\n${transcript.length ? transcript.map((row) => `${row.name}: ${row.text}`).join('\n') : '(start the discussion)'}`,
          `Reply as ${speaker.name}.`,
        ].join('\n\n');
        const result = await generate({
          provider: speaker.provider,
          model: speaker.model,
          speaker: { id: speaker.id, name: speaker.name },
          prompt,
          format: 'text',
          tools: false,
        });
        transcript.push({ id: speaker.id, name: speaker.name, text: dialogueLines(result) });
      }

      const proposalSpeaker = participants[0];
      const finalPrompt = [
        'Turn the brainstorm into one small proposal for owner review.',
        'Return only a JSON object with exactly two string fields: title and summary. No markdown or extra keys.',
        `Project: ${projectName}`,
        `Participants: ${participants.map((row) => row.name).join(', ')}`,
        `Conversation:\n${transcript.map((row) => `${row.name}: ${row.text}`).join('\n')}`,
      ].join('\n\n');
      const finalResult = await generate({
        provider: proposalSpeaker.provider,
        model: proposalSpeaker.model,
        speaker: { id: proposalSpeaker.id, name: proposalSpeaker.name },
        prompt: finalPrompt,
        format: 'json',
        tools: false,
      });
      const proposal = parseProposal(finalResult);
      const stored = await addIdea(officeId, {
        project: projectName,
        ...proposal,
        participantIds: participants.map((row) => row.id),
      });
      return { status: 'created', idea: stored?.idea || stored };
    } finally {
      activeRounds -= 1;
    }
  }

  return { run };
}
