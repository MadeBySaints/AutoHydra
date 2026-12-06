#!/usr/bin/env node
/**
 * Register (or remove) this MCP server in a Freebuff config file.
 *
 * Freebuff CLI reads .agents/mcp.json from the project, its parent, and the home
 * directory. Desktop reads ~/.agents/mcp.json plus its own ~/.freebuff/mcp.json.
 * This workspace already ships the project-scoped .agents/mcp.json; use this
 * script when you want the server available from every project (Desktop) or
 * want to undo that.
 *
 * Defaults to a dry run. Pass --write to apply, --remove to unregister.
 *
 *   node starnet-mcp/register.mjs
 *   node starnet-mcp/register.mjs --write
 *   node starnet-mcp/register.mjs --remove --write
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_NAME = 'starnet';

export function serverEntry(serverPath) {
  return { command: 'node', args: [String(serverPath).replace(/\\/g, '/')] };
}

export function mergeEntry(config, name, entry) {
  const next = { ...(config && typeof config === 'object' ? config : {}) };
  const servers = next.mcpServers && typeof next.mcpServers === 'object' ? next.mcpServers : {};
  next.mcpServers = { ...servers, [name]: entry };
  return next;
}

export function removeEntry(config, name) {
  const next = { ...(config && typeof config === 'object' ? config : {}) };
  const servers = next.mcpServers && typeof next.mcpServers === 'object' ? next.mcpServers : {};
  next.mcpServers = { ...servers };
  delete next.mcpServers[name];
  return next;
}

export function readConfig(file) {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, 'utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object`);
  }
  return parsed;
}

function main(argv) {
  const write = argv.includes('--write');
  const remove = argv.includes('--remove');
  const fileArg = argv.find((a) => a.startsWith('--file='));
  const file = fileArg ? fileArg.slice('--file='.length) : path.join(os.homedir(), '.agents', 'mcp.json');
  const serverPath = fileURLToPath(new URL('./server.mjs', import.meta.url));

  let current;
  try {
    current = readConfig(file);
  } catch (e) {
    console.error(`Refusing to touch ${file}: ${(e && e.message) || e}`);
    console.error('Fix the file by hand (or move it aside) and run this again.');
    process.exitCode = 1;
    return;
  }

  const next = remove
    ? removeEntry(current, SERVER_NAME)
    : mergeEntry(current, SERVER_NAME, serverEntry(serverPath));

  console.log(`${remove ? 'Remove' : 'Register'} "${SERVER_NAME}" in ${file}`);
  console.log(JSON.stringify(next, null, 2));

  if (!write) {
    console.log('\nDry run. Add --write to apply.');
    return;
  }

  mkdirSync(path.dirname(file), { recursive: true });
  if (existsSync(file)) {
    const backup = `${file}.bak`;
    copyFileSync(file, backup);
    console.log(`\nBacked up the previous file to ${backup}`);
  }
  writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8');
  console.log('Written. Restart Freebuff (or approve the server in Settings → MCP) to pick it up.');
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main(process.argv.slice(2));
