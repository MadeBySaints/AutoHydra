/**
 * Authentication for the loopback APIs (platform and VM control).
 *
 * Every request needs a random token. There are no users and nothing to type:
 *
 * - The desktop app creates `ui` and `vm` tokens at each launch and hands them
 *   to its two services over stdin. They are never put in argv or in the
 *   environment (agent CLIs inherit both) and never written to disk.
 * - A service started by hand (from source) reads them from
 *   `<data>/local-auth.json` instead, owner-readable only.
 * - Narrower tokens exist for callers that need less: the `hydra` CLI, external
 *   MCP clients, and one short-lived grant per delegated agent run.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

export const TOKEN_HEADER = 'x-autohydra-token';
export const COOKIE_NAME = 'autohydra_ui';

export const newToken = () => crypto.randomBytes(32).toString('base64url');

const digest = (value) => crypto.createHash('sha256').update(value).digest();

/** Constant-time comparison. An empty value on either side never matches. */
export function sameToken(presented, expected) {
  if (typeof presented !== 'string' || typeof expected !== 'string' || !presented || !expected) return false;
  return crypto.timingSafeEqual(digest(presented), digest(expected));
}

export const headerToken = (req) => String(req.headers[TOKEN_HEADER] || '');

export function cookieToken(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === COOKIE_NAME) return part.slice(at + 1).trim();
  }
  return '';
}

/** Write a secret so that a reader sees the old file or the new one, never half. */
export function writeSecretFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { mode: 0o600 });
  fs.renameSync(temp, file);
}

function readLineFromStdin(lines) {
  return new Promise((resolve, reject) => {
    lines.once('line', resolve);
    lines.once('close', () => reject(new Error('stdin closed before the launch secrets arrived')));
  });
}

/**
 * The `ui` and `vm` tokens for this process. `managed` means the desktop app
 * launched us; only an unmanaged service accepts the browser cookie. `rotate`
 * makes an unmanaged service replace the file (the platform does, per launch).
 */
export async function loadLaunchSecrets(dataDir, { rotate = false } = {}) {
  if (process.env.AUTOHYDRA_SECRETS_STDIN === '1') {
    delete process.env.AUTOHYDRA_SECRETS_STDIN;
    let given;
    const lines = readline.createInterface({ input: process.stdin });
    try {
      given = JSON.parse(await readLineFromStdin(lines));
    } catch {
      // Never let a parse error carry the line itself into a log.
      throw new Error('the launch secrets could not be read');
    }
    if (!given.ui || !given.vm) throw new Error('the launch secrets are incomplete');
    // The pipe stays open for as long as the app lives. Do not outlive it: when the
    // pipe closes the service exits, after any cleanup it registered with onClose.
    const closing = [];
    let ending = false;
    const finish = () => {
      if (ending) return;
      ending = true;
      if (!closing.length) {
        process.exit(0);
        return;
      }
      // Cleanup (stopping the VM) may be async, but a stuck call must not keep us alive.
      const timer = setTimeout(() => process.exit(0), 20000);
      Promise.allSettled(closing.map((handler) => Promise.resolve().then(handler)))
        .finally(() => {
          clearTimeout(timer);
          process.exit(0);
        });
    };
    process.stdin.on('end', finish);
    process.stdin.on('close', finish);
    process.stdin.resume();
    // Later lines on the same private pipe are messages from the app.
    const onMessage = (handler) => lines.on('line', (line) => {
      let message = null;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message && typeof message === 'object') handler(message);
    });
    /** Run cleanup before exiting when the app's pipe closes (the app quit or was killed). */
    const onClose = (handler) => {
      if (typeof handler === 'function') closing.push(handler);
    };
    return { managed: true, vaultKey: String(given.vaultKey || ''), get: () => given, onMessage, onClose };
  }

  const pinned = process.env.AUTOHYDRA_AUTH_FILE;
  const file = pinned || path.join(dataDir, 'local-auth.json');
  const fresh = () => JSON.stringify({ ui: newToken(), vm: newToken() });
  if (rotate && !pinned) writeSecretFile(file, fresh());
  else if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      fs.writeFileSync(file, fresh(), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  let last = { ui: '', vm: '' };
  return {
    managed: false,
    vaultKey: '',
    onClose() {},
    // Read per request: the platform may have rotated the file since we started.
    get() {
      try {
        last = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        /* mid-write or gone: keep the last good value */
      }
      return last;
    },
  };
}

export function refuse(res, status, error) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ ok: false, error }));
}
