# AutoHydra

Hand it your entire workload — research, writing, your inbox, your releases, your board — and a
crew of agents works through it on your own computer while you watch.

You write the instructions, pick a model and a scope, and give the work to an agent. It runs on a
schedule, asks you before anything risky, and leaves a step-by-step log with screenshots and the
finished files. Ten agents, each with its own memory, skills and level, can hold a whole job — a
novel series, a support queue, a release train — and keep going while you do something else. A
workspace chat lets them plan together, and a coordinator can turn that plan into task cards.

AutoHydra is two things in one window:

- **A desktop** — Debian + XFCE at 1440×900 inside the `autohydra-vm` container, with Chromium, a
  terminal and normal desktop apps. You watch it; an agent (or you) drives it with screenshots,
  mouse, keyboard and shell commands.
- **A place to run agents** — agents with their own instructions, model and scope, durable runs
  with a step-by-step log, approvals, a scheduler, offices → studios → departments → crews and
  connectors.

It runs entirely on your machine, binds every service to `127.0.0.1`, and needs no account. Models
come from local **Ollama**, your own **Claude** or **OpenRouter** key, any **OpenAI-compatible**
endpoint (FreeLLMAPI, LM Studio, vLLM) or the **Codex** CLI.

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
- Uninstall from **Settings → Apps**. Your data in `%APPDATA%\AutoHydra` is kept.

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
message that looks like an AutoHydra fault. The Runtime card checks the machine at start and says so
in a line under the Docker row: *This Windows is itself a virtual machine (…) and no hypervisor runs
inside it.* If you see that line, fix the host setting above. You can also run AutoHydra on the host
instead.

![The Runtime card inside a virtual machine with no nesting](docs/screenshots/vm-preflight.png)

Two more things in a VM: the desktop has no graphics card, so it is slower, and the whole guest needs
about 3 GB more RAM for the desktop image.

---

## First run: the guided tour

The first time the dashboard opens, a spotlight tour highlights the real controls: the **Office**
floor and its Setup tree, **Tasks**, **Runs**, the **Machine**, the **bench** and the agent cards,
the **Skills** stations and their environments, **Profiles** and **Models**, **Options** (automation
and runtime), and **Connectors**. It points at each one instead of describing it, dims the rest, and
moves on when you click the highlighted control or press *next*. Nothing is blocked: the page stays
usable underneath.

Fourteen stops, about two minutes. Finishing or skipping marks it done, so it never opens on its
own again; closing it part way keeps your place. The **guide** button in the header replays it from
the start whenever you want.

---

## Using AutoHydra

### The tabs

Every job has a tab of its own, so no page turns into a long scroll.

- **Office** is the landing tab, in three modes. **HUD** is the office floor: each studio is a room,
  each department a zone, each crew a desk row, and each token is a real agent with its live status
  (green running, amber waiting for you, dashed bench). Select a room, a crew or an agent for its
  panel, or press **list view** for a table. **Setup** is the **office → studio → department → crew**
  tree with an editor for the selected record. An office holds studios, a studio holds departments,
  a department holds crews, and a crew holds agents. The **office** and **studio** switches in the
  header are filters: they narrow Tasks, Runs and Agents without moving a record, so every studio
  keeps its schedule. **Set as active** sets the office filter; the studio switch narrows it further.
  **Build** is the map builder: one map per office, a backdrop, and pieces on five permanent role
  layers (ground, walls, props, character and overhead), with up to
  eight extra named layers. Floors stay on **ground**; every other asset can use any layer. **Draw** paints tiles along a click-and-drag path;
  rotate the held piece before placement with the rotate button or `R`; placed pieces snap to the highest lower-layer GLB top by default, with a height control and a
  **remove top snapping** toggle to sink a piece to grid height. `R` rotates every placed piece. Every
  For the current scale review, the placement palette is limited to Modular Space Kit; other kits
  remain available to render existing maps. Each placed piece uses its Kenney GLB in the 3D view;
  the 256-pixel PNGs remain palette thumbnails and the 2D fallback. Right-click deletes a piece.
  **Watch** is a placeholder for the future summoned-agent scene; it does no work yet.
  A map is 16–64 cells on each side, or a custom 8–96; large maps show a performance warning. The
  palette filters 33 granular categories, and a piece placed on an occupied cell of the same layer
  replaces the old one. Only the office you are editing is loaded. The old Dashboard cards now sit
  in **Options**.
- **Tasks**: the *New task* form on the left, one card per task on the right. A card holds the name,
  the goal, the agent and model, the tool-step budget, the cadence, when it ran last, and **Run**,
  **Edit** and **Delete**. Cards flow into a grid, so a long list stays short on the page.
- **Runs**: every run, with its live step log, screenshots, approvals and delivered files. Pressing
  **Run** on a task brings you here.
- **Machine**: the live Linux desktop at full size, with *open full screen* for the desktop's own
  window.
- **Agents**: the **bench** first, one card per idle agent with a crew picker and **assign to studio**,
  then one card per agent, grouped under a category you give it (your own word: *Canon*, *Draft*,
  *Research* …). A card holds the model, scope, level and reply style, with chat, skills, stats, edit
  and delete. Agents with no category sit last, under **uncategorised**.
- **Acquire**: where you get prebuilt stuff for AutoHydra — four sub-tabs under one roof: **Office
  prefabs** (a whole office→studio→department→crew→agents structure, built in one step), **Agent
  profiles** (the profile catalog), **Skills** (the tool stations and their environments) and
  **Scripts** (small, documented, scope-gated programs an agent or you can run on demand). These used
  to be separate top-level tabs; they're sub-tabs of Acquire now, unchanged otherwise.
- **Models**, **Options**, **Connectors**: one card per model route with the model browser under it,
  the defaults, and the outside apps.

![The Office build mode: a 24×24 desert shop with named layers, category filters and a selected crew member](docs/screenshots/map-builder.png)

![The Tasks tab: the form on the left, one card per task](docs/screenshots/tasks.png)

![The Runs tab: the run list and the selected run](docs/screenshots/runs.png)

![The Machine tab: the live Linux desktop](docs/screenshots/machine.png)

![The Skills sub-tab under Acquire: the downloadable library and your own bundles, under the per-agent and per-environment grids](docs/screenshots/skills.png)

*(The Profiles and Library screenshots in this README predate the Acquire tab and still show the
old standalone nav — the cards themselves are unchanged, only their tab moved. Due for a reshoot.)*

### Create an agent

![Twenty built-in agent profiles](docs/screenshots/profiles.png)

An agent is a **name**, **instructions**, a **model** and a **scope**. It also has a **reply style**:
*normal* (full sentences), *brief* (answer first, fewer words) or *terse* (the shortest accurate
wording). A shorter style adds a short rules block to the run's system prompt, so it saves output
tokens without editing the agent's instructions. Every style keeps code, commands, paths, numbers
and errors exact, and every negation stays. Chat replies are not changed. The agent card shows the
style when it is not normal.

A **category** is a short word of your own that groups the agent cards. Type it in the agent form, or
pick one you already used; leave it blank and the agent sits under **uncategorised**.

The **Profiles** tab ships
twenty ready-made agents — inbox organizer, video game developer, QA tester, DevOps engineer, data
analyst, technical writer, code reviewer, release manager and more. Click one to see its details and
*use* it to fill the New agent form; nothing is saved until you press **Save**.

Scopes:

| Scope | What the agent can touch |
| --- | --- |
| **Workspace** | File tools and shell inside one folder you choose, plus read-only context folders |
| **Machine** | Your host. Shell commands and writes outside the workspace pause the run for Approve/Deny |
| **Legacy VM** | Tasks without an agent: the desktop VM only |

### Export and import agents

The **Profiles** tab's **Agent backup** card writes one JSON file for every agent: its name,
instructions, route, model, scope, workspace, effort, context tokens, max tool steps and memory,
plus its own endpoint and station list when it has them. The file holds no keys. **Read backup**
refuses a file that leaves a field out and names the agent and the field; **Import all** then saves
each agent through the same route the New agent form uses, so a backup from one install rebuilds
the same agents on another. A StarNet export still goes through the separate **Import from StarNet**
card, which can only recover what StarNet wrote.

### Skills: choose what each agent can do

The **Skills** tab gives every agent its own set of stations. Each skill hands the agent one kind of
power for its runs, and you switch each one on or off per agent:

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
| **Plan** | Write the run's plan first, so you see the steps before the work |
| **Notes** | Keep a workspace notepad: one dated line at a time in `notes.md` |
| **Budget** | Read its own tokens today, the daily cap and the steps it has left |
| **Diff** | Compare two workspace files line by line, to check an edit against a copy saved before it |
| **Outbox** | Hand finished files to the run's OUTBOX |
| **Connections** | The tools from the services you connected (BoardHydra can also write, with approval) |

The tab is one card per station. A card dims when the station is off, and the letters on its foot
(**M**, **W**, **V**) say whether the machine, workspace or VM environment allows it.

A skill that is off is not offered to the model, and a call to one of its tools is refused mid-run,
so switching a station off really removes the power. A new agent starts with every skill on; an
agent made before a station existed keeps its saved list, so switch the new stations on for it. An
agent with none can still think and answer. The **skills** button on an agent card jumps straight to it.

The tab also has a library, and a place to build your own. **Built-in** lists the stations above.
**Skill library** downloads bundles from the same addons catalog as profiles, scripts and prefabs — a
bundle such as *Read-only analyst* names only the reading tools, so an agent can look at the work and
change nothing. **Your own** skills are built the same way: press **New skill**, tick the tools you
want, and each one shows the station that offers it. A skill only ever names tools the app already
has; it ships no code. A downloaded skill is read-only once installed (reinstall to update it), and
deleting one an agent still uses asks first.

Two stations carry a setting of their own. **Vision** needs no setup: the image is read by the
agent's own model when its name says it can see (Claude always; a compatible gateway is not
assumed to), otherwise by the first vision model in Ollama (`llava`, `qwen2.5vl`, `moondream`),
and if there is none the tool says so instead of guessing. That fallback asks Ollama only for its
model names, cached for a minute — never the full status probe. **Database** takes one Postgres
URL in the card underneath the stations — kept in `secrets.json`, never shown back, and only ever
used for read-only statements.

### The Profiler card

The **Profiler** card in **Options** shows how the platform itself is doing while it runs. Each
metric is its own card with a sparkline, the latest value and the min, average and maximum over the
last five minutes: CPU, memory, event-loop lag, active runs, queued runs and tool steps a minute.
Profiling is **off** until you turn it on, because sampling costs a little CPU and memory and can
cause lag during an active run. The button warns you once about that and offers **Start profiler**
or **Don't enable profiler right now**; tick *don't warn me again* and it starts straight away next
time. Turn it off and sampling stops at once; the points already taken stay on the graphs.

![The Profiler card: one sample card per metric](docs/screenshots/profiler.png)

### Download agent profiles

A filter above the grid narrows it two ways: the search box matches a name, category, summary or tag,
and the list beside it shows **all profiles**, **installed only** or **built-in only**, with a count
of what is on screen. A downloaded profile is the only kind marked `installed`.

The **Profiles** tab opens with the twenty built-in starters, and under them a **Profile library**:
a growing set of downloadable agents in ten categories — engineering, product, writing, data,
marketing, operations, finance, research, creative and personal. Pick a category, press **download**
on a card and that profile joins your own catalog; press **use →** on it to open the New agent form
prefilled. Nothing is created until you press **Save**. Downloads stay on your machine, and the
catalog is cached, so the library still opens from the last fetch when GitHub is unreachable.

![The profile library: ten categories of downloadable agents](docs/screenshots/library.png)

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

![The Office prefabs sub-tab: three built-in prefabs, each with its tags and an Apply button](docs/screenshots/acquire-prefabs-demo.png)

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

![The Scripts sub-tab: the built-in Queue Pop script, its scope badges and off switch](docs/screenshots/acquire-scripts-demo.png)

![The one-time risk warning, shown before a script can ever be switched on or downloaded](docs/screenshots/scripts-risk-warning-demo.png)

The Scripts, Office prefab and agent-profile libraries are all downloadable catalogs from
[MadeBySaints/autohydra-addons](https://github.com/MadeBySaints/autohydra-addons) — one subfolder
each (`scripts/`, `prefabs/`, `profiles/`) — fetched and cached the same way; a 404 there just means
the repository or a given subfolder isn't live yet, and the tab says so and keeps working from the
built-ins.

### Choose a model

![Model endpoints: one card per route, each with its model count, key and context](docs/screenshots/models.png)

Open **Models**. Every route is a card that answers the same four questions: how many models it
lists, which model is the default, whether a key is saved or you are signed in (green or red), and
how much context it should use. The context selector saves one number per route, and a new agent on
that route starts from it; an agent you already made keeps its own number.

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

Under the cards is the **model browser**:

- **Installed** models are cards. Each one shows its size, its context, whether it fits your GPU or
  spills into RAM, and what it does well: code, images, step-by-step reasoning, tool calling, small
  and fast. A model that cannot call tools says *chat only* beside those strengths, so you see what
  it is for instead of what it is not.
- **Browse** has two sources. **Ollama library** lists known models with their size and a download
  button, filtered by what you type. **HuggingFace GGUF** searches that site for GGUF repositories,
  and each result lists its quantisations with the real file size and a fit badge: *fits GPU*,
  *GPU + RAM*, *RAM only* or *too large*. The badge is measured against your own card and memory at
  the context you chose, so you know before the download whether it will run. Split files count as
  one download, a vision projector is not counted as weights, and a repository with several
  variants of one quant says so. **download** pulls `hf.co/<repo>:<quant>` straight from
  HuggingFace into the same models folder.
- **Click a HuggingFace card** and it opens the whole repository: every GGUF file, smallest first,
  each with its size, its parts and its own fit badge. That is where the quantisations the card had
  no room for, and the other variants of one quant (*MTP*, *LOW-MTP*, the plain file), are listed
  with the file name that tells them apart. Download any of them from there.
- A **recommendation** at the top reads your CPU, RAM, GPU and free disk, explains why a model fits,
  and downloads it in one press.

![The model browser: installed models as cards, and a HuggingFace GGUF search](docs/screenshots/models-browser.png)

![One HuggingFace repository in full: every file, its size, its parts and its fit](docs/screenshots/models-dialog.png)

**Codex** and **OpenCode** are delegates: the CLI is the agent, signed in with its own account, and
the model and context come from its own config — so their cards say *own config* instead of a list.
AutoHydra attaches its VM tools to the run. A delegate's own shell, edit and fetch tools follow the
agent's skills, but they run without an approval prompt, so AutoHydra cannot ask you per action.
File work goes through its confined tools instead, which reach only the run's folder and the
agent's workspace.

Keys are stored locally (see [Security](#security-and-privacy)) and are never sent anywhere except
the provider you configured.

### Run a task, watch it work

1. Pick the agent, describe the goal, press **Create task**.
2. The run appears under **Runs** with a live step log. GUI steps include screenshots.
3. If the agent needs permission, the run waits on an *Approve / Deny* prompt in the detail panel.
4. Results and files it chooses to keep land in the run's **OUTBOX** and can be downloaded.

Tasks can be scheduled (*Repeat every N minutes*) and queued behind a settable run limit (**Options →
Automation → Models at once**, default 1). Every live run has its own **stop** on the Runs tab, so
you can end one run without the emergency stop. Press **Edit** on a task to change its goal, agent,
cadence, chain link or tool-step budget; **cancel edit** leaves it as it was. A task can chain to
itself, and a loop repeats until you stop automation.

### Lifetime stats and retraining

Every agent keeps lifetime counters: runs by status, steps, tool calls, files delivered, tokens
spent, and how often it used each tool and each skill. Press **stats** on the Agents tab to see
them as bars beside its level. A completed run earns 10 XP, and the first use of a skill earns 5
more; a failed, cancelled or capped run earns nothing. When you rate an agent weak three times, or
most of its finished runs failed, its card asks for a retraining and opens the editor for you.

### Chat with an agent

Every agent has a **chat**: one conversation per agent, talk only. Nothing it says there runs
anything — use a task for that. A workspace has its own **chat** too, where every invited agent
answers in turn with its own model.

### Workspaces

A workspace is a real folder on your machine. Agents assigned to it see it as `/workspace` (writable)
plus any read-only context folders you add. Files outside it are out of reach.

### Connectors

**Connectors** adds access to GitHub, Linear, Jira/Confluence, Notion, BoardHydra, Gmail,
Google Calendar, Google Drive, OneDrive, RSS/Atom, Postgres, MCP servers and any **Custom API**.
A custom connection takes a name, an API link and a token or key, and gives agents a read tool
(GET) and a write tool (POST, PUT, PATCH or DELETE). Every write asks for your approval. The key
is encrypted, never returned by the API, and sent only to that API's own host; a path or a redirect
to another host is refused. Built-in tools are read-only except BoardHydra's card tools and a
custom API's write tool, which
ask for your approval call by call. The upload tool refuses credential files and files whose
contents look like a key or token, so a secret cannot be posted to a board by accident.

### Telegram

Pair a bot you own in **Options** and a run can message your phone. AutoHydra only polls outbound —
there is no webhook and no inbound port.

### One-shot runs from a terminal

```bash
./hydra -p "Summarise yesterday's errors in the app log" --agent "DevOps" --minutes 240
./hydra -p "check the build" --route local --model qwen3:4b --tokens 200000 --yes --json
```

`hydra` is a thin client of the running dashboard (port 8791). It finds its token by itself. `--minutes` and `--tokens` form a
**Night Shift leash**: a hard stop condition checked between steps.

---

## Where your data lives

| Path | What |
| --- | --- |
| `%APPDATA%\AutoHydra\data` | Packaged app store: `platform.json`, `secrets.json`, encrypted connections |
| `Documents\AutoHydra\workspaces` | Packaged app's default workspaces |
| `autohydra-vm/platform/data` | The same files when running from source (gitignored) |
| `…/data/preferences.md` | Generated from your ratings: each agent's level, counts and lessons (also given to the model with its work) |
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
- **Docker is convenience isolation, not a security boundary.** The container shares your kernel,
  and Chromium runs with `--no-sandbox` because the container cannot support the setuid sandbox.
- **Machine scope is real host access.** Approvals are a guard, not a sandbox — read a command before
  approving it.
- **Keys stay local.** Provider keys live in `platform/data/secrets.json` (gitignored) or in
  environment variables (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `COMPATIBLE_API_KEY`); connector
  credentials are AES-256-GCM encrypted in `connections.enc`. Nothing in this repository contains a
  key, and the platform store is never committed.
- **Unsigned builds.** The installer and executable are unsigned on purpose.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Docker won't start from the Runtime card | Let it open Docker Desktop once by hand so it can finish WSL 2 setup, then press *Launch Docker* |
| Desktop is black or missing | Press **Restart VM**. A restart clears the stale X lock inside the container |
| Ollama shows *not running* | Press *Launch Ollama*, or *Set up Ollama* if it is not installed |
| An update says *quit the app first* | Claude cannot be upgraded while it runs — quit it and press Update again |
| Platform unreachable | Is port 8791 in use? Start with `PLATFORM_PORT=8792 bash autohydra-vm/start.sh --no-vm` and open that port |
| A run seems stuck | Open it in **Runs**: it may be waiting on an approval |

## Development

```bash
node --test autohydra-vm/platform/test.mjs   # offline suite: fake VM, fake models, no spend
node autohydra-vm/smoke.mjs                  # live smoke: drives the real VM (not read-only)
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
