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
// CLI in resources/opencode-cli.exe. A desktop-only install therefore has no
// `opencode` on PATH yet still answers --version there.
const OPENCODE_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'ai.opencode.desktop');

/** The bundled OpenCode CLI (a desktop install), or '' when there is none. */
export function findOpencodeCli() {
  const configured = String(process.env.OPENCODE_CLI || '').trim();
  if (configured && exists(configured)) return configured;
  return [path.join(OPENCODE_DIR, 'resources', 'opencode-cli.exe')].find(exists) || '';
}

/** The OpenCode desktop app itself, or '' when it is not installed. */
export function findOpencodeApp() {
  return [path.join(OPENCODE_DIR, 'OpenCode.exe'), 'C:\\Program Files\\OpenCode\\OpenCode.exe'].find(exists) || '';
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
  const exe = await commandExe('opencode') || findOpencodeCli();
  let result = { url: fallback, running: false };
  if (exe) {
    const got = await runCommand(exe, ['service', 'status'], 5000);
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

/**
 * Run a command and read its output as it arrives. A winget install can take
 * minutes and prints its own bar, so the caller gets the chunks while the tool
 * is still running. The result has the same shape as runCommand.
 */
export function runStreaming(file, args, { timeout = 30 * 60 * 1000, onChunk = () => {} } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
function newerVersion(latest, current) {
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
    if (job) return status({ fresh: true });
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

  /** Called once on platform boot; never installs anything without the user. */
  function autoStart() {
    if (!autostart) return;
    const timer = setTimeout(() => {
      void launch();
    }, 1500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return { status, launch, install, update, autoStart, logFile };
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

// A CLI can be installed outside winget (Codex often is), so PATH is asked too.
// Cached like the registry: probing a CLI costs a process start.
let commandCache = { at: 0, value: new Map() };

/** The absolute path of a CLI on PATH, or '' when it is not installed there. */
async function commandExe(name) {
  const found = await runCommand('where.exe', [name], 5000);
  return String(found.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && exists(line)) || '';
}

/** Is an app with this process name running? An app package cannot be replaced while it is. */
async function appRunning(name) {
  const script = `$p = Get-Process -Name ${psQuote(name)} -ErrorAction SilentlyContinue; if ($p) { 'running' }`;
  const got = await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], 15000);
  return got.stdout.trim() === 'running';
}

/** The version an explicit CLI path reports, cached like the PATH lookup. */
async function commandVersionAt(exe) {
  if (!exe) return '';
  if (Date.now() - commandCache.at > TOOL_REGISTRY_TTL) commandCache = { at: Date.now(), value: new Map() };
  if (commandCache.value.has(exe)) return commandCache.value.get(exe);
  let version = '';
  const got = await runCommand(exe, ['--version'], 8000);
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
    const got = await runCommand(exe, ['--version'], 8000);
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
  // set. An npm or scoop install leaves no winget row, so `opencode upgrade` is
  // the updater that knows those builds; launch opens its own console window.
  { key: 'opencode', name: 'OpenCode', wingetId: WINGET_IDS.opencode, command: 'opencode', selfUpdate: ['upgrade'], launch: true, note: 'terminal agent · free Console models' },
];

/**
 * Install, update, launch and stop the desktop tools around the model routes.
 * Ollama has its own manager for models and context; this one only reports its
 * version and upgrades the package, so the two never disagree about models.
 * Every action starts from a dashboard button; nothing runs on boot.
 */
export function createToolsManager({ log = () => {}, ollamaInfo = null, onChanged = () => {} } = {}) {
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
    const cliVersions = {};
    await Promise.all(TOOL_DEFS
      .filter((def) => def.command)
      .map(async (def) => {
        cliVersions[def.key] = await commandVersion(def.command);
      }));
    // A desktop install answers --version from its bundled CLI, not from PATH.
    if (!cliVersions.opencode) cliVersions.opencode = await commandVersionAt(findOpencodeCli());
    return Promise.all(TOOL_DEFS.map(async (def) => {
      const row = registry[def.wingetId] || {};
      const isOllama = def.key === 'ollama';
      const exePath = def.key === 'freellmapi' ? findFreeLLMAPI()
        : def.key === 'opencode' ? (findOpencodeCli() || findOpencodeApp())
          : '';
      const cli = cliVersions[def.key] || '';
      const installed = isOllama
        ? Boolean(ollamaState?.installed || row.version)
        : Boolean(row.version || exePath || cli);
      const version = (isOllama ? ollamaState?.version : '') || row.version || cli || '';
      // winget has no row for a CLI installed by its own installer, so the
      // version the winget source offers is what tells whether it is behind.
      const sourceLatest = !row.version && def.selfUpdate && installed ? await wingetLatest(def.wingetId) : '';
      const update = resolveUpdate({ row, installedVersion: version, sourceLatest });
      return {
        ...def,
        installed,
        version,
        latest: update.latest,
        updateAvailable: update.available,
        updateKnown: update.known,
        running: isOllama ? Boolean(ollamaState?.running)
          : def.key === 'freellmapi' ? running
            : def.key === 'opencode' ? Boolean(opencode?.running)
            : def.key === 'llamacpp' && process.platform === 'win32' ? await appRunning(def.processName)
              : false,
        // The local address an installed server answers on, shown like FreeLLMAPI's router.
        url: def.key === 'opencode' ? String(opencode?.url || opencodeDefaultUrl()) : '',
        exePath,
        installable: process.platform === 'win32',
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

  function outcome({ key, name, from = '', to = '', detail = '', ok = true }) {
    return { key, name, from, to, detail, ok, changed: Boolean(to) && to !== from, at: new Date().toISOString() };
  }

  /**
   * Install a missing package, or update an installed one, then re-probe. An
   * installed package with nothing newer in winget is reported as current
   * without running winget, and a CLI winget does not track (Codex) updates
   * through its own `update`.
   */
  async function install(key) {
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
    let fromVersion = '';
    try {
      // The last probe is reused while winget runs: `winget list` in the middle
      // of an upgrade waits on the very job the card is watching.
      if (!lastItems) lastItems = await probe();
      const before = lastItems.find((tool) => tool.key === key) || null;
      const wasInstalled = Boolean(before?.installed);
      tracker.setAction(wasInstalled ? 'updating' : 'installing');
      const previousVersion = String(before?.version || '');
      fromVersion = previousVersion;
      const row = (await toolRegistry({ fresh: true }))[def.wingetId] || {};
      // Both caches are dropped before every re-probe: `winget list` and a CLI
      // version are exactly what the upgrade changed.
      const recheck = async () => {
        toolRegistryCache = { at: 0, value: null };
        commandCache = { at: 0, value: new Map() };
        latestCache.clear();
        return item(key);
      };
      const registryVersion = async () => ((await toolRegistry({ fresh: true }))[def.wingetId] || {}).version || '';

      // winget only knows what it installed. When the CLI came from its own
      // installer there is no row to upgrade, so ask the CLI.
      if (wasInstalled && !row.version && def.selfUpdate) {
        const exe = await commandExe(def.command);
        if (!exe) {
          throw Object.assign(new Error(def.key === 'opencode'
            ? 'OpenCode is the desktop app here, and it updates itself: use its own update menu, then press Launch here.'
            : `${def.name} is not on PATH. Install it again from its own site, then press Update.`), { status: 400 });
        }
        log(`updating ${key} with ${def.command} ${def.selfUpdate.join(' ')} (${exe})`);
        setStage('installing');
        // `codex update` prints its own download bar: streaming it is what keeps
        // the stage and clock moving for the one tool winget does not track.
        const got = await runStreaming(exe, def.selfUpdate, { timeout: 10 * 60 * 1000, onChunk });
        setStage('verifying');
        const after = await recheck();
        onChanged();
        if (got.code !== 0) {
          const detail = lastLine(got.stderr || got.stdout) || `\`${def.command} ${def.selfUpdate[0]}\` exited with ${got.code}`;
          throw Object.assign(new Error(`${def.name} did not update: ${detail}.`), { status: 502 });
        }
        const updated = Boolean(after?.version) && after.version !== previousVersion;
        last = outcome({ key, name: def.name, from: previousVersion, to: String(after?.version || ''), detail: lastLine(got.stdout) || 'already the latest version' });
        return {
          installed: true,
          updated,
          // `codex update` on the newest build reinstalls the same version.
          current: !updated && Boolean(after?.version),
          version: String(after?.version || ''),
          detail: lastLine(got.stdout) || 'already the latest version',
          tools: await status({ fresh: true }),
        };
      }

      // An installed row with no available version is already the latest
      // build, and running winget would report that no-op as a failure.
      if (wasInstalled && row.version && !hasWingetUpdate(row)) {
        last = outcome({ key, name: def.name, from: previousVersion, to: previousVersion, detail: 'already the latest version' });
        return { installed: true, updated: false, current: true, detail: 'already the latest version', tools: await status() };
      }

      // An app package cannot be replaced while its app runs and winget still
      // exits 0, so say it before trying instead of guessing afterwards.
      if (wasInstalled && def.processName && await appRunning(def.processName)) {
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
      log(`${wasInstalled ? 'updating' : 'installing'} ${key} with winget (${def.wingetId})`);
      setStage('downloading');
      const result = wasInstalled
        ? await wingetUpgradeWithRetry(def.wingetId, { log, verify, onChunk, onStage: setStage })
        : await wingetInstallWithRetry(def.wingetId, { log, verify, onChunk, onStage: setStage });
      setStage('verifying');
      const after = await recheck();
      onChanged();
      if (!after?.installed) {
        throw Object.assign(
          new Error(`${def.name} is still not installed: ${result.detail || 'winget did not finish'}. Install it by hand, then press Launch.`),
          { status: 502 },
        );
      }
      const finalWinget = wasInstalled ? await registryVersion() : '';
      const landed = wasInstalled
        ? (beforeWinget ? finalWinget !== beforeWinget : upgradeLanded(previousVersion, after))
        : true;
      if (!landed) {
        throw Object.assign(
          new Error(`${def.name} is still on ${previousVersion || 'its old version'}: ${result.detail || 'winget reported no upgrade'}. Update it from its own app, then press Update again.`),
          { status: 502 },
        );
      }
      last = outcome({ key, name: def.name, from: previousVersion, to: finalWinget || String(after.version || ''), detail: result.detail });
      return {
        installed: true,
        updated: wasInstalled && (beforeWinget ? finalWinget !== beforeWinget : Boolean(after.version) && after.version !== previousVersion),
        version: finalWinget || String(after.version || ''),
        detail: result.detail,
        tools: await status({ fresh: true }),
      };
    } catch (error) {
      // A failed update is part of the same record: the card keeps saying why the
      // version did not move after the toast is gone.
      last = outcome({ key, name: def.name, from: fromVersion, to: '', detail: error.message, ok: false });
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
      throw Object.assign(new Error('OpenCode is not installed. Press Set up OpenCode on the Runtime card to install it with winget.'), { status: 400 });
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
