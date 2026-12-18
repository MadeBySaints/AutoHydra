# AutoHydra — a virtual computer you can watch and automate

A real Linux desktop in a container: Debian + XFCE at 1440×900, with Chromium, a terminal,
Thunar and the usual desktop apps. You watch it in the AutoHydra desktop window (a browser
URL still works too); an agent (or a script) drives it with screenshots, mouse, keyboard and
a shell.

On top of it sits AutoHydra, a small automation platform: agents with their own model and scope,
workspaces with read-only reference directories, durable runs with a step log, a scheduler,
and a choice of model — local Ollama, Claude, or Codex. The desktop itself needs no account;
the cloud providers are optional.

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
from the tray icon's menu, or choose **Options → Desktop app → Shut down** to quit on close. Scripts
quit a running copy with `AutoHydra.exe --quit` (pass the same `--user-data-dir` if it was started
with one); the command returns at once, so wait for the running process to exit. With nothing
running it does nothing.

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
- Both APIs require a token. In a browser, sign in first with `./hydra open`. For `curl`, add
  `-H "x-autohydra-token: $(cat autohydra-vm/platform/data/vm-client.token)"` (desktop tools only; the file is
  in `%APPDATA%\AutoHydra\data` for the packaged app).
- Direct noVNC: <http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale&bell=off>
  (available after the viewer page has started it once)

Stop the container with `docker stop autohydra-vm`; start it again with `docker start autohydra-vm`
(the API process is separate). The desktop's home directory lives in the `autohydra-vm-home`
volume, so files survive restarts. `docker rm -f autohydra-vm` replaces the container;
`docker volume rm autohydra-vm-home` wipes the disk.

## HTTP control API

Everything is bound to loopback. There is no auth: it is a local sandbox, not a service.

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
curl -s -X POST 127.0.0.1:8790/open -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'
curl -s 127.0.0.1:8790/screenshot.png -o shot.png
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
(`start.sh` runs it in the foreground). Set `VM_API_URL` if you move the API.

Typical loop: `vm_status` → `vm_screenshot` → `vm_click` on what you saw → `vm_type` →
`vm_screenshot` again to confirm.

Agents work in one coordinate space: `vm_screenshot` is always 1280×800, and the `x`/`y` given to
`vm_click` and `vm_scroll` are pixels of that image (the tools map them to the 1440×900 display).
The same holds for the platform's own `screenshot` and `click` tools. The HTTP control API above
is not scaled: it takes desktop pixels.

## Platform (agents, workspaces, tasks, runs)

`start.sh` also launches the control plane at <http://127.0.0.1:8791>.

An **agent** is a name + instructions + model + scope. A **task** is a goal that runs as an
agent. A **workspace** is a real host directory; agents see it as `/workspace` (writable) plus
any number of `/context/<name>` read-only directories.

A **run** records one step per tool call. A read step logs one line — `read file: <path>` with its
line and character count — and never the file's text, so the log stays readable. The model still
receives the whole file; every other tool keeps its output in the log.

### Office and the map builder

The dashboard's landing tab has three modes: **HUD**, **build** and **Setup**. Build edits one map
per office: pick a backdrop and a size (16–64, or a custom 8–96), then place top-down sprite pieces
from six Kenney packs on five permanent layers (ground, walls, props, character and overhead) and up
to eight extra named layers. Floors stay on **ground**; every other sprite can use any layer. Use
**draw** to paint a selected tile along a click-and-drag path. Layers control draw order; `R` rotates
the held or selected sprite. The palette filters sprite categories, and a piece placed on an
occupied cell of the same layer replaces the old one. Maps are files in
`platform/data/maps/<officeId>.json`; only the open office's map is in
memory. A map is never a field in `platform.json` or `/api/state`. `GET /api/office/assets`
returns the 1,646-piece catalogue with its categories, `GET|PUT|DELETE /api/offices/:id/map` reads,
saves and clears one map, and `GET /office/packs/<path>` serves a manifest-named PNG, GLB or
texture only when
`platform/office/packs/manifest.json` names that exact path. See `docs/map-builder-plan.md`; the
workstation design is `docs/office-stations-plan.md`.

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

### Agent profiles

`platform/profiles.mjs` ships a catalog of 20 ready-made agents — inbox organizer, video game
developer, sound engineer, data analyst, DevOps, technical writer, code reviewer, release manager,
security auditor, API designer, UX writer, meeting scribe and more. They are **not**
created on boot: the dashboard lists them under **Agent profiles**, and **use** copies one into
the New agent form (name, instructions, scope, effort, context size, step budget). Nothing is
written to `platform.json` until you press Save. Edit the file to add your own.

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
creates task cards and never starts a run itself.

Each agent's own one-to-one chat (**chat** on the agent card) and each named conversation in the
chat dock are different: a message starts a real one-shot run for that agent with its skills,
permissions, approvals, questions, danger checks, token budget and tool-step limit (trigger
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
| **Machine** | file tools + shell on the host | Reads are free. Every shell command and every write outside `/workspace` pauses the run for Approve/Deny in the UI. |
| **Legacy VM** (tasks with no agent) | VM shell + GUI | Original behaviour, kept so existing tasks keep working. |

GUI tools (`open_url`, `click`, `type_text`, `key`, `screenshot`) always target the desktop VM.

### Default model (Models tab)

The header’s **Options** tab sets the default **route**, **model** and **effort**. New agents and
custom tasks inherit them; existing agents keep their pinned choice. You can still override the
route, model and effort on any agent.

- **Route** is the provider: Local LLM (Ollama), Claude, or Codex.
- **Model** is a dropdown of the route’s models, built from what the provider currently reports.
  Codex shows a single “Codex default (CLI)” entry. A saved model that the route no longer lists
  stays as an “— not listed” option, so it is never silently replaced. The Local LLM card lists
  every model Ollama reports (native `/api/tags`, falling back to `/v1/models`).
- **Effort** is `auto` (send nothing), `low`, `medium`, or `high`. It maps to Ollama’s `think`
  level, Claude’s `output_config.effort`, and Codex’s `model_reasoning_effort`. If a model
  rejects the effort value, the run retries at the model default and records a note.

#### Local model advisor

The Options tab reads this computer’s CPU, RAM, GPU/VRAM and the free space on the models
folder, then recommends an Ollama model that fits. Ranking prefers a model that fits entirely in
VRAM, supports tool calling (agents cannot act without it), and is already installed; the
alternatives list keeps at least one model available to download.

- **Refresh models** asks the running Ollama server for its model list again, so a model pulled
  from another terminal appears without restarting AutoHydra.
- **Download** streams `ollama pull` for the chosen model. Set **Models folder** to choose where
  it is stored. If the folder differs from the one Ollama is serving, AutoHydra restarts Ollama
  with `OLLAMA_MODELS` pointing there after you confirm; models in the old folder are not listed
  until you switch back.
- **Restart Ollama** stops the `ollama serve` process (not `ollama run` clients) and starts a new
  one with the chosen models folder and `OLLAMA_CONTEXT_LENGTH` (8k–128k). That is the server
  default; agents still ask for their own per-run `num_ctx`. A restart is refused while a local
  run is active. The Ollama tray app closes because AutoHydra starts and owns its own server.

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
- The **Skills** tab sets which tool packs each agent is given: `terminal`, `files`, `browser`,
  `desktop`, `ask`, `memory`, `deliver` and `connectors`. The list lives on the agent
  (`agent.skills`, catalog order, no field means all of them), the run is given only those tools,
  and `makeExecutor()` refuses a tool from a station that is off. Chat runs use the same grant and
  gates; the system prompt lists open and closed skills so an agent tells you what is missing
  instead of pretending to act.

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
| MCP server | command + environment (token) | every tool the server advertises |

Every built-in connector is read-only: there are no send, write or delete tools. MCP tools can
act outside that boundary, so each MCP tool call pauses for Approve/Deny unless you approve all
for the run. Connections apply to local and Claude runs (Codex has its own MCP support).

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

### Models at once (VRAM guard)

**Options → Automation → Models at once** sets how many runs may be active together: 1–100, or
**unlimited**. The default is 1, which queues every other run; a queued run shows `queued`, starts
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

It is a thin client of the loopback control plane (8791, started by `start.sh` or the app), so
agents, approvals, briefs and the OUTBOX are the same. It creates one ephemeral task for the run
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
the old first `/start` still works only when no code is active and no chat is paired. The settings
also hold `agentId`, the phone agent. From a paired chat, `/agents` lists agents, `/agent
<number|name>` selects one, and any plain message starts a one-shot task for that agent (trigger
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

AutoHydra is a host-native Tauri + Node sidecar: providers are adapters, each agent is pinned to
a model in its dossier, and the app itself does not hold a Docker VM. Its Ollama adapter speaks
`/api/chat` with a context ladder. Here the platform is also host-native; only the optional
desktop VM and the workspace sandbox are containers. `bash autohydra-vm/start.sh --no-vm` runs the
platform, file tools and machine-scope host shell without starting the desktop at all, leaving
the RAM and VRAM to Ollama.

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
| GET | `/api/state` | tasks (one-shot chat, phone and CLI tasks are hidden), runs, agents, offices, workspaces, departments, crews, settings, VM status |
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
| GET/POST | `/api/workspaces` | list / create; a studio carries `officeId` and `order` |
| PATCH/DELETE | `/api/workspaces/:id` | edit / remove (files are untouched) |
| POST | `/api/workspaces/:id/office` | move a studio to another office `{officeId}` |
| POST | `/api/departments` | create a department inside one studio |
| PATCH/DELETE | `/api/departments/:id` | edit / remove; a delete ungroups tasks only when no crews are left |
| GET/POST | `/api/crews` | list / create a crew inside one department |
| PATCH/DELETE | `/api/crews/:id` | edit / remove; a delete only unseats its agents |
| POST | `/api/crews/:id/members` | `{add[], remove[]}` — move agents in or out |
| GET/POST | `/api/workspaces/:id/chat` | read the room chat / send a message (every invited agent answers) |
| PATCH | `/api/workspaces/:id/chat` | `{invitedAgentIds}` — invite agents assigned to this workspace |
| DELETE | `/api/workspaces/:id/chat` | clear the room chat (invites stay) |
| GET/POST | `/api/dock/chats` | list named dock chats (each summary has `busy`, plus `agentChats`) / create one with `{agentId, title?}` |
| GET/PATCH/DELETE | `/api/dock/chats/:id` | read one chat (`busy`, messages), rename with `{title}`, or delete it |
| POST | `/api/dock/chats/:id/messages` | `{message}` — start a chat run; returns `{ok, chat, run_id, status}` at once, 409 while a run is active |
| GET/POST/DELETE | `/api/agents/:id/chat` | read the agent's chat (`busy`, plus `run_id` and `run` while active) / send `{message}` to start a chat run (same prompt return and 409 rules) / clear it |
| GET | `/api/profiles` | read-only agent profile catalog (creates nothing) |
| GET/POST | `/api/agents` | list / create |
| PATCH/DELETE | `/api/agents/:id` | edit / remove |
| DELETE | `/api/agents/:id/session` | forget the runs the agent carries into its next run |
| POST | `/api/import/starnet` | `{backup}` — read a StarNet export and return its agent definitions (writes nothing) |
| GET/POST | `/api/tasks` | list (hidden one-shot tasks omitted) / create |
| PATCH/DELETE | `/api/tasks/:id` | edit / remove |
| POST | `/api/tasks/:id/run` | queue or start a run |
| POST | `/api/runs` | `{goal, agentId?, provider?, model?, maxSteps?, leash?: {minutes, tokens}}` — one-shot run (trigger `cli`); its hidden task is deleted when the run ends |
| GET | `/api/runs/:id` | full run with steps and any pending approval |
| POST | `/api/runs/:id/cancel` | stop one queued/running run (not the emergency stop; returns the run) |
| POST | `/api/runs/:id/approval` | `{approve, all}` for a waiting run |
| GET | `/api/connectors` | connector catalog and configured connections (no secrets) |
| POST | `/api/connections` | `{type, name, fields}` — add a connection |
| POST | `/api/connections/:id/test` | check credentials and list tools |
| POST | `/api/connections/:id/oauth/start` | begin Drive/OneDrive authorization |
| DELETE | `/api/connections/:id` | remove a connection and its credentials |
| GET | `/api/telegram` | bot status: `configured`, `tokenSource`, `enabled`, `running`, `chatIds`, `agentId`, `pairing` (`{active, code, expiresAt, url}`), `bot`, `error`; the token is never returned |
| POST | `/api/telegram` | `{token?, enabled?, chatIds?, agentId?}` — save the bot token or update the phone settings; an invalid `agentId` is 400 |
| POST | `/api/telegram/pair` | make a one-time 10-minute pairing code (enables polling); returns `{code, expiresAt, url}`, where `url` is the `t.me` deep link when the bot username is known |
| POST | `/api/telegram/unpair` | `{chatId}` — forget one paired chat |
| POST | `/api/telegram/test` | send a test message to the paired chats |

Run triggers are `manual`, `schedule`, `chain`, `cli`, `telegram` and `chat`. Chat messages and
plain messages from a paired phone create hidden one-shot tasks and start runs with trigger `chat`
or `telegram`; `finishRun` removes those tasks, appends the reply to a chat run and sends the
Telegram notice for a phone run. One-shot tasks (`oneshot: true`) are hidden from `/api/tasks` and
`/api/state` and swept on boot. The emergency stop blocks every trigger except `manual` and `chat`,
which need the owner present; every permission, approval and budget gate still applies.

Data lives in `platform/data/` (gitignored): `platform.json`, `secrets.json`,
`connections.enc` (encrypted connector credentials), `ollama.log` (server output after a
restart), and `runs/` for screenshots and delivered files. Default workspaces live in
`autohydra-vm/workspaces/` (also gitignored).

Run files are cleaned up for you: on boot and hourly the platform deletes `runs/<id>/` folders for
runs that fell out of the 50-run history, plus any screenshot or delivered file the run no longer
lists. Files younger than ten minutes are left alone, so an active run is never disturbed.

Offline tests (fake VM, fake local model, fake Claude — no spend):

```bash
node --test autohydra-vm/platform/test.mjs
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
