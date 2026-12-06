import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mergeEntry, removeEntry, serverEntry } from './register.mjs';

const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));
const KEY = 'test-key-0123456789abcdef';

function startFakeStation({ key = KEY, legacy = false } = {}) {
  const runs = new Map();
  let counter = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (code, obj) => {
      if (res.writableEnded) return;
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const readBody = async () => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      return raw ? JSON.parse(raw) : {};
    };

    (async () => {
      if (url.pathname === '/health') {
        return send(200, { status: 'ok', platform: 'starnet-agent', version: '9.9.9' });
      }
      if (legacy) {
        // An older build: the station itself is fine, /v1 simply does not exist.
        return send(404, { error: { message: 'Not found' } });
      }
      if (!key) {
        return send(403, {
          error: { message: 'The StarNet /v1 API is disabled.', code: 'api_disabled' },
        });
      }
      if (req.headers.authorization !== `Bearer ${key}`) {
        return send(401, { error: { message: 'Invalid API key', code: 'invalid_api_key' } });
      }
      if (url.pathname === '/v1/capabilities') {
        return send(200, {
          object: 'starnet.capabilities',
          version: '9.9.9',
          streaming: true,
          surface: 'autonomous',
          max_concurrent_runs: 0,
          session_continuity_header: 'X-StarNet-Session-Id',
        });
      }
      if (url.pathname === '/v1/models') {
        return send(200, {
          object: 'list',
          data: [{ id: 'starnet-agent' }, { id: 'agent' }, { id: 'researcher', name: 'Researcher' }],
        });
      }
      if (url.pathname === '/v1/runs' && req.method === 'POST') {
        const body = await readBody();
        const id = `run_${++counter}`;
        const session = String(req.headers['x-starnet-session-id'] || '');
        const task = String(body.input || '');
        if (task.includes('explode')) {
          runs.set(id, {
            run_id: id,
            status: 'failed',
            output: 'partial output',
            error: 'tool blew up',
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
            session_id: session || id,
            model: body.model,
          });
        } else {
          runs.set(id, {
            run_id: id,
            status: 'completed',
            output: `done: ${task}`,
            usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 },
            session_id: session || id,
            model: body.model,
          });
        }
        return send(202, { run_id: id, status: 'started' });
      }
      const match = url.pathname.match(/^\/v1\/runs\/([^/]+)(\/stop)?$/);
      if (match) {
        const run = runs.get(decodeURIComponent(match[1]));
        if (!run) return send(404, { error: { message: 'Run not found', code: 'run_not_found' } });
        if (match[2]) {
          run.status = 'cancelled';
          return send(200, { run_id: run.run_id, status: 'stopping' });
        }
        return send(200, { object: 'starnet.run', ...run, created_at: 1, updated_at: 2 });
      }
      return send(404, { error: { message: 'Unknown endpoint', code: 'not_found' } });
    })().catch((e) => send(500, { error: { message: String(e) } }));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, runs });
    });
  });
}

function startMcp(env) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += String(d);
  });

  const pending = new Map();
  let nextId = 1;

  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    clearTimeout(waiter.timer);
    waiter.resolve(msg);
  });

  child.on('exit', (code) => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`MCP server exited with ${code}. stderr:\n${stderr}`));
    }
    pending.clear();
  });

  function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}. stderr:\n${stderr}`));
      }, 8000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async function tool(name, args) {
    const msg = await request('tools/call', { name, arguments: args || {} });
    const text = (msg.result && msg.result.content && msg.result.content[0] && msg.result.content[0].text) || '';
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { isError: !!(msg.result && msg.result.isError), json, text, raw: msg };
  }

  return {
    request,
    notify,
    tool,
    stderr: () => stderr,
    async close() {
      child.stdin.end();
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    },
  };
}


test('initialize negotiates a protocol version and advertises tools', async () => {
  const station = await startFakeStation();
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const res = await mcp.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    assert.equal(res.result.protocolVersion, '2025-06-18');
    assert.equal(res.result.serverInfo.name, 'starnet-mcp');
    assert.ok(res.result.capabilities.tools);
    assert.match(res.result.instructions, /StarNet station/);
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('tools/list exposes the five StarNet tools', async () => {
  const station = await startFakeStation();
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const res = await mcp.request('tools/list', {});
    const names = res.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'starnet_agents',
      'starnet_run',
      'starnet_run_status',
      'starnet_status',
      'starnet_stop',
    ]);
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('starnet_status reports a live station with the API enabled', async () => {
  const station = await startFakeStation();
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const out = await mcp.tool('starnet_status', {});
    assert.equal(out.isError, false);
    assert.equal(out.json.online, true);
    assert.equal(out.json.version, '9.9.9');
    assert.equal(out.json.api.enabled, true);
    assert.equal(out.json.api.surface, 'autonomous');
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('starnet_run completes a run and returns its output and usage', async () => {
  const station = await startFakeStation();
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const out = await mcp.tool('starnet_run', { task: 'inspect the repo', session: 'sess-1' });
    assert.equal(out.isError, false);
    assert.equal(out.json.status, 'completed');
    assert.match(out.json.output, /done: inspect the repo/);
    assert.equal(out.json.usage.total_tokens, 11);
    assert.equal(out.json.session_id, 'sess-1');

    const status = await mcp.tool('starnet_run_status', { run_id: out.json.run_id });
    assert.equal(status.isError, false);
    assert.equal(status.json.status, 'completed');
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('a failed run is reported as a tool error with the station error', async () => {
  const station = await startFakeStation();
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const out = await mcp.tool('starnet_run', { task: 'explode please' });
    assert.equal(out.isError, true);
    assert.equal(out.json.status, 'failed');
    assert.match(out.json.error, /tool blew up/);
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('starnet_agents lists what the station exposes', async () => {
  const station = await startFakeStation();
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const out = await mcp.tool('starnet_agents', {});
    assert.equal(out.isError, false);
    assert.equal(out.json.count, 3);
    assert.deepEqual(
      out.json.agents.map((a) => a.id),
      ['starnet-agent', 'agent', 'researcher']
    );
    assert.equal(out.json.default, 'starnet-agent');
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('a disabled /v1 explains how to enable it', async () => {
  const station = await startFakeStation({ key: '' });
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const status = await mcp.tool('starnet_status', {});
    assert.equal(status.isError, true);
    assert.equal(status.json.online, true);
    assert.equal(status.json.api.code, 'api_disabled');
    assert.match(status.json.hint, /STARNET_API_KEY/);

    const run = await mcp.tool('starnet_run', { task: 'anything' });
    assert.equal(run.isError, true);
    assert.match(run.json.error, /disabled/);
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('an older build without /v1 says so instead of blaming a swept run id', async () => {
  const station = await startFakeStation({ legacy: true });
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const status = await mcp.tool('starnet_status', {});
    assert.equal(status.isError, true);
    assert.equal(status.json.online, true);
    assert.match(status.json.error, /external \/v1 API/);
    assert.match(status.json.error, /\/v1\/capabilities/);
    assert.match(status.json.hint, /update StarNet/i);
    assert.doesNotMatch(status.json.hint, /one hour|swept/);

    const run = await mcp.tool('starnet_run', { task: 'anything' });
    assert.equal(run.isError, true);
    assert.match(run.json.error, /external \/v1 API/);
    assert.doesNotMatch(run.json.hint || '', /one hour|swept/);
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('a real unknown run id still gets the swept-run hint', async () => {
  const station = await startFakeStation();
  const mcp = startMcp({
    STARNET_URL: `http://127.0.0.1:${station.port}`,
    STARNET_API_KEY: KEY,
    STARNET_POLL_MS: '25',
  });
  try {
    const out = await mcp.tool('starnet_run_status', { run_id: 'run_missing' });
    assert.equal(out.isError, true);
    assert.equal(out.json.code, 'run_not_found');
    assert.match(out.json.hint, /one hour/);
  } finally {
    await mcp.close();
    station.server.close();
  }
});

test('register merges into an existing config without dropping other servers', () => {
  const before = { mcpServers: { other: { command: 'other-bin' } }, otherTop: 1 };
  const merged = mergeEntry(before, 'starnet', serverEntry('C:\\work\\server.mjs'));
  assert.deepEqual(merged.mcpServers.other, { command: 'other-bin' });
  assert.deepEqual(merged.mcpServers.starnet, {
    command: 'node',
    args: ['C:/work/server.mjs'],
  });
  assert.equal(merged.otherTop, 1);
  assert.deepEqual(removeEntry(merged, 'starnet').mcpServers, { other: { command: 'other-bin' } });
  assert.deepEqual(before.mcpServers.starnet, undefined, 'input is not mutated');
});

