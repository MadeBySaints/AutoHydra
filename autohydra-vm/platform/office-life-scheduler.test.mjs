import assert from 'node:assert/strict';
import test from 'node:test';
import { createOfficeLifeScheduler } from './office-life-scheduler.mjs';

const placedLife = (ids = ['a', 'b']) => ({
  settings: { ideasEnabled: true },
  summoned: ids,
  positions: Object.fromEntries(ids.map((id, index) => [id, { u: index + 1, v: 1 }])),
});
const localAgent = (id, workspaceId, officeId = 'office_a', patch = {}) => ({
  id, name: id.toUpperCase(), officeId, workspaceId, workspaceName: 'Project Alpha', provider: 'local', model: 'qwen3:4b', ...patch,
});

function harness({ states, logs = {}, stopped = false, capacity = true, brainstormRun, now = () => 0, isBusy = () => false } = {}) {
  const called = [];
  const read = [];
  let releases = 0;
  let errors = 0;
  const scheduler = createOfficeLifeScheduler({
    listOfficeIds: () => Object.keys(states || {}),
    getOfficeState: (officeId) => states[officeId],
    readAgentLogs: (workspaceId, agentId, agentName) => { read.push({ workspaceId, agentId, agentName }); return logs[agentId] || []; },
    brainstorm: { run: async (args) => { called.push(args); return brainstormRun ? brainstormRun(args) : { status: 'created', idea: { id: 'idea_a' } }; } },
    isStopped: () => stopped,
    reserveCapacity: () => (typeof capacity === 'function' ? capacity() : capacity) ? () => { releases += 1; } : null,
    isAgentBusy: isBusy,
    redact: (value) => String(value).replace('token-secret', '[redacted]'),
    now,
    onError: () => { errors += 1; },
  });
  return { scheduler, called, read, get releases() { return releases; }, get errors() { return errors; } };
}

test('scheduler scopes to placed office agents, groups by workspace, and redacts short log summaries', async () => {
  const states = {
    office_a: {
      life: placedLife(['a', 'b', 'c', 'd', 'not_placed']),
      agents: [
        localAgent('a', 'ws-a'), localAgent('b', 'ws-a'),
        localAgent('c', 'ws-b', 'office_a'),
        localAgent('d', 'ws-b', 'office_b'),
        localAgent('not_placed', 'ws-a'),
        localAgent('remote', 'ws-a', 'office_a', { provider: 'anthropic', model: 'claude' }),
      ],
    },
  };
  delete states.office_a.life.positions.not_placed;
  const logs = {
    a: [
      { agentId: 'a', taskName: 'Draft chapter', status: 'completed', output: 'ignore output content' },
      { agentId: 'other', taskName: 'Other agent file.txt', status: 'failed', output: 'secret' },
      { agentId: 'a', taskName: 'Read C:\\private\\file.md token-secret', status: 'failed', error: 'should not be used' },
    ],
    b: [{ agentId: 'b', taskName: 'Map character arc', status: 'completed', output: 'do not include' }],
  };
  const h = harness({ states, logs });
  const result = await h.scheduler.tick();
  assert.equal(result.length, 1);
  assert.equal(h.called.length, 1);
  assert.equal(h.called[0].project, 'Project Alpha');
  assert.deepEqual(h.called[0].agents.map((agent) => agent.id), ['a', 'b']);
  assert.deepEqual(Object.keys(h.called[0].logSummaries).sort(), ['a', 'b']);
  assert.match(h.called[0].logSummaries.a[0], /Draft chapter/);
  assert.match(h.called[0].logSummaries.a[1], /\[path\]/);
  assert.match(h.called[0].logSummaries.a[1], /\[redacted\]/);
  assert.doesNotMatch(JSON.stringify(h.called[0].logSummaries), /ignore output|should not be used|Other agent/);
  assert.deepEqual(h.read.map((row) => row.agentId).sort(), ['a', 'b']);
  assert.equal(h.releases, 1);
});

test('disabled and stopped offices do not start a brainstorm', async () => {
  const disabled = { life: { ...placedLife(), settings: { ideasEnabled: false } }, agents: [localAgent('a', 'ws-a'), localAgent('b', 'ws-a')] };
  const off = harness({ states: { office_a: disabled } });
  await off.scheduler.tick();
  assert.equal(off.called.length, 0);
  assert.equal(off.read.length, 0);

  const stopped = harness({ states: { office_a: { life: placedLife(), agents: [localAgent('a', 'ws-a'), localAgent('b', 'ws-a')] } }, stopped: true });
  await stopped.scheduler.tick();
  assert.equal(stopped.called.length, 0);
});

test('success has a 15-minute office cooldown and failures also cool down in memory', async () => {
  let time = 1000;
  const state = { life: placedLife(), agents: [localAgent('a', 'ws-a'), localAgent('b', 'ws-a')] };
  const h = harness({ states: { office_a: state }, now: () => time });
  await h.scheduler.tick();
  time += 14 * 60 * 1000;
  await h.scheduler.tick();
  assert.equal(h.called.length, 1);
  time += 60 * 1000;
  await h.scheduler.tick();
  assert.equal(h.called.length, 2);

  let failureTime = 2000;
  const failed = harness({
    states: { office_a: state }, now: () => failureTime,
    brainstormRun: async () => { throw new Error('model unavailable'); },
  });
  const first = await failed.scheduler.tick();
  assert.equal(first[0].status, 'failed');
  failureTime += 15 * 60 * 1000 - 1;
  await failed.scheduler.tick();
  assert.equal(failed.called.length, 1, 'failure cooldown prevents a second model attempt');
  assert.equal(failed.errors, 1);
});

test('capacity refusal does not read logs or consume the cooldown', async () => {
  let available = false;
  let time = 10;
  const state = { life: placedLife(), agents: [localAgent('a', 'ws-a'), localAgent('b', 'ws-a')] };
  const h = harness({ states: { office_a: state }, now: () => time, capacity: () => available });
  await h.scheduler.tick();
  assert.equal(h.read.length, 0);
  assert.equal(h.called.length, 0);
  available = true;
  await h.scheduler.tick();
  assert.equal(h.called.length, 1, 'the same scheduler retries as soon as shared capacity returns');
  assert.equal(h.releases, 1);
});
