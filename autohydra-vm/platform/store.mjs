/**
 * Tiny JSON store. Tasks and runs live in platform.json; provider keys live in
 * a separate secrets.json that is never served by the API.
 *
 * A store file that cannot be read is never lost a second time: its bytes are kept
 * as <name>.corrupt-<stamp>, the previous save (platform.json.prev) is loaded when it
 * still parses, and `recovered` tells the server the state is degraded.
 */
import fs from 'node:fs';
import path from 'node:path';

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

export function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'platform.json');
  const prevFile = `${file}.prev`;
  const secretsFile = path.join(dir, 'secrets.json');

  /** A parsed object, or null when the file is missing, not JSON, or not an object. */
  const readObject = (full) => {
    if (!fs.existsSync(full)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  /** Copy an unreadable file aside, so boot's save cannot be the end of it. */
  const keep = (full) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const kept = `${path.basename(full)}.corrupt-${stamp}`;
    try {
      fs.copyFileSync(full, path.join(dir, kept));
      return kept;
    } catch {
      return null;
    }
  };

  let data = { version: 1, tasks: [], runs: [] };
  const recovered = [];
  const stored = readObject(file);
  // Only a file that just parsed is safe to copy over the last good save.
  let diskGood = Boolean(stored);
  if (stored) {
    data = { ...data, ...stored };
  } else if (fs.existsSync(file)) {
    const previous = readObject(prevFile);
    recovered.push({ file: 'platform.json', kept: keep(file), restoredFrom: previous ? 'platform.json.prev' : '' });
    if (previous) data = { ...data, ...previous };
  }

  let secrets = {};
  const storedSecrets = readObject(secretsFile);
  if (storedSecrets) {
    secrets = storedSecrets;
  } else if (fs.existsSync(secretsFile)) {
    recovered.push({ file: 'secrets.json', kept: keep(secretsFile), restoredFrom: '' });
  }

  const save = () => {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    if (diskGood) {
      try {
        fs.copyFileSync(file, prevFile);
      } catch {
        /* the save still has to go through */
      }
    }
    fs.renameSync(tmp, file);
    diskGood = true;
  };

  const saveSecrets = () => {
    const tmp = `${secretsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(secrets, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, secretsFile);
  };

  return { dir, file, secretsFile, data, secrets, recovered, save, saveSecrets };
}
