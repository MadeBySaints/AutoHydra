import http from 'node:http';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createBridge, normalizeModelRow } from './server.mjs';

const TOKEN = 'test-bridge-token';
const seen = [];
let upstream;
let upstreamBase;
let bridgeServer;
let bridgeBase;

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

before(async () => {
  upstream = http.createServer((req, res) => {
    if (req.url === '/models') {
      json(res, 200, {
        object: 'list',
        data: [
          { id: 'stream-model', owned_by: 'freebuff', capabilities: { chat: true, streaming: true, toolCalls: true } },
          { id: 'plain-model', owned_by: 'freebuff', capabilities: { chat: true, streaming: false, toolCalls: true } },
          { id: 'picky-stream-model', owned_by: 'freebuff', capabilities: { chat: true, streaming: true, toolCalls: false } },
          { id: 'no-tool-model', owned_by: 'freebuff', capabilities: { chat: true, streaming: true, toolCalls: false } },
        ],
      });
      return;
    }

    if (req.url !== '/chat/completions') {
      json(res, 404, { error: { message: 'not found' } });
      return;
    }

    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const payload = JSON.parse(raw);
      seen.push({ authorization: req.headers.authorization, payload });

      if (payload.model === 'picky-stream-model' && 'stream_options' in payload) {
        json(res, 400, {
          error: { message: "Unsupported parameter: 'stream_options' is not supported with this model." },
        });
        return;
      }

      if (payload.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }

      json(res, 200, {
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: 1,
        model: payload.model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: 'hello',
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'ping', arguments: '{"a":1}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      });
    });
  });
  upstreamBase = `http://127.0.0.1:${await listen(upstream)}`;

  const bridge = createBridge({
    upstreamBase,
    apiKey: 'fb_test_key',
    bridgeToken: TOKEN,
    logger: { info() {}, warn() {} },
  });
  bridgeServer = http.createServer((req, res) => {
    bridge.handler(req, res).catch((err) => json(res, 500, { error: { message: err.message } }));
  });
  bridgeBase = `http://127.0.0.1:${await listen(bridgeServer)}`;
});

after(async () => {
  await new Promise((resolve) => bridgeServer.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
});

function chat(body, token = TOKEN) {
  return fetch(`${bridgeBase}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

test('catalog translates Freebuff capabilities into the fields StarNet reads', async () => {
  const res = await fetch(`${bridgeBase}/v1/models`);
  assert.equal(res.status, 200);
  const body = await res.json();
  const byId = Object.fromEntries(body.data.map((row) => [row.id, row]));

  assert.equal(byId['stream-model'].supportsTools, true);
  assert.deepEqual(byId['stream-model'].supported_parameters, ['tools']);
  assert.equal(byId['plain-model'].capabilities.streaming, false);
  assert.equal(byId['no-tool-model'].supportsTools, false);
  assert.deepEqual(byId['no-tool-model'].supported_parameters, []);
});

test('normalization drops nameless rows and defaults unknown streaming to true', () => {
  assert.equal(normalizeModelRow({}), null);
  const row = normalizeModelRow({ id: 'sparse' });
  assert.equal(row.capabilities.streaming, true);
  assert.equal(row.supportsTools, false);
});

test('a non-streaming model asked to stream is replayed as SSE', async () => {
  const res = await chat({
    model: 'plain-model',
    stream: true,
    stream_options: { include_usage: true },
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const text = await res.text();

  assert.match(text, /^data: /);
  assert.match(text, /"tool_calls"/);
  assert.match(text, /"finish_reason":"tool_calls"/);
  assert.match(text, /"usage":\{"prompt_tokens":5/);
  assert.match(text, /data: \[DONE\]/);

  const sent = seen.filter((entry) => entry.payload.model === 'plain-model').at(-1).payload;
  assert.equal(sent.stream, false, 'upstream must be asked for one JSON reply');
  assert.equal('stream_options' in sent, false, 'stream_options must not reach a non-streaming call');
});

test('a rejected tuning parameter is dropped and the call retried', async () => {
  const res = await chat({
    model: 'picky-stream-model',
    stream: true,
    stream_options: { include_usage: true },
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /data: \[DONE\]/);

  const attempts = seen.filter((entry) => entry.payload.model === 'picky-stream-model');
  assert.equal(attempts.length, 2, 'expected one rejected call and one retry');
  assert.equal('stream_options' in attempts[0].payload, true);
  assert.equal('stream_options' in attempts[1].payload, false);
});

test('streaming replies pass through untouched', async () => {
  const res = await chat({
    model: 'stream-model',
    stream: true,
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /"content":"hi"/);
  assert.match(text, /data: \[DONE\]/);
});

test('non-streaming requests return the upstream JSON unchanged', async () => {
  const res = await chat({
    model: 'plain-model',
    stream: false,
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.choices[0].message.content, 'hello');
  assert.equal(body.usage.total_tokens, 8);
});

test('chat requires the bridge token, but health and models stay reachable', async () => {
  const denied = await chat({ model: 'stream-model', messages: [{ role: 'user', content: 'hi' }] }, '');
  assert.equal(denied.status, 401);

  const wrong = await chat({ model: 'stream-model', messages: [{ role: 'user', content: 'hi' }] }, 'nope');
  assert.equal(wrong.status, 401);

  assert.equal((await fetch(`${bridgeBase}/healthz`)).status, 200);
  assert.equal((await fetch(`${bridgeBase}/v1/models`)).status, 200);

  const allowed = await chat({ model: 'stream-model', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(allowed.status, 200);
});

test('the Freebuff key is sent upstream, never the bridge token', async () => {
  await chat({ model: 'stream-model', messages: [{ role: 'user', content: 'hi' }] });
  const last = seen.filter((entry) => entry.payload.model === 'stream-model').at(-1);
  assert.equal(last.authorization, 'Bearer fb_test_key');
});
