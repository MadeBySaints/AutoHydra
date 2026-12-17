import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { candidateFolders, groupProcesses, inspectModelFolder } from './machine-usage.mjs';

test('an Ollama folder is counted by manifests and measured by blobs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tag = path.join(dir, 'manifests', 'registry', 'library', 'qwen');
  fs.mkdirSync(tag, { recursive: true });
  fs.mkdirSync(path.join(dir, 'blobs'));
  fs.writeFileSync(path.join(tag, '4b'), '{}');
  fs.writeFileSync(path.join(tag, '8b'), '{}');
  fs.writeFileSync(path.join(dir, 'blobs', 'sha256-a'), Buffer.alloc(100));
  assert.deepEqual(await inspectModelFolder(dir), { path: dir, kind: 'ollama', models: 2, bytes: 100 });
});

test('a folder of GGUF files is counted, and one with none is left out', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-gguf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(await inspectModelFolder(dir), null);
  fs.mkdirSync(path.join(dir, 'a'));
  fs.writeFileSync(path.join(dir, 'a', 'model.gguf'), Buffer.alloc(40));
  fs.writeFileSync(path.join(dir, 'a', 'readme.md'), 'no');
  assert.deepEqual(await inspectModelFolder(dir), { path: dir, kind: 'gguf', models: 1, bytes: 40 });
});

test('candidate folders are unique and include the active one', () => {
  const home = path.resolve('home');
  const active = path.join(home, '.ollama', 'models');
  const found = candidateFolders({ home, env: {}, drives: [], extra: [active] });
  assert.equal(found.filter((item) => item === active).length, 1);
});

test('processes are added up by app and sorted by size', () => {
  assert.deepEqual(groupProcesses('Code\t100\nvmmemWSL\t500\nCode\t50\nbad line\n'), [
    { name: 'Docker / WSL (includes the agent VM)', bytes: 500 },
    { name: 'VS Code', bytes: 150 },
  ]);
});
