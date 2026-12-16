import assert from 'node:assert/strict';
import test from 'node:test';
import { createOfficeLifeBrainstorm } from './office-life-brainstorm.mjs';

const life = () => ({ settings: { ideasEnabled: true } });
const agents = [
  { id: 'ada', name: 'Ada', provider: 'local', model: 'qwen3:4b' },
  { id: 'bo', name: 'Bo', provider: 'llamacpp', model: 'local-7b' },
];
const logs = { ada: ['Ada approved recent summary'], bo: ['Bo approved recent summary'] };
const finalJson = JSON.stringify({ title: 'Link the clues', summary: 'Use the two research notes to connect the open question.' });

test('brainstorm stays off until enabled', async () => {
  let calls = 0;
  const engine = createOfficeLifeBrainstorm({
    generate: async () => { calls += 1; return 'unexpected'; },
    addIdea: async () => { throw new Error('must not persist'); },
  });
  assert.deepEqual(await engine.run({ officeId: 'office_a', life: { settings: { ideasEnabled: false } } }), {
    status: 'skipped', reason: 'disabled',
  });
  assert.equal(calls, 0);
});

test('participants take sequential turns on their configured local models before a JSON proposal is stored', async () => {
  const calls = [];
  const stored = [];
  const engine = createOfficeLifeBrainstorm({
    generate: async (request) => {
      calls.push(request);
      return request.format === 'json' ? finalJson : `A thought from ${request.speaker.name}.`;
    },
    addIdea: async (officeId, proposal) => {
      stored.push({ officeId, proposal });
      return { idea: { id: 'proposal_1', ...proposal } };
    },
  });
  const result = await engine.run({ officeId: 'office_a', life: life(), project: 'Novel', agents, logSummaries: logs });
  assert.deepEqual(calls.map((row) => `${row.provider}:${row.model}:${row.speaker.name}`), [
    'local:qwen3:4b:Ada', 'llamacpp:local-7b:Bo', 'local:qwen3:4b:Ada', 'llamacpp:local-7b:Bo', 'local:qwen3:4b:Ada',
  ]);
  assert.match(calls[0].prompt, /Ada approved recent summary/);
  assert.doesNotMatch(calls[0].prompt, /Bo approved recent summary/);
  assert.match(calls[1].prompt, /Bo approved recent summary/);
  assert.doesNotMatch(calls[1].prompt, /Ada approved recent summary/);
  assert.ok(calls.every((row) => row.tools === false));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].officeId, 'office_a');
  assert.deepEqual(stored[0].proposal, {
    project: 'Novel', title: 'Link the clues', summary: 'Use the two research notes to connect the open question.', participantIds: ['ada', 'bo'],
  });
  assert.deepEqual(result, { status: 'created', idea: { id: 'proposal_1', ...stored[0].proposal } });
});

test('malformed final output never adds a proposal', async () => {
  let writes = 0;
  let calls = 0;
  const engine = createOfficeLifeBrainstorm({
    generate: async (request) => {
      calls += 1;
      return request.format === 'json' ? 'Here is a brainstorm, not JSON.' : 'A useful thought.';
    },
    addIdea: async () => { writes += 1; },
  });
  await assert.rejects(engine.run({ officeId: 'office_a', life: life(), project: 'Novel', agents, logSummaries: logs }), /must be a JSON proposal/);
  assert.equal(calls, 5);
  assert.equal(writes, 0);
});

test('default global limit serializes brainstorms across offices', async () => {
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  let calls = 0;
  let writes = 0;
  const engine = createOfficeLifeBrainstorm({
    generate: async (request) => {
      calls += 1;
      if (calls === 1) await gate;
      return request.format === 'json' ? finalJson : 'One small thought.';
    },
    addIdea: async (officeId, proposal) => { writes += 1; return { idea: { id: 'one', ...proposal } }; },
  });
  const args = { officeId: 'office_a', life: life(), project: 'Novel', agents, logSummaries: logs };
  const first = engine.run(args);
  await assert.rejects(engine.run({ ...args, officeId: 'office_b' }), (error) => error.code === 'BRAINSTORM_BUSY');
  releaseFirst();
  assert.equal((await first).status, 'created');
  assert.equal(writes, 1);
});

test('global limit of two allows two rounds and blocks the third', async () => {
  let release;
  let bothEntered;
  const gate = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { bothEntered = resolve; });
  let calls = 0;
  let writes = 0;
  const engine = createOfficeLifeBrainstorm({
    getConcurrencyLimit: () => 2,
    generate: async (request) => {
      calls += 1;
      if (calls <= 2) {
        if (calls === 2) bothEntered();
        await gate;
      }
      return request.format === 'json' ? finalJson : 'A small idea.';
    },
    addIdea: async (officeId, proposal) => { writes += 1; return { idea: { id: `idea_${writes}`, ...proposal } }; },
  });
  const args = { life: life(), project: 'Novel', agents, logSummaries: logs };
  const first = engine.run({ ...args, officeId: 'office_a' });
  const second = engine.run({ ...args, officeId: 'office_b' });
  await entered;
  await assert.rejects(engine.run({ ...args, officeId: 'office_c' }), (error) => error.code === 'BRAINSTORM_BUSY');
  release();
  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map((row) => row.status), ['created', 'created']);
  assert.equal(writes, 2);
});

test('global limit zero leaves brainstorm concurrency uncapped', async () => {
  let release;
  let allEntered;
  const gate = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { allEntered = resolve; });
  let calls = 0;
  let writes = 0;
  const engine = createOfficeLifeBrainstorm({
    getConcurrencyLimit: () => 0,
    generate: async (request) => {
      calls += 1;
      if (calls <= 3) {
        if (calls === 3) allEntered();
        await gate;
      }
      return request.format === 'json' ? finalJson : 'A small idea.';
    },
    addIdea: async (officeId, proposal) => { writes += 1; return { idea: { id: `idea_${writes}`, ...proposal } }; },
  });
  const args = { life: life(), project: 'Novel', agents, logSummaries: logs };
  const rounds = ['office_a', 'office_b', 'office_c'].map((officeId) => engine.run({ ...args, officeId }));
  await allEntered;
  release();
  const results = await Promise.all(rounds);
  assert.equal(results.length, 3);
  assert.ok(results.every((row) => row.status === 'created'));
  assert.equal(writes, 3);
});
