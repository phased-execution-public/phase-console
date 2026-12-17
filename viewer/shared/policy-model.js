/**
 * THE POLICY TABLE — Tier 1 of the zero-touch design (sep-review chapter 13
 * §1.3; ZTD-10, QRL-3): every class of intervention the console used to ask a
 * person about, named once, tied to the manifest row that answers it, with the
 * shipped default and the journal line that records the ruling.
 *
 * The audit counted 494 mid-run asks and found that two thirds of them had no
 * NAME — an `Errand` was `{need, how, tried}`, prose, so an operator could not
 * say "never ask me about X; do Y" because X did not exist. This file gives X
 * a name (`POLICY_CLASSES`), a key in the decision manifest
 * (`decisions-model.js` `DECISION_KEYS`), an answer vocabulary per key
 * (`DECISION_ANSWERS`) and a shipped answer where the operator chose one
 * (`POLICY_DEFAULTS`, operator decision 11 of the zero-touch-console plan):
 * `gates: delegated` · `qa.exhausted: waive` · `resume.on-restart: continue` ·
 * `ambiguity: ruling`.
 *
 * Three consumers, one source:
 *   - `server/runner/ladder.ts` — every `ASKS` entry carries the `decisionKey`
 *     of the class its situation belongs to, and `errandFor` refuses to write
 *     an ask whose class resolved to an AUTOMATIC answer: the caller journals
 *     `phase.policy-answered {decisionKey, answer, source}` instead. The
 *     `unknown-block` row is PINNED — a block whose key the manifest lacks is a
 *     defect report and always writes an errand.
 *   - `server/prelude.ts` — synthesises the manifest rows a plan did not write
 *     (`answered` from a default, `run` from the launch form), and refuses a
 *     start on a `MANIFEST_BLOCKING` row still `outstanding`.
 *   - the policy editor (phase 12) — the 18 rows, their key, the shipped
 *     default, this console's override (`prefs.policy[key]`) and the plan's row.
 *
 * Resolution order, per the plan: the plan's `## Decisions` row → this
 * console's `policy.<key>` preference → `POLICY_DEFAULTS`. The RUN's own
 * answer outranks plan, console and default for the keys the launch form asks
 * (`resume.on-restart`, `relay`, `accounts`): the plan row is what the form
 * defaults from, not what overrules the person who pressed Launch.
 *
 * Counts here are written in digits on purpose — `test/docs-parity.test.ts`
 * holds every spelled-out count in `shared/*.js` to a list, and these lists
 * are asserted by `test/policy-model.test.ts` directly.
 */

import { DECISION_KEYS } from './decisions-model.js';
import { ISSUE_MODES } from './issue-modes.js';
import { MCP_POLICIES } from './run-lifecycle.js';
import { RELAY_MODES } from './run-settings.js';

/** @typedef {import('./decisions-model.js').DecisionKey} DecisionKey */

/**
 * The 18 intervention classes — chapter 13 §1.3's rows, in its order. The id
 * is what the editor, the journal and the tests name a row by; the situations
 * it governs are listed on `POLICY_TABLE`.
 */
export const POLICY_CLASSES = Object.freeze(
  /** @type {const} */ ([
    'tool-ask',
    'carve-out',
    'verification-prose',
    'manual-gate',
    'credential-block',
    'permission-block',
    'protected-path-block',
    'run-request',
    'gate-block',
    'external-block',
    'lock-block',
    'unknown-block',
    'entitlement-wall',
    'resource-wall',
    'resume-on-restart',
    'qa-exhausted',
    'plan-health',
    'mcp-sign-in',
    'ambiguity',
    'human-only',
  ]),
);

/** @typedef {(typeof POLICY_CLASSES)[number]} PolicyClass */

/**
 * Where a resolved answer came from. `console` is this instance's
 * `policy.<key>` preference; the other 3 words mean what they mean on a
 * manifest row (`decisions-model.js` `DECISION_SOURCES` — `ruling` never
 * resolves a live answer, a promoted ruling becomes a `plan` row first).
 */
export const POLICY_SOURCES = Object.freeze(/** @type {const} */ (['run', 'plan', 'console', 'default']));

/** @typedef {(typeof POLICY_SOURCES)[number]} PolicySource */

/**
 * The 2 keys whose answer may be a person's NAME besides the closed words
 * (`waive|halt|<owner>`, `allow|halt|<owner>` — `references/plan-format.md`).
 */
export const OWNER_KEYS = Object.freeze(/** @type {const} */ (['qa.exhausted', 'verification.person-check']));

/** What an `<owner>` word may look like: a handle, an email, a team slug. */
export const OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9._@/-]{0,63}$/;

/**
 * The closed answer vocabulary per manifest key — `null` where the value is
 * free text the console reads but never enumerates (a permission overlay, a
 * list of human acts, ceilings, notification categories). The words are the
 * ones the plan format already documents; `credentials` and `mcp` answer with
 * the policy vocabulary the MCP preflight has always used, imported by identity.
 * @type {Readonly<Record<DecisionKey, readonly string[] | null>>}
 */
export const DECISION_ANSWERS = Object.freeze({
  'permission.policy': null,
  'permission.destructive': null,
  // The plan's `**Issues:**` line, from `shared/issues-model.js` — a closed
  // vocabulary, unlike its neighbour, because "may a session open an issue"
  // has three answers and not a paragraph of them.
  issues: ISSUE_MODES,
  credentials: MCP_POLICIES,
  accounts: null,
  mcp: MCP_POLICIES,
  gates: Object.freeze(['delegated', 'operator']),
  'verification.person-check': Object.freeze(['allow', 'halt']),
  'qa.exhausted': Object.freeze(['waive', 'halt']),
  waits: Object.freeze(['window', 'refuse']),
  'human-acts': null,
  ambiguity: Object.freeze(['ruling', 'ask', 'halt']),
  budgets: null,
  'resume.on-restart': Object.freeze(['continue', 'hold', 'ask']),
  'plan-health': null,
  stop: null,
  relay: RELAY_MODES,
  announce: null,
  'plan-approval': Object.freeze(['hold', 'continue']),
});

/**
 * The shipped answers. The first 4 are the operator's (decision 11); the rest
 * are what the console did before it had a name for the class, written down
 * so a prelude row synthesised from silence says where its answer came from.
 * `verification.person-check: operator` is today's card — a prose check is
 * asked of the operator, not waived and not halted, until a plan says
 * otherwise. `credentials: continue` mirrors `mcp`: a missing credential is
 * reported and the phase runs, until a plan says `require`.
 * @type {Readonly<Partial<Record<DecisionKey, string>>>}
 */
export const POLICY_DEFAULTS = Object.freeze({
  gates: 'delegated',
  'qa.exhausted': 'waive',
  'resume.on-restart': 'continue',
  ambiguity: 'ruling',
  'verification.person-check': 'operator',
  credentials: 'continue',
  mcp: 'continue',
  relay: 'off',
  waits: 'window',
  // Nothing was ever filed before there was a word for it, so `off` is not a
  // policy choice here — it is the behaviour every existing plan already has.
  issues: 'off',
  // A plan a session presents is held for a person unless the plan says
  // otherwise (control-tower phase 11, #34) — the one answer that lets a
  // plan-mode phase mean what its author wrote.
  'plan-approval': 'hold',
});

/**
 * The rows a run must not start on while `outstanding` — the plan template's
 * `blocking: yes` set (`templates/plan.md`), so a plan written from the
 * template and a plan that never wrote the section agree on what blocks.
 */
export const MANIFEST_BLOCKING = Object.freeze(
  /** @type {const} */ ([
    'permission.policy',
    'permission.destructive',
    'credentials',
    'accounts',
    'human-acts',
    'relay',
  ]),
);

/**
 * @typedef {object} PolicyRow
 * @property {PolicyClass} class
 * @property {DecisionKey} decisionKey   the manifest row that answers this class
 * @property {string} journal            the event that records the ruling when
 *                                       the console answers by policy
 * @property {readonly (string | readonly [string, DecisionKey])[]} situations
 *   the `ASKS` keys (`shared/situation-model.js` `id[:sub]`) this class
 *   governs; a tuple names a situation whose errand carries a DIFFERENT key
 *   than the class's (the budget wall inside the resource walls, the
 *   ladder-exhausted phases inside plan health)
 * @property {readonly string[]} automatic
 *   the answers under which no person is needed — `errandFor` writes no ask
 *   and the caller journals `phase.policy-answered`
 * @property {boolean} [pinned]          never suppressed, whatever the answer
 * @property {string} blurb              one line for the editor
 */

/**
 * The table. Order is the audit's; `situations` covers every `ASKS` key of
 * `server/runner/ladder.ts` exactly once (`test/policy-model.test.ts` walks
 * `SITUATIONS × SUB_KINDS` and the table together).
 * @type {readonly PolicyRow[]}
 */
export const POLICY_TABLE = Object.freeze([
  {
    class: 'tool-ask',
    decisionKey: 'permission.policy',
    journal: 'phase.tool-denied',
    situations: [],
    automatic: [],
    blurb:
      "A tool call the profile would ask about: the plan's rule, else the profile's, else deny and continue.",
  },
  {
    class: 'carve-out',
    decisionKey: 'permission.destructive',
    journal: 'phase.tool-denied',
    // The other outward write (one-pool phase 14, #349): a session blocked on
    // what the run may file, label or comment — its errand carries `issues`.
    situations: [['blocked-declared:issues', 'issues']],
    automatic: [],
    blurb:
      'git push, gh pr create and gh pr merge: a card for a person that auto-grant never answers — unless this row names the command, or the branch pushed, for the running phase, and then the grant is announced. A push the row allows in another shape is refused at once, naming the bare form. A session blocked on what it may file on an issue asks the issues row, as an errand.',
  },
  {
    class: 'verification-prose',
    decisionKey: 'verification.person-check',
    journal: 'phase.verify-waived',
    situations: [],
    automatic: ['allow'],
    blurb:
      'A §Verification fragment written as prose: allow (waived by policy), halt at boarding, or ask the owner.',
  },
  {
    class: 'manual-gate',
    decisionKey: 'gates',
    journal: 'phase.gate-delegated',
    situations: ['gated-manual'],
    automatic: [],
    blurb:
      "A manual gate is a person's: never delegated, approved only from the Gate card or their own terminal. The gates row delegates only an overdue deadline, to the session that can evidence it.",
  },
  {
    class: 'credential-block',
    decisionKey: 'credentials',
    journal: 'phase.credential-preflight',
    situations: ['blocked-declared:credential'],
    automatic: [],
    blurb:
      'A credential the plan named: require refuses the phase at boarding, continue runs it and reports the gap.',
  },
  {
    class: 'permission-block',
    decisionKey: 'permission.policy',
    journal: 'phase.widen-decided',
    situations: ['blocked-declared:permission'],
    automatic: [],
    blurb: 'A session blocked by a permission rule: one rung, widen the rule, offered as a card.',
  },
  {
    class: 'protected-path-block',
    decisionKey: 'human-acts',
    journal: 'phase.errand',
    // The acts a plan keeps for a person joined the edit the CLI keeps for one
    // (control-tower phase 53, #54): one row, the same manifest key.
    situations: ['blocked-declared:protected-path', 'blocked-declared:human-acts'],
    automatic: [],
    blurb:
      "An edit the CLI's own wall reserves for an interactive session, or an act the plan keeps for a person: " +
      'always a person\'s, as an errand naming the act — or handed to the session with "Delegate to the session".',
  },
  {
    class: 'run-request',
    decisionKey: 'stop',
    journal: 'run.run-requested',
    situations: ['blocked-declared:run'],
    automatic: [],
    blurb:
      'A phase asked for an act only the run can take — relaunch isolated, switch account, raise the budget, stop, hold: ' +
      'the supervisor takes it (Pro) or one approval per run and act asks a person (Free); never a permission item.',
  },
  {
    class: 'gate-block',
    decisionKey: 'gates',
    journal: 'phase.gated',
    situations: ['blocked-declared:gate'],
    automatic: [],
    blurb:
      'A session waiting on an approval: the manifest gates row; an undeclared gate is a lint failure, not an ask.',
  },
  {
    class: 'external-block',
    decisionKey: 'waits',
    journal: 'phase.waiting',
    situations: ['blocked-declared:external', 'waiting-external'],
    automatic: [],
    blurb:
      "An external clock: the waits row's window, the cap told to the session; no watch ref means refused.",
  },
  {
    class: 'lock-block',
    decisionKey: 'waits',
    journal: 'phase.queued',
    situations: ['blocked-declared:lock', 'foreign-live', 'foreign-stale'],
    automatic: ['window'],
    blurb: 'A peer holds the scope: queue behind it and name it; never force-release a live session.',
  },
  {
    class: 'unknown-block',
    decisionKey: 'ambiguity',
    journal: 'phase.errand',
    situations: ['blocked-declared', 'blocked-declared:unknown'],
    automatic: [],
    pinned: true,
    blurb: 'A block whose key the manifest lacks: always an errand, as a defect report.',
  },
  {
    class: 'entitlement-wall',
    decisionKey: 'accounts',
    journal: 'run.account-retired',
    // The identity park was a `resource-wall:auth` errand until it became its
    // own situation (steady-console phase 5): the same row governs it.
    situations: ['resource-wall:auth', 'identity-changed'],
    automatic: [],
    blurb:
      'An organisation refuses the account: retire it for the run, switch by rank, break the circuit by orgId. ' +
      "A login that now answers somebody else is a person's choice of the two ways on.",
  },
  {
    class: 'resource-wall',
    decisionKey: 'accounts',
    journal: 'phase.live-wall',
    situations: [
      'resource-wall',
      'resource-wall:usage',
      'resource-wall:model',
      ['resource-wall:budget', 'budgets'],
    ],
    automatic: [],
    blurb:
      "A usage or budget wall: the accounts row's onLimit and the budgets row's ceilings; never a third none.",
  },
  {
    class: 'resume-on-restart',
    decisionKey: 'resume.on-restart',
    journal: 'phase.resume-automatic',
    situations: [],
    automatic: ['continue'],
    blurb: "A console restart stopped the run: the run's own answer — continue, hold, or ask.",
  },
  {
    class: 'qa-exhausted',
    decisionKey: 'qa.exhausted',
    journal: 'phase.qa-waived',
    situations: ['qa-failed', 'qa-pending'],
    automatic: ['waive'],
    blurb: 'The QA round budget is spent: waive naming the policy, halt, or hand the verdict to the owner.',
  },
  {
    class: 'plan-health',
    decisionKey: 'plan-health',
    journal: 'phase.rung',
    situations: [
      'plan-broken',
      'verify-red',
      // Phase 62's re-opened red (a complete handoff over a red final
      // verification) raises its own ask; it is the same plan-health question.
      'verify-red:reopened',
      'done-unrecorded',
      'superseded',
      'unknown',
      'never-started:refusal',
      'never-started:skill-missing',
      ['work-in-progress', 'budgets'],
      ['never-started', 'budgets'],
      ['never-started:sleep', 'budgets'],
      ['spawn-sdk-failed', 'budgets'],
    ],
    automatic: [],
    blurb: 'The plan or the phase cannot progress: the repair rungs first; a red lint refuses the boarding.',
  },
  {
    class: 'mcp-sign-in',
    decisionKey: 'mcp',
    journal: 'phase.mcp',
    situations: ['mcp-unavailable'],
    automatic: [],
    blurb: 'An MCP server will not connect: continue without it, or require it and park — as built.',
  },
  {
    class: 'ambiguity',
    decisionKey: 'ambiguity',
    journal: 'phase.ruling',
    situations: [],
    automatic: ['ruling'],
    blurb: 'The plan did not decide: record a ruling and continue, ask, or halt.',
  },
  {
    class: 'human-only',
    decisionKey: 'stop',
    journal: 'run.stop-requested',
    situations: [],
    automatic: [],
    blurb:
      "Stop, ask/steer and a foreign session's prompt are a person's; what the console owes them is a record.",
  },
]);

/** @type {Map<string, { row: PolicyRow; decisionKey: DecisionKey }>} */
const BY_SITUATION = new Map();
for (const row of POLICY_TABLE) {
  for (const entry of row.situations) {
    const [situation, key] = typeof entry === 'string' ? [entry, row.decisionKey] : entry;
    BY_SITUATION.set(situation, { row, decisionKey: key });
  }
}

/**
 * The class row governing a situation — the exact `id:sub` key first, then the
 * bare id, then `unknown-block`'s neighbour for anything the table never met
 * (a situation the classifier learns later files as plan health, the row that
 * says "a person reads the evidence").
 * @param {string} situationKey
 * @returns {{ row: PolicyRow; decisionKey: DecisionKey }}
 */
export function policyRowOf(situationKey) {
  const exact = BY_SITUATION.get(situationKey);
  if (exact) return exact;
  const head = situationKey.split(':')[0];
  const byHead = BY_SITUATION.get(head);
  if (byHead) return byHead;
  const fallback = POLICY_TABLE.find((r) => r.class === 'plan-health');
  return { row: /** @type {PolicyRow} */ (fallback), decisionKey: 'plan-health' };
}

/**
 * The manifest key an errand for `situationKey` carries.
 * @param {string} situationKey
 * @returns {DecisionKey}
 */
export function decisionKeyOfSituation(situationKey) {
  return policyRowOf(situationKey).decisionKey;
}

/**
 * Does `answer` mean "no person needed" for this situation's class? A pinned
 * row answers no whatever the word.
 * @param {string} situationKey
 * @param {string | null | undefined} answer
 */
export function isAutomaticAnswer(situationKey, answer) {
  if (!answer) return false;
  const { row } = policyRowOf(situationKey);
  if (row.pinned) return false;
  return row.automatic.includes(answer);
}

/**
 * Is `word` a legal answer for `key` — one of its closed words, or (for the 2
 * owner keys) a name?
 * @param {DecisionKey} key
 * @param {unknown} word
 * @returns {boolean}
 */
export function isAnswerWord(key, word) {
  if (typeof word !== 'string' || !word) return false;
  const words = DECISION_ANSWERS[key];
  if (words === null) return word.length <= 200;
  if (words.includes(word)) return true;
  return /** @type {readonly string[]} */ (OWNER_KEYS).includes(key) && OWNER_RE.test(word);
}

/**
 * The answer a manifest row's VALUE states, or `null` when it states none.
 *
 * A closed key answers with the first of its words found in the value
 * (backticks and bold stripped, so `` `require` `` and `**waive**` both read);
 * an owner key whose whole value is ONE name answers with that name; a
 * free-text key answers with the trimmed value. "n/a — QA off" answers nothing
 * for `qa.exhausted`: 4 tokens, no member, so the next source decides.
 * @param {DecisionKey} key
 * @param {string | null | undefined} value
 * @returns {string | null}
 */
export function answerOf(key, value) {
  if (typeof value !== 'string') return null;
  const plain = value.replace(/[*`]/g, '').trim();
  if (!plain) return null;
  const words = DECISION_ANSWERS[key];
  if (words === null) return plain.slice(0, 200);
  const tokens = plain.split(/[^A-Za-z0-9._@/-]+/).filter(Boolean);
  const found = tokens.find((t) => words.includes(t));
  if (found) return found;
  if (
    /** @type {readonly string[]} */ (OWNER_KEYS).includes(key) &&
    tokens.length === 1 &&
    OWNER_RE.test(tokens[0])
  ) {
    return tokens[0];
  }
  return null;
}

/**
 * @typedef {object} ResolvedPolicy
 * @property {DecisionKey} decisionKey
 * @property {string} answer
 * @property {PolicySource} source
 */

/**
 * @typedef {object} PolicyInputs
 * @property {readonly { key: string; state: string; value: string }[]} [plan]
 *   the manifest rows as merged (`--decisions`): only an `answered` row counts
 * @property {{ policy?: Readonly<Record<string, unknown>> | null; delegateHumanGates?: unknown } | null} [prefs]
 *   this console's preferences — `policy.<key>`, and the one legacy switch
 *   that IS the `gates` answer (`delegateHumanGates`)
 * @property {{ resumeOnRestart?: boolean | null; relay?: string | null } | null} [run]
 *   the run's own answers, which outrank everything for their keys
 */

/**
 * The answer in force for `key`: run → plan → console → shipped default →
 * `null` (nothing anywhere says).
 * @param {DecisionKey} key
 * @param {PolicyInputs} inputs
 * @returns {ResolvedPolicy | null}
 */
export function resolvePolicy(key, inputs = {}) {
  const run = inputs.run ?? null;
  if (run) {
    if (key === 'resume.on-restart' && typeof run.resumeOnRestart === 'boolean') {
      return { decisionKey: key, answer: run.resumeOnRestart ? 'continue' : 'hold', source: 'run' };
    }
    if (key === 'relay' && typeof run.relay === 'string' && isAnswerWord(key, run.relay)) {
      return { decisionKey: key, answer: run.relay, source: 'run' };
    }
  }
  const row = (inputs.plan ?? []).find((r) => r.key === key && r.state === 'answered');
  const fromPlan = row ? answerOf(key, row.value) : null;
  if (fromPlan) return { decisionKey: key, answer: fromPlan, source: 'plan' };
  const prefs = inputs.prefs ?? null;
  const pref = prefs?.policy?.[key];
  if (isAnswerWord(key, pref))
    return { decisionKey: key, answer: /** @type {string} */ (pref), source: 'console' };
  if (key === 'gates' && typeof prefs?.delegateHumanGates === 'boolean') {
    return {
      decisionKey: key,
      answer: prefs.delegateHumanGates ? 'delegated' : 'operator',
      source: 'console',
    };
  }
  const shipped = POLICY_DEFAULTS[key];
  if (shipped) return { decisionKey: key, answer: shipped, source: 'default' };
  return null;
}

/**
 * A console's `policy` preference, coerced: unknown keys and words dropped,
 * owner names kept for the owner keys, nothing else invented. A free-text key
 * (`DECISION_ANSWERS[key] === null`) holds ONE LINE of at most 200 characters
 * since phase 12 — the policy editor answers every row, and the prelude shows
 * the console's line as the row's value (source `console`) where the plan is
 * silent; nothing enacts a line of prose, it is the answer in force by name.
 * @param {unknown} value
 * @returns {Partial<Record<DecisionKey, string>>}
 */
export function sanitisePolicyPrefs(value) {
  /** @type {Partial<Record<DecisionKey, string>>} */
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const key of DECISION_KEYS) {
    const word = /** @type {Record<string, unknown>} */ (value)[key];
    if (!isAnswerWord(key, word)) continue;
    if (DECISION_ANSWERS[key] === null && /[\r\n]/.test(/** @type {string} */ (word))) continue;
    out[key] = /** @type {string} */ (word).trim();
    if (!out[key]) delete out[key];
  }
  return out;
}

/**
 * One command a `permission.destructive` value names as an EXCEPTION, and the
 * phases it is named for (control-tower phase 107, #205).
 *
 * `rule` is the Bash rule the token reads as (`` `gh pr create` `` →
 * `Bash(gh pr create:*)`; a whole rule `` `Bash(…)` `` reads as itself);
 * `verb` is the token's leading words before its first option and `options`
 * the option words it names (`gh pr merge --squash --delete-branch` → verb
 * `gh pr merge`, options `--squash --delete-branch`) — a call is the named
 * command when it starts with the verb and carries every named option.
 * `phases` is null for every phase; `sets` are the NAMED phase sets the clause
 * wrote beside (or instead of) numbers — `the release phases` — which only a
 * caller that knows the plan can resolve (`exceptionPhases`, `ctx.releasePhases`).
 * @typedef {object} DestructiveException
 * @property {string} rule
 * @property {string[]} verb
 * @property {string[]} options
 * @property {number[] | null} phases
 * @property {string[]} sets
 * @property {{ phases: number[]; sets: string[] }} [except]  what the clause refused beside its grant (#275)
 */

/**
 * The phases a clause is qualified for, as written: the numbers, and the named
 * sets. `phases: null` with no set is every phase; `except`, the phases and
 * sets its refusal names, which `exceptionPhases` takes away (#275).
 * @typedef {object} PhaseScope
 * @property {number[] | null} phases
 * @property {string[]} sets
 * @property {{ phases: number[]; sets: string[] }} [except]
 */

/**
 * The phases named per clause — numbers and sets both; `null` is every phase.
 * @typedef {object} ExceptionContext
 * @property {number | null} [phase]
 * @property {readonly number[] | null} [releasePhases]  the plan's release phases (`releasePhasesOf`), when the caller knows them
 */

/**
 * The commands a `permission.destructive` value names as EXCEPTIONS, each with
 * its phases — what lets the console answer a publishing ask the carve-out pins
 * for a person (zero-touch-console phase 13, TRS-4; control-tower phase 107,
 * #205).
 *
 * The value is prose, and the one mistake that matters is reading a refusal as
 * a permission, so the grammar is narrow. A list of exceptions is OPENED by:
 *
 *   - the word `allow` at the start of a clause or right after a comma
 *     ("deny; allow `Bash(gh pr create:*)`", "deny, allow `gh pr create`") —
 *     every backticked token up to the clause's end (`;` or `.`);
 *   - or "with these allow rows:" / "the following allow rows:" (`allowed`,
 *     `commands` and `exceptions` read alike) — the tokens after the colon.
 *
 * A list opened that way CONTINUES across `;` into each following clause that
 * begins with a phase qualifier — `Phase 1 —`, `Phases 4/17/22 —`,
 * `Phases 4, 17 and 22:`, `every phase —`, `the release phases —` — and has no
 * negation in it; a `.` or a clause without one ends it. A clause's phases are
 * its leading qualifier, else EVERY list written in it ("in phases 4 and 17",
 * "— phase 74 ONLY", "in the release phases and in Phases 13, 15 and 21" — the
 * union, not the first), else every phase. `the release phases` is a NAMED SET:
 * the entry records it in `sets`, and `exceptionPhases` resolves it from the
 * plan (`ctx.releasePhases`) — unresolved, it names nothing, so an unreadable
 * qualifier narrows a grant and never widens one (issues-sweep-hub-tb-hz
 * Phase 30, 2026-10-06: "in the release phases and in Phases 13, 15, 16, 21,
 * 33, 40 and 41" read as the seven numbers alone, and every release phase's
 * `gh pr create` went to a person's card). So ai-builder-v7's row — "deny, with these allow rows:
 * Phase 1 — `gh label create`, `gh issue create`; Phases 4/17/22 — `gh pr
 * create`, `gh pr merge --squash --delete-branch`, …; every phase — `git
 * push` of `pe/ai-builder-v7` …" — names `gh pr create` for phases 4, 17 and
 * 22 alone, and "deny — the wall does not allow `git push`" names nothing.
 *
 * In a list read past the classic opener, a `git push` token is never a whole
 * rule: the branches such a clause pushes are `destructivePushBranches`'s to
 * read, and reading the verb as `Bash(git push:*)` would let it push anywhere.
 * Nor is a token that does not begin with a command name (a branch, a path).
 * @param {string | null | undefined} value
 * @returns {DestructiveException[]}
 */
export function destructiveCommandExceptions(value) {
  if (typeof value !== 'string' || !value) return [];
  /** @type {DestructiveException[]} */
  const out = [];
  let listing = false;
  for (const { text, end } of clausesWithEnds(value)) {
    const plain = text.replace(/\*\*/g, '');
    const classic = /(?:^|,)\s*allow\b(.*)$/i.exec(plain);
    const opened = classic
      ? null
      : /(?:^|[,:(])\s*(?:with\s+)?(?:these|the\s+following)\s+allow(?:ed)?(?:\s+(?:rows?|commands?|exceptions?))?\s*:(.*)$/i.exec(
          plain,
        );
    const lead = leadingPhases(plain);
    /** @type {string | null} */
    let region = null;
    let continuing = false;
    if (classic) region = classic[1];
    else if (opened) region = opened[1];
    else if (listing && lead && !LIST_NEGATION.test(plain)) {
      region = plain.slice(lead.length);
      continuing = true;
    }
    if (region !== null) {
      // The clause's own leading qualifier, else one leading the list after
      // the opener ("allow rows: Phase 1 — …"), else one written in it, else
      // one written before a classic `allow` ("In Phase 4, allow …", #275).
      const qualifier = continuing ? lead : leadingPhases(region);
      const prefix = classic ? plain.slice(0, classic.index) : '';
      const scope = qualifier ? qualifier.scope : (grantScope(region) ?? grantScope(prefix) ?? EVERY_PHASE);
      const listed = continuing || !qualifier ? region : region.slice(qualifier.length);
      // A token after the clause's first refusal is refused, not granted
      // ("allow `gh pr create`, never `gh pr merge`", #275).
      const body = listed.slice(0, refusalAt(listed));
      for (const [, raw] of body.matchAll(/`([^`]+)`/g)) {
        const entry = exceptionOf(raw.trim(), scope, Boolean(classic));
        if (entry) out.push(entry);
      }
    }
    listing = region !== null && end === ';';
  }
  return out;
}

/**
 * The rules a `permission.destructive` value names as exceptions, as rule
 * strings — `destructiveCommandExceptions`, narrowed to the phase when one is
 * given (`ctx.phase`, resolved with `ctx.releasePhases` — see
 * `exceptionPhases`). Without a phase, every named rule, whatever its phases
 * (the shape TRS-4's readers and the docs example were written against).
 * @param {string | null | undefined} value
 * @param {ExceptionContext} [ctx]
 * @returns {string[]}
 */
export function destructiveExceptions(value, ctx = {}) {
  const phase = typeof ctx.phase === 'number' ? ctx.phase : null;
  return [
    ...new Set(
      destructiveCommandExceptions(value)
        .filter((entry) => phase === null || exceptionHolds(entry, phase, ctx))
        .map((entry) => entry.rule),
    ),
  ];
}

/** Every phase: the scope of a clause that qualifies nothing. */
const EVERY_PHASE = Object.freeze({ phases: null, sets: Object.freeze([]) });

/**
 * The named phase sets a row may write, each by the words that name it. One
 * today: a plan's RELEASE phases, the ones whose title opens with `Release`
 * (`releasePhasesOf`) — "allow `gh pr create` in the release phases".
 */
export const PHASE_SET_WORDS = Object.freeze({ release: String.raw`release[\s-]+phases?` });

/** The alternation of every set's words, for the qualifier readers. */
const SET_WORDS = Object.values(PHASE_SET_WORDS).join('|');

/** The set a matched phrase names. */
function setOf(phrase) {
  for (const [set, words] of Object.entries(PHASE_SET_WORDS)) {
    if (new RegExp(`^${words}$`, 'i').test(phrase)) return set;
  }
  return null;
}

/** The phases the caller resolved a named set to — none when it did not. */
function resolvedSet(set, ctx) {
  if (set === 'release' && Array.isArray(ctx.releasePhases)) return ctx.releasePhases;
  return [];
}

/** Did the caller resolve this named set at all (to no phase counts)? */
function setResolvable(set, ctx) {
  return set === 'release' && Array.isArray(ctx.releasePhases);
}

/**
 * The phases an exception holds for, resolved: the numbers it writes joined
 * with each named set the caller resolved (`ctx.releasePhases`); `null` is
 * every phase. A set the caller cannot resolve contributes nothing — an
 * unreadable qualifier narrows, it never widens.
 * @param {Pick<DestructiveException, 'phases' | 'sets' | 'except'>} entry
 * @param {ExceptionContext} [ctx]
 * @returns {number[] | null}
 */
export function exceptionPhases(entry, ctx = {}) {
  if (entry.phases === null) return null;
  const out = new Set(entry.phases);
  for (const set of entry.sets ?? []) for (const n of resolvedSet(set, ctx)) out.add(n);
  // What the clause refused beside its grant (#275). An excluded set this
  // context cannot resolve might cover any granted phase: then nothing holds.
  const except = entry.except;
  if (except) {
    if (except.sets.some((set) => !setResolvable(set, ctx))) return [];
    for (const n of except.phases) out.delete(n);
    for (const set of except.sets) for (const n of resolvedSet(set, ctx)) out.delete(n);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Does an exception hold for this phase under this context?
 * @param {Pick<DestructiveException, 'phases' | 'sets' | 'except'>} entry
 * @param {number} phase
 * @param {ExceptionContext} [ctx]
 */
export function exceptionHolds(entry, phase, ctx = {}) {
  const phases = exceptionPhases(entry, ctx);
  return phases === null || phases.includes(phase);
}

/**
 * The named sets a row writes that this context resolves to NO phase — a row
 * saying `the release phases` in a plan with no phase titled `Release …`, or
 * read by a caller that does not know the plan. What a lint names, so the
 * ambiguity is the author's to fix before a session meets it as a card.
 * @param {string | null | undefined} value
 * @param {ExceptionContext} [ctx]
 * @returns {string[]}
 */
export function unresolvedPhaseSets(value, ctx = {}) {
  const used = new Set(destructiveCommandExceptions(value).flatMap((entry) => entry.sets));
  return [...used].filter((set) => resolvedSet(set, ctx).length === 0);
}

/** A title that opens with the word `Release` — `Release B1 — aws → hetzner (box #1)`, `Release A *(GATED)*: …`. */
export const RELEASE_TITLE = /^[\s*_`"'([]*release\b/i;

/**
 * The plan's release phases: the rows of its phase graph whose title opens
 * with `Release`. The one definition of the set `the release phases` names
 * in a `permission.destructive` row; the service reads it from the plan in its
 * store and hands it to the readers as `ctx.releasePhases`.
 * @param {readonly { phase: number; title?: string }[]} rows
 * @returns {number[]}
 */
export function releasePhasesOf(rows) {
  return rows
    .filter(
      (row) => typeof row?.title === 'string' && RELEASE_TITLE.test(row.title) && Number.isInteger(row.phase),
    )
    .map((row) => row.phase)
    .sort((a, b) => a - b);
}

/** A negation that turns a continued clause into a refusal: "Phase 3 — never `gh pr merge`". */
const LIST_NEGATION = /\b(?:never|not|no|deny|denies|denied|refuse[sd]?|forbid(?:s|den)?|except)\b/i;

/** A list of phase numbers as a row writes one: `4/17/22`, `4, 17 and 22`, `4–7`. */
const PHASE_LIST = String.raw`\d+(?:\s*(?:[–-]\s*\d+))?(?:\s*(?:\/|,|&|\+|\band\b|\bor\b)\s*\d+(?:\s*(?:[–-]\s*\d+))?)*`;

/** The phase numbers in a written list, ranges expanded (bounded — a typo cannot ask for millions). */
function phaseNumbers(list) {
  /** @type {number[]} */
  const out = [];
  for (const part of list.split(/\/|,|&|\+|\band\b|\bor\b/)) {
    const range = /^\s*(\d+)\s*(?:[–-]\s*(\d+))?\s*$/.exec(part);
    if (!range) continue;
    const from = Number(range[1]);
    const to = range[2] ? Number(range[2]) : from;
    for (let n = from; n <= to && n - from < 1000; n += 1) out.push(n);
  }
  return [...new Set(out)];
}

/**
 * A clause's LEADING phase qualifier — `Phase 1 —`, `Phases 4/17/22 —`,
 * `every phase —`, `the release phases —` — as a scope, and how many
 * characters it takes, or null.
 * @param {string} text
 * @returns {{ scope: PhaseScope; length: number } | null}
 */
function leadingPhases(text) {
  const every = /^\s*(?:(?:in|for)\s+)?(?:every|each|all)\s+phases?\b\s*[—–:-]\s*/i.exec(text);
  if (every) return { scope: EVERY_PHASE, length: every[0].length };
  const set = new RegExp(
    String.raw`^\s*(?:(?:in|for)\s+)?(?:the\s+|every\s+|each\s+|all\s+)?(${SET_WORDS})\s*(?:only\b)?\s*[—–:-]\s*`,
    'i',
  ).exec(text);
  if (set) {
    const name = setOf(set[1]);
    if (name) return { scope: { phases: [], sets: [name] }, length: set[0].length };
  }
  const named = new RegExp(
    String.raw`^\s*(?:(?:in|for)\s+)?phases?\s+(${PHASE_LIST})\s*(?:only\b)?\s*[—–:]\s*`,
    'i',
  ).exec(text);
  if (!named) return null;
  const phases = phaseNumbers(named[1]);
  return phases.length ? { scope: { phases, sets: [] }, length: named[0].length } : null;
}

/**
 * Phases written INSIDE a clause — "in phases 4 and 17", "— phase 74 ONLY",
 * "in the release phases" — every list and every named set in it, as one
 * scope; or null when it writes none (every phase).
 * @param {string} text
 * @returns {PhaseScope | null}
 */
function writtenPhases(text) {
  /** @type {number[]} */
  const phases = [];
  const lists = new RegExp(String.raw`(?:\b(?:in|for|during)\s+|[—–]\s*)phases?\s+(${PHASE_LIST})`, 'gi');
  for (const found of text.matchAll(lists)) phases.push(...phaseNumbers(found[1]));
  /** @type {string[]} */
  const sets = [];
  const named = new RegExp(
    String.raw`(?:\b(?:in|for|during)\s+|[—–]\s*)(?:the\s+|every\s+|each\s+|all\s+|a\s+)?(${SET_WORDS})\b`,
    'gi',
  );
  for (const found of text.matchAll(named)) {
    const set = setOf(found[1]);
    if (set && !sets.includes(set)) sets.push(set);
  }
  if (!phases.length && !sets.length) return null;
  return { phases: [...new Set(phases)], sets };
}

/** The scope of a clause that grants NO phase: written only beside a refusal (`except in phases 30, 31`, `phases !3`). */
const NO_PHASE = Object.freeze({ phases: Object.freeze([]), sets: Object.freeze([]) });

/** A `!` before a phase list — `phases !3`, `!3–5` — which reads as `except`. */
const BANG_LIST = /!\s*(?=\d)/;

/**
 * Where a clause's REFUSAL starts (#275): its first negation word
 * (`LIST_NEGATION`) or `!` list, read outside backticks — a rule's own
 * `--no-verify` is part of the rule — or the text's length when it refuses
 * nothing. What follows it is refused, never granted.
 * @param {string} text
 */
function refusalAt(text) {
  const masked = text.replace(/`[^`]*`/g, (span) => ' '.repeat(span.length));
  const word = LIST_NEGATION.exec(masked);
  const bang = BANG_LIST.exec(masked);
  return Math.min(word ? word.index : text.length, bang ? bang.index : text.length);
}

/**
 * The phases and named sets a refusal names, loosely — `never in the release
 * phases`, `except in phases 30, 31`, `!3` — or null when it names none.
 * @param {string} text
 * @returns {PhaseScope | null}
 */
function refusedPhases(text) {
  /** @type {number[]} */
  const phases = [];
  for (const found of text.matchAll(
    new RegExp(String.raw`(?:\bphases?\s+!?\s*|!\s*)(${PHASE_LIST})`, 'gi'),
  )) {
    phases.push(...phaseNumbers(found[1]));
  }
  /** @type {string[]} */
  const sets = [];
  for (const found of text.matchAll(new RegExp(String.raw`\b(${SET_WORDS})\b`, 'gi'))) {
    const set = setOf(found[1]);
    if (set && !sets.includes(set)) sets.push(set);
  }
  return phases.length || sets.length ? { phases: [...new Set(phases)], sets } : null;
}

/**
 * The scope a clause GRANTS (one-pool phase 2, #275): the phases written
 * before its refusal, less the phases the refusal names (`except`). A clause
 * whose only phases are refused grants NOTHING — never "every phase but
 * those", because a negation this reader misplaces must narrow a grant and
 * never widen one. Null when it writes no phase at all (every phase).
 * @param {string} text
 * @returns {PhaseScope | null}
 */
function grantScope(text) {
  const at = refusalAt(text);
  const granted = writtenPhases(text.slice(0, at));
  const refused = refusedPhases(text.slice(at));
  if (!granted) return refused ? NO_PHASE : null;
  return refused ? { ...granted, except: refused } : granted;
}

/**
 * One backticked token as an exception, or null. `classic` keeps TRS-4's
 * reading for a list the word `allow` opened: any token, `git push` included,
 * as the rule it spells.
 * @param {string} token
 * @param {PhaseScope} scope
 * @param {boolean} classic
 * @returns {DestructiveException | null}
 */
function exceptionOf(token, scope, classic) {
  if (!token) return null;
  const whole = /^([A-Za-z][\w-]*)\((.*)\)$/.exec(token);
  const command = whole ? (whole[1] === 'Bash' ? whole[2].replace(/:\*$/, '').trim() : '') : token;
  const words = command.split(/\s+/).filter(Boolean);
  const verb = [];
  for (const word of words) {
    if (word.startsWith('-')) break;
    verb.push(word);
  }
  const options = words.filter((word) => word.startsWith('-'));
  if (!classic) {
    if (!/^[A-Za-z][\w.-]*$/.test(words[0] ?? '')) return null;
    if (verb[0] === 'git' && verb[1] === 'push') return null;
  }
  const rule = whole ? token : `Bash(${token}:*)`;
  return {
    rule,
    verb: whole && whole[1] !== 'Bash' ? [] : verb,
    options: whole && whole[1] !== 'Bash' ? [] : options,
    phases: scope.phases === null ? null : [...scope.phases],
    sets: [...scope.sets],
    ...(scope.except ? { except: { phases: [...scope.except.phases], sets: [...scope.except.sets] } } : {}),
  };
}

/**
 * A row's clauses, with the separator that ended each (`;`, `.`, or `''` at the
 * end). They end at `;` or `.` OUTSIDE backticks — a rule may carry either
 * (`Bash(./scripts/publish.sh:*)`); a comma continues a list of rules.
 * @param {string} value
 * @returns {{ text: string; end: string }[]}
 */
function clausesWithEnds(value) {
  /** @type {{ text: string; end: string }[]} */
  const clauses = [];
  let current = '';
  let quoted = false;
  for (const char of value) {
    if (char === '`') quoted = !quoted;
    if (!quoted && (char === ';' || char === '.')) {
      clauses.push({ text: current, end: char });
      current = '';
      continue;
    }
    current += char;
  }
  clauses.push({ text: current, end: '' });
  return clauses;
}

/**
 * A row's clauses. They end at `;` or `.` OUTSIDE backticks — a rule may carry
 * either (`Bash(./scripts/publish.sh:*)`); a comma continues a list of rules.
 * @param {string} value
 * @returns {string[]}
 */
function clausesOf(value) {
  return clausesWithEnds(value).map((clause) => clause.text);
}

/**
 * The branch names a trunk goes by. A push to one is never answered from a
 * `permission.destructive` row, whatever the row says (control-tower phase 84,
 * #112): a row that names `main` names it for another repository as often as
 * not ("hub `main` pathspec pushes"), and a trunk push is the one publish that
 * nothing quietly undoes — it stays a person's card.
 */
export const TRUNK_BRANCHES = Object.freeze(/** @type {const} */ (['main', 'master', 'trunk']));

/** A word that turns the phrase after it into a refusal: "never push to", "deny pushes to". */
const PUSH_NEGATION =
  /\b(?:never|not|no|nor|deny|denies|denied|refuse[sd]?|forbid(?:s|den)?|without|except)\b[^`]{0,12}$/i;

/** A branch name as a row writes one: no space, no refspec colon, no glob, not an option. */
const BRANCH_NAME = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/;

/** A backticked span, or one character that is neither a backtick nor a colon: an opener's `what … names` part. */
const NOT_A_COLON = String.raw`(?:[^:\x60]|\x60[^\x60]*\x60)*?`;

/**
 * The opener that INTRODUCES a clause's granted items and negates nothing
 * (steady-console phase 9, N-2): `deny, except`, `deny except`, and `except
 * what … names:` — fleet-zero-2026-12's "deny, except what `**May publish:**`
 * names: the exact run-branch push, …". Read as the clause's refusal, it made
 * every item after it refused; it is the list's opener. A negation INSIDE an
 * item keeps its meaning.
 */
const EXCEPT_OPENER = new RegExp(
  String.raw`^\s*(?:deny\b\s*,?\s*except\b(?:\s+what\b${NOT_A_COLON}\bnames?\s*:)?|except\s+what\b${NOT_A_COLON}\bnames?\s*:)\s*`,
  'i',
);

/** An item that OPENS with a refusal qualifies the item before it: "…, except phases 30 and 31", "…, and never push to …". */
const ITEM_REFUSAL =
  /^\s*(?:(?:and|or|but)\s+)?(?:never|not|no|nor|deny|denies|denied|refuse[sd]?|forbid(?:s|den)?|except|without)\b/i;

/**
 * A clause's ITEMS (steady-console phase 9, N-2): its comma-separated parts,
 * outside backticks. Three commas do not end an item — one inside a phase
 * list (`in phases 13, 30, 38 and 40`), one before the next backticked name
 * of a list (`` push to `a`, `b` ``), which continues the list, and one before
 * a refusal (`ITEM_REFUSAL`), which qualifies the item it follows.
 * @param {string} text
 * @returns {string[]}
 */
function itemsOf(text) {
  /** @type {string[]} */
  const parts = [];
  let current = '';
  let quoted = false;
  for (const char of text) {
    if (char === '`') quoted = !quoted;
    if (!quoted && char === ',') {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  /** @type {string[]} */
  const items = [];
  for (const part of parts) {
    const previous = items.length ? items[items.length - 1] : null;
    const continues =
      previous !== null &&
      ((/\d\s*$/.test(previous) && /^\s*(?:(?:and|or|&|\+)\s+)?!?\s*\d/i.test(part)) ||
        (/`\s*$/.test(previous) && /^\s*(?:(?:and|or|&|\+)\s+)?`/i.test(part)) ||
        ITEM_REFUSAL.test(part));
    if (continues) items[items.length - 1] = `${previous},${part}`;
    else items.push(part);
  }
  return items;
}

/**
 * Every push-bearing clause of a row, as its items (steady-console phase 9,
 * N-2): the clause's LEADING phase qualifier (`Phases 4/17 —`, #205), which
 * scopes every item of it, and its items after the opener — the `deny,
 * except …:` that introduces them, read as no refusal (`EXCEPT_OPENER`).
 * @param {string} value
 * @returns {{ lead: PhaseScope | null; items: string[] }[]}
 */
function pushClauses(value) {
  return clausesOf(value).map((clause) => {
    let body = clause.replace(/\*\*/g, '');
    const lead = leadingPhases(body);
    if (lead) body = body.slice(lead.length);
    const opener = EXCEPT_OPENER.exec(body);
    if (opener) body = body.slice(opener[0].length);
    // A leading list written after the opener ("deny, except: Phase 4 — …") scopes the clause as well.
    const after = !lead && opener ? leadingPhases(body) : null;
    if (after) body = body.slice(after.length);
    return { lead: (lead ?? after)?.scope ?? null, items: itemsOf(body) };
  });
}

/**
 * Does an item hold for this phase? Its clause's leading list (#205), and the
 * item's OWN phases — those written in it, less what its own refusal names —
 * never another item's. Every phase when the caller names none.
 * @param {PhaseScope | null} lead
 * @param {string} item
 * @param {ExceptionContext} ctx
 */
function itemHolds(lead, item, ctx) {
  if (typeof ctx.phase !== 'number') return true;
  if (lead && !exceptionHolds(lead, ctx.phase, ctx)) return false;
  const own = grantScope(item);
  return !own || exceptionHolds(own, ctx.phase, ctx);
}

/** The run branch written before its verb: "the exact run-branch push", "the run branch pushes". */
const RUN_BRANCH_PUSH = /\b(?:the\s+)?(?:exact\s+)?run[\s-]branch\s+push(?:es)?\b/gi;

/** A backticked name written right before its verb: "the `pe/x` push", "`rel/x` pushes". */
const NAMED_PUSH = /`([^`]+)`\s+push(?:es)?\b/g;

/**
 * The branches a `permission.destructive` value names as ones a session may
 * push to (control-tower phase 84, #112).
 *
 * The value is prose, and the one mistake that matters is reading a refusal as
 * a permission, so the grammar is narrow: after "push to" / "pushes to" /
 * "push of" (the verb may close a backticked `git push`), either "the run
 * branch" — which is `ctx.runBranch`, when the caller knows it — or a run of
 * backticked names joined by `+`, `,`, `and`, `or` or `&`. A negation just
 * before the phrase ("never push to", "deny pushes to") names nothing, and a
 * trunk (`TRUNK_BRANCHES`) is never read. So vca-refactor's "may publish:
 * branch pushes to `pe/vca-refactor` + `fix/vca-backend-gaps`, hub `main`
 * pathspec pushes" names the two branches and not the other repository's trunk.
 *
 * A branch may also be named BEFORE the verb (steady-console phase 9, N-2):
 * "the (exact) run-branch push(es)" and "the run branch push(es)" are
 * `ctx.runBranch`, and a backticked name right before "push(es)" is that
 * branch — "the `pe/x` push" — under the same negation and trunk rules.
 *
 * With `ctx.phase`, a clause is read ITEM BY ITEM (`itemsOf`; N-2): an item's
 * own phase list scopes that item alone, a LEADING list — `Phases 4/17 — push
 * to `release/x`` — scopes every item of its clause (control-tower phase 107,
 * #205; a named set through `ctx.releasePhases`), and an opening `deny,
 * except …` introduces the items and negates nothing. An unqualified item is
 * every phase's.
 * @param {string | null | undefined} value
 * @param {ExceptionContext & { runBranch?: string | null }} [ctx]
 * @returns {string[]}
 */
export function destructivePushBranches(value, ctx = {}) {
  if (typeof value !== 'string' || !value) return [];
  /** @type {Set<string>} */
  const out = new Set();
  const named = (raw) => {
    const name = raw.trim().replace(/^refs\/heads\//, '');
    if (BRANCH_NAME.test(name) && !TRUNK_BRANCHES.includes(/** @type {never} */ (name))) out.add(name);
  };
  for (const { lead, items } of pushClauses(value)) {
    for (const item of items) {
      if (!itemHolds(lead, item, ctx)) continue;
      const refused = (index) => PUSH_NEGATION.test(item.slice(0, index));
      // `Bash(git push:*)` of `pe/x` names its branch as `git push` of it does (#276).
      const phrase = /\bpush(?:es)?(?::\*\))?`?\s+(?:to|of)\s+/gi;
      for (let hit = phrase.exec(item); hit; hit = phrase.exec(item)) {
        if (refused(hit.index)) continue;
        const rest = item.slice(hit.index + hit[0].length);
        if (/^(?:the\s+)?run\s+branch\b/i.test(rest)) {
          if (ctx.runBranch) out.add(ctx.runBranch);
          continue;
        }
        const list = /^`([^`]+)`((?:\s*(?:\+|,|&|\band\b|\bor\b)\s*`[^`]+`)*)/i.exec(rest);
        if (!list) continue;
        for (const raw of [list[1], ...[...list[2].matchAll(/`([^`]+)`/g)].map((m) => m[1])]) named(raw);
      }
      // Before the verb (N-2): the run branch's push, and a backticked branch's.
      for (const hit of item.matchAll(RUN_BRANCH_PUSH)) {
        if (!refused(hit.index ?? 0) && ctx.runBranch) out.add(ctx.runBranch);
      }
      for (const hit of item.matchAll(NAMED_PUSH)) {
        if (!refused(hit.index ?? 0)) named(hit[1]);
      }
    }
  }
  return [...out];
}

/**
 * Is this branch a trunk — one of `TRUNK_BRANCHES`, or the run's base branch?
 * @param {string} name
 * @param {string | null} [baseBranch]
 */
export function isTrunkBranch(name, baseBranch = null) {
  return TRUNK_BRANCHES.includes(/** @type {never} */ (name)) || (Boolean(baseBranch) && name === baseBranch);
}

/**
 * The phases written right after a named branch: `` `main` by phase 34``, `` `main` in phases 35 and 144``,
 * `` `main` by 35 and 38`` — or right after its verb, when the branch is named before it
 * (steady-console phase 9, N-2): `` the hub `main` push in Phases 24 and 28``.
 */
const TRUNK_QUALIFIER = new RegExp(
  String.raw`^(?:\s*(?:\+|,|&|\band\b|\bor\b)\s*\x60[^\x60]+\x60)*(?:\s+push(?:es)?\b)?\s*\(?\s*(?:(?:by|in|for|during)\s+(?:phases?\s+)?|[—–]\s*phases?\s+)(${PHASE_LIST})`,
  'i',
);

/**
 * The trunks a `permission.destructive` value lets a session push to IN THIS
 * PHASE (one-pool phase 2, #276). A trunk (`TRUNK_BRANCHES`, and the run's base
 * branch, `ctx.baseBranch`) is answered from a row only by a clause about
 * pushing that NAMES it, backticked, with its phases right after it — this
 * plan's "`main` by phase 34", the issue's "push `main` in phases 35 and 144",
 * fleet-zero's "the hub `main` push in Phases 24 and 28" — and before its
 * item's refusal, less the phases that refusal names. Never by a whole
 * `Bash(git push:*)` rule, a branch-scoped one or a trunk written without
 * phases, and never without a phase: the trunk push is the one publish nothing
 * quietly undoes. Read item by item, like the branches (`itemsOf`; N-2): an
 * opening `deny, except …` introduces the items and refuses none of them.
 * @param {string | null | undefined} value
 * @param {ExceptionContext & { baseBranch?: string | null }} [ctx]
 * @returns {string[]}
 */
export function destructiveTrunkPushes(value, ctx = {}) {
  if (typeof value !== 'string' || !value || typeof ctx.phase !== 'number') return [];
  const phase = ctx.phase;
  /** @type {Set<string>} */
  const out = new Set();
  for (const { lead, items } of pushClauses(value)) {
    if (!items.some((item) => /\bpush/i.test(item))) continue;
    if (lead && !exceptionHolds(lead, phase, ctx)) continue;
    for (const item of items) {
      const at = refusalAt(item);
      const granted = item.slice(0, at);
      // What the item's own refusal names is taken away: "`main` in phases 4–33, except phases 30 and 31".
      // A refused set this context cannot resolve might be this phase: then nothing holds.
      const refused = refusedPhases(item.slice(at));
      if (
        refused &&
        (refused.phases.includes(phase) ||
          refused.sets.some((set) => !setResolvable(set, ctx) || resolvedSet(set, ctx).includes(phase)))
      )
        continue;
      for (const found of granted.matchAll(/`([^`]+)`/g)) {
        const name = found[1].trim().replace(/^refs\/heads\//, '');
        if (!isTrunkBranch(name, ctx.baseBranch)) continue;
        const qualifier = TRUNK_QUALIFIER.exec(granted.slice((found.index ?? 0) + found[0].length));
        if (qualifier && phaseNumbers(qualifier[1]).includes(phase)) out.add(name);
      }
    }
  }
  return [...out];
}

/**
 * The payload `phase.policy-answered` carries — what an errand would have
 * asked for, answered by which source, so the journal reads like the ruling
 * it is.
 * @param {{ phase: number; situation: string; decisionKey: string; policy?: { answer: string; source: string } | null }} errand
 */
export function policyAnsweredPayload(errand) {
  return {
    phase: errand.phase,
    situation: errand.situation,
    decisionKey: errand.decisionKey,
    answer: errand.policy?.answer ?? null,
    source: errand.policy?.source ?? null,
  };
}
