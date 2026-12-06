#!/usr/bin/env node
/**
 * Live end-to-end check: spawn this folder's MCP server exactly as Freebuff
 * would, run the MCP handshake, then call starnet_status and one short
 * starnet_run. Spends real tokens on the station's configured model.
 *
 *   node starnet-mcp/smoke.mjs
 *   node starnet-mcp/smoke.mjs "Reply with exactly: pong"
 */
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));
const TASK = process.argv[2] || 'Reply with exactly this word and nothing else: pong. Do not use tools.';

function startMcp() {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env },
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
      waiter.reject(new Error(`MCP server exited (${code}). stderr:\n${stderr}`));
    }
    pending.clear();
  });

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}. stderr:\n${stderr}`));
      }, 300000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  return {
    request,
    notify: (method, params) =>
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'),
    async tool(name, args) {
      const msg = await request('tools/call', { name, arguments: args || {} });
      const text = (msg.result && msg.result.content && msg.result.content[0] && msg.result.content[0].text) || '';
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { isError: !!(msg.result && msg.result.isError), json, text };
    },
    async close() {
      child.stdin.end();
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    },
  };
}

const mcp = startMcp();
try {
  const init = await mcp.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'starnet-mcp-smoke', version: '1.0.0' },
  });
  mcp.notify('notifications/initialized', {});
  console.log(`handshake: ${init.result.serverInfo.name} ${init.result.serverInfo.version}`);

  const status = await mcp.tool('starnet_status', {});
  console.log(`\nstarnet_status (isError=${status.isError}):`);
  console.log(JSON.stringify(status.json, null, 2));
  if (status.isError) {
    process.exitCode = 1;
  } else {
    const run = await mcp.tool('starnet_run', { task: TASK, wait_seconds: 180 });
    console.log(`\nstarnet_run (isError=${run.isError}):`);
    console.log(JSON.stringify(run.json, null, 2));
    if (run.isError || !run.json || run.json.status !== 'completed') process.exitCode = 1;
  }
} catch (e) {
  console.error((e && e.message) || e);
  process.exitCode = 1;
} finally {
  await mcp.close();
}
