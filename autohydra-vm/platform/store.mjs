/**
 * Tiny JSON store. Tasks and runs live in platform.json; provider keys live in
 * a separate secrets.json that is never served by the API.
 */
import fs from 'node:fs';
import path from 'node:path';

export function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'platform.json');
  const secretsFile = path.join(dir, 'secrets.json');

  let data = { version: 1, tasks: [], runs: [] };
  if (fs.existsSync(file)) {
    try {
      data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
      /* corrupted store: start clean rather than refusing to boot */
    }
  }

  let secrets = {};
  if (fs.existsSync(secretsFile)) {
    try {
      secrets = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
    } catch {
      secrets = {};
    }
  }

  const save = () => {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  };

  const saveSecrets = () => {
    const tmp = `${secretsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(secrets, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, secretsFile);
  };

  return { dir, file, secretsFile, data, secrets, save, saveSecrets };
}
