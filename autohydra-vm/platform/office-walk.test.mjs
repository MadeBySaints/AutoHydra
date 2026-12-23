import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BLOCKING_CATEGORIES,
  cellKey,
  choosePair,
  findPath,
  nextIdleStep,
  pairKey,
  seededHash,
  stationCells,
  walkableCells,
} from './office-walk.mjs';

const floorLayer = { id: 'ground', role: 'ground', flat: true };
const propLayer = { id: 'props', role: 'props', flat: false };

function syntheticMap() {
  // 5x5: floor everywhere; wall column at u=2, v=1..3; a station at (1,4).
  const items = [];
  for (let u = 0; u < 5; u += 1) {
    for (let v = 0; v < 5; v += 1) {
      items.push({ id: `f${u}${v}`, asset: 'test/floor', u, v, layer: 'ground' });
    }
  }
  items.push({ id: 'w1', asset: 'test/wall', u: 2, v: 1, layer: 'props', category: 'walls' });
  items.push({ id: 'w2', asset: 'test/wall', u: 2, v: 2, layer: 'props', category: 'walls' });
  items.push({ id: 'w3', asset: 'test/wall', u: 2, v: 3, layer: 'props', category: 'walls' });
  items.push({ id: 'st', asset: 'test/counter', u: 1, v: 4, layer: 'props', category: 'technology', station: { name: 'Counter', type: 'counter' } });
  items.push({ id: 'decor', asset: 'test/plant', u: 0, v: 0, layer: 'props', category: 'decor' });
  return { size: 5, layers: [floorLayer, propLayer], items };
}

test('walkableCells: floor only gives every floor cell; blocking categories remove cells', () => {
  const map = syntheticMap();
  const walkable = walkableCells(map);
  assert.ok(walkable.has(cellKey(0, 0)), 'a decor prop does not block its cell');
  assert.ok(!walkable.has(cellKey(1, 4)), 'a blocking station prop blocks the cell; findPath can still use it as a destination');
  assert.ok(!walkable.has(cellKey(2, 1)), 'wall blocks');
  assert.ok(!walkable.has(cellKey(2, 2)), 'wall blocks');
  assert.ok(!walkable.has(cellKey(2, 3)), 'wall blocks');
  assert.ok(!walkable.has(cellKey(9, 9)), 'out of range ignored');
});

test('walkableCells: an unknown non-flat category blocks, and a missing floor is not walkable', () => {
  const map = {
    size: 3,
    layers: [{ id: 'ground', flat: true }, { id: 'props', flat: false }],
    items: [
      { u: 0, v: 0, layer: 'ground' },
      { u: 1, v: 1, layer: 'props', asset: 'test/unknown' },
      { u: 2, v: 2, layer: 'props', asset: 'test/unknown', category: 'signage' },
    ],
  };
  const walkable = walkableCells(map);
  assert.ok(walkable.has('0:0'));
  assert.ok(!walkable.has('1:1'), 'unknown category blocks');
  assert.ok(!walkable.has('2:2'), 'no flat item means no floor');
});

test('walkableCells: category lookup can come from the catalogue, and blocking list is data', () => {
  assert.ok(BLOCKING_CATEGORIES.includes('walls'));
  const map = {
    size: 3,
    layers: [{ id: 'ground', flat: true }, { id: 'walls', flat: false }],
    items: [
      { u: 0, v: 0, layer: 'ground' },
      { u: 1, v: 0, layer: 'ground' },
      { u: 1, v: 0, layer: 'walls', asset: 'pack/wall-piece' },
      { u: 0, v: 1, layer: 'ground' },
      { u: 0, v: 1, layer: 'walls', asset: 'pack/sign' },
    ],
  };
  const byAsset = new Map([['pack/wall-piece', 'WALLS'], ['pack/sign', 'signage']]);
  const walkable = walkableCells(map, { categoryByAsset: byAsset });
  assert.ok(walkable.has('0:0'));
  assert.ok(!walkable.has('1:0'), 'case-insensitive matching blocks walls');
  assert.ok(walkable.has('0:1'), 'non-blocking category on a non-flat cell stays walkable');
  const fromFn = walkableCells(map, { categoryOf: (asset) => (asset === 'pack/wall-piece' ? 'walls' : 'decor') });
  assert.ok(!fromFn.has('1:0'));
  assert.ok(fromFn.has('0:1'));
});

test('walkableCells tolerates empty and malformed maps', () => {
  assert.equal(walkableCells(null).size, 0);
  assert.equal(walkableCells({}).size, 0);
  assert.equal(walkableCells({ items: null }).size, 0);
});

test('findPath: shortest four-neighbour path around a wall, no diagonal', () => {
  const map = syntheticMap();
  const walkable = walkableCells(map);
  const stations = stationCells(map);
  const path = findPath(walkable, { u: 0, v: 1 }, { u: 4, v: 1 }, { stationCells: stations });
  // The wall at (2,1..3) forces a route over the top (6 steps); going under is longer.
  assert.equal(path.length, 6, 'shortest path wins');
  assert.deepEqual(path[path.length - 1], { u: 4, v: 1 }, 'ends at the destination');
  // Every step is one orthogonal move.
  const cells = [{ u: 0, v: 1 }, ...path];
  for (let i = 1; i < cells.length; i += 1) {
    const distance = Math.abs(cells[i].u - cells[i - 1].u) + Math.abs(cells[i].v - cells[i - 1].v);
    assert.equal(distance, 1, 'no diagonal or jump');
    assert.ok(!(cells[i].u === 2 && cells[i].v >= 1 && cells[i].v <= 3), 'never enters a wall');
  }
  assert.ok(path.every((cell) => walkable.has(cellKey(cell.u, cell.v))));
});

test('findPath: unreachable returns [], same cell returns [], malformed returns []', () => {
  const walkable = new Set(['0:0', '1:0', '3:0', '4:0']);
  assert.deepEqual(findPath(walkable, { u: 0, v: 0 }, { u: 4, v: 0 }), []);
  assert.deepEqual(findPath(walkable, { u: 0, v: 0 }, { u: 0, v: 0 }), []);
  assert.deepEqual(findPath(walkable, { u: 0, v: 0 }, { u: 9, v: 9 }), []);
  assert.deepEqual(findPath(null, { u: 0, v: 0 }, { u: 1, v: 0 }), []);
});

test('findPath: station cell is a destination but never a pass-through', () => {
  // A one-row corridor where the station sits in the middle: it must not be crossed.
  const walkable = new Set(['0:0', '1:0', '2:0']);
  const stations = new Set(['1:0']);
  assert.deepEqual(findPath(walkable, { u: 0, v: 0 }, { u: 1, v: 0 }, { stationCells: stations }),
    [{ u: 1, v: 0 }], 'station is reachable as destination');
  assert.deepEqual(findPath(walkable, { u: 0, v: 0 }, { u: 2, v: 0 }, { stationCells: stations }),
    [], 'station blocks pass-through');
  // Station that is not in the walkable set still works as a destination from an adjacent walkable cell.
  const blockedStation = new Set(['1:0']);
  assert.deepEqual(findPath(walkable, { u: 0, v: 0 }, { u: 1, v: 0 }, { stationCells: blockedStation }),
    [{ u: 1, v: 0 }]);
});

test('stationCells finds every map item with a station snapshot', () => {
  const stations = stationCells(syntheticMap());
  assert.deepEqual([...stations], ['1:4']);
  assert.equal(stationCells(null).size, 0);
});

test('pairKey is order independent and stable', () => {
  assert.equal(pairKey({ u: 1, v: 2 }, { u: 0, v: 3 }), '0:3|1:2');
  assert.equal(pairKey([0, 3], [1, 2]), '0:3|1:2');
  assert.equal(pairKey(null, { u: 1, v: 1 }), '');
});

test('choosePair picks the lowest affinity pair, then least recent activity, then id', () => {
  const now = 1_000_000_000;
  const old = new Date(now - 60 * 60 * 1000).toISOString();
  const older = new Date(now - 90 * 60 * 1000).toISOString();
  const fresh = new Date(now - 5 * 60 * 1000).toISOString();
  const agents = [
    { id: 'b', lastSeenAt: old },
    { id: 'a', lastSeenAt: old },
    { id: 'c', lastSeenAt: older },
  ];
  const first = choosePair(agents, {
    affinity: { a: { b: 5 }, b: { a: 5 }, c: { a: 1 }, a2: {} },
    now,
    idleAfterMs: 20 * 60 * 1000,
  });
  // a+b = 5, a+c = 1, b+c = 0 -> b,c is the lowest.
  assert.deepEqual(first.map((agent) => agent.id), ['b', 'c']);
  // With equal affinities, the pair with the older least-active timestamp? b,c have max activity b (old),
  // a,c have max activity a (old) and a,b have max old. Tie then by ids: a,b.
  const tie = choosePair(agents, { now, idleAfterMs: 20 * 60 * 1000 });
  assert.deepEqual(tie.map((agent) => agent.id), ['a', 'b']);
  // A recently active agent is not eligible; a busy or paused one is not either.
  const eligible = choosePair([
    { id: 'a', lastSeenAt: old },
    { id: 'b', lastSeenAt: fresh },
    { id: 'c', lastSeenAt: old, busy: true },
    { id: 'd', lastSeenAt: old },
  ], { now, idleAfterMs: 20 * 60 * 1000, busyIds: ['d'] });
  assert.equal(eligible, null, 'only a and b are idle and b is fresh; c busy; d in busyIds');
  const two = choosePair([
    { id: 'a', lastActiveAt: old },
    { id: 'b', lastActiveAt: older },
    { id: 'c', lastActiveAt: fresh },
  ], { now, idleAfterMs: 20 * 60 * 1000 });
  assert.deepEqual(two.map((agent) => agent.id), ['a', 'b']);
  assert.equal(choosePair([], { now }), null);
  assert.equal(choosePair(null, { now }), null);
});

test('nextIdleStep is deterministic per agent, bucket and position, and stays on reachable cells', () => {
  const walkable = walkableCells(syntheticMap());
  const stations = stationCells(syntheticMap());
  const position = { u: 0, v: 0 };
  const first = nextIdleStep({ agentId: 'agent_1', position, bucket: 3, walkable, stationCells: stations });
  const second = nextIdleStep({ agentId: 'agent_1', position, bucket: 3, walkable, stationCells: stations });
  assert.deepEqual(first, second);
  assert.ok(first, 'a move exists');
  assert.ok(first.path.length >= 1 && first.path.length <= 4);
  assert.ok(!stations.has(cellKey(first.target.u, first.target.v)), 'station is not a destination');
  assert.ok(first.path.every((cell) => walkable.has(cellKey(cell.u, cell.v))));
  const last = first.path[first.path.length - 1];
  assert.equal(last.u, first.target.u);
  assert.equal(last.v, first.target.v);
  // An isolated cell has no move, and an invalid start has no move.
  assert.equal(nextIdleStep({ agentId: 'agent_1', position: { u: 2, v: 2 }, walkable, stationCells: stations }), null);
  assert.equal(nextIdleStep({ agentId: 'agent_1', position: { u: 99, v: 99 }, walkable, stationCells: stations }), null);
  assert.equal(nextIdleStep({ agentId: '', position, walkable, stationCells: stations }), null);
  // A different bucket can choose another cell; the hash itself is stable.
  assert.equal(seededHash('agent_1', 3, 0, 0), seededHash('agent_1', 3, 0, 0));
});
