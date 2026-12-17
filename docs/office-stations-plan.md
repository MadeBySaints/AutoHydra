# Workstations plan (after 0.43.0)

Status: **phases 1–4 built** (Stations: map data and build editor, branch `feat/office-stations`; Stations: HUD floor, branch `feat/office-stations-hud`; Stations: run claim, branch `feat/office-stations-run-claim`; Stations: interaction pass, branch `feat/office-stations-interaction`). `use_station` is a separate decision and is not built. Plan 2026-12-14.

A workstation is a piece the owner marks as a place where an agent works. The owner chooses the
piece, gives the station a name and a type, and may assign one agent. The station is part of the
office map. It is a view and a label, never a permission.

The plan follows the map-builder rules: one map per office, one map loaded at a time, and no map
data in `platform.json` or `/api/state`.

## Decisions

| Question | Decision |
| --- | --- |
| Where does station data live? | On the map item, as `item.station`. |
| A map-level station list? | No. One item holds at most one station. |
| One agent per station? | Yes, optional. An empty id means unassigned. |
| One station per agent? | Yes, in one map. The editor enforces it; a hand-edited duplicate loads and is flagged. |
| Does the server check that the agent exists? | No. An agent can be deleted after the map is saved. |
| Does a station change an agent? | No. Not scope, model, route, skills, tasks or schedule. |
| Does a run write the map? | No. A run may only carry a small `run.station` snapshot. |
| Station types? | A fixed list of eight. The type chooses a badge and a later pose, not a game effect. |
| Map format change? | One optional item field. No new top-level list and no migration from 0.43 maps. |

The station belongs on the item because the item already owns its cell, layer, scale and life.
Moving a piece keeps its station. Deleting the piece deletes its station in the same undo step. A
separate `stations` list would need a second cleanup path and could point at a missing item.

## Data shape

The example uses the 0.43 map fields (`size`, `layers`). The station code does not read `layer`, so
the builder's layer reference can be an id or an index.

```json
{
  "version": 2,
  "officeId": "office_default",
  "backdrop": "space",
  "size": 32,
  "layers": [
    { "id": "ground", "name": "Ground", "flat": true },
    { "id": "build", "name": "Build", "flat": false },
    { "id": "prop", "name": "Props", "flat": false },
    { "id": "character", "name": "Characters", "flat": false },
    { "id": "overhead", "name": "Overhead", "flat": false }
  ],
  "items": [
    {
      "id": "a1b2c3d4",
      "asset": "mini-shop/cash-register",
      "u": 16,
      "v": 12,
      "layer": "prop",
      "flip": false,
      "scale": 1,
      "station": {
        "name": "Front counter",
        "type": "counter",
        "agentId": "agent_0a1b2c3d4e5f",
        "interactive": true
      }
    }
  ]
}
```

### Station fields

| Field | Rule |
| --- | --- |
| `name` | Optional. Trimmed string, 1–40 characters. No name means "use the piece label". |
| `type` | One of `desk`, `counter`, `machine`, `forge`, `shelf`, `arcade`, `plant`, `generic`. Default `generic`. |
| `agentId` | Optional. 1–80 characters from `A-Z`, `a-z`, `0-9`, `_` and `-`. Empty or absent means unassigned. |
| `interactive` | Boolean. Default `true`. False keeps the station as a place marker only. |

There is no `x`, `y`, `layer`, `status`, `xp`, `speed`, `taskId` or `name` copy of an agent. The item
supplies the place. The agent supplies the name and status at display time.

There is no facing or look field. The renders have one light angle, so a station cannot rotate. The
assigned agent keeps its own sprite, palette and accessory.

### Validation

- `normalizeMap()` accepts an optional `station` object on an item.
- A station on a non-object is a 400. A bad type, a bad `agentId` or a name over 40 characters is a
  400. Unknown fields drop. An empty `name` or `agentId` is removed.
- The server does not check that the agent exists or that it belongs to this office. Both can change
  while the map waits on disk. A stale id is a display problem, not a broken map.
- Two stations may name the same agent in a hand-edited file. The server accepts it. The builder
  refuses a second assignment and offers to move the agent. The HUD marks the duplicate.
- A station may sit on any layer, including ground and overhead. No layer rule is added.
- The item cap (11,216) is the station cap. A bad station fails the whole save, like a bad item.

### Migration

A 0.43 map has no `station` field. It loads with no stations. The version does not change. A map
that carries a station still has the same shape, so every old reader that drops unknown item fields
would drop the station on its next save. The app and the map file must ship together, as they do
today.

## Build mode

### Make a station

1. Select a placed piece. The item bar gets a **station** button.
2. With no station, the button reads **make workstation**. It opens the station editor.
3. With a station, the button reads **station: Front counter**. It opens the same editor.

The editor is a small dialog (`#station-modal`), like the character editor. It has:

- **name**: text, 40 characters, placeholder is the piece label.
- **type**: the eight types, with the current one selected.
- **agent**: a select. The first group is agents in this office (studio agents plus machine-wide
  agents). Agents in other offices are not listed, because the HUD is office-scoped.
- **interact with this station**: a checkbox, on by default.
- **clear station** (keeps the piece), **cancel** and **save**.

The dialog follows the dashboard rule: Escape, its cancel button and a backdrop press close it. A
drag that starts inside does not close it.

### Badge and hover

- A station draws a small badge at the top-right of its piece: a 14 px rounded square with a border.
- Assigned is cyan. Unassigned is grey. Interactive gets a small dot. The badge draws after every
  piece, so a wall cannot hide it.
- The selected and hovered station show its name in a small label above the piece.
- **preview** hides station badges and labels, because preview is for a clean look.

### Agent choices

The select lists office agents first, then machine-wide agents, under one heading per group. It
shows an agent's name and studio. It never shows a key, a model or a schedule.

If the chosen agent already owns another station, the dialog says **already at <name>** and offers
**move here**. Save clears the old station's `agentId` and writes the new one in one undo step.

### Edits and saving

- Each station save is one undo snapshot. Label, type, agent and interact changes use the same path
  as flip, scale and layer. An agent change does not touch the agent record.
- The 900 ms autosave and office-switch flush are unchanged. Moving, flipping, scaling or changing
  the layer keeps the station.
- Deleting an item with a station asks **delete this piece and its workstation?** and removes both.
- **clear** removes stations with their items and says how many. A size shrink counts the stations
  it cuts; undo restores them with their items.

## HUD

The HUD is still the 0.43 floor. This phase adds the map as its ground.

### Loading

- The HUD reuses the client's one map document. If the open office already has a map, the HUD uses
  it. If not, the HUD fetches the active office map once.
- No polling. The 2 s state poll never re-fetches the map and never rebuilds the floor. Switching
  office drops the old document and loads the new one; one map stays loaded.
- The HUD never saves on load, render or poll. Explicit owner actions in the station panel (edit station, assign agent, clear agent, use this station) save through the builder's normal map save path.

### An agent with a station

- The agent's token draws at its station's cell instead of its desk row position.
- The status ring still shows the real status. A live run shows working, idle shows idle, offline is
  dimmed. The station does not make work, pause work or change the sprite, palette or accessory.
- Clicking the token opens the existing agent panel, with one added **station** fact and an
  **open station** button.
- Clicking the station badge opens a station panel: name, type, the assigned agent, the interaction
  state, **edit station** and **clear agent**.

An agent without a station stays where the HUD puts it today. A station is an override, not a new
layout system.

### Unassigned and broken stations

- An unassigned station shows the grey badge and no token. Its panel offers **assign agent**.
- If the agent is deleted, the badge turns amber and the panel says **agent missing**. The HUD
  offers **clear agent** and **assign another**. It never rewrites the map on load.
- If the agent moved to another office, the panel says **agent in another office** and draws no
  token. The assignment stays until the owner changes it.
- If the item is gone, there is no station and no token; the agent falls back. If two stations name
  one agent, the first in draw order wins and draws the token. The other panel says **also assigned
  here** and offers **use this station**, which clears the other assignment after a confirm.

The HUD draws only the active office's map and only agents in that office view. A station in
another office never leaks into the current floor.

## Work and run hooks

### Phase 1: visual only

The build badge and the station panel exist. No run, task or agent record changes. This phase proves
the data and the editor.

### Phase 3: a run claims its station

When a run starts, the platform may snapshot the agent's station onto the run:

```json
"station": {
  "officeId": "office_default",
  "itemId": "a1b2c3d4",
  "name": "Front counter",
  "type": "counter",
  "interactive": true,
  "claimedAt": "2026-12-15T09:00:00.000Z"
}
```

- The claim happens once in `startRun()`, not on every step, so manual, scheduled, chain and CLI runs
  share it. The run's agent must be assigned in the run's office map. A workspace run uses its
  studio's office; a machine-wide run has no studio office and uses the active office at start,
  falling back to the first office. The platform reads through `mapStore`; one read per start may
  replace the cache entry, with one map still in memory and the client's own document intact.
- A missing map, a corrupt map, no station, a duplicate assignment or an unreadable file gives no
  claim. The run continues with one log line.
- The claim writes neither the map nor the agent. It changes no task, schedule, scope, provider or model.
- If the owner edits or deletes the station during the run, the run keeps its snapshot. The HUD uses
  the snapshot name for the label and the current map for the position; if the item is deleted, the
  HUD falls back to the agent's normal place. The run detail shows the snapshot line.
- `/api/state` carries `run.station` (only the small six-field snapshot, or null), never the map or
  item list. Two runs of one agent may both carry the same station; a claim is not a lock.

### Phase 4: interaction (optional)

The visual interaction is safe and needs no tool:

- When an interactive station's agent has a live run, the HUD may show a short, looping work pose
  for the station type. With `interactive: false`, the token stands still.
- A station animation must not imply work that is not happening. Use it only while the run is
  active. Stop it when the run ends or the agent goes offline.
- Respect `prefers-reduced-motion`: no loop, or a static pose.

Phase 4 is implemented in `ui.html`: `STATION_GLYPHS` holds the eight badge glyph paths (drawn by
`mbDrawStationGlyph()` in builder badges and as inline SVG in HUD badges) and `STATION_POSES` maps
each type to its pose key, label, CSS animation name and duration (`write`, `serve`, `operate`,
`hammer`, `sort`, `play`, `tend`, `idle`). `hudStationWorkPose()` gives a non-interactive station
no pose; otherwise the HUD token draws the type's static pose (arm pose plus `drawWorkTool()`) and
gets the `working` class only when the agent's status is `running`. A token carries the mapped
animation name and duration to one CSS rule, and the station panel shows the pose label (or
**stands still** for `interactive: false`). Queued, waiting, asking, offline and ended runs keep the
static pose; a non-interactive token stands still. The CSS loop animates only the avatar while
`working`, and `prefers-reduced-motion: reduce` disables the loop while keeping the static pose. The
isolated headless Edge pass covered all eight glyphs and poses, all eight running animations,
non-interactive still, reduced motion, ending runs, builder mode and 200-station overlay paint
(median 5.7 ms synchronous paint, under one 16 ms frame); `office-stations.test.mjs` covers the
maps, fallbacks, keyframe names and `hudStationWorkPose()`.

A `use_station` model tool is a separate decision and is **not** part of phase 4 by default. If the
owner asks for it later:

- It is read-only: it returns the station name, type and interaction state, and writes only
  `run.station.usedAt` and a count on the run. It is allowed only with a claim and `interactive`.
- It grants no file, shell, network, map write, schedule or task power and does not start a run.
- It goes through the tool registry and skill gate, owned by a new **station** skill or an existing
  read-only skill. No tool is added outside `toolAllowed()`.
- No side effect means no approval. If it ever gains one, it needs the usual approval and danger policy.

A run may not move an agent, claim another agent's station, change the map, assign a station, edit a
task, alter a schedule or change an agent's scope or model. The map is read-only to every run.

## Station types

| Type | Piece families | Badge | Later pose |
| --- | --- | --- | --- |
| `desk` | desks, tables, office furniture | small desk | sit and write |
| `counter` | shop counters, bars, service windows | small counter | stand and serve |
| `machine` | factory machines, conveyors, terminals | gear | operate |
| `forge` | anvils, furnaces, workshops | hammer | hammer |
| `shelf` | shelves, crates, storage, stock | box | sort stock |
| `arcade` | arcade cabinets, games, stages | joystick | play |
| `plant` | trees, plants, gardens, farms | leaf | tend |
| `generic` | anything else | dot | idle at the piece |

The editor suggests a type from the piece's 0.43 category. The owner can override it. A type changes
only the badge and the later pose, never pay, speed, tokens, XP, task time, success chance or any
other number.

## Failure cases

| Case | Result |
| --- | --- |
| Agent deleted | Station stays. Amber badge, **agent missing**, no token. Owner clears or reassigns. No automatic map write. |
| Agent moved to another office | Station stays. Panel says **agent in another office**. No token in this office. |
| Item deleted | Station goes with it after a confirm. One undo step. |
| Item moved | Station moves with the cell. The HUD redraws at the new cell. |
| Item sent to another layer | Station stays. The badge still draws above every piece. |
| Station on the ground layer | Allowed. The agent stands on that cell. No special case. |
| Two stations, one agent | The editor refuses the second and offers **move here**. A hand-edited duplicate loads; the first in draw order wins and the second is flagged. |
| Map size shrink | The confirm counts the stations that will be cut. They go with their items. Undo restores them. |
| Office switch | Save, unload, load the other map. No station from the old office is drawn. |
| Corrupt map | Same 500 and `.corrupt-*` copy as today. No partial station restore. |
| 11,216 stations | One badge per item, drawn only for visible pieces. No new network call. The HUD still draws one token per agent. |
| Station deleted mid-run | The run keeps its snapshot. The HUD falls back to the agent's normal place. |
| Agent has two live runs | Both may claim the station. The HUD shows both runs on the agent panel. No lock. |

## Tests and acceptance

### Server and map store

- Station round-trip; no station and an empty station normalize cleanly; unknown fields drop.
- Bad type, bad agent id, a name over 40 and a non-boolean `interactive` are 400s.
- A 0.43 map loads and saves unchanged; item delete removes the station; item move keeps it.
- Two stations with one agent round-trip; state still has no map; a size shrink cuts stations with their items.

### Build mode (browser, temp store)

- Make, name, type, assign, toggle, clear, undo, redo, save and reload a station.
- A station on ground and on a wall sits on the right cell with its badge on top.
- Move and layer-change keep the station; delete asks first; shrink names the stations it cuts.
- Office switch and back keeps each map's stations; the state poll does not rebuild the dialog.
- No console errors.

### HUD and run claim

- An agent with a station draws there; an agent without one keeps its old place; the ring is real.
- Badge and token open their own panels; a deleted agent shows **agent missing** with no token or map write.
- A deleted item, another-office agent and a duplicate assignment each fall back without a crash.
- A manual and a scheduled run each get one snapshot; no station, missing map or corrupt map means no claim and the run continues.
- The claim writes neither map nor agent; a later station edit does not change the snapshot; state has no map.

### Performance

- 200 stations paint in the same frame as none. Measure, do not assume.
- The HUD fetches the map once per office, not once per poll. A run start adds one read, not one per step.

## Delivery

Four cards, in order. Each card is one shippable step.

Phase 1 is implemented: optional `item.station` (`name?`, `type`, `agentId?`, `interactive`) is validated by `normalizeMap()` and covered by `platform/office-stations.test.mjs`; the builder has the station dialog and item-bar button, badges and selected/hover labels, the one-agent **move here** rule, and confirmations for delete, clear and shrink. Phase 2 is implemented: the HUD reuses the one client map document, fetches the active office map once on demand without polling or map writes on load, draws a persistent map ground with station badges and agent tokens at their station cells with the real status ring, moves stationed agents off desk rows, and adds the station panel, agent-panel station link and unassigned, missing, other-office, duplicate and deleted-item fallbacks. `stationForAgent()` tests and the isolated browser HUD pass cover the card. Phase 3 is implemented: `stationClaimForAgent()` validates and builds the six-field snapshot, `startRun()` resolves it once through `mapStore` with one log line and safe guards for missing, corrupt, absent and duplicate stations, `/api/state` summaries and run detail carry it, and the HUD uses the snapshot name with the current map position. `office-stations.test.mjs` and `office-run-claim.test.mjs` plus the isolated browser pass cover the card. Phase 4 is implemented: `STATION_GLYPHS` and `STATION_POSES` drive type glyphs on builder and HUD badges and the token work poses, the `working` loop runs only for a `running` interactive station, reduced motion keeps the static pose, and the 200-station HUD overlay paint measures under one 16 ms frame; `office-stations.test.mjs` and the isolated browser pass cover it. `use_station` remains a separate decision and is not built.

### 1. Stations: map data and build editor

Done means the owner can mark a placed piece, name it, choose a type, assign an office agent, toggle
interaction, clear it, undo it and reload it. No HUD or run code changes yet.

- Add `station` to the item shape and `normalizeMap()`.
- Add the station dialog, item-bar button, badge and hover label.
- Apply the one-agent rule with **move here**.
- Cover delete, move, layer change, undo, autosave, shrink and tests.

### 2. Stations: HUD floor

Done means the HUD loads the active office map once, draws a token at each station and handles
missing, moved and duplicate agents without writing the map.

- Reuse the one map document; fetch on demand; never poll it.
- Add the station panel, the agent-panel link and the fallbacks.
- Add a pure `stationForAgent(map, agentId)` test and a browser pass.

### 3. Stations: run claim

Done means a run carries one small `run.station` snapshot, a bad map never fails the run, and
nothing writes the map or the agent.

- Resolve the agent's office and station in `startRun()`.
- Guard read, parse and no-station cases with one log line.
- Show the snapshot on the run detail and in `/api/state`.
- Prove no map or agent write; update the map plan and the handoff.

### 4. Stations: interaction pass

Done means an interactive station shows a type-based work pose during a live run, respects reduced
motion and looks right with 200 stations. `use_station` is a separate decision after this card.

- Add the eight badge glyphs and the pose map.
- Animate only during a live run and only when `interactive` is true.
- Respect `prefers-reduced-motion`; measure the 200-station frame.
- Shoot one HUD screenshot and update the docs.

## Not in this plan

- Gameplay effects: pay, output, resources, XP, speed or success chance.
- Pathfinding, agents walking between stations, stations with stock, shifts or queues.
- More than one agent per station or one agent with several active stations.
- A station marketplace, downloaded station types or station export between offices.
- A `use_station` tool in 0.43.0. It needs its own card and a skill decision.
