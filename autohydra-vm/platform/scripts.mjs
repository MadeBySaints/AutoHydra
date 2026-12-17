/**
 * Scripts: small, documented, scope-gated shell programs a human can run by
 * hand, or an agent can call as a tool — never anything that runs on its own.
 *
 * A script's `code` is stored inline in `platform.json`, exactly like a task's
 * `goal` or an agent's `instructions` already are — never a filesystem path.
 * `BUILTIN_SCRIPTS` (./builtin-scripts.mjs) ships with the platform and is
 * read-only: its code, doc, runtime and scopes can never be edited or deleted
 * from the API, only switched on or off. That on/off state still has to survive
 * a restart, so it is kept as a per-id override in `settings.builtinScriptEnabled`
 * rather than by mutating the constant array. `listScripts()` merges the
 * builtins (tagged `source: 'builtin'`) with the owner's own scripts
 * (`store.data.scripts`, `source: 'user'` or `source: 'library'`).
 *
 * Running a script (`runScript`) reuses the same three execution paths every
 * other tool already uses for machine/workspace/vm scope — it never opens a
 * fourth one. None of those paths let this process write a file directly into
 * where the command actually runs (the host's real filesystem is the one
 * exception, and even that is simplest handled the same way as the other two),
 * so a script's `code` and its `args` travel inside the shell command itself,
 * base64 encoded, and are decoded into temp files right before the run and
 * removed right after. A script reads its arguments the same way regardless of
 * runtime or scope: the one CLI argument it is given is the path to a JSON file
 * holding `args` — `process.argv[2]` for `runtime: 'node'`, `$1` for `bash`,
 * `%1` for `cmd`. A script's `doc` should say so.
 */
import crypto from 'node:crypto';
import * as WS from './workspaces.mjs';
import { BUILTIN_SCRIPTS } from './builtin-scripts.mjs';

export const RUNTIMES = ['node', 'bash', 'cmd'];
export const SOURCES = ['builtin', 'library', 'user'];
export const SCOPES = ['machine', 'workspace', 'vm'];

// A manual, human-triggered test run (POST /api/scripts/:id/run) has no
// agent/run to bind a workspace to, so `workspace` scope — which needs one —
// is never reachable from it. machine (full host) is tried before vm (the
// always-on desktop VM), since it is the more privileged of the two this path
// can actually reach.
export const MANUAL_RUN_SCOPE_ORDER = ['machine', 'vm'];

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;
const NAME_MAX = 80;
const DOC_MAX = 6000;
const CODE_MAX = 20000;

const text = (value) => String(value ?? '').trim();
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const now = () => new Date().toISOString();

function normalizeScopes(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return { machine: Boolean(raw.machine), workspace: Boolean(raw.workspace), vm: Boolean(raw.vm) };
}

/**
 * One script, normalized; throws a 400 on bad input. `body` may be partial —
 * a field it omits falls back to `existing` — the same merge `validTask` and
 * `validateWorkspaceInput` already use, so a one-field PATCH is safe.
 */
export function validScript(body = {}, existing = null) {
  const current = existing && typeof existing === 'object' ? existing : {};

  const id = text(body.id ?? current.id);
  if (!ID_RE.test(id)) throw badRequest('`id` must be kebab-case with at least two words, e.g. "queue-pop".');

  const name = text(body.name ?? current.name);
  if (!name) throw badRequest('`name` is required.');
  if (name.length > NAME_MAX) throw badRequest(`\`name\` is limited to ${NAME_MAX} characters.`);

  const doc = text(body.doc ?? current.doc ?? '');
  if (doc.length > DOC_MAX) throw badRequest(`\`doc\` is limited to ${DOC_MAX} characters.`);

  const runtime = text(body.runtime ?? current.runtime);
  if (!RUNTIMES.includes(runtime)) throw badRequest(`\`runtime\` must be one of ${RUNTIMES.join(', ')}.`);

  const code = String(body.code ?? current.code ?? '');
  if (!code.trim()) throw badRequest('`code` is required.');
  if (code.length > CODE_MAX) throw badRequest(`\`code\` is limited to ${CODE_MAX} characters.`);

  const scopes = normalizeScopes(body.scopes !== undefined ? body.scopes : current.scopes);
  if (!scopes.machine && !scopes.workspace && !scopes.vm) {
    throw badRequest('`scopes` needs at least one of machine, workspace or vm set true.');
  }

  const source = text(body.source ?? current.source) || 'user';
  if (!SOURCES.includes(source)) throw badRequest(`\`source\` must be one of ${SOURCES.join(', ')}.`);

  const enabled = Boolean(body.enabled !== undefined ? body.enabled : current.enabled);
  const originUrl = source === 'library' ? text(body.originUrl ?? current.originUrl) : '';

  return { id, name, doc, runtime, source, code, scopes, enabled, originUrl };
}

/**
 * A unique kebab-case id from a display name — the same slugify-and-dedupe
 * `validateWorkspaceInput` already does for `readOnlyDirs` slugs, forced into
 * the two-word shape `validScript` requires.
 */
export function slugifyScriptId(name, usedIds = []) {
  const used = new Set(usedIds);
  let base = String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  if (!base) base = 'script';
  if (!ID_RE.test(base)) base = `${base}-script`;
  let id = base;
  let n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  return id;
}

/**
 * Build and append one new script record, then save — the one "create a
 * script" step shared by `POST /api/scripts` (the owner writes `code` by
 * hand) and the script library's install route (`code` comes from a
 * downloaded catalog entry instead). `overrides` wins over anything in
 * `fields` (see `validScript`'s merge order) — callers use it to pin the
 * three things a script's creator never gets to choose for themselves:
 * `source`, `enabled: false`, and (for a library install) `originUrl`.
 *
 * `overrides.id` is kept as-is only when it is already unique; otherwise (no
 * id given, or it collides with an existing script) a fresh one is slugified
 * from `fields.name` — the same fallback `POST /api/scripts` already relied
 * on before this helper existed.
 */
export function createScriptRecord(store, fields = {}, overrides = {}) {
  const usedIds = listScripts(store).map((script) => script.id);
  const id = overrides.id && !usedIds.includes(overrides.id) ? overrides.id : slugifyScriptId(fields.name, usedIds);
  const normalized = validScript({ ...fields, ...overrides, id });
  const script = { ...normalized, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  store.data.scripts.push(script);
  store.save();
  return script;
}

function builtinOverrides(store) {
  const settings = store && store.data && store.data.settings;
  return (settings && settings.builtinScriptEnabled) || {};
}

/**
 * The built-in catalog plus the owner's own scripts, in that order. A builtin's
 * `enabled` comes from the per-id override in settings, never from the constant
 * array itself.
 */
export function listScripts(store) {
  const overrides = builtinOverrides(store);
  const builtins = BUILTIN_SCRIPTS.map((script) => ({
    ...script,
    source: 'builtin',
    enabled: Boolean(overrides[script.id]),
    originUrl: '',
  }));
  const user = Array.isArray(store?.data?.scripts) ? store.data.scripts : [];
  return [...builtins, ...user];
}

export function scriptById(store, id) {
  const wanted = text(id);
  if (!wanted) return null;
  return listScripts(store).find((script) => script.id === wanted) || null;
}

/**
 * A builtin's code, doc, runtime and scopes are fixed; only `enabled` can be
 * patched (as the settings override `listScripts` reads back). Throws a 400
 * when the body touches anything else, so a builtin can never be edited by
 * mistake.
 */
export function assertBuiltinPatchAllowed(script, body) {
  if (!script || script.source !== 'builtin') return;
  const other = Object.keys(body || {}).filter((key) => key !== 'enabled');
  if (other.length) {
    throw badRequest(
      `"${script.name || script.id}" is a built-in script: only \`enabled\` can be changed here (tried: ${other.join(', ')}).`,
    );
  }
}

/* ------------------------------- execution -------------------------------- */

function quoteShell(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function base64Of(value) {
  return Buffer.from(String(value), 'utf8').toString('base64');
}

const RUNTIME_EXT = { node: 'mjs', bash: 'sh', cmd: 'cmd' };
const RUNTIME_RUN = {
  node: (file, argsFile) => `node ${quoteShell(file)} ${quoteShell(argsFile)}`,
  bash: (file, argsFile) => `bash ${quoteShell(file)} ${quoteShell(argsFile)}`,
  cmd: (file, argsFile) => `cmd /c ${quoteShell(file)} ${quoteShell(argsFile)}`,
};

/**
 * The one shell command that runs a script, whatever scope it ends up in.
 *
 * `code` and `args` travel inside the command itself (base64, to sidestep
 * shell-escaping entirely) instead of relying on a filesystem this process can
 * always write into directly — it cannot, for the desktop VM. The command
 * decodes both into temp files under /tmp (present on the Linux VM, the Linux
 * sandbox container, and under the host's bash), runs the script with the args
 * file's path as its one CLI argument, then removes both temp files whether or
 * not the run succeeded, and exits with the run's own exit code.
 */
export function buildRunCommand(script, args) {
  const stamp = crypto.randomBytes(8).toString('hex');
  const ext = RUNTIME_EXT[script.runtime] || 'sh';
  const file = `/tmp/autohydra-script-${stamp}.${ext}`;
  const argsFile = `/tmp/autohydra-script-${stamp}-args.json`;
  const codeB64 = base64Of(script.code);
  const argsB64 = base64Of(JSON.stringify(args ?? {}));
  const runner = RUNTIME_RUN[script.runtime] || RUNTIME_RUN.bash;

  const writeCode = `printf '%s' ${quoteShell(codeB64)} | base64 -d > ${quoteShell(file)}`;
  const writeArgs = `printf '%s' ${quoteShell(argsB64)} | base64 -d > ${quoteShell(argsFile)}`;
  const run = runner(file, argsFile);
  const cleanup = `rm -f ${quoteShell(file)} ${quoteShell(argsFile)} 2>/dev/null`;
  // Cleanup always runs (it is best-effort and must never hide the run's own
  // exit code), so the code is captured into a variable before it does.
  return `${writeCode} && ${writeArgs} && ${run}; __autohydra_code=$?; ${cleanup}; exit $__autohydra_code`;
}

/**
 * Run one script. `workspace` is only used (and only required) when `scope` is
 * 'workspace'; `options.hostShell` and `options.vmShell` are the machine- and
 * vm-scope runners the caller wires up (the existing approval-gated host shell,
 * and the existing vm_shell client) — `runScript` never talks to Docker or the
 * VM directly outside of `workspace` scope, which reuses `runSandboxShell`
 * here.
 *
 * Refuses cleanly (`{ ok: false, error }`, never a thrown exception) when the
 * script is missing, disabled, or does not declare the requested scope.
 */
export async function runScript(workspace, script, args, options = {}) {
  const { scope, hostShell, vmShell } = options;
  if (!script || typeof script !== 'object') return { ok: false, error: 'That script does not exist.' };
  if (!script.enabled) return { ok: false, error: `"${script.name || script.id}" is switched off.` };
  if (!SCOPES.includes(scope)) return { ok: false, error: 'Unknown scope.' };
  if (!script.scopes || !script.scopes[scope]) {
    return { ok: false, error: `"${script.name || script.id}" does not allow ${scope} scope.` };
  }

  const command = buildRunCommand(script, args);
  let raw;
  try {
    if (scope === 'workspace') {
      if (!workspace) return { ok: false, error: 'No workspace is assigned.' };
      raw = await WS.runSandboxShell(workspace, command);
    } else if (scope === 'machine') {
      if (typeof hostShell !== 'function') return { ok: false, error: 'No host runner is wired up for this scope.' };
      raw = await hostShell(command);
    } else {
      if (typeof vmShell !== 'function') return { ok: false, error: 'No VM runner is wired up for this scope.' };
      raw = await vmShell(command);
    }
  } catch (error) {
    return { ok: false, error: (error && error.message) || String(error) };
  }

  return {
    ok: raw.ok !== false && !raw.denied,
    denied: Boolean(raw.denied),
    exitCode: raw.exit_code === undefined ? null : raw.exit_code,
    timedOut: Boolean(raw.timed_out),
    stdout: String(raw.stdout || ''),
    stderr: String(raw.stderr || ''),
    error: raw.error ? String(raw.error) : '',
  };
}
