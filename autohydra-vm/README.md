# AutoHydra — a virtual computer you can watch and automate

A real Linux desktop in a container: Debian + XFCE at 1440×900, with Chromium, a terminal,
Thunar and the usual desktop apps. You watch it in the AutoHydra desktop window (a browser
URL still works too); an agent (or a script) drives it with screenshots, mouse, keyboard and
a shell.

On top of it sits AutoHydra, a small automation platform that opens on your **World**: you build the
world one piece at a time around an **Architect** — the main agent, with a soul and goals taken
from your aim. Behind it are agents with their own model and scope, workspaces with read-only
reference directories, durable runs with a step log, a scheduler, connectors and outgoing webhooks,
and a choice of model — local Ollama, llama.cpp, Claude, OpenRouter, any OpenAI-compatible
endpoint, or the Codex and OpenCode CLIs. The desktop itself needs no account; cloud providers are
optional.

> **Name:** AutoHydra is the product name. All application identifiers are `autohydra-vm`
> (folder, image, container, volume), the `autohydra_vm` MCP server and the `vm_*` tools.

```
┌─ your Windows machine ─────────────────────────────┐
│  app/browser ─► 127.0.0.1:8790  (viewer, starts VNC) │
│  agent    ──► 127.0.0.1:8790  (HTTP control API)    │
│                    │ docker exec                    │
│  ┌─ container: autohydra-vm ───────────────────────┐  │
│  │ Xvfb :1 → XFCE (x11vnc/noVNC on demand)        │  │
│  │ xdotool · ImageMagick · bash · chromium       │  │
│  └───────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────┘
```

## Desktop app

Open the `AutoHydra` shortcut on your Desktop, or `AutoHydra.cmd` in the project root, to run the
dashboard in a native window. The desktop shell starts the VM control API and the platform on
loopback if they are not already running, and stops only the services it started when you close
it. Links to the virtual desktop open in a second app window instead of a browser tab.

Every service binds `127.0.0.1` and requires a per-launch random token (`x-autohydra-token`):
the dashboard and platform use `ui`, the platform calls the VM control API with `vm`, and
narrower tokens exist for the CLI, external MCP clients and one-off delegated runs. The desktop
shell creates the tokens, passes them to its two services over stdin (never in argv, the
environment or on disk when it manages them), and picks a
free loopback port near 8790/8791 when the preferred one is busy. The chosen ports are written to
`service-ports.json` in the data folder; the CLI and MCP server read that file, and
`PLATFORM_PORT` / `VM_API_URL` override them. When a service is started by hand from source, the
tokens come from `local-auth.json` in the platform data folder instead.

If the window reports that a service is not answering, development logs are in
`autohydra-vm/desktop/logs/`; a packaged build logs to `%APPDATA%\AutoHydra\logs`. The browser URLs
below still work when `start.sh` is running.

## Build for testing

From the project root:

```bat
build-desktop.cmd
```

This builds the portable `autohydra-vm/desktop/dist/AutoHydra.exe` and the per-user installer
`autohydra-vm/desktop/dist/AutoHydra-Setup-<version>.exe`, runs that installer silently (closing a
running copy), and points the `AutoHydra` shortcut on the Desktop and in the project folder at the
installed app. Rebuild after each finished section, then open the shortcut. The packaged app keeps its state in `%APPDATA%\AutoHydra\data` and its default
workspaces in `Documents\AutoHydra\workspaces`; the development data and secrets under
`autohydra-vm/platform/data` are not packaged.

The equivalent commands are `npm run dist` (portable executable) and `npm run pack` (unpacked
directory for faster inspection) inside `autohydra-vm/desktop`.

## Tray and quitting

Closing the window hides the desktop app in the system tray, so scheduled tasks keep running. Quit
from the tray icon's menu, or choose **Settings → General → Desktop app → Shut down** to quit on
close. Scripts
quit a running copy with `AutoHydra.exe --quit` (pass the same `--user-data-dir` if it was started
with one); the command returns at once, so wait for the running process to exit. With nothing
running it does nothing.

Quitting also stops the `autohydra-vm` container (`docker stop -t 5 autohydra-vm`), so a closed app
never leaves the VM running; the next launch starts it again. If the app ends without a clean quit
(End task, `taskkill`, a crash), a hidden Windows watchdog (`platform/vm-watchdog.mjs` +
`vm-watchdog.ps1`) outlives the app and stops the container as soon as the app process is gone.
Its log is `vm-watchdog.log` in the data folder. Launches that do not manage the VM
(`PLATFORM_AUTOSTART_DOCKER=0`, `PLATFORM_NO_VM=1`, tests) never stop the container and never arm
the watchdog.

## Start

Docker Desktop must be running.

```bash
bash autohydra-vm/start.sh
```

Run the platform without the desktop (no Docker, maximum RAM/VRAM for a local model):

```bash
bash autohydra-vm/start.sh --no-vm
```

First run builds the image (a few minutes, ~2 GB). After that it starts the container and
the control API on `127.0.0.1:8790`. The live viewer is lazy: `x11vnc` and `websockify`
start when you first open the viewer page and then stay available until the container stops.
The noVNC bell is muted.

- Viewer: <http://127.0.0.1:8790> (starts noVNC on first open, shows the screen)
- Every request needs a token header. In a browser, run `./hydra open` once to sign in with a
  one-time code and the UI token. From source, `autohydra-vm/platform/data/local-auth.json` holds
  the `ui` and `vm` tokens; the VM control API also accepts
  `vm-client.token` in the same folder (desktop tools only). For the packaged app the data folder is
  `%APPDATA%\AutoHydra\data`; its full `ui` and `vm` tokens are passed to the services over stdin
  at each launch and are not written to disk.
- Direct noVNC: <http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale&bell=off>
  (available after the viewer page has started it once)

Stop the container with `docker stop autohydra-vm`; start it again with `docker start autohydra-vm`
(the API process is separate). Stopping the platform started by `start.sh` (Ctrl+C, closing its
window) also stops the container; a hard kill on Windows is caught by the watchdog, and SIGINT /
SIGTERM / SIGHUP do the same on other systems. `--no-vm` never touches the container. The
desktop's home directory lives in the `autohydra-vm-home`
volume, so files survive restarts. `docker rm -f autohydra-vm` replaces the container;
`docker volume rm autohydra-vm-home` wipes the disk.

## HTTP control API

Every route is bound to loopback and needs a per-launch token in `x-autohydra-token`. The `ui`
and `vm` tokens can use every route; a `tools` token (such as `vm-client.token` or a per-run grant)
can call only the desktop routes below. Unauthenticated and cross-origin requests are refused with
401/403. The viewer page is protected by a per-launch VNC password.

| Method | Path | Body | What it does |
| --- | --- | --- | --- |
| GET | `/health` | – | container + noVNC status, viewer URL |
| GET | `/screenshot.png?width=1024` | – | PNG of the whole screen |
| POST | `/click` | `{x, y, button?, click_count?}` | move pointer and click |
| POST | `/type` | `{text, press_enter?}` | type real key events |
| POST | `/key` | `{keys: "ctrl+l"}` | press a key or chord |
| POST | `/scroll` | `{amount, x?, y?}` | mouse wheel; negative scrolls up |
| POST | `/open` | `{url}` | open a URL in Chromium |
| POST | `/shell` | `{command, timeout_seconds?}` | `bash -lc` inside the VM |

Example — open a page and take a look:

```bash
TOKEN="$(cat autohydra-vm/platform/data/vm-client.token)"
curl -s -X POST 127.0.0.1:8790/open -H "x-autohydra-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'
curl -s -H "x-autohydra-token: $TOKEN" 127.0.0.1:8790/screenshot.png -o shot.png
```

`/shell` runs as user `autohydra`, who has passwordless sudo, so `sudo apt-get install …`
works. The VM has no host mounts and no access to the workspace.

## MCP tools (Freebuff drives it)

`autohydra-vm` is registered in `.agents/mcp.json`. Tools:

| Tool | Use |
| --- | --- |
| `vm_status` | is it up, where to watch it |
| `vm_screenshot` | see the screen before acting |
| `vm_click` / `vm_type` / `vm_key` / `vm_scroll` | real input |
| `vm_shell` | files, packages, CLI tools |
| `vm_open` | launch a URL in Chromium |

The MCP server is a thin client of the control API, so the API must be running
(`start.sh` runs it in the foreground). It reads `VM_API_URL`, the desktop-tools token from
`vm-client.token` in the platform data folder (`PLATFORM_DATA`, or `%APPDATA%\AutoHydra\data`),
and `service-ports.json` when the desktop app picked another port.

Typical loop: `vm_status` → `vm_screenshot` → `vm_click` on what you saw → `vm_type` →
`vm_screenshot` again to confirm.

Agents work in one coordinate space: `vm_screenshot` is always 1280×800, and the `x`/`y` given to
`vm_click` and `vm_scroll` are pixels of that image (the tools map them to the 1440×900 display).
The same holds for the platform's own `screenshot` and `click` tools. The HTTP control API above
is not scaled: it takes desktop pixels.

## Platform (agents, workspaces, tasks, runs)

`start.sh` also launches the control plane at <http://127.0.0.1:8791>. Like the control API it is
loopback-only and token-gated; the dashboard is served at `/`, and `./hydra open` signs a browser
in. The desktop app picks free loopback ports when 8790/8791 are busy and records them in
`service-ports.json`; `PLATFORM_PORT` and `VM_API_URL` override the defaults.

The dashboard has seven top tabs — **World** first, then **Office**, **Agents**, **Tasks**,
**Activity**, **Models** and **Settings** — and each tab with more than one job shows its sub-views
under the header. **World** is the landing tab: the Architect, the aim and the pieces of the world
(see [The World and the Architect](#the-world-and-the-architect)).

An **agent** is a name + instructions + model + scope. A **task** is a goal that runs as an
agent. A **workspace** is a real host directory; agents see it as `/workspace` (writable) plus
any number of `/context/<name>` read-only directories.

A **run** records one step per tool call. A read step logs one line — `read file: <path>` with its
line and character count — and never the file's text, so the log stays readable. The model still
receives the whole file; every other tool keeps its output in the log.

### Office, Watch and the map builder

**Office** has four views: **HUD**, **Watch**, **Build** and **Setup**. **HUD** is
the real floor view; **Setup** edits the office → studio → department → crew tree. **Build** edits
one map per office with the vendored Three.js renderer (`/office/vendor/map3d.js` and its import
map): pick a backdrop and a size of 16–64 cells (or a custom 8–96), then place 3D models from the
Kenney GLB packs in `MB_ISOMETRIC_PACKS` (**Mini Shop**, **Mini Characters**, **Mini Arcade**,
**Survival Kit**, **Space Station Kit**, **Blocky Characters**, **KayKit Adventurers**, **Animated
Protagonists**) at Kenney's 30°/30° isometric camera, plus the legacy top-down sprite pieces marked
`topDown`. A transparent 2D canvas handles pointer hit tests and selection. Pieces live on five
permanent layers (ground, walls, props, character, overhead) and up to eight extra named layers;
floors stay on **ground**. **freehand**, **line**, **box** and **eraser** paint pieces; **select**
moves, copies and pastes tiles and saves room templates in the browser profile; **autotiles**
authors 3×3 patterns with alternating sprites and shape variants; **place on top** stacks a piece
over an occupied cell. Right-click deletes, undo and redo cover each edit, and only the open
office's map is loaded. Maps are files in `platform/data/maps/<officeId>.json`; a map is never a
field in `platform.json` or `/api/state`. `GET /api/office/assets` returns the 2,848-piece catalogue
(26 packs: 20 GLB kits and six top-down sprite packs), `GET|PUT|DELETE /api/offices/:id/map` reads,
saves and clears one map, and `GET /office/packs/<path>` serves a manifest-named PNG, GLB or
texture only when `platform/office/packs/manifest.json` names that exact path. See
`docs/map-builder-plan.md`; the workstation design is `docs/office-stations-plan.md`.

**Watch** is the living view over the same map. Summon up to 64 agents of the office and place
them on cells; each figure wears the agent's chosen 3D character and shows its real run status.
Idle placed agents walk the walkable floor (four-neighbour paths, stations as destinations only)
and meet; **Still room**, **Pause life** and `prefers-reduced-motion` stop the motion. **Allow life
conversations** turns on short chats between two idle summoned agents: scripted by default, or
written by a configured local model under per-office caps (turns, interval, daily tokens and the
run-concurrency limit). The transcript panel keeps the newest lines with an agent filter and clear
controls; the conversation prompt sees only display name, category, mood and up to two public
moments, never instructions, memory, session, task or run output. **Allow Agent Life brainstorming**
lets the local model propose project ideas from bounded, sanitized work-log summaries into a review
queue; accepting an idea never starts a run. Life state is one file per office,
`platform/data/life/<officeId>.json`: not in `/api/state`, not in agent backups, and it never changes
a task, run, agent or work record. The **Agent Lives** card under those panels is the separate
acting layer (see [Agent Lives](#agent-lives)).

A placed piece can also be marked as a **workstation**. Select it and press **make workstation** in
the item bar to set a name, a type (desk, counter, machine, forge, shelf, arcade, plant or generic),
an agent and whether it is interactive. One agent may own one station per map; choosing an agent
already assigned elsewhere offers **move here**. The station is stored as an optional `station`
field on the map item (never in `platform.json` or `/api/state`), moves and changes layer, flip or
scale with the piece, and is removed with the piece after a confirmation. Assigned stations draw a
cyan badge, unassigned ones grey, with the station type's glyph and a dot when interactive; badges
and labels are hidden in preview.

The HUD reuses that one loaded map document, fetches the active office map once on demand, and
draws it as the floor's persistent map ground. An agent with a station draws its token at the
station cell instead of its desk row, with the real status ring; an agent without one keeps its
desk token. Clicking a token opens the agent panel with a **station** fact and **open station**;
clicking a station badge opens the station panel with its name, type, agent state, interaction, pose
label, **edit station** and **clear agent**. Unassigned stations are grey and offer **assign agent**; a
deleted agent shows an amber **agent missing** badge with no token; an agent in another office
shows **agent in another office**; and a duplicate shows **also assigned here** with **use this
station** after a confirm. The HUD never writes the map on load or poll; explicit panel actions
save through the map builder's normal path.

Each HUD station badge carries the same eight type glyphs, and an interactive station's token shows
its type's work pose: a small hand tool plus a short loop only while its agent has a `running` run
(write at a desk, serve at a counter, operate a machine, hammer, sort stock, play, tend or idle at
the piece). `interactive: false` keeps the token still. The loop stops when the run ends, queues or
waits for the owner, or the agent goes offline; `prefers-reduced-motion` keeps the static pose
without the loop. Two hundred station badges rebuild and paint in the HUD map overlay in about
5.7 ms (measured synchronous paint in headless Edge, under one 16 ms frame).

When a run starts, the platform reads the run's office map once and snapshots the agent's assigned
station on the run as a small `run.station` object (`officeId`, `itemId`, `name`, `type`,
`interactive`, `claimedAt`). A missing or corrupt map, no station, a duplicate assignment or an
unreadable file gives no claim and the run still continues with one log line. The claim writes
neither the map nor the agent. The run detail shows the snapshot line, and the HUD uses the
snapshot name for the label while taking the position from the current map item. Tests are in
`platform/office-stations.test.mjs` and `platform/office-run-claim.test.mjs`.

### Agent Lives

**Agent Lives** is the opt-in acting layer for one agent, shown as the **Agent Lives** card in
**Office → Watch**. It keeps one record per agent in `platform/data/lives/<agentId>.json`
(`version: 1`): `enabled`, `paused`, `mode`, `bio`, up to 10 `goals` (`title`, `cadenceMinutes`
60–1440, `enabled`, plus server-owned `lastRunAt`, `lastRunId` and `nextRunAt`), up to 40
`memories` (240 characters each, 8000 in total), a server-owned `journal` (newest 200 lines, 280
characters each), `allowedTools` (up to 24 names), `quietHours`, `budgets` (`dailyRuns` 1–48,
`dailyTokens` 1000–500000, `dailyOutbound` 0–100), `usage` (UTC day, runs, tokens, outbound),
`backoff` and run stamps. It is not in `platform.json`, `/api/state`, `/api/export/agents` or the
platform export, and no other agent's prompt reads it. The dashboard reads and edits it
through `GET /api/lives`, `GET|PUT|DELETE /api/agents/:id/life` and
`POST /api/agents/:id/life/run`. A missing file is a default (disabled) record; an unreadable or
unknown-version file is copied to `<id>.json.corrupt-<stamp>` (one copy per distinct bad content)
and reported, never silently reset.

Modes: `draft` (default; no automatic runs, **run now** starts one), `assist` (due goals start
automatically, with the ordinary approvals) and `autonomous` (due goals start automatically; tool
names in `allowedTools` skip ordinary *Ask me* and taint approvals for life runs, capped by
`dailyOutbound`; `block` / *Never* permissions and the danger policy still refuse or ask, and
`ask_user` is unchanged). A due goal creates a hidden one-shot task (`oneshot: true`,
`enabled: false`, `everyMinutes: 0`) with the goal text from `lifePrompt()` and calls
`startRun(task, 'life', leash, null, { life })`. The trigger is `life` and the run is a normal run
in the activity log with the agent's own model, scope, skills and permissions; the leash is 15
minutes and the remaining daily token budget. `run.life` carries `{agentId, goalId, goalTitle,
manual}`; the hidden task is removed when the run ends and the life record is updated with the
usage, goal stamps, backoff and journal lines. A life run is the agent's own time: it does not
touch the work record (no work XP, no lifetime stats and no work session entry) and does not
count toward the agent's work `dailyTokens` cap or `spendTokensToday`. Clearing a life stays
cleared: a run that ends later writes nothing back into a new record.

Automatic runs need the automation switch on, the emergency stop off, the life enabled and not
paused, mode `assist` or `autonomous`, the agent idle (no active or queued run), outside
`quietHours` (local time, an overnight window wraps), backoff clear and under both daily budgets;
a 15-second tick checks. A `failed` or `capped` life run waits 15 minutes, then 1 hour, then 4
hours; three in a row set `paused: true` with a journal line, and `cancelled` runs do not count.
A manual **run now** (`POST /api/agents/:id/life/run`) is owner-present: the automation switch
and the emergency stop do not block it, but every approval still applies. Deleting an agent
removes its life file, and boot prune removes files for agents that no longer exist (not after a
degraded-store recovery). The life prompt (≤ 6000 characters) adds the bio, enabled goal titles,
memories and the last 12 journal lines, and asks the agent to call `journal_note` (`note` ≤ 280,
optional `remember` ≤ 240) before it finishes. `journal_note` is added only to life runs' tool
list — not to `TOOLS` or any skill station — and its executor writes to the life record only.
Life runs need a tool-loop route (Local LLM, llama.cpp, Claude, OpenRouter or OpenAI-compatible);
Codex and OpenCode agents run their own CLI and are refused. Agent Lives v1 has no email or
mailbox connector, no public diary or persona and no multi-agent life task.

### The World and the Architect

The World pivot makes the **World tab** the home of the dashboard (`#view-world`, the first entry
in `NAV`; the app opens with `setView('world')`). It is a view over the live records plus two
small pieces of store state:

- `store.data.world` in `platform.json`: `{name, aim, architectId, workspaceId, createdAt,
  updatedAt}`. One world per install. The boot migration runs `normalizeWorld()` (forgiving read:
  bad shapes become the default, ids of missing agents or workspaces are dropped); `PATCH
  /api/world` validates with `validWorld()` (name 1–80 characters when given, aim ≤ 600,
  `architectId` and `workspaceId` must exist; `""` clears); adopting an agent takes its studio when
  the world has no workspace yet. `GET /api/state` includes `world`; the reduced CLI state does not.
- `agent.soul` on the agent: optional `{purpose, values, voice, boundaries, updatedAt}` — purpose
  1–400 characters (required when a soul is set), up to 8 values of 60 characters, voice ≤ 200,
  boundaries ≤ 400. `validAgent()` runs `validSoul()` (`null` clears; an omitted field keeps the
  existing soul and its timestamp; a changed soul gets a new `updatedAt`). The agent backup carries
  `soul` when set and validates it on import; an old backup without one imports unchanged.

Pieces are derived, never stored: agents (beings), offices and workspaces (places), tasks, runs and
OUTBOX files (work), and the Architect's Agent Lives journal and memories (the chronicle). Deleting
an agent, office or task changes the World tab immediately.

**Routes.** `GET /api/world` answers `{ok, world, architect}` (the agent object or `null`; never
its life record — use `/api/agents/:id/life`). `PATCH /api/world` takes `{name?, aim?, architectId?,
workspaceId?}` and answers `{ok, world}`; a Codex or OpenCode agent is refused as `architectId`
(400, the same rule as the creator). `POST /api/world/architect` is the Architect Creator's one
save: `{world: {name, aim}, agent: {name, soul, provider, model, ...}, autonomy: {mode}}`, with
`mode` one of `draft`, `assist` or `autonomous` (omitted = `draft`; the creator sends `assist` by
default). It answers 201 `{ok, world, agent, life, workspace}`, 409 when the world already has an
Architect, and 400 naming the bad field. On success it:

1. resolves the studio — the agent's `workspaceId`, the world's, the active studio, or a new studio
   named after the world through the same record helper as `POST /api/workspaces`;
2. defaults the Architect's skills to `files`, `web`, `memory`, `ask`, `deliver`, `runs`, `tasks`,
   `studio`, `plan`, `notes`, `budget` and `schedule` (filtered by the live skill registry);
3. refuses `codex` and `opencode` (the Architect needs a tool-loop route);
4. creates the agent with the soul and a fresh `updatedAt`, writes `world.architectId` and
   `world.workspaceId`, and seeds Agent Lives through `livesStore.save()`: `enabled: true` in every
   mode (`canAutoRun` refuses `draft`, so nothing runs on its own while **Run now** and chat work),
   the chosen mode, `bio` = the soul's purpose, one enabled goal made from the aim
   (`goalFromAim()`, ≤ 120 characters, cadence 240 minutes) and `allowedTools: ["create_task"]` in
   `autonomous` (plus `permissions.assign_tasks = "auto"` for that mode);
5. sets `settings.firstRun = {done: true, workspaceId}`, saves the store once and fires
   `agent.hired`. If seeding Agent Lives throws, the agent, world and a studio created by the call
   are rolled back, so no half-built world is saved. `DELETE /api/agents/:id` clears
   `world.architectId` when that agent was the Architect; the world, its aim and its other pieces
   stay.

**Soul and world in the prompt.** `buildSystemPrompt({soul, world})` in `operator.mjs` adds
`soulText(agent.soul)` (from `world.mjs`) right before the agent's instructions for every agent
that has a soul — work runs, life runs, chat runs and the workspace-chat coordinator alike. The
Architect alone also gets `architectBlock()`: a pure block bounded to 3,200 characters with the
world's name and aim, the world's mandate (ultimate coordinator and decision maker inside the aim,
use the soul, ask the owner only when a choice is theirs or a permission needs them, assign real
work and never invent results), up to 24 agents (name, category, model, running/idle status,
`[Architect]`), up to 12 visible task cards (never hidden `oneshot` tasks; name, agent,
cadence/manual) and the last 5 non-life runs. It never contains another agent's instructions,
memory, session, permissions or life record, and no secret. Empty soul and world values leave a
prompt byte-identical, so existing agents are unaffected. Agent prompts go through
`resolveConfig()` (`soul`, `world`, `isArchitect`) into `runAgent({soul, world, roleTools})`.

**`create_task` — the Architect's coordination tool.** `ASSIGN_TASK_TOOL` in `operator.mjs` is
appended to the Architect's tool list in every tool-loop run (`toolsForRun(..., roleTools)`), work
or life, regardless of stations; no other agent is offered it, and `makeExecutor()` refuses the
name unless `cfg.isArchitect`. Arguments: `agent` (exact name or id of another agent — never the
Architect itself), `name`, `goal`, optional `everyMinutes` (clamped 15–1440; a repeating enabled
card) and optional `start` (manual cards only: start one run now). At most 5 tasks are created per
run. Each card goes through `validTask()` and is a normal visible task (never a hidden one-shot
card). `start: true` calls `startRun(task, "architect")`: the run carries trigger `architect`,
shows in Activity, and is gated by the automation switch and the emergency stop like schedule and
chain runs. If a gate or limit refuses the start, the card stays and the tool result says
`started: false` with the reason. The permission action `assign_tasks` (one of 18; *Ask me* by
default) maps to `create_task` with the taint rule applied ("assign a task to another agent");
`block` / *Never* refuses it. In an `autonomous` Agent Lives run, `create_task` in `allowedTools`
skips ordinary Ask-me and taint prompts and spends one `dailyOutbound` unit, like any allowlisted
tool.

**Intro, creator and tour.** An empty store (`settings.firstRun.done === false`, no agents, tasks or
runs) opens the full-screen intro (`#first-run`): "You are building a world." with **Create the
Architect** and **I'll do this later**. Create opens the Architect Creator (`#architect-creator`):
world name, Architect name, aim, soul (purpose, values, voice, boundaries), model (local models
first) and independence (**Only when I ask** = `draft`, **Work with my approval** = `assist`
default, **Decide and act on its own** = `autonomous`). Saving posts to `/api/world/architect`,
closes the overlays, opens the World tab and starts the tour when it has not been seen. The World
tab's **Edit soul** reopens the creator in edit mode (`PATCH /api/agents/:id` with `soul`/`name`
and `PATCH /api/world` with `name`/`aim`). Existing stores skip the intro and get the World empty
state with **Create the Architect**, an **Adopt** picker when agents exist, and a link to Office.
The guided tour has 15 stops (14 targets): a welcome for the world and "1 · Your Architect" before
the 13 area stops. The design and decisions are in `docs/world-plan.md`.

### Agent profiles

`platform/profiles.mjs` ships a catalog of 22 built-in agents — inbox organizer, video game
developer, sound engineer, data analyst, DevOps, technical writer, code reviewer, release manager,
security auditor, API designer, UX writer, meeting scribe, **Independent Reviewer** and more. They
are **not** created on boot: the dashboard lists them under **Agent profiles**, and **use** copies
one into the New agent form (name, instructions, scope, effort, context size, step budget).
Nothing is written to `platform.json` until you press Save. The Profile library under the same
sub-tab installs more from the `profiles/` folder of `MadeBySaints/autohydra-addons`; a downloaded
profile is a catalog entry, not an agent, until you press Save. Edit the file to add your own.

The same tab has **Import from StarNet**: paste a StarNet **station backup**
(`starnet-station-*.json`) or an agent roster file, or choose it, press **Read agents**, then **use**
one to open the New agent form with its name, model and provider. A station backup carries only the
roster — StarNet keeps the system prompts out of it — so those agents arrive with their role as the
instructions and are marked **role only**; write the rest before saving. An agent roster file does
carry the full prompts. Nothing is imported until you press Save, and AutoHydra never runs or
connects to StarNet.

### Workspace chat and agent chats

Every workspace has a **chat** button. It opens a room for that workspace: tick the agents you
want in it (only agents assigned to that workspace can be invited), then ask a question and each
invited agent answers in turn with its own model, seeing what the earlier ones said. The room is
conversation only: no tools are attached except the optional coordinator's `create_task`, which
creates task cards and never starts a run itself. (The World Architect's separate `create_task`
tool, which can also start a card, is described under
[The World and the Architect](#the-world-and-the-architect).)

Each agent's own one-to-one chat (**chat** on the agent card) and each named conversation in the
chat dock are different: a message starts a real one-shot run for that agent with its skills,
permissions, approvals, questions, danger checks, token budget and the agent's step budget (trigger
`chat`, treated as owner-present like `manual` for the emergency stop). The goal carries the last
12 chat messages, capped. The reply is posted back into the conversation with its run id; each
turn appears in Activity → Runs and counts in the agent's stats. A conversation accepts one active
run at a time (409 otherwise). Codex and OpenCode agents cannot chat. `POST /api/agents/:id/chat`
and `POST /api/dock/chats/:id/messages` return as soon as the run starts; `GET` reports `busy` and
the active run, and a deleted or cleared chat drops its late reply. The workspace room and the
one-to-one chats never mix.

| Scope | Tools | Edits |
| --- | --- | --- |
| **Workspace** | file tools + shell | File tools are confined to `/workspace` with realpath checks. Shell runs in a reused Docker container whose only host mounts are the workspace (rw) and context dirs (ro). |
| **Machine** | file tools + shell on the host | Follows the agent's permissions: reads are free by default, host shell commands and writes outside `/workspace` ask by default. After reading outside content, actions that could carry it out ask too. |
| **Legacy VM** (tasks with no agent) | VM shell + GUI | Original behaviour, kept so existing tasks keep working. |

GUI tools (`open_url`, `click`, `type_text`, `key`, `screenshot`) always target the desktop VM.

### Models and the default model

**Models → Models** holds the endpoint cards, the FreeLLMAPI card, the model browser, the Ollama
runtime card and the **Default model** card. The Default model card sets the **route**, **model**
and **effort** new agents and custom tasks inherit (`PATCH /api/settings`); existing agents keep
their own choice. Routes: **Local LLM** (Ollama), **llama.cpp**, **Claude**, **OpenRouter**,
**OpenAI-compatible**, **Codex** and **OpenCode**. The Local LLM, llama.cpp, Claude, OpenRouter and
OpenAI-compatible cards each keep one context number (`POST /api/providers/context`); a new agent
on that route inherits it and an existing agent keeps its own `contextTokens`.

- **Model** is a dropdown of the route’s models, built from what the provider currently reports.
  Codex shows a single “Codex default (CLI)” entry and OpenCode a single own-config entry. A saved
  model that the route no longer lists stays as an “— not listed” option, so it is never silently
  replaced. The Local LLM card lists every model Ollama reports (native `/api/tags`, falling back
  to `/v1/models`).
- **Effort** is `auto` (send nothing), `low`, `medium`, or `high`. It maps to Ollama’s `think`
  level, Claude’s effort setting, and Codex’s reasoning effort. If a model rejects the effort
  value, the run retries at the model default and records a note.
- The **model browser** reads this computer’s CPU, RAM, GPU and the free space on the models
  folder, recommends an installed or downloadable Ollama model that fits (preferring VRAM, tool
  calling and already-installed models), and lists installed models as cards with size, context,
  fit and strengths. **Browse** searches the Ollama library and HuggingFace GGUF repositories;
  each GGUF quantisation shows its real size and fit badge before download, and clicking a card
  opens every file in the repository.
- The **Ollama runtime** card holds the **Models folder** and **server context** (8k–128k).
  **Restart Ollama** asks first, then restarts the server with those settings; a restart is refused
  while a local run or a model download is active, and it may close Ollama’s tray app. **Refresh
  models** re-reads Ollama’s list, and **Download** streams `ollama pull` into the configured
  models folder.

### Agents and workspaces

- Create a workspace first. The folder can be anywhere on the host; leave the path blank to
  use `autohydra-vm/workspaces/<name>` (gitignored, created on demand).
- Add read-only context dirs with **+ add folder…**: the desktop app opens the native folder
  dialog, and the dashboard in a browser shows a folder browser. They must be outside the
  workspace; they are mounted read-only in the sandbox and are readable through
  `/context/<name>/...`.
- Create an agent, pick a route/model and effort, then choose a scope and workspace.
- Tasks pick an agent. The agent's model and scope apply at run time, so editing an agent
  changes its next run.
- Every finished run is recorded on the agent as its **session** — goal, outcome, tools used, a
  one-line result, the last six runs. The next run sees that list and picks up where the last one
  stopped instead of starting over. **clear session** in the agent window resets it; it is a
  summary, not a saved transcript.
- The **Skills** sub-tab (**Agents → Browse → Skills**) sets which stations each agent is given:
  **Desktop VM** (always on), **Terminal**, **Files**, **Web**, **Git**, **Notify**, **Schedule**,
  **Vision**, **Database**, **Ask the user**, **Memory**, **Outbox**, **Runs**, **Task cards**,
  **Studio log**, **Plan**, **Notes**, **Budget**, **Diff**, **Scripts** and **Connections**. The
  list lives on the agent (`agent.skills`, catalog order, no field means every built-in station),
  the run is given only those tools, and `makeExecutor()` refuses a tool from a station that is
  off. Chat runs use the same grant and gates; the system prompt lists open and closed skills so an
  agent tells you what is missing instead of pretending to act. Downloaded and user-made skill
  bundles name existing tools; a tool is on when any skill that offers it is on.
- Per-agent **permissions** live in the agent editor (`permissions`, `strictAfterWeb`): each action
  is *Allow automatically*, *Ask me* or *Never*, with Careful, Normal and Hands-off presets. They
  are enforced beside the skill gate, so they can only narrow or add prompts, never grant a station
  that is off. `auto` skips ordinary approvals, but the danger policy still asks, and **Be stricter
  after it reads a web page** (on by default) escalates actions after outside content. Codex and
  OpenCode map the settings they can; *Ask me* acts like *Never* for their own CLI tools because
  they cannot pause for a prompt.
- A **soul** (`agent.soul`) is optional agent state, not a permission: `{purpose, values, voice,
  boundaries, updatedAt}`. `POST /api/agents` and `PATCH /api/agents/:id` validate it (`null`
  clears), the agent backup carries it, and `buildSystemPrompt()` places it in the agent's runs.
  The Architect Creator writes the Architect's soul; any agent can have one.
- Tool-step budgets belong to agents only: `agent.maxSteps` (1–1000, default 500). Tasks never
  store or accept a budget; the Night Shift leash bounds wall clock and tokens.

### Connectors

The **Connectors** tab adds bring-your-own connections. Credentials are stored in
`platform/data/connections.enc` (AES-256-GCM); the desktop app wraps the key with the OS
keychain through Electron `safeStorage`, and a directly-started platform uses `vault.key` with
owner-only permissions. Secrets are never returned by the API and are redacted from run logs.

| Connector | Auth | Tools |
| --- | --- | --- |
| GitHub | personal access token | list repos, list issues, read issue, list PRs, read file |
| Linear | personal API key | list/search issues, read issue, list projects |
| Jira + Confluence | site URL + email + API token | JQL search, read issue, list projects, Confluence search/read |
| Notion | internal integration token | search, read page, query database |
| Gmail | your own Google OAuth client | search/list messages, read message |
| Google Calendar | secret iCal address | list upcoming events, search events |
| RSS / Atom | feed URL | list items, search items |
| Postgres | connection string | read-only SQL, list tables (runs in a read-only transaction) |
| Google Drive | your own Google OAuth client | search, list folder, read/export text |
| OneDrive | your own Microsoft Entra app | search, list folder, read text |
| BoardHydra | API key | read boards, lists, cards, checklists and notes; create, move, complete and annotate cards (approval) |
| Custom API | API link + token/key | one read tool (GET) and one write tool (POST/PUT/PATCH/DELETE, approval) |
| MCP server | command + environment (token) | every tool the server advertises |

Built-in tools are read-only except **BoardHydra**'s card writes and a **Custom API**'s write
tool, which mark `requiresApproval` and ask first; **MCP** tool calls ask unless you approve all
for the run. The danger policy (`guard.mjs`) may add an approval for payments, databases, secrets
or system changes. Connections add tools to tool-loop runs (Local LLM, llama.cpp, Claude,
OpenRouter and OpenAI-compatible); Codex and OpenCode runs use only their own tool sets. A custom
API is one host and one key: the key stays in the vault and is sent only to that API's own
origin; a full URL, another origin or a redirect to another host is refused.

**OAuth setup.** Gmail and Google Drive need a Google Cloud project with the Gmail API (or Drive
API) enabled and an OAuth client of type *Desktop app*; paste its client ID and secret. OneDrive needs an Entra app
registration with a *Mobile and desktop applications* redirect URI
`http://localhost:53682/callback` and delegated `Files.Read` permission; paste the client ID
(and a secret only if the app requires one). Press **authorize**; sign-in happens in your
browser and the loopback callback stores the refresh token encrypted. AutoHydra ships no
OAuth client of its own.

**Gmail** uses the Gmail API with the `gmail.readonly` scope, so there is no app password to
create and IMAP does not need to be enabled. The connection can search with Gmail syntax
(`from:`, `has:attachment`, `newer_than:` …) and read messages; it cannot send, label or delete.
Refresh tokens from a Google *testing* app still expire after 7 days, so publish the OAuth app
for long-lived use.

**MCP** connections run the command you provide over stdio inside the platform process (on
Windows through `cmd.exe` for `npx`/`.cmd` shims). The environment field is where vendor tokens
go; it is encrypted with the other secrets. Press **test** after adding or changing a server to
rediscover its tools.

### Outgoing webhooks

**Settings → Connectors → Webhooks** adds a URL AutoHydra POSTs to on run and approval events:
`run.started`, `run.completed`, `run.failed`, `run.capped`, `approval.needed`, `question.asked`,
`agent.hired`, `task.created` and `webhook.test`. The `platform.json` record keeps only the name,
format (`autohydra`, `slack`, `discord`, `generic`), events, enabled flag and host; the URL and the
signing secret live in the vault under `webhook:<id>` and are never returned. Requests carry
`X-AutoHydra-Signature: sha256=<hmac>` over the raw body when a secret is set, refuse redirects,
and are retried at most 3 times with backoff; the last 50 deliveries are listed (`GET/POST
/api/webhooks`, `PATCH/DELETE /api/webhooks/:id`, `POST /api/webhooks/test`). HTTPS is required
except for plain HTTP on loopback with **allow local**. There is no inbound listener or port.

### Models at once (VRAM guard)

**Settings → General → Automation → Models at once** sets how many runs may be active together:
1–100, or **unlimited**. The default is 1, which queues every other run; a queued run shows `queued`, starts
automatically when a slot frees, and can be stopped while queued. Every live run on the Runs tab,
and the selected run's header, has a **stop** that ends that run only. Each run loads its model, so
a high number — and especially unlimited — can load many models at once and use all your GPU
memory. Leave it at 1 unless you have the memory to spare.

Local runs use Ollama's native `/api/chat` (not the OpenAI-compatible `/v1` shim), with
`options.num_ctx` from the agent (default 32768) and `keep_alive: 30m`. That is the mechanism
AutoHydra uses: `/v1` pins Ollama to its server default (usually 4096) and silently truncates
agent prompts, while the native wire asks for the larger window and keeps the model warm
between queued runs. Lower an agent's context if a 20B model does not fit with its KV cache.

### One-shot runs and the Night Shift leash

`hydra -p` starts a single run from a terminal, without the dashboard:

```bash
./hydra -p "Summarise yesterday's errors in the app log" --agent "DevOps" --minutes 240
./hydra -p "check the build" --route local --model qwen3:4b --tokens 200000 --yes --json
```

It is a thin client of the loopback control plane (prefers 8791; reads `service-ports.json` when
the desktop app picked other ports; `PLATFORM_PORT` overrides it), so agents, approvals, briefs
and the OUTBOX are the same. It creates one ephemeral task for the run
and deletes it when the run ends. `--agent` defaults to the only agent; with no agents, pass
`--route`/`--model` for a legacy VM run. On Windows use `hydra.cmd`, or put the project folder on
`PATH` and call `hydra`. Exit codes: `0` completed, `1` failed, `2` capped or cancelled, `3` no
control plane, `4` bad usage.

A run can carry a **Night Shift leash**: a wall-clock limit (`--minutes`), a token limit
(`--tokens`) or both. The clock starts when the run starts, so queue time is free; it is checked
before every tool and after every step, and a spent leash stops the run as `capped` with a note
in the log and on the dashboard.

### Phone link (Telegram)

The platform can link a phone through a Telegram bot you own, without any inbound port: it only
polls the Bot API outbound. `POST /api/telegram/pair` makes a one-time 10-minute code and a
`https://t.me/<bot>?start=pair_<code>` link (shown as a QR code in the dashboard's Office → phone
window). `/start pair_<code>` or `/pair <code>` from a chat adds it to `settings.telegram.chatIds`;
an unpaired `/start` or any other message without a valid code only replies with the pairing
instructions and never pairs a chat. The settings also hold `agentId`, the phone agent. From a
paired chat, `/agents` lists agents, `/agent <number|name>` selects one, and any plain message starts a one-shot task for that agent (trigger
`telegram`, hidden task, result notice sent back); a waiting question is answered first. `/tasks`,
`/run <number>`, `/status`, `/runs`, `/approve [all]`, `/deny`, `/answer <text>` and `/cancel` work
as before. Pairing, polling and notices stay outbound-only; the token is never returned by the API.

### The Models tab

Everything about models lives in one place:

- **Endpoints** — one card per route, and every card answers the same four questions: its model
  count, its default model, whether a key is saved or you are signed in (green or red), and a
  context selector. The selector saves one number per route in `settings.routeContext`
  (`POST /api/providers/context`), which a new agent on that route inherits; an existing agent
  keeps its own `contextTokens`. Delegates say *own config* for both, because the CLI decides.
  Local LLM, Claude and OpenRouter keep their key fields;
  **OpenAI-compatible** adds a base URL and a key, so a FreeLLMAPI router, LM Studio or a vLLM
  box becomes a normal route that agents and tasks can pick. The field shows the URL you saved and
  uses the detected one only as its placeholder; **auto** clears it, and the port search runs again.
  With no URL saved it finds the FreeLLMAPI desktop app by itself
  (`http://127.0.0.1:31415/v1`), then the self-hosted server (`http://127.0.0.1:3001/v1`);
  `https://api.freellmapi.ai/v1` is for the hosted service. When the route points at the desktop
  app, its own **unified API key** is read from the app's store, so nothing has to be pasted.
- **FreeLLMAPI** — one card for the router: where it answered (the desktop app on 31415, the
  self-hosted server on 3001, the hosted service or a custom URL), which key is in use (the
  desktop app's own unified key is read for it, so a running router never reads as "no key"),
  how long it took, and every model it lists, grouped by upstream provider with a filter. **use** makes a
  model the OpenAI-compatible default. The address and key are edited once, in the Endpoints card;
  **edit it there** jumps to that field.
- **Model browser** — this machine’s CPU/RAM/GPU, a recommendation, and two sources of models.
  **Installed** models are cards with size, context, fit and what the model does well (Ollama’s
  capabilities plus what the name says: code, images, reasoning, small and fast); a model that
  cannot call tools carries a small *chat only* tag beside those strengths. **Browse** switches
  between the   **Ollama library** (fit badges, sizes, download) and **HuggingFace GGUF**, which
  calls `GET /api/ollama/hub?q=`, reads each repository's file list (`?blobs=true`) and shows one
  line per quantisation: the real size, how many parts it is split into, how many variants the repo
  ships, and the same fit badge the advisor uses (`fitForSizeOn()` against this machine's GPU, RAM
  and server context). A card shows five quantisations; **click it** and `GET /api/ollama/hub/files?repo=`
  lists every GGUF file in that repository, smallest first, each with its size, parts and fit, so the
  rest of the quantisations and the other variants of one quant are one press away. **download** pulls
  `hf.co/<repo>:<quant>` from the site. A repository whose file list does not answer keeps its card
  and says the size is not listed. The tag box still pulls
  any exact name (`llama3.1:8b`, a fine-tune, a quant). `OLLAMA_HUB_URL` points the search at
  another host.
- **Ollama runtime** — the models folder, the server context, restart, and pull progress.
- **Default model** — the route, model and effort new agents and tasks inherit; the model field is
  a dropdown of the route’s models, matching an agent’s model field.

Downloads stream through `POST /api/ollama/pull` and land in the configured models folder, whatever
source they came from; an installed model appears under Installed immediately and can be picked as
a default or per agent.

### Installing and updating the tools

The **Runtime** card under **Models → Runtime** handles the programs around the routes: Docker,
Ollama, LlamaApp, FreeLLMAPI, the Codex CLI, the Claude app and OpenCode. Every card has the same
layout: status dot, name and current state; version, update and address chips; the installed path;
an aligned action row; the progress bar; and the last result for that tool.

Each tool reports each copy it finds and how that copy is installed. The supported update modes
are **winget** (`winget upgrade`), **CLI** (the tool's own updater, such as `codex update` or
`opencode upgrade`) and **desktop app** (OpenCode desktop, using OpenCode's own update feed and
official Windows installer). When a copy is installed, only that copy's matching update option is
offered; two installed copies each get their own option. When the tool is missing, every supported
setup mode is offered. OpenCode has all three: **winget** (`Anomaly.OpenCode`, the CLI package),
**CLI** (`npm install -g @opencode/cli@latest`, which needs Node.js and npm) and **desktop app**
(`opencode-desktop-win-x64.exe` or the arm64 build from OpenCode's feed). Codex offers winget setup
and its CLI update mode. Claude and LlamaApp list only winget. Ollama and FreeLLMAPI also list
only winget, and an install found outside winget says **update method unknown** instead of guessing.
Ollama's update check also asks Ollama's own update feed, because the winget manifest can lag
behind it: when the feed offers a newer build than winget, the card says an update is available
with `updateRoute: "official"` and updates through Ollama's signed official installer (reusing a
copy Ollama already downloaded when one matches), then restarts Ollama on the new build. The
install request keeps `method: "winget"` (the copy's mode) and returns `route: "official"` and
`routeLabel: "official installer"`; `tools.last` carries the same fields. If the feed cannot be
reached and winget offers no update, the card says the update feed is unavailable instead of
claiming the copy is current.

A missing tool with one mode shows a direct **Set up** button. When there is more than one choice,
a compact menu names the mode and target version. An installed card shows **up to date**,
**update X available** or **update unknown** next to its version, and an update only counts when
the installed version actually changes. The OpenCode desktop update checks the feed's SHA-512
hash, stops OpenCode's background server, runs the installer silently, verifies the new version
and restarts the server if it was running. FreeLLMAPI also gets **Launch** and **Stop** there — and
on the Models tab's FreeLLMAPI card — so the router can come up without leaving the dashboard.
Nothing is installed, upgraded or launched unless you press the button, and AutoHydra stays
unsigned. Install and update are Windows-only; winget may ask for permission.

### Why AutoHydra can run gpt-oss:20b

AutoHydra is an Electron shell around a host-native Node platform: providers are adapters, each
agent is pinned to its model, and the app itself does not need a Docker VM. Its Ollama adapter
speaks `/api/chat` with the agent's own context window, so the prompt is not truncated by
Ollama's `/v1` default. Only the optional desktop VM and the workspace sandbox are containers.
`bash autohydra-vm/start.sh --no-vm` runs the platform, file tools and machine-scope host shell
without starting the desktop at all, leaving the RAM and VRAM to Ollama.

Pick the model per agent:

| Provider | Auth | Notes |
| --- | --- | --- |
| **Local LLM** | none | Ollama (default `qwen3:4b`). Native `/api/chat` with a real context window. Free. |
| **llama.cpp** | none | Local llama.cpp / LlamaApp via `/v1/chat/completions`; model IDs are listed from `/v1/models`. Auto-detects LlamaApp on 9931, then llama.cpp on 8080. |
| **Claude** | Anthropic API key | Paste it under Models → Claude. Saved locally in `platform/data/secrets.json` (gitignored) or set `ANTHROPIC_API_KEY`. A Claude subscription is not an API key. |
| **OpenRouter** | OpenRouter key | Any model behind your own key; saved under Models → OpenRouter or set `OPENROUTER_API_KEY`. |
| **OpenAI-compatible** | base URL + optional key | FreeLLMAPI, LM Studio, vLLM, Groq — anything that speaks `/v1/chat/completions` and `/v1/models`. Set the URL and key under Models → Endpoints; with no URL saved it finds the FreeLLMAPI desktop app on 31415, then 3001, and uses that app's own unified API key automatically (other gateways use the key you paste). |
| **Codex** | `codex login` | Runs the installed Codex CLI. Workspace-scope Codex uses Codex's own workspace-write sandbox; machine-scope Codex stays VM-only. No API key. |
| **OpenCode** | OpenCode sign-in | Runs the installed OpenCode CLI — the desktop app bundles it, so nothing has to be on `PATH`. It operates the VM through the `autohydra_vm` tools; a generated project config opens or denies its own shell, edit and fetch tools from the agent's skills, and the MCP file tools are confined to the run folder and its workspace. Model is optional. No API key. |

Keys are never returned by the API, API calls stay on loopback, and tool output is redacted
for saved keys before it reaches the run log.

### Platform API

| Method | Path | |
| --- | --- | --- |
| GET | `/api/state` | tasks (one-shot chat, phone and CLI tasks are hidden), runs, agents, offices, workspaces, departments, crews, settings, VM status, `world` |
| GET/PATCH | `/api/settings` | `{maxConcurrentRuns (1–100, 0 = unlimited), defaultRoute, defaultModel, defaultEffort}` |
| GET | `/api/providers` | provider health, key presence, models |
| POST | `/api/providers/test` | list models / Codex status |
| POST | `/api/providers/anthropic` | save or clear the Claude key |
| POST | `/api/providers/openrouter` | save or clear the OpenRouter key |
| POST | `/api/providers/compatible` | `{baseUrl?, key?}` — save the OpenAI-compatible endpoint and its key; an empty `baseUrl` clears it and the port search runs again |
| POST | `/api/providers/llamacpp` | `{baseUrl?}` — save or clear the keyless llama.cpp endpoint URL |
| GET | `/api/freellmapi` | detected router URL and its source, key presence, latency, and every `{id, owner}` it lists |
| POST | `/api/freellmapi/refresh` | re-run the port search and re-read the model list |
| GET | `/api/runtime` | runtime status; `tools.items[]` keeps the existing fields and adds `primaryMethod` and `methods[]` (`{id, label, installed, version, latest, updateAvailable, updateKnown, updateRoute?, path, canInstall, canUpdate, note}`); Ollama's `updateRoute` is `winget` or `official` |
| POST | `/api/runtime/tools/install` | `{key, method?}` — `method` is `winget`, `cli` or `desktop`; installs or updates that mode for the tool. Without `method`, uses the detected primary method, otherwise winget. Returns `{installed, updated, current?, version, detail, warning?, method, methodLabel, route?, routeLabel?, tools}`. Ollama's official route keeps `method: "winget"` and returns `route: "official"` / `routeLabel: "official installer"`; `tools.last` carries the same fields. Returns HTTP 409 while a local-model run or model download is active |
| POST | `/api/runtime/tools/launch` | `{key: "freellmapi"}` — start the router and wait for 31415 |
| POST | `/api/runtime/tools/stop` | `{key: "freellmapi"}` — quit the router and wait for the port to close |
| GET | `/api/ollama` | hardware, Ollama models, recommendation, download progress |
| POST | `/api/ollama/refresh` | re-read Ollama models and hardware |
| POST | `/api/ollama/restart` | `{modelsDir, contextLength}` — restart the server |
| POST | `/api/ollama/pull` | `{model, modelsDir, contextLength, restart}` — download |
| GET | `/api/ollama/pull` | current download progress |
| GET/POST | `/api/offices` | list (with studio and agent counts) / create |
| PATCH/DELETE | `/api/offices/:id` | edit / remove only when empty |
| POST | `/api/offices/:id/activate` | set the office filter; `:id = all` clears it |
| GET/PUT/DELETE | `/api/offices/:id/life` | Watch state for one office: summoned agents, placements, sprites, settings, ideas, conversations and usage (not in `/api/state` or agent backups) |
| POST | `/api/offices/:id/life/talk` | run one manual life conversation under the same caps (no tools, no run) |
| DELETE | `/api/offices/:id/life/conversations(/:id)` | clear one stored conversation or the transcript |
| GET/PATCH/DELETE | `/api/offices/:id/life/ideas(/:id)` | list ideas / accept or dismiss one with `{action: "accept"\|"dismiss"}` / clear all ideas |
| GET/PUT/DELETE | `/api/offices/:id/map` | read, save or clear the office map document (never in `/api/state`) |
| POST | `/api/offices/:id/export-prefab` | export the office as a prefab |
| GET/POST | `/api/workspaces` | list / create; a studio carries `officeId` and `order` |
| PATCH/DELETE | `/api/workspaces/:id` | edit / remove (files are untouched) |
| POST | `/api/workspaces/:id/office` | move a studio to another office `{officeId}` |
| POST | `/api/workspaces/:id/activate` | set the studio filter |
| POST | `/api/workspaces/:id/copy` (alias `/clone`) | duplicate a studio and its folder rules |
| POST | `/api/workspaces/:id/staff` | fill empty seats from the crews, the bench or the studio's staffing profile |
| GET | `/api/workspaces/:id/logs` and `/logs/files` | read the studio's permanent run log (`limit`, `q` search over task, agent, status, error, output) and its log files |
| POST | `/api/workspaces/:id/logs/cleanup` | remove old rotated log files |
| POST | `/api/workspaces/sandboxes/prune` | clean stale workspace sandbox containers |
| POST | `/api/departments` | create a department inside one studio |
| PATCH/DELETE | `/api/departments/:id` | edit / remove; a delete ungroups tasks only when no crews are left |
| GET/POST | `/api/crews` | list / create a crew inside one department |
| PATCH/DELETE | `/api/crews/:id` | edit / remove; a delete only unseats its agents |
| POST | `/api/crews/:id/members` | `{add[], remove[]}` — move agents in or out |
| GET/POST | `/api/workspaces/:id/chat` | read the room chat / send a message (every invited agent answers) |
| PATCH | `/api/workspaces/:id/chat` | `{invitedAgentIds?, coordinatorAgentId?}` — invite agents assigned to this workspace, or choose the coordinator |
| DELETE | `/api/workspaces/:id/chat` | clear the room chat (invites stay) |
| GET/POST | `/api/dock/chats` | list named dock chats (each summary has `busy`, plus `agentChats`) / create one with `{agentId, title?}` |
| GET/PATCH/DELETE | `/api/dock/chats/:id` | read one chat (`busy`, messages), rename with `{title}`, or delete it |
| POST | `/api/dock/chats/:id/messages` | `{message}` — start a chat run; returns `{ok, chat, run_id, status}` at once, 409 while a run is active |
| GET/POST/DELETE | `/api/agents/:id/chat` | read the agent's chat (`busy`, plus `run_id` and `run` while active) / send `{message}` to start a chat run (same prompt return and 409 rules) / clear it |
| GET | `/api/world` | the world record and its Architect agent (`null` when unset); never the Architect's life record |
| PATCH | `/api/world` | `{name?, aim?, architectId?, workspaceId?}` — rename or re-aim the world, adopt an existing agent as Architect or clear it; adopting takes the agent's studio when the world has none; 400 names the bad field |
| POST | `/api/world/architect` | `{world: {name, aim}, agent: {name, soul, provider, model, ...}, autonomy: {mode: "draft"\|"assist"\|"autonomous"}}` — create the world, Architect, studio when needed and its Agent Lives record in one step; 201 `{ok, world, agent, life, workspace}`, 409 when the world already has an Architect |
| GET | `/api/lives` | every agent that has an Agent Lives record, in store order, each with `running` and `activeRunId` |
| GET/PUT/DELETE | `/api/agents/:id/life` | read, replace the editable fields of, or clear one agent's Agent Lives record (404 unknown agent; 400 names the bad field) |
| POST | `/api/agents/:id/life/run` | `{goalId?}` — start one manual life run now (409 when disabled, paused, no enabled goal or the agent is busy; 400 for an unknown `goalId`) |
| GET | `/api/profiles` | read-only agent profile catalog (creates nothing) |
| GET/POST | `/api/agents` | list / create (accepts `soul`) |
| PATCH/DELETE | `/api/agents/:id` | edit / remove (includes `skills`, `soul`, `permissions`, `strictAfterWeb`, `avatar`, `maxSteps`, `style`, `category`); deleting the Architect clears `world.architectId` |
| DELETE | `/api/agents/:id/session` | forget the runs the agent carries into its next run |
| POST | `/api/agents/:id/feedback` | `{rating: "star"\|"up"\|"down"\|"puke", target?}` — record a rating and its XP; a puke asks one follow-up question |
| POST | `/api/agents/:id/feedback/answer` | `{answer}` — store the lesson and a plan; never starts a run |
| POST | `/api/import/starnet` | `{backup}` — read a StarNet export and return its agent definitions (writes nothing) |
| GET/POST | `/api/tasks` | list (hidden one-shot tasks omitted) / create |
| PATCH/DELETE | `/api/tasks/:id` | edit / remove |
| POST | `/api/tasks/:id/run` | queue or start a run |
| POST | `/api/runs` | `{goal, agentId?, provider?, model?, baseUrl?, leash?: {minutes, tokens}}` — one-shot run (trigger `cli`); its hidden task is deleted when the run ends |
| GET | `/api/runs/:id` | full run with steps and any pending approval |
| POST | `/api/runs/:id/cancel` | stop one queued/running run (not the emergency stop; returns the run) |
| POST | `/api/runs/:id/approval` | `{approve, all}` for a waiting run |
| GET | `/api/connectors` | connector catalog and configured connections (no secrets) |
| POST | `/api/connections` | `{type, name, fields}` — add a connection |
| POST | `/api/connections/:id/test` | check credentials and list tools |
| POST | `/api/connections/:id/oauth/start` | begin Drive/OneDrive authorization |
| DELETE | `/api/connections/:id` | remove a connection and its credentials |
| GET/POST | `/api/webhooks` | list outgoing webhooks and the last 50 deliveries / add one `{name, url, format?, events?, secret?, allowLocal?}` (URL and secret stay in the vault) |
| PATCH/DELETE | `/api/webhooks/:id` | edit (including `enabled`) or delete a webhook |
| POST | `/api/webhooks/test` and `/api/webhooks/:id/test` | send a signed `webhook.test` request to a draft or a saved webhook |
| GET | `/api/library` and `/api/profiles` | downloadable profile catalog and the read-only built-in catalog (creates nothing) |
| POST | `/api/library/install` | install a profile catalog entry (still not an agent) |
| GET/PATCH | `/api/skills` | skill catalog (built-in, library, user) and the per-environment scope lists `{scope, skills}` |
| POST | `/api/skills/database` | save or clear the Postgres URL used by the `sql` tool |
| POST | `/api/skills/custom` | create a custom skill (PATCH/DELETE `/api/skills/custom/:id`); the catalog also holds `/api/skill-library/*` downloads |
| GET/POST | `/api/scripts` | list the script records / add one; GET/PATCH/DELETE `/api/scripts/:id`, POST `/api/scripts/:id/run` runs one |
| GET | `/api/prefabs` | built-in and installed office prefabs; POST `/api/prefabs/:id/apply` applies one |
| GET | `/api/telegram` | bot status: `configured`, `tokenSource`, `enabled`, `running`, `chatIds`, `agentId`, `pairing` (`{active, code, expiresAt, url}`), `bot`, `error`; the token is never returned |
| POST | `/api/telegram` | `{token?, enabled?, chatIds?, agentId?}` — save the bot token or update the phone settings; an invalid `agentId` is 400 |
| POST | `/api/telegram/pair` | make a one-time 10-minute pairing code (enables polling); returns `{code, expiresAt, url}`, where `url` is the `t.me` deep link when the bot username is known |
| POST | `/api/telegram/unpair` | `{chatId}` — forget one paired chat |
| POST | `/api/telegram/test` | send a test message to the paired chats |

Run triggers are `manual`, `schedule`, `chain`, `cli`, `telegram`, `chat`, `life` and `architect`.
Chat messages and plain messages from a paired phone create hidden one-shot tasks and start runs
with trigger `chat` or `telegram`; `finishRun` removes those tasks, appends the reply to a chat run
and sends the Telegram notice for a phone run. Agent Lives runs use trigger `life` through the same
hidden one-shot task path, and `finishRun` records their usage, backoff and journal in the agent's
life record. `architect` runs are started by the Architect's `create_task` with `start: true` on a
manual card (the card itself is a normal visible task). One-shot tasks (`oneshot: true`) are hidden
from `/api/tasks` and `/api/state` and swept on boot. The emergency stop blocks every trigger
except `manual`, `chat` and a manual life run, which need the owner present; every permission,
approval and budget gate still applies. The automation switch also pauses `architect` runs.

Data lives in `platform/data/` (gitignored): `platform.json`, `secrets.json`,
`connections.enc` (encrypted connector credentials), `maps/<officeId>.json` (one office map),
`life/<officeId>.json` (Watch state), `lives/<agentId>.json` (Agent Lives records, one per agent),
`ollama.log` (server output after a restart), and `runs/` for screenshots and delivered files. A
source launch also writes `local-auth.json`, `cli.token` and `vm-client.token` there; the desktop shell writes `service-ports.json` with its chosen ports.
Default workspaces live in `autohydra-vm/workspaces/` (also gitignored).

Run files are cleaned up for you: on boot and hourly the platform deletes `runs/<id>/` folders for
runs that fell out of the 50-run history, plus any screenshot or delivered file the run no longer
lists. Files younger than ten minutes are left alone, so an active run is never disturbed.

Offline tests (fake VM, fake local model, fake Claude — no spend):

```bash
node --test autohydra-vm/platform/*.test.mjs autohydra-vm/platform/test.mjs
```

## Honest limits

- **Not a security boundary.** Containers share the host kernel. This is isolation for
  convenience, not for running hostile code. Do not point it at untrusted downloads.
- One desktop, 1440×900, no GPU, no audio, no clipboard bridge.
- The container has network access (that is how Chromium works); it does not see your files.
- Chromium runs with `--no-sandbox` because the container lacks the privileges the setuid
  sandbox needs. Fine for a local sandbox, not for browsing attacker-controlled pages.
- Docker Desktop must be running for the desktop and for workspace-scope shell; `--no-vm`
  skips the desktop, but a workspace shell still needs the image. File tools and machine-scope
  host shell work without Docker.
- A Night Shift leash is a stop condition, not a cost guarantee: it stops between steps, so a
  model request already in flight still finishes.
- Agent Lives is opt-in and capped, not free: each life run is a real run that spends the agent's
  own model tokens and its own life budgets, not the agent's work stats, work XP or work daily
  token cap. In `autonomous` mode a tool you list runs
  without a prompt, within the daily outbound cap; *Never* permissions, safety-policy prompts and
  the daily run and token caps still apply. There is no email or mailbox connector, public diary
  or separate hosted model yet, and Codex/OpenCode agents are refused for life runs.
- The Architect is as independent as its Agent Lives settings allow. It can assign visible task
  cards to other agents (5 per run) and start one only while the automation switch is on and the
  emergency stop is off; *Never* permissions, the danger policy, approvals, daily budgets and quiet
  hours still apply. It cannot rewrite its own goals in this version (edit them under Watch → Agent
  Lives), there is one world per install, and Codex/OpenCode agents cannot be the Architect. The
  World tab's pieces are views over existing records; no life data is copied into `/api/state` or
  an agent backup.
- One run at a time is the default VRAM guard, not a hard limit: turn it off to overlap.
  Local text models cannot see screenshots; they verify through the shell instead. Images are
  recorded for you in the run log.
- Workspace confinement is enforced for file tools and the sandbox mount. The sandbox
  container's root filesystem and `/tmp` are writable but ephemeral; only `/workspace` and the
  context mounts touch the host.
- Machine scope is real host access. Approvals are a guard, not a sandbox; read the command
  before approving. Secrets are redacted from tool output, but do not ask an agent to print
  credentials.
- Read-only context is enforced by mount flags and file-tool checks; symlinks that escape a
  root are rejected.
- Codex workspace agents use Codex's own workspace-write sandbox; machine-scope Codex is
  VM-only. Codex host file edits appear as `file_change` notes rather than file-tool steps.
- Docker Desktop's WSL2 VM reserves host RAM. `--no-vm` plus a machine-scope agent is the
  lowest-memory path; cap WSL memory in `.wslconfig` if a 20B model must fit alongside the VM.
- Claude keys are stored in a local file (mode 0600 where the OS honours it). Prefer the
  `ANTHROPIC_API_KEY` environment variable if you do not want a key on disk.
- Connector credentials are encrypted at rest, but the platform process can decrypt them while
  it runs. Treat the Windows account as the trust boundary. OAuth refresh tokens inherit the
  provider's own limits: Google testing apps expire refresh tokens after 7 days and cap
  unverified apps at 100 users, so publish/verify the OAuth app for long-lived use.
- Gmail access is read-only (`gmail.readonly`) but covers the whole mailbox the account can see,
  including labels and attachments; revoke it at <https://myaccount.google.com/permissions>.
  Drive access is read-only but covers everything the Google account can see in Drive, including
  shared files.
