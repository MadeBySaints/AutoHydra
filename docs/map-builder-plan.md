# Map builder plan (0.42.0 → 0.44.10)

Status: **0.44.10 built, merged and installed 2026-12-14**. The held brush has a rotate button and `R` shortcut; its rotation carries through the ghost and placement. 0.44.9 added an eraser brush and six editable starter prefab stamps. This release narrows the placement palette to Modular Space Kit, scales its GLBs to 4 model units per cell, and replaces the overlapping starter stamp with a 3×3 corridor assembly. Other pack records remain available for existing maps. The focused office map/assets test passes 1/1; the generated manifest check passes (17 packs, 1,646 pieces). The installer payload matches source after Windows line-ending normalization. 0.44.7 lets floors use only ground and permits all other pieces on any layer. 0.44.5 adds drag-to-draw and automatic top snapping by measured GLB height, with a toggle to sit at grid height. 0.44.4's five core layers and height controls were visually verified. 0.42.0 shipped the map builder. 0.43.0 adds custom map sizes, configurable
named layers, 33 granular asset categories, a larger canvas, the measured isometric grid and
replace-on-placement. 0.44.0 places the Kenney GLB model itself in a Three.js view; the preview
PNGs are unchanged and remain the palette thumbnails and the 2D fallback. 0.44.1 clones a skinned
model with `SkeletonUtils.clone`, so the mini-characters render; `Object3D.clone` shared the
source bones and left them invisible. 0.44.4 adds permanent structural layers, role-based placement
and per-piece height offsets. 0.44.5 adds a draw brush and measured, default top snapping; 0.44.6 preserves the eight-custom-layer allowance alongside five permanent role layers. The 0.44.7 placement rule allows all assets on every layer except floors, which remain on ground. The item toggle removes snapping and returns the base to the grid.

**Current asset-fit pass:** new placements are temporarily restricted to the 40 Modular Space Kit
pieces. Its GLBs use 4 model units per builder cell; the generated manifest records `cellUnits: 4`
for this pack. The full asset manifest remains available for rendering existing maps. The prefab
palette contains one 3×3 corridor assembly made from one-cell modules; the other five starter stamps
were removed because their kits are outside this review. A temporary browser scene showed the
corridor modules, 3×3 room, and 5×5 room at the expected grid scale, with no page errors.

What built it:

- `platform/office-map.mjs` — the single-entry map cache, `normalizeMap()`, the 8–96 size, the five
  permanent role layers plus up to eight additional layers,
  named layers, atomic save, corrupt copy and `prune()`.
- `platform/office-assets.mjs` — the lazy manifest reader, the 33 categories and the PNG/GLB/
  texture whitelist.
- `platform/office/build-manifest.mjs` — the deterministic category classifier. It never guesses a
  catch-all: an unknown name fails the build.
- `server.mjs` — `GET /api/office/assets`, `GET|PUT|DELETE /api/offices/:id/map`, the
  `GET /office/packs/<path>` image route, and the boot prune.
- `platform/office/vendor/` — vendored Three.js, the GLTF loader, `SkeletonUtils.js` and
  `map3d.js`, the 3D scene.
- `ui.html` — the `build` mode: the 2D click canvas and its 3D canvas, eight painted backdrops,
  category and group filters, the layer editor, the size control, undo, autosave and preview.
- `docs/office-stations-plan.md` — the workstation design for the next release. Stations are not
  built in 0.43.0.
- `docs/screenshots/map-builder.png` — a 1280×720 pass with a 24×24 desert demo map.

## The short version

- The Office tab has three modes: **HUD**, **build** and **Setup**.
- One map per office, in `platform/data/maps/<officeId>.json`. Only the selected office's map is
  loaded, on the server and in the client.
- A map is 8–96 cells a side. The presets are 16, 24, 32, 48 and 64; **custom** takes any whole
  number in that range. Sizes from 48 up show **large maps may not perform well**.
- A map has five permanent ordered role layers—ground, walls, props, character and overhead—and up
  to eight additional named layers. Extra layers can share a core role; only extra layers can be
  renamed, reordered, deleted or marked flat.
- Every piece has a category more granular than its depth layer. The palette filters by group, by
  category, by pack and by search.
- The map is drawn on the art's own **30° yaw / 30° pitch** projection. The grid, the selection
  outline and almost every floor piece share one parallelogram. Building Kit's five floors use a
  256-pixel re-render (`cellFrame`) made at this camera; its plain wall carries a `cellFit` because
  that preview still comes from another camera. Flat pieces sit on the cell centre; every other
  piece stands with its visible bottom-centre on the same point, except the fitted wall, whose base
  sits on the cell's back-left edge (or back-right when flipped).
- Placing a piece on a cell that already holds a piece on the same layer **replaces** it. One cell
  keeps one piece per layer, on placement, a nudge, a layer change and a drag. The server refuses a
  duplicate on save; an old file that has one is read with the top-most piece kept.

## What the owner sees

1. **Office → build.** The office picker starts on the active office, so the header filter and the
   builder agree. Picking another office changes only the map being edited.
2. **Pick a backdrop.** Space, desert, forest, meadow, snow, city night, dungeon or void. The
   backdrop is painted behind the grid, not a piece and not a layer.
3. **Pick a layer.** The right palette lists the map's layers, top to bottom, with a piece count and
   an eye. **edit** turns the list into the layer editor.
4. **Rename, add, reorder or delete a layer.** The editor has a name field, a **flat** toggle, up and
   down buttons, and a delete button. **+ layer** adds one above the selected layer. A map keeps
   five permanent layers and up to eight additional layers.
5. **Find a piece.** Search, pack, group and category filters narrow 1,646 pieces. A click holds a
   piece; the next click on the map places or replaces it.
6. **Shape the map.** Drag a piece to move it. Right-click a piece to delete it. The item bar flips
   it, scales it 0.5–2×, sends it to another layer or deletes it. A flat layer keeps every piece at 1× because a scaled floor no
   longer fills its cell.
7. **Choose the size.** **size** has five presets and **custom**. A shrink asks first and names the
   pieces it will cut. Undo puts them back.
8. **It saves itself.** A 900 ms debounce writes the map file. **preview** hides the palettes.
   **clear** empties the map after a confirm.

## One map at a time

- Server: `office-map.mjs` holds **one** cache entry, `{ officeId, map }`. A read for another office
  drops the entry first. There is no path that keeps two maps and no all-maps list.
- Client: one `mb.doc` and one `mb.officeId`. Opening another office flushes the save, clears both,
  then fetches. A request token drops a late response.
- Disk: `platform/data/maps/<officeId>.json`. It is not in `platform.json` and never in
  `GET /api/state`.
- A map whose office no longer exists is deleted at boot by `prune()`, inside `maps/` only. The
  prune is skipped when `store.recovered` is set.
- Deleting an office deletes its map file. A corrupt map is copied to `.corrupt-<stamp>` and loading
  answers 500. It is never silently replaced with an empty map.

## The map shape (version 2)

```json
{
  "version": 2,
  "officeId": "office_default",
  "backdrop": "desert",
  "size": 24,
  "layers": [
    { "id": "ground", "name": "Floor", "flat": true },
    { "id": "build", "name": "Walls", "flat": false },
    { "id": "prop", "name": "Shop", "flat": false },
    { "id": "character", "name": "Crew", "flat": false },
    { "id": "overhead", "name": "Canopy", "flat": false }
  ],
  "items": [
    { "id": "a1b2c3d4", "asset": "mini-shop/floor-wood", "u": 16, "v": 12, "layer": "ground", "flip": false, "scale": 1 },
    { "id": "e5f60718", "asset": "mini-characters/character-worker", "u": 17, "v": 13, "layer": "character", "flip": false, "scale": 1 }
  ],
  "updatedAt": "2026-12-14T19:00:00.000Z"
}
```

- `size` is a whole number 8–96. A missing size in an old file means 32.
- `layers` is ordered bottom to top. Each entry is `{id, name, flat}`. `id` matches
  `^[a-z0-9][a-z0-9_-]{0,23}$` and is unique. `name` is 1–32 printable characters and is unique,
  ignoring case. `flat` marks a floor-like layer and defaults to false.
- `items[].layer` is the layer **id**. 0.42 files with numeric layers 0–4 migrate to the five
  default ids.
- `u` and `v` are whole cells inside the map's own size.
- `asset` is `<pack>/<name>` from the manifest. The server refuses a name it does not list.
- `flip` is a boolean. `scale` is 0.5–2 in 0.25 steps. A piece on a flat layer must be scale 1.
- `id` is 8 lowercase hex characters, unique inside the map.
- No two items share a cell and a layer. The save is refused with the cell and layer name; a read of
  an old file keeps the last (top-most) item and drops the earlier duplicate.
- Limit: **11,216 items** — a full 96×96 ground layer (9,216) plus 2,000 props. The map route still
  caps the body at 4 MB; a full map is about 1.1 MB.

Unknown fields are dropped. `officeId` and `updatedAt` are server-owned. A read does not rewrite an
old file; the next save writes version 2.

## The isometric grid

Almost every Kenney preview uses a camera at **30° yaw and 30° pitch**. A cell is a parallelogram,
not a 2:1 diamond. The measured basis of one cell is:

```
A = (40.57437, 11.71281)    // +u
B = (-23.42562, 20.28718)   // +v
```

One cell still measures 64×32 on screen, so the world size does not change:

```
world.w = size * 64 + 256
world.h = size * 32 + 256
originX = 160 + (size - 1) * 23.42562
originY = 144
screen  = origin + u*A + v*B
```

The inverse uses the 2×2 determinant of A and B. A floor piece draws with the **centre of its 64×64
frame** on the cell centre. A wall, prop or character draws with its **visible bottom-centre** on the
same cell centre. The grid draws two families of lattice lines along A and B, and the hover and
selection outlines trace the four cell corners.

**Every piece uses a high-resolution source.** All 1,646 pieces now have a 256×256 render from their
GLBs in `Previews-hd/`. Each render is fitted to its original preview frame, so the existing anchor
and footprint do not change; the 64×64 originals stay untouched. The camera yaw is +30° for most
packs, but Building Kit is −150°, Fantasy Town −60°, Brick Kit −45° and Prototype −30°, so the
visible faces match the original previews.

Building Kit's five floors are the one exception to the preview frame: `cellFrame` draws those
renders in the 64-unit cell without an affine. The full floor and both corners sit inside the cell
with a small margin; the 1×2 half occupies its middle half and the 1×1 quarter its back-middle
quadrant, matching the model bounds. The corner renders are clipped to the cell so the cut face
cannot spill outside. An effective `cellBleed` of 1.12 closes the visible seam between full floors
and corners; other floors get a 1.10 floor-frame bleed, and the raised space-station panels get
1.24 so their bases meet. A floor is centred on the cell on every layer, which stops a prop-layer
floor from sinking, and the hit test uses the same box. Each Building Kit floor takes a `rot` of
0–3 (90° steps); the R key or the item panel turns it.

The plain wall uses a 256×256 render in the same frame, with `cellFit` to map its base onto the
cell's back-left edge; `cellPivot` keeps that base fixed when the wall is scaled, and
`cellFitFlip`/`cellPivotFlip` put the flipped wall on the back-right edge. Every other piece, and
the grid itself, keeps the A/B basis above. Do not "fix" the grid to an individual sprite: the rest
of the art uses A/B.

Most `64×64` previews are never rotated: their own parallelogram comes from the camera. Do not
substitute a single `tileW:tileH` ratio. The two basis vectors are unequal; a diamond cannot hold this
art.

### 3D view (0.44.0)

The map itself is drawn from the Kenney **GLB** models, not from the preview PNGs. The 2D canvas
stays on top of the 3D canvas, transparent, and keeps doing what it already did: the hover diamond,
the replace label, the selection outline and the pointer hit test. If the 3D module or WebGL is
unavailable, the same 2D canvas paints the PNG fallback and the map remains editable.

`office/vendor/map3d.js` owns the Three.js scene. Its orthographic camera uses the same A/B basis
as the 2D grid: the camera direction is 30° yaw / 30° pitch, and one map cell projects to
`MB_TILE_A`/`MB_TILE_B` at the builder's zoom. The camera target is the **fractional** cell under
the canvas centre (not a rounded cell), so an even-sized map does not start half a cell off and
`mb.panX`, `mb.panY` and `mb.zoom` drive both views.

Each item loads `/office/<piece.model>` once and is cloned per placement with
`SkeletonUtils.clone`: a skinned character needs its own skeleton. The scale is
`1 / piece.cellUnits`, so Building Kit's 2-unit cell, Brick Kit's 0.08-unit footprint, Survival Kit's
half-unit cell and the rest scale to the grid. Every model puts its **bottom** at the resolved base
height, including floors and roads. Height defaults to zero. When `item.snap` is enabled (the
default), a piece rests on the highest lower-layer model in the same cell using its measured GLB
bounds. Turning snapping off returns it to its height offset above the grid. `item.rot` turns the
model in 90° steps and `item.flip` mirrors it around the
model origin. The **origin is the cell centre**: do not re-centre on the bounding box, or a road-side
sidewalk, a hedge on a cell edge and a wall-mounted freezer lose the offset the kit authored. The
pack's `Textures/colormap.png` is applied by the loader. The grid is a Three.js `GridHelper` at
`y = -0.002` and follows the grid button.

The map backdrop is painted on its own canvas below the transparent 3D scene, at the same pan and
zoom. The space/desert/forest control therefore still works in the GLB view. The 3D scene itself is
transparent, and the 2D canvas stays on top for the click, hover and selection layer. The hover ghost
is a translucent cyan silhouette of the model, not a faded atlas copy: the atlas alpha that an opaque
piece ignores would otherwise hide the ghost.

## Layers

The five permanent, locked layers are `ground` (flat), `walls`, `props`, `character` and `overhead`.
The catalogue's layer is a starting hint only. Floors are the one exception: they always stay on
`ground`. Every other piece can be placed on any layer, and its layer selector lists all layers.
Additional named layers can share a role, but cannot replace or reorder the core five. The layer order controls drawing; height offsets
control physical separation. “Snap to top” places the selected item's base on the highest lower-layer
piece in its cell using each GLB's measured bounds.

- Draw order is the array order, bottom to top. Inside one layer, items sort by `(u + v)` then `u`.
- A newly selected non-floor piece stays on the chosen layer. Selecting a floor switches to ground.
- Any non-floor piece can move to any layer. A floor can only move to ground.
- Hide/show is a view setting in `localStorage`; it is not in the map file.
- A layer id is stable. Renaming a layer does not touch its items. Reordering changes only the draw
  order. Deleting a layer asks if it holds pieces and removes them in the same undo step.
- The **flat** flag follows the layer, not the index. The first layer is flat by default. A flat
  layer refuses scale and draws its pieces on the cell centre.
- A layer can be empty. A map always has at least one layer.

## Sizes and performance

- Presets: 16, 24, 32, 48, 64. Custom: 8–96.
- At 48 and above the bar shows **large maps may not perform well**. The warning is advice, not a
  block.
- The canvas, world, backdrop and fit all use the map's own size. Fit can zoom out to **0.08** so a
  96×96 world fits a 720p window. The zoom-in ceiling stays 2.5.
- The backdrop is painted at the map's world size and cached as one canvas per backdrop and size.
- A shrink is confirmed and removes the pieces outside the new edge. Undo restores the size, the
  pieces and the layers.
- The item cap covers a full 96×96 floor plus 2,000 props. A full ground layer is never refused for
  being large.

## Asset categories

`build-manifest.mjs` sorts every piece by pack and by name, not by layer. The manifest carries a
top-level ordered `categories` list and a `category` on every piece:

```json
"categories": [{ "id": "floors", "label": "Floors", "group": "structure", "count": 55 }],
"pieces": [{ "id": "mini-shop/floor-wood", "category": "floors" }]
```

- 33 categories, grouped into structure, interior, nature, people, transit, play and theme.
- No piece is uncategorised. There is no `misc` category. A future unclassified name fails the
  manifest build with its piece id.
- The palette has group chips and one grouped category select. Search also matches the category
  label. During the current asset-fit pass the pack filter contains only Modular Space Kit; all other
  pack records remain in the API for existing-map rendering.
- The palette sorts by category order, then label, so the first 60 pieces of an unfiltered palette
  are one coherent group. It still shows 60 at a time with **more**.
- `GET /api/office/assets` returns `{ version, license, cell, layers, counts, categories, packs,
  pieces }`.

## Backdrops

Eight drawn presets, no image files and no new licence: `space`, `desert`, `forest`, `meadow`,
`snow`, `city-night`, `dungeon`, `void`. Each is painted on a canvas of the map's world size from a
gradient and a few shapes. The same function serves the builder and the later HUD.

## API and safety

| Route | Behaviour |
| --- | --- |
| `GET /api/office/assets` | the manifest: 33 categories, 17 packs, 1,646 pieces, layer names and the 64×64 cell |
| `GET /api/offices/:id/map` | the office's map, or an empty one with `exists: false`; 404 for an unknown office |
| `PUT /api/offices/:id/map` | validate, save atomically, return the saved map and `savedAt` |
| `DELETE /api/offices/:id/map` | delete the file and the cache entry; returns `{ ok: true }` |
| `GET /office/packs/<path>` | one PNG the manifest lists as a piece `src` or a pack `banner`; anything else is a 404 |

- No route lists all maps, and no route returns another office's map.
- The office id must exist in `store.data.offices`; the file name is built from the stored id.
- Request body cap 4 MB. Validation errors are `{ ok: false, error }` with status 400 and a short
  sentence that names the field.
- Writes are atomic: `maps/<id>.json.tmp`, keep the current file as `maps/<id>.json.prev`, rename
  the tmp over it. A failed write leaves the last good map.
- No map mutation goes through `store.save()`. Loopback only; no new port or key.

## The build view

```
┌ Office  [hud] [build] [setup] ───────────── office ▾  save: saved ┐
│ backdrop: [space] [desert] … [void]        size ▾  large maps…    │
│ ┌ palette 280 ┐                                                   │
│ │ search      │          the map (canvas, full width)             │
│ │ pack ▾      │                                                   │
│ │ category ▾  │                                 ┌ layers 224 ┐    │
│ │ groups      │                                 │ Lighting  0 │    │
│ │ [pieces]    │                                 │ Canopy    2 │    │
│ └─────────────┘                                 │ Crew      3 │    │
│   −   fit   +    grid    preview    clear        └────────────┘    │
└───────────────────────────────────────────────────────────────────┘
```

- The canvas is `clamp(430px, calc(100vh - 273px), 900px)` tall: **447 px** at 1280×720, up from
  390 px in 0.42. The page fits 720 px without a scroll.
- One `<canvas>` with `devicePixelRatio` scaling. Pan with space-drag or the middle mouse button;
  zoom with the wheel at the cursor. Fit resets the view.
- The piece palette floats on the left and the layer palette on the right. Both hide in **preview**.
  Under 1000 px they stack around the canvas.
- Right-click removes the topmost visible piece on the clicked cell, through the same delete path
  as the Delete key. It never opens the browser menu.
- Keyboard: `Delete` removes, arrows nudge one cell (`Shift` ten), `F` flips, `[` / `]` move the
  piece down/up a layer, `Ctrl+Z` / `Ctrl+Shift+Z` undo/redo, `Esc` clears the selection.
- Undo keeps 30 snapshots of the map JSON, including size and layers.
- The 2 s state poll must not rebuild the canvas, drop a held piece, reset the selected layer or
  steal focus from a layer name field.
- Placing on a cell with a piece on the selected layer replaces it in one undo step. The hover
  preview turns amber and says **replace**. A drag, an arrow-key nudge and a layer change that land
  on an occupied cell and layer also replace the other piece. A piece on another layer is not a
  conflict. One helper, `mbSettleCell`, owns the rule for all four paths.

## Tests and checks

- `node --test autohydra-vm/platform/test.mjs` → **88/88 pass** on the 0.44.1 tree.
- The map tests cover the single-entry cache, the API, a corrupt file, the boot prune, sizes 8/64/96
  and the refused 7/97, cells outside a custom size, custom layers, migration from numeric layers,
  duplicate ids and names, 0 and 9 layers, flat-layer scale, a refused duplicate cell/layer save and
  the top-most-wins read of an old duplicate.
- The asset test checks 33 categories, their counts sum to 1,646, every piece names a listed
  category, and there is no `misc`. It also checks that every piece has a `model` and `cellUnits`,
  every pack has its `textures`, a GLB is served as `model/gltf-binary`, the texture is served as
  `image/png`, and `/office/vendor/*` serves the viewer while refusing other names. The vendor test
  also checks that `map3d.js` imports `SkeletonUtils.js` and calls `cloneSkeleton(model.root)`; a
  return to `model.root.clone(true)` fails the suite.
- `build-manifest.mjs --check` passes: 17 packs, 1,646 pieces.
- A full 96×96 ground layer plus 2,000 props normalises at 11,216 items and about 1.1 MB.
- Browser pass at 1280×720 on a temp store: the category filter, group chips, rename/add/reorder/
  flat/delete layers, focus across the state poll, 48, custom 40, 96, shrink with undo, replace on
  one layer, three pieces on one cell on three layers, drag-to-replace, autosave, reload, no page
  errors. A focused pass also covers a layer change and an arrow-key nudge onto an occupied cell,
  plus the server's 400 for a duplicate cell and layer. The page is exactly 720 px tall and the
  whole map fits.
- A 900×800 pass has no horizontal overflow and keeps the canvas 480 px tall.
- A 1396×852 headless pass on a temp store placed `building-kit/wall` at (10,10) on the build
  layer through a real canvas click: the map item became `building-kit/wall`, its GLB returned 200,
  and the 3D scene placed every visible item. A second pass blocked `map3d.js`: the 2D fallback
  painted the map, kept 44 items editable, and the page had no errors. The only 404 was the
  missing `/favicon.ico`.
- After the audit, a 900 px wide pass measured the backdrop, 3D and 2D canvases at the same
  866×480 box (the stage no longer stretches over the palette). A backdrop change altered the
  stage image; two map keys with the same `version` placed 44, then 0, then 5 items; and a wall
  ghost sat on its 2D diamond at 2.4× zoom. The ghost was invisible until its material kept a
  single material and dropped the atlas alpha.
- The floor grid is checked against the measured basis and a close-up image; a 5×5 floor patch has
  no seams or overlaps. A later pass adds `building-kit/floor` and a 3×3 patch: the HD tile sits
  inside the selection outline and its seams follow the grid lines. The half, quarter and both corner
  floors were then checked one by one, plus the plain wall, a pipe and a column. The HD floors were
  checked at 4× zoom for sharpness; the half sits as a middle strip and the quarter as a back-middle
  square, both on the cell axes. The corner was turned through 0°, 90°, 180° and 270°; the wall's
  base follows the back-left edge at 1× and 1.5× scale, and the back-right edge when flipped.

## Release steps

1. Keep one map per office and one cache entry; no store field and no map in `/api/state`.
2. Bump all five version places to 0.44.1 and the three local doc headers.
3. Run the full suite, the manifest check and the temp-store browser pass.
4. Shoot `docs/screenshots/map-builder.png` at 1280×720 and add it to the README.
5. `npm run dist` in `autohydra-vm/desktop`, close the app, install `/S`, and compare the installed
   `resources/platform` hashes with the repo.
6. Update `README.md`, `autohydra-vm/README.md`, `index.md`, `wiki.md`, `agents.md`,
   `docs/handoff.md`, `docs/office-assets.md`, `plan.md` and this file.
7. Mark the finished cards complete. A commit, if asked, carries their `bh-` tags.

## Not in 0.44.1

- Agents standing on the map in the HUD (next: `docs/office-stations-plan.md`).
- Building the station editor, HUD tokens or run claims (planned in four phases).
- High-resolution GLB renders (the previews are 64 px).
- Map export/import, sharing, templates, or more than one map per office.
- Auto-tiling roads, joining walls, terrain brushes, or piece rotation (the light angle is baked in).
- Multi-select or copy/paste.
