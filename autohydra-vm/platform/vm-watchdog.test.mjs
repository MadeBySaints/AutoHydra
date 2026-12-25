/** Quitting or killing AutoHydra must stop the desktop VM container. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DOCKER_CLI_PATHS as runtimeDockerPaths, createDockerManager, dockerStopArgs, stopDesktopContainer } from './runtime.mjs';
import { startVmWatchdog, vmWatchdogArgs, vmWatchdogLauncher, vmWatchdogMarker } from './vm-watchdog.mjs';
import { DOCKER_CLI_PATHS as shellDockerPaths, VM_MARKER_MAX_AGE_MS, findDockerCliSync, pruneVmWatchdogMarkers, stopVmOnQuit, vmWatchdogMarker as shellWatchdogMarker } from '../desktop/shell-logic.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, timeoutMs = 15000, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(stepMs);
  }
  return check();
}

const read = (file) => {
  try {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return ''; // the watchdog is writing the file
  }
};

test('the stop command gives Docker a short grace period', () => {
  assert.deepEqual(dockerStopArgs(), ['stop', '-t', '5', 'autohydra-vm']);
  assert.deepEqual(dockerStopArgs('other'), ['stop', '-t', '5', 'other']);
});

test('the platform stop helper stops a running container and tolerates nothing to stop', async () => {
  const calls = [];
  let mode = 'running';
  const fakeRun = (cli, args) => {
    calls.push([cli, ...args]);
    if (args[0] === 'info') return { code: mode === 'no-docker' ? 1 : 0, stdout: '27.0', stderr: '' };
    if (args[0] === 'inspect') {
      if (mode === 'missing') return { code: 1, stdout: '', stderr: 'No such object' };
      if (mode === 'inspect-denied') return { code: 1, stdout: '', stderr: 'permission denied' };
      return { code: 0, stdout: mode === 'stopped' ? 'false\n' : 'true\n', stderr: '' };
    }
    if (args[0] === 'stop') {
      return mode === 'stop-fails'
        ? { code: 1, stdout: '', stderr: 'Error: container is locked' }
        : { code: 0, stdout: 'autohydra-vm\n', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  const logs = [];

  const stopped = await stopDesktopContainer({ findCli: async () => '/docker', run: fakeRun, log: (line) => logs.push(line) });
  assert.deepEqual(stopped, { ok: true, stopped: true });
  assert.ok(logs.some((line) => line.includes('stopped the autohydra-vm VM')));
  assert.deepEqual(calls[calls.length - 1], ['/docker', 'stop', '-t', '5', 'autohydra-vm']);

  calls.length = 0;
  mode = 'stopped';
  assert.deepEqual(await stopDesktopContainer({ findCli: async () => '/docker', run: fakeRun }), { ok: true, stopped: false, reason: 'the autohydra-vm container is not running' });
  assert.ok(!calls.some((call) => call[1] === 'stop'), 'a stopped container needs no stop');

  calls.length = 0;
  mode = 'missing';
  assert.equal((await stopDesktopContainer({ findCli: async () => '/docker', run: fakeRun })).stopped, false);
  assert.ok(!calls.some((call) => call[1] === 'stop'));

  calls.length = 0;
  mode = 'no-docker';
  assert.deepEqual(await stopDesktopContainer({ findCli: async () => '/docker', run: fakeRun }), { ok: true, stopped: false, reason: 'Docker Desktop is not running' });
  assert.ok(!calls.some((call) => call[1] === 'inspect'));

  mode = 'stop-fails';
  const failed = await stopDesktopContainer({ findCli: async () => '/docker', run: fakeRun });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /container is locked/);

  mode = 'inspect-denied';
  const denied = await stopDesktopContainer({ findCli: async () => '/docker', run: fakeRun });
  assert.equal(denied.ok, false, 'only a missing container counts as nothing to stop');
  assert.match(denied.error, /permission denied/);

  assert.equal((await stopDesktopContainer({ findCli: async () => '', run: fakeRun })).ok, true);
  const thrown = await stopDesktopContainer({ findCli: async () => { throw new Error('boom'); }, run: fakeRun });
  assert.equal(thrown.ok, false);
  assert.match(thrown.error, /boom/);
});

test('a launch that does not manage the VM never stops the real container', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-manager-stop-'));
  try {
    const manager = createDockerManager({ root: '', dataDir: dir, autostart: false });
    const result = await manager.stop();
    assert.equal(result.skipped, true);
    assert.equal(result.stopped, false);
    assert.equal(manager.status instanceof Function, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the shell stops the VM synchronously and never blocks a quit on a bad Docker', () => {
  const calls = [];
  const running = (file, args) => {
    calls.push([file, ...args]);
    if (args[0] === 'inspect') return { status: 0, stdout: 'true\r\n', stderr: '' };
    return { status: 0, stdout: 'autohydra-vm\r\n', stderr: '' };
  };
  assert.deepEqual(stopVmOnQuit({ docker: 'C:\\docker.exe', run: running }), { ok: true, stopped: true });
  assert.deepEqual(calls[0], ['C:\\docker.exe', 'inspect', '-f', '{{.State.Running}}', 'autohydra-vm']);
  assert.deepEqual(calls[1], ['C:\\docker.exe', 'stop', '-t', '5', 'autohydra-vm']);

  const notRunning = [];
  const stopped = stopVmOnQuit({
    docker: 'docker',
    run: (file, args) => { notRunning.push(args[0]); return { status: 0, stdout: 'false\r\n', stderr: '' }; },
  });
  assert.deepEqual(stopped, { ok: true, stopped: false, reason: 'the VM is not running' });
  assert.deepEqual(notRunning, ['inspect'], 'nothing is stopped when the VM is already off');

  const absent = stopVmOnQuit({
    docker: 'docker',
    run: () => ({ status: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }),
  });
  assert.equal(absent.ok, true, 'a missing daemon means there is no VM to stop');
  assert.equal(absent.stopped, false);

  const inspectDenied = stopVmOnQuit({
    docker: 'docker',
    run: () => ({ status: 1, stdout: '', stderr: 'permission denied' }),
  });
  assert.equal(inspectDenied.ok, false, 'an inspect error other than nothing-to-stop is not reported as clean');
  assert.match(inspectDenied.reason, /permission denied/);

  assert.equal(stopVmOnQuit({ docker: '' }).ok, true);

  const refused = stopVmOnQuit({
    docker: 'docker',
    run: (file, args) => (args[0] === 'inspect' ? { status: 0, stdout: 'true\r\n' } : { status: 1, stderr: 'Error: access denied' }),
  });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /access denied/);

  const timedOut = stopVmOnQuit({
    docker: 'docker',
    run: (file, args) => (args[0] === 'inspect' ? { status: 0, stdout: 'true\r\n' } : { error: Object.assign(new Error('spawnSync docker ETIMEDOUT'), { code: 'ETIMEDOUT' }), status: null }),
  });
  assert.equal(timedOut.ok, false, 'a timed-out stop is not reported as clean so the watchdog retries');
  assert.equal(stopVmOnQuit({ docker: 'docker', run: () => ({ error: Object.assign(new Error('spawnSync docker ENOENT'), { code: 'ENOENT' }), status: null }) }).ok, true);
});

test('the shell finds the docker CLI without an async lookup', () => {
  assert.equal(
    findDockerCliSync({ env: { DOCKER_EXE: 'C:\\Tools\\docker.exe' }, platform: 'win32', exists: (file) => file === 'C:\\Tools\\docker.exe' }),
    'C:\\Tools\\docker.exe',
  );
  assert.equal(
    findDockerCliSync({ env: {}, platform: 'win32', exists: (file) => file === 'C:\\ProgramData\\DockerDesktop\\cli-bin\\docker.exe' }),
    'C:\\ProgramData\\DockerDesktop\\cli-bin\\docker.exe',
  );
  const onPath = findDockerCliSync({
    env: {},
    platform: 'win32',
    exists: (file) => file === 'C:\\bin\\docker.exe',
    run: () => ({ status: 0, stdout: 'INFO: not found\r\nC:\\bin\\docker.exe\r\n' }),
  });
  assert.equal(onPath, 'C:\\bin\\docker.exe');
  assert.equal(findDockerCliSync({ env: {}, platform: 'win32', exists: () => false, run: () => ({ status: 1, stdout: '' }) }), '');
  assert.equal(findDockerCliSync({ env: {}, platform: 'linux', exists: () => false, run: () => ({ status: 0, stdout: '/usr/bin/docker\n' }) }), 'docker');
});

test('the watchdog and the shell use the same marker path', () => {
  const dataDir = path.join(os.tmpdir(), 'autohydra-marker');
  assert.equal(vmWatchdogMarker(dataDir, 1234), shellWatchdogMarker(dataDir, 1234));
  assert.equal(path.basename(vmWatchdogMarker(dataDir, 1234)), 'vm-watchdog.1234.stop');
  assert.equal(vmWatchdogMarker(dataDir, 0).endsWith('vm-watchdog.0.stop'), true);
});

test('the shell and the platform know the same Docker CLI paths', () => {
  assert.deepEqual(shellDockerPaths, runtimeDockerPaths);
  assert.ok(shellDockerPaths.every((file) => file.startsWith('C:\\')));
});

test('expired clean-quit markers are pruned and fresh markers and other data files are kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-markers-'));
  try {
    const now = Date.now();
    const keep = ['platform.json', 'docker.log', 'vm-watchdog.log', 'vm-watchdog.notes'];
    for (const name of [...keep, 'vm-watchdog.111.stop', 'vm-watchdog.222.stop']) fs.writeFileSync(path.join(dir, name), 'x');
    const old = new Date(now - VM_MARKER_MAX_AGE_MS - 60000);
    fs.utimesSync(path.join(dir, 'vm-watchdog.111.stop'), old, old);
    pruneVmWatchdogMarkers(dir, { now });
    const left = fs.readdirSync(dir).sort();
    assert.deepEqual(left, [...keep, 'vm-watchdog.222.stop'].sort(), 'a fresh marker may still be read by a watchdog');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the watchdog launcher quotes paths and passes the watch settings', () => {
  const args = vmWatchdogArgs({
    scriptPath: 'C:\\Program Files\\AutoHydra\\vm-watchdog.ps1',
    watchPid: 42,
    watchName: 'AutoHydra',
    dockerCli: 'C:\\Program Files\\Docker\\docker.exe',
    marker: 'C:\\data\\vm-watchdog.42.stop',
    logFile: 'C:\\data\\vm-watchdog.log',
    pollMs: 500,
  });
  assert.equal(args[args.indexOf('-WatchPid') + 1], '42');
  assert.equal(args[args.indexOf('-WatchName') + 1], 'AutoHydra');
  assert.equal(args[args.indexOf('-Docker') + 1], 'C:\\Program Files\\Docker\\docker.exe');
  assert.equal(args[args.indexOf('-Container') + 1], 'autohydra-vm');
  assert.equal(args[args.indexOf('-PollMs') + 1], '500');
  const launch = vmWatchdogLauncher({ args, powershell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' });
  assert.equal(launch.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  const command = launch.args.join(' ');
  assert.match(command, /Start-Process/);
  assert.match(command, /-WindowStyle Hidden/);
  assert.match(command, /"C:\\Program Files\\AutoHydra\\vm-watchdog\.ps1"/);
  assert.match(command, /"C:\\Program Files\\Docker\\docker\.exe"/);
  assert.equal(launch.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(startVmWatchdog({ platform: 'linux', watchPid: 1, dataDir: os.tmpdir() }), false, 'only Windows arms the watchdog');
});

test('the watchdog stops the VM with docker after the app process is killed', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-watchdog-'));
  const calls = path.join(dir, 'docker-calls.log');
  const fakeDocker = path.join(dir, 'fake-docker.cmd');
  fs.writeFileSync(fakeDocker, `@echo off\r\necho %*>>"${calls}"\r\nexit /b 0\r\n`);
  const dummy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const logFile = path.join(dir, 'vm-watchdog.log');
  const watchName = path.basename(process.execPath, path.extname(process.execPath));
  t.after(() => {
    try { dummy.kill(); } catch { /* already gone */ }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  assert.equal(startVmWatchdog({ watchPid: dummy.pid, watchName, dockerCli: fakeDocker, dataDir: dir, pollMs: 100 }), true);
  const watching = await until(() => read(logFile).includes(`watching pid ${dummy.pid}`), 12000);
  assert.ok(watching, `watchdog did not start:\n${read(logFile)}`);
  dummy.kill();
  const called = await until(() => read(calls).includes('stop -t 5 autohydra-vm'), 15000);
  assert.ok(called, `watchdog did not stop the VM:\n${read(logFile)}\n${read(calls)}`);
  const logged = await until(() => read(logFile).includes('VM stopped'), 8000);
  assert.ok(logged, read(logFile));
});

test('a clean quit marker makes the watchdog exit without running docker', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-watchdog-clean-'));
  const calls = path.join(dir, 'docker-calls.log');
  const fakeDocker = path.join(dir, 'fake-docker.cmd');
  fs.writeFileSync(fakeDocker, `@echo off\r\necho %*>>"${calls}"\r\nexit /b 0\r\n`);
  const dummy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const logFile = path.join(dir, 'vm-watchdog.log');
  const marker = shellWatchdogMarker(dir, dummy.pid);
  const watchName = path.basename(process.execPath, path.extname(process.execPath));
  t.after(() => {
    try { dummy.kill(); } catch { /* already gone */ }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  assert.equal(startVmWatchdog({ watchPid: dummy.pid, watchName, dockerCli: fakeDocker, dataDir: dir, pollMs: 100 }), true);
  assert.ok(await until(() => read(logFile).includes(`watching pid ${dummy.pid}`), 12000), read(logFile));
  fs.writeFileSync(marker, 'stopped');
  dummy.kill();
  assert.ok(await until(() => !fs.existsSync(marker), 10000), 'the watchdog removes the marker');
  assert.ok(await until(() => read(logFile).includes('app closed cleanly'), 8000), read(logFile));
  await sleep(400);
  assert.equal(read(calls), '', 'a clean quit must not run docker stop again');
});
