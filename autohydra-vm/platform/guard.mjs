/**
 * Danger policy: which actions are worth stopping the owner's day for.
 *
 * The owner asked for a brake on data that cannot be undone — money, databases,
 * credentials, the machine itself. This module is one table and one pure
 * function: `classifyAction()` tags an action with a risk category, and the
 * executor turns that tag into an approval prompt (`risk` and `riskLabel` on the
 * run's `pendingApproval`). It never grants anything: no rule here can make an
 * action run without the approval it already needed, machine-scope shell and
 * writes are approved either way, and a refused or timed-out approval still
 * denies the action.
 *
 * Patterns are deliberately narrow — real client and provider names, and
 * destructive SQL — because a false positive only costs one prompt while a false
 * negative is a silent write to a production table.
 */

const PAYMENT =
  /(^|[^a-z])(stripe|paypal|braintree|adyen|square|paddle|checkout|charge|charges|refund|refunds|invoice|invoices|payout|payouts|payment|payments|billing|subscription|subscriptions|credit_?card|card_number)([^a-z]|$)/i;

const DATABASE =
  /(^|[^a-z])(postgres|postgresql|psql|mysql|mariadb|mongo|mongodb|redis|sqlite|sql|database|databases|supabase|planetscale|neon|bigquery|redshift|dynamodb|prisma|migrate|migration)([^a-z]|$)/i;

const SECRETS =
  /(^|[^a-z])(secret|secrets|vault|token|tokens|password|passwords|credential|credentials|api_?key|private_?key)([^a-z]|$)/i;

const SYSTEM =
  /(^|[^a-z])(shutdown|reboot|mkfs|diskpart|format-volume|bcdedit|netsh\s+advfirewall|reg\s+delete)([^a-z]|$)/i;

// Destructive SQL is a database action wherever it appears, including inside a
// shell command or a file a connector would send.
const DESTRUCTIVE_SQL =
  /\b(drop\s+(table|database|schema|index)|truncate\s+table|delete\s+from|alter\s+table|update\s+\w+\s+set)\b/i;

function textOf(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

/**
 * The risk category of one action, or '' when it is ordinary work.
 *
 * `tool` is the tool name, `label` the connection or service it belongs to, and
 * `args` what it was called with; command and path carry the most signal.
 */
export function classifyAction({ tool = '', args = {}, label = '' } = {}) {
  const named = String(tool || '') + ' ' + String(label || '');
  const body = [textOf(args && args.command), textOf(args && args.path), textOf(args && args.message)].join(' ');

  if (DESTRUCTIVE_SQL.test(body)) return 'database';
  if (PAYMENT.test(named) || PAYMENT.test(body)) return 'payment';
  if (DATABASE.test(named) || DATABASE.test(body)) return 'database';
  if (SECRETS.test(named)) return 'secrets';
  if (SYSTEM.test(body)) return 'system';
  return '';
}

/** One sentence the owner can act on, shown with the approval prompt. */
export function riskLabel(risk) {
  if (risk === 'payment') return 'This touches payment or billing data.';
  if (risk === 'database') return 'This changes database data or schema.';
  if (risk === 'secrets') return 'This touches credentials or secrets.';
  if (risk === 'system') return 'This changes this computer itself.';
  return '';
}
