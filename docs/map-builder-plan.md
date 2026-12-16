# Office map builder

## Current source state — top-down sprites (2026-12-16)

AutoHydra 0.44.16 is installed; its installed payload matches source. The builder
uses a square top-down grid with one native 16×16 sprite per cell. It loads no Three.js map module
and uses no isometric projection. A temporary browser scene showed the grid advancing exactly 16
world pixels per cell, visible Tiny Factory tiles and characters, and no page errors.

The generated manifest contains 23 CC0 Kenney packs and 2,810 asset records:

- 17 retained 3D kits (1,646 model records) for compatibility with existing map documents.
- Six active sprite packs (1,164 PNGs): Tiny Factory, Tiny City, Tiny Dungeon, Tiny Farm and Tiny
Town (132 tiles each), plus Desert Shooter (306 world tiles and 198 interface tiles).

The UI palette lists only the six sprite packs. Source sprites are drawn at native dimensions with
image smoothing off. Tiny tiles are 16×16; Desert Shooter includes 24×24 sprites. Each sprite has a
descriptive display name keyed by its original stable ID; Desert Shooter's interface tiles appear
in a separate Interface palette group from World tiles. The Desert Shooter audio files and sample
scenes are not placed assets.

0.44.16 source adds a select tool with shift-click multi-selection, group movement, Ctrl+C/Ctrl+V
placement, and room templates saved in the local browser profile. Its autotile builder saves a
center source tile and up to eight directional neighbor sprites. Painting stamps that pattern around
each source into empty neighboring cells, leaving existing/source cells untouched. Patterns remain
in the browser profile. Watch has a first scene slice: summon existing office agents, assign a
top-down character sprite or their existing character look, place them on the office map, and show
only real active-run status. Summons and positions are stored in a separate per-office `data/life/`
file. The platform suite passes 88/88. A temporary browser check verified pattern assignment,
source and neighbor placement, and one-step undo. The packaged builder was visually and interactively
checked after installation; its source-plus-neighbor stamp and one-step undo behaved as expected.

Old GLB item records remain unchanged in map files and in the generated catalogue. The sprite view
filters them out of draw and hit testing; it does not delete or convert them. The Three.js vendor
files and server routes also remain on disk, but the UI no longer loads them.
If a hidden model occupies the active layer and cell, the builder places the new sprite on the first
free layer at that cell; if every layer is occupied, it leaves the map unchanged.

## Map documents and routes

Maps are stored separately by office in `platform/data/maps/<officeId>.json`. The API is
`GET|PUT|DELETE /api/offices/:id/map`; `/api/state` does not include maps. The server and client
keep one map open at a time. Saves are atomic, a corrupt map is copied aside, and map files are
pruned only when their office no longer exists and store recovery is clean.

`GET /api/office/assets` returns the generated pack/piece catalogue, categories, layers, the legacy
64×64 cell metadata and `topDownCell: { width: 16, height: 16 }`. `GET /office/packs/<path>` serves
only PNG/GLB/texture paths named by the manifest. `office-assets.mjs` is the whitelist reader;
`build-manifest.mjs` creates the manifest. Do not hand-edit `packs/manifest.json`.

## Placement and editing

- Maps are 8–96 cells across (default 32) with five permanent layers: `ground`, `walls`, `props`,
  `character`, `overhead`. Up to eight extra named layers are supported.
- Floors remain restricted to `ground`; other pieces can use any layer. The layer is a draw-order
  convention, not physical 3D height.
- One cell holds one item per layer. Placing into an occupied cell/layer replaces that item.
- The palette holds a selected sprite. `R` rotates that held sprite before placement. The build
  tools support click placement, freehand strokes, straight lines, filled boxes, and erasing; each
  drawing gesture is one undo step. Undo/redo and debounced map saves are preserved.
- Piece rotation and flip occur around the source image center. Selection and pointer mapping use
  the same square-cell basis as the grid.
- The backdrop, grid, sprites, hover state, selection and hit test are all painted by the 2D canvas.

## Asset rules

- All six downloaded Kenney packs declare CC0 1.0. Their individual sprite PNGs are committed under
  `platform/office/packs/<pack>/Sprites/` with the pack license and banner.
- Keep source PNGs unchanged. Do not warp, recolor, or upscale them in the asset folders.
- New top-down packs need `topDown: true` on both the pack and each piece. Give their PNG paths to
  the manifest generator so the server can whitelist them.
- Preserve the old model files and map references until an explicit data migration is designed.

## Verification

- `node autohydra-vm/platform/office/build-manifest.mjs --check` — manifest freshness.
- Focused asset/API test: `node --test --test-name-pattern="platform: one office map per office, validated, served with its assets" autohydra-vm/platform/test.mjs`.
- The current top-down screen was viewed against a temporary `PLATFORM_DATA` store on port 8901.
  The installed store and maps were not used or changed.
