# AutoHydra Skills plan — a downloadable, extensible skill library

**Status:** phases 1–5 **merged** into `main` (`733e963`, PR #58) and 0.40.0 built and installed on
this machine (2026-12-13). The `autohydra-addons/skills/` catalog is merged too (that repository's
PR #1), so the library loads from the published catalog.
**Target:** 0.40.0.
**Date:** 2026-12-13.
**Owner:** you.
**Base branch:** `feature/skills-library`, cut from whichever branch carries `catalog-fetcher.mjs`
(`feature/prefabs-backend`, or `main` once the scripts and prefabs work is merged). The current
feature branches (`feature/scripts-backend`, `feature/prefabs-*`) are not on `main` yet, so this
order matters: **do not start phase 1 before `catalog-fetcher.mjs`, `scripts.mjs` and
`script-library.mjs` are on the base.** If `skill-library.mjs` is written against today's `main`
alone, it will grow a second copy of the fetch/cache code and R8/R14 both fail.

## 0. The request, saved verbatim

```text
I want to add to the plan that skills should be downloadable and extensible. instead of all of them
just residing on the app, lets plan to keep what we have, and add to the addons library on github,
new skills that can be downloaded right in the app. just like we did with profiles scripts and
prefabs.

Same three-tier split Scripts already uses: Built-in (today's fixed ~20 entries, unchanged),
Library (downloaded from autohydra-addons/skills/, the 4th subfolder alongside
profiles/scripts/prefabs), and User (a human assembles their own named bundle by ticking existing
tool names — no file, no code, just checkboxes with each tool's real description).

App side: a new skill-library.mjs (same createCatalogFetcher pattern as the other three), a new
custom-skills.mjs (mirrors scripts.mjs), store.data.customSkills, routes mirroring the
script-library ones exactly, and normalizeSkills/the per-agent skill list extended to accept any
valid id, built-in or custom.

UI: the existing per-agent/environment/studio toggle grid on the Skills sub-tab stays as the main
view; Built-in/Library/User browse sections get added the same way Scripts/Prefabs already have
them. No risk-ack gate needed here, specifically because nothing new executes — worth stating
explicitly so whoever builds it doesn't add one out of habit.

Explicitly rejected: a skill that bundles its own new tool implementation. That's what Scripts
already is — if someone wants new capability, they write a Script, not a Skill.

Build order: (1) skill-library.mjs/custom-skills.mjs/routes, (2) the live-tool-registry validation
— the one safety-critical piece, (3) the autohydra-addons/skills/ repo scaffold with a few real
examples, (4) the UI sections, (5) tests mirroring the Scripts/Prefabs test suites.
```

## 1. Short version

1. **A skill stays what it is today: a named set of tools.** No skill ships code, a file, a
   process or a new tool. It only names tools the app already has. That is the whole safety
   argument, and the reason this feature needs **no risk acknowledgement**.
2. **Three tiers, exactly like Scripts:** built-in (`SKILLS` in `operator.mjs`, unchanged),
   **Library** (`autohydra-addons/skills/`, downloaded), **User** (the owner ticks tools in the
   app). Built-in stays authoritative and read-only; the other two are `store.data.customSkills`.
3. **One record shape for both downloads and hand-made skills**, validated by one module
   (`custom-skills.mjs`), so the library and the form cannot drift apart.
4. **The catalog the dashboard renders is merged:** built-ins first (with `source: 'builtin'`),
   then custom records (`source: 'library'` or `'user'`). `GET /api/state` already sends `skills`,
   so the toggle grids grow the new entries with no new UI plumbing.
5. **The one semantic change** (see §4): a tool is available when **any** skill that offers it is
   on, not "the one station `skillForTool` returns first". Today every tool has exactly one owner,
   so behaviour is identical until a custom skill overlaps a built-in one. The overlap must be
   visible in the picker, never a hidden surprise.
6. **Validation is against the live tool registry, at four points** (save, install, boot, use), so
   a bundle can never name a tool the app does not have and a removed tool can never resurrect as
   a pass. This is the safety-critical piece and gets the most tests.
7. **Rejected, on the record:** a skill that carries its own tool implementation. That is a
   Script. A skill may name `run_script`/`list_scripts` (the Scripts station's tools); it may not
   define a script, ship code, or create a tool.

## 2. What exists today (the anchors)

| Piece | Where | Note |
| --- | --- | --- |
| `SKILLS` (20 entries, `vm` locked) | `operator.mjs:628` | `{id, name, blurb, tools[], locked?}`; `connectors` has `tools: []` |
| `ALL_SKILLS`, `OPTIONAL_SKILLS` | `operator.mjs:762` | derived from the static array |
| `normalizeSkills(value)` | `operator.mjs:777` | drops unknown and duplicate ids; `undefined` = all |
| `hasSkill(skills, id)` | `operator.mjs:784` | locked station is never off |
| `grantedSkills(agent, scope)` | `operator.mjs:797` | the one grant rule |
| `skillForTool(name)` | `operator.mjs:806` | **first** station that lists the tool |
| `toolsFor(scope, skills)` | `operator.mjs:811` | builds the model's tool list |
| run gate | `server.mjs:1968-1982` (`makeExecutor`) | `station && !hasSkill(cfg.skills, station)` → refused |
| grant into a run | `server.mjs:1520` (`resolveConfig`) | `grantedSkills(normalizeSkills(agent.skills), narrowedSkills(...))` |
| `agent.skills` validation | `server.mjs:1211` (`validAgent`) | `normalizeSkills(body.skills ?? existing.skills)` |
| environment lists | `server.mjs:1534`, `4407-4466` (`GET|PATCH /api/skills`) | `settings.skills.{machine,workspace,vm}` |
| studio narrowing | `server.mjs:1549` (`narrowedSkills`) | `workspace.skills`, off unless `settings.studioSkills` |
| state payload | `server.mjs:3357` | `skills: SKILLS` (static) + `skillScopes` |
| Skills sub-tab | `ui.html:707` (`#view-skills`), `5103-5258` (`renderSkills`, `renderSkillScopes`, `toggleSkill`, `toggleScopeSkill`) | per-agent `#sk-cards`, per-env `#sk-scope-list`, studio `#studio-skills-list` |
| Scripts precedent | `scripts.mjs`, `script-library.mjs`, `catalog-fetcher.mjs`, `server.mjs:4542-4740`, `ui.html` `#view-scripts` | the shape to mirror |

`catalog-fetcher.mjs` (from the prefabs branch) is the shared fetcher: `{cacheDir, defaultUrl,
envVarName, url, subpath, validateEntry, entryListKey}` → `{url, getCatalog, getCategory, install,
lastError}`. The skills catalog is one more `subpath`.

## 3. The model

### 3.1 A skill record (custom: library or user)

```js
{
  id: 'read-only-analyst',        // kebab-case, 2+ words, unique across built-in + custom
  name: 'Read-only analyst',      // ≤60
  blurb: 'Reads files, runs and tasks; can never write.',  // ≤200, one sentence
  category: 'Research',           // browse grouping, ≤40, library only
  tools: ['read_file', 'list_files', 'read_run', 'read_tasks'], // ≥1, real tool names
  summary: '…',                   // ≤200, library only (card body)
  tags: ['read-only'],            // ≤6, library only
  source: 'user' | 'library',
  originUrl: '',                  // library only: <url>/categories/<id>.json
  createdAt, updatedAt
}
```

Built-in entries gain nothing on disk. `listSkills(store)` returns
`[...SKILLS.map(s => ({...s, source: 'builtin', originUrl: ''})), ...store.data.customSkills]` in
that order, and every route and the state payload read that one function.

### 3.2 A library catalog entry

Same fields minus `source`/`originUrl`/timestamps, plus `category`/`summary`/`tags`, exactly the
split `script-library.mjs` already makes between `validLibraryScript` and a stored record.

### 3.3 The store

- `store.data.customSkills: []` — migration at the top of `server.mjs`, next to `store.data.scripts`
  (`server.mjs:326-337`): array filter on `id`, plus a prune of tool names that are no longer in
  the live registry (see §4.3). Never a second flag anywhere.
- `agent.skills[]`, `settings.skills[scope][]`, `workspace.skills[]` may now hold custom ids.
  Nothing about their shape changes.

### 3.4 The tool catalog served to the UI

The picker must show each tool's **real** description, so the server sends it instead of the
dashboard hard-coding a copy:

```js
toolCatalog() → [{ name: 'read_file', station: 'files', description: '…' }]  // from TOOLS
```

`GET /api/skills` grows `tools: toolCatalog()`; `GET /api/state` does not (it is the big payload
and the picker is one tab open away).

## 4. The grant rule and the validation (phase 2, the safety-critical part)

### 4.1 One semantic change: a tool has many owners

Replace the single-owner lookup with an owner list, and keep one resolver both `toolsFor` and
`makeExecutor` call:

```js
export function skillOwners(name, custom = [])   // every skill id that lists the tool
export function toolAllowed(skills, name, custom = []) // owners.some(id => hasSkill(skills, id))
```

- `runAgent()` gains `customSkills` (default `[]`) and passes it to `toolsFor()` and to
  `buildSystemPrompt({skills, catalog})`, so the prompt's open/shut station list names custom
  skills too.
- `makeExecutor()` uses `toolAllowed(cfg.skills, name, cfg.customSkills)`; the refusal message
  names every owner so it can say which switch would turn the tool back on.
- **Backwards compatible by construction:** with no custom skills every tool has exactly one
  owner, so the result is identical to today. `vm` stays locked and always on.
- **The rule to write down in `agents.md`:** "a tool is on when any skill that offers it is on."
  A user who switches `Files` off but keeps a custom skill containing `write_file` still has
  `write_file`. That is why the picker shows the owning station beside every tool and why the
  agent card's tool count is the merged count.

### 4.2 Validation against the live registry

`custom-skills.mjs` exports `validCustomSkill(raw, { existing, ids, tools })`:

| Rule | Answer |
| --- | --- |
| `id` kebab-case, 2+ words, lowercase | 400 `"<id>" is not a valid skill id (e.g. "read-only-analyst").` |
| `id` collides with a built-in station or an existing custom skill | 400 naming the owner; never overwrite |
| `name` empty or > 60 | 400 |
| `blurb` > 200, `tools` empty | 400 |
| every `tools[]` name is in the live registry (`TOOLS` + the tool names a station lists) | 400: `Unknown tool(s): foo, bar. A skill can only name tools this app has.` |
| `tools[]` longer than `MAX_SKILL_TOOLS` (24) | 400 |
| duplicates inside `tools[]` | dropped, not an error |
| any connector tool (`custom_*`, driver tools) | 400: `Connections are granted by the Connections skill, not by a bundle.` |
| `category`/`summary`/`tags` | trimmed, capped, dropped for `source: 'user'` |

`login`/`CONNECT`-style dynamic names can never pass because they are not in `TOOLS`; that is the
point of validating the name, not the shape.

### 4.3 Use-time checks (never a stale pass)

- **Boot:** any `tools[]` entry a newer/older build no longer has is removed from the stored
  record and the fact is kept as `droppedTools: []` on it; `GET /api/skills` and state report it so
  the card can say "2 tools no longer exist". A store never fails to open because of a skill.
- **Run:** `toolsFor()` and `makeExecutor()` only ever read the live registry, so a stale name in
  the store grants nothing even before the boot prune runs.
- **Install:** the library entry is validated with the same function before it is stored, so a
  published catalog that names a tool this install lacks answers 400 with the names, not a silent
  half-install.

### 4.4 No risk acknowledgement, on purpose

`POST /api/scripts` needs `settings.scriptsRiskAckAt` because a script's `code` is arbitrary and
new. A skill has no code and can add no capability: every tool it names already exists, already
has its own approval and danger policy (`guard.mjs`), and is already gated by its own station.
Adding a scripts-style `RISK_ACK_REQUIRED` here would be a lie about the risk. Put that sentence
in `custom-skills.mjs`'s header comment and in `agents.md`, so the next session does not "fix" the
missing gate.

## 5. Routes (mirror `script-library`, no new shapes)

| Method + path | Does |
| --- | --- |
| `GET /api/skills` | **+** `skills: listSkills(store)`, `tools: toolCatalog()`; keeps `scopes`, `database` |
| `POST /api/skills/custom` | create a user skill (`slugifyCustomSkillId`, `validCustomSkill`), 201 |
| `PATCH /api/skills/custom/:id` | edit a user skill's name/blurb/tools; 400 on a library skill, 404 unknown |
| `DELETE /api/skills/custom/:id` | delete; see the 409 rule below |
| `GET /api/skill-library/catalog` | plus `?refresh=1`, `{url, fetchedAt, stale, error, count, categories}` |
| `GET /api/skill-library/categories/:id` | one category file |
| `POST /api/skill-library/install` `{id}` | validate against the live registry, store as `source: 'library'`; 409 if installed |
| `DELETE /api/skill-library/install/:id` | alias of the custom delete, for symmetry with profiles |

Rules that carry over unchanged: only the configured base URL plus `skills/` is ever fetched; a
category id from a request can never become a path or a host; `store.save()` after every write;
`{ok:true,…}` / `{ok:false,error}` through `sendJson`.

**Delete while in use.** `DELETE` answers 409 and names the agents, the environment scopes and the
studios that list the id, e.g.
`3 agents use this skill (Inbox triage, Release scout, Nightly report). Remove it from them first.`
`?force=1` is the explicit "remove it everywhere and delete" the dialog offers. Never silently
strip a running agent's tools: `activeRuns`/`queue` referencing an affected agent also blocks the
forced path until the run ends.

## 6. UI (phase 4)

`#view-skills` keeps its three cards as the main view and gains browse sections, the same way
`#view-scripts` does it:

```
Skills (per-agent grid)            #sk-cards   — unchanged markup; custom cards get a source tag
Environments (per-env grid)        #sk-scope-list — unchanged
Per-studio skills                  #studio-skills-list — unchanged
Built-in                     h3 + #sk-builtin-cards      (read-only list, "always on" as today)
Library   [refresh]          h3 + #sk-lib-cats (chips) + #sk-lib-grid (install cards)
User      [New skill]        h3 + #sk-user-cards (edit / delete)
Database                           unchanged
```

- `skillCatalog()` becomes `state.skills` (already merged) — the grids grow new entries with no
  further change. Cards show `source` as a tiny tag (`library` / `yours`) and `droppedTools` as a
  warning line.
- **New skill dialog** (`#skill-modal`, the shared `#modal` pattern): name, blurb, then tools
  grouped under their station heading, each a checkbox with the tool's real description and its
  station. A live count ("6 tools · 2 write"). Save posts to `/api/skills/custom`.
- **Library section** mirrors scripts: category chips, cards with name/summary/tool count/tags and
  **Install** (or `installed` when present), `refresh` re-fetches with `?refresh=1`, stale/error
  note from the catalog response.
- No new tab and no new overlay. The guided tour gets no new stop (the Skills tab already has one;
  a fourth browse section is not a new feature area). No risk dialog.

## 7. The addons repository (phase 3)

`MadeBySaints/autohydra-addons` grows its fourth subfolder, matching `scripts/` and `prefabs/`:

```
skills/
  SCHEMA.md              # the entry shape in §3.2, and the "no code, no new tools" rule
  tools.json             # snapshot of GET /api/skills tools — what build-catalog validates against
  catalog.json           # {count, categories:[{id,name,icon,blurb,count}]}
  categories/
    research.json
    engineering.json
  tools/build-catalog.mjs  # validates ids, shapes, tool names against tools.json, writes catalog.json
```

Four real examples to ship first (each is genuinely narrower than any built-in station, which is
the only honest reason for a bundle to exist):

| id | tools | why it is worth a card |
| --- | --- | --- |
| `read-only-analyst` | `list_files`, `read_file`, `read_run`, `read_tasks`, `read_studio_log` | reads everything, writes nothing: Files minus its two writes |
| `careful-editor` | `read_file`, `replace_in_file`, `diff_file`, `write_plan` | edits in place and can prove the change, but cannot create files |
| `sql-analyst` | `sql`, `write_plan`, `deliver`, `note` | the database answer plus a plan and a report, no shell |
| `status-brief` | `read_run`, `read_tasks`, `read_studio_log`, `budget`, `notify` | a watcher that reports by Telegram and touches nothing |

`SCHEMA.md` must say the same thing `agents.md` will: a skill lists tool names, never code, never a
new tool; a new capability is a Script.

## 8. Build order

**Phase 1 — modules and routes** (`feature/skills-library`)
1. `custom-skills.mjs`: `listSkills`, `customSkillById`, `validCustomSkill`, `slugifyCustomSkillId`,
   `toolCatalog`, `skillIds`, the boot prune helper. Mirrors `scripts.mjs` (`validScript`,
   `listScripts`, `scriptById`, `slugifyScriptId`, `assertBuiltinPatchAllowed`).
2. `skill-library.mjs`: `validLibrarySkill` + `createSkillLibrary(dataDir)` on
   `createCatalogFetcher({cacheDir: <data>/skill-library, subpath: 'skills', entryListKey: 'skills',
   envVarName: 'SKILL_LIBRARY_URL', validateEntry})`, `DEFAULT_ADDONS_URL` reused from
   `script-library.mjs`.
3. `server.mjs`: migration (`store.data.customSkills`), `createSkillLibrary(DATA)`, the eight routes
   in §5, `validAgent` passing the live id list into `normalizeSkills`.
4. `agent-backup.mjs`: `skills` is already in `BACKUP_EXTRAS`. On import, keep built-in ids and any
   custom id this install has; **do not 400** a missing custom skill (that is library content, not
   a broken agent) — report `droppedSkills` in the response and show it in the Import card.

**Phase 1 as built** (2026-12-13, `feature/skills-library`): `custom-skills.mjs` exports
`toolCatalog`, `liveToolNames`, `customSkillsOf`, `skillIds`, `listSkills`, `customSkillById`,
`validCustomSkill`, `slugifyCustomSkillId`, `createCustomSkill`, `pruneCustomSkills` and
`assertCustomSkillEditable`; `skill-library.mjs` exports `validLibrarySkill` and
`createSkillLibrary`. `store.data.customSkills` plus the boot prune are in the migration, and the
eight routes of §5 are live. `normalizeSkills(value, ids)` takes the live id list, so `validAgent`
and `PATCH /api/skills` keep a custom id instead of dropping it. Item 4 (the `droppedSkills` report
on backup import) landed last: `POST /api/import/agents` keeps the ids this install has, names the
rest in `droppedSkills` and never 400s the backup over one.

**Phase 2 — the live-registry gate**
5. `operator.mjs`: `skillOwners`, `toolAllowed`, `catalog` param on `buildSystemPrompt`,
   `customSkills` on `runAgent`, `toolsFor` rewritten on top of the owner list.
6. `server.mjs`: `makeExecutor` + `resolveConfig` pass `customSkills`; `/api/skills` sends
   `tools`; `PATCH /api/skills` validates environment ids against built-in + custom.
7. Tests for the gate **before** the UI (see §9). This phase is the one that must not be
   hand-waved.

**Phase 3 — the catalog repo**
8. The `autohydra-addons/skills/` scaffold in §7, the four example skills, `build-catalog.mjs`,
   `tools.json` export. Push is a separate, explicit step.

**Phase 4 — the UI**
9. `#view-skills` browse sections, `#skill-modal`, install/edit/delete handlers, the
   `skillCatalog()` merge, the source tag and the `droppedTools` warning.

**Phase 5 — tests, docs, version**
10. `skills.test.mjs` (pure logic), `test.mjs` HTTP cases (fake catalog server, exactly like
    `SCRIPT_LIBRARY_URL`), the fetch/cache case already covered by `catalog-fetcher` tests.
11. Version 0.40.0 in the five places (R10), `index.md`/`agents.md`/`wiki.md`, `README.md`
    Skills section, screenshots (`skills`) re-shot, packaged install (R11).
12. BoardHydra cards per phase (R16), `bh-` tags in the commits.

**Phases 2–5 as built** (2026-12-13, `feature/skills-library`): `skillOwners()` and `toolAllowed()`
gate the run in `makeExecutor()` and build `toolsFor()`; `grantedSkills()` and `normalizeSkills()`
take the live id list; `runAgent()` carries `customSkills` and `buildSystemPrompt()` takes the merged
`catalog`. The Skills tab has Built-in / Library / User sections and `#skill-modal`. `skills.test.mjs`
(20 pure cases) and one HTTP case in `test.mjs` cover the gate and the routes; the suite is 79/79.
The addons `skills/` folder is merged (PR #1) with the four example skills, a
`build-catalog.mjs` and a generated `tools.json`. Phase 1 item 4 is also in: `POST
/api/import/agents` keeps the skill ids this install has, reports the rest as `droppedSkills` in the
response, and the Import card names them. `docs/screenshots/skills.png` is re-shot from a temp store.
The packaged install is done: `npm run dist` produced `AutoHydra-Setup-0.40.0.exe`, the installer ran
silently, and the installed app answers 21 built-in skills, 33 tools and the four library bundles.

## 9. Tests

`skills.test.mjs` (pure, no HTTP):
- `validCustomSkill` rejects: bad id, built-in id, existing id, empty name, long name/blurb, empty
  tools, unknown tool, connector tool, too many tools, non-object.
- duplicates inside `tools` are dropped; order stays registry order.
- `slugifyCustomSkillId('Read only analyst', used)` → `read-only-analyst`, `-2` on collision.
- `toolCatalog()` covers every `TOOLS` entry once, with a station and a description.
- prune: a record naming a removed tool loses it and gains `droppedTools`.
- **`normalizeSkills` keeps a custom id** and still drops a nonsense one.
- **the gate**: `toolAllowed(['read-only-analyst'], 'write_file', [skill]) === false`;
  `toolAllowed([], 'read_file', [skill]) === false` (as built: `[]` is a real empty grant, the same
  as everywhere else in this codebase; only `null` means every skill); overlap case documented — a
  skill containing `shell` keeps `shell` on while `terminal` is off; `vm` stays on with `[]`.

`test.mjs` (fake GitHub-raw server, like the existing scripts cases):
- `GET /api/skills` lists built-ins + a created custom skill, with `tools`.
- create → 201; duplicate id → 400; unknown tool → 400; environment PATCH keeps a custom id and
  still refuses a locked `vm`.
- agent PATCH with a custom id keeps it; the run's tool list (`/api/runs/:id` steps) shows a
  custom-only tool allowed when the station is off, and refused when the custom skill is off.
- install from the fake catalog → 200; second install → 409; a catalog entry naming an unknown
  tool → 400 and nothing stored.
- delete while an agent uses it → 409; `?force=1` → 200 and the ids are gone from the agent.
- backup export/import round-trip keeps a custom id; importing into a store without it reports
  `droppedSkills` and still saves the agent.
- an install with the upstream down falls back to the cached catalog (`stale: true`).

## 10. Decisions taken here (say no and I change them)

1. **Delete needs `?force=1`** when agents or lists still reference the skill. Safer than silent
   stripping, more friction than scripts.
2. **Library skills are not editable** in place (name/blurb/tools); reinstall to update. User
   skills are fully editable. One rule, no "which half is mine?" confusion.
3. **Connector tools are not tickable.** A bundle names static tools only; `Connections` stays the
   single station for live service tools.
4. **A missing custom skill in an imported backup is reported, not refused.** It is library
   content, not a broken agent.
5. **24 tools per skill.** Enough for any honest bundle, small enough that the card stays readable.

## 11. Out of scope (and why)

- **A skill that implements a new tool.** Rejected above. Scripts own new code.
- **Auto-creating agents, tasks or grants from a downloaded skill.** Downloading adds a catalog
  entry; the owner ticks it on, exactly like profiles never create an agent.
- **Per-tool permissions of its own.** A skill narrows what an agent is offered; approvals and
  `guard.mjs` stay the only gate on what a tool does.
- **A fourth live permission layer.** Agent → environment → studio stays the tree; a custom skill
  is an entry in the existing grid, not a new layer.
- **Moving the profile library to `autohydra-addons/profiles/`.** That migration is its own change
  and its own card.

## 12. Risks worth re-checking at review

- A custom skill overlapping a built-in station can make a switched-off station's tool still
  available. Visible in the picker, but it is the one place a user could be surprised; the
  tool-count line and the picker's station column are the mitigation.
- `settings.skills[scope]` and `workspace.skills` gain a new id namespace. Both go through
  `normalizeSkills` with the live id list in phase 1, or a custom id is silently dropped and the
  grids show it off when it is on.
- `runAgent`'s `ALL_SKILLS` default (`operator.mjs:1205`) stays the built-in stations, on purpose.
  A missing list means "every station that existed when the agent was made", so a bundle downloaded
  later stays off and no legacy or delegate path can inherit a write tool nobody turned on. A path
  that holds a real grant always passes an explicit list, and `resolveConfig` always does.
- The default `tools` list the model sees grows only when the owner ticks a skill on; verify the
  token cost of a 24-tool bundle before shipping the example set.
