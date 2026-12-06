/**
 * Client for a running StarNet station's external /v1 API.
 *
 * StarNet's /v1 surface is its documented "another harness drives StarNet"
 * seam: every run goes through the same autonomous runOnce loop the channels
 * hub uses, so it is real agent work with real tools, not a chat shim.
 *
 * Auth is its own bearer key (STARNET_API_KEY, >= 16 chars) and is separate
 * from the per-launch token that fences the station's browser UI. Every /v1
 * route returns real HTTP status codes.
 */

const DEFAULT_BASE = 'http://127.0.0.1:8787';
const TERMINAL = new Set([
  'completed',
  'failed',
  'cancelled',
  'limited',
  'awaiting_input',
  'refused',
  'interrupted',
]);

export const DEFAULT_MODEL = 'starnet-agent';

export function isTerminal(status) {
  return TERMINAL.has(String(status || ''));
}

export function makeStarNet(opts = {}) {
  const base = String(opts.baseUrl ?? process.env.STARNET_URL ?? DEFAULT_BASE).replace(/\/+$/, '');
  const apiKey = String(opts.apiKey ?? process.env.STARNET_API_KEY ?? '').trim();
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const sleep = opts.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const pollMs = Math.max(20, Number(opts.pollMs ?? process.env.STARNET_POLL_MS ?? 1000) || 1000);

  const configured = apiKey.length > 0;

  function explain(status, json, path) {
    const error = (json && json.error) || {};
    const code = String(error.code || '');
    if (status === 403 && code === 'api_disabled') {
      return {
        ok: false,
        code,
        status,
        error: "StarNet's /v1 API is disabled on the station.",
        hint:
          'Set STARNET_API_KEY (>= 16 characters) in the environment StarNet is launched with, restart StarNet, ' +
          'and put the same value in starnet-mcp/.env.',
      };
    }
    if (status === 401) {
      return {
        ok: false,
        code: code || 'unauthorized',
        status,
        error: 'The station rejected the bearer key.',
        hint: 'STARNET_API_KEY in starnet-mcp/.env must exactly match the key the station was started with.',
      };
    }
    if (status === 404) {
      // A 404 is either a run id the station has forgotten, or the whole
      // external API surface missing from an older build. They need different
      // advice, and only the station's own error code can tell them apart.
      if (code === 'run_not_found') {
        return {
          ok: false,
          code,
          status,
          error: String(error.message || 'Run not found'),
          hint: 'Run ids live for one hour after a run finishes; re-run the task if it has been swept.',
        };
      }
      return {
        ok: false,
        code: code || 'not_found',
        status,
        error: `The station has no ${path || 'such endpoint'} — this StarNet build may not expose the external /v1 API.`,
        hint:
          'If /health answers but /v1/capabilities 404s, update StarNet to a build with /v1/runs. ' +
          'If you set STARNET_URL yourself, it must be the station root (e.g. http://127.0.0.1:8787), not a path.',
      };
    }
    return {
      ok: false,
      code: code || `http_${status}`,
      status,
      error: String(error.message || `HTTP ${status}`),
    };
  }

  async function request(method, path, options = {}) {
    const { body, headers = {}, timeoutMs = 20000 } = options;
    const init = {
      method,
      headers: { accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    let text;
    try {
      res = await fetchImpl(base + path, init);
      text = await res.text();
    } catch (e) {
      const reason =
        e && e.name === 'TimeoutError'
          ? 'timed out'
          : (e && e.cause && e.cause.code) || (e && e.message) || 'network error';
      return {
        ok: false,
        code: 'unreachable',
        status: 0,
        error: `Cannot reach the StarNet station at ${base} (${reason}).`,
        hint: 'Start StarNet (or fix STARNET_URL if the station is on another port) and retry.',
      };
    }
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (res.ok) return { ok: true, status: res.status, json };
    return { ...explain(res.status, json, path), status: res.status, json };
  }

  function auth() {
    return { authorization: `Bearer ${apiKey}` };
  }

  async function health() {
    return request('GET', '/health', { timeoutMs: 5000 });
  }

  async function capabilities() {
    return request('GET', '/v1/capabilities', { headers: auth(), timeoutMs: 10000 });
  }

  async function models() {
    return request('GET', '/v1/models', { headers: auth(), timeoutMs: 20000 });
  }

  async function startRun({ task, agent, session, instructions }) {
    const body = { input: String(task), model: agent || DEFAULT_MODEL };
    if (instructions) body.instructions = String(instructions);
    const headers = auth();
    if (session) headers['x-starnet-session-id'] = String(session);
    return request('POST', '/v1/runs', { headers, body, timeoutMs: 30000 });
  }

  async function runStatus(runId) {
    return request('GET', `/v1/runs/${encodeURIComponent(runId)}`, { headers: auth(), timeoutMs: 15000 });
  }

  async function stopRun(runId) {
    return request('POST', `/v1/runs/${encodeURIComponent(runId)}/stop`, {
      headers: auth(),
      timeoutMs: 15000,
    });
  }

  async function waitForRun(runId, seconds) {
    const deadline = Date.now() + Math.max(0, Number(seconds) || 0) * 1000;
    for (;;) {
      const got = await runStatus(runId);
      if (!got.ok) return got;
      const run = got.json || {};
      if (isTerminal(run.status)) return { ok: true, run, waited: true };
      const left = deadline - Date.now();
      if (left <= 0) return { ok: true, run, waited: false };
      await sleep(Math.min(pollMs, left));
    }
  }

  return {
    base,
    configured,
    health,
    capabilities,
    models,
    startRun,
    runStatus,
    stopRun,
    waitForRun,
  };
}
