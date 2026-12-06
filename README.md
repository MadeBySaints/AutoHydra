# AutoHydra

AutoHydra is a local Linux desktop in Docker plus a small automation platform for agents,
workspaces and durable runs. The desktop is a real XFCE session at 1440×900 with Chromium,
a terminal and normal desktop apps; agents drive it with screenshots, mouse, keyboard and a
shell.

## Layout

- `autohydra-vm/` — the desktop container, control API, MCP server, platform and Electron app.
- `integrations/starnet/` — the external StarNet bridge and its legacy notes. This is not part
  of AutoHydra and keeps its `STARNET_*` API names.
- `build-desktop.cmd` — builds the portable `AutoHydra.exe` and refreshes the shortcut.
- `scripts/` — one-time migration and rename helpers.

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

## StarNet integration

The StarNet MCP server and Freebuff bridge were moved to `integrations/starnet/` during the
AutoHydra rename. Their API names, environment variables and tool names are unchanged because
they belong to the external StarNet app. See `integrations/starnet/README.md`.
