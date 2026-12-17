/**
 * Two small jobs that sit beside a run: the agent's verdict on its own work, and
 * a short title for a task nobody named. Both use one tool-free model call at
 * most, and both have a deterministic answer for when that call gives nothing.
 */
import { isNativeOllama, nativeRoot, requestJson } from './operator.mjs';

export const VERDICT_RULE = 'End your final reply with one last line that judges your own work against the goal, exactly in this form: "VERDICT: done - <one short sentence why>", with partly or couldn\'t in place of done. Say done only if you checked that the goal was reached, partly if only some of it was, and couldn\'t if it was not.';

const VERDICT_LINE = /^[\s>*_`#-]*verdict[\s*_`]*:[\s*_`[]*(done|partly|partially|partial|couldn['’]?t|could\s*not)\b(?!\s*\|)[\]\s*_`.,:;–—-]*(.*)$/i;

function resultOf(word) {
  if (/^done$/i.test(word)) return 'done';
  return /^part/i.test(word) ? 'partly' : 'couldnt';
}

/** `{ verdict, text }`: the verdict line out of a reply, and the reply without it. */
export function parseVerdict(output) {
  const text = String(output || '').replace(/<think>[\s\S]*?<\/think>/gi, '');
  const lines = text.split('\n');
  // Only the tail counts: a verdict quoted in the middle of a report is not one.
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 4; i -= 1) {
    if (!lines[i].trim()) continue;
    seen += 1;
    const match = VERDICT_LINE.exec(lines[i]);
    if (!match) continue;
    const reason = match[2].replace(/[*_\s]+$/, '').replace(/\s+/g, ' ').slice(0, 240);
    lines.splice(i, 1);
    return { verdict: { result: resultOf(match[1]), reason }, text: lines.join('\n').trim() };
  }
  return { verdict: null, text: String(output || '') };
}

/** One tool-free completion on a tool-loop route. */
export async function completeText({ provider, baseUrl, model, key, system, user, numCtx = 8192, timeoutMs = 90000 }) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  // Some local models think out loud even when told not to, with or without the opening tag.
  const clean = (value) => String(value || '').replace(/^[\s\S]*<\/think>/i, '').trim();
  const usage = (input, output) => ({ prompt_tokens: Number(input) || 0, completion_tokens: Number(output) || 0 });
  if (provider === 'anthropic') {
    const json = await requestJson(`${base}/v1/messages`, {
      provider,
      timeoutMs,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: { model, max_tokens: 300, system, messages: [{ role: 'user', content: user }] },
    });
    const text = (Array.isArray(json?.content) ? json.content : []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    return { text: clean(text), usage: usage(json?.usage?.input_tokens, json?.usage?.output_tokens) };
  }
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  if (provider === 'local' && isNativeOllama(base)) {
    const body = {
      model,
      messages,
      stream: false,
      keep_alive: process.env.PLATFORM_OLLAMA_KEEP_ALIVE || '2m',
      options: { num_ctx: numCtx, temperature: 0, num_predict: 1500 },
    };
    const send = (extra) => requestJson(`${nativeRoot(base)}/api/chat`, { provider, timeoutMs, body: { ...body, ...extra } });
    let json = null;
    try {
      json = await send({ think: false }).catch((e) => {
        if (e.status === 400) return send({});
        throw e;
      });
    } catch (e) {
      if (e.status !== 404 && e.status !== 405) throw e;
    }
    // A reply cut off mid-thought is no answer.
    if (json) return { text: json.done_reason === 'length' ? '' : clean(json.message?.content), usage: usage(json.prompt_eval_count, json.eval_count) };
  }
  const json = await requestJson(`${base}/chat/completions`, {
    provider,
    timeoutMs,
    headers: key ? { authorization: `Bearer ${key}` } : {},
    body: { model, messages, temperature: 0, stream: false },
  });
  return {
    text: clean(json?.choices?.[0]?.message?.content),
    usage: usage(json?.usage?.prompt_tokens, json?.usage?.completion_tokens),
  };
}

function clip(value, max) {
  const text = String(value || '');
  return text.length <= max ? text : `${text.slice(0, Math.floor(max * 0.6))}\n…\n${text.slice(-Math.floor(max * 0.4))}`;
}

/** The follow-up for a reply without a verdict line. Small on purpose: no transcript. */
export function verdictQuestion(run) {
  const tools = (run.steps || []).filter((step) => step.type === 'tool');
  const calls = tools.slice(-20).map((step) => {
    const failed = step.result && step.result.ok === false;
    return `- ${step.tool} ${clip(JSON.stringify(step.args || {}), 160)} -> ${failed ? `failed: ${clip(step.result.error || '', 160)}` : 'ok'}`;
  });
  return {
    system: 'You check whether an agent finished the task it was given. Judge only from what is shown. Reply with exactly one line and nothing else, in the form "VERDICT: done - <one short sentence why>", with partly or couldn\'t in place of done. done: the goal was reached. partly: only some of it was. couldn\'t: it was not reached, or nothing shows that it was.',
    user: [
      `The task:\n${clip(run.goal, 2000)}`,
      tools.length ? `Tool calls it made (${tools.length}):\n${calls.join('\n')}` : 'It made no tool calls.',
      `Its final reply:\n${clip(run.output, 2500)}`,
    ].join('\n\n'),
  };
}

/* ------------------------------- task titles ------------------------------ */

const LEAD = /^(?:(?:please|hey|hi|ok|okay|so|now)[,!]?\s+|(?:can|could|would) you\s+(?:please\s+)?|i (?:want|need|would like|'d like) you to\s+|your (?:task|goal|job) is(?: to)?\s*:?\s*|(?:task|goal|objective)\s*:\s*)/i;
const ROLE = /^(?:you(?:'re| are)|act as|you will act as)\b/i;
const ROLE_JOB = /^(?:you(?:'re| are)|act as|you will act as)\b.*?\b(?:(?:who|that) (?:will |must |should )?|(?=(?:complet|fill|writ|check|research|find|build|review|test|monitor|search|updat|creat|post|collect|analy[sz]|manag|fix)\w*ing\b))(.+)$/i;
const TRAILING = new Set(['a', 'an', 'the', 'as', 'me', 'my', 'to', 'for', 'and', 'or', 'of', 'with', 'on', 'in', 'at', 'from', 'by', 'that', 'this', 'your', 'our', 'into', 'is', 'are', 'it', 'then', 'strictly', 'every', 'all', 'some', 'using']);

/** A 3-6 word title from a goal, with no model involved. */
export function titleFromGoal(goal) {
  const text = String(goal || '')
    .replace(/https?:\/\/(?:www\.)?([^/\s]+)\S*/gi, '$1')
    .replace(/[`*_#>]+/g, ' ');
  const sentences = text.split(/\n+|(?<=[.!?])\s+/).map((s) => s.replace(/^[\s\-\d.)]+/, '').trim()).filter(Boolean);
  const strip = (value) => {
    let out = value;
    for (let prev = ''; prev !== out;) { prev = out; out = out.replace(LEAD, ''); }
    return out;
  };
  let pick = '';
  for (const raw of sentences) {
    const sentence = strip(raw);
    if (!sentence) continue;
    if (ROLE.test(sentence)) {
      const job = ROLE_JOB.exec(sentence);
      if (job) { pick = job[1]; break; }
      continue;
    }
    pick = sentence;
    break;
  }
  pick = pick || strip(sentences[0] || '');
  const clause = pick.split(/[,;:(]\s|\s[-–—]\s/)[0];
  if (clause.split(/\s+/).length >= 3) pick = clause;
  let words = pick.replace(/[.!?,;:]+$/, '').split(/\s+/).filter(Boolean);
  const cut = words.length > 6;
  words = words.slice(0, 6);
  const bare = (word) => word.toLowerCase().replace(/[^a-z']/g, '');
  while (words.length > (cut ? 2 : 3) && TRAILING.has(bare(words[words.length - 1]))) words.pop();
  const title = words.join(' ').replace(/[.!?,;:]+$/, '').slice(0, 60);
  return title ? title[0].toUpperCase() + title.slice(1) : 'Untitled task';
}

/** The name to show for a task or run. Older builds stored the goal's first 60 characters. */
export function shownTaskName(name, goal) {
  const head = String(goal || '').trim().slice(0, 60);
  const stored = String(name || '');
  return head && (stored === head || stored === head.trim()) ? titleFromGoal(goal) : stored;
}

export function titleQuestion(goal) {
  return {
    system: 'Name the task below in 3 to 6 words, like a to-do item: what gets done, not who does it. Reply with the title only: no quotes, no period.',
    user: clip(goal, 2000),
  };
}

/** A usable title out of a model's reply, or '' when it did not give one. */
export function titleFromReply(text) {
  const line = (String(text || '').split('\n').find((l) => l.trim()) || '')
    .replace(/^[\s>#*_`"'“”-]*(?:title\s*:\s*)?/i, '')
    .replace(/[\s*_`"'“”.!]+$/, '')
    .replace(/\s+/g, ' ');
  const words = line ? line.split(' ').length : 0;
  return words >= 2 && words <= 9 && line.length <= 70 ? line : '';
}
