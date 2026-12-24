/** The World core module: world record, soul and the two bounded prompt blocks. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLD_LIMITS,
  DEFAULT_WORLD_NAME,
  ARCHITECT_DEFAULT_SKILLS,
  defaultWorld,
  normalizeWorld,
  validWorld,
  normalizeSoul,
  validSoul,
  soulText,
  goalFromAim,
  architectBlock,
} from './world.mjs';

function throws400(fn, pattern) {
  assert.throws(fn, (error) => {
    assert.equal(error.status, 400, 'error carries status 400');
    assert.match(error.message, pattern);
    return true;
  });
}

test('constants: limits and default skills are frozen and exact', () => {
  assert.ok(Object.isFrozen(WORLD_LIMITS));
  assert.ok(Object.isFrozen(ARCHITECT_DEFAULT_SKILLS));
  assert.equal(DEFAULT_WORLD_NAME, 'My world');
  assert.deepEqual([...ARCHITECT_DEFAULT_SKILLS], [
    'files', 'web', 'memory', 'ask', 'deliver', 'runs', 'tasks', 'studio',
    'plan', 'notes', 'budget', 'schedule',
  ]);
  assert.equal(WORLD_LIMITS.NAME_CHARS, 80);
  assert.equal(WORLD_LIMITS.AIM_CHARS, 600);
  assert.equal(WORLD_LIMITS.GOAL_CHARS, 120);
  assert.equal(WORLD_LIMITS.SOUL_PURPOSE_CHARS, 400);
  assert.equal(WORLD_LIMITS.SOUL_VALUES_MAX, 8);
  assert.equal(WORLD_LIMITS.SOUL_VALUE_CHARS, 60);
  assert.equal(WORLD_LIMITS.SOUL_VOICE_CHARS, 200);
  assert.equal(WORLD_LIMITS.SOUL_BOUNDARIES_CHARS, 400);
  assert.equal(WORLD_LIMITS.WORLD_BLOCK_CHARS, 3200);
  assert.equal(WORLD_LIMITS.WORLD_BLOCK_AGENTS, 24);
  assert.equal(WORLD_LIMITS.WORLD_BLOCK_TASKS, 12);
  assert.equal(WORLD_LIMITS.WORLD_BLOCK_RUNS, 5);
});

test('defaultWorld: every field empty, and a fresh object each call', () => {
  const world = defaultWorld();
  assert.deepEqual(world, { name: '', aim: '', architectId: '', workspaceId: '', createdAt: '', updatedAt: '' });
  assert.notEqual(world, defaultWorld());
  world.name = 'changed';
  assert.equal(defaultWorld().name, '');
});

test('normalizeWorld: forgiving read, truncation, ISO dates and unknown fields dropped', () => {
  const out = normalizeWorld({
    name: '  My   World  ',
    aim: 'a'.repeat(700),
    architectId: 'agent_1',
    workspaceId: 'ws_1',
    createdAt: '2026-12-24T10:00:00.000Z',
    updatedAt: 'not a date',
    extra: 'drop me',
  });
  assert.equal(out.name, 'My World');
  assert.equal(out.aim.length, 600);
  assert.equal(out.architectId, 'agent_1');
  assert.equal(out.workspaceId, 'ws_1');
  assert.equal(out.createdAt, '2026-12-24T10:00:00.000Z');
  assert.equal(out.updatedAt, '');
  assert.deepEqual(Object.keys(out), ['name', 'aim', 'architectId', 'workspaceId', 'createdAt', 'updatedAt']);
  assert.equal(normalizeWorld({ name: 'x'.repeat(100) }).name.length, 80);
  assert.equal(normalizeWorld({ name: 42 }).name, '42');
  assert.deepEqual(normalizeWorld(null), defaultWorld());
  assert.deepEqual(normalizeWorld('nope'), defaultWorld());
  assert.deepEqual(normalizeWorld([]), defaultWorld());
  assert.equal(normalizeWorld({ name: ' world ' }).name, 'world');
  assert.equal(normalizeWorld({ aim: '  one\n two  ' }).aim, 'one two');
  assert.equal(normalizeWorld({ architectId: 'x'.repeat(121) }).architectId, '');
  assert.equal(normalizeWorld({ updatedAt: '2026-12-24T10:00:00+02:00' }).updatedAt, '2026-12-24T08:00:00.000Z');
});

test('normalizeWorld: dangling agent and workspace ids are cleared, including a throwing check', () => {
  const out = normalizeWorld(
    { name: 'W', architectId: 'agent_gone', workspaceId: 'ws_gone' },
    { agentExists: (id) => id === 'agent_ok', workspaceExists: (id) => id === 'ws_ok' },
  );
  assert.equal(out.name, 'W');
  assert.equal(out.architectId, '');
  assert.equal(out.workspaceId, '');
  const kept = normalizeWorld(
    { name: 'W', architectId: 'agent_ok', workspaceId: 'ws_ok' },
    { agentExists: (id) => id === 'agent_ok', workspaceExists: (id) => id === 'ws_ok' },
  );
  assert.equal(kept.architectId, 'agent_ok');
  assert.equal(kept.workspaceId, 'ws_ok');
  const thrown = normalizeWorld({ architectId: 'agent_x', workspaceId: 'ws_x' }, {
    agentExists: () => { throw new Error('boom'); },
    workspaceExists: () => { throw new Error('boom'); },
  });
  assert.equal(thrown.architectId, '');
  assert.equal(thrown.workspaceId, '');
});

test('validWorld: omitted fields keep their value; only the four editable fields return', () => {
  const existing = { name: 'My world', aim: 'old aim', architectId: 'agent_1', workspaceId: 'ws_1', createdAt: 'x', updatedAt: 'y' };
  const checks = { agentExists: (id) => id === 'agent_1' || id === 'agent_2', workspaceExists: (id) => id === 'ws_1' };
  const out = validWorld({ aim: '  new   aim  ' }, existing, checks);
  assert.deepEqual(out, { name: 'My world', aim: 'new aim', architectId: 'agent_1', workspaceId: 'ws_1' });
  assert.deepEqual(Object.keys(out), ['name', 'aim', 'architectId', 'workspaceId']);
  const adopt = validWorld({ architectId: 'agent_2', workspaceId: '' }, existing, checks);
  assert.equal(adopt.architectId, 'agent_2');
  assert.equal(adopt.workspaceId, '');
  const clear = validWorld({ architectId: '', workspaceId: '' }, existing, checks);
  assert.equal(clear.architectId, '');
  assert.equal(clear.workspaceId, '');
  assert.equal(clear.name, 'My world');
  assert.deepEqual(validWorld(null, existing, checks), { name: 'My world', aim: 'old aim', architectId: 'agent_1', workspaceId: 'ws_1' });
  assert.equal(validWorld({ name: 'New' }, existing, checks).name, 'New');
  assert.deepEqual(validWorld({ name: 'Fresh' }), { name: 'Fresh', aim: '', architectId: '', workspaceId: '' });
});

test('validWorld: bad explicit values are 400 with the field named', () => {
  const checks = { agentExists: () => false, workspaceExists: () => false };
  throws400(() => validWorld({ name: '' }, {}, checks), /`name` needs 1 to 80 characters/);
  throws400(() => validWorld({ name: '   ' }, {}, checks), /`name` needs 1 to 80 characters/);
  throws400(() => validWorld({ name: 'x'.repeat(81) }, {}, checks), /`name` needs 1 to 80 characters/);
  assert.equal(validWorld({ name: 'x'.repeat(80) }, {}, checks).name.length, 80);
  throws400(() => validWorld({ aim: 'a'.repeat(601) }, {}, checks), /`aim` is limited to 600 characters/);
  assert.equal(validWorld({ aim: 'a'.repeat(600) }, {}, checks).aim.length, 600);
  throws400(() => validWorld({ architectId: 'agent_nope' }, {}, checks), /That architect agent does not exist\./);
  throws400(() => validWorld({ architectId: 'x'.repeat(121) }, {}, checks), /That architect agent does not exist\./);
  throws400(() => validWorld({ workspaceId: 'ws_nope' }, {}, checks), /That workspace does not exist\./);
  throws400(() => validWorld({ workspaceId: 'x'.repeat(121) }, {}, checks), /That workspace does not exist\./);
});

test('validWorld: an unchanged dangling id is cleaned instead of blocking the save', () => {
  const checks = { agentExists: () => false, workspaceExists: () => false };
  const cleaned = validWorld({ name: 'Still mine' }, { name: 'Old', architectId: 'agent_dead', workspaceId: 'ws_dead' }, checks);
  assert.equal(cleaned.name, 'Still mine');
  assert.equal(cleaned.architectId, '');
  assert.equal(cleaned.workspaceId, '');
});

test('validSoul: null clears; a soul needs a purpose; returns the four editable fields only', () => {
  assert.equal(validSoul(undefined), null);
  assert.equal(validSoul(null), null);
  throws400(() => validSoul('hi'), /`soul` must be an object with a purpose/);
  throws400(() => validSoul([]), /`soul` must be an object with a purpose/);
  throws400(() => validSoul({}), /`soul\.purpose` needs 1 to 400 characters/);
  throws400(() => validSoul({ purpose: '   ' }), /`soul\.purpose` needs 1 to 400 characters/);
  throws400(() => validSoul({ purpose: 'x'.repeat(401) }), /`soul\.purpose` needs 1 to 400 characters/);
  const full = validSoul({
    purpose: '  Keep   things moving. ',
    values: ['Tell the truth', ' ', 'Small steps'],
    voice: 'Calm',
    boundaries: 'No spending',
    updatedAt: '2026-01-01T00:00:00.000Z',
    extra: 'ignored',
  });
  assert.deepEqual(full, {
    purpose: 'Keep things moving.',
    values: ['Tell the truth', 'Small steps'],
    voice: 'Calm',
    boundaries: 'No spending',
  });
  assert.deepEqual(Object.keys(full), ['purpose', 'values', 'voice', 'boundaries']);
  assert.deepEqual(validSoul({ purpose: 'p' }), { purpose: 'p', values: [], voice: '', boundaries: '' });
  assert.equal(validSoul({ purpose: 'x'.repeat(400) }).purpose.length, 400);
});

test('validSoul: values, voice and boundaries bounds', () => {
  throws400(() => validSoul({ purpose: 'p', values: 'one' }), /`soul\.values` must be a list of up to 8 values/);
  throws400(() => validSoul({ purpose: 'p', values: [1] }), /`soul\.values` must be a list of up to 8 values/);
  throws400(() => validSoul({ purpose: 'p', values: ['x'.repeat(61)] }), /`soul\.values` entries are limited to 60 characters/);
  assert.deepEqual(validSoul({ purpose: 'p', values: ['x'.repeat(60), '', '  '] }).values, ['x'.repeat(60)]);
  throws400(
    () => validSoul({ purpose: 'p', values: Array.from({ length: 9 }, (_, i) => `v${i}`) }),
    /`soul\.values` holds at most 8 values/,
  );
  assert.equal(validSoul({ purpose: 'p', values: Array.from({ length: 8 }, (_, i) => `v${i}`) }).values.length, 8);
  throws400(() => validSoul({ purpose: 'p', voice: 'v'.repeat(201) }), /`soul\.voice` is limited to 200 characters/);
  assert.equal(validSoul({ purpose: 'p', voice: 'v'.repeat(200) }).voice.length, 200);
  throws400(() => validSoul({ purpose: 'p', boundaries: 'b'.repeat(401) }), /`soul\.boundaries` is limited to 400 characters/);
  assert.equal(validSoul({ purpose: 'p', boundaries: 'b'.repeat(400) }).boundaries.length, 400);
});

test('normalizeSoul: forgiving read, purpose required, truncation and updatedAt', () => {
  assert.equal(normalizeSoul(null), null);
  assert.equal(normalizeSoul('soul'), null);
  assert.equal(normalizeSoul([]), null);
  assert.equal(normalizeSoul({}), null);
  assert.equal(normalizeSoul({ purpose: '   ', voice: 'x' }), null);
  const out = normalizeSoul({
    purpose: `  ${'p'.repeat(450)}  `,
    values: ['a', 7, '', 'b'.repeat(90)],
    voice: 'v'.repeat(250),
    boundaries: 'b'.repeat(450),
    updatedAt: '2026-12-24T00:00:00.000Z',
  });
  assert.equal(out.purpose.length, 400);
  assert.deepEqual(out.values, ['a', 'b'.repeat(60)]);
  assert.equal(out.voice.length, 200);
  assert.equal(out.boundaries.length, 400);
  assert.equal(out.updatedAt, '2026-12-24T00:00:00.000Z');
  const capped = normalizeSoul({ purpose: 'p', values: Array.from({ length: 12 }, (_, i) => `v${i}`) });
  assert.deepEqual(capped.values, ['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7']);
  assert.deepEqual(normalizeSoul({ purpose: '  Just this  ', updatedAt: 'bad' }), {
    purpose: 'Just this', values: [], voice: '', boundaries: '', updatedAt: '',
  });
});

test('soulText: bounded prompt block, empty when there is no soul', () => {
  assert.equal(soulText(null), '');
  assert.equal(soulText({}), '');
  assert.equal(soulText({ purpose: '  ' }), '');
  const full = soulText({
    purpose: 'Keep the world moving.',
    values: ['Truth first', 'Small steps'],
    voice: 'Calm and direct.',
    boundaries: 'Never spend money.',
  });
  assert.equal(full, [
    'Your soul (who you are; keep it in every decision):',
    'Purpose: Keep the world moving.',
    'Values: Truth first; Small steps',
    'Voice: Calm and direct.',
    'Boundaries: Never spend money.',
  ].join('\n'));
  const minimal = soulText({ purpose: 'Just this' });
  assert.equal(minimal, 'Your soul (who you are; keep it in every decision):\nPurpose: Just this');
  assert.ok(!minimal.includes('Values:'));
  assert.ok(!minimal.includes('Voice:'));
  assert.ok(!minimal.includes('Boundaries:'));
});

test('goalFromAim: one short goal title, never over 120 characters', () => {
  assert.equal(goalFromAim(''), '');
  assert.equal(goalFromAim('   \n  '), '');
  assert.equal(goalFromAim('  Write   the   novel  '), 'Write the novel');
  const exact = 'a'.repeat(120);
  assert.equal(goalFromAim(exact), exact);
  const long = 'Build a world one piece at a time. '.repeat(10).trim();
  const goal = goalFromAim(long);
  assert.equal(goal, `${long.slice(0, 119).trimEnd()}…`);
  assert.ok(goal.length <= 120);
  assert.ok(goal.endsWith('…'));
  const spaceAtEdge = `${'a'.repeat(118)} bbbbbbbbbbbbbbbbbbbb`;
  assert.equal(goalFromAim(spaceAtEdge), `${'a'.repeat(118)}…`);
});

test('architectBlock: empty unless the running agent is the world architect', () => {
  const world = { name: 'My world', aim: 'Ship the thing', architectId: 'agent_arch' };
  assert.equal(architectBlock(), '');
  assert.equal(architectBlock({ world: null, architectId: 'agent_arch' }), '');
  assert.equal(architectBlock({ world: 'nope', architectId: 'agent_arch' }), '');
  assert.equal(architectBlock({ world: { name: 'W' }, architectId: 'agent_arch' }), '');
  assert.equal(architectBlock({ world, architectId: '' }), '');
  assert.equal(architectBlock({ world, architectId: 'agent_other' }), '');
  assert.equal(architectBlock({ world, architectId: 42 }), '');
  assert.equal(architectBlock({ world: { architectId: ['agent_arch'] }, architectId: 'agent_arch' }), '');
});

test('architectBlock: the mandate, the aim, the tool and the three lists', () => {
  const world = { name: 'Crownsworn', aim: 'Write and publish the novel series', architectId: 'agent_arch' };
  const agents = [
    {
      id: 'agent_arch', name: 'Architect', category: 'Leads', model: 'qwen:35b',
      instructions: 'CANARY_INSTRUCTIONS', memory: 'CANARY_MEMORY', session: { entries: [{ goal: 'CANARY_SESSION' }] },
    },
    { id: 'agent_writer', name: 'Writer', category: 'Writers', model: 'qwen:14b' },
    { id: 'agent_research', name: 'Researcher', model: 'qwen:7b' },
    { id: 'agent_idle', name: 'Idle One' },
  ];
  const tasks = [
    { id: 't1', name: 'Draft chapter 12', agentId: 'agent_writer', everyMinutes: 240, enabled: true, goal: 'CANARY_GOAL' },
    { id: 't2', name: 'Read notes', agentId: 'agent_missing', enabled: false, everyMinutes: 60 },
    { id: 't3', name: 'Hidden life task', agentId: 'agent_arch', oneshot: true, enabled: false, everyMinutes: 0 },
    { id: 't4', name: 'Manual check', agentId: 'agent_research', enabled: true, everyMinutes: 0 },
  ];
  const runs = [
    { id: 'r1', agentId: 'agent_arch', agentName: 'Architect', taskName: 'Life: goal', status: 'completed', trigger: 'life', startedAt: '2026-12-24T10:00:00.000Z' },
    { id: 'r2', agentId: 'agent_writer', agentName: 'Writer', taskName: 'Draft chapter 12', status: 'running', trigger: 'schedule', startedAt: '2026-12-24T09:00:00.000Z' },
    { id: 'r3', agentId: 'agent_research', agentName: 'Researcher', taskName: 'Read notes', status: 'completed', trigger: 'manual', startedAt: '2026-12-24T08:00:00.000Z' },
  ];
  const block = architectBlock({ world, architectId: 'agent_arch', agents, tasks, runs });
  assert.ok(block.length <= WORLD_LIMITS.WORLD_BLOCK_CHARS);
  assert.ok(block.startsWith('You are the Architect of this world.'));
  assert.match(block, /World: "Crownsworn"\. The owner's aim: "Write and publish the novel series"\./);
  assert.match(block, /ultimate coordinator and decision maker/);
  assert.match(block, /create_task/);
  assert.match(block, /start: true/);
  assert.match(block, /everyMinutes \(15-1440\)/);
  assert.match(block, /Agents in this world:\n- Architect \(Leads; qwen:35b\) — idle \[Architect\]/);
  assert.match(block, /- Writer \(Writers; qwen:14b\) — running/);
  assert.match(block, /- Researcher \(agent; qwen:7b\) — idle/);
  assert.match(block, /- Idle One \(agent; model\) — idle/);
  assert.match(block, /Open tasks \(3\):/);
  assert.match(block, /- Draft chapter 12 — Writer — every 240 min/);
  assert.match(block, /- Read notes — unassigned — manual/);
  assert.match(block, /- Manual check — Researcher — manual/);
  assert.ok(!block.includes('Hidden life task'));
  assert.match(block, /Recent runs:\n- Writer · Draft chapter 12 — running\n- Researcher · Read notes — completed/);
  assert.ok(!block.includes('Life: goal'));
  for (const canary of ['CANARY_INSTRUCTIONS', 'CANARY_MEMORY', 'CANARY_SESSION', 'CANARY_GOAL']) {
    assert.ok(!block.includes(canary), canary);
  }
});

test('architectBlock: empty lists say none, and a missing aim leaves out the aim line', () => {
  const world = { name: '', aim: '', architectId: 'agent_arch' };
  const block = architectBlock({ world, architectId: 'agent_arch' });
  assert.match(block, /^You are the Architect of this world\.\nWorld: "My world"\.\n/);
  assert.ok(!block.includes("The owner's aim"));
  assert.match(block, /Agents in this world:\n- \(none yet\)/);
  assert.match(block, /Open tasks \(0\):\n- \(none\)/);
  assert.match(block, /Recent runs:\n- \(none\)/);
  assert.ok(architectBlock({ world, architectId: 'agent_arch', agents: 'x', tasks: 'x', runs: 'x' }).includes('- (none yet)'));
});

test('architectBlock: queued and waiting runs count as running; ended runs do not', () => {
  const world = { name: 'W', aim: '', architectId: 'a' };
  const agents = [
    { id: 'a', name: 'Arch' }, { id: 'b', name: 'Bee' }, { id: 'c', name: 'Cee' }, { id: 'd', name: 'Dee' },
  ];
  const runs = [
    { agentId: 'b', status: 'waiting_approval', trigger: 'manual' },
    { agentId: 'c', status: 'queued', trigger: 'schedule' },
    { agentId: 'd', status: 'cancelled', trigger: 'manual' },
    { agentId: 'b', status: 'completed', trigger: 'schedule' },
  ];
  const block = architectBlock({ world, architectId: 'a', agents, runs });
  assert.match(block, /- Arch \(agent; model\) — idle \[Architect\]/);
  assert.match(block, /- Bee \(agent; model\) — running/);
  assert.match(block, /- Cee \(agent; model\) — running/);
  assert.match(block, /- Dee \(agent; model\) — idle/);
});

test('architectBlock: caps agents at 24 (+ more line), tasks at 12, runs at 5 newest', () => {
  const world = { name: 'Big', aim: 'Grow', architectId: 'agent_0' };
  const agents = Array.from({ length: 60 }, (_, i) => ({ id: `agent_${i}`, name: `Agent ${i}`, category: 'Crew', model: 'm' }));
  const tasks = Array.from({ length: 40 }, (_, i) => ({
    id: `t${i}`, name: `Task ${i}`, agentId: `agent_${i % 60}`, enabled: true, everyMinutes: 60,
  }));
  const runs = Array.from({ length: 30 }, (_, i) => ({
    agentId: `agent_${i}`, agentName: `Agent ${i}`, taskName: `Task ${i}`,
    status: i === 29 ? 'running' : 'completed', trigger: 'manual',
    startedAt: new Date(Date.UTC(2026, 11, 24, 0, i)).toISOString(),
  }));
  const block = architectBlock({ world, architectId: 'agent_0', agents, tasks, runs });
  assert.match(block, /- Agent 0 \(Crew; m\) — idle \[Architect\]/);
  assert.match(block, /- Agent 23 \(Crew; m\) — idle/);
  assert.ok(!block.includes('- Agent 24 '));
  assert.match(block, /- \.\.\. and 36 more\./);
  assert.match(block, /Open tasks \(40\):/);
  assert.match(block, /- Task 0 — Agent 0 — every 60 min/);
  assert.match(block, /- Task 11 — Agent 11 — every 60 min/);
  assert.ok(!block.includes('- Task 12 —'));
  assert.match(block, /Recent runs:\n- Agent 29 · Task 29 — running\n- Agent 28 · Task 28 — completed/);
  assert.ok(!block.includes('· Task 24 '));
  assert.ok(block.length <= WORLD_LIMITS.WORLD_BLOCK_CHARS);
});

test('architectBlock: stays within the 3200-character bound with huge inputs', () => {
  const world = { name: 'W'.repeat(500), aim: 'A'.repeat(2000), architectId: 'agent_0' };
  const agents = Array.from({ length: 500 }, (_, i) => ({
    id: `agent_${i}`, name: `Agent-${i}-${'n'.repeat(150)}`, category: 'c'.repeat(120), model: 'm'.repeat(120),
  }));
  const tasks = Array.from({ length: 500 }, (_, i) => ({
    id: `t${i}`, name: `Task-${i}-${'t'.repeat(200)}`, agentId: `agent_${i}`, enabled: true, everyMinutes: 15,
  }));
  const runs = Array.from({ length: 200 }, (_, i) => ({
    agentId: `agent_${i}`, agentName: `a${i} ${'x'.repeat(200)}`, taskName: `t${i} ${'y'.repeat(200)}`,
    status: 'running', trigger: 'manual',
    startedAt: new Date(Date.UTC(2026, 11, 24, 0, 0, i)).toISOString(),
  }));
  const block = architectBlock({ world, architectId: 'agent_0', agents, tasks, runs });
  assert.ok(block.length <= WORLD_LIMITS.WORLD_BLOCK_CHARS, `block was ${block.length} chars`);
  assert.ok(block.startsWith('You are the Architect of this world.'));
  assert.ok(block.includes('Agents in this world:'));
  assert.equal(block, architectBlock({ world, architectId: 'agent_0', agents, tasks, runs }), 'deterministic');
  assert.ok(!/\n{3,}/.test(block), 'no blank lines in the block');
});
