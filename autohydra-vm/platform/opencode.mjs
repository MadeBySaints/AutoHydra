/**
 * OpenCode provider: delegate the whole run to the OpenCode CLI.
 *
 * The desktop app bundles the CLI at resources/opencode-cli.exe, so a
 * desktop-only install works and no `opencode` on PATH is needed. OpenCode is
 * itself the agent, so this is not a chat-completion call: `opencode run
 * --standalone --format json --auto` prints one JSON event per line
 * (step_start, text, tool_use, step_finish, error) and those events become the
 * run log. Authentication is whatever the app or `opencode auth` already stored.
 *
 * Tools come from the autohydra_vm MCP server, attached through a project
 * `opencode.json` written into the run's scratch folder — never the user's own
 * config. That file also denies OpenCode's shell, edit and fetch tools, so the
 * run is a VM operator the way the Codex route is: only the vm_* tools act, and
 * they act on the desktop container. (`--auto` still enforces an explicit deny.)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findOpencodeCli } from './runtime.mjs';
import { Cancelled } from './operator.mjs';

const MAX_CAPTURE = 2 * 1024 * 1024;

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    /* already gone */
  }
}

function promptFor(task, { instructions = '' } = {}) {
  const extra = instructions && String(instructions).trim() ? `\n\nAgent instructions:\n${String(instructions).trim()}` : '';
  return `You are the operator of a Linux desktop VM. Every action must go through the autohydra_vm MCP server tools: vm_shell, vm_open, vm_screenshot, vm_click, vm_type, vm_key, vm_scroll, vm_status. Your own shell and file-edit tools are disabled by configuration, and this host is not the target — the VM is. Read each tool result and adapt. When the goal is complete, reply with a short summary and no tool calls.${extra}\n\nGoal: ${task.goal}`;
}

/** The project config that attaches the VM tools and denies host action. */
function writeProjectConfig(dir, vmApiUrl) {
  const mcpPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'server.mjs').replace(/\\/g, '/');
  const config = {
    $schema: 'opencode.ai/config.json',
    mcp: {
      servers: {
        autohydra_vm: {
          type: 'local',
          command: ['node', mcpPath],
          environment: { VM_API_URL: vmApiUrl },
        },
      },
    },
    // Last matching rule wins, so the denies follow the catch-all.
    permissions: [
      { action: '*', resource: '*', effect: 'allow' },
      { action: 'shell', resource: '*', effect: 'deny' },
      { action: 'edit', resource: '*', effect: 'deny' },
      { action: 'webfetch', resource: '*', effect: 'deny' },
    ],
  };
  const file = path.join(dir, 'opencode.json');
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  return file;
}

/**
 * The readable tool name for a `tool_use` part. OpenCode 2 runs MCP calls
 * through its `execute` tool, so the answer is the call site inside that code —
 * written either dotted (`tools.autohydra_vm.vm_shell`) or with brackets
 * (`tools["autohydra_vm"].vm_shell`, also `tools["a"]["b"]`).
 */
export function toolNameOf(part = {}) {
  const state = part.state || {};
  const code = String(state.input?.code || part.input?.code || '');
  const call = code.match(/tools\.([a-z0-9_]+)\.([a-z0-9_]+)/i)
    || code.match(/tools\[\s*["']([a-z0-9_]+)["']\s*\]\s*\.\s*([a-z0-9_]+)/i)
    || code.match(/tools\[\s*["']([a-z0-9_]+)["']\s*\]\s*\[\s*["']([a-z0-9_]+)["']\s*\]/i);
  if (call) return `${call[1]}.${call[2]}`;
  return String(part.tool || part.name || state.tool || 'tool');
}

export async function runOpencode({ task, run, record, runDir, vmApiUrl, onSpawn, instructions = '' }) {
  const bin = process.env.PLATFORM_OPENCODE_BIN || findOpencodeCli() || 'opencode';
  const scratch = path.join(runDir, 'workspace');
  fs.mkdirSync(scratch, { recursive: true });
  writeProjectConfig(scratch, vmApiUrl);

  const args = ['run', '--standalone', '--format', 'json', '--auto', '--archived'];
  if (task.model) args.push('-m', task.model);

  const timeoutMs = Math.max(60000, Math.min(1800000, Number(task.timeoutSeconds || 900) * 1000));

  const child = spawn(bin, args, {
    cwd: scratch,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  });

  onSpawn(child.pid);
  // `opencode run` with no message argument reads the prompt from stdin, which
  // keeps a long goal clear of Windows' command-line limit.
  child.stdin.end(promptFor(task, { instructions }));

  let stdout = '';
  let stderr = '';
  let lastMessage = '';
  let usage = null;
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child.pid);
  }, timeoutMs);

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      return;
    }
    const part = event.part || {};
    const type = event.type || '';

    if (type === 'text') {
      const text = String(part.text ?? '').trim();
      if (text) lastMessage = text;
      return;
    }

    if (type === 'tool_use') {
      const state = part.state || {};
      const tool = toolNameOf(part);
      const failed = state.status === 'error' || Boolean(state.error);
      record({
        type: 'tool',
        tool,
        args: state.input ?? part.input ?? {},
        result: failed
          ? { ok: false, output: String(state.error || 'the tool call failed').slice(0, 2000) }
          : { ok: true, output: state.output ?? state.metadata ?? '' },
      });
      return;
    }

    if (type === 'step_finish') {
      const tokens = part.tokens || {};
      const prompt_tokens = Number(tokens.input || 0);
      const completion_tokens = Number(tokens.output || 0);
      usage = {
        prompt_tokens: (usage?.prompt_tokens || 0) + prompt_tokens,
        completion_tokens: (usage?.completion_tokens || 0) + completion_tokens,
      };
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      return;
    }

    if (type === 'error') {
      const text = event.error?.data?.message || event.error?.name || event.message || 'OpenCode reported an error.';
      record({ type: 'error', text: String(text).slice(0, 1000) });
    }
  };

  let pending = '';
  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    stdout += text;
    if (stdout.length > MAX_CAPTURE) stdout = stdout.slice(-MAX_CAPTURE);
    pending += text;
    const lines = pending.split('\n');
    pending = lines.pop() || '';
    for (const line of lines) handleLine(line);
  });

  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > MAX_CAPTURE) stderr = stderr.slice(-MAX_CAPTURE);
  });

  const exit = await new Promise((resolve) => {
    child.on('error', (e) => resolve({ code: -1, error: e }));
    child.on('close', (code) => resolve({ code: code ?? -1 }));
  });

  clearTimeout(timer);
  if (pending) handleLine(pending);

  if (run.cancelRequested) throw new Cancelled();
  if (timedOut) throw new Error(`OpenCode did not finish within ${Math.round(timeoutMs / 1000)}s.`);
  if (exit.error) throw new Error(`Could not start the OpenCode CLI (${bin}): ${exit.error.message}`);
  if (!lastMessage && exit.code !== 0) {
    const tail = stderr.trim().split('\n').slice(-6).join('\n') || stdout.trim().slice(-500);
    throw new Error(`OpenCode exited with ${exit.code}. ${tail}`);
  }

  return {
    output: lastMessage || '(OpenCode finished without a final message)',
    usage,
  };
}
