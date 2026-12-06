# AutoHydra handoff

**Generated:** 2026-12-05  
**Active workspace:** `C:\Users\hunsi\Desktop\AutoHydra`  
**Copied from:** `C:\Users\hunsi\Desktop\Starnet Test Freebuff`  
**Old workspace:** left in place as a fallback; its AutoHydra app was stopped.

## Start here

This folder is a complete copy of the renamed AutoHydra workspace. The old folder was not
renamed; it was copied here instead so this session can start on a clean path. The packaged app
was launched from this copy and was running when this file was written.

- Dashboard: <http://127.0.0.1:8791>
- VM control API: <http://127.0.0.1:8790>
- Desktop viewer: <http://127.0.0.1:8790/> (noVNC starts on first open)
- Docker container: `autohydra-vm` (running; global to Docker, not tied to either folder)
- Docker volume: `autohydra-vm-home` (holds `/home/autohydra`)

If the app is not running, launch `AutoHydra.cmd`, the copied
`autohydra-vm\desktop\dist\AutoHydra.exe`, or the refreshed `AutoHydra` shortcut on the Desktop.

## What this project is

AutoHydra is a local Linux desktop in Docker plus an automation platform:

- `autohydra-vm/` — desktop container, control API, MCP server, platform, Electron shell, tests.
- `autohydra-vm/desktop/dist/AutoHydra.exe` — portable packaged app (106 MB).
- `integrations/starnet/` — external StarNet MCP server, Freebuff bridge and legacy notes.
- `backups/` — pre-rename rollback archives; not active source.

The desktop is Debian + XFCE at 1440x900 with Chromium, a terminal and desktop apps. The agent
drives it through the `autohydra-vm` MCP server / HTTP control API using screenshots, mouse,
keyboard and `vm_shell`. The platform adds agents, workspaces, tasks, durable runs, connectors
and local Ollama / Claude / Codex routes.

## Completed rename

- `starnet-vm/` -> `autohydra-vm/`
- Docker image, container and volume -> `autohydra-vm:latest`, `autohydra-vm`,
  `autohydra-vm-home`
- Linux account and home -> `autohydra` / `/home/autohydra`
- MCP server / Codex key -> `autohydra-vm` / `autohydra_vm`
- Sandbox containers/labels -> `autohydra-ws-*` / `autohydra.mounts`
- Scripts, tests, UI paths, README, shortcuts and the packaged app were rebuilt/updated.
- The old Docker container, image, volume and `starnet-vm/` source tree were removed after verification.

StarNet was intentionally kept under `integrations/starnet/` with its `STARNET_*` environment
variables and `starnet_*` tool names unchanged. Those names belong to the external StarNet app
and must not be renamed as AutoHydra identifiers. Its MCP server is still registered as
`starnet`; AutoHydra's VM server is `autohydra-vm`.

## Viewer behavior

The live viewer is on demand. The container starts only Xvfb/XFCE; opening
<http://127.0.0.1:8790/> starts `x11vnc` and `websockify`. The bell is muted with both
`-nobell` and noVNC's `bell=off`. The viewer stays running after first open until the container
restarts. Direct noVNC on `127.0.0.1:6080` works after the viewer page has started it once.

A restart bug was fixed: Docker restarts could leave `/tmp/.X1-lock`, preventing Xvfb from
starting. `autohydra-vm/entrypoint.sh` now removes stale X locks and the image was rebuilt.
Two consecutive restarts were tested successfully.

## Backups

`backups/pre-rename-20261205-152509/` (about 62 MB) contains:

- `appdata/` — packaged AutoHydra app data
- `platform-data/` — development platform state
- `docker/starnet-vm-home.tar.gz` — old container home (about 47 MB)
- `docker/*inspect*.json` and container lists
- `source-starnet-vm.tar.gz` — old source archive (about 142 KB)
- `.agents` MCP config backup

These are backups, not active code. `.env` files and the vault/key material are local secrets;
never print or commit them.

## Commands

```bash
# start the whole stack (creates/uses autohydra-vm; the viewer stays lazy)
bash autohydra-vm/start.sh

# platform only, no Docker desktop
bash autohydra-vm/start.sh --no-vm

# offline platform tests
node --test autohydra-vm/platform/test.mjs

# live MCP/GUI smoke test (opens Chromium/terminal in the VM)
node autohydra-vm/smoke.mjs

# rebuild the portable app and refresh shortcuts
build-desktop.cmd
```

## Verification performed before handoff

- Platform tests: **10/10 passed**
- Live MCP/GUI smoke: **all checks passed**
- StarNet MCP tests: **10/10 passed**
- Freebuff bridge tests: **8/8 passed**
- Packaged app launched from this copy; platform `GET http://127.0.0.1:8791/api/state` returned OK and the VM control API `GET http://127.0.0.1:8790/health` returned OK (the VM API exposes `GET /health`, not `/api/health`, and the platform has no `/api/health` route — use `/api/state` there)
- VM health reports container `autohydra-vm`, workspace data intact
- Ollama reports 12 models; connectors initialize
- Viewer start-on-demand and bell-off verified
- Container restart and volume persistence verified
- Idle container memory after the viewer is stopped: about **144 MiB** (was about 233 MiB
  with VNC running)

The packaged dashboard itself was not visually clicked through; its services and endpoints were
checked programmatically.

## Important notes / limits

- The old workspace folder still exists at
  `C:\Users\hunsi\Desktop\Starnet Test Freebuff`. Do not launch its app; it is a fallback copy.
  Delete it only after you are comfortable with this copy.
- This folder is now a git repository: `MadeBySaints/AutoHydra` (private), with `main` as the
  baseline import and feature branches on top. Runtime data, build output and secrets are
  gitignored.
- The project's operating notes are now `agents.md` (rules), `index.md` (map) and `wiki.md`
  (mechanics). This handoff is historical state from the rename, not the rulebook.
- `.agents/mcp.json` in this folder points at the new path. If this folder is moved again,
  update both absolute paths and rerun `autohydra-vm/desktop/make-shortcut.ps1`.
- `.freebuff/` was copied as part of the whole-project copy.
- The container has network access and is deliberately not a security boundary for hostile
  code. Do not point it at untrusted downloads.
- Keep the `integrations/starnet/` `STARNET_*` contract intact. It is separate from AutoHydra.

## Suggested first step in the new session

Read `index.md`, `agents.md` and `wiki.md` first, then this file for the rename state, then
inspect `README.md` and `autohydra-vm/README.md` and confirm the app/container state. No rename or migration work remains other than
optionally deleting the old fallback folder.
