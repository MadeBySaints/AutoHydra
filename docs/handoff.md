# AutoHydra handoff prompt

A self-contained prompt for the next coding agent. Give it this file, or copy everything from
**You are taking over** to the end. It is a dated snapshot: update it whenever the state, the
version or the next step changes.

---

## You are taking over AutoHydra

You are the coding agent for **AutoHydra**, a Windows-first local agent platform that now ships as
a desktop application. The working copy is `C:\Users\hunsi\Desktop\Hydra Software\AutoHydra` (PowerShell
on Windows, branch `main`). Sprite labels and the autotile builder were merged in PR #62 at `3113e4e`
on 2026-12-16. The repository is private:
`github.com/MadeBySaints/AutoHydra`.

Your job is to continue the build from the current state (app **0.44.17** installed) without breaking
the rules below. Read the project's own map and rulebook before you change anything.

### 1. What the product is

AutoHydra is two things in one Electron window:

- **A Linux desktop** — Debian + XFCE at 1440×900 inside the Docker container `autohydra-vm`, with
  Chromium. Agents drive it with screenshots, mouse, keyboard and shell.
- **A place to run agents** — agents with instructions, a model route, a scope and skills; durable
  runs with step logs, approvals and an OUTBOX; a scheduler; office → studio → department → crew;
  connectors; Telegram; a one-shot CLI (`hydra -p`).

Three host processes matter:

| Port | Process | Notes |
| --- | --- | --- |
| 8791 | `autohydra-vm/platform/server.mjs` | Platform API + the single-page dashboard. Health is `GET /api/state`. |
| 8790 | `autohydra-vm/server/server.mjs` | VM control API and viewer. Health is `GET /health`. |
| 11434 | Ollama | External, optional. |

Every service binds `127.0.0.1` and has **no authentication**. That is deliberate. Never add a
public bind, a tunnel, CORS `*`, or a second open port.

### 2. Where it runs and the key locations

- The live store has the owner's **Crownsworn** office (`office_b9238b546c9e`) and studio
  (`ws_ccac21aec569`): 16 agents, 15 task cards, five departments, eight crews. A second office,
  **API Key Finders** (`office_341c16489a86`), has 1 agent, 1 task card and one department; the whole
  store is 17 agents and 16 task cards. Treat it as user data. Do not write to it from a second server
  while the installed app is open — the app holds the store in memory and its next save would drop
  your records. Use a temp `PLATFORM_DATA` for tests.
- The installed app is **0.44.17**, built and installed on 2026-12-16. Its installed payload hashes
  matched the source at install. AutoHydra is open on port 8791. The API Key Finders map is 96×96 and has 333 saved pieces at the last check;
  treat it as user data. Before the 0.44.13 install shutdown, the live API had reported 341 pieces;
  the current file has 333 and `.prev` has 332. No larger local map copy was found. Do not restore
  or overwrite it without the owner’s direction. A temporary 16-piece perimeter showed template walls meeting corners and doors sharing
  their outer wall face. A separate transition check centered its narrow 1×1 connector on the
  selected grid cell. The test scenes were not saved. The current builder is top-down 2D sprites;
  old GLB map records remain saved but hidden by the renderer.

The current working tree switches the builder to a square top-down 16×16 grid with six CC0
Kenney sprite packs (Tiny Factory, Tiny City, Tiny Dungeon, Tiny Farm, Tiny Town and Desert
Shooter; 1,164 individual PNG sprites). The 3D script is no longer loaded. Old GLB map records stay
saved but are hidden in the current renderer. The generated manifest has 23 packs and 2,810 total
pieces (1,646 old GLBs + 1,164 sprites). Desert Shooter now separates 966 world tiles from 198
interface tiles in distinct palette groups. All 1,164 sprite IDs now have descriptive labels; the
source IDs and PNGs are unchanged. Version 0.44.16 is installed and open on port 8791; its live map
has not been changed. The 0.44.16 release adds selection, copy/paste, browser-profile room
templates, a 3×3 autotile pattern builder and the first Watch scene slice (summon, assign a sprite,
place, show real run status). Watch positions and sprite assignments have a separate per-office
life file; no work data is modified. The platform suite passes 88/88. Installed-builder interaction verified
palette assignment, a source-plus-neighbor stamp, and one-step undo; the screenshot is `%TEMP%\autohydra-installed-04416.png`. A fresh llama.cpp review confirmed two detected
models and a real response through AutoHydra agent chat. Models and Options were visually inspected
in a temporary source browser; the Options card navigation and model-list-based detection were fixed.
0.44.17 adds Watch map zoom controls (minus, plus, fit and mouse wheel), bounded from 50% to 300%.
The installed Watch view changed from 100% to 120% during a read-only visual check; no map or life
data was changed. Its installer is built and installed, and the app is open. The current uninstalled
source adds drag-to-pan and cursor-anchored wheel zoom up to 2000%; the fit control resets pan and zoom.
That change passed temporary browser interaction checks; the installed app remains on 0.44.17.
The llama
endpoint defaults to LlamaApp `127.0.0.1:9931/v1`, then llama.cpp `127.0.0.1:8080/v1`; it uses no
API key. Temporary source server uses port 8973 and `%TEMP%/autohydra-llamacpp-review`.
0.44.4 adds permanent structural role layers and per-piece height. 0.44.7 keeps floors on ground
and lets every other asset use any layer.
0.44.5 adds drag-to-draw plus automatic top snapping from measured GLB bounds; the selected-item
control removes snapping and returns that piece to grid height. The 0.44.7 installer is built and
installed. A temporary browser pass painted four boxes in one drag and showed the item defaults to
top snapping; there were no page errors. Screenshot:
`docs/screenshots/map-builder-draw-snap.png`.

0.44.7 removes role restrictions from map placement: floors remain on ground, and every other
asset can be placed or moved to any layer. API tests cover flexible placement and the floor rule;
the installed builder was opened read-only, with a chair selected while `overhead` remained active.
The live map still had 46 pieces, its status remained saved, and the browser console was empty.

0.44.8 lets the user rotate the held piece with a brush-panel button or `R` before placing it. The
rotation is included in the ghost preview, single-click placement, and draw strokes. 0.44.9 adds an
eraser brush plus six editable starter map stamps using the requested asset kits. The 0.44.9
installer is built and installed. Its installed payload matches source; the renderer was visually
checked on the empty API Key Finders map without changing the map.

| What | Where |
| --- | --- |
| Project repo (Git Bash, branch `main`) | `C:\Users\hunsi\Desktop\Hydra Software\AutoHydra` — private `MadeBySaints/AutoHydra` |
| Platform server (port 8791) | `autohydra-vm/platform/server.mjs` |
| Dashboard — all markup, CSS and client JS | `autohydra-vm/platform/ui.html` |
| Character catalog and validation | `autohydra-vm/platform/characters.mjs` |
| Office art slot | `autohydra-vm/platform/office/` — `atlas.json` now, `atlas.png` when rendered; `packs/` holds the 17 Kenney kits and the generated manifest |
| Offline test suite | `autohydra-vm/platform/test.mjs` |
| Desktop shell and packaging | `autohydra-vm/desktop/` (`main.mjs`, `package.json`, `build/icon.ico`) |
| Build output | `autohydra-vm/desktop/dist/` — portable `AutoHydra.exe`, per-user NSIS installer `AutoHydra-Setup-<version>.exe` (`/S` is silent) |
| Installed app and its payload | `%LOCALAPPDATA%\Programs\autohydra-desktop` (from the package `name`), payload in `resources\platform\` |
| Packaged store | `%APPDATA%\AutoHydra\data\` — `platform.json`, `secrets.json`, `connections.enc` |
| Source store (gitignored) | `autohydra-vm/platform/data/` — tests must not write here |
| Run files (screenshots, OUTBOX) | `autohydra-vm/platform/data/runs/<runId>/` |
| Local notes (never committed) | `index.md`, `agents.md`, `wiki.md` |
| Plan and art notes | `plan.md`, `docs/office-assets.md`, `docs/map-builder-plan.md` |
| README screenshots | `docs/screenshots/` |
| Board tracking | <https://boardhydra.com>, board id `0d09b4a77b9c2a0fc7f932d4` |
| BoardHydra key | Windows Credential Manager, generic target `BoardHydra-AutoHydra` (`cmdkey //list` in Git Bash shows it; read it with CredRead), plus a temp copy at `%TEMP%\bh-key.txt`. Never in the repo, the store or chat |
| Provider keys (OpenRouter, compatible, Claude, Telegram) | `platform/data/secrets.json` (source) or `%APPDATA%\AutoHydra\data\secrets.json` (packaged) — a plain JSON file, not encrypted. Env names: `OPENROUTER_API_KEY`, `COMPATIBLE_API_KEY`, `ANTHROPIC_API_KEY`, `TELEGRAM_BOT_TOKEN` |
| Encrypted connections | `connections.enc` next to the store, with its key file `vault.key` (`vault.key.safe` when the desktop shell uses safeStorage). Never copy either |
| FreeLLMAPI unified key | `%APPDATA%\FreeLLMAPI\freeapi.db`, `settings.unified_api_key`, read-only through `node:sqlite`; never copied |
| Desktop home volume | Docker volume `autohydra-vm-home`; it survives restarts |

`.env` files and anything under `platform/data/` are gitignored. Never read, print or commit them.

### 3. Read these first, in this order

1. **`index.md`** — the file map, ports, commands and "where to go for a change".
2. **`agents.md`** — the rulebook (R1–R17). It is binding: loopback only, no secrets, one
   `ui.html`, `valid*()` validators, migrations, version bumps, packaging, BoardHydra.
3. **`wiki.md`** — how the system works, the API shapes, the store schema, and §8 "Known quirks and
   traps". Read §8 before you debug anything.
4. **`plan.md`** — the Office design contract. §1 is the short version, §12 the phases and
   acceptance criteria, §11.3 the version sequence.
5. **`docs/office-assets.md`** — the art packs, licences, atlas contract and the render step.
6. **`docs/map-builder-plan.md`** — the map builder build record through 0.44.1: size, named
   layers, 33 categories, the measured 30°/30° grid, the GLB view (all models bottom at `y=0`, props
   bottom, `rot`/`flip` carried in), replacement, and the unchanged PNGs as the 2D fallback
   (Building Kit floors keep `cellFrame` and 90° `rot`, its wall `cellFit`). The workstation design
   is `docs/office-stations-plan.md`.
7. **`README.md`** and **`autohydra-vm/README.md`** — the user-facing guide and the platform's own
   API notes. A change that a user can see or call updates them.

`index.md`, `agents.md` and `wiki.md` are **local notes**: gitignored and never committed, never
force-added, never referenced from `README.md`. Update them at the end of every run that makes them
stale (R1).

### 4. 0.44.10 asset-fit release notes

0.44.10 included the accumulated 0.44.7–0.44.9 builder work plus the Modular Space Kit scale pass:
only its 40 pieces appear for new placements, each GLB uses 4 model units per cell, and the sole
starter stamp is a 3×3 corridor assembly. All 17 packs and 1,646 manifest entries remain available
for existing maps. The focused asset/API test passes; the manifest check reports 17 packs and 1,646
pieces; the installer is built and installed. The executable reports 0.44.10, normalized payload
hashes match source, and the launched app responds on port 8791. An isolated browser view checked the
corridors and 3×3/5×5 room models with no page errors.

The temporary browser placements used a separate data store and were not saved to either user map.

Verified at handoff:

- The complete test suite previously passed **88/88** on 0.44.3. The focused map tests
  (`office map store`, route validation and layer migration) pass **3/3** on 0.44.7.
- Installed 0.44.10 `ui.html`, `office/vendor/map3d.js` and `office-map.mjs` match source after
  normalizing Windows line endings; package metadata and executable report 0.44.10. The installed renderer showed the prefab disclosure and
  eraser control on the empty API Key Finders map; no map placement or erase was performed. The
  focused source-function harness verified prefab placement and single-step undo/redo, eraser click
  and drag with single-step undo/redo, and rotated brush placement with undo/redo.
- A temporary browser scene stacked a floor, wall, bench, robot and banner on one cell by snapping
  each base to the preceding support's measured GLB top; all five model heights were nonzero and the
  page had no errors. Screenshot: `docs/screenshots/map-builder-height-stack.png`.
- A temporary builder pass painted four boxes with one drag. The first sits on a same-cell ground
  tile by default, every new piece has `snap: true`, and the selected-item button reads “remove top
  snapping.” The browser had 0 page errors. Screenshot: `docs/screenshots/map-builder-draw-snap.png`.
- A headless Edge pass on the 0.44.1 source built a 101-piece room on a temp store: 64 floors, 22
  walls (two windows and a door), 10 props and 5 characters. The mini-characters render after the
  clone fix, with 0 page errors; the packaged payload showed the same room, and the live 47-piece
  map was read in the installed 0.44.1 app.
- The live store migrated normally; the map folder is `%APPDATA%\AutoHydra\data\maps\`.
- A 1280×720 Edge pass on a temp store covered: group and category filters, all 33 categories, all
  layers on one cell, replacement and undo, layer rename/add/reorder/flat/delete, sizes 48, 40 and
  96, shrink and undo, autosave, reload, and no page errors. A focused pass covered a layer change
  and a nudge onto an occupied cell (both replace), and the server's 400 for a duplicate. The page
  is exactly 720 px tall. A 900 px wide pass has no horizontal overflow. The screenshot is
  `docs/screenshots/map-builder.png`.

`packs/manifest.json` is generated and deterministic; verify with
`node autohydra-vm/platform/office/build-manifest.mjs` and its `--check` mode.

The remaining git step is a commit. If the owner asks for it: stage the code and docs but **not**
`index.md`, `wiki.md`, `agents.md` or the two demo PNGs. Read the board for each finished card's
`bh-` tag. Commit this handoff file separately. Do not push unless asked.

### 5. What 0.39.0 built — do not redo it

**The organization model (P1, merged at `bc7a954`).** `Office → Studio → Department → Crew →
Agent → work`. An office is a record above a studio; a studio is the existing workspace; a
department is a named team inside one studio and owns no agent or task; a crew is a named group of
agents inside one department. One agent belongs to at most one crew. Offices and studios are view
filters only — a switch moves no record and no schedule. The Office tab has three modes: **HUD**
is the landing view, **build** is the 0.42.0 map builder (`#office-build`), and **Setup** is the tree
editor (`#office-setup`, `#office-tree`, `#office-detail`).

**The character record.** `agent.character = {sprite, palette, accessory, updatedAt}` is a look,
never a permission. The catalog is `platform/characters.mjs`: 12 sprites, 6 palettes, 5
accessories. A missing record is filled by `normalizeCharacter(value, agent.id)` with a stable
default (FNV hash of the id), so an old store keeps one stable look per agent. Every client write
goes through `validCharacter()`; an unknown id is a 400. It travels in the agent backup
(`platform/agent-backup.mjs`) and never touches scope, provider, model, skills or a task.

**The asset slot.** `platform/office/` holds the Office art. `atlas.json` ships with an empty
`frames` list: cell 64×96, pivot (32, 90), four directions, eight animations. `GET /office/atlas.png` and `GET /office/atlas.json` are the atlas routes (path
whitelist; anything else, or a missing file, is a 404). `GET /api/state` reports
`assets: {atlas, map}`; `atlas` is `''` until the image exists and `map` is the atlas frame-map URL.
The folder ships through `extraResources`.

**The map builder (0.42.0 → 0.44.1).** `#office-build` is a third Office mode. `office-assets.mjs`
reads `office/packs/manifest.json` lazily and is the whitelist for `GET /office/packs/<path>` (a
listed piece or pack banner only; one-year immutable cache). `office-map.mjs` stores one version 2
JSON map per office at `data/maps/<officeId>.json` and holds exactly one cache entry. A map is 8–96
cells with 1–8 named layers, an optional `flat` flag and a cap of 11,216 items. Routes:
`GET /api/office/assets`, `GET|PUT|DELETE /api/offices/:id/map`. The client keeps one `mb.doc` and
one token, draws the measured 30°/30° grid on one canvas, paints eight backdrops, filters 33
categories, edits the layer list and replaces a piece on an occupied cell. Since 0.44.0 the map
itself is drawn from each piece's GLB in a Three.js orthographic view (`office/vendor/map3d.js` and
the vendored Three.js files); the 2D canvas is transparent on top and keeps the hover, selection and
click hit test, and the unchanged PNGs are the fallback. Every model bottom is at `y=0`, and
`rot`/`flip` carry into the model. Since 0.44.1 every placed model is
cloned with `SkeletonUtils.clone`; a skinned character needs its own bones. It never puts a map in
`platform.json` or in `/api/state`; see `docs/map-builder-plan.md`. Workstations are a plan only:
`docs/office-stations-plan.md`.

**The HUD shell.** `#office-hud` is a DOM floor drawn from real state: each studio is a room, each
department a zone, each crew a desk row, each agent one token. The panel is blank until a
selection, then opens in the upper left with the real record and the agent's last runs, each with
its status and time. It has a
list-view table, Escape to clear, zoom/fit, empty and loading states. It draws the agent's canvas
figure (see below); the atlas stays optional. It never fakes work, never starts or stops
anything, and never adds a timer that implies activity. One token per agent: a bench agent sits
only in the lounge.

**The character creator (2026-12-13).** `#char-modal` opens from an agent card, a bench card or
the HUD panel's **character** button. It has the 12 base looks, 6 palettes, 5 accessories, a live
idle/walk stage and the nameplate; **Save** writes `PATCH /api/agents/:id {character}`, Cancel and
Escape write nothing. The figure itself is drawn in `ui.html` (`FIGURE_LOOKS`,
`drawOfficeFigure`), so `platform/office/atlas.json` can stay empty. The drawing supports four
facings; the HUD and creator use south until movement lands.

**The bench rule.** The bench is `state.unemployed`, a view: an agent is on it when it has **no
studio or no task card at all**. A manual task (`enabled: false`, `everyMinutes: 0`) is work the
owner presses Run for, so it holds its agent off the bench. Never filter this pool by
`task.enabled`. The reason text is `no task` or `no studio` (not "no enabled task").

### 6. What to build next

Take the next item from the plan and the board's **To Do** list; do not invent scope.

| Phase | State | Work |
| --- | --- | --- |
| P2 — Access and Options | not built | Rename Skills → Access; one permission matrix with the effective column and a "why is this off?" answer; the Data card; a crew preset as an explicit copy, never a fourth gate. Options gets theme tokens, accent, density, motion, font scale, defaults (moved from Models), About. Telegram moves to Connectors. Tests: same agent has the same tools before and after; theme values clamp; the database URL is never returned. |
| P3 — Office scene and HUD | partial (DOM shell + drawn figures) | Render the atlas, then draw the floor on canvas: camera, zoom/pan/fit, selection, keyboard, mini-map; panels for agent/studio/department/crew/desk/station; 40 agents at 60 fps; reduced-motion path; the atlas-missing fallback. The office is still a view: real numbers only, no simulation. |
| 0.42.0 — Map builder | **built and installed 2026-12-14** | `platform/office-map.mjs`, `platform/office-assets.mjs`, the map routes in `server.mjs`, the `build` mode in `ui.html`, four tests, the 0.42.0 build/install and `docs/screenshots/map-builder.png`. |
| 0.44.3 — Align model bottoms | **built and installed 2026-12-14** | Removed the floor/road top-bound exception: every measured GLB bottom now rests on the grid. A temporary packaged-app map visually checked the floor slab, Brick Kit 1×1, box, robot and wall; the live map was not changed. The Building Kit floor bounds Y=0..0.1 now rise above the grid; the Brick Kit 1×1 bounds are 0.0795 wide × 0.114 tall and retain that authored height at 0.08 units per cell. 88 tests pass. |
| 0.44.4 — Structural roles and height control | **built and installed 2026-12-14** | Five locked core layers and the initial asset role restrictions; measured GLB height control. The installed payload hashes match source; the live map was only read. |
| 0.44.5 — Draw mode and automatic top snapping | **built and installed 2026-12-14** | Drag-to-draw paints a continuous cell path with one undo step. Placed models snap to the highest lower-layer GLB top by default; “remove top snapping” returns the selected piece to grid height. Four focused map tests pass; a temporary browser check painted four boxes in one drag with 0 page errors. The installed builder also loads with the new controls. |
| 0.44.7 — Flexible layer placement | **built and installed 2026-12-14** | Floors stay on ground. All other pieces can be placed and moved to any layer; API checks pass and installed UI read-only selection showed a chair held while overhead remained active. |
| 0.44.8 — Rotate the held brush | **built and installed 2026-12-14** | Rotate the next piece with the brush-panel button or `R`. The 3D ghost, single placements and draw strokes use that rotation. |
| 0.44.17 — Watch map zoom | **built and installed 2026-12-16** | Added Watch map zoom out, zoom in, fit and wheel controls, with a 50%–300% range and visible zoom percentage. The installed UI hash matches source; a read-only Watch check changed the displayed zoom from 100% to 120%. |
| 0.44.10 — Modular Space Kit scale pass | **built, merged and installed 2026-12-14** | Restricts new palette placements to 40 Modular Space Kit assets, scales the GLBs at 4 model units per map cell, and uses one 3×3 corridor prefab. The complete manifest remains available for old maps. PR #60 merged to `main` as `bd5cf88`; the installed app responds on port 8791. |
| 0.44.9 — Eraser and kit prefabs | **built and installed 2026-12-14** | Eraser removes the top visible piece by click or drag (E). Six starter map stamps use the requested kits. One undo step restores/removes each eraser stroke or stamp; pieces remain individually editable. |
| 0.44.1 — Skinned characters | **built and installed 2026-12-14** | Every placed model is cloned with `SkeletonUtils.clone`, because `Object3D.clone` shared the source bones and left the mini-characters invisible. The vendored `utils/SkeletonUtils.js` is the sixth `/office/vendor/*` file. A temp-store room (101 pieces, 5 characters) shows the mini-characters; 88 tests pass. Installed and read back on 2026-12-14. |
| 0.44.0 — Place the 3D models | **built and installed 2026-12-14** | The map draws each placed piece from its Kenney GLB in a Three.js orthographic view at the same 30°/30° basis as the 2D click layer. `office/vendor/` holds `three.module.js`, `three.core.js`, `GLTFLoader.js`, `BufferGeometryUtils.js` and `map3d.js`; `/office/vendor/*` serves only those five names plus `utils/SkeletonUtils.js` since 0.44.1. Every piece now has `model` and `cellUnits`, and every pack has `textures`; GLBs are served as `model/gltf-binary`. Every GLB puts its bottom at `y=0`; floors and roads are no longer top-aligned; `rot` and `flip` carry into 3D. The 2D canvas is transparent and still owns the hover, selection and click hit test; if the 3D module or WebGL is missing, it paints the unchanged PNG fallback. **No preview PNG was changed**: the rejected all-floor cell-frame renders were restored. 88 tests pass; a browser check placed `building-kit/wall` and loaded its GLB. |
| 0.43.0 — Map builder update | **built and installed 2026-12-14** | Larger canvas; 8–96 sizes with a large-map warning; 1–8 named, editable, flat-capable layers; 33 categories in seven groups; the measured 30°/30° grid and flat anchoring; **all 1,646 HD renders** with the real texture atlas and a soft shadow; per-pack camera yaw (Building Kit −150°, Fantasy Town −60°, Brick Kit −45°, Prototype −30°, others +30°); 90° Building Kit floor rotation; floors centred on every layer with a seam-closing bleed (1.10 default, 1.24 for raised space panels); right-click delete; replace-on-placement; the Watch placeholder; the station plan in `docs/office-stations-plan.md`; 88 tests and browser passes. |
| Watch shell and Agent Life idea | **built and installed 2026-12-14** | Header **Watch** tab with an honest not-built placeholder; `docs/agent-life-plan.md` with six phases and safety limits; BoardHydra idea card `0cfece2f7fbd697e3c42fe0f` (`bh-3c42fe0f`). No scene, conversation, life store or XP path is built. |
| P4 — Characters, movement, stations | partial (record, creator and drawn figures) | Walk/idle/type/wait animations on the floor; station trips; the bench lounge; status mapping. A valid character round-trips through the backup; an invalid sprite is a 400; `prefers-reduced-motion` keeps the stage still. |
| P5 — Discord and webhooks | not built | Outgoing webhook with a wizard, HMAC signature, retries, delivery log and Test; then the Discord bot spike. Never an inbound port. Target release is 0.40.0 per `plan.md` §11.3. |
| P6 — Docs, screenshots, install | per release | Tour stops, the three local notes, `README.md`, `autohydra-vm/README.md`, re-shot screenshots, five version locations, build, silent install, payload check. |

0.44.0 finished the map builder's object placement: the GLB is the placed object, not a preview
image. 0.44.1 fixes the invisible skinned characters. The next work is the HUD canvas scene and the
Kenney atlas render (the map loads per office the same way), then the four station phases, then
Discord and outgoing webhooks (`plan.md` §11.3). One builder gap is still open: the item panel
rotates only `cellFrame` floors, so a wall, desk or character cannot be turned from the UI. `rot`
works in the 3D view; the room test set the back wall's angle in the page. Add that control next.
Ask the owner before you renumber the plan.

### 7. Rules you must not break

`agents.md` is canonical. This is the short version a new session must not miss; when the two
disagree, fix one of them in the same run.

- **One dashboard file.** `platform/ui.html` holds all markup, CSS and client JS; no framework, no
  build step. Use the existing `$`, `esc`, `api`, `toast` helpers and escape every interpolated user
  value. A new feature area gets its own tab; the Dashboard tab is retired and must not come back.
- **Server shape.** Handlers validate with a `valid*()` helper and throw
  `Object.assign(new Error('message'), { status: 400 })`; routes answer `{ok: true, ...}` or
  `{ok: false, error}` through `sendJson`. Any mutation of `store.data` is followed by
  `store.save()`. New state goes through the migration block at the top of `server.mjs` with a safe
  default, so an existing `platform.json` keeps working.
- **Agents.** An agent is `name + instructions + provider + model + scope (+ workspaceId) + style`,
  plus optional `category`, `skills`, `character`, `memory` and state fields. Never seed or
  auto-create an agent. Never let a character, a category, an office or a crew change what an agent
  may do.
- **The HUD is a view.** No forms that write, no fake activity, no second source of truth. Actions
  call the existing routes.
- **Loopback and secrets.** Never print, echo, log, commit or copy `.env` files, `platform/data/`,
  `secrets.json`, `connections.enc`, `vault.key.safe`, API keys or the BoardHydra key. Provider keys
  live in the vault; the BoardHydra key lives in Windows Credential Manager (`BoardHydra-AutoHydra`)
  and a temp file only.
- **Docker.** The platform may start the engine and the container; it never installs Docker or
  Ollama by itself. Only the dashboard's **Set up** buttons do, after the user confirms. Never
  `docker rm -f`, `docker volume rm` or prune without an explicit request.
- **Packaging.** After any UI or route change: bump all five version locations, `npm run dist`,
  install silently with the app closed, and verify the installed `resources/platform` payload
  before saying it is installed. Builds are unsigned on purpose.
- **Smallest change, no leftovers.** Do the asked work, nothing around it. Delete what a build or
  refactor supersedes (R15); git history and the three notes are the archive.
- **Verify honestly.** Run the narrowest real check, keep its exit status (in Git Bash, `| tail`
  returns `tail`'s status), and report what you did not check. Never weaken a test to get green.
  Do not launch the packaged GUI or drive the owner's mouse/keyboard unless asked.

### 8. Commands

```bash
# Offline suite — hermetic (fake VM, fake models, fake Claude/OpenRouter/Telegram)
node --test autohydra-vm/platform/test.mjs

# Dev server on a temp store, no Docker (use a free port; never the live store)
PLATFORM_NO_VM=1 PLATFORM_PORT=8797 PLATFORM_DATA="$(mktemp -d)" \
  node autohydra-vm/platform/server.mjs

# Build both targets
cd autohydra-vm/desktop && npm run dist && cd ../..

# Silent install (AutoHydra must be closed). Run in PowerShell from the repo root.
# $p = Start-Process -FilePath "autohydra-vm\desktop\dist\AutoHydra-Setup-<version>.exe" -ArgumentList "/S" -Wait -PassThru
# $p.ExitCode

# Prove the installed payload matches the repo
sha256sum autohydra-vm/platform/ui.html \
  "$LOCALAPPDATA/Programs/autohydra-desktop/resources/platform/ui.html"
```

The dev dashboard is <http://127.0.0.1:8797> when you pass the port above. The installed app uses
8791. Do not start two servers on the same store. At handoff 8797 and 8798 were free; 8799 is held
by another local app and 8801 by a leftover platform server from an earlier test. Check a port
before you use it, and do not assume every listener is yours.

### 9. Traps already paid for

- **The installed app can be behind the source.** Rebuild and reinstall in the same run for any UI
  change; verify the payload hash. An old copy answers 404 to new routes.
- **`| tail` hides failures** in Git Bash. Redirect to a file or check the command's own status.
- **A spawned Electron app inherits node mode.** `desktop/main.mjs` starts the platform with
  `ELECTRON_RUN_AS_NODE=1`; every desktop app the platform launches must go through `childEnv()`,
  which drops it. Never spawn one with raw `process.env`.
- **Stale X lock.** A container restart can leave `/tmp/.X1-lock`; `entrypoint.sh` clears it. The
  `_XSERVTransmkdir` warning is harmless.
- **The preview panel stamps a "Freebuff" badge** into screenshots. Shoot the dashboard headless for
  `docs/screenshots/` (wiki §8 has the Electron recipe), never through the preview.
- **A task's step budget loses to its agent's.** `runConfig()` reads `agent.maxSteps` first; raise
  the agent's value when a task needs more room.
- **`platform/package.json` vs packaging.** `platform/data/` is not packaged, but
  `platform/node_modules/` is copied separately — a new runtime dependency needs a local install and
  a rebuild.
- **The live store is shared state.** The packaged app keeps it in memory. Do not run a second
  server against it.

### 10. BoardHydra — board tracking for every run

The owner watches the work on the **AutoHydra** board (URL and id in §2), connected to this GitHub
repo so pushed commits pin themselves. Lists, in order: **To Do → Doing → Review → Waiting on you →
Blocked → Done**.
Labels: *Priority, Idea, Blocked, release, docs, needs owner, shipped, agent*.

Track every non-trivial run there (R16), as the work happens — not in one batch at the end:

1. **Before starting**, open one card per shippable step. `desc` says what done means; `checklists`
   holds the steps. A card must be judgeable without the chat log.
2. Move it to **Doing** when you start.
3. Move it to **Review** when it builds and its check passes.
4. Finish it with `PATCH /api/v1/cards/:id {dueComplete: true}` once it is installed or merged. The
   *Completed → Done* automation moves it to **Done** and clears its labels.
5. Put the tag of each finished card in the commit message. BoardHydra derives the tag as `bh-` plus
   the last 8 characters of the card id, and pins the commit to the card.

Never use `closed: true`: that archives the card and the board then looks untouched. *Waiting on
you* is only for what the owner must do (open the app, decide something); *Blocked* is for work that
cannot proceed. Keep a **To Do** backlog of known next steps, so a later run starts from the board.

The four active automations do the bookkeeping: *Completed → Done* (`card_completed` → move to Done,
clear labels), *Done means complete* (move into Done → mark complete, complete the checklist),
*Reopen → back to start* (`card_uncompleted` → To Do), and *Commit pinned → shipped* (adds the
*shipped* label). Do not hand-fix what a rule covers.

**API.** The key and its location are in the §2 table; ask the owner if it is missing. Never paste
it into chat, a commit, the store or a log. Send it as
`Authorization: Bearer <key>`, never `x-api-key` (401). The key can read `GET /api/v1/boards`,
`/api/v1/me`, `/api/v1/boards/:id`, `/api/v1/cards/:id`, update with `PATCH /api/v1/cards/:id`, and
create with `POST /api/v1/boards/:id/cards`. Lists and labels need the signed-in browser tab. Read
the board after each write and act on what came back. If the board is unreachable, do the work and
say so: a card is a report, not a gate.

**Cards now.** The eight 0.43.0 cards are **Done**: larger window `bh-f77e211b`, categories
`bh-f4e33f35`, size `bh-6af91e83`, layers `bh-5298d248`, stations plan `bh-c5ed050c`, isometric
`bh-79e18389`, placement `bh-50c028ad` and the 0.43.0 release card `bh-97cc95c1`. The 0.44.0 card
is **Done** too: `29cbd83af46cdeffedf34b57` (tag `bh-edf34b57`). The 0.44.1 card
`12aac231420127dffbb8f406` (tag `bh-dffbb8f4`) is **Done**: built, installed and checked on
2026-12-14, all checklist items complete. Held-brush rotation is implemented in 0.44.9; this run did not check its BoardHydra card state. The station plan
card is complete; the four station phase cards stay in **To Do**. The two older **Idea** cards hold the
HUD placement and a higher-resolution GLB render. The inbound listener is still
`1bc2f7a07565b55d0d1a1789` (tag `bh-0d1a1789`) in **To Do**. Read the board for current ids; do
not trust this file for them.

### 10.1 Held brush rotation (0.44.8)

The 0.44.8 rotation change is included in 0.44.9. The held brush rotate button and `R` set the
rotation used by the 2D fallback and Three.js ghost, single placement and draw strokes. Focused
source checks verified the rotated placement and undo/redo behavior.


### 10.2 Eraser and starter map prefabs (0.44.9)

The 0.44.9 installer is built and installed. The installed `ui.html`, `office/vendor/map3d.js` and
`office-map.mjs` match source; `AutoHydra.exe` reports 0.44.9. A visual check of the installed
renderer showed the empty 32×32 API Key Finders map, prefab panel and eraser control. The saved map
was not changed. The eraser removes the top visible piece by click or drag (`E` toggles it); the
previous six prefab stamps were replaced in the working tree by one 3×3 Modular Space Kit corridor
layout. The asset-fit review is authorized: only Modular Space Kit is exposed for new palette
placements for now. Preserve all pack assets and manifest records so existing maps continue to render.
### 11. Your first actions

1. Read the files in §3. Run `git status` and `git log --oneline -5`; confirm the 0.44.9 tree on
   `main` and the 17 asset packs are intact.
2. Run `node --test autohydra-vm/platform/test.mjs`. Expect 88/88. Also run
   `node autohydra-vm/platform/office/build-manifest.mjs --check`. Expect 17 packs, 1,646 pieces,
   33 categories.
3. Open the board and read **To Do**; the 0.43.0, 0.44.0 and 0.44.1 cards are done, and the rotate
   gap, the station phases and the two follow-ups are backlog.
4. If the owner asks to commit: stage code and docs only (never the three local notes, never the two
   demo PNGs), use the finished cards' `bh-` tags, and do not push. Commit `docs/handoff.md`
   separately.
5. Otherwise pick the next phase in §6, open its card, and start. Do the work completely, check it
   with the narrowest real command, update the three notes and the docs it made stale, and say
   plainly what you ran, what passed and what you could not check.
