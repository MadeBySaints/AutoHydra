/**
 * Encrypted credential vault for connector secrets.
 *
 * Secrets live in `connections.enc` as AES-256-GCM ciphertext. The key comes
 * from PLATFORM_VAULT_KEY (the desktop shell wraps a random key with Electron
 * safeStorage / the OS keychain and passes it to this process) or, when the
 * platform is started directly, from `vault.key` next to the data store with
 * owner-only permissions.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const AAD = Buffer.from('autohydra-connections-v1');
const KEY_BYTES = 32;

function readKey(file, provided) {
  const fromEnv = Buffer.from(String(provided || '').trim(), 'base64');
  if (fromEnv.length === KEY_BYTES) return fromEnv;

  try {
    const raw = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    if (raw.length === KEY_BYTES) return raw;
  } catch {
    /* no key file yet */
  }

  const fresh = crypto.randomBytes(KEY_BYTES);
  fs.writeFileSync(file, fresh.toString('base64'), { mode: 0o600 });
  return fresh;
}

export function createVault(dir, providedKey = '') {
  fs.mkdirSync(dir, { recursive: true });
  const keyFile = path.join(dir, 'vault.key');
  const dataFile = path.join(dir, 'connections.enc');
  const key = readKey(keyFile, providedKey);

  let entries = {};

  const load = () => {
    if (!fs.existsSync(dataFile)) return {};
    try {
      const wrapper = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      if (!wrapper || wrapper.v !== 1) return {};
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(wrapper.iv, 'base64'));
      decipher.setAAD(AAD);
      decipher.setAuthTag(Buffer.from(wrapper.tag, 'base64'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(wrapper.data, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      const parsed = JSON.parse(plain);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      // A different key (or damaged file) must not take the platform down.
      // Keep the old ciphertext for inspection and start with an empty vault.
      try {
        fs.copyFileSync(dataFile, `${dataFile}.unreadable`);
      } catch {
        /* ignore */
      }
      return {};
    }
  };

  const save = () => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(AAD);
    const data = Buffer.concat([cipher.update(JSON.stringify(entries), 'utf8'), cipher.final()]);
    const wrapper = {
      v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    };
    const tmp = `${dataFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(wrapper), { mode: 0o600 });
    fs.renameSync(tmp, dataFile);
  };

  entries = load();

  return {
    dir,
    keyFile,
    dataFile,
    get(id) {
      const value = entries[String(id)];
      return value && typeof value === 'object' ? { ...value } : {};
    },
    set(id, value) {
      entries[String(id)] = value && typeof value === 'object' ? { ...value } : {};
      save();
    },
    remove(id) {
      delete entries[String(id)];
      save();
    },
    ids() {
      return Object.keys(entries);
    },
    all() {
      const out = {};
      for (const [id, value] of Object.entries(entries)) out[id] = { ...value };
      return out;
    },
    /** Every non-trivial string, for log redaction. */
    secretValues() {
      const found = new Set();
      const walk = (value, depth) => {
        if (depth > 4 || value == null) return;
        if (typeof value === 'string') {
          if (value.length >= 6) found.add(value);
          return;
        }
        if (Array.isArray(value)) {
          for (const item of value) walk(item, depth + 1);
          return;
        }
        if (typeof value === 'object') {
          for (const item of Object.values(value)) walk(item, depth + 1);
        }
      };
      walk(entries, 0);
      return [...found];
    },
  };
}
