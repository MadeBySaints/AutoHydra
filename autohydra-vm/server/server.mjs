#!/usr/bin/env node
/**
 * Control API for the AutoHydra desktop container.
 *
 * The desktop itself runs in Docker (Xvfb + XFCE + x11vnc + noVNC). This server
 * is the only host-side process: it exposes a small HTTP surface that maps to
 * `docker exec` calls (xdotool, ImageMagick) and serves a viewer page. The MCP
 * server talks to it, and so can any script.
 *
 * Binds 127.0.0.1 only: no authentication, so do not publish it.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { refuseForeign } from '../platform/request-guard.mjs';

const NAME = process.env.VM_CONTAINER || 'autohydra-vm';
const PORT = Number(process.env.VM_API_PORT || 8790);
const DISPLAY = ':1';
const NOVNC = process.env.VM_NOVNC_URL || 'http://127.0.0.1:6080';
const MAX_BODY = 2 * 1024 * 1024;

function log(line) {
  try {
    process.stderr.write(`[autohydra-vm] ${line}\n`);
  } catch {
    /* stderr closed */
  }
}

function docker(args, { input = null, timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('docker', args, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: Buffer.from(String(e)) });
      return;
    }
    const out = [];
    const err = [];
    let settled = false;
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      done(124);
    }, timeout);

    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      err.push(Buffer.from(String(e && e.message ? e.message : e)));
      done(-1);
    });
    child.on('close', (code) => done(code == null ? -1 : code));
    if (input != null) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}

async function running() {
  const got = await docker(['inspect', '-f', '{{.State.Running}}', NAME], { timeout: 10000 });
  if (got.code !== 0) return false;
  return got.stdout.toString().trim() === 'true';
}

async function requireRunning() {
  if (await running()) return null;
  return {
    ok: false,
    error: `Container "${NAME}" is not running.`,
    hint: 'Start it with `bash autohydra-vm/start.sh` (Docker Desktop must be running).',
  };
}

async function viewerUp() {
  try {
    const r = await fetch(`${NOVNC}/vnc.html`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

let viewerPromise = null;

async function ensureViewer() {
  if (await viewerUp()) return { ok: true };
  if (!viewerPromise) {
    viewerPromise = (async () => {
      const started = await docker(['exec', '-d', NAME, '/usr/local/bin/start-viewer.sh'], { timeout: 20000 });
      if (started.code !== 0) {
        const detail = started.stderr.toString().trim() || `exit ${started.code}`;
        return { ok: false, error: `Could not start the live viewer: ${detail}` };
      }
      for (let i = 0; i < 40; i += 1) {
        if (await viewerUp()) return { ok: true };
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return { ok: false, error: 'The live viewer did not become ready.' };
    })().finally(() => {
      viewerPromise = null;
    });
  }
  return viewerPromise;
}

async function execOk(args, opts) {
  const got = await docker(['exec', NAME, ...args], opts);
  if (got.code === 124) return { ok: false, error: 'Timed out inside the container.' };
  if (got.code !== 0) {
    const message = got.stderr.toString().trim() || `exit ${got.code}`;
    return { ok: false, error: message };
  }
  return { ok: true, stdout: got.stdout, stderr: got.stderr };
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

async function screenshot(width) {
  const w = Math.max(320, Math.min(1920, Number(width) || 1024));
  const got = await docker(
    ['exec', NAME, 'import', '-display', DISPLAY, '-window', 'root', '-resize', `${w}x`, 'png:-'],
    { timeout: 20000 },
  );
  if (got.code !== 0) {
    return {
      ok: false,
      error: got.stderr.toString().trim() || 'Screenshot failed (is the desktop running?).',
    };
  }
  return { ok: true, buffer: got.stdout, mimeType: 'image/png', width: w };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function page(viewer) {
  const src = `${NOVNC}/vnc.html?autoconnect=1&resize=scale&reconnect=1&bell=off`;
  const viewerBody = viewer.ok
    ? `<iframe src="${escapeHtml(src)}" title="AutoHydra VM desktop" allow="clipboard-read; clipboard-write"></iframe>`
    : `<div class="viewer-error">The live viewer could not start: ${escapeHtml(viewer.error || 'unknown error')}. <a href="/">Retry</a></div>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>AutoHydra VM</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; height: 100vh; display: flex; flex-direction: column; background: #0b0d12; color: #e7e9ee;
         font: 13px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  header { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid #1e222c; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #f2b23e; }
  .dot.on { background: #3ddc84; }
  h1 { font-size: 13px; font-weight: 600; margin: 0; letter-spacing: .2px; }
  .meta { color: #8b93a5; font-size: 12px; }
  .spacer { flex: 1; }
  a { color: #8ab4ff; text-decoration: none; }
  iframe, .viewer-error { flex: 1; width: 100%; border: 0; background: #000; }
  .viewer-error { display: flex; align-items: center; justify-content: center; padding: 24px; color: #f0b4b4; text-align: center; }
</style>
</head>
<body>
  <header>
    <span class="dot" id="dot"></span>
    <h1>AutoHydra VM</h1>
    <span class="meta" id="meta">checking…</span>
    <span class="spacer"></span>
    ${viewer.ok ? `<a href="${escapeHtml(src)}" target="_blank" rel="noreferrer">open full screen</a>` : ''}
  </header>
  ${viewerBody}
<script>
  async function poll() {
    try {
      const r = await fetch('/health');
      const j = await r.json();
      document.getElementById('dot').className = 'dot' + (j.container_running ? ' on' : '');
      document.getElementById('meta').textContent = j.container_running
        ? 'running · 1440×900 · API :${PORT}'
        : 'container stopped — run autohydra-vm/start.sh';
    } catch {
      document.getElementById('meta').textContent = 'API unreachable';
    }
  }
  poll();
  setInterval(poll, 5000);
</script>
</body>
</html>`;
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value, null, 2);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Body must be JSON.'));
      }
    });
    req.on('error', reject);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname;

  if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
    const up = await running();
    const viewer = up ? await ensureViewer() : { ok: false, error: `Container "${NAME}" is not running.` };
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page(viewer));
    return;
  }

  if (req.method === 'GET' && path === '/health') {
    const up = await running();
    let novnc = false;
    if (up) {
      try {
        const r = await fetch(`${NOVNC}/vnc.html`, { signal: AbortSignal.timeout(2500) });
        novnc = r.ok;
      } catch {
        novnc = false;
      }
    }
    sendJson(res, 200, {
      ok: up,
      container: NAME,
      container_running: up,
      novnc,
      view_url: `${NOVNC}/vnc.html?autoconnect=1&resize=scale&bell=off`,
      api: `http://127.0.0.1:${PORT}`,
      hint: up ? undefined : 'Run `bash autohydra-vm/start.sh`.',
    });
    return;
  }

  if (req.method === 'GET' && path === '/screenshot.png') {
    const shot = await screenshot(url.searchParams.get('width'));
    if (!shot.ok) return sendJson(res, 503, shot);
    res.writeHead(200, {
      'content-type': 'image/png',
      'content-length': shot.buffer.length,
      'cache-control': 'no-store',
    });
    res.end(shot.buffer);
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 404, { ok: false, error: `No route for ${req.method} ${path}` });
    return;
  }

  let body;
  try {
    body = await readJson(req);
  } catch (e) {
    return sendJson(res, 400, { ok: false, error: e.message });
  }

  const notRunning = await requireRunning();
  if (notRunning) return sendJson(res, 503, notRunning);

  try {
    if (path === '/click') {
      const x = Math.round(Number(body.x));
      const y = Math.round(Number(body.y));
      const button = [1, 2, 3].includes(Number(body.button)) ? Number(body.button) : 1;
      const count = Math.max(1, Math.min(3, Number(body.click_count) || 1));
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return sendJson(res, 400, { ok: false, error: '`x` and `y` are required numbers.' });
      }
      const got = await execOk([
        'xdotool', 'mousemove', '--sync', String(x), String(y), 'click', '--repeat', String(count), String(button),
      ]);
      return sendJson(res, got.ok ? 200 : 500, got.ok ? { ok: true, x, y, button, click_count: count } : got);
    }

    if (path === '/type') {
      const text = String(body.text ?? '');
      if (!text) return sendJson(res, 400, { ok: false, error: '`text` is required.' });
      if (text.length > 20000) return sendJson(res, 400, { ok: false, error: '`text` is limited to 20000 characters.' });
      // -i matters: xdotool reads the text from stdin, which docker closes otherwise.
      const got = await docker(
        ['exec', '-i', NAME, 'xdotool', 'type', '--clearmodifiers', '--delay', '15', '--file', '-'],
        { input: text, timeout: 60000 },
      );
      if (got.code !== 0) {
        return sendJson(res, 500, { ok: false, error: got.stderr.toString().trim() || `exit ${got.code}` });
      }
      if (body.press_enter) {
        const keyed = await execOk(['xdotool', 'key', '--clearmodifiers', 'Return']);
        if (!keyed.ok) return sendJson(res, 500, keyed);
      }
      return sendJson(res, 200, { ok: true, characters: text.length, press_enter: !!body.press_enter });
    }

    if (path === '/key') {
      const keys = String(body.keys ?? '').trim();
      if (!/^[A-Za-z0-9+_\- ]{1,80}$/.test(keys)) {
        return sendJson(res, 400, { ok: false, error: '`keys` must be an xdotool combo like "ctrl+l" or "Return".' });
      }
      const got = await execOk(['xdotool', 'key', '--clearmodifiers', '--', keys]);
      return sendJson(res, got.ok ? 200 : 500, got.ok ? { ok: true, keys } : got);
    }

    if (path === '/scroll') {
      const amount = Math.max(1, Math.min(30, Math.abs(Number(body.amount) || 3)));
      const up = Number(body.amount) < 0;
      const x = Number(body.x);
      const y = Number(body.y);
      const args = ['xdotool'];
      if (Number.isFinite(x) && Number.isFinite(y)) {
        args.push('mousemove', '--sync', String(Math.round(x)), String(Math.round(y)));
      }
      args.push('click', '--repeat', String(amount), up ? '4' : '5');
      const got = await execOk(args);
      return sendJson(res, got.ok ? 200 : 500, got.ok ? { ok: true, amount, direction: up ? 'up' : 'down' } : got);
    }

    if (path === '/open') {
      const target = String(body.url ?? '').trim();
      if (!/^(https?:|file:)\/\//i.test(target)) {
        return sendJson(res, 400, { ok: false, error: '`url` must start with http://, https:// or file://.' });
      }
      const got = await execOk(
        ['bash', '-lc', `nohup chromium --no-sandbox ${q(target)} >/dev/null 2>&1 & disown || true`],
        { timeout: 15000 },
      );
      return sendJson(res, got.ok ? 200 : 500, got.ok ? { ok: true, url: target } : got);
    }

    if (path === '/shell') {
      const command = String(body.command ?? '').trim();
      if (!command) return sendJson(res, 400, { ok: false, error: '`command` is required.' });
      const timeout = Math.max(1000, Math.min(120000, Number(body.timeout_seconds) * 1000 || 30000));
      const got = await docker(
        ['exec', '-w', '/home/autohydra', '-e', `DISPLAY=${DISPLAY}`, NAME, 'bash', '-lc', command],
        { timeout },
      );
      const stdout = got.stdout.toString();
      const stderr = got.stderr.toString();
      const trim = (s) => (s.length > 100000 ? s.slice(0, 100000) + '\n… [truncated]' : s);
      return sendJson(res, 200, {
        ok: got.code === 0,
        exit_code: got.code === 124 ? null : got.code,
        timed_out: got.code === 124,
        stdout: trim(stdout),
        stderr: trim(stderr),
      });
    }

    sendJson(res, 404, { ok: false, error: `No route for POST ${path}` });
  } catch (e) {
    sendJson(res, 500, { ok: false, error: (e && e.message) || String(e) });
  }
}

http
  .createServer((req, res) => {
    if (refuseForeign(req, res)) return;
    handle(req, res).catch((e) => {
      log(`request failed: ${(e && e.stack) || e}`);
      try {
        sendJson(res, 500, { ok: false, error: 'Internal error.' });
      } catch {
        /* response already sent */
      }
    });
  })
  .listen(PORT, '127.0.0.1', () => {
    log(`control API on http://127.0.0.1:${PORT} (container ${NAME})`);
  });
