/** API smoke for 0.52.0: outgoing webhooks, Watch scripted conversations and step budgets. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function waitFor(check, timeoutMs, label) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      if (await check()) return;
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

test('0.52.0 API: webhooks are vaulted and signed, Watch talk is scripted and bounded, tasks own no step budget', async (t) => {
  const received = [];
  const receiver = await listen(async (req, res) => {
    const reqBody = await body(req);
    received.push({ url: req.url, headers: req.headers, body: reqBody });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-052-api-'));
  const authFile = path.join(dataDir, 'auth.json');
  const uiToken = 'test-ui-token';
  fs.writeFileSync(authFile, JSON.stringify({ ui: uiToken, vm: 'test-vm-token' }));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: dataDir,
      PLATFORM_WORKSPACES_ROOT: path.join(dataDir, 'default-workspaces'),
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      PLATFORM_NO_VM: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      AUTOHYDRA_AUTH_FILE: authFile,
      VM_API_URL: 'http://127.0.0.1:1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const childLogs = [];
  child.stderr.on('data', (chunk) => childLogs.push(String(chunk)));
  child.stdout.on('data', (chunk) => childLogs.push(String(chunk)));
  t.after(async () => {
    child.kill();
    await new Promise((resolve) => receiver.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  const call = async (pathname, payload, method = 'POST') => {
    const res = await fetch(base + pathname, {
      method,
      headers: {
        'x-autohydra-token': uiToken,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };
  try {
    await waitFor(async () => (await call('/api/state', undefined, 'GET')).status === 200, 15000, 'platform boot');
  } catch (error) {
    throw new Error(`${error.message}\nchild exit=${child.exitCode}\n${childLogs.join('').slice(-1200)}`);
  }

  const state = (await call('/api/state', undefined, 'GET')).json;
  const office = state.offices[0];
  assert.ok(office, 'an office exists');
  const studioDir = path.join(dataDir, 'host-studio');
  fs.mkdirSync(studioDir, { recursive: true });
  const studio = await call('/api/workspaces', { name: 'Life Studio', officeId: office.id, hostPath: studioDir });
  assert.equal(studio.status, 201, JSON.stringify(studio.json));
  const makeAgent = async (name) => {
    const made = await call('/api/agents', {
      name, provider: 'local', model: 'fake-local', scope: 'workspace', workspaceId: studio.json.workspace.id,
      instructions: `You are ${name}, a careful helper.`,
    });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return made.json.agent;
  };
  const ada = await makeAgent('Ada');
  const bo = await makeAgent('Bo');
  assert.equal(ada.maxSteps, 500, 'a new agent defaults to a 500 step budget');
  assert.equal(ada.instructions, 'You are Ada, a careful helper.');

  const taskRes = await call('/api/tasks', { name: 'Ping', goal: 'Do a small thing', agentId: ada.id, maxSteps: 77 });
  assert.equal(taskRes.status, 201, JSON.stringify(taskRes.json));
  assert.equal(taskRes.json.task.maxSteps, undefined, 'a task never stores a step budget');

  // Watch life: summon two agents, enable scripted conversations, talk now.
  const savedLife = await call(`/api/offices/${office.id}/life`, {
    summoned: [ada.id, bo.id],
    positions: { [ada.id]: { u: 1, v: 1 }, [bo.id]: { u: 2, v: 1 } },
    sprites: {},
    settings: { talkEnabled: true, model: '', dailyTokens: 20000 },
  }, 'PUT');
  assert.equal(savedLife.status, 200, JSON.stringify(savedLife.json));
  assert.equal(savedLife.json.life.settings.talkEnabled, true);
  assert.equal(savedLife.json.life.settings.model, '');
  const talk = await call(`/api/offices/${office.id}/life/talk`, {});
  assert.equal(talk.status, 200, JSON.stringify(talk.json));
  assert.equal(talk.json.conversation.source, 'scripted');
  assert.ok(talk.json.conversation.transcript.length >= 4 && talk.json.conversation.transcript.length <= 8);
  assert.ok(talk.json.conversation.transcript.every((line) => line.text.length <= 280));
  assert.equal(talk.json.conversation.tokens, 0);
  const talkAgain = await call(`/api/offices/${office.id}/life/talk`, {});
  assert.equal(talkAgain.status, 200, JSON.stringify(talkAgain.json));
  const life = (await call(`/api/offices/${office.id}/life`, undefined, 'GET')).json.life;
  assert.equal(life.conversations.length, 2);
  assert.equal(life.usage.tokens, 0);
  assert.ok(life.agents[ada.id].counts.conversations >= 2);
  const stateAfter = (await call('/api/state', undefined, 'GET')).json;
  assert.equal('life' in stateAfter, false, 'life data stays out of /api/state');
  const one = life.conversations[0].id;
  assert.equal((await call(`/api/offices/${office.id}/life/conversations/${one}`, undefined, 'DELETE')).status, 200);
  assert.equal((await call(`/api/offices/${office.id}/life/conversations`, undefined, 'DELETE')).json.life.conversations.length, 0);

  // Webhooks: local receiver with allowLocal, signed body, vault-only URL/secret.
  const hook = await call('/api/webhooks', {
    name: 'Local test', format: 'autohydra', events: ['webhook.test', 'task.created'],
    url: `http://127.0.0.1:${receiver.address().port}/hook`, secret: 'super-secret-test-key-123', allowLocal: true,
  });
  assert.equal(hook.status, 201, JSON.stringify(hook.json));
  assert.equal(hook.json.webhook.host, '127.0.0.1');
  const listed = await call('/api/webhooks', undefined, 'GET');
  assert.equal(listed.status, 200);
  assert.doesNotMatch(JSON.stringify(listed.json), /super-secret-test-key-123/);
  assert.doesNotMatch(JSON.stringify(listed.json), /\/hook/);
  const tested = await call(`/api/webhooks/${hook.json.webhook.id}/test`, {});
  assert.equal(tested.status, 200, JSON.stringify(tested.json));
  assert.equal(tested.json.delivery.ok, true);
  await waitFor(() => received.some((row) => row.headers['x-autohydra-event'] === 'webhook.test'), 5000, 'test webhook delivery');
  const testRow = received.find((row) => row.headers['x-autohydra-event'] === 'webhook.test');
  const expected = 'sha256=' + crypto.createHmac('sha256', 'super-secret-test-key-123').update(testRow.body, 'utf8').digest('hex');
  assert.equal(testRow.headers['x-autohydra-signature'], expected, 'signature covers the raw body');
  const envelope = JSON.parse(testRow.body);
  assert.equal(envelope.event, 'webhook.test');
  assert.equal(envelope.run.id, '');
  assert.ok(envelope.task && envelope.agent, 'envelope carries the shared shape');

  const created = await call(`/api/webhooks`, {
    name: 'Draft bad', format: 'autohydra', events: ['webhook.test'], url: 'http://example.com/hook',
  });
  assert.equal(created.status, 400, 'plain HTTP outside loopback is refused');

  // Create a task through the API and wait for the subscribed task.created event.
  const createdTask = await call('/api/tasks', { name: 'Notify me', goal: 'Trigger a webhook', agentId: bo.id });
  assert.equal(createdTask.status, 201, JSON.stringify(createdTask.json));
  await waitFor(() => received.some((row) => row.headers['x-autohydra-event'] === 'task.created'), 5000, 'task.created delivery');
  const taskEvent = JSON.parse(received.find((row) => row.headers['x-autohydra-event'] === 'task.created').body);
  assert.equal(taskEvent.task.name, 'Notify me');

  const log = (await call('/api/webhooks', undefined, 'GET')).json.deliveries;
  assert.ok(log.length >= 2);
  assert.equal(log[0].webhookId, hook.json.webhook.id);
  const rawStore = fs.readFileSync(path.join(dataDir, 'platform.json'), 'utf8');
  assert.doesNotMatch(rawStore, /super-secret-test-key-123/, 'the signing secret is never in platform.json');
  assert.doesNotMatch(rawStore, /\/hook/, 'the webhook URL is never in platform.json');
  assert.equal((await call(`/api/webhooks/${hook.json.webhook.id}`, undefined, 'DELETE')).status, 200);
  assert.equal((await call('/api/webhooks', undefined, 'GET')).json.webhooks.length, 0);
});
