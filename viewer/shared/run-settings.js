/**
 * What a run may be told, named once.
 *
 * Two doors accept run settings — `POST /api/run/:slug/start` and
 * `POST /api/run/:slug/settings` — and until Phase 4 they each quietly dropped
 * whatever they did not recognise. Phase 4 made them 400 instead. This module
 * is the other half of that fix: the LIST itself, in one place, so the form
 * that builds a payload and the route that reads one cannot drift.
 *
 * There are three readers:
 *
 * - `server/api/routes.ts` is the real door, and these lists describe it.
 *   Nothing here validates anything; the route's own coercion is still the wall.
 * - `client/src/screens/launch/model/schema.ts` builds its zod shape from these
 *   names, so a field the server accepts and the form cannot send is a test
 *   failure rather than a silent capability gap.
 * - `test/run-settings-parity.test.ts` reads the route module's source and
 *   holds all three honest: every `body.<field>` the two case blocks read must
 *   appear here, and every name here must be read there.
 *
 * ⚠️ Data only, no imports — the client bundles this, and `node --test`
 * imports it directly. Adding a field to a door means adding it here in the
 * same commit; that is the whole point.
 */

/**
 * Fields `POST /api/run/:slug/start` reads off the body.
 *
 * Ordered the way the route reads them, not alphabetically: this list is a
 * description of that code, and a reviewer comparing the two should be able to
 * walk both in one pass.
 */
/**
 * How much a session may do without asking — the run's permission PROFILE.
 *
 * ⚠️ Only the ask list moves between profiles. `deny` is the wall and is
 * identical in all three (`server/runner/approvals.ts`); a profile that could
 * widen it would make the wall a preference.
 * @typedef {'guarded'|'trusted'|'bypass'} PermissionProfile
 * @type {readonly PermissionProfile[]}
 */
export const PERMISSION_PROFILES = Object.freeze(/** @type {const} */ (['guarded', 'trusted', 'bypass']));

/**
 * The profile a run gets when nobody names one — and the answer to "what is in
 * force here?", which until 3.5.0 nothing could give.
 *
 * There is no `permissionProfile` PREFERENCE: the profile is per-run, and the
 * run door falls back to this word for a body that does not say (and for one
 * that says something unrecognised, so a typo can never be the reason a run
 * takes the guard rails off). That fallback was spelled as a literal at the
 * door, which meant `GET /api/policy` could list the profiles that EXIST and
 * not the one a new run would actually get. Naming it here gives both the same
 * source.
 * @type {PermissionProfile}
 */
export const DEFAULT_PERMISSION_PROFILE = /** @type {const} */ ('guarded');

/**
 * What each profile is CALLED, in the one place it is decided.
 *
 * Three tables held these strings — `runner/approvals.ts`,
 * `features/runs/defaults.ts` and `features/run-setup/modes.ts` — and two of
 * them disagreed: the server served "Guarded — ask about the irreversible"
 * from `/api/…` while both client tables said "ask me about", so the SAME
 * profile was labelled two ways depending on which surface drew it. The
 * client's wording wins (it is the one a person reads while choosing, and it
 * was two sites to one). console-audit-hardening P23 reconciled it
 * deliberately; it is the only user-visible string that phase changed.
 *
 * Since zero-touch phase 12 each label says what the profile SILENCES, and
 * that deny refuses on every one of them (chapter 08 TRS-9: a picker offering
 * three postures must not imply a difference the policy cannot deliver — and
 * with the ask list struck empty, Guarded and Trusted are one posture, which
 * the policy page's advisory says out loud).
 * @type {Readonly<Record<PermissionProfile, string>>}
 */
export const PROFILE_LABELS = Object.freeze({
  guarded: 'Guarded — asks about everything on the ask list; deny still refuses',
  trusted: 'Trusted — silences the ask list; deny still refuses',
  bypass: 'Bypass — silences the ask list and the CLI’s own prompts; deny still refuses',
});

/**
 * How many rounds QA may FAIL on one phase before the run stops asking.
 *
 * Three, because it is the smallest number that lets the normal shape happen —
 * QA fails, the builder fixes it, QA passes — and still leaves one round of
 * slack for a fix that misses. Above that the evidence is that nobody is
 * converging and a person should look: on the run issue #7 was written from,
 * the phase that reached five rounds was not one round from passing.
 *
 * Named here rather than spelled at the door because three readers need it —
 * the run door's coercion, the ladder's refusal, and the Settings copy that
 * tells an operator what they are changing from.
 * @type {number}
 */
export const DEFAULT_QA_MAX_ROUNDS = 3;

/**
 * How a QA recovery boards the session that FIXES what the report found.
 *
 *   - `resume` — continue the phase's own session (`claude -p --resume`). It
 *     already holds the context the report is about, which is what makes the
 *     fix half cheap, and it is what both QA ladder rungs have always done.
 *   - `fresh`  — board a new session from the phase's boot prompt with the last
 *     report's findings appended verbatim. Fresh eyes, a full session's cost.
 *
 * `resume` is the default and `fresh` is the fallback the loop takes by itself
 * when no session id survives (a run from another console, a hand-driven plan,
 * a session whose transcript is gone) — so the word an operator chooses is a
 * PREFERENCE, never a promise the machine can always keep. `qa-recover`
 * journals which one it actually used, per round.
 * @typedef {'resume'|'fresh'} QaFixStrategy
 * @type {readonly QaFixStrategy[]}
 */
export const QA_FIX_STRATEGIES = Object.freeze(/** @type {const} */ (['resume', 'fresh']));

/** What a run gets when nobody names a strategy — see `QA_FIX_STRATEGIES`. */
export const DEFAULT_QA_FIX_STRATEGY = /** @type {const} */ ('resume');

/** What each strategy is CALLED, decided once — the picker, the card, the journal. */
export const QA_FIX_STRATEGY_LABELS = Object.freeze({
  resume: "Resume the phase's own session",
  fresh: 'Board a fresh session with the findings',
});

/**
 * The CLI permission modes a phase may run under. Members are decided here;
 * each surface keeps its own ORDER (the server declares them in CLI order, the
 * run-setup picker in the order it offers them), which is why this is a list
 * and not a display order.
 * @typedef {'acceptEdits'|'auto'|'dontAsk'|'plan'|'manual'} PermissionMode
 * @type {readonly PermissionMode[]}
 */
export const PERMISSION_MODES = Object.freeze(
  /** @type {const} */ (['acceptEdits', 'auto', 'dontAsk', 'plan', 'manual']),
);

/**
 * The mode a phase's session starts in when nothing states one — the attempt,
 * the run's per-phase choice, the plan's bullet and line, and the run default
 * all silent (`resolvePermissionMode`). `scripts/permission.env` is the bash twin.
 * @type {PermissionMode}
 */
export const DEFAULT_PERMISSION_MODE = 'acceptEdits';

export const RUN_START_FIELDS = Object.freeze([
  'model',
  'effort',
  'maxParallel',
  'maxConsecutiveFailures',
  'autonomy',
  'phaseBudgetUsd',
  'runBudgetUsd',
  'resumeRunId',
  'onlyPhases',
  'phaseOptions',
  'skills',
  'mcpServers',
  'mcpPolicy',
  'permissionProfile',
  // control-tower phase 11 (#34): the run's DEFAULT permission mode — below the
  // plan's line and bullet, above `acceptEdits` (`resolvePermissionMode`).
  'permissionMode',
  // control-tower phase 11 (#18): the launch's answer to the prelude's
  // git-strategy rows — `honour` or `override`. A launch decision, so start-only.
  'gitStrategyAck',
  // control-tower phase 139: the links the launch form showed in full and sends
  // back — the launch door opens a plan's `auto-open: host` step on the machine
  // for one of these, exactly as spelled, and for nothing else. A launch
  // decision, so start-only: a run already running has passed its door.
  'autoOpen',
  'gitMode',
  'openPr',
  'isolation',
  // What happens to the finished branch: `pr` (push and open one), `keep`
  // (leave it), `integration` (merge it into the console's staging checkout) or
  // `merge-queue` (a session rebases, re-verifies, then pushes). It rides
  // beside `openPr` rather than replacing it, because every run file already
  // written carries `openPr` and must keep meaning what it meant —
  // `settleOf()` in `shared/worktree-model.js` is the one place that folds the
  // two into an answer.
  'settle',
  // Which class this run's admissions queue in, and which plan it begins
  // after. `priority` is on both lists (it is changeable mid-run); `startAfter`
  // is start-only, because a chain says where a run BEGINS and a run already
  // mid-plan cannot un-begin. See `shared/orchestration-model.js`.
  'priority',
  'startAfter',
  'reviewEachPhase',
  'reviewerPolicy',
  // The two "ultra" opt-ins, both off and both on BOTH lists. `ultracode` is a
  // word in the prompt rather than a flag — it licenses the session's Workflow
  // tool to fan out — and `ultraReview` says when the run spends the operator's
  // cloud budget on `claude ultrareview`. Neither is a stored preference: an
  // opt-in that costs money per phase is chosen for a run, every time.
  'ultracode',
  'ultraReview',
  'attachDefaultSkills',
  'qa',
  // QA's own three, and they are the run's rather than the ladder's on purpose.
  // `qaMaxRounds` is the QA FAILURE BUDGET — "QA may fail N rounds on a phase,
  // then stop" — which the `ladder*` caps could never express: those count
  // RUNGS and dollars, and a round driven from inside a phase's own session is
  // neither, which is how one phase reached five rounds under a two-rung cap.
  // `qaModel`/`qaEffort` are the reviewer's own tier: the review is a different
  // job from the build and is regularly worth a different one in EITHER
  // direction (Fable builds, Opus reviews — or a cheap reviewer for a
  // mechanical phase). All three are on both lists, for `reviewEachPhase`'s
  // reason: an operator watching a run review more, or more expensively, than
  // they meant must be able to change THAT without stopping the run.
  'qaMaxRounds',
  'qaModel',
  'qaEffort',
  // How long an approval card waits for a person before it times out
  // (control-tower phase 97, #140) — inside the hook call's hour, which is
  // its default and its ceiling. On both lists: an operator who will be away
  // must be able to shorten it — or lengthen it back — without stopping the run.
  'approvalTimeoutMinutes',
  // QA RECOVERY's own two, and on both lists for the reason the three above
  // are: an operator watching a recovery loop spend more per round than they
  // meant must be able to change THAT without stopping the run.
  // `qaFixStrategy` says how the fix session is boarded (see the vocabulary
  // above); `qaRoundBudgetUsd` is a hard stop for ONE ROUND and never for the
  // run — the distinction is the whole point, because `phaseBudgetUsd` cannot
  // express "each attempt gets this much" and a loop under a phase budget
  // spends the phase's entire allowance on round one.
  'qaFixStrategy',
  'qaRoundBudgetUsd',
  // The ladder's rung caps for THIS run (control-tower phase 5, #14 ask 6) —
  // beat the console's `ladder*` preferences, the way `qaMaxRounds` beats
  // nothing but its own default. On BOTH lists: a spent cap's errand names the
  // setting, and raising it mid-run is the way through (phase 14 announces it).
  'ladderPerRunRungs',
  'ladderPerPhaseRungs',
  'accountId',
  'onLimit',
  'modelPolicy',
  'autoRecover',
  // The prelude's four required answers and its one recorded override (phase
  // 11, ZTD-2/QRL-2) — the run's answers to the decision manifest:
  // `resume.on-restart`, `relay`, `accounts` and the acknowledgement of every
  // `waived` row. The first three are on BOTH lists since control-tower phase
  // 77 (#101): they answer questions about the run's FUTURE — what a restart
  // does, who answers a question, which accounts pay — and a run launched with
  // the wrong one stranded at every restart with no door to change it. The
  // acknowledgement and the override stay START-only: they are how the door
  // itself was passed, and a patch cannot re-answer a door already walked
  // through. `accounts` is a list of `{id, minHeadroomPct}` (the plan's
  // `**Accounts:**` clause, `id:min`); `manifestOverride` is `{rows, by}` — the
  // one way past a blocking row, journalled as `run.manifest-override`.
  'resumeOnRestart',
  'relay',
  'accounts',
  'acknowledgedWaivers',
  'manifestOverride',
  // The answers to the prelude's fifth probe, verification (2026-09-18): the
  // exact commands, by fingerprint, the built-in tier would not run but the
  // operator approves, and the `<phase>:<fp>` fragments set aside. START-only
  // for the reason the prelude's answers above are — the door judged them, and a
  // patch cannot re-answer it.
  'verifyAnswers',
  // What many-plans-one-repo phase 15 gave the launch form, every field of it
  // ALSO a plan line (or a Settings default) — the run's word speaks only
  // where the plan is silent, the `mcpPolicy` precedent. Each takes a word
  // from its shared owner and nothing else: `baseBranch` is a ref
  // (`shared/landing-model.js` names the members that are questions rather
  // than answers), `maxConcurrentPerRepo` a whole number clamped to the
  // console's own cap, `worktreeRetention` a `WORKTREE_RETENTION` member or
  // `ttl:<h>`, and the rest members of `LAND_POLICIES`, `CONFLICT_POLICIES`,
  // `MESSAGING_WORDS` and `ISSUE_MODES`.
  'baseBranch',
  'maxConcurrentPerRepo',
  'worktreeRetention',
  'landing',
  'conflictPolicy',
  'messaging',
  'issuesMode',
  // The session's environment (measured-console phase 6, A3 A4 A5): the run's
  // cache A/B, how long a parked session's cache is kept warm, the model the
  // session's subagents run, and how much of a command's output the CLI reads
  // back. On BOTH lists — each reaches only the next spawn, so moving it mid-run
  // changes nothing a session already boarded was started with.
  'cacheTtlAb',
  'keepWarmSec',
  'subagentModel',
  'bashMaxOutput',
  // The platform's pieces (measured-console phase 12, B2 A10): how a person's
  // step meets its session, and who compacts a long one. Next-phase both.
  'humanStepMode',
  'compaction',
  'compactionWindow',
  // Whether the run's sessions load the account's claude.ai connectors
  // (console-token-usage C2): off unless turned on. On BOTH lists — it reaches
  // only the next spawn's environment.
  'claudeAiConnectors',
]);

/* ------------------------------------------------------------------ *
 * The platform's pieces (measured-console phase 12, B2 A10)
 * ------------------------------------------------------------------ */

/**
 * How a person's step meets its session (`humanStepMode`, B2): `park` — the
 * 8.0 behaviour, the declaration ends the turn and the phase parks until the
 * person's check passes, then a resume; `defer` — the run's `PreToolUse` hook
 * answers `defer` to the `phase-outcome.sh … needs-human` call itself, the
 * session stops WITH the call kept, and when the check passes `--resume`
 * re-fires the hook, which runs the call with the person's answer, so the
 * session carries on where it stood. The default is `defer` on a CLI at
 * `DEFER_CLI_FLOOR` or later and `park` below it (`humanStepModeFor`).
 * @typedef {'park'|'defer'} HumanStepMode
 * @type {readonly HumanStepMode[]}
 */
export const HUMAN_STEP_MODES = Object.freeze(/** @type {const} */ (['park', 'defer']));
/** The CLI that honours a deferred tool call and resumes it (2.1.306; spike S3 measured 2.1.270). */
export const DEFER_CLI_FLOOR = '2.1.306';

/**
 * The mode a run's sessions take: the run's own word, else `defer` on a CLI
 * at the floor and `park` on one below it or of unknown version.
 * @param {string | null | undefined} mode
 * @param {string | null | undefined} cliVersion
 * @returns {HumanStepMode}
 */
export function humanStepModeFor(mode, cliVersion) {
  if (mode === 'park' || mode === 'defer') return mode;
  return versionAtLeast(cliVersion, DEFER_CLI_FLOOR) === true ? 'defer' : 'park';
}

/**
 * Who compacts a long session (`compaction`, A10), and at what window
 * (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`) — four arms since console-token-usage C1
 * (findings.md A1):
 *  - `native` — the CLI compacts at `compactionWindow` tokens, capped at the
 *    model's own window; the console's `PreCompact`/`PostCompact` hooks journal
 *    it, the 0.8 checkpoint is off and the 0.6 line, judged against that
 *    window, is a notice;
 *  - `auto` — the variable is CLEARED and the CLI's own tuned window decides
 *    (2.1.334+: 400K on a native-1M model, compacting ≈ 368K) — what every run
 *    got before 9.2; the console's two lines stand behind it;
 *  - `console` — the variable is the model's OWN window, so the CLI cannot
 *    compact before the console's 0.6 × wrap-up and 0.8 × checkpoint;
 *  - `alternate` — ODD phases `native`, even ones `console`, so one run reads both arms.
 * @typedef {'native'|'auto'|'console'|'alternate'} CompactionMode
 * @type {readonly CompactionMode[]}
 */
export const COMPACTION_MODES = Object.freeze(
  /** @type {const} */ (['native', 'auto', 'console', 'alternate']),
);
// `native` since console-token-usage C1 (findings.md A1). `console` was kept by
// measured-console phase 33, but it CLEARED the variable: from CLI 2.1.334 every
// run compacted at the CLI's ≈ 368K and the console's lines, judged against a
// 1M window, never fired. A window the console names cannot move under a run
// when the CLI's own default does.
export const DEFAULT_COMPACTION = /** @type {const} */ ('native');
/**
 * The window `native` names: 350 K. The CLI keeps ≈ 33K of it in reserve, so
 * it compacts near 317K (measured-console's native phases 31, 33 and 39 did,
 * at 315–323K) — the bottom of the measured cost curve (findings.md A1,
 * `f1-ledger.mjs --mode compactmodel`: ≈ −0.35 % a call against the CLI's own
 * ≈ 367K; +3.4 % at a 450K point, +13 % at 600K, +28 % at 800K).
 */
export const DEFAULT_COMPACTION_WINDOW = 350_000;
/**
 * The CLI version `--autocompact <auto|tokens>` arrived in (the CLI reference:
 * "Requires Claude Code v2.1.221 or later"). The console passes it for the
 * `auto` arm alone (console-token-followups item 6): a size rides
 * `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, which outranks the flag and every
 * settings file; `auto` cannot ride the variable, and a variable merely
 * cleared leaves whatever a settings file saved to decide — `/autocompact` and
 * `/config` save to the config dir's `modelSettings`, so one person's choice in
 * one session would move every console session started after it.
 */
export const AUTOCOMPACT_CLI_FLOOR = '2.1.221';
/** The CLI's own floor for `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (this was 50,000, under what it honours). */
export const COMPACTION_WINDOW_MIN = 100_000;
export const COMPACTION_WINDOW_MAX = 1_000_000;

/**
 * The arm a phase's sessions actually run — `alternate` resolved by phase.
 * @typedef {'native'|'auto'|'console'} CompactionArm
 */

/**
 * The arm one phase's sessions run: `alternate` by the phase's parity, any
 * other word as itself, and silence the default's.
 * @param {{ mode?: string | null, phase?: number | null }} [arm]
 * @returns {CompactionArm}
 */
export function compactionArm({ mode, phase } = {}) {
  if (mode === 'alternate') return Number.isInteger(phase) && Number(phase) % 2 === 1 ? 'native' : 'console';
  if (mode === 'native' || mode === 'auto' || mode === 'console') return mode;
  return DEFAULT_COMPACTION;
}

/**
 * A window as a plan or a door says it (console-token-usage C1): a whole
 * number of tokens (`350000`, or a door's number), or `<n>k` / `<n>m` in
 * either case (`350k`, `1m`), inside `COMPACTION_WINDOW_MIN`..`MAX`. Anything
 * else is undefined: "you did not say".
 * @param {unknown} text
 * @returns {number | undefined}
 */
export function compactionSizeOf(text) {
  let tokens = Number.NaN;
  if (typeof text === 'number') tokens = text;
  else if (typeof text === 'string') {
    const match = /^(\d+)([km]?)$/i.exec(text.trim());
    const unit = match?.[2]?.toLowerCase();
    if (match) tokens = Number(match[1]) * (unit === 'k' ? 1_000 : unit === 'm' ? 1_000_000 : 1);
  }
  return Number.isSafeInteger(tokens) && tokens >= COMPACTION_WINDOW_MIN && tokens <= COMPACTION_WINDOW_MAX
    ? tokens
    : undefined;
}

/**
 * What one level says about a phase's compaction — the arm's word, the window,
 * or both — in the run's own field names, so a plan's spec, a run's settings
 * and a phase's options are one shape.
 * @typedef {{ compaction?: CompactionMode, compactionWindow?: number }} CompactionSpec
 */

/**
 * A plan's `**Compaction:**` line or `- **Compaction:**` bullet, read
 * (console-token-usage C1): `native [<size>]`, `auto`, `console`, `alternate`,
 * or a bare `<size>` — `native` at that size. The first word decides, in any
 * case, backticks and bold aside, and prose after the spec is a note. A size
 * that is not one (`native 50k`, `native 9x`), or a size after a word that
 * takes none (`auto 300k`), makes the whole spec silence, as a word off the
 * list does: the level falls through.
 * @param {string | null | undefined} text
 * @returns {CompactionSpec | undefined}
 */
export function compactionSpecOf(text) {
  const words = String(text ?? '')
    .replace(/[*`]/g, '')
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.,;:!?)]+$/, ''));
  const [first = '', second = ''] = words;
  const word = first.toLowerCase();
  const sized = (/** @type {string} */ token) => /^\d/.test(token);
  if (word === 'native') {
    if (!sized(second)) return { compaction: 'native' };
    const window = compactionSizeOf(second);
    return window === undefined ? undefined : { compaction: 'native', compactionWindow: window };
  }
  if (word === 'auto' || word === 'console' || word === 'alternate') {
    return sized(second) ? undefined : { compaction: word };
  }
  if (!sized(first)) return undefined;
  const window = compactionSizeOf(first);
  return window === undefined ? undefined : { compaction: 'native', compactionWindow: window };
}

/**
 * Which level answered a phase's compaction, most specific first: the run's
 * per-phase option (`phaseOptions[N]`), the plan's phase bullet, the plan's
 * §Session budget line, the run's own word, the default.
 * @typedef {'phase-option'|'phase'|'plan'|'run'|'default'} CompactionSource
 */

/**
 * The window an arm hands the CLI, or null when the variable is cleared:
 * `native` its size, capped at the model's window; `console` the model's own
 * window — 1M for a `[1m]` model whose window cannot be read, else cleared
 * rather than guessed; `auto` cleared, the CLI's own.
 * @param {CompactionArm} arm
 * @param {number} size
 * @param {number | null | undefined} modelWindow
 * @param {string | null | undefined} [model]
 * @returns {number | null}
 */
export function compactionWindowFor(arm, size, modelWindow, model) {
  const known = typeof modelWindow === 'number' && modelWindow > 0 ? modelWindow : null;
  if (arm === 'native') return known === null ? size : Math.min(size, known);
  if (arm === 'console') return known ?? (/\[1m\]/i.test(model ?? '') ? COMPACTION_WINDOW_MAX : null);
  return null;
}

/**
 * One phase's compaction, from the five places that may say it
 * (console-token-usage C1) — the ONE resolution the spawn (its env and
 * `phase.compaction-arm`) and the lane's context stages both ask, so a session
 * is never judged against a window it was not given.
 *
 * Most specific first: the run's per-phase option, the plan's bullet, the
 * plan's line, the run's word, then `native` at `DEFAULT_COMPACTION_WINDOW`.
 * The first level that says anything decides the arm — a size alone is
 * `native` at that size, as a plan's bare size is — and the window is the
 * first size any level names, so a level that names no size takes the one the
 * levels under it name. A word off the vocabulary, or a size out of bounds,
 * is silence. `window` is what `CLAUDE_CODE_AUTO_COMPACT_WINDOW` becomes
 * (`compactionWindowFor`), null when it is cleared.
 * @param {{
 *   phase?: number | null,
 *   option?: { compaction?: string | null, compactionWindow?: number | null } | null,
 *   planPhase?: string | CompactionSpec | null,
 *   planLine?: string | CompactionSpec | null,
 *   run?: { compaction?: string | null, compactionWindow?: number | null } | null,
 *   model?: string | null,
 *   modelWindow?: number | null,
 * }} [levels]
 * @returns {{ arm: CompactionArm, mode: CompactionMode, window: number | null, source: CompactionSource }}
 */
export function resolveCompaction({ phase, option, planPhase, planLine, run, model, modelWindow } = {}) {
  /** @type {[CompactionSource, CompactionSpec | undefined][]} */
  const levels = [
    ['phase-option', levelSpec(option)],
    ['phase', levelSpec(planPhase)],
    ['plan', levelSpec(planLine)],
    ['run', levelSpec(run)],
  ];
  const decided = levels.find(([, spec]) => spec);
  const mode = decided ? (decided[1]?.compaction ?? 'native') : DEFAULT_COMPACTION;
  const size = levels.find(([, spec]) => spec?.compactionWindow !== undefined)?.[1]?.compactionWindow;
  const arm = compactionArm({ mode, phase });
  return {
    arm,
    mode,
    window: compactionWindowFor(arm, size ?? DEFAULT_COMPACTION_WINDOW, modelWindow, model),
    source: decided ? decided[0] : 'default',
  };
}

/**
 * One level as a spec, or undefined when it says nothing valid — a plan's
 * text read by `compactionSpecOf`, an object's two fields each held to its
 * vocabulary or its bounds.
 * @param {unknown} level
 * @returns {CompactionSpec | undefined}
 */
function levelSpec(level) {
  if (typeof level === 'string') return compactionSpecOf(level);
  if (!level || typeof level !== 'object') return undefined;
  const { compaction, compactionWindow } =
    /** @type {{ compaction?: unknown, compactionWindow?: unknown }} */ (level);
  const mode = COMPACTION_MODES.find((word) => word === compaction);
  const window = typeof compactionWindow === 'number' ? compactionSizeOf(compactionWindow) : undefined;
  if (!mode && window === undefined) return undefined;
  return {
    ...(mode ? { compaction: mode } : {}),
    ...(window !== undefined ? { compactionWindow: window } : {}),
  };
}

/**
 * claude.ai connectors in a phase's sessions (console-token-usage C2,
 * findings.md A3b) — the run's `claudeAiConnectors`, absent off. A phase that
 * names no MCP servers keeps the machine's own configuration, so a logged-in
 * account's connectors loaded with every session: the Claude Docs connector's
 * 32 KB of server instructions sat in 58 % of phase sessions' boots. Off, a
 * session is spawned with `ENABLE_CLAUDEAI_MCP_SERVERS=false`; an empty
 * `mcpServers` does not keep them out.
 */
export const DEFAULT_CLAUDE_AI_CONNECTORS = false;

/**
 * Does this phase's session load the account's claude.ai connectors? The
 * phase's own answer beats the run's in either direction (`ultracodeOn`'s
 * rule): "load them here" on a run that keeps them out and "not here" on one
 * that loads them are both choices; silence at both is off.
 * @param {{ claudeAiConnectors?: boolean } | null | undefined} run
 * @param {{ claudeAiConnectors?: boolean } | null | undefined} phaseOptions
 * @returns {boolean}
 */
export function claudeAiConnectorsOn(run, phaseOptions) {
  return phaseOptions?.claudeAiConnectors ?? run?.claudeAiConnectors ?? DEFAULT_CLAUDE_AI_CONNECTORS;
}


/*
 * The one vocabulary of the evaluator's the free tree owns: the status model
 * paints it and the Run view's Verification fold reads a row's words, though
 * only Pro's server writes one.
 */
/**
 * What a judge says of ONE numbered exit criterion. Spelled `not-met` here;
 * the judge may write `not met`, and `criterionVerdictOf` reads both.
 * @typedef {'met'|'not-met'|'unknown'} CriterionVerdict
 * @type {readonly CriterionVerdict[]}
 */
export const CRITERION_VERDICTS = Object.freeze(/** @type {const} */ (['met', 'not-met', 'unknown']));


/**
 * The relay (Tier 2, phase 14) a run may arm: `off` — the console answers
 * nothing on the session's behalf and every `relay: off` run carries
 * `--permission-prompts none`; `last-resort` — a question a session raises
 * reaches a person and, unanswered after the window, the console's rule table.
 * The manifest's `relay` row and the run's `relay` field share this list.
 * @typedef {'off'|'last-resort'} RelayMode
 * @type {readonly RelayMode[]}
 */
export const RELAY_MODES = Object.freeze(/** @type {const} */ (['off', 'last-resort']));

/* ------------------------------------------------------------------ *
 * The session's environment (measured-console phase 6, A3 A4 A5)
 * ------------------------------------------------------------------ */

/**
 * The prompt-cache lifetimes the CLI accepts (`CLAUDE_CODE_PROMPT_CACHE_TTL`,
 * CLI 2.1.242+; the env-vars page read 2026-10-25). An API-key account's
 * `cacheTtl` is one of these; `5m` is the CLI's own default and the shipped one.
 * @typedef {'5m'|'1h'} CacheTtl
 * @type {readonly CacheTtl[]}
 */
export const CACHE_TTLS = Object.freeze(/** @type {const} */ (['5m', '1h']));
// Kept `5m` by measured-console phase 33 (reports/p33-after.json
// `cache_hit_by_ttl_arm`): no session ran under an arm — the phases ran on a
// login, which states no lifetime — so the A/B has no sample.
export const DEFAULT_CACHE_TTL = /** @type {const} */ ('5m');

/**
 * The run's cache A/B (`cacheTtlAb`): `off` — every API-key session runs its
 * account's `cacheTtl`; `alternate` — ODD phases run the other arm, so phase 33
 * can read `cacheHitPct` and dollars per arm from one run.
 * @typedef {'off'|'alternate'} CacheTtlAb
 * @type {readonly CacheTtlAb[]}
 */
export const CACHE_TTL_AB_MODES = Object.freeze(/** @type {const} */ (['off', 'alternate']));
export const DEFAULT_CACHE_TTL_AB = /** @type {const} */ ('off');

/**
 * The lifetime one API-key session runs under: its account's, or — under
 * `alternate`, on an odd phase — the other one.
 * @param {{ ttl?: string | null, ab?: string | null, phase?: number | null }} [arm]
 * @returns {CacheTtl}
 */
export function cacheArmTtl({ ttl, ab, phase } = {}) {
  const own = ttl === '1h' ? '1h' : DEFAULT_CACHE_TTL;
  if (ab !== 'alternate' || !Number.isInteger(phase) || Number(phase) % 2 === 0) return own;
  return own === '1h' ? '5m' : '1h';
}

/**
 * The variables that say a lifetime to the CLI. `FORCE_PROMPT_CACHING_5M`
 * overrides every other TTL source, so the 5-minute arm sets it and the hour
 * arm names `1h` (and the force is cleared — `undefined` drops it from a spawn).
 * @param {CacheTtl} ttl
 * @returns {Record<string, string | undefined>}
 */
export function cacheTtlEnv(ttl) {
  return ttl === '1h'
    ? { CLAUDE_CODE_PROMPT_CACHE_TTL: '1h', FORCE_PROMPT_CACHING_5M: undefined }
    : { CLAUDE_CODE_PROMPT_CACHE_TTL: '5m', FORCE_PROMPT_CACHING_5M: '1' };
}

/** The lifetime an environment says, or null when it says none (a login, not an API key). */
export function cacheTtlOfEnv(env) {
  if (!env) return null;
  if (env.FORCE_PROMPT_CACHING_5M) return '5m';
  const ttl = env.CLAUDE_CODE_PROMPT_CACHE_TTL;
  return ttl === '1h' || ttl === '5m' ? ttl : null;
}

/**
 * How long the console keeps a parked session's cache warm (`keepWarmSec`).
 * 0, the default, is off: phase 33 measures a keep-warm only if an arm asks.
 */
export const DEFAULT_KEEP_WARM_SEC = 0;
export const KEEP_WARM_MAX_SEC = 3600;

/**
 * `BASH_MAX_OUTPUT_LENGTH` for every session (`bashMaxOutput`): how much of a
 * command's output the CLI reads back. The CLI's default is 30,000 and its
 * ceiling 150,000; the console's is measured (phase 6's handoff) — the smallest
 * ceiling above the longest tail `failureIds` needs to read every failing id.
 */
export const DEFAULT_BASH_MAX_OUTPUT = 32_000;
export const BASH_MAX_OUTPUT_MIN = 8_000;
export const BASH_MAX_OUTPUT_MAX = 150_000;

/**
 * The CLI version the relay arms at — the first release whose
 * `PermissionRequest` `http` hook fires in `-p` (phase 1's spike S2, measured
 * on 2.1.270; the floor is the audit's, chapter 13 §4). Read from
 * `system/init.claude_code_version`, never from `capabilities`; `phase-console
 * doctor` compares the installed CLI against it and phase 14 refuses to arm below it.
 */
export const RELAY_CLI_FLOOR = '2.1.268';

/**
 * The CLI version `--permission-prompts none` arrived in (the CLI reference:
 * "Requires Claude Code v2.1.259 or later. Earlier versions reject it with an
 * unknown-option error"). Every `relay: off` run carries the flag — the floor
 * for a run nobody can answer (QRL-9): anything that would prompt is denied,
 * the session is told nobody can approve and not to retry, `AskUserQuestion`
 * is removed and elicitations are cancelled. A run under a KNOWN older CLI
 * gets no flag and a `run.permission-prompts-skipped` line instead.
 */
export const PERMISSION_PROMPTS_CLI_FLOOR = '2.1.259';

/**
 * Is `version` at or above `floor`? 3 numeric parts, a leading `v` ignored, a
 * missing part read as 0; `null` when there is no version to compare. The one
 * comparison the doctor's `cli` row and the floor flag share.
 * @param {string | null | undefined} version
 * @param {string} floor
 * @returns {boolean | null}
 */
export function versionAtLeast(version, floor) {
  if (!version) return null;
  /** @param {string} v */
  const parse = (v) =>
    v
      .trim()
      .replace(/^v/, '')
      .split('.')
      .slice(0, 3)
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(version);
  const b = parse(floor);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true;
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false;
  }
  return true;
}

/**
 * Fields `POST /api/run/:slug/settings` reads off the body.
 *
 * The difference from `start` is the point, so it is spelled out rather than
 * derived: `resumeRunId`, `accountId` and `startAfter` are START-only — a
 * settings patch cannot mint a run, move a run's account (that one is its own
 * verb, `switch-account` — `SETTING_VERBS`) or retroactively unstart a run
 * that has already begun — and so are the prelude's waiver acknowledgements,
 * its override, its git answer, its verification answers and the links its
 * launch form showed (`autoOpen`). `by`, `reason`
 * and `confirm` are not settings: the first two are the audit attribution the
 * route derives, the third a person's acknowledgement (`QA_CONFIRM`).
 */
export const RUN_SETTINGS_FIELDS = Object.freeze([
  'model',
  'effort',
  'maxParallel',
  'autoRecover',
  'autonomy',
  'phaseBudgetUsd',
  'runBudgetUsd',
  'maxConsecutiveFailures',
  'onlyPhases',
  'phaseOptions',
  'skills',
  'mcpServers',
  'mcpPolicy',
  'permissionProfile',
  // control-tower phase 11 (#34): the run's DEFAULT permission mode — below the
  // plan's line and bullet, above `acceptEdits` (`resolvePermissionMode`).
  'permissionMode',
  'gitMode',
  'openPr',
  // Read on `settings` and only half-honoured, which is why it is on BOTH
  // lists rather than in `START_ONLY_FIELDS`: the route really does read
  // `body.isolation` here, and the parity test describes what the route reads.
  // What it does with it is one-way — a drop lands, a raise 409s — and that
  // rule lives at the door and in `applySettings`, not in this list.
  'isolation',
  // Changeable mid-run in BOTH directions, unlike `isolation` above, and the
  // asymmetry is arithmetic rather than caution: isolation is about where a
  // run's commits ALREADY are, and settle is about what happens to them at the
  // end — which has not happened yet. An operator who decides mid-run that this
  // branch should go to the staging checkout instead of a pull request is
  // making a decision about the future, and nothing in the run's past depends
  // on the answer.
  'settle',
  // Changeable mid-run both ways, unlike `isolation` above: nothing about a
  // run's past depends on which class its next admission is scanned in, and
  // `Scheduler.reprioritize` carries the change to entries already waiting.
  'priority',
  // Changeable mid-run, and deliberately: turning the reviewer off is how an
  // operator stops a run that is reviewing more than they wanted, without
  // stopping the run. It lands on the next phase-finish.
  'reviewEachPhase',
  'reviewerPolicy',
  // Changeable mid-run, both of them, and for `reviewEachPhase`'s reason: an
  // operator who sees a run fanning out further than they meant, or spending
  // more cloud review than they meant, must be able to stop THAT without
  // stopping the run. `ultracode` lands on the next phase's prompt and
  // `ultraReview` on the next phase-finish.
  'ultracode',
  'ultraReview',
  'attachDefaultSkills',
  // The plan's QA gate itself, mid-run (control-tower phase 13, #31). It was
  // start-only while its three companions below were live, so an operator
  // could tune a reviewer they could not switch on. Turning it on writes
  // `test-status.md` (earlier complete phases backfilled `waived`) — a side
  // effect, not an impossibility — so the door asks for `QA_CONFIRM` and
  // `--allow-writes`; turning it off writes the plan's QA-gate line `off`.
  'qa',
  // Changeable mid-run, all three — see the comment on the start list. They
  // say how the reviewing is done once something has decided there is
  // reviewing to do.
  'qaMaxRounds',
  'qaModel',
  'qaEffort',
  // How long an approval card waits for a person before it times out
  // (control-tower phase 97, #140) — inside the hook call's hour, which is
  // its default and its ceiling. On both lists: an operator who will be away
  // must be able to shorten it — or lengthen it back — without stopping the run.
  'approvalTimeoutMinutes',
  // Changeable mid-run, both — see the start list. Neither creates anything on
  // disk (that is `qa`'s reason for being start-only): they only say how the
  // next recovery round is boarded and what it may spend.
  'qaFixStrategy',
  'qaRoundBudgetUsd',
  // Changeable mid-run both ways — see the start list (#14).
  'ladderPerRunRungs',
  'ladderPerPhaseRungs',
  'onLimit',
  'modelPolicy',
  // Phase 15's seven, every one read here too — three of them with a RULE
  // that lives at the door and in `applySettings`, not in this list (the
  // `isolation` precedent above: the list describes what the route READS).
  // `landing` and `conflictPolicy` move both ways: they decide what happens
  // when a phase settles, which has not happened yet for the phases to come.
  // `baseBranch` is read and refused with a 409 once the run's branch exists
  // — it was cut from the old word, and a new one would describe a fork that
  // never happened. `issuesMode` is read and may only TIGHTEN (file → draft →
  // off): loosening it mid-run would let sessions already boarded file on the
  // repository under a word nobody launched them with. `messaging`,
  // `worktreeRetention` and `maxConcurrentPerRepo` move both ways and land on
  // the next spawn, the next settle and the next admission.
  'baseBranch',
  'maxConcurrentPerRepo',
  'worktreeRetention',
  'landing',
  'conflictPolicy',
  'messaging',
  'issuesMode',
  // Three of the prelude's answers, changeable after launch (control-tower
  // phase 77, #101) — see the start list. `resumeOnRestart` is read at the next
  // console boot, `relay` at the next spawn, `accounts` at the next failover;
  // a pool naming no account this console knows is a 400, never an empty list
  // that would read as "every account".
  'resumeOnRestart',
  'relay',
  'accounts',
  // The session's environment (measured-console phase 6) — see the start list.
  'cacheTtlAb',
  'keepWarmSec',
  'subagentModel',
  'bashMaxOutput',
  // The platform's pieces (measured-console phase 12, B2 A10): how a person's
  // step meets its session, and who compacts a long one. Next-phase both.
  'humanStepMode',
  'compaction',
  'compactionWindow',
  // claude.ai connectors (console-token-usage C2) — see the start list.
  'claudeAiConnectors',
]);

/** Accepted on `start` and refused on `settings` — asserted, not assumed. */
export const START_ONLY_FIELDS = Object.freeze(
  RUN_START_FIELDS.filter((field) => !RUN_SETTINGS_FIELDS.includes(field)),
);

/**
 * The word a settings patch carries as `confirm` to turn a plan's QA gate on
 * (control-tower phase 13, #31): the patch creates `test-status.md`, and the
 * sheet says so before it posts. Without it the door refuses `qa` by name.
 */
export const QA_CONFIRM = /** @type {const} */ ('creates-test-status');

/**
 * WHEN a settings patch takes effect, per field (control-tower phase 13, #31).
 *
 * The sheet used to print one sentence — "applies from the next phase" — over
 * a form where it was true of half the fields: the scheduler and ladder inputs
 * are read at the loop's next decision, which is sooner than the next phase
 * and is the whole point of lowering `maxParallel` on a run fanning out
 * further than meant. Each word below is where the runner READS the field:
 *
 *   - `now`          the loop's next decision — an admission, a failure count,
 *                    a budget check, a wall, a rung, the permission hook's
 *                    next call — so it lands before anything else boards;
 *   - `next-phase`   a session's spawn (its argv, prompt, settings or MCP
 *                    file, its env) — the session running now keeps what it
 *                    was started with;
 *   - `next-finish`  a phase settling — the reviewers, QA's dispatch, the
 *                    landing and the tree it leaves;
 *   - `run-end`      the run settling its branch;
 *   - `next-restart` the console's next boot.
 * @typedef {'now'|'next-phase'|'next-finish'|'run-end'|'next-restart'} SettingEffect
 * @type {readonly SettingEffect[]}
 */
export const SETTING_EFFECT_WORDS = Object.freeze(
  /** @type {const} */ (['now', 'next-phase', 'next-finish', 'run-end', 'next-restart']),
);

/** What each effect word is CALLED beside a field — decided once, for the sheet and the docs. */
export const SETTING_EFFECT_LABELS = Object.freeze({
  now: 'Takes effect now',
  'next-phase': 'From the next phase to board',
  'next-finish': 'At the next phase-finish',
  'run-end': 'When the run settles',
  'next-restart': "At the console's next restart",
});

/**
 * Every field of `RUN_SETTINGS_FIELDS`, and when it takes effect — total, and
 * held so by `test/settings-live.test.ts` (SL-4). A field added to the door
 * without a row here is a field whose sheet label would have to guess.
 * @type {Readonly<Record<string, SettingEffect>>}
 */
export const SETTING_EFFECTS = Object.freeze({
  model: 'next-phase',
  effort: 'next-phase',
  // `maxLanes()` reads the run's own cap at every admission.
  maxParallel: 'now',
  autoRecover: 'now',
  autonomy: 'now',
  // It reaches the session as `--max-budget-usd`; the run's own budget below
  // is checked at every admission and every spend.
  phaseBudgetUsd: 'next-phase',
  runBudgetUsd: 'now',
  maxConsecutiveFailures: 'now',
  onlyPhases: 'now',
  phaseOptions: 'next-phase',
  skills: 'next-phase',
  mcpServers: 'next-phase',
  mcpPolicy: 'next-phase',
  // The hook classifier reads the profile off the live run on every call, so
  // the running phase stops being asked from its very next tool use.
  permissionProfile: 'now',
  permissionMode: 'next-phase',
  gitMode: 'next-phase',
  openPr: 'run-end',
  isolation: 'next-phase',
  settle: 'run-end',
  priority: 'now',
  reviewEachPhase: 'next-finish',
  reviewerPolicy: 'next-finish',
  ultracode: 'next-phase',
  ultraReview: 'next-finish',
  attachDefaultSkills: 'next-phase',
  // The gate is read by the board, so a verdict starts (or stops) holding
  // dependents from the next board read.
  qa: 'now',
  qaMaxRounds: 'next-finish',
  qaModel: 'next-finish',
  qaEffort: 'next-finish',
  approvalTimeoutMinutes: 'now',
  qaFixStrategy: 'next-phase',
  qaRoundBudgetUsd: 'next-phase',
  ladderPerRunRungs: 'now',
  ladderPerPhaseRungs: 'now',
  onLimit: 'now',
  modelPolicy: 'next-phase',
  baseBranch: 'next-phase',
  maxConcurrentPerRepo: 'now',
  worktreeRetention: 'next-finish',
  landing: 'next-finish',
  conflictPolicy: 'next-finish',
  messaging: 'next-phase',
  issuesMode: 'next-phase',
  resumeOnRestart: 'next-restart',
  relay: 'next-phase',
  accounts: 'now',
  // All four reach a session's spawn — its env or its argv; the session running
  // now keeps what it was started with.
  cacheTtlAb: 'next-phase',
  keepWarmSec: 'next-phase',
  subagentModel: 'next-phase',
  bashMaxOutput: 'next-phase',
  // Read at a session's spawn (its env, its hooks) and at its declaration.
  humanStepMode: 'next-phase',
  compaction: 'next-phase',
  compactionWindow: 'next-phase',
  // Read at a session's spawn — its env (console-token-usage C2).
  claudeAiConnectors: 'next-phase',
});

/**
 * The settings that cannot move while a lane of the run is in flight
 * (control-tower phase 13, #31) — they describe the checkout and the branch a
 * live session is committing in, and moving either under it changes how its
 * work lands. The sheet opens while a lane is wedged; the door refuses these
 * by name in one 409, applies the rest, and a value the run already has is
 * never refused (a form resubmits every field). `baseBranch` has its own door
 * rule — it is refused once the run's branch exists.
 */
export const LIVE_LANE_LOCKED_FIELDS = Object.freeze(/** @type {const} */ (['gitMode', 'isolation']));

/**
 * Fields a settings patch does not carry, and the verb that moves each
 * instead (control-tower phase 13, #31): moving a run's account checkpoints
 * its live sessions first, which is a different act from editing a budget.
 * The door refuses the field by naming the verb; the sheet links to it.
 */
export const SETTING_VERBS = Object.freeze({ accountId: 'switch-account' });

/** What one phase may override for itself (`PhaseOptions`, `phaseOptions()` in the route). */
export const PHASE_OPTION_FIELDS = Object.freeze([
  'model',
  'effort',
  'tools',
  'permissionMode',
  'skills',
  'skillsOff',
  'mcpServers',
  'mcpOff',
  'mcpPolicy',
  // The plugin kinds a phase's session loads beside the plan's (measured-console
  // phase 27): a phase's alone — no run-wide twin, since a set is never unioned across phases.
  'plugins',
  'autoApprove',
  // A phase may carve itself out of the run's answer in EITHER direction, like
  // `autoApprove` and unlike `skillsOff`: "fan out here" and "not here" are
  // both choices about one phase's work, and silence is what inherits the run's.
  'ultracode',
  // Who compacts this phase's sessions and at what window — the most specific
  // of `resolveCompaction`'s five levels (console-token-usage C1) — and whether
  // they load the account's claude.ai connectors, both values kept like
  // `ultracode` (C2): "not in this phase" is a choice.
  'compaction',
  'compactionWindow',
  'claudeAiConnectors',
]);

/**
 * A launch's answer to the plan git lines its strategy will not honour
 * (control-tower phase 11, #18) — `honour` makes the plan's lines hold where
 * the console can (a checkout of the run's own), `override` runs over them and
 * tells the sessions the concrete branch. Asked by the prelude's git-strategy
 * probe; the launch form sends it, every automatic door answers `override`.
 */
export const GIT_STRATEGY_ACKS = Object.freeze(/** @type {const} */ (['honour', 'override']));

/**
 * Which `--permission-mode` one phase's session starts in (control-tower phase
 * 11, #34), and which of the six places that may say it answered: the attempt's
 * Retry-with-edits, the run's per-phase choice, the plan's bullet, the plan's
 * line, the run's default — then `acceptEdits`.
 *
 * `resolvePhaseChoice`'s order with the plan split in two. A permission mode is
 * ONE answer, so the more specific statement wins at every step: overrides,
 * never unions, as `MCP policy:` does. `source` names the level in
 * `PhaseChoiceSource`'s words — the bullet and the line are both `plan`, the
 * run's default is `default` — and is undefined when nothing spoke and the
 * machine's own `acceptEdits` answers. A word off `PERMISSION_MODES` at any
 * level is not an answer and falls through.
 * @param {{ retry?: string, run?: string, planPhase?: string, planLine?: string, runDefault?: string }} [levels]
 * @returns {{ value: PermissionMode, source: PhaseChoiceSource | undefined }}
 */
export function resolvePermissionMode({ retry, run, planPhase, planLine, runDefault } = {}) {
  /** @param {string | undefined} word */
  const mode = (word) =>
    PERMISSION_MODES.includes(/** @type {PermissionMode} */ (word))
      ? /** @type {PermissionMode} */ (word)
      : undefined;
  const chosen = resolvePhaseChoice({
    retry: mode(retry),
    run: mode(run),
    plan: mode(planPhase) ?? mode(planLine),
    fallback: mode(runDefault),
  });
  return chosen.source
    ? { value: /** @type {PermissionMode} */ (chosen.value), source: chosen.source }
    : { value: DEFAULT_PERMISSION_MODE, source: undefined };
}

/**
 * Where a phase's model or effort came from: `retry` (this attempt's Retry with
 * edits) · `run` (this run's per-phase choice) · `plan` (the plan's own bullet) ·
 * `default` (the run's default) · `account` (the paying account's own default,
 * EI-21), strongest first.
 * @typedef {'retry'|'run'|'plan'|'default'|'account'} PhaseChoiceSource
 */

/**
 * What one phase runs as for one field (a model, an effort), resolved from the
 * four places that may say — and which of them answered.
 *
 * The order is the runner's and is never rearranged: the attempt, then the run's
 * per-phase choice, because both are more recent and more specific than the plan;
 * then the plan, the durable statement of what the phase needs; then the run's
 * default; last the account's own `defaultModel` / `defaultEffort` (measured-console
 * phase 17, EI-21), which answers only when neither the run nor the phase names
 * one. `source` is undefined only when nothing answered, which leaves the
 * machine's own default.
 *
 * ONE function with two readers (autopilot-token-drain phase 5): the runner boards
 * the phase with it (`optionsFor`), and the launch form's per-phase table shows it.
 * They were two copies of one rule, and run `deadaff9` launched with a form that
 * never said the plan's `high` sat below the run default's `max`. An empty string is
 * "no choice here", the per-phase select's own empty value.
 * @param {{ retry?: string, run?: string, plan?: string, fallback?: string, account?: string }} [levels]
 * @returns {{ value: string | undefined, source: PhaseChoiceSource | undefined }}
 */
export function resolvePhaseChoice({ retry, run, plan, fallback, account } = {}) {
  if (retry) return { value: retry, source: 'retry' };
  if (run) return { value: run, source: 'run' };
  if (plan) return { value: plan, source: 'plan' };
  if (fallback) return { value: fallback, source: 'default' };
  if (account) return { value: account, source: 'account' };
  return { value: undefined, source: undefined };
}

/**
 * A plan's `**Model:**` bullet, read as the model the phase will be started on.
 *
 * The match keeps the whole model token, not just the family word. It used to
 * collapse to a bare alias, which meant a plan that carefully asked for
 * `claude-opus-5[1m]` ran on plain `opus`: the one part of the name the operator
 * wrote on purpose — the window — was the part thrown away. The server reads the
 * bullet through this function, so the launch form can show exactly that token.
 * @param {string | undefined} text
 * @returns {string | undefined}
 */
export function planModelOf(text) {
  const source = text ?? '';
  const match = /\b(?:claude-)?(?:fable|opus|sonnet|haiku)(?:-[0-9a-z.]+)*(?:\[1m\])?/i.exec(source);
  if (!match) return undefined;
  return withWindowNote(match[0].toLowerCase(), source.slice(match.index + match[0].length));
}


/**
 * A 1M window written as PROSE right after the model name — `claude-opus-5-5
 * (1M window)`, `` `opus` (Opus 5.5, 1M context) `` — opening the text that
 * follows it: a parenthetical, behind an optional closing backtick, naming
 * `1M` as a word. `scripts/phase-graph.sh` `_model_window` is the bash twin.
 */
export const ONE_M_WINDOW_NOTE = /^[`\s]*\((?:[^)]*[^\w.])?1\s?m(?:\W[^)]*)?\)/i;

/**
 * The model a plan line asked for, with the window its prose named
 * (control-tower phase 13, #91's second item): a "(1M window)" after the name
 * was read as decoration and dropped, so a pinned run boarded without the
 * window it asked for. The note reads as the `[1m]` suffix every reader of a
 * model acts on; a model that already carries it is left alone.
 * @param {string} model the model token as read
 * @param {string} after the text right after it on the line
 * @returns {string}
 */
export function withWindowNote(model, after) {
  return /\[1m\]$/i.test(model) || !ONE_M_WINDOW_NOTE.test(after ?? '') ? model : `${model}[1m]`;
}

/**
 * The five effort levels the CLI accepts, lowest first — what a form offers
 * beside a model (the launch form, a retry's edits, the supervisor's pair).
 */
export const EFFORT_LEVELS = Object.freeze(/** @type {const} */ (['low', 'medium', 'high', 'xhigh', 'max']));

/**
 * The same, for `**Effort:**` — one of the five levels the CLI accepts, or nothing.
 * @param {string | undefined} text
 * @returns {string | undefined}
 */
export function planEffortOf(text) {
  const match = /\b(low|medium|high|xhigh|max)\b/i.exec(text ?? '');
  return match ? match[1].toLowerCase() : undefined;
}

/**
 * Where a plan orders its OWN reviewer inside the building session — what the
 * launch form advises from when `reviewEachPhase` would review the same diff a
 * second time (autopilot-token-drain phase 5; run `deadaff9` paid for both on
 * every phase it finished).
 *
 * Two shapes count, and only as orders:
 * - `dispatch` (any tense) with a reviewer at most 3 words after it —
 *   `dispatch ONE fresh-context reviewer`, `dispatches a code-reviewer subagent`;
 * - a `subagent_type` whose value names a reviewer —
 *   `subagent_type: feature-dev:code-reviewer`. `subagent_type: Explore` is not one.
 * A sentence negated before the match ("No remaining phase dispatches a reviewer
 * agent") orders nothing, and "a reviewer's verdict → dispatch the `Agent`" puts
 * the reviewer BEFORE the verb, which is talk about one.
 *
 * Narrow on purpose: an advisory that fires on a plan merely discussing reviews
 * teaches an operator to ignore it. One mention per section — the nearest `##` to
 * `####` heading above it, `''` before any — and at most five.
 * @param {string | undefined} markdown
 * @returns {{ section: string, excerpt: string }[]}
 */
export function inPlanReviewers(markdown) {
  const text = markdown ?? '';
  const headings = [...text.matchAll(/^#{2,4}\s+(.+?)\s*$/gm)].map((m) => ({
    at: m.index ?? 0,
    title: m[1],
  }));
  const orders =
    /\bdispatch(?:es|ed|ing)?\s+(?:[\w`'’()-]+\s+){0,3}?[\w`:-]*reviewers?\b|\bsubagent_type\W{0,4}[\w:-]*review/gi;
  const negated = /\b(?:no|not|never|without|nor|cannot|can['’]t|don['’]t|doesn['’]t|removed)\b/i;
  /** @type {{ section: string, excerpt: string }[]} */
  const found = [];
  const sections = new Set();
  for (const match of text.matchAll(orders)) {
    const at = match.index ?? 0;
    const lead = sentenceLead(text, at);
    if (negated.test(lead)) continue;
    const section = headings.filter((heading) => heading.at < at).pop()?.title ?? '';
    if (sections.has(section)) continue;
    sections.add(section);
    const words = text
      .slice(at - lead.length, at + match[0].length + 160)
      .replace(/\s+/g, ' ')
      .trim();
    found.push({ section, excerpt: words.length > 240 ? `${words.slice(0, 239).trimEnd()}…` : words });
    if (found.length === 5) break;
  }
  return found;
}

/**
 * The part of the sentence before `at`: back to the nearest sentence end, blank
 * line, list marker or heading, whichever is closest.
 * @param {string} text
 * @param {number} at
 * @returns {string}
 */
function sentenceLead(text, at) {
  const window = text.slice(Math.max(0, at - 400), at);
  const pieces = window.split(/[.!?;][)"'’*_`\]]*\s+|\n\s*\n|\n\s*(?:[-*+]|\d+\.)\s+|\n#{1,6}\s/);
  return pieces[pieces.length - 1] ?? '';
}

/**
 * The briefings a claude ticket may ask the server to compose — its `intent`.
 * Absent is a bare session with the operator's own `prompt`.
 *
 * `plan` authors a plan, `recovery` repairs a parked phase, `qa` reviews one.
 * `fix` fixes ONE issue with no plan at all (#29), and `issue` investigates an
 * operator's complaint into one issue draft (#30) — both Pro, and so are their
 * words here: the free tree's list is the first three, so its refusal names
 * only doors it has (control-tower phase 12). Read by identity: `agent.ts`
 * validates against it and `SessionMeta.intent` derives from it.
 */
export const AGENT_INTENTS = Object.freeze(
  /** @type {const} */ ([
    'plan',
    'recovery',
    'qa',
  ]),
);

/**
 * @typedef {(typeof AGENT_INTENTS)[number]} AgentIntent
 */

/**
 * What `POST /api/agent/ticket` takes for the two launches this form mints —
 * a QA review and a recovery. Not a run: an agent ticket opens ONE interactive
 * session, so it has no budget, no git strategy and no per-phase matrix.
 *
 * `cols`/`rows` are carried by the caller (`estimateTerminalSize`), not by the
 * form: the pty is born at the size the browser can see, which is a property of
 * the viewport rather than of the launch.
 */
export const AGENT_TICKET_FIELDS = Object.freeze([
  'intent',
  'slug',
  'phase',
  'runId',
  'recoveryClass',
  'activate',
  'model',
  'effort',
  'permissionProfile',
  'permissionMode',
  'prompt',
  // The plan wizard's 8 KB operator brief — read by `buildAgentLaunch` since
  // the wizard shipped, and unlisted here until Phase 14, because the test
  // that was meant to catch that was anchored on a route head that does not
  // exist and had been scanning an empty string.
  'brief',
  // The issues a plan-from-issues ticket is about, as `owner/repo#12` REFS.
  // Refs and not text: the server resolves them against its own issue cache and
  // composes the "Issues to solve" section itself, so nine selected issues cost
  // the operator's 8 KB brief nothing (`server/issues/prompt.ts`). A fix ticket
  // carries exactly one (control-tower phase 12, #29).
  'issues',
  'skills',
  // One session, one standing opt-in: a ticket that says `ultracode` gets the
  // line in its prompt and nothing else changes. `ultraReview` is deliberately
  // NOT here — a ticket opens an interactive session with no branch of its own
  // and no phase-finish to hang a cloud review on.
  'ultracode',
  'resume',
  'accountId',
  'cols',
  'rows',
]);
