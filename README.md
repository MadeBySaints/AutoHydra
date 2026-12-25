# AutoHydra

Hand it your entire workload — research, writing, your inbox, your releases, your board — and a
crew of agents works through it on your own computer while you watch.

You are building a world, one piece at a time. It starts with its **Architect**: one agent that has
a **soul**, goals taken from what you want your world to become, and its own model on this machine.
The Architect decides what matters, assigns work to the other agents and keeps everything running
inside the limits you set.

You write the instructions, pick a model and a scope, and give the work to an agent. It runs on a
schedule, asks you before anything risky, and leaves a step-by-step log with screenshots and the
finished files. Ten agents, each with its own memory, skills and level, can hold a whole job — a
novel series, a support queue, a release train — and keep going while you do something else. Ask an
agent in chat and it can do the work with its own tools, or text it from your phone through
Telegram; a workspace chat lets a team plan together, and a coordinator can turn that plan into
task cards.

AutoHydra is two things in one window:

- **A desktop** — Debian + XFCE at 1440×900 inside the `autohydra-vm` container, with Chromium, a
  terminal and normal desktop apps. You watch it; an agent (or you) drives it with screenshots,
  mouse, keyboard and shell commands.
- **A place to build a world of agents** — the **World** tab is the home: its Architect, your aim
  and the pieces you add one at a time. Behind it are agents with their own instructions, model and
  scope, durable runs with a step-by-step log, approvals, a scheduler, offices → studios →
  departments → crews and connectors.

It runs entirely on your machine, binds every service to `127.0.0.1`, and needs no account. Models
come from local **Ollama**, your own **Claude** or **OpenRouter** key, any **OpenAI-compatible**
endpoint (FreeLLMAPI, LM Studio, vLLM), the **llama.cpp** server or the **Codex** and **OpenCode**
CLIs.

Seven tabs — **World**, **Office**, **Agents**, **Tasks**, **Activity**, **Models** and
**Settings** — keep each job in one place. A chat dock sits beside every tab, chat messages can
start real runs, running agents can be checked or approved from it, and every finished run carries
its own self-check verdict.

---

## Download

**[Download AutoHydra for Windows](https://github.com/MadeBySaints/AutoHydra/releases/latest)**: get
`AutoHydra-Setup-<version>.exe` from the latest release and run it. No checkout, Node or build tools
needed.

- It installs for your user only (no administrator prompt) under
  `%LOCALAPPDATA%\Programs\autohydra-desktop` and adds Desktop and Start Menu shortcuts. Open
  AutoHydra from either once the installer closes.
- The installer is not code-signed, so Windows SmartScreen may warn you. Choose
  *More info → Run anyway*. To check the file first, compare
  `Get-FileHash .\AutoHydra-Setup-<version>.exe` with `SHA256SUMS.txt` from the same release.
- There is no auto-update. Install a newer release over the old one; your data stays.
- Uninstall from Windows **Settings → Apps**. Your data in `%APPDATA%\AutoHydra` is kept.

## Requirements

| | |
| --- | --- |
| OS | Windows 10/11, 64-bit (the platform itself is Node and can run from source elsewhere) |
| A model | Required to run agents: [Ollama](https://ollama.com) or another local server, or your own Claude / OpenRouter key, or the Codex / OpenCode CLI |
| Docker | Optional. [Docker Desktop](https://www.docker.com/products/docker-desktop/) is needed for the agent desktop (VM) and the workspace-scope shell. The image is built on first use: a few minutes, an internet connection and ~3 GB of disk |
| Git for Windows | Optional. Machine-scope shell commands and host scripts run through `bash` |
| Node 20+ | Only for running from source, Node scripts and the OpenCode route. The app ships its own runtime |

## Install

### Build the app yourself

```bat
git clone https://github.com/MadeBySaints/AutoHydra.git
cd AutoHydra
build-desktop.cmd
```

That produces a portable `autohydra-vm\desktop\dist\AutoHydra.exe` and the same per-user installer
`autohydra-vm\desktop\dist\AutoHydra-Setup-<version>.exe`, and installs it silently (`/S`).

The packaged app keeps its state in `%APPDATA%\AutoHydra\data` and starts the VM control API and the
dashboard on loopback for you.

### Run from source

```bash
bash autohydra-vm/start.sh          # desktop VM + control API + dashboard
bash autohydra-vm/start.sh --no-vm  # dashboard only, no Docker (keeps RAM/VRAM for a local model)
```

Then sign your browser in from a second terminal:

```bash
./hydra open
```

That opens the **platform dashboard** at <http://127.0.0.1:8791>. The local APIs require a token, so
typing the address into a browser that has not been signed in gets a 401. The same browser can then
open the **desktop viewer** at <http://127.0.0.1:8790>. The packaged app needs none of this.

The first run builds the image, which takes a few minutes.

> On Windows, `AutoHydra.cmd` in the project root starts the packaged build if it exists and the
> development build otherwise.

### Run inside a virtual machine

You can run AutoHydra in a Windows virtual machine, but the VM host must pass virtualization
through to it. The reason: the desktop AutoHydra shows is a **Docker container**, not a virtual
machine, so it needs nothing extra. Docker Desktop itself is a small Linux VM, though. Inside a
guest that means a hypervisor inside a hypervisor, which only works when the outer host allows it.
This is called **nested virtualization**.

Turn it on in the VM host, with the VM shut down:

| VM host | Setting |
| --- | --- |
| VMware Workstation / Fusion | Processors → *Virtualize Intel VT-x/EPT or AMD-V/RVI* |
| Hyper-V host | `Set-VMProcessor -VMName <name> -ExposeVirtualizationExtensions $true` |
| VMware ESXi / vSphere | CPU → *Expose hardware assisted virtualization to the guest OS* |
| Parallels Desktop | nested virtualization in the VM settings (WSL 2 works on Intel Macs only) |
| VirtualBox | not on Docker's supported list; expect trouble |

Docker also lists running Docker Desktop in a VM or VDI as supported for Docker Business customers.

Without nesting, **Set up Docker** runs and Docker Desktop never starts, with a WSL 2 or Hyper-V
message that looks like an AutoHydra fault. The Runtime panel (**Models → Runtime**) checks the
machine at start and says so in a line under the Docker row: *This Windows is itself a virtual
machine (…) and no hypervisor runs inside it.* If you see that line, fix the host setting above.
You can also run AutoHydra on the host instead.

Two more things in a VM: the desktop has no graphics card, so it is slower, and the whole guest needs
about 3 GB more RAM for the desktop image.

---

## First run: your world and its Architect

On a brand-new install with no agents, tasks or runs, AutoHydra opens a full-screen intro:
**“You are building a world.”** One piece at a time — and it starts with its **Architect**, the
one being who decides, plans and keeps everything running on this machine. Press **Create the
Architect** and the guide opens the **Architect Creator**:

- **Name the world** — the world's name (default `My world`) and the Architect's name (default
  `Architect`).
- **What you are building** — your aim in plain words, for example *Write and publish my fantasy
  novel series* or *Run my newsletter and grow it to 1,000 readers*. The Architect's first goal
  comes from this.
- **Its soul** — the purpose it exists for (required), the values it protects when deciding, the
  voice it speaks in and the boundaries it never crosses. The soul is kept on the agent and is
  placed in every run it makes.
- **Mind & independence** — the model the Architect runs on (local models on this computer come
  first) and how much it does on its own: **Only when I ask**, **Work with my approval** (the
  default) or **Decide and act on its own**.

**Awaken the Architect** creates the world, the Architect, its soul, its studio if needed and its
first Agent Lives goal in one step, then opens the **World** tab and starts the guided tour. If no
model is set up yet, the creator offers to use a free model on this computer or to paste an API
key, then brings you back when the model is ready. **I'll do this later** skips the intro and saves
nothing; the World tab then offers the same button.

Independence never bypasses your brakes. Whatever you choose, the automation switch, the emergency
stop, the Architect's permissions (including **Assign tasks to agents**, *Ask me* by default),
approval prompts, the danger policy, daily budgets and quiet hours still apply, and *Never* always
wins. **Decide and act on its own** lets the Architect assign tasks without a prompt inside its own
life runs; every such call counts against its daily auto-approved calls cap.

An existing install keeps its data and skips the intro: the World tab offers **Create the
Architect**, or **Adopt** an agent you already have, and Office is one click away.

![The first-run intro: “You are building a world.” with a Create the Architect button](docs/screenshots/first-run.png)

The **guided tour** is the other first-use helper. A spotlight highlights the real controls — your
World and its Architect, the Office floor and its Setup tree, Tasks, Activity with Runs and the
Machine, the bench and agent cards, the Skills stations, agent profiles and Models, Settings
automation, Runtime, Connectors, departments and crews, and the one-shot CLI — instead of
describing them. It points at each one, dims the rest, and moves on when you click the highlighted
control or press *next*. Nothing is blocked: the page stays usable underneath.

Fifteen stops, about two minutes. Finishing or skipping marks it done, so it never opens on its own
again; closing it part way keeps your place. The **guide** button in the header replays it from the
start whenever you want.

---

## The World and the Architect

**World** is the home tab. It holds one world per install: a name, your **aim** and its
**Architect**, plus the pieces you add over time.

- **The Architect card** shows the Architect's character, its soul (purpose, values, voice and
  boundaries), its live status from Agent Lives and its latest journal line. **Talk** opens its
  chat, **Run now** starts one life run, **Edit soul** reopens the creator for its name, soul, the
  world's name and the aim, and **Goals** goes to its Agent Lives record under Office → Watch.
- **Aim card** — edit the world's name and aim in place and press **Save**.
- **Pieces** — everything else is counted and listed from the live records, never copied: **Beings**
  (agents, with **+ add a being** to hire one in the world's studio), **Places** (offices and
  studios, with **+ add a place** to draw the map), **Work** (open tasks, runs in the last 24
  hours and delivered files, with **+ add work** to open a new task) and the **Chronicle** (the
  Architect's journal and memories).

**The soul** lives on the agent as `agent.soul` — purpose (1–400 characters), up to eight values
(60 characters each), voice (200) and boundaries (400). It is validated like every other owner
write, travels in the agent backup and is placed in the system prompt of every run the agent
makes — work, life or chat — right before its instructions. An agent without a soul gets exactly
the prompt it had before.

**The Architect** is a normal agent: its own model route (Local LLM, llama.cpp, Claude,
OpenRouter or an OpenAI-compatible endpoint — not Codex or OpenCode), scope, skills, permissions,
memory, session and character. It is also the world's ultimate coordinator inside your aim:

- It sees a **world block** in every run: the world's name and aim, the agents in the world with
  their models and live status, the visible task cards and the recent runs. It never sees another
  agent's instructions, memory, session, permissions or life record.
- It gets one extra tool, **`create_task`**, offered only to the Architect and refused for every
  other agent: pick another agent by name or id, give the task a name and the whole goal, and
  optionally `everyMinutes` (15–1440, a repeating card) or `start: true` (a manual card that starts
  one run now). At most five tasks are created per run. The card is a normal visible task in
  Tasks.
- `start: true` goes through the normal run pipeline with the trigger `architect` and starts only
  while the automation switch is on and the emergency stop is off; otherwise the card is created
  and the tool says why it did not start. Run limits, the agent's daily token cap and every
  permission still apply.
- The new permission action **Assign tasks to agents** (`assign_tasks`) is *Ask me* by default and
  follows the after-web strictness rule. *Never* blocks it. In an **autonomous** life run,
  `create_task` in the Architect's **Allowed tools** list skips the ordinary Ask-me and after-web
  prompts and counts against the daily auto-approved calls cap.
- Its **goals** are Agent Lives goals. The creator makes the first one from your aim (about every
  four hours) and you can edit the aim and the goals later; the Architect does not rewrite its own
  goals in this version.

Deleting the Architect clears the link from the world (the world, its aim and its other pieces
stay). The Architect's life record stays in `…/data/lives/<agentId>.json` like any other agent's
and is never in `/api/state`, an agent backup or the platform export. The design and decisions are
in [`docs/world-plan.md`](docs/world-plan.md).

![The World tab: the Architect card with its soul and goals, the aim card and the pieces of the world](docs/screenshots/world.png)

---

## Using AutoHydra

### The seven tabs

Every job has a tab of its own, and a tab with more than one job shows its views in a small row
under the header.

- **World** is the landing tab, and the home of the world you are building (see
  [The World and the Architect](#the-world-and-the-architect)). With no Architect it offers
  **Create the Architect** and, when you already have agents, an **Adopt** picker. With one, it
  shows the **Architect** card (character, soul, live status, **Talk**, **Run now**, **Edit soul**,
  **Goals**), the **Aim** card (the world's name and aim) and the **Pieces** — beings, places, work
  and the chronicle — each with a **+** button that opens the normal agent, map-builder, task or
  Agent Lives screen.

- **Office** has four views: **HUD**, **Watch**, **Build** and **Setup**.
  - **HUD** is the office floor: each studio is a room, each department a zone, each crew a desk
    row, and each token is a real agent with its live status (green running, amber waiting for you,
    dashed bench). Select a room, a crew or an agent for its panel, press **list view** for a
    table, or zoom and fit the floor.
  - **Watch** places up to 64 agents of the office on its map as 3D figures. Pick an agent and
    press **summon**, then place it on a cell; each figure wears the agent's chosen 3D character
    and shows its real run status (idle, running, waiting for you). An agent placed at a matching
    Mini Shop workstation plays its work pose while a task is really running. Idle placed agents
    walk the map's walkable floor and meet. **Allow life conversations** adds short scripted
    chats, or local-model chats under caps when you pick a local model and set the interval,
    turns and daily tokens; **talk now** starts one, **Pause life** and **Still room** stop the
    motion, and the **Transcript** panel lists each chat with an agent filter and clear controls.
    **Allow Agent Life brainstorming** lets placed agents trade project ideas into a local
    backlog; accepting an idea does not start a run. Walking and chats are cosmetic and never
    touch a task, run, agent or work record. The **Agent Lives** card below them is separate: it
    is where you give a real agent its own goals and read its journal (see
    [Agent Lives](#agent-lives)). Drag to pan, use the wheel or **−**/**+** to zoom, and **fit**
    to recenter.
  - **Build** is the isometric map builder: one map per office, a backdrop, and a grid from 16 to
    64 cells (or a custom 8–96) filled with 3D models from the bundled Kenney GLB packs (Mini
    Shop, Mini Characters and the other isometric packs, plus legacy top-down sprite pieces). A
    vendored Three.js renderer draws the 30°/30° isometric scene (`/office/vendor/map3d.js`),
    while the 2D canvas takes clicks and selection. Pieces live on five permanent layers
    (**ground**, **walls**, **props**, **character**, **overhead**) plus any extra named layers;
    floors stay on ground, and **place on top** stacks a piece over the cell instead of replacing
    it. **Freehand**, **line**, **box** and **eraser** paint pieces; **select** moves, copies and
    pastes tiles and saves room templates in the browser; **autotiles** authors 3×3 patterns with
    alternating sprites (alts) and shape-aware variants. Undo and redo cover each edit, and only
    the office you are editing is loaded. Maps are files under `platform/data/maps/`, never
    fields in the store.
  - **Setup** is the **office → studio → department → crew** tree with an editor for the selected
    record. An office holds studios, a studio holds departments, a department holds crews, and a
    crew holds agents. The **office** and **studio** switches in the header are filters: they
    narrow Tasks, Activity and Agents without moving a record, so every studio keeps its schedule.
    **Set as active** sets the office filter; the studio switch narrows it further.
  - The **phone** button beside the **Office** heading links your phone to your Office on Telegram
    (see [Telegram and your phone](#telegram-and-your-phone)).

  ![The Office Build view: an isometric bakery built from Mini Shop pieces, with the piece palette and layers](docs/screenshots/office.png)

  ![Watch: named 3D agents around the bakery map, with pan and zoom controls and the agent roster](docs/screenshots/watch.png)

- **Agents** has two views: **Agents** and **Browse**.
  - **Agents** shows the **bench** first, one card per idle agent with a crew picker and **assign to
    studio**, then one card per agent, grouped under a category you give it (your own word:
    *Canon*, *Draft*, *Research* …). A card holds the agent's character, model, scope, level and
    reply style, with **stats**, **chat**, **skills**, **edit** and **delete**. Agents with no
    category sit last, under **uncategorised**. A filter box above the cards narrows them by name,
    category, model, route, scope or studio.
  - **Browse** holds four sub-tabs: **Office prefabs**, **Agent profiles**, **Skills** and
    **Scripts**, described below.

  ![The Agents tab: front-of-house and back-office agents grouped by category, with their characters, models, levels and daily token budgets](docs/screenshots/agents.png)

- **Tasks**: the *New task* form on the left, one card per task on the right. A card holds the name,
  the goal, the agent and model, the cadence, when it ran last, and **Run**, **Edit** and
  **Delete**. Cards group by department and flow into a grid, so a long list stays short on the
  page, and a filter box narrows them by name, goal, agent, department or studio. **more options**
  in the form holds the name, department, repeat schedule and chain link. Tool-step budgets belong
  to agents, not tasks (see [Create an agent](#create-an-agent)).

  ![The Tasks tab: the New task form on the left and task cards grouped by department on the right](docs/screenshots/tasks.png)

- **Activity** has three views: **Runs**, **Summary** and **Machine**.
  - **Runs** shows the current run on top and finished runs as a compact scrolling list — click one
    to read it. A run's detail shows its goal, self-check verdict, rating buttons, **Get an
    independent review**, token counts, output view (list or terminal), every step with its
    screenshots and approvals, and any files in its OUTBOX.
  - **Summary** charts token use (input and output) over the last 14 days for the retained runs and
    ranks models by estimated output tokens per second.
  - **Machine** is the live Linux desktop at full size, with *open full screen* for the desktop's
    own window. Every GUI step saves its own screenshot into the run.

  ![Activity → Runs: an opened run with its done verdict, self-check line, goal, token counts and steps](docs/screenshots/activity.png)

- **Models** has two views: **Models** and **Runtime**.
  - **Models** holds the endpoint cards, the FreeLLMAPI card, the model browser, Ollama runtime and
    default model (all described under [Choose a model](#choose-a-model)).
  - **Runtime** is one card per tool: Docker first, the local tools under **Local LLM**, and
    **Frontier models** apart from them. **Set up** installs, **Update** shows only when a newer
    build is known, and every job draws one progress bar with a clock.

- **Settings** has two views: **General** and **Connectors**.
  - **General** holds **Automation** (the scheduled-task switch, **Emergency stop**, a separate
    **Reset stop**, and **Models at once**), the **Profiler**, the **Desktop app** card (tray close
    behaviour and Windows notifications, in the packaged app), **Telegram**, **Platform export**
    (one file with everything on this machine and no keys), **Other projects** (every Hydra
    Software project, with a separate **In development** group for FlowHydra, MCPHydra and
    ResumeHydra), and a note on how defaults apply.
  - **Connectors** holds every outside service connection and the outgoing **Webhooks**
    (see [Connectors](#connectors)).

  ![Settings → General: the Other projects card with the Hydra Software projects and an In development group](docs/screenshots/projects.png)

### Create an agent

An agent is a **name**, **instructions**, a **model** and a **scope**. It also has:

- a **3D character** — how it looks on Watch; this only changes its appearance;
- a **category** — a short word of your own that groups the agent cards (blank puts it under
  **uncategorised**);
- a **reply style** — *normal* (full sentences), *brief* (answer first, fewer words) or *terse*
  (the shortest accurate wording). A shorter style adds a short rules block to the run's system
  prompt, so it saves output tokens without editing the agent's instructions. Every style keeps
  code, commands, paths, numbers, errors and negations exact, and chat replies follow it too;
- **permissions** — for each of the 18 kinds of action, *Allow automatically*, *Ask me* or *Never*,
  with the **Careful**, **Normal** and **Hands-off** presets and **Be stricter after it reads a web
  page** (on by default). Permissions only narrow the skills and scope; they never turn a skill on.
  The danger policy always adds a prompt for payments, database changes, secrets and system changes.
  **Assign tasks to agents** is *Ask me* by default and guards the Architect's `create_task` tool;
  only the World's Architect is offered that tool (see
  [The World and the Architect](#the-world-and-the-architect));
- **effort**, **context tokens** (4096–131072), **max tool steps** (1–1000, default 500), a **daily
  token budget** (0 means no cap) and **memory** (durable facts carried into every run and appended
  by the `remember` tool).

The **Agent profiles** sub-tab under **Agents → Browse** ships twenty-two built-in profiles — inbox
organizer, executive assistant, video game developer, QA tester, DevOps engineer, data analyst,
technical writer, code reviewer, release manager, security auditor, **Independent Reviewer** and
more. Click one to see its details and *use* it to fill the New agent form; nothing is saved until
you press **Save**.

Scopes:

| Scope | What the agent can touch |
| --- | --- |
| **Workspace** | File tools and shell inside one folder you choose, plus read-only context folders |
| **Machine** | Your host. Shell commands and writes outside the workspace follow the agent's permissions (*Ask me* by default); after reading outside content, more actions ask |
| **Legacy VM** | Tasks without an agent: the desktop VM only |

### Export and import agents

The **Agent backup** card under **Agents → Browse → Agent profiles** writes one JSON file for every
agent: its name, instructions, route, model, scope, workspace, effort, context tokens, max tool
steps and memory, plus its endpoint, skill list, reply style, category, character, soul, permissions
and web-page strictness when they are set. The file holds no keys. **Read backup** refuses a file that leaves a field out and names the
agent and the field; **Import all** then saves each agent through the same route the New agent form
uses, so a backup from one install rebuilds the same agents on another. A StarNet export still goes
through the separate **Import from StarNet** card, which can only recover what StarNet wrote.

### Skills: choose what each agent can do

The **Skills** sub-tab under **Agents → Browse** gives every agent its own set of stations. Each
skill hands the agent one kind of power for its runs, and you switch each one on or off per agent:

| Skill | What the agent gets |
| --- | --- |
| **Terminal** | Shell commands — the workspace sandbox, the host with approval, or the VM desktop |
| **Files** | List, read, write and replace files in `/workspace` and its read-only context folders |
| **Desktop VM** | The Linux desktop, always on and never switched off: its shell, browser and mouse/keyboard |
| **Web** | Fetch a URL and read its text back |
| **Git** | Status, diff, log and commits in the workspace repository |
| **Notify** | Send you a short Telegram note when a run has news |
| **Schedule** | Leave itself a task card, optionally repeating on a cadence |
| **Vision** | Have a model that can see describe a picture, a file image or the screen |
| **Database** | One read-only statement at a time against the Postgres URL saved in Skills |
| **Ask the user** | Pause a run to ask one question with a few concrete options |
| **Memory** | Keep durable notes it reads at the start of every run |
| **Runs** | Read its own earlier runs — goal, status, steps, error — and audit itself. Read-only |
| **Task cards** | Read the task cards in its workspace, with cadence and last run. Read-only |
| **Studio log** | Read the studio's permanent run log, with search by task, agent, status, error or output. Read-only |
| **Plan** | Write the run's plan first, so you see the steps before the work |
| **Notes** | Keep a workspace notepad: one dated line at a time in `notes.md` |
| **Budget** | Read its own tokens today, the daily cap and the steps it has left |
| **Diff** | Compare two workspace files line by line, to check an edit against a copy saved before it |
| **Scripts** | List and run the scoped scripts you enabled for its environment, and draft a new script that stays switched off until you review and enable it |
| **Outbox** | Hand finished files to the run's OUTBOX |
| **Connections** | The tools from the services you connected (BoardHydra card writes and a custom API's write tool ask for approval first) |

The tab is one card per station. A card dims when the station is off, and the letters on its foot
(**M**, **W**, **V**) say whether the machine, workspace or VM environment allows it.

A skill that is off is not offered to the model, and a call to one of its tools is refused mid-run,
so switching a station off really removes the power. A new agent starts with every built-in skill
on; an agent made before a station existed keeps its saved list, so switch the new stations on for
it. An agent with none can still think and answer. The **skills** button on an agent card jumps
straight to it.

The tab also has a library, and a place to build your own. **Built-in** lists the stations above.
**Skill library** downloads bundles from the same addons catalog as profiles, scripts and prefabs —
a bundle such as *Read-only analyst* names only the reading tools, so an agent can look at the work
and change nothing. **Your own** skills are built the same way: press **New skill**, tick the tools
you want, and each one shows the station that offers it. A skill only ever names tools the app
already has; it ships no code. A downloaded skill is read-only once installed (reinstall to update
it), and deleting one an agent still uses asks first.

Two stations carry a setting of their own. **Vision** needs no setup: a model that can see gets
screenshots directly during its run (Claude always; other models by name — *gpt-4o*, *gpt-4.1*,
*gpt-5*, *gemini*, *llava*, *qwen-vl*, *minicpm-v*, *moondream*, *pixtral*, *internvl* — and a
compatible gateway is judged by its model name, never assumed). A text-only agent can use `look`
to send one image to a vision model and get words back; the agent's own model is tried first, then
the first vision model in Ollama, and if there is none the tool says so instead of guessing.
**Database** takes one Postgres URL in the card underneath the stations — kept in `secrets.json`,
never shown back, and only ever used for read-only statements.

### The Profiler card

The **Profiler** card in **Settings → General** shows how the platform itself is doing while it
runs. Each metric is its own card with a sparkline, the latest value and the min, average and
maximum over the last five minutes: CPU, memory, event-loop lag, active runs, queued runs and tool
steps a minute. Profiling is **off** until you turn it on, because sampling costs a little CPU and
memory and can cause lag during an active run. The button warns you once about that and offers
**Start profiler** or **Don't enable profiler right now**; tick *don't warn me again* and it starts
straight away next time. Turn it off and sampling stops at once; the points already taken stay on
the graphs.

### Download agent profiles

A filter above the grid narrows it two ways: the search box matches a name, category, summary or tag,
and the list beside it shows **all profiles**, **installed only** or **built-in only**, with a count
of what is on screen. A downloaded profile is the only kind marked `installed`.

The **Agent profiles** sub-tab under **Agents → Browse** opens with the built-in starters, and under
them a **Profile library**: a growing set of downloadable agents in categories — engineering,
product, writing, data, marketing, operations, finance, research, creative and personal. Pick a
category, press **download** on a card and that profile joins your own catalog; press **use →** on
it to open the New agent form prefilled. Nothing is created until you press **Save**. Downloads
stay on your machine, and the catalog is cached, so the library still opens from the last fetch
when GitHub is unreachable.

The catalog lives in the `profiles/` subfolder of
[MadeBySaints/autohydra-addons](https://github.com/MadeBySaints/autohydra-addons), alongside the
Scripts and Office prefab catalogs below: one JSON file per category, validated by its own script,
so adding an agent is a pull request rather than an AutoHydra release. (It moved here from its own
former repository, `AutoHydra-Profiles`, kept only for history.)

### Office prefabs

A prefab builds out a ready-made slice of an office in one step — its studios, departments and crews
— into a new office or an existing one. Applying one only adds what it defines; it never deletes or
rearranges anything already there. Three ship built-in: **Solo Indie Game Studio** (a lean two-agent
crew for a single indie game project), **Content Production Pipeline** (a research-to-publish
pipeline for written and video content) and **Security Research & Ops** (a small security-research
setup for hunting leaked credentials and risky configs, with automation to go with it). Each agent
slot in a prefab names a real profile from the Profiles catalog; applying it either hires that
profile fresh or, with **fill crews from the bench first** checked, reassigns an existing idle agent
instead of minting a new one.

### Scripts: small, documented, scope-gated automations

A script is a program — a few lines of Node, bash or a Windows batch file — that an agent can call as
a tool, or you can run yourself with **Run now**, never anything that runs on its own. Each one
declares which of three environments it is allowed to touch: **machine** (your host, full access),
**workspace** (sandboxed to one folder) or **vm** (the desktop VM only); a script with only workspace
checked can never be invoked at machine scope, whatever asks. **Queue Pop** ships built-in,
workspace-scoped: it pops a small, fixed batch of lines off a plain-text list into a separate queue
file each call, so an agent working through a large list never has to read the whole thing into its
own context just to find the next item — call it again for the next batch, until it reports the list
is drained.

Turning a script on is the one thing this tab gates: the first time you ever flip a script's switch,
or download one from the Library, a one-time warning explains that enabling a script gives it real
access whenever it's called, with no further prompt each time — AutoHydra reviews what ships
built-in, but can't vouch for anything downloaded or written by hand. After that, clicking **Run now**
or switching a script on *is* the approval, by design; a script that declares machine scope carries a
clearly marked "⚠ full host access" badge on its card and its Run button instead of a confirmation
step, so the risk stays visible without a popup in the way every time. Adding your own script is a
plain file picker (`.js`, `.mjs`, `.sh`, `.cmd`, `.bat`) — no in-app code editor; to change one, pick
the file again.

The Scripts, Office prefab, agent-profile and skill libraries are all downloadable catalogs from
[MadeBySaints/autohydra-addons](https://github.com/MadeBySaints/autohydra-addons) — one subfolder
each (`scripts/`, `prefabs/`, `profiles/`, `skills/`) — fetched and cached the same way; a 404 there
just means the repository or a given subfolder isn't live yet, and the tab says so and keeps working
from the built-ins.

### Choose a model

![Models: the endpoint cards for Local LLM, llama.cpp, Claude, OpenRouter, OpenAI-compatible and Codex, with model counts, keys and context settings](docs/screenshots/models.png)

Open **Models → Models**. Every route is a card that answers the same four questions: how many
models it lists, which model is the default, whether a key is saved or you are signed in (green or
red), and how much context it should use. The context selector saves one number per route, and a new
agent on that route starts from it; an agent you already made keeps its own number.

- **Local LLM (Ollama)** — free and private. No key at all.
- **llama.cpp** — local OpenAI-compatible server; AutoHydra detects LlamaApp on port 9931 or the
  standard llama.cpp server on port 8080 and discovers available model IDs. No key needed.
- **Claude** / **OpenRouter** — paste your own key.
- **OpenAI-compatible** — a base URL (and optional key) for FreeLLMAPI, LM Studio, vLLM or anything
  that speaks `/v1`. With no URL saved it finds the FreeLLMAPI desktop app on port 31415 by itself,
  and uses the unified API key that app already generated.
- **Codex** — uses your installed Codex CLI after `codex login`.
- **OpenCode** — uses your installed OpenCode CLI (the desktop app bundles it) after its own
  sign-in. Its model list is what `opencode models` reports; a blank model keeps the CLI's default.

The **FreeLLMAPI** card reports where the router answered, which key is in use and every model it
lists; its URL and key live on the OpenAI-compatible card.

Under the cards is the **model browser**. Its top strip reads this computer's CPU, memory, GPU and
models disk, then shows:

- **Memory in use** — loaded models and which agents use them, running agents, and the biggest apps
  with their sizes;
- **Models on this computer** — every folder where models were found, which one Ollama is using, and
  how many models each holds;
- **Installed** models as cards. Each one shows its size, its context, whether it fits your GPU or
  spills into RAM, and what it does well: code, images, step-by-step reasoning, tool calling, small
  and fast. A model that cannot call tools says *chat only* beside those strengths, so you see what
  it is for instead of what it is not;
- **Browse** with two sources. **Ollama library** lists known models with their size and a download
  button, filtered by what you type. **HuggingFace GGUF** searches that site for GGUF repositories,
  and each result lists its quantisations with the real file size and a fit badge: *fits GPU*,
  *GPU + RAM*, *RAM only* or *too large*. The badge is measured against your own card and memory at
  the context you chose, so you know before the download whether it will run. Split files count as
  one download, a vision projector is not counted as weights, and a repository with several
  variants of one quant says so. **download** pulls `hf.co/<repo>:<quant>` straight from
  HuggingFace into the same models folder;
- **Click a HuggingFace card** and it opens the whole repository: every GGUF file, smallest first,
  each with its size, its parts and its own fit badge. That is where the quantisations the card had
  no room for, and the other variants of one quant (*MTP*, *LOW-MTP*, the plain file), are listed
  with the file name that tells them apart. Download any of them from there;
- a **recommendation** at the top reads your CPU, RAM, GPU and free disk, explains why a model fits,
  and downloads it in one press.

The **Ollama runtime** card below holds the **Models folder** and **server context**. **Restart
Ollama** asks first, then restarts it with those settings; loaded models unload and reload on the
next run, and a restart may close Ollama's tray app. The **Default model** card picks the route,
model and effort new agents and custom tasks inherit.

**Codex** and **OpenCode** are delegates: the CLI is the agent, signed in with its own account, and
the model and context come from its own config — so their cards say *own config* instead of a list.
AutoHydra attaches its VM tools to the run. A delegate's own shell, edit and fetch tools follow the
agent's skills, but they run without an approval prompt, so AutoHydra cannot ask you per action.
File work goes through its confined tools instead, which reach only the run's folder and the
agent's workspace.

Keys are stored locally (see [Security](#security-and-privacy)) and are never sent anywhere except
the provider you configured.

### Run a task, watch it work

1. On **Tasks**, pick the agent, describe the goal, and press **Run** (or **Save** for later).
2. The run appears under **Activity → Runs** with a live step log. GUI steps include screenshots.
3. If the agent needs permission, the run waits on an *Approve / Deny* prompt in the run detail or
   in the chat dock. After a run has read outside content, extra actions ask too (see
   [Security and privacy](#security-and-privacy)).
4. Results and files it chooses to keep land in the run's **OUTBOX** and can be downloaded.
5. Every finished run shows its **self-check verdict** and can be rated or sent for an independent
   review.

Tasks can be scheduled (*Repeat every N minutes*) and queued behind a settable run limit
(**Settings → General → Automation → Models at once**, default 1). Every live run has its own
**stop** on the Runs view, so you can end one run without the emergency stop. Press **Edit** on a
task to change its goal, agent, cadence or chain link; **cancel edit** leaves it as it was. A task
can chain to itself, and a loop repeats until you stop automation.

### Self-check verdicts and independent review

When a run finishes, AutoHydra asks the agent to judge its own work as **done**, **partly** or
**couldn't**, with one short reason. That verdict appears as a pill beside the run and as a
*Self-check* line in the detail. If the verdict line is missing on a normal model route, AutoHydra
makes one short follow-up call to judge the shown result; a model that still will not judge leaves
the verdict unknown rather than guessing.

To check work with fresh eyes, press **Get an independent review** on a finished run. AutoHydra
offers any agent whose name contains *review* — or the built-in **Independent Reviewer** profile,
which you can add with one press — and fills a new task with the original goal, verdict, output,
tool steps, screenshots and delivered files. Nothing runs until you press **Run** on that task.

### Lifetime stats and retraining

Every agent keeps lifetime counters: runs by status, steps, tool calls, files delivered, tokens
spent, and how often it used each tool and each skill. Press **stats** on the Agents tab to see
them as bars beside its level. A completed run earns 10 XP, and the first use of a skill earns 5
more; a failed, cancelled or capped run earns nothing. Each finished run can be rated with a star,
a thumbs up, a thumbs down or a sick face. A star adds 25 XP and a thumbs up adds 10; a sick face
asks one follow-up question whose answer becomes a lesson and a plan. When you rate an agent weak
three times (a thumbs down or sick face), or most of its finished runs failed, its card asks for a
retraining and opens the editor for you.

### Agent Lives

**Office → Watch → Agent Lives** gives one agent a small life of its own: a bio, up to ten goals
with a cadence (60–1440 minutes), up to 40 memories and a read-only journal. It is off by default
and opt-in per agent. Pick the agent, tick **on for this agent**, add goals and press **save**.
The Architect's goals are Agent Lives goals too: the World creator seeds its first one from your
aim (see [The World and the Architect](#the-world-and-the-architect)).

Three modes set how much the agent does on its own:

- **draft** — nothing runs by itself; **run now** starts one life run for an enabled goal when you
  press it.
- **assist** — a due goal starts a life run by itself; approval prompts work as usual.
- **autonomous** — a due goal starts a life run by itself, and tools you list under **Allowed tools
  in autonomous mode** skip ordinary *Ask me* and after-web prompts for life runs. *Never*
  permissions and the safety-policy prompts (payments, databases, secrets, system changes) still
  refuse or ask, and each allowed call counts against the daily auto-approved calls cap.

A life run is a normal run in the same queue, activity log, skills, permissions, model and scope as
any other run: its trigger is `life`, its task is a hidden one-shot card, and it uses the agent's
own tools. During the run the agent sees its bio, goals, memories and the last journal lines, and
it can call `journal_note` to add one short line to its journal and optionally remember one durable
fact; that tool exists only in life runs. A due goal starts automatically only while the
automation switch is on, the emergency stop is off, the agent is idle, outside quiet hours and
within the daily runs and token budgets. One agent runs one life run at a time. A failed or capped
life run waits 15 minutes, then 1 hour, then 4 hours; three in a row pause that agent's life until
you turn it back on. A life run is the agent's own time: it writes the life record and the
activity log, but it adds no work XP, no work session entry and no lifetime work stats, and it
does not count toward the agent's work daily token cap.

**run now** is owner-present like a manual run: the automation switch and the emergency stop do
not block it, but every approval still applies. **clear life** removes the agent's goals, memories
and journal; the agent, its tasks and its runs stay, and a life run that ends later does not
recreate the cleared record. Agent Lives needs a tool-loop route (Local
LLM, llama.cpp, Claude, OpenRouter or OpenAI-compatible); **Codex** and **OpenCode** agents run
their own CLI and are refused. A life run uses the agent's existing model and key. Agent Lives v1
has no email or mailbox connector, no public diary or persona and no hosted model of its own.

### Chat dock and workspaces

![The chat dock open beside the Agents tab: Cardamom bun launch, where Biscuit read the checklist and replied, plus Winter menu and December numbers tabs](docs/screenshots/chat.png)

The right edge of every tab has a **chat** rail. Open it for a dock that sits beside your work:

- **Multiple conversations**: press **+ new chat** to start a named conversation with any agent, or
  press **chat** on an agent card to open its own chat window. Each appears as a tab with an unread
  dot; named chats can be renamed and deleted. The dock can be resized and hidden.
- **Acting chats**: a message in an agent's own chat or a named dock conversation starts a real
  one-shot run for that agent, with its own skills, permissions and approvals, questions, danger
  checks, token budget and tool steps. The reply comes back into the conversation with a **view
  run** button; each turn appears in **Activity → Runs** and counts for the agent's stats and XP.
  Only one run can be active in a conversation at a time.
- **Missing tools**: if the job needs a skill, permission or tool the agent does not have, it says
  what is missing and where to switch it on (Skills, or the agent's Permissions) instead of
  pretending to act. Skills that are off are not offered to the model, and a refused tool call
  comes back to it as an error naming what was refused.
- **Clickable answers**: a reply may end with a `choices` block of 2 to 6 short options. The
  chat dock shows them as buttons, and clicking one sends that option as your next message.
- **Waiting runs**: approvals and agent questions from running tasks or chats appear at the top of
  the dock, and inside an agent's chat window for that chat's run, so you can approve, deny or
  answer without leaving the tab you are on. The rail badge counts those plus unread replies.

**Codex** and **OpenCode** agents run through their own CLI and have no chat.

A workspace also has its own **chat** room. Tick the agents you want in it (only agents assigned to
that workspace can be invited) and each answers in turn with its own model, seeing what the earlier
ones said. The room is conversation only: no agent in it gets tools except the optional
**coordinator**, whose `create_task` tool creates task cards (manual, or repeating when you asked
for a repeat) and never starts a run itself. A task card still waits for you to press **Run** unless
you asked the coordinator to schedule it.

### Workspaces

A workspace is a real folder on your machine. Agents assigned to it see it as `/workspace` (writable)
plus any read-only context folders you add with **+ add folder…** (inside the workspace is not
allowed). Files outside it are out of reach. In the header, the **office** and **studio** switches
are filters over workspaces: choosing one narrows Tasks, Activity and Agents without moving a record,
and every studio keeps scheduling.

### System tray and notifications

In the packaged Windows app, closing the window keeps AutoHydra running in the system tray, so
scheduled tasks keep working. Click the tray icon to bring the window back, or use its menu to
**Open AutoHydra** or **Quit AutoHydra**. Under **Settings → General → Desktop app** you can set
*When I close the window* to **Keep running in the tray (default)** or **Shut down**, and turn
**Windows notifications** on or off.

Windows notifications tell you when an agent needs approval, has a question, or (while the window is
hidden or for a scheduled run) a run failed. Clicking a notification opens the run. Scheduled tasks
only run while AutoHydra is running. From a terminal, `AutoHydra.exe --quit` quits a running copy
even if it is hidden in the tray.

Quitting AutoHydra stops the desktop VM container (`autohydra-vm`) on every path: tray **Quit
AutoHydra**, `AutoHydra.exe --quit`, or closing the window when it is set to **Shut down**. If the
app is ended without a clean quit — End task, `taskkill`, or a crash — a small hidden watchdog
stops the container as soon as the app process is gone. The next launch starts the container again.

### Connectors

**Settings → Connectors** adds access to GitHub, Linear, Jira/Confluence, Notion, BoardHydra, Gmail,
Google Calendar, Google Drive, OneDrive, RSS/Atom, Postgres, MCP servers and any **Custom API**.
A custom connection takes a name, an API link and a token or key, and gives agents a read tool
(GET) and a write tool (POST, PUT, PATCH or DELETE). Every write asks for your approval. The key
is encrypted, never returned by the API, and sent only to that API's own host; a path or a redirect
to another host is refused. Built-in tools are read-only except BoardHydra's card tools and a
custom API's write tool, which ask for your approval call by call. A call the danger policy flags
(payments, databases, secrets or system changes) adds an approval prompt with the risk named. The
upload tool refuses credential files and files whose contents look like a key or token, so a secret
cannot be posted to a board by accident.

The same tab holds **Webhooks**: outgoing HTTP POSTs to URLs you own when a run starts, completes,
fails or is capped, when an approval or a question is waiting, when an agent is hired or a task is
created. The URL and signing secret stay in the encrypted vault; requests are signed with
HMAC-SHA256, retried at most 3 times, and the last 50 deliveries are listed. HTTPS is the default,
and plain HTTP is allowed only for loopback when you tick *allow local*. Webhooks are outbound
only: there is no inbound listener or port.

### Telegram and your phone

AutoHydra can link your phone to your Office so you can text an agent from anywhere. It uses a
Telegram bot you own and only polls the Telegram Bot API outbound from this computer: there is no
webhook, no inbound port and no relay.

![The Office phone window: a one-time QR code and link, the selected agent for phone tasks, and a paired phone](docs/screenshots/phone.png)

1. Create a bot with **@BotFather** in Telegram.
2. In AutoHydra press **phone** beside the **Office** heading (the **Telegram** card under
   **Settings → General** holds the same bot token and paired chat ids) and paste the bot token. It
   is saved locally and never shown again.
3. Press **Pair phone** and scan the QR code, open the `t.me` link, or send `/pair <code>` to the
   bot. The code is one-time and lasts 10 minutes. Each paired phone appears in the window and can
   be unpaired there.
4. Choose the **Agent for phone tasks** and press **Save**. Any plain message from a paired chat
   then starts a one-shot task for that agent. The task is removed when the run ends and the
   result, approval prompts and questions come back to the paired chat.

From the phone: `/agents` lists agents, `/agent <number|name>` chooses the phone agent, `/tasks`
lists tasks, `/run <number>` starts a task, `/status` shows the active run and phone agent,
`/runs` shows the last five runs, `/approve [all]` and `/deny` settle an approval, `/answer <text>`
answers a question (plain text answers one that is waiting first), and `/cancel` stops the active
run. Pairing always needs a one-time code from the Office phone window or `/pair <code>`.

### One-shot runs from a terminal

```bash
./hydra -p "Summarise yesterday's errors in the app log" --agent "DevOps" --minutes 240
./hydra -p "check the build" --route local --model qwen3:4b --tokens 200000 --yes --json
```

`hydra` is a thin client of the running dashboard (prefers port 8791; reads `service-ports.json`
from the data folder when the desktop app picked other ports). It finds its token by itself.
`--minutes` and `--tokens` form a **Night Shift leash**: a hard stop condition checked between
steps.

---

## Where your data lives

| Path | What |
| --- | --- |
| `%APPDATA%\AutoHydra\data` | Packaged app store: `platform.json`, `secrets.json`, encrypted connections |
| `Documents\AutoHydra\workspaces` | Packaged app's default workspaces |
| `autohydra-vm/platform/data` | The same files when running from source (gitignored) |
| `…/data/preferences.md` | Generated from your ratings: each agent's level, counts and lessons (also given to the model with its work) |
| `…/data/maps/<officeId>.json` | One office's map (never inside the store; not in agent backups) |
| `…/data/life/<officeId>.json` | Watch state: summoned agents, placements, conversations and ideas (cosmetic, not in agent backups) |
| `…/data/lives/<agentId>.json` | Agent Lives record per agent: goals, memories, journal, allowed tools, budgets and usage (never in the store, `/api/state`, agent backups or the platform export) |
| `platform.json` → `world`, `agent.soul` | The one world record (name, aim, architectId, workspaceId) and each agent's soul live in the store; the soul is in the agent backup, the world record is not |
| `autohydra-vm/platform/data/runs/<id>` | Screenshots and OUTBOX files per run, swept automatically |
| Docker `autohydra-vm-home` volume | The desktop's home directory; survives restarts |

## Security and privacy

- **Loopback only, token required.** Every service binds `127.0.0.1`, and the local APIs require a
  random token that changes at each launch. The app handles it for you; `hydra` and MCP clients read
  their own, narrower tokens from the data folder. The VM viewer is protected by a per-launch VNC
  password. Do not expose these ports to a network or a tunnel anyway.
- **What the token does not stop.** A program running as your Windows user can read the data folder
  or AutoHydra's memory, and a machine-scope agent is such a program once you let it run commands.
  Do not give a workspace agent a folder that contains AutoHydra's data folder.
- **Outside text is data, not instructions.** `fetch_url` can reach public internet addresses only —
  never this computer, your local network or a redirect there. Text read from a web page, a
  connector, a site opened in the VM or a networked shell command is fenced as untrusted content.
  Once a run has read any of it, the run asks you before it reads or writes host files outside its
  workspace, opens a new address that could carry data out, schedules or assigns a task, or saves
  to its memory. The one exception is an **autonomous** Agent Lives run for a tool you explicitly
  allow
  in its list; *Never* permissions, the safety-policy prompts and the daily cap still apply.
- **Docker is convenience isolation, not a security boundary.** The container shares your kernel,
  and Chromium runs with `--no-sandbox` because the container cannot support the setuid sandbox.
- **Machine scope is real host access.** Approvals are a guard, not a sandbox — read a command before
  approving it. The danger policy adds a prompt with the risk named for payments, database changes,
  secrets and system changes.
- **Keys stay local.** Provider keys live in `platform/data/secrets.json` (gitignored) or in
  environment variables (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `COMPATIBLE_API_KEY`); connector
  credentials are AES-256-GCM encrypted in `connections.enc`. Nothing in this repository contains a
  key, and the platform store is never committed.
- **Unsigned builds.** The installer and executable are unsigned on purpose.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Docker won't start from the Runtime card | Let it open Docker Desktop once by hand so it can finish WSL 2 setup, then press *Launch Docker* |
| Desktop is black or missing | Press **Restart VM** in **Models → Runtime**. A restart clears the stale X lock inside the container |
| Ollama shows *not running* | Press *Launch Ollama*, or *Set up Ollama* if it is not installed, in **Models → Runtime** |
| An update says *quit the app first* | Claude cannot be upgraded while it runs — quit it and press Update again |
| Platform unreachable | Is port 8791 in use? The desktop app picks the next free port and writes it to `service-ports.json` in the data folder. From source, start with `PLATFORM_PORT=8792 bash autohydra-vm/start.sh --no-vm` and open that port |
| A run seems stuck | Open it in **Activity → Runs** or the chat dock: it may be waiting on an approval |

## Development

```bash
node --test autohydra-vm/platform/*.test.mjs autohydra-vm/platform/test.mjs  # offline suite: fake VM, fake models, no spend
node autohydra-vm/smoke.mjs                                                 # live smoke: drives the real VM (not read-only)
```

Build the desktop app with `npm run dist` inside `autohydra-vm/desktop` (portable + installer) or
`npm run pack` (unpacked). The dashboard is a single file, `autohydra-vm/platform/ui.html`, with no
build step.

If you use an MCP client, copy `.agents/mcp.example.json` to `.agents/mcp.json` and point it at your
clone — the real file stays untracked. The MCP server picks up a desktop-tools-only token from
AutoHydra's data folder by itself.

## Documentation

- [`autohydra-vm/README.md`](autohydra-vm/README.md) — the container, control API, MCP tools and the
  full platform reference

## License

AutoHydra is released under the [MIT License](LICENSE) © 2026 MadeBySaints. You are free to
use, modify and redistribute it, including commercially, provided the copyright notice and
this permission notice stay with it. The software comes with no warranty.
