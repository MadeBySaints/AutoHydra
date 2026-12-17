import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMapStore, normalizeMap, MAP_VERSION, STATION_TYPES, stationClaimForAgent } from './office-map.mjs';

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

function loadStationForAgent() {
  const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = html.indexOf('function stationForAgent(');
  assert.ok(start >= 0, 'ui.html defines stationForAgent');
  const end = html.indexOf('\n}', start);
  assert.ok(end > start, 'stationForAgent has a closing brace');
  return new Function(`${html.slice(start, end + 2)}\nreturn stationForAgent;`)();
}

const stationItem = (id, u, v, layer, station) => ({
  id,
  asset: 'mini-shop/cash-register',
  u,
  v,
  layer,
  station,
});

const stationMap = (items, layers) => ({
  backdrop: 'space',
  size: 32,
  ...(layers ? { layers } : {}),
  items,
});

test('stationForAgent returns the item assigned to an agent', () => {
  const stationForAgent = loadStationForAgent();
  const map = stationMap([
    stationItem('00000001', 2, 3, 'props', { name: 'Counter', type: 'counter', agentId: 'agent_1', interactive: true }),
    stationItem('00000002', 4, 4, 'props', { type: 'desk', agentId: 'agent_2' }),
  ]);
  const found = stationForAgent(map, 'agent_1');
  assert.equal(found.id, '00000001');
  assert.equal(found.station.name, 'Counter');
  assert.equal(stationForAgent(map, 'agent_2').id, '00000002');
  assert.equal(stationForAgent(map, 'agent_3'), null);
});

test('stationForAgent returns null for empty or malformed inputs', () => {
  const stationForAgent = loadStationForAgent();
  assert.equal(stationForAgent(null, 'agent_1'), null);
  assert.equal(stationForAgent(undefined, 'agent_1'), null);
  assert.equal(stationForAgent({}, 'agent_1'), null);
  assert.equal(stationForAgent({ items: null }, 'agent_1'), null);
  assert.equal(stationForAgent({ items: [] }, 'agent_1'), null);
  assert.equal(stationForAgent({ items: [] }, ''), null);
  assert.equal(stationForAgent({ items: [] }, null), null);
  assert.equal(stationForAgent({
    items: [stationItem('00000001', 0, 0, 'props', { type: 'desk', agentId: 'agent_1' })],
  }, 0), null);
  assert.equal(stationForAgent({ items: [null, 7, 'x', { id: 'bad' }] }, 'agent_1'), null);
});

test('stationForAgent ignores items without a usable station or for another agent', () => {
  const stationForAgent = loadStationForAgent();
  const map = stationMap([
    { id: '00000001', u: 0, v: 0, layer: 'props' },
    stationItem('00000002', 1, 1, 'props', null),
    stationItem('00000003', 2, 2, 'props', []),
    stationItem('00000004', 3, 3, 'props', 'agent_1'),
    stationItem('00000005', 4, 4, 'props', { type: 'desk' }),
    stationItem('00000006', 5, 5, 'props', { type: 'desk', agentId: 'agent_2' }),
  ]);
  assert.equal(stationForAgent(map, 'agent_1'), null);
});

test('stationForAgent picks the first station in draw order across layers', () => {
  const stationForAgent = loadStationForAgent();
  const map = stationMap([
    stationItem('00000001', 8, 8, 'overhead', { agentId: 'agent_1' }),
    stationItem('00000002', 5, 5, 'props', { agentId: 'agent_1' }),
    stationItem('00000003', 2, 2, 'walls', { agentId: 'agent_1' }),
    stationItem('00000004', 9, 9, 'ground', { agentId: 'agent_1' }),
  ]);
  assert.equal(stationForAgent(map, 'agent_1').id, '00000004', 'lowest layer is drawn first and wins');
});

test('stationForAgent breaks same-layer ties by (u+v) then u', () => {
  const stationForAgent = loadStationForAgent();
  const map = stationMap([
    stationItem('00000001', 4, 4, 'props', { agentId: 'agent_1' }),
    stationItem('00000002', 2, 5, 'props', { agentId: 'agent_1' }),
    stationItem('00000003', 3, 4, 'props', { agentId: 'agent_1' }),
  ]);
  assert.equal(stationForAgent(map, 'agent_1').id, '00000002');
});

test('stationForAgent accepts numeric layers and old layer aliases', () => {
  const stationForAgent = loadStationForAgent();
  const numeric = stationMap([
    stationItem('00000001', 0, 0, 2, { agentId: 'agent_1' }),
    stationItem('00000002', 1, 1, 0, { agentId: 'agent_1' }),
  ]);
  assert.equal(stationForAgent(numeric, 'agent_1').id, '00000002', 'numeric 0 is ground, before numeric 2 props');

  const aliases = stationMap([
    stationItem('00000001', 0, 0, 'prop', { agentId: 'agent_1' }),
    stationItem('00000002', 1, 1, 'build', { agentId: 'agent_1' }),
  ]);
  assert.equal(stationForAgent(aliases, 'agent_1').id, '00000002', 'build (walls) is before prop (props)');
});

test('stationForAgent uses default layers when the map has none', () => {
  const stationForAgent = loadStationForAgent();
  const items = [
    stationItem('00000001', 0, 0, 'overhead', { agentId: 'agent_1' }),
    stationItem('00000002', 0, 0, 'walls', { agentId: 'agent_1' }),
    stationItem('00000003', 0, 0, 'ground', { agentId: 'agent_1' }),
  ];
  assert.equal(stationForAgent({ items }, 'agent_1').id, '00000003');
  assert.equal(stationForAgent({ layers: [], items }, 'agent_1').id, '00000003');
});

test('stationForAgent allows a station on the ground layer', () => {
  const stationForAgent = loadStationForAgent();
  const map = stationMap([
    stationItem('00000001', 3, 4, 'ground', { name: 'Floor mark', type: 'generic', agentId: 'agent_1', interactive: false }),
  ]);
  const found = stationForAgent(map, 'agent_1');
  assert.equal(found.id, '00000001');
  assert.equal(found.station.name, 'Floor mark');
});

const claimItem = (id, station) => ({
  id,
  asset: 'mini-shop/cash-register',
  u: 1,
  v: 1,
  layer: 'props',
  ...(station ? { station } : {}),
});

test('stationClaimForAgent snapshots one assigned station in a small shape', () => {
  const map = stationMap([
    claimItem('00000001', { name: '  Front counter  ', type: 'counter', agentId: 'agent_1', interactive: false }),
    claimItem('00000002', { name: 'Other desk', type: 'desk', agentId: 'agent_2' }),
  ]);
  const claim = stationClaimForAgent(map, 'office_a', 'agent_1', '2026-12-17T10:00:00.000Z');
  assert.deepEqual(claim, {
    officeId: 'office_a',
    itemId: '00000001',
    name: 'Front counter',
    type: 'counter',
    interactive: false,
    claimedAt: '2026-12-17T10:00:00.000Z',
  });
  assert.deepEqual(Object.keys(claim), ['officeId', 'itemId', 'name', 'type', 'interactive', 'claimedAt']);
});

test('stationClaimForAgent defaults name, type, interactive and office cleanly', () => {
  const bare = stationMap([claimItem('00000001', { agentId: 'agent_1' })]);
  assert.deepEqual(stationClaimForAgent(bare, 'office_a', 'agent_1', 'stamp'), {
    officeId: 'office_a',
    itemId: '00000001',
    name: '',
    type: 'generic',
    interactive: true,
    claimedAt: 'stamp',
  });
  const fallbackOffice = stationMap([claimItem('00000002', { agentId: 'agent_1' })]);
  fallbackOffice.officeId = 'office_map';
  assert.equal(stationClaimForAgent(fallbackOffice, '', 'agent_1', 'stamp').officeId, 'office_map');
  const loose = stationMap([claimItem('00000003', {
    agentId: 'agent_1', name: '   ', type: 'spaceship', interactive: 'no',
  })]);
  const claim = stationClaimForAgent(loose, 'office_a', 'agent_1', 'stamp');
  assert.equal(claim.name, '', 'blank names normalize to empty');
  assert.equal(claim.type, 'generic', 'unknown types fall back to generic');
  assert.equal(claim.interactive, true, 'only explicit false is non-interactive');
  const stamped = stationClaimForAgent(bare, 'office_a', 'agent_1');
  assert.match(stamped.claimedAt, /^\d{4}-\d{2}-\d{2}T/, 'a missing claimedAt gets an ISO stamp');
});

test('stationClaimForAgent makes no claim for absent, malformed, other-agent or duplicate stations', () => {
  const valid = stationMap([claimItem('00000001', { type: 'desk', agentId: 'agent_1' })]);
  assert.equal(stationClaimForAgent(null, 'office_a', 'agent_1', 't'), null);
  assert.equal(stationClaimForAgent(undefined, 'office_a', 'agent_1', 't'), null);
  assert.equal(stationClaimForAgent({}, 'office_a', 'agent_1', 't'), null);
  assert.equal(stationClaimForAgent({ items: null }, 'office_a', 'agent_1', 't'), null);
  assert.equal(stationClaimForAgent({ items: [] }, 'office_a', 'agent_1', 't'), null);
  assert.equal(stationClaimForAgent(valid, 'office_a', '', 't'), null);
  assert.equal(stationClaimForAgent(valid, 'office_a', null, 't'), null);
  assert.equal(stationClaimForAgent(valid, 'office_a', 'agent_2', 't'), null);
  const ignored = stationMap([
    claimItem('00000001'),
    claimItem('00000002', { type: 'desk' }),
    claimItem('00000003', { type: 'desk', agentId: 'agent_2' }),
    { id: '00000004', u: 0, v: 0, layer: 'props', station: null },
    { id: '00000005', u: 0, v: 0, layer: 'props', station: [] },
    { id: '00000006', u: 0, v: 0, layer: 'props', station: 'agent_1' },
  ]);
  assert.equal(stationClaimForAgent(ignored, 'office_a', 'agent_1', 't'), null);
  const duplicate = stationMap([
    claimItem('00000001', { name: 'Desk A', type: 'desk', agentId: 'agent_1' }),
    claimItem('00000002', { name: 'Desk B', type: 'desk', agentId: 'agent_1' }),
  ]);
  assert.equal(stationClaimForAgent(duplicate, 'office_a', 'agent_1', 't'), null, 'two stations for one agent make no claim');
  const missingId = { items: [{ station: { type: 'desk', agentId: 'agent_1' } }] };
  assert.equal(stationClaimForAgent(missingId, 'office_a', 'agent_1', 't'), null, 'an item without an id cannot be claimed');
});

function loadStationPoseBlock() {
  const html = fs.readFileSync(new URL('./ui.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = html.indexOf('const MB_STATION_TYPES =');
  const end = html.indexOf('\nfunction mbStation(', start);
  assert.ok(start >= 0, 'ui.html defines MB_STATION_TYPES');
  assert.ok(end > start, 'ui.html defines mbStation after the station pose block');
  return {
    html,
    ...new Function(`${html.slice(start, end)}\nreturn { MB_STATION_TYPES, STATION_GLYPHS, STATION_POSES, stationGlyph, stationPose, hudStationWorkPose };`)(),
  };
}

test('station badge glyphs and pose map cover all eight types', () => {
  const { MB_STATION_TYPES: types, STATION_GLYPHS: glyphs, STATION_POSES: poses } = loadStationPoseBlock();
  assert.deepEqual(types, ['desk', 'counter', 'machine', 'forge', 'shelf', 'arcade', 'plant', 'generic']);
  assert.deepEqual(Object.keys(glyphs).sort(), [...types].sort(), 'one glyph per station type');
  assert.deepEqual(Object.keys(poses).sort(), [...types].sort(), 'one pose per station type');
  for (const type of types) {
    assert.equal(typeof glyphs[type], 'string');
    assert.ok(glyphs[type].length > 8, `${type} glyph has path data`);
    assert.match(glyphs[type], /^[Mm]/, `${type} glyph is an SVG path`);
    const pose = poses[type];
    assert.ok(pose && typeof pose.pose === 'string' && pose.pose, `${type} has a pose key`);
    assert.ok(pose && typeof pose.label === 'string' && pose.label, `${type} has a pose label`);
    assert.match(pose.anim, /^hud-[a-z]+$/, `${type} has an animation name`);
    assert.match(pose.duration, /^\d+(\.\d+)?s$/, `${type} has an animation duration`);
  }
  assert.equal(new Set(types.map((type) => glyphs[type])).size, 8, 'each type has its own glyph');
  assert.equal(new Set(types.map((type) => poses[type].pose)).size, 8, 'each type has its own pose key');
  assert.equal(new Set(types.map((type) => poses[type].anim)).size, 8, 'each type has its own animation name');
  assert.deepEqual(Object.fromEntries(types.map((type) => [type, poses[type].label])), {
    desk: 'sit and write',
    counter: 'stand and serve',
    machine: 'operate',
    forge: 'hammer',
    shelf: 'sort stock',
    arcade: 'play',
    plant: 'tend',
    generic: 'idle at the piece',
  });
});

test('stationGlyph and stationPose fall back to generic for unknown or bad types', () => {
  const { STATION_GLYPHS: glyphs, STATION_POSES: poses, stationGlyph, stationPose } = loadStationPoseBlock();
  assert.equal(stationGlyph('forge'), glyphs.forge);
  assert.equal(stationGlyph('unknown'), glyphs.generic);
  assert.equal(stationGlyph(null), glyphs.generic);
  assert.equal(stationGlyph({}), glyphs.generic);
  assert.equal(stationGlyph('__proto__'), glyphs.generic, 'prototype keys are not glyphs');
  assert.equal(stationPose('plant').pose, 'tend');
  assert.equal(stationPose('unknown'), poses.generic);
  assert.equal(stationPose(undefined), poses.generic);
  assert.equal(stationPose('toString'), poses.generic, 'prototype keys are not poses');
});

test('hudStationWorkPose loops only for a running interactive station', () => {
  const { STATION_POSES: poses, hudStationWorkPose } = loadStationPoseBlock();
  assert.deepEqual(hudStationWorkPose({ type: 'counter', interactive: true }, 'running'), { pose: 'serve', loop: true, anim: 'hud-serve', duration: '1.2s' });
  assert.deepEqual(hudStationWorkPose({ type: 'counter' }, 'running'), { pose: 'serve', loop: true, anim: 'hud-serve', duration: '1.2s' }, 'missing interactive defaults to true');
  for (const status of ['queued', 'waiting_approval', 'awaiting_input', 'idle', 'bench', 'offline', 'completed', 'failed']) {
    assert.deepEqual(hudStationWorkPose({ type: 'forge', interactive: true }, status), { pose: 'hammer', loop: false, anim: 'hud-hammer', duration: '0.8s' }, `${status} shows the static pose`);
  }
  for (const type of Object.keys(poses)) {
    const expected = poses[type];
    assert.deepEqual(hudStationWorkPose({ type, interactive: true }, 'running'), {
      pose: expected.pose, loop: true, anim: expected.anim, duration: expected.duration,
    }, `${type} running uses its mapped animation`);
  }
  assert.equal(hudStationWorkPose({ type: 'counter', interactive: false }, 'running'), null, 'non-interactive stands still');
  assert.equal(hudStationWorkPose(null, 'running'), null);
  assert.equal(hudStationWorkPose(undefined, 'running'), null);
  assert.equal(hudStationWorkPose([], 'running'), null);
  assert.deepEqual(hudStationWorkPose({ type: 'spaceship' }, 'running'), {
    pose: 'idle', loop: true, anim: 'hud-idle', duration: '1.8s',
  });
});

test('HUD and builder wire the station glyphs, poses and reduced-motion rule', () => {
  const { html, STATION_POSES: poses } = loadStationPoseBlock();
  assert.ok(html.includes('hud-map-badge-glyph'), 'HUD badge has a glyph element');
  assert.ok(html.includes('data-station-type='), 'station badge and token carry their type');
  assert.ok(html.includes('function mbDrawStationGlyph('), 'builder draws a type glyph');
  assert.ok(html.includes('mbDrawStationGlyph(ctx, station.type,'), 'builder badge calls the glyph drawer');
  assert.ok(html.includes('hudStationWorkPose(station, status)'), 'HUD token uses the work pose rule');
  assert.ok(html.includes('data-pose="${work ? work.pose : \'still\'}"'), 'HUD token exposes its pose');
  assert.ok(html.includes('--hud-work-anim:${work.anim};--hud-work-dur:${work.duration};'), 'token passes the mapped animation from the pose map');
  assert.ok(html.includes('.hud-map-token.working .hud-map-avatar{animation-name:var(--hud-work-anim,hud-idle);'), 'one working rule reads the pose animation');
  assert.ok(html.includes('@media (prefers-reduced-motion: reduce){.hud-map-token.working .hud-map-avatar{animation:none !important}}'), 'reduced motion stops the work loop');
  assert.ok(html.includes("['pose', station.interactive === false ? 'stands still' : esc(stationPose(station.type).label)]"), 'station panel shows the pose label');
  assert.ok(html.includes('function drawWorkTool('), 'figure draws the work tool');
  assert.ok(html.includes('drawOfficeFigure(ctx, w / 2, h - 1.5, look, { facing: \'s\', phase: 0.2, moving: false, scale, pose })'), 'token canvas passes its pose to the figure');
  for (const type of Object.keys(poses)) {
    assert.ok(html.includes(`@keyframes ${poses[type].anim}{`), `${type} animation keyframes exist for ${poses[type].anim}`);
  }
});
