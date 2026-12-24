/**
 * Agent Lives operator contract: the journal tool exists only for life runs,
 * is never part of the static catalog or a skill station, and the life prompt
 * block sits after the agent instructions and before the verdict rule.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { ASSIGN_TASK_TOOL, JOURNAL_NOTE_TOOL, SKILLS, TOOLS, buildSystemPrompt, toolsForRun } from './operator.mjs';
import { VERDICT_RULE } from './verdict.mjs';

const names = (tools) => tools.map((tool) => tool.function.name);
const extra = {
  type: 'function',
  function: { name: 'custom_notes_read', description: 'Fake connector tool.', parameters: { type: 'object', properties: {} } },
};
const LIFE = 'Your own life (Agent Lives): this run is your own time.';

test('journal_note is a life-only tool, not a catalog tool and not a station tool', () => {
  assert.equal(JOURNAL_NOTE_TOOL.function.name, 'journal_note');
  assert.match(JOURNAL_NOTE_TOOL.function.description, /Agent Lives journal/);
  assert.deepEqual(JOURNAL_NOTE_TOOL.function.parameters.required, ['note']);
  assert.ok(JOURNAL_NOTE_TOOL.function.parameters.properties.note);
  assert.ok(JOURNAL_NOTE_TOOL.function.parameters.properties.remember);
  assert.equal(names(TOOLS).includes('journal_note'), false, 'not in the static tool catalog');
  for (const skill of SKILLS) {
    assert.equal(skill.tools.includes('journal_note'), false, `${skill.id} must not offer journal_note`);
  }
});

test('toolsForRun adds journal_note only when a life block is present', () => {
  const plain = names(toolsForRun('workspace', ['files'], [], [], ''));
  assert.equal(plain.includes('journal_note'), false);
  assert.equal(plain.includes('read_file'), true);

  const spaced = names(toolsForRun('workspace', ['files'], [], [], '   '));
  assert.equal(spaced.includes('journal_note'), false, 'a blank life block adds nothing');
  assert.deepEqual(spaced, plain);

  const life = names(toolsForRun('workspace', ['files'], [], [], LIFE));
  assert.equal(life.filter((name) => name === 'journal_note').length, 1, 'added exactly once');
  assert.deepEqual(life.filter((name) => name !== 'journal_note'), plain, 'nothing else changes');
});

test('journal_note needs no skill, even when the agent has no stations at all', () => {
  const empty = names(toolsForRun('workspace', [], [], [], LIFE));
  assert.equal(empty.includes('journal_note'), true);
  assert.equal(empty.includes('read_file'), false);
  assert.equal(empty.includes('vm_shell'), true, 'the locked VM station is always on');

  const plainEmpty = names(toolsForRun('workspace', [], [], [], ''));
  assert.equal(plainEmpty.includes('journal_note'), false);
});

test('connector extraTools still require the Connections station', () => {
  const without = names(toolsForRun('workspace', ['files'], [], [extra], LIFE));
  assert.equal(without.includes('custom_notes_read'), false);
  assert.equal(without.includes('journal_note'), true);

  const withConnectors = names(toolsForRun('workspace', ['files', 'connectors'], [], [extra], ''));
  assert.equal(withConnectors.includes('custom_notes_read'), true);
  assert.equal(withConnectors.includes('journal_note'), false);

  const both = names(toolsForRun('workspace', ['connectors'], [], [extra], LIFE));
  assert.equal(both.includes('custom_notes_read'), true);
  assert.equal(both.includes('journal_note'), true);
});

test('a missing skill list keeps the legacy grant and adds journal_note only for life', () => {
  const plain = names(toolsForRun('workspace', null, [], [], ''));
  assert.equal(plain.includes('read_file'), true, 'all built-in stations');
  assert.equal(plain.includes('journal_note'), false);

  const life = names(toolsForRun('workspace', undefined, [], [extra], LIFE));
  assert.equal(life.includes('read_file'), true);
  assert.equal(life.includes('custom_notes_read'), true, 'Connections is on by default');
  assert.equal(life.includes('journal_note'), true);
});

test('vm scope still drops host file tools, with or without a life block', () => {
  for (const block of ['', LIFE]) {
    const list = names(toolsForRun('vm', null, [], [], block));
    for (const hostTool of ['list_files', 'read_file', 'write_file', 'replace_in_file']) {
      assert.equal(list.includes(hostTool), false, `${hostTool} is not offered in vm scope`);
    }
    assert.equal(list.includes('vm_shell'), true);
    assert.equal(list.includes('journal_note'), block === LIFE);
  }
});

test('custom skills never name journal_note but still grant their own tools', () => {
  const custom = [{ id: 'reader', name: 'Reader', tools: ['read_file', 'read_run'] }];
  const list = names(toolsForRun('workspace', ['reader'], custom, [], LIFE));
  assert.equal(list.includes('read_file'), true);
  assert.equal(list.includes('journal_note'), true);
  assert.equal(list.includes('write_file'), false);
});

test('the life block sits after the instructions and before the verdict rule', () => {
  const prompt = buildSystemPrompt({
    scope: 'workspace',
    workspace: { name: 'Studio', readOnlyDirs: [] },
    instructions: 'INSTRUCTIONS-MARKER',
    memory: 'MEMORY-MARKER',
    life: `  ${LIFE}  `,
  });
  const at = (needle) => prompt.indexOf(needle);
  assert.ok(at('INSTRUCTIONS-MARKER') >= 0);
  assert.ok(at('MEMORY-MARKER') >= 0);
  assert.ok(at(LIFE) > at('INSTRUCTIONS-MARKER'), 'life block comes after instructions');
  assert.ok(at(VERDICT_RULE) > at(LIFE), 'life block comes before the verdict rule');
  assert.equal(prompt.includes(`  ${LIFE}  `), false, 'life block is trimmed');
});

test('no life block means the prompt is unchanged', () => {
  const base = buildSystemPrompt({ scope: 'vm', instructions: 'Do the work.' });
  assert.equal(buildSystemPrompt({ scope: 'vm', instructions: 'Do the work.', life: '' }), base);
  assert.equal(buildSystemPrompt({ scope: 'vm', instructions: 'Do the work.', life: '   ' }), base);
  assert.equal(buildSystemPrompt({ scope: 'vm', instructions: 'Do the work.' }).includes(LIFE), false);
});

test('soul and world blocks sit after session and before instructions', () => {
  const SOUL = 'Your soul (who you are; keep it in every decision):\nPurpose: SOUL-MARKER';
  const WORLD = 'You are the Architect of this world.\nWORLD-MARKER';
  const prompt = buildSystemPrompt({
    scope: 'workspace',
    workspace: { name: 'Studio', readOnlyDirs: [] },
    instructions: 'INSTRUCTIONS-MARKER',
    session: 'SESSION-MARKER',
    soul: `  ${SOUL}  `,
    world: `  ${WORLD}  `,
  });
  const at = (needle) => prompt.indexOf(needle);
  assert.ok(at(SOUL) > at('SESSION-MARKER'), 'soul comes after the session block');
  assert.ok(at(WORLD) > at(SOUL), 'world comes after the soul');
  assert.ok(at('INSTRUCTIONS-MARKER') > at(WORLD), 'both blocks come before the instructions');
  assert.equal(prompt.includes(`  ${SOUL}  `), false, 'soul block is trimmed');
  assert.equal(prompt.includes(`  ${WORLD}  `), false, 'world block is trimmed');
});

test('empty soul and world values keep the prompt byte-identical', () => {
  const base = buildSystemPrompt({ scope: 'vm', instructions: 'Do the work.' });
  assert.equal(buildSystemPrompt({ scope: 'vm', instructions: 'Do the work.', soul: '', world: '' }), base);
  assert.equal(buildSystemPrompt({ scope: 'vm', instructions: 'Do the work.', soul: '   ', world: '\n' }), base);
  assert.equal(base.includes('Your soul'), false);
  assert.equal(base.includes('Architect of this world'), false);
});

test('ASSIGN_TASK_TOOL is the Architect-only create_task role tool, not a catalog tool or station tool', () => {
  assert.equal(ASSIGN_TASK_TOOL.function.name, 'create_task');
  assert.deepEqual(ASSIGN_TASK_TOOL.function.parameters.required, ['agent', 'name', 'goal']);
  for (const key of ['agent', 'name', 'goal', 'everyMinutes', 'start']) {
    assert.ok(ASSIGN_TASK_TOOL.function.parameters.properties[key], `create_task has ${key}`);
  }
  assert.match(ASSIGN_TASK_TOOL.function.description, /another agent/);
  assert.match(ASSIGN_TASK_TOOL.function.description, /everyMinutes/);
  assert.match(ASSIGN_TASK_TOOL.function.description, /emergency stop/);
  assert.equal(names(TOOLS).includes('create_task'), false, 'not in the static tool catalog');
  for (const skill of SKILLS) {
    assert.equal(skill.tools.includes('create_task'), false, `${skill.id} must not offer create_task`);
  }
});

test('role tools are offered regardless of stations, after journal_note', () => {
  const plain = names(toolsForRun('workspace', ['files'], [], [], ''));
  assert.equal(plain.includes('create_task'), false, 'no role tools, no create_task');

  const withRole = names(toolsForRun('workspace', ['files'], [], [], '', [ASSIGN_TASK_TOOL]));
  assert.deepEqual(withRole.filter((name) => name !== 'create_task'), plain, 'nothing else changes');
  assert.equal(withRole.filter((name) => name === 'create_task').length, 1, 'added exactly once');

  const lifeAndRole = names(toolsForRun('workspace', ['files'], [], [], LIFE, [ASSIGN_TASK_TOOL]));
  assert.equal(lifeAndRole.includes('journal_note'), true);
  assert.equal(lifeAndRole.includes('create_task'), true);
  assert.ok(lifeAndRole.indexOf('journal_note') < lifeAndRole.indexOf('create_task'), 'role tools follow the life tool');

  const emptyStations = names(toolsForRun('workspace', [], [], [], '', [ASSIGN_TASK_TOOL]));
  assert.equal(emptyStations.includes('create_task'), true, 'role tools need no station');
  assert.equal(emptyStations.includes('read_file'), false);

  const withExtra = names(toolsForRun('workspace', ['connectors'], [], [extra], '', [ASSIGN_TASK_TOOL]));
  assert.equal(withExtra.includes('custom_notes_read'), true);
  assert.equal(withExtra.includes('create_task'), true);
});
