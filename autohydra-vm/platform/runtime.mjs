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
import {
  downloadOpencodeInstaller,
  fetchOpencodeDesktopFeed,
  opencodeCliLatest,
  pickOpencodeInstaller,
} from './opencode-desktop.mjs';
import {
  OLLAMA_SILENT_ARGS,
  elevatedInstallerScript,
  fetchOllamaUpdate,
  ollamaUpdateChoice,
  ollamaVerifyScript,
  runOllamaOfficialUpdate,
} from './ollama-update.mjs';

export const CONTAINER = 'autohydra-vm';
export const IMAGE = 'autohydra-vm:latest';
export const VOLUME = 'autohydra-vm-home';
export const CONTAINER_PORT = 6080;
// The packages the dashboard can install and update with winget. `claude` is
// the Claude desktop app; the Claude route itself still needs an API key.
export const WINGET_IDS = {
  docker: 'Docker.DockerDesktop',
  ollama: 'Ollama.Ollama',
  llamacpp: 'HuggingFace.Llama',
  freellmapi: 'TashfeenAhmed.FreeLLMAPI',
  codex: 'OpenAI.Codex',
  claude: 'Anthropic.Claude',
  opencode: 'Anomaly.OpenCode',
};

// The FreeLLMAPI desktop app is a per-user Electron install. A portable copy or
// a custom location can be pointed at with FREELLMAPI_EXE.
const FLE_PATHS = [
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'freellmapi-desktop', 'FreeLLMAPI.exe'),
  'C:\\Program Files\\FreeLLMAPI\\FreeLLMAPI.exe',
];

export function findFreeLLMAPI() {
  const configured = String(process.env.FREELLMAPI_EXE || '').trim();
  if (configured && exists(configured)) return configured;
  return FLE_PATHS.find(exists) || '';
}

/**
 * The environment for the desktop apps we start. The packaged platform is itself
 * an Electron child (desktop/main.mjs runs it with ELECTRON_RUN_AS_NODE=1), and a
 * child inherits that: another Electron app then starts as plain Node, exits in
 * ~100 ms without a window or its server, and the launch only looks like a
 * timeout. Strip it before spawning anything that is its own GUI app.
 */
export function childEnv(base = process.env) {
  const env = { ...base };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

// OpenCode installs as a desktop app as well as a CLI, and the app bundles the
// CLI: up to 2.5 in resources/opencode-cli.exe beside OpenCode.exe, and from
// 2.6 at the install root as opencode-cli.exe beside opencode-desktop.exe. A
// desktop-only install therefore has no `opencode` on PATH yet still answers
// --version there.
const OPENCODE_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'ai.opencode.desktop');
export const OPENCODE_GUI_NAMES = ['OpenCode', 'opencode-desktop'];

/** The bundled OpenCode CLI (a desktop install), or '' when there is none. */
export function findOpencodeCli(dir = OPENCODE_DIR) {
  const configured = String(process.env.OPENCODE_CLI || '').trim();
  if (configured && exists(configured)) return configured;
  return [
    path.join(dir, 'resources', 'opencode-cli.exe'),
    path.join(dir, 'opencode-cli.exe'),
  ].find(exists) || '';
}

/** The OpenCode desktop app itself, or '' when it is not installed. */
export function findOpencodeApp(dir = OPENCODE_DIR) {
  return [
    path.join(dir, 'OpenCode.exe'),
    path.join(dir, 'opencode-desktop.exe'),
    'C:\\Program Files\\OpenCode\\OpenCode.exe',
  ].find(exists) || '';
}

// OpenCode 2 keeps one shared background server per user account. Its port is
// fixed per platform unless `opencode service set port` changed it, and
// `opencode service status` prints the address (or "stopped"). Show that address
// on the row the way FreeLLMAPI shows its router.
export function opencodeDefaultUrl() {
  return process.platform === 'win32' ? '127.0.0.1:28894' : '127.0.0.1:49374';
}

let opencodeServerCache = { at: 0, value: null };

/** `{ url, running }` for OpenCode's server: its own report, then the default. */
async function opencodeServer() {
  const fallback = String(process.env.OPENCODE_URL || '').trim() || opencodeDefaultUrl();
  if (opencodeServerCache.value && Date.now() - opencodeServerCache.at < 10000) return opencodeServerCache.value;
  const exe = await findPathOpencodeCli() || findOpencodeCli();
  let result = { url: fallback, running: false };
  if (exe) {
    const got = await runCli(exe, ['service', 'status'], 5000);
    const text = String(got.stdout || '').trim();
    if (got.code === 0 && !/^stopped/i.test(text)) {
      const match = text.match(/\d{1,3}(?:\.\d{1,3}){3}:\d+/);
      result = { url: match ? match[0] : fallback, running: true };
    }
  }
  opencodeServerCache = { at: Date.now(), value: result };
  return result;
}

// Docker Desktop's installer does not add itself to PATH on every machine, so
// the known locations are checked before falling back to `where docker`.
export const DOCKER_CLI_PATHS = [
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
  const known = DOCKER_CLI_PATHS.find(exists);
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

/**
 * Docker Desktop has no "start minimised" switch (docker/roadmap#502) and its
 * dashboard window lands on top of whatever the owner was doing. AutoHydra only
 * needs the engine, so the launch below turns off the window Docker would open at
 * startup: the whale stays in the tray and only the engine comes up.
 */
export function dockerSettingsFile() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Docker', 'settings-store.json');
}

function readDockerSettings(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** True when Docker Desktop would open its dashboard window at startup. */
export function dockerDashboardOpens(file = dockerSettingsFile()) {
  const settings = readDockerSettings(file);
  return Boolean(settings) && settings.openUIOnStartupDisabled !== true;
}

/**
 * Ask Docker Desktop to stay in the tray the next time it starts. Returns the
 * file it changed, or '' when the settings are missing or already quiet. Only
 * called while the daemon is down, so a running Docker cannot write its own copy
 * of the file back over this.
 */
export function quietDockerDashboard(file = dockerSettingsFile()) {
  const settings = readDockerSettings(file);
  if (!settings || settings.openUIOnStartupDisabled === true) return '';
  settings.openUIOnStartupDisabled = true;
  try {
    fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
    return file;
  } catch {
    return '';
  }
}

/**
* runCommand with a clean environment: an app this process starts must never
* inherit ELECTRON_RUN_AS_NODE, or Docker Desktop boots as plain Node and exits.
 */
export function runCommandClean(file, args, timeout = 30000) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env: childEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (code, fallback = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: stderr || fallback });
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }, timeout);
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 65536) stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 65536) stderr += String(chunk);
    });
    child.on('error', (error) => finish(1, error.message));
    child.on('close', (code) => finish(typeof code === 'number' ? code : 1));
  });
}

export function findDockerDesktop() {
  return DESKTOP_PATHS.find(exists) || '';
}

/**
 * winget, if this computer has it. On Windows it is usually an app execution
 * alias, which existsSync cannot see, so the command is asked for its version
 * as well; a bare `winget` that answers is returned as the command.
 */
export async function findWinget() {
  if (process.platform !== 'win32') return '';
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [path.join(local, 'Microsoft', 'WindowsApps', 'winget.exe')];
  try {
    const base = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps');
    for (const entry of fs.readdirSync(base)) {
      if (entry.startsWith('Microsoft.DesktopAppInstaller_')) candidates.push(path.join(base, entry, 'winget.exe'));
    }
  } catch {
    /* the WindowsApps folder is readable only on some installs */
  }
  const known = candidates.find(exists);
  if (known) return known;
  const located = await runCommand('where.exe', ['winget'], 5000);
  const onPath = String(located.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && exists(line));
  if (onPath) return onPath;
  const probe = await runCommand('winget', ['--version'], 8000);
  return probe.code === 0 ? 'winget' : '';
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

/** `winget upgrade` refreshes an installed package in place. */
export function wingetUpgradeArgs(id) {
  return [
    'upgrade',
    '--id', id,
    '--exact',
    '--source', 'winget',
    '--accept-package-agreements',
    '--accept-source-agreements',
    '--include-unknown',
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

/** Flags that stop the desktop container on exit: a 5 second grace, then Docker ends it. */
export function dockerStopArgs(container = CONTAINER) {
  return ['stop', '-t', '5', container];
}

/** True when docker says the daemon is unreachable or the container does not exist. */
export function dockerNothingToStop(text) {
  return /no such (?:container|object)|cannot connect to the docker daemon|is the docker daemon running|docker daemon is not running|error during connect/i.test(String(text || ''));
}

/**
 * Stop the desktop container and wait for it to end. Shared by the platform's
 * exit paths; never throws. A stopped or missing container counts as done.
 */
export async function stopDesktopContainer({
  findCli = findDockerCli,
  run = runCommand,
  timeout = 15000,
  log = () => {},
} = {}) {
  try {
    const cli = await findCli();
    if (!cli) return { ok: true, stopped: false, reason: 'Docker is not installed' };
    const daemon = await run(cli, ['info', '--format', '{{.ServerVersion}}'], 8000);
    if (daemon.code !== 0) return { ok: true, stopped: false, reason: 'Docker Desktop is not running' };
    const state = await run(cli, ['inspect', '-f', '{{.State.Running}}', CONTAINER], 10000);
    if (state.code !== 0) {
      const detail = lastLine(String(state.stderr || ''));
      if (dockerNothingToStop(detail)) return { ok: true, stopped: false, reason: `the ${CONTAINER} container does not exist` };
      const error = detail || `docker inspect exited ${state.code}`;
      log(`could not check the ${CONTAINER} VM: ${error}`);
      return { ok: false, stopped: false, error };
    }
    if (String(state.stdout || '').trim() !== 'true') return { ok: true, stopped: false, reason: `the ${CONTAINER} container is not running` };
    const stopped = await run(cli, dockerStopArgs(), timeout);
    if (stopped.code !== 0) {
      const error = lastLine(String(stopped.stderr || '')) || `docker stop exited ${stopped.code}`;
      log(`could not stop the ${CONTAINER} VM: ${error}`);
      return { ok: false, stopped: false, error };
    }
    log(`stopped the ${CONTAINER} VM`);
    return { ok: true, stopped: true };
  } catch (error) {
    log(`could not stop the ${CONTAINER} VM: ${error.message}`);
    return { ok: false, stopped: false, error: error.message };
  }
}

export function runCommand(file, args, timeout = 30000, { windowsVerbatimArguments = false } = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, windowsVerbatimArguments },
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

/**
 * Run a command and read its output as it arrives. A winget install can take
 * minutes and prints its own bar, so the caller gets the chunks while the tool
 * is still running. The result has the same shape as runCommand.
 */
export function runStreaming(file, args, { timeout = 30 * 60 * 1000, onChunk = () => {}, windowsVerbatimArguments = false } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments });
    const finish = (code, fallback = '') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr: stderr || fallback });
    };
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }, timeout);
    const read = (which) => (chunk) => {
      const text = String(chunk);
      if (which === 'stdout') {
        if (stdout.length < 1024 * 1024) stdout += text;
      } else if (stderr.length < 1024 * 1024) {
        stderr += text;
      }
      try {
        onChunk(text, which);
      } catch {
        /* a progress callback must never break the job */
      }
    };
    child.stdout.on('data', read('stdout'));
    child.stderr.on('data', read('stderr'));
    child.on('error', (error) => finish(1, error.message));
    child.on('close', (code) => finish(typeof code === 'number' ? code : 1));
  });
}

/* --------------------------- CLI runner and modes -------------------------- */

const isBatchFile = (file) => /\.(cmd|bat)$/i.test(String(file || ''));

// npm installs a `.cmd` shim on Windows; child_process cannot run that directly,
// so wrap only batch files through cmd.exe and leave .exe calls untouched.
function cliInvocation(file, args = []) {
  if (process.platform !== 'win32' || !isBatchFile(file)) return { file, args, verbatim: false };
  const quote = (value) => `"${String(value).replace(/"/g, '\\"')}"`;
  const argLine = args.map(quote).join(' ');
  const line = argLine
    ? `""${String(file).replace(/"/g, '\\"')}" ${argLine}"`
    : `""${String(file).replace(/"/g, '\\"')}""`;
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', line], verbatim: true };
}

function runCli(file, args, timeout = 30000) {
  const call = cliInvocation(file, args);
  return runCommand(call.file, call.args, timeout, { windowsVerbatimArguments: call.verbatim });
}

function runCliStreaming(file, args, opts = {}) {
  const call = cliInvocation(file, args);
  return runStreaming(call.file, call.args, { ...opts, windowsVerbatimArguments: call.verbatim });
}

// A standalone OpenCode CLI can come from npm or a manual install on PATH. The
// desktop bundle's resources/opencode-cli.exe is not a second CLI copy, but a
// real PATH entry that happens to point there is still a PATH install.
async function findPathOpencodeCli(desktopCli = findOpencodeCli()) {
  const onPath = await commandExe('opencode');
  if (onPath) return onPath;
  const npmDir = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm');
  const bundled = desktopCli ? path.resolve(desktopCli).toLowerCase() : '';
  for (const name of ['opencode.exe', 'opencode.cmd', 'opencode']) {
    const candidate = path.join(npmDir, name);
    if (!exists(candidate)) continue;
    if (bundled && path.resolve(candidate).toLowerCase() === bundled) continue;
    return candidate;
  }
  return '';
}

export function opencodeDesktopVersionFile(appPath) {
  if (!appPath) return '';
  const dir = path.dirname(appPath);
  for (const file of [
    path.join(dir, 'resources', 'opencode-cli.version'),
    path.join(dir, 'opencode-cli.version'),
  ]) {
    try {
      const text = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)[0] || '';
      return text.match(/\d+\.\d+[^\s]*/)?.[0] || text;
    } catch {
      /* try the next layout */
    }
  }
  return '';
}

/** One update/setup mode for a tool. Exported for tests and the Runtime card. */
export function buildMethod({
  id = '',
  label = '',
  installed = false,
  version = '',
  latest = '',
  path: cliPath = '',
  canInstall = false,
  canUpdate = false,
  note = '',
  updateAvailable = undefined,
  updateKnown = undefined,
} = {}) {
  const isInstalled = Boolean(installed);
  const installedVersion = isInstalled ? String(version || '') : '';
  const latestVersion = String(latest || '');
  const known = isInstalled && (updateKnown === undefined
    ? Boolean(installedVersion && latestVersion)
    : Boolean(updateKnown));
  const available = isInstalled && (updateAvailable === undefined
    ? (known && newerVersion(latestVersion, installedVersion))
    : Boolean(updateAvailable));
  return {
    id: String(id || ''),
    label: String(label || ''),
    installed: isInstalled,
    version: installedVersion,
    latest: latestVersion,
    updateAvailable: available,
    updateKnown: known,
    path: isInstalled ? String(cliPath || '') : '',
    canInstall: Boolean(canInstall),
    canUpdate: Boolean(isInstalled && canUpdate),
    note: String(note || ''),
  };
}

/**
 * Choose the one explicit update/setup mode. Installed copies win; an explicit
 * request must exist and be usable; with nothing installed, winget is the
 * legacy default before the remaining installable modes.
 */
export function chooseToolMethod(methods = [], requested = '', toolName = '') {
  const list = Array.isArray(methods) ? methods.filter((method) => method && method.id) : [];
  const wanted = String(requested || '').trim();
  if (wanted) {
    const method = list.find((entry) => entry.id === wanted);
    if (!method) {
      const label = toolName ? ` for ${toolName}` : '';
      return { method: null, error: `Unknown update method${label}: ${wanted}.` };
    }
    if (method.installed) {
      if (method.canUpdate === false) {
        return { method: null, error: method.note || `${method.label || method.id} cannot update this copy.` };
      }
    } else if (!method.canInstall) {
      const label = toolName || 'This tool';
      return { method: null, error: method.note || `${method.label || method.id} setup is not available for ${label}.` };
    }
    return { method, error: '' };
  }
  const chosen = list.find((method) => method.installed && method.canUpdate !== false)
    || list.find((method) => method.installed)
    || list.find((method) => method.id === 'winget' && method.canInstall)
    || list.find((method) => method.canInstall)
    || list[0]
    || null;
  if (!chosen) {
    const label = toolName ? ` for ${toolName}` : '';
    return { method: null, error: `No update method is available${label}.` };
  }
  if (chosen.installed && chosen.canUpdate === false) {
    return { method: null, error: chosen.note || `${chosen.label || chosen.id} cannot update this copy.` };
  }
  if (!chosen.installed && !chosen.canInstall) {
    const label = toolName || 'This tool';
    return { method: null, error: chosen.note || `${chosen.label || chosen.id} setup is not available for ${label}.` };
  }
  return { method: chosen, error: '' };
}

const BYTE_UNITS = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };
// winget prints `1.24 GB` in English and `1,24 GB` on a localised build.
const toNumber = (value) => Number(String(value).replace(',', '.'));
const toBytes = (value, unit) => toNumber(value) * (BYTE_UNITS[String(unit).toLowerCase()] || 1);

/**
 * The percentage and byte counts from winget's download bar, e.g.
 * `  512 MB / 1.24 GB`. winget redraws one line, so the last pair in the chunk
 * is the current position. Returns null for output that is not a bar: a made-up
 * percentage would be worse than none, and the card then shows an indeterminate
 * bar instead.
 */
export function parseWingetProgress(text) {
  const source = String(text || '');
  const bars = [...source.matchAll(/(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB)\s*\/\s*(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB)/gi)];
  const bar = bars[bars.length - 1];
  if (bar) {
    const total = toBytes(bar[3], bar[4]);
    const done = toBytes(bar[1], bar[2]);
    if (total > 0 && done >= 0) {
      return { percent: Math.max(0, Math.min(100, Math.round((done / total) * 100))), done, total };
    }
  }
  const percent = [...source.matchAll(/(\d{1,3})\s*%/g)].pop();
  return percent ? { percent: Math.min(100, Number(percent[1])), done: 0, total: 0 } : null;
}

/** Which part of a winget run this output belongs to, or '' when it says nothing. */
export function wingetStage(text) {
  const tail = String(text || '').slice(-400);
  if (/(verifying|verified .*hash|hash mismatch)/i.test(tail)) return 'verifying';
  if (/(starting package install|installing|extracting|uninstalling)/i.test(tail)) return 'installing';
  if (/(downloading|found \S+ \[)/i.test(tail)) return 'downloading';
  return '';
}

/**
 * Live progress for the dashboard while a winget job runs. Tools, Docker and
 * Ollama share this one shape, so the card has a single bar and one rule: the
 * percentage is winget's own when it prints one, and null otherwise. Elapsed
 * time and the stage still move, so a long job never looks stalled.
 */
export function createProgress({ key = '', name = '', action = 'installing' } = {}) {
  const startedAt = new Date().toISOString();
  const job = { key, name, action, stage: 'checking', percent: null, done: 0, total: 0, startedAt, updatedAt: startedAt };
  const touch = () => { job.updatedAt = new Date().toISOString(); };
  const setStage = (stage) => {
    if (!stage || job.stage === stage) return;
    job.stage = stage;
    // The download bar is over by now, so a held percentage would read as stuck
    // at whatever it last printed while Windows verifies or the probe re-reads
    // the registry. Dropping it turns the bar indeterminate, which is the truth.
    if (stage === 'elevated' || stage === 'verifying') {
      job.percent = null;
      job.done = 0;
      job.total = 0;
    }
    touch();
  };
  const onChunk = (text) => {
    const tail = String(text || '').slice(-400);
    const bar = parseWingetProgress(tail);
    if (bar) {
      job.percent = bar.percent;
      job.done = bar.done;
      job.total = bar.total;
    }
    setStage(wingetStage(tail));
    touch();
  };
  return { job, setStage, onChunk, setAction: (next) => { job.action = next; }, touch };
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
export function elevatedWingetScript(winget, id, argv = wingetInstallArgs(id)) {
  const args = argv.map(psQuote).join(', ');
  return [
    `$p = Start-Process -FilePath ${psQuote(winget)} -ArgumentList @(${args}) -Verb RunAs -Wait -PassThru -ErrorAction Stop`,
    'exit $p.ExitCode',
  ].join('; ');
}

/**
 * winget without elevation. Never throws on a failed install: callers verify
 * the real post-install state, because winget's exit code is not that state.
 */
export async function wingetInstall(id, { timeout = 30 * 60 * 1000, log = () => {}, onChunk = null } = {}) {
  const winget = await findWinget();
  if (!winget) {
    throw Object.assign(
      new Error('winget is not available on this computer, so AutoHydra cannot install it for you. Install it by hand, then press the launch button.'),
      { status: 501 },
    );
  }
  log(`winget install ${id}`);
  const got = onChunk
    ? await runStreaming(winget, wingetInstallArgs(id), { timeout, onChunk })
    : await runCommand(winget, wingetInstallArgs(id), timeout);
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

/** Refresh an installed package with winget. Never throws on a failed upgrade. */
export async function wingetUpgrade(id, { timeout = 30 * 60 * 1000, log = () => {}, onChunk = null } = {}) {
  const winget = await findWinget();
  if (!winget) {
    throw Object.assign(
      new Error('winget is not available on this computer, so AutoHydra cannot update it for you. Update it by hand, then press Launch.'),
      { status: 501 },
    );
  }
  log(`winget upgrade ${id}`);
  const got = onChunk
    ? await runStreaming(winget, wingetUpgradeArgs(id), { timeout, onChunk })
    : await runCommand(winget, wingetUpgradeArgs(id), timeout);
  return { code: got.code, detail: lastLine(got.stderr || got.stdout), elevated: false };
}

/** Same upgrade behind a UAC prompt. */
export async function wingetUpgradeElevated(id, { timeout = 30 * 60 * 1000, log = () => {} } = {}) {
  const winget = await findWinget();
  if (!winget) return { code: -1, detail: 'winget is not available', elevated: true };
  log(`winget upgrade ${id} (elevated)`);
  const got = await runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', elevatedWingetScript(winget, id, wingetUpgradeArgs(id))],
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
export async function wingetInstallWithRetry(id, { verify, timeout = 30 * 60 * 1000, log = () => {}, onChunk = null, onStage = () => {} } = {}) {
  const attempts = [];
  const first = await wingetInstall(id, { timeout, log, onChunk });
  attempts.push(first);
  if (await verify()) return { installed: true, attempts, detail: '' };

  log(`winget ${id} left nothing installed (exit ${first.code}); retrying elevated`);
  onStage('elevated');
  const second = await wingetInstallElevated(id, { timeout, log });
  attempts.push(second);
  if (await verify()) return { installed: true, attempts, detail: '' };

  return { installed: false, attempts, detail: describeAttempt(second) || describeAttempt(first) };
}

/**
 * Did an upgrade actually change the installed version? An upgrade is not
 * "still installed" — winget can exit 0 and leave the old build in place, so
 * the answer has to be a different version, and the latest one when known.
 */
export function upgradeLanded(previousVersion, now) {
  if (!now || !now.version) return false;
  if (!previousVersion) return true;
  if (now.version === previousVersion) return false;
  return now.latest ? now.version === now.latest : true;
}

/**
 * Is there a newer winget build? `winget list` prints an available version only
 * when there is one, so an installed row without `latest` is already current.
 */
export function hasWingetUpdate(row) {
  return Boolean(row?.version && row.latest && row.latest !== row.version);
}

/**
 * What the dashboard should offer for an installed tool. A winget row answers
 * for the packages winget installed; a CLI that installed itself (Codex) has
 * no row, so the version the winget source offers is compared with the CLI's
 * own. `known: false` means neither could say, so no button is shown and the
 * row is not called current either.
 */
/** True when `latest` is a strictly newer version than `current`, by number segments. */
export function newerVersion(latest, current) {
  const parse = (value) => String(value || '').split(/[^0-9]+/).filter(Boolean).map(Number);
  const a = parse(latest);
  const b = parse(current);
  if (!a.length || !b.length) return false;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const x = a[index] || 0;
    const y = b[index] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

export function resolveUpdate({ row = {}, installedVersion = '', sourceLatest = '' } = {}) {
  if (row.version) {
    return { available: hasWingetUpdate(row), latest: row.latest || '', known: true };
  }
  if (sourceLatest && installedVersion) {
    // A build newer than the source's own is not an update: an OpenCode desktop
    // install can be ahead of the winget package, and offering that would be a
    // downgrade. Only a strictly newer version gets a button.
    return { available: newerVersion(sourceLatest, installedVersion), latest: sourceLatest, known: true };
  }
  return { available: false, latest: '', known: false };
}

/**
 * Upgrade, then ask `verify()` whether the new version is really there; retry
 * once elevated. Same rule as installs: the probe answers, not the exit code.
 */
export async function wingetUpgradeWithRetry(id, { verify, timeout = 30 * 60 * 1000, log = () => {}, onChunk = null, onStage = () => {} } = {}) {
  const attempts = [];
  const first = await wingetUpgrade(id, { timeout, log, onChunk });
  attempts.push(first);
  if (await verify()) return { installed: true, attempts, detail: '' };

  log(`winget upgrade ${id} did not land (exit ${first.code}); retrying elevated`);
  onStage('elevated');
  const second = await wingetUpgradeElevated(id, { timeout, log });
  attempts.push(second);
  if (await verify()) return { installed: true, attempts, detail: '' };

  return { installed: false, attempts, detail: describeAttempt(second) || describeAttempt(first) };
}

// Model and manufacturer strings the vendors print for a virtual machine. A
// guest that also reports a hypervisor has its own hypervisor running, which is
// exactly what nested virtualization gives it.
const GUEST_HINTS = [
  'vmware', 'virtualbox', 'innotek', 'parallels', 'qemu', 'kvm', 'xen', 'bhyve',
  'hyper-v', 'virtual machine', 'virtual platform', 'nutanix', 'openstack',
  'amazon ec2', 'google compute', 'bochs',
];

/** Turn one Win32_ComputerSystem read into the two facts the Runtime card needs. */
export function guestInfoFrom(raw = {}) {
  const manufacturer = String(raw.manufacturer || '').trim();
  const model = String(raw.model || '').trim();
  const words = `${manufacturer} ${model}`.toLowerCase();
  return {
    guest: GUEST_HINTS.some((hint) => words.includes(hint)),
    hypervisor: Boolean(raw.hypervisor),
    model: [manufacturer, model].filter(Boolean).join(' ').slice(0, 80),
  };
}

/**
 * The warning for a guest with no hypervisor of its own, or '' when there is
 * nothing to say. Docker Desktop needs a hypervisor, and inside a VM that only
 * works when the host passes VT-x/AMD-V through. The line names the fix, so a
 * failed install does not read as our bug.
 */
export function nestedWarning(info) {
  if (!info || !info.guest || info.hypervisor) return '';
  const name = info.model ? ` (${info.model})` : '';
  return `This Windows is itself a virtual machine${name} and no hypervisor runs inside it. `
    + 'Docker Desktop needs one: enable nested virtualization on the VM host, or run AutoHydra on the host.';
}

let guestCache = { at: 0, value: null };

/**
 * Read the host once and keep it for ten minutes: PowerShell costs a second and
 * the answer never changes while the app runs. A failed read reports nothing
 * rather than a guess.
 */
export async function probeGuest() {
  if (process.platform !== 'win32') return guestInfoFrom({});
  if (guestCache.value && Date.now() - guestCache.at < 10 * 60 * 1000) return guestCache.value;
  const script = '$cs = Get-CimInstance Win32_ComputerSystem; '
    + '[pscustomobject]@{ manufacturer = $cs.Manufacturer; model = $cs.Model; hypervisor = [bool]$cs.HypervisorPresent } '
    + '| ConvertTo-Json -Compress';
  const got = await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 15000);
  let raw = {};
  if (got.code === 0) {
    try { raw = JSON.parse(got.stdout.trim()); } catch { raw = {}; }
  }
  const value = guestInfoFrom(raw);
  guestCache = { at: Date.now(), value };
  return value;
}

export function createDockerManager({ root, dataDir, log = () => {}, autostart = true } = {}) {
  const logFile = path.join(dataDir, 'docker.log');
  let job = null;
  let exiting = false;
  let stopping = null;
  // Same shape as the tools manager's, so the card draws one bar for any winget
  // job: Docker's install and update used to show only a static "installing…".
  let progress = null;
  let cached = { at: 0, value: null };
  const state = { phase: 'idle', message: '', error: null, updatedAt: '', since: '' };

  function appendLog(line) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${line}\n`);
    } catch {
      /* logging must never take the runtime down */
    }
  }

  function setPhase(phase, message = '', error = null) {
    // The card times a launch from when the phase started, not from the last
    // message, so "starting-container" shows a growing clock and not a freeze.
    if (state.phase !== phase) state.since = new Date().toISOString();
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
    const registryRow = (await toolRegistry())[WINGET_IDS.docker] || {};
    const update = resolveUpdate({ row: registryRow });
    const guest = await probeGuest();
    return {
      platform: process.platform,
      guest,
      guestWarning: nestedWarning(guest),
      installed: Boolean(cli),
      cliPath: cli,
      desktopExe: findDockerDesktop(),
      daemon,
      container,
      containerName: CONTAINER,
      image: IMAGE,
      port: CONTAINER_PORT,
      wingetId: WINGET_IDS.docker,
      version: registryRow.version || '',
      latest: update.latest,
      updateAvailable: update.available,
      updateKnown: update.known,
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
      since: state.since,
      progress: progress ? { ...progress } : null,
      busy: Boolean(job),
    };
  }

  /**
   * Start Docker Desktop for its engine alone: turn the dashboard window off,
   * then let the Desktop CLI bring it up (4.37+). An older install gets its exe,
   * which is asked to start minimised.
   */
  async function startDockerDesktop(cli) {
    if (quietDockerDashboard()) appendLog("dashboard window turned off for the next Docker Desktop start");
    const viaCli = await runCommandClean(cli, ['desktop', 'start', '--detach'], 60000);
    if (viaCli.code === 0) {
      appendLog('Docker Desktop started through its CLI');
      return true;
    }
    const desktop = findDockerDesktop();
    if (!desktop) return false;
    const child = spawn(desktop, ['--minimized'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: childEnv(),
    });
    child.on('error', (error) => appendLog(`could not open Docker Desktop: ${error.message}`));
    child.unref();
    appendLog('Docker Desktop started from its exe');
    return true;
  }

  async function startDaemon(cli) {
    if (await daemonUp(cli)) return;
    setPhase('launching', 'Starting Docker Desktop in the tray…');
    if (!(await startDockerDesktop(cli))) {
      throw new Error('Docker is installed, but Docker Desktop was not found. Start Docker yourself, or press Set up Docker to reinstall it.');
    }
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

  /** After an exit was requested, stop whatever a late start or restart just brought up. */
  async function stopAfterExit(cli, what) {
    if (!exiting) return;
    const got = await runCommand(cli, dockerStopArgs(), 15000);
    appendLog(got.code === 0
      ? `container ${CONTAINER} stopped after exit (${what})`
      : `could not stop ${CONTAINER} after exit (${what}): ${lastLine(got.stderr)}`);
  }

  async function startContainer(cli) {
    if (exiting) return;
    if ((await containerStatus(cli)).running) return;

    if ((await containerStatus(cli)).exists) {
      setPhase('starting-container', `Starting the ${CONTAINER} container…`);
      const started = await runCommand(cli, ['start', CONTAINER], 120000);
      if (started.code !== 0) {
        throw new Error(`Could not start the ${CONTAINER} container: ${lastLine(started.stderr)}`);
      }
      appendLog(`container ${CONTAINER} started`);
      await stopAfterExit(cli, 'start');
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
    if (exiting) return;

    setPhase('starting-container', `Creating the ${CONTAINER} container…`);
    const created = await runCommand(cli, dockerRunArgs(), 120000);
    if (created.code !== 0) {
      throw new Error(`Could not create the ${CONTAINER} container: ${lastLine(created.stderr)}`);
    }
    appendLog(`container ${CONTAINER} created`);
    await stopAfterExit(cli, 'run');
  }

  async function bringUp() {
    if (exiting) return;
    const cli = await findDockerCli();
    if (!cli) {
      setPhase('needs-install', 'Docker is not installed.');
      return;
    }
    await startDaemon(cli);
    if (exiting) return;
    await startContainer(cli);
    if (exiting) return;
    setPhase('ready', 'Docker and the desktop container are running.');
  }

  /** Start Docker Desktop if needed, then start or create the container. */
  function launch() {
    if (exiting || job) return status({ fresh: true });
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
    const tracker = createProgress({ key: 'docker', name: 'Docker', action: 'installing' });
    progress = tracker.job;
    job = (async () => {
      try {
        const result = await wingetInstallWithRetry(WINGET_IDS.docker, {
          log,
          onChunk: tracker.onChunk,
          onStage: tracker.setStage,
          verify: async () => {
            tracker.setStage('verifying');
            return Boolean(findDockerDesktop()) || Boolean(await findDockerCli());
          },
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
      progress = null;
      cached.at = 0;
    });
    return status({ fresh: true });
  }

  /** Upgrade Docker Desktop in place with winget. Only called from the dashboard button. */
  function update() {
    if (job) return status({ fresh: true });
    if (process.platform !== 'win32') {
      throw Object.assign(new Error('Automatic update is Windows-only. Update Docker Desktop from its own window.'), { status: 400 });
    }
    setPhase('updating', 'Checking Docker Desktop with winget…');
    const tracker = createProgress({ key: 'docker', name: 'Docker', action: 'updating' });
    progress = tracker.job;
    job = (async () => {
      try {
        const before = (await toolRegistry({ fresh: true }))[WINGET_IDS.docker] || {};
        if (!resolveUpdate({ row: before }).available) {
          setPhase('installed', `Docker Desktop is up to date${before.version ? ` (${before.version})` : ''}.`);
          return;
        }
        setPhase('updating', 'Updating Docker Desktop with winget…');
        const result = await wingetUpgradeWithRetry(WINGET_IDS.docker, {
          log,
          onChunk: tracker.onChunk,
          onStage: tracker.setStage,
          verify: async () => {
            tracker.setStage('verifying');
            const now = ((await toolRegistry({ fresh: true }))[WINGET_IDS.docker] || {}).version || '';
            return Boolean(now) && now !== (before.version || '');
          },
        });
        cached.at = 0;
        if (result.installed) {
          setPhase('installed', 'Docker Desktop is updated. Restart Docker Desktop so the new build runs.');
        } else {
          const message = `Docker Desktop is still on ${before.version || 'its old version'}: ${result.detail || 'winget reported no update'}`;
          setPhase('error', message, message);
        }
      } catch (error) {
        setPhase('error', error.message, error.message);
      }
    })().finally(() => {
      job = null;
      progress = null;
      cached.at = 0;
    });
    return status({ fresh: true });
  }

  /**
   * Restart the desktop container with `docker restart` — the normal cycle, and
   * the only way to bring the desktop back without touching the home volume.
   * `entrypoint.sh` clears the stale X lock, so the desktop reappears on its own.
   * Only called from the dashboard button.
   */
  function restart() {
    if (exiting || job) return status({ fresh: true });
    job = (async () => {
      try {
        const cli = await findDockerCli();
        if (!cli) {
          setPhase('needs-install', 'Docker is not installed.');
          return;
        }
        if (!(await daemonUp(cli))) {
          throw new Error('Docker Desktop is not running. Press Launch Docker; it starts Docker and the container together.');
        }
        if (!(await containerStatus(cli)).exists) {
          throw new Error(`The ${CONTAINER} container does not exist yet. Press Launch Docker to create it.`);
        }
        setPhase('restarting', `Restarting the ${CONTAINER} container…`);
        const got = await runCommand(cli, ['restart', CONTAINER], 180000);
        if (got.code !== 0) {
          throw new Error(`Could not restart the ${CONTAINER} container: ${lastLine(got.stderr)}`);
        }
        cached.at = 0;
        appendLog(`container ${CONTAINER} restarted`);
        await stopAfterExit(cli, 'restart');
        if (exiting) return;
        // The container is up again; the desktop inside it still has to start.
        setPhase('ready', 'The desktop VM restarted. The desktop takes a few seconds to come back.');
      } catch (error) {
        setPhase('error', error.message, error.message);
      }
    })().finally(() => {
      job = null;
      cached.at = 0;
    });
    return status({ fresh: true });
  }

  /**
   * Stop the desktop container when AutoHydra exits. A no-op when this launch
   * does not manage the VM (tests and --no-vm set autostart off). Never throws.
   */
  function stop({ timeout = 15000 } = {}) {
    exiting = true;
    if (!autostart) return Promise.resolve({ ok: true, stopped: false, skipped: true, reason: 'this launch does not manage the VM' });
    if (!stopping) {
      stopping = (async () => {
        // A container start or restart in flight finishes first, so the stop
        // below sees what it brought up. Other jobs (a first-run image build,
        // Docker Desktop starting) get only a short wait; their exiting guards
        // stop them from creating or starting the container afterwards.
        if (job) {
          const containerOp = state.phase === 'starting-container' || state.phase === 'restarting';
          await Promise.race([job.catch(() => {}), sleep(containerOp ? 20000 : 3000)]);
        }
        return stopDesktopContainer({
          timeout,
          log: (line) => {
            appendLog(line);
            log(line);
          },
        });
      })().then((result) => {
        cached.at = 0;
        return result;
      }).finally(() => {
        stopping = null;
      });
    }
    return stopping;
  }

  /** Called once on platform boot; never installs anything without the user. */
  function autoStart() {
    if (!autostart) return;
    const timer = setTimeout(() => {
      if (!exiting) void launch();
    }, 1500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return { status, launch, install, update, restart, stop, autoStart, logFile };
}

/* ------------------------------ other tools ------------------------------ */

/** Where the FreeLLMAPI desktop app answers. */
export const FREELLMAPI_URL = 'http://127.0.0.1:31415/v1/models';

// `winget list` is the only cheap source of installed versions for apps
// AutoHydra does not manage itself (Claude has no CLI to ask). One call covers
// every tool and a dashboard poll must not pay for it, so it is cached.
const TOOL_REGISTRY_TTL = 60000;
let toolRegistryCache = { at: 0, value: null };
let toolRegistryJob = null;

async function readToolRegistry() {
  const winget = await findWinget();
  if (!winget) return {};
  const got = await runCommand(winget, ['list', '--accept-source-agreements'], 60000);
  const known = new Set(Object.values(WINGET_IDS));
  const found = {};
  for (const line of String(got.stdout || '').split(/\r?\n/)) {
    const cells = line.trim().split(/\s{2,}/);
    const index = cells.findIndex((cell) => known.has(cell.trim()));
    if (index < 1) continue;
    // Columns after the id: version, sometimes available, then the source.
    const rest = cells.slice(index + 1).filter((cell) => !/^(winget|msstore)$/i.test(cell.trim()));
    const clean = (cell) => (/^unknown$/i.test(cell || '') ? '' : String(cell || ''));
    found[cells[index].trim()] = { version: clean(rest[0]), latest: clean(rest[1]) };
  }
  return found;
}

/** Installed and available versions by winget id. Serves the last answer while a refresh runs. */
async function toolRegistry({ fresh = false } = {}) {
  const stale = !toolRegistryCache.value || Date.now() - toolRegistryCache.at > TOOL_REGISTRY_TTL;
  if (fresh || stale) {
    if (!toolRegistryJob) {
      toolRegistryJob = readToolRegistry()
        .catch(() => ({}))
        .then((value) => {
          toolRegistryCache = { at: Date.now(), value };
          return value;
        })
        .finally(() => {
          toolRegistryJob = null;
        });
    }
    if (fresh || !toolRegistryCache.value) return toolRegistryJob;
  }
  return toolRegistryCache.value;
}

// The latest build the winget source offers for an id, installed here or not:
// the only cheap way to know whether a self-updated CLI (Codex) is behind.
// Cached like `winget list`, because `winget show` costs a source refresh.
const latestCache = new Map();

async function wingetLatest(id) {
  const hit = latestCache.get(id);
  if (hit && Date.now() - hit.at < TOOL_REGISTRY_TTL) return hit.version;
  const winget = await findWinget();
  if (!winget) return '';
  const got = await runCommand(winget, ['show', '--id', id, '--exact', '--accept-source-agreements'], 60000);
  const version = got.code === 0 ? (String(got.stdout || '').match(/^Version:\s*(\S+)/m)?.[1] || '') : '';
  latestCache.set(id, { at: Date.now(), version });
  return version;
}

async function ollamaOfficialLatest(version) {
  if (!version) return { ok: false, version: '' };
  const key = `ollama-feed:${version}`;
  const hit = latestCache.get(key);
  if (hit && typeof hit.ok === 'boolean' && Date.now() - hit.at < (hit.ok ? TOOL_REGISTRY_TTL : 15000)) {
    return { ok: hit.ok, version: hit.version };
  }
  let ok = false;
  let latest = '';
  try {
    const got = await fetchOllamaUpdate({ version });
    ok = true;
    latest = got.current ? version : got.version;
  } catch {
    ok = false;
  }
  latestCache.set(key, { at: Date.now(), version: latest, ok });
  return { ok, version: latest };
}

async function opencodeDesktopLatest(appPath = '') {
  const key = 'opencode-desktop';
  const hit = latestCache.get(key);
  if (hit && Date.now() - hit.at < TOOL_REGISTRY_TTL) return hit.version;
  let version = '';
  try {
    version = String((await fetchOpencodeDesktopFeed({ appPath })).version || '');
  } catch {
    version = '';
  }
  latestCache.set(key, { at: Date.now(), version });
  return version;
}

async function opencodeCliLatestCached() {
  const key = 'opencode-cli';
  const hit = latestCache.get(key);
  if (hit && Date.now() - hit.at < TOOL_REGISTRY_TTL) return hit.version;
  let version = '';
  try {
    version = String((await opencodeCliLatest()) || '');
  } catch {
    version = '';
  }
  latestCache.set(key, { at: Date.now(), version });
  return version;
}

// A CLI can be installed outside winget (Codex often is), so PATH is asked too.
// Cached like the registry: probing a CLI costs a process start.
let commandCache = { at: 0, value: new Map() };

/** The absolute path of a CLI on PATH, or '' when it is not installed there. */
async function commandExe(name) {
  const found = await runCommand('where.exe', [name], 5000);
  const lines = String(found.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && exists(line));
  // npm writes both an extensionless sh script and a .cmd shim; Windows can
  // only execute the .cmd one, so prefer it over the extensionless file.
  return lines.find((line) => /\.exe$/i.test(line))
    || lines.find((line) => /\.(cmd|bat|com)$/i.test(line))
    || lines[0]
    || '';
}

/** Is an app with this process name running? An app package cannot be replaced while it is. */
async function appRunning(name) {
  const names = (Array.isArray(name) ? name : [name]).map(psQuote).join(',');
  const script = `$p = Get-Process -Name ${names} -ErrorAction SilentlyContinue; if ($p) { 'running' }`;
  const got = await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], 15000);
  return got.stdout.trim() === 'running';
}

/** The version an explicit CLI path reports, cached like the PATH lookup. */
async function commandVersionAt(exe) {
  if (!exe) return '';
  if (Date.now() - commandCache.at > TOOL_REGISTRY_TTL) commandCache = { at: Date.now(), value: new Map() };
  if (commandCache.value.has(exe)) return commandCache.value.get(exe);
  let version = '';
  const got = await runCli(exe, ['--version'], 8000);
  const text = String(got.stdout || got.stderr || '').trim().split(/\r?\n/)[0] || '';
  if (got.code === 0) version = text.match(/\d+\.\d+[^\s]*/)?.[0] || text;
  commandCache.value.set(exe, version);
  return version;
}

async function commandVersion(name) {
  if (Date.now() - commandCache.at > TOOL_REGISTRY_TTL) commandCache = { at: Date.now(), value: new Map() };
  if (commandCache.value.has(name)) return commandCache.value.get(name);
  let version = '';
  const exe = await commandExe(name);
  if (exe) {
    const got = await runCli(exe, ['--version'], 8000);
    const text = String(got.stdout || got.stderr || '').trim().split(/\r?\n/)[0] || '';
    version = got.code === 0 ? (text.match(/\d+\.\d+[^\s]*/)?.[0] || text) : '';
  }
  commandCache.value.set(name, version);
  return version;
}

const TOOL_DEFS = [
  { key: 'ollama', name: 'Ollama', wingetId: WINGET_IDS.ollama, note: 'local models' },
  // LlamaApp is the Store app that supplies the locally detected llama.cpp endpoint.
  { key: 'llamacpp', name: 'LlamaApp', wingetId: WINGET_IDS.llamacpp, processName: 'LlamaApp', note: 'llama.cpp desktop server' },
  { key: 'freellmapi', name: 'FreeLLMAPI', wingetId: WINGET_IDS.freellmapi, note: 'router on 127.0.0.1:31415' },
  // Codex ships its own installer, so winget usually has no row for it and the
  // CLI's own `codex update` is the only updater that knows the build.
  { key: 'codex', name: 'Codex CLI', wingetId: WINGET_IDS.codex, command: 'codex', selfUpdate: ['update'], note: 'the Codex route runs this CLI' },
  // Claude is an app package: Windows refuses to replace it while it is open.
  { key: 'claude', name: 'Claude', wingetId: WINGET_IDS.claude, processName: 'Claude', note: 'the Claude route itself needs an API key' },
  // OpenCode is a terminal agent whose Console models include a rotating free
  // set. It can be a winget CLI package, an npm/standalone CLI, or the desktop
  // app; each copy updates through its own mode (`winget`, `cli`, `desktop`).
  { key: 'opencode', name: 'OpenCode', wingetId: WINGET_IDS.opencode, command: 'opencode', selfUpdate: ['upgrade'], launch: true, note: 'terminal agent · free Console models' },
];

/**
 * Install, update, launch and stop the desktop tools around the model routes.
 * Ollama has its own manager for models and context; this one only reports its
 * version and upgrades the package, so the two never disagree about models.
 * Every action starts from a dashboard button; nothing runs on boot.
 */
export function createToolsManager({ log = () => {}, ollamaInfo = null, ollamaVersion = null, restartOllama = null, ollamaBusyError = null, onChanged = () => {} } = {}) {
  let installing = '';
  // Live progress for the dashboard, cleared the moment the job ends. A winget
  // install prints its own bar, and nothing else would show while it runs.
  let progress = null;
  let lastItems = null;
  // What the last update did, so the card can say "0.40.20 → 0.40.21" instead of
  // leaving a toast that disappears as the only record of the work.
  let last = null;

  async function routerUp() {
    try {
      const res = await fetch(FREELLMAPI_URL, { signal: AbortSignal.timeout(1500) });
      return res.status < 500; // a 401 still proves the router is listening
    } catch {
      return false;
    }
  }

  async function probe() {
    const registry = await toolRegistry();
    const [running, ollamaState, opencode] = await Promise.all([
      routerUp(),
      ollamaInfo ? ollamaInfo().catch(() => null) : Promise.resolve(null),
      TOOL_DEFS.some((def) => def.key === 'opencode') ? opencodeServer() : Promise.resolve(null),
    ]);
    const win32 = process.platform === 'win32';
    const codexExe = await commandExe('codex');
    const codexCliVersion = codexExe ? await commandVersionAt(codexExe) : '';
    const desktopApp = findOpencodeApp();
    const desktopCli = findOpencodeCli();
    const opencodePathExe = await findPathOpencodeCli(desktopCli);
    const opencodePathVersion = opencodePathExe ? await commandVersionAt(opencodePathExe) : '';
    const desktopVersion = desktopApp
      ? ((desktopCli ? await commandVersionAt(desktopCli) : '') || opencodeDesktopVersionFile(desktopApp))
      : '';
    const npmExe = await commandExe('npm');
    const opencodeRow = registry[WINGET_IDS.opencode] || {};
    const [opencodeDesktopLatestVersion, opencodeCliLatestVersion, opencodeWingetLatest] = await Promise.all([
      opencodeDesktopLatest(desktopApp),
      opencodeCliLatestCached(),
      opencodeRow.version ? Promise.resolve(String(opencodeRow.latest || '')) : wingetLatest(WINGET_IDS.opencode),
    ]);
    return Promise.all(TOOL_DEFS.map(async (def) => {
      const row = registry[def.wingetId] || {};
      const isOllama = def.key === 'ollama';
      let methods = [];
      let primary = null;
      let exePath = '';
      if (def.key === 'opencode') {
        const desktop = buildMethod({
          id: 'desktop',
          label: 'desktop app',
          installed: Boolean(desktopApp),
          version: desktopVersion,
          latest: opencodeDesktopLatestVersion,
          path: desktopApp,
          canInstall: win32,
          canUpdate: win32,
          note: 'OpenCode desktop app',
        });
        const wingetInstalled = Boolean(row.version);
        const wingetMethod = buildMethod({
          id: 'winget',
          label: 'winget',
          installed: wingetInstalled,
          version: row.version || '',
          latest: wingetInstalled ? String(row.latest || '') : opencodeWingetLatest,
          canInstall: win32,
          canUpdate: win32,
          updateAvailable: wingetInstalled ? hasWingetUpdate(row) : false,
          updateKnown: wingetInstalled ? true : undefined,
          note: 'Anomaly.OpenCode',
        });
        const cliInstalled = Boolean(opencodePathExe) && !row.version;
        const cli = buildMethod({
          id: 'cli',
          label: 'CLI',
          installed: cliInstalled,
          version: opencodePathVersion,
          latest: opencodeCliLatestVersion,
          path: opencodePathExe,
          canInstall: win32 && Boolean(npmExe),
          canUpdate: win32,
          note: npmExe ? '' : 'Needs Node.js (npm).',
        });
        methods = [desktop, wingetMethod, cli];
        primary = desktop.installed ? desktop : wingetMethod.installed ? wingetMethod : cli.installed ? cli : null;
        exePath = primary
          ? (primary.id === 'desktop' ? (desktopCli || desktopApp) : primary.path)
          : (desktopCli || desktopApp || opencodePathExe || '');
      } else if (def.key === 'codex') {
        const wingetInstalled = Boolean(row.version);
        const cliInstalled = Boolean(codexExe) && !wingetInstalled;
        const sourceLatest = cliInstalled ? await wingetLatest(def.wingetId) : '';
        const wingetMethod = buildMethod({
          id: 'winget',
          label: 'winget',
          installed: wingetInstalled,
          version: row.version || '',
          latest: row.latest || '',
          canInstall: win32,
          canUpdate: win32,
          updateAvailable: wingetInstalled ? hasWingetUpdate(row) : false,
          updateKnown: wingetInstalled ? true : undefined,
          note: 'OpenAI.Codex',
        });
        const cli = buildMethod({
          id: 'cli',
          label: 'CLI',
          installed: cliInstalled,
          version: codexCliVersion,
          latest: sourceLatest,
          path: codexExe,
          canInstall: false,
          canUpdate: win32,
          note: cliInstalled ? 'codex update' : 'CLI update only',
        });
        methods = [wingetMethod, cli];
        primary = wingetMethod.installed ? wingetMethod : cli.installed ? cli : null;
      } else if (def.key === 'claude' || def.key === 'llamacpp') {
        const installed = Boolean(row.version);
        const method = buildMethod({
          id: 'winget',
          label: 'winget',
          installed,
          version: row.version || '',
          latest: row.latest || '',
          canInstall: win32,
          canUpdate: win32,
          updateAvailable: installed ? hasWingetUpdate(row) : false,
          updateKnown: installed ? true : undefined,
          note: def.wingetId,
        });
        methods = [method];
        primary = installed ? method : null;
      } else if (def.key === 'ollama') {
        const installed = Boolean(ollamaState?.installed || row.version);
        const version = String(ollamaState?.version || row.version || '');
        exePath = String(ollamaState?.exePath || '');
        if (row.version) {
          // winget's Ollama manifest can lag Ollama's own feed (0.40.23 while
          // Ollama offers 0.40.24). Ask the feed the tray app uses so the card
          // does not call a build current while Ollama asks to restart and update.
          const official = await ollamaOfficialLatest(version);
          const wingetHasNew = hasWingetUpdate(row);
          if (!official.ok && !wingetHasNew) {
            // Neither winget nor Ollama's feed could name a newer build: do
            // not claim this copy is current.
            const method = buildMethod({
              id: 'winget',
              label: 'winget',
              installed,
              version,
              latest: String(row.version || ''),
              canInstall: win32,
              canUpdate: false,
              updateAvailable: false,
              updateKnown: false,
              note: 'Update feed unavailable.',
            });
            method.updateRoute = 'winget';
            methods = [method];
            primary = method;
          } else {
            const choice = ollamaUpdateChoice({
              installedVersion: version,
              wingetVersion: row.version || '',
              wingetLatest: row.latest || '',
              officialLatest: official.ok ? official.version : '',
            });
            const method = buildMethod({
              id: 'winget',
              label: 'winget',
              installed,
              version,
              latest: choice.latest,
              canInstall: win32,
              canUpdate: win32,
              updateAvailable: choice.updateAvailable,
              updateKnown: true,
              note: 'Ollama.Ollama',
            });
            method.updateRoute = choice.updateRoute;
            methods = [method];
            primary = method;
          }
        } else {
          const update = resolveUpdate({ row });
          const method = buildMethod({
            id: 'winget',
            label: 'winget',
            installed,
            version,
            latest: update.latest,
            canInstall: win32,
            canUpdate: false,
            updateAvailable: false,
            updateKnown: false,
            note: installed ? 'Update method unknown.' : 'Ollama.Ollama',
          });
          methods = [method];
          primary = installed ? method : null;
        }
      } else if (def.key === 'freellmapi') {
        const appExe = findFreeLLMAPI();
        exePath = appExe;
        const rowInstalled = Boolean(row.version);
        const installed = Boolean(row.version || appExe);
        const method = buildMethod({
          id: 'winget',
          label: 'winget',
          installed,
          version: row.version || '',
          latest: row.version ? String(row.latest || '') : '',
          path: appExe,
          canInstall: win32,
          canUpdate: rowInstalled && win32,
          updateAvailable: rowInstalled ? hasWingetUpdate(row) : false,
          updateKnown: rowInstalled ? true : undefined,
          note: rowInstalled ? 'TashfeenAhmed.FreeLLMAPI' : (appExe ? 'Update method unknown.' : 'TashfeenAhmed.FreeLLMAPI'),
        });
        methods = [method];
        primary = installed ? method : null;
      }
      const installed = Boolean(primary);
      const version = primary ? primary.version : '';
      const latest = primary ? primary.latest : '';
      const updateAvailable = primary ? primary.updateAvailable : false;
      const updateKnown = primary ? primary.updateKnown : false;
      return {
        ...def,
        installed,
        version,
        latest,
        updateAvailable,
        updateKnown,
        primaryMethod: primary?.id || '',
        methods,
        running: isOllama ? Boolean(ollamaState?.running)
          : def.key === 'freellmapi' ? running
            : def.key === 'opencode' ? Boolean(opencode?.running)
            : def.key === 'llamacpp' && win32 ? await appRunning(def.processName)
              : false,
        // The local address an installed server answers on, shown like FreeLLMAPI's router.
        url: def.key === 'opencode' ? String(opencode?.url || opencodeDefaultUrl()) : '',
        exePath,
        installable: win32,
      };
    }));
  }

  async function status({ fresh = false } = {}) {
    const winget = Boolean(await findWinget());
    // Reuse the last probe while an install runs: `winget list` would queue
    // behind the very job the card is watching.
    const items = !fresh && installing && lastItems ? lastItems : await probe();
    if (!installing) lastItems = items;
    return { winget, installing, progress: progress ? { ...progress } : null, last: last ? { ...last } : null, items };
  }

  const item = async (key) => (await probe()).find((tool) => tool.key === key) || null;

  function outcome({ key, name, method = '', methodLabel = '', route = '', routeLabel = '', from = '', to = '', detail = '', ok = true, warning = '' }) {
    return { key, name, method, methodLabel, route, routeLabel, from, to, detail, ok, changed: Boolean(to) && to !== from, warning: String(warning || ''), at: new Date().toISOString() };
  }

  async function currentOllamaApiVersion() {
    if (ollamaVersion) {
      try {
        const got = await ollamaVersion();
        if (got?.ok) return String(got.version || '');
      } catch {
        /* not answering */
      }
    }
    return '';
  }

  async function ollamaExeVersion(exe) {
    if (!exe) return '';
    const got = await runCli(exe, ['--version'], 8000);
    const text = String(got.stdout || got.stderr || '').trim();
    return got.code === 0 ? (text.match(/\d+\.\d+[^\s]*/)?.[0] || '') : '';
  }

  async function opencodeServerFresh() {
    opencodeServerCache = { at: 0, value: null };
    return opencodeServer();
  }

  async function stopOpencodeService(cli) {
    if (!cli) return false;
    log('stopping OpenCode background server for update');
    await runCli(cli, ['service', 'stop'], 15000);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (!(await opencodeServerFresh()).running) return true;
      await sleep(500);
    }
    return false;
  }

  async function startOpencodeService(cli) {
    if (!cli) return false;
    log('restarting OpenCode background server');
    const got = await runCli(cli, ['service', 'start'], 30000);
    if (got.code !== 0) {
      log(`could not restart OpenCode server: ${lastLine(got.stderr || got.stdout) || `exit ${got.code}`}`);
      return false;
    }
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if ((await opencodeServerFresh()).running) return true;
      await sleep(500);
    }
    log('OpenCode server did not report running after restart');
    return false;
  }

  /**
   * Install or update one explicit mode of a tool, then re-probe. Installed
   * copies update only through their own mode; a missing tool can be set up
   * through any mode that is installable on this machine.
   */
  async function install(key, method = '') {
    const def = TOOL_DEFS.find((tool) => tool.key === key);
    if (!def) throw Object.assign(new Error(`Unknown tool: ${key || '(none)'}.`), { status: 404 });
    if (installing) throw Object.assign(new Error(`${installing} is already being installed.`), { status: 409 });
    if (process.platform !== 'win32') {
      throw Object.assign(new Error('Automatic install and update are Windows-only.'), { status: 400 });
    }
    installing = key;
    // The card polls this while winget runs; without it an update looks stalled.
    // Docker and Ollama use the same tracker, so every bar is one shape.
    const tracker = createProgress({ key, name: def.name });
    progress = tracker.job;
    const { setStage, onChunk } = tracker;
    // A response built while this job still owns `installing` would tell the
    // caller the tool is busy after it just finished, so clear it first.
    const finalStatus = async () => {
      installing = '';
      progress = null;
      return status({ fresh: true });
    };
    let fromVersion = '';
    let methodId = String(method || '').trim();
    let methodLabel = '';
    let route = '';
    let routeLabel = '';
    try {
      // The last probe is reused while winget runs: `winget list` in the middle
      // of an upgrade waits on the very job the card is watching.
      if (!lastItems) lastItems = await probe();
      const before = lastItems.find((tool) => tool.key === key) || null;
      const picked = chooseToolMethod(before?.methods || [], method, def.name);
      if (picked.error) throw Object.assign(new Error(picked.error), { status: 400 });
      const selected = picked.method;
      methodId = selected.id;
      methodLabel = selected.label;
      const methodInstalled = selected.installed !== undefined ? Boolean(selected.installed) : Boolean(before?.installed);
      const previousVersion = methodInstalled ? String(selected.version || '') : '';
      fromVersion = previousVersion;
      tracker.setAction(methodInstalled ? 'updating' : 'installing');
      const row = (await toolRegistry({ fresh: true }))[def.wingetId] || {};
      // Every cache is dropped before each re-probe: the registry row, CLI
      // versions, remote latest versions and the OpenCode server state are
      // exactly what an update changes.
      const recheck = async () => {
        toolRegistryCache = { at: 0, value: null };
        commandCache = { at: 0, value: new Map() };
        latestCache.clear();
        opencodeServerCache = { at: 0, value: null };
        return item(key);
      };
      const registryVersion = async () => ((await toolRegistry({ fresh: true }))[def.wingetId] || {}).version || '';

      if (def.key === 'ollama' && methodInstalled) {
        let feed = null;
        try {
          feed = await fetchOllamaUpdate({ version: previousVersion });
        } catch (error) {
          log(`could not check Ollama's update feed: ${error.message}`);
        }
        const wingetHasNew = Boolean(row.latest && row.version && newerVersion(row.latest, row.version));
        if (!feed && !wingetHasNew) {
          throw Object.assign(
            new Error("Ollama did not update: could not check Ollama's update feed and winget has no newer version."),
            { status: 502 },
          );
        }
        const officialLatest = feed ? (feed.current ? previousVersion : feed.version) : '';
        const choice = ollamaUpdateChoice({
          installedVersion: previousVersion,
          wingetVersion: row.version || '',
          wingetLatest: row.latest || '',
          officialLatest,
        });
        if (choice.updateRoute === 'official' && choice.updateAvailable && feed && !feed.current) {
          route = 'official';
          routeLabel = 'official installer';
          const exePath = String(before?.exePath || (ollamaInfo ? (await ollamaInfo().catch(() => null))?.exePath : '') || '');
          const installedUpdate = await runOllamaOfficialUpdate({
            previousVersion,
            feed,
            tracker,
            wasRunning: Boolean(before?.running),
            exePath,
            log,
            setStage,
            verifyInstaller: (file, expected) => runCommand(
              'powershell.exe',
              ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ollamaVerifyScript(file, expected)],
              60000,
            ),
            installDirect: (file) => runCli(file, OLLAMA_SILENT_ARGS, 30 * 60 * 1000),
            installElevated: (file) => runCommand(
              'powershell.exe',
              ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', elevatedInstallerScript(file)],
              30 * 60 * 1000,
            ),
            readExeVersion: ollamaExeVersion,
            apiVersion: currentOllamaApiVersion,
            restartOllama: restartOllama ? () => restartOllama() : null,
            checkBusy: () => (ollamaBusyError ? ollamaBusyError() : ''),
          });
          setStage('verifying');
          const after = await recheck();
          onChanged();
          const afterMethod = (after?.methods || []).find((entry) => entry.id === 'winget');
          const afterVersion = String(afterMethod?.version || '');
          const reported = afterVersion && afterVersion !== previousVersion ? afterVersion : installedUpdate.newVersion;
          const warning = installedUpdate.warning || '';
          const detail = `updated via official installer to ${installedUpdate.newVersion}${warning ? ` (${warning})` : ''}`;
          last = outcome({
            key,
            name: def.name,
            method: selected.id,
            methodLabel: selected.label,
            route,
            routeLabel,
            from: previousVersion,
            to: reported,
            detail,
            warning,
          });
          return {
            installed: true,
            updated: true,
            current: false,
            version: reported,
            detail,
            warning,
            method: selected.id,
            methodLabel: selected.label,
            route,
            routeLabel,
            tools: await finalStatus(),
          };
        }
      }

      if (selected.id === 'desktop') {
        if (def.key !== 'opencode') throw Object.assign(new Error(`${def.name} has no desktop update.`), { status: 400 });
        if (await appRunning(OPENCODE_GUI_NAMES)) {
          throw Object.assign(
            new Error('OpenCode is open. Quit it from its window, then press Update again — Windows cannot replace a running app.'),
            { status: 409 },
          );
        }
        const app = findOpencodeApp();
        const feed = await fetchOpencodeDesktopFeed({ appPath: app });
        const asset = pickOpencodeInstaller(feed, { arch: process.arch, feedUrl: feed.url });
        if (methodInstalled && previousVersion && !newerVersion(feed.version, previousVersion)) {
          last = outcome({ key, name: def.name, method: selected.id, methodLabel: selected.label, from: previousVersion, to: previousVersion, detail: 'already the latest version' });
          return {
            installed: true,
            updated: false,
            current: true,
            version: previousVersion,
            detail: 'already the latest version',
            method: selected.id,
            methodLabel: selected.label,
            tools: await finalStatus(),
          };
        }
        const serviceCli = findOpencodeCli() || await findPathOpencodeCli() || await commandExe('opencode');
        let download = null;
        let stoppedService = false;
        let wasRunning = false;
        try {
          setStage('downloading');
          tracker.job.percent = null;
          tracker.job.done = 0;
          tracker.job.total = 0;
          log(`downloading OpenCode ${feed.version} desktop app`);
          download = await downloadOpencodeInstaller(asset, {
            onProgress: ({ done = 0, total = 0 } = {}) => {
              tracker.job.done = done;
              tracker.job.total = total;
              tracker.job.percent = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : null;
              tracker.touch();
            },
          });
          setStage('installing');
          tracker.job.percent = null;
          tracker.job.done = 0;
          tracker.job.total = 0;
          tracker.touch();
          // Keep the background server up while the download runs, then stop it
          // only for the file replacement the installer needs.
          if (methodInstalled && serviceCli) {
            wasRunning = Boolean((await opencodeServerFresh()).running);
            if (wasRunning) {
              stoppedService = await stopOpencodeService(serviceCli);
              if (!stoppedService) {
                throw Object.assign(new Error('OpenCode did not update: its background server did not stop. Close OpenCode and try again.'), { status: 502 });
              }
            }
          }
          log(`installing OpenCode ${feed.version} desktop app`);
          const got = await runCommand(download.file, ['/S'], 10 * 60 * 1000);
          if (got.code !== 0) {
            const detail = lastLine(got.stderr || got.stdout) || `the installer exited with ${got.code}`;
            throw Object.assign(new Error(`OpenCode did not update: ${detail}.`), { status: 502 });
          }
          setStage('verifying');
          const after = await recheck();
          onChanged();
          const afterDesktop = (after?.methods || []).find((entry) => entry.id === 'desktop');
          const newVersion = String(afterDesktop?.version || '');
          const landed = Boolean(afterDesktop?.installed)
            && (methodInstalled ? Boolean(newVersion) && newVersion !== previousVersion : Boolean(newVersion));
          if (!landed) {
            throw Object.assign(new Error(`OpenCode is still on ${newVersion || previousVersion || 'its old version'}: the installer finished without changing the version.`), { status: 502 });
          }
          let warning = '';
          if (wasRunning) {
            // 2.6 moved the CLI to the install root, so the pre-update path may
            // be gone; always restart with the copy that is there now.
            const newCli = findOpencodeCli() || await findPathOpencodeCli() || serviceCli;
            const restarted = newCli ? await startOpencodeService(newCli) : false;
            stoppedService = false;
            if (!restarted) {
              warning = 'OpenCode background server did not restart; run "opencode service start".';
              log(warning);
            }
          }
          const detail = `${methodInstalled ? 'updated' : 'installed'} desktop app to ${feed.version}${warning ? ` (${warning})` : ''}`;
          last = outcome({ key, name: def.name, method: selected.id, methodLabel: selected.label, from: previousVersion, to: newVersion, detail, warning });
          return {
            installed: true,
            updated: Boolean(methodInstalled),
            current: false,
            version: newVersion,
            detail,
            warning,
            method: selected.id,
            methodLabel: selected.label,
            tools: await finalStatus(),
          };
        } catch (error) {
          if (stoppedService) {
            const recoveryCli = findOpencodeCli() || await findPathOpencodeCli() || serviceCli;
            await startOpencodeService(recoveryCli);
          }
          throw error;
        } finally {
          if (download?.dir) {
            try {
              fs.rmSync(download.dir, { recursive: true, force: true });
            } catch {
              /* best-effort cleanup of the temp installer */
            }
          }
        }
      }

      if (selected.id === 'cli') {
        if (def.key === 'codex') {
          const exe = await commandExe('codex');
          if (!exe) {
            throw Object.assign(new Error(`${def.name} is not on PATH. Install it again from its own site, then press Update.`), { status: 400 });
          }
          log(`updating ${key} with codex update (${exe})`);
          setStage('installing');
          const got = await runCliStreaming(exe, ['update'], { timeout: 10 * 60 * 1000, onChunk });
          setStage('verifying');
          const after = await recheck();
          onChanged();
          if (got.code !== 0) {
            const detail = lastLine(got.stderr || got.stdout) || `\`codex update\` exited with ${got.code}`;
            throw Object.assign(new Error(`${def.name} did not update: ${detail}.`), { status: 502 });
          }
          const afterCli = (after?.methods || []).find((entry) => entry.id === 'cli');
          const newVersion = String(afterCli?.version || '');
          const updated = Boolean(newVersion) && newVersion !== previousVersion;
          const detail = lastLine(got.stdout) || 'already the latest version';
          last = outcome({ key, name: def.name, method: selected.id, methodLabel: selected.label, from: previousVersion, to: newVersion, detail });
          return {
            installed: true,
            updated,
            current: !updated && Boolean(newVersion),
            version: newVersion,
            detail,
            method: selected.id,
            methodLabel: selected.label,
            tools: await finalStatus(),
          };
        }
        if (def.key === 'opencode') {
          if (methodInstalled) {
            const exe = selected.path || await findPathOpencodeCli();
            if (!exe) {
              throw Object.assign(new Error('OpenCode CLI is not on PATH. Install it again from npm, then press Update.'), { status: 400 });
            }
            log(`updating opencode with opencode upgrade (${exe})`);
            setStage('installing');
            const got = await runCliStreaming(exe, ['upgrade'], { timeout: 10 * 60 * 1000, onChunk });
            setStage('verifying');
            const after = await recheck();
            onChanged();
            if (got.code !== 0) {
              const detail = lastLine(got.stderr || got.stdout) || `\`opencode upgrade\` exited with ${got.code}`;
              throw Object.assign(new Error(`${def.name} did not update: ${detail}.`), { status: 502 });
            }
            const afterCli = (after?.methods || []).find((entry) => entry.id === 'cli');
            const newVersion = String(afterCli?.version || '');
            const updated = Boolean(newVersion) && newVersion !== previousVersion;
            const detail = lastLine(got.stdout) || 'already the latest version';
            last = outcome({ key, name: def.name, method: selected.id, methodLabel: selected.label, from: previousVersion, to: newVersion, detail });
            return {
              installed: true,
              updated,
              current: !updated && Boolean(newVersion),
              version: newVersion,
              detail,
              method: selected.id,
              methodLabel: selected.label,
              tools: await finalStatus(),
            };
          }
          const npm = await commandExe('npm');
          if (!npm) {
            throw Object.assign(new Error('OpenCode CLI setup needs Node.js (npm). Install Node.js, or use winget or the desktop app.'), { status: 400 });
          }
          log(`installing opencode CLI with npm (${npm})`);
          setStage('installing');
          tracker.job.percent = null;
          tracker.job.done = 0;
          tracker.job.total = 0;
          tracker.touch();
          const got = await runCliStreaming(npm, ['install', '-g', '@opencode/cli@latest'], {
            timeout: 10 * 60 * 1000,
            onChunk: () => tracker.touch(),
          });
          setStage('verifying');
          const after = await recheck();
          onChanged();
          if (got.code !== 0) {
            const detail = lastLine(got.stderr || got.stdout) || `npm install exited with ${got.code}`;
            throw Object.assign(new Error(`OpenCode CLI was not installed: ${detail}.`), { status: 502 });
          }
          const afterCli = (after?.methods || []).find((entry) => entry.id === 'cli');
          const newVersion = String(afterCli?.version || '');
          if (!afterCli?.installed) {
            throw Object.assign(new Error('OpenCode CLI was installed, but `opencode` was not found yet. Open a new terminal, run `opencode --version`, then press Update again.'), { status: 502 });
          }
          const detail = lastLine(got.stdout) || `installed OpenCode CLI ${newVersion}`;
          last = outcome({ key, name: def.name, method: selected.id, methodLabel: selected.label, from: '', to: newVersion, detail });
          return {
            installed: true,
            updated: false,
            current: false,
            version: newVersion,
            detail,
            method: selected.id,
            methodLabel: selected.label,
            tools: await finalStatus(),
          };
        }
        throw Object.assign(new Error(`${def.name} has no CLI update.`), { status: 400 });
      }

      if (selected.id !== 'winget') throw Object.assign(new Error(`${def.name} has no update method: ${selected.id}.`), { status: 400 });

      // An installed winget row with no available version is already the latest
      // build, and running winget would report that no-op as a failure.
      if (methodInstalled && row.version && !hasWingetUpdate(row)) {
        last = outcome({ key, name: def.name, method: selected.id, methodLabel: selected.label, from: previousVersion, to: previousVersion, detail: 'already the latest version' });
        return {
          installed: true,
          updated: false,
          current: true,
          version: previousVersion,
          detail: 'already the latest version',
          method: selected.id,
          methodLabel: selected.label,
          tools: await finalStatus(),
        };
      }

      // An app package cannot be replaced while its app runs and winget still
      // exits 0, so say it before trying instead of guessing afterwards.
      if (methodInstalled && def.processName && await appRunning(def.processName)) {
        throw Object.assign(
          new Error(`${def.name} is open. Quit it from its window, then press Update again — Windows cannot replace a running app.`),
          { status: 409 },
        );
      }

      // The winget registry is what an upgrade changes; a running app can keep
      // reporting its old build until it restarts (Ollama does).
      const beforeWinget = row.version || '';
      const verify = async () => {
        setStage('verifying');
        const now = await registryVersion();
        if (!now) return false;
        return beforeWinget ? now !== beforeWinget : true;
      };
      log(`${methodInstalled ? 'updating' : 'installing'} ${key} with winget (${def.wingetId})`);
      setStage('downloading');
      const result = methodInstalled
        ? await wingetUpgradeWithRetry(def.wingetId, { log, verify, onChunk, onStage: setStage })
        : await wingetInstallWithRetry(def.wingetId, { log, verify, onChunk, onStage: setStage });
      setStage('verifying');
      const after = await recheck();
      onChanged();
      const afterMethod = (after?.methods || []).find((entry) => entry.id === 'winget');
      if (!afterMethod?.installed) {
        throw Object.assign(
          new Error(methodInstalled
            ? `${def.name} is still on ${previousVersion || 'its old version'}: ${result.detail || 'winget did not finish'}.`
            : `${def.name} is still not installed: ${result.detail || 'winget did not finish'}. Install it by hand, then press Launch.`),
          { status: 502 },
        );
      }
      const afterVersion = String(afterMethod.version || after?.version || '');
      const finalWinget = methodInstalled ? await registryVersion() : afterVersion;
      const landed = methodInstalled
        ? (beforeWinget ? finalWinget !== beforeWinget : upgradeLanded(previousVersion, afterMethod))
        : true;
      if (!landed) {
        throw Object.assign(
          new Error(`${def.name} is still on ${previousVersion || 'its old version'}: ${result.detail || 'winget reported no upgrade'}. Update it from its own app, then press Update again.`),
          { status: 502 },
        );
      }
      last = outcome({
        key,
        name: def.name,
        method: selected.id,
        methodLabel: selected.label,
        from: previousVersion,
        to: finalWinget || afterVersion,
        detail: result.detail,
      });
      return {
        installed: true,
        updated: methodInstalled && (beforeWinget ? finalWinget !== beforeWinget : Boolean(finalWinget) && finalWinget !== previousVersion),
        version: finalWinget || afterVersion,
        detail: result.detail,
        method: selected.id,
        methodLabel: selected.label,
        tools: await finalStatus(),
      };
    } catch (error) {
      // A failed update is part of the same record: the card keeps saying why the
      // version did not move after the toast is gone.
      last = outcome({ key, name: def.name, method: methodId, methodLabel, route, routeLabel, from: fromVersion, to: '', detail: error.message, ok: false });
      throw error;
    } finally {
      installing = '';
      progress = null;
    }
  }

  /**
   * Open OpenCode in its own console window. It is a terminal UI, so there is
   * nothing to keep in this process: `start` hands it to Windows and the window
   * outlives the request.
   */
  async function launchOpencode() {
    const tool = await item('opencode');
    if (!tool?.installed) {
      throw Object.assign(new Error('OpenCode is not installed. Press Set up OpenCode on the Runtime card, then choose winget, the CLI or the desktop app.'), { status: 400 });
    }
    const app = findOpencodeApp();
    if (app) {
      // A desktop install opens its own window; a CLI install gets a console.
      log(`launching OpenCode (${app})`);
      const child = spawn(app, [], { detached: true, stdio: 'ignore', windowsHide: false, cwd: os.homedir(), env: childEnv() });
      child.on('error', (error) => log(`could not open OpenCode: ${error.message}`));
      child.unref();
      return { launched: true, tools: await status() };
    }
    const exe = await commandExe('opencode') || findOpencodeCli();
    if (!exe) {
      throw Object.assign(new Error('OpenCode is installed but `opencode` is not on PATH. Open a new terminal, run it once, then press Launch again.'), { status: 400 });
    }
    log(`launching OpenCode (${exe})`);
    const child = spawn('cmd.exe', ['/c', 'start', 'OpenCode', 'cmd.exe', '/k', `"${exe}"`], {
      detached: true,
      stdio: 'ignore',
      cwd: os.homedir(),
      windowsHide: false,
      env: childEnv(),
    });
    child.on('error', (error) => log(`could not open OpenCode: ${error.message}`));
    child.unref();
    return { launched: true, tools: await status() };
  }

  /** Start the FreeLLMAPI desktop app and wait for its router to answer. */
  async function launch(key) {
    if (key === 'opencode') return launchOpencode();
    if (key === 'llamacpp') {
      const tool = await item(key);
      if (!tool?.installed) throw Object.assign(new Error('LlamaApp is not installed. Press Set up LlamaApp on the Runtime card to install it with winget.'), { status: 400 });
      if (await appRunning('LlamaApp')) return { running: true, tools: await status() };
      if (process.platform !== 'win32') throw Object.assign(new Error('LlamaApp can only be launched from the Windows Runtime card.'), { status: 400 });
      const appId = 'HuggingFaceInc.LlamaApp_et8rgxdxvrbdj!App';
      log(`launching LlamaApp (${appId})`);
      const child = spawn('explorer.exe', [`shell:AppsFolder\\${appId}`], { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv() });
      child.on('error', (error) => log(`could not open LlamaApp: ${error.message}`));
      child.unref();
      const deadline = Date.now() + 40000;
      while (Date.now() < deadline) {
        await sleep(1000);
        if (await appRunning('LlamaApp')) return { running: true, tools: await status() };
      }
      throw Object.assign(new Error('LlamaApp did not start within 40 seconds. Open it from Start, then press Launch again.'), { status: 502 });
    }
    if (key !== 'freellmapi') throw Object.assign(new Error('Only LlamaApp, FreeLLMAPI and OpenCode are launched from here.'), { status: 400 });
    if (await routerUp()) return { running: true, tools: await status() };
    const exe = findFreeLLMAPI();
    if (!exe) {
      throw Object.assign(new Error('FreeLLMAPI is not installed. Press Set up FreeLLMAPI on the Runtime card to install it with winget.'), { status: 400 });
    }
    log(`launching FreeLLMAPI (${exe})`);
    const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv() });
    child.on('error', (error) => log(`could not open FreeLLMAPI: ${error.message}`));
    child.unref();
    const deadline = Date.now() + 40000;
    while (Date.now() < deadline) {
      await sleep(1000);
      if (await routerUp()) return { running: true, tools: await status() };
    }
    throw Object.assign(new Error('FreeLLMAPI did not answer on 127.0.0.1:31415 within 40 seconds. Open it once by hand, then press Launch.'), { status: 502 });
  }

  /** Quit the FreeLLMAPI desktop app and wait for its port to close. */
  async function stop(key) {
    if (key === 'llamacpp') {
      if (process.platform !== 'win32') throw Object.assign(new Error('LlamaApp can only be stopped from the Windows Runtime card.'), { status: 400 });
      // Stop only LlamaApp and its descendants. The router and model workers are
      // child processes; other standalone llama.cpp servers must be left alone.
      const script = "$roots = @(Get-CimInstance Win32_Process -Filter \"Name = 'LlamaApp.exe'\"); foreach ($root in $roots) { & taskkill.exe /PID $root.ProcessId /T /F | Out-Null }";
      await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], 20000);
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (!(await appRunning('LlamaApp'))) return { running: false, tools: await status() };
        await sleep(500);
      }
      throw Object.assign(new Error('LlamaApp is still running. Close it from its window, then try Stop again.'), { status: 502 });
    }
    if (key !== 'freellmapi') throw Object.assign(new Error('Only LlamaApp and FreeLLMAPI are stopped from here. Close the OpenCode window itself.'), { status: 400 });
    if (!(await routerUp())) return { running: false, tools: await status() };
    if (process.platform === 'win32') {
      // Match the app by name only: no other process on this computer is called FreeLLMAPI.
      const script = "$targets = Get-Process FreeLLMAPI -ErrorAction SilentlyContinue; if ($targets) { $targets | Stop-Process -Force }";
      await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], 15000);
    }
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (!(await routerUp())) {
        log('FreeLLMAPI stopped');
        return { running: false, tools: await status() };
      }
      await sleep(1000);
    }
    throw Object.assign(new Error('FreeLLMAPI is still answering on 127.0.0.1:31415. Quit it from its window, then try again.'), { status: 502 });
  }

  return { status, install, launch, stop };
}
