#!/usr/bin/env node
/**
 * Rebuild `packs/manifest.json` from the packs committed beside this file.
 *
 * The manifest is generated, not hand-edited: it is the one list of pieces the
 * map builder may place, and the server will serve only a path it names. Run
 * `node autohydra-vm/platform/office/build-manifest.mjs` after adding or
 * updating a pack, or with `--check` to prove the committed manifest is current.
 *
 * The 17 model packs and six sprite packs are CC0 1.0 from Kenney. The current
 * builder exposes the six `topDown` sprite packs; old model records remain for
 * compatibility. `layer` is a starting guess, never a placement permission.
 *
 * `category` is a finer, palette-facing sort: floors, walls, beds, nature,
 * characters and so on. The packs the isometric builder shows are sorted by hand
 * in `piece-categories.json`; the others are derived from the pack and the piece
 * name, in a fixed rule order. Either way regenerating is deterministic. The ordered
 * `categories` list carries the label, the palette group and the count. The five
 * `layers` stay as they are: a category is a finding aid, not a depth rule.
 *
 * There is no catch-all category on purpose: a name no rule knows fails the
 * build with its piece id, so the list can never quietly fill with "Other".
 *
 * Legacy model previews carry an `anchor` at the visible bottom-centre. Sprite
 * pieces use their source image centre because they are drawn top-down in a
 * square grid.
 *
 * Every piece has a 256×256 `Previews-hd/` render of the same model. It becomes
 * `src`; a missing one fails the build so the palette can never quietly fall back
 * to a blurry 64px preview. Building Kit's five floors add `cellFrame` and draw
 * in the 64-unit cell instead of using an affine; its plain wall keeps a
 * `cellFit`, and every other piece keeps its original preview frame, anchor and
 * size.
 *
 * Only legacy model pieces name a Kenney GLB (`model`) and pack texture. Sprite
 * entries carry `topDown`/`sprite` markers and keep their original PNG bytes.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKS_DIR = join(HERE, 'packs');
const OUT = join(PACKS_DIR, 'manifest.json');
const CHECK = process.argv.includes('--check');

/** Display name and the Kenney page each pack came from. Order is the palette order. */
const PACKS = [
  ['factory-kit', 'Factory Kit'],
  ['modular-space-kit', 'Modular Space Kit'],
  ['mini-shop', 'Mini Shop'],
  ['fantasy-town-kit', 'Fantasy Town Kit'],
  ['graveyard-kit', 'Graveyard Kit'],
  ['holiday-kit', 'Holiday Kit'],
  ['prototype-kit', 'Prototype Kit'],
  ['mini-arcade', 'Mini Arcade'],
  ['train-kit', 'Train Kit'],
  ['building-kit', 'Building Kit'],
  ['brick-kit', 'Brick Kit'],
  ['survival-kit', 'Survival Kit'],
  ['castle-kit', 'Castle Kit'],
  ['space-station-kit', 'Space Station Kit'],
  ['mini-characters', 'Mini Characters'],
  ['mini-skate', 'Mini Skate'],
  ['city-kit-roads', 'City Kit Roads'],
];

/**
 * Character-only CC0 packs. Every piece is one self-contained GLB (texture and
 * clips embedded, already scaled to stand with Mini Characters in one cell), so
 * these packs have no shared colormap.
 */
const CHARACTER_PACKS = [
  ['blocky-characters', 'Blocky Characters', 'https://kenney.nl/assets/blocky-characters'],
  ['kaykit-adventurers', 'KayKit Adventurers', 'https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0'],
  ['animated-protagonists', 'Animated Characters: Protagonists', 'https://kenney.nl/assets/animated-characters-protagonists'],
];

/**
 * What each pack calls the clips the Office asks for. A role a pack leaves out
 * falls back to its `idle` in the renderer.
 */
const CHARACTER_CLIPS = {
  'mini-characters': { idle: 'idle', walk: 'walk', sit: 'sit', interact: 'interact-right' },
  'blocky-characters': { idle: 'idle', walk: 'walk', sit: 'sit', interact: 'interact-right' },
  'kaykit-adventurers': { idle: 'Idle', walk: 'Walking_A', sit: 'Sit_Chair_Idle', interact: 'Interact' },
  'animated-protagonists': { idle: 'Idle', walk: 'Walk' },
};

/** The six newly supplied 2D packs; their PNG tiles are the builder assets. */
const SPRITE_PACKS = [
  ['tiny-factory', 'Tiny Factory', 'https://kenney.nl/assets/tiny-factory'],
  ['tiny-city', 'Tiny City', 'https://kenney.nl/assets/tiny-city'],
  ['tiny-dungeon', 'Tiny Dungeon', 'https://kenney.nl/assets/tiny-dungeon'],
  ['tiny-farm', 'Tiny Farm', 'https://kenney.nl/assets/tiny-farm'],
  ['tiny-town', 'Tiny Town', 'https://kenney.nl/assets/tiny-town'],
  ['desert-shooter', 'Desert Shooter', 'https://kenney.nl/assets/desert-shooter-pack'],
];

export const LAYER_NAMES = ['ground', 'walls', 'props', 'character', 'overhead'];

/**
 * Building Kit's 64×64 previews come from a camera that is roughly 20° away
 * from the 30°/30° camera almost every other pack uses. Its five floor pieces
 * have a 256×256 re-render in `Previews-hd/`, made from the same GLB with the
 * shared 30/30 orthographic camera and the cell frame around the model. Those
 * draw at native cell coordinates (`cellFrame`) and need no affine. Every other
 * floor has the same high-resolution source fitted to its original preview
 * frame, so its anchor and footprint do not change. The plain wall's HD render
 * also sits in its original preview frame, so its affine lands the base on the
 * cell's back-left edge with its sides vertical. Canvas
 * `transform(a, b, c, d, e, f)` order: x' = ax + cy + e, y' = bx + dy + f.
 */
const BUILDING_KIT_CELL_BLEED = {
  floor: 1.06,
  'floor-half': 1.03,
  'floor-quarter': 1.03,
  'floor-corner-diagonal': 1.04,
  'floor-corner-round': 1.04,
};

const BUILDING_KIT_HD_FLOORS = new Set([
  'floor',
  'floor-half',
  'floor-quarter',
  'floor-corner-diagonal',
  'floor-corner-round',
]);
const BUILDING_KIT_CELL_FITS = {
  wall: [0.88919257, -0.37739317, -0.03066181, 1.04749632, -15.33090631, -9.96465617],
};

/** Fitted pieces that scale around their base instead of the cell centre. */
const BUILDING_KIT_CELL_PIVOTS = {
  wall: [11.7128125, 26.1435925],
};

/**
 * The wall's `flip` is a second orientation, not a mirror of the sprite: put the
 * base on the back-right edge, with the same height, and scale around that
 * edge's midpoint. A source-space mirror would tilt the base across the cell.
 */
const BUILDING_KIT_FLIP_FITS = {
  wall: {
    fit: [1.54012681, 0.83726651, -0.05310782, 1.0056115, -3.12828559, -51.19425022],
    pivot: [43.71281433, 21.85640717],
  },
};

/**
 * The palette categories, in palette order. `group` is the small heading the
 * category dropdown uses; `id` is stable and stored only in the generated
 * manifest, never in a map (a map stores a piece id, not a category).
 */
export const CATEGORIES = [
  { id: 'floors', label: 'Floors', group: 'structure' },
  { id: 'roads', label: 'Roads', group: 'structure' },
  { id: 'walls', label: 'Walls', group: 'structure' },
  { id: 'doors-windows', label: 'Doors & windows', group: 'structure' },
  { id: 'doors', label: 'Doors & gates', group: 'structure' },
  { id: 'windows', label: 'Windows', group: 'structure' },
  { id: 'roofs', label: 'Roofs', group: 'structure' },
  { id: 'stairs', label: 'Stairs', group: 'structure' },
  { id: 'fences', label: 'Fences & rails', group: 'structure' },
  { id: 'columns', label: 'Columns', group: 'structure' },
  { id: 'frames', label: 'Frames & platforms', group: 'structure' },
  { id: 'pipes', label: 'Pipes', group: 'structure' },
  { id: 'blocks', label: 'Bricks & plates', group: 'structure' },
  { id: 'bridges', label: 'Bridges & walkways', group: 'structure' },
  { id: 'rooms', label: 'Rooms & corridors', group: 'structure' },
  { id: 'furniture', label: 'Furniture', group: 'interior' },
  { id: 'beds', label: 'Beds', group: 'interior' },
  { id: 'tables', label: 'Tables', group: 'interior' },
  { id: 'seating', label: 'Seating', group: 'interior' },
  { id: 'storage', label: 'Storage', group: 'interior' },
  { id: 'displays', label: 'Shelves & displays', group: 'interior' },
  { id: 'decor', label: 'Decor', group: 'interior' },
  { id: 'food', label: 'Food', group: 'interior' },
  { id: 'lighting', label: 'Lighting', group: 'interior' },
  { id: 'signage', label: 'Signs', group: 'interior' },
  { id: 'technology', label: 'Tech', group: 'interior' },
  { id: 'machinery', label: 'Machinery', group: 'interior' },
  { id: 'nature', label: 'Nature', group: 'nature' },
  { id: 'rocks', label: 'Rocks', group: 'nature' },
  { id: 'materials', label: 'Materials', group: 'nature' },
  { id: 'camping', label: 'Camping', group: 'nature' },
  { id: 'people', label: 'Characters', group: 'people' },
  { id: 'accessories', label: 'Accessories & aids', group: 'people' },
  { id: 'creatures', label: 'Creatures', group: 'people' },
  { id: 'weapons', label: 'Weapons', group: 'people' },
  { id: 'tools', label: 'Tools', group: 'people' },
  { id: 'vehicles', label: 'Vehicles', group: 'transit' },
  { id: 'trains', label: 'Trains', group: 'transit' },
  { id: 'toys', label: 'Arcade', group: 'play' },
  { id: 'sports', label: 'Skate park', group: 'play' },
  { id: 'holiday', label: 'Holiday', group: 'theme' },
  { id: 'castle', label: 'Castle', group: 'theme' },
  { id: 'space', label: 'Space', group: 'theme', optional: true },
  { id: 'construction', label: 'Construction', group: 'theme' },
  { id: 'world-tiles', label: 'World tiles', group: 'world' },
  { id: 'interface-tiles', label: 'Interface tiles', group: 'interface' },
  // Pieces the owner still has to place. Listed only while it has any.
  { id: 'uncategorized', label: 'Uncategorized', group: 'review', optional: true },
];

/**
 * Hand-sorted categories for the packs the isometric builder shows, by pack and
 * then category. A pack listed here must name every one of its pieces once; the
 * name rules in categoryFor() only sort the other packs.
 */
const CURATED = new Map();
for (const [pack, groups] of Object.entries(JSON.parse(await readFile(join(HERE, 'piece-categories.json'), 'utf8')))) {
  const names = new Map();
  for (const [category, list] of Object.entries(groups)) {
    for (const name of list) {
      if (names.has(name)) throw new Error(`piece-categories.json lists ${pack}/${name} twice`);
      names.set(name, category);
    }
  }
  CURATED.set(pack, names);
}

const CATEGORY_IDS = new Set(CATEGORIES.map((category) => category.id));

const RULES = [
  [/^(ground|floor|tile|road|path|grass|dirt|sand|snow|water|rug|carpet|pavement|sidewalk|stairs|arrow|indicator)/, 0],
  [/^(character|aid[-_]|wheelchair|weapon|shield|employee|gamer|customer)/, 3],
  [/^(cloud|smoke|fog|fire|flame|spark|flag|banner|pennant|wires?|hanging)/, 4],
  [/^(wall|door|gate|roof|tower|building|house|window|fence|bridge|pillar|column|arch|conveyor|pipe|structure|catwalk|machine|hopper|silo|platform|track|rail|pole|light|barrier|cone|dumpster|construction|crane|scanner|screen|lever|button|piston|brick|robot-arm)/, 1],
];

/** The palette a piece starts in. A name that matches nothing is a prop. */
export function layerFor(name) {
  const key = String(name || '').toLowerCase();
  for (const [pattern, layer] of RULES) if (pattern.test(key)) return layer;
  return 2;
}

/** A piece's structural role controls which map layers can contain it. */
function layerForPiece(name, category) {
  if (category === 'floors' || category === 'roads') return 0;
  if (category === 'people' || category === 'creatures') return 3;
  if (['walls', 'doors-windows', 'doors', 'windows', 'frames', 'roofs', 'stairs', 'fences', 'columns', 'blocks', 'bridges', 'rooms'].includes(category)) return 1;
  // Flags, hanging pieces and effects keep the overhead role from name rules.
  return layerFor(name) === 4 ? 4 : 2;
}

/**
 * The palette category for one piece. Pack rules come first (a brick kit is
 * bricks, a train kit is trains, holiday decorations are holiday), then the
 * piece's own words, most specific first. There is no catch-all: a name no rule
 * knows fails the build. Nothing here touches `layer`: a category is a finding
 * aid, not depth.
 */
export function categoryFor(pack, name) {
  const key = String(name || '').toLowerCase();

  if (CURATED.has(pack)) {
    const curated = CURATED.get(pack).get(name);
    if (!curated) throw new Error(`no category for ${pack}/${name} in piece-categories.json`);
    return curated;
  }

  // Whole-pack sorts and packs whose words mean something else elsewhere.
  if (CHARACTER_PACKS.some(([id]) => id === pack)) return 'people';
  if (pack === 'brick-kit') return 'blocks';
  if (pack === 'train-kit') return 'trains';

  if (pack === 'mini-skate') {
    if (/^floor/.test(key)) return 'floors';
    if (/^fence/.test(key)) return 'fences';
    if (/^bench/.test(key)) return 'furniture';
    if (/^character/.test(key)) return 'people';
    if (/^(vehicle|scooter|skateboard)/.test(key)) return 'vehicles';
    return 'sports';
  }
  if (pack === 'holiday-kit') {
    if (/^train|^trainset/.test(key)) return 'trains';
    if (/^cabin/.test(key)) {
      if (/window|door/.test(key)) return 'doors-windows';
      if (/fence/.test(key)) return 'fences';
      if (/roof|overhang/.test(key)) return 'roofs';
      return 'walls';
    }
    if (/^floor/.test(key) || /^snow-flat/.test(key)) return 'floors';
    if (/^bench/.test(key)) return 'furniture';
    if (/^lantern/.test(key)) return 'lighting';
    if (/^tree/.test(key)) return /decorated|snow/.test(key) ? 'holiday' : 'nature';
    if (/^snow/.test(key) || /^(present|candy-cane|gingerbread|hanukkah|kwanzaa|dreidel|menorah|kinara|kikombe|festivus|nutcracker|reindeer|sled|snowman|snowflake|sock|wreath|lights-)/.test(key)) return 'holiday';
    if (/^rocks/.test(key)) return 'rocks';
  }
  if (pack === 'castle-kit') {
    if (/tower|siege/.test(key)) return 'castle';
    if (/^rocks/.test(key)) return 'rocks';
    if (/^tree/.test(key)) return 'nature';
    if (/^flag/.test(key)) return 'decor';
  }
  if (pack === 'graveyard-kit') {
    if (/^character-(ghost|skeleton|vampire|zombie)/.test(key)) return 'creatures';
    if (/^pumpkin/.test(key)) return 'holiday';
    if (/^(column|pillar|cross-column|border-pillar|border-column)/.test(key)) return 'columns';
    if (/^(iron-fence|fence)/.test(key)) return 'fences';
    if (/^fire/.test(key)) return 'lighting';
    if (/^(crypt|grave|coffin|altar|urn|cross|debris|hay|detail-)/.test(key)) return 'decor';
    if (/^(rocks|trunk|pine)/.test(key)) return /^rocks/.test(key) ? 'rocks' : 'nature';
    // iron-fence and stone-wall use their generic words.
  }
  if (pack === 'factory-kit') {
    if (/^oopi$/.test(key)) return 'people';
    if (/^(top|floor)/.test(key)) return 'floors';
    if (/^catwalk/.test(key)) return 'bridges';
    if (/^box/.test(key)) return 'storage';
    if (/^(conveyor|machine|pipe|cog|hopper|crane|piston|robot-arm|scanner|valve)/.test(key)) return 'machinery';
    if (/^(screen|button|lever)/.test(key)) return 'technology';
    if (/^(indicator|arrow|warning)/.test(key)) return 'signage';
    if (/^structure/.test(key)) {
      if (/window|doorway/.test(key)) return 'doors-windows';
      return 'walls';
    }
  }
  if (pack === 'modular-space-kit') {
    if (/^template-floor/.test(key)) return 'floors';
    if (/^template-(wall|corner)/.test(key)) return 'walls';
    if (/^template-detail/.test(key)) return 'technology';
    if (/^template/.test(key)) return 'space';
    if (/^corridor|^room/.test(key)) return 'rooms';
    if (/^cables/.test(key)) return 'machinery';
  }
  if (pack === 'city-kit-roads') {
    if (/^construction/.test(key)) return 'construction';
    if (/^dumpster/.test(key)) return 'storage';
    if (/^(electricity|light|traffic-light)/.test(key)) return 'lighting';
    if (/^(sign|road-sign)/.test(key)) return 'signage';
    if (/^tile/.test(key)) return 'floors';
    if (/^bridge|^road-bridge/.test(key)) return 'bridges';
  }
  if (pack === 'fantasy-town-kit') {
    if (/^fountain|^banner|^flag/.test(key)) return 'decor';
    if (/^hedge.*gate/.test(key)) return 'fences';
    if (/^hedge|^tree/.test(key)) return 'nature';
    if (/^rock/.test(key)) return 'rocks';
    if (/^(planks|poles)/.test(key)) return 'construction';
    if (/^cart/.test(key)) return 'vehicles';
    if (/^stall/.test(key)) return 'furniture';
    if (/^lantern/.test(key)) return 'lighting';
  }
  if (pack === 'prototype-kit') {
    if (/^animal/.test(key)) return 'creatures';
    if (/^(number|indicator|arrow|target)/.test(key)) return 'signage';
    if (/^(figurine|coin|flag)/.test(key)) return 'decor';
    if (/^shape/.test(key)) return 'blocks';
    if (/^hat/.test(key)) return 'decor';
    if (/^crate/.test(key)) return 'storage';
  }
  if (pack === 'building-kit') {
    if (/^barricade|^gutter/.test(key)) return 'construction';
  }

  // A word is matched between separators, so `structure-metal-doorway` and
  // `cabin-window` still find their door or window. Order is the decision: the
  // first word wins, and `wall-window` is a window, not a wall.
  const word = (list) => new RegExp(`(^|[-_])(${list})(s?)([-_]|$)`);
  const rules = [
    [/^(character-(ghost|skeleton|vampire|zombie)|animal-)/, 'creatures'],
    [word('door|doorway|gate|window|shutter'), 'doors-windows'],
    [word('roof|chimney|overhang|gable|dormer'), 'roofs'],
    [word('floor|ground|tile'), 'floors', /patch-grass|snow-flat/],
    [word('road|sidewalk|pavement|crossing|crossroad|roundabout|driveway|curb|path'), 'roads'],
    [word('wall|border|plating|panel'), 'walls'],
    [word('stairs|stair|steps|ladder|ramp'), 'stairs'],
    [word('catwalk|bridge|platform|walkway'), 'bridges'],
    [word('corridor|room|balcony|tunnel'), 'rooms'],
    [word('fence|rail|railing'), 'fences'],
    [word('column|pillar'), 'columns'],
    [word('brick|bevel|shape'), 'blocks'],
    [word('table|chair|bench|bed|bedroll|stall|shelf|workbench|clothing-rack|clothing-table|mannequin|display|freezer|desk'), 'furniture'],
    [word('box|crate|barrel|chest|container|basket|luggage|skip|dumpster|bucket'), 'storage'],
    [word('cash-register|computer|screen|button|lever|switch|bottle-return'), 'technology'],
    [word('conveyor|machine|pipe|cog|crane|piston|robot-arm|scanner|valve|hopper|wires|cables|screws'), 'machinery'],
    [word('cart|truck|scooter|skateboard|vehicle|hand-truck|carriage|wheel'), 'vehicles'],
    [word('train|railroad|track|locomotive|wagon|spline|tram|subway|tender|flatbed'), 'trains'],
    [word('arcade|pinball|claw-machine|air-hockey|basketball-game|dance-machine|gambling|prize|gacha'), 'toys'],
    [word('tree|pine|grass|flowers|plant|log|trunk|hedge|watermill|windmill'), 'nature'],
    [word('rock|stone'), 'rocks'],
    [word('character|oopi|aid|wheelchair'), 'people'],
    [word('weapon|shield|blade|sword|bow|spear'), 'weapons'],
    [word('tool|shovel|axe|hammer|hoe|pickaxe'), 'tools'],
    [word('fountain|statue|figurine|urn|altar|grave|crypt|coffin|cross|decor|banner|flag|pennant|debris|coin|hat|detail-bowl|detail-chalice|detail-plate'), 'decor'],
    [word('sign|signpost|indicator|number|target|warning|arrow'), 'signage'],
    [word('light|candle|lantern|lightpost|electricity|traffic-light|lamp|fire'), 'lighting'],
    [word('food|bread|fruit|cans|gingerbread|candy|pumpkin|fish|bottle'), 'food'],
    [word('planks|poles|construction|resource|cone|gutter'), 'construction'],
  ];
  for (const [pattern, category, extra] of rules) {
    if (extra && extra.test(key)) return category;
    if (pattern.test(key)) return category;
  }
  throw new Error(`no category for ${pack}/${name}`);
}

/** `road-crossing` → `Road crossing`. */
function labelFor(name) {
  const text = String(name).replace(/[-_]+/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : String(name);
}

/**
 * Decode an 8-bit PNG enough to find its visible pixels. Handles the two shapes
 * Kenney ships: indexed colour with tRNS (most previews) and RGBA (three room
 * renders). A transparent pixel is alpha <= 8, which ignores the soft edge.
 */
function pngVisibleBox(buffer, file) {
  if (buffer.subarray(1, 4).toString() !== 'PNG') throw new Error(`${file}: not a PNG`);
  let off = 8;
  let ihdr = null;
  let palette = null;
  let transparency = null;
  const idat = [];
  while (off + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(off);
    const type = buffer.toString('latin1', off + 4, off + 8);
    const data = buffer.subarray(off + 8, off + 8 + length);
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        color: data[9],
        interlace: data[12],
      };
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') transparency = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + length;
  }
  if (!ihdr) throw new Error(`${file}: no IHDR`);
  if (ihdr.depth !== 8 || ihdr.interlace !== 0) {
    throw new Error(`${file}: expected 8-bit non-interlaced, got depth ${ihdr.depth}, interlace ${ihdr.interlace}`);
  }
  if (ihdr.color !== 3 && ihdr.color !== 6) throw new Error(`${file}: expected indexed or RGBA, got colour type ${ihdr.color}`);
  if (ihdr.color === 3 && !palette) throw new Error(`${file}: indexed PNG without a palette`);
  const channels = ihdr.color === 6 ? 4 : 1;
  const stride = ihdr.width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * ihdr.height) throw new Error(`${file}: short image data`);
  // Unfilter every scanline. Filters 0-4 are the only ones a PNG defines.
  const pixels = Buffer.alloc(stride * ihdr.height);
  let pos = 0;
  for (let y = 0; y < ihdr.height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const row = raw.subarray(pos, pos + stride);
    pos += stride;
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      let value = row[x];
      if (filter === 1) value = (value + a) & 255;
      else if (filter === 2) value = (value + b) & 255;
      else if (filter === 3) value = (value + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value = (value + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      } else if (filter !== 0) throw new Error(`${file}: bad filter ${filter}`);
      out[x] = value;
    }
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < ihdr.height; y += 1) {
    for (let x = 0; x < ihdr.width; x += 1) {
      let alpha = 255;
      if (ihdr.color === 6) alpha = pixels[y * stride + x * 4 + 3];
      else {
        const index = pixels[y * stride + x];
        alpha = transparency && index < transparency.length ? transparency[index] : 255;
      }
      if (alpha <= 8) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) throw new Error(`${file}: every pixel is transparent`);
  return {
    w: ihdr.width,
    h: ihdr.height,
    anchor: {
      x: Math.round((minX + maxX + 1) / 2),
      y: maxY + 1,
    },
    box: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
  };
}

/** One map cell in each pack's model units. Most packs build a cell from 1. */
const PACK_CELL_UNITS = {
  'building-kit': 2,
  // Modular Space Kit uses 4 model units for one builder grid cell.
  'modular-space-kit': 4,
  // Brick Kit GLBs use 0.08 model units for a nominal 1× footprint.
  // Scaling by this width keeps the authored height instead of flattening it.
  'brick-kit': 0.08,
  'survival-kit': 0.5,
  'graveyard-kit': 0.8,
};

// Grid-cell offsets for Modular Space GLB pivots. Even 2×2 modules need a
// half-cell shift so their bounds land on four cell edges; stairs and wall
// details use Kenney's edge-mounted origins, so move those origins to the
// selected cell's far edge. Template-wall outer faces and the gate fronts use
// the same forward edge as `template-corner`. Values are [x, z] in map-cell units.
const MODULAR_SPACE_MODEL_OFFSETS = {
  gate: [0, 0.325],
  'gate-door': [0, 0.325],
  'gate-door-window': [0, 0.325],
  'gate-lasers': [0, 0.325],
  corridor: [1, 1],
  'corridor-corner': [1, 1],
  'corridor-end': [1, 1],
  'corridor-intersection': [1, 1],
  'corridor-junction': [1, 1],
  // The narrow 4×4 model-unit connector is x=[-6,-2], z=[-2,2]. At
  // cellUnits=4 its square is one map cell centered by shifting x by +1;
  // it needs no z shift to sit on the placement cell.
  'corridor-transition': [1, 0],
  'corridor-wide': [0.5, 0.5],
  'corridor-wide-corner': [0.5, 0.5],
  'corridor-wide-end': [0.5, 0.5],
  'corridor-wide-intersection': [0.5, 0.5],
  'corridor-wide-junction': [0.5, 0.5],
  stairs: [0, 1.025],
  'stairs-wide': [0, 1.025],
  'template-floor-big': [0.5, 0.5],
  'template-wall': [0, 0.5],
  'template-wall-corner': [0.5, 0.5],
  'template-wall-detail-a': [0, 0.5],
  'template-wall-half': [0, 0.5],
  'template-wall-stairs': [0, 0.5],
  'template-wall-top': [0, 0.5],
};

// Two Space Station GLBs have their origin on a corner instead of the middle.
const SPACE_STATION_MODEL_OFFSETS = {
  rocks: [0.55, -0.515],
  'table-display-planet': [0.25, -0.25],
};

// The standard corridor pieces are authored as 1×1 modules, but in this
// builder they share the medium module's 2×2 footprint with the wide variants.
const MODULAR_SPACE_CELL_UNITS = new Set([
  'corridor',
  'corridor-corner',
  'corridor-end',
  'corridor-intersection',
  'corridor-junction',
]);

const cellUnitsFor = (pack) => PACK_CELL_UNITS[pack] || 1;

async function buildManifest() {
  const packs = [];
  const pieces = [];
  const seen = new Set();
  const spriteLabels = {};
  const spriteLabelDir = join(PACKS_DIR, 'sprite-labels');
  for (const file of await readdir(spriteLabelDir).catch(() => [])) {
    if (!file.endsWith('.json')) continue;
    const source = await readFile(join(spriteLabelDir, file), 'utf8');
    Object.assign(spriteLabels, JSON.parse(source.replace(/^\uFEFF/, '')));
  }
  for (const [id, name] of PACKS) {
    const dir = join(PACKS_DIR, id);
    const license = await readFile(join(dir, 'License.txt'), 'utf8').catch(() => '');
    if (!/CC0|Creative Commons Zero/i.test(license)) throw new Error(`${id}: License.txt does not declare CC0`);
    const files = (await readdir(join(dir, 'Previews'))).filter((file) => file.toLowerCase().endsWith('.png')).sort();
    if (!files.length) throw new Error(`${id}: no previews`);
    const texture = `packs/${id}/Models/GLB format/Textures/colormap.png`;
    try {
      await readFile(join(dir, 'Models', 'GLB format', 'Textures', 'colormap.png'));
    } catch {
      throw new Error(`${id}: missing GLB texture at Models/GLB format/Textures/colormap.png`);
    }
    packs.push({
      id,
      name,
      version: await readVersion(dir, name),
      count: files.length,
      license: 'CC0 1.0',
      source: `https://kenney.nl/assets/${id}`,
      banner: `packs/${id}/Preview.png`,
      textures: [texture],
    });
    for (const file of files) {
      const base = file.slice(0, -4);
      const pieceId = `${id}/${base}`;
      if (seen.has(pieceId)) throw new Error(`duplicate piece id ${pieceId}`);
      seen.add(pieceId);
      const box = pngVisibleBox(await readFile(join(dir, 'Previews', file)), `${id}/${file}`);
      if (box.w !== 64 || box.h !== 64) throw new Error(`${id}/${file}: ${box.w}x${box.h}, expected 64x64`);
      const category = categoryFor(id, base);
      const hdFile = join(dir, 'Previews-hd', file);
      const hd = await readFile(hdFile).catch(() => null);
      if (!hd) throw new Error(`${pieceId}: missing 256px render at Previews-hd/${file}`);
      const hdBox = pngVisibleBox(hd, `${id}/Previews-hd/${file}`);
      if (hdBox.w !== 256 || hdBox.h !== 256) throw new Error(`${id}/Previews-hd/${file}: ${hdBox.w}x${hdBox.h}, expected 256x256`);
      const model = `packs/${id}/Models/GLB format/${base}.glb`;
      try {
        await readFile(join(dir, 'Models', 'GLB format', `${base}.glb`));
      } catch {
        throw new Error(`${pieceId}: missing GLB model at Models/GLB format/${base}.glb`);
      }
      const src = `packs/${id}/Previews-hd/${file}`;
      pieces.push({
        id: pieceId,
        pack: id,
        name: base,
        label: labelFor(base),
        layer: layerForPiece(base, category),
        category,
        src,
        model,
        ...(CHARACTER_CLIPS[id] && /^character-/.test(base) ? { clips: { ...CHARACTER_CLIPS[id] } } : {}),
        cellUnits: id === 'modular-space-kit' && MODULAR_SPACE_CELL_UNITS.has(base)
          ? 2
          : cellUnitsFor(id),
        ...(id === 'modular-space-kit' && MODULAR_SPACE_MODEL_OFFSETS[base]
          ? { modelOffset: [...MODULAR_SPACE_MODEL_OFFSETS[base]] }
          : {}),
        ...(id === 'space-station-kit' && SPACE_STATION_MODEL_OFFSETS[base]
          ? { modelOffset: [...SPACE_STATION_MODEL_OFFSETS[base]] }
          : {}),
        w: box.w,
        h: box.h,
        anchor: box.anchor,
        ...(hdFile && id === 'building-kit' && BUILDING_KIT_HD_FLOORS.has(base) ? { cellFrame: true } : {}),
        ...(id === 'building-kit' && BUILDING_KIT_CELL_BLEED[base]
          ? { cellBleed: BUILDING_KIT_CELL_BLEED[base] }
          : {}),
        ...(id === 'building-kit' && BUILDING_KIT_CELL_FITS[base]
          ? {
            cellFit: BUILDING_KIT_CELL_FITS[base],
            ...(BUILDING_KIT_CELL_PIVOTS[base] ? { cellPivot: BUILDING_KIT_CELL_PIVOTS[base] } : {}),
            ...(BUILDING_KIT_FLIP_FITS[base]
              ? {
                cellFitFlip: BUILDING_KIT_FLIP_FITS[base].fit,
                cellPivotFlip: BUILDING_KIT_FLIP_FITS[base].pivot,
              }
              : {}),
          }
          : {}),
      });
    }
  }
  for (const [id, name, source] of CHARACTER_PACKS) {
    const dir = join(PACKS_DIR, id);
    const license = await readFile(join(dir, 'License.txt'), 'utf8').catch(() => '');
    if (!/CC0|Creative Commons Zero/i.test(license)) throw new Error(`${id}: License.txt does not declare CC0`);
    const files = (await readdir(join(dir, 'Previews'))).filter((file) => file.toLowerCase().endsWith('.png')).sort();
    if (!files.length) throw new Error(`${id}: no previews`);
    packs.push({
      id,
      name,
      version: await readVersion(dir, name),
      count: files.length,
      license: 'CC0 1.0',
      source,
      banner: `packs/${id}/Preview.png`,
      textures: [],
    });
    for (const file of files) {
      const base = file.slice(0, -4);
      const pieceId = `${id}/${base}`;
      if (seen.has(pieceId)) throw new Error(`duplicate piece id ${pieceId}`);
      seen.add(pieceId);
      const box = pngVisibleBox(await readFile(join(dir, 'Previews', file)), `${id}/${file}`);
      if (box.w !== 64 || box.h !== 64) throw new Error(`${id}/${file}: ${box.w}x${box.h}, expected 64x64`);
      const hd = await readFile(join(dir, 'Previews-hd', file)).catch(() => null);
      if (!hd) throw new Error(`${pieceId}: missing 256px render at Previews-hd/${file}`);
      const hdBox = pngVisibleBox(hd, `${id}/Previews-hd/${file}`);
      if (hdBox.w !== 256 || hdBox.h !== 256) throw new Error(`${id}/Previews-hd/${file}: ${hdBox.w}x${hdBox.h}, expected 256x256`);
      try {
        await readFile(join(dir, 'Models', 'GLB format', `${base}.glb`));
      } catch {
        throw new Error(`${pieceId}: missing GLB model at Models/GLB format/${base}.glb`);
      }
      const category = categoryFor(id, base);
      pieces.push({
        id: pieceId,
        pack: id,
        name: base,
        label: labelFor(base),
        layer: layerForPiece(base, category),
        category,
        src: `packs/${id}/Previews-hd/${file}`,
        model: `packs/${id}/Models/GLB format/${base}.glb`,
        clips: { ...CHARACTER_CLIPS[id] },
        cellUnits: 1,
        w: box.w,
        h: box.h,
        anchor: box.anchor,
      });
    }
  }
  // Sprite assets are native top-down tiles. Keep them beside the existing
  // model catalogue so maps still have one exact asset whitelist.
  for (const [id, name, source] of SPRITE_PACKS) {
    const dir = join(PACKS_DIR, id);
    const license = await readFile(join(dir, 'License.txt'), 'utf8').catch(() => '');
    if (!/CC0|Creative Commons Zero/i.test(license)) throw new Error(`${id}: License.txt does not declare CC0`);
    const files = await spriteFiles(join(dir, 'Sprites'));
    if (!files.length) throw new Error(`${id}: no sprite tiles`);
    packs.push({
      id,
      name,
      version: await readVersion(dir, name),
      count: files.length,
      license: 'CC0 1.0',
      source,
      banner: `packs/${id}/Preview.png`,
      topDown: true,
    });
    const labelUse = new Map();
    for (const file of files) {
      const relativeFile = relative(dir, file).split('\\').join('/');
      const collection = relativeFile.split('/')[1] || '';
      const base = relativeFile.slice('Sprites/'.length, -4).replaceAll('/', '-').replaceAll('\\', '-');
      const nameKey = base.replace(/[_\\]+/g, '-').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
      const pieceId = `${id}/${nameKey}`;
      if (seen.has(pieceId)) throw new Error(`duplicate piece id ${pieceId}`);
      seen.add(pieceId);
      const sourceLabel = spriteLabels[pieceId] || spriteLabels[id]?.[nameKey] || spriteLabels[id]?.[Number(nameKey.match(/tile-(\d+)$/)?.[1])];
      if (typeof sourceLabel !== 'string' || !sourceLabel.trim()) throw new Error(`${pieceId}: missing descriptive sprite label`);
      const labelCount = (labelUse.get(sourceLabel) || 0) + 1;
      labelUse.set(sourceLabel, labelCount);
      const displayLabel = labelCount === 1 ? sourceLabel : `${sourceLabel} — Variant ${labelCount}`;
      const box = pngSize(await readFile(file), `${id}/${relativeFile}`);
      if (box.w > 32 || box.h > 32) throw new Error(`${pieceId}: ${box.w}x${box.h}, expected a 16px or 24px sprite`);
      pieces.push({
        id: pieceId,
        pack: id,
        name: nameKey,
        label: displayLabel,
        layer: id === 'desert-shooter' && /^(players|enemies)$/i.test(collection) ? 3 : 2,
        category: id === 'desert-shooter' && /^interface$/i.test(collection) ? 'interface-tiles' : 'world-tiles',
        src: `packs/${id}/${relativeFile}`,
        w: box.w,
        h: box.h,
        anchor: { x: Math.floor(box.w / 2), y: Math.floor(box.h / 2) },
        topDown: true,
        sprite: true,
      });
    }
  }
  const spriteIds = new Set(pieces.filter((piece) => piece.sprite).map((piece) => piece.id));
  const extraSpriteLabels = Object.keys(spriteLabels).filter((pieceId) => !spriteIds.has(pieceId));
  if (extraSpriteLabels.length) throw new Error(`sprite labels have unknown ids: ${extraSpriteLabels.slice(0, 5).join(', ')}`);
  const counts = LAYER_NAMES.map((layer, index) => [layer, pieces.filter((piece) => piece.layer === index).length]);
  for (const [pack, names] of CURATED) {
    const gone = [...names.keys()].filter((name) => !seen.has(`${pack}/${name}`));
    if (gone.length) throw new Error(`piece-categories.json names unknown pieces in ${pack}: ${gone.join(', ')}`);
  }
  const categories = CATEGORIES.map(({ optional, ...category }) => ({
    ...category,
    count: pieces.filter((piece) => piece.category === category.id).length,
  })).filter((category) => category.count > 0 || !CATEGORIES.find((row) => row.id === category.id).optional);
  const loose = pieces.filter((piece) => !CATEGORY_IDS.has(piece.category));
  if (loose.length) throw new Error(`unlisted category on ${loose.length} piece(s): ${loose.slice(0, 3).map((piece) => piece.id).join(', ')}`);
  const empty = categories.filter((category) => category.count === 0);
  if (empty.length) throw new Error(`empty category: ${empty.map((category) => category.id).join(', ')}`);
  return {
    version: 2,
    license: 'CC0 1.0',
    cell: { width: 64, height: 64 },
    topDownCell: { width: 16, height: 16 },
    layers: LAYER_NAMES,
    counts: Object.fromEntries(counts),
    categories,
    packs,
    pieces,
  };
}

async function spriteFiles(root) {
  const found = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) found.push(full);
    }
  };
  await walk(root);
  return found.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

function pngSize(buffer, file) {
  if (buffer.subarray(1, 4).toString() !== 'PNG' || buffer.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error(`${file}: not a PNG with an IHDR`);
  }
  return { w: buffer.readUInt32BE(16), h: buffer.readUInt32BE(20) };
}

async function readVersion(packDir, fallback) {
  try {
    const text = await readFile(join(packDir, 'License.txt'), 'utf8');
    const line = text.split(/\r?\n/).map((row) => row.trim()).find(Boolean) || '';
    // "Castle Kit (2.0)" keeps "2.0"; a line with no parenthetical is the version.
    const found = line.match(/\(([^)]+)\)\s*$/);
    return found ? found[1].trim() : (line || fallback);
  } catch {
    return fallback;
  }
}

const manifest = await buildManifest();
const text = `${JSON.stringify(manifest, null, 2)}\n`;
const summary = `${manifest.packs.length} packs, ${manifest.pieces.length} pieces`;

if (CHECK) {
  const current = await readFile(OUT, 'utf8').catch(() => '');
  if (current !== text) {
    console.error(`${relative(process.cwd(), OUT)} is stale: run node autohydra-vm/platform/office/build-manifest.mjs`);
    process.exit(1);
  }
  console.log(`${relative(process.cwd(), OUT)} is current: ${summary}`);
  console.log(manifest.counts);
} else {
  await writeFile(OUT, text);
  console.log(`${relative(process.cwd(), OUT)}: ${summary}`);
  console.log(manifest.counts);
}
