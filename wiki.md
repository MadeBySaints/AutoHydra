# AutoHydra wiki — how it works

Technical reference for this codebase. For the map see `index.md`; for the rules see
`agents.md`; for user-facing docs see `README.md` and `autohydra-vm/README.md`.
Last reviewed **2026-12-07** (app 0.3.0).

## 1. Shape of the system

```
Windows host                                   Docker container "autohydra-vm"
┌──────────────────────────────────────────┐   ┌───────────────────────────────────────┐
│ AutoHydra.exe (Electron)                 │   │ Xvfb :1 → XFCE 1440x900               │
│   ├─ platform/server.mjs  :8791 ─────────┼───┼─► agent executes here                 │
│   ├─ server/server.mjs    :8790 ─────────┼───┼─► docker exec (xdotool, ImageMagick)  │
│   └─ viewer window ──────────────────────┼───┼─► x11vnc + websockify :6080 (on demand)│
│ Ollama :11434 (host process, optional)   │   └───────────────────────────────────────┘
└──────────────────────────────────────────┘
          ▲
   .agents/mcp.json → autohydra-vm/mcp/server.mjs (vm_* tools → :8790)
```

Three host processes matter: the **VM control API** (8790), the **platform** (8791) and, when
used, **Ollama** (11434). The Electron shell starts the first two if they are not already up and
stops only what it started. `start.sh` runs the control API in the background and the platform in
the foreground.

## 2. VM layer — `autohydra-vm/`

- `Dockerfile` — Debian + XFCE + Chromium + xdotool + ImageMagick; user `autohydra` (passwordless
  sudo); Xvfb display `:1`.
- `entrypoint.sh` — clears stale `/tmp/.X1-lock`, starts Xvfb and `xfce4-session`. VNC is started
  on demand by the control API, not at boot.
- `start.sh` — validates Docker, builds `autohydra-vm:latest` if missing, creates/starts container
  `autohydra-vm` (port `127.0.0.1:6080`, volume `autohydra-vm-home:/home/autohydra`), starts
  `server/server.mjs` if `/health` is not answering, warns if Ollama is down, then runs the
  platform in the foreground. `--no-vm` skips Docker and the control API.
- `server/server.mjs` — only host-side process of the VM layer. Routes (all loopback):
  `GET /` viewer page, `GET /health`, `GET /screenshot.png?width=`, `POST /click`, `/type`, `/key`,
  `/scroll`, `/open`, `/shell` (`bash -lc` inside the container, 2 MB body cap, timeout).
- `mcp/server.mjs` — MCP stdio server, `SERVER_INFO { name: 'autohydra-vm', version }`. Tools:
  `vm_status`, `vm_screenshot`, `vm_click`, `vm_type`, `vm_key`, `vm_scroll`, `vm_shell`,
  `vm_open`. It is a thin HTTP client; `VM_API_URL` moves the target.
- `smoke.mjs` — live end-to-end check through the MCP server against a running stack.

The VM has **no host mounts**, so it cannot read workspaces or the host disk. That is deliberate.

## 3. Platform — `autohydra-vm/platform/`

### Processes and lifecycle

`server.mjs` is the control plane. On boot it:

1. opens the store (`store.mjs`) at `PLATFORM_DATA` (default `platform/data/`);
2. runs the migration block — `version = 2`, fills `settings`, coerces arrays, drops unknown
   routes/models, normalizes `ollama.modelsDir` / `contextLength`;
3. marks any `running` / `queued` / `waiting_approval` run as `failed` ("Platform restarted
   before this run finished") because a tool loop cannot be resumed;
4. binds `127.0.0.1:PLATFORM_PORT` (8791);
5. starts the host runtime in the background (`runtime.mjs`): if Docker is installed but not running it opens Docker Desktop, waits up to three minutes for the daemon, then starts (or creates) the `autohydra-vm` container with the same flags as `start.sh`. This never installs anything: installing is the dashboard's **Set up** button. Disable the auto-launch with `PLATFORM_AUTOSTART_DOCKER=0` (the tests set it) or `PLATFORM_NO_VM=1` (`start.sh --no-vm` exports it).

The scheduler is a 15 s `setInterval` that starts at most one due task per tick
(`enabled && everyMinutes > 0`, not already active). Disable with `PLATFORM_DISABLE_SCHEDULER`.

Runs are serialized when `settings.serializeRuns` is true: a new run is `queued` if anything is
already active, and `pumpQueue()` starts it when the previous one settles. This protects VRAM
(the dashboard's "one at a time" checkbox).

### Store (`store.mjs` + migration)

`platform/data/platform.json`, written atomically (`tmp` + rename):

```
{ version, settings, agents[], workspaces[], tasks[], runs[], chats[], connections[] }
```

Every save first copies the file it is about to replace to `platform.json.prev`, so one previous good
save always exists. If `platform.json` (or `secrets.json`) cannot be parsed — or parses to something
that is not an object — its bytes are copied to `<name>.corrupt-<stamp>`, `platform.json.prev` is
loaded when it still parses, and `store.recovered` records what happened. That matters because boot
saves the store at the end of migration: without the copy, a single bad file is overwritten within
milliseconds and the owner's agents, tasks, runs and chats are gone. `GET /api/state` then carries a
`storeNotice` string, the dashboard shows it in a **Store recovered** card, and the run-file sweep is
skipped for that session — a store rebuilt from nothing must never be read as proof that every
`runs/<id>/` folder is garbage. The sweep resumes on the next clean boot.

| Entity | Fields that matter |
| --- | --- |
| `settings` | `serializeRuns`, `defaultRoute`, `defaultModel`, `defaultEffort`, `ollama { modelsDir, contextLength }`, `compatible { baseUrl }`, `telegram { enabled, chatIds[] }` |
| `agent` | `id`, `name`, `provider`, `model`, `baseUrl`, `scope` (`workspace`\|`machine`), `workspaceId`, `instructions` (≤12k), `memory` (≤8k), `session {entries, runs, updatedAt}` (last 6 runs), `contextTokens` (4096–131072), `maxSteps` (1–40), `effort`, `dailyTokens`, timestamps |
| `workspace` | `id`, `name`, `hostPath`, `readOnlyDirs[]` (`{name, slug, hostPath}`) |
| `task` | `id`, `name`, `goal` (≤12k, required), `agentId`, `provider`, `model`, `baseUrl`, `everyMinutes` (0–1440), `enabled`, `maxSteps`, `effort`, `lastRunAt` |
| `chat` | `agentId`, `messages[]` (`{role, content, at}`, last 40 kept), `updatedAt` |
| `run` | `id`, `taskId`, `taskName`, `goal`, `provider`, `model`, `effort`, `agentId`, `agentName`, `scope`, `workspaceId`, `status`, `startedAt`, `endedAt`, `steps[]`, `outbox[]`, `pendingApproval`, `leash {minutes, tokens, startedAt, hit, at}`, `cancelRequested`, `autoApprove` |

Run statuses: `queued`, `running`, `waiting_approval`, `completed`, `failed`, `cancelled`,
`capped` (a Night Shift leash stopped it).
`GET /api/state` returns `summarize(run)` entries (no full step payload); the full run comes from
`GET /api/runs/:id`.

### Night Shift leash and `hydra -p` (`cli.mjs`)

`POST /api/runs` starts a one-shot run from `autohydra-vm/platform/cli.mjs`, wrapped by `hydra`
(bash) and `hydra.cmd` (cmd). It builds the task with `validTask()`, marks it `oneshot`, and
`finishRun()` deletes it, so CLI runs leave no task behind in the dashboard. The CLI only speaks
HTTP to the loopback API; every piece of run logic stays in `server.mjs`.

`leash {minutes, tokens}` (0 = off, ≤720 minutes) is enforced in three places: a `setTimeout` for
the wall-clock limit, `checkLeash()` after every recorded step, and before every tool call in
`makeExecutor()`. A spent leash sets `run.leash.hit` (`time` or `tokens`), cancels like a user
cancel (settling approvals and questions, killing a Codex child), records a `notice` step, and
the run ends `capped` with `run.error = "Night Shift leash reached …"`. The clock starts in
`launchRun()`, so a queued run is not charged for waiting. Live token counts come from
`run.usage`, which the operator loops update after each model response.
### Agent profiles (`profiles.mjs`)

`AGENT_PROFILES` is a static array of 20 ready-made starting points (inbox organizer, game
developer, sound engineer, data analyst, code reviewer, release manager, security auditor, API
designer, UX writer, meeting scribe, …). It is exposed as `profiles` in `GET /api/state` and
at `GET /api/profiles`, and it is **never** written to the store. The dashboard's Agent profiles
card renders it; **use** calls `openModal('agent', null, id)` and `renderAgentForm()` copies
`name`, `instructions`, `scope`, `effort`, `contextTokens` and `maxSteps` into the New agent form.
The modal states that nothing is created until Save, and saving goes through the normal
`POST /api/agents` validation. There is no `profileId` field on the API, so a client cannot create
agents implicitly.

Each entry: `id`, `name`, `category`, `icon`, `summary`, `scope`, `effort`, `contextTokens`,
`maxSteps`, `tags[]`, `starters[]`, `instructions`. `profileById()` and `PROFILE_CATEGORIES` are
exports for reuse. Instructions are appended under "Agent instructions:" by `buildSystemPrompt`,
so they describe method and must not restate scope rules.

### Agents, tasks, runs

- `validAgent()` enforces name, provider, model (not for `codex`), http(s) `baseUrl`, scope,
  workspace existence, limits, effort.
- `validTask()` derives provider/model from the agent when one is set, otherwise from the task or
  the default settings; `name` falls back to the first 60 chars of `goal`.
- `resolveConfig(task)` is the single place that decides provider/model/baseUrl/scope/workspace/
  instructions/effort/context/maxSteps for a run. If a task points at a deleted agent it throws
  with status 400 instead of silently degrading.
- `startRun()` creates the run, enqueues or launches it, and records progress in `steps[]`
  (`tool` calls with results, assistant text, errors). Tool output is truncated (60 KB) and
  redacted against saved keys before it reaches the log.
- Approvals: machine-scope shell, writes outside `/workspace`, `replace_in_file` and every MCP
  tool call pause the run with `pendingApproval`; `POST /api/runs/:id/approval {approve, all}`
  settles it. Default timeout 600 s (`PLATFORM_APPROVAL_TIMEOUT_MS`, floor 30 s).
- Briefs: `ask_user` pauses the run with status `awaiting_input` and `pendingQuestion {id,
  question, options, allowFreeText}`; `POST /api/runs/:id/answer {answer}` settles it and the text
  comes back as the tool result. Same timeout as approvals; an unanswered brief resolves as
  `{ok:false, answered:false}` so the loop adapts instead of stalling. Deleting the agent or
  cancelling/finishing the run settles it with an empty answer. The dashboard re-renders the run
  every 1.5 s, so the answer box keeps its text and caret in module state (`answerDraft`, keyed by
  question id) instead of relying on the DOM.
- OUTBOX: `deliver {path, note}` copies one finished file (25 MB cap) into
  `platform/data/runs/<runId>/outbox/` and appends `{file, name, source, note, bytes, at}` to
  `run.outbox`. `/workspace/...` resolves through `resolveToolPath`; absolute host paths need
  machine scope and are checked against the secrets file. The run view renders `outboxBlock()` with
  a download link; `GET /api/files/:runId/outbox/:file` serves it as an attachment and only when
  the run lists that exact file, so no arbitrary path is reachable. The tool is offered in every
  scope, but a legacy VM run has no host-reachable path and gets a clear error.
- Memory: an agent carries `memory` (max 8000 chars), returned by `resolveConfig()` and injected
  into the system prompt as "Your memory from earlier runs". The `remember` tool appends one dated
  line, capped, and saves; it fails on an agentless (legacy VM) run.
- Session: `agent.session {entries, runs, updatedAt}` keeps the last six runs — goal, status, tools
  used, a 600-character result and any delivered files — written by `updateAgentSession()` in
  `finishRun()` and rendered by `sessionText()` into the next run's system prompt under "Your earlier
  runs as this agent". It is capped at 4000 characters, is not client-writable (`validAgent()` never
  returns it), and `DELETE /api/agents/:id/session` is the only reset. It is continuity, not resume: a
  run interrupted by a restart is still `failed`.
- Run files: `platform/data/runs/<runId>/` holds `shot-N.png` (named by step number and listed on
  `step.screenshot`) and `outbox/` (files listed on `run.outbox`). `pruneRunFiles()` runs once at
  boot and then hourly: a folder whose id is not in `store.data.runs` is deleted, and inside a live
  run's folder any `.png` no step lists and any outbox file the run does not list is deleted, both
  with a ten-minute grace so an active run's fresh files are never touched. That is what keeps the
  50-run cap from leaving orphaned gigabytes behind; it never walks outside `runs/`.
- Budget: `agent.dailyTokens` (0 = no cap) is compared against `agentTokensToday()` — the sum of
  `usage.total_tokens` of that agent's runs started today — inside `startRun()`. At or above the
  cap the run is refused with HTTP 429 and never created. `/api/state` adds `spendTokensToday` to
  each agent so the card can show `today N / cap`.
- Deleting an entity is refused with 409 while another entity or an active run references it
  (agent ← task, workspace ← agent/run).

### Per-agent chat (`GET|POST|DELETE /api/agents/:id/chat`)

Every agent has one conversation of its own, stored in `store.data.chats` (last 40 messages kept,
8000 chars per message). It is a conversation, not a run: `chatSystemPrompt()` names the agent and
its scope, appends the agent's `instructions`, and says no tools are attached, so nothing on the
machine changes. Local agents call Ollama's native `/api/chat` with the agent's model, its
`contextTokens` as the `num_ctx` ceiling and the usual `keep_alive`; Claude agents post to
`/v1/messages` with `max_tokens: 2000` and the saved key; Codex agents answer 400 because they
only run through the Codex CLI. `POST` stores the user message, calls the model, stores the reply
and saves; on failure the user message is popped again so the send can be retried, and a second
concurrent send for the same agent gets 409. `DELETE` empties the conversation, and deleting an
agent drops its chat.

### Workspace chat (`GET|POST|PATCH|DELETE /api/workspaces/:id/chat`)

One room per workspace, kept in `store.data.workspaceChats` as `{workspaceId, invitedAgentIds,
messages, updatedAt}` (last 80 messages, 8000 chars per message). The room is the workspace, so
only agents whose `workspaceId` matches can join: `PATCH {invitedAgentIds}` rejects any other
agent with 400 and caps the list at 8. Invites are the user's choice and survive a clear;
`workspaceChatFor()` drops an agent that was reassigned elsewhere, and deleting a workspace or
an agent removes the matching rows.

`POST {message}` appends the user message and lets each invited agent answer in turn, in invite
order, with its own model: `chatCompletion(agent, history, workspaceChatSystemPrompt(agent,
workspace, participants))` — the same call per-agent chat uses, so no tools are attached and no
run starts. The prompt names the workspace and the other agents, and history gives earlier agent
replies the `Name: text` prefix so a later agent can build on them. Each reply is stored as
`{role: "agent", agentId, agentName, content, usage}`; an agent that fails is recorded as a
`failed` bubble instead of losing the other replies. The store is saved after every reply, a
second concurrent send for the same room gets 409, and `GET` returns the room plus `agents`
(every agent assigned to the workspace) so the invite list needs no extra call.

### Telegram channel (`telegram.mjs`)

Bring-your-own bot. The token comes from `TELEGRAM_BOT_TOKEN` or `secrets.json`
(`POST /api/telegram {token}`), is validated with `getMe` before it is saved, and is scrubbed from
every error. The platform **polls** `getUpdates` (long poll, `TELEGRAM_POLL_TIMEOUT_SECONDS`,
default 25) and sends with `sendMessage`, so it opens no port and needs no webhook or public URL.
Polling starts only when `settings.telegram.enabled` is true and a token exists;
`PLATFORM_DISABLE_TELEGRAM=1` suppresses the boot start. `settings.telegram.chatIds` (≤10) is the
allowlist: while it is empty the first `/start` pairs that chat, and afterwards unknown chats are
ignored entirely, so the paired chat id is the channel's only credential.

`GET /api/telegram` returns status (never the token), `POST /api/telegram` saves
`{token}` / `{enabled}` / `{chatIds}`, and `POST /api/telegram/test` messages every paired chat.
Commands reuse the normal run paths through the `actions` handed in by `server.mjs`: `/tasks`,
`/run <n|id>` → `startRun(task, 'telegram')`, `/status`, `/runs`, `/approve [all]` / `/deny` →
`settleApproval`, `/answer <text>` or a plain reply → `settleQuestion`, `/cancel`. When exactly
one run is waiting, plain text is the answer, which is what a phone needs. `askApproval` and
`askQuestion` push their prompt to the paired chats, and a run started from Telegram reports its
final status there. Telegram never blocks a run: `notify()` is fire-and-forget and records its own
errors instead of throwing.

### Executor tools (`server.mjs`)

`shell`, `list_files`, `read_file`, `write_file`, `replace_in_file`, `open_url`, `click`,
`type_text`, `key`, `wait`, `screenshot`, `ask_user`, `remember`, `deliver` — plus connector tools
injected per run. `ask_user`, `remember` and `deliver` are defined in `operator.mjs`
(`AGENT_TOOLS`) and handled in `makeExecutor()`: the first pauses the run, the second writes the
agent's memory, the third fills the run's OUTBOX.

| Scope | `shell` runs | Paths | Approval |
| --- | --- | --- | --- |
| `workspace` | Docker sandbox `autohydra-ws-<id>` (image `autohydra-vm:latest`) | `/workspace` rw, `/context/<slug>` ro, realpath-checked | none |
| `machine` | host Git Bash | absolute host paths allowed | shell + writes outside `/workspace` |
| legacy (no agent) | inside the desktop VM | VM filesystem | none |

`open_url` / `click` / `type_text` / `key` / `screenshot` always act on the desktop VM (`wait` is just a sleep).

### Operator (`operator.mjs`) and Codex (`codex.mjs`)

`buildSystemPrompt({scope, workspace, instructions, connectorSummary})` composes the system
prompt: working rules ("one tool call at a time", "do not ask questions, finish and summarize"),
scope paragraph (workspace virtual paths / machine approvals / VM GUI), connector summary, then
`Agent instructions:` — the agent's own text. This is why profile/persona text must be written as
instructions, not as a second system prompt.

- `openAiLoop` — local and OpenAI-compatible endpoints, native `/api/chat` for Ollama with a real
  `num_ctx` (starts at 8k rather than Ollama's 4k default).
- `anthropicLoop` — Messages API, key from `ANTHROPIC_API_KEY` or `secrets.json`.
- `runCodex` — delegates the whole run to the Codex CLI with the VM MCP server attached; Codex is
  the agent, so no chat-completion loop and no API key. Workspace-scope Codex uses Codex's own
  sandbox; machine-scope Codex stays VM-only.

### Providers (`providers.mjs`) and Ollama (`ollama.mjs`)

| Route | Base | Default model | Auth |
| --- | --- | --- | --- |
| `local` | `PLATFORM_MODEL_URL` → `http://127.0.0.1:11434/v1` | `PLATFORM_MODEL` → `qwen3:4b` | none |
| `anthropic` | `ANTHROPIC_BASE_URL` → `https://api.anthropic.com` | `PLATFORM_ANTHROPIC_MODEL` → `claude-sonnet-4-5` | API key |
| `openrouter` | `OPENROUTER_BASE_URL` → `https://openrouter.ai/api/v1` | `PLATFORM_OPENROUTER_MODEL` → `openrouter/auto` | `OPENROUTER_API_KEY` or a saved key |
| `compatible` | saved `settings.compatible.baseUrl`, else `COMPATIBLE_BASE_URL`, else the first `COMPATIBLE_DETECT_URLS` candidate that answers (`http://127.0.0.1:31415/v1` desktop app, then `http://127.0.0.1:3001/v1`) | `PLATFORM_COMPATIBLE_MODEL` → `auto` | `COMPATIBLE_API_KEY` or a saved key (optional) |
| `codex` | Codex CLI | Codex's own | `codex login` |

`openrouter` is bring-your-own: the key comes from `OPENROUTER_API_KEY` or the Models card
(`POST /api/providers/openrouter`, saved in `secrets.json`), is sent only as a bearer token to the
configured base URL, and is redacted from run logs. Runs use the OpenAI-compatible tool loop and
chat uses `/chat/completions`; `GET /models` on that base fills the model list, so any model
id the account can reach works.

`compatible` is the same OpenAI-compatible loop pointed at a base URL the user owns — FreeLLMAPI
(local port 3001 or `https://api.freellmapi.ai/v1`), LM Studio, vLLM, llama.cpp, Groq — with an
optional key (local servers often need none). The URL lives in `settings.compatible.baseUrl`
(`POST /api/providers/compatible`, validated as http/https) and the key in `secrets.json` as
`compatibleKey`; `compatibleBase(store)` is the single place that decides which URL a run uses, so
`listModels`, status, chat and runs never disagree. A missing key is not an error: the endpoint
answers 401 and the run reports it.

FreeLLMAPI ships two local ports and the desktop app is not the documented one: it binds
**31415**, while the self-hosted server defaults to 3001. `detectCompatibleBase(store)` searches
`COMPATIBLE_DETECT_URLS` (default `http://127.0.0.1:31415/v1`, then
`http://127.0.0.1:3001/v1`) with the saved key when no URL is saved, and accepts any answer below
500 — a 401 still proves a router is listening, only the key is missing. The winner is cached 20 s,
`POST /api/providers/compatible {baseUrl}` resets the cache (clearing the URL searches again), and
the boot path starts the search so the first `/api/providers` call already has an answer.
`providerStatus` reports the resolved URL as `compatible.baseUrl` and the user's own value as
`compatible.savedBaseUrl` (`savedCompatibleBase()`); a saved URL or `COMPATIBLE_BASE_URL` always
wins over detection. The Endpoints card edits **savedBaseUrl** only, with a placeholder showing what
is actually in use and an **auto** button that clears it — so a detected URL can never be saved by
accident and silently switch detection off.

The Models tab has a dedicated **FreeLLMAPI** card backed by `GET /api/freellmapi` and
`POST /api/freellmapi/refresh`, both served by `freellmapiInfo()` in `providers.mjs`. It reports the
URL that answered (`source` = `saved` / `env` / `detected` / `default`), which deployment it is
(`target` = `desktop` on 31415, `server` on 3001, `hosted`, or `custom`), key presence without the
key, the latency, and every `{id, owner}` pair from `/v1/models`, grouped by owner and filtered
client-side by `freellmapiFilter`. The card is **read-only**: the address and key live in the
Endpoints card, so there is one saved URL, one key and one detection cache, and `#fl-edit` only
focuses that field. **use** on a row sets the default route to `compatible` with that model.

### Tools (`runtime.mjs`)

`createToolsManager()` owns the other programs around the model routes — FreeLLMAPI, the Codex CLI
and the Claude app — and reports the Ollama version so a newer package can be offered. `status()`
returns `{ winget, installing, items[] }`; each item carries `key`, `name`, `wingetId`, `installed`,
`version`, `latest`, `updateAvailable`, `running`, `exePath` and `installable`. Installed versions
come from one `winget list`, parsed on column gaps and cached 60 s (a refresh runs in the background
while the previous answer is served); FreeLLMAPI also counts as installed when
`findFreeLLMAPI()` finds `%LOCALAPPDATA%\Programs\freellmapi-desktop\FreeLLMAPI.exe` (override with
`FREELLMAPI_EXE`), and `running` means its router answers on 31415 (a 401 counts).

`install(key)` upgrades when the package is already there and installs when it is not, then returns
`{ installed, updated, version, detail, tools }`. The fresh `winget list` row for the package picks
the path:

- **no row at all** — winget never installed it. The Codex CLI comes from OpenAI's own installer, so
  `codex update` runs (`def.selfUpdate`) and the CLI's own version is compared afterwards. A winget
  upgrade can only fail there.
- **a row with no available version** — already the newest build. `hasWingetUpdate()` is false, the
  answer is `{ current: true }` and winget does not run: it prints an available version only when one
  exists, so "nothing newer" is not a failure and must not be reported as one.
- **a running app package** — Windows will not replace Claude while `Claude` runs (`appRunning()`),
  and winget still exits 0 after that failure. The upgrade is refused with a 409 that says to quit
  the app, instead of a mystery "still on 6.28899.2.0".
- **otherwise** `wingetUpgradeWithRetry` / `wingetInstallWithRetry` run, re-probe the real state and
  retry once elevated. An upgrade is judged by the **winget registry** version moving (a running
  Ollama server keeps reporting its old build until it restarts), falling back to `upgradeLanded()`
  when the installed version was unknown, so a no-op upgrade returns 502 instead of "updated".

Both caches (the `winget list` registry and the CLI version) are dropped before every re-probe. `launch('freellmapi')` spawns the
app detached and waits up to 40 s for the port; `stop('freellmapi')` ends `FreeLLMAPI` by process
name and waits for the port to close. Nothing runs on boot. Routes:
`POST /api/runtime/tools/install|launch|stop` with `{key}`, and `GET /api/runtime` now carries
`tools` next to `docker` and `ollama`.

`ollama.mjs` lists models and hardware, recommends a model for the GPU/VRAM, pulls with progress,
and can restart the Ollama server with a different `modelsDir` / `contextLength` (it kills the
tray app's server, which the UI warns about). Restart is refused while a local-model run is active.
`GET /api/ollama` returns `recommendation`, `alternatives` and the full `candidates` ranking; the
advisor renders every installed candidate under **Installed** and every uninstalled catalog entry
under **Library**, filtered client-side by `advisorFilter` (the search box) and limited only by the
catalog itself. The tag box pulls any Ollama model by name through the same `POST /api/ollama/pull`
route, so the catalog is a shortcut, not a gate. Its note counts installed models separately from
the total tags (embeddings and image models are not chat models and are counted as "not
chat-capable").

### Connectors (`connectors.mjs`, `vault.mjs`)

Types: `github`, `linear`, `jira`, `notion`, `gmail`, `gcal`, `rss`, `postgres`, `drive`,
`onedrive`, `mcp`. Credentials are AES-encrypted in `platform/data/connections.enc` with a key
from `PLATFORM_VAULT_KEY`, or — in the packaged app — a random key wrapped by Electron
`safeStorage` in `vault.key.safe`.

Built-in connector tools are strictly read-only (list/search/read). MCP connections can act, so
every MCP tool call requires approval. Gmail, Drive and OneDrive use the user's own OAuth client
with a loopback callback on port 53682; no shared client secret ships with the app. Gmail reads
through the Gmail API (`gmail.readonly`), not IMAP — earlier builds used an app password, so a
Gmail connection created then has to be removed and re-added.

### Host runtime (`runtime.mjs`)

Docker Desktop and the desktop container are controlled from the dashboard's Runtime card.

| Route | Does |
| --- | --- |
| `GET /api/runtime` | docker facts (`installed`, `daemon`, `container {exists, running}`, `version`, `latest`, `updateAvailable`, `phase`, `message`, `error`, `logFile`) plus `ollama.info()` |
| `POST /api/runtime/docker/launch` | starts Docker Desktop if the daemon is down, waits, then `docker start` or `docker run` / `docker build` |
| `POST /api/runtime/docker/install` | `winget install Docker.DockerDesktop` (only from the button) |
| `POST /api/runtime/docker/update` | `winget upgrade Docker.DockerDesktop` behind the button; says it is up to date when winget has nothing newer |
| `POST /api/runtime/ollama/launch` \| `/stop` \| `/install` | `ollama serve`, stop the server + tray app, `winget install Ollama.Ollama` then start |

Launch and install run as one background job; the response is the current status and the UI polls
while `phase` is `checking`, `launching`, `building-image`, `starting-container`, `updating` or
`installing`. `update()` runs the same upgrade as `POST /api/runtime/docker/update`, refuses when
`hasWingetUpdate()` sees nothing newer (phase `installed`, message "up to date") and otherwise
reports the moved registry version.
`GET /api/runtime` caches the docker probe for 3 s so a polling dashboard does not spawn a docker
CLI process every second. Docker Desktop is found at `C:\Program Files\Docker\Docker\Docker Desktop.exe`
(or `DOCKER_EXE`); winget through `findWinget()`, which probes the app-execution alias with
`winget --version` because the alias is invisible to `existsSync`. `wingetInstallWithRetry()`
runs winget once, then asks the caller's `verify()` whether the program is actually there; if not it
retries through `powershell.exe -Command "Start-Process ... -Verb RunAs -Wait -PassThru"`, which
raises the Windows UAC prompt (Docker Desktop needs an administrator install). Success and the card's
message come from that probe (`findDockerDesktop()` / `findDockerCli()`, `findOllamaExe()`), never
from winget's exit code, which is only used as failure detail; a dismissed UAC prompt is reported as
such. Job output goes to
`platform/data/docker.log`. `autoStart()` only runs when `PLATFORM_AUTOSTART_DOCKER` is not `0`
and `PLATFORM_NO_VM` is not `1`; the platform suite disables it.

### Dashboard (`ui.html`)

Single HTML file, no build step, five tabs (Dashboard, Models, Profiles, Options, Connectors).
Polls `/api/state`
every 2 s, `/api/providers` every 15 s, the selected run every 1.5 s, and the VM thumbnail every
4 s, and `/api/runtime` every 15 s (every 2.5 s while Docker or an install is busy). Writes go through `api()`; all interpolated text goes through `esc()`. The New agent modal is
`renderAgentForm()`; save is `saveModal()`. Its Model field is a `<select>` filled by
`syncAgentModelList()` from `providers.providers[route].models`; an agent's saved model is kept as an
"— not detected" option when the route currently reports it (e.g. Ollama stopped), and Codex shows a
single "Codex default" option, and it is the modal's only model control. The Default model card on
the Models tab uses the same select pattern: `syncOptionsModels()` fills `#o-model` from the chosen
route's models, with no chip list underneath. The Profiles tab is a card grid over the same read-only
`state.profiles` (filter `#profile-filter`, cards carry `data-profile-open`); clicking a card opens
`#profile-modal` with the summary, tags, starter goals and defaults, and **Use this profile** calls
`openModal('agent', null, id)`. Nothing is written until Save. The same tab's **Import from StarNet**
card (`#sn-json` paste or `#sn-file`, `#sn-read`, `#sn-list`) posts to `/api/import/starnet` and
opens the New agent form with an agent the backup contained (`useImportedAgent()`); it writes
nothing either. Each agent card also has a **chat**
button (`openChat()`) that opens `#chat-modal`, a dedicated window for that agent's persisted
conversation: bubbles render through `renderChat()`, Enter sends (`sendChat()`), Shift+Enter adds a
line, and **clear** calls `DELETE /api/agents/:id/chat`.
Every workspace card has the same **chat** button (`openWorkspaceChat()`), which opens
`#ws-chat-modal`: the invite chips come from the room's `agents` list (a checkbox per agent,
`saveWorkspaceInvites()` PATCHes the list on every toggle), the transcript renders through
`renderWorkspaceChat()` with one bubble per agent named in `msg-role`, and Send
(`sendWorkspaceChat()`) posts the message and waits for every invited agent to answer.
**clear** calls `DELETE /api/workspaces/:id/chat` and keeps the invite list. An individual
agent chat and a workspace chat are separate stores, so one never changes the other. The agent modal also carries the **Memory**
textarea, a read-only **Session** block (`sessionBlock()`: the last runs plus **clear session**) and
the **Daily tokens** cap; a card with a cap shows `today N / cap`. A run waiting on a brief
renders `questionBlock()` — option buttons plus a free-text box — and both call `answerRun()`, which
posts to `/api/runs/:id/answer`. A run with delivered files shows `outboxBlock()` — name, size,
note and a download link to `/api/files/:runId/outbox/:file`. The **Models** tab holds the whole
model story: the Endpoints card (`#providers`, key fields for Claude, OpenRouter and
OpenAI-compatible plus its base URL), the FreeLLMAPI card (`#fl-hw` router status, `#fl-addr` read-only
address, `#fl-search` + `#fl-list` for the model catalog rendered by `renderFreeLLMAPI()`, `#fl-edit`
which focuses the Endpoints field), the local model advisor with the library browser, the Ollama runtime card and
the Default model card, whose model field is a dropdown (`#o-model`) of the route's models. The
Dashboard's Runtime card (`renderRuntime()`) also lists FreeLLMAPI, Codex CLI and Claude from
`runtimeData.tools.items`, with **Set up** for a missing package, **Update** for an installed one
(`Update to <version>` when winget knows of one, and "already on the latest version" when it does
not), and Launch/Stop for FreeLLMAPI. The Ollama row's Update button posts the same install route,
and Docker has its own **Update Docker** button (`/api/runtime/docker/update`). `runtimeAction()`
re-reads the runtime, provider and Ollama state afterwards. The
FreeLLMAPI card's own **Launch FreeLLMAPI** button (`#fl-launch`) calls the same launch route. The Options tab keeps the Telegram card (token, enable,
paired chat ids,
send test), which renders from `state.telegram`. Native additions belong in this file, using its
existing helpers.

## 4. Desktop shell — `autohydra-vm/desktop/`

`main.mjs`:

- `app.setName('AutoHydra')`, `appId com.autohydra.desktop`, dark theme.
- Packaged: `SERVICE_ROOT = process.resourcesPath`, data `%APPDATA%\AutoHydra\data`, workspaces
  `Documents\AutoHydra\workspaces`, logs `%APPDATA%\AutoHydra\logs`. Dev: `autohydra-vm/platform/data`,
  `autohydra-vm/workspaces`, `desktop/logs`.
- Starts `platform/server.mjs` and `server/server.mjs` with `ELECTRON_RUN_AS_NODE=1`, passing
  `PLATFORM_DATA`, `PLATFORM_WORKSPACES_ROOT` and the wrapped vault key. Reuses already-running
  services on 8790/8791.
- `preload.cjs` exposes `window.autohydra.pickFolder()`; the dashboard uses it for read-only
  context folders, otherwise it falls back to an in-page directory browser.
- `make-shortcut.ps1` writes a Desktop shortcut to the **portable** `dist\AutoHydra.exe`.
- `build/icon.ico` (16–256 px) and `build/icon.png` (1024) are the app icon; `build.win.icon` points
  at the ICO, so the exe, installer and shortcuts all carry the hydra mark.

Packaging (`package.json` `build`): `asar` with `main.mjs`, `preload.cjs`, `package.json`;
`extraResources` copies `../platform` (excluding `data/`), `../server`, and `../platform/node_modules`;
targets `portable` + `nsis`; NSIS is per-user, one-click, creates Desktop + Start Menu shortcuts
named "AutoHydra", `runAfterFinish: false`, `deleteAppDataOnUninstall: false`.

## 5. StarNet import — `platform/starnet-import.mjs`

AutoHydra does not ship or run StarNet any more; a StarNet export is an import source only.
`POST /api/import/starnet {backup}` takes the file text (or an already-parsed object) and returns the
agents it holds — never writing anything.

Two shapes carry agents, and they are read differently:

- **Station backup** (`starnet-station-<date>.json`, `{starnetExport: 1, sections: {...}}`): the
  `sections.roster` rows are `{agentId, name, model, provider, role, hasSystem}`. StarNet never
  puts a system prompt in these (`hasSystem` only says one exists), so the role text becomes
  `Role: …` instructions and the agent is flagged `missingPrompt: true` for the dashboard. The rest
  of `sections` (`dossier`, `connectors`, `settings`, …) is deliberately not walked — those are not
  agents.
- **Anything else** (the live `agent.roster.json`, ad-hoc JSON/JSONL): a generic walk for a
  `name`-like field plus an `instructions`/`systemPrompt`/`prompt`/`persona`/`description` field, or
  a short prompt under an `agents`/`crew`/`staff`/`members`/`roster` key. It skips `messages`,
  `runs`, `history`, `logs`, `usage`, `files` and dedupes by name+prompt.

Both map StarNet's provider to a route (`codex` → `codex`, `ollama` → `local`, `anthropic` →
`anthropic`, `openrouter` → `openrouter`, `openai`/`lmstudio`/`vllm`/`groq` → `compatible`) and
leave an unknown one blank so the form keeps the user's default. The reply is
`{ ok, format: 'station'|'json', count, agents: [{ name, instructions, model, provider, missingPrompt }] }`,
capped at 50 agents and 12 000 characters each; a file with no agents is a 400 that says so. A
`.starnet-recovery.json` is tens to hundreds of MB and cannot be posted (the API caps a body at
1 MB) — use the station backup or the roster file. Nothing is stored: the Profiles tab's **Import
from StarNet** card prefills the New agent form, and saving still goes through `POST /api/agents`.

Checked against the owner's real files on 2026-12-07: the two `starnet-station-*.json` backups each
return 22 roster agents (providers `codex`/`local`/`openrouter`, every one `missingPrompt`), and the
live `agent.roster.json` returns 4 agents (SPECTER, STRATEGIST, WEB DESIGNER, CONTENT MANAGER) with
prompts of 6.9k–7.3k characters and provider `ollama` → `local`. One of those, SPECTER, was then
created for real (workspace scope, `local`/`qwen3:4b`, `dailyTokens` 200k) and a one-shot run took a
screenshot: `run_4eb7545ef1cb` completed, `spendTokensToday` 8901, `runs/run_4eb7545ef1cb/shot-1.png`
109 KB, and the agent's `session.entries` got its goal, `status: completed`, tools `["screenshot"]`
and a one-line summary — the import → agent → run → session path works end to end.

## 6. Tests

| Suite | Command | Kind | Last known |
| --- | --- | --- | --- |
| Platform | `node --test autohydra-vm/platform/test.mjs` | hermetic (fake VM, fake model, fake Claude, fake Telegram) | 26/26 |
| Live smoke | `node autohydra-vm/smoke.mjs` | **live**, drives the VM and Chromium, writes `%TEMP%\autohydra-vm-smoke*.png` | 8/8 |

The platform suite covers the profile catalog (listed, complete, creates no agents), workspace
confinement (including traversal and read-only context), approval gating for machine scope, run
serialization and settings/default inheritance. It also covers agent memory and `remember`, session
continuity (the first run's outcome reaches the next run's system prompt, and the session can be
cleared), the brief pause/answer round trip, the daily token refusal, OUTBOX delivery and its
download route (including an unlisted name and a traversal attempt), the OpenRouter bearer token, the
StarNet backup parser (station roster, nested JSON, JSONL, agent-less), the boot sweep of
unreferenced run files (and its guard: an unreadable store keeps its bytes, loads the previous save
and leaves the run folders alone), the saved-vs-detected compatible URL, the
upgrade verdict, and the Telegram channel end to end (pairing, `/tasks`, `/run`, an approval, a brief
answered by plain text, and an unpaired chat being ignored). Counts above are from the 2026-12-07
run; re-run rather than trusting them.

## 7. Environment variables

| Variable | Used by | Default |
| --- | --- | --- |
| `PLATFORM_PORT` | platform | `8791` |
| `PLATFORM_DATA` | platform | `autohydra-vm/platform/data` |
| `PLATFORM_WORKSPACES_ROOT` | platform | `autohydra-vm/workspaces` |
| `PLATFORM_APPROVAL_TIMEOUT_MS` | platform | `600000` (min 30000) |
| `PLATFORM_VAULT_KEY` | platform/vault | empty → key file / safeStorage |
| `PLATFORM_MODEL_URL` | platform | `http://127.0.0.1:11434/v1` |
| `PLATFORM_MODEL` | platform | `qwen3:4b` |
| `PLATFORM_ANTHROPIC_MODEL` | platform | `claude-sonnet-4-5` |
| `PLATFORM_DISABLE_SCHEDULER` | platform | unset (scheduler on) |
| `PLATFORM_SANDBOX_IMAGE` | workspace sandbox | `autohydra-vm:latest` |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | platform | unset / `https://api.anthropic.com` |
| `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL` | platform | unset / `https://openrouter.ai/api/v1` |
| `PLATFORM_OPENROUTER_MODEL` | platform | `openrouter/auto` |
| `COMPATIBLE_BASE_URL` | platform | unset (overrides detection; a saved base URL still wins) |
| `COMPATIBLE_DETECT_URLS` | platform | `http://127.0.0.1:31415/v1,http://127.0.0.1:3001/v1` (comma list, used when nothing is saved) |
| `COMPATIBLE_API_KEY` | platform | unset (saved key in `secrets.json` otherwise) |
| `PLATFORM_COMPATIBLE_MODEL` | platform | `auto` |
| `TELEGRAM_BOT_TOKEN` | platform/telegram | unset (saved key in `secrets.json` otherwise) |
| `TELEGRAM_API_BASE` | platform/telegram | `https://api.telegram.org` (tests point it at a fake) |
| `TELEGRAM_POLL_TIMEOUT_SECONDS` | platform/telegram | `25` (`0` for tests) |
| `PLATFORM_DISABLE_TELEGRAM` | platform | unset (boot start allowed) |
| `VM_API_URL` | platform, MCP | `http://127.0.0.1:8790` |
| `VM_CONTAINER`, `VM_API_PORT`, `VM_NOVNC_URL` | VM control API | `autohydra-vm`, `8790`, `http://127.0.0.1:6080` |
| `AUTOHYDRA_ROOT` | desktop shell (dev) | `../..` from `desktop/` |


## 8. Known quirks and traps

- **A corrupt store used to cost everything twice.** `store.mjs` dropped an unparseable
  `platform.json` silently, boot's migration save then overwrote it, and `pruneRunFiles()` deleted
  every `runs/<id>/` folder because the empty store referenced none — screenshots and delivered
  files included. Now the bytes are kept as `platform.json.corrupt-<stamp>`, the last good save
  (`platform.json.prev`) is loaded, the sweep is skipped for that session, and the dashboard says so.
  Never make the sweep trust a store it could not read, and never write over an unreadable one.
- **Health endpoints differ.** Platform: `GET /api/state` (no `/api/health`). VM API:
  `GET /health`. A 404 on the other one is expected.
- **Install folder is not the product name.** The NSIS install lands in
  `%LOCALAPPDATA%\Programs\autohydra-desktop` (from package `name`), while shortcuts and the Apps
  entry say "AutoHydra 0.3.0".
- **Two shortcuts, two targets.** The Desktop shortcut from `make-shortcut.ps1` (and
  `build-desktop.cmd`) points at the portable `dist\AutoHydra.exe`, not the installed copy. Running
  the build repoints it. Prefer the Start Menu shortcut when testing the installed build.
- **`| tail` hides failures.** In Git Bash `$?` after a pipeline is `tail`'s. Redirect output and
  check the status directly.
- **Stale X lock.** Docker restarts can leave `/tmp/.X1-lock`; `entrypoint.sh` clears it. Rebuild
  only if the desktop still fails to start.
- **Ollama flashing console windows.** `ollama.exe` is a console program. Spawning it with
  `detached: true` gives it `DETACHED_PROCESS`, so Windows allocates a *fresh* console that Windows
  Terminal shows as a flashing window — and every device probe (`ollama gpu-discover`,
  `llama-server --list-devices`) adds another. On Windows `spawnServer()` therefore starts it via a
  short-lived hidden PowerShell (`Start-Process -WindowStyle Hidden`, output to `ollama.log`), which
  keeps the console invisible and still outlives AutoHydra. Do not "simplify" it back to a detached
  spawn.
- **`platform/data/` is not packaged** but `platform/node_modules/` is copied separately — a new
  runtime dependency needs both `npm install` locally and a rebuild.
- **Codex agent scope.** `codex` workspace agents run under Codex's own sandbox; machine-scope
  Codex is VM-only by design, not a bug.
- **Approval timeout kills the run.** After 10 minutes an approval request is denied and the run
  continues/finishes with a denial, rather than hanging forever.
- **Restart recovery.** In-flight runs always become `failed` on restart; there is no resume. An
  agent's session still tells the next run what the interrupted one was doing.
- **A session is a summary, not a transcript.** The next run sees the last six runs' goal, outcome,
  tools and result line; the step log stays on the run. Editing an agent does not clear its session —
  only `DELETE /api/agents/:id/session` does.
- **The run card is re-rendered every 1.5 s.** Anything a person types into it (the brief answer
  box) has to live in module state and be restored after the rebuild, or the poll wipes it.
- **Desktop is not a security boundary.** Shared kernel, `--no-sandbox` Chromium, network access.
- **The old workspace** `C:\Users\hunsi\Desktop\Starnet Test Freebuff` was a fallback copy of the
  StarNet-era tree. It was deleted on request together with the pre-rename backup archive; git
  history and these three docs are the record.

## 9. Version control

The repository is `github.com/MadeBySaints/AutoHydra` (private). `main` holds the initial import
of the 0.1.0 workspace; feature work goes on branches (`feature/agent-profiles` added the profile
catalog). `.gitignore` excludes `platform/data/`, `workspaces/`, `desktop/dist/`, `desktop/logs/`,
`node_modules/`, `.freebuff/`, `AutoHydra.lnk` and every `.env`; never `git add -f`
one of those. `.gitattributes` keeps `*.sh` at LF so the Docker entrypoint survives a fresh
clone on Windows.

Superseded artifacts are deleted rather than kept: each build replaces `dist/`, the installer
replaces the installed copy, and `win-unpacked/` is only a `npm run pack` by-product. Git history
is the record of what used to exist (rule **R15** in `agents.md`). Merged branches are deleted
after merge; only `main` and branches with open work should exist.

## 10. Doc maintenance

This file, `index.md` and `agents.md` are the project's memory (rule **R1** in `agents.md`).
When you change a mechanism, endpoint, schema, env var or workaround described above, update the
matching section here in the same run, then check that `index.md` still points at the right place.

## 11. Work tracking — BoardHydra

The owner tracks each run on the **AutoHydra** board at <https://boardhydra.com> (board id
`0d09b4a77b9c2a0fc7f932d4`, in the *BoardHydra Team* workspace, connected to this GitHub repo, so
pushed commits pin themselves). It is a reporting surface only: nothing in `platform/` talks to
it, and no board key or token is stored in this repository (rule **R16** in `agents.md`).

Layout, in order: **To Do → Doing → Review → Waiting on you → Blocked → Done**. Labels: *Priority*
(#ff5d6c), *Idea* (#b265ff), *Blocked* (#ff9a3a), *release* (#4fd27a), *docs* (#3f9bff), *needs
owner*, *shipped* (purple) and *agent* (green). Cards carry a `desc` that says what done means, so a
card can be judged without the chat log. *Waiting on you* holds what only the owner can do (open the
app, make a decision); *Blocked* holds work that cannot proceed yet.

**Card tags.** BoardHydra derives a card's tag as `bh-` + the last 8 characters of the card id —
the app computes `'bh-' + id.slice(-8)`, so it is not a separate stored field; it is shown in the
card's GitHub section. A commit whose message mentions the tag is pinned to that card, which is why
commit messages list the tags they finish.

**API.** Reads: `GET /api/v1/boards`, `GET /api/v1/me` with `Authorization: Bearer <bh_live_…>`.
Writes are only partly public: `POST /api/v1/boards/:id/lists` and `…/labels` exist, but cards are
not exposed there yet. Use the signed-in browser session for the rest — `GET /api/boards/:id`
returns `{board, lists, labels, cards, fields, members, …}`, `POST /api/boards/:id/cards
{name, idList, desc}`, `POST /api/boards/:id/lists {name}`, `POST /api/boards/:id/labels
{name, color}`, and `PATCH /api/cards/:id {idList | idLabels | closed | pinned | name | desc}`.
The owner said the public API is being expanded after 2026-12-08; move writes onto it when it
lands and keep the browser for whatever it still does not cover.

**Loop.** Create the run's cards up front, keep the working one in **Doing**, move it to **Review**
once the test or build passes, move it to **Done** after the merge and install, and put each card's
`bh-` tag into the commit that finishes it. `POST /api/boards/:id/cards` and `PATCH /api/cards/:id`
both take `checklists: [{name, checkItems: [{name, state: 'incomplete'|'complete'}]}]`, so a card can
carry the steps it is made of instead of a prose description alone.

**Finishing a card.** The **Mark complete** button is `PATCH /api/cards/:id {dueComplete: true}`
(`dueComplete`, not `closed`). The board's rule **Completed → Done** (trigger `card_completed`,
actions `move_to_list` → Done and `remove_all_labels`) then moves the card and clears its labels, so
a finished card stays visible in **Done**.

**Closing a card archives it.** `closed: true` is not "this is done": the card leaves the board
(`GET /api/boards/:id` returns no cards for it) and only `/api/boards/:id/archive` still lists it,
so a run that closes its cards leaves the board looking untouched. Close or archive only when the
owner says so. The **To Do** list doubles as the backlog of known next steps, so the board survives
between runs as the project's working memory.

**Look and automations.** `PATCH /api/boards/:id` takes `desc`, `background`, `accent` and
`chipStyle`. The board was styled on 2026-12-07: accent `#29f0ff`, background `scales` (Hydra scales),
chip style `spectrum`; lists are `carbon` (To Do), `ember` (Doing), `aurora` (Review), `sakura`
(Waiting on you), `obsidian` (Blocked) and `gold` (Done). The owner's own panel and top bar use
*Hydra scales* with a `#5ee0ff` open-arrow.

Gotchas learnt setting it: `accent` has to be one of the board's own swatches — an arbitrary hex
answers `403 unlock that board color in the Shop first`; a list style is the bare name (`ember`) and
`ls-ember` is `403 unknown style`; and the account-wide chrome is not board state — the top bar is
`PUT /api/me/topbar`, the chip is `POST /api/me/equip`, and the sidebar/arrow live behind the panel
dialog. `GET /api/boards/:id/automations` lists the rules with `trigger`, `actions`, `enabled`,
`runCount` and `lastRunAt`.

Four rules are active (2026-12-07). Two came from the owner and two from the agent side:

| Rule | Trigger | Actions |
| --- | --- | --- |
| Completed → Done | `card_completed` | `move_to_list` Done (top), `remove_all_labels` |
| Done means complete | `card_moved` into Done | `mark_complete`, `complete_checklist` |
| Reopen → back to start | `card_uncompleted` | `move_to_list` To Do |
| Commit pinned → shipped | `commit_pinned` | `add_label` *shipped* |

Deleting a card needs two steps: `DELETE /api/cards/:id` answers `409 "that card isn't archived;
archive it first (set closed to true)"`, so a throwaway card is `PATCH {closed:true}` and then
`DELETE`. `POST /api/boards/:id/automations` takes `{name, trigger:{type,…}, actions:[…], enabled}`
and answers `400 {error:"unknown trigger"}` for a name it does not know — the quick-start buttons in the
Automation tab are the safe way to discover new ones. Rules a rule triggers only run when the rule
opts into chaining, and the UI caps chains at three steps, so *Done means complete* does not re-fire
*Completed → Done*.
