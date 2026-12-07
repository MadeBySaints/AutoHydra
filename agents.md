# agents.md — rules for working in AutoHydra

This is the rulebook for coding agents in this folder. It is not product documentation; the
product docs are `README.md`, `autohydra-vm/README.md`, `index.md` (map) and `wiki.md`
(mechanics). Where this file and the code disagree, the code wins — then fix this file.

## R1 — Update the three knowledge files at the end of every run

`index.md`, `agents.md` and `wiki.md` are the project's memory. **Before you end a turn, if the
run changed anything they describe, update them.**

Update when you:

- add, move, rename or delete a file, folder, script, entry point or port;
- add or change an API route, request/response shape, env var, data file or store schema;
- change a build, test, install or launch command, or the version;
- learn a constraint, footgun or workaround a future session would otherwise rediscover;
- change a rule in this file.

Do not update them for cosmetic edits, typo fixes elsewhere, or a change that genuinely leaves
them accurate. Never describe work as done in these files before it is verified. Keep the
"Last reviewed" date in `index.md` current.

## R2 — Read before writing

1. `index.md` for the map, then this file.
2. The specific module you are about to change; for platform work also skim the migration block
   at the top of `autohydra-vm/platform/server.mjs` (it defines the live store shape).
3. `wiki.md` for the subsystem you are touching, especially "Known quirks".

This folder is a git repository (`MadeBySaints/AutoHydra`, private). `main` holds the baseline
import; feature work goes on branches. Runtime data, build output and every `.env` are gitignored —
never force-add them. Still read the code: the history starts at the import, so
`git log` explains changes made after it, not the design.

## R3 — Never expose secrets

Never print, echo, cat, log, commit or copy:

- any `.env` file (they are gitignored; templates only if one exists),
- `autohydra-vm/platform/data/secrets.json`, `connections.enc`, `vault.key.safe`,
  `%APPDATA%\AutoHydra\data\*`,
- API keys, OAuth tokens, passwords, session cookies.

Ask the user to paste a key only into the UI or a local file, never into chat. When a test needs
credentials and none are present, report the check as skipped, not passed.

## R4 — StarNet is an import, not an integration

AutoHydra does not ship, run or wrap StarNet. The MCP server, bridge and scripts were removed from
this repository, and `.agents/mcp.json` registers only `autohydra-vm`.

- The only StarNet surface is `POST /api/import/starnet` (`platform/starnet-import.mjs`): it reads
  an exported backup and returns the agent definitions it finds. It is **read-only** — never
  create, seed or "activate" an agent from a backup. The dashboard prefills the New agent form and
  saving still goes through `POST /api/agents`.
- Keep the parser tolerant of shapes (JSON, JSONL, agents nested under `agents`/`crew`/`staff`)
  but never invent a scope, model or workspace the backup does not state.
- Do not add a StarNet dependency, `STARNET_*` variable or network call back into the platform.

## R5 — Loopback only, no auth

Every service binds `127.0.0.1`. Do not add a `0.0.0.0` bind, a public tunnel, CORS `*`, or a
"temporary" open port. The Telegram channel stays outbound-only (Bot API polling): no webhook, no
inbound port, no tunnel. The APIs are unauthenticated by design and must stay local. Dev servers
you start for inspection also go on `127.0.0.1`.

## R6 — Keep runtime data out of source

| Path | Owner | Notes |
| --- | --- | --- |
| `autohydra-vm/platform/data/` | dev platform store | gitignored; `platform.json`, `secrets.json`, `connections.enc`, `runs/`, Ollama logs |
| `autohydra-vm/workspaces/` | default dev workspaces | gitignored |
| `autohydra-vm/desktop/dist/`, `desktop/logs/` | build output | gitignored |
| `%APPDATA%\AutoHydra\data`, `logs` | packaged app | never copy into the repo |
| `Documents\AutoHydra\workspaces` | packaged default workspaces | user data |

When testing, use a temp directory (or `PLATFORM_DATA` / `PLATFORM_WORKSPACES_ROOT`) instead of
writing into the user's real store. The tests already do this; follow their lead.

## R7 — Verify, then report honestly

- Use the narrowest check that covers the change: `node --test autohydra-vm/platform/test.mjs`
  for platform logic; a syntax check or one endpoint call for small server edits; a build only
  when packaging changed.
- Capture the real exit status. In Git Bash, `cmd | tail` returns `tail`'s status — redirect to a
  file or use `set -o pipefail`; `$?` after a pipe is not the command's result.
- Do not weaken or skip a failing assertion to get green. Fix the cause.
- Never launch the packaged app, the Electron window, or synthetic mouse/keyboard input, and
  never click through the user's desktop, unless the user explicitly asks. Verify shortcuts,
  versions, payloads and HTTP endpoints instead.
- End the run saying what you ran, what passed, and what you did not check.

## R8 — Preserve the shape of what exists

- ESM `.mjs` everywhere in `autohydra-vm/`; no TypeScript, no bundler, no new framework.
- The dashboard is one file, `autohydra-vm/platform/ui.html`, with inline CSS/JS and no build
  step. Match its helpers (`$`, `esc`, `api`, `toast`) and escape all interpolated user data.
- Server handlers validate input in a `valid*()` helper and throw
  `Object.assign(new Error('message'), { status: 400 })`; routes return
  `{ ok: true, ... }` / `{ ok: false, error }` via `sendJson`.
- Any mutation to `store.data` is followed by `store.save()`.
- New platform state goes through the migration block at the top of `server.mjs` with a safe
  default, so an existing `platform.json` keeps working.
- Keep dependencies to what the folder already uses (`pg` for Postgres). Prefer Node built-ins.
- The API names, tool names and copy are user-facing: match the existing tone, lowercase labels,
  short `hint` strings.

## R9 — Respect the agent/task model

Routes are `local`, `anthropic`, `openrouter`, `compatible` and `codex`. `openrouter` and
`compatible` are bring-your-own: their keys live in `OPENROUTER_API_KEY` / `COMPATIBLE_API_KEY` or
`secrets.json` (`POST /api/providers/openrouter`, `POST /api/providers/compatible`) and must never
be logged, echoed or defaulted to a shared key.

- `compatible` is any user-owned OpenAI-compatible gateway (FreeLLMAPI, LM Studio, vLLM). Its base
  URL lives in `settings.compatible.baseUrl` and is read through `compatibleBase(store)` — do not
  hard-code a second source of truth, and do not require a key (local servers are keyless). With no
  URL saved, `detectCompatibleBase(store)` searches `COMPATIBLE_DETECT_URLS` and picks the first
  that answers: the FreeLLMAPI **desktop app on 31415** before the self-hosted server on 3001, and a
  401 counts as found. A saved URL or `COMPATIBLE_BASE_URL` always wins; clearing the URL resets the
  cache so the search runs again.

- The Models tab's **FreeLLMAPI** card is a view over that same route: `GET /api/freellmapi` /
  `POST /api/freellmapi/refresh` (`freellmapiInfo()`) report the base URL, its source, the deployment
  (`compatibleTarget()`), key presence and every `{id, owner}` from `/v1/models`. Its URL and key
  fields post to `POST /api/providers/compatible`. Never add a second stored URL, key or detection
  cache for it, and never print the key.

- An agent is `name + instructions + provider + model + scope (+ workspaceId)`. Workspace scope
  **requires** a workspace; both scopes require a model unless the provider is `codex`.
- Instructions are capped at 12,000 characters, `contextTokens` 4096–131072, `maxSteps` 1–40.
- Tasks inherit the agent's provider/model/effort; agentless tasks are the legacy VM path.
- Chat is per agent and is talk only: `GET|POST|DELETE /api/agents/:id/chat` keeps one conversation
  per agent in `store.data.chats` (last 40 messages) and attaches **no tools**, so chat can never
  act on the machine. Do not route chat through `startRun()` or give it the run tool set.
- A workspace chat is a room for one workspace: `GET|POST|PATCH|DELETE /api/workspaces/:id/chat`
  keeps one entry per workspace in `store.data.workspaceChats` (last 80 messages) with an
  `invitedAgentIds` list the user changes explicitly — never invite or remove agents on your own.
  Every invited agent answers in turn with its own model (cap 8) through
  `chatCompletion(agent, history, system)` and `workspaceChatSystemPrompt()`, which names the
  workspace and the other participants; replies are stored with `agentName`, and later agents see
  earlier replies prefixed with that name. It is talk only: no tools, no run, no `startRun()`.
  An agent can only join the chat of the workspace it is assigned to (`agent.workspaceId`), which
  `PATCH` enforces with a 400.
- An agent has `memory` (≤8000 chars, injected into every run's system prompt, appended by the
  `remember` tool) and `dailyTokens` (0 = no cap, enforced in `startRun()` with HTTP 429). Both are
  agent state: never edit them from a connector or a chat reply.
- An agent also carries a **session**: the goal, outcome, tools and one-line result of its last six
  runs (`agent.session {entries, runs, updatedAt}`). `updateAgentSession()` writes it in
  `finishRun()` and `sessionText()` injects it into the next run's system prompt. It is state, not
  input — `validAgent()` never accepts it from a client, and
  `DELETE /api/agents/:id/session` is the only way to clear it. Keep it bounded (6 entries,
  4000 characters) so it can never crowd out the agent's instructions.
- Run files live in `platform/data/runs/<runId>/` (`shot-N.png` and `outbox/`). `pruneRunFiles()`
  runs at boot and hourly: it deletes a folder whose run is no longer in the store (runs are capped
  at 50) and any screenshot or outbox copy that run does not list, with a 10-minute grace so an
  active run's fresh files are never touched. Never widen it past `runs/<runId>/` into
  `platform/data` or a user's own folders.
- The Telegram channel (`telegram.mjs`) is bring-your-own too: token from `TELEGRAM_BOT_TOKEN` or
  `secrets.json`, paired `settings.telegram.chatIds` as its only authorization, and `notify()`
  must never throw into a run. Never widen it to unpaired chats or add a webhook.
- `deliver` is the only way a file leaves a run. It copies one host-reachable file into
  `runs/<runId>/outbox/` (25 MB cap) and lists it on `run.outbox`; `/api/files/:runId/outbox/:file`
  serves only names the run lists. Never widen that route to arbitrary paths or directories.
- A run may carry a Night Shift **leash** (`leash {minutes, tokens}`, 0 = off). Enforce it in
  `checkLeash()`, before every tool in `makeExecutor()` and with the wall-clock timer; a spent
  leash ends the run as `capped` with `run.leash.hit` set. Never turn it into a soft warning.
- `platform/cli.mjs` (`hydra`, `hydra.cmd`) is a thin HTTP client of the loopback API plus one
  `POST /api/runs`. Keep run logic in `server.mjs`, and keep one-shot tasks `oneshot: true` so
  `finishRun()` deletes them.
- `ask_user` is the only way an agent may ask a question. It pauses the run as `awaiting_input` and
  is settled by `POST /api/runs/:id/answer`; never add a second question mechanism, and never let a
  run block without a timeout (the approval timeout is reused).
- GUI tools (`open_url`, `click`, `type_text`, `key`, `screenshot`) always target the desktop
  VM, regardless of agent scope. Do not repurpose them for host work.
- Never seed, auto-create or "activate" agents. The built-in catalog is
  `autohydra-vm/platform/profiles.mjs`; it is read-only and only prefills the New agent form.
  Nothing is written to the store until the user presses Save.

## R10 — Versions live in five places

Bump all of them together, or the app, the CLI and the MCP handshake disagree:

1. `autohydra-vm/desktop/package.json` → `version`
2. `autohydra-vm/desktop/package-lock.json` (root `version` + `packages[""].version`)
3. `autohydra-vm/platform/package.json` **and** `platform/package-lock.json`
4. `autohydra-vm/mcp/server.mjs` → `SERVER_INFO.version`
5. `autohydra-vm/platform/cli.mjs` → `VERSION` (`hydra --version`)

`index.md` and `wiki.md` also print the release number in their header — update them in the same
edit. A dependency's own `0.2.0` (for example `chromium-pickle-js`) is not ours: only the root and
`packages[""].version` fields change in the lock files.

## R11 — Packaging rules

- `npm run dist` inside `autohydra-vm/desktop` builds both targets: `portable`
  (`dist/AutoHydra.exe`) and `nsis` (`dist/AutoHydra-Setup-<version>.exe`). `npm run pack` builds
  `win-unpacked/` for inspection.
- Do not remove the `portable` target: `AutoHydra.cmd`, `build-desktop.cmd` and
  `make-shortcut.ps1` all point at `dist/AutoHydra.exe`.
- Do not enable `runAfterFinish` or per-machine install without being asked; silent install is
  `/S` and installs under `%LOCALAPPDATA%\Programs\<package name>`.
- `deleteAppDataOnUninstall` stays `false`; uninstalling must not destroy user data.
- The build is unsigned on purpose. Do not claim "signed" or add a certificate.
- Keep the local install current. After any change that affects the UI (`platform/ui.html`,
  the routes it calls, `runtime.mjs`, `connectors.mjs` or the desktop shell), rebuild and reinstall
  in the same run: `npm run dist`, then run `dist/AutoHydra-Setup-<version>.exe /S` once AutoHydra
  is closed (never kill it yourself). Verify the installed `resources/platform` payload contains
  the change before saying it is installed; if the app is open, say the install is pending rather
  than force-closing it.
- The app icon is `autohydra-vm/desktop/build/icon.ico` (plus `build/icon.png`), declared as
  `build.win.icon`; electron-builder uses it for the exe, installer and shortcuts. Keep the ICO a
  multi-size file (16–256) so Explorer and the taskbar both look right.
- `extraResources` copies the whole `../platform` tree (minus `data/`) — a new platform module is
  packaged automatically, but `platform/node_modules` is copied separately and must stay in sync.

## R12 — Docker and the VM

- Never `docker rm -f`, `docker volume rm`, `docker image prune` or `docker system prune` without
  an explicit request; they destroy the desktop home and image.
- `docker stop autohydra-vm` / `docker start autohydra-vm` are the normal cycle. The control API is
  a separate host process and is not restarted by Docker.
- A container restart leaves `/tmp/.X1-lock`; `entrypoint.sh` removes stale locks. If the desktop
  stops appearing, check that before rebuilding.
- The platform launches Docker Desktop and the `autohydra-vm` container when it boots, unless
  `PLATFORM_AUTOSTART_DOCKER=0` or `PLATFORM_NO_VM=1`. It never installs Docker or Ollama on its
  own: only the dashboard's **Set up** buttons run `winget install Docker.DockerDesktop` /
  `Ollama.Ollama` (through `runtime.mjs`), and only after the user confirms. A failed install is
  retried once elevated (`Start-Process -Verb RunAs`, so Windows asks for permission), then
  reported from a real filesystem probe — never from winget's exit code. The packaged app must
  stay unsigned.
- The other tools are winget actions too, and only from a dashboard button. `createToolsManager`
  in `runtime.mjs` installs a missing package and upgrades an installed one for `WINGET_IDS.ollama`,
  `.freellmapi`, `.codex` and `.claude` (`POST /api/runtime/tools/install {key}`). Verify by
  re-probing the real state, never by winget's exit code, and never upgrade without that press.
  Only FreeLLMAPI has launch/stop there (`/api/runtime/tools/launch|stop`, exe from
  `findFreeLLMAPI()`, port 31415); Ollama keeps its own manager. `winget list` is parsed once and
  cached 60 s — do not call it per request.
- winget only knows what **it** installed. `install()` reads the fresh `winget list` row first: no
  row means the tool came from its own installer (the Codex CLI does) and only its own updater
  works — `codex update`, never `winget upgrade OpenAI.Codex`. A row with no available version is
  already current: answer `{ current: true }`, do not run winget to "confirm" and report the no-op
  as an error. A running app package (Claude) cannot be replaced — refuse with 409 and say to quit
  it; winget exits 0 on that failure, so the registry version is the only proof.
- An **upgrade is not "still installed"**: the **winget registry** version must move (an upgraded
  Ollama package keeps serving its old build until it restarts — that is not a failed upgrade), or
  `upgradeLanded()` when the installed version was unknown, and the tool action fails with 502 when
  it did not. Never report an update from winget's exit code, and never call an unchanged version
  updated. Docker has the same button (`POST /api/runtime/docker/update`, phase `updating`) and says
  it is up to date rather than failing when winget has nothing newer.
- The desktop is not a security boundary (shared kernel, `--no-sandbox` Chromium, network
  access). Say so rather than implying isolation.

## R13 — Tests and the smoke run

- `node --test autohydra-vm/platform/test.mjs` is hermetic: fake VM, fake OpenAI-compatible model,
  fake Claude, fake OpenRouter, fake OpenAI-compatible endpoint (including port discovery), fake
  Telegram. Safe to run any time; last known result 26/26.
- `node autohydra-vm/smoke.mjs` is **live**: it clicks, types, opens Chromium in the VM and writes
  screenshots to `%TEMP%`. Run it only against a VM you are allowed to disturb.
- A test that only compiles something is not evidence of behavior. Report the distinction.

## R14 — Smallest sufficient change

Do the asked work completely, and nothing around it: no unrequested refactors, reformatting,
renames, new dependencies, extra endpoints or "while I was here" cleanups. If a change would
alter an external contract (API shape, tool names, file layout, packaged paths),
stop and surface it instead of doing it quietly.

## R15 — No legacy files; git history and the three docs are the archive

Do not keep superseded files "just in case": old installers, old installed copies, exported
releases, `win-unpacked/`, `.blockmap` files, renamed duplicates, `.bak` / `.old` / dated copies,
backups of a file you just replaced, or dead scripts. When a build, install, rename or refactor
replaces something, delete the old one in the same run. If you are not sure something is still
needed, check the code and these docs first, then ask once — never silently accumulate.

What is worth keeping lives in exactly three places: **`wiki.md`** for how it worked,
**`index.md`** for where it lived, **`agents.md`** for the rule it taught. Git history holds the
old bytes. A leftover copy in the working tree is not memory, it is clutter.

`dist/`, `node_modules/` and `desktop/logs/` are regenerable or disposable and are gitignored;
never commit them, and rebuild rather than archiving build output.

This rule does **not** license deleting user data or anything outside the repo: platform data in
`platform/data/`, `%APPDATA%\AutoHydra` and workspaces go only on an explicit request.

## R16 — Track the work on the project's BoardHydra board

The owner wants to *see* a run, so every non-trivial run is mirrored on its board before, during
and after the work. The AutoHydra board is on <https://boardhydra.com> (board id
`0d09b4a77b9c2a0fc7f932d4`, lists **To Do → Doing → Review → Waiting on you → Blocked → Done**,
labels *Priority, Idea, Blocked, release, docs, needs owner, shipped, agent*).
- Automations do the bookkeeping, so never hand-fix what a rule already covers: *Completed → Done*
  moves a completed card and clears labels; *Done means complete* ticks `dueComplete` (and the
  checklist) for anything dragged into Done; *Reopen → back to start* sends an un-completed card to
  To Do; *Commit pinned → shipped* tags a card when a `bh-` commit pins to it. *Waiting on you* is for
  what only the owner can do (looking at the UI, deciding something) — say so in the card.

- The board is the run's memory, not a receipt. Open a card for each deliverable **before** starting
  it (one card = one shippable step, a `desc` saying what done means, and a `checklists` list of the
  steps), move it to **Doing** when you start, to **Review** once it builds and its check passes,
  and to **Done** when it is merged/installed — as the work happens, not in one batch at the end.
- Finishing a card is the **Mark complete** button: `PATCH /api/cards/:id {dueComplete: true}`. The
  owner's **Completed → Done** automation then moves it to **Done** and clears its labels, so a done
  card stays visible. `closed: true` is something else — it *archives* the card and the board then
  reads as untouched (that is what happened to the 0.3.0 cards on first pass); never set it unless
  the owner asks.
- The board is the owner's, so personalise it when it helps: `PATCH /api/boards/:id` takes `desc`,
  `background`, `accent` and `chipStyle` (accent must be one of the board's own swatches — a 403
  saying "unlock that board color in the Shop first" is not a bug), a list style is `PATCH
  /api/lists/:id {style:"ember"}` with the bare name, and `GET /api/boards/:id/automations` lists the
  rules (`Completed → Done`: trigger `card_completed`, actions `move_to_list` + `remove_all_labels`).
  Add a rule only when it removes work, and read the automation list before assuming one does not
  exist.
- The look is set for this board (neon-cyan accent, *Hydra scales* background and panel, *spectrum*
  chip, a style per list). In the UI, colours and backgrounds live under **Settings**, a list's style
  under its **...** menu, the chip under the brush beside the board name, and the top bar / boards
  panel under the two paintbrushes. Leave them alone unless the owner asks for a change; they are
  account-wide for the chrome, not per board.
- Keep a **To Do** backlog of the known next steps — blockers, deferred verification, the follow-up
  the owner did not ask for yet — so a later run starts from the board instead of rediscovering
  them. The card is the thing the owner reads; update it before you update the docs.
- Every card has a tag `bh-` + the last 8 characters of its id. **Put the tags of the cards a commit
  advances in the commit message** (`Bump 0.3.0 (bh-b53ebcb5, bh-5d0a77cb)`) — BoardHydra pins that
  commit to the card. One tag per card the commit finishes; do not invent tags.
- Reads: `GET /api/v1/boards` and `GET /api/v1/me` with `Authorization: Bearer <key>`. Writes are
  not all on the public API yet, so create/update through the signed-in browser tab
  (`POST /api/boards/:id/cards {name, idList, desc, checklists}`, `PATCH /api/cards/:id {idList,
  dueComplete, idLabels, desc, checklists}`, lists and labels under `/api/boards/:id/lists|labels`).
  `GET /api/boards/:id` omits closed cards; `/api/boards/:id/archive` lists them. Re-read the board
  after writing and act on what came back.
- The API key lives with the owner and in the browser session: never commit it, never print it, and
  never put it in `ui.html`, the platform store or a log. It does not belong in the repo at all.
- A card is a report, not a gate: if the board is unreachable, do the work and say so in the final
  message instead of stalling the release.

## Checklist before replying

- [ ] Did I read `index.md`, this file and the module I changed?
- [ ] Did I keep secrets and loopback-only intact, and the StarNet import read-only?
- [ ] Did I verify with a real exit status, and note what I could not check?
- [ ] Did I bump all four version locations if the version changed?
- [ ] **Did I update `index.md`, `agents.md` and `wiki.md` where this run made them stale?**
- [ ] Did I delete whatever this run superseded, instead of leaving it in the tree?
- [ ] Is every card for this run in the right list, with its `bh-` tag in the commits (R16)?
