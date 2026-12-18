/**
 * Ollama's own update feed, installer verification and silent install.
 *
 *   fetchOllamaUpdate       ask ollama.com/api/update (the tray app's feed) what is newer.
 *   ollamaUpdateChoice      pick winget or the official installer for an installed copy.
 *   stagedOllamaInstallers  find Ollama's already-downloaded OllamaSetup.exe copies.
 *   downloadOllamaInstaller stream the official installer to a temp folder.
 *   runOllamaOfficialUpdate verify, install, restart and confirm the new version.
 *
 * Winget's Ollama manifest can lag Ollama's feed by hours or days. When that
 * happens the official installer updates the same winget-installed copy; its
 * Authenticode signer (Ollama Inc.) and version are checked before it runs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OLLAMA_UPDATE_API = 'https://ollama.com/api/update';
const OLLAMA_INSTALLER_NAME = 'OllamaSetup.exe';

export const OLLAMA_SILENT_ARGS = ['/CLOSEAPPLICATIONS', '/FORCECLOSEAPPLICATIONS', '/SP', '/NOCANCEL', '/SILENT', '/VERYSILENT', '/SUPPRESSMSGBOXES'];

const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;

function versionNewer(latest, current) {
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

function lastLine(text, max = 400) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(-2).join(' ').slice(0, max);
}

/** The version in Ollama's installer URL (.../download/v0.40.24/OllamaSetup.exe), or ''. */
export function ollamaUpdateVersion(url) {
  let parsed;
  try {
    parsed = new URL(String(url || ''));
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return '';
  const match = parsed.pathname.match(/^\/ollama\/ollama\/releases\/download\/v?([^/]+)\/OllamaSetup\.exe$/i);
  return match ? match[1] : '';
}

/** Ask Ollama's update feed whether `version` is current, and which installer is newer. */
export async function fetchOllamaUpdate({ version = '', arch = process.arch, platform = process.platform, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const current = String(version || '').trim().replace(/^v/i, '');
  if (!current) throw new Error('Ollama has no installed version to check.');
  const osName = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : 'linux';
  const cpu = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : arch;
  const url = new URL(OLLAMA_UPDATE_API);
  url.searchParams.set('os', osName);
  url.searchParams.set('arch', cpu);
  url.searchParams.set('version', current);
  url.searchParams.set('ts', String(Math.floor(Date.now() / 1000)));
  let res;
  try {
    res = await fetchImpl(url, {
      headers: { 'user-agent': `ollama/${current} ${cpu} AutoHydra` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`Could not check Ollama's update feed: ${error?.message || error}`);
  }
  if (res.status === 204) return { current: true, version: current, url: '' };
  if (!res.ok) throw new Error(`Ollama's update feed answered HTTP ${res.status}.`);
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error("Ollama's update feed answered with invalid JSON.");
  }
  const rawUrl = String(data?.url || '').trim();
  const latest = ollamaUpdateVersion(rawUrl);
  if (!latest) throw new Error("Ollama's update feed did not list a Windows installer.");
  return { current: false, version: latest, url: rawUrl };
}

/**
 * Which route updates an installed Ollama copy? Winget remains the copy's
 * method, but when winget's manifest lags Ollama's own feed the official
 * installer updates the same winget-installed copy. A winget build that is at
 * least as new as the feed keeps using winget.
 */
export function ollamaUpdateChoice({ installedVersion = '', wingetVersion = '', wingetLatest = '', officialLatest = '' } = {}) {
  const clean = (value) => String(value || '').trim().replace(/^v/i, '');
  const current = clean(installedVersion);
  const wingetKnown = clean(wingetVersion);
  const wingetNext = clean(wingetLatest);
  const official = clean(officialLatest);
  let latest = wingetKnown && versionNewer(wingetNext, wingetKnown) ? wingetNext : wingetKnown;
  if (official && versionNewer(official, latest)) latest = official;
  const wingetHasUpdate = Boolean(wingetNext && wingetKnown && versionNewer(wingetNext, wingetKnown));
  const officialNewer = Boolean(official && current && versionNewer(official, current));
  const useOfficial = officialNewer && (!wingetHasUpdate || versionNewer(official, wingetNext));
  const updateAvailable = Boolean(current && latest && versionNewer(latest, current));
  return { latest, updateAvailable, updateRoute: updateAvailable && useOfficial ? 'official' : 'winget' };
}

/** Ollama's tray app stages downloaded updates at updates_v2/<hash>/OllamaSetup.exe. */
export function stagedOllamaInstallers({ localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local') } = {}) {
  const root = path.join(localAppData, 'Ollama', 'updates_v2');
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((name) => /\.exe$/i.test(name));
    } catch {
      continue;
    }
    for (const name of files) found.push(path.join(dir, name));
  }
  return found;
}

/** Verify Ollama's Authenticode signer and (when asked) the installer version. */
export function ollamaVerifyScript(file, expectedVersion = '') {
  return [
    `$path = ${psQuote(file)}`,
    `$expected = ${psQuote(String(expectedVersion || '').replace(/^v/i, ''))}`,
    `$sig = Get-AuthenticodeSignature -LiteralPath $path -ErrorAction Stop`,
    `if ($sig.Status -ne 'Valid') { Write-Output ('signature ' + $sig.Status); exit 2 }`,
    `if ([string]$sig.SignerCertificate.Subject -notmatch '(^|,\\s*)O=Ollama Inc\\.(,|$)') { Write-Output ('signer ' + $sig.SignerCertificate.Subject); exit 3 }`,
    `$version = ([string](Get-Item -LiteralPath $path).VersionInfo.ProductVersion).Trim()`,
    `if ($expected -and $version -ne $expected -and $version -ne ('v' + $expected)) { Write-Output ('version ' + $version); exit 4 }`,
    `Write-Output ('ok ' + $version)`,
  ].join('; ');
}

/** The same silent install behind a UAC prompt, used only if the per-user run did not land. */
export function elevatedInstallerScript(file, args = OLLAMA_SILENT_ARGS) {
  const list = args.map(psQuote).join(', ');
  return [
    `$p = Start-Process -FilePath ${psQuote(file)} -ArgumentList @(${list}) -Verb RunAs -Wait -PassThru -ErrorAction Stop`,
    'exit $p.ExitCode',
  ].join('; ');
}

/** Stream Ollama's official installer to a temp file, reporting download progress. */
export async function downloadOllamaInstaller(update = {}, { dir = '', onProgress = () => {}, fetchImpl = fetch, timeoutMs = 30 * 60 * 1000 } = {}) {
  let parsed;
  try {
    parsed = new URL(String(update.url || ''));
  } catch {
    throw new Error("Ollama's installer URL is not valid.");
  }
  if (!ollamaUpdateVersion(parsed.href)) throw new Error("Ollama's installer URL is not an official Ollama setup.");
  const base = parsed.pathname.split('/').pop() || OLLAMA_INSTALLER_NAME;
  const name = /^[a-zA-Z0-9._-]+\.exe$/i.test(base) ? base : OLLAMA_INSTALLER_NAME;
  let workDir = dir;
  let madeDir = false;
  if (!workDir) {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-ollama-'));
    madeDir = true;
  } else {
    fs.mkdirSync(workDir, { recursive: true });
  }
  const file = path.join(workDir, name);
  const report = (done, total) => {
    try {
      onProgress({ done, total });
    } catch {
      /* a progress callback must never break the download */
    }
  };
  let handle = null;
  let bytes = 0;
  let total = 0;
  let lastReport = 0;
  try {
    let res;
    try {
      res = await fetchImpl(parsed.href, {
        headers: { 'user-agent': 'AutoHydra' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(`Could not download the Ollama installer: ${error?.message || error}`);
    }
    if (!res?.ok) throw new Error(`The Ollama installer download answered HTTP ${res?.status || 'error'}.`);
    if (!res.body || typeof res.body[Symbol.asyncIterator] !== 'function') {
      throw new Error('The Ollama installer download returned no body.');
    }
    total = Number(res.headers?.get?.('content-length')) || 0;
    handle = await fs.promises.open(file, 'w');
    report(0, total);
    for await (const raw of res.body) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (!chunk.length) continue;
      await handle.write(chunk);
      bytes += chunk.length;
      const now = Date.now();
      if ((total > 0 && bytes >= total) || now - lastReport >= 200) {
        lastReport = now;
        report(bytes, total);
      }
    }
    await handle.close();
    handle = null;
    if (!bytes) throw new Error('The Ollama installer download was empty.');
    if (total > 0 && bytes !== total) {
      throw new Error(`The Ollama installer size did not match the download (${bytes} bytes, expected ${total}).`);
    }
    report(bytes, total);
    return { file, dir: workDir, size: bytes };
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* already closed */
      }
    }
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* nothing to remove */
    }
    if (madeDir) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* nothing to remove */
      }
    }
    throw error instanceof Error ? error : new Error(String(error));
  }
}

const DEFAULT_TIMEOUTS = { landed: 30000, elevatedLanded: 90000, api: 45000, apiAfterRestart: 30000 };
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Update an installed Ollama copy with Ollama's official silent installer.
 * The executable, verification and restart are injected so the flow can be
 * tested without a real 2 GB installer or running Ollama.
 */
export async function runOllamaOfficialUpdate({
  previousVersion = '',
  feed = {},
  tracker = null,
  wasRunning = false,
  exePath = '',
  log = () => {},
  setStage = () => {},
  verifyInstaller,
  installDirect,
  installElevated,
  readExeVersion = async () => '',
  apiVersion = async () => '',
  restartOllama = null,
  checkBusy = null,
  staged = stagedOllamaInstallers,
  download = downloadOllamaInstaller,
  sleep = defaultSleep,
  timeouts = {},
  tempRoot = os.tmpdir(),
} = {}) {
  const targetVersion = String(feed?.version || '').trim().replace(/^v/i, '');
  if (!targetVersion || feed?.current) throw new Error('Ollama has no official update to install.');
  if (typeof verifyInstaller !== 'function' || typeof installDirect !== 'function' || typeof installElevated !== 'function') {
    throw new Error('The Ollama installer tools are missing.');
  }
  const wait = { ...DEFAULT_TIMEOUTS, ...(timeouts || {}) };
  const fail = (message, status = 502) => Object.assign(new Error(message), { status });
  const landed = (found) => Boolean(found) && found !== previousVersion
    && (found === targetVersion || versionNewer(found, targetVersion));
  const resetProgress = (percent = null) => {
    if (!tracker?.job) return;
    tracker.job.percent = percent;
    tracker.job.done = 0;
    tracker.job.total = 0;
    tracker.touch?.();
  };

  let tempDir = '';
  let installerFile = '';
  let movedFrom = '';
  let installed = false;
  const warnings = [];
  try {
    tempDir = fs.mkdtempSync(path.join(tempRoot, 'autohydra-ollama-'));
    let verified = false;
    // Ollama's tray app may already have downloaded this build and be asking
    // for a restart. Take it out of Ollama's staging folder first: Ollama
    // treats any staged exe as pending, even right after an install, and
    // would try to apply it again on the next start.
    for (const candidate of staged() || []) {
      const check = await verifyInstaller(candidate, targetVersion);
      if (!check || check.code !== 0) continue;
      const dest = path.join(tempDir, path.basename(candidate) || OLLAMA_INSTALLER_NAME);
      try {
        fs.renameSync(candidate, dest);
      } catch {
        continue;
      }
      installerFile = dest;
      movedFrom = candidate;
      verified = true;
      log(`using Ollama's downloaded ${targetVersion} installer`);
      break;
    }

    if (!installerFile) {
      setStage('downloading');
      resetProgress(null);
      log(`downloading Ollama ${targetVersion} installer`);
      const got = await download(feed, {
        dir: tempDir,
        onProgress: ({ done = 0, total = 0 } = {}) => {
          if (!tracker?.job) return;
          tracker.job.done = done;
          tracker.job.total = total;
          tracker.job.percent = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : null;
          tracker.touch?.();
        },
      });
      installerFile = got.file;
    }

    if (!verified) {
      setStage('verifying');
      resetProgress(null);
      const check = await verifyInstaller(installerFile, targetVersion);
      if (!check || check.code !== 0) {
        const why = lastLine(check?.stdout || check?.stderr) || 'its signature or version did not match';
        throw fail(`Ollama did not update: the installer failed verification (${why}).`);
      }
    }

    const busy = checkBusy ? await checkBusy() : '';
    if (busy) throw fail(String(busy), 409);
    setStage('installing');
    resetProgress(null);
    log(`installing Ollama ${targetVersion} (${installerFile})`);

    const readVersion = async () => readExeVersion(exePath);
    const waitLanded = async (ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        const found = await readVersion();
        if (landed(found)) return found;
        await sleep(1500);
      }
      return '';
    };

    let newVersion = '';
    let attempt = await installDirect(installerFile, OLLAMA_SILENT_ARGS);
    if (attempt?.code === 0) newVersion = await waitLanded(wait.landed);
    if (!newVersion) {
      // This is normally a per-user install, which needs no elevation; if it
      // did not land, retry once behind Windows' permission prompt.
      const firstDetail = lastLine(attempt?.stderr || attempt?.stdout) || `the installer exited with ${attempt?.code}`;
      log(`Ollama installer did not land (${firstDetail}); retrying elevated`);
      setStage('elevated');
      attempt = await installElevated(installerFile);
      if (!attempt || attempt.code !== 0) {
        const detail = lastLine(attempt?.stderr || attempt?.stdout) || firstDetail || `the installer exited with ${attempt?.code}`;
        const dismissed = /cancel(?:l)?ed by the user/i.test(detail);
        const reason = dismissed ? 'You dismissed the Windows permission prompt.' : (/[.!?]$/.test(detail) ? detail : `${detail}.`);
        throw fail(`Ollama did not update: ${reason}`);
      }
      setStage('verifying');
      newVersion = await waitLanded(wait.elevatedLanded);
    }
    if (!newVersion) {
      const now = await readVersion();
      throw fail(`Ollama is still on ${now || previousVersion || 'its old version'} (the update did not reach ${targetVersion}).`);
    }
    installed = true;

    // Ollama's own upgrade cleans its staging folder. Remove any leftover
    // downloaded copy so the app cannot replay an old installer on next start.
    for (const stale of staged() || []) {
      try {
        fs.rmSync(path.dirname(stale), { recursive: true, force: true });
      } catch {
        /* best-effort cleanup of Ollama's update cache */
      }
    }
    if (movedFrom) {
      try {
        const parent = path.dirname(movedFrom);
        if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
      } catch {
        /* best-effort cleanup of the moved staging folder */
      }
    }
    if ((staged() || []).some((file) => fs.existsSync(file))) {
      warnings.push("Ollama's downloaded update is still staged; quit Ollama and remove it.");
    }

    // Wait for the restarted Ollama server to answer with the new build; if
    // the installer only replaced files, restart Ollama through its manager.
    const waitApi = async (ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        const found = await apiVersion();
        if (landed(found)) return found;
        await sleep(1500);
      }
      return '';
    };
    // Only wait for the API when Ollama was running before the update; a
    // stopped copy is not expected to answer or to be restarted.
    if (wasRunning) {
      let api = await waitApi(wait.api);
      if (!api) {
        if (restartOllama) {
          log('Ollama did not restart after the update; restarting it');
          try {
            await restartOllama();
            api = await waitApi(wait.apiAfterRestart);
            if (!api) warnings.push('Ollama did not answer on the new build after restarting.');
          } catch (error) {
            warnings.push(`Ollama did not restart automatically: ${error.message}`);
          }
        } else {
          warnings.push('Ollama did not restart automatically. Launch it from the Runtime card.');
        }
        if (warnings.length) log(warnings[warnings.length - 1]);
      }
    }

    return { newVersion, warning: warnings.join(' ') };
  } finally {
    if (movedFrom && !installed) {
      // Put Ollama's pending update back if our install did not finish.
      try {
        if (installerFile && fs.existsSync(installerFile) && !fs.existsSync(movedFrom)) {
          fs.mkdirSync(path.dirname(movedFrom), { recursive: true });
          fs.renameSync(installerFile, movedFrom);
        }
      } catch {
        /* best-effort restore */
      }
    }
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup of the temp installer */
      }
    }
  }
}
