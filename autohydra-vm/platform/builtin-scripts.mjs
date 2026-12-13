/**
 * Built-in scripts: shipped with the platform, merged into the catalog by
 * `scripts.mjs`'s `listScripts()`, and read-only from the API — their `code`,
 * `doc`, `runtime` and `scopes` can never be edited or deleted, only switched
 * on or off (that on/off state lives in `settings.builtinScriptEnabled`, keyed
 * by id, not on these records).
 *
 * Each entry has the same shape as a stored user script minus `source`,
 * `enabled` and `originUrl`, which `listScripts()` fills in:
 *   { id, name, doc, runtime, code, scopes, createdAt, updatedAt }
 * `id` must be kebab-case with at least two words (e.g. "queue-pop"), `runtime`
 * one of 'node' | 'bash' | 'cmd', and `scopes` an object with any of
 * `machine` / `workspace` / `vm` set true. See `scripts.mjs`'s `validScript`
 * for the exact shape and limits a script must satisfy, and its header comment
 * for the args-file convention every script's code relies on
 * (`process.argv[2]` / `$1` / `%1` is the path to a JSON file holding `args`).
 *
 * Left empty here on purpose: a follow-up change adds the first entry,
 * `queue-pop`.
 */
export const BUILTIN_SCRIPTS = [];
