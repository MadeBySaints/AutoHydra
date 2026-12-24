/**
 * Phone link tests: pairing codes, phone commands and one-shot tasks started
 * from a paired Telegram chat. The fake Telegram Bot API, fake model and fake
 * VM all run on 127.0.0.1; the platform runs against a temp data folder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createTelegramManager } from './telegram.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function body(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => resolve(raw));
  });
}

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, timeoutMs = 15000, label = 'condition') {
  const start = Date.now();
  for (;;) {
    const value = await fn().catch(() => null);
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(100);
  }
}

async function closeServer(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

test('phone: pairing codes expire and work once; a plain /start never pairs a fresh bot', async (t) => {
  const sent = [];
  const fake = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const raw = await body(req).catch(() => '');
    if (url.pathname.endsWith('/getMe')) {
      res.end(JSON.stringify({ ok: true, result: { id: 1, username: 'unit_bot', first_name: 'Unit' } }));
      return;
    }
    if (url.pathname.endsWith('/getUpdates')) {
      res.end(JSON.stringify({ ok: true, result: [] }));
      return;
    }
    if (url.pathname.endsWith('/sendMessage')) {
      const payload = JSON.parse(raw || '{}');
      sent.push({ chatId: String(payload.chat_id), text: String(payload.text || '') });
      res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  const savedTimeout = process.env.TELEGRAM_POLL_TIMEOUT_SECONDS;
  process.env.TELEGRAM_POLL_TIMEOUT_SECONDS = '0';
  t.after(async () => {
    if (savedTimeout === undefined) delete process.env.TELEGRAM_POLL_TIMEOUT_SECONDS;
    else process.env.TELEGRAM_POLL_TIMEOUT_SECONDS = savedTimeout;
    await closeServer(fake);
  });
  const base = `http://127.0.0.1:${fake.address().port}`;
  const make = (store) => createTelegramManager({
    store,
    apiBase: base,
    actions: { agents: () => store.data.agents || [] },
  });
  const store = {
    data: { settings: {}, agents: [{ id: 'agent-1', name: 'Alpha' }] },
    secrets: { telegramToken: '123456:unit-token' },
    save() {},
    saveSecrets() {},
  };
  const manager = make(store);
  t.after(() => manager.stop());

  const first = await manager.pair();
  assert.match(first.code, /^[A-Z2-9]{8}$/);
  assert.equal(first.url, `https://t.me/unit_bot?start=pair_${first.code}`);
  assert.equal(manager.status().agentId, '');
  assert.equal(JSON.stringify(manager.status()).includes('unit-token'), false);

  // While a code is active, a plain /start does not claim the bot.
  await manager.handleUpdate({ update_id: 1, message: { chat: { id: 1001 }, text: '/start' } });
  assert.deepEqual(store.data.settings.telegram.chatIds, []);
  assert.match(sent.at(-1).text, /Pairing needs the code/);

  // An expired code does not pair.
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60 * 1000;
  try {
    await manager.handleUpdate({ update_id: 2, message: { chat: { id: 1001 }, text: `/start pair_${first.code}` } });
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(store.data.settings.telegram.chatIds, []);
  assert.match(sent.at(-1).text, /invalid or expired/i);

  // A fresh code pairs once through the deep-link payload.
  const second = await manager.pair();
  await manager.handleUpdate({ update_id: 3, message: { chat: { id: 1001 }, text: `/start pair_${second.code}` } });
  assert.deepEqual(store.data.settings.telegram.chatIds, ['1001']);
  assert.match(sent.at(-1).text, /Paired with this chat/);
  await manager.handleUpdate({ update_id: 4, message: { chat: { id: 1002 }, text: `/pair ${second.code}` } });
  assert.deepEqual(store.data.settings.telegram.chatIds, ['1001']);
  assert.match(sent.at(-1).text, /invalid or expired/i);

  // A plain /start on a bot with no code and no paired chat never pairs.
  const freshStore = {
    data: { settings: { telegram: { enabled: true, chatIds: [] } }, agents: [] },
    secrets: { telegramToken: '123456:unit-token' },
    save() {},
    saveSecrets() {},
  };
  const fresh = make(freshStore);
  t.after(() => fresh.stop());
  await fresh.handleUpdate({ update_id: 5, message: { chat: { id: 2001 }, text: '/start' } });
  assert.deepEqual(freshStore.data.settings.telegram.chatIds, [], 'an unpaired /start is ignored');
  assert.match(sent.at(-1).text, /Pairing needs a code/);
});

test('phone: a failed getMe check does not enable or start polling', async (t) => {
  let updates = 0;
  const fake = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    await body(req).catch(() => '');
    if (url.pathname.endsWith('/getMe')) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, description: 'Unauthorized' }));
      return;
    }
    if (url.pathname.endsWith('/getUpdates')) {
      updates += 1;
      res.end(JSON.stringify({ ok: true, result: [] }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  t.after(() => closeServer(fake));
  const store = {
    data: { settings: {}, agents: [] },
    secrets: { telegramToken: '123456:bad-token' },
    save() {},
    saveSecrets() {},
  };
  const manager = createTelegramManager({
    store,
    apiBase: `http://127.0.0.1:${fake.address().port}`,
    actions: { agents: () => [] },
  });
  t.after(() => manager.stop());
  await assert.rejects(() => manager.pair(), /Telegram rejected getMe: Unauthorized/);
  assert.equal(store.data.settings.telegram.enabled, false, 'a bad token is not left enabled');
  assert.equal(manager.status().running, false, 'polling never starts');
  assert.equal(manager.status().pairing.active, false, 'no pairing code is issued');
  assert.equal(JSON.stringify(manager.status()).includes('bad-token'), false, 'the token is not exposed');
  await sleep(50);
  assert.equal(updates, 0, 'the Bot API was never polled');
});

// The QR encoder is pure logic inside ui.html. These two matrices were decoded
// back to their URL with jsQR 1.4.0 before being pinned here.
test('phone: the embedded QR encoder produces the expected pairing matrices', () => {
  const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8');
  const start = html.indexOf('function qrMatrix(text) {');
  assert.ok(start > 0, 'qrMatrix exists in ui.html');
  let depth = 0;
  let end = -1;
  for (let i = html.indexOf('{', start); i < html.length; i += 1) {
    if (html[i] === '{') depth += 1;
    else if (html[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > start, 'qrMatrix has a complete body');
  const ctx = { TextEncoder };
  vm.createContext(ctx);
  vm.runInContext(html.slice(start, end), ctx);
  const qrMatrix = ctx.qrMatrix;
  assert.equal(typeof qrMatrix, 'function');
  const golden = {
    'https://t.me/autohydra_test_bot?start=pair_ABCDEFGH': [
      '111111101011000010111101001111111',
      '100000101100101001001101101000001',
      '101110100010011110100011101011101',
      '101110101101100100100111101011101',
      '101110100011010011100001101011101',
      '100000100001101110000010101000001',
      '111111101010101010101010101111111',
      '000000001100100111110011000000000',
      '101101110101101110101100001001011',
      '101101000101111011011111101101111',
      '111001111110110010101101101111011',
      '101000011011000101011000110101001',
      '100000100111101010000110110011000',
      '111011011101001000001001100100010',
      '011100111001001001110000101110000',
      '110001000011000100000111011011100',
      '100111111001010010111110011011100',
      '000011000111000000101001101011001',
      '101001111111001100101110000110110',
      '010101000101111011101001111010010',
      '001011100100000010000001100101101',
      '101010000100101110001100001100101',
      '000100111011010101100011011000011',
      '010100000100000100001011010111001',
      '100010100100011011001010111111000',
      '000000001100000110010001100011010',
      '111111101111001001110001101010010',
      '100000101010000001100111100011100',
      '101110100011011011111011111110111',
      '101110101000001010011110110100001',
      '101110101010010110000011001100000',
      '100000100100011001110010100110001',
      '111111101100001001110101000011100',
    ],
    'https://t.me/x?start=pair_ZZZZ9999': [
      '11111110011111110011101111111',
      '10000010011001111010001000001',
      '10111010100101010000001011101',
      '10111010111010110100101011101',
      '10111010100000011111101011101',
      '10000010111110000010101000001',
      '11111110101010101010101111111',
      '00000000101100101000100000000',
      '10111110001010000101101111100',
      '00000101010001110001011010001',
      '11111110011111111110001110000',
      '10111001000101010010101111010',
      '00100010100110101000100001100',
      '10111001100010000101101110001',
      '10101111101010011100011111100',
      '01110001000010110001010100010',
      '11010110000110001000110001100',
      '10001000000001100101101110101',
      '10110110101001111110101000100',
      '10101000001001010010001100010',
      '10010010011110101000111110111',
      '00000000101110000100100011111',
      '11111110000000011111101011100',
      '10000010101100110011100010011',
      '10111010101100001000111110110',
      '10111010101101100100000001111',
      '10111010100000110111001011110',
      '10000010001100100011110011010',
      '11111110111001101001001111100',
    ],
  };
  for (const [url, rows] of Object.entries(golden)) {
    const matrix = qrMatrix(url);
    assert.ok(matrix, 'a matrix was made');
    // Array.from makes host-realm arrays so strict deepEqual compares contents, not realms.
    const got = Array.from(matrix, (row) => Array.from(row, (cell) => (cell ? '1' : '0')).join(''));
    assert.deepEqual(got, rows, url);
  }
  assert.equal(qrMatrix('x'.repeat(107)), null, 'a URL longer than the encoder supports returns null');
});

test('phone: pair from Office, pick an agent, text a task, approve it and unpair', async (t) => {
  const vmServer = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.end(JSON.stringify({ ok: true, container_running: true }));
      return;
    }
    await body(req);
    res.end(JSON.stringify({ ok: true, exit_code: 0, stdout: 'phone\n', stderr: '' }));
  });

  const toolCall = (res, name, args) => {
    res.end(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call_phone', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
        },
      }],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
    }));
  };
  const modelServer = await listen(async (req, res) => {
    if (req.method !== 'POST') {
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const json = JSON.parse(await body(req));
    const messages = json.messages || [];
    const user = messages.find((m) => m.role === 'user')?.content || '';
    const toolResults = messages.filter((m) => m.role === 'tool');
    if (user.includes('PHONE SHELL')) {
      if (!toolResults.length) return toolCall(res, 'shell', { command: 'echo phone' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'phone shell done\nVERDICT: done - the shell ran' } }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      }));
      return;
    }
    if (user.includes('PHONE ASK')) {
      if (!toolResults.length) return toolCall(res, 'ask_user', { question: 'Which flavor?', options: ['vanilla', 'chocolate'] });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: `answer was ${toolResults[0].content}\nVERDICT: done - the answer came back` } }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'ok\nVERDICT: done - ok' } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }));
  });

  const updates = [];
  const sent = [];
  let updateId = 1;
  const telegramServer = await listen(async (req, res) => {
    const raw = await body(req).catch(() => '');
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.endsWith('/getMe')) {
      res.end(JSON.stringify({ ok: true, result: { id: 42, username: 'autohydra_test_bot', first_name: 'AutoHydra' } }));
      return;
    }
    if (url.pathname.endsWith('/getUpdates')) {
      res.end(JSON.stringify({ ok: true, result: updates.splice(0, updates.length) }));
      return;
    }
    if (url.pathname.endsWith('/sendMessage')) {
      const payload = JSON.parse(raw || '{}');
      sent.push({ chatId: String(payload.chat_id), text: String(payload.text || '') });
      res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, description: 'not found' }));
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-phone-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const authFile = path.join(dir, 'auth.json');
  const TEST_UI_TOKEN = 'phone-ui-token';
  fs.writeFileSync(authFile, JSON.stringify({ ui: TEST_UI_TOKEN, vm: 'phone-vm-token' }));
  const platformPort = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(platformPort),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dir, 'workspaces'),
      VM_API_URL: `http://127.0.0.1:${vmServer.address().port}`,
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '0',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_APPROVAL_TIMEOUT_MS: '30000',
      PLATFORM_MODEL_URL: `http://127.0.0.1:${modelServer.address().port}/v1`,
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegramServer.address().port}`,
      TELEGRAM_POLL_TIMEOUT_SECONDS: '0',
      AUTOHYDRA_AUTH_FILE: authFile,
      FREELLMAPI_DB: path.join(dir, 'no-freellmapi.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  t.after(async () => {
    const exited = child.exitCode === null ? new Promise((resolve) => child.once('exit', resolve)) : null;
    child.kill();
    await exited;
    await Promise.all([closeServer(vmServer), closeServer(modelServer), closeServer(telegramServer)]);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const BOOT = `http://127.0.0.1:${platformPort}`;
  const call = async (route, { method, body: payload } = {}) => {
    const res = await fetch(`${BOOT}${route}`, {
      method: method || (payload !== undefined ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json', 'x-autohydra-token': TEST_UI_TOKEN },
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };
  await waitFor(async () => (await call('/api/state')).status === 200, 15000, 'platform boot');

  const push = (text, chatId = 700001) => updates.push({ update_id: updateId++, message: { chat: { id: chatId }, text } });
  const sendAndHear = async (chatId, text, pattern, label = String(pattern)) => {
    const from = sent.length;
    push(text, chatId);
    return waitFor(
      async () => sent.slice(from).find((entry) => entry.chatId === String(chatId) && pattern.test(entry.text)),
      12000,
      `phone reply ${label}`,
    );
  };
  const phone = async () => (await call('/api/telegram')).json;

  // No token yet: nothing is paired and the pair endpoint explains why.
  const before = await phone();
  assert.equal(before.configured, false);
  assert.equal(before.running, false);
  assert.equal(before.pairing.active, false);
  assert.equal(JSON.stringify(before).includes('phone-test-token'), false);
  const noToken = await call('/api/telegram/pair', { body: {} });
  assert.equal(noToken.status, 400, JSON.stringify(noToken.json));
  assert.match(noToken.json.error, /Save a Telegram bot token first/);

  // Save the token; it is validated with getMe and never returned.
  const saved = await call('/api/telegram', { body: { token: '123456:phone-test-token' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.bot.username, 'autohydra_test_bot');
  assert.equal(JSON.stringify(saved.json).includes('phone-test-token'), false);

  const agentA = await call('/api/agents', {
    body: {
      name: 'phone agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'machine',
      maxSteps: 4,
    },
  });
  const agentB = await call('/api/agents', {
    body: {
      name: 'desk agent',
      provider: 'local',
      model: 'fake-local',
      baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
      scope: 'machine',
      maxSteps: 4,
    },
  });
  assert.equal(agentA.status, 201, JSON.stringify(agentA.json));
  assert.equal(agentB.status, 201, JSON.stringify(agentB.json));

  // A pairing code enables polling and comes with a t.me deep link.
  const pairRes = await call('/api/telegram/pair', { body: {} });
  assert.equal(pairRes.status, 200, JSON.stringify(pairRes.json));
  const code1 = pairRes.json.code;
  assert.match(code1, /^[A-Z2-9]{8}$/);
  assert.equal(pairRes.json.url, `https://t.me/autohydra_test_bot?start=pair_${code1}`);
  const expiresAt = Date.parse(pairRes.json.expiresAt);
  assert.ok(expiresAt > Date.now() + 9 * 60 * 1000 && expiresAt <= Date.now() + 10 * 60 * 1000 + 5000, pairRes.json.expiresAt);
  const live = await phone();
  assert.equal(live.enabled, true);
  assert.equal(live.running, true);
  assert.equal(live.pairing.active, true);
  assert.equal(live.pairing.code, code1);
  assert.equal(JSON.stringify(live).includes('phone-test-token'), false);

  // While a code is active, a plain /start does not auto-pair; a wrong code also fails.
  await sendAndHear(700001, '/start', /Pairing needs the code/);
  assert.deepEqual((await phone()).chatIds, []);
  await sendAndHear(700001, '/pair WRONGCOD', /invalid or expired/i);
  assert.deepEqual((await phone()).chatIds, []);

  // The deep link pairs that chat and consumes the code.
  const pairedReply = await sendAndHear(700001, `/start pair_${code1}`, /Paired with this chat/);
  assert.match(pairedReply.text, /\/agents/);
  assert.deepEqual((await phone()).chatIds, ['700001']);
  assert.equal((await phone()).pairing.active, false);
  await sendAndHear(700002, `/start pair_${code1}`, /invalid or expired/i);
  assert.deepEqual((await phone()).chatIds, ['700001']);

  // A second phone pairs with /pair <code> from a new code.
  const code2 = (await call('/api/telegram/pair', { body: {} })).json.code;
  await sendAndHear(700002, `/pair ${code2}`, /Paired with this chat/);
  assert.deepEqual((await phone()).chatIds, ['700001', '700002']);

  // /agents and /agent pick the phone agent by number or name.
  const listed = await sendAndHear(700001, '/agents', /Agents:/);
  assert.match(listed.text, /1\. phone agent/);
  assert.match(listed.text, /2\. desk agent/);
  await sendAndHear(700001, '/agent 2', /Phone tasks now go to "desk agent"/);
  assert.equal((await phone()).agentId, agentB.json.agent.id);
  await sendAndHear(700001, '/agent phone agent', /Phone tasks now go to "phone agent"/);
  assert.equal((await phone()).agentId, agentA.json.agent.id);
  await sendAndHear(700001, '/agent nobody', /No agent matches "nobody"/);
  assert.equal((await phone()).agentId, agentA.json.agent.id);

  // The modal saves the agent through the settings route and rejects unknown ids.
  const savedAgent = await call('/api/telegram', { body: { agentId: agentB.json.agent.id } });
  assert.equal(savedAgent.status, 200, JSON.stringify(savedAgent.json));
  assert.equal(savedAgent.json.agentId, agentB.json.agent.id);
  assert.equal((await call('/api/telegram', { body: { agentId: 'nope' } })).status, 400);
  await call('/api/telegram', { body: { agentId: agentA.json.agent.id } });

  // With no agent selected, a plain message explains what to do and starts nothing.
  await call('/api/telegram', { body: { agentId: '' } });
  await sendAndHear(700001, 'please do something', /No phone agent is selected/);
  assert.equal((await call('/api/state')).json.runs.length, 0);
  await call('/api/telegram', { body: { agentId: agentA.json.agent.id } });

  // Plain text still answers an open question first (existing /run flow).
  const askTask = await call('/api/tasks', {
    body: { name: 'phone ask', goal: 'PHONE ASK check', agentId: agentA.json.agent.id },
  });
  assert.equal(askTask.status, 201, JSON.stringify(askTask.json));
  const askTasks = await sendAndHear(700001, '/tasks', /Tasks:/);
  assert.match(askTasks.text, /1\. phone ask/);
  const runFrom = sent.length;
  push('/run 1', 700001);
  await waitFor(
    async () => sent.slice(runFrom).find((entry) => entry.chatId === '700001' && /Started "phone ask"/.test(entry.text)),
    12000,
    'started phone ask reply',
  );
  // The question can be pushed while the Started reply is still sending.
  const question = await waitFor(
    async () => sent.slice(runFrom).find((entry) => /Which flavor\?/.test(entry.text)),
    12000,
    'telegram question',
  );
  assert.match(question.text, /Reply with the answer/);
  await sendAndHear(700001, 'chocolate', /Answer sent to "phone ask"/);
  const askDone = await waitFor(async () => {
    const runs = (await call('/api/state')).json.runs;
    const run = runs.find((entry) => entry.taskName === 'phone ask');
    return run && run.status === 'completed' ? run : null;
  }, 12000, 'phone ask run');
  const askRun = (await call(`/api/runs/${askDone.id}`)).json.run;
  assert.match(askRun.output, /answer was .*chocolate/);
  assert.equal((await call('/api/tasks')).json.tasks.some((task) => task.name === 'phone ask'), true);

  // A plain message starts a one-shot task for the selected agent.
  const shellFrom = sent.length;
  push('PHONE SHELL check', 700001);
  const started = await waitFor(
    async () => sent.slice(shellFrom).find((entry) => entry.chatId === '700001' && /Started a task for "phone agent":/.test(entry.text)),
    12000,
    'phone task started',
  );
  const runId = /\((run_[^)]+)\)/.exec(started.text)?.[1];
  assert.ok(runId, started.text);
  const approvalNotice = await waitFor(
    async () => sent.slice(shellFrom).find((entry) => /Approval needed/.test(entry.text)),
    12000,
    'phone approval prompt',
  );
  assert.match(approvalNotice.text, /\/approve/);
  const pending = await waitFor(async () => {
    const run = (await call(`/api/runs/${runId}`)).json.run;
    return run && run.status === 'waiting_approval' ? run : null;
  }, 12000, 'phone shell approval');
  assert.equal(pending.trigger, 'telegram');
  assert.equal(pending.agentId, agentA.json.agent.id);
  const savedTasks = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dataDir, 'platform.json'), 'utf8')).tasks || [];
    } catch {
      return [];
    }
  };
  const pendingTask = await waitFor(
    async () => savedTasks().find((task) => task.id === pending.taskId),
    5000,
    'hidden phone one-shot task',
  );
  assert.equal(pendingTask.oneshot, true);
  assert.equal(pendingTask.enabled, false);
  assert.equal(pendingTask.everyMinutes, 0);
  assert.equal(
    (await call('/api/tasks')).json.tasks.some((task) => task.id === pending.taskId),
    false,
    'the one-shot task stays hidden from the tasks list',
  );

  // Hidden one-shot tasks stay out of the phone task list and /run numbers too.
  const visibleTasks = await sendAndHear(700001, '/tasks', /Tasks:/);
  assert.match(visibleTasks.text, /1\. phone ask/);
  assert.doesNotMatch(visibleTasks.text, /PHONE SHELL check/);
  const noSecond = await sendAndHear(700001, '/run 2', /No task matches that/);
  assert.match(noSecond.text, /No task matches that/);

  // /approve from the phone continues the run and sends the result back.
  const approveFrom = sent.length;
  push('/approve', 700001);
  await waitFor(
    async () => sent.slice(approveFrom).find((entry) => entry.chatId === '700001' && /Approved/.test(entry.text)),
    12000,
    'approve reply',
  );
  const shellDone = await waitFor(async () => {
    const run = (await call(`/api/runs/${runId}`)).json.run;
    return run && run.status === 'completed' ? run : null;
  }, 12000, 'phone shell run');
  assert.equal(shellDone.trigger, 'telegram');
  assert.equal(shellDone.agentId, agentA.json.agent.id);
  assert.match(shellDone.output, /phone shell done/);
  assert.ok(shellDone.steps.some((step) => step.type === 'tool' && step.result?.stdout?.includes('phone')));
  await waitFor(
    async () => sent.slice(approveFrom).find((entry) => entry.chatId === '700001' && /Run ".*" completed/.test(entry.text) && /phone shell done/.test(entry.text)),
    12000,
    'phone result notice',
  );
  assert.equal(
    savedTasks().some((task) => task.id === shellDone.taskId),
    false,
    'the one-shot task is removed when the run ends',
  );

  // Unpair one phone; it is ignored afterwards.
  const unpaired = await call('/api/telegram/unpair', { body: { chatId: '700001' } });
  assert.equal(unpaired.status, 200, JSON.stringify(unpaired.json));
  assert.deepEqual(unpaired.json.chatIds, ['700002']);
  assert.equal((await call('/api/telegram/unpair', { body: { chatId: '700001' } })).status, 404);
  assert.equal((await call('/api/telegram/unpair', { body: { chatId: 'not-a-chat' } })).status, 400);
  const countForOld = sent.filter((entry) => entry.chatId === '700001').length;
  push('/status', 700001);
  await sleep(600);
  assert.equal(sent.filter((entry) => entry.chatId === '700001').length, countForOld, 'an unpaired chat is ignored');

  // With no chats and no code active, a plain /start still does not pair.
  await call('/api/telegram/unpair', { body: { chatId: '700002' } });
  const unpairedStart = await sendAndHear(700003, '/start', /Pairing needs a code/);
  assert.match(unpairedStart.text, /Pairing needs a code/);
  assert.deepEqual((await phone()).chatIds, []);
});
