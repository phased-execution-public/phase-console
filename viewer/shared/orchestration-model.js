/**
 * The words the operator steers the queue in, owned once.
 *
 * `worktree-model.js` owns how a run is CHECKED OUT; this file owns the
 * orthogonal question of what runs FIRST. Three knobs, and they are deliberately
 * three rather than one number:
 *
 *   RUN_PRIORITIES        which class an admission is scanned in  (a setting)
 *   ORCHESTRATION_VERBS   what an operator can do to the queue    (an action)
 *   the hold/chain holders   why an entry is not moving           (a reason)
 *
 * None of them reorders anything by itself. Priority is an INPUT to the same
 * deterministic first-fit scan the scheduler has always run; hold and the
 * `startAfter` chain are pseudo-holders that make an entry skip, in exactly the
 * vocabulary the queue page already renders a throttle or a boarding window in.
 * The scheduler never invents an order — that is the whole reason this is data
 * and not a heuristic, and it is why the aging/starvation promotion survives
 * priority unchanged: a class is a preference, and starvation is a bug.
 *
 * ⚠️ Data only, no imports — the client bundles this module and `node --test`
 * imports it directly, so it must stay free of anything either cannot resolve.
 * `test/vocab-owners.test.ts` registers every list here: a second spelling of
 * one anywhere under `shared/`, `server/` or `client/src/` fails that scan.
 */

/**
 * Which class an admission is scanned in.
 *
 * Ordered most-urgent first, and that order IS the scan order — `indexOf` on
 * this array is the rank, so adding a class between two others is one edit
 * here rather than a comparator somewhere else.
 *
 * **Absent means `normal`**, the same omission convention `isolation` and
 * `gitMode` use and for the same reason: every run file written before
 * priorities existed must keep meaning exactly what it meant, and the safe
 * answer must be the one you get by saying nothing.
 * @typedef {'high'|'normal'|'low'} RunPriority
 * @type {readonly RunPriority[]}
 */
export const RUN_PRIORITIES = Object.freeze(/** @type {const} */ (['high', 'normal', 'low']));

/** The class a run is in when it never said. Named, so no reader re-types it. */
export const DEFAULT_PRIORITY = /** @type {const} */ ('normal');

/** What the operator reads next to each choice. */
export const PRIORITY_LABELS = Object.freeze({
  high: 'High — scanned before everything that is not starving',
  normal: 'Normal — the shipped behaviour, first come first served',
  low: 'Low — yields to everything until it starves, then it does not',
});

/**
 * Coerce anything at all to a class, by EXACT literal.
 *
 * The `isolationMode()` rule, for the same reason: a typo in a run file, a
 * stale client or a hand-edited checkpoint must never be what moves a run to
 * the front of the queue. Only the three words, spelled exactly; everything
 * else — including `'High'`, `1`, `true` and `undefined` — reads as `normal`.
 * @param {unknown} value
 * @returns {RunPriority}
 */
export function runPriority(value) {
  return RUN_PRIORITIES.includes(/** @type {never} */ (value))
    ? /** @type {RunPriority} */ (value)
    : DEFAULT_PRIORITY;
}

/**
 * Where a class sits in the scan. Lower is scanned first.
 *
 * A free function rather than a comparator so both languages of this codebase
 * — the scheduler's sort and the client's queue rendering — rank identically
 * without either owning the rule.
 * @param {unknown} value
 * @returns {number}
 */
export function priorityRank(value) {
  return RUN_PRIORITIES.indexOf(runPriority(value));
}

/**
 * What an operator may do to the queue, by name.
 *
 * `hold`/`release` are RUN-level and durable — they live on the run's
 * checkpoint, so a held run is still held after a console restart. `bump` is
 * PHASE-level, and durable too since control-tower phase 99 (#135): it names
 * one phase, and its mark lives on that phase's record rather than on the
 * queue entry, so the entry a restart or a retry re-creates is born bumped.
 * `QUEUE_VERBS` below is these three reaching one phase, and four more.
 * @typedef {'hold'|'release'|'bump'} OrchestrationVerb
 * @type {readonly OrchestrationVerb[]}
 */
export const ORCHESTRATION_VERBS = Object.freeze(/** @type {const} */ (['hold', 'release', 'bump']));

/**
 * The pseudo-holder `slug` a held run's entries wait on.
 *
 * A held entry is not blocked by scope, so it must not be described as if it
 * were — the queue page reads `slug`/`owner` off a holder and would otherwise
 * say a plan was waiting for itself.
 */
export const HOLD_HOLDER = /** @type {const} */ ('hold');

/** The pseudo-holder `slug` an entry chained behind another plan waits on. */
export const CHAIN_HOLDER = /** @type {const} */ ('chain');

/**
 * The pseudo-holder `slug` every entry waits on while the whole fleet is frozen.
 *
 * A third holder rather than a wider reading of the first two, because it
 * answers a different question: `hold` is about ONE plan standing aside,
 * `chain` is about one plan following another, and this is about the console as
 * a whole having been switched off at the wall. The queue page has to be able
 * to say which of the three it is — an operator reading "held" against eleven
 * queued entries goes looking for eleven holds they never set.
 */
export const FLEET_HOLDER = /** @type {const} */ ('fleet freeze');

/**
 * The sentence every entry shows while the fleet is frozen. One function, for
 * the reason `chainReason` is one: the server writes it into the holder and the
 * client renders it, and two spellings of it would be a fourth vocabulary.
 *
 * A restart's hold is no freeze: its `by` is already the whole sentence — "a
 * restart asked for by operator over api from local is waiting for the live
 * sessions to finish" — so it is returned as it stands (steady-console phase
 * 11, N-39). Wrapped, it read "the console is frozen by a restart by asked
 * for by …" on every queued entry.
 * @param {string|undefined} by
 * @param {string} [scope] - The hold's scope: `restart` for a restart's own hold.
 * @param {{ owner?: { slug: string; phase: number } | null; until?: string | null; lapsed?: boolean }} [gates] - A release gate's hold (`kind: 'gates'`): its sentence names the gate's plan and phase.
 * @returns {string}
 */
export function fleetFreezeReason(by, scope, gates) {
  if (gates) return gatesHoldReason(gates);
  if (scope === 'restart') return by || 'a restart is waiting for the live sessions to finish';
  return by ? `the console is frozen by ${by}` : 'the console is frozen';
}

/**
 * The sentence a queue entry or a heavy seat shows while a release gate's hold binds it (steady-console
 * phase 21, #434): it names the gate's plan and phase, and what part of the hold is standing.
 * @param {{ owner?: { slug: string; phase: number } | null; until?: string | null; lapsed?: boolean }} gates
 * @returns {string}
 */
export function gatesHoldReason(gates) {
  const gate = gates.owner
    ? `the release gate of ${gates.owner.slug} phase ${gates.owner.phase}`
    : 'a release gate';
  if (gates.lapsed) return `${gate} holds plans that reach its repository`;
  const until = gates.until ? ` until ${gates.until}` : '';
  return `${gate} holds new lanes and heavy jobs for a quiet machine${until}`;
}

/**
 * The promise a run stopped by the console's own shutdown makes: nothing needs
 * doing, it continues once the console is back. The runner writes it into
 * `finishedReason`, and it is true only while no hold that outlives the process
 * binds the run — so a card never shows it except through `heldStopReason`
 * (control-tower phase 81, #93).
 */
export const SHUTDOWN_CONTINUES = 'it continues by itself once the console is back';

/**
 * A hold named the way a stopped run must name it: who, when, and the one act
 * that ends it. The console's own freeze (no `scope`) is thawed here; the fleet
 * supervisor's machine hold is released there; a restart's hold lifts by itself
 * with the process.
 *
 * Measured 2026-09-24 (#93): a freeze survived a launchd restart while every
 * run's card said it "continues by itself", a Resume answered 200 and changed
 * nothing, and an agent spent seven minutes finding the console-wide flag.
 * @param {{ at?: string | null, by?: string | null, scope?: string } | null | undefined} hold
 * @returns {string}
 */
export function fleetHoldSentence(hold) {
  const by = hold?.by ? ` by ${hold.by}` : '';
  const at = hold?.at ? ` at ${hold.at}` : '';
  if (hold?.scope === 'machine') return `held machine-wide${by}${at} — release the hold to continue`;
  // A restart's `by` is a whole sentence (N-39): quoted as it stands.
  if (hold?.scope === 'restart') {
    return `${hold.by || 'held by a restart'}${hold.at ? ` (since ${hold.at})` : ''} — that hold lifts by itself once the restart is done`;
  }
  return `frozen console-wide${by}${at} — thaw to continue`;
}

/**
 * A stored stop reason, read through the hold that binds its run now. While a
 * hold binds, the `SHUTDOWN_CONTINUES` promise is replaced by the hold's own
 * sentence; a restart's hold lifts with the process, so under it the promise
 * stands — it is true. A reason that promised nothing keeps its own words.
 * @param {string} reason
 * @param {{ at?: string | null, by?: string | null, scope?: string } | null | undefined} hold
 * @returns {string}
 */
export function heldStopReason(reason, hold) {
  if (
    !hold ||
    hold.scope === 'restart' ||
    typeof reason !== 'string' ||
    !reason.includes(SHUTDOWN_CONTINUES)
  ) {
    return reason;
  }
  return reason.replace(SHUTDOWN_CONTINUES, fleetHoldSentence(hold));
}

/**
 * The sentence a chained entry shows. One function, because the server writes
 * it into the holder and the client renders it, and a chain that said two
 * different things on two surfaces would be a fourth vocabulary.
 * @param {string} slug
 * @returns {string}
 */
export function chainReason(slug) {
  return `waiting for ${slug} to settle`;
}

/**
 * The sentence a held run's entries show.
 * @param {string|undefined} by
 * @returns {string}
 */
export function holdReason(by) {
  return by ? `held by ${by}` : 'held';
}

/**
 * What an operator may do to ONE phase's place in the queue (control-tower
 * phase 99, #135 B and E) — `POST /api/queue/<verb>`, each naming an entry by
 * id or a phase by `{slug, phase}`.
 *
 * The run-level three above, reaching an entry, and four more. Every one is
 * DURABLE, unlike the bump `ORCHESTRATION_VERBS` describes: the mark lives on
 * the phase's own record (`PhaseRecord.queueControl`), so it survives the
 * entry being re-created — a retry, a wrap-up, a relaunch, a restart — until
 * the operator changes it or the phase boards.
 *
 *   - `bump`     to the front of its class, most recent first; spent when it boards;
 *   - `hold`     stays in the queue, never admitted, until `release`;
 *   - `release`  lifts a hold and a deferral;
 *   - `defer`    a hold that ends by itself at `until`;
 *   - `withdraw` out of the queue: the run boards its other phases instead;
 *   - `requeue`  back in, at its seniority — or at the front (`position: 'front'`);
 *   - `reorder`  a plan's phases as a list: the listed ones first, in that order.
 */
export const QUEUE_VERBS = Object.freeze(
  /** @type {const} */ ([...ORCHESTRATION_VERBS, 'defer', 'withdraw', 'requeue', 'reorder']),
);

/** @typedef {(typeof QUEUE_VERBS)[number]} QueueVerb */

/**
 * WHY an entry sits where it does (control-tower phase 99, #135 A.2) — the
 * scan's own keys, most significant first, which is the order the queue page
 * names them in: a dependency before its dependants, an aged-out reservation,
 * the class, an operator's bump, and then seniority — the oldest of queue
 * age, hint time and park expiry (phase 86), which is first come first served.
 * @type {readonly string[]}
 */
export const QUEUE_ORDER_KEYS = Object.freeze([
  'dependency',
  'reserved',
  'class',
  'pinned',
  // An operator's order (one-pool phase 39, #380): ranked at the bump key.
  'order',
  'bumped',
  'policy',
  'share',
  'seniority',
]);

/** The pseudo-holder `slug` an entry an operator HELD waits on — its own, not its run's (`HOLD_HOLDER`). */
export const ENTRY_HOLD_HOLDER = /** @type {const} */ ('held entry');

/** The pseudo-holder `slug` a DEFERRED entry waits on until its clock passes. */
export const DEFER_HOLDER = /** @type {const} */ ('deferred');

/**
 * The words an operator's queue mark is shown in: who, and why when they said.
 * @param {{ by?: string, reason?: string }|null|undefined} mark
 * @returns {string}
 */
function markWords(mark) {
  const by = mark?.by ? ` by ${mark.by}` : '';
  return `${by}${mark?.reason ? ` — ${mark.reason}` : ''}`;
}

/**
 * The sentence an entry an operator held shows.
 * @param {{ by?: string, reason?: string }|null|undefined} mark
 * @returns {string}
 */
export function entryHoldReason(mark) {
  return `held in the queue${markWords(mark)}`;
}

/**
 * The sentence a deferred entry shows.
 * @param {{ until: string, by?: string, reason?: string }} mark
 * @returns {string}
 */
export function deferReason(mark) {
  return `deferred until ${mark.until}${markWords(mark)}`;
}

/**
 * The sentence a bumped entry shows — "moved ahead by …".
 * @param {{ by?: string, reason?: string }|null|undefined} mark
 * @returns {string}
 */
export function bumpReason(mark) {
  return `moved ahead${markWords(mark)}`;
}

/**
 * The sentence a withdrawn phase shows.
 * @param {{ by?: string, reason?: string }|null|undefined} mark
 * @returns {string}
 */
export function withdrawnReason(mark) {
  return `withdrawn from the queue${markSince(mark)}${markWords(mark)}`;
}

/**
 * When a mark was made, to the minute — " since 2026-10-28 22:26Z" — or
 * nothing when it carries no moment (steady-console phase 22, #483: a
 * three-day-old withdrawal read like one made a minute ago).
 * @param {{ at?: string }|null|undefined} mark
 * @returns {string}
 */
function markSince(mark) {
  const at = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(typeof mark?.at === 'string' ? mark.at : '');
  return at ? ` since ${at[1]} ${at[2]}Z` : '';
}

/**
 * The refusal of a verb that would board a WITHDRAWN phase (steady-console
 * phase 22, #483) — Retry, `resume-phase`, `board-at-boundary`. A withdrawal
 * is somebody's deliberate word, so a press never lifts it by itself: the
 * sentence says when, by whom and why, and the one call that does.
 * @param {{ at?: string, by?: string, reason?: string }|null|undefined} mark
 * @param {string} slug
 * @param {number} phase
 * @returns {string}
 */
export function withdrawnRefusal(mark, slug, phase) {
  return (
    `Phase ${phase} of ${slug} is ${withdrawnReason(mark)}, so nothing was done — a press never lifts a withdrawal. ` +
    `Re-queue it first (Re-queue on the Queue page, or POST /api/queue/requeue {"slug":"${slug}","phase":${phase}}), then press again.`
  );
}

/* ------------------------------------------------------------------ *
 * Lanes, policies and capacity (control-tower phase 100, #135 C D F G)
 * ------------------------------------------------------------------ */

/**
 * What an operator may do to a LANE — rows of the one operator verb table
 * (`verb-model.js`), beside phase 90's isolation verbs, and each a
 * `POST /api/lane/<verb>` naming `{slug, phase}`:
 *
 *   - `pin`           the phase takes its plan's NEXT lane: while it waits in
 *                     the queue for a lane, none of its run's other entries
 *                     boards ahead of it; spent when it boards;
 *   - `unpin`         lifts a pin;
 *   - `reserve`       the next lane on its scope is KEPT for it — when the lane
 *                     named in `lane` ends, or at once — even while it is
 *                     parked or not yet queued: nothing else on that scope, and
 *                     nothing into the freed slot, boards until it does;
 *   - `unreserve`     lifts a reservation;
 *   - `yield`         a live lane hands off at its next safe point and its
 *                     lane goes, reserved, to the named phase or the head of
 *                     the queue — no sibling re-board can take it in between;
 *   - `unkeep`        a KEPT lane is let go (steady-console phase 14, #475):
 *                     the phase's `keepsLane` — its own job still running, its
 *                     uncommitted paths — stops holding its siblings off the
 *                     tree; the phase itself stays queued or parked as it was
 *                     (unlike `queue/withdraw`, whose landing boards nothing);
 *   - `isolate-phase` one phase runs in a worktree of its own (phase 90);
 *   - `isolate`       the run switches to isolation at its next boundary.
 *
 * A pin and a reservation are marks on the phase's RECORD, like phase 99's
 * words, so they survive a pause, a retry, a wrap-up and a restart. Neither
 * widens a scoped run (`onlyPhases`): a phase outside its run's scope is
 * refused, so a pin never breaks `honestScopedFinish`.
 */
export const LANE_VERBS = Object.freeze(
  /** @type {const} */ ([
    'pin',
    'unpin',
    'reserve',
    'unreserve',
    'yield',
    'unkeep',
    'isolate-phase',
    'isolate',
  ]),
);

/** The lane verbs that are marks on a phase's record — applied by `applyQueueControl`, like phase 99's. */
export const LANE_MARK_VERBS = Object.freeze(/** @type {const} */ (['pin', 'unpin', 'reserve', 'unreserve']));

/** @typedef {(typeof LANE_VERBS)[number]} LaneVerb */
/** @typedef {(typeof LANE_MARK_VERBS)[number]} LaneMarkVerb */

/** The pseudo-holder `slug` a run's other entries wait on while one of its phases is pinned. */
export const PIN_HOLDER = /** @type {const} */ ('pinned');

/** The pseudo-holder `slug` an entry waits on while a lane on its scope is reserved for another phase. */
export const RESERVATION_HOLDER = /** @type {const} */ ('lane reservation');

/** The pseudo-holder `slug` every NEW admission waits on while the machine is loaded. */
export const LOAD_HOLDER = /** @type {const} */ ('machine load');

/** The pseudo-holder `slug` an admission waits on while every one of the console's sessions is busy. */
export const SESSION_CAP_HOLDER = /** @type {const} */ ('session cap');

/**
 * The sentence a run's other entry shows while one of its phases is pinned.
 * @param {string} slug
 * @param {number} phase
 * @param {{ by?: string, reason?: string }|null|undefined} mark
 * @returns {string}
 */
export function pinHoldReason(slug, phase, mark) {
  return `${slug} P${phase} is pinned next${markWords(mark)} — it takes its plan's next lane`;
}

/**
 * The sentence an entry shows while a lane on its scope is reserved for another phase.
 * @param {{ slug: string, phase: number, lane?: { slug: string, phase: number|null }|null, by?: string, reason?: string }} r
 * @returns {string}
 */
export function reservationReason(r) {
  const from = r.lane
    ? ` (the lane ${r.lane.slug}${r.lane.phase != null ? ` P${r.lane.phase}` : ''} gave up)`
    : '';
  return `a lane is reserved for ${r.slug} P${r.phase}${from}${markWords(r)} — nothing else on its scope boards until it does`;
}

/**
 * The scheduling policies (#135 F.24; #128 asks 2–3) — per console, and per
 * plan over the console's. Each orders ONLY what the classes and an
 * operator's word leave tied: a policy promotes an entry within its class,
 * behind a pin and a bump, ahead of the fair-share turn and seniority.
 *
 *   - `seniority`      the default (phase 86): first come, first served;
 *   - `blocker-first`  a phase a sibling declared itself `blocked` on, or one
 *                      whose committed WIP is red on the shared branch
 *                      (`wipRed`), goes first — and a red WIP's owner holds
 *                      its siblings until it boards (their gate is its red);
 *   - `critical-path`  a phase on its plan's critical path goes first, the
 *                      longest remaining chain first.
 */
export const SCHEDULING_POLICIES = Object.freeze(
  /** @type {const} */ (['seniority', 'blocker-first', 'critical-path']),
);

/** @typedef {(typeof SCHEDULING_POLICIES)[number]} SchedulingPolicy */

export const DEFAULT_SCHEDULING_POLICY = /** @type {const} */ ('seniority');

/** How a policy is named on the queue page and in Settings. */
export const SCHEDULING_POLICY_LABELS = Object.freeze({
  seniority: 'Seniority — first come, first served',
  'blocker-first': 'Blocker first — what siblings wait on goes first',
  'critical-path': 'Critical path — the longest remaining chain first',
});

/**
 * A stored or requested policy word, or the default for anything else.
 * @param {unknown} value
 * @returns {SchedulingPolicy}
 */
export function schedulingPolicy(value) {
  return /** @type {readonly unknown[]} */ (SCHEDULING_POLICIES).includes(value)
    ? /** @type {SchedulingPolicy} */ (value)
    : DEFAULT_SCHEDULING_POLICY;
}

/** Is this word a scheduling policy? @param {unknown} value @returns {value is SchedulingPolicy} */
export function isSchedulingPolicy(value) {
  return /** @type {readonly unknown[]} */ (SCHEDULING_POLICIES).includes(value);
}

/**
 * The machine-load guard (#135 G.27): ON by default, holding NEW admissions
 * while the machine is busy. Live lanes are never touched. `loadGuardFactor: 0`
 * switches it off.
 *
 * Since one-pool phase 26 (#243, #223) it gates on what the CPU is DOING, not
 * on the 5-minute load average: macOS counts every runnable and short-lived
 * process in the average, so it read 36 while two-thirds of a 14-core machine
 * was idle, and it lags a burst by minutes. The reading is the share of every
 * core's time spent busy over the last 30 s (`os.cpus()` deltas — macOS's
 * `host_processor_info`), against `busyLimit`; the 5-minute average is kept
 * only as a CEILING, `factor × cores × LOAD_CEILING_RATIO`, for the machine
 * that is genuinely saturated. The one setting moves both: the busy limit is
 * `CPU_BUSY_LIMIT × factor / DEFAULT_LOAD_FACTOR`, held to 5–98 %.
 */
export const DEFAULT_LOAD_FACTOR = 1.5;

/** The share of the CPU busy, over `CPU_WINDOW_MS`, above which new work waits at the default factor. */
export const CPU_BUSY_LIMIT = 0.85;

/** The window the CPU-busy share is read over. */
export const CPU_WINDOW_MS = 30_000;

/** The 5-minute average is a ceiling only: new work waits above `factor × cores ×` this. */
export const LOAD_CEILING_RATIO = 2;

/**
 * The guard's setting from the console's preferences: its factor, or null when off.
 * @param {{ loadGuardFactor?: unknown }|null|undefined} prefs
 * @returns {number|null}
 */
export function loadGuardFactor(prefs) {
  const raw = prefs?.loadGuardFactor;
  if (raw === undefined || raw === null) return DEFAULT_LOAD_FACTOR;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_LOAD_FACTOR;
  return n === 0 ? null : n;
}

/**
 * The CPU-busy limit a factor sets (one-pool phase 26): the default factor is
 * `CPU_BUSY_LIMIT`, and the factor scales it — 2.0 lets the machine run busier,
 * 1.0 holds new work sooner. Null when the guard is off.
 * @param {number|null} factor
 * @returns {number|null}
 */
export function busyLimitOf(factor) {
  if (!factor) return null;
  return (
    Math.round(Math.min(0.98, Math.max(0.05, (CPU_BUSY_LIMIT * factor) / DEFAULT_LOAD_FACTOR)) * 100) / 100
  );
}

/**
 * What the supervisor does about load this console did not make (steady-console
 * phase 21, N-11): `suggest` (the default) raises at most one suggestion per
 * episode, `never` raises none. The guard itself — what holds this console's
 * own lanes — is `loadGuardFactor`'s, whatever this says.
 */
export const CAPACITY_PAUSES = Object.freeze(/** @type {const} */ (['suggest', 'never']));

/** @typedef {(typeof CAPACITY_PAUSES)[number]} CapacityPause */

/** How a capacity-pause word is named in Settings, with what it does after a dash. */
export const CAPACITY_PAUSE_LABELS = Object.freeze({
  suggest: 'Suggest — the supervisor offers one hold per stretch of load this console did not make',
  never: 'Never — the supervisor never suggests holding for load this console did not make',
});

export const DEFAULT_CAPACITY_PAUSE = /** @type {const} */ ('suggest');

/**
 * The stored `capacityPause`, or the default for anything else.
 * @param {{ capacityPause?: unknown }|null|undefined} prefs
 * @returns {CapacityPause}
 */
export function capacityPauseOf(prefs) {
  return isCapacityPause(prefs?.capacityPause) ? prefs.capacityPause : DEFAULT_CAPACITY_PAUSE;
}

/** Is this word a capacity-pause word? @param {unknown} value @returns {value is CapacityPause} */
export function isCapacityPause(value) {
  return /** @type {readonly unknown[]} */ (CAPACITY_PAUSES).includes(value);
}

/**
 * One reading of the machine's load against the guard — what the scheduler
 * holds on, the supervisor's `machine-load` detector reads (#224) and the
 * queue page shows.
 *
 * `busy` is the CPU-busy share over the window (0–1), or null before two
 * samples exist — the ceiling alone then decides. `threshold` is the 5-minute
 * average's ceiling (its name kept for every reader written before phase 26).
 * `cause` names what is holding: `cpu`, `ceiling`, or null.
 *
 * Since steady-console phase 21 (N-11) the guard counts the load THIS console
 * made. `own` is the share of the machine its own process trees use (0–1),
 * null when it could not be read: the machine-wide rule then stays in force —
 * an unread figure is never a zero. Read, it holds on `cpu` when it reaches
 * `busyLimit` and on `ceiling` when `avg5 × own / busy` passes the ceiling;
 * `ownShare` is `own / busy`, the part of the busy machine that is this
 * console's. `foreign` is true when the machine is over its line and the guard
 * is not holding — the load somebody else made. `capacityPause` is echoed when
 * the sample carries it.
 * @param {{ avg5: number, cores: number, factor: number|null, busy?: number|null, own?: number|null,
 *   capacityPause?: 'suggest'|'never' }} sample
 * @returns {{ avg5: number, cores: number, factor: number|null, threshold: number|null, busy: number|null,
 *   busyLimit: number|null, own: number|null, ownShare: number|null, foreign: boolean, holding: boolean,
 *   cause: 'cpu'|'ceiling'|null, capacityPause?: 'suggest'|'never' }}
 */
export function loadReading(sample) {
  const cores = Math.max(1, Math.round(sample.cores || 1));
  const avg5 = Math.round((Number(sample.avg5) || 0) * 100) / 100;
  const factor = sample.factor ?? null;
  const threshold = factor ? Math.round(factor * cores * LOAD_CEILING_RATIO * 100) / 100 : null;
  /** @param {unknown} value @returns {number|null} */
  const share = (value) => {
    const raw = value === null || value === undefined ? NaN : Number(value);
    return Number.isFinite(raw) ? Math.round(Math.min(1, Math.max(0, raw)) * 100) / 100 : null;
  };
  const busy = share(sample.busy);
  const own = share(sample.own);
  const ownShare =
    own !== null && busy !== null && busy > 0 ? Math.min(1, Math.round((own / busy) * 100) / 100) : null;
  const busyLimit = busyLimitOf(factor);
  /** @type {'cpu'|'ceiling'|null} */
  let cause = null;
  let foreign = false;
  if (threshold !== null) {
    const machineCpu = busy !== null && busyLimit !== null && busy >= busyLimit;
    const machineCeiling = avg5 > threshold;
    if (own === null) {
      cause = machineCpu ? 'cpu' : machineCeiling ? 'ceiling' : null;
    } else {
      // The ceiling the console's own load makes: its part of the average. With no
      // busy figure to take a part of, the whole average is the best figure there is.
      const ownAvg = busy === null ? avg5 : busy > 0 ? avg5 * Math.min(1, own / busy) : 0;
      cause = busyLimit !== null && own >= busyLimit ? 'cpu' : ownAvg > threshold ? 'ceiling' : null;
      foreign = cause === null && (machineCpu || machineCeiling);
    }
  }
  return {
    avg5,
    cores,
    factor,
    threshold,
    busy,
    busyLimit,
    own,
    ownShare,
    foreign,
    holding: cause !== null,
    cause,
    ...(sample.capacityPause ? { capacityPause: sample.capacityPause } : {}),
  };
}

/** A share as a whole percentage. @param {number} share */
function percent(share) {
  return `${Math.round(share * 100)} %`;
}

/**
 * The sentence every held admission shows while the machine is loaded — the
 * real CPU beside the load figure, so a hold can be judged at a glance (#243).
 * @param {{ avg5: number, cores: number, factor: number|null, threshold: number|null,
 *   busy?: number|null, busyLimit?: number|null, cause?: 'cpu'|'ceiling'|null,
 *   own?: number|null, foreign?: boolean }} reading
 * @returns {string}
 */
export function loadReason(reading) {
  const cpu = reading.busy === null || reading.busy === undefined ? null : percent(reading.busy);
  const own = reading.own === null || reading.own === undefined ? null : percent(reading.own);
  const mine = own !== null ? `; this console's own trees ${own}` : '';
  if (reading.foreign) {
    const over =
      cpu !== null &&
      reading.busyLimit &&
      reading.busy !== null &&
      reading.busy !== undefined &&
      reading.busy >= reading.busyLimit
        ? `CPU ${cpu} over the last 30 s, over ${percent(reading.busyLimit)}`
        : `5-min load ${reading.avg5} over its ceiling ${reading.threshold}${cpu !== null ? `; CPU ${cpu}` : ''}`;
    return `the machine is busy with load this console did not make — ${over}${mine}; new work boards as usual`;
  }
  const head =
    reading.cause === 'cpu' && reading.busyLimit && (own !== null || cpu !== null)
      ? own !== null && cpu !== null
        ? `this console is busy — its own trees use CPU ${own} over the last 30 s, over ${percent(reading.busyLimit)} (the machine ${cpu}; 5-min load ${reading.avg5} on ${reading.cores} cores)`
        : `the machine is busy — CPU ${cpu} over the last 30 s, over ${percent(reading.busyLimit)} (5-min load ${reading.avg5} on ${reading.cores} cores)`
      : `the machine is loaded — 5-min load ${reading.avg5} over its ceiling ${reading.threshold} ` +
        `(${reading.factor} × ${reading.cores} cores × ${LOAD_CEILING_RATIO}${cpu !== null ? `; CPU ${cpu}` : ''}${mine})`;
  return `${head}; new work boards when it drops, and live lanes carry on`;
}

/**
 * How many heavy verification jobs — a full suite, a build, a `verify:local` —
 * the MACHINE runs at once (one-pool phase 26, #327): every console's
 * baselines and §Verification lines share it through `<stateHome>/fleet/jobs/`.
 * One per seven cores, at least one: two on a 14-core laptop, the number the
 * hub measured as the point where suites start slowing each other to an hour.
 * @param {number} cores
 * @returns {number}
 */
export function heavyJobBudget(cores) {
  return Math.max(1, Math.floor(Math.max(1, Math.round(cores || 1)) / 7));
}
