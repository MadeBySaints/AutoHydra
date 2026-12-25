/**
 * Watchdog for the AutoHydra desktop VM.
 *
 * If AutoHydra dies without a clean quit — End task, taskkill, a crash — the
 * desktop container must not keep running. A clean quit stops the VM and writes
 * a marker file first, so the watchdog sees the marker and exits quietly.
 * Otherwise the watchdog stops the container itself with `docker stop`.
 *
 * Windows only: a hidden PowerShell process is started through a short-lived
 * launcher, so it is not in AutoHydra's process tree and survives a tree kill.
 * On other systems the platform's signal and stdin handlers stop the VM.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTAINER, childEnv } from './runtime.mjs';

const SCRIPT = fileURLToPath(new URL('./vm-watchdog.ps1', import.meta.url));
const MARKER_MAX_AGE_MS = 60 * 60 * 1000;

/** The marker a clean quit writes, keyed by the watched pid. Mirrored in desktop/shell-logic.mjs. */
export function vmWatchdogMarker(dataDir, watchPid) {
  return path.join(dataDir, `vm-watchdog.${Number(watchPid) || 0}.stop`);
}

/** The hidden watchdog's own arguments; exported for tests. */
export function vmWatchdogArgs({
  scriptPath = SCRIPT,
  watchPid,
  watchName = '',
  dockerCli = '',
  container = CONTAINER,
  marker = '',
  logFile = '',
  pollMs = 750,
} = {}) {
  return [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', scriptPath,
    '-WatchPid', String(Number(watchPid) || 0),
    '-WatchName', String(watchName || ''),
    '-Docker', String(dockerCli || 'docker'),
    '-Container', String(container || CONTAINER),
    '-Marker', String(marker || ''),
    '-LogFile', String(logFile || ''),
    '-PollMs', String(Number(pollMs) || 750),
  ];
}

/** Windows PowerShell's absolute path: the app can run with a minimal PATH. */
export function powershellExe(env = process.env) {
  return path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** Quote one argument for a Windows command line (Start-Process -ArgumentList). */
function windowsArgs(args) {
  return args
    .map((value) => (/[\s"]/u.test(String(value)) ? `"${String(value).replace(/"/g, '\\"')}"` : String(value)))
    .join(' ');
}

/**
 * The short-lived launcher that starts the watchdog with Start-Process. The
 * launcher exits at once, so the watchdog is not a child of AutoHydra and
 * survives `taskkill /T`. Exported for tests.
 */
export function vmWatchdogLauncher({ args, powershell = powershellExe(), env = process.env } = {}) {
  const line = windowsArgs(args).replace(/'/g, "''");
  const file = String(powershell).replace(/'/g, "''");
  return {
    file: powershell,
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `Start-Process -FilePath '${file}' -ArgumentList '${line}' -WindowStyle Hidden`],
    env: childEnv(env),
  };
}

/** Start the hidden watchdog for `watchPid`. Returns false when there is nothing to arm. */
export function startVmWatchdog({
  watchPid,
  watchName = '',
  dockerCli = '',
  container = CONTAINER,
  dataDir,
  log = () => {},
  platform = process.platform,
  pollMs = 750,
} = {}) {
  if (platform !== 'win32' || !watchPid || !dataDir) return false;
  const marker = vmWatchdogMarker(dataDir, watchPid);
  const logFile = path.join(dataDir, 'vm-watchdog.log');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    // Remove markers from much earlier launches only: the previous launch's
    // watchdog may still have to read a fresh one.
    const now = Date.now();
    for (const name of fs.readdirSync(dataDir)) {
      if (!/^vm-watchdog\.\d+\.stop$/.test(name)) continue;
      const file = path.join(dataDir, name);
      try {
        if (now - fs.statSync(file).mtimeMs > MARKER_MAX_AGE_MS) fs.rmSync(file, { force: true });
      } catch {
        /* gone or busy */
      }
    }
  } catch {
    /* best effort */
  }
  const args = vmWatchdogArgs({
    watchPid,
    watchName,
    dockerCli: dockerCli || 'docker',
    container,
    marker,
    logFile,
    pollMs,
  });
  const launch = vmWatchdogLauncher({ args });
  try {
    // Not detached: the launcher itself exits at once after Start-Process, which
    // leaves the watchdog outside AutoHydra's process tree. (On Windows a detached
    // PowerShell could not run Start-Process.)
    const child = spawn(launch.file, launch.args, {
      env: launch.env,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', (error) => log(`VM watchdog failed to start: ${error.message}`));
    child.unref();
    return true;
  } catch (error) {
    log(`VM watchdog failed to start: ${error.message}`);
    return false;
  }
}
