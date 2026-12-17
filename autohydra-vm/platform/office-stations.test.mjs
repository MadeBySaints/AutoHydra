import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMapStore, normalizeMap, MAP_VERSION, STATION_TYPES } from './office-map.mjs';

const knownAsset = (id) => [
  'mini-shop/cash-register',
  'mini-shop/clothing-table',
  'building-kit/wall',
].includes(id);

const item = (patch = {}) => ({
  id: 'abcdef01',
  asset: 'mini-shop/cash-register',
  u: 2,
  v: 3,
  layer: 'props',
  ...patch,
});

const normalize = (items, patch = {}) => normalizeMap(
  { backdrop: 'space', size: 32, items, ...patch },
  'office_a',
  knownAsset,
);

test('office station round-trips through normalizeMap and the map store', () => {
  const station = {
    name: '  Front counter  ',
    type: 'counter',
    agentId: 'agent_01-A',
    interactive: false,
    x: 4,
    status: 'busy',
  };
  const normalized = normalize([item({ station })]);
  assert.deepEqual(normalized.items[0].station, {
    name: 'Front counter',
    type: 'counter',
    agentId: 'agent_01-A',
    interactive: false,
  });
  assert.deepEqual(Object.keys(normalized.items[0].station), ['name', 'type', 'agentId', 'interactive']);
  assert.equal(normalized.version, MAP_VERSION, 'the map version does not change');

  for (const type of STATION_TYPES) {
    const map = normalize([item({ station: { type } })]);
    assert.equal(map.items[0].station.type, type, `${type} is accepted`);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-stations-'));
  const mapStore = createMapStore({ dir, knownAsset, officeExists: () => true });
  try {
    mapStore.save('office_a', { backdrop: 'space', items: [item({ station })] });
    const back = mapStore.read('office_a').map;
    assert.deepEqual(back.items[0].station, normalized.items[0].station, 'the station survives disk round-trip');
    const onDisk = JSON.parse(fs.readFileSync(mapStore.pathFor('office_a'), 'utf8'));
    assert.deepEqual(onDisk.items[0].station, normalized.items[0].station, 'the station is written to the file');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('office station is optional and its empty fields normalize cleanly', () => {
  const plain = normalize([item()]);
  assert.equal(Object.hasOwn(plain.items[0], 'station'), false, 'no station stays absent');

  const empty = normalize([item({ station: {} })]);
  assert.deepEqual(empty.items[0].station, { type: 'generic', interactive: true });
  assert.deepEqual(Object.keys(empty.items[0].station), ['type', 'interactive']);

  const blank = normalize([item({ station: { name: '   ', agentId: '  ', type: 'desk', interactive: true } })]);
  assert.deepEqual(blank.items[0].station, { type: 'desk', interactive: true }, 'empty name and agentId are removed');

  const clean = normalize([item({ station: { name: 'Desk 1', type: 'desk', agentId: 'agent_1', interactive: true } })]);
  assert.deepEqual(clean.items[0].station, { name: 'Desk 1', type: 'desk', agentId: 'agent_1', interactive: true });
});

test('office station rejects bad fields with status 400', () => {
  const bad = [
    ['station null', { station: null }],
    ['station text', { station: 'desk' }],
    ['station array', { station: [] }],
    ['station number', { station: 7 }],
    ['bad type', { station: { type: 'spaceship' } }],
    ['empty type', { station: { type: '' } }],
    ['numeric type', { station: { type: 4 } }],
    ['null type', { station: { type: null } }],
    ['bad agent chars', { station: { agentId: 'agent 1!' } }],
    ['too long agent', { station: { agentId: 'a'.repeat(81) } }],
    ['numeric agent', { station: { agentId: 42 } }],
    ['null agent', { station: { agentId: null } }],
    ['too long name', { station: { name: 'x'.repeat(41) } }],
    ['numeric name', { station: { name: 42 } }],
    ['null name', { station: { name: null } }],
    ['control name', { station: { name: 'Front\u0007counter' } }],
    ['text interactive', { station: { interactive: 'yes' } }],
    ['numeric interactive', { station: { interactive: 1 } }],
    ['null interactive', { station: { interactive: null } }],
  ];
  for (const [label, patch] of bad) {
    assert.throws(
      () => normalize([item(patch)]),
      (error) => error.status === 400 && /station/.test(error.message),
      `${label} must be a 400 station error`,
    );
  }
});

test('a 0.43-style map without stations loads without adding one', () => {
  const oldShape = {
    version: 2,
    officeId: 'office_a',
    backdrop: 'space',
    size: 32,
    items: [{
      id: '00000001',
      asset: 'building-kit/wall',
      u: 4,
      v: 5,
      layer: 2,
      flip: false,
      rot: 1,
      scale: 1,
    }],
  };
  const normalized = normalizeMap(oldShape, 'office_a', knownAsset);
  assert.equal(normalized.version, MAP_VERSION);
  assert.equal(normalized.size, 32);
  assert.equal(normalized.items.length, 1);
  assert.equal(Object.hasOwn(normalized.items[0], 'station'), false, 'old maps gain no station');
  assert.equal(normalized.items[0].layer, 'props', 'the old numeric layer still migrates');
  assert.equal(normalized.items[0].u, 4);
  assert.equal(normalized.items[0].v, 5);
  assert.equal(normalized.items[0].asset, 'building-kit/wall');
});

test('moving, re-layering, flipping and scaling keep a station; deleting removes it', () => {
  const station = { name: 'Front counter', type: 'counter', agentId: 'agent_1', interactive: true };
  const moved = normalize([item({ u: 10, v: 11, layer: 'overhead', flip: true, scale: 1.5, station })]);
  assert.deepEqual(moved.items[0].station, station, 'move and layer change keep the station');
  assert.equal(moved.items[0].u, 10);
  assert.equal(moved.items[0].layer, 'overhead');
  assert.equal(moved.items[0].flip, true);
  assert.equal(moved.items[0].scale, 1.5);

  const two = [
    item({ id: '00000001', station }),
    item({ id: '00000002', asset: 'mini-shop/clothing-table', u: 4, v: 4 }),
  ];
  const deleted = normalize(two.filter((entry) => entry.id !== '00000001'));
  assert.deepEqual(deleted.items.map((entry) => entry.id), ['00000002']);
  assert.equal(Object.hasOwn(deleted.items[0], 'station'), false, 'deleting the item removes its station');
});

test('two stations may name the same agent', () => {
  const map = normalize([
    item({ id: '00000001', station: { name: 'Desk A', type: 'desk', agentId: 'agent_same' } }),
    item({ id: '00000002', asset: 'mini-shop/clothing-table', u: 4, v: 4, station: { name: 'Desk B', type: 'desk', agentId: 'agent_same' } }),
  ]);
  assert.equal(map.items.length, 2);
  assert.deepEqual(map.items.map((entry) => entry.station.agentId), ['agent_same', 'agent_same']);
});

test('a size shrink cuts stations with their items', () => {
  const station = { name: 'Counter', type: 'counter', agentId: 'agent_1', interactive: true };
  const items = [
    item({ id: '00000001', u: 2, v: 2, station }),
    item({ id: '00000002', asset: 'mini-shop/clothing-table', u: 30, v: 30, station: { name: 'Cut', type: 'shelf', agentId: 'agent_2' } }),
  ];
  assert.throws(
    () => normalize(items, { size: 8 }),
    (error) => error.status === 400 && /u|v/.test(error.message),
    'the server refuses an item left outside the new size',
  );
  const shrunk = normalize(items.filter((entry) => entry.u < 8 && entry.v < 8), { size: 8 });
  assert.equal(shrunk.size, 8);
  assert.deepEqual(shrunk.items.map((entry) => entry.id), ['00000001']);
  assert.deepEqual(shrunk.items[0].station, station, 'the kept station stays with its item');
  assert.equal(shrunk.items.some((entry) => entry.station?.name === 'Cut'), false, 'the cut station goes with its item');
});
