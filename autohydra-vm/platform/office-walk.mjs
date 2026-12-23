/**
 * Watch movement helpers (Agent Life phase 2).
 *
 * Pure functions over the existing office map shape: map.items carry {u, v,
 * layer, asset, station?}; map.layers carries {id, role, flat}. A cell is
 * walkable when at least one flat layer item sits there and no non-flat item
 * on a blocking category blocks it. The blocking category list is data, not a
 * per-asset rule. When a piece's category cannot be resolved, a non-flat item
 * is treated as blocking, so a path never walks through an unknown obstacle.
 *
 * No dependency on the asset manifest and no I/O. The caller supplies either
 * `categoryOf(assetId)` or `categoryByAsset` (a Map or plain object) when it
 * has the catalogue; synthetic maps in tests may put `category` on the item.
 */

/** Palette categories that block a cell when they sit on a non-flat layer. */
export const BLOCKING_CATEGORIES = Object.freeze([
  'walls', 'rooms', 'doors-windows', 'doors', 'windows', 'columns',
  'machinery', 'construction', 'storage', 'furniture',
  'frames', 'roofs', 'stairs', 'fences', 'beds', 'tables', 'seating',
  'displays', 'technology', 'blocks', 'vehicles', 'trains',
]);

const BLOCKING = new Set(BLOCKING_CATEGORIES);
const DEFAULT_LAYERS = ['ground', 'walls', 'props', 'character', 'overhead'];
const FALLBACK_FLAT = new Set(['ground']);

export const cellKey = (u, v) => `${Number(u)}:${Number(v)}`;

export function parseCellKey(key) {
  const [u, v] = String(key).split(':').map(Number);
  if (!Number.isInteger(u) || !Number.isInteger(v)) return null;
  return { u, v };
}

/** Accept {u,v} or [u,v] and return {u,v}, or null when malformed. */
function point(value) {
  if (Array.isArray(value) && value.length >= 2) {
    const [u, v] = value;
    return Number.isInteger(u) && Number.isInteger(v) ? { u, v } : null;
  }
  if (value && typeof value === 'object' && Number.isInteger(value.u) && Number.isInteger(value.v)) {
    return { u: value.u, v: value.v };
  }
  return null;
}

function layerMap(map) {
  const layers = Array.isArray(map?.layers) ? map.layers : [];
  const byId = new Map();
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue;
    const id = typeof layer.id === 'string' ? layer.id : DEFAULT_LAYERS[Number(layer)];
    if (!id) continue;
    const flat = typeof layer.flat === 'boolean' ? layer.flat : (layer.role === 'ground' || FALLBACK_FLAT.has(id));
    byId.set(id, { flat });
  }
  if (!byId.size) {
    for (let index = 0; index < DEFAULT_LAYERS.length; index += 1) {
      byId.set(DEFAULT_LAYERS[index], { flat: FALLBACK_FLAT.has(DEFAULT_LAYERS[index]) });
    }
  }
  return byId;
}

function layerOf(item, layers) {
  const raw = item?.layer;
  if (typeof raw === 'string') {
    const id = raw === 'build' ? 'walls' : raw === 'prop' ? 'props' : raw;
    return layers.get(id) || { flat: false };
  }
  if (Number.isInteger(raw)) {
    const id = DEFAULT_LAYERS[raw];
    return layers.get(id) || { flat: FALLBACK_FLAT.has(id) };
  }
  // A missing layer is treated as non-flat so an old/partial item cannot open a cell.
  return { flat: false };
}

function categoryResolver({ categoryOf, categoryByAsset } = {}) {
  const lookup = categoryByAsset instanceof Map ? categoryByAsset : null;
  return (item) => {
    const direct = typeof item?.category === 'string' ? item.category : '';
    if (direct) return direct;
    if (typeof categoryOf === 'function') {
      try {
        const value = categoryOf(item?.asset);
        if (typeof value === 'string') return value;
      } catch {
        /* fall through to unknown */
      }
    }
    const asset = String(item?.asset ?? '');
    if (lookup) return lookup.get(asset) || '';
    if (categoryByAsset && typeof categoryByAsset === 'object') {
      const value = categoryByAsset[asset];
      if (typeof value === 'string') return value;
    }
    return '';
  };
}

function isBlocking(item, flat, resolveCategory) {
  if (flat) return false;
  const category = String(resolveCategory(item) || '').trim().toLowerCase();
  // Unknown category: block, so an unclassified prop is never silently walked through.
  if (!category) return true;
  return BLOCKING.has(category);
}

/**
 * The set of walkable cell keys (`"u:v"`) for a map.
 * A flat item makes its cell a floor; any blocking non-flat item blocks it.
 * Empty or malformed maps yield an empty set.
 */
export function walkableCells(map, options = {}) {
  const walkable = new Set();
  if (!map || typeof map !== 'object' || !Array.isArray(map.items)) return walkable;
  const size = Number.isInteger(map.size) && map.size > 0 ? map.size : 96;
  const layers = layerMap(map);
  const resolveCategory = categoryResolver(options);
  const blocked = new Set();
  for (const item of map.items) {
    if (!item || typeof item !== 'object') continue;
    const u = Number(item.u);
    const v = Number(item.v);
    if (!Number.isInteger(u) || !Number.isInteger(v) || u < 0 || v < 0 || u >= size || v >= size) continue;
    const key = cellKey(u, v);
    const flat = layerOf(item, layers).flat;
    if (flat) {
      walkable.add(key);
    } else if (isBlocking(item, flat, resolveCategory)) {
      blocked.add(key);
    }
  }
  for (const key of blocked) walkable.delete(key);
  return walkable;
}

/** Cells holding a station item: walkable as a destination, never as a pass-through. */
export function stationCells(map) {
  const stations = new Set();
  if (!map || !Array.isArray(map.items)) return stations;
  for (const item of map.items) {
    if (item && item.station && typeof item.station === 'object' && !Array.isArray(item.station)) {
      if (Number.isInteger(item.u) && Number.isInteger(item.v)) stations.add(cellKey(item.u, item.v));
    }
  }
  return stations;
}

/**
 * Shortest four-neighbour path from `from` to `to`.
 * Returns the cells after `from` through `to` inclusive; [] when already there
 * or unreachable. Station cells may be the destination but are never expanded
 * as an intermediate step. Diagonal moves are never made.
 */
export function findPath(walkable, from, to, { stationCells: stations = new Set() } = {}) {
  const start = point(from);
  const goal = point(to);
  if (!start || !goal) return [];
  const startKey = cellKey(start.u, start.v);
  const goalKey = cellKey(goal.u, goal.v);
  if (startKey === goalKey) return [];
  if (!(walkable instanceof Set)) return [];
  const stationSet = stations instanceof Set ? stations : new Set(stations || []);
  const goalAllowed = walkable.has(goalKey) || stationSet.has(goalKey);
  if (!goalAllowed) return [];

  const previous = new Map([[startKey, '']]);
  const queue = [startKey];
  const directions = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  let head = 0;
  while (head < queue.length) {
    const key = queue[head];
    head += 1;
    const cell = parseCellKey(key);
    for (const [du, dv] of directions) {
      const next = { u: cell.u + du, v: cell.v + dv };
      const nextKey = cellKey(next.u, next.v);
      if (previous.has(nextKey)) continue;
      const isGoal = nextKey === goalKey;
      const isStation = stationSet.has(nextKey);
      if (isStation && !isGoal) continue;
      if (!isGoal && !walkable.has(nextKey)) continue;
      if (isGoal && !(walkable.has(nextKey) || isStation)) continue;
      previous.set(nextKey, key);
      if (isGoal) {
        const path = [];
        for (let step = goalKey; step && step !== startKey; step = previous.get(step)) {
          path.push(parseCellKey(step));
        }
        return path.reverse();
      }
      if (!walkable.has(nextKey)) continue;
      queue.push(nextKey);
    }
  }
  return [];
}

/** What adjacency means for the map itself: stable key for a pair of cells. */
export function pairKey(a, b) {
  const left = point(a);
  const right = point(b);
  if (!left || !right) return '';
  const keys = [cellKey(left.u, left.v), cellKey(right.u, right.v)].sort();
  return `${keys[0]}|${keys[1]}`;
}

const toMs = (value, fallback = 0) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : fallback;
};

function idleMsOf(agent) {
  const candidates = [agent?.lastActiveAt, agent?.lastSeenAt].map((value) => toMs(value, NaN)).filter(Number.isFinite);
  return candidates.length ? Math.max(...candidates) : -Infinity;
}

/**
 * Pick two idle summoned agents to talk. Eligible agents have no live run
 * (`busyIds`), are not paused (`pausedIds`), and have not been active within
 * `idleAfterMs`. Pairs are ordered by lowest combined affinity, then least
 * recent last activity, then by id. Deterministic. Returns [a, b] or null.
 */
export function choosePair(agents, {
  busyIds = [],
  pausedIds = [],
  affinity = {},
  now = Date.now(),
  idleAfterMs = 20 * 60 * 1000,
  affinityByAgent = null,
} = {}) {
  if (!Array.isArray(agents)) return null;
  const busy = new Set(busyIds instanceof Set ? busyIds : busyIds || []);
  const paused = new Set(pausedIds instanceof Set ? pausedIds : pausedIds || []);
  const nowMs = toMs(now, Date.now());
  const windowMs = Math.max(0, Number(idleAfterMs) || 0);
  const eligible = [];
  for (const agent of agents) {
    if (!agent || typeof agent.id !== 'string' || !agent.id) continue;
    if (busy.has(agent.id) || paused.has(agent.id) || agent.busy === true || agent.paused === true) continue;
    if (windowMs > 0 && nowMs - idleMsOf(agent) < windowMs) continue;
    eligible.push(agent);
  }
  if (eligible.length < 2) return null;
  eligible.sort((a, b) => a.id.localeCompare(b.id));
  const table = affinityByAgent || affinity || {};
  const scoreOf = (ids) => {
    const [left, right] = ids;
    const first = table[left];
    const second = table[right];
    const direct = first && typeof first === 'object' ? Number(first[right]) : NaN;
    const reverse = second && typeof second === 'object' ? Number(second[left]) : NaN;
    const value = Number.isFinite(direct) ? direct : Number.isFinite(reverse) ? reverse : NaN;
    return Number.isFinite(value) ? value : 0;
  };
  let best = null;
  for (let i = 0; i < eligible.length; i += 1) {
    for (let j = i + 1; j < eligible.length; j += 1) {
      const pair = [eligible[i], eligible[j]];
      const ids = pair.map((agent) => agent.id);
      const score = [
        scoreOf(ids),
        Math.max(idleMsOf(pair[0]), idleMsOf(pair[1])),
        ids[0],
        ids[1],
      ];
      if (!best || compareScore(score, best.score) < 0) best = { pair, score };
    }
  }
  return best ? best.pair : null;
}

function compareScore(a, b) {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] === b[index]) continue;
    if (typeof a[index] === 'string') return a[index].localeCompare(b[index]);
    return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

/** Small deterministic 32-bit hash; seeded by agent id, time bucket and position. */
export function seededHash(...parts) {
  let hash = 2166136261;
  const text = parts.map((part) => String(part ?? '')).join('|');
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * One idle move for an agent: choose a nearby reachable walkable cell,
 * deterministically from agent id and time bucket, and return the path.
 * Never picks a station as a destination, never crosses a wall, and returns
 * null when no move exists. `maxDistance` caps the chosen path length.
 */
export function nextIdleStep({
  agentId,
  position,
  bucket = 0,
  walkable,
  stationCells: stations = new Set(),
  maxDistance = 4,
} = {}) {
  const start = point(position);
  if (!agentId || !start || !(walkable instanceof Set) || !walkable.has(cellKey(start.u, start.v))) return null;
  const stationSet = stations instanceof Set ? stations : new Set(stations || []);
  const cap = Number.isInteger(maxDistance) && maxDistance > 0 ? maxDistance : 4;
  const candidates = [];
  for (const key of [...walkable].sort()) {
    if (key === cellKey(start.u, start.v)) continue;
    if (stationSet.has(key)) continue;
    const target = parseCellKey(key);
    if (!target) continue;
    const path = findPath(walkable, start, target, { stationCells: stationSet });
    if (!path.length || path.length > cap) continue;
    candidates.push({ target, path });
  }
  if (!candidates.length) return null;
  const index = seededHash(agentId, bucket, start.u, start.v) % candidates.length;
  return candidates[index];
}
