# Agent Lives v1 — design and build contract

Status: **built on `feat/agent-lives` (2026-12-23), installed as 0.52.0 on 2026-12-24**; not
merged to `main`. Checked with a real local model and in the installed window on 2026-12-24
(see the end of this file). This is the acting layer proposed in `docs/handoff.md` §8. Watch /
Agent Life (`office-life*.mjs`) stays cosmetic and unchanged. Agent Lives gives one agent its own goals, memories, journal and scheduled runs, using
the normal gated run pipeline.

## Product rules

- Opt-in per agent: `enabled` defaults to `false`. Nothing runs until the owner turns it on.
- Data lives in `platform/data/lives/<agentId>.json`, one file per agent. It is not in
  `platform.json`, not in `/api/state`, not in an agent backup, not in the platform export and
  not in any prompt except the agent's own life prompt for its own life run.
- A due goal creates a hidden `oneshot` task (`task.oneshot = true`, `enabled: false`,
  `everyMinutes: 0`) and starts a normal run through `startRun(task, 'life', leash, null, { life })`.
  The run is visible in Activity; the task card is not.
- Life runs use the agent's own model, scope, skills and permissions. There is no second tool
  loop and no new executor.
- Modes:
  - `draft` (default) — no automatic runs. The owner may press **Run now**.
  - `assist` — due goals start automatically. Approval prompts work as usual.
  - `autonomous` — due goals start automatically. Tools listed in `allowedTools` skip ordinary
    Ask-me and taint approvals for life runs. `Never` (`block`) permissions and the danger policy
    (`guard.mjs`: payment, database, secrets, system) still refuse or ask. `ask_user` is unchanged.
    Auto-approved allowlisted calls are capped by `budgets.dailyOutbound`.
- Gates for automatic runs: global automation switch on, emergency stop off, agent life enabled
  and not paused, mode not `draft`, not in quiet hours, backoff not active, under `dailyRuns`
  and `dailyTokens`, no live or queued run for this agent.
- One run per agent at a time. A new day resets usage counters (UTC `YYYY-MM-DD`, same as Watch).
- Backoff: a `failed` or `capped` life run increments `backoff.failures` (15 min, 1 h, then 4 h)
  and pushes `nextRunAt` out. After 3 consecutive failures the life record is set to `paused: true`
  with a journal line; the owner resumes it. `cancelled` runs do not count as failures.
- The emergency stop cancels a live run through the existing path and stops the scheduler.
- Deleting an agent deletes its life file. Boot prune removes life files for agents that no longer
  exist (skipped after a degraded-store recovery, like the map/life prune).
- No new port, no new key, loopback only.

## Record, version 1

```json
{
  "version": 1,
  "agentId": "agent_x",
  "enabled": false,
  "paused": false,
  "mode": "draft",
  "bio": "",
  "goals": [
    { "id": "goal_…", "title": "", "cadenceMinutes": 240, "enabled": true,
      "lastRunAt": "", "lastRunId": "", "nextRunAt": "" }
  ],
  "memories": [ { "id": "mem_…", "text": "", "at": "" } ],
  "journal": [ { "at": "", "text": "", "goalId": "", "runId": "" } ],
  "allowedTools": [],
  "quietHours": { "start": "", "end": "" },
  "budgets": { "dailyRuns": 6, "dailyTokens": 50000, "dailyOutbound": 10 },
  "usage": { "day": "", "runs": 0, "tokens": 0, "outbound": 0 },
  "backoff": { "failures": 0, "nextAt": "" },
  "lastRunAt": "",
  "lastRunId": "",
  "updatedAt": ""
}
```

### Bounds (strict on PUT, forgiving on read)

| Field | Rule |
| --- | --- |
| `enabled`, `paused` | boolean, default `false` |
| `mode` | `draft`, `assist` or `autonomous`; default `draft` |
| `bio` | text, trimmed, ≤ 400 characters |
| `goals` | ≤ 10. `title` 1–120 chars, `cadenceMinutes` integer 60–1440, `enabled` boolean default true |
| `goal.id` | server-owned; an existing `goal_…` id keeps its `lastRunAt`, `lastRunId`, `nextRunAt`; a new or unknown id gets a new id |
| `memories` | ≤ 40 entries, each `text` 1–240 chars, 8000 chars in total. `at` server-owned (now for new) |
| `journal` | server-owned, read-only from a client; ≤ 200 entries, each text ≤ 280 chars; oldest dropped |
| `allowedTools` | ≤ 24 unique names, each `/^[a-z0-9_]{1,64}$/` |
| `quietHours` | `start` and `end` both empty, or both `HH:MM` (24 h, local time). `start === end` means off. Overnight wraps |
| `budgets.dailyRuns` | integer 1–48, default 6 |
| `budgets.dailyTokens` | integer 1000–500000, default 50000 |
| `budgets.dailyOutbound` | integer 0–100, default 10 (0 = no allowlisted auto-approvals) |
| `usage` | server-owned `{day, runs, tokens, outbound}`; stale `day` counts as zero |
| `backoff` | server-owned `{failures 0–3, nextAt ISO or ""}` |
| `lastRunAt`, `lastRunId`, `updatedAt` | server-owned |

Unknown fields are dropped. Text is stripped of control characters and collapsed whitespace.
PUT merges editable fields: an omitted field keeps its current value. A bad value is a 400 with a
short sentence that names the field (example: `Agent life goals[2].cadenceMinutes must be an
integer from 60 to 1440.`).

## Store module: `autohydra-vm/platform/agent-lives.mjs`

No imports from `server.mjs` or `operator.mjs`. Node built-ins only. ESM.

```js
createAgentLivesStore({ dir, agentExists = () => true, now = () => new Date().toISOString(), newId })
```

- `read(agentId)` → `{ exists, life }`. Missing file → default record, `exists: false`. Invalid id
  → 400. Unreadable JSON or `version !== 1` → copy the file to `<agentId>.json.corrupt-<stamp>`
  (an existing copy with the same bytes is reused, so polling never piles up copies), then throw
  an Error with `status: 500` whose message starts `Agent life data is unreadable`. Never
  silently reset or overwrite.
- `save(agentId, body)` → `{ life }`. Strict validation above. Atomic write: `.tmp`, copy current
  to `.prev`, rename. Creates the directory lazily.
- `remove(agentId)` → deletes `<id>.json` (and `.prev` / `.tmp` when present), returns `{ ok: true }`.
- `prune(knownIds)` → removes `<id>.json`, `.prev` and `.tmp` for ids not in `knownIds`
  (`Set` or array). Leaves `.corrupt-*` copies. Returns the count.
- `note(agentId, { text, remember = '', goalId = '', runId = '', at })` → appends one journal entry
  (text cleaned; empty after cleaning → 400 `note`; truncated to 280) and, when `remember` has
  text, adds one memory (truncated to 240; skip an exact duplicate; drop oldest until ≤ 40 entries
  and ≤ 8000 chars). Returns `{ life, entry, remembered }`. With no life file (the owner cleared
  the life) → 409 `Agent Lives is not set up for this agent.`; a cleared life is never recreated.
- `recordRun(agentId, { runId, goalId, status, tokens = 0, summary = '', at })` → updates the
  matching goal (`lastRunAt`, `lastRunId`, `nextRunAt`), `usage.runs + 1`,
  `usage.tokens += tokens`, backoff and auto-pause as described above, `lastRunAt`,
  `lastRunId`, `updatedAt`, and appends journal lines:
  - `completed`: `Finished “<title>”` plus `: <summary>` when a summary line is given;
  - `failed` / `capped`: `“<title>” <status>` plus `: <summary>` when given;
  - `cancelled`: `“<title>” was stopped.`;
  - third consecutive failure: `Paused after 3 failed runs. Check the run log, then turn Agent
    Lives back on.`
  Returns `{ life }`, or `{ life: null, skipped: true }` when no life file exists (a cleared life
  is never recreated).
- `useOutbound(agentId, { at } = {})` → with no life file returns `{ ok: false }` (creates
  nothing). Otherwise rolls the usage day, if `usage.outbound >= budgets.dailyOutbound` returns
  `{ ok: false }`; otherwise increments `usage.outbound`, saves and returns `{ ok: true }`.
- `setPaused(agentId, paused)` → server-owned pause switch for auto-pause/manual resume; returns `{ life }`.

Pure helpers exported from the same module:

- `AGENT_LIFE_MODES = ['draft', 'assist', 'autonomous']`
- `AGENT_LIFE_LIMITS` (the table above as numbers)
- `defaultAgentLife(agentId)`
- `inQuietHours(quietHours, date = new Date())` → boolean (local time)
- `effectiveUsage(life, date = new Date())` → usage counters for today's UTC day
- `canAutoRun(life, nowMs, { autoEnabled = true, stopped = false } = {})` → `{ ok, reason }`,
  reasons in this order: `stopped`, `switch`, `disabled`, `paused`, `draft`, `backoff`, `quiet`,
  `runs-budget`, `tokens-budget`.
- `nextDueGoal(life, nowMs)` → the due enabled goal (earliest due time, then goal order) or `null`.
  Due time: no `lastRunAt` → now; else `nextRunAt` when valid, else `lastRunAt + cadenceMinutes`.
- `goalById(life, id)` → goal or `null`.
- `lifeToolAllowed(life, name)` → `mode === 'autonomous'` and `allowedTools` includes `name`.
- `lifePrompt(life, goal, { nowMs } = {})` → `{ system, goal }` strings:
  - `system` = a bounded block (≤ 6000 chars) that says this is the agent's own life run and not an
    owner task, lists the bio, the goals (title only), the memories (newest that fit) and the last
    12 journal lines, and tells the agent to call `journal_note` once with a short line before it
    finishes. It never contains instructions, secrets, session, task or run output.
  - `goal` = the hidden task goal: `This is your own Agent Lives run for your goal: “<title>”. …`
    telling the agent to take one small useful step with its own tools, journal it, and reply with
    a short summary.

## Operator change: `autohydra-vm/platform/operator.mjs`

- Export `JOURNAL_NOTE_TOOL` (function name `journal_note`, required `note` ≤ 280, optional
  `remember` ≤ 240). It is **not** added to `TOOLS` or to any skill station.
- Export `toolsForRun(scope, skills = null, custom = [], extraTools = [], life = '')`: the same
  list `runAgent()` builds; when `life` has text it appends `JOURNAL_NOTE_TOOL` (no skill needed).
- `runAgent({ ..., life = '' })` uses `toolsForRun(...)` and passes `life` to `buildSystemPrompt`.
- `buildSystemPrompt({ ..., life = '' })` appends a non-empty `life` block after the agent
  instructions and before `VERDICT_RULE`.
- `runAgent`'s existing rule for `extraTools` (connector tools need the `connectors` skill) stays.

## Server wiring: `autohydra-vm/platform/server.mjs`

- `LIVES_DIR = path.join(DATA, 'lives')`; one store instance. Boot prune unless `storeRecovery`.
- Routes (all behind the existing loopback + token gate):
  - `GET /api/lives` → `{ ok: true, lives: [{ ...life, running, activeRunId }] }` for every agent
    that has a life file, in `store.data.agents` order. `running` is true when a `life` run for
    that agent is active or queued.
  - `GET /api/agents/:id/life` → `{ ok: true, exists, life, running, activeRunId }`; 404 unknown
    agent.
  - `PUT /api/agents/:id/life` → `{ ok: true, life }`; body is the editable fields above.
  - `DELETE /api/agents/:id/life` → `{ ok: true }` (agent, tasks and runs untouched).
  - `POST /api/agents/:id/life/run` → body `{ goalId? }`; starts one manual life run and returns
    `{ ok: true, run, life }`. 404 unknown agent; 409 when life is disabled or paused, no enabled
    goal exists, or the agent is already busy; 400 for an unknown `goalId`. The manual run is
    owner-present like `manual`: the emergency stop and the automation switch do not block it,
    but every approval still applies.
- `DELETE /api/agents/:id` also removes that agent's life file.
- `/api/state.vm.url` = `VM_API` (no token), for the dashboard's machine links and screenshots.
- `startRun(task, trigger, leash, chain, meta)`:
  - `run.life = { agentId, goalId, goalTitle, manual }` when `trigger === 'life'` and `meta.life`.
  - Emergency stop: refuses every trigger except `manual`, `chat`, and a manual `life` run.
  - Automation switch off: refuses `schedule`, `chain`, and an **automatic** `life` run.
- Manual/auto start helper: create the hidden oneshot task with `validTask({ name, goal, agentId })`,
  set `oneshot: true`, `enabled: false`, `everyMinutes: 0`; goal from `lifePrompt(life, goal).goal`;
  leash `{ minutes: 15, tokens: remainingDailyTokens }`. Roll back the task if `startRun` throws.
- Scheduler: one 15 s timer (or inside the existing Watch timer callback, scheduler-enabled only).
  For each agent: skip if stopped, switch off, busy (active or queued run), or a life file is
  unreadable (log once, skip); `canAutoRun`; `nextDueGoal`; then start. Never start a second run
  for the same agent. Log one line per life run start.
- `launchRun`: for a `life` run, read the life record + goal, pass `life: system` to `runAgent`,
  use the goal from the task. `resolveConfig` is unchanged.
- `makeExecutor`: add `case 'journal_note'` → `livesStore.note(cfg.agentId, { text: args.note,
  remember: args.remember, goalId: run.life?.goalId || '', runId: run.id })`; refuse when the run
  has no agent. Returns `{ ok: true, journal: entry.text, remembered }`; errors return
  `{ ok: false, error }`.
- `permissionChecksFor`: `journal_note` → the existing `memory_write` action with
  `taintApplies: true`.
- `gatePermission`: for a `life` run whose agent life is `autonomous`, when the decision is `ask`
  and the reason is not `danger`, and `lifeToolAllowed(life, name)` is true: call
  `livesStore.useOutbound(agentId)`; when it returns `{ ok: false }`, refuse with
  `Agent Lives daily outbound limit reached…`; otherwise allow the call. `block` and danger
  prompts are never bypassed.
- `finishRun`: for `run.trigger === 'life' && run.life?.agentId`, call `livesStore.recordRun(...)`
  with status, tokens (`run.usage?.total_tokens` or equivalent), a one-line redacted summary
  (first line of `run.output`, or `run.error`, ≤ 200 chars) and `at: run.endedAt`. One-shot task
  removal already happens in `finishRun`.
- Runs keep trigger `life`; the Activity view shows it like any other trigger.

## UI contract: `ui.html` (Office → Watch)

- New collapsible card in `#view-watch`, **Agent Lives** (`#watch-lives-card`):
  - agent picker (`#life-agent`, every agent in the store), status line (`#life-status`),
    enabled checkbox (`#life-enabled`), mode select (`#life-mode` with hints), bio textarea
    (`#life-bio`), quiet hours inputs (`#life-quiet-start`, `#life-quiet-end`), budgets
    (`#life-budget-runs`, `#life-budget-tokens`, `#life-budget-outbound`), allowed tools input
    (`#life-allowed-tools`, comma-separated), goals editor (title, cadence minutes, enabled,
    add/remove), memories editor (add/remove), read-only journal list, Save (`#life-save`),
    Run now (`#life-run`), Clear life (`#life-clear`).
  - Loads `GET /api/lives` when Watch opens and when the agent changes; Save sends
    `PUT /api/agents/:id/life`; Run now sends `POST /api/agents/:id/life/run`; Clear sends
    `DELETE /api/agents/:id/life` after a confirm. Toast on success or error; escape every
    interpolated string with `esc()`. Show the real active run id/status when present.
- Fix the hard-coded VM URL: read `state.vm.url` (fallback `http://127.0.0.1:8790`) and update
  `vmBase`, the header desktop link, `#machine-link` and `#screen-open` when state refreshes.

## Tests

- `agent-lives.test.mjs` (21 tests): defaults; strict PUT errors naming fields; goal/memory/journal
  caps; unknown fields dropped; atomic save + `.prev`; corrupt copy + 500 and reuse of a copy for
  unchanged bytes; cleared life stays cleared; prune; `note` add/dedupe/trim; `recordRun` usage/day
  rollover, backoff, auto-pause after 3, completed resets backoff; `canAutoRun` reasons;
  `nextDueGoal`; quiet hours incl. overnight; `lifeToolAllowed`; `lifePrompt` bounds and that it
  never contains instruction-like fields.
- `operator-life.test.mjs`: tool list only adds `journal_note` with a life block; prompt contains
  the life block before the verdict rule.
- `agent-lives-api.test.mjs`: spawns `server.mjs` with a temp `PLATFORM_DATA`, token auth file and
  a fake OpenAI-compatible model server; covers GET/PUT/DELETE life, `/api/lives`, manual run with
  `journal_note`, the autonomous allowlist vs waiting approval, `/api/state` having no life data,
  hidden task cleanup, and that a life run leaves the work session, stats, XP and work token
  spend untouched. Runs with `PLATFORM_DISABLE_SCHEDULER=1`.
- `agent-lives-scheduler-api.test.mjs`: the same temp-server fixture with the scheduler **on**
  (`PLATFORM_DISABLE_SCHEDULER=''`); an `assist` goal starts by itself on the 15 s tick, finishes
  with `life.manual: false`, writes its journal and leaves work stats/XP/session/token spend
  alone, while a `draft` life on the same server never starts a run (about 15 s).
- Existing suites stay green (`*_test.mjs` / `*.test.mjs` + `test.mjs`).

## Explicitly not in v1

- No email connector (P3), no public diary/persona (P4), no hosted-provider life runs, no
  multi-agent life tasks, no changes to Watch conversations or `office-life*.mjs`.

## Implementation notes (2026-12-23)

Verified in source on `feat/agent-lives` with the offline suite:
`PLATFORM_AUTOSTART_DOCKER=0 node --test autohydra-vm/platform/*.test.mjs autohydra-vm/platform/test.mjs`
→ **422/422 pass** (about 112 s), plus `node --check` on every changed `.mjs`. A read-only
independent audit re-ran the suite (420/420 at that time) and reproduced the corrupt-copy growth
fixed below.

- Files added: `agent-lives.mjs` (+ `agent-lives.test.mjs`, 21 tests), `operator-life.test.mjs`
  (9 tests), `agent-lives-api.test.mjs` (1 API test with a fake OpenAI-compatible model),
  `agent-lives-scheduler-api.test.mjs` (1 scheduler test with the 15 s timer on),
  `security-hardening.test.mjs` (5 tests), `secret-guard.mjs`; `operator.mjs` gained
  `JOURNAL_NOTE_TOOL`, `toolsForRun()` and the `life` prompt block; `ui.html` gained
  `#watch-lives-card` and reads `state.vm.url`; `server.mjs` gained the routes, the `life`
  trigger, `livesTick()`, `journal_note`, the allowlist gate and `finishRun` recording;
  `telegram.mjs`, `mcp/server.mjs`, `mcp-client.mjs`, `connectors.mjs` and `workspaces.mjs` got
  the 2026-12-23 security fixes.
- Decisions taken where the contract was open:
  - Life runs are refused for `codex` and `opencode` agents (409): `Agent Lives needs a tool-loop
    route (local, Claude, OpenRouter or OpenAI-compatible); this agent runs its own CLI.` All
    other routes go through `runAgent()`.
  - A manual **Run now** works in `draft` mode and while the emergency stop or automation switch
    is off (owner present), but not while the life is disabled or paused, and it still respects
    every approval and the one-run-per-agent rule. Automatic runs obey the switch, the stop,
    quiet hours, backoff and both daily budgets.
  - `dailyOutbound` counts each allowlisted call that skipped an Ask-me or taint prompt; it does
    not count calls that were already `auto` by permission.
  - A life run is the agent's own time and never touches the work record: `finishRun()` calls
    `updateAgentSession()` only when `run.trigger !== 'life'`, so a life run pays no work XP, adds
    no lifetime work stats and adds no `agent.session` entry (its record is the life file and the
    run log). `agentTokensToday()` ignores life runs, so the agent's work `dailyTokens` cap and
    `spendTokensToday` are work-only, and the work cap check in `startRun()` is skipped for trigger
    `life` (a life run is limited by its own daily token budget and the 15-minute leash). The
    verdict self-check still runs. Watch's cosmetic rule is unchanged.
  - `/api/lives` returns every agent with a life file; `GET /api/agents/:id/life` returns
    `{ exists, life, running, activeRunId }`. `/api/state.vm.url` carries the VM API base URL for
    the dashboard's desktop links and screenshots.
- Fixes from the audit round (all covered by tests above):
  - `setAside()` reuses an existing `.corrupt-*` copy that holds the same bytes, so polling a bad
    life file no longer adds ~16 copies a minute; changed bad bytes get one new copy.
  - A cleared life stays cleared: `note()` throws 409, `recordRun()` returns `{ life: null,
    skipped: true }` and `useOutbound()` returns `{ ok: false }` when no life file exists; only
    `save()` creates a record.
  - `livesTick()` skips Codex/OpenCode agents, and a start that fails for a reason other than
    busy waits 15 minutes (`livesBlockedUntil`, in memory; an owner PUT clears it) before the tick
    tries that agent again. Deleting an agent ignores hidden one-shot tasks (`!t.oneshot`) in its
    task check.
- Not checked on 2026-12-23: a real local model, a browser pass over the Watch card, the
  installed/packaged app (no `npm run dist` or silent install was run for that branch), and the
  P3 email connector / P4 public diary, which are not built.

## Install and live test (2026-12-24)

- `npm run dist` exit 0; `AutoHydra-Setup-0.52.0.exe /S` exit 0 (AutoHydra was closed); shortcuts
  rewritten; `AutoHydra.exe` version 0.52.0. Installed `resources/platform/ui.html`, `server.mjs`,
  `agent-lives.mjs`, `operator.mjs` and `resources/mcp/server.mjs` hash-match source; `diff -rq`
  shows only empty folders differ (pack `Textures` folders and a stray nested `autohydra-vm`
  tree in source).
- App launched from the installed copy: `app.log` shows `services ready` and `dashboard loaded`,
  `service-ports.json` has vm 8790 / platform 8791, platform answers 401 without a token. The
  Watch → Agent Lives card was opened in the installed window and shows the agent picker, mode,
  bio, goals, memories, allowed tools, quiet hours, budgets, Save / Run now / Clear life and the
  read-only journal.
- Real local model runs on the installed payload with a temp store and llama.cpp (Qwen4-35B on
  `127.0.0.1:8080/v1`):
  - `assist`: the 15 s tick started the run by itself (`life.manual: false`); the model called
    `write_file` (non-error step; its summary says it saved a journal file in its workspace) and
    `journal_note`, finished `completed`, wrote the journal line plus the finish line and one
    memory, used 8335 tokens. Work stats, XP, session entry and work token spend stayed at 0; the
    hidden task was gone; `/api/state` and the agent record had no life data.
  - `autonomous` manual run: the model called `write_file` (permission `ask`, allowlisted),
    `read_file` and `journal_note`; `hello.txt` was written with `hello`; `usage.outbound` was 1.
- Still not checked: hosted-provider life runs, multi-day budget rollover on a live server, and
  the P3/P4 features, which are not built. `docs/screenshots/watch.png` still predates the card.
