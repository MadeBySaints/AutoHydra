# Office art and licenses

The Office uses two kinds of art:

1. **Drawn figures** (original app art) for every agent token, bench card, agent card and the
   character creator. They need no file and carry no licence condition.
2. **Kenney asset packs** (CC0 1.0) for the map builder: 17 kits, 1,646 GLB models and their
   isometric sprites, kept in `autohydra-vm/platform/office/packs/`.

The rendered character atlas is still a later art pass. `atlas.json` has `frames: []` and
`GET /api/state` reports `assets.atlas` as `''`.

## The 17 packs

Downloaded **2026-12-13** from kenney.nl. Every archive is CC0 1.0. All 17 are **3D kits**: each
model ships as a GLB with the pack's shared colormap texture, plus Kenney's isometric render in
`Previews/` (64×64) and our 256×256 render in `Previews-hd/`. The 3D map builder places the **GLB**
itself. The PNGs are the palette thumbnails and the 2D fallback, and are not changed by the builder.

| Pack | Version | Pieces | Used for |
| --- | --- | --- | --- |
| `factory-kit` | 3.0 | 143 | industrial floors, conveyors, machinery, pipes |
| `modular-space-kit` | 1.0 | 40 | space-station rooms and corridors |
| `mini-shop` | 2.1 | 30 | shop floors, shelves, counters, stock |
| `fantasy-town-kit` | 2.0 | 167 | town buildings, market stalls, props |
| `graveyard-kit` | 5.0 | 91 | tombstones, crypts, fences, dead trees |
| `holiday-kit` | 2.0 | 99 | snow, gifts, lights, festive props |
| `prototype-kit` | 1.0 | 145 | grey-box blocks, ramps, simple structures |
| `mini-arcade` | 1.2 | 20 | arcade cabinets, games, prize machines |
| `train-kit` | 1.1 | 103 | rails, cars, stations, signals |
| `building-kit` | 1.0 | 79 | modular building blocks and façades |
| `brick-kit` | 1.0 | 296 | brick-built structures and props |
| `survival-kit` | 2.0 | 80 | camps, crates, tools, outdoor props |
| `castle-kit` | 2.0 | 76 | walls, towers, gates, bridges |
| `space-station-kit` | 1.0 | 97 | station modules, consoles, corridors |
| `mini-characters` | 2.0 | 43 | people, robots, knights, gear |
| `mini-skate` | 2.0 | 42 | skate park pieces, ramps, rails |
| `city-kit-roads` | 2.2 | 95 | roads, sidewalks, signs, street lights |

Layer split from the generated manifest: **ground 195 · build 522 · prop 866 · character 54 ·
overhead 9**. The split is a name-based guess, not a rule; the owner can move any piece.

Totals: **1,646 pieces**, **54.7 MiB of files** (57,328,045 bytes; 64 MB on disk). The previews are
2.6 MiB; the GLB source is 45.6 MiB and ships because the 3D builder loads it.

## What is in each pack folder

`autohydra-vm/platform/office/packs/<pack>/`:

- `Previews/<name>.png` — one 64×64 isometric render per model. Palette thumbnail and 2D fallback.
- `Preview.png` — the pack banner. The palette uses it.
- `Models/GLB format/` — the model the 3D builder places, with `Textures/colormap.png` shared by
  every piece in the pack.
- `Models/Textures/` — the shared material textures.
- `License.txt` — Kenney's CC0 notice for that pack.

Left out on purpose, because they are duplicates or Kenney's own viewer:

- `Models/OBJ format/`, `Models/FBX format/`, `Models/STL format/` — the same meshes in older
  formats. The GLBs are enough for a render pass.
- `Overview.html`, `Visit *.url`, `View Documentation.url` — Kenney's viewer and links, not assets.
- `Sample.png`, `Preview (Variation A).png` — unused banners. `Preview.png` is the only one shown.

The archives themselves are not committed. Their SHA-256 values are below, so a future download can
be checked against this record.

## The manifest

`packs/manifest.json` is **generated**. Do not hand-edit it.

```bash
node autohydra-vm/platform/office/build-manifest.mjs
```

It reads every `Previews/*.png`, verifies the PNG and its 64×64 size, computes the visible-pixel box,
guesses a starting layer **and a category** from the pack and name, and writes a deterministic
file: `version`, `license`, `cell`, `layers`, `counts`, `categories`, `packs` and `pieces`. Each
piece is `{ id, pack, name, label, layer, category, src, model, cellUnits, w, h, anchor }`, plus
optional `cellFrame`, `cellFit`, `cellPivot`, `cellFitFlip` and `cellPivotFlip`; `id` is
`<pack>/<name>`, `src` is the PNG under `office/`, `model` is the GLB under `office/`, and `anchor`
is the PNG's horizontal centre and bottom row. Each pack also names its one `textures` file.

`cellUnits` is how many model units the pack uses for one map cell: **4** for Modular Space Kit,
**2** for Building Kit, **0.08** for Brick Kit, **0.5** for Survival Kit, **0.8** for Graveyard
Kit, **1** for the rest. The 3D builder divides the model by
this number, so one cell is one cell on the grid. A missing GLB or `Textures/colormap.png` fails the
build, like a missing preview.

The current builder palette is intentionally filtered to Modular Space Kit while its dimensions and
layout are reviewed. The generated manifest and the full GLB catalogue stay intact so existing maps
that use other kits continue to render; do not delete those assets as part of the temporary filter.

Every one of the **1,646** pieces has a 256×256 `Previews-hd/*.png`. The build script checks that
size and uses it as `src`; a missing render fails the build, so the palette can never silently fall
back to a blurry 64px image. The source 64×64 previews stay unchanged as the reference frame and
anchor.

The renders were made with a one-off Three.js pass from each GLB: a 512px orthographic render with
the real texture atlas, fitted to the original preview's visible box at 4×, with a soft contact
shadow. The camera yaw is per pack: **+30°** for most, **−150°** for Building Kit's standing pieces,
**−60°** for Fantasy Town, **−45°** for Brick Kit and **−30°** for Prototype Kit. The pitch stays
30°. These angles keep the same faces and details visible as the original previews. Because each
render is fitted to the original visible box, `w`, `h` and `anchor` do not change and the normal
draw path stays sharp at every zoom.

Building Kit's five floors add `cellFrame: true`: their render was made at the shared 30°/30°
camera in the 64-unit cell frame, so the builder draws it with no affine. That keeps the 2×2 floor,
1×2 half, 1×1 quarter and both corners crisp and at their true footprint. `cellBleed` (1.04 on the
corners, 1.06 on the full floor) closes the visible seam between adjacent full floors and corners;
the builder applies an extra 1.06 at draw time. A `cellFrame` floor takes a 90° rotation (`rot`
0–3); the corner, half and quarter footprints turn with it.

Every other floor is centred on its cell frame on **every layer**, not only the flat ground layer.
That stops a floor dropped on the prop or build layer from sinking below its cell. A floor-only
bleed closes the transparent margin: 1.10 for most packs, 1.24 for the raised space-station panels,
and the effective 1.12 for Building Kit's native floor frames. The hit test uses the same centred
box, so clicking the visible tile selects the tile.

The plain wall uses a 256×256 render but keeps `cellFit`, because its base must move onto the
cell's back-left edge. `cellFit` is a six-number Canvas affine; `cellPivot` is the edge midpoint that
item scale keeps fixed, and `cellFitFlip`/`cellPivotFlip` give the wall its second, back-right edge.

The classifier gives **33 categories** in seven groups (structure, interior, nature, people,
transit, play, theme). No piece is uncategorised, there is no `misc` bucket, and an unknown future
name fails the build. The category is a finding aid, never a depth rule; `layer` stays a starting
guess. The palette filters by group, category, pack and search.

A preview arrow, wall or ground tile has 0–26 px of transparent margin, so the image corner is not a
usable placement point. A **flat** layer draws with the centre of the 64×64 frame on the cell
centre (`cellX - 32`, `cellY - 32`). A `cellFrame` piece does the same and draws its 256-pixel source
into that 64-unit frame; `rot` turns it by 90° in cell space. A piece with `cellFit` draws through
that affine instead, with the optional `cellPivot` as the scale origin; this is how the plain wall
stands on its back-left edge. Every other piece draws at `cellX - anchor.x * scale` and
`cellY - anchor.y * scale`. The later HUD must use the same rule. The grid itself is the 30°/30°
parallelogram measured in 0.43; see `docs/map-builder-plan.md`.

`--check` proves the committed manifest is current and fails on a stale file, a missing or
non-64×64 preview, a duplicate id, a missing pack, an unclassified piece, an empty category, or a
`License.txt` that does not say CC0:

```bash
node autohydra-vm/platform/office/build-manifest.mjs --check
```

The map builder serves only a file this manifest names. A pack update means: replace the pack
folder, run the build script, and the palette and the route see it together.

## The asset slot

`autohydra-vm/platform/office/` is the only place the server reads Office art from. The atlas
routes serve two files:

- `atlas.json` — the frame map, `frames: []` until the render.
- `atlas.png` — the rendered sheet, when it lands.

`GET /office/atlas.json` and `GET /office/atlas.png` are a whitelist (anything else is a 404), and
the folder ships through the desktop `extraResources` copy of `platform/`. `GET /api/state` reports
`assets: { atlas, map }`; `atlas` is `''` until the image exists.

`packs/` is served by `GET /office/packs/<path>` since 0.42.0. `platform/office-assets.mjs` reads
`manifest.json` once and uses it as the whitelist: a piece `src`, a piece `model`, a pack banner or
a pack texture is served with a one-year immutable cache, and any other path (including traversal, a
made-up name or another file type) is a 404. A GLB is `model/gltf-binary`, everything else is
`image/png`. The 3D viewer's fixed files are served by `GET /office/vendor/*` (Three.js, the GLTF
loader, `SkeletonUtils.js` and `map3d.js`); that route takes only those six names. See
`docs/map-builder-plan.md`.

## Drawn figures

`ui.html` draws the figure from `FIGURE_LOOKS`: the 12 catalog ids, six palettes and five
accessories, with a walk phase. The drawing supports north, east, south and west; the HUD and the
creator ask for the south facing today. The same drawing paints the office token, the bench card,
the agent card, the HUD portrait and the creator stage. This is original app art. It is not Kenney
art and must not be described as such, and it is the fallback until a character atlas is rendered.

## Render step (later)

The plan's pipeline is a headless Blender script, `tools/render-office-sprites.mjs`, that renders
each character in each animation and direction to the atlas and writes `atlas.json`. **That script
is not written yet, and Blender is not installed on this machine.**

Map pieces no longer wait for that pipeline: the builder places each `Models/GLB format/*.glb`
directly in a Three.js view. The 64×64 and 256×256 PNGs stay the palette thumbnails and the 2D
fallback. Do not upscale them into the committed assets; draw from the GLB.

## Credits

Kenney (kenney.nl) made every pack above and released them under CC0 1.0. Credit is not required;
the About text and the README name Kenney anyway.

No non-CC0 asset enters `packs/` without a licence note here and the owner's approval.

## Archive hashes

SHA-256 of the 17 downloaded archives, in the order above. Verify a re-download with
`sha256sum <file>`.

```text
factory-kit        7e31fb2308e90304672bd15cd18fa9d9f02c03731a8cbc57a8e3e1c181dfb0a7
modular-space-kit  f394f7fd9eaf29c9de7e090e55b69926f699841af33b0b116f5cc0088de8a4dc
mini-shop          51f1fafb0f5efdc7aec3af57138665a12aee5610d47bf4108cd8d4bd044a57a2
fantasy-town-kit   1a7530c09f4d2fa2cdee259876f089334f8b1f27fa86a0c4f54ef86cdd8676ef
graveyard-kit      1a93613f2e5675f3310acf49ec9ef13ae7adeb756ac3b205bfb6cc9311a81062
holiday-kit        fde4d514d7297388d98058e8933ff614e071886f7ce57f9aea4b00d7698dd769
prototype-kit      213b522fb12bcc9b9ac66c4f7581f7c74623293272212e40a70c39936ad3da95
mini-arcade        2acfe5cb44d392e834f77cf5488528c7cd45427cdf5fb941ce99856276158c19
train-kit          cf50d77e8cbacbf38dd50826d4bce5392db8e4f67373d3c4e583b0ed0e474475
building-kit       2740ef5772fb5fb3d7aab881db22d129f6b68afe711b1a79e6d5e9e19cf3eec6
brick-kit          b303d293c278fab713eed28395829b18513b171d2562f7f518c3355c2896861a
survival-kit       c3586341b5932c87eb43d75d915434f47daed168b17ed36a03e8ca9977c7443e
castle-kit         921f3f73927bb23106cae34bc21d5ab4b033a9fc120475e96f714a406e3169df
space-station-kit  215e79bd5415cff93665183390f0343ed9acf87780306331013b78520170c6d8
mini-characters    add348e98ab9e23d9973c4740ef2c5cceb229c742106aca2d56b30a8f1241bb7
mini-skate         0ded0e7f95cdc2c0513a41986fde49977e7d1f4fa8653b375a5c7e909ef9d74a
city-kit-roads     374a4552115cbd11b4ec5c930ee31a533562dc78a09af249a655d03f7ea3b959
```
