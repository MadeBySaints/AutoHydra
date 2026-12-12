/**
 * The studio run log: append, rotate, read back, search, page and clean up.
 *
 * Every test gets its own folder, because the log is plain files on disk and the
 * only way to know it works is to write them and read them again.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  appendRunLog,
  cleanupAll,
  cleanupRunLogs,
  listLogFiles,
  readRunLogs,
  studioLogBytes,
  studioLogDir,
  _resetLogCache,
} from './studio-log.mjs';
import { STUDIO_LOG_MAX_BYTES, STUDIO_LOG_MAX_RUNS } from './limits.mjs';

function freshDir() {
  _resetLogCache();
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-studio-log-'));
}

function run(id, extra = {}) {
  return {
    id,
    workspaceId: 'ws-alpha',
    taskId: 'task-1',
    taskName: 'Write the report',
    agentId: 'agent-1',
    agentName: 'Researcher',
    status: 'completed',
    trigger: 'manual',
    steps: [{ type: 'tool' }, { type: 'thought' }],
    startedAt: '2026-01-01T10:00:00.000Z',
    endedAt: '2026-01-01T10:02:00.000Z',
    error: '',
    output: 'done',
    ...extra,
  };
}

test('a run is written and read back newest first', () => {
  const dataDir = freshDir();
  appendRunLog(dataDir, run('run-1'));
  appendRunLog(dataDir, run('run-2'));
  appendRunLog(dataDir, run('run-3'));

  const page = readRunLogs(dataDir, 'ws-alpha', { limit: 50 });
  assert.equal(page.total, 3);
  assert.deepEqual(page.entries.map((entry) => entry.id), ['run-3', 'run-2', 'run-1']);
  assert.equal(page.entries[0].steps, 2);
  assert.equal(page.entries[0].taskName, 'Write the report');
  assert.equal(page.files.length, 1);

  const oldest = readRunLogs(dataDir, 'ws-alpha', { order: 'oldest' });
  assert.deepEqual(oldest.entries.map((entry) => entry.id), ['run-1', 'run-2', 'run-3']);
});

test('a run with no studio goes to unassigned, not nowhere', () => {
  const dataDir = freshDir();
  appendRunLog(dataDir, run('run-x', { workspaceId: '' }));
  const page = readRunLogs(dataDir, '', {});
  assert.equal(page.total, 1);
  assert.ok(fs.existsSync(path.join(studioLogDir(dataDir), 'unassigned')));
});

test('a malformed run writes nothing and does not throw', () => {
  const dataDir = freshDir();
  assert.deepEqual(appendRunLog(dataDir, null), { file: '', bytes: 0, rotated: false });
  assert.deepEqual(appendRunLog(dataDir, { noId: true }), { file: '', bytes: 0, rotated: false });
  assert.equal(readRunLogs(dataDir, 'ws-alpha').total, 0);
});

test('the file rotates at the run cap and reading spans both files', () => {
  const dataDir = freshDir();
  for (let i = 1; i <= STUDIO_LOG_MAX_RUNS; i++) appendRunLog(dataDir, run(`run-${i}`));
  const rotated = appendRunLog(dataDir, run('run-last'));
  assert.equal(rotated.rotated, true);
  assert.equal(rotated.file, 'runs-0002.jsonl');

  const files = listLogFiles(dataDir, 'ws-alpha');
  assert.deepEqual(files.map((item) => item.name), ['runs-0002.jsonl', 'runs-0001.jsonl']);
  assert.equal(files[0].runs, 1);
  assert.equal(files[1].runs, STUDIO_LOG_MAX_RUNS);

  const page = readRunLogs(dataDir, 'ws-alpha', { limit: 2 });
  assert.equal(page.total, STUDIO_LOG_MAX_RUNS + 1);
  assert.deepEqual(page.entries.map((entry) => entry.id), ['run-last', `run-${STUDIO_LOG_MAX_RUNS}`]);
});

test('the file rotates when it reaches the byte cap', () => {
  const dataDir = freshDir();
  const folder = path.join(studioLogDir(dataDir), 'ws-alpha');
  fs.mkdirSync(folder, { recursive: true });
  // One line just over the cap stands in for a long run: the next write must
  // start a new file instead of growing this one.
  fs.writeFileSync(path.join(folder, 'runs-0001.jsonl'), `${JSON.stringify({ id: 'big', pad: 'x' })}\n${' '.repeat(STUDIO_LOG_MAX_BYTES)}\n`);
  _resetLogCache();
  const got = appendRunLog(dataDir, run('run-after'));
  assert.equal(got.rotated, true);
  assert.equal(got.file, 'runs-0002.jsonl');
  assert.equal(fs.existsSync(path.join(folder, 'runs-0002.jsonl')), true);
});

test('search filters on the fields an owner reads', () => {
  const dataDir = freshDir();
  appendRunLog(dataDir, run('run-ok'));
  appendRunLog(dataDir, run('run-bad', { status: 'failed', error: 'Docker is not running', output: '' }));
  appendRunLog(dataDir, run('run-other', { agentName: 'Editor', taskName: 'Proofread' }));

  assert.deepEqual(readRunLogs(dataDir, 'ws-alpha', { q: 'docker' }).entries.map((e) => e.id), ['run-bad']);
  assert.deepEqual(readRunLogs(dataDir, 'ws-alpha', { q: 'EDITOR' }).entries.map((e) => e.id), ['run-other']);
  assert.deepEqual(readRunLogs(dataDir, 'ws-alpha', { q: 'nope' }).entries, []);
  assert.equal(readRunLogs(dataDir, 'ws-alpha', { q: '' }).total, 3);
});

test('paging walks the history 50 at a time', () => {
  const dataDir = freshDir();
  for (let i = 1; i <= 120; i++) appendRunLog(dataDir, run(`run-${i}`));
  const first = readRunLogs(dataDir, 'ws-alpha', { offset: 0, limit: 50 });
  const last = readRunLogs(dataDir, 'ws-alpha', { offset: 100, limit: 50 });
  assert.equal(first.total, 120);
  assert.equal(first.entries.length, 50);
  assert.equal(first.entries[0].id, 'run-120');
  assert.equal(first.entries[49].id, 'run-71');
  assert.equal(last.entries.length, 20);
  assert.equal(last.entries[19].id, 'run-1');
  assert.equal(readRunLogs(dataDir, 'ws-alpha', { limit: 9999 }).entries.length, 120);
});

test('one file can be read on its own', () => {
  const dataDir = freshDir();
  for (let i = 1; i <= STUDIO_LOG_MAX_RUNS + 1; i++) appendRunLog(dataDir, run(`run-${i}`));
  const page = readRunLogs(dataDir, 'ws-alpha', { file: 'runs-0001.jsonl', limit: 200 });
  assert.equal(page.total, STUDIO_LOG_MAX_RUNS);
  assert.equal(page.entries.every((entry) => entry.file === 'runs-0001.jsonl'), true);
});

test('cleanup keeps the current file and refuses a bad schedule', () => {
  const dataDir = freshDir();
  for (let i = 1; i <= STUDIO_LOG_MAX_RUNS; i++) appendRunLog(dataDir, run(`run-${i}`));
  appendRunLog(dataDir, run('run-next'));

  const folder = path.join(studioLogDir(dataDir), 'ws-alpha');
  const old = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
  fs.utimesSync(path.join(folder, 'runs-0001.jsonl'), old, old);
  fs.utimesSync(path.join(folder, 'runs-0002.jsonl'), old, old);

  assert.deepEqual(cleanupRunLogs(dataDir, 'ws-alpha', { days: 0 }), { removed: [], kept: 0 });
  assert.equal(fs.existsSync(path.join(folder, 'runs-0001.jsonl')), true);

  const got = cleanupRunLogs(dataDir, 'ws-alpha', { days: 30 });
  assert.deepEqual(got.removed, ['runs-0001.jsonl']);
  // The current file is old too, and it still stays: a live studio keeps writing.
  assert.equal(fs.existsSync(path.join(folder, 'runs-0002.jsonl')), true);
  assert.equal(readRunLogs(dataDir, 'ws-alpha').total, 1);

  appendRunLog(dataDir, run('run-after-cleanup'));
  assert.equal(readRunLogs(dataDir, 'ws-alpha').total, 2);
});

test('the sweep visits every studio and reports its size', () => {
  const dataDir = freshDir();
  appendRunLog(dataDir, { ...run('a-1'), workspaceId: 'ws-a' });
  appendRunLog(dataDir, { ...run('b-1'), workspaceId: 'ws-b' });
  assert.ok(studioLogBytes(dataDir, 'ws-a') > 0);
  assert.ok(studioLogBytes(dataDir, 'ws-b') > 0);

  const got = cleanupAll(dataDir, { days: 30 });
  assert.deepEqual(got.removed, []);
  assert.equal(got.studios, 0);
  assert.equal(readRunLogs(dataDir, 'ws-a').total, 1);
  assert.equal(readRunLogs(dataDir, 'ws-b').total, 1);
});
