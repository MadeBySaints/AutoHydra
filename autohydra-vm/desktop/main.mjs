import { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, safeStorage, shell } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, 'preload.cjs');

app.setName('AutoHydra');
app.setAppUserModelId('com.autohydra.desktop');

const DEV_ROOT = path.resolve(process.env.AUTOHYDRA_ROOT || path.join(here, '..', '..'));
const SERVICE_ROOT = app.isPackaged ? process.resourcesPath : path.join(DEV_ROOT, 'autohydra-vm');
const PLATFORM_DIR = path.join(SERVICE_ROOT, 'platform');
const DATA_DIR = app.isPackaged ? path.join(app.getPath('userData'), 'data') : path.join(PLATFORM_DIR, 'data');
const WORKSPACES_DIR = app.isPackaged
  ? path.join(app.getPath('documents'), 'AutoHydra', 'workspaces')
  : path.join(DEV_ROOT, 'autohydra-vm', 'workspaces');
const LOG_DIR = app.isPackaged ? path.join(app.getPath('userData'), 'logs') : path.join(here, 'logs');
const APP_LOG = path.join(LOG_DIR, 'app.log');
const VM_PORT = Number(process.env.VM_API_PORT || 8790);
const PLATFORM_PORT = Number(process.env.PLATFORM_PORT || 8791);
const VM_HEALTH = `http://127.0.0.1:${VM_PORT}/health`;
const VM_VIEWER = `http://127.0.0.1:${VM_PORT}/`;
const PLATFORM_URL = `http://127.0.0.1:${PLATFORM_PORT}/`;
const PLATFORM_STATE = `http://127.0.0.1:${PLATFORM_PORT}/api/state`;
const SECURE_WEB_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: false,
};

// The dashboard uses this to add read-only context folders to a workspace via
// the native Windows folder dialog instead of typing paths.
ipcMain.handle('autohydra:pick-folder', async (event, options = {}) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) return '';
  const result = await dialog.showOpenDialog(window, {
    title: String(options.title || 'Choose a read-only context folder').slice(0, 120),
    buttonLabel: String(options.buttonLabel || 'Use folder').slice(0, 40),
    properties: ['openDirectory', 'createDirectory'],
  });
  const picked = result.canceled ? '' : result.filePaths[0] || '';
  log(`folder picker: ${picked || 'cancelled'}`);
  return picked;
});

fs.mkdirSync(LOG_DIR, { recursive: true });
nativeTheme.themeSource = 'dark';

function log(line) {
  const text = `[${new Date().toISOString()}] ${line}\n`;
  try {
    fs.appendFileSync(APP_LOG, text);
  } catch {
    /* logging must never take the app down */
  }
  if (!app.isPackaged) process.stdout.write(text);
}

process.on('uncaughtException', (error) => log(`uncaught exception: ${error?.stack || error}`));
process.on('unhandledRejection', (error) => log(`unhandled rejection: ${error?.stack || error}`));

const children = [];
const startedServices = new Set();

function prepareServiceDirectories() {
  for (const dir of [DATA_DIR, WORKSPACES_DIR]) fs.mkdirSync(dir, { recursive: true });
}

/**
 * The platform encrypts connector credentials with a random key. In the
 * packaged app that key is wrapped by the OS keychain through safeStorage, so
 * `connections.enc` is not useful without this Windows account.
 */
function platformVaultKey() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return '';
    const file = path.join(DATA_DIR, 'vault.key.safe');
    if (fs.existsSync(file)) {
      const raw = safeStorage.decryptString(fs.readFileSync(file));
      const key = Buffer.from(raw, 'base64');
      if (key.length === 32) return key.toString('base64');
    }
    const fresh = crypto.randomBytes(32);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(file, safeStorage.encryptString(fresh.toString('base64')), { mode: 0o600 });
    log('created a keychain-wrapped credential key');
    return fresh.toString('base64');
  } catch (error) {
    log(`credential key unavailable, using the local key file: ${error.message}`);
    return '';
  }
}

function startService(name, script, extraEnv = {}) {
  if (startedServices.has(name)) return;
  startedServices.add(name);

  if (!fs.existsSync(script)) {
    log(`${name}: missing ${script}`);
    return;
  }

  const logFile = path.join(LOG_DIR, `${name}.log`);
  const out = fs.createWriteStream(logFile, { flags: 'a' });
  out.write(`\n--- ${new Date().toISOString()} starting ${script} ---\n`);

  const child = spawn(process.execPath, [script], {
    cwd: SERVICE_ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PLATFORM_DATA: DATA_DIR,
      PLATFORM_WORKSPACES_ROOT: WORKSPACES_DIR,
      ...extraEnv,
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  children.push(child);
  child.stdout.pipe(out, { end: false });
  child.stderr.pipe(out, { end: false });
  child.on('error', (error) => {
    out.write(`\n[spawn error] ${error.stack || error}\n`);
    log(`${name}: spawn failed: ${error.message}`);
  });
  child.on('exit', (code, signal) => {
    out.write(`\n--- ${new Date().toISOString()} exited code=${code} signal=${signal} ---\n`);
    out.end();
    log(`${name}: exited code=${code} signal=${signal}`);
  });

  log(`${name}: started pid ${child.pid}`);
}

function stopServices() {
  for (const child of children.splice(0)) {
    if (!child.pid || child.exitCode !== null) continue;
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch (error) {
      log(`could not stop pid ${child.pid}: ${error.message}`);
    }
  }
}

async function probe(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1200) });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probe(url)) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return probe(url);
}

async function ensureServices() {
  prepareServiceDirectories();

  // Give already-running services a moment to answer, so opening the app while
  // start.sh is active does not start a second copy on the same ports.
  const [vmWasUp, platformWasUp] = await Promise.all([
    waitFor(VM_HEALTH, 1500),
    waitFor(PLATFORM_STATE, 1500),
  ]);

  if (!vmWasUp) startService('vm-api', path.join(SERVICE_ROOT, 'server', 'server.mjs'));
  if (!platformWasUp) {
    startService('platform', path.join(PLATFORM_DIR, 'server.mjs'), { PLATFORM_VAULT_KEY: platformVaultKey() });
  }

  const [vmUp, platformUp] = await Promise.all([
    waitFor(VM_HEALTH, 30000),
    waitFor(PLATFORM_STATE, 30000),
  ]);

  if (!vmUp || !platformUp) {
    throw new Error(
      [
        'The local AutoHydra services did not become ready.',
        `VM control API (${VM_HEALTH}): ${vmUp ? 'ready' : 'not answering'}`,
        `Platform (${PLATFORM_STATE}): ${platformUp ? 'ready' : 'not answering'}`,
        `Logs: ${LOG_DIR}`,
      ].join('\n'),
    );
  }
  log('services ready');
}

function isLocalUrl(value) {
  try {
    const url = new URL(value);
    return ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  } catch {
    return false;
  }
}

function childWindowOptions() {
  return {
    width: 1280,
    height: 860,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#05070a',
    title: 'AutoHydra VM',
    autoHideMenuBar: true,
    webPreferences: { ...SECURE_WEB_PREFERENCES },
  };
}

function attachWindow(window) {
  const contents = window.webContents;

  contents.setWindowOpenHandler(({ url }) => {
    if (isLocalUrl(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: childWindowOptions() };
    }
    if (/^https?:/i.test(url)) void shell.openExternal(url).catch((error) => log(`open external failed: ${error.message}`));
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (isLocalUrl(url) || url.startsWith('data:')) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url).catch((error) => log(`open external failed: ${error.message}`));
  });

  contents.on('did-create-window', (child) => attachWindow(child));
  contents.on('did-fail-load', (_event, code, description, url) => {
    if (code !== -3) log(`load failed (${code} ${description}) ${url}`);
  });
  contents.on('render-process-gone', (_event, details) => log(`renderer gone: ${details.reason} (${details.exitCode})`));
}

function openDesktop() {
  const window = new BrowserWindow(childWindowOptions());
  attachWindow(window);
  window.once('ready-to-show', () => window.show());
  window.loadURL(VM_VIEWER).catch((error) => log(`desktop viewer failed: ${error.message}`));
}

function buildMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'AutoHydra',
      submenu: [
        { label: 'Open virtual desktop', accelerator: 'CmdOrCtrl+Shift+D', click: openDesktop },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    {
      label: 'Help',
      submenu: [
        { label: 'Open logs folder', click: () => void shell.openPath(LOG_DIR) },
        { label: 'Open data folder', click: () => void shell.openPath(DATA_DIR) },
        { label: 'Open workspaces folder', click: () => void shell.openPath(WORKSPACES_DIR) },
      ],
    },
  ]);
}

const LOADING_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>AutoHydra</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;height:100vh;display:grid;place-items:center;background:#0a0c11;color:#e8ebf2;
       font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
  .box{display:flex;flex-direction:column;align-items:center;gap:8px}
  .mark{width:34px;height:34px;border-radius:10px;border:2px solid #7aa2ff;position:relative}
  .mark:before,.mark:after{content:"";position:absolute;inset:7px;border:2px solid #3ddc84;border-radius:50%}
  .mark:after{inset:12px;border-color:#b99cff}
  h1{margin:8px 0 0;font-size:18px;letter-spacing:.3px}
  p{margin:0;color:#8b93a5;font-size:12px}
  .dots:after{content:"";animation:d 1.2s steps(4,end) infinite}
  @keyframes d{0%{content:""}25%{content:"."}50%{content:".."}75%{content:"..."}}
</style></head>
<body><div class="box"><div class="mark"></div><h1>AutoHydra</h1><p class="dots">Starting local services</p></div></body></html>`;

let mainWindow = null;

async function createMainWindow() {
  const window = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#0a0c11',
    title: 'AutoHydra',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { ...SECURE_WEB_PREFERENCES, preload: PRELOAD },
  });
  mainWindow = window;
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  attachWindow(window);
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(LOADING_HTML)}`);
  if (window.isDestroyed()) return null;
  window.show();
  return window;
}

async function run() {
  Menu.setApplicationMenu(buildMenu());
  const window = await createMainWindow();
  if (!window) {
    app.quit();
    return;
  }

  for (;;) {
    try {
      await ensureServices();
      if (window.isDestroyed()) return;
      await window.loadURL(PLATFORM_URL);
      log('dashboard loaded');
      return;
    } catch (error) {
      log(`startup failed: ${error.stack || error}`);
      if (window.isDestroyed()) {
        app.quit();
        return;
      }
      const result = await dialog.showMessageBox(window, {
        type: 'error',
        title: 'AutoHydra could not start',
        message: 'The dashboard is not reachable yet.',
        detail: `${error.message}\n\nService logs are in:\n${LOG_DIR}`,
        buttons: ['Retry', 'Quit'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (result.response !== 0) {
        app.quit();
        return;
      }
    }
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    log('quitting; stopping services this app started');
    stopServices();
  });

  app.whenReady().then(run).catch((error) => {
    log(`fatal startup error: ${error.stack || error}`);
    dialog.showErrorBox('AutoHydra could not start', `${error.message}\n\nLogs: ${LOG_DIR}`);
    app.quit();
  });
}
