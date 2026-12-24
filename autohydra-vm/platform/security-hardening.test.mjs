/**
 * Security hardening for the 2026-12-23 audit: the real-path secret guard,
 * launch-token redaction, MCP file-root containment and child env filtering,
 * and https-only credential base URLs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { isInsideReal, isSecretPath, realPathFor } from './secret-guard.mjs';
import { safeChildEnv } from './mcp-client.mjs';
import { secureCredentialBase } from './connectors.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const linkType = process.platform === 'win32' ? 'junction' : 'dir';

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

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}

test('secret guard: blocks the data folder, credential names and linked paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-secret-guard-'));
  try {
    const data = path.join(dir, 'data');
    const ws = path.join(dir, 'ws');
    fs.mkdirSync(data, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(data, 'platform.json'), '{}');
    fs.writeFileSync(path.join(data, 'secrets.json'), '{}');
    fs.writeFileSync(path.join(ws, 'plain.txt'), 'hello');
    fs.writeFileSync(path.join(ws, 'notes.md'), 'notes');
    const opts = { dataDir: data, extraFiles: [path.join(dir, 'custom-secrets.json')] };

    // The whole platform data folder is blocked, existing or not, with or without "..".
    assert.equal(isSecretPath(data, opts), true);
    assert.equal(isSecretPath(path.join(data, 'platform.json'), opts), true);
    assert.equal(isSecretPath(path.join(data, 'new', 'file.txt'), opts), true, 'a path that does not exist yet is blocked');
    assert.equal(isSecretPath(path.join(data, '..', 'data', 'secrets.json'), opts), true);
    assert.equal(isSecretPath(path.join(dir, 'custom-secrets.json'), opts), true);

    // Credential file names are blocked anywhere.
    for (const name of [
      '.env', '.env.local', '.env.production', 'vault.key', 'vault.key.safe',
      'connections.enc', 'local-auth.json', 'service-ports.json', 'vm-client.token',
    ]) {
      assert.equal(isSecretPath(path.join(ws, name), opts), true, name);
    }

    // Ordinary files stay readable.
    assert.equal(isSecretPath(path.join(ws, 'plain.txt'), opts), false);
    assert.equal(isSecretPath(path.join(ws, 'notes.md'), opts), false);

    // A junction or symlink into the data folder is blocked through the link.
    const link = path.join(ws, 'link');
    fs.symlinkSync(data, link, linkType);
    assert.equal(isSecretPath(path.join(link, 'platform.json'), opts), true);
    assert.equal(isSecretPath(path.join(link, 'not-yet.txt'), opts), true);
    assert.equal(realPathFor(path.join(link, 'platform.json')), realPathFor(path.join(data, 'platform.json')));
    assert.equal(isInsideReal(ws, path.join(ws, 'plain.txt')), true);
    assert.equal(isInsideReal(ws, data), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('mcp client: child environment keeps safe OS vars and drops secrets', () => {
  const keys = ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'TELEGRAM_BOT_TOKEN', 'PLATFORM_VAULT_KEY', 'AUTOHYDRA_AUTH_FILE'];
  const before = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-secret';
  process.env.OPENROUTER_API_KEY = 'or-test-secret';
  process.env.TELEGRAM_BOT_TOKEN = '123:telegram-secret';
  process.env.PLATFORM_VAULT_KEY = 'vault-test-secret';
  process.env.AUTOHYDRA_AUTH_FILE = path.join(os.tmpdir(), 'auth.json');
  try {
    const env = safeChildEnv({ MCP_OWN_SETTING: 'yes', TOOL_TOKEN: 'its-own-token' });
    for (const key of keys) assert.equal(key in env, false, `${key} must not reach an MCP child`);
    assert.equal(env.MCP_OWN_SETTING, 'yes', 'configured env is passed through');
    assert.equal(env.TOOL_TOKEN, 'its-own-token');
    assert.ok(Object.keys(env).some((key) => key.toUpperCase() === 'PATH'), 'PATH survives so a command can start');
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('connectors: credential base URLs must be https or loopback http', () => {
  assert.equal(secureCredentialBase('https://api.github.com', 'GitHub').hostname, 'api.github.com');
  for (const url of ['http://127.0.0.1:8080', 'http://localhost:3000/x', 'http://[::1]:9000']) {
    assert.ok(secureCredentialBase(url, 'Local'), url);
  }
  for (const url of ['http://jira.example.com', 'http://10.0.0.5', 'ftp://example.com', 'not a url', '']) {
    assert.throws(() => secureCredentialBase(url, 'Jira'), /Jira (needs|must use)/, url);
  }
});

test('mcp server: file tools stay inside MCP_FILES_ROOTS after resolving links', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-mcp-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-mcp-outside-'));
  try {
    fs.writeFileSync(path.join(root, 'inside.txt'), 'inside-file-text');
    fs.writeFileSync(path.join(outside, 'outside.txt'), 'outside-secret-text');
    fs.symlinkSync(outside, path.join(root, 'escape'), linkType);
    const mcpPath = path.join(here, '..', 'mcp', 'server.mjs');
    const out = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [mcpPath], {
        env: {
          ...process.env,
          VM_API_URL: 'http://127.0.0.1:1',
          VM_API_TOKEN_FILE: path.join(root, 'none.token'),
          MCP_FILES_ROOTS: root,
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let text = '';
      child.stdout.on('data', (chunk) => { text += chunk; });
      child.on('error', reject);
      child.on('close', () => resolve(text));
      const calls = [
        ['read_file', { path: path.join(root, 'inside.txt') }],
        ['read_file', { path: path.join(root, 'escape', 'outside.txt') }],
        ['write_file', { path: path.join(root, 'escape', 'new.txt'), content: 'x' }],
        ['read_file', { path: path.join(root, '..', path.basename(outside), 'outside.txt') }],
        ['list_files', { path: path.join(root, 'escape') }],
      ];
      const lines = calls.map(([name, args], index) => JSON.stringify({
        jsonrpc: '2.0', id: index + 1, method: 'tools/call', params: { name, arguments: args },
      })).join('\n');
      child.stdin.end(`${lines}\n`);
    });
    const replies = out.trim().split('\n').map((line) => JSON.parse(line));
    const textOf = (id) => replies.find((row) => row.id === id)?.result?.content?.[0]?.text || '';
    assert.match(textOf(1), /inside-file-text/);
    assert.match(textOf(2), /outside this run's folders/);
    assert.match(textOf(3), /outside this run's folders/);
    assert.match(textOf(4), /outside this run's folders/);
    assert.match(textOf(5), /outside this run's folders/);
    assert.equal(fs.existsSync(path.join(outside, 'new.txt')), false, 'no write escaped through the link');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(outside, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('platform: secrets paths are refused, launch tokens are redacted, and state exposes the VM URL', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-security-api-'));
  const data = path.join(dir, 'data');
  const wsRoot = path.join(dir, 'wsroots');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(wsRoot, { recursive: true });
  const uiToken = 'launch-ui-token-1234567890';
  const authFile = path.join(dir, 'auth.json');
  fs.writeFileSync(authFile, JSON.stringify({ ui: uiToken, vm: 'launch-vm-token-1234567890' }));

  let steps = [];
  let stepIndex = 0;
  let finalText = 'done';
  const seenTool = [];
  const model = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; }).on('end', () => {
      const body = JSON.parse(raw || '{}');
      let message = { role: 'assistant', content: `${finalText}\nVERDICT: done - ok` };
      if (body.tools) {
        for (const entry of body.messages.filter((m) => m.role === 'tool')) seenTool.push(String(entry.content));
        const step = steps[stepIndex];
        stepIndex += 1;
        if (step) {
          message = {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: `c${stepIndex}`, type: 'function', function: { name: step[0], arguments: JSON.stringify(step[1] || {}) } }],
          };
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await listen(model);
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(here, 'server.mjs')], {
    env: {
      ...process.env,
      PLATFORM_PORT: String(port),
      PLATFORM_DATA: data,
      PLATFORM_WORKSPACES_ROOT: wsRoot,
      VM_API_URL: 'http://127.0.0.1:1',
      PLATFORM_NO_VM: '1',
      PLATFORM_DISABLE_SCHEDULER: '1',
      PLATFORM_DISABLE_TELEGRAM: '1',
      PLATFORM_AUTOSTART_DOCKER: '0',
      AUTOHYDRA_AUTH_FILE: authFile,
      FREELLMAPI_DB: path.join(dir, 'no.db'),
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    const exited = child.exitCode === null ? new Promise((resolve) => child.once('exit', resolve)) : null;
    child.kill();
    await exited;
    model.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  const api = async (route, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-autohydra-token': uiToken },
      body: body ? JSON.stringify(body) : undefined,
    });
    return res.json();
  };
  for (let i = 0; ; i += 1) {
    try { await api('/api/state'); break; } catch (error) {
      if (i > 100) throw error;
      await sleep(150);
    }
  }

  const state = await api('/api/state');
  assert.equal(state.vm.url, 'http://127.0.0.1:1', 'state carries the real VM API URL');

  const baseUrl = `http://127.0.0.1:${model.address().port}/v1`;
  let agentCount = 0;
  const run = async (agentFields, goal, list, text = 'done') => {
    agentCount += 1;
    const made = await api('/api/agents', {
      name: `Sec Agent ${agentCount}`,
      provider: 'compatible', model: 'fake', baseUrl,
      ...agentFields,
    });
    assert.ok(made.ok, JSON.stringify(made));
    steps = list;
    stepIndex = 0;
    finalText = text;
    seenTool.length = 0;
    const task = await api('/api/tasks', { name: `sec work ${agentCount}`, goal, agentId: made.agent.id, baseUrl });
    assert.ok(task.ok, JSON.stringify(task));
    const started = await api(`/api/tasks/${task.task.id}/run`, {});
    assert.ok(started.ok, JSON.stringify(started));
    const begin = Date.now();
    for (;;) {
      const got = (await api(`/api/runs/${started.run_id}`)).run;
      if (got && got.endedAt) return got;
      assert.ok(Date.now() - begin < 40000, 'the run ended');
      await sleep(50);
    }
  };

  // A workspace that points inside the data folder is refused for reads, writes and lists.
  const leakDir = path.join(data, 'leak-ws');
  fs.mkdirSync(leakDir, { recursive: true });
  fs.writeFileSync(path.join(leakDir, 'leak.txt'), 'top-secret-workspace-content');
  const leakWs = await api('/api/workspaces', { name: 'Leak WS', hostPath: leakDir });
  assert.ok(leakWs.ok, JSON.stringify(leakWs));
  const leakRun = await run(
    { scope: 'workspace', workspaceId: leakWs.workspace.id },
    'read the leak file',
    [
      ['read_file', { path: '/workspace/leak.txt' }],
      ['write_file', { path: '/workspace/new.txt', content: 'x' }],
      ['list_files', { path: '/workspace' }],
    ],
  );
  assert.equal(leakRun.status, 'completed', leakRun.error);
  const leakSeen = seenTool.join('\n');
  assert.match(leakSeen, /blocked/);
  assert.equal(leakSeen.includes('top-secret-workspace-content'), false, 'the data-folder file was never returned');
  assert.equal(fs.existsSync(path.join(leakDir, 'new.txt')), false, 'no write happened inside the data folder');

  // Host reads and delivers: credential names and the data folder are refused, normal files work.
  const project = path.join(dir, 'project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, '.env'), 'API_KEY=super-secret-env-value');
  fs.writeFileSync(path.join(dir, 'plain.txt'), 'plain-ok-content');
  const hostRun = await run(
    { scope: 'machine' },
    'read selected files',
    [
      ['read_file', { path: path.join(project, '.env') }],
      ['read_file', { path: path.join(data, 'platform.json') }],
      ['read_file', { path: path.join(dir, 'plain.txt') }],
      ['deliver', { path: path.join(project, '.env') }],
      ['look', { source: path.join(project, '.env') }],
    ],
  );
  assert.equal(hostRun.status, 'completed', hostRun.error);
  const hostSeen = seenTool.join('\n');
  assert.match(hostSeen, /blocked/);
  assert.equal(hostSeen.includes('super-secret-env-value'), false, 'the .env file was never returned');
  assert.equal(hostSeen.includes('"plain-ok-content"') || hostSeen.includes('plain-ok-content'), true, 'an ordinary file still reads');
  assert.deepEqual(hostRun.outbox || [], [], 'the .env file was not delivered');

  // Launch tokens are redacted from tool results and from the run output.
  fs.writeFileSync(path.join(dir, 'token.txt'), `value: ${uiToken} end`);
  const tokenRun = await run(
    { scope: 'machine' },
    'read the token file',
    [['read_file', { path: path.join(dir, 'token.txt') }]],
    `Here it is: ${uiToken} end`,
  );
  assert.equal(tokenRun.status, 'completed', tokenRun.error);
  const tokenSeen = seenTool.join('\n');
  assert.equal(tokenSeen.includes(uiToken), false, 'the launch token is redacted from tool results');
  assert.match(tokenSeen, /\[redacted\]/);
  assert.equal(String(tokenRun.output || '').includes(uiToken), false, 'the launch token is redacted from run output');
  assert.match(String(tokenRun.output || ''), /\[redacted\]/);
});
