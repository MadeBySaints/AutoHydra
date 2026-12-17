/**
 * The chat dock's named conversations. The real server on a spare port with temp
 * data, and a fake OpenAI-compatible model that can hold a reply or fail it.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

async function setup(t, seed) {
  const calls = [];
  const held = [];
  const model = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      if (!req.url.endsWith('/chat/completions')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'fake' }] }));
      }
      const body = JSON.parse(raw);
      calls.push(body);
      const last = body.messages.at(-1).content;
      const answer = () => {
        res.writeHead(last === 'FAIL' ? 500 : 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(last === 'FAIL'
          ? { error: { message: 'model exploded' } }
          : { choices: [{ message: { content: 'echo: ' + last } }] }));
      };
      if (last.startsWith('HOLD')) held.push(answer);
      else answer();
    });
  });
  const modelPort = await listen(model);
  const probe = net.createServer();
  const port = await listen(probe);
  probe.close();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-dock-'));
  if (seed) fs.writeFileSync(path.join(dir, 'platform.json'), JSON.stringify(seed));
  const env = {
    ...process.env,
    PLATFORM_DATA: dir,
    PLATFORM_WORKSPACES_ROOT: path.join(dir, 'workspaces'),
    PLATFORM_PORT: String(port),
    PLATFORM_NO_VM: '1',
    PLATFORM_AUTOSTART_DOCKER: '0',
    PLATFORM_DISABLE_SCHEDULER: '1',
    VM_CONTAINER: 'autohydra-dock-test-absent',
    COMPATIBLE_BASE_URL: `http://127.0.0.1:${modelPort}/v1`,
    FREELLMAPI_DB: path.join(dir, 'no-freellmapi.db'),
  };
  delete env.AUTOHYDRA_AUTH_FILE;
  delete env.AUTOHYDRA_SECRETS_STDIN;
  delete env.COMPATIBLE_API_KEY;

  let child = null;
  let token = '';
  const stop = async () => {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  };
  const start = async () => {
    let output = '';
    child = spawn(process.execPath, [path.join(here, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    for (let i = 0; !/control (plane|API) on http/.test(output); i += 1) {
      if (child.exitCode !== null || i > 300) throw new Error('server did not start:\n' + output);
      await sleep(100);
    }
    token = JSON.parse(fs.readFileSync(path.join(dir, 'local-auth.json'), 'utf8')).ui;
  };
  t.after(async () => {
    await stop();
    model.closeAllConnections();
    model.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await start();
  const call = async (method, pathname, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: { 'x-autohydra-token': token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  const agent = async (name) => {
    const res = await call('POST', '/api/agents', { name, provider: 'compatible', model: 'fake', scope: 'machine', instructions: 'test' });
    assert.ok(res.json.agent?.id, JSON.stringify(res.json));
    return res.json.agent.id;
  };
  const chat = async (agentId, title) => (await call('POST', '/api/dock/chats', { agentId, title })).json.chat.id;
  const say = (id, message) => call('POST', `/api/dock/chats/${id}/messages`, { message });
  const waitHeld = async (n = 1) => {
    for (let i = 0; held.length < n; i += 1) {
      if (i > 200) throw new Error('the model was never called');
      await sleep(25);
    }
  };
  return { call, agent, chat, say, calls, held, waitHeld, restart: async () => { await stop(); await start(); } };
}

test('dock chats: several named chats with one agent, renamed, deleted and persisted', async (t) => {
  const s = await setup(t);
  const agentId = await s.agent('Ada');
  const one = await s.chat(agentId);
  const two = await s.chat(agentId, 'release notes');
  assert.notEqual(one, two);
  let list = await s.call('GET', '/api/dock/chats');
  assert.deepEqual(list.json.chats.map((c) => c.title), ['Ada', 'release notes']);

  const said = await s.say(one, 'hello');
  assert.equal(said.status, 200);
  assert.deepEqual(said.json.chat.messages.map((m) => [m.role, m.content]), [['user', 'hello'], ['assistant', 'echo: hello']]);
  assert.deepEqual((await s.call('GET', `/api/dock/chats/${two}`)).json.chat.messages, []);
  const sent = s.calls.at(-1);
  assert.equal(sent.tools, undefined, 'chat attaches no tools');
  assert.match(sent.messages[0].content, /```/);
  assert.match(sent.messages[0].content, /choices/);
  assert.deepEqual((await s.call('GET', '/api/state')).json.runs, [], 'chat starts no run');

  assert.equal((await s.call('PATCH', `/api/dock/chats/${two}`, { title: '  launch   plan ' })).json.chat.title, 'launch plan');
  assert.equal((await s.call('PATCH', `/api/dock/chats/${two}`, { title: '   ' })).status, 400);
  assert.equal((await s.call('PATCH', `/api/dock/chats/${two}`, { title: 'x'.repeat(81) })).status, 400);
  assert.equal((await s.call('PATCH', `/api/dock/chats/${two}`, { title: { a: 1 } })).status, 400);
  assert.equal((await s.call('POST', '/api/dock/chats', { agentId: 'nope' })).status, 404);
  assert.equal((await s.say(one, '   ')).status, 400);
  assert.equal((await s.say(one, 'x'.repeat(8001))).status, 400);
  assert.equal((await s.say('missing', 'hi')).status, 404);
  assert.equal((await s.call('PUT', `/api/dock/chats/${one}`, {})).status, 405);
  assert.equal((await s.call('GET', `/api/dock/chats/${one}/messages`)).status, 405);

  await s.restart();
  list = await s.call('GET', '/api/dock/chats');
  assert.deepEqual(list.json.chats.map((c) => [c.title, c.count]), [['Ada', 2], ['launch plan', 0]]);

  assert.equal((await s.call('DELETE', `/api/dock/chats/${two}`)).status, 200);
  assert.equal((await s.call('GET', `/api/dock/chats/${two}`)).status, 404);
});

test('dock chats: a reply in flight blocks only its own chat and lands only there', async (t) => {
  const s = await setup(t);
  const agentId = await s.agent('Ada');
  const slow = await s.chat(agentId, 'slow');
  const fast = await s.chat(agentId, 'fast');
  const pending = s.say(slow, 'HOLD one');
  await s.waitHeld();
  assert.equal((await s.say(slow, 'again')).status, 409);
  assert.equal((await s.call('GET', '/api/dock/chats')).json.chats.find((c) => c.id === slow).busy, true);
  assert.equal((await s.say(fast, 'quick')).status, 200);
  assert.equal((await s.call('POST', `/api/agents/${agentId}/chat`, { message: 'own chat' })).status, 200);
  s.held.shift()();
  assert.deepEqual((await pending).json.chat.messages.map((m) => m.content), ['HOLD one', 'echo: HOLD one']);
  assert.deepEqual((await s.call('GET', `/api/dock/chats/${fast}`)).json.chat.messages.map((m) => m.content), ['quick', 'echo: quick']);

  const doomed = s.say(slow, 'HOLD two');
  await s.waitHeld();
  assert.equal((await s.call('DELETE', `/api/dock/chats/${slow}`)).status, 200);
  s.held.shift()();
  assert.equal((await doomed).status, 404);
  assert.deepEqual((await s.call('GET', '/api/dock/chats')).json.chats.map((c) => c.id), [fast]);

  const failed = await s.say(fast, 'FAIL');
  assert.equal(failed.status, 502);
  assert.match(failed.json.error, /model exploded/);
  assert.equal((await s.call('GET', `/api/dock/chats/${fast}`)).json.chat.messages.length, 2, 'a failed turn stores nothing');
  assert.equal((await s.say(fast, 'after')).status, 200);
});

test('dock chats: per-agent history stays reachable and goes with its agent', async (t) => {
  const s = await setup(t);
  const agentId = await s.agent('Ada');
  const other = await s.agent('Bea');
  assert.deepEqual((await s.call('GET', '/api/dock/chats')).json.agentChats, []);
  assert.equal((await s.call('POST', `/api/agents/${agentId}/chat`, { message: 'old friend' })).status, 200);
  const list = await s.call('GET', '/api/dock/chats');
  assert.deepEqual(list.json.agentChats.map((c) => [c.agentId, c.count]), [[agentId, 2]]);
  assert.deepEqual(list.json.chats, [], 'the agent chat is not copied into the dock chats');
  await s.chat(agentId, 'mine');
  const kept = await s.chat(other, 'theirs');
  assert.equal((await s.call('DELETE', `/api/agents/${agentId}`)).status, 200);
  assert.deepEqual((await s.call('GET', '/api/dock/chats')).json.chats.map((c) => c.id), [kept]);
});

test('dock chats: an older or damaged store migrates to safe bounded chats', async (t) => {
  const long = Array.from({ length: 70 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'm' + i }));
  const s = await setup(t, {
    agents: [{ id: 'agent_a', name: 'Ada', provider: 'compatible', model: 'fake', scope: 'machine' }],
    chats: [{ agentId: 'agent_a', messages: [{ role: 'user', content: 'from before' }] }],
    dockChats: [
      null,
      { id: 'orphan', agentId: 'gone' },
      { id: 'ok', agentId: 'agent_a', messages: [...long, null, { role: 'system', content: 'x' }, { role: 'user', content: 7 }] },
      ...Array.from({ length: 60 }, (_, i) => ({ id: 'c' + i, agentId: 'agent_a', title: 'c' + i })),
    ],
  });
  const list = await s.call('GET', '/api/dock/chats');
  assert.equal(list.json.chats.length, 50);
  assert.equal(list.json.chats[0].id, 'ok');
  assert.equal(list.json.chats[0].title, 'chat');
  assert.equal(list.json.chats[0].count, 40);
  assert.deepEqual(list.json.agentChats.map((c) => c.agentId), ['agent_a']);
  const full = await s.call('POST', '/api/dock/chats', { agentId: 'agent_a' });
  assert.equal(full.status, 409);
  assert.match(full.json.error, /Delete one first/);
});
