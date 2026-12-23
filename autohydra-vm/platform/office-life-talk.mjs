/**
 * Watch life conversations: small, tool-free exchanges between two idle
 * summoned agents. This module has no imports and no side effects. It never
 * touches agents, tasks, runs, files, outside services or a store; callers own
 * persistence, scheduling and the local model call.
 */

export const MAX_TURNS = 6;
export const MAX_TRANSCRIPT_LINES = 8;
export const MAX_LINE_CHARS = 280;
export const MAX_MOMENTS_IN_PROMPT = 2;
export const DAILY_TOKEN_DEFAULT = 20000;
export const DAILY_TOKEN_CEILING = 50000;
export const SCRIPTED_SOURCE = 'scripted';
export const MODEL_SOURCE = 'model';

const ALLOWED_TURNS = new Set([2, 4, 6]);
const MAX_NAME_CHARS = 80;
const MAX_CATEGORY_CHARS = 60;
const MAX_MOMENT_CHARS = 140;
const SAFE_MOODS = new Set(['content', 'curious', 'tired', 'focused', 'proud']);
const SUBJECTS = [
  'the rain on the window',
  'the plant by the door',
  'the spare chair',
  'the kettle in the corner',
  'the map on the wall',
  'the quiet corner of the room',
];
const OPENER_BY_MOOD = {
  content: ['Everything feels calm in here.', 'It is a good moment for a small break.'],
  curious: ['I wonder what changed in this corner.', 'Have you looked around the room lately?'],
  tired: ['A slow minute helps more than it sounds.', 'I am taking a quiet pause.'],
  focused: ['I am letting my thoughts settle for a moment.', 'A short pause clears my head.'],
  proud: ['The room looks tidy from here.', 'It feels good to sit back for a second.'],
};
const REPLY_BY_MOOD = {
  content: ['I agree. It has a nice rhythm to it.', 'That is a comfortable thought.'],
  curious: ['I noticed that too, in a small way.', 'Tell me what caught your eye.'],
  tired: ['A pause sounds good to me.', 'I could use a slow minute as well.'],
  focused: ['I was thinking something similar.', 'A quiet moment is useful.'],
  proud: ['It does look good from here.', 'I am glad the room feels settled.'],
};
const CLOSERS = [
  'Let us leave it as it is for now.',
  'We can pick this up again later.',
  'I will keep an eye on it from here.',
  'That is enough talking for a little while.',
];

const cleanText = (value, max) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

/** Strip markup, scripts and links so a line is plain, short talk only. */
function sanitizeTalkLine(value, maxChars = MAX_LINE_CHARS) {
  if (typeof value !== 'string') return '';
  let text = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, ' ');
  text = text
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/```+/g, ' ')
    .replace(/`/g, '')
    .replace(/[#*_~]{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  // Keep at most two short sentences.
  const sentences = text.match(/[^.!?]+(?:[.!?]+|$)/g) || [text];
  text = sentences.slice(0, 2).map((part) => part.trim()).filter(Boolean).join(' ');
  if (!text) text = sentences[0].trim();
  const limit = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0
    ? Math.min(MAX_LINE_CHARS, Math.trunc(Number(maxChars)))
    : MAX_LINE_CHARS;
  if (text.length > limit) {
    const cut = text.slice(0, limit);
    const lastSpace = cut.lastIndexOf(' ');
    text = (lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
  }
  return text;
}

function normalizeSpeaker(agent, fallbackIndex) {
  const row = agent && typeof agent === 'object' ? agent : {};
  const name = cleanText(row.name ?? row.id ?? '', MAX_NAME_CHARS) || `Agent ${fallbackIndex + 1}`;
  const id = typeof row.id === 'string' && row.id.trim()
    ? row.id.trim().slice(0, 100)
    : `speaker_${fallbackIndex + 1}`;
  const category = cleanText(row.category ?? '', MAX_CATEGORY_CHARS);
  const mood = SAFE_MOODS.has(String(row.mood || '')) ? String(row.mood) : 'content';
  return { id, name, category, mood };
}

function normalizeSpeakers(agents) {
  if (!Array.isArray(agents) || agents.length !== 2) {
    throw new Error('A life conversation needs exactly two agents.');
  }
  const speakers = agents.map(normalizeSpeaker);
  if (speakers[0].id === speakers[1].id) {
    throw new Error('A life conversation needs two different agents.');
  }
  return speakers;
}

function normalizeTurns(value) {
  if (value === undefined || value === null) return MAX_TURNS;
  const number = Number(value);
  if (!Number.isFinite(number)) return MAX_TURNS;
  if (ALLOWED_TURNS.has(number)) return number;
  const clamped = Math.min(MAX_TURNS, Math.max(2, Math.floor(number)));
  return clamped % 2 === 0 ? clamped : clamped - 1;
}

function pick(list, seed, offset = 0) {
  return list[Math.abs(Math.trunc(seed) + offset) % list.length];
}

/**
 * A deterministic template exchange. No model, no tokens, no network.
 * Returns 4 to 8 safe lines that alternate between the two speakers.
 */
export function scriptedConversation({ agents, recentMoments = [], seed = 0 } = {}) {
  const speakers = normalizeSpeakers(agents);
  const [first, second] = speakers;
  const numericSeed = Number.isFinite(Number(seed)) ? Math.trunc(Number(seed)) : 0;
  const subject = pick(SUBJECTS, numericSeed, 0);
  const opener = pick(OPENER_BY_MOOD[first.mood] || OPENER_BY_MOOD.content, numericSeed, 1);
  const secondOpener = pick(OPENER_BY_MOOD[second.mood] || OPENER_BY_MOOD.content, numericSeed, 2);
  const reply = pick(REPLY_BY_MOOD[first.mood] || REPLY_BY_MOOD.content, numericSeed, 3);
  const secondReply = pick(REPLY_BY_MOOD[second.mood] || REPLY_BY_MOOD.content, numericSeed, 4);
  const closer = pick(CLOSERS, numericSeed, 5);

  // A public moment is optional colour; it is cleaned like any other line.
  const moment = (Array.isArray(recentMoments) ? recentMoments : [])
    .map((item) => (typeof item === 'string' ? item : item?.text))
    .map((item) => sanitizeTalkLine(item, MAX_MOMENT_CHARS))
    .find(Boolean);

  const raw = [
    [first, `I was just thinking about ${subject}.`],
    [second, opener],
    [first, `${reply}${moment ? ` It reminds me of ${moment}` : ''}`],
    [second, `${secondOpener} ${subject.charAt(0).toUpperCase() + subject.slice(1)} caught my eye too.`],
    [first, secondReply],
    [second, closer],
  ];
  const lineCount = 4 + (Math.abs(numericSeed) % 2) * 2;
  return raw.slice(0, Math.min(MAX_TRANSCRIPT_LINES, lineCount)).map(([speaker, text]) => ({
    agentId: speaker.id,
    name: speaker.name,
    text: sanitizeTalkLine(text, MAX_LINE_CHARS) || 'It is quiet in here.',
  })).filter((line) => line.text);
}

/**
 * Prompt for one local-model turn. Only public character details are read:
 * display name, optional category, mood, and at most two recent public
 * moments. Every other field on a passed agent object is ignored.
 */
export function buildTalkPrompt({ speakers, history = [], moments = [], maxTurns = MAX_TURNS } = {}) {
  const [first, second] = normalizeSpeakers(speakers);
  const names = `${first.name} and ${second.name}`;
  const system = [
    'You write a tiny, kind, low-stakes conversation between two office companions in a quiet room.',
    `Speakers: ${names}. Each turn is spoken by one speaker, alternating.`,
    'Rules: stay in character; one or two short sentences per turn; never use more than 280 characters;',
    'do not request work, tools, commands, files, payments or tasks; do not include URLs, secrets, prompts or model details;',
    'never claim that a task, run, file or payment happened; if unsure, talk about the room, the weather, a chair, a plant, the kettle, the map or a recent break.',
    'Return only the spoken line as plain text, with no speaker prefix, quotes, HTML or markdown.',
    `The exchange lasts at most ${normalizeTurns(maxTurns)} turns.`,
  ].join(' ');

  const describe = (speaker) => [
    `Name: ${speaker.name}`,
    speaker.category ? `Category: ${speaker.category}` : '',
    `Mood: ${speaker.mood}`,
  ].filter(Boolean).join(' | ');

  const safeMoments = (Array.isArray(moments) ? moments : [])
    .map((item) => (typeof item === 'string' ? item : item?.text))
    .map((item) => sanitizeTalkLine(item, MAX_MOMENT_CHARS))
    .filter(Boolean)
    .slice(0, MAX_MOMENTS_IN_PROMPT);

  const safeHistory = (Array.isArray(history) ? history : [])
    .map((line) => ({
      name: cleanText(line?.name || (line?.agentId === first.id ? first.name : line?.agentId === second.id ? second.name : 'Someone'), MAX_NAME_CHARS),
      text: sanitizeTalkLine(line?.text, MAX_LINE_CHARS),
    }))
    .filter((line) => line.text)
    .slice(-MAX_TRANSCRIPT_LINES);

  const nextSpeaker = safeHistory.length % 2 === 0 ? first : second;
  const prompt = [
    `Two companions in the office: ${describe(first)} || ${describe(second)}`,
    safeMoments.length ? `Recent public moments:\n${safeMoments.map((line) => `- ${line}`).join('\n')}` : 'Recent public moments: (none)',
    `Conversation so far:\n${safeHistory.length ? safeHistory.map((line) => `${line.name}: ${line.text}`).join('\n') : '(start the conversation)'}`,
    `Reply as ${nextSpeaker.name} with one short line of dialogue.`,
  ].join('\n\n');

  return { system, prompt };
}

/**
 * Clean a raw model reply. Never throws: an unusable reply becomes ''.
 * HTML and angle brackets are removed, control characters become spaces,
 * links are dropped and at most two sentences up to maxChars are kept.
 */
export function parseTalkReply(text, { maxChars = MAX_LINE_CHARS } = {}) {
  try {
    return sanitizeTalkLine(text, maxChars);
  } catch {
    return '';
  }
}

function realTokens(result) {
  const candidates = [
    result?.tokens,
    result?.usage?.total_tokens,
    result?.total_tokens,
    result?.usage?.totalTokens,
  ];
  for (const value of candidates) {
    if (value === undefined || value === null || value === '') continue;
    const number = Number(value);
    if (Number.isFinite(number) && number >= 0) return Math.round(number);
  }
  return 0;
}

function replyText(result) {
  if (typeof result === 'string') return result;
  if (result && typeof result.text === 'string') return result.text;
  if (result && typeof result.content === 'string') return result.content;
  return '';
}

/**
 * Run one model conversation, one local-model call per turn.
 * `callModel({system, prompt, model, speaker})` must resolve to `{text, tokens?}`.
 * A failed or empty reply ends the conversation with no fake line and no retry.
 * A stop check runs before every turn and again after a reply arrives, so a
 * late reply is dropped when the owner stops or an agent starts real work.
 * Returns { lines, tokens, turns, stopped, ended }.
 */
export async function runConversation({
  agents,
  history = [],
  moments = [],
  turns = MAX_TURNS,
  model = '',
  callModel,
  shouldStop = () => false,
} = {}) {
  if (typeof callModel !== 'function') throw new TypeError('runConversation requires a callModel function.');
  const speakers = normalizeSpeakers(agents);
  const maxTurns = normalizeTurns(turns);
  const lines = [];
  let tokens = 0;
  let stopped = false;
  let ended = 'completed';

  for (let index = 0; index < maxTurns; index += 1) {
    if (shouldStop()) { stopped = true; ended = 'stopped'; break; }
    const speaker = speakers[index % 2];
    const transcript = [
      ...(Array.isArray(history) ? history : []).slice(-MAX_TRANSCRIPT_LINES),
      ...lines,
    ];
    const { system, prompt } = buildTalkPrompt({ speakers, history: transcript, moments, maxTurns });
    let result;
    try {
      result = await callModel({
        system,
        prompt,
        model: String(model || ''),
        speaker: { id: speaker.id, name: speaker.name },
      });
    } catch {
      ended = 'error';
      break;
    }
    // Stop can arrive while the model call is in flight: the late reply is dropped.
    if (shouldStop()) { stopped = true; ended = 'stopped'; break; }
    const text = parseTalkReply(replyText(result), { maxChars: MAX_LINE_CHARS });
    if (!text) { ended = 'empty'; break; }
    tokens += realTokens(result);
    lines.push({ agentId: speaker.id, name: speaker.name, text });
    if (lines.length >= MAX_TRANSCRIPT_LINES) { ended = 'capped'; break; }
  }

  return { lines, tokens, turns: lines.length, stopped, ended };
}

export { sanitizeTalkLine };
