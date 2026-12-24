/**
 * Per-agent permissions: what an agent may do on its own, what asks the owner
 * first, and what it may never do. One table of actions and one pure decision
 * function, enforced once in `makeExecutor()` (and mapped where it can be for
 * the Codex and OpenCode delegates).
 *
 * Defaults are the 0.50.0 behavior, so an old agent that has never seen this
 * field keeps exactly the prompts and powers it had before. Permissions only
 * narrow a skill or add a prompt; they never grant a skill that is switched off.
 */
export const PERMISSION_MODES = ['auto', 'ask', 'block'];

export const PERMISSION_ACTIONS = [
  {
    id: 'read_workspace',
    label: 'Read files in its workspace',
    hint: 'List and read files under /workspace and read-only context folders.',
    danger: false,
  },
  {
    id: 'write_workspace',
    label: 'Write files in its workspace',
    hint: 'Create or edit files under /workspace.',
    danger: false,
  },
  {
    id: 'read_host',
    label: 'Read files elsewhere on this PC',
    hint: 'Absolute host paths outside its workspace, in machine scope.',
    danger: false,
  },
  {
    id: 'write_host',
    label: 'Write files elsewhere on this PC',
    hint: 'Create or edit absolute host paths, in machine scope.',
    danger: true,
  },
  {
    id: 'shell_host',
    label: 'Run commands on this PC',
    hint: 'Machine-scope shell commands and mutating git commands on the host.',
    danger: true,
  },
  {
    id: 'shell_sandbox',
    label: 'Run commands in the workspace sandbox',
    hint: 'Workspace-scope shell inside the Docker sandbox.',
    danger: false,
  },
  {
    id: 'shell_vm',
    label: 'Run commands in the VM',
    hint: 'Shell commands inside the Linux desktop VM.',
    danger: false,
  },
  {
    id: 'vm_open',
    label: 'Open websites in the VM',
    hint: 'Open a URL in the VM browser.',
    danger: false,
  },
  {
    id: 'vm_input',
    label: 'Click and type in the VM',
    hint: 'Mouse clicks, typing and key presses on the VM desktop.',
    danger: false,
  },
  {
    id: 'fetch_web',
    label: 'Fetch web pages',
    hint: 'Download a public web page as text.',
    danger: false,
  },
  {
    id: 'send_new_site',
    label: 'Send data to a new website',
    hint: 'Outbound requests to a place or address the task did not name, after reading untrusted content.',
    danger: false,
  },
  {
    id: 'connectors_read',
    label: 'Use connectors (read)',
    hint: 'Read-only tools from connected services.',
    danger: false,
  },
  {
    id: 'connectors_write',
    label: 'Use connectors (write)',
    hint: 'Tools a connector marks as writes.',
    danger: true,
  },
  {
    id: 'notify',
    label: 'Send notifications / Telegram',
    hint: 'Send a Telegram message to the owner.',
    danger: false,
  },
  {
    id: 'schedule_task',
    label: 'Schedule its own tasks',
    hint: 'Create a task card for itself, optionally repeating.',
    danger: false,
  },
  {
    id: 'assign_tasks',
    label: 'Assign tasks to agents',
    hint: 'Create a task card for another agent, and start it.',
    danger: false,
  },
  {
    id: 'memory_write',
    label: 'Save to its memory',
    hint: 'Append a note to its durable memory.',
    danger: false,
  },
  {
    id: 'deliver_files',
    label: 'Deliver files',
    hint: 'Copy a finished file to the run outbox.',
    danger: false,
  },
];

export const DEFAULT_PERMISSIONS = Object.freeze({
  read_workspace: 'auto',
  write_workspace: 'auto',
  read_host: 'auto',
  write_host: 'ask',
  shell_host: 'ask',
  shell_sandbox: 'auto',
  shell_vm: 'auto',
  vm_open: 'auto',
  vm_input: 'auto',
  fetch_web: 'auto',
  send_new_site: 'auto',
  connectors_read: 'auto',
  connectors_write: 'ask',
  notify: 'auto',
  schedule_task: 'auto',
  assign_tasks: 'ask',
  memory_write: 'auto',
  deliver_files: 'auto',
});

export const DEFAULT_STRICT_AFTER_WEB = true;

const CAREFUL_PERMISSIONS = Object.freeze(
  Object.fromEntries(PERMISSION_ACTIONS.map((action) => [
    action.id,
    action.id === 'read_workspace' ? 'auto' : 'ask',
  ])),
);

const HANDS_OFF_PERMISSIONS = Object.freeze(
  Object.fromEntries(PERMISSION_ACTIONS.map((action) => [action.id, 'auto'])),
);

export const PERMISSION_PRESETS = [
  {
    id: 'careful',
    label: 'Careful',
    desc: 'Reads its workspace on its own; asks before everything else.',
    permissions: CAREFUL_PERMISSIONS,
    strictAfterWeb: true,
  },
  {
    id: 'normal',
    label: 'Normal',
    desc: 'Edits its workspace and uses the VM on its own; asks for host changes and connector writes.',
    permissions: DEFAULT_PERMISSIONS,
    strictAfterWeb: true,
  },
  {
    id: 'hands_off',
    label: 'Hands-off',
    desc: 'Runs every action without asking. Safety-policy prompts and Never settings still apply.',
    permissions: HANDS_OFF_PERMISSIONS,
    strictAfterWeb: false,
  },
];

export const DELEGATE_PERMISSIONS = {
  codex: {
    actions: ['read_workspace', 'write_workspace', 'shell_sandbox', 'shell_vm', 'vm_open', 'vm_input'],
    note: 'Codex runs as its own CLI. These settings cover the MCP file and VM tools it calls. Ask me acts like Never because the CLI cannot pause for approval, and its workspace sandbox stays read-only unless both Write files in its workspace and Run commands in the workspace sandbox are Allow automatically. Other permissions do not apply.',
  },
  opencode: {
    actions: ['read_workspace', 'write_workspace', 'shell_sandbox', 'shell_vm', 'vm_open', 'vm_input', 'fetch_web'],
    note: 'OpenCode runs as its own CLI. These settings cover the MCP file and VM tools plus its fetch tool. Ask me acts like Never because the CLI cannot pause for approval. Other permissions do not apply.',
  },
};

const ACTION_IDS = new Set(PERMISSION_ACTIONS.map((action) => action.id));
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

/** The plain-language label for one action id. */
export function permissionLabel(action) {
  return PERMISSION_ACTIONS.find((entry) => entry.id === action)?.label || String(action || '');
}

/** Safe read for existing stores: missing or unknown entries fall back to Normal. */
export function normalizePermissions(value) {
  const input = isObject(value) ? value : {};
  const out = {};
  for (const action of PERMISSION_ACTIONS) {
    const mode = input[action.id];
    out[action.id] = PERMISSION_MODES.includes(mode) ? mode : DEFAULT_PERMISSIONS[action.id];
  }
  return out;
}

/** Strict validation for the owner's writes and the agent backup importer. */
export function validPermissions(value) {
  if (value === undefined || value === null) return { ...DEFAULT_PERMISSIONS };
  if (!isObject(value)) fail('`permissions` must be an object mapping actions to auto, ask or block.');
  for (const key of Object.keys(value)) {
    if (!ACTION_IDS.has(key)) fail(`Unknown permission action: ${key}.`);
  }
  const out = {};
  for (const action of PERMISSION_ACTIONS) {
    const mode = Object.prototype.hasOwnProperty.call(value, action.id)
      ? value[action.id]
      : DEFAULT_PERMISSIONS[action.id];
    if (!PERMISSION_MODES.includes(mode)) {
      fail(`\`permissions.${action.id}\` must be auto, ask or block.`);
    }
    out[action.id] = mode;
  }
  return out;
}

/** Strict validation for the "be stricter after reading a web page" toggle. */
export function validStrictAfterWeb(value) {
  if (value === undefined || value === null) return DEFAULT_STRICT_AFTER_WEB;
  if (typeof value !== 'boolean') fail('`strictAfterWeb` must be true or false.');
  return value;
}

/**
 * The one decision rule, pure and testable.
 *
 * - block always refuses, whatever else is true.
 * - ask asks with the ordinary permission prompt.
 * - auto runs unless the danger policy flagged the action (that policy may
 *   only add an approval), or the run has read outside content and this action
 *   is one the taint rule tightens (`tainted` + `taintApplies` + strict).
 */
export function permissionDecision({
  action,
  permissions,
  strictAfterWeb = DEFAULT_STRICT_AFTER_WEB,
  tainted = false,
  taintApplies = false,
  danger = false,
} = {}) {
  const mode = permissions && PERMISSION_MODES.includes(permissions[action])
    ? permissions[action]
    : (DEFAULT_PERMISSIONS[action] || 'auto');
  if (mode === 'block') return { verdict: 'block', mode, action };
  if (danger) return { verdict: 'ask', mode, action, reason: 'danger', canAlwaysAllow: false };
  if (mode === 'ask') return { verdict: 'ask', mode, action, reason: 'permission', canAlwaysAllow: true };
  if (strictAfterWeb !== false && tainted && taintApplies) {
    return { verdict: 'ask', mode, action, reason: 'taint', canAlwaysAllow: false };
  }
  return { verdict: 'allow', mode, action };
}
