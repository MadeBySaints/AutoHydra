# AutoHydra — project index

Entry point for anyone (human or agent) working in this folder.

- **`index.md`** (this file) — where everything is and which commands to run.
- **`agents.md`** — the rulebook: hard boundaries, conventions, verification duties.
- **`wiki.md`** — how the system works: architecture, APIs, data files, quirks.

App version **0.3.0**. Docs last reviewed **2026-12-07**.

## What this is

AutoHydra is a local Linux desktop in Docker (Debian + XFCE, 1440×900, Chromium) plus a small
automation platform on top: agents with their own model and scope, workspaces, durable runs,
a scheduler, and read-only connectors. It is a Windows-first project run from Git Bash; the
services bind to loopback only and have no authentication.

## Top level

| Path | What it is | Active? |
| --- | --- | --- |
| `autohydra-vm/` | Everything that ships: container, control API, MCP server, platform, tests, Electron shell | yes |
| `autohydra-vm/platform/` | Control plane on 8791 — agents (persisted chat, memory, per-agent session, daily token budget), workspaces, tasks, runs with briefs/approvals/OUTBOX and a run-file sweeper, connectors, provider routes (local, Claude, OpenRouter, any OpenAI-compatible BYO endpoint such as FreeLLMAPI, Codex), Models tab (endpoints, FreeLLMAPI card, Ollama library browser), Telegram phone channel (BYO bot, outbound poller), one-shot CLI `cli.mjs` (`hydra -p`) with the Night Shift leash, host runtime (Docker/container), Ollama manager, dashboard `ui.html` | yes |
| `autohydra-vm/server/` | VM control API on 8790 — `docker exec` wrappers, screenshots, viewer page | yes |
| `autohydra-vm/mcp/` | MCP server exposing `vm_*` tools; thin client of the 8790 API | yes |
| `autohydra-vm/desktop/` | Electron shell, packaging config, shortcuts, `build/icon.ico` + `icon.png`; `dist/` holds the built exe + installer | yes |
| `.agents/mcp.json` | Registers the `autohydra-vm` MCP server (absolute path) | yes |
| `AutoHydra.cmd`, `build-desktop.cmd` | Launcher and build/installer script | yes |
| `hydra`, `hydra.cmd` | One-shot CLI: `hydra -p "<goal>"` runs one task without the dashboard (wraps `platform/cli.mjs`) | yes |

## Ports and services

| Port | Process | Notes |
| --- | --- | --- |
| 8791 | `autohydra-vm/platform/server.mjs` | Dashboard + platform API. Health check is `GET /api/state` — there is no `/api/health`. |
| 8790 | `autohydra-vm/server/server.mjs` | VM control API + viewer. Health check is `GET /health`. |
| 6080 | noVNC inside the container | Only after the viewer page has started `x11vnc`/`websockify` once. |
| 11434 | Ollama (external) | Started separately; the app manages a child `ollama serve` only via restart. |
| 31415 | FreeLLMAPI desktop app (external) | Its OpenAI-compatible router. The platform finds it automatically when no base URL is saved (`COMPATIBLE_DETECT_URLS`) and shows it in the Models tab's FreeLLMAPI card. |
| 53682 | OAuth loopback callback | Drive/OneDrive authorization only. |

Docker objects: container `autohydra-vm`, image `autohydra-vm:latest`, volume `autohydra-vm-home`.

## Commands

```bash
bash autohydra-vm/start.sh              # desktop VM + control API + platform
bash autohydra-vm/start.sh --no-vm      # platform only (no Docker desktop)
./hydra -p "<goal>" --minutes 240          # one capped run, no dashboard (needs 8791 running)

node --test autohydra-vm/platform/test.mjs   # offline platform suite (fake VM/model/Claude)
node autohydra-vm/smoke.mjs                  # live MCP + GUI smoke (drives the VM, not read-only)
```

Build and install (from the project root):

```bat
build-desktop.cmd
```

Produces `autohydra-vm/desktop/dist/AutoHydra.exe` (portable) and
`AutoHydra-Setup-<version>.exe` (per-user NSIS installer; `/S` for silent).

## Where to go for a change

| Task | Open |
| --- | --- |
| Add/change an API route or validation | `autohydra-vm/platform/server.mjs` |
| Per-agent chat (`/api/agents/:id/chat`, store `chats`, window `#chat-modal`) | `autohydra-vm/platform/server.mjs` chat helpers + `ui.html` `openChat()` |
| Workspace group chat (`/api/workspaces/:id/chat`, store `workspaceChats`, window `#ws-chat-modal`) | `server.mjs` workspace-chat helpers + `ui.html` `openWorkspaceChat()` |
| Add or edit a built-in agent profile | `autohydra-vm/platform/profiles.mjs` |
| Change agent prompts, tool loops, provider calls | `autohydra-vm/platform/operator.mjs`, `codex.mjs` |
| Provider routes, keys, model lists (OpenRouter, OpenAI-compatible) | `autohydra-vm/platform/providers.mjs` + `/api/providers*` in `server.mjs` |
| FreeLLMAPI card (read-only router status and model catalog; the endpoint is edited under Endpoints) | `providers.mjs` (`freellmapiInfo`, `compatibleTarget`, `savedCompatibleBase`) + `/api/freellmapi*` in `server.mjs`, `ui.html` `renderFreeLLMAPI()` |
| Per-agent session (what the next run inherits, and clearing it) | `server.mjs` (`sessionText`, `updateAgentSession`, `DELETE /api/agents/:id/session`), `ui.html` `sessionBlock()` |
| StarNet backup import (station roster or agent file → New agent form) | `autohydra-vm/platform/starnet-import.mjs` + `POST /api/import/starnet`, `ui.html` `readStarNetBackup()` |
| Run files (screenshots, OUTBOX copies, orphaned run folders) | `server.mjs` `pruneRunFiles()` / `sweepRunDir()` |
| Work tracking (lists, labels, cards, `bh-` tags) | <https://boardhydra.com> → **AutoHydra** board; workflow in `agents.md` R16, mechanics in `wiki.md` §11 |
| OUTBOX delivery and run file downloads | `server.mjs` `case 'deliver'` + `/api/files/:runId/outbox`, `ui.html` `outboxBlock()` |
| Telegram commands, pairing, notifications | `autohydra-vm/platform/telegram.mjs` + `/api/telegram` routes in `server.mjs` |
| One-shot CLI runs and the Night Shift leash | `autohydra-vm/platform/cli.mjs`, `POST /api/runs` and the leash helpers in `server.mjs` |
| Add or fix a connector | `autohydra-vm/platform/connectors.mjs` |
| Workspace sandbox, path checks, host shell | `autohydra-vm/platform/workspaces.mjs` |
| Ollama models, context, VRAM advice, Ollama launch/stop/install | `autohydra-vm/platform/ollama.mjs` |
| Docker Desktop launch, update, container start, winget installs | `autohydra-vm/platform/runtime.mjs` |
| winget install/update of Ollama, FreeLLMAPI, Codex CLI, Claude (Codex through `codex update`, Claude only while closed); FreeLLMAPI launch/stop | `runtime.mjs` (`createToolsManager`, `WINGET_IDS`, `wingetUpgrade*`, `hasWingetUpdate`) + `/api/runtime/tools/*` |
| Store shape, migration, or an unreadable store (corrupt copy, `platform.json.prev`, sweep skip) | `autohydra-vm/platform/store.mjs` + the migration block at the top of `server.mjs` |
| Dashboard markup, styles, client JS | `autohydra-vm/platform/ui.html` (single file, no framework) |
| VM endpoints, screenshots, viewer page | `autohydra-vm/server/server.mjs` |
| `vm_*` MCP tool names/schemas | `autohydra-vm/mcp/server.mjs` |
| Packaged paths, service supervision, installer | `autohydra-vm/desktop/main.mjs`, `desktop/package.json` |
| Tests | `autohydra-vm/platform/test.mjs`, `autohydra-vm/smoke.mjs` |
| Container image, X/desktop startup | `autohydra-vm/Dockerfile`, `autohydra-vm/entrypoint.sh` |

## Rules that always apply

The canonical, numbered set is in **`agents.md`**. The ones worth repeating here:

- **Keep these three docs current.** At the end of a run, if paths, APIs, commands, ports,
  architecture, or rules changed, update `index.md`, `agents.md` and `wiki.md` before replying.
  A stale map is worse than no map.
- Never print, commit or copy `.env` files, `platform/data/`, `vault.key.safe`,
  `secrets.json`, `connections.enc`, or any API key.
- StarNet is only an import: the backup reader writes nothing, and saving an agent still goes
  through `POST /api/agents`.
- Keep every new service on `127.0.0.1`; the platform and VM APIs are unauthenticated.
- Verify with a real exit status and report what was not checked.
- Do not launch the packaged GUI or drive the user's mouse/keyboard unless asked.
- Keep runtime data out of the repo: `autohydra-vm/platform/data/`,
  `autohydra-vm/workspaces/`, `autohydra-vm/desktop/dist/` are gitignored.
- Delete what a change supersedes: old installers, old installs, `win-unpacked/`, `.old` copies
  and dead scripts go in the same run (R15). Git history and these three docs are the archive.
- Mirror non-trivial runs on the project's BoardHydra board, and put each finished card's `bh-`
  tag in the commit that completes it (R16). Finish a card with the complete button
  (`dueComplete: true`, which the *Completed → Done* automation then moves); `closed` archives it and
  the board looks untouched.

## Doc maintenance

When you change something a future session would have to rediscover, record it in exactly one
place and link to it from the others:

- a new file, port, command or entry point → `index.md`
- a new hard rule, boundary or convention → `agents.md`
- a mechanism, schema, endpoint or workaround → `wiki.md`

Keep the "Last reviewed" date in this file current when you touch all three.

When a change retires a file, a command or a whole approach, do not leave the old copy or a
"legacy" section behind: record the replacement here, put the mechanism in `wiki.md`, keep the
rule in `agents.md`, and delete the old artifact (R15). Branches are for work in progress; once
merged, delete the branch.
