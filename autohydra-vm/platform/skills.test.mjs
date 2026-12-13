/**
 * Pure-logic tests for the skills catalog and its gate: custom-skills.mjs's
 * validation, the id list `normalizeSkills` reads, and the one rule phase 2
 * added — a tool is on when ANY skill that offers it is on, built-in or custom.
 *
 * No HTTP server, no Docker, no VM: the same split scripts.test.mjs and
 * studio-log.test.mjs already use for one module's own logic. The routes
 * (create, install, delete with ?force=1) are covered in test.mjs instead.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SKILLS,
  TOOLS,
  buildSystemPrompt,
  grantedSkills,
  hasSkill,
  normalizeSkills,
  skillOwners,
  toolAllowed,
} from './operator.mjs';
import {
  MAX_SKILL_TOOLS,
  createCustomSkill,
  listSkills,
  pruneCustomSkills,
  slugifyCustomSkillId,
  toolCatalog,
  validCustomSkill,
} from './custom-skills.mjs';

function fakeSkill(overrides = {}) {
  return {
    id: 'read-only-analyst',
    name: 'Read only analyst',
    blurb: 'Reads files, runs and tasks; can never write.',
    tools: ['list_files', 'read_file', 'read_run', 'read_tasks'],
    category: '',
    summary: '',
    tags: [],
    source: 'user',
    originUrl: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function fakeStore(skills = []) {
  return { data: { customSkills: skills.slice() }, saves: 0, save() { this.saves += 1; } };
}

/* ------------------------------- validation ------------------------------- */

test('validCustomSkill refuses every malformed entry with a 400', () => {
  const bad = (body, options, pattern) => {
    assert.throws(
      () => validCustomSkill(body, options),
      (error) => error.status === 400 && (!pattern || pattern.test(error.message)),
    );
  };

  bad({ id: 'oneword', name: 'One word', tools: ['read_file'] }, { ids: [] }, /not a valid skill id/);
  bad({ id: 'Bad_ID', name: 'Bad id', tools: ['read_file'] }, { ids: [] }, /not a valid skill id/);
  bad({ id: 'two-words', name: '', tools: ['read_file'] }, { ids: [] }, /`name` is required/);
  bad({ id: 'two-words', name: 'x'.repeat(61), tools: ['read_file'] }, { ids: [] }, /`name` is limited/);
  bad({ id: 'two-words', name: 'Two words', blurb: 'x'.repeat(201), tools: ['read_file'] }, { ids: [] }, /`blurb` is limited/);
  bad({ id: 'two-words', name: 'Two words', tools: [] }, { ids: [] }, /at least one tool/);
  bad({ id: 'two-words', name: 'Two words', tools: ['read_file', 'ghost_tool'] }, { ids: [] }, /Unknown tool\(s\): ghost_tool/);
  bad({ id: 'two-words', name: 'Two words', tools: ['custom_slack_read'] }, { ids: [] }, /Connections are granted/);
  bad({ id: 'two-words', name: 'Two words', tools: toolCatalog().slice(0, MAX_SKILL_TOOLS + 1).map((tool) => tool.name) }, { ids: [] }, /limited to 24 tools/);

  for (const value of [null, 'text', [], 5]) bad(value, { ids: [] }, /must be an object/);
});

test('validCustomSkill refuses a built-in station id, whatever its shape', () => {
  // Every built-in station is one word, so the kebab-case rule refuses it first;
  // the explicit check behind it is the guard for a station that gains a hyphen.
  for (const skill of SKILLS) {
    assert.throws(
      () => validCustomSkill({ id: skill.id, name: 'Copy of a station', tools: ['read_file'] }, { ids: [] }),
      (error) => error.status === 400,
      `${skill.id} must not be reusable as a custom id`,
    );
  }
});

test('validCustomSkill refuses an id another skill already has', () => {
  assert.throws(
    () => validCustomSkill({ id: 'read-only-analyst', name: 'Second copy', tools: ['read_file'] }, { ids: ['read-only-analyst'] }),
    (error) => error.status === 400 && /already used by another skill/.test(error.message),
  );
});

test('validCustomSkill drops duplicate tools and keeps registry order', () => {
  const skill = validCustomSkill(
    { id: 'two-words', name: 'Two words', tools: ['read_studio_log', 'read_file', 'read_file', 'read_run'] },
    { ids: [] },
  );
  assert.deepEqual(skill.tools, ['read_file', 'read_run', 'read_studio_log']);
});

test('a library record keeps its browsing fields, a user record does not', () => {
  const library = validCustomSkill(
    { id: 'sql-analyst', name: 'SQL analyst', tools: ['sql'], source: 'library', category: 'Data', summary: 'One statement.', tags: ['sql', 'read'] },
    { ids: [] },
  );
  assert.equal(library.category, 'Data');
  assert.equal(library.summary, 'One statement.');
  assert.deepEqual(library.tags, ['sql', 'read']);

  const user = validCustomSkill({ id: 'sql-analyst', name: 'SQL analyst', tools: ['sql'], category: 'Data' }, { ids: [] });
  assert.equal(user.category, '', 'a hand-made skill has no browse category');
  assert.equal(user.source, 'user');
});

test('slugifyCustomSkillId gives a two-word id and numbers a collision', () => {
  assert.equal(slugifyCustomSkillId('Read only analyst'), 'read-only-analyst');
  assert.equal(slugifyCustomSkillId('Read only analyst', ['read-only-analyst']), 'read-only-analyst-2');
  assert.equal(slugifyCustomSkillId('Writes'), 'writes-skill');
});

/* --------------------------------- catalog -------------------------------- */

test('toolCatalog covers every static tool once, with a station and a description', () => {
  const catalog = toolCatalog();
  const names = catalog.map((tool) => tool.name);
  assert.deepEqual(names, TOOLS.map((tool) => tool.function.name), 'same tools, same order, no duplicates');
  assert.equal(new Set(names).size, names.length);
  for (const tool of catalog) {
    assert.ok(tool.description.length > 0, `${tool.name} has a description`);
    assert.ok(tool.station, `${tool.name} names the station that offers it`);
    assert.ok(SKILLS.some((skill) => skill.id === tool.station), `${tool.name}'s station is a real skill`);
  }
});

test('listSkills puts the built-ins first, then the store records', () => {
  const store = fakeStore([fakeSkill()]);
  const all = listSkills(store);
  assert.equal(all.length, SKILLS.length + 1);
  assert.equal(all[0].source, 'builtin');
  assert.equal(all[all.length - 1].source, 'user');
  assert.deepEqual(all.slice(0, SKILLS.length).map((skill) => skill.id), SKILLS.map((skill) => skill.id));
});

test('createCustomSkill saves the record and slugifies a missing id', () => {
  const store = fakeStore();
  const skill = createCustomSkill(store, { name: 'Night watcher', blurb: 'Watches runs.', tools: ['read_run'] });
  assert.equal(skill.id, 'night-watcher');
  assert.equal(store.saves, 1);
  assert.equal(store.data.customSkills.length, 1);
});

test('pruneCustomSkills drops a removed tool and remembers it', () => {
  const store = fakeStore([fakeSkill({ tools: ['read_file', 'gone_tool'] })]);
  const dropped = pruneCustomSkills(store);
  assert.deepEqual(dropped, [{ id: 'read-only-analyst', tools: ['gone_tool'] }]);
  assert.deepEqual(store.data.customSkills[0].tools, ['read_file']);
  assert.deepEqual(store.data.customSkills[0].droppedTools, ['gone_tool']);
});

test('normalizeSkills keeps a custom id and still drops a nonsense one', () => {
  const ids = ['vm', 'files', 'read-only-analyst'];
  assert.deepEqual(normalizeSkills(['files', 'read-only-analyst', 'made-up'], ids), ['files', 'read-only-analyst']);
  assert.deepEqual(normalizeSkills(undefined, ids), SKILLS.map((skill) => skill.id), 'no list means every built-in station');
});

/* ---------------------------------- gate ---------------------------------- */

test('skillOwners names every skill that offers a tool, built-in first', () => {
  const custom = [fakeSkill({ tools: ['read_file', 'sql'] })];
  assert.deepEqual(skillOwners('read_file', custom), ['files', 'read-only-analyst']);
  assert.deepEqual(skillOwners('sql', custom), ['database', 'read-only-analyst']);
  assert.deepEqual(skillOwners('write_file', custom), ['files'], 'a tool no custom skill names keeps one owner');
  assert.deepEqual(skillOwners('', custom), []);
});

test('a tool is on when any skill that offers it is on', () => {
  const custom = [fakeSkill()];
  // The custom skill is on, so a tool it names is available even with Files off.
  assert.equal(toolAllowed(['read-only-analyst'], 'read_file', custom), true);
  // The built-in station is on as usual when nothing custom is installed.
  assert.equal(toolAllowed(['files'], 'read_file'), true);
  // Nothing on: `[]` is a real, empty grant, not "no restriction".
  assert.equal(toolAllowed([], 'read_file', custom), false);
  // No list at all is the legacy "every station" grant.
  assert.equal(toolAllowed(null, 'read_file', custom), true);
});

test('a custom skill narrows the stations without widening them', () => {
  const custom = [fakeSkill()];
  // Files is off and the custom skill does not name write_file: still refused.
  assert.equal(toolAllowed(['read-only-analyst'], 'write_file', custom), false);
  // Nothing custom can reach a tool no skill offers.
  assert.equal(toolAllowed(['read-only-analyst'], 'ghost_tool', custom), false);
});

test('an overlap keeps a tool on while its station is off', () => {
  const custom = [fakeSkill({ id: 'shell-keeper', name: 'Shell keeper', tools: ['shell', 'read_file'] })];
  assert.equal(toolAllowed(['shell-keeper'], 'shell', custom), true, 'the custom skill keeps shell on');
  assert.equal(toolAllowed(['shell-keeper'], 'fetch_url', custom), false, 'the Web station is still off');
  assert.equal(toolAllowed(['terminal'], 'shell'), true, 'the built-in station alone still works');
  assert.equal(toolAllowed([], 'shell', custom), false, 'both owners off means off');
});

test('the locked vm station is on with an empty list', () => {
  assert.equal(hasSkill([], 'vm'), true);
  assert.equal(toolAllowed([], 'vm_shell'), true);
  assert.deepEqual(grantedSkills([], null), ['vm']);
});

test('grantedSkills keeps a custom id and still locks vm on', () => {
  const ids = ['vm', 'files', 'read-only-analyst'];
  assert.deepEqual(grantedSkills(['read-only-analyst'], null, ids), ['vm', 'read-only-analyst']);
  assert.deepEqual(grantedSkills(['read-only-analyst'], ['files'], ids), ['vm'], 'the scope still narrows it');
  assert.deepEqual(grantedSkills(['files'], ['files'], ids), ['vm', 'files']);
});

test('a missing skill list means the built-in stations, never a new bundle', () => {
  // An agent from before skills existed keeps every built-in station, and a
  // bundle downloaded later stays off for it until the owner turns it on.
  const ids = [...SKILLS.map((skill) => skill.id), 'read-only-analyst'];
  const all = normalizeSkills(undefined, ids);
  assert.deepEqual(all, SKILLS.map((skill) => skill.id));
  assert.equal(all.includes('read-only-analyst'), false);
  assert.deepEqual(normalizeSkills(null, ids), all, 'null reads the same as omitted');
  assert.deepEqual(normalizeSkills(['read-only-analyst'], ids), ['read-only-analyst'], 'a written list keeps it');
});

test('the system prompt names a custom skill that is on', () => {
  const custom = [fakeSkill()];
  const prompt = buildSystemPrompt({
    scope: 'vm',
    skills: ['vm', 'read-only-analyst'],
    catalog: [...SKILLS, ...custom],
  });
  assert.match(prompt, /Skills you were given: [^\n]*Read only analyst/);
  assert.doesNotMatch(prompt, /Not given to you: [^\n]*Read only analyst/);
});

test('the system prompt never lists the always-on vm station as shut', () => {
  const prompt = buildSystemPrompt({ scope: 'vm', skills: [] });
  assert.doesNotMatch(prompt, /Not given to you: [^\n]*Desktop VM/);
});
