/**
 * The plan's machine-read fields — what the engine reads back, and therefore
 * what the plan wizard must ask (zero-touch phase 12, chapter 10 ZTD-11).
 *
 * `scripts/phase-graph.sh` answers questions about a plan through flags, and
 * every flag that READS A PLAN FIELD BACK names a field a plan author must
 * have written: the Repos column, a `- **Size:**` tag, the `**MCP policy:**`
 * line. The skill's Mode 1 elicits all of them one question at a time; the
 * console's own wizard once listed six duties and asked about none of this,
 * so the plans it produced were the ones least able to answer anything.
 *
 * This table is the coupling: `PLAN_FIELDS` maps each such flag to the field
 * it reads and the question the wizard asks for it, `STATE_FLAGS` names the
 * flags that COMPUTE state rather than read a field (with the reason), and
 * `test/agent.test.ts` holds the union of the two to the script's actual flag
 * list — the way `test/skill-sync.test.ts` holds SKILL.md to the capability
 * flags. A flag added to the script without a home here fails the suite; a
 * home that names a flag the script no longer has fails it too.
 */

import { DECISION_KEYS, type DecisionKey } from '../shared/decisions-model.js';
import { ISSUE_MODES } from '../shared/issues-model.js';
import { LAND_POLICIES, GITLINK_POLICIES, CONFLICT_POLICIES } from '../shared/landing-model.js';
import { MESSAGING_WORDS } from '../shared/message-model.js';
import { POLICY_DEFAULTS } from '../shared/policy-model.js';
import { MCP_POLICIES, MODEL_POLICIES } from '../shared/run-lifecycle.js';
import { PERMISSION_MODES } from '../shared/run-settings.js';
import { ISOLATION_DIRECTIVES, WORKTREE_RETENTION } from '../shared/worktree-model.js';

export type PlanField = {
  /** The field's name, as the prompt and the test spell it. */
  field: string;
  /** The `phase-graph.sh` flags that read it back — empty for a console-only read. */
  flags: readonly string[];
  /** Where it is written in the plan. */
  home: string;
  /** The one-line question the wizard asks, default included when there is one. */
  question: string;
};

/**
 * The flags the Accounts field reads back: the plan's line — and, in Pro, a phase's own bullet
 * (`--accounts N`) and the pool policy beside it (`--pool-policy [N]`, one-pool phase 7). The
 * question stays one: the template is held under 10 KB, and the pool is the accounts' question.
 */
const ACCOUNT_FLAGS: string[] = ['--accounts'];

/** Every plan field the engine reads back, in the order the wizard asks them. */
export const PLAN_FIELDS: readonly PlanField[] = Object.freeze([
  { field: 'Repos', flags: ['--repos'], home: '## Phase graph, the Repos column',
    question: 'which repositories each phase touches — its scope; `all` runs alone' },
  { field: 'Depends on', flags: ['--deps', '--dependents', '--ready', '--ready-after'], home: '## Phase graph, the Depends on column',
    question: 'every phase each phase must wait for — a DAG, never a line' },
  { field: 'Size', flags: ['--size'], home: '- **Size:** S|M|L on each phase',
    question: "each phase's weight against the session budget (default M)" },
  // `--model [N]` (one-pool phase 4) reads back the target line and a phase's `- **Model:**`;
  // `--subagent-model [N]` (measured-console phase 6) the side work's model beside it, asked
  // with it — the template is held under 10 KB, and a row of its own would not fit.
  { field: 'Target model', flags: ['--session-plan', '--model', '--subagent-model'], home: '## Session budget, **Target model:** (**Subagent model:**)',
    question: 'the model that will EXECUTE the phases — it sets the budget' },
  { field: 'Gate-check', flags: ['--gated', '--gate-kind', '--gate-status'], home: '*(GATED)* headings with - **Gates:** and - **Gate-check:**',
    question: 'which phases wait on something outside the plan, and who can clear it (default ai)' },
  { field: 'MCP servers', flags: ['--mcp'], home: '**MCP servers (every session):** and - **MCP:**',
    question: 'MCP servers every session needs, and any one phase needs (default none)' },
  { field: 'MCP policy', flags: ['--mcp-policy'], home: `**MCP policy:** ${MCP_POLICIES.join('|')}`,
    question: 'what a phase does when its server will not connect (default continue)' },
  { field: 'Permission mode', flags: ['--permission-mode'], home: `**Permission mode:** ${PERMISSION_MODES.join('|')} and - **Permission mode:**`,
    question: "the mode a phase's session starts in — plan presents first and waits for a person (default the run's, else acceptEdits)" },
  { field: 'Model policy', flags: ['--model-policy'], home: `**Model policy:** ${MODEL_POLICIES.join('|')} and - **Model policy:**`,
    question: 'whether a wall or a ladder rung may change the model — pinned keeps it, or waits (default ladder)' },
  { field: 'Credentials', flags: ['--credentials'], home: '**Credentials:** and - **Credentials:**',
    question: 'the logins the plan needs — gh, claude-login, env:NAME, keychain:SERVICE, file:PATH' },
  { field: 'Credential policy', flags: ['--credential-policy'], home: `**Credential policy:** ${MCP_POLICIES.join('|')}`,
    question: 'whether a missing credential parks a phase at boarding (default continue)' },
  { field: 'Accounts', flags: ACCOUNT_FLAGS, home: '**Accounts:** `id:minHeadroom`',
    question: 'which Claude accounts may spend, each with a headroom floor (default default:0)' },

  { field: 'QA gate', flags: ['--qa-mode'], home: '**QA gate:** on|off and - **QA:** on|off',
    question: 'whether a fresh-context reviewer gates each phase (default off)' },
  { field: 'QA exhausted', flags: ['--qa-exhausted'], home: '**QA exhausted:** waive|halt|<owner>',
    question: 'what happens when the QA rounds run out (default waive; skip when QA is off)' },
  { field: 'Person-check', flags: ['--person-check'], home: '- **Person-check:** allow|halt|<owner>',
    question: 'what a prose §Verification line does — waived, parked at boarding, or asked of whom' },
  { field: 'Wait budget', flags: ['--wait-budget', '--wait-count'], home: '**Wait budget:**, **Wait count:**',
    question: "the longest a phase may stay parked on an external clock, and how many waits (default the console's)" },
  { field: 'Waits on', flags: ['--waits-on'], home: '- **Waits on:** <ref> · <max>',
    question: 'the external clocks a phase is known to wait on, each with its --watch ref' },
  { field: 'Verify timeout', flags: ['--verify-timeout', '--verification-tier'], home: '**Verify timeout:**, **Verification tier:**',
    question: "how long one §Verification command may run (default 3× its longest recent run); impact|full: heavy suites selected to the diff, or as written" },
  { field: 'Wall-clock floor', flags: ['--floor'], home: '- **Wall-clock floor:** <duration>',
    question: "the least wall-clock time a phase takes whatever its Size — a full gates.sh run, a CD wait (default none)" },
  { field: 'Decisions', flags: ['--decisions'], home: '## Decisions',
    question: 'the manifest itself — every row above answered, waived (with the reason) or owned' },
  { field: 'Setup', flags: ['--setup'], home: '**Setup (every phase):** and - **Setup:**',
    question: 'bring-up commands that run before verification and can never fail a phase' },
  { field: 'Checkout', flags: ['--checkout'], home: '- **Checkout:** default',
    question: 'a phase that must stand on the trunk, not the run branch (after a merge)' },
  { field: 'Landing', flags: ['--land'], home: `**Landing:** ${LAND_POLICIES.join('|')} and - **Land:**`,
    question: "what happens to a phase's commits when it settles (default hold — a person merges)" },
  { field: 'Base branch', flags: ['--base-branch'], home: '**Base branch:** origin/HEAD|head|<ref>',
    question: 'what the run branch is cut from (default origin/HEAD — a fresh cut from the remote)' },
  { field: 'Gitlink', flags: ['--gitlink'], home: `**Gitlink:** ${GITLINK_POLICIES.join('|')}`,
    question: 'whether a superproject phase that lands also moves the submodule pointer (default bump)' },
  { field: 'On conflict', flags: ['--conflict-policy'], home: `**Conflicts:** ${CONFLICT_POLICIES.join('|')}`,
    question: 'what a landing that will not merge cleanly does (default halt)' },
  { field: 'Isolation', flags: ['--isolation'], home: `- **Isolation:** ${ISOLATION_DIRECTIVES.join('|')}`,
    question: "whether a phase gets a checkout of its own or uses the run's (default the run's)" },
  { field: 'Clash zones', flags: ['--clash-zones'], home: '**Clash zones:** `path`, `path`',
    question: 'paths two concurrent phases must never both touch, warned about before they do' },
  { field: 'Repo capacity', flags: [], home: '**Capacity:** <n>',
    question: 'how many isolated runs one repository may carry at once (default 3)' },
  { field: 'Worktree retention', flags: [], home: `**Retention:** ${WORKTREE_RETENTION.join('|')}|ttl:<h>`,
    question: "what becomes of a run's worktree when it settles (default keep-on-failure)" },
  { field: 'Messaging', flags: ['--messaging'], home: `**Messaging:** ${MESSAGING_WORDS.join('|')}`,
    question: 'whether sessions of this plan may message each other mid-phase (default on)' },
  { field: 'Issues', flags: ['--issues'], home: `**Issues:** ${ISSUE_MODES.join('|')} and - **Issues:**`,
    question: 'whether a session may open an issue for something outside its phase (default off)' },
  // `--plugins [N]` (measured-console phase 27) reads back the plugin kinds beside the skills,
  // asked with them — the template is held under 10 KB, and a row of its own would not fit.
  { field: 'Skills', flags: ['--skills', '--plugins'], home: '**Skills (every session):**, **Plugins:**',
    question: 'skills every session re-invokes, and plugin kinds it loads (default none)' },
  { field: 'Worktrees', flags: [], home: '- **Worktrees:** on|off',
    question: 'whether disjoint lanes each get their own checkout (default off)' },
  { field: 'Branch', flags: [], home: '**Branch:**',
    question: 'one branch for the whole plan, or the one already checked out (default)' },
]);

/** The flags that compute state rather than read a field, each with its reason. */
export const STATE_FLAGS: Readonly<Record<string, string>> = Object.freeze({
  '--lint': 'validates the plan; reads every field above and authors none',
  '--memory-block': "the board's five buckets, computed from the handoffs",
  // Phase 3 (S8-a): what a DEPENDENT may build on — done AND QA-passed. A
  // reading of the board and the QA table, authored by neither.
  '--verified': 'the done set narrowed to phases whose QA verdict passes — computed, never written',
  '--qa-result': 'a recorded verdict, written by qa-record.sh after a review',
  '--qa-history': 'every recorded round, same source',
  '--landing': 'a recorded landing, written by phase-landing.sh once the work actually moved',
  '--notes': 'composes what a phase is handed by the phases before it — their handoff notes, their deferral rulings and the messages addressed to it',
  '--qa-prompt': "composes the reviewer's brief from the fields above",
  '--boot-prompt': "composes a session's boot prompt from the fields above (Skills reaches a session only through it)",
  '--boot-fanout': "composes a fan-out handoff's shared boot once and each phase's own block — the same prompts, written once (#115)",
  // measured-console phase 2: what a session used to read out of the skill or grep from the plan.
  '--section': "prints a phase's own section, its graph row and the budget lines that bind it — authored as the phase, never asked",
  // measured-console phase 6: two per-phase guards whose defaults are the safe answer, so a
  // plan states one only to lift it for the phase that needs it — never a wizard question.
  '--fast-gate': "a phase's `- **Fast gate:** off` — the Stop hook's fast gate is on unless a phase turns it off, never asked",
  '--may-delete-tests': "a phase's `- **May delete tests:** yes` — the guard's deny stands unless a phase lifts it, never asked",
  // measured-console phase 4: the SessionStart brief, composed like the boot prompt.
  '--brief': "composes the SessionStart brief the presence hook prints from the fields above",
  // steady-console phase 26 (#564): a person's grants, written by gate-approve.sh alone.
  '--gate-delegations': "every grant in the plan's gate-delegations.md with its computed state — written by gate-approve.sh from a person's door, never asked",
  '--help': "the engine's mode list, one line each — reads no plan",
  '--explain': "a lint's paragraph from scripts/lints.env — reads no plan",
  '--plan-status': 'the frontmatter status, written by close-plan.sh, never asked',
  '--closed': 'the predicate over that status',
  // control-tower phase 41: asked once, by the manifest's `human-acts`
  // question (MANIFEST_QUESTIONS below) — not a field of the wizard's own.
  '--human-steps': "the `- **Human step:**` bullets as the step card reads them — asked by the manifest's human-acts question",
  // control-tower phase 106 (#185): the line rides inside §Verification, which
  // the wizard writes for every phase — so it is authored with that block,
  // never asked as a field of its own.
  '--verify-in': "the `**Verify in:**` directory a phase's §Verification runs from — written with that block, which every phase carries",
  // steady-console phase 47 (#699): the `# ci: <check>` marker rides on a
  // §Verification line, so it too is authored with that block.
  '--verify-ci': "each §Verification line that ends `# ci: <check>`, with its check — CI's verdict to take; written with that block, never asked",
  '--out-of-scope': "a phase's `- **Out of scope:**` bullet and its continuation lines — written by the plan's author or an amendment, never asked",
  '--not-yet-specified': "the plan's `## Not yet specified` section — written by the plan's author or an amendment, never asked",
});

/** The question the wizard asks for each manifest key, in `DECISION_KEYS` order. */
export const MANIFEST_QUESTIONS: Readonly<Record<DecisionKey, string>> = Object.freeze({
  'permission.policy': "this plan's ask/deny/allow overlay and autoApprove (also a **Permissions:** line)",
  'permission.destructive': 'publishing and destructive verbs: deny, with named per-phase exceptions (**May publish:**)',
  issues: `whether a session may open an issue it finds outside its phase: ${ISSUE_MODES.join('|')} (**Issues:**)`,
  credentials: 'the logins it needs (**Credentials:**) and whether a missing one parks a phase (**Credential policy:**)',
  accounts: 'which accounts may spend, each with a headroom floor (**Accounts:** `id:min`)',
  mcp: 'the MCP servers, and what a phase does when one will not connect (**MCP policy:**)',
  gates: 'a Gate-check on every *(GATED)* heading, and whether an overdue gate is delegated (a manual gate never is)',
  'verification.person-check': 'allow, halt, or an owner when a §Verification line is prose (- **Person-check:**)',
  'qa.exhausted': 'waive, halt, or an owner when the QA rounds run out (**QA exhausted:**; skip when QA is off)',
  waits: 'each expected external wait, its --watch ref and its maximum (**Wait budget:**, - **Waits on:**)',
  'human-acts': 'steps denied to an agent, each with the ref that proves it landed (- **Human step:** <kind> · <what> · proof: <ref>)',
  ambiguity: 'ruling, ask or halt when the plan did not decide (**When in doubt:**)',
  budgets: 'run, phase and turn ceilings in dollars',
  'resume.on-restart': "continue, hold or ask — the RUN's answer when the console restarts under it",
  'plan-health': 'whether the advisory lints gate this plan',
  stop: 'autonomy, and who is told when the run halts',
  relay: 'off or last-resort, the 60-second default, who is paged',
  announce: 'which categories push, to whom, on which origin',
  'plan-approval': 'what a plan-mode phase does with the plan it presents: hold (a person approves) or continue (the console does)',
});

/** The recommended default the wizard names first for a manifest key, when one ships. */
export function manifestDefault(key: DecisionKey): string | undefined {
  return (POLICY_DEFAULTS as Readonly<Partial<Record<DecisionKey, string>>>)[key];
}

/** Every flag the two tables account for. */
export function accountedFlags(): Set<string> {
  return new Set([...PLAN_FIELDS.flatMap((f) => f.flags), ...Object.keys(STATE_FLAGS)]);
}

/** The manifest keys, in the order the wizard asks them. */
export const MANIFEST_ORDER: readonly DecisionKey[] = DECISION_KEYS;
