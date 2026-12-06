# Agent scripts

Reusable, non-interactive scripts for StarNet agents. One script per file, one job per script.

StarNet agents run these through the shell tool. The room and the agent's loadout decide whether that tool is granted; a script that needs a tool the agent does not have should fail with a clear message, not pretend.

## Index

| Script | What it does | Needs |
| --- | --- | --- |
| `bridge-status.mjs` | Health of the Freebuff bridge and which models support tool calls. | Bridge running |
| `ask-freebuff.mjs` | One-shot Freebuff prompt through the bridge, streamed to stdout. | Bridge running + Freebuff key |
| `../freebuff-bridge/smoke.mjs` | One live end-to-end check of the bridge (spends a little credit). | Bridge running + Freebuff key |

## Conventions

- **Non-interactive.** No prompts, no TTY assumptions, no editors.
- **stdout is the answer.** Diagnostics go to stderr; the exit code is the result (`0` success, non-zero failure).
- **Secrets come from the environment.** StarNet exposes service keys to agent runs as environment variables and tells the agent only the variable name. Read the name; never write the value into a script, a transcript, or a file.
- **Absolute paths.** Agents may start in a different working directory. Invoke as `node C:/Users/hunsi/Desktop/Starnet Test Freebuff/agent-scripts/<script>.mjs` (Git Bash on Windows), or `cd` first.
- **Bounded work.** Agents have run timeouts. Keep scripts short and pass an explicit cap where the API allows one.

## Adding a script

1. Create `agent-scripts/<verb>-<thing>.mjs` (or `.sh` when it is genuinely shell work).
2. Print a single line of JSON if an agent must parse the result reliably.
3. Add a row to the index above with its environment requirements.
4. Test it from the workspace root with the same interpreter an agent will use.
