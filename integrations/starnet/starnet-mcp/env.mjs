import { readFileSync } from 'node:fs';

/**
 * Minimal .env loader: KEY=VALUE, # comments, optional matching quotes.
 * Existing environment variables always win, so a key exported by the caller or
 * injected by the MCP client is never overwritten by the file.
 *
 * This matters here because Freebuff restricts which variables a spawned MCP
 * server inherits — the file is the reliable place for STARNET_API_KEY.
 */
export function loadDotEnv(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!key || key in process.env) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
