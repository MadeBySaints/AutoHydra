/**
 * Pure-logic tests for scripts.mjs: validation, id slugging, the builtin patch
 * guard and runScript's refusal paths. No HTTP server, no Docker, no VM — the
 * same split studio-log.test.mjs already uses for one module's own logic.
 *
 * The risk-ack gate on PATCH /api/scripts/:id (which is server.mjs's route, not
 * this module) is covered in test.mjs instead, since that needs the real HTTP
 * server. runScript's actual `workspace`-scope execution is not exercised here:
 * it calls workspaces.mjs's runSandboxShell, which shells out to `docker` —
 * this file only checks the refusals that happen before that call, the same
 * way test.mjs itself never drives a workspace-scope `shell` tool call all the
 * way into Docker (its workspace-scope tests stick to write_file/deliver).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  assertBuiltinPatchAllowed,
  listScripts,
  runScript,
  scriptById,
  slugifyScriptId,
  validScript,
} from './scripts.mjs';

function fakeScript(overrides = {}) {
  return {
    id: 'queue-pop',
    name: 'Queue pop',
    doc: 'Pops the next item off the queue.',
    runtime: 'node',
    source: 'user',
    code: 'console.log("hi")',
    scopes: { machine: true, workspace: true, vm: true },
    enabled: true,
    originUrl: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/* ------------------------------- validScript ------------------------------ */

test('scripts: validScript rejects bad input', () => {
  const ok = fakeScript();
  assert.throws(() => validScript({ ...ok, id: 'nothyphen' }), /kebab-case/, 'an id with no hyphen is rejected');
  assert.throws(() => validScript({ ...ok, id: 'Queue-Pop' }), /kebab-case/, 'uppercase is rejected');
  assert.throws(() => validScript({ ...ok, name: '' }), /name.*required/, 'an empty name is rejected');
  assert.throws(() => validScript({ ...ok, name: 'x'.repeat(81) }), /name.*80/, 'a name over 80 chars is rejected');
  assert.throws(() => validScript({ ...ok, doc: 'x'.repeat(6001) }), /doc.*6000/, 'a doc over the cap is rejected');
  assert.throws(() => validScript({ ...ok, runtime: 'python' }), /runtime/, 'an unknown runtime is rejected');
  assert.throws(() => validScript({ ...ok, code: '' }), /code.*required/, 'empty code is rejected');
  assert.throws(() => validScript({ ...ok, code: ' ' }), /code.*required/, 'whitespace-only code is rejected');
  assert.throws(() => validScript({ ...ok, code: 'x'.repeat(20001) }), /code.*20000/, 'code over the cap is rejected');
  assert.throws(
    () => validScript({ ...ok, scopes: { machine: false, workspace: false, vm: false } }),
    /scopes/,
    'at least one scope must be true',
  );
  assert.throws(() => validScript({ ...ok, source: 'downloaded' }), /source/, 'an unknown source is rejected');

  const normalized = validScript(ok);
  assert.equal(normalized.id, 'queue-pop');
  assert.deepEqual(normalized.scopes, { machine: true, workspace: true, vm: true });
  assert.equal(normalized.originUrl, '', 'originUrl is dropped for a non-library source');

  // A PATCH-style partial body falls back to `existing` for whatever it omits.
  const patched = validScript({ doc: 'New doc.' }, ok);
  assert.equal(patched.doc, 'New doc.');
  assert.equal(patched.name, ok.name, 'a field the body omits keeps its existing value');
  assert.equal(patched.code, ok.code);
});

test('scripts: slugifyScriptId makes a unique kebab-case id', () => {
  assert.equal(slugifyScriptId('Queue Pop'), 'queue-pop');
  assert.match(slugifyScriptId('Solo'), /^[a-z0-9]+(-[a-z0-9]+)+$/, 'a single word still becomes two-part kebab-case');
  assert.match(slugifyScriptId(''), /^[a-z0-9]+(-[a-z0-9]+)+$/, 'an empty name still produces a valid id');
  assert.equal(slugifyScriptId('Queue Pop', ['queue-pop']), 'queue-pop-2', 'a collision is deduped');
  assert.equal(slugifyScriptId('Queue Pop', ['queue-pop', 'queue-pop-2']), 'queue-pop-3');
});

/* --------------------------- builtin patch guard --------------------------- */

test('scripts: a builtin rejects any patch field other than enabled', () => {
  const builtin = fakeScript({ source: 'builtin' });
  assert.throws(
    () => assertBuiltinPatchAllowed(builtin, { doc: 'rewritten' }),
    /built-in script/,
    'changing doc on a builtin is refused',
  );
  assert.throws(() => assertBuiltinPatchAllowed(builtin, { code: 'x' }), /built-in script/);
  assert.throws(() => assertBuiltinPatchAllowed(builtin, { scopes: { machine: true } }), /built-in script/);
  assert.throws(() => assertBuiltinPatchAllowed(builtin, { name: 'New name', enabled: true }), /built-in script/,
    'enabled alongside another field still refuses because of the other field');
  assert.doesNotThrow(() => assertBuiltinPatchAllowed(builtin, { enabled: true }), 'enabled alone is allowed');
  assert.doesNotThrow(() => assertBuiltinPatchAllowed(builtin, {}), 'an empty patch is allowed');
  const userScript = fakeScript({ source: 'user' });
  assert.doesNotThrow(() => assertBuiltinPatchAllowed(userScript, { doc: 'rewritten' }), 'a non-builtin is never restricted here');
});

/* --------------------------------- catalog --------------------------------- */

test('scripts: listScripts merges builtins (settings-overridden) with the store\'s own', () => {
  const store = {
    data: {
      settings: { builtinScriptEnabled: {} },
      scripts: [fakeScript({ id: 'my-own-script', source: 'user', enabled: true })],
    },
  };
  // BUILTIN_SCRIPTS is genuinely empty right now (left for a follow-up change
  // to populate), so this only proves the merge includes the store's own and
  // that an unknown id looks up as missing.
  const all = listScripts(store);
  assert.ok(all.some((script) => script.id === 'my-own-script'));
  assert.equal(scriptById(store, 'my-own-script').source, 'user');
  assert.equal(scriptById(store, 'does-not-exist'), null);
  assert.equal(scriptById(store, ''), null);
});

/* -------------------------------- runScript -------------------------------- */

test('runScript refuses cleanly: unknown script, disabled, wrong scope', async () => {
  const missing = await runScript(null, null, {}, { scope: 'machine' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /does not exist/);

  const disabled = await runScript(null, fakeScript({ enabled: false }), {}, { scope: 'machine' });
  assert.equal(disabled.ok, false);
  assert.match(disabled.error, /switched off/);

  const wrongScope = await runScript(null, fakeScript({ scopes: { machine: false, workspace: true, vm: false } }), {}, { scope: 'machine' });
  assert.equal(wrongScope.ok, false);
  assert.match(wrongScope.error, /does not allow machine/);

  const badScope = await runScript(null, fakeScript(), {}, { scope: 'orbit' });
  assert.equal(badScope.ok, false);
  assert.match(badScope.error, /Unknown scope/);

  // workspace scope with no workspace bound (the manual-test-run case) refuses
  // before ever touching runSandboxShell/Docker.
  const noWorkspace = await runScript(null, fakeScript({ scopes: { machine: false, workspace: true, vm: false } }), {}, { scope: 'workspace' });
  assert.equal(noWorkspace.ok, false);
  assert.match(noWorkspace.error, /No workspace/);
});

test('runScript refuses cleanly when no runner is wired up for the scope', async () => {
  const machine = await runScript(null, fakeScript(), {}, { scope: 'machine' });
  assert.equal(machine.ok, false);
  assert.match(machine.error, /host runner/);

  const vmResult = await runScript(null, fakeScript(), {}, { scope: 'vm' });
  assert.equal(vmResult.ok, false);
  assert.match(vmResult.error, /VM runner/);
});

test('runScript builds one base64 command and maps a runner\'s result back', async () => {
  let seenCommand = '';
  const hostShell = async (command) => {
    seenCommand = command;
    return { ok: true, exit_code: 0, timed_out: false, stdout: 'hello\n', stderr: '' };
  };
  const result = await runScript(null, fakeScript(), { greeting: 'hi' }, { scope: 'machine', hostShell });

  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.stdout, 'hello\n');

  // The code and args travel as base64, decoded into /tmp files, run with the
  // args file as the one CLI argument, then cleaned up either way.
  assert.match(seenCommand, /base64 -d/);
  assert.match(seenCommand, /\/tmp\/autohydra-script-.*\.mjs/);
  assert.match(seenCommand, /\/tmp\/autohydra-script-.*-args\.json/);
  assert.match(seenCommand, /&& node '\/tmp\/[^']+\.mjs' '\/tmp\/[^']+-args\.json';/, 'node runtime runs with `node <file> <argsfile>`');
  assert.match(seenCommand, /rm -f/, 'temp files are cleaned up');
  const decodedCode = Buffer.from(fakeScript().code, 'utf8').toString('base64');
  assert.ok(seenCommand.includes(decodedCode), 'the script code is embedded as base64');
  const decodedArgs = Buffer.from(JSON.stringify({ greeting: 'hi' }), 'utf8').toString('base64');
  assert.ok(seenCommand.includes(decodedArgs), 'the args are embedded as base64');
});

test('runScript surfaces a denied machine-scope approval without throwing', async () => {
  const hostShell = async () => ({ ok: false, denied: true, error: 'The user did not approve this command.' });
  const result = await runScript(null, fakeScript(), {}, { scope: 'machine', hostShell });
  assert.equal(result.ok, false);
  assert.equal(result.denied, true);
});

test('runScript surfaces a runner that throws as a clean refusal', async () => {
  const hostShell = async () => {
    throw new Error('bash is not on PATH');
  };
  const result = await runScript(null, fakeScript(), {}, { scope: 'machine', hostShell });
  assert.equal(result.ok, false);
  assert.match(result.error, /bash is not on PATH/);
});
