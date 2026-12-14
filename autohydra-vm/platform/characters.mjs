/**
 * The cosmetic character an agent wears in the Office HUD.
 *
 * A look, never a permission: character changes no scope, model, skill, task or
 * run. It is small enough to travel in an agent backup, and it is validated on
 * every write so the HUD can trust an id.
 *
 * The UI draws the figure in canvas from this catalog, so `platform/office/`
 * can stay empty. A rendered Kenney atlas is the later art pass; it replaces
 * the drawing, not the record. A missing character is valid: the default is
 * derived from the agent id, so it is stable across restarts and two agents do
 * not look alike by accident.
 */

/** Twelve base characters from Kenney Mini Characters (CC0), six female, six male. */
export const SPRITES = [
  { id: 'mc-f-a', label: 'Ada', group: 'female' },
  { id: 'mc-f-b', label: 'Bree', group: 'female' },
  { id: 'mc-f-c', label: 'Cora', group: 'female' },
  { id: 'mc-f-d', label: 'Dara', group: 'female' },
  { id: 'mc-f-e', label: 'Elia', group: 'female' },
  { id: 'mc-f-f', label: 'Faye', group: 'female' },
  { id: 'mc-m-a', label: 'Galen', group: 'male' },
  { id: 'mc-m-b', label: 'Hale', group: 'male' },
  { id: 'mc-m-c', label: 'Ivo', group: 'male' },
  { id: 'mc-m-d', label: 'Jory', group: 'male' },
  { id: 'mc-m-e', label: 'Kael', group: 'male' },
  { id: 'mc-m-f', label: 'Lio', group: 'male' },
];

/** Six named palettes. A palette tints the clothing layer, never the status ring. */
export const PALETTES = [
  { id: 'hydra', label: 'Hydra blue', hex: '#3b82f6' },
  { id: 'cyan', label: 'Cyan', hex: '#22d3ee' },
  { id: 'violet', label: 'Violet', hex: '#8b5cf6' },
  { id: 'ember', label: 'Ember', hex: '#f97316' },
  { id: 'moss', label: 'Moss', hex: '#4ade80' },
  { id: 'slate', label: 'Slate', hex: '#94a3b8' },
];

export const ACCESSORIES = [
  { id: 'none', label: 'None' },
  { id: 'glasses', label: 'Glasses' },
  { id: 'headset', label: 'Headset' },
  { id: 'cap', label: 'Cap' },
  { id: 'badge', label: 'Badge' },
];

export const CHARACTER_CATALOG = {
  sprites: SPRITES,
  palettes: PALETTES,
  accessories: ACCESSORIES,
};

const SPRITE_IDS = new Set(SPRITES.map((sprite) => sprite.id));
const PALETTE_IDS = new Set(PALETTES.map((palette) => palette.id));
const ACCESSORY_IDS = new Set(ACCESSORIES.map((accessory) => accessory.id));

/** FNV-1a over the seed: the same id always produces the same look. */
function hashSeed(seed) {
  let hash = 2166136261;
  for (const char of String(seed || '')) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** The character an agent gets when it has none: stable, varied, no art needed. */
export function defaultCharacter(seed = '') {
  const hash = hashSeed(seed || 'agent');
  const sprite = SPRITES[hash % SPRITES.length];
  const palette = PALETTES[(hash >>> 8) % PALETTES.length];
  // Half of the default looks stay bare; the rest get one accessory.
  const accessory = (hash >>> 16) % 2
    ? 'none'
    : ACCESSORIES[1 + ((hash >>> 17) % (ACCESSORIES.length - 1))].id;
  return { sprite: sprite.id, palette: palette.id, accessory, updatedAt: '' };
}

/**
 * The record the store keeps. An unknown value never throws here: a store from
 * another build still opens, and the seed decides what the agent looks like.
 */
export function normalizeCharacter(value, seed = '') {
  const fallback = defaultCharacter(seed);
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const pick = (key, allowed) => (allowed.has(String(raw[key] || '')) ? String(raw[key]) : fallback[key]);
  return {
    sprite: pick('sprite', SPRITE_IDS),
    palette: pick('palette', PALETTE_IDS),
    accessory: pick('accessory', ACCESSORY_IDS),
    updatedAt: String(raw.updatedAt || ''),
  };
}

/**
 * A client write. Every named field is checked, and an unknown id is a 400 —
 * the HUD can look a sprite up without a fallback. Omitting a field keeps the
 * existing value, so a one-field patch is safe.
 */
export function validCharacter(body, existing = null, seed = '') {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('`character` must be an object with a sprite, a palette and an accessory.'), { status: 400 });
  }
  const base = existing && typeof existing === 'object'
    ? normalizeCharacter(existing, seed)
    : defaultCharacter(seed);
  const raw = body;
  const choose = (key, allowed, message) => {
    const value = raw[key] === undefined ? base[key] : String(raw[key] || '');
    if (!allowed.has(value)) throw Object.assign(new Error(message), { status: 400 });
    return value;
  };
  return {
    sprite: choose('sprite', SPRITE_IDS, '`character.sprite` must be one of the 12 base characters.'),
    palette: choose('palette', PALETTE_IDS, `\`character.palette\` must be one of ${PALETTES.map((p) => p.id).join(', ')}.`),
    accessory: choose('accessory', ACCESSORY_IDS, `\`character.accessory\` must be one of ${ACCESSORIES.map((a) => a.id).join(', ')}.`),
  };
}
