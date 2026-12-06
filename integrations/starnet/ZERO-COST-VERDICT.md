# Zero-cost StarNet → Freebuff verdict

Date checked: 2026-11-29

## Verdict

The exact requested direction is **not currently available through a supported, cost-free interface**:

> StarNet chat → Freebuff model → Freebuff tool calls → answer returned to StarNet

The installed Freebuff Desktop is version **0.0.206**. Its executable exposes no usable `--help` or `--version` command output. Runtime inspection found three loopback listeners, but they are authenticated internal Electron/Chromium services rather than a documented chat API. The preliminary `freebuff-bridge/` does provide the OpenAI-compatible interface StarNet needs, but it forwards every model request to Freebuff's prepaid Developer API and therefore violates the zero-cost requirement.

Do not configure `FREEBUFF_API_KEY`, and do not run:

- `freebuff-bridge/smoke.mjs`
- `agent-scripts/ask-freebuff.mjs`

Both use the paid Developer API.

## What works for free

The reverse direction is implemented and covered by tests:

> Freebuff Desktop/CLI → local `starnet-mcp` tools → StarNet agent → local model

This can remain cost-free if StarNet runs only a local provider such as Ollama and has no hosted fallback enabled. Freebuff can then call the five MCP tools in `starnet-mcp/`:

- `starnet_status`
- `starnet_agents`
- `starnet_run`
- `starnet_run_status`
- `starnet_stop`

This is not the same user experience as entering the message in StarNet first. It requires entering the message in Freebuff and allowing Freebuff to invoke StarNet.

## Tool-call boundary

For the requested direction, the correct design would be:

1. StarNet sends messages plus its tool schemas to a local OpenAI-compatible adapter.
2. Freebuff returns structured `tool_calls`.
3. StarNet—not the adapter—executes approved tools.
4. StarNet sends `role: tool` results back to Freebuff.
5. Freebuff returns the final answer.

The existing paid bridge already transports tool-call data correctly in offline tests. What is missing is a legitimate free local Freebuff chat ingress. Desktop UI automation would be brittle, would not expose a reliable structured tool-call protocol, and could conflict with Freebuff's client restrictions; it is not an acceptable integration foundation.

## Verification performed

Sequential tests were run to protect local VRAM:

```text
node --test freebuff-bridge/test.mjs
8 passed, 0 failed

node --test starnet-mcp/test.mjs
10 passed, 0 failed
```

Installed-client inspection:

```text
Executable: C:\Users\hunsi\AppData\Local\Programs\@codebufffreebuff-desktop\Freebuff.exe
Version: 0.0.206
Loopback listeners observed: 127.0.0.1:55827, :55828, :55829
Result: internal authenticated Electron/Chromium endpoints; no documented OpenAI-compatible or headless chat endpoint found
```

No paid Freebuff request was made during this assessment.

## Conditions that would change the verdict

The requested StarNet-first flow becomes viable at zero monetary cost only if Freebuff adds one of these for ordinary free accounts:

- a supported local/headless chat API;
- ACP/headless mode that accepts authenticated free sessions from external clients;
- an official Desktop IPC interface for conversations and structured tool calls;
- a local OpenAI-compatible endpoint.

If Freebuff adds one, replace only the upstream transport in `freebuff-bridge/`; retain its loopback OpenAI-compatible facade and StarNet-managed tool execution.

## Practical recommendation

Use `starnet-mcp/` now if the reverse direction is acceptable. Keep `freebuff-bridge/` as paid-only reference code, but do not connect it under the zero-cost constraint. Recheck Freebuff's supported interfaces after a future Desktop release; do not attempt to spoof attested-client markers or reuse private session tokens.