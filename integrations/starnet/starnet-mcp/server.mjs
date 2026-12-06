#!/usr/bin/env node
/**
 * stdio MCP server: lets an MCP client (Freebuff Desktop/CLI, or anything else)
 * drive a running StarNet station over its local /v1 API.
 *
 * Protocol: newline-delimited JSON-RPC 2.0 on stdin/stdout. Nothing but
 * protocol frames may go to stdout — logs go to stderr.
 */
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from './env.mjs';
import { makeStarNet } from './starnet.mjs';
import { TOOLS, INSTRUCTIONS, callTool } from './tools.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(here, '.env'));

const SERVER_INFO = { name: 'starnet-mcp', version: '1.0.0' };
const LATEST_PROTOCOL = '2025-06-18';
const SUPPORTED = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const PROTO_RE = /^\d{4}-\d{2}-\d{2}$/;

const client = makeStarNet({});

function log(line) {
  try {
    process.stderr.write(`[starnet-mcp] ${line}\n`);
  } catch {
    /* stderr closed */
  }
}

function send(msg) {
  if (!msg) return;
  try {
    process.stdout.write(JSON.stringify(msg) + '\n');
  } catch {
    /* client closed the pipe */
  }
}

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function fail(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function textResult(id, value, isError) {
  return ok(id, {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    isError: !!isError,
  });
}

async function dispatch(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return null;
  const method = msg.method;
  const id = msg.id;
  const isNotification = id == null;

  try {
    if (method === 'initialize') {
      const want = String((msg.params && msg.params.protocolVersion) || '');
      const protocolVersion = SUPPORTED.has(want) || PROTO_RE.test(want) ? want : LATEST_PROTOCOL;
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;
    if (method === 'ping') return isNotification ? null : ok(id, {});
    if (method === 'tools/list') return ok(id, { tools: TOOLS });
    if (method === 'tools/call') {
      const name = String((msg.params && msg.params.name) || '');
      const args = (msg.params && msg.params.arguments) || {};
      if (!TOOLS.some((t) => t.name === name)) {
        return textResult(id, { ok: false, error: `Unknown tool: ${name}` }, true);
      }
      const result = await callTool(name, args, client);
      return textResult(id, result, result.ok === false);
    }
    if (isNotification) return null;
    return fail(id, -32601, `Method not found: ${method}`);
  } catch (e) {
    const message = (e && e.message) || String(e);
    log(`dispatch error: ${message}`);
    return isNotification ? null : fail(id, -32603, message);
  }
}

const rl = readline.createInterface({ input: process.stdin });

let chain = Promise.resolve();
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  chain = chain.then(async () => {
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      log('ignored a non-JSON line on stdin');
      return;
    }
    send(await dispatch(msg));
  }).catch((e) => log(`line failed: ${(e && e.message) || e}`));
});

rl.on('close', () => {
  chain.finally(() => {
    log('stdin closed, exiting');
    process.exit(0);
  });
});

process.stdout.on('error', (e) => {
  if (e && e.code === 'EPIPE') process.exit(0);
});

log(`ready (station ${client.base}, ${client.configured ? 'key configured' : 'no key configured'})`);
