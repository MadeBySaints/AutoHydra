/**
 * Minimal MCP (Model Context Protocol) client over stdio.
 *
 * Speaks newline-delimited JSON-RPC 2.0: initialize, notifications/initialized,
 * tools/list and tools/call. The user configures their own MCP server command
 * and environment; nothing here is specific to one vendor.
 */
import { spawn } from 'node:child_process';

const STDERR_CAP = 8192;
const MAX_LINE = 8 * 1024 * 1024;

// Only these OS variables go to a child MCP server. Everything else in this
// process (API keys, platform tokens, vault settings) stays home; a server
// that needs its own variable gets it from the connection's configured env.
const SAFE_ENV = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'HOME', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'TMPDIR', 'SHELL', 'TERM', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA',
  'NUMBER_OF_PROCESSORS', 'OS', 'USERNAME',
]);

/** The environment one MCP child gets: safe OS variables plus its own configured env. */
export function safeChildEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && SAFE_ENV.has(key.toUpperCase())) env[key] = value;
  }
  for (const [key, value] of Object.entries(extra || {})) {
    if (key && value !== undefined && value !== null) env[String(key)] = String(value);
  }
  return env;
}

export class McpClient {
  constructor({ command, args = [], env = {}, cwd, label = 'mcp' }) {
    this.command = String(command || '').trim();
    this.args = Array.isArray(args) ? args.map(String) : [];
    this.env = env && typeof env === 'object' ? env : {};
    this.cwd = cwd || undefined;
    this.label = label;
    this.child = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';
    this.closed = false;
    this.tools = null;
  }

  async connect() {
    if (this.child) return this;
    if (!this.command) throw new Error('MCP server command is empty.');
    this.closed = false;

    // On Windows an absolute .exe path must not go through cmd.exe (a path
    // like C:\Program Files\nodejs\node.exe would be split at the space), while
    // npx/npm and .cmd shims need a shell.
    let command = this.command;
    let args = this.args;
    let shell = false;
    if (process.platform === 'win32' && !/\.(exe|com)$/i.test(command)) {
      shell = true;
      if (/[\s/\\]/.test(command)) command = `"${command}"`;
      args = args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg));
    }

    const child = spawn(command, args, {
      cwd: this.cwd,
      env: safeChildEnv(this.env),
      windowsHide: true,
      shell,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;

    child.on('error', (error) => this._fail(new Error(`MCP server "${this.label}" could not start: ${error.message}`)));
    child.on('close', (code) => {
      if (!this.closed) this._fail(new Error(`MCP server "${this.label}" exited (${code}). ${this.stderr.slice(-600)}`.trim()));
    });
    child.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-STDERR_CAP);
    });
    child.stdout.on('data', (chunk) => this._onData(chunk));

    const init = await this.request(
      'initialize',
      {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'AutoHydra', version: '1.0.0' },
      },
      40000,
    );
    this.notify('notifications/initialized');
    this.serverInfo = init?.serverInfo || null;
    return this;
  }

  _onData(chunk) {
    this.buffer += chunk.toString('utf8');
    if (this.buffer.length > MAX_LINE) {
      this._fail(new Error(`MCP server "${this.label}" sent an oversized message.`));
      return;
    }
    for (;;) {
      const index = this.buffer.indexOf('\n');
      if (index === -1) return;
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        // Servers sometimes print banners on stdout; ignore non-JSON lines.
        continue;
      }
      this._handle(message);
    }
  }

  _handle(message) {
    if (message && message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) {
        const error = new Error(message.error.message || 'MCP request failed.');
        error.code = message.error.code;
        waiter.reject(error);
      } else {
        waiter.resolve(message.result);
      }
      return;
    }
    // Server-initiated requests (sampling, roots) are not supported; answer
    // method-not-found rather than leaving the server waiting forever.
    if (message && message.method && message.id !== undefined) {
      this._write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Not supported by AutoHydra.' } });
    }
  }

  _write(payload) {
    if (!this.child || this.closed || this.child.killed) throw new Error(`MCP server "${this.label}" is not running.`);
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  notify(method, params) {
    try {
      this._write({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    } catch {
      /* notifications are best-effort */
    }
  }

  request(method, params, timeoutMs = 30000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this._write({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async listTools() {
    if (!this.child) await this.connect();
    const result = await this.request('tools/list', {}, 30000);
    const tools = Array.isArray(result?.tools) ? result.tools : [];
    this.tools = tools;
    return tools;
  }

  async callTool(name, args = {}) {
    if (!this.child) await this.connect();
    const result = await this.request('tools/call', { name, arguments: args || {} }, 180000);
    const content = Array.isArray(result?.content) ? result.content : [];
    const parts = [];
    for (const item of content) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'text' && item.text) parts.push(item.text);
      else if (item.type === 'resource' && item.resource?.text) parts.push(item.resource.text);
      else if (item.type === 'image') parts.push('[image returned by MCP server]');
      else if (item.type === 'audio') parts.push('[audio returned by MCP server]');
    }
    let output = parts.join('\n').trim();
    if (!output && result?.structuredContent !== undefined) output = JSON.stringify(result.structuredContent);
    if (!output) output = JSON.stringify(result ?? {});
    if (output.length > 100000) output = `${output.slice(0, 100000)}\n… [truncated]`;
    return { ok: result?.isError !== true, output, isError: result?.isError === true };
  }

  _fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      this.pending.delete(id);
      waiter.reject(error);
    }
  }

  close() {
    this.closed = true;
    for (const [, waiter] of this.pending) clearTimeout(waiter.timer);
    this.pending.clear();
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      /* already gone */
    }
  }
}
