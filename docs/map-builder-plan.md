# Office map builder

## Current source state — isometric Mini Shop (2026-12-16)

AutoHydra 0.44.17 remains installed; this source change is not built or installed. The builder again
uses the existing Three.js GLB renderer at the Kenney 30°/30° isometric camera. Its palette is
limited to Kenney Mini Shop (`mini-shop`, 30 models) and Mini Characters (`mini-characters`, 43
models), the likely intended “tiny store” and “tiny people” sets. Asset IDs and saved map items are
unchanged. The transparent 2D canvas still handles cell selection and clicks; a shared WebGL canvas
shows models in both Office → Build and Watch. The builder and Watch were inspected on isolated data,
including the canvas moving between the views and a Mini Characters worker in Watch.

All six sprite packs and all other GLB packs remain in the generated catalogue for compatibility,
but the builder palette exposes only Mini Shop and Mini Characters. Existing top-down sprite map
items are not converted or deleted. Watch supports up to 64 placed agents, matching the office-local
life store; a mega-office can use multiple workspaces under one office.

The old sprite autotile authoring controls remain an experimental feature for now. The intended
shipping direction is built-in floor/wall autotiles authored from fixed sprite positions; the user
will be able to choose a built-in set and turn painting on or off. The current source has a bounded,
opt-in office-local idea backlog, Watch controls to review proposals, and a local-model scheduler
that uses placed agents' redacted task summaries. Workstation poses play only during real running
tasks at a registered Mini Shop station. This source state has not been built or installed.

0.44.16 source adds a select tool with shift-click multi-selection, group movement, Ctrl+C/Ctrl+V
placement, and room templates saved in the local browser profile. Its autotile builder saves a
center source tile and up to eight directional neighbor sprites. Painting stamps that pattern around
each source into empty neighboring cells, leaving existing/source cells untouched. Patterns remain
in the browser profile. Watch has a first scene slice: summon existing office agents, assign a
Mini Characters model or their existing character look, place them on the isometric office map, and
show only real active-run status. Summons and positions are stored in a separate per-office `data/life/`
file. The platform suite passes 88/88. A temporary browser check verified pattern assignment,
source and neighbor placement, and one-step undo. The packaged builder was visually and interactively
checked after installation; its source-plus-neighbor stamp and one-step undo behaved as expected.
Watch 0.44.17 has explicit zoom out, zoom in and fit controls, plus mouse-wheel zoom from 50% to
300%. The installed Watch view was visually checked at 120%; the saved map and agent positions were
not changed. The current source raises the zoom limit to 2000%, anchors wheel zoom to the cursor,
and adds drag-to-pan. A temporary browser interaction check confirmed max zoom, anchor stability,
pan movement, click suppression after a drag and fit reset; it does not modify saved positions.

Earlier top-down experiments added optional four-way shape variants. An autotile set with this mode
enabled stores one source/alt tile per painted cell and selects its visible sprite from the N/E/S/W
neighbor mask. The fully connected interior uses the saved source or its per-cell alt; edge and
corner masks use assigned sprites, with a fallback that favors keeping connected sides seamless.
Shape-set ID is saved with each tagged map item, while the item's asset remains its chosen source/alt,
so masks recalculate after edits, undo, reload, and template copy/paste. Older sets without shape variants keep their
original 3×3 neighbor-stamping behavior. When shape mode first paints beside an existing connected
region made from that set's source or alts, those adjacent cells are tagged into the region too.

Sprite asset files remain available in the catalogue, but the current palette hides them. Saved map
items keep their original asset IDs and are not converted or deleted.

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
- The palette holds a selected GLB. `R` rotates that held model before placement; the brush
  supports click placement, freehand strokes, straight lines, filled boxes, and erasing; each
  drawing gesture is one undo step. Undo/redo and debounced map saves are preserved.
- Piece rotation and flip occur around the source image center. Selection and pointer mapping use
  the same square-cell basis as the grid.
- The backdrop and interaction layer are painted by 2D canvases; GLB models and the grid render with
  Three.js.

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
- The isometric Mini Shop scene and Watch worker were viewed against temporary isolated data. The
  installed store and maps were not used or changed.
