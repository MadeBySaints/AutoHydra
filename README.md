# AutoHydra

AutoHydra is a local Linux desktop in Docker plus a small automation platform for agents,
workspaces and durable runs. The desktop is a real XFCE session at 1440×900 with Chromium,
a terminal and normal desktop apps; agents drive it with screenshots, mouse, keyboard and a
shell.

Current release: **0.3.0** (`autohydra-vm/desktop/dist/AutoHydra-Setup-0.3.0.exe`).

## Layout

- `autohydra-vm/` — the desktop container, control API, MCP server, platform and Electron app.
- `build-desktop.cmd` — builds the portable `AutoHydra.exe` and refreshes the shortcut.

## Run

```bat
AutoHydra.cmd
```

or start the service tree directly:

```bash
bash autohydra-vm/start.sh
```

The dashboard is at <http://127.0.0.1:8791>; the desktop viewer is at
<http://127.0.0.1:8790> and starts noVNC on first open. Full documentation, API and build
details are in [`autohydra-vm/README.md`](autohydra-vm/README.md).

## Build

```bat
build-desktop.cmd
```

The portable executable is written to `autohydra-vm/desktop/dist/AutoHydra.exe`, and a per-user
installer to `autohydra-vm/desktop/dist/AutoHydra-Setup-<version>.exe` (installs under
`%LOCALAPPDATA%\Programs\autohydra-desktop` with Desktop and Start Menu shortcuts, and appears
in Settings → Apps as AutoHydra `<version>`). Packaged state lives in `%APPDATA%\AutoHydra\data`;
workspaces live in `Documents\AutoHydra\workspaces`.

## What's in 0.3.0

- **Agent sessions.** Every finished run leaves the agent a session — the goal, outcome, tools and
  one-line result of its last six runs — which is injected into its next run, so a restarted agent
  continues instead of starting over. **clear session** in the agent window resets it.
- **StarNet station backups import.** A station export's roster (22 agents in the author's
  backups) now arrives with its model and provider mapped to an AutoHydra route.
- **Run-file sweep.** Screenshots and OUTBOX copies no run lists, and folders for runs that fell
  out of the 50-run history, are deleted at boot and hourly instead of accumulating.

## StarNet backups

AutoHydra does not ship or run StarNet. It can read a StarNet export: paste the backup under
**Profiles → Import from StarNet**, press **Read agents**, and **use** one to open the New agent
form with its name, model and provider. A station backup (`starnet-station-*.json`) carries the
roster only — StarNet keeps system prompts out of it — so those agents arrive with their role as
instructions and are marked **role only**; an agent roster file carries the full prompts. The
reader only extracts agents and writes nothing, saving is the normal Save button, and a file with
no agents says so instead of guessing.
