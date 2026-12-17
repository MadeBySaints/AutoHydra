/**
 * Codex provider: delegate the whole run to the installed Codex CLI.
 *
 * Codex is itself the agent, so this is not a chat-completion call. We launch
 * `codex exec` in read-only sandbox mode, attach the autohydra-vm MCP server
 * through `-c` overrides (never editing the user's config), and stream its JSONL
 * events into the run log. Authentication is whatever `codex login` already set
 * up, so no API key is needed here.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

function promptFor(task, { scope = 'vm', workspacePath = '', instructions = '' } = {}) {
  const extra = instructions && String(instructions).trim() ? `\n\nAgent instructions:\n${String(instructions).trim()}` : '';
  if (scope === 'workspace') {
    return `You are working in a real host workspace at ${workspacePath}. Your host sandbox allows writes only inside that workspace; read-only reference directories may be read but not modified. Use your normal file and shell tools for the workspace. The autohydra_vm MCP tools (vm_shell, vm_open, vm_screenshot, vm_click, vm_type, vm_key, vm_scroll, vm_status) are also available if GUI work on the VM desktop is needed. Read each tool result and adapt. When the goal is complete, reply with a short summary and no tool calls.${extra}

Goal: ${task.goal}`;
  }
  return `You are the operator of a Linux desktop VM. Every action must go through the autohydra_vm MCP server tools: vm_shell, vm_open, vm_screenshot, vm_click, vm_type, vm_key, vm_scroll, vm_status. The run's own folder and any workspace you were given are also readable and writable through the MCP file tools (list_files, read_file, write_file, replace_in_file); nothing else on this machine is. Read each tool result and adapt. When the goal is complete, reply with a short summary and no tool calls.${extra}

Goal: ${task.goal}`;
}

function safeResult(value) {
  const text = JSON.stringify(value ?? null);
  if (!text) return {};
  if (text.length <= 4000) return value;
  return { truncated: true, preview: text.slice(0, 4000) };
}

export async function runCodex({ task, run, record, runDir, vmApiUrl, vmTokenFile = '', onSpawn, scope = 'vm', workspacePath = '', instructions = '', effort = 'auto', skills = null, permissions = null }) {
  const bin = process.env.PLATFORM_CODEX_BIN || 'codex';
  const mcpPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'server.mjs').replace(/\\/g, '/');
  const scratch = path.join(runDir, 'workspace');
  fs.mkdirSync(scratch, { recursive: true });

  const workspaceMode = scope === 'workspace' && workspacePath;
  const perm = (id) => (permissions && typeof permissions === 'object' ? (permissions[id] || 'auto') : 'auto');
  // Files are a station like anywhere else: without it the sandbox stays
  // read-only even in a workspace, and the MCP file tools are the way in.
  // Codex's sandbox cannot separate shell from edits, so it stays read-only
  // unless both Write files and Run sandbox commands are Allow automatically.
  const writable = workspaceMode
    && (!Array.isArray(skills) || skills.includes('files'))
    && perm('write_workspace') === 'auto'
    && perm('shell_sandbox') === 'auto';
  const encodedPermissions = Buffer.from(JSON.stringify(permissions || {}), 'utf8').toString('base64');
  const filesRoots = [scratch, workspacePath].filter(Boolean).map((dir) => dir.replace(/\\/g, '/'));
  const args = [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--ephemeral',
    '-s', writable ? 'workspace-write' : 'read-only',
    '-C', workspaceMode ? workspacePath : scratch,
    '-c', 'approval_policy="never"',
    '-c', 'mcp_servers.autohydra_vm.command="node"',
    '-c', `mcp_servers.autohydra_vm.args=["${mcpPath}"]`,
    '-c', 'mcp_servers.autohydra_vm.startup_timeout_sec=30',
    // Our own MCP server, so approve its tools; the host sandbox stays read-only.
    '-c', 'mcp_servers.autohydra_vm.default_tools_approval_mode="approve"',
    '-c', `mcp_servers.autohydra_vm.env.VM_API_URL="${vmApiUrl}"`,
    '-c', `mcp_servers.autohydra_vm.env.VM_API_TOKEN_FILE="${vmTokenFile.replace(/\\/g, '/')}"`,
    '-c', `mcp_servers.autohydra_vm.env.MCP_FILES_ROOTS="${filesRoots.join(path.delimiter)}"`,
    '-c', `mcp_servers.autohydra_vm.env.MCP_PERMISSIONS_B64="${encodedPermissions}"`,
  ];
  if (task.model) args.push('-m', task.model);
  if (effort && effort !== 'auto') args.push('-c', `model_reasoning_effort="${effort}"`);
  args.push('-');

  const timeoutMs = Math.max(60000, Math.min(1800000, Number(task.timeoutSeconds || 900) * 1000));

  const child = spawn(bin, args, {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  });

  onSpawn(child.pid);
  child.stdin.end(promptFor(task, { scope, workspacePath, instructions }));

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

    // Codex emits both older ({id,msg}) and newer ({type,item}) event envelopes.
    const item = event.item || (event.msg && event.msg.type ? event.msg : null);
    const type = event.type || (item && item.type);

    if (type === 'agent_message' || (item && item.type === 'agent_message')) {
      const text = String(item?.text ?? item?.message ?? '').trim();
      if (text) lastMessage = text;
      return;
    }

    if (type === 'mcp_tool_call' || (item && item.type === 'mcp_tool_call')) {
      // Codex emits started + completed for the same call; log only the result.
      if (event.type === 'item.started') return;
      const tool = String(item?.tool ?? item?.name ?? 'mcp_tool');
      if (/screenshot/i.test(tool)) {
        record({ type: 'tool', tool, args: safeResult(item?.arguments), result: { ok: true, note: 'screenshot captured by Codex' } });
        return;
      }
      const failed = item?.status === 'failed' || item?.result?.isError === true;
      record({
        type: 'tool',
        tool,
        args: safeResult(item?.arguments || item?.input),
        result: { ok: !failed, output: safeResult(item?.result ?? item?.output) },
      });
      return;
    }

    if (item && (item.type === 'command_execution' || item.type === 'file_change')) {
      record({
        type: 'notice',
        text: `Codex attempted a host ${item.type === 'file_change' ? 'file change' : 'command'}: ${String(
          item.command || item.path || '',
        ).slice(0, 300)}`,
      });
      return;
    }

    if (type === 'error') {
      const text = typeof event.message === 'string' ? event.message : item?.message;
      if (text) record({ type: 'error', text: String(text).slice(0, 1000) });
      return;
    }

    if (event.type === 'turn.completed' && event.usage) {
      usage = {
        prompt_tokens: Number(event.usage.input_tokens || 0),
        completion_tokens: Number(event.usage.output_tokens || 0),
      };
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      return;
    }

    if (event.type === 'turn.failed') {
      const message = event.error?.message || 'Codex reported a failed turn.';
      record({ type: 'error', text: String(message).slice(0, 1000) });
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
  if (timedOut) throw new Error(`Codex did not finish within ${Math.round(timeoutMs / 1000)}s.`);
  if (exit.error) throw new Error(`Could not start the Codex CLI (${bin}): ${exit.error.message}`);
  if (!lastMessage && exit.code !== 0) {
    const tail = stderr.trim().split('\n').slice(-6).join('\n') || stdout.trim().slice(-500);
    throw new Error(`Codex exited with ${exit.code}. ${tail}`);
  }
  if (!lastMessage) {
    // Fall back to any captured agent text in the JSON stream.
    try {
      const lines = stdout.split('\n').filter((l) => l.includes('agent_message'));
      for (const line of lines) {
        const parsed = JSON.parse(line);
        const text = parsed.msg?.message || parsed.item?.text;
        if (text) lastMessage = String(text);
      }
    } catch {
      /* ignore */
    }
  }

  return {
    output: lastMessage || '(Codex finished without a final message)',
    usage,
  };
}
