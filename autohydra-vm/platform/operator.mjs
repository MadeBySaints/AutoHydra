/**
 * The operator: a small tool-calling loop shared by the local (Ollama /
 * OpenAI-compatible), Claude (Anthropic Messages) and Codex providers.
 *
 * `execute` is supplied by the server: it enforces the agent's scope, workspace
 * boundary and approvals, and records screenshots on disk.
 */

import { SHOT, SHOT_IMAGE, fromModelPoint } from './screen.mjs';
import { seesImages } from './vision.mjs';

import { VERDICT_RULE } from './verdict.mjs';

export class Cancelled extends Error {
  constructor() {
    super('Run cancelled.');
    this.name = 'Cancelled';
  }
}

export const SYSTEM_PROMPT = `You are the operator of a real Linux desktop: Debian 12 with XFCE at 1440x900, running in a local Docker container. Screenshots and click coordinates use a 1280x800 view of that screen. You act only through the tools you are given.`;

const SHOT_SIZE = `${SHOT.width}x${SHOT.height}`;
const SEEING_LINE = `- screenshot returns the screen to you as a ${SHOT_SIZE} image. Take one before you click and again after you act, to see what happened. click x,y are pixels of that image.`;

/**
 * Reply styles: how much ceremony an agent puts around its work.
 *
 * `normal` adds nothing. `brief` and `terse` add a short block at the end of the
 * system prompt, so the agent's own instructions still come first and still win.
 * Every style keeps code, commands, paths, numbers and errors exact: a saved
 * token is never worth a changed fact. Only output shrinks; input does not.
 */
export const REPLY_STYLES = ['normal', 'brief', 'terse'];

const STYLE_BLOCKS = {
  brief: [
    'Reply style: BRIEF.',
    '- Answer first, then the reason, then the next step. No greeting, no recap, no closer.',
    '- One short sentence per idea. Cut filler words: just, really, basically, simply.',
    '- Keep code, commands, paths, numbers and error text exactly as they are, and never drop not, never, no, only or except.',
  ],
  terse: [
    'Reply style: TERSE.',
    '- Answer first, in one line when one line is enough. No greeting, no hedging, no recap, no closer.',
    '- Use the shortest accurate word. Do not invent abbreviations: cfg, impl and fn read worse than the word.',
    '- Write full sentences for a warning, an irreversible step, or a question to the user.',
    '- Keep code, commands, paths, numbers and error text exactly as they are, and keep every negation. A saved token is never worth a changed fact.',
  ],
};

/** The block for a style, or an empty string for `normal` and anything unknown. */
export function styleBlock(style) {
  const key = REPLY_STYLES.includes(style) ? style : 'normal';
  return key === 'normal' ? '' : STYLE_BLOCKS[key].join('\n');
}

export function buildSystemPrompt({
  scope = 'vm',
  workspace = null,
  instructions = '',
  connectorSummary = '',
  memory = '',
  session = '',
  learning = '',
  skills = null,
  catalog = null,
  style = 'normal',
  vision = false,
  life = '',
  soul = '',
  world = '',
} = {}) {
  const lines = [
    'You are an autonomous agent working on the user\'s local computer. You act only through the tools you are given.',
    '',
    'Working rules:',
    '- One tool call at a time. Read each result before deciding the next step. If a command fails, use the error to adapt.',
    '- Do not ask questions in prose. If a decision is genuinely the user\'s to make, call ask_user once with 2-5 concrete options and use the answer; otherwise work until the goal is done, then reply with a short plain-text summary and call no more tools.',
    '- Call remember with a short note when you learn something durable about the user, this project or this agent\'s job; it is kept for your next run.',
    '- When you finish a file the user should keep, call deliver with its path and a one-line note so it appears in this run\'s OUTBOX. Do not paste long file bodies into your summary.',
  ];

  if (scope === 'workspace' && workspace) {
    const ctx = Array.isArray(workspace.readOnlyDirs) && workspace.readOnlyDirs.length
      ? workspace.readOnlyDirs.map((d) => `  - /context/${d.slug} — ${d.name}`).join('\n')
      : '  (none)';
    lines.push(
      '',
      `Scope: WORKSPACE “${workspace.name}”.`,
      '- File tools see /workspace (read-write) and these read-only reference directories:',
      ctx,
      '- shell runs inside an isolated Linux sandbox. Only /workspace is writable there; context directories are mounted read-only.',
      '- Use /workspace/... and /context/<name>/... paths. Never attempt to write outside /workspace.',
      '- To inspect context, use the file tools or shell. To change project files, write under /workspace.',
    );
  } else if (scope === 'machine') {
    lines.push(
      '',
      'Scope: MACHINE (full host access).',
      '- shell runs on the user\'s host (Git Bash on Windows); file tools accept absolute host paths as well as /workspace paths.',
      '- Every host shell command and every write outside /workspace requires explicit user approval. If approval is denied, do not retry the same action; adapt.',
      '- Read first, keep changes minimal, and never print credentials or secrets.',
      workspace ? `- A workspace is also available at /workspace (“${workspace.name}”). Writes there do not need approval.` : '',
    );
  } else {
    lines.push(
      '',
      'Scope: VM DESKTOP.',
      '- vm_shell runs inside the Linux desktop VM. Use it for files, downloads, packages and CLI tools.',
      `- Use open_url, click, type_text and key for GUI work. click x,y are pixels of the ${SHOT_SIZE} screenshot (the 1440x900 desktop scaled down).`,
      vision
        ? SEEING_LINE
        : '- After a GUI action, take a screenshot so the run log shows the result. You cannot see images yourself, so also verify state with shell when you can.',
    );
  }
  if (vision && (scope === 'machine' || (scope === 'workspace' && workspace))) lines.push(SEEING_LINE);

  if (Array.isArray(skills)) {
    // `catalog` is the merged list — built-in stations plus the owner's own and
    // downloaded skills — so a custom skill is named here too. Without it, the
    // built-ins are all this build has.
    const all = (Array.isArray(catalog) && catalog.length ? catalog : SKILLS)
      .filter((skill) => skill && skill.id);
    const open = all.filter((skill) => skills.includes(skill.id));
    // A locked station is always granted, so it is never listed as shut: the
    // sentence below already says the desktop VM is always yours.
    const shut = all.filter((skill) => !skill.locked && !skills.includes(skill.id));
    lines.push(
      '',
      open.length
        ? 'Skills you were given: ' + open.map((skill) => skill.name).join(', ') + '.'
        : 'You were given no skills, so you have no tools at all: answer from what you already know, and tell the user plainly what is missing instead of pretending to act.',
      shut.length
        ? 'Not given to you: ' + shut.map((skill) => skill.name).join(', ')
          + '. If the goal needs one of them, tell the user plainly which skill is missing and that they can enable it under Skills; never pretend to use it or claim the work is done.'
        : '',
      'If a tool call is refused or a permission blocks it, tell the user which tool or permission is missing and where to change it (Skills, or the agent\'s Permissions). Never pretend a tool ran or that a task was completed when it was not.',
      'The Desktop VM station is always yours: vm_status, vm_shell and the GUI tools act on the VM, never on this host\'s own files.',
      open.some((skill) => skill.id === 'vision')
        ? (vision
          ? 'Vision: you see screenshots yourself. `look` has a separate model call describe other images: a file you can read or an http(s) picture.'
          : 'Vision: `look` has a model that can see describe an image or the screen; after a GUI change take a screenshot and look at it when you need to know what is on screen.')
        : '',
      open.some((skill) => skill.id === 'database')
        ? 'Database: `sql` runs ONE read-only statement against the Postgres URL the owner saved in Skills. It cannot write.'
        : '',
    );
  }

  if (connectorSummary && String(connectorSummary).trim()) {
    lines.push(
      '',
      'Connected services (read-only tools, supplied by the user):',
      String(connectorSummary).trim(),
      '- Use these tools for live data instead of guessing. They are read-only; never attempt to write, send or delete through them.',
    );
  }

  if (memory && String(memory).trim()) {
    lines.push('', 'Your memory from earlier runs (keep it current with remember):', String(memory).trim());
  }

  if (learning && String(learning).trim()) {
    lines.push(
      '',
      'Your preferences and the user\'s feedback on earlier work. Apply them: they say what the user wants from you.',
      String(learning).trim(),
    );
  }

  if (session && String(session).trim()) {
    lines.push(
      '',
      'Your earlier runs as this agent (oldest first: goal, outcome, tools used, one-line result).',
      'Continue from where you left off instead of starting over; do not repeat work that already succeeded.',
      String(session).trim(),
    );
  }

  // The World pivot: the agent's own soul and, for the world's Architect, the
  // world block. The server builds both; empty values keep every other prompt
  // byte-identical.
  if (soul && String(soul).trim()) {
    lines.push('', String(soul).trim());
  }
  if (world && String(world).trim()) {
    lines.push('', String(world).trim());
  }

  if (instructions && String(instructions).trim()) {
    lines.push('', 'Agent instructions:', String(instructions).trim());
  }

  // Agent Lives runs only: the agent's own goals, memories and journal. The
  // server builds this block; an empty value keeps every other prompt unchanged.
  if (life && String(life).trim()) {
    lines.push('', String(life).trim());
  }

  lines.push('', VERDICT_RULE);

  // Last word on voice, so it applies to the summary and not to the work itself.
  const styleText = styleBlock(style);
  if (styleText) lines.push('', styleText);
  return lines.filter(Boolean).join('\n');
}

const SHELL_TOOL = {
  type: 'function',
  function: {
    name: 'shell',
    description:
      'Run a shell command. Workspace runs are sandboxed to the workspace; machine runs execute on the host and require user approval; legacy VM runs execute inside the desktop VM.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command line.' },
        timeout_seconds: { type: 'integer', minimum: 1, maximum: 120, description: 'Default 30.' },
      },
      required: ['command'],
    },
  },
};

const FILE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List a workspace directory (/workspace or /context/<name>), or an absolute host directory in machine scope.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Virtual path, or an absolute path in machine scope.' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a UTF-8 text file. Paths use /workspace/... or /context/<name>/...; machine scope also accepts absolute paths.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file. Only /workspace/... is writable; context directories are read-only. Machine scope may write absolute host paths after approval.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'replace_in_file',
      description: 'Replace an exact string in a workspace file (or an approved absolute host file in machine scope).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          find: { type: 'string' },
          replace: { type: 'string' },
          all: { type: 'boolean', description: 'Replace every occurrence; default false.' },
        },
        required: ['path', 'find', 'replace'],
      },
    },
  },
];

const VM_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'vm_status',
      description: 'Is the desktop VM up, and is the container running?',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'vm_shell',
      description: 'Run a shell command inside the Linux desktop VM (never on the host).',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command line.' },
          timeout_seconds: { type: 'integer', minimum: 1, maximum: 120, description: 'Default 30.' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'vm_screenshot',
      description: 'Capture the VM screen into the run log. A model that can see images gets it back as a 1280x800 image; otherwise it is only for the human watching, so check the screen with look (if you have it) or shell.',
      parameters: { type: 'object', properties: { width: { type: 'integer' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description: 'Fetch an http(s) URL and return its readable text (HTML is reduced to text).',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'http:// or https:// URL.' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'git',
      description: 'Run git in the workspace repository: status, diff, log, show, add, commit, checkout. Writes need approval.',
      parameters: {
        type: 'object',
        properties: {
          args: {
            type: 'array',
            items: { type: 'string' },
            description: 'Arguments for git, e.g. ["status","--short"] or ["commit","-m","Fix the parser"].',
          },
        },
        required: ['args'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'notify',
      description: 'Send the owner a short note on Telegram (their paired chat only).',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: 'One or two lines.' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'schedule_task',
      description:
        'Leave a task card for this same agent. Without everyMinutes it is a card the owner runs by hand; with it, the card repeats on the scheduler (15-1440).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short card name.' },
          goal: { type: 'string', description: 'What to do, written to stand alone.' },
          everyMinutes: { type: 'integer', minimum: 0, maximum: 1440, description: '0 or omitted = manual card.' },
        },
        required: ['name', 'goal'],
      },
    },
  },
];

const GUI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'open_url',
      description: 'Open a URL in the VM Chromium browser.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click',
      description: 'Move the VM mouse to (x, y) and click. x and y are pixels of the 1280x800 screenshot (0,0 is top left); they are scaled to the desktop for you.',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'integer' },
          y: { type: 'integer' },
          button: { type: 'integer', enum: [1, 2, 3] },
          click_count: { type: 'integer', minimum: 1, maximum: 3 },
        },
        required: ['x', 'y'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type_text',
      description: 'Type text into the focused VM window with real key events.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          press_enter: { type: 'boolean' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'key',
      description: 'Press a key or chord in the VM, e.g. "Return", "ctrl+l", "alt+F4".',
      parameters: {
        type: 'object',
        properties: { keys: { type: 'string' } },
        required: ['keys'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'screenshot',
      description: 'Capture the VM screen into the run log. A model that can see images gets it back as a 1280x800 image; otherwise it is only for the human watching, so check the screen with look (if you have it) or shell.',
      parameters: { type: 'object', properties: { width: { type: 'integer' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait',
      description: 'Pause for a few seconds, e.g. while an app starts.',
      parameters: {
        type: 'object',
        properties: { seconds: { type: 'number', minimum: 0.5, maximum: 30 } },
        required: ['seconds'],
      },
    },
  },
];

const ASK_USER_TOOL = {
  type: 'function',
  function: {
    name: 'ask_user',
    description:
      'Ask the user one concrete question when you are genuinely blocked on a decision only they can make. Give 2-5 short options. The run pauses until they answer; if they do not answer in time you get a failure and must continue without it.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'One sentence, plain language.' },
        options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 5 },
        allow_free_text: { type: 'boolean', description: 'Default true; false shows only the options.' },
      },
      required: ['question'],
    },
  },
};

const REMEMBER_TOOL = {
  type: 'function',
  function: {
    name: 'remember',
    description:
      "Append one short note to this agent's memory, which it sees at the start of every run. Use it for durable facts about the user, the project or how the agent should work, not for task logs.",
    parameters: {
      type: 'object',
      properties: { note: { type: 'string', description: 'One line, under 500 characters.' } },
      required: ['note'],
    },
  },
};

const DELIVER_TOOL = {
  type: 'function',
  function: {
    name: 'deliver',
    description:
      "Copy a finished file into this run's OUTBOX so the user can open or download it from the run. Use a /workspace/... path, or an absolute path in machine scope. Large binaries are refused.",
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The file to deliver.' },
        note: { type: 'string', description: 'One line on what it is, under 200 characters.' },
      },
      required: ['path'],
    },
  },
};

/**
 * Agent Lives only: offered when a life prompt is passed to runAgent(), never
 * through a skill station and never part of the static TOOLS catalog.
 */
export const JOURNAL_NOTE_TOOL = {
  type: 'function',
  function: {
    name: 'journal_note',
    description: 'Append one short line to your own Agent Lives journal and optionally save one durable memory. Only available in your own life runs.',
    parameters: {
      type: 'object',
      properties: {
        note: { type: 'string', description: 'One short line, under 280 characters.' },
        remember: { type: 'string', description: 'Optional durable fact for your life memories, under 240 characters.' },
      },
      required: ['note'],
    },
  },
};

/**
 * The World's Architect only: offered when the run belongs to the world's
 * architect, never through a skill station and never part of the static TOOLS
 * catalog. It lets the Architect assign work to another agent, optionally on a
 * cadence or started right away; the server's executor enforces every gate.
 */
export const ASSIGN_TASK_TOOL = {
  type: 'function',
  function: {
    name: 'create_task',
    description: 'Create a task card for another agent in this world. Without everyMinutes the card is a manual task; with everyMinutes (15-1440) it repeats on the scheduler and is enabled. start: true (manual cards only) starts one run now while the automation switch is on and the emergency stop is off. The card is visible in Tasks.',
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Exact name or id of another agent (not the Architect).' },
        name: { type: 'string', description: 'Short task title, under 120 characters.' },
        goal: { type: 'string', description: 'The whole job for that agent: what to do, what to read first, what not to do.' },
        everyMinutes: { type: 'number', description: 'Repeat cadence in minutes, 15-1440, when work should repeat on its own. Omit for a manual card.' },
        start: { type: 'boolean', description: 'Manual cards only: true starts one run now, while the automation switch is on and the emergency stop is off.' },
      },
      required: ['agent', 'name', 'goal'],
    },
  },
};

const AGENT_TOOLS = [ASK_USER_TOOL, REMEMBER_TOOL, DELIVER_TOOL];

/**
 * Skill stations: the tool packs an agent has to be granted, like a desk in a
 * station. An agent's `skills` array says which stations are open for it. A
 * closed station's tools are never offered to the model, and a call to one is
 * refused mid-run even if the model tries anyway.
 */
const VISION_TOOL = {
  type: 'function',
  function: {
    name: 'look',
    description: 'Have a model that can see read one image: a file you can read, an http(s) picture, or "vm" for the desktop screen right now. Returns a description.',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'A workspace path, an http(s) URL, or "vm".' },
        question: { type: 'string', description: 'What to look for. Default asks for everything, including readable text.' },
      },
      required: ['source'],
    },
  },
};

const SQL_TOOL = {
  type: 'function',
  function: {
    name: 'sql',
    description: 'Run one read-only statement against the Postgres database saved in Skills. SELECT, WITH, SHOW, EXPLAIN, TABLE or VALUES; never writes.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'One SQL statement.' },
        limit: { type: 'integer', description: 'Rows to return, 1-200. Default 50.' },
      },
      required: ['query'],
    },
  },
};

// The read-only stations: an agent may look at what already happened, never change it.
const RUN_TOOL = {
  type: 'function',
  function: {
    name: 'read_run',
    description: 'Read a run of this agent: its goal, status, its steps and any error. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        run_id: { type: 'string', description: 'A run id. Leave it out to read this agent’s latest runs.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'How many recent runs. Default 1.' },
      },
    },
  },
};

const TASK_TOOL = {
  type: 'function',
  function: {
    name: 'read_tasks',
    description: 'List the task cards in this workspace: name, goal, agent, cadence, step budget and when each last ran. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'Only cards for an agent whose name contains this text.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Default 20.' },
      },
    },
  },
};

const STUDIO_LOG_TOOL = {
  type: 'function',
  function: {
    name: 'read_studio_log',
    description: 'Read the permanent run log of a studio: task, agent, status, steps, error and when each run ended. Read-only, and it keeps every run, not just the last 50.',
    parameters: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Only runs whose task, agent, status, error or output contains this text.' },
        studio: { type: 'string', description: 'A studio id or name. Leave it out to read this agent’s own studio.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Default 20.' },
      },
    },
  },
};

const PLAN_TOOL = {
  type: 'function',
  function: {
    name: 'write_plan',
    description: 'Write the plan for this run as a short ordered list of steps, before doing the work. The owner sees it on the run.',
    parameters: {
      type: 'object',
      properties: { steps: { type: 'array', items: { type: 'string' }, description: '1 to 12 short steps, in order.' } },
      required: ['steps'],
    },
  },
};

const NOTE_TOOL = {
  type: 'function',
  function: {
    name: 'note',
    description: 'Append one dated line to the workspace notepad (/workspace/notes.md) so the next run reads it.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'One line worth keeping.' },
        path: { type: 'string', description: 'Default /workspace/notes.md.' },
      },
      required: ['text'],
    },
  },
};

const BUDGET_TOOL = {
  type: 'function',
  function: {
    name: 'budget',
    description: 'Read its own token budget: this run so far, today’s spend, the daily cap and the steps left.',
    parameters: { type: 'object', properties: {} },
  },
};

const DIFF_TOOL = {
  type: 'function',
  function: {
    name: 'diff_file',
    description: 'Compare two workspace files line by line, to check an edit against a copy saved before it.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The file as it is now.' },
        reference: { type: 'string', description: 'The copy to compare it with.' },
      },
      required: ['path', 'reference'],
    },
  },
};

const LIST_SCRIPTS_TOOL = {
  type: 'function',
  function: {
    name: 'list_scripts',
    description: 'List the scripts the owner has enabled for this environment: each one’s id, name, doc and which scopes it allows. Read-only.',
    parameters: { type: 'object', properties: {} },
  },
};

const RUN_SCRIPT_TOOL = {
  type: 'function',
  function: {
    name: 'run_script',
    description: 'Run one enabled script by id, in this run’s own scope. Read its `doc` (from list_scripts) first for what it does and what `args` it expects.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'A script id from list_scripts.' },
        args: { type: 'object', description: 'Arguments the script expects. Written to a JSON file whose path the script receives as its one CLI argument.' },
      },
      required: ['id'],
    },
  },
};

const WRITE_SCRIPT_TOOL = {
  type: 'function',
  function: {
    name: 'write_script',
    description: 'Draft a new script for the owner to review — use this when a repeated, mechanical task in this run (or past runs) is worth automating so future runs can do it without spending an agent’s own tokens. The draft is always saved switched OFF: it can never be made runnable from here, only a human can enable it, from the Scripts screen, after reviewing the code.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'A short, human-readable name for the script.' },
        runtime: { type: 'string', enum: ['node', 'bash', 'cmd'], description: 'Which interpreter runs the script.' },
        code: { type: 'string', description: 'The script source. It receives one CLI argument: the path to a JSON file holding `args` (process.argv[2] for node, $1 for bash, %1 for cmd). Mention that in `doc` if the script takes args.' },
        doc: { type: 'string', description: 'What the script does and what `args` (if any) it expects — this is what list_scripts shows other agents later.' },
        scopes: {
          type: 'object',
          description: 'Where the script is allowed to run. At least one must be true.',
          properties: {
            machine: { type: 'boolean', description: 'The host machine, with approval.' },
            workspace: { type: 'boolean', description: 'The workspace sandbox.' },
            vm: { type: 'boolean', description: 'The always-on desktop VM.' },
          },
        },
      },
      required: ['name', 'runtime', 'code'],
    },
  },
};

export const SKILLS = [
  {
    id: 'vm',
    name: 'Desktop VM',
    // Locked: every agent can always reach the desktop VM, whatever else is off.
    // That is the fallback station — an agent with no skills can still work, and
    // it works on the VM instead of the host's own files.
    locked: true,
    blurb: 'The Linux desktop, always on: its shell, browser and mouse/keyboard.',
    tools: ['vm_status', 'vm_shell', 'vm_screenshot', 'screenshot', 'open_url', 'click', 'type_text', 'key', 'wait'],
  },
  {
    id: 'terminal',
    name: 'Terminal',
    blurb: 'Run shell commands in the workspace sandbox, or on the host with approval.',
    tools: ['shell'],
  },
  {
    id: 'web',
    name: 'Web',
    blurb: 'Fetch a URL and read its text back.',
    tools: ['fetch_url'],
  },
  {
    id: 'git',
    name: 'Git',
    blurb: 'Status, diff, log and commits in the workspace repository.',
    tools: ['git'],
  },
  {
    id: 'notify',
    name: 'Notify',
    blurb: 'Send the owner a short Telegram note when a run has news.',
    tools: ['notify'],
  },
  {
    id: 'schedule',
    name: 'Schedule',
    blurb: 'Leave a task card for itself, optionally repeating on a cadence.',
    tools: ['schedule_task'],
  },
  {
    id: 'vision',
    name: 'Vision',
    blurb: 'Look at a picture or the screen: a model that can see describes it back in words.',
    tools: ['look'],
  },
  {
    id: 'database',
    name: 'Database',
    blurb: 'Query the Postgres URL from Skills. Read-only, one statement at a time.',
    tools: ['sql'],
  },
  {
    id: 'files',
    name: 'Files',
    blurb: 'List, read, write and edit files: /workspace and the read-only context folders.',
    tools: ['list_files', 'read_file', 'write_file', 'replace_in_file'],
  },

  {
    id: 'ask',
    name: 'Ask the user',
    blurb: 'Pause a run to ask one question with a few concrete options.',
    tools: ['ask_user'],
  },
  {
    id: 'memory',
    name: 'Memory',
    blurb: 'Keep short durable notes it reads at the start of every run.',
    tools: ['remember'],
  },
  {
    id: 'deliver',
    name: 'Outbox',
    blurb: 'Hand finished files to the run OUTBOX so you can open or download them.',
    tools: ['deliver'],
  },
  {
    id: 'runs',
    name: 'Runs',
    blurb: 'Read a run of this agent: its goal, status, steps and error. Read-only, so it can audit itself.',
    tools: ['read_run'],
  },
  {
    id: 'tasks',
    name: 'Task cards',
    blurb: 'Read the task cards in this workspace, with their cadence and last run. Read-only.',
    tools: ['read_tasks'],
  },
  {
    id: 'studio',
    name: 'Studio log',
    blurb: 'Read the studio’s permanent run log: every run it ever finished, newest first. Read-only.',
    tools: ['read_studio_log'],
  },
  {
    id: 'plan',
    name: 'Plan',
    blurb: 'Write the steps first, so the owner sees the plan on the run before the work starts.',
    tools: ['write_plan'],
  },
  {
    id: 'notes',
    name: 'Notes',
    blurb: 'Keep a workspace notepad: one dated line at a time in notes.md, read by the next run.',
    tools: ['note'],
  },
  {
    id: 'budget',
    name: 'Budget',
    blurb: 'Read its own token spend today, the daily cap and the steps it has left.',
    tools: ['budget'],
  },
  {
    id: 'diff',
    name: 'Diff',
    blurb: 'Compare two files line by line, to check an edit against a copy saved before it.',
    tools: ['diff_file'],
  },
  {
    id: 'scripts',
    name: 'Scripts',
    blurb: 'List and run approved scripts, and draft new ones for the owner to review.',
    tools: ['list_scripts', 'run_script', 'write_script'],
  },
  {
    id: 'connectors',
    name: 'Connections',
    blurb: 'Use the tools from the services you connected. A write asks for approval first.',
    tools: [],
  },
];

export const ALL_SKILLS = SKILLS.map((skill) => skill.id);

/** The stations a scope may grant: everything except the locked VM station. */
export const OPTIONAL_SKILLS = SKILLS.filter((skill) => !skill.locked).map((skill) => skill.id);

export const TOOLS = [
  SHELL_TOOL, ...FILE_TOOLS, ...VM_TOOLS, ...GUI_TOOLS, ...AGENT_TOOLS, VISION_TOOL, SQL_TOOL,
  RUN_TOOL, TASK_TOOL, STUDIO_LOG_TOOL, PLAN_TOOL, NOTE_TOOL, BUDGET_TOOL, DIFF_TOOL,
  LIST_SCRIPTS_TOOL, RUN_SCRIPT_TOOL, WRITE_SCRIPT_TOOL,
];

/**
 * An agent's skill list, in catalog order. No value at all means every built-in
 * station, so agents created before skills existed keep working as they did —
 * and a station or a bundle added after them stays off until the owner turns it
 * on, the same rule as any new station. `ids` is the live id list — the built-in
 * stations plus the owner's custom skills — so a custom id is kept instead of
 * being dropped as unknown.
 */
export function normalizeSkills(value, ids = ALL_SKILLS) {
  const known = Array.isArray(ids) ? ids : ALL_SKILLS;
  if (value === undefined || value === null) return ALL_SKILLS.slice();
  const wanted = (Array.isArray(value) ? value : [value])
    .map((item) => String(item || '').trim().toLowerCase());
  return known.filter((id) => wanted.includes(id));
}

export function hasSkill(skills, id) {
  // A locked station is never off, whatever the agent or the scope says.
  const station = SKILLS.find((skill) => skill.id === id);
  if (station && station.locked) return true;
  if (!Array.isArray(skills)) return true;
  return skills.includes(id);
}

/**
 * What a run is actually given: the agent's own list narrowed by its scope's list.
 * A missing list means "no restriction" at that level (agents and scopes that
 * predate this keep every station), and a locked station always survives.
 *
 * `ids` is the live id list — the built-in stations plus the owner's custom
 * skills — so a custom id survives the narrowing instead of being dropped as
 * unknown. Without it this is exactly the built-in answer it always was.
 */
export function grantedSkills(agentSkills, scopeSkills, ids = ALL_SKILLS) {
  const agent = Array.isArray(agentSkills) ? agentSkills : null;
  const scope = Array.isArray(scopeSkills) ? scopeSkills : null;
  const known = Array.isArray(ids) && ids.length ? ids : ALL_SKILLS;
  return known.filter((id) => {
    const station = SKILLS.find((skill) => skill.id === id);
    return Boolean(station && station.locked)
      || ((!agent || agent.includes(id)) && (!scope || scope.includes(id)));
  });
}

/** The first station that owns a tool; connector tools are their own station. */
export function skillForTool(name) {
  const hit = SKILLS.find((skill) => skill.tools.includes(name));
  return hit ? hit.id : '';
}

/**
 * Every skill that offers a tool: the built-in stations first, then any custom
 * skill that lists the same name. One tool may have several owners, which is why
 * `toolAllowed` asks whether ANY of them is on.
 */
export function skillOwners(name, custom = []) {
  const wanted = String(name || '').trim();
  if (!wanted) return [];
  const owners = SKILLS.filter((skill) => skill.tools.includes(wanted)).map((skill) => skill.id);
  for (const skill of Array.isArray(custom) ? custom : []) {
    if (skill && skill.id && Array.isArray(skill.tools) && skill.tools.includes(wanted) && !owners.includes(skill.id)) {
      owners.push(skill.id);
    }
  }
  return owners;
}

/**
 * A tool is on when any skill that offers it is on. With no custom skills every
 * tool has exactly one owner, so this is the old single-station answer; with a
 * custom skill that overlaps a built-in one, either switch grants the tool.
 * A tool nobody offers is not granted.
 */
export function toolAllowed(skills, name, custom = []) {
  const owners = skillOwners(name, custom);
  return owners.some((id) => hasSkill(skills, id));
}

function toolsFor(scope, skills = null, custom = []) {
  // A legacy VM-scope agent has no workspace, so the host file tools stay out of
  // its list; the VM station covers its own files through vm_shell.
  const fileTools = new Set(FILE_TOOLS.map((tool) => tool.function.name));
  const allowed = scope === 'vm' ? TOOLS.filter((tool) => !fileTools.has(tool.function.name)) : TOOLS;
  return allowed.filter((tool) => toolAllowed(skills, tool.function.name, custom));
}

/**
 * The exact tool list one run is offered: the scope's static tools narrowed by
 * the granted skills, connector tools only with the Connections station, the
 * Agent Lives journal tool only when a life prompt is passed (no station
 * needed), and any role tools (the world Architect's create_task) regardless
 * of stations. Exported so the life-run contract can be tested without a
 * model.
 */
export function toolsForRun(scope, skills = null, custom = [], extraTools = [], life = '', roleTools = []) {
  const granted = Array.isArray(skills) ? skills : ALL_SKILLS.slice();
  const connectorTools = hasSkill(granted, 'connectors') && Array.isArray(extraTools) ? extraTools : [];
  const lifeTools = String(life || '').trim() ? [JOURNAL_NOTE_TOOL] : [];
  const worldTools = Array.isArray(roleTools) ? roleTools.filter(Boolean) : [];
  return [...toolsFor(scope, granted, custom), ...connectorTools, ...lifeTools, ...worldTools];
}

function addUsage(total, usage) {
  if (!usage) return total;
  total.prompt_tokens += Number(usage.prompt_tokens || usage.input_tokens || 0);
  total.completion_tokens += Number(usage.completion_tokens || usage.output_tokens || 0);
  total.total_tokens = total.prompt_tokens + total.completion_tokens;
  return total;
}

function describeHttpError(status, text, provider) {
  let detail = '';
  try {
    const j = JSON.parse(text);
    detail = j.error?.message || j.message || j.error || '';
    if (typeof detail === 'object') detail = JSON.stringify(detail);
  } catch {
    detail = text.slice(0, 300);
  }
  if (status === 401 || status === 403) {
    return provider === 'anthropic'
      ? 'Claude rejected the API key. Check it under Models → Claude.'
      : 'The model endpoint rejected the API key (401/403).';
  }
  if (status === 404) return `Model or endpoint not found (404). ${detail}`;
  if (status === 429) return 'The model endpoint is rate-limited (429). Try again shortly.';
  return `Model request failed (${status}). ${detail}`.trim();
}

export async function requestJson(url, { body, headers = {}, provider, timeoutMs = 0 }) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      // A long local chapter edit can write 4k+ tokens in one call. Five
      // minutes cut those runs off mid-sentence, so the default is fifteen.
      signal: AbortSignal.timeout(timeoutMs || Number(process.env.PLATFORM_MODEL_TIMEOUT_MS) || 900000),
    });
  } catch (e) {
    const err = new Error(`Cannot reach the model endpoint at ${url}: ${(e && e.message) || e}`);
    err.network = true;
    throw err;
  }
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(describeHttpError(res.status, text, provider));
    err.status = res.status;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`The model endpoint returned non-JSON: ${text.slice(0, 200)}`);
  }
}

function normalizeCall(call) {
  const name = call?.function?.name || call?.name || 'unknown';
  let args = call?.function?.arguments ?? call?.arguments ?? {};
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args || '{}');
    } catch {
      args = { _raw: args };
    }
  }
  return { name, args: args && typeof args === 'object' ? args : {}, id: call?.id };
}

const EARLIER_SHOT = '(earlier screenshot removed)';
const REFUSED_SHOT = '(screenshot removed: this model does not accept images)';

/**
 * Split a tool result into what may be recorded and serialised, and the picture
 * it carries. A spread would copy the symbol key, so it is taken out by name.
 */
function splitShot(result) {
  if (!result || typeof result !== 'object' || !result[SHOT_IMAGE]) return { result, image: null };
  const { [SHOT_IMAGE]: image, ...plain } = result;
  return { result: plain, image: image.data ? image : null };
}

/**
 * The one picture a transcript may hold. `hold(drop)` replaces the previous one;
 * `drop(text)` must swap that picture's pixels for `text` where it sits.
 */
function shotKeeper(sees) {
  let drop = null;
  return {
    sees,
    get held() {
      return Boolean(drop);
    },
    hold(next) {
      drop?.(EARLIER_SHOT);
      drop = next;
    },
    release(text = EARLIER_SHOT) {
      drop?.(text);
      drop = null;
    },
  };
}

/**
 * One model request with its two possible retries: once without the screenshot
 * if the endpoint refuses it (text-only from then on), and once without the
 * effort setting if that is refused.
 */
async function sendWithRetries({ send, shots, effort, record, model, onImagesRefused }) {
  for (;;) {
    try {
      return await send();
    } catch (e) {
      if (shots.held && [400, 415, 422].includes(e.status)) {
        shots.release(REFUSED_SHOT);
        shots.sees = false;
        onImagesRefused();
        record({ type: 'notice', text: `${model} refused screenshots; continuing without images.` });
      } else if (effort.active && [400, 422].includes(e.status)) {
        effort.active = false;
        record({ type: 'notice', text: `${model} rejected effort "${effort.value}"; using the model default.` });
      } else {
        throw e;
      }
    }
  }
}

async function openAiLoop({ baseUrl, model, key, goal, execute, record, run, maxSteps, systemPrompt, blindPrompt = systemPrompt, sees = false, tools, effort = 'auto' }) {
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: goal },
  ];
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const effortState = { value: effort, active: Boolean(effort) && effort !== 'auto' };
  const shots = shotKeeper(sees);
  const onImagesRefused = () => {
    messages[0].content = blindPrompt;
  };
  const post = (body) =>
    requestJson(`${baseUrl}/chat/completions`, {
      provider: 'local',
      headers: key ? { authorization: `Bearer ${key}` } : {},
      body,
    });

  for (let step = 0; step < maxSteps; step++) {
    if (run.cancelRequested) throw new Cancelled();

    const body = {
      model,
      messages,
      tools,
      tool_choice: 'auto',
      temperature: 0.2,
      stream: false,
    };
    const json = await sendWithRetries({
      shots, effort: effortState, record, model, onImagesRefused,
      send: () => post(effortState.active ? { ...body, reasoning_effort: effort } : body),
    });

    const message = json?.choices?.[0]?.message || {};
    addUsage(usage, json?.usage);
    // Live usage, so a Night Shift leash can stop the run before the loop ends.
    run.usage = { ...usage };
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const text = typeof message.content === 'string' ? message.content.trim() : '';

    if (!calls.length) {
      return { output: text || '(the model returned no text)', usage };
    }

    messages.push({ role: 'assistant', content: message.content ?? '', tool_calls: calls });
    if (text) record({ type: 'thought', text });

    let shot = null;
    for (const rawCall of calls) {
      if (run.cancelRequested) throw new Cancelled();
      const call = normalizeCall(rawCall);
      const { result, image } = splitShot(await execute(call.name, call.args));
      if (image) shot = image;
      record({ type: 'tool', tool: call.name, args: call.args, result, screenshot: result.screenshot });
      messages.push({
        role: 'tool',
        tool_call_id: call.id || `call_${step}`,
        content: JSON.stringify(result).slice(0, 8000),
      });
    }
    // A tool message cannot carry a picture, and nothing may sit between the
    // tool messages of one turn, so the screenshot follows them as a user message.
    if (shot && shots.sees) {
      const message = {
        role: 'user',
        content: [
          { type: 'text', text: `The screen now, as a ${SHOT_SIZE} screenshot:` },
          { type: 'image_url', image_url: { url: `data:${shot.mediaType || 'image/png'};base64,${shot.data}` } },
        ],
      };
      messages.push(message);
      shots.hold((text) => {
        message.content = text;
      });
    }
  }

  throw new Error(`Stopped after ${maxSteps} tool steps without finishing.`);
}

export function nativeRoot(baseUrl) {
  return String(baseUrl || '').replace(/\/$/, '').replace(/\/v1$/i, '');
}

export function isNativeOllama(baseUrl) {
  if (process.env.PLATFORM_OLLAMA_NATIVE === '0') return false;
  if (process.env.PLATFORM_OLLAMA_NATIVE === '1') return true;
  try {
    const url = new URL(baseUrl);
    const local = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
    return local && (url.port === '11434' || (!url.port && url.protocol === 'http:'));
  } catch {
    return false;
  }
}

/** Ollama says what a model can take; the model's name is only the fallback. */
async function ollamaSees(baseUrl, model) {
  try {
    const res = await fetch(`${nativeRoot(baseUrl)}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const json = await res.json();
      if (Array.isArray(json?.capabilities)) return json.capabilities.includes('vision');
    }
  } catch { /* fall through to the name */ }
  return seesImages('local', model);
}

// Base64 is not text to the model: an image is counted as a flat token cost.
const IMAGE_TOKENS = 1500;

function estimateOllamaTokens(messages, tools) {
  let images = 0;
  const json = JSON.stringify({ messages, tools }, (key, value) => {
    if (key === 'images' && Array.isArray(value)) {
      images += value.length;
      return undefined;
    }
    return value;
  });
  return Math.ceil(json.length / 4) + images * IMAGE_TOKENS;
}

async function ollamaLoop({ baseUrl, model, goal, execute, record, run, maxSteps, systemPrompt, blindPrompt = systemPrompt, sees = false, tools, contextTokens, effort = 'auto' }) {
  const root = nativeRoot(baseUrl);
  const ceiling = Math.max(4096, Math.min(131072, Number(contextTokens) || 32768));
  // Start at 8k, not Ollama's 4k default: a system prompt plus tool schemas
  // already needs most of 4k, and the old /v1 path silently truncated there.
  const ladder = [8192, 16384, 32768, 65536, 131072].filter((n) => n <= ceiling);
  if (!ladder.length) ladder.push(ceiling);
  let numCtx = ladder[0] || 4096;
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: goal },
  ];
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const effortState = { value: effort, active: Boolean(effort) && effort !== 'auto' };
  const shots = shotKeeper(sees);
  const onImagesRefused = () => {
    messages[0].content = blindPrompt;
  };

  // A ladder, not one fixed window: small prompts start at 8k (so a 20B model
  // fits on a 16 GB card) and only step up when the transcript actually needs it.
  const fitContext = () => {
    const need = estimateOllamaTokens(messages, tools) + 1024;
    for (const size of ladder) {
      if (size >= need) {
        if (size > numCtx) numCtx = size;
        return;
      }
    }
    numCtx = ceiling;
  };
  fitContext();

  // If a long run (many tool steps) pushes the transcript past the model's
  // real ceiling, Ollama hard-fails the whole request with a 400 instead of
  // truncating. Rather than let that kill the run, evict the oldest
  // tool-exchange pairs first — each is an assistant message with tool_calls
  // plus the 'tool' messages that answered those calls, matched positionally
  // since this loop doesn't send tool_call_id back. The assistant message
  // keeps its tool_calls field (removing it would break the pairing the
  // model expects), only its own content text is blanked.
  const estimateTokens = () => estimateOllamaTokens(messages, tools);
  const evictedExchanges = new WeakSet();
  const trimTranscriptForContext = () => {
    if (estimateTokens() <= ceiling) return;

    const exchanges = [];
    for (let i = 2; i < messages.length; i++) {
      const msg = messages[i];
      if (msg?.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        const toolIndices = [];
        let j = i + 1;
        while (j < messages.length && messages[j]?.role === 'tool') {
          toolIndices.push(j);
          j++;
        }
        exchanges.push({ assistant: msg, toolIndices });
        i = j - 1;
      }
    }

    // Never touch the system/goal messages (handled by starting at index 2
    // above) or the most recent 2 full exchanges, so the model always has
    // recent context to act on.
    const evictable = exchanges.slice(0, Math.max(0, exchanges.length - 2));

    let trimmed = false;
    for (const ex of evictable) {
      if (estimateTokens() <= ceiling) break;
      if (evictedExchanges.has(ex.assistant)) continue;
      evictedExchanges.add(ex.assistant);
      ex.assistant.content = '';
      for (const idx of ex.toolIndices) {
        messages[idx].content = JSON.stringify({ ok: true, note: 'output omitted to stay inside the context window' });
      }
      // The exchange's screenshot, if it still holds the pixels, goes with it.
      if (messages[(ex.toolIndices.at(-1) ?? 0) + 1]?.images) shots.release();
      trimmed = true;
    }

    if (trimmed) {
      record({ type: 'thought', text: 'Trimmed older tool output to stay inside the context window.' });
    }
  };

  for (let step = 0; step < maxSteps; step++) {
    if (run.cancelRequested) throw new Cancelled();
    trimTranscriptForContext();
    fitContext();

    const body = {
      model,
      messages,
      tools,
      stream: false,
      keep_alive: process.env.PLATFORM_OLLAMA_KEEP_ALIVE || '2m',
      // A cap keeps one rambling call from eating the whole run: 8k tokens is
      // several times a 1,300-word scene, so real work never hits it.
      options: { num_ctx: numCtx, temperature: 0.2, num_predict: Number(process.env.PLATFORM_MODEL_MAX_TOKENS) || 8192 },
    };
    const json = await sendWithRetries({
      shots, effort: effortState, record, model, onImagesRefused,
      send: () => requestJson(`${root}/api/chat`, {
        provider: 'local',
        body: effortState.active ? { ...body, think: effort } : body,
      }),
    });

    addUsage(usage, { prompt_tokens: json?.prompt_eval_count, completion_tokens: json?.eval_count });
    run.usage = { ...usage };
    const message = json?.message || {};
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const text = typeof message.content === 'string' ? message.content.trim() : '';

    if (!calls.length) {
      return { output: text || '(the model returned no text)', usage };
    }

    messages.push({ role: 'assistant', content: message.content ?? '', tool_calls: calls });
    if (text) record({ type: 'thought', text });

    let shot = null;
    for (const rawCall of calls) {
      if (run.cancelRequested) throw new Cancelled();
      const call = normalizeCall(rawCall);
      const args = call.name === 'click' && shots.sees ? fromModelPoint(model, call.args) : call.args;
      const { result, image } = splitShot(await execute(call.name, args));
      if (image) shot = image;
      record({ type: 'tool', tool: call.name, args, result, screenshot: result.screenshot });
      messages.push({ role: 'tool', content: JSON.stringify(result).slice(0, 8000) });
    }
    if (shot && shots.sees) {
      const message = { role: 'user', content: `The screen now, as a ${SHOT_SIZE} screenshot:`, images: [shot.data] };
      messages.push(message);
      shots.hold((text) => {
        message.content = text;
        delete message.images;
      });
    }
  }

  throw new Error(`Stopped after ${maxSteps} tool steps without finishing.`);
}

async function anthropicLoop({ baseUrl, model, key, goal, execute, record, run, maxSteps, systemPrompt, blindPrompt = systemPrompt, sees = false, tools, effort = 'auto' }) {
  const messages = [{ role: 'user', content: goal }];
  const anthropicTools = tools.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters,
  }));
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const effortState = { value: effort, active: Boolean(effort) && effort !== 'auto' };
  const shots = shotKeeper(sees);
  let system = systemPrompt;
  const onImagesRefused = () => {
    system = blindPrompt;
  };
  const post = (body) =>
    requestJson(`${baseUrl}/v1/messages`, {
      provider: 'anthropic',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body,
    });

  for (let step = 0; step < maxSteps; step++) {
    if (run.cancelRequested) throw new Cancelled();

    const json = await sendWithRetries({
      shots, effort: effortState, record, model, onImagesRefused,
      send: () => post({
        model,
        max_tokens: 4096,
        system,
        messages,
        tools: anthropicTools,
        tool_choice: { type: 'auto' },
        ...(effortState.active ? { output_config: { effort } } : {}),
      }),
    });

    addUsage(usage, json?.usage);
    run.usage = { ...usage };
    const blocks = Array.isArray(json?.content) ? json.content : [];
    const text = blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    const toolUses = blocks.filter((b) => b.type === 'tool_use');

    messages.push({ role: 'assistant', content: blocks });

    if (!toolUses.length) {
      return { output: text || '(the model returned no text)', usage };
    }
    if (text) record({ type: 'thought', text });

    const results = [];
    let shot = null;
    for (const use of toolUses) {
      if (run.cancelRequested) throw new Cancelled();
      const { result, image } = splitShot(await execute(use.name, use.input || {}));
      record({ type: 'tool', tool: use.name, args: use.input || {}, result, screenshot: result.screenshot });
      const block = {
        type: 'tool_result',
        tool_use_id: use.id,
        content: JSON.stringify(result).slice(0, 8000),
        is_error: result.ok === false,
      };
      if (image) shot = { image, block };
      results.push(block);
    }
    if (shot && shots.sees) {
      const { image, block } = shot;
      block.content = [
        { type: 'text', text: block.content },
        { type: 'image', source: { type: 'base64', media_type: image.mediaType || 'image/png', data: image.data } },
      ];
      shots.hold((text) => {
        block.content[1] = { type: 'text', text };
      });
    }
    messages.push({ role: 'user', content: results });
  }

  throw new Error(`Stopped after ${maxSteps} tool steps without finishing.`);
}

export async function runAgent({
  provider,
  baseUrl,
  model,
  key,
  goal,
  execute,
  record,
  run,
  maxSteps = 12,
  scope = 'vm',
  workspace = null,
  instructions = '',
  contextTokens = 32768,
  effort = 'auto',
  extraTools = [],
  connectorSummary = '',
  memory = '',
  session = '',
  learning = '',
  skills = null,
  customSkills = [],
  style = 'normal',
  life = '',
  soul = '',
  world = '',
  roleTools = [],
}) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  if (!base) throw new Error('No model endpoint configured.');
  if (!model) throw new Error('No model selected for this agent.');
  const custom = Array.isArray(customSkills) ? customSkills.filter((skill) => skill && skill.id) : [];
  // A missing list means every built-in station, exactly as `normalizeSkills()`
  // reads it: a bundle the owner downloaded later stays off until they turn it
  // on, so no legacy or delegate path can inherit it silently.
  const granted = Array.isArray(skills) ? skills : ALL_SKILLS.slice();
  const catalog = [...SKILLS, ...custom];
  const prompt = (vision) => buildSystemPrompt({ scope, workspace, instructions, connectorSummary, memory, session, learning, skills: granted, catalog, style, vision, life, soul, world });
  const blindPrompt = prompt(false);
  const tools = toolsForRun(scope, granted, custom, extraTools, life, roleTools);
  const shared = { baseUrl: base, model, goal, execute, record, run, maxSteps, blindPrompt, tools, effort };
  const withSight = (sees) => ({ ...shared, sees, systemPrompt: sees ? prompt(true) : blindPrompt });

  if (provider === 'anthropic') {
    return anthropicLoop({ ...withSight(true), key });
  }

  if (provider === 'local' && isNativeOllama(base)) {
    try {
      return await ollamaLoop({ ...withSight(await ollamaSees(base, model)), contextTokens });
    } catch (e) {
      // A custom OpenAI-compatible server can live on 11434; fall back once.
      if (e.status === 404 || e.status === 405) return openAiLoop({ ...withSight(seesImages(provider, model)), key });
      throw e;
    }
  }

  return openAiLoop({ ...withSight(seesImages(provider, model)), key });
}

/**
 * One chat turn that may call tools, with no run attached. The workspace
 * coordinator uses this to create task cards while the owner watches the chat:
 * `execute` is the only thing the model can reach, and there is no run state,
 * leash, session, memory or skill gate here. Callers pass an allowlist of tools.
 */
export async function chatToolTurn({
  provider,
  baseUrl,
  model,
  key,
  systemPrompt,
  goal,
  tools = [],
  execute,
  maxSteps = 4,
  contextTokens = 32768,
}) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  if (!base) throw new Error('No model endpoint configured.');
  if (!model) throw new Error('No model selected for this agent.');
  // The loops only read cancelRequested and write usage; a chat has neither.
  const run = { cancelRequested: false, usage: null };
  const record = () => {};
  const shared = { baseUrl: base, model, goal, execute, record, run, maxSteps, systemPrompt, tools, effort: 'auto' };

  if (provider === 'anthropic') {
    return anthropicLoop({ ...shared, key });
  }

  if (provider === 'local' && isNativeOllama(base)) {
    try {
      return await ollamaLoop({ ...shared, contextTokens });
    } catch (e) {
      if (e.status === 404 || e.status === 405) return openAiLoop({ ...shared, key });
      throw e;
    }
  }

  return openAiLoop({ ...shared, key });
}
