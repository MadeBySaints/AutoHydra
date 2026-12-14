# Office art

The rendered Office art lives here. This folder ships with the platform tree and
is read-only at run time: `GET /office/atlas.png` and `GET /office/atlas.json`
are the only files the server will serve, and a missing file is a plain 404.

`atlas.json` is the frame map. It is empty today (`frames: []`), so the HUD draws
its canvas figures instead of atlas sprites. See `docs/office-assets.md`. When the atlas lands, fill the frame list
and add `atlas.png`; `/api/state` then reports `assets.atlas` and the HUD can use
it without a restart.

`packs/` holds the 17 CC0 Kenney kits for the map builder: 1,646 isometric
64×64 previews, their GLB source and licences. `packs/manifest.json` is generated
by `build-manifest.mjs`; do not hand-edit it. `GET /office/packs/<path>` serves a
piece or pack banner **only** when the manifest lists that exact path, with a
one-year immutable cache; anything else is a 404. The builder plan and its build
record are in `docs/map-builder-plan.md`.

Do not write files here from the app, and do not add art whose license is not
recorded in `docs/office-assets.md`.
