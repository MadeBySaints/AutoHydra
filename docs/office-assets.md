# Office art and licenses

The Office uses two kinds of art:

1. **Drawn figures** (original app art) for every agent token, bench card, agent card and the
   character creator. They need no file and carry no licence condition.
2. **Kenney asset packs** (CC0 1.0) for the map builder, kept in
   `autohydra-vm/platform/office/packs/`: 17 legacy 3D kits and six top-down sprite packs.

The current builder is isometric again. Its palette shows Kenney Mini Shop (`mini-shop`, 30 GLB
models) and Mini Characters (`mini-characters`, 43 GLB models), the likely intended “tiny store”
and “tiny people” sets. Mini Shop includes shop floors, shelves, counters and registers. Mini
Characters includes workers and other figures with animation clips. The renderer uses the original
GLBs; each pack's isometric PNG previews remain palette thumbnails and fallback images.

The six top-down sprite downloads and their saved IDs remain in the catalogue for compatibility,
but are hidden from the active palette. Other 3D packs also remain on disk and in the catalogue;
existing map data is not converted or deleted. The Desert Shooter audio files and sample scenes are
not map pieces.

| Retained sprite pack | Pieces | Sprite sizes | License |
| --- | ---: | --- | --- |
| Tiny Factory | 132 | 16×16 | CC0 1.0 |
| Tiny City | 132 | 16×16 | CC0 1.0 |
| Tiny Dungeon | 132 | 16×16 | CC0 1.0 |
| Tiny Farm | 132 | 16×16 | CC0 1.0 |
| Tiny Town | 132 | 16×16 | CC0 1.0 |
| Desert Shooter | 504 | 16×16 and 24×24 | CC0 1.0 |

The Mini Shop and Mini Characters GLB files are visible in the current palette. Other GLB packs and
maps are retained for compatibility; the active builder palette filters them out without deleting
or converting saved map records.

The rendered character atlas is still a later art pass. `atlas.json` has `frames: []` and
`GET /api/state` reports `assets.atlas` as `''`.

## The 17 legacy 3D packs

Downloaded **2026-12-13** from kenney.nl. Every archive is CC0 1.0. These 17 retained **3D kits**
ship GLBs with shared colormap textures, Kenney's isometric previews and our 256×256 renders. The
current palette lists Mini Shop and Mini Characters; the other GLB packs remain for map-data
compatibility and are hidden from new placements.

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

## The character packs

Three more CC0 1.0 packs, characters only, listed as `CHARACTER_PACKS` in the manifest builder. The
GLBs are derived from the downloads (with glTF Transform): unused clips dropped, textures embedded,
and a root node added that scales each figure to Mini Characters height.

| Pack | Source | Characters | Changes to the source models |
| --- | --- | ---: | --- |
| `blocky-characters` | Kenney Blocky Characters 2.0 | 18 | texture embedded, 12 clips kept |
| `kaykit-adventurers` | KayKit Adventurers 1.0 (Kay Lousberg) | 5 | weapons, shields and held items removed, 10 clips kept |
| `animated-protagonists` | Kenney Animated Characters: Protagonists 1.2 | 15 | 5 skins on the bodies that fit them (small, medium, large); the 10 clip files merged in, with hip motion rebased on each body |

Previews are rendered from the shipped GLBs in their idle pose with the 30°/30° camera.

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

It reads the legacy `Previews/*.png` files and every top-down `Sprites/*.png`, verifies their sizes,
and writes a deterministic file with `version`, `license`, `cell`, `topDownCell`, `layers`, `counts`,
`categories`, `packs` and `pieces`. Legacy model pieces carry `{ id, pack, name, label, layer,
category, src, model, cellUnits, w, h, anchor }` plus optional fit metadata and each pack's
`textures`. Sprite pieces carry `{ id, pack, name, label, layer, category, src, w, h, anchor,
topDown, sprite }`; they have no GLB or model scale. `id` is `<pack>/<name>` and `src` is the PNG
under `office/`. Each file route checks the generated whitelist.

`topDownCell` is **16×16**. The Tiny packs use native 16×16 sprites; Desert Shooter contains both
16×16 and 24×24 sprites. The current canvas draws those source PNGs at native size with smoothing
off, centered on each grid cell. Sprite labels are curated by stable asset ID because the archives
name their files numerically. Duplicate visual descriptions receive a variant suffix. The
`cellUnits` field remains only on old GLB records. A missing GLB,
texture or sprite fails the build.

The current builder filters its palette to Mini Shop and Mini Characters and renders their GLBs in
the isometric view. The generated manifest keeps other model records and all six top-down sprite
packs so existing map data remains valid; do not remove them as part of the view change.

The 1,646 model records retain their 256×256 preview renders, GLB paths, texture paths and measured
fit metadata. The current palette filters out all but Mini Shop and Mini Characters. `category` is a
palette filter, not a layer restriction; all sprite entries remain available in the catalogue for
saved-data compatibility. The manifest has 34 categories, including `sprites`.

`--check` proves the manifest is current and fails on a stale file, a missing or wrong-size PNG, a
duplicate id, a missing pack, an unclassified model piece, an empty category, or a `License.txt`
that does not say CC0:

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
`manifest.json` once and uses it as the whitelist: a piece `src`, optional model, pack banner or
pack texture is served with a one-year immutable cache; anything else is a 404. A GLB is
`model/gltf-binary`, images are `image/png`. The vendor route remains for retained model files but
the builder does not load it. See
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

The builder currently renders Mini Shop and Mini Characters GLBs in isometric view. The six
top-down Kenney sprite packs and other GLBs remain available for map-data compatibility and are not
shown in the active palette.

## Credits

Kenney (kenney.nl) made every pack above and released them under CC0 1.0. Credit is not required;
the About text and the README name Kenney anyway.

No non-CC0 asset enters `packs/` without a licence note here and the owner's approval.

## Archive hashes

SHA-256 of the retained model archives and the six recent sprite archives. Verify a re-download with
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

# Downloaded 2026-12-15
tiny-factory       eaec4169aa4bf3ea7cec4be2b06147b1a02e54bdbe61d49d4568df7e57b0db2a
tiny-city          c20fa416e2eddeb4597da59dd15e321a58ce0a1797a9f84d39d2eb7305ffcf47
tiny-dungeon       c109438ab06f65fd80f9b2686a4cf9c7c11dc64444b47333ec71d602f8bb5fc7
tiny-farm          a06f75f312c27eff15a2288475612e6f6699411be7259d408323cd15a790decc
tiny-town          9768692dccff1d706408a5aedd6ca4f6cd1409506cbc84cb2f862919764be977
desert-shooter     132a1ab621291a7497ec542ee9054d9fae809270a6983409c4f7eae3904cc566
```
