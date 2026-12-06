#!/usr/bin/env node
// Rewrites starnet-vm path segments in platform.json to autohydra-vm.
// Dry-run by default; pass --apply to write. Backs up each changed file.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const apply = process.argv.includes('--apply');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  path.join(root, 'autohydra-vm', 'platform', 'data', 'platform.json'),
  path.join(root, 'starnet-vm', 'platform', 'data', 'platform.json'),
  path.join(os.homedir(), 'AppData', 'Roaming', 'AutoHydra', 'data', 'platform.json'),
];

function rewrite(value, counter) {
  if (typeof value === 'string') {
    const next = value
      .replace(/(^|[\\/])starnet-vm(?=[\\/]|$)/g, '$1autohydra-vm')
      .replace(/\bstarnet_vm\b/g, 'autohydra_vm');
    if (next !== value) counter.count += 1;
    return next;
  }
  if (Array.isArray(value)) return value.map((item) => rewrite(item, counter));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = rewrite(child, counter);
    return out;
  }
  return value;
}

let changedFiles = 0;
for (const file of candidates) {
  if (!fs.existsSync(file)) continue;
  const source = fs.readFileSync(file, 'utf8');
  let data;
  try {
    data = JSON.parse(source);
  } catch (error) {
    console.error(`skip (invalid JSON): ${file}: ${error.message}`);
    continue;
  }
  const counter = { count: 0 };
  const next = rewrite(data, counter);
  if (counter.count === 0) {
    console.log(`unchanged: ${file}`);
    continue;
  }
  changedFiles += 1;
  console.log(`${apply ? 'updating' : 'would update'}: ${file} (${counter.count} path segment${counter.count === 1 ? '' : 's'})`);
  if (apply) {
    const backup = `${file}.pre-autohydra.bak`;
    fs.copyFileSync(file, backup);
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    console.log(`  backup: ${backup}`);
  }
}

console.log(`${apply ? 'updated' : 'would update'} ${changedFiles} file${changedFiles === 1 ? '' : 's'}`);
