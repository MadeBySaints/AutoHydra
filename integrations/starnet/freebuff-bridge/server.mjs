#!/usr/bin/env node
/**
 * StarNet -> Freebuff bridge.
 *
 * StarNet's CUSTOM provider speaks the OpenAI chat-completions wire. Freebuff's
 * Developer API is also OpenAI-compatible, but its catalog marks most models
 * `streaming: false` while StarNet always asks for a stream. This bridge:
 *
 *   - serves GET  /v1/models with Freebuff's live catalog, translated into the
 *     fields StarNet actually reads (`supportsTools`, `supported_parameters`);
 *   - proxies POST /v1/chat/completions to Freebuff with the Developer API key;
 *   - replays a non-streamed reply as a valid SSE stream, including tool calls;
 *   - drops endpoint-specific tuning parameters the upstream rejects, then retries;
 *   - keeps the Freebuff key out of StarNet's configuration entirely.
 *
 * It deliberately does NOT imitate Freebuff's CLI/Desktop client markers. The
 * free tier is gated to Freebuff's own clients; this bridge only uses the
 * supported Developer API key.
 */
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadDotEnv } from './env.mjs';

export const VERSION = '1.0.0';
export const DEFAULT_UPSTREAM = 'https://freebuff.com/api/v1/paid';
export const DEFAULT_PORT = 8799;

const MODEL_TTL_MS = 10 * 60 * 1000;
const CATALOG_TIMEOUT_MS = 15 * 1000;
const CHAT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_PARAM_RETRIES = 4;

// Request-level tuning that is safe to drop when an endpoint refuses it.
// Never `tools`: losing tools silently changes what the agent can do.
const DROPPABLE_PARAMS = [
  'stream_options',
  'reasoning_effort',
  'parallel_tool_calls',
  'tool_choice',
  'max_tokens',
  'temperature',
  'top_p',
  'presence_penalty',
  'frequency_penalty',
  'seed',
  'response_format',
  'logprobs',
  'top_logprobs',
  'stop',
  'n',
];

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message, code, type = 'invalid_request_error') {
  sendJson(res, status, { error: { message, type, code } });
}

function relayText(res, status, text, upstreamHeaders) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const contentType = upstreamHeaders?.get('content-type') || 'application/json; charset=utf-8';
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

function sendSse(res, text) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`), { status: 413 }));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function bearerMatches(header, expected) {
  const match = /^Bearer\s+(.+)$/i.exec(String(header || '').trim());
  if (!match) return false;
  const given = Buffer.from(match[1]);
  const want = Buffer.from(expected);
  if (given.length !== want.length) return false;
  return timingSafeEqual(given, want);
}

/** Freebuff's catalog row -> the shape StarNet's openai-compatible adapter reads. */
export function normalizeModelRow(row) {
  const id = typeof row?.id === 'string' ? row.id.trim() : '';
  if (!id) return null;
  const caps =
    row.capabilities && typeof row.capabilities === 'object' && !Array.isArray(row.capabilities)
      ? row.capabilities
      : {};
  const toolCalls = caps.toolCalls === true;
  return {
    id,
    object: 'model',
    created: Number.isFinite(row.created) ? row.created : 0,
    owned_by: typeof row.owned_by === 'string' && row.owned_by ? row.owned_by : 'freebuff',
    name: typeof row.name === 'string' && row.name ? row.name : id,
    // StarNet reads these two fields, not Freebuff's capabilities block.
    supportsTools: toolCalls,
    supported_parameters: toolCalls ? ['tools'] : [],
    capabilities: {
      chat: caps.chat !== false,
      // Unknown means "try streaming"; a JSON reply is replayed if the model cannot stream.
      streaming: caps.streaming !== false,
      toolCalls,
    },
  };
}

export function createCatalog({
  upstreamBase,
  fetchImpl = fetch,
  ttlMs = MODEL_TTL_MS,
  onWarn = () => {},
} = {}) {
  const base = String(upstreamBase || DEFAULT_UPSTREAM).replace(/\/+$/, '');
  let rows = null;
  let loadedAt = 0;
  let inflight = null;
  let lastError = null;

  async function load() {
    const res = await fetchImpl(`${base}/models`, {
      headers: {
        accept: 'application/json',
        'user-agent': `starnet-freebuff-bridge/${VERSION}`,
      },
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`Freebuff model catalog returned HTTP ${res.status}`);
    const json = await res.json().catch(() => {
      throw new Error('Freebuff model catalog did not return JSON');
    });
    if (!Array.isArray(json?.data)) throw new Error('Freebuff model catalog has no data array');
    return json.data.map(normalizeModelRow).filter(Boolean);
  }

  async function get() {
    if (rows && Date.now() - loadedAt < ttlMs) return rows;
    if (!inflight) {
      inflight = load()
        .then((next) => {
          rows = next;
          loadedAt = Date.now();
          lastError = null;
          return next;
        })
        .catch((err) => {
          lastError = err;
          if (rows) {
            onWarn(`catalog refresh failed; serving ${rows.length} cached models (${err.message})`);
            return rows;
          }
          throw err;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  }

  return {
    get,
    get rows() {
      return rows;
    },
    get loadedAt() {
      return loadedAt;
    },
    get lastError() {
      return lastError;
    },
  };
}

function upstreamMessage(text) {
  const raw = String(text || '');
  try {
    const json = JSON.parse(raw);
    const err = json?.error;
    if (typeof err === 'string') return err;
    if (err && typeof err.message === 'string') return err.message;
    if (typeof json?.message === 'string') return json.message;
  } catch {
    // not JSON; use the raw text
  }
  return raw.slice(0, 600);
}

function droppableParamFrom(text) {
  const lower = String(text || '').toLowerCase();
  if (lower.includes('max_completion_tokens')) return 'max_tokens_to_completion';
  for (const param of DROPPABLE_PARAMS) {
    if (lower.includes(param)) return param;
  }
  return null;
}

function buildUpstreamBody(payload, { replay, dropped }) {
  const body = { ...payload };
  if (replay) {
    body.stream = false;
    delete body.stream_options;
  }
  for (const param of dropped) {
    if (param === 'max_tokens_to_completion') {
      if (body.max_tokens !== undefined) {
        body.max_completion_tokens = body.max_tokens;
        delete body.max_tokens;
      }
      continue;
    }
    delete body[param];
  }
  return body;
}

/**
 * Turn one non-streamed completion into the SSE chunks a streaming OpenAI
 * client expects. Tool calls are emitted with stable indexes because StarNet
 * accumulates them by index.
 */
export function completionToSse(completion) {
  const id = completion?.id || `chatcmpl-bridge-${Date.now()}`;
  const created = Number.isFinite(completion?.created) ? completion.created : Math.floor(Date.now() / 1000);
  const model = completion?.model || 'unknown';
  const choices = Array.isArray(completion?.choices) && completion.choices.length ? completion.choices : null;
  const chunks = [];

  if (!choices) {
    chunks.push({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: 'stop' }] });
  } else {
    for (const choice of choices) {
      const index = Number.isInteger(choice?.index) ? choice.index : 0;
      const message = choice?.message && typeof choice.message === 'object' ? choice.message : {};
      const delta = { role: 'assistant' };
      if (typeof message.content === 'string' && message.content.length) delta.content = message.content;
      if (typeof message.reasoning_content === 'string' && message.reasoning_content.length) {
        delta.reasoning_content = message.reasoning_content;
      }
      if (typeof message.reasoning === 'string' && message.reasoning.length) delta.reasoning = message.reasoning;
      if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
        delta.tool_calls = message.tool_calls.map((call, i) => ({
          index: i,
          id: call?.id,
          type: call?.type || 'function',
          function: {
            name: call?.function?.name,
            arguments: call?.function?.arguments ?? '',
          },
        }));
      }
      chunks.push({ id, object: 'chat.completion.chunk', created, model, choices: [{ index, delta, finish_reason: null }] });
      chunks.push({
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [
          {
            index,
            delta: {},
            finish_reason: choice?.finish_reason || (delta.tool_calls ? 'tool_calls' : 'stop'),
          },
        ],
        ...(completion.usage ? { usage: completion.usage } : {}),
      });
    }
  }

  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
}

async function pipeSse(res, upstream, controller) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const reader = upstream.body?.getReader();
  if (!reader) {
    res.end();
    return;
  }
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (res.writableEnded || res.destroyed) {
        controller.abort();
        break;
      }
      if (!res.write(Buffer.from(value))) {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }
  } catch (err) {
    if (!controller.signal.aborted && !res.writableEnded) {
      res.write(`data: ${JSON.stringify({ error: { message: `upstream stream ended: ${err.message}` } })}\n\n`);
    }
  } finally {
    reader.releaseLock?.();
    if (!res.writableEnded) res.end();
  }
}

export function createBridge(options = {}) {
  const upstreamBase = String(options.upstreamBase || DEFAULT_UPSTREAM).replace(/\/+$/, '');
  const apiKey = String(options.apiKey || '').trim();
  const bridgeToken = String(options.bridgeToken || '').trim();
  const fetchImpl = options.fetchImpl || fetch;
  const log = options.logger || console;
  const catalog = createCatalog({
    upstreamBase,
    fetchImpl,
    ttlMs: options.catalogTtlMs,
    onWarn: (message) => log.warn?.(`[bridge] ${message}`),
  });

  async function chat(req, res) {
    const started = Date.now();
    let model = '?';

    if (bridgeToken && !bearerMatches(req.headers.authorization, bridgeToken)) {
      sendError(
        res,
        401,
        'Bridge token required. Put BRIDGE_TOKEN from freebuff-bridge/.env into the CUSTOM provider key field in StarNet.',
        'unauthorized',
      );
      return;
    }
    if (!apiKey) {
      sendError(
        res,
        503,
        'FREEBUFF_API_KEY is not set on the bridge. Create a Developer API key at https://freebuff.com/account/api, put it in freebuff-bridge/.env, and restart the bridge.',
        'bridge_not_configured',
      );
      return;
    }

    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch (err) {
      sendError(res, err.status || 400, `Request body must be JSON: ${err.message}`, 'invalid_json');
      return;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      sendError(res, 400, 'Request body must be a JSON object.', 'invalid_request');
      return;
    }
    if (typeof payload.model !== 'string' || !payload.model.trim()) {
      sendError(res, 400, 'Request is missing "model".', 'missing_model');
      return;
    }
    if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
      sendError(res, 400, 'Request is missing a non-empty "messages" array.', 'missing_messages');
      return;
    }
    model = payload.model;

    const wantsStream = payload.stream === true;
    const rows = await catalog.get().catch((err) => {
      log.warn?.(`model catalog unavailable while routing ${model}: ${err.message}`);
      return null;
    });
    const row = rows?.find((entry) => entry.id === model);
    const mustReplay = wantsStream && row?.capabilities?.streaming === false;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS);
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const dropped = new Set();
      for (let attempt = 1; ; attempt += 1) {
        const body = buildUpstreamBody(payload, { replay: mustReplay, dropped });

        let upstream;
        try {
          upstream = await fetchImpl(`${upstreamBase}/chat/completions`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${apiKey}`,
              'content-type': 'application/json',
              accept: wantsStream ? 'text/event-stream' : 'application/json',
              'user-agent': `starnet-freebuff-bridge/${VERSION}`,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
            redirect: 'error',
          });
        } catch (err) {
          if (controller.signal.aborted) {
            if (!res.headersSent) sendError(res, 499, 'Client closed the request.', 'client_closed');
            return;
          }
          sendError(res, 502, `Could not reach Freebuff: ${err.message}`, 'upstream_unreachable', 'upstream_error');
          return;
        }

        if ((upstream.status === 400 || upstream.status === 422) && attempt <= MAX_PARAM_RETRIES) {
          const text = await upstream.text().catch(() => '');
          const param = droppableParamFrom(upstreamMessage(text));
          if (param && !dropped.has(param)) {
            dropped.add(param);
            log.warn?.(`${model}: Freebuff rejected ${param}; retrying without it`);
            continue;
          }
          relayText(res, upstream.status, text, upstream.headers);
          return;
        }

        if (!upstream.ok) {
          const text = await upstream.text().catch(() => '');
          relayText(res, upstream.status, text, upstream.headers);
          return;
        }

        if (!wantsStream) {
          const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('text/event-stream')) {
            await pipeSse(res, upstream, controller);
            return;
          }
          relayText(res, 200, await upstream.text(), upstream.headers);
          return;
        }

        const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/event-stream')) {
          await pipeSse(res, upstream, controller);
          return;
        }

        // A model the catalog called streaming, or an unknown model, answered
        // with one JSON object: replay it as SSE rather than failing the turn.
        const text = await upstream.text();
        let completion = null;
        try {
          completion = JSON.parse(text);
        } catch {
          // not a completion
        }
        if (completion && Array.isArray(completion.choices)) {
          sendSse(res, completionToSse(completion));
          return;
        }
        relayText(res, upstream.status, text, upstream.headers);
        return;
      }
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, 502, `Bridge failure: ${err.message}`, 'bridge_error', 'upstream_error');
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally {
      clearTimeout(timer);
      log.info?.(`[bridge] chat model=${model} stream=${wantsStream} status=${res.statusCode} ${Date.now() - started}ms`);
    }
  }

  async function handler(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;

    if (req.method === 'GET' && (path === '/healthz' || path === '/v1/healthz')) {
      sendJson(res, 200, {
        ok: true,
        bridge: `starnet-freebuff-bridge/${VERSION}`,
        upstream: upstreamBase,
        apiKeyConfigured: !!apiKey,
        bridgeTokenRequired: !!bridgeToken,
        modelsLoaded: !!catalog.rows,
        modelCount: catalog.rows?.length ?? null,
        modelsLoadedAt: catalog.loadedAt || null,
        catalogError: catalog.lastError?.message || null,
      });
      return;
    }

    if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
      try {
        const rows = await catalog.get();
        sendJson(res, 200, { object: 'list', data: rows });
      } catch (err) {
        sendError(
          res,
          502,
          `Freebuff model catalog unavailable: ${err.message}`,
          'catalog_unavailable',
          'upstream_error',
        );
      }
      return;
    }

    if (req.method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions')) {
      await chat(req, res);
      return;
    }

    if (req.method === 'GET' && path === '/') {
      const text = [
        `StarNet -> Freebuff bridge ${VERSION}`,
        '',
        `GET  /v1/models`,
        `POST /v1/chat/completions`,
        `GET  /healthz`,
        '',
        `Upstream: ${upstreamBase}`,
        '',
      ].join('\n');
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(text);
      return;
    }

    sendError(res, 404, `No route for ${req.method} ${path}.`, 'not_found');
  }

  return { handler, catalog, upstreamBase, apiKey, bridgeToken };
}

function isLoopback(host) {
  const value = String(host || '').toLowerCase();
  return value === '127.0.0.1' || value === 'localhost' || value === '::1' || value === '[::1]';
}

export function startServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = options.port === undefined ? DEFAULT_PORT : Number(options.port);
  const apiKey = options.apiKey ?? process.env.FREEBUFF_API_KEY ?? '';
  const bridgeToken = options.bridgeToken ?? process.env.BRIDGE_TOKEN ?? '';
  const upstreamBase = options.upstreamBase || process.env.FREEBUFF_BASE_URL || DEFAULT_UPSTREAM;

  if (!isLoopback(host) && !bridgeToken) {
    throw new Error(
      `Refusing to listen on ${host} without BRIDGE_TOKEN: that would expose your paid Freebuff key to the network.`,
    );
  }

  const bridge = createBridge({ upstreamBase, apiKey, bridgeToken, logger: options.logger });
  const server = http.createServer((req, res) => {
    bridge.handler(req, res).catch((err) => {
      if (!res.headersSent) sendError(res, 500, `Unhandled bridge error: ${err.message}`, 'bridge_error');
      else res.end();
    });
  });
  return { server, bridge };
}

export async function main() {
  loadDotEnv();
  const host = process.env.HOST || '127.0.0.1';
  const port = process.env.PORT === undefined ? DEFAULT_PORT : Number(process.env.PORT);
  const apiKey = (process.env.FREEBUFF_API_KEY || '').trim();
  const bridgeToken = (process.env.BRIDGE_TOKEN || '').trim();
  const upstreamBase = (process.env.FREEBUFF_BASE_URL || DEFAULT_UPSTREAM).trim();

  let started;
  try {
    started = startServer({ host, port, apiKey, bridgeToken, upstreamBase });
  } catch (err) {
    console.error(`[bridge] ${err.message}`);
    process.exitCode = 1;
    return;
  }
  const { server } = started;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const shownHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  console.log(`\nStarNet -> Freebuff bridge ${VERSION}`);
  console.log(`  listening    http://${shownHost}:${port}/v1`);
  console.log(`  upstream     ${upstreamBase}`);
  console.log(`  Freebuff key ${apiKey ? 'configured' : 'MISSING - set FREEBUFF_API_KEY in .env'}`);
  console.log(`  bridge token ${bridgeToken ? 'required on chat requests' : 'not set (loopback only)'}`);
  console.log('\nStarNet: SETTINGS -> AI & MODELS -> CUSTOM');
  console.log(`  Base URL     http://${shownHost}:${port}/v1`);
  console.log(`  API key      ${bridgeToken ? '<your BRIDGE_TOKEN>' : '(leave blank)'}`);
  console.log('');

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`[bridge] ${err.stack || err.message}`);
    process.exit(1);
  });
}
