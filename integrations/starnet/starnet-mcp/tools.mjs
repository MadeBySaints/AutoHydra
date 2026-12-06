/**
 * The MCP tool surface. Pure: every tool takes (args, client) and returns a
 * JSON-serialisable object, so it is testable without the stdio transport.
 */

export const TOOLS = [
  {
    name: 'starnet_status',
    description:
      'Check whether the local StarNet station is running, its version, and whether its /v1 external API is enabled. ' +
      'Use this first; every other tool fails with an actionable message when the station or its API key is missing.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'starnet_agents',
    description:
      'List the agents this station exposes to external callers (the station default plus roster agents). ' +
      'Pass an id from here as `agent` to starnet_run to pick a specialist instead of the default agent.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'starnet_run',
    description:
      'Start a REAL StarNet agent run on the local station and wait for it to finish. The run executes through ' +
      "StarNet's autonomous surface: it uses the agent's real tools, appears on the station floor, and records its " +
      'own spend. Consent prompts raised by the run are default-denied (no browser is attached), so the run continues ' +
      'without that mutation rather than stalling. Long tasks: raise wait_seconds; if it is still running you get a ' +
      'run_id to poll with starnet_run_status.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'What the StarNet agent should do, in plain language.' },
        agent: {
          type: 'string',
          description: "Agent id or name from starnet_agents. Defaults to the station's default agent.",
        },
        session: {
          type: 'string',
          description:
            'Optional stable session id (X-StarNet-Session-Id). Reuse it across runs to keep one agent/transcript ' +
            'thread; omit for an isolated ephemeral agent per run.',
        },
        instructions: {
          type: 'string',
          description: 'Optional extra system instructions for this run.',
        },
        wait_seconds: {
          type: 'integer',
          minimum: 0,
          maximum: 600,
          description: 'How long to wait for completion (default 180). 0 returns as soon as the run is accepted.',
        },
      },
      required: ['task'],
    },
  },
  {
    name: 'starnet_run_status',
    description:
      'Get the current state of a StarNet run (status, output so far, usage, error), optionally waiting for it to ' +
      'finish. Use after starnet_run returned a still-running run_id.',
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'string', description: 'The run_id returned by starnet_run.' },
        wait_seconds: {
          type: 'integer',
          minimum: 0,
          maximum: 600,
          description: 'Wait up to this long for a terminal status (default 0 = report immediately).',
        },
      },
      required: ['run_id'],
    },
  },
  {
    name: 'starnet_stop',
    description: 'Cancel an in-flight StarNet run. The run ends as cancelled and keeps whatever output it produced.',
    inputSchema: {
      type: 'object',
      properties: { run_id: { type: 'string', description: 'The run_id to cancel.' } },
      required: ['run_id'],
    },
  },
];

export const INSTRUCTIONS =
  'Tools for driving a running StarNet station on this machine over its local /v1 API. starnet_run starts real ' +
  'agent work on the station — it is not a chat echo: the agent has its own tools, workspace and spend records. ' +
  'Check starnet_status first, pick a specialist with starnet_agents when useful, and poll long runs with ' +
  'starnet_run_status instead of re-running them. Nothing here reaches the network beyond 127.0.0.1 unless the ' +
  'station is configured elsewhere.';

function trimText(value, max = 20000) {
  const s = String(value == null ? '' : value);
  return s.length > max ? s.slice(0, max) + `\n… [truncated ${s.length - max} chars]` : s;
}

function ok(fields) {
  return { ok: true, ...fields };
}

function fail(error, extra = {}) {
  return { ok: false, error: String(error), ...extra };
}

async function status(client) {
  const health = await client.health();
  if (!health.ok) {
    return fail(health.error, {
      online: false,
      url: client.base,
      hint: health.hint || 'Start StarNet and retry.',
    });
  }
  const version = (health.json && health.json.version) || 'unknown';
  if (!client.configured) {
    return {
      ok: false,
      online: true,
      url: client.base,
      version,
      api: { enabled: false, reason: 'STARNET_API_KEY is not set for starnet-mcp (put it in starnet-mcp/.env).' },
      hint:
        'Generate a key with `node starnet-mcp/token.mjs`, start StarNet with STARNET_API_KEY set to it, ' +
        'and put the same value in starnet-mcp/.env.',
    };
  }
  const caps = await client.capabilities();
  if (!caps.ok) {
    return fail(caps.error, {
      online: true,
      url: client.base,
      version,
      api: { enabled: false, code: caps.code },
      hint: caps.hint,
    });
  }
  const json = caps.json || {};
  return {
    ok: true,
    online: true,
    url: client.base,
    version: json.version || version,
    api: {
      enabled: true,
      streaming: !!json.streaming,
      surface: json.surface || 'autonomous',
      max_concurrent_runs: json.max_concurrent_runs ?? 0,
      session_continuity_header: json.session_continuity_header || 'X-StarNet-Session-Id',
    },
  };
}

async function agents(client) {
  if (!client.configured) {
    return fail('STARNET_API_KEY is not set for starnet-mcp (put it in starnet-mcp/.env).', {
      hint: 'See starnet_status for setup.',
    });
  }
  const got = await client.models();
  if (!got.ok) return fail(got.error, { hint: got.hint, code: got.code });
  const rows = Array.isArray(got.json && got.json.data) ? got.json.data : [];
  const list = rows.map((m) => ({
    id: String(m.id || m.name || ''),
    name: m.name ? String(m.name) : undefined,
    provider: m.provider ? String(m.provider) : undefined,
    model: m.model ? String(m.model) : undefined,
  }));
  return ok({
    count: list.length,
    default: list.find((a) => a.id === 'starnet-agent') ? 'starnet-agent' : (list[0] && list[0].id) || '',
    agents: list,
    note: 'Pass an agent id as `agent` to starnet_run.',
  });
}

function runView(run) {
  return {
    run_id: run.run_id,
    status: run.status,
    output: trimText(run.output || ''),
    usage: run.usage || null,
    error: run.error || null,
    session_id: run.session_id || undefined,
    model: run.model || undefined,
  };
}

async function run(client, args) {
  const task = String(args.task || '').trim();
  if (!task) return fail('`task` is required.');
  if (!client.configured) {
    return fail('STARNET_API_KEY is not set for starnet-mcp (put it in starnet-mcp/.env).', {
      hint: 'See starnet_status for setup.',
    });
  }
  const waitSeconds = Number.isFinite(Number(args.wait_seconds)) ? Number(args.wait_seconds) : 180;
  const started = await client.startRun({
    task,
    agent: args.agent,
    session: args.session,
    instructions: args.instructions,
  });
  if (!started.ok) return fail(started.error, { hint: started.hint, code: started.code });
  const runId = String((started.json && started.json.run_id) || '');
  if (!runId) return fail('The station accepted the request but returned no run_id.');

  const waited = await client.waitForRun(runId, waitSeconds);
  if (!waited.ok) return fail(waited.error, { run_id: runId, hint: waited.hint });

  const view = runView(waited.run || {});
  if (view.status === 'completed') return ok({ ...view, waited: true });
  if (waited.waited) {
    return { ok: false, ...view, waited: true, hint: 'The run finished without completing; see status/error.' };
  }
  return {
    ok: true,
    ...view,
    status: view.status || 'running',
    waited: false,
    note: `Still running after ${waitSeconds}s. Call starnet_run_status with this run_id (or starnet_stop to cancel).`,
  };
}

async function runStatus(client, args) {
  const runId = String(args.run_id || '').trim();
  if (!runId) return fail('`run_id` is required.');
  if (!client.configured) {
    return fail('STARNET_API_KEY is not set for starnet-mcp (put it in starnet-mcp/.env).', {
      hint: 'See starnet_status for setup.',
    });
  }
  const waitSeconds = Number.isFinite(Number(args.wait_seconds)) ? Number(args.wait_seconds) : 0;
  const waited = await client.waitForRun(runId, waitSeconds);
  if (!waited.ok) return fail(waited.error, { run_id: runId, hint: waited.hint, code: waited.code });
  return ok({ ...runView(waited.run || {}), waited: waited.waited });
}

async function stop(client, args) {
  const runId = String(args.run_id || '').trim();
  if (!runId) return fail('`run_id` is required.');
  if (!client.configured) {
    return fail('STARNET_API_KEY is not set for starnet-mcp (put it in starnet-mcp/.env).');
  }
  const got = await client.stopRun(runId);
  if (!got.ok) return fail(got.error, { run_id: runId, hint: got.hint });
  return ok({ run_id: runId, status: (got.json && got.json.status) || 'stopping' });
}

const IMPLS = {
  starnet_status: (_args, client) => status(client),
  starnet_agents: (_args, client) => agents(client),
  starnet_run: (args, client) => run(client, args),
  starnet_run_status: (args, client) => runStatus(client, args),
  starnet_stop: (args, client) => stop(client, args),
};

export async function callTool(name, args, client) {
  const impl = IMPLS[name];
  if (!impl) return { ok: false, error: `Unknown tool: ${name}` };
  try {
    return await impl(args || {}, client);
  } catch (e) {
    return { ok: false, error: `Tool "${name}" failed: ${(e && e.message) || e}` };
  }
}
