/**
 * Host runtime for the desktop VM: Docker Desktop (or any docker CLI on PATH),
 * the `autohydra-vm` container, and winget installs.
 *
 *   createDockerManager  probe, launch and install Docker, then start the
 *                        container with the same flags as start.sh.
 *   wingetInstall        shared installer used by Ollama as well.
 *
 * Launching is a background job: the dashboard polls status while Docker
 * Desktop boots. Installing is only ever started by an explicit user action.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONTAINER = 'autohydra-vm';
export const IMAGE = 'autohydra-vm:latest';
export const VOLUME = 'autohydra-vm-home';
export const CONTAINER_PORT = 6080;
export const WINGET_IDS = { docker: 'Docker.DockerDesktop', ollama: 'Ollama.Ollama' };

// Docker Desktop's installer does not add itself to PATH on every machine, so
// the known locations are checked before falling back to `where docker`.
const CLI_PATHS = [
  'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
  'C:\\ProgramData\\DockerDesktop\\cli-bin\\docker.exe',
];
const DESKTOP_PATHS = [
  'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const exists = (file) => {
  try {
    return Boolean(file) && fs.existsSync(file);
  } catch {
    return false;
  }
};

/** The docker CLI, absolute when possible (Windows installers often miss PATH). */
export async function findDockerCli() {
  const configured = String(process.env.DOCKER_EXE || '').trim();
  if (configured && exists(configured)) return configured;
  const known = CLI_PATHS.find(exists);
  if (known) return known;
  try {
    const finder = process.platform === 'win32' ? 'where.exe' : 'which';
    const { stdout } = await execFile(finder, ['docker'], { timeout: 5000, windowsHide: true });
    const found = String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && exists(line));
    if (found) return found;
    if (process.platform !== 'win32' && String(stdout || '').trim()) return 'docker';
  } catch {
    /* not installed or not on PATH */
  }
  return '';
}

export function findDockerDesktop() {
  return DESKTOP_PATHS.find(exists) || '';
}

/** winget, if this computer has it. */
export async function findWinget() {
  if (process.platform !== 'win32') return '';
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const alias = path.join(local, 'Microsoft', 'WindowsApps', 'winget.exe');
  if (exists(alias)) return alias;
  try {
    const { stdout } = await execFile('where.exe', ['winget'], { timeout: 5000, windowsHide: true });
    return String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && exists(line)) || '';
  } catch {
    return '';
  }
}

export function wingetInstallArgs(id) {
  return [
    'install',
    '--id', id,
    '--exact',
    '--source', 'winget',
    '--accept-package-agreements',
    '--accept-source-agreements',
    '--silent',
  ];
}

/** The container flags start.sh uses. Kept here so both paths stay identical. */
export function dockerRunArgs({
  name = CONTAINER,
  image = IMAGE,
  volume = VOLUME,
  port = CONTAINER_PORT,
} = {}) {
  return [
    'run', '-d',
    '--name', name,
    '--hostname', 'autohydra-vm',
    '-p', `127.0.0.1:${port}:6080`,
    '-v', `${volume}:/home/autohydra`,
    image,
  ];
}

export function runCommand(file, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || (error ? error.message : '')),
        });
      },
    );
  });
}

function lastLine(text, max = 400) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^Downloading|^Installing|^\[-+\]|^\s*\S+%\s*$/.test(line));
  return lines.slice(-4).join(' ').slice(0, max);
}

const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;

/** The PowerShell that reruns winget behind a UAC prompt. Exported for tests. */
export function elevatedWingetScript(winget, id) {
  const args = wingetInstallArgs(id).map(psQuote).join(', ');
  return [
    `$p = Start-Process -FilePath ${psQuote(winget)} -ArgumentList @(${args}) -Verb RunAs -Wait -PassThru -ErrorAction Stop`,
    'exit $p.ExitCode',
  ].join('; ');
}

/**
 * winget without elevation. Never throws on a failed install: callers verify
 * the real post-install state, because winget's exit code is not that state.
 */
export async function wingetInstall(id, { timeout = 30 * 60 * 1000, log = () => {} } = {}) {
  const winget = await findWinget();
  if (!winget) {
    throw Object.assign(
      new Error('winget is not available on this computer, so AutoHydra cannot install it for you. Install it by hand, then press the launch button.'),
      { status: 501 },
    );
  }
  log(`winget install ${id}`);
  const got = await runCommand(winget, wingetInstallArgs(id), timeout);
  return { code: got.code, detail: lastLine(got.stderr || got.stdout), elevated: false };
}

/** Same install as an elevated child process: Windows shows the UAC prompt. */
export async function wingetInstallElevated(id, { timeout = 30 * 60 * 1000, log = () => {} } = {}) {
  const winget = await findWinget();
  if (!winget) return { code: -1, detail: 'winget is not available', elevated: true };
  log(`winget install ${id} (elevated)`);
  const got = await runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', elevatedWingetScript(winget, id)],
    timeout,
  );
  return { code: got.code, detail: lastLine(got.stderr || got.stdout), elevated: true };
}

function describeAttempt(result) {
  if (!result) return '';
  if (/cancel(?:l)?ed by the user/i.test(result.detail || '')) return 'You dismissed the Windows permission prompt.';
  if (result.detail) return result.detail;
  return result.elevated ? 'the elevated install did not complete.' : `winget exited with ${result.code}.`;
}

/**
 * Install, then ask `verify()` whether it actually landed; retry once elevated
 * if it did not. Docker Desktop needs an administrator install, and winget can
 * report failure after installing (or success without it), so the answer is the
 * probe, never the exit code.
 */
export async function wingetInstallWithRetry(id, { verify, timeout = 30 * 60 * 1000, log = () => {} } = {}) {
  const attempts = [];
  const first = await wingetInstall(id, { timeout, log });
  attempts.push(first);
  if (await verify()) return { installed: true, attempts, detail: '' };

  log(`winget ${id} left nothing installed (exit ${first.code}); retrying elevated`);
  const second = await wingetInstallElevated(id, { timeout, log });
  attempts.push(second);
  if (await verify()) return { installed: true, attempts, detail: '' };

  return { installed: false, attempts, detail: describeAttempt(second) || describeAttempt(first) };
}

export function createDockerManager({ root, dataDir, log = () => {}, autostart = true } = {}) {
  const logFile = path.join(dataDir, 'docker.log');
  let job = null;
  let cached = { at: 0, value: null };
  const state = { phase: 'idle', message: '', error: null, updatedAt: '' };

  function appendLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${line}\n`);
    } catch {
      /* logging must never take the runtime down */
    }
  }

  function setPhase(phase, message = '', error = null) {
    state.phase = phase;
    state.message = message;
    state.error = error;
    state.updatedAt = new Date().toISOString();
    cached.at = 0;
    if (message || error) appendLog(`${phase}: ${error || message}`);
  }

  async function daemonUp(cli) {
    const got = await runCommand(cli, ['info', '--format', '{{.ServerVersion}}'], 8000);
    return got.code === 0;
  }

  async function containerStatus(cli) {
    const got = await runCommand(cli, ['inspect', '-f', '{{.State.Running}}', CONTAINER], 10000);
    if (got.code !== 0) return { exists: false, running: false };
    return { exists: true, running: got.stdout.trim() === 'true' };
  }

  async function probe() {
    const cli = await findDockerCli();
    const daemon = cli ? await daemonUp(cli) : false;
    const container = daemon ? await containerStatus(cli) : { exists: false, running: false };
    return {
      platform: process.platform,
      installed: Boolean(cli),
      cliPath: cli,
      desktopExe: findDockerDesktop(),
      daemon,
      container,
      containerName: CONTAINER,
      image: IMAGE,
      port: CONTAINER_PORT,
      wingetId: WINGET_IDS.docker,
      installable: process.platform === 'win32',
      logFile,
    };
  }

  async function status({ fresh = false } = {}) {
    let base = cached.value;
    if (fresh || !base || Date.now() - cached.at > 3000) {
      base = await probe();
      cached = { at: Date.now(), value: base };
    }
    return {
      ...base,
      phase: state.phase,
      message: state.message,
      error: state.error,
      updatedAt: state.updatedAt,
      busy: Boolean(job),
    };
  }

  async function startDaemon(cli) {
    if (await daemonUp(cli)) return;
    const desktop = findDockerDesktop();
    if (!desktop) {
      throw new Error('Docker is installed, but Docker Desktop was not found. Start Docker yourself, or press Set up Docker to reinstall it.');
    }
    setPhase('launching', 'Opening Docker Desktop…');
    const child = spawn(desktop, [], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', (error) => appendLog(`could not open Docker Desktop: ${error.message}`));
    child.unref();

    const deadline = Date.now() + 180000;
    let last = '';
    while (Date.now() < deadline) {
      await sleep(2000);
      if (await daemonUp(cli)) {
        appendLog('docker daemon ready');
        return;
      }
      const got = await runCommand(cli, ['info'], 5000);
      const message = lastLine(got.stderr, 200);
      if (message && message !== last) {
        last = message;
        setPhase('launching', 'Waiting for Docker Desktop…', null);
        appendLog(`waiting: ${message}`);
      }
    }
    throw new Error('Docker Desktop did not become ready within 3 minutes. Open it once by hand so it can finish its WSL 2 setup, then press Launch Docker.');
  }

  async function startContainer(cli) {
    if ((await containerStatus(cli)).running) return;

    if ((await containerStatus(cli)).exists) {
      setPhase('starting-container', `Starting the ${CONTAINER} container…`);
      const started = await runCommand(cli, ['start', CONTAINER], 120000);
      if (started.code !== 0) {
        throw new Error(`Could not start the ${CONTAINER} container: ${lastLine(started.stderr)}`);
      }
      appendLog(`container ${CONTAINER} started`);
      return;
    }

    const image = await runCommand(cli, ['image', 'inspect', IMAGE], 20000);
    if (image.code !== 0) {
      if (!root) throw new Error(`The ${IMAGE} image is missing and its Dockerfile folder is unknown.`);
      setPhase('building-image', `Building ${IMAGE} (first run, a few minutes)…`);
      const built = await runCommand(cli, ['build', '-t', IMAGE, root], 30 * 60 * 1000);
      if (built.code !== 0) {
        throw new Error(`Could not build ${IMAGE}: ${lastLine(built.stderr)}`);
      }
      appendLog(`image ${IMAGE} built from ${root}`);
    }

    setPhase('starting-container', `Creating the ${CONTAINER} container…`);
    const created = await runCommand(cli, dockerRunArgs(), 120000);
    if (created.code !== 0) {
      throw new Error(`Could not create the ${CONTAINER} container: ${lastLine(created.stderr)}`);
    }
    appendLog(`container ${CONTAINER} created`);
  }

  async function bringUp() {
    const cli = await findDockerCli();
    if (!cli) {
      setPhase('needs-install', 'Docker is not installed.');
      return;
    }
    await startDaemon(cli);
    await startContainer(cli);
    setPhase('ready', 'Docker and the desktop container are running.');
  }

  /** Start Docker Desktop if needed, then start or create the container. */
  function launch() {
    if (job) return status({ fresh: true });
    setPhase('checking', 'Checking Docker…');
    job = bringUp()
      .catch((error) => {
        setPhase('error', error.message, error.message);
        log(`docker launch failed: ${error.message}`);
      })
      .finally(() => {
        job = null;
        cached.at = 0;
      });
    return status({ fresh: true });
  }

  /** Install Docker Desktop with winget. Only called from the dashboard button. */
  function install() {
    if (job) return status({ fresh: true });
    if (process.platform !== 'win32') {
      setPhase('error', 'Automatic install is Windows-only.', 'Automatic install is Windows-only.');
      throw Object.assign(new Error('Automatic install is Windows-only. Install Docker with your package manager, then press Launch Docker.'), { status: 400 });
    }
    setPhase('installing', 'Installing Docker Desktop with winget…');
    job = (async () => {
      try {
        const result = await wingetInstallWithRetry(WINGET_IDS.docker, {
          log,
          verify: async () => Boolean(findDockerDesktop()) || Boolean(await findDockerCli()),
        });
        cached.at = 0;
        if (result.installed) {
          setPhase('installed', 'Docker Desktop is installed. Press Launch Docker; its first start can ask to finish WSL 2 setup.');
        } else {
          const message = `Docker Desktop is still not installed: ${result.detail}`;
          setPhase('error', message, message);
        }
      } catch (error) {
        setPhase('error', error.message, error.message);
      }
    })().finally(() => {
      job = null;
      cached.at = 0;
    });
    return status({ fresh: true });
  }

  /** Called once on platform boot; never installs anything without the user. */
  function autoStart() {
    if (!autostart) return;
    const timer = setTimeout(() => {
      void launch();
    }, 1500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return { status, launch, install, autoStart, logFile };
}
