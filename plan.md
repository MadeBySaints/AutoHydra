# AutoHydra Office plan — Office HUD, crews, setup, connections and themes

**Status:** decisions recorded on 2026-12-12. The prerequisite `feature/custom-connections` branch is merged into `main` (`6dc878c`). **P1 is built at 0.38.0 and merged into `main` (`bc7a954`, pushed)**: office → studio → department → crew, the Office Setup tree, bench cards and Dashboard retirement. The owner's Crownsworn studio is set up in the live store (one office, five departments, eight crews, every task grouped). The 0.38.0 build is installed and smoke-tested on this machine (2026-12-12). **The graphics groundwork is built and installed at 0.39.0 (2026-12-12):** the `agent.character` record and its catalog, the `platform/office/` asset folder and its read-only atlas route, the Office HUD shell (HUD is the default mode; Setup is one press away), and the bench rule fix. **The character creator and the drawn figure are built (2026-12-13):** every agent has a creator with the 12 base looks, 6 palettes and 5 accessories, a live idle/walk stage and a nameplate; the same figure stands on the office floor, the bench card and the agent card. The figure is drawn in canvas, so the HUD needs no image file. **The map builder is built and installed at 0.44.1 (2026-12-14):** one map per office, exact 30°/30° isometric geometry, 8–96 cells, 1–8 named layers, 33 categories, replacement and eight drawn backdrops; The palette thumbnails and 2D fallback use 256-pixel renders of all 1,646 pieces, with a per-pack camera and a soft shadow. The 3D builder places each piece's GLB itself; the PNGs remain the palette thumbnails and the 2D fallback. Building Kit's five floors use `cellFrame` with 90° rotation, and its wall uses `cellFit`. Floors are centred on every layer with a seam-closing bleed. The Watch tab is a placeholder, and `docs/agent-life-plan.md` records the unbuilt Agent Life design. Workstations are planned in `docs/office-stations-plan.md`, not built. The rendered Kenney atlas, the canvas floor scene, movement, stations, Access, the connections hub and themes are not built yet.
**Branch:** P1 was built on `feature/office-setup` (version 0.38.0), merged into `main` at `bc7a954`, and the branch is deleted.
**Date:** 2026-12-12.
**Owner:** you.
**Board:** the future inbound listener is on BoardHydra as card `1bc2f7a07565b55d0d1a1789` (tag `bh-0d1a1789`) in To Do.

This file is the design contract for the large update. It starts with the request exactly as
written, then gives the current state, the proposed model, every screen, the art plan, the
phases, the tests and the open questions. Read §0 and §1 for the short version; the rest is
detail for the build.

---

## 0. The request, saved verbatim

```text
Lets add a custom connection card in connectors. this should take a name, api token/key and api link (required)

This way agents can use the token/key to access that service and process data or perform actions using it.

For example. I created a new website weather.dpsusa.org with an api. it would be nice to have a weather forecaster profile added to the profile repo, and an agent created with that profile would be able to read the weather for an input zip code or city. 

Next is going to be a big update so do all of this work on a branch and we will pr and merge before we start the large update.

Large update plan:
the next thing I want to do is add an Office HUD screen. Similar to how starnet has characters walking around doing tasks, I'd like to use kenney free cc0 assets to make a similar window. "View Office"

office would be the top level above studio. an office can have multiple studios, and studios can have multiple departments, departments have crews, crews have agents, agents have profiles skills models connectors and access and tasks as normal now. office is another level of organization for the user.

changes to be made for setup:
-character creator interface for agents - preloaded with 10 or so animated sprites the user can choose from
-clean up unemployed bench - cards, and an edit button on each unemployed agent.
-make an office setup tab to set up office structure studios departments etc. be smart about the layout, because we could potentially combine a few tabs this way. assess what could be combined, and what currently might be confusing to setup. update the guide with new steps.
-clean up environment and per studio skills i feel like this area is confusing, assess for combination with above step
-telegram should be moved into the connectors tab, and add a section in there for discord as well (bot and webhooks)
-webhooks should live in connectors too. add a webhook. with a setup that makes it easy for a user to bring their own webhook from their own service
-the options page should contain the settings for the app itself. like theme colors (add them)

ask the unasked questions if any of this is unclear

the Office HUD:
The office view will have a HUD that is blank by default until a station or agent is selected then it will show details about that thing in the upper left of the screen. as if you the user is an omnicient being who has a data overlay of stuff. should be hi tech and hi quality. flesh out this entire part of the project in a plan saved as plan.md or similar, and present it to me. We will start building when I approve your features. please include suggestions for everything. Dont change anything yet, just work on the plan. save this prompt as part of the plan.md too so it doesnt get lost.
```

---

## 1. Short version

1. **Office becomes the top level.** The tree is
   `Office → Studio → Department → Crew → Agent → work`.
   A studio is still the existing workspace folder. An office is a new record above it.
   A crew is a new record inside a department.
2. **A new Office tab** holds two modes of the same thing: the **Office HUD** (the visual
   view) and **Setup** (the tree editor). It replaces the Studios tab and the Departments
   card. It becomes the landing tab. **The Dashboard is retired.**
3. **The Office HUD** is a full-window isometric office. It is empty of overlays until you
   select an agent, desk, room or station; then one compact panel opens in the upper left.
   It shows only real state. The office is a view, never a simulation: it cannot start,
   stop or change work.
4. **Characters** come from Kenney CC0 assets, pre-rendered to 2D sprites. An agent gets a
   character, palette and accessory in a character creator with 12 base characters.
   **The approved art direction is isometric miniature: Mini Characters rendered to 2D plus
   the Furniture Kit's 2D renders.**
5. **The bench** becomes a grid of cards with an Edit button, plus a bench lounge in the
   office.
6. **Skills becomes Access.** One matrix shows agent, studio and environment permissions
   and the effective result, with a "why is this off?" answer. The database secret moves
   there too. No fourth live permission layer. **Chosen: keep the three live layers; a crew
   preset is an explicit copy, not a gate.**
7. **Connectors becomes the one external-services hub:** built-in services, custom APIs,
   Telegram, Discord (webhook first, bot second), MCP and outgoing webhooks. Telegram moves
   out of Options. **Chosen order: webhook first, then the bot. Webhooks are outgoing only
   for now.**
8. **Options becomes the app's own settings:** theme, accent, density, motion, default
   model, behavior, system and About. The default model moves here from Models.
9. **Tabs go from 11 to 10:** Office, Tasks, Runs, Machine, Agents, Profiles, Access,
   Models, Connectors, Options. The Dashboard is retired; its useful cards move to Options
   and the Office header. (An optional later step folds Profiles into Agents; see §4.)
10. **Ship in phases.** Each phase is usable and testable on its own. P1 starts only after
    the `feature/custom-connections` branch is merged and the remaining choices in §14 are
    closed. The future inbound listener is a separate card, not part of 0.40.0.

The decision record is §17; §14 keeps the reasoning and the remaining open items.

The one prerequisite already on the branch is the **Custom API** connector. It is the
foundation for the weather example: a name, an API link, a token, a read tool (GET) and an
approval-gated write tool. The weather profile is committed in the local copy of the profile
library; push that repo to publish it to the app's GitHub fetch.

---

## 2. What exists today

### 2.1 The current tree

```
Workspace (called "studio" in the UI)
├── agents        agent.workspaceId
├── tasks         task.workspaceId / task.departmentId
├── departments   {id, name, desc, workspaceId, agentIds[]}
└── logs          studio-log.mjs
```

There is no office and no crew. An agent with no studio, or with no task card at all, appears
in the **unemployed** pool (since 0.39.0 a switched-off task still counts as work).
A department owns no agent and no task; it groups tasks under a
heading and holds a roster.

### 2.2 The current tabs

| Tab | Owns | Current confusion |
| --- | --- | --- |
| Dashboard | Automation switch, other-project links, Runtime, Profiler | It is called setup but holds links and app usage. It is not the landing page for work. |
| Tasks | New task form and one card per task | Fine. Needs office/studio/department/crew filters. |
| Runs | Live run, finished list, detail | Fine. Needs the same filters. |
| Machine | Live desktop preview | Fine. |
| Studios | Studio cards and the Departments card | Two levels in one list; no crews; a department is edited in a modal. |
| Agents | Agent cards and the unemployed list | The bench is a list of rows with no edit button; no visual identity. |
| Profiles | Built-in and downloaded profiles, StarNet import, backup | Three jobs in one tab, but each is distinct. |
| Skills | Agent stations, environment stations, per-studio skills, database secret | Three permission layers with no single explanation. The most confusing area. |
| Models | Endpoints, FreeLLMAPI, model browser, default model | Long. The default model belongs with app settings. |
| Options | Telegram, default route/model, how defaults apply | Telegram is an external service, not an app setting. |
| Connectors | Built-in services, custom APIs, MCP, OAuth | No chat, no webhooks, no Discord. |

### 2.3 What works and must not break

- The studio switch is a **filter**. Switching never moves a record, and every studio keeps
  scheduling. The same rule must apply to an office switch.
- `settings.studioSkills` is opt-in and narrows only. An agent's own skills and the
  environment list always win.
- `grantedSkills(agent.skills, settings.skills[scope])` is the one gate. The plan must not
  add a second gate.
- A department owns no agent and no task. Deleting one only clears `task.departmentId`.
- The scheduler, chains, approvals, emergency stop and leash are unchanged.
- The dashboard is one HTML file with inline CSS/JS and no build step. The office scene
  stays inside `ui.html`; only the image atlas is a new static asset.

---

## 3. The model

### 3.1 The tree

```
Office                         the top level; a named place with its own look
└── Studio                     a workspace folder; a production unit
    ├── Department             a named team inside one studio
    │   └── Crew               a small group inside one department
    │       └── Agent          carries profile, model, skills, connectors, tasks
    ├── Tasks                  belong to the studio; optionally grouped by department
    └── Studio log             permanent, one JSONL file per studio
```

An agent still has one `scope`:

- **workspace** scope: assigned to one studio (`agent.workspaceId`).
- **machine** scope: no studio. It can be shown in a crew for the office view, but it does
  not become confined to that studio's folder.

### 3.2 New and changed records

```js
// store.data.offices
{
  id: 'office_ab12cd34',
  name: 'Home office',
  desc: '',
  accent: 'cyan',          // a look preset, not a permission
  createdAt: '…',
  updatedAt: '…'
}

// workspace (the studio record; the name stays for compatibility)
{
  …,
  officeId: 'office_ab12cd34',
  order: 0
}

// store.data.crews
{
  id: 'crew_1234abcd',
  name: 'Forecast desk',
  desc: '',
  departmentId: 'dept_…',
  agentIds: ['agent_…'],
  leadAgentId: 'agent_…',  // optional, must be a member
  order: 0
}

// department: keep the record, stop writing agentIds after migration
{
  id, name, desc, workspaceId,
  agentIds: []             // legacy only; the migration moves it into a default crew
}

// agent: cosmetic, never a permission
{
  …,
  character: {
    sprite: 'mc-f-b',      // one of the 12 base characters
    palette: 'cyan',       // a named palette, not a free colour
    accessory: 'headset',  // none | glasses | headset | cap | badge
    updatedAt: '…'
  }
}
```

The office is a **view filter**, exactly like the studio switch:

```js
store.data.settings.activeOfficeId = 'office_ab12cd34'; // '' means all offices
```

`activeDepartmentId` stays client-side only. A crew filter is also client-side only.

### 3.3 Why these choices

- **Keep `workspace` as the studio record.** Renaming a store field is a large, risky
  migration for a word. The UI says "studio"; the code says `workspace`. Add a glossary,
  not a rename.
- **A crew belongs to one department.** `crew.departmentId` is the only parent link.
  Ordering is `crew.order`; no `department.crewIds` array to drift.
- **One crew per agent.** The simplest rule that matches "crews have agents". Moving an
  agent between crews is explicit. A machine-wide agent can sit in one crew for display.
- **No `task.crewId`.** A task is assigned to an agent or is agentless. Its crew is the crew
  of its assigned agent. Adding a second link would create two answers to "which crew owns
  this task?".
- **No stored seat in v1.** The desk is derived from the crew cluster and the agent's order
  in it. Manual seating (drag a desk) is a later, optional feature with its own layout
  record. This avoids a migration for pixel positions.
- **No fourth live permission layer.** Office-level and crew-level permissions would make
  the existing three layers worse. A crew may carry a **preset** that is applied to its
  members when you press "apply to crew"; it is not a live gate.
- **`agent.character` is cosmetic.** It changes no scope, model or tool. It travels in an
  agent backup; it is not a secret.

### 3.4 Rules to enforce

1. A studio belongs to exactly one office. A department belongs to exactly one studio. A
   crew belongs to exactly one department.
2. A crew member must work in that studio or be machine-wide. A studio-scoped agent from
   another studio is a 400 with the agent's name.
3. One crew per agent. Moving an agent to a crew removes it from its old crew.
4. Deleting a crew only unseats its agents. It never deletes an agent, task or run.
5. Deleting a department is allowed only when it has no crews; otherwise the server answers
   409. Deleting it only ungroups its tasks.
6. Deleting an office is refused while it has studios. The dialog tells the owner to move
   the studios to another office first. No studio is ever deleted by an office delete.
7. Every office keeps scheduling. Switching the active office filters the dashboard; it
   does not touch `enabled`, `everyMinutes`, the scheduler or a live run.
8. An agent's chair is a view. The office never starts, stops, approves or retries a run.

### 3.5 Migration

The migration block at the top of `server.mjs` gets safe defaults, in this order:

1. `store.data.offices` is an array; if empty, create
   `{ id: 'office_default', name: 'Office', desc: '', accent: 'cyan' }`.
2. Every workspace with no valid `officeId` gets `office_default`.
3. `settings.activeOfficeId` is `''` unless it names an existing office.
4. `store.data.crews` is an array. For each department with a non-empty `agentIds` and no
   crew, create one crew `{ name: '<Department> crew', departmentId, agentIds }`, then delete
   the legacy field. Only same-studio or machine-wide agents keep their seat.
5. Normalize every agent's `character` with safe values; a missing character is valid and
   gets a deterministic default from the agent id (so two agents do not get the same look
   by accident, and a re-render is stable).
6. `settings.appearance` is filled with the current look as `theme: 'hydra-dark'`.
7. `store.data.webhooks` is `[]`; `settings.discord` is off.
8. Save once. `platform.json.prev` holds the previous file, as it does today.

No run, agent, chat or log is moved by the migration. A store from before offices opens
with one office and the same studios, departments and agents. A task whose agent and
department are in different studios keeps its agent and run and loses only `departmentId`.

### 3.6 Routes

All routes follow the existing `valid*()` + 400 pattern, return `{ok:true,…}`, and save
after a mutation.

| Method | Route | Does |
| --- | --- | --- |
| GET | `/api/offices` | list offices with counts (or serve them in `/api/state`) |
| POST | `/api/offices` | create `{name, desc, accent}` |
| PATCH | `/api/offices/:id` | rename, describe, accent |
| DELETE | `/api/offices/:id` | only when empty; 409 with the studios that block it |
| POST | `/api/offices/:id/activate` | set `settings.activeOfficeId`; `:id = all` clears |
| POST | `/api/workspaces/:id/office` | move a studio `{officeId}` |
| PATCH | `/api/departments/:id` | rename, describe, move to another studio when it has no tasks (409 otherwise) |
| POST | `/api/crews` | create `{name, desc, departmentId}` |
| PATCH | `/api/crews/:id` | name, desc, departmentId (move), lead, members |
| DELETE | `/api/crews/:id` | unseat agents only |
| POST | `/api/crews/:id/members` | add/remove one agent, or move a list |
| POST | `/api/crews/:id/apply-skills` | copy the crew preset to its members (explicit press) |
| PATCH | `/api/agents/:id` | accepts a validated `character` (and the existing fields) |

The existing department staffing route keeps working: it fills empty seats in the
department's crews from the roster first, the bench second, and reports blocked seats.
`GET /api/state` adds `offices`, `crews`, `activeOfficeId` and `appearance`; `unemployed`
gains `reason` (`no studio`, `no task`, `not in a crew`) so the bench card can say
why it is on the bench.

### 3.7 Backup and export

- An agent backup gains `character` in `BACKUP_EXTRAS`. Missing = the default look.
- An **office backup** is a later, separate export: offices, studios (folder names, not
  paths), departments, crews and agent names. No keys, no connectors, no chat, no runs.
  Agents are still created only by Save, as with every backup in the app.

---

## 4. Tabs: what to combine

### 4.1 The recommendation

| New tab | Comes from | Why |
| --- | --- | --- |
| **Office** | Studios + Departments + Dashboard | The entity tree and its visual view belong together. It becomes the landing tab. Two modes: HUD and Setup. |
| Tasks | unchanged | Add a breadcrumb filter: office / studio / department / crew. |
| Runs | unchanged | Same filter. |
| Machine | unchanged | The real desktop; the office is a stylised view. Keep both. |
| Agents | Agents (roster + bench) | Cards, bench cards, character creator. |
| Profiles | unchanged | The library, StarNet import and backup are a separate job. Keep the tab; revisit folding it into Agents after the Office update. |
| **Access** | Skills + environment + per-studio skills + database | One matrix and one explanation. This is the biggest clarity win. |
| Models | Models (minus the default model) | Endpoints and the browser. The default route/model/effort moves to Options. |
| **Connectors** | Connectors + Telegram + Discord + webhooks + MCP | One place for every outside service. |
| **Options** | Options + theme + defaults + behavior + system | The app's own settings. |

**11 → 10 tabs.** The Dashboard is retired. Its cards move:

- **Automation** switch and emergency stop: a compact control in the Office header, plus a
  full card in Options → Behavior. The stop must remain one press away from every view.
- **Runtime**: Options → System (Docker, Ollama, updates). The Models tab keeps its own
  Ollama runtime card.
- **Profiler**: Options → Usage.
- **Other projects**: Options → About, or the existing links stay in a small About card.
  They are not setup.

### 4.2 Why not combine more

- **Tasks and Runs** are different jobs: one is the plan, one is the history. Combining
  them would recreate the long page the tab split fixed.
- **Machine and Office** look similar but answer different questions: "what is on the real
  desktop?" and "what is my org doing?". Keep both.
- **Models and Access** are different: endpoints and credentials are not permissions.
- **Profiles and Agents**: tempting, but Profiles owns the library, StarNet import and
  backups. Folding them into Agents would give the Agents tab four jobs. Keep the tab and
  add a "Hire from a profile" button in Agents that jumps to it.
- **Office and Options**: the office is an entity tree; Options is the app's own look and
  behavior. They do not belong together.

### 4.3 Setup confusion the plan fixes

1. **"Workspace" vs "studio".** The UI uses **studio** everywhere; the API/store keeps
   `workspace`. Add a glossary line in the guide and in the Office Setup hint.
2. **Two-level Studios page.** Studios, departments and crews become one tree with one
   selected node and one detail panel.
3. **Three permission switches.** One **Access** matrix with an **Effective** column and a
   **Why?** popover. The per-studio opt-in stays, but it is one column, not a separate card.
4. **Database secret in the Skills tab.** Moves to Access → Data.
5. **Telegram in Options.** Moves to Connectors → Chat & alerts.
6. **Default model in Models.** Moves to Options → Defaults, because it is an app setting.
7. **The Dashboard is neither work nor setup.** Retire it; the Office is the landing page.
8. **The bench is a bare list.** Cards with an Edit button and a reason chip.
9. **The header has only a studio switch.** Add an office switch and keep both as one
   breadcrumb chip: `Office ▾ / Studio ▾`.
10. **The guide stops at Departments.** Add Office HUD, Office Setup, Access, Connectors
    and Options stops; remove the Dashboard stop.

### 4.4 Setup checklist

The Office Setup landing panel shows a single checklist, each line linking to the place
that fixes it:

- Runtime ready (Docker, Ollama or a hosted key)
- Default model chosen
- Office named
- First studio has a folder
- First department named
- First crew named
- Agent hired and seated
- Character chosen
- A task card exists
- A connector tested
- A webhook (optional)
- Automation switch understood

The checklist is a view over real state. It never marks something done that is not.

---

## 5. The Office HUD (the visual view)

**Built at 0.39.0 (shell):** the HUD is the default Office mode, the floor is a DOM grid
(studio room → department zone → crew desk → agent token), the panel is blank until a
selection, the list/table view, Escape and the drawn character tokens are in. The canvas scene and
the rendered atlas are the next step; the data contract below is the one the shell uses.

### 5.1 The screen

```
┌ header: brand · Office ▾ / Studio ▾ · tabs · VM · run · stop · guide ┐
│                                                                      │
│  ┌──────────────── office floor (canvas, full width) ─────────────┐  │
│  │                                                                │  │
│  │   ┌ HUD ────────────┐        studio rooms, desks, stations     │  │
│  │   │ (empty by default)│                                        │  │
│  │   └──────────────────┘                                        │  │
│  │                                                                │  │
│  │   legend · zoom · fit · setup                 mini-map (opt)   │  │
│  └────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────┘
```

- The scene fills the content area below the header. No left column, no second scrollbar.
- The header keeps the office/studio breadcrumb, the automation stop and the run status.
- The HUD is an overlay in the **upper left**, 16–24 px from the scene edge and clear of
  the header. It is the only floating panel.
- Bottom-left: a small legend (status colours, "the office is a view"). Bottom-right: zoom,
  fit and Setup. These are unobtrusive.
- On screens below 900 px the HUD becomes a bottom sheet (max 42% height) so it does not
  cover the scene; the scene remains scrollable behind it.

### 5.2 The empty state (blank by default)

- No HUD panel, no global statistics, no permanent inspector.
- Only a quiet line near the bottom centre: `select a desk, a room or a character`.
- The office name and the current studio are in the breadcrumb, not in a panel.
- If the office has no studios: a centred, dismissible card with **Set up this office**.
- If the office has studios but no agents: the same card with **Hire an agent**.
- If the scene cannot load assets: a plain fallback grid with the same selection and HUD.
  The HUD never depends on the art loading.

### 5.3 Selection

| Action | Result |
| --- | --- |
| Hover an agent or station | A nameplate with name and status dot. No HUD. |
| Click an agent, desk, room or station | Select it; the HUD opens with a 120 ms fade/slide. |
| Click empty floor or press Escape | Deselect; the HUD closes and the selection ring clears. |
| Click another thing | The HUD swaps content in place; no close/open flicker. |
| Double-click an agent | Open the agent editor (the existing modal). |
| Double-click a room | Open Office Setup with that node selected. |
| `Tab` / `Shift+Tab` | Move through selectable things; the scene scrolls them into view. |
| `Enter` / `Space` | Select the focused thing. |
| `+` / `-` / `0` | Zoom in / out / fit. |
| Arrow keys, drag empty floor | Pan. |
| Pin button in the HUD | Keep the panel while clicking elsewhere (optional, remembered per session). |

The selection is client-side only. A refresh loses it; the HUD returns blank. That matches
"blank by default".

### 5.4 The HUD anatomy

Every panel has the same five parts, so it reads as one instrument:

1. **Eyebrow** — `AGENT`, `STUDIO`, `DEPARTMENT`, `CREW`, `STATION`, `DESK`.
2. **Title** — the name, with a status pill on the right.
3. **Vitals** — two or three short facts in a grid, with units.
4. **Body** — the thing's own detail (current run, members, tasks, output).
5. **Actions** — 2–4 ghost buttons, then a close and a pin.

The visual language:

- Dark glass panel: `rgba(10,14,20,.88)`, 1 px cyan-tinted border, 10 px radius, a faint
  top-left corner bracket and a thin scanline sweep when the selection changes.
- Accent: cyan `#29f0ff` with a violet secondary `#7a5cff`; status colours: green
  `#3ddc84`, amber `#f2b23e`, red `#ff6b6b`, dim `#5f687a`.
- Type: system sans for names; tabular monospace for numbers (`ui-monospace`). Eyebrows
  are 9 px uppercase, letter-spaced. Body is 12–13 px. No decorative font in the HUD.
- Meters: 3 px tall, 1 px border, a fill with a soft glow; the number is always printed
  beside the bar, so the bar is never the only signal.
- Motion: 120 ms ease-out for open/change, 180 ms for close; the scanline is 240 ms. Reduce
  or remove all of it under `prefers-reduced-motion`.
- No sound. No voice. No fake "typing" when a run is not running.

### 5.5 What each selection shows

#### Agent

- Avatar (the character head), name, level/XP.
- Studio / department / crew, or `machine-wide` / `on the bench`.
- Status: `running`, `queued`, `waiting for you`, `asking a question`, `idle`, `failed`,
  `capped`, `offline`.
- Current task and the live run: step count / max steps, elapsed, tokens today / cap. Today's usage needs the small counter in §5.8; until it exists, the HUD says "from the last 50 runs".
- Model and route, in one line.
- Skills count and connection state: the `connectors` station on/off plus the global connection count. Connections are shared by every studio, so the HUD never says an agent owns one.
- Last three runs: status and time, with a link to Runs.
- Actions: **Chat**, **Run** (manual, existing path), **Edit**, **Stats**.
- If the agent is on the bench: **Assign to crew** and **Edit** replace Run.

#### Studio

- Folder name (not the full path), office name.
- Counts: agents, running, waiting, on the bench, tasks enabled, tasks due.
- Departments and crews, as a short list with member counts.
- The studio's skill profile (if `settings.studioSkills` is on) in one line.
- Last activity time.
- Actions: **Open Setup**, **Staff**, **Studio log**, **Copy**.

#### Department

- Description, studio, lead (if any).
- Crews, members, tasks grouped under it, open runs.
- Actions: **Open Setup**, **Staff empty seats**, **Filter Tasks**.

#### Crew

- Lead, members (up to 6 names + "and N more"), station/room.
- Current work per member: task name and status.
- Recent outbox deliveries (count and latest name).
- Actions: **Open Setup**, **Move member**, **Apply skills preset**.

#### Desk

- The agent who owns it, or `empty desk`.
- The crew it belongs to, the current task, the last run.
- Actions: **Assign agent**, **Open agent**.

#### Station

| Station | Real data it shows |
| --- | --- |
| Desk | The agent, its current task, its last run. |
| Meeting room | The department and its crews; staffing gaps. |
| Server room | Docker/VM status, Ollama status, running/queued runs, the emergency stop. |
| Mailroom | Connectors: count, last error, last successful test; webhook deliveries. |
| Printer | OUTBOX deliveries for the selected studio; the latest files. |
| Kitchen / lounge | Idle and bench agents; a shortcut to the bench cards. |
| Whiteboard | The active studio's latest plan (`run.plan`), notes or the studio log summary. |
| Door / owner's office | Runs waiting for approval or an answer, with a count and a link. |

A station is a shortcut into the real tab, never a second control surface. The server
room's stop button is the same `POST /api/automation/stop`, with the same confirmation.

### 5.6 The scene and the movement

- **Projection:** isometric 2:1 (or 3/4 top-down; see §10). Tile grid 32 × 32 logical units,
  scaled by the camera. Characters are 4-direction (N/E/S/W) with idle and walk.
- **Layout:** generated from the tree, not stored:
  - The office has one floor with a lobby, a bench lounge and one room per studio.
  - A studio room has a zone per department; a department zone has a cluster per crew.
  - A desk is placed per agent in crew order. Empty desks stay visible in a new crew.
  - Shared stations sit in the lobby or in a room; a studio never needs its own copy.
- **State → behaviour:**

| Agent state | Where it goes | Animation |
| --- | --- | --- |
| `running` | Its desk | type / work loop; a small progress ring |
| `queued` | Its desk | stand, look at the queue board |
| `waiting_approval` | The owner's office door | walk, then a `!` bubble; pulse amber |
| `awaiting_input` | The owner's office door | walk, then a `?` bubble; pulse violet |
| `completed` recently | Its desk, then the printer | walk to the printer, return |
| `failed` / `capped` | Its desk | a red status ring; no celebration |
| `idle` with an enabled task | Its desk or the kitchen | wander within the room |
| `idle` with no task card | The bench lounge | sit / stand; a `bench` chip |
| Machine-wide, not in a crew | The lobby | wander; a `floating` chip |
| No model or offline | Its desk, greyed | static, no fake work |

The mapping is a **view of the run status**, never a claim about what the model is
"thinking". A legend says: "the office shows real status; it does not simulate work."

- **Pathfinding:** A* on the room grid, one path per moving character, recomputed only when
  the target changes. Doorways are the only crossings. Characters get a small lane offset
  so two do not overlap exactly. No physics, no collision resolution beyond the tile grid.
- **Animation:** 8–10 fps sprite frames, interpolated positions at 60 fps. The camera is
  independent. A character's facing follows its path.
- **Limits:** 80 agents per office visible; above 40, hide nameplates until hover and
  reduce idle wander. The bench room shows the first 24 with a "see all" button.
- **Pause:** `document.hidden` stops the animation loop; a resume recalculates from state.
- **No server work:** the scene reads `/api/state` on the existing poll and the selected
  run's detail on demand. It never writes except through the same buttons the rest of the
  dashboard uses.

### 5.7 Camera and navigation

- Fit-to-office on first open; remember the last camera per office in `localStorage`.
- Wheel zooms around the pointer, 0.6×–2.5×; drag empty floor pans; double-click a room
  focuses it.
- A minimal mini-map in the lower right (optional, can be turned off) with room outlines and
  status dots; clicking it jumps the camera.
- The camera never auto-follows a running agent. You are the observer; the office does not
  yank the view.

### 5.8 The HUD data contract

The HUD is built from data the dashboard already has, with a small derived view:

```js
officeView(officeId) => {
  office, studios, departments, crews, agents, tasks, runs, bench,
  byAgent: Map<agentId, {status, currentRun, currentTask, lastRuns, tokensToday}>,
  byRoom: Map<studioId, {agents, running, waiting, departments}>,
  byStation: Map<stationId, {…}>
}
```

- `status` comes from `RUN_LIVE` and the latest run for that agent, not from a guess.
- `currentRun` is the live run from `state.runs` (the capped list) and, for the selected
  agent, `GET /api/runs/:id` for step detail.
- Counts are computed once per state render, not per frame.
- No new endpoint is required for v1. If the derived view becomes expensive, add
  `GET /api/office/:id/summary` as a read-only cache; do not add a second source of truth.

**Data sources and the one gap.** `status`, `currentTask` and `lastRuns` come from
`state.runs` and `agent.session.entries` (last six). `tokens today` has no exact field today:
`agent.dailyTokens` is the cap and `run.usage` is per run. The plan adds
`agent.usage = { day: 'YYYY-MM-DD', tokens: 0 }`, updated in `finishRun()` and reset when the
day changes, so the HUD can show an exact number. Until then, the HUD derives it from the
last 50 runs in `state.runs` and labels it "from the last 50 runs" — never a guess. The
connection count is global; the HUD shows the `connectors` station state and the global
count, not a per-agent ownership claim.

### 5.9 Accessibility and quality

- The HUD is DOM, not canvas: selectable text, real buttons, focus rings, `aria-live` for
  status changes on the selected thing.
- The canvas has an accessible list fallback: a "list view" toggle that shows the same
  office as rooms, agents and statuses in a table. This is also the small-screen view.
- Colour is never the only signal: every status has a label and a shape.
- Contrast: the HUD text meets 4.5:1 on its glass; the accent meets 3:1 for UI.
- Reduced motion: no scanline, no wander, no walk bob; characters snap to their rooms.
- Keyboard: every selectable thing is reachable; the HUD does not trap focus.
- High DPI: canvas at `devicePixelRatio`; no blurry upscaling.
- Empty/loading/error: each has a plain message; no skeleton that pretends to be data.

---

## 6. Character creator and the bench

### 6.1 Character creator

**Where:** Agents → an agent card → **Character**, or Office → an empty desk → **Create
character**, or the bench card → **Character**.

**As built (2026-12-13):** the creator opens from an agent card, a bench card or the HUD panel. It shows the 12 base looks as live tiles, the 6 palettes, the 5 accessories, a 210 × 232 stage with an idle/walk toggle and the agent's nameplate. **Save** writes `PATCH /api/agents/:id {character}`; **Cancel** and Escape write nothing. The desk step is derived by the floor and is not in the creator yet. The figure is drawn in canvas from `FIGURE_LOOKS` in `ui.html`, so it works with `atlas.json` still empty.

**Steps:**

1. **Base character** — a gallery of 12 (6 female, 6 male) from Kenney Mini Characters,
   each with a looping idle and a one-step walk preview. The chosen one is highlighted.
2. **Palette** — 6 named palettes (Hydra blue, cyan, violet, ember, moss, slate). A palette
   recolours the clothing/accent layer only, never the skin or the status ring.
3. **Accessory** — none, glasses, headset, cap, badge. Headset is the default for an agent
   whose main station is connectors/chat; cap for field work; the choice is cosmetic.
4. **Nameplate** — the agent's name, a 1–2 letter monogram and a color from the palette.
5. **Desk** — the crew cluster and the preferred seat order (first empty, or a numbered
   desk). The scene may override an invalid seat; it never fails to draw.

**Preview:** a live 160 × 160 stage with idle/walk toggle, on the office floor tile, at the
same scale as the scene. **Randomize** and **Reset** buttons. Save writes
`agent.character` through `PATCH /api/agents/:id`; Cancel writes nothing.

**Validation:** sprite from the catalog, palette from the list, accessory from the list,
nameplate 1–2 chars. An unknown value is a 400. A missing character is valid; the agent
gets a deterministic default from its id.

**Backup:** `character` travels in the agent backup. It carries no secret and no path.

### 6.2 The unemployed bench

Replace the current list with `.bench-card`s in a responsive grid:

- Avatar, name, category, scope (`machine` / studio name), model and route.
- A **reason chip**: `no studio`, `no task`, `not in a crew`.
- Last run (status + time), level/XP, skills count.
- Buttons: **Edit** (the existing agent modal), **Assign** (studio/department/crew picker),
  **Chat**, **Character**.
- A filter row: office, studio, department, crew, search.
- Empty state: "No one is on the bench. An agent lands here when it has no studio or no
  task card at all." A manual task counts as work: the owner presses Run, so it keeps its agent.
- In the office, the bench is a lounge room. Clicking it opens the same cards in a drawer;
  the cards and the room always agree.

**Bulk actions (optional, later):** assign selected agents to a crew, set a model, set a
crew skills preset. Not in v1.

---

## 7. Access (the Skills tab, cleaned up)

### 7.1 The problem

Today there are three live permission lists:

1. the agent's own stations,
2. the environment's stations (`machine`, `workspace`, `vm`),
3. the studio's stations (only when `settings.studioSkills` is on),

plus the database URL, in one long tab. The letters on each card foot try to explain which
environment allows what. It is hard to answer "why is `shell` off for this agent?".

### 7.2 The fix

Rename the tab **Access** and make the page a single matrix:

```
Station        Agent     Studio     Environment   Effective
Terminal       [on]      [—]        workspace on   ON
Database       [off]     [—]        workspace on   OFF — agent
```

- **Rows:** the stations in catalog order; the locked `vm` first with a lock.
- **Columns:** Agent, Studio, Environment, **Effective**.
- The Agent column edits `agent.skills`; the Studio column is disabled until
  `settings.studioSkills` is on; the Environment column edits `settings.skills[scope]`.
- The **Effective** cell is `grantedSkills()` computed live, with a **Why?** popover that
  names the narrowest list: "off because the agent has Terminal off" or "off because the
  workspace environment has Terminal off".
- The selected agent, studio and environment are three selects at the top. The matrix
  updates in place; no page reload.
- The database URL moves to a **Data** card under the matrix: `{configured, host}` only,
  save/clear, the same `POST /api/skills/database`.
- The per-studio opt-in is a checkbox above the Studio column, with the same copy, not a
  separate card at the bottom.
- A **crew preset** is a new, optional button on a crew: "Copy this crew's stations to its
  members". It is an explicit action, not a live inheritance layer. It appears on the crew
  card in Office Setup and in Access when a crew is selected.

### 7.3 What does not change

- `normalizeSkills`, `grantedSkills`, `hasSkill`, `skillForTool` and `makeExecutor` are the
  same code. The matrix is a better view, not a new gate.
- `[]` still means no optional station; no field still means all stations; the locked `vm`
  always survives.
- No office-level permission layer.
- No new station. The custom API connector uses the existing `connectors` station.

### 7.4 The explanation text

One short paragraph at the top:

> An agent can use a station only when **its own list**, **its studio** (if enabled) and
> **its environment** all allow it. A lower list can never widen a higher one. The
> **Effective** column is what the run actually gets.

That is the whole model, in three lines. The old "letters on each card" go away.

---

## 8. Connectors, chat and webhooks

### 8.1 The page

One **Connectors** tab, four sections:

1. **Services** — the existing built-in drivers and **Custom API**.
2. **Chat & alerts** — Telegram (moved from Options) and Discord (webhook and bot).
3. **Webhooks** — outgoing event notifications, with a wizard and a delivery log.
4. **MCP servers** — the existing MCP connections.

A short "How agents use these" legend stays at the bottom: read tools run; writes ask; a
custom API and MCP keep their own rules; every secret is encrypted and masked.

### 8.2 Custom API (already in 0.37.0)

- Fields: name, API link, token/key, auth style (Bearer, custom header, query parameter),
  optional header/parameter name, optional notes for the agent.
- Tools: `custom_<name>_read` (GET) and `custom_<name>_write` (POST/PUT/PATCH/DELETE,
  approval each time). The key is added by the connector and never appears in an argument.
- The link's origin is the boundary: a full URL, another origin, or a cross-origin redirect
  is refused. A remote API must use https; http is allowed only for `127.0.0.1`,
  `localhost` or `::1`, because a remote key over cleartext is a leak.
- The test GETs the link: 401/403, 429 and 5xx fail; any other HTTP answer counts as
  reachable, with a 404 hint to point the link at a real path.
- The weather profile in the library uses this: resolve a city/ZIP with the web station,
  call the weather connection's read tool, and report the forecast with the place, units,
  local time and source.

### 8.3 Telegram

- Move the card from Options to **Connectors → Chat & alerts**. The store
  (`settings.telegram`), the routes (`/api/telegram*`) and `telegram.mjs` do not change.
- Keep it outbound-only: Bot API polling, no webhook, no inbound port.
- Add a "last message" line and the existing test button; keep the pairing rules.
- The guide stop points to the new home.

### 8.4 Discord

Two modes, shipped in this order:

**Webhook mode (v1).**

- Paste a channel webhook URL from Discord (Server Settings → Integrations → Webhooks).
- The URL is a secret (it contains its own token): store it in the vault, show only the
  host and a masked tail, never log it.
- Choose events; test sends `{content, embeds}` to the channel.
- No bot token, no gateway, no inbound port.
- This is the fastest useful Discord support and matches "webhooks".

**Bot mode (v2).**

- Bot token in the vault; the bot connects outbound over the Discord gateway (a WebSocket).
  No inbound HTTP server.
- Pair a guild and one or more channels; ignore every other guild and every DM.
- Commands start with the same narrow set as Telegram: `/status`, `/runs`, `/approve`,
  `/stop`, `/help`. Approvals and questions are pushed to the paired channel.
- Registering slash commands is an outbound HTTP call; prefix commands and mentions are
  enough for v1 of the bot.
- A gateway client is the one dependency decision: use Node's built-in WebSocket if it is
  stable on the packaged Electron/Node version; otherwise add `ws` (small) rather than
  `discord.js` (large). Do not decide this until the spike in §12.
- The bot token never appears in state, a log, a tool result or the page. A 401 from Discord
  says "the bot token is wrong or revoked", not the token.

### 8.5 Webhooks (outgoing)

**Definition.** An AutoHydra webhook is a one-way POST to a URL you own when something
happens. It is **not** an inbound listener. The platform stays loopback-only; no public
port, no tunnel, no inbound webhook. If you later want an inbound trigger, that is a
separate design with its own token and a deliberate exposure decision.

**The wizard ("bring your own webhook"):**

1. **URL** — paste an HTTPS URL. HTTP is allowed only for `127.0.0.1`/`localhost` with an
   explicit "allow local" tick. No userinfo in the URL.
2. **Preset / format** — AutoHydra JSON (default), Slack `{text}`, Discord `{content,
   embeds}`, or a generic `{event, summary}`. A preset fills the payload shape and shows a
   sample.
3. **Events** — checkboxes: `run.started`, `run.completed`, `run.failed`, `run.capped`,
   `approval.needed`, `question.asked`, `agent.hired`, `task.created`, `webhook.test`.
   Defaults: completed, failed, approval.
4. **Secret** — **Generate** (copy it once) or paste your own. The secret signs the raw body:
   `X-AutoHydra-Signature: sha256=<hex>`. It is stored in the vault and never shown again.
5. **Test** — sends `webhook.test` with the current payload and shows the status, the time
   and a short response body. Failures name the reason (DNS, TLS, 401, 404, timeout).
6. **Save** — the record holds name, format, events, enabled and the **host** only; the URL
   and secret are in the vault.

**Delivery.**

- 10 s timeout. 3 attempts: immediately, after 5 s, after 30 s. Retry on a network error,
  a 5xx, or a 429 with `Retry-After`. Do not retry a 400/401/403/404.
- One delivery never blocks a run. The run finishes; the webhook is queued.
- The delivery log keeps the last 50: time, event, status, duration, attempt, a short error.
  It is a view, not a store of payloads.
- The envelope is the same for every format before the adapter:

```json
{
  "event": "run.completed",
  "at": "2026-12-12T15:04:05.000Z",
  "office": { "id": "…", "name": "…" },
  "studio": { "id": "…", "name": "…" },
  "department": { "id": "…", "name": "…" },
  "crew": { "id": "…", "name": "…" },
  "agent": { "id": "…", "name": "…" },
  "task": { "id": "…", "name": "…" },
  "run": { "id": "…", "status": "completed", "url": "http://127.0.0.1:8791/…" },
  "summary": "one short line"
}
```

- The URL in `run.url` is the local dashboard address; a remote receiver cannot open it.
  It is a reference for the owner, not a public link. Say so in the wizard.
- Secrets: the URL and signing secret are vault values, never in `platform.json`, a log, a
  run step, a toast or an error body. Mask the URL as `host/…/last4`.
- SSRF: the URL is the owner's own; still validate http(s), no userinfo, and do not follow
  redirects to another host (a redirect could leak the secret/signature). Keep the same
  origin rule as a custom API.
- Delivery is outbound only. For 0.40.0 the platform never opens a listening socket for a
  webhook. §8.6 is the separate future design, and it needs the owner's explicit exposure
  decision.

### 8.6 Future: the inbound listener (not in 0.40.0)

**Status:** planned, not built. BoardHydra card `1bc2f7a07565b55d0d1a1789` (tag
`bh-0d1a1789`) in **To Do**. It is the future counterpart to the outgoing webhook. The owner
approved outgoing-only for now and asked for this plan so the idea is not lost.

**What it is.** A trusted outside service can start one small, pre-approved AutoHydra action
when something happens. It is not a general remote-control endpoint. It is off by default
and cannot be enabled by a normal outgoing webhook record.

**Why it waits.** The platform is loopback-only. A public URL needs a deliberate exposure
decision, a tunnel or reverse proxy, a token, replay protection, rate limits and an audit
log. Shipping it in 0.40.0 would mix a one-way notification feature with an inbound attack
surface.

**Design rules for the future build:**

1. **Separate listener.** A second opt-in process, or a second loopback port (for example
   `127.0.0.1:8792`). It is not the dashboard port, and it never starts on boot.
2. **Explicit exposure.** The owner chooses how the listener is reached: their own reverse
   proxy or a tunnel they control. AutoHydra does not open a tunnel, a public port or a
   router rule on its own.
3. **Per-trigger signing secret.** Each trigger has a public `id` and a 32-byte signing
   secret. The secret is shown once, stored encrypted in the connector vault (referenced as
   `secretRef`), and never returned by the API or written to a log. It is **not hashed**: the
   server must use it as the HMAC key. A hash cannot verify an HMAC.
4. **Signed request.** The sender calls `POST /hooks/<triggerId>` on the listener with
   `X-AutoHydra-Timestamp: <unix seconds>` and `X-AutoHydra-Signature: sha256=<hex>`. The
   signed string is `<timestamp>.<raw body>`, HMAC-SHA256 with the trigger's secret, compared
   in constant time. Reject a missing or malformed signature, an unknown or disabled trigger,
   a timestamp more than 300 seconds from the server clock, a reused signature (10-minute
   replay cache), a body over 64 KB, and a request over the per-trigger rate limit.
5. **Bounded action.** v1 starts one named task only. The trigger record has `taskId` and no
   agent, prompt, model, tool, path or shell field. A future agent-template trigger is a
   separate feature. The task's own limits, approvals and skills still apply.
6. **Rate limit.** Per trigger and per source. A small burst is allowed; the rest gets a
   429 with `Retry-After`. A global kill switch pauses every inbound trigger.
7. **Approval policy.** A triggered task asks for approval in the normal way. A future option
   may require the owner to approve every inbound start before the run is queued.
8. **Audit.** Keep the last 50 deliveries: time, trigger, source, signature result, status and
   duration. Do not store a raw payload that can hold a secret.
9. **UI.** Connectors → Webhooks → Inbound, hidden until the owner opens it. A warning, a
   Generate button, the URL shown once, a curl example, a Test button, enable/pause and the
   delivery log.

**Data model (draft):** `inboundTriggers { id, name, taskId, secretRef, enabled, rateLimit,
createdAt, lastUsedAt }`; the secret itself is in the vault, and `inboundDeliveries` is a
capped view, not a payload store.

**Routes (draft):** the dashboard port (8791) serves management only: `POST
/api/inbound/triggers` (returns the secret once), `PATCH /api/inbound/triggers/:id`,
`DELETE /api/inbound/triggers/:id`, `GET /api/inbound/deliveries`, `POST
/api/inbound/stop`. The listener port (8792) serves one route only: `POST
/hooks/:triggerId`. The dashboard never serves `/hooks`; the listener never serves
management.

**Acceptance criteria:**

- Off by default; no listener socket unless the owner starts it.
- A wrong signature, a stale timestamp, a reused signature, an unknown trigger or a body
  over 64 KB is refused.
- A request can only start its named task; it cannot choose a tool, model, path or shell.
- The secret is shown once and never returned by the API or written to a log.
- A burst is rate-limited; the kill switch stops every inbound start.
- The delivery log shows the result without leaking the payload.
- A fake sender test covers valid, wrong signature, stale, replay, disabled, oversized and
  rate-limited.
- The guide and the security notes explain the exposure decision in plain words.

**Depends on:** outgoing webhooks and their delivery log (0.40.0), a tunnel/reverse-proxy
choice, and a review of the loopback-only rule. No version is assigned yet.

### 8.7 The connections list

- A service row shows: name, type, status pill, host/account, tool count, last test.
- A custom row shows its API link (host + path) and the tool names.
- A webhook row shows its event count, last delivery and a **Test** button.
- Delete always says what is removed: the record, its vault entries, and (for a webhook)
  its delivery log. It never deletes an agent or a task.

---

## 9. Options and themes

### 9.1 What Options owns

| Section | Contents |
| --- | --- |
| Appearance | Theme preset, accent, background, density, font scale, motion. |
| Defaults | Default route, model, effort, context (moved from Models). |
| Behavior | Automation switch + e-stop (with a compact header control), serialize runs, log cleanup, onboarding reset, profiler. |
| System | Docker/Ollama runtime, updates, data folder, export/import settings, About/licenses. |
| Usage | The profiler graphs (moved from the Dashboard). |

Telegram is gone (Connectors). The model browser stays in Models. The default model is a
setting, so it lives here with a "choose in Models" link.

### 9.2 The theme model

Use the existing CSS variables and add the few that are missing:

```css
:root {
  --bg, --panel, --panel2, --line,
  --text, --muted, --dim,
  --accent, --accent2,
  --green, --amber, --red, --violet,
  --radius, --font-ui, --font-mono,
  --shadow, --glow
}
```

Presets (v1, all dark; a light preset is a later option):

| Preset | Background | Panel | Accent | Character |
| --- | --- | --- | --- | --- |
| Hydra Dark | `#0a0c11` | `#11141c` | `#7aa2ff` | the current look |
| Neon Cyan | `#05080d` | `#0b1118` | `#29f0ff` | the office HUD's default |
| Ember | `#120c0a` | `#1a1210` | `#ff8a4c` | warm, high energy |
| Slate | `#0e1116` | `#151a21` | `#9db4d0` | quiet, low chroma |
| High contrast | `#000000` | `#0b0b0b` | `#ffe14d` | maximum legibility |

- **Accent picker:** the preset accent plus a custom hex. Check contrast against the panel
  before saving: 4.5:1 for body text, 3:1 for buttons and focus. Warn, do not silently
  accept a bad pair.
- **Background:** `scales` (current), `grid` (a faint technical grid), `plain`.
- **Density:** comfortable (current) or compact (smaller paddings, 12 px base). The office
  HUD is unaffected by density.
- **Font scale:** 90 / 100 / 110 / 120%. The HUD uses the same scale.
- **Motion:** full / reduced / off. The office uses it too.
- **Persistence:** `settings.appearance` is the source of truth; a mirror in
  `localStorage['autohydra.theme']` is applied by an inline script before the first paint,
  so a refresh does not flash the old theme. The server state wins on the next poll.
- **Reset to default** and **Copy theme JSON** / **Paste theme JSON** for sharing.
- Themes are app-wide. A per-office accent is only the office badge, not a global theme.

### 9.3 The header

- One breadcrumb chip: `Office ▾ / Studio ▾`. The office select lists `all offices` when a
  filter is cleared; the studio select keeps the current behavior.
- The automation stop stays visible on every view, as a red dot/chip; the full switch is in
  Options → Behavior and the Office HUD's server room.
- The run chip, VM chip and "one at a time" stay. On narrow screens, the chips collapse into
  a status popover; the breadcrumb and the stop never collapse.
- A **View Office** button (or the Office tab) is the way back to the HUD from any tab.

---

## 10. Art and assets

### 10.1 The recommended direction: a miniature isometric office

This gives the highest quality with Kenney CC0 assets and enough characters:

- **Characters:** Kenney **Mini Characters** (CC0) — 12 base characters (6 female, 6 male),
  32 animations each, 3D. Render a fixed set to 2D sprites: idle, walk, sit, type, talk,
  carry, wave, use. Four directions (N/E/S/W) at a fixed isometric camera. Commit the
  rendered atlas; the app never needs Blender at runtime.
- **Furniture:** Kenney **Furniture Kit** (CC0, 140 assets) — the pack includes 2D
  isometric and top-down renders, so desks, chairs, sofas, tables, bookcases, kitchen and
  bathroom props can be used directly. If a modern monitor/keyboard is missing, add a
  simple prop drawn in the same palette, or use the table + a small screen. Re-render the
  props with the same camera if the included 2D angles do not match the characters.
- **Floor/walls:** simple tiles derived from the Furniture Kit's building materials or a
  small custom tile set in the same palette. Keep the palette to the HUD colours.
- **UI:** Kenney **UI Pack** and **Game Icons** (CC0) for station icons if needed; the HUD
  itself uses CSS, not a bitmap frame.
- **Font:** the system monospace for numbers; a bundled Kenney font is optional and should
  not be required for legibility.

### 10.2 The fallback direction: a pixel office

If the render pipeline is too much for the first release:

- **Characters:** Kenney **RPG Urban Pack** (CC0) — 6 characters in four directions with
  walking animations, 16 × 16. Use palette variants to reach 12 selectable looks.
- **Props:** Kenney **Roguelike/RPG Pack** (CC0) and **Furniture Kit**'s top-down renders;
  keep a 16 px grid and a limited palette.
- This is faster and smaller, but the 6-character limit and the pixel scale are a visible
  step down from the isometric direction. The plan recommends the isometric direction.

### 10.3 What not to use

- **Kenney Roguelike Characters** (the fantasy paper-doll set): no walk cycle and one
  facing. It cannot drive a character that turns.
- **Kenney Roguelike Indoors**: a medieval tavern set. It will read as an inn, not an
  office.
- Any asset that is not CC0 or that requires attribution beyond the About credit. Record
  the license next to the file.

### 10.4 Asset pipeline

1. Download the packs manually or with a documented script; keep the `License.txt`.
2. Record pack name, version/date, source URL, SHA-256 and the files used in
   `docs/office-assets.md`.
3. Render the characters with `tools/render-office-sprites.mjs` (a Blender headless script)
   to `platform/office/atlas.png` and `platform/office/atlas.json`. The JSON maps
   `{character, direction, animation, frame}` to a rectangle and an anchor.
4. Copy the furniture renders into the same atlas or a second `props.png`; keep the anchors
   at the object's ground point.
5. Commit the rendered atlas and the script, not the raw 3D packs. Keep the atlas under
   8 MB; use PNG with alpha, and a 2× scale for high-DPI.
6. Serve them read-only from the platform (`GET /office/atlas.png`, `/office/atlas.json`)
   with a path whitelist. The packaged `extraResources` already copies the platform tree,
   so a new `platform/office/` folder ships automatically. **This route and folder ship at
   0.39.0; `atlas.json` is empty until the render.**
7. The UI falls back to a plain grid if the atlas is missing or the fetch fails. The HUD and
   selection still work.

### 10.5 Licensing

CC0 1.0 does not require attribution, but the app should credit Kenney in Options → About
and in `docs/office-assets.md`, with the pack names and links. Do not claim the art is
original. Do not add a non-CC0 asset to the bundle without a license note and the owner's
approval.

---

## 11. The guide and the docs

### 11.1 The tour

Keep the non-blocking, one-overlay tour. New stops (each with a real `target` and `view`):

1. Welcome — the office is the new home.
2. Office HUD — the scene, the blank HUD, selection.
3. Office Setup — office → studio → department → crew.
4. Character creator — 12 sprites, palette, accessory.
5. The bench — cards and Edit.
6. Tasks — the same cards, now with the office breadcrumb.
7. Runs — the same history.
8. Agents — roster and bench.
9. Access — the matrix and the Effective column.
10. Models — endpoints and the browser.
11. Connectors — services, custom APIs, MCP.
12. Chat & alerts — Telegram and Discord.
13. Webhooks — the wizard and the delivery log.
14. Options — theme, accent, defaults, behavior.
15. The one-shot CLI — unchanged.

The tour must stay under 16 stops; if it grows, fold the CLI into the final stop. Every stop
must pass `test.mjs`'s target/view check.

### 11.2 The docs

- `README.md`: the new tree, the Office tab, the character creator, Access, the Connections
  hub, themes. Re-shoot `docs/screenshots/` for Office, Office Setup, the character creator,
  Access, Connectors and Options.
- `autohydra-vm/README.md`: the API routes, the store shape, the office assets.
- `wiki.md`: the office/crew model, the HUD data contract, the webhook envelope and
  signature, the Discord modes, the theme tokens, the asset pipeline.
- `index.md`: the file map and the new routes.
- `agents.md`: the rules — office/crew ownership, no fourth permission layer, the HUD is a
  view, webhooks are outgoing only, secrets in the vault, theme variables.
- `docs/office-assets.md`: the pack table, licenses, hashes, render command.

### 11.3 Versioning

- **0.37.0** — the Custom API connector and the weather profile.
- **0.38.0** — P1: offices, workspaces with an office, departments without a roster, crews,
  the Office Setup tab, bench cards, the office filter and Dashboard retirement.
- **0.39.0** — the graphics groundwork: the character record and catalog, the asset folder and
  the read-only atlas route, the DOM HUD shell, and the bench rule (a task card, manual or not,
  keeps its agent off the bench). The canvas scene, rendered atlas, movement, stations and the
  character creator follow.
- **0.40.0** — Discord (webhook, then bot) and outgoing webhooks.
- **0.41.0** — the character creator and the drawn figure (built on the 0.39.0 groundwork),
  per-run **stop** on the Runs tab, the **Models at once** run limit in Options (1–100, unlimited),
  and unlimited task chains (a self-link or a loop repeats until automation is stopped). Built and
  installed on 2026-12-13. The canvas floor scene, movement and stations are still next.
- **0.42.0** — the map builder: Office → build, one map per office (only the selected map loaded),
  isometric 32×32 cells, five layers, eight drawn backdrops and the palette over 1,646 Kenney
  sprites. Built and installed on 2026-12-14.
- **0.43.0** — the map builder update: a larger canvas, 8–96 cells with a large-map warning, 1–8
  named layers, 33 granular categories, the measured 30°/30° grid and flat anchoring,
  replace-on-placement, and the station plan. Built and installed on 2026-12-14. Plan and build
  record: `docs/map-builder-plan.md`; stations: `docs/office-stations-plan.md`.
- **0.44.0** — the map builder places the Kenney GLB itself: a Three.js orthographic view on the
  measured 30°/30° grid, floors top at `y=0`, props bottom at `y=0`, `rot`/`flip` carried into the
  model, and the unchanged PNGs as palette thumbnails and the 2D fallback. Built and installed on
  2026-12-14.
- **0.44.1** — skinned characters render: clone each placed model with `SkeletonUtils.clone`, because
  `Object3D.clone` shared the source bones and hid the mini-characters. Built and installed on
  2026-12-14.
- **Future** — an inbound listener. No version yet; it needs its own design review and the
  BoardHydra card `bh-0d1a1789`.

Each release bumps the five version locations and updates the three local notes. The office
update can ship in one release if you prefer; the phases are there so each part can be
reviewed and installed on its own.

---

## 12. Phases, acceptance criteria and tests

### P0 — Decisions and assets

- Decisions recorded on 2026-12-12: isometric miniature, one crew per agent, Dashboard
  retired, Discord webhook first, outgoing webhooks only, and the three live permission
  layers plus a crew preset. See §14 and §17.
- Still open: items 4 and 8–20 in §14, and the custom-connection branch merge.
- Packs: downloaded 2026-12-13, 17 CC0 kits and 1,646 isometric previews, with the archive hashes in
  `docs/office-assets.md` and the generated manifest in `platform/office/packs/manifest.json`.
- Still open: render a 10-frame proof for one character.
- Wireframe the HUD and the setup tree on paper or in a static HTML mock.
- **Done when:** the choices are recorded in this file and the proof sprite looks right at
  2× on a dark floor.

### P1 — Organization model and Office Setup (built)

- `offices`, `workspace.officeId` / `order`, `crews`, migration, routes and validation are in
  `server.mjs`. An existing store gets `office_default`; a department's legacy `agentIds` becomes
  one default crew and the field is removed.
- The Office tab with the **Setup** mode: tree, inline detail editor, create/save forms,
  studio move, delete guards and crew membership. The old Studios and Departments cards are
  gone; `#view-workspaces` and `#view-dashboard` no longer exist.
- Bench cards with Edit and the crew picker; the reason is **no enabled task** or **no studio**.
  (0.39.0 changed the rule to **no task**: a manual task still holds its agent. See §6.2.)
- The office and studio header switches; the active office filter on Tasks/Runs/Agents; the
  scope lines can drop either filter.
- The old Dashboard cards moved to **Options**; the tour has an Office stop and no Dashboard stop.
- **Verified:** `node --test autohydra-vm/platform/test.mjs` 68/68. New tests cover the seed-file
  migration, offices (default, filter, move, guarded delete), crews (one crew per agent, lead,
  members, studio change), the department/crew copy, the department delete guard, the office/studio
  filter pair, cross-studio task groups and the staff-studio guard. The browser was opened against
  a temp store for the office → studio → department → crew flow, the office filter, the bench crew
  picker, the narrowed task pickers and the Options cards; the removed hire dialog and the final
  tree scroll behavior were checked there as well.
- **Review fixes:** the unused hire dialog and its `.ws-card` handler are gone. The office and studio
  filters now stay in one pair (at boot and through every activate/move route), a stale department
  filter is dropped on refresh, and a task can no longer mix two studios. A moved agent leaves its
  old crew and keeps only task groups in its new studio.
- **Done when:** an existing store opens with one office, its studios and one default crew
  per department, and no agent, task or run is reassigned; a task whose group is in another
  studio loses only that group.

### P2 — Access and Options

- Rename Skills → Access; the matrix, the Effective column, the Why popover, the Data card,
  the crew preset.
- Options: appearance tokens, presets, accent, density, motion, font scale; defaults move
  from Models; behavior/system/usage; About with the Kenney credit.
- Telegram moves to Connectors; the Options card is removed.
- **Tests:** effective permissions match the old behavior for a matrix of agent/studio/
  environment values; invalid theme values clamp; a bad contrast warns; the database URL is
  never returned; the theme survives a refresh without a flash.
- **Done when:** the same agent has the same tools before and after the Access rewrite.

### P3 — Office scene and HUD

**Partial (0.39.0):** the DOM shell is built — HUD/Setup modes, the floor, selection panel, list view, Escape, zoom/fit and the tour stop. The agent token now carries the agent's drawn character (2026-12-13). The canvas scene, camera and stations are not built.

- The canvas scene from the tree, camera, zoom, pan, fit, selection, keyboard, mini-map.
- The HUD for agent/studio/department/crew/desk/station, the empty state, the list/table
  fallback.
- Real data mapping; no new simulation; no start/stop.
- **Tests:** the HUD is absent until a selection; the selected agent's status matches the
  latest run; the station counts match state; 40 agents at 60 fps on the dev machine; the
  reduced-motion path; the atlas-missing fallback.
- **Done when:** you can click any desk or station and get the right real numbers, and the
  office never starts work.

### P4 — Characters, movement and the bench lounge

**Partial (0.39.0):** the `agent.character` record, the 12/6/5 catalog, validation, the stable default and the backup travel. **Built (2026-12-13):** the creator UI with its live stage, and the drawn figure on the floor, the bench card and the agent card. The walk/idle floor animations, station trips and the bench lounge are not built.

- Character creator, 12 sprites, palettes, accessories, validation, backup.
- Walk/idle/type/wait animations, station trips, the bench lounge, the status mapping.
- **Tests:** a valid character round-trips through the backup; an invalid sprite is a 400;
  a status change moves the character to the right station; 80 agents do not drop frames;
  `prefers-reduced-motion` removes the walk bob.
- **Done when:** a run changes the character's behaviour, and the bench room shows the same
  agents as the bench cards.

### P5 — Discord and webhooks

- Discord webhook mode; then the bot spike and bot mode if the gateway choice is clean.
- The webhook wizard, formats, signature, retries, delivery log, test. **Outgoing only.**
  The inbound listener is a separate future card (`bh-0d1a1789`), not part of P5.
- **Tests:** a fake webhook server receives a signed body; a 500 retries; a 400 does not; a
  cross-origin redirect is refused; the URL/secret never appear in state or a log; Slack
  and Discord formats produce the right body; a run is never blocked by a slow webhook.
- **Done when:** you can paste your own URL, press Test, see the request arrive, and a
  completed run posts to it without slowing the run.

### P6 — Guide, docs, screenshots, install

- The 15-stop tour; the README/wiki/index/agents updates; the screenshots; the five version
  locations; the build and the silent install; the audit.
- **Done when:** the tour targets exist, the tests pass, the build installs, and the
  installed payload reports the new version.

### Test plan (the shortest useful set)

- `node --test autohydra-vm/platform/test.mjs` — extend with office migration, crew rules,
  access parity, character validation, webhook signature/retry, theme clamping.
- A fake webhook server in the test file (same pattern as the fake connectors).
- A migration fixture: an old `platform.json` with a studio, two departments with rosters
  and tasks, no offices/crews.
- A DOM target check for every tour stop (already in the suite).
- The custom API boundary test (already in 0.37.0): a full-URL path, a cross-origin
  redirect, query-key and header-key auth, a 404 that stays `unverified`, and no token in
  the run JSON.
- One manual check: the office at 1280 × 800 and 1920 × 1080, with 0, 1 and 40 agents.
- No live smoke run for the office; it drives the user's desktop. Use a fake `/api/state`
  fixture for the scene.

---

## 13. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| The hierarchy becomes confusing | One tree in Setup, one breadcrumb in the header, a glossary, and a checklist. Do not add more levels. |
| A crew is just a second department | A crew is optional and small; it owns no task and no setting. It only groups agents for display and staffing. If it earns no value, remove it before P1. |
| Migration loses a roster | Copy `department.agentIds` into a default crew, test the old fixture, keep `platform.json.prev`. |
| The art pipeline is too heavy | Pre-render and commit the atlas; fall back to the pixel pack; the HUD works without art. |
| The office implies fake activity | Show only real run states; a legend; no simulated progress; the HUD links to the run. |
| 40 characters stutter | Canvas, one path per character, no per-frame fetch, idle LOD, pause when hidden. |
| Webhooks leak a secret | Vault for URL + secret; mask in state; no cross-origin redirect; HMAC; never log the body's secret; a test that scans the state. |
| Discord needs a new dependency | Webhook first; bot spike with the built-in WebSocket; add `ws` only if the spike fails, not `discord.js` by default. |
| The tab move breaks muscle memory | Keep the studio switch; Office first; the tour; a one-time "Studios is now Office" note; no redirect traps. |
| A theme makes text unreadable | Contrast check, presets before free colour, high-contrast preset, screenshots. |
| The dashboard's stop becomes hidden | Keep the stop in the header on every view and in the server room. |
| The office is a second dashboard | It is a view: no forms, no settings, no second source of truth; actions call the existing routes. |

---

## 14. Open questions (please answer these with the approval)

**Recorded 2026-12-12.** The owner's five numbered answers settle plan questions 1, 2, 3,
5, 6 and 7: isometric art, one crew per agent, Dashboard retired, Discord webhook before the
bot, outgoing-only webhooks, and three live permission layers plus a crew preset. Items 4
and 8–20 keep their recommendation and need one final "all remaining recommended" before
P1. The build also waits for the custom-connection branch merge.

1. **Art direction.** Isometric miniature (Mini Characters + Furniture Kit, pre-rendered) or
   pixel office (RPG Urban Pack)? **Answered: isometric miniature.** It gives 12 characters
   and a coherent office, at the cost of a one-time render script.
2. **Can one agent be in more than one crew?** **Answered: no. One crew per agent.** Moving
   is explicit. A machine-wide agent can sit in one crew for display.
3. **Is the Office tab the landing page, and is the Dashboard retired?** **Answered: yes.**
   The automation stop moves to the header, Runtime/Profiler to Options, Other projects to
   About.
4. **Does Profiles stay its own tab?** **Recommend: yes for now.** Fold it into Agents only
   if the Agents tab still feels short after P1. **Still open.**
5. **Discord order.** **Answered: webhook first (0.40.0), bot second.** The webhook is the
   fast, dependency-free win; the bot needs a gateway spike.
6. **Webhooks are outgoing only.** Confirm that "bring your own webhook" means "AutoHydra
   posts to my URL", not "my service posts into AutoHydra". **Answered: outgoing only for
   now.** A future inbound listener is planned in §8.6 and tracked as BoardHydra card
   `bh-0d1a1789`. It is a separate design; it needs the loopback-only rule reviewed.
7. **Access depth.** Keep the three live layers (agent, studio, environment) with a crew
   preset, or add office/department/crew as live layers? **Answered: keep three.** A crew
   preset is an explicit copy, not a new gate.
8. **Character in the backup.** **Recommend: yes.** It is cosmetic, carries no secret, and
   makes a restore look the same.
9. **Themes.** Dark presets + accent + high contrast in v1; a light theme later?
   **Recommend: yes.** A light theme is a separate pass over every card.
10. **Sound.** **Recommend: none in v1.** No office ambience, no notification sounds. If you
    want a single "run finished" chime later, it is off by default.
11. **Office floor.** One floor with a room per studio, or one floor per studio? **Recommend:
    one office floor with studio rooms**, with a "focus studio" zoom. A separate floor per
    studio hides the office as a whole.
12. **Office size.** What is the realistic maximum number of agents in one office?
    **Recommend: design for 80, target 60 fps at 40.**
13. **Bench as a room.** **Recommend: both** the cards and the lounge; they share the same
    data.
14. **Office backup.** **Recommend: later.** Add it after the model is stable; agents are
    still created only by Save.
15. **HUD pin.** **Recommend: yes**, a small pin that keeps the panel while you click around;
    it resets on refresh.
16. **Custom API notes.** The optional "What this API offers" field is shown to the agent in
    the tool description. **Recommend: keep it**; the weather profile uses the endpoint
    path. It is 600 characters, not a secret.
17. **Weather profile details.** The profile resolves a city/ZIP with the public Open-Meteo
    geocoder through the web station, then calls the user's weather connection. **Recommend:
    keep it**, and add a fallback line to ask for coordinates if the geocoder is down. The
    profile is in `profile-library/categories/personal.json` and the catalog is rebuilt.
18. **Default model location.** Move it to Options → Defaults? **Recommend: yes.** Models
    keeps the endpoints and the browser.
19. **Naming.** "Studio" in the UI, `workspace` in the store; "crew" for the sub-group;
    "bench" for the unemployed. **Recommend: yes.** Add a glossary, do not rename the store.
20. **What is the one thing you most want to see first?** The plan's default order is
    Office Setup, then the HUD shell, then characters, then connections. If you want the
    HUD first, the scene can be built against the current studios/departments before crews
    exist.

---

## 15. File map

New or changed (anticipated):

```
autohydra-vm/platform/server.mjs        offices, crews, migration, routes, appearance
autohydra-vm/platform/office.mjs        office/crew helpers, defaults, derived view (new)
autohydra-vm/platform/ui.html           Office view + HUD + setup, Access, Connectors,
                                        Options, bench cards, character creator, theme
autohydra-vm/platform/office/           atlas.png, atlas.json, props, License.txt (new)
autohydra-vm/platform/office-assets.mjs read-only asset route (new, or in server.mjs)
autohydra-vm/platform/telegram.mjs      unchanged store; the card moves only
autohydra-vm/platform/discord.mjs       webhook + bot (new)
autohydra-vm/platform/webhooks.mjs      envelope, signature, retry, delivery log (new)
autohydra-vm/platform/test.mjs          migration, crews, access, characters, webhooks
autohydra-vm/desktop/                   version only; extraResources already copies platform
docs/office-assets.md                   pack table, licenses, render command (new)
docs/screenshots/                       office, setup, character, access, connectors, options
plan.md                                 this file
README.md, autohydra-vm/README.md        user-facing docs
index.md, wiki.md, agents.md             local notes (never committed)
```

The office scene stays in `ui.html` because the dashboard is one file with no build step.
The atlas is data, not code. The render script is a development tool; the app never needs
Blender.

---

## 16. Glossary

- **Office** — the top level. A named place that holds studios. It does not change scope.
- **Studio** — a workspace folder and a production unit. The UI word; the code says
  `workspace`.
- **Department** — a named team inside one studio. It groups tasks and holds a roster.
- **Crew** — a small group inside one department. It groups agents for display and staffing.
  It owns no task and no permission.
- **Bench** — agents with no studio or no task card. A view, not a record.
- **Station** — a skill station (terminal, files, web, …), or, in the office scene, a place
  (desk, server room, printer). The context makes it clear; the HUD says `STATION` for the
  place.
- **HUD** — the upper-left data panel in the Office view. Blank until you select something.
- **Office view** — the scene. It reads state and never changes it.

---

## 17. Approval

**Recorded 2026-12-12:**

- Art: isometric miniature. Mini Characters are rendered to 2D; the Furniture Kit's 2D
  renders are used as they are.
- Crew: one per agent.
- Office: the landing page. The Dashboard is retired.
- Discord: webhook first, bot second. Webhooks are outgoing only for now.
- Access: keep the three live layers; a crew preset is an explicit copy.
- Future inbound listener: planned in §8.6 and tracked as BoardHydra card
  `1bc2f7a07565b55d0d1a1789` (`bh-0d1a1789`) in To Do.

**P1 is built.** The custom-connection branch is merged; the weather profile is published to
`MadeBySaints/AutoHydra-Profiles` with the catalog rebuilt. The remaining choices in §14 apply to
P2–P5; P1 used the recorded defaults. The next phase is P2 (Access and Options), then P3 (HUD),
P4 (characters) and P5 (Discord/webhooks). Within P5, the Discord webhook ships before the bot.
