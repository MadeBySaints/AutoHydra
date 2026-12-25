import { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeTheme, safeStorage, session, shell } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  closeAction,
  findDockerCliSync,
  flushPlatform,
  normalizeSettings,
  notificationsFor,
  pickFreePort,
  pruneVmWatchdogMarkers,
  stopVmOnQuit,
  vmWatchdogMarker,
} from './shell-logic.mjs';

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
// This app manages the VM unless a test or --no-vm launch turns Docker off.
const VM_MANAGED = process.env.PLATFORM_AUTOSTART_DOCKER !== '0' && process.env.PLATFORM_NO_VM !== '1';
// Chosen at every launch: the preferred port when free, otherwise the next free
// loopback port. The chosen ports live for this launch only and are written to
// `service-ports.json` so the CLI and MCP server can find them.
let VM_PORT = Number(process.env.VM_API_PORT || 8790);
let PLATFORM_PORT = Number(process.env.PLATFORM_PORT || 8791);
let VM_VIEWER = '';
let PLATFORM_URL = '';
let PLATFORM_ORIGIN = '';
let VM_ORIGIN = '';
const PORTS_FILE = path.join(DATA_DIR, 'service-ports.json');

// The local services answer only to these. New at every launch, handed to the
// services over stdin and to our own pages as a request header; never written
// to disk, argv or the environment.
const TOKEN_HEADER = 'x-autohydra-token';
const launchTokens = {
  ui: crypto.randomBytes(32).toString('base64url'),
  vm: crypto.randomBytes(32).toString('base64url'),
};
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
/** name -> { ready, exited } for the services this launch started. */
const services = new Map();
let serviceOrigins = {};

function setServicePorts(vmPort, platformPort) {
  VM_PORT = Number(vmPort);
  PLATFORM_PORT = Number(platformPort);
  VM_VIEWER = `http://127.0.0.1:${VM_PORT}/`;
  PLATFORM_URL = `http://127.0.0.1:${PLATFORM_PORT}/`;
  PLATFORM_ORIGIN = `http://127.0.0.1:${PLATFORM_PORT}`;
  VM_ORIGIN = `http://127.0.0.1:${VM_PORT}`;
  serviceOrigins = { [PLATFORM_ORIGIN]: 'platform', [VM_ORIGIN]: 'vm-api' };
}
setServicePorts(VM_PORT, PLATFORM_PORT);

async function chooseServicePorts() {
  const wantedVm = Number(process.env.VM_API_PORT || 8790);
  const wantedPlatform = Number(process.env.PLATFORM_PORT || 8791);
  const vmPort = await pickFreePort(wantedVm);
  const platformPort = await pickFreePort(wantedPlatform, { avoid: [vmPort] });
  if (vmPort !== wantedVm || platformPort !== wantedPlatform) {
    log(`preferred ports busy; using vm ${vmPort} and platform ${platformPort} for this launch`);
  }
  setServicePorts(vmPort, platformPort);
}

function writePortsFile() {
  try {
    fs.writeFileSync(PORTS_FILE, JSON.stringify({
      vm: VM_PORT,
      platform: PLATFORM_PORT,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600 });
  } catch (error) {
    log(`could not write service-ports.json: ${error.message}`);
  }
}

function clearPortsFile() {
  try {
    const saved = JSON.parse(fs.readFileSync(PORTS_FILE, 'utf8'));
    if (saved.pid === process.pid) fs.rmSync(PORTS_FILE, { force: true });
  } catch {
    /* no ports file, or belongs to another launch */
  }
}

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

function startService(name, script, secrets) {
  const running = services.get(name);
  if (running && !running.exited) return running;
  const service = { ready: false, exited: false };
  services.set(name, service);

  if (!fs.existsSync(script)) {
    log(`${name}: missing ${script}`);
    service.exited = true;
    return service;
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
      AUTOHYDRA_SECRETS_STDIN: '1',
      PLATFORM_PORT: String(PLATFORM_PORT),
      VM_API_PORT: String(VM_PORT),
      VM_API_URL: `http://127.0.0.1:${VM_PORT}`,
    },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // Left open on purpose: the service exits when this pipe closes.
  child.stdin.on('error', () => {});
  child.stdin.write(`${JSON.stringify(secrets)}\n`);
  // Ready means our own child holds the port. Until then, and after it exits, no token is sent there.
  const watch = (chunk) => {
    if (/control (plane|API) on http/.test(String(chunk))) service.ready = true;
  };
  child.stdout.on('data', watch);
  child.stderr.on('data', watch);

  service.child = child;
  children.push(child);
  child.stdout.pipe(out, { end: false });
  child.stderr.pipe(out, { end: false });
  child.on('error', (error) => {
    service.exited = true;
    out.write(`\n[spawn error] ${error.stack || error}\n`);
    log(`${name}: spawn failed: ${error.message}`);
  });
  child.on('exit', (code, signal) => {
    service.exited = true;
    out.write(`\n--- ${new Date().toISOString()} exited code=${code} signal=${signal} ---\n`);
    out.end();
    log(`${name}: exited code=${code} signal=${signal}`);
    if (name === 'platform' && service.ready) platformStopped();
  });

  log(`${name}: started pid ${child.pid}`);
  return service;
}

/** Add the token to requests that our own pages make to our own services. */
function installTokenHeader() {
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === TOKEN_HEADER) delete headers[key];
    }
    let target = '';
    let from = '';
    try {
      target = new URL(details.url).origin;
      from = details.frame?.origin || '';
    } catch {
      /* a frame that is already gone gets no token */
    }
    const service = services.get(serviceOrigins[target]);
    const ours = (details.resourceType === 'mainFrame' && details.method === 'GET')
      || from === PLATFORM_ORIGIN || from === VM_ORIGIN;
    if (service?.ready && !service.exited && ours) headers[TOKEN_HEADER] = launchTokens.ui;
    callback({ requestHeaders: headers });
  });
}

function stopServices(flushTimeoutMs = 1500, vmTimeoutMs = 15000) {
  clearPortsFile();
  // A forced kill skips the platform's exit handler, so its pending saves go first.
  const platform = services.get('platform');
  if (platform?.ready && !platform.exited && children.includes(platform.child)) {
    if (!flushPlatform(platform.child, DATA_DIR, flushTimeoutMs)) log('platform did not confirm its saves; stopping it anyway');
  }
  // Quitting must not leave the desktop VM running. Stop it before the children go,
  // and record the clean stop so the kill watchdog exits without running docker.
  if (VM_MANAGED) {
    const vm = stopVmOnQuit({ docker: findDockerCliSync(), timeoutMs: vmTimeoutMs });
    if (vm.ok) {
      try {
        fs.writeFileSync(vmWatchdogMarker(DATA_DIR, process.pid), 'stopped');
      } catch (error) {
        log(`could not write the VM stop marker: ${error.message}`);
      }
    }
    if (vm.stopped) log('stopped the VM');
    else if (!vm.ok) log(`could not stop the VM on quit: ${vm.reason}`);
  }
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

async function waitUntilReady(service, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!service.ready && !service.exited && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return service.ready && !service.exited;
}

async function ensureServices() {
  prepareServiceDirectories();

  // Both services are always our own children: a server that was already on the
  // port would not know this launch's token, and must not be sent it.
  const vm = startService('vm-api', path.join(SERVICE_ROOT, 'server', 'server.mjs'), launchTokens);
  const platform = startService('platform', path.join(PLATFORM_DIR, 'server.mjs'), {
    ...launchTokens,
    vaultKey: platformVaultKey(),
  });

  const [vmUp, platformUp] = await Promise.all([waitUntilReady(vm, 30000), waitUntilReady(platform, 30000)]);

  if (!vmUp || !platformUp) {
    throw new Error(
      [
        'The local AutoHydra services did not become ready.',
        `VM control API (port ${VM_PORT}): ${vmUp ? 'ready' : 'not running'}`,
        `Platform (port ${PLATFORM_PORT}): ${platformUp ? 'ready' : 'not running'}`,
        'If another copy of AutoHydra (or start.sh) is running, close it and press Retry.',
        `Logs: ${LOG_DIR}`,
      ].join('\n'),
    );
  }
  writePortsFile();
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

  contents.on('will-prevent-unload', (event) => handlePreventedUnload(event, window));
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
let dashboardLoaded = false;
let quitting = false;
let tray = null;
let closeRequested = false;
let forceUnload = false;
let unloadBusy = false;

/**
 * The dashboard holds its page while the map builder has unsaved changes. Give the
 * autosave its chance, then carry on with what was asked (quit, close or reload).
 * preventDefault() here means "unload anyway".
 */
function handlePreventedUnload(event, window) {
  if (window !== mainWindow || !dashboardLoaded || forceUnload) {
    event.preventDefault();
    return;
  }
  const closing = closeRequested;
  closeRequested = false;
  if (unloadBusy) return;
  unloadBusy = true;
  void (async () => {
    let timer = null;
    const saved = await Promise.race([
      window.webContents.executeJavaScript('mbFlush().then(() => !mb.doc || !mb.dirty)').catch(() => false),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), 5000); }),
    ]);
    clearTimeout(timer);
    if (window.isDestroyed() || forceUnload) return;
    if (!saved) {
      log('the map autosave did not finish before unload');
      showMainWindow();
      const leave = quitting ? 'Quit anyway' : closing ? 'Close anyway' : 'Reload anyway';
      const result = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'AutoHydra',
        message: 'Your latest map changes could not be saved.',
        detail: 'You can keep AutoHydra open and try again, or continue and lose those changes.',
        buttons: ['Keep open', leave],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (window.isDestroyed()) return;
      if (result.response !== 1) {
        quitting = false;
        return;
      }
      forceUnload = true;
    }
    if (quitting) app.quit();
    else if (closing) window.close();
    else window.webContents.reload();
  })()
    .catch((error) => log(`unload handling failed: ${error.message}`))
    .finally(() => { unloadBusy = false; });
}

function platformStopped() {
  if (quitting || !tray) return;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) return;
  log('notification: platform stopped');
  notifyUser(
    'AutoHydra stopped working in the background',
    'Scheduled tasks have stopped. Quit AutoHydra from the tray icon and open it again to restart them.',
    showMainWindow,
  );
}

/* ---- tray and notifications ---- */

// The shell's own preferences. They belong to this window, not to the platform store.
const SETTINGS_FILE = path.join(app.getPath('userData'), 'shell-settings.json');
let shellSettings = normalizeSettings(null);
try {
  shellSettings = normalizeSettings(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')));
} catch {
  /* first launch, or an unreadable file: the defaults */
}

function saveShellSettings(change) {
  shellSettings = normalizeSettings({ ...shellSettings, ...change });
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(`${SETTINGS_FILE}.tmp`, JSON.stringify(shellSettings));
    fs.renameSync(`${SETTINGS_FILE}.tmp`, SETTINGS_FILE);
  } catch (error) {
    log(`could not save shell settings: ${error.message}`);
  }
}

function showMainWindow() {
  const window = mainWindow || BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
  if (!window || window.isDestroyed()) return null;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  return window;
}

function syncTray() {
  if (!shellSettings.closeToTray) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  try {
    tray = new Tray(app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : path.join(here, 'build', 'icon.ico'));
    tray.setToolTip('AutoHydra');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open AutoHydra', click: showMainWindow },
      { type: 'separator' },
      { label: 'Quit AutoHydra', click: () => app.quit() },
    ]));
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
  } catch (error) {
    // Without an icon to come back through, closing the window must keep quitting.
    log(`tray unavailable: ${error.message}`);
    tray = null;
  }
}

// Held until dismissed: a collected Notification loses its click handler.
const liveNotifications = new Set();

function notifyUser(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body });
  liveNotifications.add(notification);
  if (liveNotifications.size > 50) liveNotifications.delete(liveNotifications.values().next().value);
  notification.on('click', () => {
    liveNotifications.delete(notification);
    onClick();
  });
  notification.on('failed', (_event, error) => log(`notification failed: ${error}`));
  notification.show();
}

function openRun(runId) {
  const window = showMainWindow();
  if (!window || window !== mainWindow || !dashboardLoaded) return;
  window.webContents
    .executeJavaScript(`window.openRunFromShell?.(${JSON.stringify(String(runId))})`)
    .catch((error) => log(`could not open run: ${error.message}`));
}

let seenRunEvents = null;
const failureNoticeAt = new Map();

async function pollRuns() {
  const service = services.get('platform');
  // The token only goes to a port our own child holds.
  if (service?.ready && !service.exited) {
    try {
      const response = await fetch(`${PLATFORM_ORIGIN}/api/state`, {
        headers: { [TOKEN_HEADER]: launchTokens.ui },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) {
        const windowVisible = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized();
        const { seen, notices } = notificationsFor(seenRunEvents, (await response.json()).runs, { windowVisible, throttle: failureNoticeAt });
        seenRunEvents = seen;
        if (shellSettings.notifications && !quitting) {
          for (const notice of notices) {
            log(`notification: ${notice.key}`);
            notifyUser(notice.title, notice.body, () => openRun(notice.runId));
          }
        }
      }
    } catch {
      /* the next poll tries again */
    }
  }
  setTimeout(pollRuns, 3000);
}

function fromDashboard(event) {
  return !!mainWindow && event.sender === mainWindow.webContents && event.senderFrame?.origin === PLATFORM_ORIGIN;
}

ipcMain.handle('autohydra:shell-settings', (event, change) => {
  if (!fromDashboard(event)) return null;
  if (change && typeof change === 'object') {
    saveShellSettings({
      closeToTray: change.closeToTray ?? shellSettings.closeToTray,
      notifications: change.notifications ?? shellSettings.notifications,
    });
    syncTray();
  }
  return { closeToTray: shellSettings.closeToTray, notifications: shellSettings.notifications };
});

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
  window.on('close', (event) => {
    if (closeAction({ quitting, closeToTray: shellSettings.closeToTray, trayReady: !!tray, dashboardLoaded }) !== 'hide') {
      closeRequested = !quitting;
      return;
    }
    event.preventDefault();
    window.hide();
    log('window hidden to the tray');
    if (shellSettings.trayHintShown) return;
    saveShellSettings({ trayHintShown: true });
    notifyUser(
      'AutoHydra is still running',
      'It moved to the system tray, so scheduled tasks keep running. Right-click the icon to quit, or change this in Options.',
      showMainWindow,
    );
  });
  // Windows is logging off or shutting down. Nothing here may hold that up.
  window.on('session-end', () => {
    log('windows session ending');
    quitting = true;
    forceUnload = true;
    stopServices(300, 1500);
    app.quit();
  });
  attachWindow(window);
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(LOADING_HTML)}`);
  if (window.isDestroyed()) return null;
  window.show();
  return window;
}

async function run() {
  pruneVmWatchdogMarkers(DATA_DIR);
  Menu.setApplicationMenu(buildMenu());
  installTokenHeader();
  const window = await createMainWindow();
  if (!window) {
    app.quit();
    return;
  }

  for (;;) {
    try {
      await chooseServicePorts();
      await ensureServices();
      if (window.isDestroyed()) return;
      await window.loadURL(PLATFORM_URL);
      // loadURL also resolves for an error page, so ask the page itself.
      const status = await window.webContents.executeJavaScript("fetch('/api/state').then((r) => r.status)");
      if (status !== 200) throw new Error(`The dashboard opened but its API answered ${status}.`);
      dashboardLoaded = true;
      syncTray();
      void pollRuns();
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

// `AutoHydra.exe --quit` asks the running copy to quit properly (closing its window only hides it).
const quitRequested = process.argv.includes('--quit');
const gotLock = app.requestSingleInstanceLock({ quit: quitRequested });
if (!gotLock || quitRequested) {
  app.quit();
} else {
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (data?.quit) {
      log('quit requested by --quit');
      app.quit();
      return;
    }
    showMainWindow();
  });

  app.on('window-all-closed', () => app.quit());
  // Services stop in will-quit: until then a window may still refuse to close,
  // and it needs the platform to save what it holds.
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    log('quitting; stopping services this app started');
    stopServices();
    tray?.destroy();
    tray = null;
  });

  app.whenReady().then(run).catch((error) => {
    log(`fatal startup error: ${error.stack || error}`);
    dialog.showErrorBox('AutoHydra could not start', `${error.message}\n\nLogs: ${LOG_DIR}`);
    app.quit();
  });
}
