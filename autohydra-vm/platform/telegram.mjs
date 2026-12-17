/**
 * Telegram channel — bring your own bot.
 *
 * AutoHydra polls the Bot API from this computer (getUpdates long-poll); there
 * is no inbound port, no webhook and no shared bot. The token lives in
 * secrets.json (or TELEGRAM_BOT_TOKEN) and is scrubbed from every error.
 *
 * Pairing is an allowlist: until a chat id is configured, the first /start
 * claims this bot; after that only listed chats are heard. Commands start a
 * task, settle an approval and answer a brief, and the platform pushes those
 * two prompts to the paired chat, so a run can be driven from a phone.
 */
import { setTimeout as sleep } from 'node:timers/promises';

const MAX_CHATS = 10;
const MESSAGE_LIMIT = 4000;

const HELP = [
  'AutoHydra on Telegram',
  '/tasks — list tasks',
  '/run <number> — start a task',
  '/status — the active run, its approval or brief',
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

export function createTelegramManager({ store, log = () => {}, actions = {}, apiBase = '' } = {}) {
  const root = (apiBase || process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, '');
  const pollSeconds = Math.max(0, Number(process.env.TELEGRAM_POLL_TIMEOUT_SECONDS ?? 25) || 0);
  const state = { running: false, offset: 0, error: '', bot: null };

  function settings() {
    if (!store.data.settings) store.data.settings = {};
    const current = store.data.settings.telegram || {};
    store.data.settings.telegram = {
      enabled: Boolean(current.enabled),
      chatIds: normalizeChats(current.chatIds),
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

  function scrub(text) {
    const secret = token().value;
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
      throw new Error(scrub(`Telegram did not answer: ${(error && error.message) || error}`));
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) {
      const detail = json.description || `HTTP ${res.status}`;
      throw new Error(scrub(`Telegram rejected ${method}: ${detail}`));
    }
    return json.result;
  }

  function status() {
    const current = token();
    return {
      configured: Boolean(current.value),
      tokenSource: current.source,
      enabled: settings().enabled,
      running: state.running,
      chatIds: settings().chatIds,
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
    if (!settings().enabled || !token().value) return 0;
    let sent = 0;
    for (const chatId of settings().chatIds) {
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

  function statusText() {
    const run = activeRun();
    if (!run) return 'No run is active. /tasks lists what can run.';
    const lines = [`${run.taskName} · ${run.status} · ${(run.steps || []).length} steps`];
    if (run.pendingApproval) {
      const what = run.pendingApproval.command || run.pendingApproval.path || run.pendingApproval.tool || run.pendingApproval.kind;
      lines.push(`Approval: ${run.pendingApproval.kind} — ${what}`, 'Reply /approve, /approve all or /deny.');
    }
    if (run.pendingQuestion) {
      lines.push(`Question: ${run.pendingQuestion.question}`, 'Reply with the answer, or /answer <text>.');
    }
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

  async function handleUpdate(update) {
    const message = update && (update.message || update.edited_message);
    if (!message || !message.chat) return;
    const chatId = String(message.chat.id);
    const text = String(message.text || '').trim();
    const config = settings();

    if (!config.chatIds.includes(chatId)) {
      if (/^\/start\b/i.test(text) && !config.chatIds.length) {
        config.chatIds = [chatId];
        store.save();
        await send(chatId, `Paired with this chat (${chatId}).\n\n${HELP}`);
        return;
      }
      if (/^\/start\b/i.test(text)) {
        await send(chatId, 'This bot is already paired with another chat. Add this chat id under Settings → Telegram in AutoHydra if that is you.');
      }
      return;
    }

    const [rawCommand = '', ...rest] = text.split(/\s+/);
    const command = rawCommand.toLowerCase().replace(/@.*$/, '');

    if (!text || command === '/start' || command === '/help') return void (await send(chatId, HELP));
    if (command === '/status') return void (await send(chatId, statusText()));
    if (command === '/tasks') return void (await send(chatId, tasksText()));
    if (command === '/runs') return void (await send(chatId, runsText()));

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

    const answer = command === '/answer' ? rest.join(' ').trim() : text;
    if (!answer) return void (await send(chatId, HELP));
    const result = actions.answer?.(answer) || { ok: false, error: 'No run is waiting for an answer.' };
    if (result.ok) return void (await send(chatId, `Answer sent to "${result.taskName}".`));
    if (command === '/answer') return void (await send(chatId, result.error));
    return void (await send(chatId, `${result.error}\n\n${HELP}`));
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

  function configure({ enabled, chatIds }) {
    const config = settings();
    if (enabled !== undefined) config.enabled = Boolean(enabled);
    if (chatIds !== undefined) config.chatIds = normalizeChats(chatIds);
    store.save();
    if (config.enabled) start();
    else stop();
    return status();
  }

  async function saveToken(value) {
    const next = String(value ?? '').trim();
    if (!next) {
      delete store.secrets.telegramToken;
      store.saveSecrets();
      stop();
      return status();
    }
    const me = await call('getMe', {}, next);
    store.secrets.telegramToken = next;
    store.saveSecrets();
    state.bot = me && me.username ? { username: me.username, name: me.first_name || '' } : null;
    state.error = '';
    return status();
  }

  async function sendTest() {
    const config = settings();
    if (!token().value) throw Object.assign(new Error('Save a bot token first.'), { status: 400 });
    if (!config.chatIds.length) throw Object.assign(new Error('No chat is paired yet. Send /start to the bot from your phone first.'), { status: 400 });
    let sent = 0;
    for (const chatId of config.chatIds) {
      await send(chatId, 'AutoHydra is connected. /tasks, /run <number>, /status.');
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

  return { status, start, stop, configure, saveToken, sendTest, notify, autoStart, handleUpdate };
}
