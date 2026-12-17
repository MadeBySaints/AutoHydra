/**
 * One office, one map file.
 *
 * A map is a document, not store data: it lives at <data>/maps/<officeId>.json so
 * platform.json never grows by 11,216 items and /api/state never carries a floor.
 *
 * The cache holds exactly one entry, { officeId, map }. The owner asked for one
 * loaded map at a time, so a read for another office drops the first before it
 * reads bytes. There is no all-maps getter and no map list.
 *
 * Shape 4 adds structural layer roles, item height offsets and top snapping. The five core
 * roles are permanent; additional layers can share a role. A 0.42 file has
 * fixed 32 cells and numeric layers 0-4; `normalizeMap()` migrates both.
 */
import fs from 'node:fs';
import path from 'node:path';

/** The default layer names, kept for the catalogue and older callers. */
export const MAP_LAYERS = ['ground', 'walls', 'props', 'character', 'overhead'];
export const MAP_BACKDROPS = ['space', 'desert', 'forest', 'meadow', 'snow', 'city-night', 'dungeon', 'void'];
export const MAP_DEFAULT_SIZE = 32;
/** Compatibility alias: 0.42 code imported `MAP_SIZE` as the only size. */
export const MAP_SIZE = MAP_DEFAULT_SIZE;
export const MAP_MIN_SIZE = 8;
export const MAP_MAX_SIZE = 96;
// The map has five permanent layers plus up to eight custom layers.
export const MAP_MAX_LAYERS = MAP_LAYERS.length + 8;
// A full 96x96 ground layer is 9,216 tiles; leave 2,000 for props on top.
export const MAP_MAX_ITEMS = MAP_MAX_SIZE * MAP_MAX_SIZE + 2000;
export const MAP_VERSION = 4;

const ID_RE = /^[a-f0-9]{8}$/;
const LAYER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const OFFICE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const AUTOTILE_SET_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
/** Workstation types. A type picks a badge and a later pose, never a game effect. */
export const STATION_TYPES = ['desk', 'counter', 'machine', 'forge', 'shelf', 'arcade', 'plant', 'generic'];
const STATION_AGENT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/** Permanent structural layers, bottom to top. */
function defaultLayers() {
  return MAP_LAYERS.map((name) => ({ id: name, name, role: name, locked: name === 'ground', flat: name === 'ground' }));
}

function validSize(value) {
  if (!Number.isInteger(value) || value < MAP_MIN_SIZE || value > MAP_MAX_SIZE) {
    fail(`\`size\` must be a whole number from ${MAP_MIN_SIZE} to ${MAP_MAX_SIZE}.`);
  }
  return value;
}

export function emptyMap(officeId, size = MAP_DEFAULT_SIZE) {
  return {
    version: MAP_VERSION,
    officeId: String(officeId || ''),
    backdrop: 'space',
    size: validSize(size),
    layers: defaultLayers(),
    items: [],
    updatedAt: '',
  };
}

/** A cell is a whole number inside this map's own grid. */
function validCell(value, field, index, size) {
  if (!Number.isInteger(value) || value < 0 || value >= size) {
    fail(`\`${field}\` must be a whole cell from 0 to ${size - 1} (item ${index + 1}).`);
  }
  return value;
}

/**
 * Ordered bottom to top. A missing list is the 0.42 default five; a supplied
 * list must be 1-13 entries with a unique id and a unique name.
 */
function normalizeLayers(raw) {
  if (raw === undefined) return defaultLayers();
  if (!Array.isArray(raw)) fail('`layers` must be an array.');
  if (raw.length < 1 || raw.length > MAP_MAX_LAYERS) {
    fail(`\`layers\` must have 1 to ${MAP_MAX_LAYERS} entries.`);
  }
  const aliases = new Map([['build', 'walls'], ['prop', 'props']]);
  const ids = new Set();
  const supplied = new Map();
  const custom = [];
  for (let index = 0; index < raw.length; index += 1) {
    const layer = raw[index];
    if (!isObject(layer)) fail(`Layer ${index + 1} must be an object.`);
    const inputId = typeof layer.id === 'string' ? layer.id.trim() : '';
    const id = aliases.get(inputId) || inputId;
    if (!LAYER_ID_RE.test(id)) {
      fail(`Layer ${index + 1} \`id\` must be 1 to 24 lowercase letters, numbers, \`_\` or \`-\`.`);
    }
    if (ids.has(id)) fail(`Every layer needs a unique \`id\`: ${id}.`);
    ids.add(id);
    if (MAP_LAYERS.includes(id)) {
      supplied.set(id, layer);
      continue;
    }
    const name = typeof layer.name === 'string' ? layer.name.trim() : '';
    if (!name || name.length > 32 || /[\u0000-\u001f\u007f]/.test(name)) {
      fail(`Layer ${index + 1} needs a \`name\` of 1 to 32 printable characters.`);
    }
    if (layer.flat !== undefined && typeof layer.flat !== 'boolean') {
      fail(`Layer ${index + 1} \`flat\` must be true or false.`);
    }
    const role = MAP_LAYERS.includes(layer.role) ? layer.role : 'props';
    custom.push({ id, name, role, locked: false, flat: layer.flat === true });
  }
  const names = new Set(MAP_LAYERS.map((name) => name.toLowerCase()));
  for (const layer of custom) {
    const key = layer.name.toLowerCase();
    if (names.has(key)) fail(`Every layer needs a unique \`name\`: ${layer.name}.`);
    names.add(key);
  }
  if (custom.length + MAP_LAYERS.length > MAP_MAX_LAYERS) {
    fail(`The five core layers allow up to ${MAP_MAX_LAYERS - MAP_LAYERS.length} additional layers.`);
  }
  return [
    ...defaultLayers().map((layer) => ({ ...layer, ...(supplied.has(layer.id) ? { flat: layer.flat } : {}) })),
    ...custom,
  ];
}

/** Resolve the item's layer id; a 0.42 number 0-4 maps to the default id. */
function resolveLayer(raw, index, layerById) {
  if (typeof raw === 'string') {
    const value = raw.trim();
    const id = value === 'build' ? 'walls' : value === 'prop' ? 'props' : value;
    if (layerById.has(id)) return layerById.get(id);
    fail(`\`layer\` must name a layer in this map: ${id || '(empty)'} (item ${index + 1}).`);
  }
  if (Number.isInteger(raw) && raw >= 0 && raw < MAP_LAYERS.length) {
    const id = MAP_LAYERS[raw];
    if (layerById.has(id)) return layerById.get(id);
    fail(`\`layer\` ${raw} does not match a layer in this map (item ${index + 1}).`);
  }
  fail(`\`layer\` must be a layer id (item ${index + 1}).`);
}

/** Optional workstation attached to one item. Unknown fields drop. */
function normalizeStation(raw, index) {
  if (!isObject(raw)) fail(`\`station\` must be an object (item ${index + 1}).`);

  let name = '';
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string') fail(`\`station.name\` must be text (item ${index + 1}).`);
    name = raw.name.trim();
    if (name.length > 40) fail(`\`station.name\` must be at most 40 characters (item ${index + 1}).`);
    if (/[\u0000-\u001f\u007f]/.test(name)) fail(`\`station.name\` must be printable text (item ${index + 1}).`);
  }

  const type = raw.type === undefined ? 'generic' : raw.type;
  if (typeof type !== 'string' || !STATION_TYPES.includes(type)) {
    fail(`\`station.type\` must be one of ${STATION_TYPES.join(', ')} (item ${index + 1}).`);
  }

  let agentId = '';
  if (raw.agentId !== undefined) {
    if (typeof raw.agentId !== 'string') fail(`\`station.agentId\` must be text (item ${index + 1}).`);
    agentId = raw.agentId.trim();
    if (agentId && !STATION_AGENT_ID_RE.test(agentId)) {
      fail(`\`station.agentId\` must be 1 to 80 letters, numbers, \`_\` or \`-\` (item ${index + 1}).`);
    }
  }

  if (raw.interactive !== undefined && typeof raw.interactive !== 'boolean') {
    fail(`\`station.interactive\` must be true or false (item ${index + 1}).`);
  }
  const interactive = raw.interactive !== false;

  return { ...(name ? { name } : {}), type, ...(agentId ? { agentId } : {}), interactive };
}

/** Copy only the known fields, so a stashed extra never reaches the file. */
function normalizeItem(raw, index, knownAsset, seen, size, layerById, options) {
  if (!isObject(raw)) fail(`Item ${index + 1} must be an object.`);

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!ID_RE.test(id)) fail(`\`id\` must be 8 lowercase hex characters (item ${index + 1}).`);
  if (seen.has(id)) fail(`Every item needs a unique \`id\` (item ${index + 1}).`);
  seen.add(id);

  if (typeof raw.asset !== 'string' || !raw.asset.trim()) {
    fail(`\`asset\` is required (item ${index + 1}).`);
  }
  const asset = raw.asset.trim();
  if (!knownAsset(asset)) fail(`\`asset\` is not a piece from the packs: ${asset}.`);

  const u = validCell(raw.u, 'u', index, size);
  const v = validCell(raw.v, 'v', index, size);
  let layer = resolveLayer(raw.layer, index, layerById);
  const layerForAsset = options.layerForAsset;
  const rawRole = typeof layerForAsset === 'function' ? layerForAsset(asset) : null;
  const floorLayer = Number.isInteger(rawRole) ? MAP_LAYERS[rawRole] : rawRole;
  if (floorLayer === 'ground' && layer.id !== 'ground') {
    if (options.dedupe === true) layer = layerById.get('ground');
    else fail(`Floor asset \`${asset}\` must be on the ground layer (item ${index + 1}).`);
  }

  if (raw.flip !== undefined && typeof raw.flip !== 'boolean') {
    fail(`\`flip\` must be true or false (item ${index + 1}).`);
  }
  const flip = raw.flip === true;

  let autotileSetId = '';
  if (raw.autotileSetId !== undefined) {
    if (typeof raw.autotileSetId !== 'string' || !AUTOTILE_SET_ID_RE.test(raw.autotileSetId)) {
      fail(`\`autotileSetId\` must be a non-empty id of at most 80 characters (item ${index + 1}).`);
    }
    autotileSetId = raw.autotileSetId;
  }
  if (raw.snap !== undefined && typeof raw.snap !== 'boolean') {
    fail(`\`snap\` must be true or false (item ${index + 1}).`);
  }
  const snap = raw.snap !== false;

  let rot = 0;
  if (raw.rot !== undefined) {
    rot = raw.rot;
    if (!Number.isInteger(rot) || rot < 0 || rot > 3) {
      fail(`\`rot\` must be a whole number from 0 to 3 (item ${index + 1}).`);
    }
  }

  let scale = 1;
  if (raw.scale !== undefined) {
    scale = raw.scale;
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0.5 || scale > 2
      || Math.abs(scale * 4 - Math.round(scale * 4)) > 1e-9) {
      fail(`\`scale\` must be 0.5 to 2 in steps of 0.25 (item ${index + 1}).`);
    }
  }
  let height = raw.height === undefined ? 0 : raw.height;
  if (typeof height !== 'number' || !Number.isFinite(height) || height < -64 || height > 128
    || Math.abs(height * 10000 - Math.round(height * 10000)) > 1e-7) {
    fail(`\`height\` must be from -64 to 128 in steps of 0.0001 (item ${index + 1}).`);
  }
  // A flat layer is a floor: a scaled rhombus no longer fills its cell.
  if (layer.flat && scale !== 1) {
    fail(`A piece on the flat layer "${layer.name}" must stay at scale 1 (item ${index + 1}).`);
  }
  const station = raw.station === undefined ? null : normalizeStation(raw.station, index);

  return {
    id, asset, u, v, layer: layer.id, flip, rot, scale,
    height: Math.round(height * 10000) / 10000, snap,
    ...(autotileSetId ? { autotileSetId } : {}),
    ...(station ? { station } : {}),
  };
}

/**
 * The saved shape, cleaned and checked. `officeId` comes from the route, never
 * from the body, and `updatedAt` is server time. Unknown fields are dropped.
 *
 * One cell holds one piece per layer. A save that repeats a cell and layer is
 * refused. A read passes `{ dedupe: true }`: an old file can carry that repeat,
 * so the top-most piece wins and the others are dropped from the in-memory map.
 */
export function normalizeMap(body, officeId, knownAsset, options = {}) {
  if (!isObject(body)) fail('The map must be a JSON object.');

  if (typeof body.backdrop !== 'string' || !MAP_BACKDROPS.includes(body.backdrop)) {
    fail(`\`backdrop\` must be one of ${MAP_BACKDROPS.join(', ')}.`);
  }
  const size = body.size === undefined ? MAP_DEFAULT_SIZE : validSize(body.size);
  const layers = normalizeLayers(body.layers);
  if (!Array.isArray(body.items)) fail('`items` must be an array.');
  if (body.items.length > MAP_MAX_ITEMS) fail(`\`items\` is limited to ${MAP_MAX_ITEMS}.`);

  const known = typeof knownAsset === 'function' ? knownAsset : () => false;
  const layerById = new Map(layers.map((layer) => [layer.id, layer]));
  const seen = new Set();
  const items = body.items.map((item, index) => normalizeItem(item, index, known, seen, size, layerById, options));

  const byCell = new Map();
  for (const item of items) {
    const key = `${item.u}:${item.v}:${item.layer}`;
    if (byCell.has(key) && options.dedupe !== true) {
      const layer = layerById.get(item.layer);
      fail(`One cell holds one piece per layer: (${item.u}, ${item.v}) on "${layer?.name || item.layer}".`);
    }
    byCell.set(key, item);
  }
  const settled = options.dedupe === true
    ? items.filter((item) => byCell.get(`${item.u}:${item.v}:${item.layer}`) === item)
    : items;

  return {
    version: MAP_VERSION,
    officeId: String(officeId || ''),
    backdrop: body.backdrop,
    size,
    layers,
    items: settled,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * The one small station snapshot a run carries, or null when it has no claim.
 * Missing or malformed maps, no matching station and duplicate assignments
 * all yield null. Pure: never writes the map, store or agent.
 */
export function stationClaimForAgent(map, officeId, agentId, claimedAt) {
  const wanted = String(agentId || '');
  if (!wanted || !map || !Array.isArray(map.items)) return null;
  const matches = map.items.filter((item) => item && typeof item === 'object'
    && item.station && typeof item.station === 'object' && !Array.isArray(item.station)
    && item.station.agentId === wanted);
  if (matches.length !== 1 || !matches[0].id) return null;
  const item = matches[0];
  const station = item.station;
  return {
    officeId: String(officeId || map.officeId || ''),
    itemId: String(item.id),
    name: typeof station.name === 'string' ? station.name.trim() : '',
    type: STATION_TYPES.includes(station.type) ? station.type : 'generic',
    interactive: station.interactive !== false,
    claimedAt: String(claimedAt || new Date().toISOString()),
  };
}

/** Copy unreadable bytes aside; the original file is never touched. */
function keepCorrupt(file) {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.corrupt-`;
  // A repeated read must not make another copy: the first kept file is the
  // evidence, and a page that retries should not fill the folder.
  try {
    const existing = fs.readdirSync(dir).find((name) => name.startsWith(prefix));
    if (existing) return existing;
  } catch {
    /* the copy below can still work */
  }
  const kept = `${path.basename(file)}.corrupt-${stamp()}`;
  try {
    fs.copyFileSync(file, path.join(dir, kept));
    return kept;
  } catch {
    return '';
  }
}

export function createMapStore({ dir, knownAsset, layerForAsset, officeExists, log = () => {} }) {
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true });
  // The whole point: one office's map, never a map of maps.
  let cache = null;

  const assertOffice = (officeId) => {
    if (!officeExists(officeId)) throw Object.assign(new Error('Office not found.'), { status: 404 });
  };

  const pathFor = (officeId) => {
    if (!OFFICE_ID_RE.test(String(officeId || ''))) {
      throw Object.assign(new Error('Office not found.'), { status: 404 });
    }
    return path.join(root, `${officeId}.json`);
  };

  const read = (officeId) => {
    assertOffice(officeId);
    if (cache && cache.officeId === officeId) return { ok: true, map: cache.map, exists: true };

    // A different office is opened: drop the last map before the disk read.
    cache = null;
    const file = pathFor(officeId);
    if (!fs.existsSync(file)) return { ok: true, map: emptyMap(officeId), exists: false };

    const raw = fs.readFileSync(file, 'utf8');
    let parsed;
    let map;
    try {
      parsed = JSON.parse(raw);
      map = normalizeMap(parsed, officeId, knownAsset, { dedupe: true, layerForAsset });
    } catch (error) {
      const kept = keepCorrupt(file);
      throw Object.assign(
        new Error(`The map file for this office is unreadable${kept ? ` and was kept as ${kept}` : ''}. The file was not changed.`),
        { status: 500, cause: error },
      );
    }
    // A read must not look like an edit: keep the stored save time when it has one.
    if (typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()) map.updatedAt = parsed.updatedAt;
    cache = { officeId, map };
    return { ok: true, map, exists: true };
  };

  const save = (officeId, body) => {
    assertOffice(officeId);
    const map = normalizeMap(body, officeId, knownAsset, { layerForAsset });
    const file = pathFor(officeId);
    const tmp = `${file}.tmp`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`);
      if (fs.existsSync(file)) {
        try {
          fs.copyFileSync(file, `${file}.prev`);
        } catch (error) {
          log(`kept no previous map for ${officeId}: ${error.message}`);
        }
      }
      fs.renameSync(tmp, file);
    } catch (error) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* no tmp to clean */
      }
      throw error;
    }
    cache = { officeId, map };
    return { map, savedAt: map.updatedAt };
  };

  /** A file delete only; the route checks that the office exists first. */
  const remove = (officeId) => {
    const file = pathFor(officeId);
    try {
      fs.unlinkSync(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (cache && cache.officeId === officeId) cache = null;
    return { ok: true };
  };

  /** Remove maps whose office is gone. It never walks outside the maps folder. */
  const prune = () => {
    const removed = [];
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      return { removed };
    }
    for (const name of names) {
      if (!name.endsWith('.json') || name.includes('.corrupt-')) continue;
      const officeId = name.slice(0, -'.json'.length);
      if (!officeId || officeExists(officeId)) continue;
      try {
        fs.unlinkSync(path.join(root, name));
        removed.push(officeId);
      } catch (error) {
        log(`could not prune map ${name}: ${error.message}`);
      }
    }
    if (cache && removed.includes(cache.officeId)) cache = null;
    return { removed };
  };

  const cacheInfo = () => ({ officeId: cache ? cache.officeId : '', count: cache ? 1 : 0 });

  return { root, pathFor, read, save, remove, prune, cacheInfo };
}
