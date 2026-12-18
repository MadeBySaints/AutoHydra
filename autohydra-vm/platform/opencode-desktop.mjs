/**
 * OpenCode desktop update feed helpers.
 *
 * The desktop app is an Electron (NSIS) install whose `resources/app-update.yml`
 * points at a generic update feed. These functions read that feed, pick the
 * Windows installer for this machine, download it while verifying its SHA-512,
 * and report the standalone CLI's latest npm version.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const OPENCODE_DESKTOP_FEED_URL = 'https://opencode.ai/update/api/latest/desktop/opencode/';
const OPENCODE_CLI_LATEST_URL = 'https://registry.npmjs.org/@opencode/cli/latest';

function unquote(value) {
  let text = String(value || '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1);
  }
  return text.trim();
}

/** Read the fields we need from an installed app's `app-update.yml`. */
export function parseOpencodeAppUpdate(text) {
  const source = String(text || '');
  const field = (name) => {
    const match = source.match(new RegExp(`^\\s*${name}:\\s*(.*?)\\s*$`, 'm'));
    if (!match) return '';
    return unquote(match[1].replace(/\s+#.*$/, ''));
  };
  return { provider: field('provider'), url: field('url'), channel: field('channel') };
}

/** The feed URL for an installed desktop app, with the official feed as fallback. */
export function opencodeDesktopFeedUrl(appPath = '') {
  let base = OPENCODE_DESKTOP_FEED_URL;
  let channel = 'latest';
  try {
    if (appPath) {
      const dir = path.dirname(appPath);
      const file = [path.join(dir, 'resources', 'app-update.yml'), path.join(dir, 'app-update.yml')].find((candidate) => fs.existsSync(candidate));
      if (file) {
        const config = parseOpencodeAppUpdate(fs.readFileSync(file, 'utf8'));
        if (config.provider.toLowerCase() === 'generic' && /^https:\/\//i.test(config.url)) {
          base = config.url.endsWith('/') ? config.url : `${config.url}/`;
          if (/^[a-z0-9-]+$/i.test(config.channel)) channel = config.channel;
        }
      }
    }
  } catch {
    /* fall back to the official feed */
  }
  return `${base}${channel}.yml`;
}

/** Parse the simple electron-builder latest.yml feed the desktop app uses. */
export function parseOpencodeDesktopFeed(text) {
  const files = [];
  let version = '';
  let current = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/^\s*#.*$/, '').replace(/\s+#.*$/, '');
    const ver = line.match(/^version:\s*(.+)$/);
    if (ver) {
      version = unquote(ver[1]);
      continue;
    }
    const start = line.match(/^\s*-\s*url:\s*(.+)$/);
    if (start) {
      if (current) files.push(current);
      current = { url: unquote(start[1]), sha512: '', size: 0 };
      continue;
    }
    if (!current) continue;
    const field = line.match(/^\s+(sha512|size):\s*(.+)$/);
    if (!field) continue;
    if (field[1] === 'sha512') current.sha512 = unquote(field[2]);
    else current.size = Number(unquote(field[2])) || 0;
  }
  if (current) files.push(current);
  const listed = files.filter((file) => file.url);
  if (!version || !listed.length) {
    throw new Error('The OpenCode desktop update feed did not list a version and installer files.');
  }
  return { version, files: listed };
}

/** Pick and validate the installer for this Windows architecture. */
export function pickOpencodeInstaller(feed, { platform = process.platform, arch = process.arch, feedUrl = '' } = {}) {
  if (platform !== 'win32') {
    throw new Error('OpenCode desktop updates are supported on Windows only.');
  }
  const files = Array.isArray(feed?.files) ? feed.files : [];
  const suffix = arch === 'arm64' ? 'win-arm64.exe' : 'win-x64.exe';
  const asset = files.find((file) => typeof file?.url === 'string' && file.url.toLowerCase().includes(suffix));
  if (!asset) {
    throw new Error(`The OpenCode desktop update feed has no Windows ${arch === 'arm64' ? 'ARM64' : 'x64'} installer.`);
  }
  let parsed;
  try {
    parsed = new URL(asset.url);
  } catch {
    throw new Error('The OpenCode desktop installer URL is not valid.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('The OpenCode desktop installer URL must use HTTPS.');
  }
  if (feedUrl) {
    let feedParsed;
    try {
      feedParsed = new URL(feedUrl);
    } catch {
      throw new Error('The OpenCode desktop feed URL is not valid.');
    }
    if (parsed.hostname.toLowerCase() !== feedParsed.hostname.toLowerCase()) {
      throw new Error('The OpenCode desktop installer must come from the same host as the update feed.');
    }
  }
  const sha512 = typeof asset.sha512 === 'string' ? asset.sha512.trim() : '';
  const size = Number(asset.size);
  if (!sha512) throw new Error('The OpenCode desktop installer has no SHA-512 checksum.');
  if (!Number.isFinite(size) || size <= 0) throw new Error('The OpenCode desktop installer has no size.');
  return { url: asset.url, sha512, size };
}

/** Fetch and parse the desktop update feed. */
export async function fetchOpencodeDesktopFeed({ appPath = '', fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const url = opencodeDesktopFeedUrl(appPath);
  let res;
  try {
    res = await fetchImpl(url, {
      headers: { 'user-agent': 'AutoHydra' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`Could not reach the OpenCode desktop update feed: ${error?.message || error}`);
  }
  if (!res?.ok) throw new Error(`The OpenCode desktop update feed answered HTTP ${res?.status || 'error'}.`);
  const parsed = parseOpencodeDesktopFeed(await res.text());
  return { ...parsed, url };
}

/** The latest standalone OpenCode CLI version published on npm. */
export async function opencodeCliLatest({ fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  let res;
  try {
    res = await fetchImpl(OPENCODE_CLI_LATEST_URL, {
      headers: { accept: 'application/json', 'user-agent': 'AutoHydra' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`Could not reach the OpenCode CLI registry: ${error?.message || error}`);
  }
  if (!res?.ok) throw new Error(`The OpenCode CLI registry answered HTTP ${res?.status || 'error'}.`);
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('The OpenCode CLI registry answered with invalid JSON.');
  }
  const version = String(data?.version || '').trim();
  if (!version) throw new Error('The OpenCode CLI registry did not list a version.');
  return version;
}

/**
 * Download an installer, hashing while it streams, then verify its size and
 * SHA-512. A failed download leaves no file behind (nor any temp dir it made).
 */
export async function downloadOpencodeInstaller(asset, {
  dir = '',
  onProgress = () => {},
  fetchImpl = fetch,
  timeoutMs = 20 * 60 * 1000,
} = {}) {
  let parsedUrl;
  try {
    parsedUrl = new URL(asset?.url || '');
  } catch {
    throw new Error('The OpenCode desktop installer URL is not valid.');
  }
  let base = path.basename(parsedUrl.pathname) || 'opencode-desktop-setup.exe';
  base = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!/\.exe$/i.test(base)) base += '.exe';

  let workDir = dir;
  let madeDir = false;
  if (!workDir) {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autohydra-opencode-'));
    madeDir = true;
  } else {
    fs.mkdirSync(workDir, { recursive: true });
  }
  const file = path.join(workDir, base);
  const report = (done, total) => {
    try {
      onProgress({ done, total });
    } catch {
      /* a progress callback must never break the download */
    }
  };
  let handle = null;
  let bytes = 0;
  const hash = createHash('sha512');
  let lastReport = 0;
  const total = Number(asset?.size) || 0;
  try {
    let res;
    try {
      res = await fetchImpl(asset.url, {
        headers: { 'user-agent': 'AutoHydra' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(`Could not download the OpenCode desktop installer: ${error?.message || error}`);
    }
    if (!res?.ok) throw new Error(`The OpenCode desktop installer download answered HTTP ${res?.status || 'error'}.`);
    if (!res.body || typeof res.body[Symbol.asyncIterator] !== 'function') {
      throw new Error('The OpenCode desktop installer download returned no body.');
    }
    handle = await fs.promises.open(file, 'w');
    report(0, total);
    for await (const raw of res.body) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (!chunk.length) continue;
      await handle.write(chunk);
      hash.update(chunk);
      bytes += chunk.length;
      const now = Date.now();
      if ((total > 0 && bytes >= total) || now - lastReport >= 200) {
        lastReport = now;
        report(bytes, total);
      }
    }
    await handle.close();
    handle = null;
    if (bytes !== Number(asset.size)) {
      throw new Error(`The OpenCode desktop installer size did not match the update feed (${bytes} bytes, expected ${asset.size}).`);
    }
    const sha512 = hash.digest('base64');
    if (sha512 !== asset.sha512) {
      throw new Error('The OpenCode desktop installer checksum did not match the update feed.');
    }
    report(bytes, total);
    return { file, dir: workDir, size: bytes, sha512 };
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
