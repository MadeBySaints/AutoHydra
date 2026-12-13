/**
 * Built-in office prefabs.
 *
 * A prefab is a template for a whole Office -> Studio(s) -> Department(s) ->
 * Crew(s) -> Agent(s) structure. Applying one creates that structure in one
 * step, optionally staffing crews from existing unemployed agents instead of
 * always hiring fresh ones. Nothing in this file is ever written to the
 * store directly — applying a prefab is what turns it into real office,
 * studio, department, crew and agent records.
 *
 * Keep each prefab modest: this is a quick-start template, not an attempt to
 * model a whole company. One studio, one or two departments, one or two
 * crews per department is plenty. Every `profileId` below must be a real id
 * from `AGENT_PROFILES` in ./profiles.mjs.
 */
export const BUILTIN_PREFABS = [
  {
    id: 'solo-indie-game-studio',
    name: 'Solo Indie Game Studio',
    summary: 'A lean two-agent crew for a single indie game project: one agent builds, one reviews.',
    doc: `# Solo Indie Game Studio

For one person (or one small team) shipping a single indie game and wanting
a tight, low-overhead crew instead of a big org chart. Sets up one studio
with one department and one crew of exactly two agents:

- A **game developer** who builds and fixes the playable game itself —
  gameplay loops, systems, builds, tuning.
- A **code reviewer** who reads every diff before it lands, catching bugs
  and regressions the builder missed.

Deliberately lean: no separate QA, release or ops roles. Add crews later if
the project grows past "one game, one repo, two agents."`,
    category: 'Engineering',
    office: {
      name: 'Indie Game Studio',
      accent: 'cyan',
      studios: [
        {
          name: 'Game Studio',
          departments: [
            {
              name: 'Development',
              crews: [
                {
                  name: 'Build Crew',
                  agents: [
                    { profileId: 'game-developer', count: 1 },
                    { profileId: 'code-reviewer', count: 1 },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    tags: ['indie', 'gamedev', 'solo', 'lean'],
  },
  {
    id: 'content-production-pipeline',
    name: 'Content Production Pipeline',
    summary: 'A research-to-publish pipeline for written and video content, from first draft to platform-native posts.',
    doc: `# Content Production Pipeline

For creators, marketers or small media teams who regularly turn a topic into
published content — a blog post, a video, a round of social posts — and want
the pipeline staffed end to end. Sets up one studio with two departments:

- **Editorial** (Research & Writing crew): a **research analyst** gathers and
  sources the facts, and a **technical writer** turns them into a clear,
  accurate draft.
- **Production** (Media & Distribution crew): a **video editor** cuts and
  captions any video version, and a **social media manager** repurposes the
  finished piece into platform-native posts and a content calendar.

Use the two departments independently — text-only content never has to
touch Production, and a video-first channel can skip straight to it.`,
    category: 'Content & Media',
    office: {
      name: 'Content Studio',
      accent: 'violet',
      studios: [
        {
          name: 'Content Studio',
          departments: [
            {
              name: 'Editorial',
              crews: [
                {
                  name: 'Research & Writing',
                  agents: [
                    { profileId: 'research-analyst', count: 1 },
                    { profileId: 'technical-writer', count: 1 },
                  ],
                },
              ],
            },
            {
              name: 'Production',
              crews: [
                {
                  name: 'Media & Distribution',
                  agents: [
                    { profileId: 'video-editor', count: 1 },
                    { profileId: 'social-media-manager', count: 1 },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    tags: ['content', 'writing', 'video', 'social', 'research'],
  },
  {
    id: 'security-research-ops',
    name: 'Security Research & Ops',
    summary: 'A small security-research setup for hunting leaked credentials and risky configs, with automation to act on the findings.',
    doc: `# Security Research & Ops

For a solo operator or small team running periodic security sweeps —
scanning repos and logs for leaked API keys and credentials, auditing
exposed services and configs — who also want the fixes automated instead of
done by hand each time. Sets up one studio with two departments:

- **Threat Research** (Credential & Config Audit crew): a **security
  auditor** finds secrets, injection points and access gaps and writes them
  up by severity, and a **research analyst** backs findings with sources
  (CVEs, vendor advisories, prior incidents) and helps prioritize them.
- **Automation** (Response Tooling crew): a **DevOps engineer** turns
  recurring findings into scripts and safer configs, and a **system
  administrator** handles the machine-level cleanup — rotating exposed
  credentials, disabling stale accounts, tidying the things the audit
  flagged.

Research and automation are kept as separate crews on purpose: the auditor
only ever reports and proposes, so nothing gets rotated, deleted or disabled
without a human or the Automation crew acting on it deliberately.`,
    category: 'Security & Operations',
    office: {
      name: 'Security Research Office',
      accent: 'ember',
      studios: [
        {
          name: 'Security Operations',
          departments: [
            {
              name: 'Threat Research',
              crews: [
                {
                  name: 'Credential & Config Audit',
                  agents: [
                    { profileId: 'security-auditor', count: 1 },
                    { profileId: 'research-analyst', count: 1 },
                  ],
                },
              ],
            },
            {
              name: 'Automation',
              crews: [
                {
                  name: 'Response Tooling',
                  agents: [
                    { profileId: 'devops-engineer', count: 1 },
                    { profileId: 'system-administrator', count: 1 },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    tags: ['security', 'secrets', 'audit', 'automation', 'ops'],
  },
];
