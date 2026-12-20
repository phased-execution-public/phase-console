/**
 * The opening values of the form, and where each came from.
 *
 * Moved out of `run-setup.tsx` in Phase 8 so the review stage and the tests
 * can ask the same question the form asks — "what does this launch open on,
 * and why" — without rendering anything. The order of precedence is the same
 * everywhere and is the reason this is one function:
 *
 *   **the run's own record** beats **this browser's last launch of the plan**
 *   beats **a Settings ▸ Automation preference** beats **the shipped default**.
 *
 * A resume that re-derived from preferences would silently re-attach something
 * the operator had unticked; a fresh run that ignored preferences would make
 * Settings ▸ Automation decorative; and a memory that outranked a run would
 * turn a continue into a different run from the one being continued.
 */

import { type AccountView, type RunState, automationPrefs } from '@/data/api';
import { standingOf } from '@shared/account-standing.js';
import { runPriority } from '@shared/orchestration-model.js';
import { isolationMode, settleOf } from '@shared/worktree-model.js';
import { DEFAULT_MODEL_POLICY } from '@shared/run-lifecycle.js';
import { DEFAULT_CACHE_TTL_AB, DEFAULT_COMPACTION } from '@shared/run-settings.js';
import { DEFAULTS } from './defaults';
import type { LaunchMemory } from './memory';
import { REMEMBERED_FIELDS } from './memory';
import type { RunSetupContext, RunSetupMode } from './modes';
import { shows } from './modes';
import { EMPTY, formatAccounts, formatPhases, type RunSetupField, type RunSetupValues } from './schema';

/**
 * Where a value came from, once the form and its seed are compared — the
 * provenance every control, tile and review row says beside the value. The
 * words are deliberate and exhaustive:
 * - **from defaults** — this console's own shipped fallback.
 * - **from Settings** — a preference the operator set in Settings ▸ Automation:
 *   chosen, so the review lists it, where an untouched default it does not.
 * - **from this run** — the run's stored record, which outranks a preference.
 * - **from the plan** — the plan's own bullet (a phase's model, its skills).
 * - **from your last launch** — what this browser launched this plan with last
 *   time (`memory.ts`); outranks a preference, never a run.
 * - **from preset** — a posture picked in the preset row (`presets.ts`): chosen, not typed.
 * - **changed here** — the operator touched it; this launch differs.
 */
export type Source = 'defaults' | 'prefs' | 'run' | 'plan' | 'last-launch' | 'preset' | 'changed';

export const PROVENANCE_WORDS: Readonly<Record<Source, string>> = Object.freeze({
  defaults: 'from defaults',
  prefs: 'from Settings',
  run: 'from this run',
  plan: 'from the plan',
  'last-launch': 'from your last launch',
  preset: 'from preset',
  changed: 'changed here',
});

/**
 * Which of the seven it is. `seed` is what the form opened on and `origin` is
 * where THAT came from, so a value equal to its seed reports the seed's origin
 * and anything else reports `changed`. By JSON, because half these values are
 * arrays and objects, and a reference check would call every render a change.
 */
export function sourceOf(value: unknown, seed: unknown, origin: Source): Source {
  return JSON.stringify(value) === JSON.stringify(seed) ? origin : 'changed';
}

/** Where each field's opening value came from, so provenance can say so. */
export type Origins = Partial<Record<RunSetupField, Source>>;

export type AutomationPrefs = ReturnType<typeof automationPrefs>;

export interface SeedInput {
  run: RunState | null;
  /** The folded preferences — every key answered, defaults filled in. */
  prefs: AutomationPrefs;
  /**
   * The preferences AS STORED — only the keys somebody set. This is what
   * tells "from Settings" apart from "from defaults": `prefs` above answers
   * every key, and cannot say whether the answer was chosen.
   */
  rawPrefs?: Record<string, unknown>;
  qaMode?: string;
  context: RunSetupContext;
  defaultSkills: string[];
  /** This browser's last launch of the plan, when there was one. Null is "never". */
  memory?: LaunchMemory | null;
  /**
   * The machine login's standing words when it refuses a start (`machineRefusal`) — a new run
   * then opens on `auto`, never on an account it cannot start on (steady-console phase 27, #545).
   */
  machineRefusal?: string | null;
}

/**
 * Why the machine login refuses a start now, in its standing's words (`Signed out`), or null —
 * read from `shared/account-standing.js`, the one place an account's standing is decided.
 */
export function machineRefusal(
  accounts: readonly AccountView[] | undefined,
  now = Date.now(),
): string | null {
  const machine = accounts?.find((account) => account.builtIn);
  if (!machine) return null;
  const standing = standingOf(machine, { accounts: accounts ?? [], now });
  return standing.refusesStart ? standing.words : null;
}

/**
 * Which stored preference key answers each preference-seeded field. A field
 * whose key is present in the raw preferences opened "from Settings"; one
 * whose key is absent opened on the shipped default that `automationPrefs`
 * filled in.
 */
const PREF_SOURCE: Readonly<Partial<Record<RunSetupField, readonly string[]>>> = Object.freeze({
  gitMode: ['gitMode'],
  openPr: ['openPrOnComplete'],
  settle: ['settle', 'openPrOnComplete'],
  isolation: ['isolation'],
  reviewEachPhase: ['reviewEachPhaseByDefault'],
  reviewerPolicy: ['reviewerPolicy'],
  attachDefaultSkills: ['attachDefaultSkills'],
  mcpPolicy: ['mcpPolicy'],
  autoRecover: ['autoRecoverByDefault'],
  // Phase 15's seven, each under the key `server/config.ts` stores it as.
  baseBranch: ['baseBranch'],
  maxConcurrentPerRepo: ['maxConcurrentPerRepo'],
  worktreeRetention: ['worktreeRetention'],
  landing: ['landing'],
  conflictPolicy: ['conflictPolicy'],
  messaging: ['messaging'],
  issuesMode: ['issuesMode'],
});

export function seedFor(mode: RunSetupMode, input: SeedInput): [RunSetupValues, Origins] {
  const { run, prefs, context, defaultSkills } = input;
  const rawPrefs = input.rawPrefs ?? {};
  const origins: Origins = {};
  const mark = <K extends RunSetupField>(field: K, from: Source) => {
    origins[field] = from;
  };
  const values: RunSetupValues = { ...EMPTY };

  if (mode === 'defaults') {
    values.attachDefaultSkills = prefs.attachDefaultSkills;
    values.qa = prefs.qaByDefault;
    values.gitMode = prefs.gitMode;
    values.openPr = prefs.openPrOnComplete;
    // Through the fold, not from the newer key alone: a `config.json` written
    // before this setting existed carries only `openPrOnComplete`, and the
    // server hands it back beside a `settle` that is merely the shipped
    // default. Reading `prefs.settle` directly would show that operator a form
    // saying "open a pull request" over a preference that says the opposite.
    values.settle = settleOf({ settle: prefs.settle, openPr: prefs.openPrOnComplete });
    values.isolation = prefs.isolation;
    values.reviewEachPhase = prefs.reviewEachPhaseByDefault;
    values.reviewerPolicy = prefs.reviewerPolicy;
    values.autoRecover = prefs.autoRecoverByDefault;
    values.mcpPolicy = prefs.mcpPolicy;
    // Phase 15's seven — the defaults page edits the preferences themselves,
    // so every one opens on the folded preference (the console's own default
    // where nobody set one). The ref and the cap are shown as the words the
    // console holds: on this page they ARE the console's answer.
    values.baseBranch = prefs.baseBranch;
    values.maxConcurrentPerRepo = String(prefs.maxConcurrentPerRepo);
    values.worktreeRetention = prefs.worktreeRetention;
    values.landing = prefs.landing;
    values.conflictPolicy = prefs.conflictPolicy;
    values.messaging = prefs.messaging;
    values.issuesMode = prefs.issuesMode;
    return [values, origins];
  }

  if (mode === 'qa' || mode === 'recovery') {
    // A review opens on what the PLAN asked for this phase, when it asked;
    // a recovery opens on nothing, because "the machine's default" is the
    // honest answer for a session whose job is to read and fix.
    values.model = mode === 'qa' ? (context.qaModel ?? '') : '';
    values.effort = mode === 'qa' ? (context.qaEffort ?? '') : '';
    if (mode === 'qa' && (context.qaModel || context.qaEffort)) {
      mark('model', 'plan');
      mark('effort', 'plan');
    }
    values.permissionProfile = 'guarded';
    // The activation box opens TICKED: somebody asking for a review on a plan
    // that gates nothing usually means it to start gating.
    values.qa = mode === 'qa' && Boolean(context.activate);
    values.skills = context.planSkills ?? [];
    if (context.planSkills?.length) mark('skills', 'plan');
    values.attachDefaultSkills = prefs.attachDefaultSkills && defaultSkills.length > 0;
    if (values.attachDefaultSkills && 'attachDefaultSkills' in rawPrefs) mark('attachDefaultSkills', 'prefs');
    return [values, origins];
  }

  if (mode === 'session' || mode === 'plan' || mode === 'fix') {
    values.model = DEFAULTS.model;
    values.effort = DEFAULTS.effort;
    // A fix opens at the run default the server would apply — accept edits —
    // so the form shows the mode the session will get (control-tower phase 12).
    values.permissionProfile = mode === 'fix' ? 'trusted' : 'guarded';
    values.permissionMode = mode === 'fix' ? 'acceptEdits' : '';
    // The wizard's ticket has no attach flag, so a ticked box means the names
    // ride inside `skills` — `buildLaunch` does the merge.
    values.attachDefaultSkills = prefs.attachDefaultSkills && defaultSkills.length > 0;
    if (values.attachDefaultSkills && 'attachDefaultSkills' in rawPrefs) mark('attachDefaultSkills', 'prefs');
    return [values, origins];
  }

  // start | continue | phase | live — the run answers for itself where it can.
  values.model = run?.model ?? DEFAULTS.model;
  values.effort = run?.effort ?? (run ? '' : DEFAULTS.effort);
  values.modelPolicy = run?.modelPolicy ?? DEFAULT_MODEL_POLICY;
  values.autonomy = run?.autonomy ?? DEFAULTS.autonomy;
  // Absent has always meant `guarded` on disk for an EXISTING run; a run that
  // does not exist yet opens on the client default.
  values.permissionProfile = run?.permissionProfile ?? (run ? 'guarded' : DEFAULTS.permissionProfile);
  // A new run never opens on an account it cannot start on (steady-console phase 27, #545).
  values.accountId = run?.accountId ?? (input.machineRefusal ? 'auto' : 'default');
  values.onLimit = run?.onLimit ?? 'switch';
  values.phaseBudgetUsd = run?.phaseBudgetUsd == null ? '' : String(run.phaseBudgetUsd);
  values.runBudgetUsd = run?.runBudgetUsd == null ? '' : String(run.runBudgetUsd);
  values.gitMode = run?.gitMode ?? (run ? 'default-branch' : prefs.gitMode);
  values.openPr = run?.openPr ?? (run ? true : prefs.openPrOnComplete);
  // The same fold, one source further along: an EXISTING run answers from its
  // own two fields (`settleOf` reads `openPr` when it predates `settle`), and
  // a run that does not exist yet answers from the preference the same way.
  values.settle = run
    ? settleOf(run as { settle?: unknown; openPr?: unknown })
    : settleOf({ settle: prefs.settle, openPr: prefs.openPrOnComplete });
  // Isolation seeds like the reviewer rather than like `openPr`: absent on an
  // existing run means QUEUE, not "fall back to the preference". A live run's
  // form must open on what the run IS — showing it as isolated because the
  // preference says so is how an operator saves a settings patch believing they
  // changed nothing and gets a 409 for the raise they did not know they made.
  values.isolation = run ? isolationMode(run.isolation) : prefs.isolation;
  // The class and the chain answer from the RUN when there is one, with no
  // preference behind either: a priority is a statement about this plan
  // against the others queued beside it, so a machine-wide default for it
  // would be a default about nothing. Absent on a run means `normal` and no
  // chain, which is what every run file written before this feature says.
  values.priority = runPriority(run?.priority);
  values.startAfter = run?.startAfter ?? '';
  // Phase 15's seven. An EXISTING run answers for itself — an absent word on
  // a real run means the owner's default (or, for the ref and the cap, "the
  // console's"), never "fall back to the preference": a live run's form must
  // open on what the run IS. A fresh start takes the preference for the four
  // words and for retention; the ref and the cap open EMPTY on a fresh start,
  // because empty is the honest word for "the plan's line, else the console's
  // preference" — writing the console's number into the run would freeze a
  // preference the operator may change tomorrow.
  values.baseBranch = run?.baseBranch ?? '';
  values.maxConcurrentPerRepo = run?.maxConcurrentPerRepo ? String(run.maxConcurrentPerRepo) : '';
  values.worktreeRetention = run
    ? (run.worktreeRetention ?? prefs.worktreeRetention)
    : prefs.worktreeRetention;
  values.landing = run ? (run.landing ?? EMPTY.landing) : prefs.landing;
  values.conflictPolicy = run ? (run.conflictPolicy ?? EMPTY.conflictPolicy) : prefs.conflictPolicy;
  values.messaging = run ? (run.messaging ?? EMPTY.messaging) : prefs.messaging;
  values.issuesMode = run ? (run.issuesMode ?? EMPTY.issuesMode) : prefs.issuesMode;
  // A run answers for itself; a fresh start takes the preference. Absent on
  // the run means OFF, not "fall back to the pref" — unlike `openPr`, whose
  // absent-under-new-branch state means true.
  values.reviewEachPhase = run ? Boolean(run.reviewEachPhase) : prefs.reviewEachPhaseByDefault;
  values.reviewerPolicy = run
    ? run.reviewerPolicy === 'may-hold'
      ? 'may-hold'
      : 'comment-only'
    : prefs.reviewerPolicy;
  // No preference for either: both spend, and an opt-in that spends is chosen
  // for a run in front of somebody. A run answers for itself; a fresh start is
  // off. (`off` and absent are one state on disk, which is why this reads the
  // word rather than a boolean.)
  values.ultracode = Boolean(run?.ultracode);
  values.ultraReview = run?.ultraReview ?? 'off';
  // A live run's sheet shows the plan's gate as it IS (control-tower phase 13,
  // #31): the box turns it on or off; every launch still starts unticked.
  values.qa = mode === 'live' ? /^on\b/.test(input.qaMode ?? '') : false;
  // A run that EXISTS answers for itself, empty list included: `state.skills`
  // is deleted when empty, so an absent list on a real run means the operator
  // turned them all off — re-seeding the machine defaults over that would make
  // the box impossible to untick.
  values.skills = run ? (run.skills ?? []) : [];
  values.attachDefaultSkills = run ? false : prefs.attachDefaultSkills && defaultSkills.length > 0;
  values.mcpServers = run?.mcpServers ?? [];
  // An EXISTING run with no `mcpPolicy` is `continue` (absent means that on
  // disk, including on runs written before the key existed), so a resume must
  // not silently pick up a `require` preference the run never had.
  values.mcpPolicy = run?.mcpPolicy ?? (run ? 'continue' : prefs.mcpPolicy);
  values.autoRecover = run ? Boolean(run.autoRecover) : prefs.autoRecoverByDefault;
  values.maxParallel = run?.maxParallel ? String(run.maxParallel) : '';
  values.maxConsecutiveFailures = run?.maxConsecutiveFailures ? String(run.maxConsecutiveFailures) : '';
  values.approvalTimeoutMinutes = run?.approvalTimeoutMinutes ? String(run.approvalTimeoutMinutes) : '';
  // The QA-fix pair (control-tower phase 22): a run answers for itself — the
  // live sheet sends the round budget whenever it shows it, so a sheet that
  // opened empty over a run's own ceiling would clear it on Apply. Empty on a
  // fresh start: the strategy's silence is `resume`, the budget's no ceiling.
  values.qaFixStrategy = run?.qaFixStrategy ?? '';
  values.qaRoundBudgetUsd = run?.qaRoundBudgetUsd == null ? '' : String(run.qaRoundBudgetUsd);
  // The run's own rung caps — never the preference, which an empty box already
  // means. Tested as numbers, not truthiness: 0 is a cap, and a live patch
  // sends an empty box as `null`, which would CLEAR it.
  values.ladderPerRunRungs = typeof run?.ladderPerRunRungs === 'number' ? String(run.ladderPerRunRungs) : '';
  values.ladderPerPhaseRungs =
    typeof run?.ladderPerPhaseRungs === 'number' ? String(run.ladderPerPhaseRungs) : '';
  // The session's environment (measured-console phase 6): a run answers for
  // itself, each absent at its default — a live sheet that opened empty over a
  // run's own word would clear it on Apply.
  values.cacheTtlAb = run?.cacheTtlAb ?? DEFAULT_CACHE_TTL_AB;
  values.keepWarmSec =
    typeof run?.keepWarmSec === 'number' && run.keepWarmSec > 0 ? String(run.keepWarmSec) : '';
  values.subagentModel = run?.subagentModel ?? '';
  values.bashMaxOutput = typeof run?.bashMaxOutput === 'number' ? String(run.bashMaxOutput) : '';
  // The platform's pieces (measured-console phase 12), the same way: a run
  // with no word of its own leaves the console to decide.
  values.humanStepMode = run?.humanStepMode ?? '';
  values.compaction = run?.compaction ?? DEFAULT_COMPACTION;
  values.compactionWindow = typeof run?.compactionWindow === 'number' ? String(run.compactionWindow) : '';
  // A run answers for itself; there is no preference (console-token-usage C2).
  values.claudeAiConnectors = Boolean(run?.claudeAiConnectors);
  // CLEARED for a continue, not seeded from the run — client-11.
  //
  // The dialog's own description promises "the scope is cleared — a continue
  // never silently inherits a single-phase run", and `modes.ts` repeats it in
  // a comment; the seed said the opposite. An operator who ran `only phase 3`,
  // watched it halt and pressed Continue expecting the rest of the plan got a
  // box pre-filled with `3` and a payload that carried it.
  //
  // Fixed by making the BEHAVIOUR match the promise rather than the promise
  // match the behaviour, because the two errors are not equal: a continue that
  // silently re-narrows leaves fourteen phases unrun and looks like a finished
  // plan, while a continue that widens runs work the operator was going to ask
  // for anyway — and the box is right there to narrow again.
  values.onlyPhases = mode === 'phase' || mode === 'continue' ? '' : formatPhases(run?.onlyPhases);
  values.phaseOptions = run?.phaseOptions ?? {};
  // The prelude's answers (phase 11): an EXISTING run answers for itself (a
  // resume keeps them; the door re-reads nothing), a fresh start opens on the
  // shipped words — continue after a restart, no relay — and an EMPTY account
  // list the Decisions stage fills from the plan's clause once the prelude
  // answers. A waiver is acknowledged per launch, never carried over.
  values.resumeOnRestart = run?.resumeOnRestart ?? true;
  values.relay = run?.relay ?? 'off';
  // The run's default permission mode (control-tower phase 11): its own, or
  // none — the plan's line, then `acceptEdits`, answers a fresh start.
  values.permissionMode = run?.permissionMode ?? '';
  // Answered per launch, like a waiver: a resume keeps what its launch answered.
  values.gitStrategyAck = '';
  values.accounts = run ? formatAccounts(run.accounts) : '';
  values.acknowledgedWaivers = [];
  values.manifestOverride = '';
  // Probe 5's answers are the draft's own, like a waiver: asked per launch.
  values.verifyAnswers = { approve: [], waive: [] };

  for (const field of RUN_SEEDED) mark(field, run ? 'run' : 'defaults');

  if (!run) {
    // A preference-seeded field whose key somebody SET opened from Settings.
    for (const [field, keys] of Object.entries(PREF_SOURCE) as [RunSetupField, readonly string[]][]) {
      if (keys.some((key) => rawPrefs[key] !== undefined)) mark(field, 'prefs');
    }
    // Then this browser's last launch of the plan, over the preference and
    // under the run — only the remembered fields, only the ones this mode
    // shows, and each one says so.
    const memory = input.memory?.values;
    if (memory) {
      for (const field of REMEMBERED_FIELDS) {
        const value = memory[field];
        if (value === undefined || !shows(mode, field)) continue;
        Object.assign(values, { [field]: value });
        mark(field, 'last-launch');
      }
    }
  }
  return [values, origins];
}

/**
 * Fields whose opening value comes from the run when there is one.
 *
 * ⚠️ **This list is the PROVENANCE, and a field seeded from the run and left
 * out of it lies to the operator.** `src()` reads `origins[field] ?? 'defaults'`,
 * so an unlisted field renders *from defaults* under a value it actually took
 * off the run — and provenance exists precisely so somebody can tell a value
 * they are inheriting from one they are about to change. Four fields were
 * seeded at the bottom of `seedFor` and never marked here: `settle`,
 * `reviewEachPhase`, `reviewerPolicy` and `attachDefaultSkills`.
 *
 * The test for membership is the seed expression, not the field's importance:
 * if it reads `run ? … : …`, it belongs here. `qa` deliberately does NOT —
 * it is a hard `false` for every mode and takes nothing from either side, so
 * claiming it came from the run would be the same lie in the other direction.
 */
export const RUN_SEEDED = [
  'model',
  'effort',
  'modelPolicy',
  'autonomy',
  'permissionProfile',
  'accountId',
  'onLimit',
  'phaseBudgetUsd',
  'runBudgetUsd',
  'gitMode',
  'openPr',
  'settle',
  'isolation',
  'priority',
  'startAfter',
  'baseBranch',
  'maxConcurrentPerRepo',
  'worktreeRetention',
  'landing',
  'conflictPolicy',
  'messaging',
  'issuesMode',
  'reviewEachPhase',
  'reviewerPolicy',
  'ultracode',
  'ultraReview',
  'skills',
  'attachDefaultSkills',
  'mcpServers',
  'mcpPolicy',
  'autoRecover',
  'maxParallel',
  'maxConsecutiveFailures',
  'approvalTimeoutMinutes',
  'qaFixStrategy',
  'qaRoundBudgetUsd',
  'ladderPerRunRungs',
  'ladderPerPhaseRungs',
  'cacheTtlAb',
  'keepWarmSec',
  'subagentModel',
  'bashMaxOutput',
  'humanStepMode',
  'compaction',
  'compactionWindow',
  'claudeAiConnectors',
  'onlyPhases',
  'phaseOptions',
  'resumeOnRestart',
  'relay',
  'accounts',
  'permissionMode',
] as const satisfies readonly RunSetupField[];

/**
 * What a fresh console launches with when nobody has set anything — the
 * shipped baseline every summary row is compared against. Computed through
 * the seed rather than written out, so it cannot drift from what a launch
 * actually opens on.
 */
export const BASELINE: Readonly<RunSetupValues> = Object.freeze({
  ...seedFor('start', {
    run: null,
    prefs: automationPrefs(undefined),
    rawPrefs: {},
    context: {},
    defaultSkills: [],
  })[0],
  // The account list a fresh console launches with once the prelude answers
  // for a plan naming none: the machine login, no minimum. The seed itself
  // leaves the field empty until the prelude fills it (`run-setup.tsx`), so the
  // shipped answer is stated here rather than read out of a fetch.
  accounts: 'default:0',
});
