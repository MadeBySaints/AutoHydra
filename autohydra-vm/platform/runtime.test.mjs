import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMethod, chooseToolMethod, newerVersion } from './runtime.mjs';

test('runtime: newerVersion compares numeric segments and rejects downgrades', () => {
  assert.equal(newerVersion('2.6.3', '2.4.6'), true);
  assert.equal(newerVersion('2.5.1', '2.6.3'), false);
  assert.equal(newerVersion('2.6.3', '2.6.3'), false);
  assert.equal(newerVersion('2.10.0', '2.9.9'), true);
  assert.equal(newerVersion('', '2.4.6'), false);
  assert.equal(newerVersion('2.6.3', ''), false);
});

test('runtime: buildMethod keeps update state per installed copy', () => {
  const desktop = buildMethod({
    id: 'desktop', label: 'desktop app', installed: true, version: '2.4.6',
    latest: '2.6.3', path: 'C:\\OpenCode\\OpenCode.exe', canInstall: true, canUpdate: true,
  });
  assert.deepEqual(desktop, {
    id: 'desktop', label: 'desktop app', installed: true, version: '2.4.6', latest: '2.6.3',
    updateAvailable: true, updateKnown: true, path: 'C:\\OpenCode\\OpenCode.exe',
    canInstall: true, canUpdate: true, note: '',
  });

  const currentWinget = buildMethod({
    id: 'winget', label: 'winget', installed: true, version: '2.5.1', latest: '',
    canUpdate: true, updateAvailable: false, updateKnown: true,
  });
  assert.equal(currentWinget.updateAvailable, false);
  assert.equal(currentWinget.updateKnown, true, 'a winget row without an available column is current');

  const missingCli = buildMethod({
    id: 'cli', label: 'CLI', installed: false, version: '2.5.1', latest: '2.6.3',
    path: 'C:\\ignored\\opencode.cmd', canInstall: false, canUpdate: true, note: 'Needs Node.js (npm).',
  });
  assert.equal(missingCli.version, '', 'a missing copy never reports an installed version');
  assert.equal(missingCli.path, '', 'a missing copy never reports a path');
  assert.equal(missingCli.updateAvailable, false);
  assert.equal(missingCli.updateKnown, false);
  assert.equal(missingCli.canUpdate, false, 'an uninstalled method is not updatable');
  assert.equal(missingCli.latest, '2.6.3', 'latest stays available as the setup target');
});

test('runtime: chooseToolMethod picks the installed copy when no method is asked', () => {
  const methods = [
    buildMethod({ id: 'desktop', label: 'desktop app', installed: true, version: '2.4.6', latest: '2.6.3', canUpdate: true }),
    buildMethod({ id: 'winget', label: 'winget', installed: false, latest: '2.5.1', canInstall: true }),
    buildMethod({ id: 'cli', label: 'CLI', installed: false, latest: '2.6.3', canInstall: true }),
  ];
  const got = chooseToolMethod(methods, '', 'OpenCode');
  assert.equal(got.error, '');
  assert.equal(got.method.id, 'desktop');

  const cliOnly = [
    buildMethod({ id: 'winget', label: 'winget', installed: false, canInstall: true }),
    buildMethod({ id: 'cli', label: 'CLI', installed: true, version: '2.4.0', latest: '2.6.3', canUpdate: true }),
  ];
  assert.equal(chooseToolMethod(cliOnly, '', 'Codex CLI').method.id, 'cli');
});

test('runtime: chooseToolMethod accepts only valid explicit methods', () => {
  const methods = [
    buildMethod({ id: 'desktop', label: 'desktop app', installed: true, version: '2.4.6', latest: '2.6.3', canUpdate: true }),
    buildMethod({ id: 'winget', label: 'winget', installed: false, latest: '2.5.1', canInstall: true }),
    buildMethod({ id: 'cli', label: 'CLI', installed: false, version: '', latest: '2.6.3', canInstall: false, note: 'Needs Node.js (npm).' }),
  ];
  assert.equal(chooseToolMethod(methods, 'winget', 'OpenCode').method.id, 'winget', 'explicit setup mode is allowed');
  const unknown = chooseToolMethod(methods, 'scoop', 'OpenCode');
  assert.equal(unknown.method, null);
  assert.equal(unknown.error, 'Unknown update method for OpenCode: scoop.');
  const unavailable = chooseToolMethod(methods, 'cli', 'OpenCode');
  assert.equal(unavailable.method, null);
  assert.equal(unavailable.error, 'Needs Node.js (npm).');
});

test('runtime: chooseToolMethod offers winget first when OpenCode is missing', () => {
  const methods = [
    buildMethod({ id: 'desktop', label: 'desktop app', installed: false, latest: '2.6.3', canInstall: true }),
    buildMethod({ id: 'winget', label: 'winget', installed: false, latest: '2.5.1', canInstall: true }),
    buildMethod({ id: 'cli', label: 'CLI', installed: false, latest: '2.6.3', canInstall: true }),
  ];
  const got = chooseToolMethod(methods, '', 'OpenCode');
  assert.equal(got.error, '');
  assert.equal(got.method.id, 'winget', 'legacy default for a fresh OpenCode setup');
  assert.deepEqual(chooseToolMethod([], '', 'Nothing'), {
    method: null,
    error: 'No update method is available for Nothing.',
  });
});
