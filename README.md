# AutoHydra

AutoHydra is a local Linux desktop in Docker plus a small automation platform for agents,
workspaces and durable runs. The desktop is a real XFCE session at 1440×900 with Chromium,
a terminal and normal desktop apps; agents drive it with screenshots, mouse, keyboard and a
shell.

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

## StarNet backups

AutoHydra does not ship or run StarNet. It can read a StarNet export: paste the backup under
**Profiles → Import from StarNet**, press **Read agents**, and **use** one to open the New agent
form with its name, instructions and model. The reader only extracts agent sections and writes
nothing; saving is the normal Save button. A file with no agents says so instead of guessing.
