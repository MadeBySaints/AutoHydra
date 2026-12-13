/**
 * Built-in office prefabs for the Prefabs feature (see platform/prefabs.mjs).
 *
 * Left empty on purpose: this file is a placeholder. A sibling branch is
 * filling it in with the platform's three real built-in prefabs, and will
 * create its own version of this same file from scratch — its content is
 * never seen here, and the two are reconciled by hand at merge time (the
 * same way a conflict on `BUILTIN_SCRIPTS`/`queue-pop` was reconciled once
 * already for the Scripts feature).
 *
 * This doc comment is the contract that sibling branch builds against, so it
 * is worth being exact: every entry in `BUILTIN_PREFABS` must be an object of
 * this shape, and must pass `validPrefab` (./prefabs.mjs) once it does
 * (nothing here validates this array on its own — same as `BUILTIN_SCRIPTS`).
 *
 * One prefab:
 * ```js
 * {
 *   id,          // kebab-case, at least two words, e.g. "indie-game-studio"
 *   name,        // display name
 *   summary,     // one sentence
 *   doc,         // markdown: what kind of project this fits, and what it
 *                // sets up — read by a human before they apply it
 *   category,    // a display grouping, like a script's or profile's `category`
 *   office: {
 *     name,      // the new office's name when this prefab creates one
 *     accent,    // must be one of OFFICE_ACCENTS: 'cyan' | 'violet' | 'ember' | 'moss' | 'slate'
 *     studios: [
 *       {
 *         name,              // a studio (the owner's "workspace") inside the office
 *         departments: [
 *           {
 *             name,          // a team inside that studio
 *             crews: [
 *               {
 *                 name,      // a small group inside that department
 *                 agents: [
 *                   { profileId, count },
 *                   // `profileId` must reference a real id from allProfiles()
 *                   // (a built-in profile from profiles.mjs, or one the
 *                   // owner already downloaded from the profile library) —
 *                   // `applyPrefab` throws if it does not exist at apply
 *                   // time. `count` is how many agents to seat in this crew
 *                   // from that one profile (>= 1).
 *                 ],
 *               },
 *             ],
 *           },
 *         ],
 *       },
 *     ],
 *   },
 *   tags: [...],  // lowercase, up to 6
 * }
 * ```
 *
 * `id`, `name`, `office.name`, every studio/department/crew `name`, and every
 * `profileId` are the fields `applyPrefab` actually reads; everything else
 * (`summary`, `doc`, `category`, `tags`) is display-only, for the Prefabs
 * catalog page. A prefab with no studios, or a crew with no agents, is valid
 * but pointless — `validPrefab` does not require either to be non-empty.
 */
export const BUILTIN_PREFABS = [];
