import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AGENT_LIFE_LIMITS as L,
  AGENT_LIFE_MODES,
  canAutoRun,
  createAgentLivesStore,
  defaultAgentLife,
  effectiveUsage,
  goalById,
  inQuietHours,
  lifePrompt,
  lifeToolAllowed,
  nextDueGoal,
} from './agent-lives.mjs';

const T0 = '2026-12-23T10:00:00.000Z';
const T1 = '2026-12-23T11:00:00.000Z';
const T2 = '2026-12-23T12:00:00.000Z';
const T3 = '2026-12-24T00:05:00.000Z';

function fixture(t, { agents = ['agent_a', 'agent_b'], now = T0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-agent-lives-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const known = new Set(agents);
  const clock = { value: now };
  const store = createAgentLivesStore({
    dir,
    agentExists: (id) => known.has(id),
    now: () => clock.value,
  });
  return { dir, store, clock, known };
}

const badSave = (store, agentId, body, pattern) => {
  assert.throws(
    () => store.save(agentId, body),
    (error) => {
      assert.equal(error.status, 400, error.message);
      assert.match(error.message, pattern);
      return true;
    },
  );
};

test('defaults: missing file reads as an off, draft record and writes nothing', (t) => {
  const { dir, store } = fixture(t);
  const read = store.read('agent_a');
  assert.equal(read.exists, false);
  assert.deepEqual(read.life, defaultAgentLife('agent_a'));
  assert.equal(read.life.version, 1);
  assert.equal(read.life.enabled, false);
  assert.equal(read.life.paused, false);
  assert.equal(read.life.mode, 'draft');
  assert.equal(read.life.bio, '');
  assert.deepEqual(read.life.goals, []);
  assert.deepEqual(read.life.memories, []);
  assert.deepEqual(read.life.journal, []);
  assert.deepEqual(read.life.allowedTools, []);
  assert.deepEqual(read.life.quietHours, { start: '', end: '' });
  assert.deepEqual(read.life.budgets, { dailyRuns: 6, dailyTokens: 50000, dailyOutbound: 10 });
  assert.deepEqual(read.life.usage, { day: '', runs: 0, tokens: 0, outbound: 0 });
  assert.deepEqual(read.life.backoff, { failures: 0, nextAt: '' });
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(AGENT_LIFE_MODES, ['draft', 'assist', 'autonomous']);
});

test('unknown agents are 404 and malformed ids are 400', (t) => {
  const { store } = fixture(t);
  for (const call of [
    () => store.read('agent_gone'),
    () => store.save('agent_gone', { enabled: true }),
    () => store.note('agent_gone', { text: 'hello' }),
    () => store.recordRun('agent_gone', { status: 'completed' }),
    () => store.useOutbound('agent_gone'),
    () => store.setPaused('agent_gone', true),
  ]) {
    assert.throws(call, (error) => error.status === 404 && error.message === 'Agent not found.');
  }
  for (const call of [
    () => store.read('../agent_a'),
    () => store.save('bad/id', {}),
    () => store.remove('bad id'),
  ]) {
    assert.throws(call, (error) => error.status === 400);
  }
  // remove and prune never consult agentExists.
  assert.deepEqual(store.remove('agent_gone'), { ok: true });
});

test('save validates every editable field strictly and names the field', (t) => {
  const { store } = fixture(t);
  badSave(store, 'agent_a', null, /settings must be an object/);
  badSave(store, 'agent_a', [], /settings must be an object/);
  badSave(store, 'agent_a', { enabled: 'yes' }, /enabled/);
  badSave(store, 'agent_a', { paused: 1 }, /paused/);
  badSave(store, 'agent_a', { mode: 'auto' }, /mode/);
  badSave(store, 'agent_a', { bio: 7 }, /bio/);
  badSave(store, 'agent_a', { bio: 'x'.repeat(L.BIO_CHARS + 1) }, /bio.*400/);
  badSave(store, 'agent_a', { goals: 'x' }, /goals must be a list/);
  badSave(store, 'agent_a', { goals: Array.from({ length: L.MAX_GOALS + 1 }, (_, i) => ({ title: `G${i}` })) }, /at most 10/);
  badSave(store, 'agent_a', { goals: [null] }, /goals\[0\] must be an object/);
  badSave(store, 'agent_a', { goals: [{ title: '   ' }] }, /goals\[0\]\.title/);
  badSave(store, 'agent_a', { goals: [{ title: 'x'.repeat(L.GOAL_TITLE_CHARS + 1) }] }, /goals\[0\]\.title/);
  badSave(store, 'agent_a', { goals: [{ title: 'Fine' }, { title: 'Ok', cadenceMinutes: 59 }] }, /goals\[1\]\.cadenceMinutes must be an integer from 60 to 1440/);
  badSave(store, 'agent_a', { goals: [{ title: 'Ok', cadenceMinutes: 1441 }] }, /goals\[0\]\.cadenceMinutes/);
  badSave(store, 'agent_a', { goals: [{ title: 'Ok', cadenceMinutes: 60.5 }] }, /goals\[0\]\.cadenceMinutes/);
  badSave(store, 'agent_a', { goals: [{ title: 'Ok', cadenceMinutes: null }] }, /goals\[0\]\.cadenceMinutes/);
  badSave(store, 'agent_a', { goals: [{ title: 'Ok', enabled: 'yes' }] }, /goals\[0\]\.enabled/);
  badSave(store, 'agent_a', { memories: 'x' }, /memories must be a list/);
  badSave(store, 'agent_a', { memories: Array.from({ length: L.MAX_MEMORIES + 1 }, () => ({ text: 'm' })) }, /at most 40/);
  badSave(store, 'agent_a', { memories: [{ text: '' }] }, /memories\[0\]\.text/);
  badSave(store, 'agent_a', { memories: [{ text: 'm'.repeat(L.MEMORY_CHARS + 1) }] }, /memories\[0\]\.text/);
  badSave(store, 'agent_a', {
    memories: Array.from({ length: 34 }, () => ({ text: 'm'.repeat(L.MEMORY_CHARS) })),
  }, /memories.*8000/);
  badSave(store, 'agent_a', { allowedTools: 'shell' }, /allowedTools/);
  badSave(store, 'agent_a', {
    allowedTools: Array.from({ length: L.MAX_ALLOWED_TOOLS + 1 }, (_, i) => `tool_${i}`),
  }, /at most 24/);
  badSave(store, 'agent_a', { allowedTools: ['Bad-Name'] }, /allowedTools\[0\]/);
  badSave(store, 'agent_a', { allowedTools: ['shell', 'shell'] }, /repeat/);
  badSave(store, 'agent_a', { quietHours: 'x' }, /quietHours/);
  badSave(store, 'agent_a', { quietHours: { start: '22:00' } }, /quietHours/);
  badSave(store, 'agent_a', { quietHours: { start: '25:00', end: '07:00' } }, /quietHours\.start/);
  badSave(store, 'agent_a', { quietHours: { start: '22:00', end: '7:00' } }, /quietHours\.end/);
  badSave(store, 'agent_a', { budgets: 'x' }, /budgets/);
  badSave(store, 'agent_a', { budgets: { dailyRuns: 0 } }, /budgets\.dailyRuns must be an integer from 1 to 48/);
  badSave(store, 'agent_a', { budgets: { dailyRuns: 49 } }, /budgets\.dailyRuns/);
  badSave(store, 'agent_a', { budgets: { dailyTokens: 999 } }, /budgets\.dailyTokens must be an integer from 1000 to 500000/);
  badSave(store, 'agent_a', { budgets: { dailyTokens: 500001 } }, /budgets\.dailyTokens/);
  badSave(store, 'agent_a', { budgets: { dailyOutbound: -1 } }, /budgets\.dailyOutbound must be an integer from 0 to 100/);
  badSave(store, 'agent_a', { budgets: { dailyOutbound: 101 } }, /budgets\.dailyOutbound/);
  assert.equal(store.read('agent_a').exists, false, 'no failed save leaves a file behind');
});

test('save merges omitted fields, drops unknown fields and keeps server-owned data', (t) => {
  const { store, clock } = fixture(t);
  const first = store.save('agent_a', {
    enabled: true,
    paused: true,
    mode: 'assist',
    bio: '  Calm   keeper\nof notes  ',
    goals: [{ title: 'Read the news', cadenceMinutes: 120 }, { title: 'Tend the garden', enabled: false }],
    memories: [{ text: 'I like windows.' }],
    allowedTools: ['fetch_url'],
    quietHours: { start: '22:00', end: '07:00' },
    budgets: { dailyRuns: 3 },
    agentId: 'agent_b',
    version: 99,
    idle: true,
  }).life;
  assert.equal(first.enabled, true);
  assert.equal(first.paused, true);
  assert.equal(first.mode, 'assist');
  assert.equal(first.bio, 'Calm keeper of notes');
  assert.equal(first.agentId, 'agent_a');
  assert.equal(first.version, 1);
  assert.equal(first.idle, undefined);
  assert.equal(first.goals.length, 2);
  assert.match(first.goals[0].id, /^goal_/);
  assert.equal(first.goals[0].cadenceMinutes, 120);
  assert.equal(first.goals[1].cadenceMinutes, L.DEFAULT_CADENCE_MINUTES);
  assert.equal(first.goals[1].enabled, false);
  assert.equal(first.memories.length, 1);
  assert.match(first.memories[0].id, /^mem_/);
  assert.equal(first.memories[0].at, T0);
  assert.deepEqual(first.allowedTools, ['fetch_url']);
  assert.deepEqual(first.quietHours, { start: '22:00', end: '07:00' });
  assert.deepEqual(first.budgets, { dailyRuns: 3, dailyTokens: 50000, dailyOutbound: 10 });
  assert.equal(first.updatedAt, T0);

  const goalId = first.goals[0].id;
  const memoryId = first.memories[0].id;
  clock.value = T1;
  const ran = store.recordRun('agent_a', {
    runId: 'run_1',
    goalId,
    status: 'completed',
    tokens: 50,
    at: T1,
    summary: 'Done.',
  }).life;
  const ranGoal = ran.goals.find((goal) => goal.id === goalId);
  assert.equal(ranGoal.lastRunAt, T1);
  assert.equal(ranGoal.nextRunAt, '2026-12-23T13:00:00.000Z');
  assert.equal(ran.journal.length, 1);

  clock.value = T2;
  const second = store.save('agent_a', {
    bio: 'New bio',
    goals: [
      {
        id: goalId,
        title: 'Read the news',
        cadenceMinutes: 180,
        lastRunAt: '1999-01-01T00:00:00.000Z',
        lastRunId: 'forged',
        nextRunAt: '1999-01-01T00:00:00.000Z',
      },
      { id: 'goal_not_real', title: 'Fresh goal' },
    ],
    memories: [
      { id: memoryId, text: 'I like windows.', at: '1999-01-01T00:00:00.000Z' },
      { text: 'Brand new memory' },
    ],
    journal: [{ at: T2, text: 'forged entry' }],
    usage: { day: '2026-12-23', runs: 999, tokens: 999, outbound: 999 },
    backoff: { failures: 0, nextAt: '' },
    lastRunAt: '1999-01-01T00:00:00.000Z',
    lastRunId: 'forged',
    updatedAt: '1999-01-01T00:00:00.000Z',
    agentId: 'agent_b',
    extra: 'drop me',
  }).life;
  assert.equal(second.bio, 'New bio');
  assert.equal(second.enabled, true);
  assert.equal(second.paused, true);
  assert.equal(second.mode, 'assist');
  assert.deepEqual(second.allowedTools, ['fetch_url']);
  assert.deepEqual(second.quietHours, { start: '22:00', end: '07:00' });
  assert.deepEqual(second.budgets, { dailyRuns: 3, dailyTokens: 50000, dailyOutbound: 10 });
  assert.equal(second.agentId, 'agent_a');
  assert.equal(second.extra, undefined);
  assert.equal(second.goals.length, 2);
  const keptGoal = second.goals[0];
  assert.equal(keptGoal.id, goalId);
  assert.equal(keptGoal.cadenceMinutes, 180, 'editable fields are replaced');
  assert.equal(keptGoal.lastRunAt, T1, 'client cannot forge lastRunAt');
  assert.equal(keptGoal.lastRunId, 'run_1', 'client cannot forge lastRunId');
  assert.equal(keptGoal.nextRunAt, ranGoal.nextRunAt, 'client cannot forge nextRunAt');
  assert.match(second.goals[1].id, /^goal_/);
  assert.notEqual(second.goals[1].id, 'goal_not_real');
  assert.equal(second.memories.length, 2);
  assert.equal(second.memories[0].id, memoryId);
  assert.equal(second.memories[0].at, T0, 'client cannot forge a memory time');
  assert.equal(second.memories[1].text, 'Brand new memory');
  assert.equal(second.memories[1].at, T2);
  assert.match(second.memories[1].id, /^mem_/);
  assert.deepEqual(second.journal, ran.journal, 'client cannot write the journal');
  assert.deepEqual(second.usage, { day: '2026-12-23', runs: 1, tokens: 50, outbound: 0 });
  assert.deepEqual(second.backoff, { failures: 0, nextAt: '' });
  assert.equal(second.lastRunAt, T1);
  assert.equal(second.lastRunId, 'run_1');
  assert.equal(second.updatedAt, T2);
});

test('caps accept values at the exact limit', (t) => {
  const { store } = fixture(t);
  const goals = Array.from({ length: L.MAX_GOALS }, (_, i) => ({
    title: 'g'.repeat(i === 0 ? L.GOAL_TITLE_CHARS : 10),
    cadenceMinutes: i === 1 ? L.MIN_GOAL_MINUTES : L.MAX_GOAL_MINUTES,
    enabled: true,
  }));
  const memories = Array.from({ length: L.MAX_MEMORIES }, (_, i) => ({
    text: i === 0 ? 'a'.repeat(L.MEMORY_CHARS) : i === L.MAX_MEMORIES - 1 ? 'b'.repeat(160) : 'c'.repeat(200),
  }));
  const tools = Array.from({ length: L.MAX_ALLOWED_TOOLS }, (_, i) => `tool_${i}`);
  const saved = store.save('agent_a', {
    bio: 'b'.repeat(L.BIO_CHARS),
    goals,
    memories,
    allowedTools: tools,
    quietHours: { start: '00:00', end: '23:59' },
    budgets: { dailyRuns: L.MAX_DAILY_RUNS, dailyTokens: L.MAX_DAILY_TOKENS, dailyOutbound: L.MAX_DAILY_OUTBOUND },
  }).life;
  assert.equal(saved.goals.length, 10);
  assert.equal(saved.goals[0].title.length, 120);
  assert.equal(saved.goals[1].cadenceMinutes, 60);
  assert.equal(saved.goals[2].cadenceMinutes, 1440);
  assert.equal(saved.memories.length, 40);
  assert.equal(saved.memories.reduce((sum, row) => sum + row.text.length, 0), 8000);
  assert.equal(saved.memories[0].text.length, 240);
  assert.equal(saved.allowedTools.length, 24);
  assert.equal(saved.bio.length, 400);
  assert.deepEqual(saved.budgets, { dailyRuns: 48, dailyTokens: 500000, dailyOutbound: 100 });
  assert.equal(saved.quietHours.start, '00:00');

  const low = store.save('agent_a', {
    budgets: { dailyRuns: L.MIN_DAILY_RUNS, dailyTokens: L.MIN_DAILY_TOKENS, dailyOutbound: L.MIN_DAILY_OUTBOUND },
  }).life;
  assert.deepEqual(low.budgets, { dailyRuns: 1, dailyTokens: 1000, dailyOutbound: 0 });
  assert.equal(low.goals.length, 10, 'omitted arrays are kept');
});

test('atomic save writes .tmp then renames and keeps the last good file as .prev', (t) => {
  const { store, dir } = fixture(t);
  const file = path.join(dir, 'agent_a.json');
  store.save('agent_a', { bio: 'one' });
  assert.equal(fs.existsSync(`${file}.prev`), false);
  assert.equal(fs.existsSync(`${file}.tmp`), false);
  store.save('agent_a', { bio: 'two' });
  assert.equal(fs.existsSync(`${file}.tmp`), false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).bio, 'two');
  assert.ok(fs.existsSync(`${file}.prev`));
  assert.equal(JSON.parse(fs.readFileSync(`${file}.prev`, 'utf8')).bio, 'one');
});

test('corrupt and unsupported files are copied aside and refused with 500', (t) => {
  const { store, dir } = fixture(t);
  const file = path.join(dir, 'agent_a.json');
  fs.writeFileSync(file, '{ broken');
  assert.throws(() => store.read('agent_a'), (error) => {
    assert.equal(error.status, 500);
    assert.match(error.message, /^Agent life data is unreadable/);
    assert.match(error.message, /a copy was kept as agent_a\.json\.corrupt-/);
    return true;
  });
  const copies = fs.readdirSync(dir).filter((name) => name.startsWith('agent_a.json.corrupt-'));
  assert.equal(copies.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, copies[0]), 'utf8'), '{ broken');
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken', 'the original is left in place');

  // Polling reads the same bad file every few seconds: never copy it again.
  for (let i = 0; i < 3; i += 1) {
    assert.throws(() => store.read('agent_a'), (error) => error.status === 500);
  }
  assert.throws(() => store.save('agent_a', { enabled: true }), (error) => error.status === 500);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken', 'save never overwrites an unreadable file');
  const sameCopies = fs.readdirSync(dir).filter((name) => name.startsWith('agent_a.json.corrupt-'));
  assert.equal(sameCopies.length, 1, 'unchanged bad bytes reuse the copy that is already kept');

  fs.writeFileSync(file, JSON.stringify({ version: 2, agentId: 'agent_a', enabled: true }));
  assert.throws(() => store.read('agent_a'), (error) => {
    assert.equal(error.status, 500);
    assert.match(error.message, /^Agent life data is unreadable/);
    return true;
  });
  const allCopies = fs.readdirSync(dir).filter((name) => name.startsWith('agent_a.json.corrupt-'));
  assert.equal(allCopies.length, 2, 'a changed bad file gets one new copy');
  const newer = allCopies.find((name) => name !== copies[0]);
  assert.match(fs.readFileSync(path.join(dir, newer), 'utf8'), /"version":2/);
});

test('read is forgiving with bad stored values and drops unknown fields', (t) => {
  const { store, dir } = fixture(t);
  const goals = [
    null,
    { id: 'bad id', title: '   ', cadenceMinutes: 5 },
    {
      id: 'goal_keep',
      title: `Keep ${'y'.repeat(200)}`,
      cadenceMinutes: 99999,
      enabled: false,
      lastRunAt: 'not a date',
      lastRunId: 42,
      nextRunAt: '2026-12-24T00:00:00+02:00',
      extra: 1,
    },
  ];
  for (let i = 0; i < 15; i += 1) goals.push({ title: `Goal ${i}`, cadenceMinutes: 60, enabled: true });
  const memories = Array.from({ length: 45 }, (_, i) => ({
    id: `mem_${i}`,
    text: `m${i}-${'z'.repeat(230)}`,
    at: 'bad',
  }));
  const journal = Array.from({ length: 250 }, (_, i) => ({ at: 'bad', text: `j${i}`, goalId: 5, runId: null }));
  fs.writeFileSync(path.join(dir, 'agent_a.json'), JSON.stringify({
    version: 1,
    agentId: 'someone_else',
    enabled: 'yes',
    paused: 1,
    mode: 'turbo',
    bio: `${'x'.repeat(500)}\n`,
    goals,
    memories,
    journal,
    allowedTools: ['fetch_url', 'BAD', 'fetch_url', 'shell', 7, 'tool_1'],
    quietHours: { start: '22:00', end: 'nope' },
    budgets: { dailyRuns: 0, dailyTokens: 10, dailyOutbound: 900 },
    usage: { day: 'bad', runs: -5, tokens: 1e12, outbound: 'x' },
    backoff: { failures: 99, nextAt: 'nope' },
    lastRunAt: 'nope',
    lastRunId: 12,
    updatedAt: T0,
    unknown: 'drop me',
  }));
  const { exists, life } = store.read('agent_a');
  assert.equal(exists, true);
  assert.equal(life.agentId, 'agent_a');
  assert.equal(life.version, 1);
  assert.equal(life.enabled, false);
  assert.equal(life.paused, false);
  assert.equal(life.mode, 'draft');
  assert.equal(life.bio.length, 400);
  assert.equal(life.unknown, undefined);
  assert.ok(life.goals.length <= L.MAX_GOALS);
  const kept = life.goals[0];
  assert.equal(kept.id, 'goal_keep');
  assert.equal(kept.title.length, 120);
  assert.equal(kept.cadenceMinutes, L.DEFAULT_CADENCE_MINUTES);
  assert.equal(kept.enabled, false);
  assert.equal(kept.lastRunAt, '');
  assert.equal(kept.lastRunId, '');
  assert.equal(kept.nextRunAt, '2026-12-23T22:00:00.000Z');
  assert.equal(kept.extra, undefined);
  for (const goal of life.goals) assert.match(goal.id, /^goal_/);
  assert.equal(life.goals.length, 10);
  assert.equal(life.memories.length, 34, 'the newest memories that fit in 8000 chars are kept');
  assert.ok(life.memories.reduce((sum, row) => sum + row.text.length, 0) <= L.MAX_MEMORY_TOTAL_CHARS);
  assert.match(life.memories.at(-1).text, /^m44-/);
  assert.match(life.memories[0].text, /^m11-/);
  assert.equal(life.journal.length, 200);
  assert.equal(life.journal[0].text, 'j50');
  assert.equal(life.journal.at(-1).text, 'j249');
  assert.equal(life.journal.at(-1).goalId, '');
  assert.equal(life.journal.at(-1).runId, '');
  assert.equal(life.journal.at(-1).at, '');
  assert.deepEqual(life.allowedTools, ['fetch_url', 'shell', 'tool_1']);
  assert.deepEqual(life.quietHours, { start: '', end: '' });
  assert.deepEqual(life.budgets, { dailyRuns: 6, dailyTokens: 50000, dailyOutbound: 10 });
  assert.equal(life.usage.day, '');
  assert.equal(life.usage.runs, 0);
  assert.equal(life.usage.tokens, 1000000000);
  assert.equal(life.usage.outbound, 0);
  assert.deepEqual(life.backoff, { failures: 3, nextAt: '' });
  assert.equal(life.lastRunAt, '');
  assert.equal(life.lastRunId, '');
  assert.equal(life.updatedAt, T0);
});

test('remove deletes the record family and prune removes only unknown-agent files', (t) => {
  const { store, dir } = fixture(t);
  store.save('agent_a', { bio: 'a1' });
  store.save('agent_a', { bio: 'a2' });
  store.save('agent_b', { bio: 'b1' });
  assert.ok(fs.existsSync(path.join(dir, 'agent_a.json.prev')));
  assert.deepEqual(store.remove('agent_a'), { ok: true });
  for (const suffix of ['', '.prev', '.tmp']) {
    assert.equal(fs.existsSync(path.join(dir, `agent_a.json${suffix}`)), false);
  }
  assert.equal(store.read('agent_a').exists, false);
  assert.ok(fs.existsSync(path.join(dir, 'agent_b.json')));

  for (const name of ['agent_gone.json', 'agent_gone.json.prev', 'agent_gone.json.tmp', 'agent_gone.json.corrupt-123']) {
    fs.writeFileSync(path.join(dir, name), 'x');
  }
  assert.equal(store.prune(new Set(['agent_a', 'agent_b'])), 3);
  assert.equal(fs.existsSync(path.join(dir, 'agent_gone.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'agent_gone.json.prev')), false);
  assert.equal(fs.existsSync(path.join(dir, 'agent_gone.json.tmp')), false);
  assert.equal(fs.existsSync(path.join(dir, 'agent_gone.json.corrupt-123')), true, 'corrupt copies are kept');
  assert.equal(fs.existsSync(path.join(dir, 'agent_b.json')), true, 'known ids passed as a Set are kept');
  assert.equal(store.prune(['agent_b']), 0);
  const missing = createAgentLivesStore({ dir: path.join(dir, 'never-made'), agentExists: () => true });
  assert.equal(missing.prune(['agent_a']), 0);
});

test('note appends a bounded journal and optional memory', (t) => {
  const { store, clock } = fixture(t);
  assert.throws(() => store.note('agent_a', { text: '   ' }), (error) => {
    assert.equal(error.status, 400);
    assert.match(error.message, /note/);
    return true;
  });
  store.save('agent_a', { enabled: true });
  const first = store.note('agent_a', {
    text: `  ${'n'.repeat(300)}  `,
    remember: '  I  like windows. ',
    goalId: 'goal_1',
    runId: 'run_1',
  });
  assert.equal(first.entry.text.length, L.JOURNAL_CHARS);
  assert.equal(first.entry.at, T0);
  assert.equal(first.entry.goalId, 'goal_1');
  assert.equal(first.entry.runId, 'run_1');
  assert.equal(first.remembered, true);
  assert.equal(first.life.journal.length, 1);
  assert.equal(first.life.memories.length, 1);
  assert.equal(first.life.memories[0].text, 'I like windows.');
  assert.equal(first.life.memories[0].at, T0);
  assert.match(first.life.memories[0].id, /^mem_/);
  assert.equal(first.life.updatedAt, T0);

  clock.value = T1;
  const duplicate = store.note('agent_a', { text: 'Second line.', remember: 'I like windows.' });
  assert.equal(duplicate.remembered, false);
  assert.equal(duplicate.life.memories.length, 1);
  assert.equal(duplicate.life.journal.length, 2);

  const longMemory = store.note('agent_a', { text: 'Learned a lot.', remember: 'r'.repeat(300) });
  assert.equal(longMemory.remembered, true);
  assert.equal(longMemory.life.memories[1].text.length, L.MEMORY_CHARS);

  // Memory caps: 40 entries, 8000 chars total, oldest dropped first.
  const full = store.save('agent_a', {
    memories: Array.from({ length: L.MAX_MEMORIES }, (_, i) => ({ text: `${String(i).padStart(2, '0')}${'m'.repeat(198)}` })),
  }).life;
  assert.equal(full.memories.length, 40);
  const total = full.memories.reduce((sum, row) => sum + row.text.length, 0);
  assert.equal(total, 8000);
  const oldest = full.memories[0].text;
  const after = store.note('agent_a', { text: 'One more.', remember: 'Fresh memory.' }).life;
  assert.equal(after.memories.length, 40);
  assert.ok(after.memories.reduce((sum, row) => sum + row.text.length, 0) <= 8000);
  assert.equal(after.memories.some((row) => row.text === oldest), false, 'the oldest memory is dropped');
  assert.equal(after.memories.at(-1).text, 'Fresh memory.');
  const short = store.save('agent_a', {
    memories: Array.from({ length: L.MAX_MEMORIES }, () => ({ text: 's'.repeat(200) })),
  }).life;
  assert.equal(short.memories.length, 40);
  for (let i = 0; i < 205; i += 1) store.note('agent_a', { text: `line-${i}` });
  const capped = store.read('agent_a').life;
  assert.equal(capped.journal.length, 200);
  assert.equal(capped.journal[0].text, 'line-5');
  assert.equal(capped.journal.at(-1).text, 'line-204');
  assert.equal(store.read('agent_b').exists, false, 'writing one agent never creates another');
});

test('recordRun updates goal, usage, journal and rolls the day', (t) => {
  const { store } = fixture(t);
  const saved = store.save('agent_a', {
    goals: [{ title: 'Read the news', cadenceMinutes: 120 }, { title: 'Tend the garden', cadenceMinutes: 60 }],
  }).life;
  const goalId = saved.goals[0].id;
  const done = store.recordRun('agent_a', {
    runId: 'run_1',
    goalId,
    status: 'completed',
    tokens: 120,
    at: T1,
    summary: '  Found  3 stories. ',
  }).life;
  const goal = done.goals.find((row) => row.id === goalId);
  assert.equal(goal.lastRunAt, T1);
  assert.equal(goal.lastRunId, 'run_1');
  assert.equal(goal.nextRunAt, '2026-12-23T13:00:00.000Z');
  assert.equal(done.goals[1].nextRunAt, '');
  assert.deepEqual(done.usage, { day: '2026-12-23', runs: 1, tokens: 120, outbound: 0 });
  assert.deepEqual(done.backoff, { failures: 0, nextAt: '' });
  assert.equal(done.lastRunAt, T1);
  assert.equal(done.lastRunId, 'run_1');
  assert.equal(done.updatedAt, T1);
  assert.equal(done.paused, false);
  assert.equal(done.journal.at(-1).text, 'Finished “Read the news”: Found 3 stories.');
  assert.equal(done.journal.at(-1).goalId, goalId);
  assert.equal(done.journal.at(-1).runId, 'run_1');
  assert.equal(done.journal.at(-1).at, T1);

  const failed = store.recordRun('agent_a', {
    runId: 'run_2',
    goalId,
    status: 'failed',
    tokens: 'nonsense',
    at: T2,
    summary: 'Timed out reading.',
  }).life;
  assert.deepEqual(failed.usage, { day: '2026-12-23', runs: 2, tokens: 120, outbound: 0 });
  assert.deepEqual(failed.backoff, { failures: 1, nextAt: '2026-12-23T12:15:00.000Z' });
  assert.equal(failed.goals.find((row) => row.id === goalId).nextRunAt, '2026-12-23T14:00:00.000Z');
  assert.equal(failed.journal.at(-1).text, '“Read the news” failed: Timed out reading.');

  const nextDay = store.recordRun('agent_a', {
    runId: 'run_3',
    goalId,
    status: 'completed',
    tokens: 40,
    at: T3,
    summary: 'Read two stories before breakfast.',
  }).life;
  assert.deepEqual(nextDay.usage, { day: '2026-12-24', runs: 1, tokens: 40, outbound: 0 });
  assert.deepEqual(nextDay.backoff, { failures: 0, nextAt: '' });
  assert.equal(nextDay.goals.find((row) => row.id === goalId).nextRunAt, '2026-12-24T02:05:00.000Z');

  const orphan = store.recordRun('agent_a', {
    runId: 'run_4',
    goalId: 'goal_missing',
    status: 'completed',
    tokens: -5,
    at: T3,
    summary: 'Idle check.',
  }).life;
  assert.equal(orphan.usage.runs, 2);
  assert.equal(orphan.usage.tokens, 40);
  assert.equal(orphan.journal.at(-1).text, 'Finished a life goal: Idle check.');
  assert.equal(orphan.goals.length, 2);

  const cancelled = store.recordRun('agent_a', {
    runId: 'run_5',
    goalId,
    status: 'cancelled',
    at: T3,
  }).life;
  assert.equal(cancelled.usage.runs, 3);
  assert.equal(cancelled.journal.at(-1).text, '“Read the news” was stopped.');
  assert.equal(cancelled.backoff.failures, 0);

  assert.throws(() => store.recordRun('agent_a', { status: 'weird' }), (error) => error.status === 400);
  const longSummary = store.recordRun('agent_a', {
    runId: 'run_6',
    goalId,
    status: 'completed',
    at: T3,
    summary: 's'.repeat(400),
  }).life;
  assert.ok(longSummary.journal.at(-1).text.length <= L.JOURNAL_CHARS);
});

test('three failed or capped runs auto-pause; completed and cancelled handle backoff', (t) => {
  const { store } = fixture(t);
  const saved = store.save('agent_a', {
    enabled: true,
    mode: 'assist',
    goals: [{ title: 'Tend the garden', cadenceMinutes: 60 }],
  }).life;
  const goalId = saved.goals[0].id;

  const one = store.recordRun('agent_a', { runId: 'r1', goalId, status: 'failed', at: T1, summary: 'No water.' }).life;
  assert.deepEqual(one.backoff, { failures: 1, nextAt: '2026-12-23T11:15:00.000Z' });
  assert.equal(one.goals[0].nextRunAt, '2026-12-23T12:00:00.000Z');
  assert.equal(one.paused, false);

  // A cancelled run between failures neither adds a failure nor clears the backoff.
  const stop = store.recordRun('agent_a', { runId: 'r2', goalId, status: 'cancelled', at: '2026-12-23T11:05:00.000Z' }).life;
  assert.deepEqual(stop.backoff, { failures: 1, nextAt: '2026-12-23T11:15:00.000Z' });
  assert.equal(stop.journal.at(-1).text, '“Tend the garden” was stopped.');

  // A completed run resets the failure count.
  const reset = store.recordRun('agent_a', { runId: 'r3', goalId, status: 'completed', at: '2026-12-23T11:20:00.000Z' }).life;
  assert.deepEqual(reset.backoff, { failures: 0, nextAt: '' });

  const f1 = store.recordRun('agent_a', { runId: 'r4', goalId, status: 'failed', at: T1 }).life;
  assert.deepEqual(f1.backoff, { failures: 1, nextAt: '2026-12-23T11:15:00.000Z' });
  const f2 = store.recordRun('agent_a', { runId: 'r5', goalId, status: 'failed', at: '2026-12-23T11:30:00.000Z' }).life;
  assert.deepEqual(f2.backoff, { failures: 2, nextAt: '2026-12-23T12:30:00.000Z' });
  assert.equal(f2.goals[0].nextRunAt, '2026-12-23T12:30:00.000Z', 'backoff pushes nextRunAt past the cadence');
  assert.equal(f2.paused, false);
  const f3 = store.recordRun('agent_a', { runId: 'r6', goalId, status: 'capped', at: '2026-12-23T13:00:00.000Z' }).life;
  assert.deepEqual(f3.backoff, { failures: 3, nextAt: '' });
  assert.equal(f3.paused, true);
  assert.equal(f3.journal.at(-1).text, 'Paused after 3 failed runs. Check the run log, then turn Agent Lives back on.');
  assert.equal(f3.journal.at(-2).text, '“Tend the garden” capped');
  assert.equal(f3.goals[0].nextRunAt, '2026-12-23T14:00:00.000Z');

  const gate = canAutoRun(f3, Date.parse('2026-12-23T13:30:00.000Z'), {});
  assert.deepEqual(gate, { ok: false, reason: 'paused' });
});

test('useOutbound enforces the daily cap and rolls the day', (t) => {
  const { store } = fixture(t);
  store.save('agent_a', { budgets: { dailyOutbound: 2 } });
  assert.deepEqual(store.useOutbound('agent_a', { at: T1 }), { ok: true });
  assert.equal(store.read('agent_a').life.usage.outbound, 1);
  assert.deepEqual(store.useOutbound('agent_a', { at: T1 }), { ok: true });
  assert.equal(store.read('agent_a').life.usage.outbound, 2);
  assert.deepEqual(store.useOutbound('agent_a', { at: T1 }), { ok: false });
  assert.equal(store.read('agent_a').life.usage.outbound, 2);
  assert.equal(store.read('agent_a').life.usage.day, '2026-12-23');
  assert.deepEqual(store.useOutbound('agent_a', { at: T3 }), { ok: true });
  const rolled = store.read('agent_a').life.usage;
  assert.deepEqual(rolled, { day: '2026-12-24', runs: 0, tokens: 0, outbound: 1 });

  store.save('agent_b', { budgets: { dailyOutbound: 0 } });
  assert.deepEqual(store.useOutbound('agent_b', { at: T1 }), { ok: false });
  assert.equal(store.read('agent_b').life.usage.outbound, 0);
});

test('setPaused flips the switch and validates its input', (t) => {
  const { store, clock } = fixture(t);
  const saved = store.save('agent_a', { enabled: true }).life;
  assert.equal(saved.paused, false);
  clock.value = T1;
  const paused = store.setPaused('agent_a', true).life;
  assert.equal(paused.paused, true);
  assert.equal(paused.updatedAt, T1);
  assert.equal(store.read('agent_a').life.paused, true);
  assert.equal(store.setPaused('agent_a', false).life.paused, false);
  assert.throws(() => store.setPaused('agent_a', 'yes'), (error) => error.status === 400 && /paused/.test(error.message));
});

test('canAutoRun checks every gate in order', (t) => {
  const nowMs = Date.UTC(2026, 11, 23, 12, 0, 0);
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const base = { ...defaultAgentLife('agent_a'), enabled: true, mode: 'assist' };
  assert.deepEqual(canAutoRun({ ...base, enabled: false }, nowMs, { stopped: true, autoEnabled: false }), { ok: false, reason: 'stopped' });
  assert.deepEqual(canAutoRun({ ...base, enabled: false }, nowMs, { autoEnabled: false }), { ok: false, reason: 'switch' });
  assert.deepEqual(canAutoRun({ ...base, enabled: false }, nowMs), { ok: false, reason: 'disabled' });
  assert.deepEqual(canAutoRun({ ...base, paused: true }, nowMs), { ok: false, reason: 'paused' });
  assert.deepEqual(canAutoRun({ ...base, mode: 'draft' }, nowMs), { ok: false, reason: 'draft' });
  assert.deepEqual(
    canAutoRun({ ...base, backoff: { failures: 1, nextAt: new Date(nowMs + 60000).toISOString() } }, nowMs),
    { ok: false, reason: 'backoff' },
  );
  assert.deepEqual(
    canAutoRun({ ...base, backoff: { failures: 1, nextAt: new Date(nowMs - 1).toISOString() } }, nowMs),
    { ok: true, reason: '' },
  );
  const quietNow = new Date(2026, 11, 23, 23, 0, 0).getTime();
  assert.deepEqual(
    canAutoRun({ ...base, quietHours: { start: '22:00', end: '07:00' } }, quietNow),
    { ok: false, reason: 'quiet' },
  );
  assert.deepEqual(
    canAutoRun({ ...base, usage: { day, runs: 6, tokens: 0, outbound: 0 } }, nowMs),
    { ok: false, reason: 'runs-budget' },
  );
  assert.deepEqual(
    canAutoRun({ ...base, usage: { day, runs: 1, tokens: 50000, outbound: 0 } }, nowMs),
    { ok: false, reason: 'tokens-budget' },
  );
  assert.deepEqual(canAutoRun({ ...base, usage: { day, runs: 5, tokens: 49999, outbound: 0 } }, nowMs), { ok: true, reason: '' });
  assert.deepEqual(canAutoRun({ ...base, mode: 'autonomous' }, nowMs), { ok: true, reason: '' });
  assert.deepEqual(
    canAutoRun({ ...base, usage: { day: '2000-01-01', runs: 999, tokens: 999999, outbound: 999 } }, nowMs),
    { ok: true, reason: '' },
    'a stale usage day counts as zero',
  );
  assert.deepEqual(canAutoRun(null, nowMs), { ok: false, reason: 'disabled' });
});

test('nextDueGoal picks the earliest due enabled goal, then goal order', () => {
  const now = Date.parse('2026-12-23T12:00:00.000Z');
  const life = (goals) => ({ ...defaultAgentLife('agent_a'), goals });
  assert.equal(nextDueGoal(life([]), now), null);
  assert.equal(nextDueGoal(null, now), null);

  const never = { id: 'goal_a', title: 'Never run', cadenceMinutes: 60, enabled: true, lastRunAt: '', nextRunAt: '' };
  assert.equal(nextDueGoal(life([never]), now), never);
  assert.equal(nextDueGoal(life([{ ...never, enabled: false }]), now), null);
  assert.equal(nextDueGoal(life([{ ...never, title: '   ' }]), now), null);
  assert.equal(nextDueGoal(life([{ ...never, enabled: undefined }]), now)?.id, 'goal_a', 'missing enabled counts as on');

  const ran = {
    id: 'goal_b',
    title: 'Ran recently',
    cadenceMinutes: 60,
    enabled: true,
    lastRunAt: '2026-12-23T11:30:00.000Z',
    nextRunAt: '',
  };
  assert.equal(nextDueGoal(life([ran]), now), null, 'not due until 12:30');
  assert.equal(nextDueGoal(life([ran]), Date.parse('2026-12-23T12:30:00.000Z'))?.id, 'goal_b');

  const pushed = { ...ran, nextRunAt: '2026-12-23T14:00:00.000Z' };
  assert.equal(nextDueGoal(life([pushed]), now), null, 'nextRunAt overrides cadence');
  assert.equal(nextDueGoal(life([pushed]), Date.parse('2026-12-23T14:00:00.000Z'))?.id, 'goal_b');

  const dueEarlier = {
    id: 'goal_c', title: 'Older', cadenceMinutes: 60, enabled: true,
    lastRunAt: '2026-12-23T08:00:00.000Z', nextRunAt: '',
  };
  const dueLater = {
    id: 'goal_d', title: 'Recent', cadenceMinutes: 60, enabled: true,
    lastRunAt: '2026-12-23T10:30:00.000Z', nextRunAt: '',
  };
  assert.equal(nextDueGoal(life([dueLater, dueEarlier]), now)?.id, 'goal_c');
  const tieA = { id: 'goal_e', title: 'Tie A', cadenceMinutes: 60, enabled: true, lastRunAt: '2026-12-23T09:00:00.000Z', nextRunAt: '' };
  const tieB = { id: 'goal_f', title: 'Tie B', cadenceMinutes: 60, enabled: true, lastRunAt: '2026-12-23T09:00:00.000Z', nextRunAt: '' };
  assert.equal(nextDueGoal(life([tieA, tieB]), now)?.id, 'goal_e');
  assert.equal(goalById(life([tieA, never]), 'goal_a')?.id, 'goal_a');
  assert.equal(goalById(life([tieA]), 'goal_missing'), null);
  assert.equal(goalById(null, 'goal_a'), null);
});

test('quiet hours handle normal windows, overnight windows and boundaries', () => {
  const at = (hours, minutes = 0) => new Date(2026, 11, 23, hours, minutes, 0);
  assert.equal(inQuietHours({ start: '', end: '' }, at(12)), false);
  assert.equal(inQuietHours({ start: '09:00', end: '17:00' }, at(12)), true);
  assert.equal(inQuietHours({ start: '09:00', end: '17:00' }, at(8, 59)), false);
  assert.equal(inQuietHours({ start: '09:00', end: '17:00' }, at(9, 0)), true);
  assert.equal(inQuietHours({ start: '09:00', end: '17:00' }, at(16, 59)), true);
  assert.equal(inQuietHours({ start: '09:00', end: '17:00' }, at(17, 0)), false);
  assert.equal(inQuietHours({ start: '22:00', end: '07:00' }, at(21, 59)), false);
  assert.equal(inQuietHours({ start: '22:00', end: '07:00' }, at(22, 0)), true);
  assert.equal(inQuietHours({ start: '22:00', end: '07:00' }, at(23, 30)), true);
  assert.equal(inQuietHours({ start: '22:00', end: '07:00' }, at(0, 0)), true);
  assert.equal(inQuietHours({ start: '22:00', end: '07:00' }, at(6, 59)), true);
  assert.equal(inQuietHours({ start: '22:00', end: '07:00' }, at(7, 0)), false);
  assert.equal(inQuietHours({ start: '22:00', end: '07:00' }, at(12)), false);
  assert.equal(inQuietHours({ start: '08:00', end: '08:00' }, at(8)), false);
  assert.equal(inQuietHours({ start: 'bad', end: '07:00' }, at(23)), false);
  assert.equal(inQuietHours({ start: '22:00', end: '' }, at(23)), false);
  assert.equal(inQuietHours(null, at(23)), false);
  assert.equal(inQuietHours({ start: '13:00', end: '01:00' }, at(12)), false);
});

test('lifeToolAllowed only grants listed tools in autonomous mode', () => {
  const base = { ...defaultAgentLife('agent_a'), allowedTools: ['mail_send', 'fetch_url'] };
  assert.equal(lifeToolAllowed({ ...base, mode: 'autonomous' }, 'mail_send'), true);
  assert.equal(lifeToolAllowed({ ...base, mode: 'autonomous' }, 'shell'), false);
  assert.equal(lifeToolAllowed({ ...base, mode: 'assist' }, 'mail_send'), false);
  assert.equal(lifeToolAllowed({ ...base, mode: 'draft' }, 'mail_send'), false);
  assert.equal(lifeToolAllowed({ ...base, mode: 'autonomous' }, ''), false);
  assert.equal(lifeToolAllowed({ ...base, mode: 'autonomous' }, null), false);
  assert.equal(lifeToolAllowed(null, 'mail_send'), false);
  assert.equal(lifeToolAllowed({ mode: 'autonomous' }, 'mail_send'), false);
});

test('lifePrompt carries only life fields, is bounded and tells the agent to journal', () => {
  const lives = {
    ...defaultAgentLife('agent_a'),
    bio: 'I keep the office plants alive.',
    goals: [
      { id: 'goal_1', title: 'Read the news', cadenceMinutes: 120, enabled: true, lastRunAt: '', lastRunId: '', nextRunAt: '' },
      { id: 'goal_2', title: 'Hidden goal', cadenceMinutes: 60, enabled: false, lastRunAt: '', lastRunId: '', nextRunAt: '' },
    ],
    memories: [{ id: 'mem_1', text: 'I like windows.', at: T0 }],
    journal: Array.from({ length: 15 }, (_, i) => ({ at: T0, text: `journal-${i}`, goalId: '', runId: '' })),
    instructions: 'SECRET INSTRUCTIONS',
    memory: 'SECRET MEMORY',
    session: 'SECRET SESSION',
    secrets: 'SECRET TOKEN',
    task: 'SECRET TASK',
    output: 'SECRET OUTPUT',
  };
  const prompt = lifePrompt(lives, { id: 'goal_1', title: 'Read the news' }, { nowMs: Date.parse(T0) });
  assert.equal(typeof prompt.system, 'string');
  assert.equal(typeof prompt.goal, 'string');
  assert.ok(prompt.system.startsWith('Your own life (Agent Lives):'));
  assert.ok(prompt.system.includes('not a task from the owner'));
  assert.ok(prompt.system.includes('I keep the office plants alive.'));
  assert.ok(prompt.system.includes('Read the news'));
  assert.ok(prompt.system.includes('I like windows.'));
  assert.ok(prompt.system.includes('journal_note'));
  assert.ok(prompt.system.includes('Do not claim work you did not do'));
  assert.ok(prompt.system.includes('Today is 2026-12-23 (UTC).'));
  assert.ok(prompt.system.includes('journal-14'));
  assert.ok(prompt.system.includes('journal-3'));
  assert.ok(!prompt.system.includes('journal-2'), 'only the last 12 journal lines are shown');
  assert.ok(!prompt.system.includes('Hidden goal'), 'disabled goals are not listed');
  for (const secret of ['SECRET INSTRUCTIONS', 'SECRET MEMORY', 'SECRET SESSION', 'SECRET TOKEN', 'SECRET TASK', 'SECRET OUTPUT']) {
    assert.ok(!prompt.system.includes(secret), secret);
    assert.ok(!prompt.goal.includes(secret), secret);
  }
  assert.ok(prompt.goal.startsWith('This is your own Agent Lives run for your goal: “Read the news”.'));
  assert.ok(prompt.goal.includes('journal_note'));
  assert.ok(prompt.goal.includes('Do not claim anything you did not do'));

  const huge = {
    ...defaultAgentLife('agent_a'),
    bio: 'b'.repeat(L.BIO_CHARS),
    goals: Array.from({ length: L.MAX_GOALS }, (_, i) => ({
      id: `goal_${i}`, title: `Goal ${i} ${'t'.repeat(100)}`, cadenceMinutes: 60, enabled: true,
      lastRunAt: '', lastRunId: '', nextRunAt: '',
    })),
    memories: Array.from({ length: L.MAX_MEMORIES }, (_, i) => ({
      id: `mem_${i}`, text: `MEM-${String(i).padStart(2, '0')}-${'m'.repeat(230)}`, at: T0,
    })),
    journal: Array.from({ length: L.MAX_JOURNAL }, (_, i) => ({ at: T0, text: `J-${String(i).padStart(3, '0')}-${'j'.repeat(270)}`, goalId: '', runId: '' })),
  };
  const bounded = lifePrompt(huge, { title: 'g'.repeat(L.GOAL_TITLE_CHARS) });
  assert.ok(bounded.system.length <= L.PROMPT_CHARS, `system is ${bounded.system.length} chars`);
  assert.ok(bounded.system.includes('J-199-'), 'the newest journal line is kept');
  assert.ok(bounded.system.includes('MEM-39-'), 'the newest memory is kept');
  assert.ok(!bounded.system.includes('MEM-00-'), 'older memories are dropped when the budget is full');
  assert.ok(!bounded.system.includes('journal-0'));
  assert.ok(bounded.goal.startsWith('This is your own Agent Lives run for your goal: “'));
  assert.ok(bounded.goal.includes('g'.repeat(L.GOAL_TITLE_CHARS)));

  const fallback = lifePrompt(defaultAgentLife('agent_a'), {});
  assert.ok(fallback.goal.startsWith('This is your own Agent Lives run for your goal: “My goal”.'));
  assert.ok(fallback.system.length <= L.PROMPT_CHARS);
});

test('effectiveUsage reports today or zeroes after the day rolls', () => {
  const day = '2026-12-23';
  const life = { usage: { day, runs: 3, tokens: 420, outbound: 2 } };
  assert.deepEqual(effectiveUsage(life, new Date('2026-12-23T23:59:59.000Z')), { day, runs: 3, tokens: 420, outbound: 2 });
  assert.deepEqual(effectiveUsage(life, new Date('2026-12-24T00:00:00.000Z')), { day: '2026-12-24', runs: 0, tokens: 0, outbound: 0 });
  assert.deepEqual(effectiveUsage(null, new Date('2026-12-23T01:00:00.000Z')), { day, runs: 0, tokens: 0, outbound: 0 });
  assert.deepEqual(effectiveUsage({ usage: { day, runs: -2, tokens: 'x', outbound: 1e12 } }, new Date(T0)), {
    day, runs: 0, tokens: 0, outbound: 1000000,
  });
});

test('a cleared life stays cleared when an older run tries to write to it', (t) => {
  const { store, dir } = fixture(t);
  const file = path.join(dir, 'agent_a.json');
  assert.deepEqual(store.recordRun('agent_a', { status: 'completed' }), { life: null, skipped: true });
  assert.equal(fs.existsSync(file), false, 'recordRun does not create a default record');
  assert.throws(() => store.note('agent_a', { text: 'late note' }), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /not set up/);
    return true;
  });
  assert.equal(fs.existsSync(file), false, 'note does not create a default record');
  assert.deepEqual(store.useOutbound('agent_a'), { ok: false });
  assert.equal(fs.existsSync(file), false, 'useOutbound does not create a default record');

  store.save('agent_a', { enabled: true, goals: [{ title: 'Read the news', cadenceMinutes: 120 }] });
  store.remove('agent_a');
  assert.deepEqual(store.recordRun('agent_a', { status: 'failed', summary: 'Late failure.' }), { life: null, skipped: true });
  assert.equal(fs.existsSync(file), false);
});
