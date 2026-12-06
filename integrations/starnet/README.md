# StarNet integration (external)

This tree was moved here during the AutoHydra rename. It is not part of AutoHydra and is not
started by `autohydra-vm/start.sh`.

- `starnet-mcp/` — MCP server for the external StarNet app, with `starnet_status`,
  `starnet_run` and related tools.
- `freebuff-bridge/` — the StarNet CUSTOM provider bridge for Freebuff.
- `agent-scripts/` — legacy StarNet operator scripts.
- `ZERO-COST-VERDICT.md` — legacy StarNet cost analysis.

The `STARNET_*` environment variables, `starnet_*` tool names and StarNet API URLs are
intentionally unchanged: they are the external app's contract. The StarNet MCP server is
still registered as `starnet` in the project `.agents/mcp.json`; AutoHydra's VM server is
registered separately as `autohydra-vm`.

Legacy paths in the moved notes may still mention the old root layout. Keep any `.env` files
in this tree private and out of version control.
