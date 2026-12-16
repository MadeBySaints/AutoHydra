import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOfficeLifeStore } from './office-life.mjs';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-office-life-ideas-'));
  const offices = new Set(['office_a', 'office_b']);
  const store = createOfficeLifeStore({ dir, officeExists: (id) => offices.has(id) });
  return { dir, store, offices };
}

const agentA = new Set(['agent_a']);
const agentB = new Set(['agent_b']);
const proposal = (patch = {}) => ({
  project: 'Novel', title: 'Add a clue board', summary: 'Connect two existing character notes.', participantIds: ['agent_a'], ...patch,
});

test('legacy Watch files gain disabled ideas settings and keep the current route shape', () => {
  const { dir, store } = fixture();
  try {
    fs.writeFileSync(path.join(dir, 'office_a.json'), JSON.stringify({
      version: 1, officeId: 'office_a', summoned: ['agent_a'], positions: { agent_a: { u: 2, v: 3 } }, sprites: {}, updatedAt: 'old',
    }));
    const { life } = store.read('office_a', agentA);
    assert.equal(life.version, 2);
    assert.equal(life.settings.ideasEnabled, false);
    assert.deepEqual(life.ideas, []);
    assert.deepEqual(life.positions.agent_a, { u: 2, v: 3 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Watch accepts only the isometric Mini Characters models for agent looks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-office-life-sprites-'));
  const store = createOfficeLifeStore({
    dir, officeExists: () => true,
    knownSprite: (id) => id === 'mini-characters/character-worker',
  });
  try {
    const saved = store.save('office_a', {
      summoned: ['agent_a'], positions: {},
      sprites: { agent_a: 'mini-characters/character-worker' },
    }, agentA);
    assert.equal(saved.life.sprites.agent_a, 'mini-characters/character-worker');
    assert.throws(() => store.save('office_a', {
      summoned: ['agent_a'], positions: {},
      sprites: { agent_a: 'tiny-factory/tile-0000' },
    }, agentA), /Mini Characters model/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Watch can summon up to 64 agents while each idea names at most 12 participants', () => {
  const { dir, store } = fixture();
  try {
    const summoned = Array.from({ length: 64 }, (_, index) => `agent_${index}`);
    const allowed = new Set(summoned);
    const { life } = store.save('office_a', {
      summoned, positions: {}, settings: { ideasEnabled: true },
    }, allowed);
    assert.equal(life.summoned.length, 64);
    assert.equal(store.read('office_a', allowed).life.summoned.length, 64);
    assert.throws(() => store.save('office_a', {
      summoned: [...summoned, 'agent_64'], positions: {},
    }, new Set([...summoned, 'agent_64'])), /up to 64 agents/);
    assert.throws(() => store.addIdea('office_a', proposal({
      participantIds: Array.from({ length: 13 }, (_, index) => `agent_${index}`),
    }), allowed), /1 to 12 summoned agents/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('idea proposals require opt-in, stay office-scoped, and cannot be injected by Watch saves', () => {
  const { dir, store } = fixture();
  try {
    store.save('office_a', { summoned: ['agent_a'], positions: {}, settings: { ideasEnabled: false } }, agentA);
    assert.throws(() => store.addIdea('office_a', proposal(), agentA), /Enable Agent Life ideas/);

    store.save('office_a', {
      summoned: ['agent_a'], positions: {}, settings: { ideasEnabled: true },
      ideas: [{ id: 'injected', source: 'local-model', status: 'pending' }],
    }, agentA);
    assert.deepEqual(store.read('office_a', agentA).life.ideas, [], 'client saves cannot write proposals');

    assert.throws(() => store.addIdea('office_a', proposal({ participantIds: ['agent_b'] }), agentA), /participants must be summoned agents/);
    const { idea } = store.addIdea('office_a', proposal({ summary: 'An idea\u0000 based on approved context.' }), agentA);
    assert.equal(idea.source, 'local-model');
    assert.equal(idea.status, 'pending');
    assert.equal(idea.participantIds[0], 'agent_a');
    assert.equal(idea.summary, 'An idea based on approved context.');
    store.save('office_a', { summoned: ['agent_a'], positions: {}, sprites: {} }, agentA);
    assert.equal(store.read('office_a', agentA).life.ideas[0].id, idea.id, 'a v1 Watch save preserves server-owned ideas');
    assert.equal(store.read('office_a', agentA).life.settings.ideasEnabled, true, 'a v1 Watch save preserves idea preferences');
    assert.equal(store.read('office_b', agentB).life.ideas.length, 0);
    assert.throws(() => store.resolveIdea('office_b', idea.id, 'accept', agentB), /Idea not found/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('idea queue is bounded and proposals can be accepted, dismissed, or cleared', () => {
  const { dir, store } = fixture();
  try {
    store.save('office_a', { summoned: ['agent_a'], positions: {}, settings: { ideasEnabled: true } }, agentA);
    let first;
    for (let index = 0; index < 50; index += 1) {
      const result = store.addIdea('office_a', proposal({ title: `Idea ${index}` }), agentA);
      if (index === 0) first = result.idea;
    }
    assert.equal(store.read('office_a', agentA).life.ideas.length, 50);
    assert.throws(() => store.addIdea('office_a', proposal(), agentA), /queue is full/);
    assert.equal(store.resolveIdea('office_a', first.id, 'accept', agentA).idea.status, 'accepted');
    const second = store.read('office_a', agentA).life.ideas[1];
    assert.equal(store.resolveIdea('office_a', second.id, 'dismiss', agentA).idea.status, 'dismissed');
    assert.equal(store.clearIdeas('office_a', agentA).life.ideas.length, 0);
    assert.equal(store.read('office_a', agentA).life.settings.ideasEnabled, true, 'clearing the queue preserves preferences');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
