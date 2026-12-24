# The World pivot — the Architect, the soul and the World

Status: **planned, built in source on `feat/world` and installed as 0.52.0 (2026-12-24)**, branched
from `feat/agent-lives` (`746db54`); `main` is untouched at `c06218c`; version stays **0.52.0**.
The build record at the end says what was verified and what was not.

## The request (saved verbatim, 2026-12-24)

> we are going to pivot a little with this project. we need to come up with a plan. we wont have to change a ton, but the way the app operates will be fundamentally different. As the user you are building a world one piece at a time. the world becomes the main focus and the app will still function the same. with agents able to act as independent models on the users machine.
>
> the flow would go something like this:
>
> The user intro tells the user they need to create a main agent - the architect.
>
> The architect is the ultimate coordinator and the ultimate decision maker - he needs to have a soul
>
> The guide then leads them into the architect creator screen. The architect is the one being on the planet that has goals (aligned to what the user wants to accomplish) and has full control over ensuring everything runs smoothly.
>
> swarm agents to continue. use the board for planning etc, you know the routine

## 1. Short version

AutoHydra stops opening on a dashboard of tasks and becomes **a world the user builds, one piece
at a time**. The World is the home screen and the main focus. Its first piece is its
**Architect**: one agent that has a **soul**, holds the user's **aim**, decides, assigns work and
keeps everything running. Everything AutoHydra already does stays: the same tabs, runs, tasks,
offices, Watch, Agent Lives, models, skills, connectors and safety gates. The Architect is made
from the parts already here: a normal agent (own model route, scope, skills, permissions), Agent
Lives (its goals, memories, journal, schedule) and one new coordination tool.

The flow:

1. **Intro.** A new store opens on the world intro. It says the user is building a world and
   needs a main agent, the Architect. Primary button: **Create the Architect**.
2. **Architect Creator.** The guide opens the creator screen: name, the user's aim, the soul
   (purpose, values, voice, boundaries), the model on this machine, and how independent the
   Architect should be. **Awaken the Architect** creates the world, the Architect, its soul, its
   first goal and its Agent Lives record in one step.
3. **Guide.** The guided tour starts with the World and the Architect, then the existing stops.
4. **World tab.** The home tab shows the Architect, its soul and goals, what the world aims at,
   and the pieces the user has added so far, with one "add a piece" action per kind.

Non-negotiables:

- **The Architect decides inside the aim and inside the gates.** "Ultimate coordinator and
  decision maker" never bypasses the owner's automation switch, emergency stop, permissions
  (`Never` always wins), the danger policy, approval prompts, Agent Lives budgets or the run
  queue. It gets no second executor and no hidden network path.
- **No new dependency, port, key or public bind.** Loopback only, per-launch token, ESM `.mjs`,
  one-file `ui.html`.
- **Existing stores keep working.** `world` and `soul` have safe defaults; the intro still
  shows only for an empty store; existing owners can create or adopt an Architect from the
  World tab; every old route and tab behaves as before.
- **Pieces are views, not a second database.** The World tab reads agents, offices, workspaces,
  tasks, runs and the Architect's own Agent Lives record. No `world.pieces` array duplicates
  them.

## 2. What does not change

- Tabs: Office (HUD, Watch, Build, Setup), Agents, Tasks, Activity (Runs, Summary, Machine),
  Models, Settings. **World** is added as the first top-level tab and the landing view.
- Routes: every existing `/api/*` route, request shape and status code. Agent Lives routes and
  file layout (`data/lives/<agentId>.json`) stay as they are.
- Agent model: provider routes, per-agent scope/skills/permissions/style/character, workspaces
  and offices, departments, crews, the bench rule, the guided-tour mechanics.
- Safety: loopback and token auth (`local-auth.mjs`, `request-guard.mjs`), `Never` permissions,
  `ask` prompts, the danger policy (`guard.mjs`), automation switch and emergency stop, run
  limits, step limits, daily token caps, Agent Lives quiet hours/backoff/budgets, hidden
  `oneshot` tasks, secret paths (`secret-guard.mjs`) and the read-only StarNet import.
- Agent Lives boundary: life data stays in `data/lives/<agentId>.json`, out of `platform.json`,
  `/api/state`, the agent backup and other agents' prompts. The Agent backup carries the soul
  like it carries instructions — the soul is agent state, not life data.

## 3. Vocabulary

| Word | Meaning |
| --- | --- |
| **World** | The user's whole project in AutoHydra: one living place with an aim, an Architect and the pieces added over time. Stored in `store.data.world`. |
| **Aim** | The user's plain-words answer to "What do you want your world to become?" (`world.aim`). The Architect's first goal comes from it. |
| **Architect** | The main agent: `world.architectId` points at one agent. It has a soul, goals in Agent Lives and the `create_task` coordination tool. |
| **Soul** | The Architect's persistent self (`agent.soul`): purpose, values, voice and boundaries. It is validated, carried in the agent backup and placed in every run prompt. |
| **Piece** | Anything added to the world: the Architect (first), beings (agents), places (offices and studios), work (tasks, goals, runs) and the chronicle (journal, memories, delivered files). The World tab counts and lists them from live records. |

## 4. Data model

### 4.1 `store.data.world`

Added by the migration block at the top of `server.mjs`; never in a backup, never required by an
old store.

```json
{
  "name": "My world",
  "aim": "Write and publish my fantasy novel series",
  "architectId": "agent_…",
  "workspaceId": "ws_…",
  "createdAt": "2026-12-24T…Z",
  "updatedAt": "2026-12-24T…Z"
}
```

| Field | Rule |
| --- | --- |
| `name` | trimmed, 1–80 characters when set. A fresh store keeps `""` in the record; the UI, the creator and the prompt block use `My world` as the display fallback. |
| `aim` | optional, trimmed, 0–600 characters |
| `architectId` | `""` or the id of an existing agent. A missing agent on boot is cleared. |
| `workspaceId` | `""` or the id of an existing workspace. A missing workspace on boot is cleared. The creator sets it to the studio the Architect works in. |
| timestamps | server-owned ISO strings |

- `normalizeWorld(value, { agentExists, workspaceExists })` is the forgiving read used by the
  migration (drops dangling ids).
- `validWorld(body, existing, { agentExists, workspaceExists })` is the strict PATCH check:
  omitted fields keep their current value; bad text or a missing agent/workspace is a 400 with a
  short sentence naming the field.

### 4.2 `agent.soul`

Stored on the architect agent (any agent may carry a soul; only the creator writes one by
default).

```json
{
  "purpose": "Keep the world moving toward what the owner is building.",
  "values": ["Tell the truth about what was done", "Small steps that finish"],
  "voice": "Calm, direct, no filler.",
  "boundaries": "Never spend money or delete the owner's work without asking.",
  "updatedAt": "2026-12-24T…Z"
}
```

| Field | Rule |
| --- | --- |
| `purpose` | required when a soul is set; trimmed, 1–400 characters |
| `values` | 0–8 strings, each trimmed 1–60 characters (empty entries dropped) |
| `voice` | optional, 0–200 characters |
| `boundaries` | optional, 0–400 characters |
| `updatedAt` | server-owned ISO string, set when the soul changes |

- `normalizeSoul(value)` is forgiving (bad/old shapes become `null` or clean fields) and used on
  read; `validSoul(value)` is strict and used in `validAgent`, the creator and the backup
  importer. `null`/empty clears the soul. Unknown keys are ignored like other validators.
- `soulText(soul)` is the prompt block (empty string when there is no purpose):
  `Your soul (who you are; keep it in every decision): Purpose / Values / Voice / Boundaries`.
- The agent backup adds `soul` to `BACKUP_EXTRAS`: written when set, validated on import, and an
  old backup without it imports unchanged.

### 4.3 The Architect's Agent Lives record

The creator seeds the existing Agent Lives v1 record through `livesStore.save(agentId, …)`. No
new life fields, caps or routes.

| Field | Seed |
| --- | --- |
| `enabled` | `true` in every mode: `canAutoRun` refuses `draft`, so **Run now** and chat work from the first minute while nothing ever runs on its own |
| `mode` | the creator's choice: `draft` (Only when I ask), `assist` (Work with my approval, default) or `autonomous` (Decide and act on its own) |
| `bio` | `soul.purpose` (≤ 400 characters) |
| `goals` | one enabled goal: `goalFromAim(aim)` (≤ 120 characters), `cadenceMinutes: 240` |
| `allowedTools` | `["create_task"]` in `autonomous`; `[]` otherwise |

All Agent Lives limits still apply (one run at a time, quiet hours, daily runs/tokens/outbound,
backoff, auto-pause after three failures, automation switch and emergency stop). Goals stay
owner-edited in v1 (Watch → Agent Lives); the Architect works on them and journals.

### 4.4 Pieces are derived

The World tab computes the pieces from what already exists: agents, offices, workspaces, tasks,
runs, OUTBOX entries and the Architect's Agent Lives journal/memories. Nothing is copied into
`world`, so deleting an agent, office or task changes the World tab immediately and no second
source of truth can drift.

## 5. The Architect

### 5.1 Soul in every prompt

`operator.mjs` `buildSystemPrompt({ …, soul, world })` adds, right before the instructions:

- `soul` — `soulText(agent.soul)`, for any agent with a soul, in work runs and life runs;
- `world` — `architectBlock(…)`, only for the agent whose id is `world.architectId`.

`runAgent()` passes both through; `server.mjs` `resolveConfig()` builds them from the store.
Empty values add nothing, so prompts for every existing agent stay byte-identical (the existing
operator tests assert this). Agent chat runs are normal runs (`trigger: "chat"`), so the soul
reaches chat too. The workspace-chat coordinator prompt also gets the soul when the coordinator
has one. Codex/OpenCode delegates do not use `buildSystemPrompt`; the creator therefore offers
only tool-loop routes (local, llama.cpp, Claude, OpenRouter, OpenAI-compatible).

### 5.2 The world block

`architectBlock({ world, architectId, agents, tasks, runs })` in `world.mjs` is a pure function
bounded to about 3,200 characters. It returns `""` when `world.architectId !== architectId`. For
the Architect it says:

- it is the Architect of this world, its name and the owner's aim;
- it is the ultimate coordinator and decision maker inside the aim: decide what matters, assign
  work to the right agents, keep everything running; use the soul; ask the owner only when a
  choice is truly theirs or a permission needs them;
- it has `create_task`: name another agent, give the whole job, `start: true` to start it now
  (only while automation is on and the stop is off) or `everyMinutes` to repeat it; assign real
  work and never invent results;
- **Agents in this world** — name, category, model, which one is the Architect, and whether each
  is running right now;
- **Open tasks** — up to 12 visible task cards (never hidden `oneshot` tasks): name, agent,
  cadence or manual, last status;
- **Recent runs** — the last 5 non-life runs: agent, task, status.

It never includes another agent's instructions, memory, session, permissions or life record, and
never a secret.

### 5.3 `create_task` — the coordination tool

The Architect gets one extra tool in every tool-loop run (work and life), the same way life runs
get `journal_note`: it is attached to the role, not to a skill, and it is offered only when the
running agent is the Architect. The existing workspace-chat coordinator tool keeps its own
separate path.

Schema (`ASSIGN_TASK_TOOL` in `operator.mjs`, tool name `create_task`):

| Argument | Rule |
| --- | --- |
| `agent` | required; exact name (case-insensitive) or id of another agent. The Architect cannot assign to itself; use `schedule_task` or its own goals for that. |
| `name` | required; short task title (validated by `validTask`, ≤ 120 characters). |
| `goal` | required; the whole job for that agent (validated by `validTask`). |
| `everyMinutes` | optional; when > 0 the card is enabled and repeats, clamped 15–1440 minutes (same rule as the workspace coordinator). Omitted/0 = a manual card. |
| `start` | optional boolean, only meaningful without a cadence: create the card and start one run now. |

Behaviour:

- At most **5** tasks per run (a loop guard like the workspace coordinator's cap).
- Validation reuses `validTask()`, so provider/model, agent, department and every existing rule
  are filled the same way as the Tasks tab. The card is a normal visible task (never a hidden
  `oneshot` task) and is saved with `store.save()`.
- `start: true` (manual card only) calls the normal `startRun(task, "architect", …)` pipeline and
  only when the automation switch is on and the emergency stop is off. If the gate is off, the
  card is still created and the tool result says `started: false` with the reason. A start error
  (run limit, agent busy, queue) is caught and reported the same way; the card stays. The run is
  visible in Activity with trigger `architect`.
- Permission: a new action **`assign_tasks`** ("Assign tasks to agents", default **Ask me**;
  not a danger action). `permissionChecksFor` maps `create_task` to it with `taintApplies: true`
  ("assign a task to another agent" — a tainted run must not write instructions into another
  agent's goal without an OK). `Never` blocks it. In `autonomous` life runs, `create_task` in
  `allowedTools` skips ordinary Ask-me and taint prompts and spends one `dailyOutbound` unit,
  exactly like every other allowlisted tool.
- The executor refuses `create_task` unless `cfg.isArchitect` is true, even if a model calls the
  name without being offered it.
- The workspace-chat coordinator's tool and its tests stay unchanged.

### 5.4 Goals aligned to the aim

The user writes the aim in the creator. The server turns it into the Architect's first Agent
Lives goal (`goalFromAim`), and the goal is what the scheduler runs. The Architect also sees the
aim in every world block. The owner can edit the aim and goals later (World → aim card; Watch →
Agent Lives). The Architect does not rewrite its own goals in v1 (backlog card).

### 5.5 How independence maps

| Creator choice | Life record | Permission `assign_tasks` | What the owner sees |
| --- | --- | --- | --- |
| **Only when I ask** (`draft`) | `enabled: true`, mode `draft` | Ask me | The Architect answers in chat and on **Run now**; nothing runs by itself. |
| **Work with my approval** (`assist`, default) | `enabled: true`, mode `assist` | Ask me | Its goals run on the 15 s tick; assigning work asks the owner first (in life runs the prompt appears in Activity; with no one to answer it waits, like any approval). |
| **Decide and act on its own** (`autonomous`) | `enabled: true`, mode `autonomous`, `allowedTools: ["create_task"]` | Allow automatically | Its goals run on the tick; `create_task` runs without a prompt (each call spends one `dailyOutbound` unit); Never, the danger policy, budgets, quiet hours and the e-stop still apply. |

## 6. API

| Method | Route | Body | Answer |
| --- | --- | --- | --- |
| GET | `/api/world` | – | `{ ok, world, architect }` (`architect` is the agent object or `null`). Never life data: the UI reads the Architect's life through the existing `/api/agents/:id/life`. |
| PATCH | `/api/world` | `{ name?, aim?, architectId?, workspaceId? }` | `{ ok, world }`. Adopts an existing agent when `architectId` is set (must exist), clears it when `""`; when adopting and `workspaceId` is empty, it takes the agent's workspace. 400 names the field. |
| POST | `/api/world/architect` | creator body (below) | 201 `{ ok, world, agent, life, workspace }`. 409 when the world already has an Architect; 400 names the field. |
| POST/PATCH | `/api/agents[/:id]` | existing fields + optional `soul` | Unchanged, plus the validated soul (`null` clears). |
| GET | `/api/state` | – | Full dashboard state adds `world` (the record). The reduced CLI state `{ ok, agents }` is unchanged. |
| DELETE | `/api/agents/:id` | – | Existing delete plus: clears `world.architectId` when that agent was the Architect (the world, its aim and its other pieces stay). |

Creator body:

```json
{
  "world": { "name": "My world", "aim": "Write and publish my fantasy novel series" },
  "agent": {
    "name": "Architect",
    "soul": {
      "purpose": "Keep the world moving toward what the owner is building.",
      "values": ["Tell the truth about what was done"],
      "voice": "Calm, direct, no filler.",
      "boundaries": "Never spend money without asking."
    },
    "provider": "llamacpp",
    "model": "Qwen4-35B-A3B-abliterated-UD-Q4_K_XL-00001-of-00002.gguf",
    "scope": "workspace"
  },
  "autonomy": { "mode": "assist" }
}
```

`POST /api/world/architect` does, in order:

1. Refuses with 409 if `world.architectId` already names an existing agent.
2. Validates `world.name` (default `My world`, ≤ 80), `aim` (required, 1–600), the soul with
   `validSoul` (purpose required), and the agent fields with `validAgent` (only tool-loop
   providers; scope `workspace` by default).
3. Resolves the studio: `agent.workspaceId` → `world.workspaceId` → the active studio
   (`settings.activeWorkspaceId`) → a new studio named after the world, created through the same
   path and defaults as `POST /api/workspaces`. Records it in `world.workspaceId`.
4. Defaults the Architect's skills when the request names none: `files`, `web`, `memory`, `ask`,
   `deliver`, `runs`, `tasks`, `studio`, `plan`, `notes`, `budget`, `schedule` (filtered to the
   store's registered skill ids, like `normalizeSkills` already does).
5. Creates the agent (`validAgent`, soul included), sets `world` (`name`, `aim`, `architectId`,
   `workspaceId`, timestamps), seeds Agent Lives (section 4.3), sets
   `settings.firstRun = { done: true, workspaceId }`, saves the store once, fires the existing
   `agent.hired` webhook, and answers 201.
6. If seeding Agent Lives throws, the agent, world and workspace are rolled back and the error
   is returned; a half-built world is never saved.

Errors follow the house style: `Object.assign(new Error(message), { status: 400 })` with a short
sentence naming the field (for example `Write the aim for your world (1 to 600 characters).`).

## 7. Intro, guide and Architect Creator

### 7.1 The intro (`#first-run`)

Still shown only for an empty store: `settings.firstRun.done === false` and no agents, tasks or
runs (`firstRunShouldShow` unchanged). The old first-task runner (`FIRST_RUN_AGENT`, examples,
run polling) is replaced by:

- **You are building a world.** — "One piece at a time. It starts with its Architect: the one
  being who decides, plans and keeps everything running — on this machine, with its own model,
  goals and memory."
- Primary **Create the Architect** → opens the Architect Creator.
- **I'll do this later** → hides the intro and saves `firstRun.done = true`; the World tab's
  empty state then offers the same button. Nothing is created until the creator saves.

### 7.2 The Architect Creator (`#architect-creator`)

A full-screen overlay in the dashboard's own style (no framework, inline CSS/JS), with these
sections and fields:

| Section | Fields | Rules |
| --- | --- | --- |
| Name the world | world name (`#ac-world`, default `My world`), Architect name (`#ac-name`, default `Architect`) | world name ≤ 80; agent name required ≤ 80 |
| What you are building | aim (`#ac-aim`, textarea) | required, 1–600 characters; "the Architect's first goal comes from this" |
| Its soul | purpose (`#ac-purpose`, required 1–400), values (`#ac-values`, one per line or comma, ≤ 8 × 60), voice (`#ac-voice`, ≤ 200), boundaries (`#ac-boundaries`, ≤ 400) | a soul needs a purpose; the save button is disabled without purpose and aim |
| Mind & independence | model select (`#ac-model`, filled from `firstRunChoices`: local models first), autonomy (`#ac-autonomy`: Only when I ask / Work with my approval (default) / Decide and act on its own) | no model yet → the two existing setup choices (free local model, or paste a key) take the owner to Models/Runtime and bring them back when a model answers |
| Review | a short summary line (what will be created) and **Awaken the Architect** | calls `POST /api/world/architect`; on success closes the overlay, refreshes state, opens the World tab and starts the tour at stop 0 when the tour is not done yet |

- While saving, the button is disabled and a second press does nothing. A failed save shows the
  server's message in the overlay (toast) and keeps every typed field.
- **Back** returns to the intro (create mode) or closes (edit mode) without saving.
- Edit mode ("Edit soul" on the World tab) opens the same overlay prefilled, with the title
  "Edit the Architect", no world-created side effects and no new agent: save sends
  `PATCH /api/agents/:id { soul, name }` and `PATCH /api/world { name, aim }`.
- A pure helper `architectCreatorPayload(values)` builds and validates the POST body
  (unit-tested from `ui.html`); the DOM code only reads fields and calls it.
- The overlay closes on Escape (edit mode; create mode asks nothing and keeps the fields hidden
  behind the intro's Create button) and its close button.

### 7.3 The guide

`TOUR_STEPS` grows to **15 stops / 14 targets**: the welcome stop now introduces the world, a
new stop **"1 · Your Architect"** (`view: 'world'`, `target: '#world-architect'`) explains the
Architect and its soul, and the existing 13 area stops follow (renumbered). The tour still
waits for the intro (`firstRunSync()` before the tour check), does not open over the creator,
and stays non-blocking. `settings.onboarding.done` keeps existing owners from being shown it
again; **guide** in the header reopens the new tour any time.

## 8. The World tab (the home)

- `NAV` gains **World** as its first top-level entry; a new `<main id="view-world">` holds the
  view; the app opens with `setView('world')` instead of `setView('office')`. Office stays the
  full existing HUD/Watch/Build/Setup area, one click away.
- **No Architect yet:** a calm empty state: the world title, "Your world needs its Architect —
  the one being who decides, plans and keeps everything running.", **Create the Architect**,
  and, when the store already has agents, a small "or make an existing agent your Architect"
  picker + **Adopt** (PATCH `/api/world { architectId }`). A link opens Office.
- **With an Architect:**
  - **Architect card** (`#world-architect`): the drawn character (the existing
    `drawOfficeFigure`/look when available, otherwise a monogram), name, "Architect of <world>",
    the soul (purpose, values as chips, voice, boundaries), and a live status line from Agent
    Lives (mode, on/off/paused, next due, goals count; the latest journal line). Actions:
    **Talk** (existing agent chat), **Run now** (`POST /api/agents/:id/life/run`, disabled when
    no enabled goal or a run is live), **Review request** (only while a run waits for the
    owner: the pill says `waiting for you` and the button opens Activity → Runs with the
    approval), **Edit soul** (creator edit mode), **Goals** (goes to Office → Watch → Agent
    Lives).
  - **Aim card:** the world name and the aim, editable inline with **Save** (PATCH
    `/api/world`); a focused field is never overwritten by the 2 s state poll.
  - **Pieces card:** four groups derived from live state — **Beings** (agents: count, up to 4
    names with role/status, "+ being" opens the existing new-agent form in the world studio),
    **Places** (offices and studios: count, "+ place" opens Office → Build), **Work** (open
    tasks, runs in the last 24 h, delivered files; "+ work" opens Tasks and focuses the new
    task form), **Chronicle** (the Architect's journal lines and memories; "Goals" opens
    Watch → Agent Lives). Each piece is a small tile in the dashboard's existing card language.
  - The view re-renders from `state` on refresh (`renderWorld(false)`). While an aim field is
    dirty the render waits; leaving the World tab (or pressing any World control except
    **Save aim**) drops the unsaved edits so the view returns to live state. The Architect's
    life record is fetched from `/api/agents/:id/life` when its id changes, after actions, and
    on a light poll (10 s, 2.5 s while a run is live).
- All interpolated text is escaped with `esc()`; interactive elements are real `<button>` and
  `<label>` elements.

## 9. Module layout and ownership

| File | Change |
| --- | --- |
| `autohydra-vm/platform/world.mjs` (new) | `WORLD_LIMITS`, `DEFAULT_WORLD_NAME`, `ARCHITECT_DEFAULT_SKILLS`, `defaultWorld`, `normalizeWorld`, `validWorld`, `normalizeSoul`, `validSoul`, `soulText`, `goalFromAim`, `architectBlock`. Node built-ins only, no store access. |
| `autohydra-vm/platform/world.test.mjs` (new) | Unit tests for every export: defaults, strict 400 messages, forgiving reads, soul clearing, prompt blocks (bounds, no leaks, no-op for other agents), goal truncation, empty inputs. |
| `autohydra-vm/platform/operator.mjs` | `buildSystemPrompt({ soul, world })`; `runAgent({ soul, world, roleTools })`; `toolsForRun(…, roleTools)`; exported `ASSIGN_TASK_TOOL` (name `create_task`). |
| `autohydra-vm/platform/permissions.mjs` | New action `assign_tasks` (default `ask`); `permissions.test.mjs` updated for the new action. |
| `autohydra-vm/platform/server.mjs` | Migration default for `world`; `validAgent` soul; routes `GET|PATCH /api/world`, `POST /api/world/architect`; `GET /api/state` world; `resolveConfig` soul/world/isArchitect; run loop tool passing; `permissionChecksFor` + executor `create_task`; `startRun` trigger `architect`; delete cleanup; firstRun update; `ARCHITECT_DEFAULT_SKILLS`. |
| `autohydra-vm/platform/agent-backup.mjs` | `soul` in `BACKUP_EXTRAS`, written when set, validated on import. |
| `autohydra-vm/platform/world-api.test.mjs` (new) | Temp-server tests: GET/PATCH world, adopt, create architect (201, 409, 400s, studio creation, skills default, life seed, firstRun done, rollback), soul on PATCH agent, delete cleanup, `/api/state` world (and reduced CLI state unchanged), backup round-trip, architect prompt/tool via a fake OpenAI-compatible model: soul block and world block in the system prompt, `create_task` offered only to the architect, creates a task for another agent, 5-per-run cap, `start` gated by automation/e-stop, taint/ask/block permission paths, autonomous allowlist in a life run. |
| `autohydra-vm/platform/ui.html` | Intro, Architect Creator, World tab, NAV/landing, tour stops, CSS, the new permission fallback entry, `architectCreatorPayload` helper; removes the old first-task runner. |
| `autohydra-vm/platform/firstrun.test.mjs` | UI tests rewritten for the intro/creator (`architectCreatorPayload`, copy/nav/tour checks); server `firstRun` tests kept. |
| `autohydra-vm/platform/test.mjs` | Tour expectation 15 stops / 14 targets; any UI assertion that named `FIRST_RUN_AGENT` replaced. |
| `autohydra-vm/platform/operator-life.test.mjs` | New prompt-block cases (empty soul/world keep the prompt identical, `toolsForRun` with role tools). |
| `README.md`, `autohydra-vm/README.md` | First-run/World/Architect sections; screenshots refreshed where the UI changed (`docs/screenshots/first-run.png`, new `world.png` when captured). |
| `docs/world-plan.md` | This plan and its build record. |
| index docs (`index.md`, `agents.md`, `wiki.md`, `docs/handoff.md`) | Local notes and the handoff refreshed at the end (never committed). |

## 10. Build waves and acceptance

| Wave | Work | Done when |
| --- | --- | --- |
| P0 | This plan, board cards on the AutoHydra board (R16), branch `feat/world` off `feat/agent-lives` | Plan committed; cards in To Do/Doing with checklists |
| P1 | `world.mjs` + `world.test.mjs` | `node --test autohydra-vm/platform/world.test.mjs` passes |
| P2 | Server, operator, permissions, backup + `world-api.test.mjs` | `world-api.test.mjs`, `permissions.test.mjs`, `operator-life.test.mjs`, `test.mjs` pass; a fake-model run shows soul + world block + `create_task` |
| P3 | `ui.html` intro, creator, World tab, tour + UI tests | `firstrun.test.mjs`, `ui-*.test.mjs`, `simplify.test.mjs`, `test.mjs` pass; inline script parses |
| P4 | READMEs, screenshots, full offline suite, R11 build + silent install + payload hashes + app.log, audit round, handoff/index notes | Full suite green; installed payload hash-matches source; audit findings fixed or recorded |

Acceptance checks (the exact list the final report answers):

1. A brand-new empty store opens on the world intro; **Create the Architect** opens the creator;
   **Awaken the Architect** creates world, agent, soul, life goal and firstRun done in one call;
   then the World tab and the 15-stop tour open.
2. An existing store (agents, no world) keeps every tab and route; the World tab offers **Create
   the Architect** and **Adopt**; the intro does not show.
3. In a life run and a work run, the Architect's system prompt contains the soul block and the
   world block; another agent's prompt contains neither the world block nor the Architect's soul;
   prompts of agents without a soul are unchanged.
4. The Architect can call `create_task` for another agent: the card appears in Tasks; `start: true`
   starts it only with automation on and the e-stop off; `everyMinutes` repeats; asking for the
   Architect by name or a 6th task in one run is refused; `Never` blocks it; a plain agent calling
   `create_task` is refused; autonomous + allowlist skips Ask/taint in a life run and spends one
   outbound unit.
5. `soul` validates and clears; it survives backup export/import; deleting the Architect clears
   `world.architectId`; `/api/state` has `world`, the reduced CLI state does not, and no life
   data is in either.
6. Version stays 0.52.0 in all five R10 places; `main` untouched; nothing pushed.

## 11. Decisions taken

- **One world per store.** `store.data.world` is a single record; "multiple worlds" is a backlog
  card.
- **The Architect is an agent, not a new kind of object.** `world.architectId` points at a normal
  agent record; its soul is `agent.soul`. Any existing agent can be adopted; deleting the agent
  clears the link.
- **The soul lives on the agent.** It travels in the agent backup, is validated by `validAgent`
  and is injected by `buildSystemPrompt`, so runs, life runs and chat all get it without a
  second prompt path.
- **Independence is Agent Lives.** `draft` / `assist` / `autonomous` map to the existing Agent
  Lives modes; no new scheduler, budget or approval mechanism is added. Default in the creator:
  **Work with my approval** (`assist`).
- **One coordination tool, gated.** `create_task` (name kept for continuity with the workspace
  chat coordinator) with a new `assign_tasks` permission, default Ask me, taint-aware; the
  executor checks `isArchitect`; `start: true` is gated by the automation switch and the e-stop.
- **World is the landing tab for everyone.** Existing owners still have `onboarding.done` and
  `firstRun.done`; they land on the World empty state (create/adopt) and Office is one click
  away.
- **No version bump and no push.** Version stays 0.52.0; `feat/world` is local.

## 12. Open questions (for the owner)

1. Should **Decide and act on its own** become the creator's default, or stay the explicit third
   choice? (Built with `assist` as the default.)
2. Should the Architect be able to **write or refine its own goals** (bounded, owner-approved)?
   (Not built; backlog card.)
3. Do you want **more than one world** per install, or is one world the product? (Built with one.)
4. Should the **World** tab replace Office as the landing for existing owners too? (Built that
   way; Office is unchanged.)
5. Should the Architect be able to start a run from `create_task` while the automation switch is
   on, or only create cards? (Built: `start: true` works when automation is on and the stop is
   off; the card is always created.)

## 13. Not in this slice (backlog)

- Architect-written goals (`propose_goal` / `set_goal`) with owner approval.
- Multiple worlds per install, or export/import of a whole world.
- A drawn world map / planet view of the pieces (the Office map builder stays the place art).
- A world-level chronicle beyond the Architect's Agent Lives journal and memories.
- Public or shared world pages (P4 of Agent Lives remains unbuilt).

## 14. Build record

Built on `feat/world` (2026-12-24) from `feat/agent-lives` (`746db54`); `main` untouched at
`c06218c`. Version stays 0.52.0. Nothing pushed.

**Board (BoardHydra AutoHydra board `0d09b4a77b9c2a0fc7f932d4`):** plan `bh-f407433e`, core
`bh-61878d06`, server `bh-d5880fe0`, UI `bh-3775295a`, docs `bh-82ee5580`, build `bh-4ee91f51`
(Done). Backlog Idea cards left open: Architect-written goals `bh-cb8f8d9c`, multiple worlds
`bh-b013ccb8`, world map `bh-0bba30a6`.

- **Core** (`feat/world-core`, merged at `4d77fb9`): `world.mjs` (+ `world.test.mjs`, 18 tests):
  `WORLD_LIMITS`, `DEFAULT_WORLD_NAME`, `ARCHITECT_DEFAULT_SKILLS`, `defaultWorld`,
  `normalizeWorld`, `validWorld`, `normalizeSoul`, `validSoul`, `soulText`, `goalFromAim`,
  `architectBlock`.
- **Server** (`feat/world-server`, merged at `f2ac80e`): `GET|PATCH /api/world`,
  `POST /api/world/architect` (one save: studio, agent, soul, life seed, rollback, 409 when an
  Architect exists, autonomy mapping), `soul` on agents and in the agent backup, soul and world
  prompt blocks, `create_task` (`ASSIGN_TASK_TOOL`) with the `assign_tasks` permission, trigger
  `architect`, workspace record helper. New `world-api.test.mjs` (4 tests: record/PATCH/adopt/
  state boundary/soul/backup/delete; creator validation and seed; autonomy mapping; architect
  prompt, `create_task` tool, limits, start gating and permissions); `permissions.test.mjs`,
  `operator-life.test.mjs` updated.
- **UI** (`feat/world-ui`, merged at `c6b8ba8`): intro (`You are building a world.` → **Create
  the Architect**), `#architect-creator` overlay (create + edit, `architectCreatorPayload`,
  no-model setup return), World tab as the first tab and landing (`#view-world`: empty state
  with create/adopt, `#world-architect` hero with the drawn figure and soul, aim card, four
  derived piece tiles), 15-stop / 14-target tour starting with the World and the Architect,
  `assign_tasks` in the permission fallback, old first-task runner removed.
  `firstrun.test.mjs`, `ui-ids.test.mjs` and `test.mjs` (tour counts) updated.
- **Docs** (`feat/world-docs`, merged at `86d9bb7`; follow-up `a3e362c`): README.md and
  `autohydra-vm/README.md`; `docs/screenshots/first-run.png` re-shot and
  `docs/screenshots/world.png` added (1440×900, captured from a temp store with headless Edge,
  no owner data).

**Checks (2026-12-24):**

- Focused suites from the merged tree: `firstrun`, `ui-ids`, `ui-runtime`, `ui-chain`,
  `simplify`, `perf`, `world`, `world-api`, `permissions`, `operator-life`,
  `agent-lives-api`, `agent-lives-scheduler-api`, `security-hardening` → 97/97 pass, exit 0.
  `PLATFORM_AUTOSTART_DOCKER=0 node --test autohydra-vm/platform/test.mjs` → 93/93, exit 0.
- Full offline suite `PLATFORM_AUTOSTART_DOCKER=0 node --test autohydra-vm/platform/*.test.mjs
  autohydra-vm/platform/test.mjs` → **451/451 pass**, exit 0 before the audit fixes below
  (**453/453** after them, exits 0).
- Headless Edge over CDP against a temp server + fake OpenAI-compatible model (UI agent in its
  worktree; re-run against the merged tree for the screenshots, `consoleErrors: []`): intro →
  creator (empty save blocked, filled, Awaken) → world, Architect, soul and life goal created →
  tour opens on the World → World hero drawn → Edit soul saves → inline aim saves → Run now
  completes a `life` run → reload lands on World without the intro; also skip, Escape,
  reopen reset, draft mode, + add a being/place/work, Talk, Goals.
- R11 build/install (done twice: before and after the audit fixes; the second build is the
  installed one): `npm run dist` exit 0 (unsigned `AutoHydra-Setup-0.52.0.exe` 171,509,064
  bytes, built 16:13 local; portable `AutoHydra.exe` 154,202,402 bytes); app closed with
  `AutoHydra.exe --quit`; silent install `/S` exit 0; shortcuts rewritten (exit 0); installed
  exe version 0.52.0.0; 59/59 installed `resources/platform` files hash-match source
  (`world.mjs`, `agent-backup.mjs`, `server.mjs`, `operator.mjs`, `permissions.mjs`, `ui.html`
  checked by name); `dist/win-unpacked/` removed; launched; `app.log` shows `services ready`
  (21:14:57.188Z) and `dashboard loaded` (21:14:57.851Z); platform on 8791 answers 401 without
  a token; app left running.
- Installed-payload temp-store check (installed `resources/platform/server.mjs`, temp data and
  workspaces, spare port, fake model): `POST /api/world/architect` 201 → world, agent (soul,
  12 skills, `assign_tasks: ask`), seeded life (assist, enabled, bio, one goal from the aim at
  240 min) and studio `Installed World`; `GET /api/world` and `/api/state` carry no life data;
  `firstRun.done` true; a second create returns 409; one manual life run completed (`life`) with
  one journal line; no server errors.

- **Audit and fixes** (one read-only audit pass after the first install; the build was then
  rebuilt, reinstalled and rechecked, see the R11 line above):
  - *Blocker fixed:* the intro (`#first-run`, a full-screen overlay) stayed on top of Models
    and Runtime when the creator's no-model setup sent the owner there. `openArchitectCreator()`
    now hides the intro (`creator.returnToIntro` remembers to show it again only when the
    creator is cancelled with no model), so the owner can use the page and the 4 s poll brings
    the creator back with a model.
  - *Fixed:* the creator seeded `draft` with `enabled: false`, so **Run now** answered 409 and
    the World card said OFF, against §5.5. Every mode now seeds `enabled: true`; `canAutoRun()`
    still refuses `draft`, so nothing runs on its own. The draft hint says so.
  - *Fixed:* the default `assist` Architect waits for an approval on `create_task` with only
    "RUNNING NOW" shown. The World hero now shows `waiting for you` in the status pill and a
    **Review request** button that opens Activity → Runs on that run (approval and Approve
    visible).
  - *Fixed:* typing in the aim froze the whole World view until saved. Leaving the World tab
    (`setView`) or pressing any World control except **Save aim** clears `worldDirty`, so the
    view returns to live state; unsaved aim text is dropped.
  - *Fixed:* edit-mode save skipped validation and could save the agent before the world PATCH
    failed; it now validates through `architectCreatorPayload()` before the first PATCH.
  - *Fixed:* adopting a Codex/OpenCode agent through `PATCH /api/world` is refused (400, same
    rule as the creator) and the empty-state picker hides delegate CLIs.
  - *Minor:* `creatorLoadModels()` ignores a late load after the creator switched to edit mode;
    the creator has `role="dialog"`/`aria-modal` and restores focus on close; the three task-card
    creation sites share `makeTask()` and `cadenceMinutes()`; the unused
    `SOUL_VALUES_TOTAL_CHARS` constant is removed.
  - *Verified in headless Edge over CDP* against a temp store (providers stubbed empty, then a
    compatible provider registered): intro → creator with no model (`#ac-nomodel` shown, save
    disabled) → setup trip leaves the intro hidden, the page centre belongs to `#view-models`
    and the nav works → poll brings the creator back with models → draft create (status
    `DRAFT · 1 GOAL`, Run now enabled, life `enabled: true`, `mode: draft`, `allowedTools: []`) →
    Run now → `create_task` raises an approval → hero `DRAFT · 1 GOAL · WAITING FOR YOU` +
    **Review request** → Activity → Runs with `#approve` → leaving the tab drops an unsaved aim
    and the view stays live → edit with 9 values refused (`Keep it to 8 values or fewer.`, soul
    unchanged) → Escape closes the creator. Zero console errors, no server errors. Tests added:
    `world-api.test.mjs` (delegate adopt refused; draft on, never auto-runs, manual run
    completes) and `firstrun.test.mjs` (intro/creator screen ownership, waiting cue, dirty
    reset, edit validation). After the fixes: focused 61/61 and the full suite **453/453**.

**Not checked / gaps:**

- The installed app window was not clicked through or screenshot by a person; the UI was
  exercised in headless Edge against a temp store on the source tree, and the installed
  `ui.html` is hash-identical to that source.
- No real local model ran the World flow; the creator → life run check used a fake
  OpenAI-compatible model. `create_task` is covered by `world-api.test.mjs` with a fake model,
  not by a live 35B run.
- The creator's no-model trip (notice → Models/Runtime → poll back with a model) was exercised
  in headless Edge with a compatible provider registered through the API; an actual local
  model download or API-key entry inside that trip was not.
- Other `docs/screenshots/*.png` (office, watch, agents, tasks, activity, models, chat, phone,
  projects) were not re-shot; they predate the World tab header and `watch.png` was already
  stale.
- Hosted providers and multi-day budget rollover were not exercised.
