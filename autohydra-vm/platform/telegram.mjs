/**
 * Telegram channel — bring your own bot.
 *
 * AutoHydra polls the Bot API from this computer (getUpdates long-poll); there
 * is no inbound port, no webhook and no shared bot. The token lives in
 * secrets.json (or TELEGRAM_BOT_TOKEN) and is scrubbed from every error.
 *
 * Pairing is an allowlist: a one-time code from Office → phone (QR deep link or
 * /pair <code>) adds a chat, and the old first /start claim still works when no
 * code is active and nothing is paired. After that only listed chats are heard.
 * Commands start a task, settle an approval and answer a brief, and the platform
 * pushes those two prompts to the paired chat, so a run can be driven from a
 * phone. Plain text goes to the selected phone agent as a one-shot task.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const MAX_CHATS = 10;
const MESSAGE_LIMIT = 4000;
const PAIR_TTL_MS = 10 * 60 * 1000;
const PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PAIR_LENGTH = 8;

const HELP = [
  'AutoHydra on Telegram',
  'Send any message — start a task for the phone agent',
  '/agents — list agents',
  '/agent <number|name> — choose the phone agent',
  '/tasks — list tasks',
  '/run <number> — start a task',
  '/status — the active run, the phone agent, its approval or brief',
  '/runs — the last five runs',
  '/approve [all] — approve the waiting action',
  '/deny — refuse it',
  '/answer <text> — answer the waiting question',
  '/cancel — cancel the active run',
].join('\n');

function normalizeChats(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const id = String(item ?? '').trim();
    if (!/^-?\d{3,20}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_CHATS) break;
  }
  return out;
}

function makePairCode() {
  let code = '';
  // Rejection sampling keeps every character equally likely.
  while (code.length < PAIR_LENGTH) {
    for (const byte of randomBytes(PAIR_LENGTH * 2)) {
      const limit = Math.floor(256 / PAIR_ALPHABET.length) * PAIR_ALPHABET.length;
      if (byte >= limit) continue;
      code += PAIR_ALPHABET[byte % PAIR_ALPHABET.length];
      if (code.length === PAIR_LENGTH) break;
    }
  }
  return code;
}

function sameCode(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function createTelegramManager({ store, log = () => {}, actions = {}, apiBase = '' } = {}) {
  const root = (apiBase || process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, '');
  const pollSeconds = Math.max(0, Number(process.env.TELEGRAM_POLL_TIMEOUT_SECONDS ?? 25) || 0);
  const state = { running: false, offset: 0, error: '', bot: null };
  let pairing = null; // { code, expiresAt } — in memory only, one active code

  function agentList() {
    return typeof actions.agents === 'function' ? (actions.agents() || []) : [];
  }

  function settings() {
    if (!store.data.settings) store.data.settings = {};
    const current = store.data.settings.telegram || {};
    const known = typeof actions.agents === 'function';
    let agentId = String(current.agentId || '');
    if (known && agentId && !agentList().some((agent) => agent.id === agentId)) agentId = '';
    store.data.settings.telegram = {
      enabled: Boolean(current.enabled),
      chatIds: normalizeChats(current.chatIds),
      agentId,
    };
    return store.data.settings.telegram;
  }

  function token() {
    const fromEnv = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
    if (fromEnv) return { value: fromEnv, source: 'env' };
    const saved = (store.secrets.telegramToken || '').trim();
    if (saved) return { value: saved, source: 'saved' };
    return { value: '', source: null };
  }

  function scrub(text, secret = token().value) {
    return secret ? String(text ?? '').split(secret).join('[token]') : String(text ?? '');
  }

  async function call(method, body = {}, explicitToken = '') {
    const secret = explicitToken || token().value;
    if (!secret) throw Object.assign(new Error('No Telegram bot token saved.'), { status: 400 });
    let res;
    try {
      res = await fetch(`${root}/bot${secret}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
        signal: AbortSignal.timeout(pollSeconds * 1000 + 25000),
      });
    } catch (error) {
      throw new Error(scrub(`Telegram did not answer: ${(error && error.message) || error}`, secret));
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) {
      const detail = json.description || `HTTP ${res.status}`;
      throw new Error(scrub(`Telegram rejected ${method}: ${detail}`, secret));
    }
    return json.result;
  }

  function activePairing() {
    if (!pairing) return null;
    if (Date.now() >= pairing.expiresAt) {
      pairing = null;
      return null;
    }
    return pairing;
  }

  function pairUrl(code) {
    const username = state.bot?.username;
    if (!username || !code) return '';
    return `https://t.me/${username}?start=${encodeURIComponent(`pair_${code}`)}`;
  }

  function pairingPayload() {
    const active = activePairing();
    if (!active) return { active: false, code: '', expiresAt: null, url: '' };
    return {
      active: true,
      code: active.code,
      expiresAt: new Date(active.expiresAt).toISOString(),
      url: pairUrl(active.code),
    };
  }

  function status() {
    const current = token();
    const config = settings();
    return {
      configured: Boolean(current.value),
      tokenSource: current.source,
      enabled: config.enabled,
      running: state.running,
      chatIds: config.chatIds,
      agentId: config.agentId,
      pairing: pairingPayload(),
      bot: state.bot,
      error: state.error,
    };
  }

  async function send(chatId, text) {
    const body = String(text ?? '').trim();
    if (!body) return false;
    await call('sendMessage', {
      chat_id: chatId,
      text: body.length > MESSAGE_LIMIT ? `${body.slice(0, MESSAGE_LIMIT)}…` : body,
      disable_web_page_preview: true,
    });
    return true;
  }

  /** Push a prompt to every paired chat. Never throws: a run must not stall on Telegram. */
  async function notify(text) {
    const config = settings();
    if (!config.enabled || !token().value) return 0;
    let sent = 0;
    for (const chatId of config.chatIds) {
      try {
        await send(chatId, text);
        sent++;
      } catch (error) {
        state.error = error.message;
        log(`telegram: ${error.message}`);
      }
    }
    return sent;
  }

  function activeRun() {
    const run = actions.active?.() || null;
    return run && ['running', 'waiting_approval', 'awaiting_input', 'queued'].includes(run.status) ? run : null;
  }

  function agentName(id) {
    return agentList().find((agent) => agent.id === id)?.name || '';
  }

  function statusText() {
    const config = settings();
    const selected = config.agentId ? agentName(config.agentId) : '';
    const phoneAgent = selected
      ? `Phone agent: ${selected}.`
      : 'No phone agent is selected — send /agents then /agent <number>.';
    const run = activeRun();
    if (!run) return `No run is active. ${phoneAgent} /tasks lists what can run.`;
    const lines = [`${run.taskName} · ${run.status} · ${(run.steps || []).length} steps`];
    if (run.pendingApproval) {
      const what = run.pendingApproval.command || run.pendingApproval.path || run.pendingApproval.tool || run.pendingApproval.kind;
      lines.push(`Approval: ${run.pendingApproval.kind} — ${what}`, 'Reply /approve, /approve all or /deny.');
    }
    if (run.pendingQuestion) {
      lines.push(`Question: ${run.pendingQuestion.question}`, 'Reply with the answer, or /answer <text>.');
    }
    lines.push(phoneAgent);
    return lines.join('\n');
  }

  function tasksText() {
    const tasks = actions.tasks?.() || [];
    if (!tasks.length) return 'No tasks yet. Create one in the AutoHydra dashboard.';
    const lines = tasks.slice(0, 20).map((task, index) => `${index + 1}. ${task.name}${task.enabled ? ' · auto' : ''}`);
    return `Tasks:\n${lines.join('\n')}\n\n/run <number> starts one.`;
  }

  function runsText() {
    const runs = actions.runs?.() || [];
    if (!runs.length) return 'No runs yet.';
    return ['Last runs:', ...runs.map((run) => `· ${run.taskName} — ${run.status}${run.endedAt ? '' : ' (active)'}`)].join('\n');
  }

  function agentsText(selectedId = '') {
    const agents = agentList();
    if (!agents.length) return 'No agents yet. Create one in the AutoHydra dashboard.';
    const lines = agents.map((agent, index) => `${index + 1}. ${agent.name}${agent.id === selectedId ? ' · phone agent' : ''}`);
    return `Agents:\n${lines.join('\n')}\n\n/agent <number or name> picks the agent for new tasks.`;
  }

  async function pairChat(chatId, codeInput, config) {
    const candidate = String(codeInput || '').trim().toUpperCase();
    const active = activePairing();
    if (!candidate || !active || !sameCode(candidate, active.code)) {
      await send(chatId, 'That pairing code is invalid or expired. Make a new code in AutoHydra (Office → phone).');
      return;
    }
    if (!config.chatIds.includes(chatId)) {
      if (config.chatIds.length >= MAX_CHATS) {
        await send(chatId, `This bot already has ${MAX_CHATS} paired chats. Unpair one in AutoHydra (Office → phone) first.`);
        return;
      }
      config.chatIds.push(chatId);
    }
    pairing = null;
    store.save();
    await send(chatId, `Paired with this chat (${chatId}).\n\n${HELP}`);
  }

  async function handleUpdate(update) {
    const message = update && (update.message || update.edited_message);
    if (!message || !message.chat) return;
    const chatId = String(message.chat.id);
    const text = String(message.text || '').trim();
    const config = settings();

    // Pairing links and /pair work for both new and already-paired chats.
    const startMatch = /^\/start(?:@\S+)?(?:\s+(\S+))?\s*$/i.exec(text);
    const pairMatch = /^\/pair(?:@\S+)?(?:\s+(\S+))?\s*$/i.exec(text);
    const startPayload = startMatch && startMatch[1] ? startMatch[1] : '';
    const deepLinkPair = startPayload && /^pair[_-]/i.test(startPayload);
    if (pairMatch || deepLinkPair) {
      const codeInput = pairMatch
        ? (pairMatch[1] || '')
        : startPayload.replace(/^pair[_-]/i, '');
      if (!codeInput) {
        await send(chatId, 'Send /pair <code>, or scan the QR code from AutoHydra (Office → phone).');
        return;
      }
      await pairChat(chatId, codeInput, config);
      return;
    }

    if (!config.chatIds.includes(chatId)) {
      if (/^\/start\b/i.test(text) && !config.chatIds.length && !activePairing()) {
        config.chatIds = [chatId];
        store.save();
        await send(chatId, `Paired with this chat (${chatId}).\n\n${HELP}`);
        return;
      }
      if (/^\/start\b/i.test(text)) {
        await send(chatId, activePairing()
          ? 'Pairing needs the code from AutoHydra. Open Office → phone, scan the QR code or open the link.'
          : config.chatIds.length
            ? 'This bot is already paired with another chat. Use a pairing code from AutoHydra (Office → phone) to add this chat.'
            : 'Pairing needs a code from AutoHydra. Open Office → phone and scan the QR code or open its link.');
      }
      return;
    }

    const [rawCommand = '', ...rest] = text.split(/\s+/);
    const command = rawCommand.toLowerCase().replace(/@.*$/, '');

    if (!text || command === '/start' || command === '/help') return void (await send(chatId, HELP));
    if (command === '/status') return void (await send(chatId, statusText()));
    if (command === '/tasks') return void (await send(chatId, tasksText()));
    if (command === '/runs') return void (await send(chatId, runsText()));
    if (command === '/agents') return void (await send(chatId, agentsText(config.agentId)));

    if (command === '/agent') {
      const wanted = rest.join(' ').trim();
      if (!wanted) return void (await send(chatId, agentsText(config.agentId)));
      const agents = agentList();
      const matches = /^\d+$/.test(wanted)
        ? [agents[Number(wanted) - 1]].filter(Boolean)
        : agents.filter((agent) => agent.name.toLowerCase() === wanted.toLowerCase());
      if (!matches.length) {
        return void (await send(chatId, `No agent matches "${wanted}".\n\n${agentsText(config.agentId)}`));
      }
      if (matches.length > 1) {
        return void (await send(chatId, `More than one agent is called "${wanted}". Use /agents and /agent <number>.`));
      }
      const picked = matches[0];
      config.agentId = picked.id;
      store.save();
      return void (await send(chatId, `Phone tasks now go to "${picked.name}". Send a message to start a task.`));
    }

    if (command === '/run') {
      const wanted = rest.join(' ').trim();
      if (!wanted) return void (await send(chatId, 'Which task? Send /tasks, then /run <number>.'));
      const tasks = actions.tasks?.() || [];
      const task = /^\d+$/.test(wanted)
        ? tasks[Number(wanted) - 1]
        : tasks.find((entry) => entry.id === wanted || entry.name.toLowerCase() === wanted.toLowerCase());
      if (!task) return void (await send(chatId, 'No task matches that. Send /tasks for the list.'));
      try {
        const run = actions.start?.(task.id);
        return void (await send(chatId, `Started "${task.name}" (${run.id})${run.status === 'queued' ? ' — queued' : ''}. /status for progress.`));
      } catch (error) {
        return void (await send(chatId, `Could not start it: ${error.message}`));
      }
    }

    if (command === '/approve' || command === '/deny') {
      const approve = command === '/approve';
      const all = approve && rest[0]?.toLowerCase() === 'all';
      const result = actions.approve?.(approve, all) || { ok: false, error: 'Nothing is waiting for approval.' };
      return void (await send(chatId, result.ok
        ? (approve ? `Approved${all ? ' for the rest of this run' : ''} — "${result.taskName}" continues.` : `Denied — "${result.taskName}" carries on without it.`)
        : result.error));
    }

    if (command === '/cancel') {
      const result = actions.cancel?.() || { ok: false, error: 'No run is active.' };
      return void (await send(chatId, result.ok ? `Cancelling "${result.taskName}".` : result.error));
    }

    if (command === '/answer') {
      const answer = rest.join(' ').trim();
      if (!answer) return void (await send(chatId, 'Send /answer <text> with your answer.'));
      const result = actions.answer?.(answer) || { ok: false, error: 'No run is waiting for an answer.' };
      return void (await send(chatId, result.ok ? `Answer sent to "${result.taskName}".` : result.error));
    }

    if (text.startsWith('/')) {
      return void (await send(chatId, `Unknown command.\n\n${HELP}`));
    }

    // Plain text first answers a waiting question. Otherwise it starts a
    // one-shot task for the phone agent; nothing is kept as a scheduled task.
    const heard = actions.answer?.(text);
    if (heard && heard.ok) return void (await send(chatId, `Answer sent to "${heard.taskName}".`));
    if (heard && heard.none === false) return void (await send(chatId, heard.error || 'The answer could not be sent.'));

    const selected = agentList().find((agent) => agent.id === config.agentId);
    if (!selected) {
      return void (await send(chatId, `No phone agent is selected. Send /agents, then /agent <number> to pick one.`));
    }
    try {
      const started = actions.message?.(text, selected.id);
      if (!started) return void (await send(chatId, 'This server cannot start tasks from the phone.'));
      return void (await send(
        chatId,
        `Started a task for "${selected.name}": ${started.taskName} (${started.run.id})${started.run.status === 'queued' ? ' — queued' : ''}. /status for progress.`,
      ));
    } catch (error) {
      return void (await send(chatId, `Could not start it: ${error.message}`));
    }
  }

  async function loop() {
    while (state.running) {
      let updates = [];
      try {
        updates = await call('getUpdates', {
          offset: state.offset || undefined,
          timeout: pollSeconds,
          allowed_updates: ['message'],
        }) || [];
        state.error = '';
      } catch (error) {
        state.error = error.message;
        log(`telegram: ${error.message}`);
        await sleep(5000);
        continue;
      }
      for (const update of updates) {
        if (!state.running) break;
        const id = Number(update.update_id);
        if (Number.isFinite(id)) state.offset = Math.max(state.offset, id + 1);
        try {
          await handleUpdate(update);
        } catch (error) {
          state.error = error.message;
          log(`telegram: ${error.message}`);
        }
      }
      // A long poll already waits; a short one (tests) must not spin.
      if (!updates.length && !pollSeconds) await sleep(250);
    }
  }

  function start() {
    if (state.running) return status();
    if (!token().value) {
      state.error = 'No Telegram bot token saved.';
      return status();
    }
    state.running = true;
    state.error = '';
    void (async () => {
      try {
        const me = await call('getMe');
        if (me && me.username) state.bot = { username: me.username, name: me.first_name || '' };
      } catch (error) {
        state.error = error.message;
        log(`telegram: ${error.message}`);
      }
    })();
    void loop();
    log('telegram: listening');
    return status();
  }

  function stop() {
    if (!state.running) return status();
    state.running = false;
    log('telegram: stopped');
    return status();
  }

  function configure({ enabled, chatIds, agentId }) {
    const config = settings();
    if (enabled !== undefined) config.enabled = Boolean(enabled);
    if (chatIds !== undefined) config.chatIds = normalizeChats(chatIds);
    if (agentId !== undefined) {
      const next = String(agentId ?? '').trim();
      if (next && !agentList().some((agent) => agent.id === next)) {
        throw Object.assign(new Error('That agent does not exist.'), { status: 400 });
      }
      config.agentId = next;
    }
    store.save();
    if (config.enabled) start();
    else stop();
    return status();
  }

  /** Make a one-time pairing code (10 minutes). Enables polling when a token is saved. */
  async function pair() {
    if (!token().value) throw Object.assign(new Error('Save a Telegram bot token first.'), { status: 400 });
    const config = settings();
    if (!state.bot?.username) {
      try {
        const me = await call('getMe');
        if (me && me.username) state.bot = { username: me.username, name: me.first_name || '' };
      } catch (error) {
        // Do not leave a bad token enabled and polling after a failed pair.
        throw Object.assign(new Error(error.message), { status: error.status || 502 });
      }
    }
    if (!config.enabled) {
      config.enabled = true;
      store.save();
    }
    start();
    pairing = { code: makePairCode(), expiresAt: Date.now() + PAIR_TTL_MS };
    return { code: pairing.code, expiresAt: new Date(pairing.expiresAt).toISOString(), url: pairUrl(pairing.code) };
  }

  function unpair(chatId) {
    const id = String(chatId ?? '').trim();
    if (!/^-?\d{3,20}$/.test(id)) throw Object.assign(new Error('That chat id is not valid.'), { status: 400 });
    const config = settings();
    if (!config.chatIds.includes(id)) throw Object.assign(new Error('That chat is not paired.'), { status: 404 });
    config.chatIds = config.chatIds.filter((item) => item !== id);
    store.save();
    return status();
  }

  async function saveToken(value) {
    const next = String(value ?? '').trim();
    if (!next) {
      delete store.secrets.telegramToken;
      store.saveSecrets();
      pairing = null;
      stop();
      return status();
    }
    const me = await call('getMe', {}, next);
    store.secrets.telegramToken = next;
    store.saveSecrets();
    pairing = null;
    state.bot = me && me.username ? { username: me.username, name: me.first_name || '' } : null;
    state.error = '';
    return status();
  }

  async function sendTest() {
    const config = settings();
    if (!token().value) throw Object.assign(new Error('Save a bot token first.'), { status: 400 });
    if (!config.chatIds.length) throw Object.assign(new Error('No chat is paired yet. Pair your phone from Office → phone.'), { status: 400 });
    let sent = 0;
    for (const chatId of config.chatIds) {
      await send(chatId, 'AutoHydra is connected. Text a task, or use /tasks, /run <number>, /status.');
      sent++;
    }
    return { ok: true, sent };
  }

  function autoStart() {
    if (process.env.PLATFORM_DISABLE_TELEGRAM === '1') return status();
    const config = settings();
    if (!config.enabled || !token().value) return status();
    return start();
  }

  return { status, start, stop, configure, pair, unpair, saveToken, sendTest, notify, autoStart, handleUpdate };
}
