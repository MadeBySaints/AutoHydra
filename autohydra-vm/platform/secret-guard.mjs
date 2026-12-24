/**
 * Secret-path guard for the platform executor.
 *
 * A path is blocked when its real location is inside AutoHydra's private data
 * folder, or when its file name is one of the credential files the app and
 * common tools write. Symlinks, junctions and ".." segments are resolved; a
 * path that does not exist yet resolves through its nearest existing parent so
 * a new file cannot be written into a blocked folder through a link.
 */
import fs from 'node:fs';
import path from 'node:path';

const SECRET_NAME = [
  /^\.env/i,
  /^vault\.key/i,
  /^connections\.enc$/i,
  /^local-auth\.json$/i,
  /^service-ports\.json$/i,
  /\.token$/i,
];

const norm = (value) => (process.platform === 'win32' ? String(value).toLowerCase() : String(value));

/** Resolve a path through its longest existing prefix, following links. */
export function realPathFor(value) {
  const original = path.resolve(String(value || ''));
  let current = original;
  const tail = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return original;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/** True when target is root or inside root, after real-path resolution. */
export function isInsideReal(root, target) {
  const rel = path.relative(norm(realPathFor(root)), norm(realPathFor(target)));
  if (!rel) return true;
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

/** True when hostPath must not be read, listed, written, edited or delivered. */
export function isSecretPath(hostPath, { dataDir = '', extraFiles = [] } = {}) {
  const raw = String(hostPath || '').trim();
  if (!raw) return false;
  const resolved = realPathFor(raw);
  if (SECRET_NAME.some((re) => re.test(path.basename(resolved)))) return true;
  if (dataDir && isInsideReal(dataDir, resolved)) return true;
  for (const file of extraFiles) {
    if (file && norm(realPathFor(file)) === norm(resolved)) return true;
  }
  return false;
}
