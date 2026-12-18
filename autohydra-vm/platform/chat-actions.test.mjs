/**
 * Acting chat: per-agent chat and dock chats start real one-shot runs with the
 * agent's own tools, skills, permissions, approvals and questions. The real
 * platform runs on a spare port with temp data; the model is a fake
 * OpenAI-compatible server on 127.0.0.1.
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
const readBody = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => resolve(raw));
});

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-chat-actions-'));
  const hostDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-chat-host-'));
  const hostFile = path.join(hostDir, 'note.txt');
  const hostWrite = path.join(hostDir, 'written.txt');
  fs.writeFileSync(hostFile, 'alpha-file');

  const requests = [];
  const held = [];
  const model = http.createServer(async (req, res) => {
    const raw = await readBody(req);
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fake' }] }));
      return;
    }
    const json = JSON.parse(raw || '{}');
    requests.push(json);
    const msgs = json.messages || [];
    const system = String(msgs[0]?.content || '');
    const goal = String(msgs.find((m) => m.role === 'user')?.content || '');
    const toolMsgs = msgs.filter((m) => m.role === 'tool');
    const lastTool = toolMsgs.length ? String(toolMsgs.at(-1).content) : '';
    const reply = (message, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(status === 200
        ? { choices: [{ message }], usage: { prompt_tokens: 5, completion_tokens: 3 } }
        : message));
    };
    const toolCall = (name, args, id = 'call_1') => reply({
      role: 'assistant',
      content: '',
      tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    });
    const final = (text) => reply({ role: 'assistant', content: text + '\nVERDICT: done - finished' });
    const owner = (/Owner's new message:\n([\s\S]*)$/.exec(goal) || [null, ''])[1].trim();
    if (owner.startsWith('HOLD')) {
      held.push(() => final('echo: ' + owner));
      return;
    }
    if (owner.startsWith('FAILNOW')) {
      reply({ error: { message: 'model exploded' } }, 500);
      return;
    }
    if (owner.includes('CHECKFILE')) {
      if (!toolMsgs.length) return toolCall('read_file', { path: hostFile }, 'c1');
      const result = JSON.parse(lastTool);
      return final('I read: ' + String(result.content || '').trim());
    }
    if (owner.includes('APPROVE')) {
      if (!toolMsgs.length) return toolCall('write_file', { path: hostWrite, content: 'approved!' }, 'c2');
      const result = JSON.parse(lastTool);
      return final('Write ok: ' + (result.ok !== false ? 'yes' : 'no'));
    }
    if (owner.includes('ASKME')) {
      if (!toolMsgs.length) return toolCall('ask_user', { question: 'Pick a flavour', options: ['A', 'B'] }, 'c3');
      const result = JSON.parse(lastTool);
      return final('You picked ' + String(result.answer || ''));
    }
    if (owner.includes('MISSING')) {
      if (!toolMsgs.length) return toolCall('read_file', { path: hostFile }, 'c4');
      const result = JSON.parse(lastTool);
      return final('Tool refused: ' + String(result.error || lastTool));
    }
    return final('echo: ' + owner);
  });
  const modelPort = await listen(model);
  const modelBase = `http://127.0.0.1:${modelPort}/v1`;
  const probe = net.createServer();
  const port = await listen(probe);
  probe.close();

  const env = {
    ...process.env,
    PLATFORM_DATA: dir,
    PLATFORM_WORKSPACES_ROOT: path.join(dir, 'workspaces'),
    PLATFORM_PORT: String(port),
    PLATFORM_NO_VM: '1',
    PLATFORM_AUTOSTART_DOCKER: '0',
    PLATFORM_DISABLE_SCHEDULER: '1',
    PLATFORM_DISABLE_TELEGRAM: '1',
    VM_CONTAINER: 'autohydra-chat-test-absent',
    COMPATIBLE_BASE_URL: modelBase,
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
    fs.rmSync(hostDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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
  const waitFor = async (fn, timeoutMs = 15000, label = 'condition') => {
    const startAt = Date.now();
    for (;;) {
      const got = await fn();
      if (got) return got;
      if (Date.now() - startAt > timeoutMs) throw new Error('Timed out waiting for ' + label);
      await sleep(30);
    }
  };
  const agent = async (fields) => {
    const res = await call('POST', '/api/agents', {
      name: 'Agent',
      provider: 'compatible',
      model: 'fake',
      baseUrl: modelBase,
      scope: 'machine',
      ...fields,
    });
    assert.ok(res.json.agent?.id, JSON.stringify(res.json));
    return res.json.agent.id;
  };
  const dockChat = async (agentId, title) => {
    const res = await call('POST', '/api/dock/chats', { agentId, title });
    assert.ok(res.json.chat?.id, JSON.stringify(res.json));
    return res.json.chat.id;
  };
  const sayAgent = (agentId, message) => call('POST', `/api/agents/${agentId}/chat`, { message });
  const sayDock = (id, message) => call('POST', `/api/dock/chats/${id}/messages`, { message });
  const runOf = async (id) => (await call('GET', `/api/runs/${id}`)).json.run;
  const waitRun = (id, predicate, label = 'run') => waitFor(async () => {
    const run = await runOf(id);
    return run && predicate(run) ? run : null;
  }, 15000, label);
  const waitChat = (pathname, predicate, label = 'chat reply') => waitFor(async () => {
    const res = await call('GET', pathname);
    if (res.status !== 200) return null;
    const chat = res.json.chat || {};
    const busy = res.json.busy !== undefined ? res.json.busy : chat.busy;
    return predicate(chat.messages || [], { busy, json: res.json }) ? res.json : null;
  }, 15000, label);
  const waitHeld = async (n = 1) => {
    for (let i = 0; held.length < n; i += 1) {
      if (i > 300) throw new Error('the model was never called');
      await sleep(25);
    }
  };
  return {
    call, agent, dockChat, sayAgent, sayDock, runOf, waitRun, waitChat, waitFor, waitHeld,
    requests, held, hostFile, hostWrite, hostDir, modelBase,
  };
}

test('chat actions: a chat message runs the agent with its tools and posts the result', async (t) => {
  const s = await setup(t);
  const agentId = await s.agent({ name: 'Reader', skills: ['files'] });
  const said = await s.sayAgent(agentId, 'CHECKFILE please');
  assert.equal(said.status, 200, JSON.stringify(said.json));
  assert.ok(said.json.run_id, 'the chat message starts a run');
  assert.equal(said.json.chat.messages.length, 1, 'the owner message is stored at once');
  assert.equal(said.json.chat.messages[0].role, 'user');
  assert.equal(said.json.chat.messages[0].content, 'CHECKFILE please');
  assert.equal(said.json.chat.messages[0].runId, said.json.run_id);

  const done = await s.waitChat(`/api/agents/${agentId}/chat`, (messages, { busy }) => messages.length === 2 && !busy);
  assert.equal(done.chat.messages[1].role, 'assistant');
  assert.equal(done.chat.messages[1].content, 'I read: alpha-file');
  assert.equal(done.chat.messages[1].runId, said.json.run_id);
  assert.doesNotMatch(done.chat.messages[1].content, /VERDICT/);
  assert.equal(done.busy, false);

  const run = await s.runOf(said.json.run_id);
  assert.equal(run.trigger, 'chat');
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.chat, { kind: 'agent', agentId });
  assert.ok(run.steps.some((step) => step.type === 'tool' && step.tool === 'read_file' && step.result?.content?.includes('alpha-file')));
  assert.equal((await s.call('GET', '/api/tasks')).json.tasks.length, 0, 'the one-shot chat task is hidden and removed');
  assert.equal((await s.call('GET', '/api/state')).json.tasks.length, 0);

  const firstAsk = s.requests.find((body) => JSON.stringify(body.messages || []).includes('CHECKFILE please'));
  assert.ok(firstAsk, 'the model was asked');
  assert.ok(Array.isArray(firstAsk.tools) && firstAsk.tools.some((tool) => tool.function.name === 'read_file'), 'the agent tools are offered');
  assert.match(firstAsk.messages[0].content, /Skills you were given: Desktop VM, Files\./);
  assert.match(firstAsk.messages[0].content, /If a tool call is refused or a permission blocks it/);
  assert.match(firstAsk.messages[1].content, /Owner's new message:\nCHECKFILE please/);

  // The next message carries the earlier conversation as context.
  const second = await s.sayAgent(agentId, 'what next?');
  assert.equal(second.status, 200);
  const done2 = await s.waitChat(`/api/agents/${agentId}/chat`, (messages, { busy }) => messages.length === 4 && !busy);
  assert.equal(done2.chat.messages[3].content, 'echo: what next?');
  const secondAsk = [...s.requests].reverse().find((body) => JSON.stringify(body.messages || []).includes('what next?'));
  assert.match(secondAsk.messages[1].content, /Earlier in this chat:/);
  assert.match(secondAsk.messages[1].content, /Owner: CHECKFILE please/);
  assert.match(secondAsk.messages[1].content, /Reader: I read: alpha-file/);
  const list = await s.call('GET', '/api/dock/chats');
  const summary = list.json.agentChats.find((entry) => entry.agentId === agentId);
  assert.equal(summary.count, 4);
  assert.equal(summary.busy, false);
});

test('chat actions: a missing skill is named in the prompt and a refused tool is reported honestly', async (t) => {
  const s = await setup(t);
  const agentId = await s.agent({ name: 'Limited', skills: ['ask'] });
  const said = await s.sayAgent(agentId, 'MISSING tool please');
  assert.equal(said.status, 200, JSON.stringify(said.json));
  const done = await s.waitChat(`/api/agents/${agentId}/chat`, (messages, { busy }) => messages.length === 2 && !busy);
  assert.match(done.chat.messages[1].content, /Tool refused:.*Files skill is switched off/);
  assert.match(done.chat.messages[1].content, /under Skills/);

  const ask = s.requests.find((body) => JSON.stringify(body.messages || []).includes('MISSING tool please'));
  assert.ok(ask, 'the model was asked');
  const names = (ask.tools || []).map((tool) => tool.function.name);
  assert.ok(!names.includes('read_file'), 'a tool from a closed skill is not offered');
  assert.ok(names.includes('ask_user'), 'the granted skill is offered');
  assert.match(ask.messages[0].content, /Skills you were given: Desktop VM, Ask the user\./);
  assert.match(ask.messages[0].content, /Not given to you: [^\n]*Files/);
  assert.match(ask.messages[0].content, /tell the user plainly which skill is missing/);

  const run = await s.runOf(said.json.run_id);
  assert.equal(run.status, 'completed');
  const refused = run.steps.find((step) => step.type === 'tool' && step.tool === 'read_file');
  assert.equal(refused.result.ok, false);
  assert.match(refused.result.error, /Files skill is switched off/);
});

test('chat actions: approval pauses the chat run and approving continues it', async (t) => {
  const s = await setup(t);
  const agentId = await s.agent({ name: 'Writer', skills: ['files'] });
  const said = await s.sayAgent(agentId, 'APPROVE write please');
  assert.equal(said.status, 200, JSON.stringify(said.json));
  const waiting = await s.waitRun(said.json.run_id, (run) => run.status === 'waiting_approval' && run.pendingApproval, 'approval');
  assert.equal(waiting.pendingApproval.permissionAction, 'write_host');
  assert.equal(fs.existsSync(s.hostWrite), false, 'the write waits for approval');

  const during = await s.call('GET', `/api/agents/${agentId}/chat`);
  assert.equal(during.json.busy, true);
  assert.equal(during.json.run.pendingApproval.id, waiting.pendingApproval.id);
  assert.equal((await s.sayAgent(agentId, 'another message')).status, 409, 'a busy chat refuses a second message');
  assert.equal((await s.call('GET', '/api/tasks')).json.tasks.length, 0, 'the hidden chat task is not listed');

  const approved = await s.call('POST', `/api/runs/${said.json.run_id}/approval`, { approve: true });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const done = await s.waitChat(`/api/agents/${agentId}/chat`, (messages, { busy }) => messages.length === 2 && !busy);
  assert.equal(done.chat.messages[1].content, 'Write ok: yes');
  assert.equal(fs.readFileSync(s.hostWrite, 'utf8'), 'approved!');
  const run = await s.runOf(said.json.run_id);
  assert.equal(run.status, 'completed');
  assert.equal(run.pendingApproval, null);
});

test('chat actions: ask_user pauses the chat run and the answer continues it', async (t) => {
  const s = await setup(t);
  const agentId = await s.agent({ name: 'Asker', skills: ['ask'] });
  const said = await s.sayAgent(agentId, 'ASKME now');
  assert.equal(said.status, 200, JSON.stringify(said.json));
  const waiting = await s.waitRun(said.json.run_id, (run) => run.status === 'awaiting_input' && run.pendingQuestion, 'question');
  assert.equal(waiting.pendingQuestion.question, 'Pick a flavour');
  const during = await s.call('GET', `/api/agents/${agentId}/chat`);
  assert.equal(during.json.busy, true);
  assert.equal(during.json.run.pendingQuestion.id, waiting.pendingQuestion.id);

  const answered = await s.call('POST', `/api/runs/${said.json.run_id}/answer`, { answer: 'A' });
  assert.equal(answered.status, 200, JSON.stringify(answered.json));
  const done = await s.waitChat(`/api/agents/${agentId}/chat`, (messages, { busy }) => messages.length === 2 && !busy);
  assert.equal(done.chat.messages[1].content, 'You picked A');
  const run = await s.runOf(said.json.run_id);
  assert.equal(run.status, 'completed');
  assert.ok(run.steps.some((step) => step.type === 'tool' && step.tool === 'ask_user' && step.result?.answer === 'A'));
});

test('chat actions: busy, cancel, delete, failure and start errors leave the chat consistent', async (t) => {
  const s = await setup(t);
  assert.equal((await s.call('PATCH', '/api/settings', { maxConcurrentRuns: 0 })).status, 200);
  const agentId = await s.agent({ name: 'Slow', skills: ['ask'] });
  const slow = await s.dockChat(agentId, 'slow chat');
  const fast = await s.dockChat(agentId, 'fast chat');

  const first = await s.sayDock(slow, 'HOLD one');
  assert.equal(first.status, 200, JSON.stringify(first.json));
  await s.waitHeld();
  const list = await s.call('GET', '/api/dock/chats');
  assert.equal(list.json.chats.find((chat) => chat.id === slow).busy, true);
  assert.equal(list.json.chats.find((chat) => chat.id === fast).busy, false);
  assert.equal((await s.sayDock(slow, 'again')).status, 409, 'only the busy chat refuses a message');
  assert.equal((await s.call('GET', '/api/tasks')).json.tasks.length, 0, 'the hidden chat task is not listed');

  const quick = await s.sayDock(fast, 'quick');
  assert.equal(quick.status, 200, JSON.stringify(quick.json));
  const quickDone = await s.waitChat(`/api/dock/chats/${fast}`, (messages, { busy }) => messages.length === 2 && !busy);
  assert.equal(quickDone.chat.messages[1].content, 'echo: quick');
  const quickRun = await s.runOf(quick.json.run_id);
  assert.equal(quickRun.trigger, 'chat');
  assert.deepEqual(quickRun.chat, { kind: 'dock', chatId: fast });
  assert.ok(s.requests.some((body) => Array.isArray(body.tools) && body.tools.length), 'dock chat offers tools too');

  // Cancel a running chat: the reply says it stopped and the chat is free again.
  const cancelled = await s.call('POST', `/api/runs/${first.json.run_id}/cancel`, {});
  assert.equal(cancelled.status, 202, JSON.stringify(cancelled.json));
  s.held.shift()();
  const stopped = await s.waitChat(`/api/dock/chats/${slow}`, (messages, { busy }) => messages.length === 2 && !busy);
  assert.equal(stopped.chat.messages[1].role, 'assistant');
  assert.equal(stopped.chat.messages[1].error, true);
  assert.match(stopped.chat.messages[1].content, /^Stopped:/);
  assert.equal((await s.runOf(first.json.run_id)).status, 'cancelled');

  // Deleting a chat while its run is active drops the late reply without crashing.
  const doomed = await s.sayDock(slow, 'HOLD two');
  assert.equal(doomed.status, 200, JSON.stringify(doomed.json));
  await s.waitHeld();
  assert.equal((await s.call('DELETE', `/api/dock/chats/${slow}`)).status, 200);
  s.held.shift()();
  const doomedRun = await s.waitRun(doomed.json.run_id, (run) => run.status === 'completed', 'deleted chat run');
  assert.equal(doomedRun.status, 'completed');
  assert.equal((await s.call('GET', `/api/dock/chats/${slow}`)).status, 404);
  assert.equal((await s.call('GET', '/api/dock/chats')).json.chats.some((chat) => chat.id === slow), false);

  // A model failure becomes an error reply in the chat, not a stuck spinner.
  const failed = await s.sayDock(fast, 'FAILNOW');
  assert.equal(failed.status, 200, JSON.stringify(failed.json));
  const failedChat = await s.waitChat(`/api/dock/chats/${fast}`, (messages, { busy }) => messages.length === 4 && !busy);
  const last = failedChat.chat.messages[3];
  assert.equal(last.role, 'assistant');
  assert.equal(last.error, true);
  assert.match(last.content, /The run failed:.*model exploded/);
  assert.equal((await s.runOf(failed.json.run_id)).status, 'failed');

  // A startRun failure (daily token cap) leaves the chat exactly as it was.
  const quotaAgent = await s.agent({ name: 'Quota', skills: ['ask'], dailyTokens: 1 });
  const ok = await s.sayAgent(quotaAgent, 'first');
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  await s.waitChat(`/api/agents/${quotaAgent}/chat`, (messages, { busy }) => messages.length === 2 && !busy);
  const before = (await s.call('GET', `/api/agents/${quotaAgent}/chat`)).json.chat.messages;
  const refused = await s.sayAgent(quotaAgent, 'second');
  assert.equal(refused.status, 429, JSON.stringify(refused.json));
  assert.match(refused.json.error, /daily tokens/);
  const after = (await s.call('GET', `/api/agents/${quotaAgent}/chat`)).json.chat.messages;
  assert.deepEqual(after, before, 'a refused start leaves the chat unchanged');
  const quotaRuns = (await s.call('GET', '/api/state')).json.runs.filter((run) => run.agentId === quotaAgent);
  assert.equal(quotaRuns.length, 1, 'no run was created for the refused message');
  assert.equal((await s.call('GET', '/api/tasks')).json.tasks.length, 0);

  // Codex and OpenCode agents still have no chat.
  const cliAgent = await s.agent({ name: 'CLI', provider: 'codex', model: '', skills: ['ask'] });
  const cli = await s.sayAgent(cliAgent, 'hello');
  assert.equal(cli.status, 400, JSON.stringify(cli.json));
  assert.match(cli.json.error, /run through their own CLI/);
  assert.deepEqual((await s.call('GET', `/api/agents/${cliAgent}/chat`)).json.chat.messages, []);
});
