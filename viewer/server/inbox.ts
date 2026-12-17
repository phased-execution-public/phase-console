/**
 * The unified inbox — the one list of everything that needs a person, decided
 * by a pure function from facts somebody else gathered.
 *
 * Before this file the console had eight separate answers to "is anything
 * waiting on me?": the dashboard's `demands()`, the push catalogue's
 * `needs-you` category, the ladder's errands, the approval cards, the accounts
 * page's signed-out banner, the MCP status chips, the per-plan health issues
 * and the lock table. Each was right about its own corner and none of them
 * could be counted, because nothing could say whether a halted-run card, the
 * errand under it and the push that announced it were three asks or one. A
 * badge cannot be built out of eight opinions, and an ask nobody can name is an
 * ask nobody can dismiss.
 *
 * So: one builder, one identity, one order.
 *
 * ------------------------------------------------------------------
 * Why this file is pure, and what that buys
 * ------------------------------------------------------------------
 *
 * `buildInbox(facts, now)` touches no filesystem, spawns no subprocess, reads
 * no clock of its own and imports no `Service`. Every fact it needs arrives in
 * the argument, already fetched. Three reasons, each a real cost avoided:
 *
 *   - **the engine may not be reached from here.** `gateStatus` and `qaMode`
 *     shell out to `scripts/phase-graph.sh`; layer 1 is authoritative and JS
 *     never recomputes it (CLAUDE.md). A builder that could reach the engine
 *     would put a `spawn` on the SSE path — one per gated phase, per poll;
 *   - **the whole inbox is testable with a hand-built object.** The pure/
 *     performer split is exactly `views/dashboard/now.tsx`: `demands()` decides
 *     WHICH remedies exist and why one is unavailable, `actions.tsx` performs
 *     them. That is what lets "a halted run offers Recover & continue and
 *     Dismiss, and Recover is flagged without --allow-run" be a fact a test
 *     asserts with no server, no fetch mock and no click;
 *   - **a snapshot stays a snapshot.** `lockPresence` arrives as a resolved map
 *     rather than a callback for the same reason `SchedulerDeps.locks` is
 *     synchronous: an answer that could change between two questions inside one
 *     build produces a list that contradicts itself.
 *
 * The acks half below is the one thing here that does touch disk, and it is
 * kept in this file rather than in `store.ts` because an acknowledgement is
 * meaningless without the identity that keys it.
 *
 * ------------------------------------------------------------------
 * The four rules this file is built around
 * ------------------------------------------------------------------
 *
 * **1. Identity comes from `shared/attention-model.js` and is never
 * re-derived.** `inboxItemId` and `sortInbox` are imported by identity, not
 * copied. An id minted a second way is an ack key that drifts, and a drifting
 * ack key asks the operator the same question again after a restart — the
 * failure the shared module's header sets out at length.
 *
 * **2. An ack older than the item's own `since` is not an ack.** The thing came
 * back. A wall that was signed in and fell over again, a QA row that went
 * pending → fail, a lock released and retaken: all of them keep their id (they
 * are the same ask, about the same thing) and move their clock, and the clock
 * is what says "this is new". Where a fact carries no stable start clock at all
 * (an account is signed out; a server needs auth; neither records WHEN) the
 * item's `since` is empty and the ack stands — un-acking those is `pruneAcks`'
 * job, called by the route with the ids the build produced, so an item that
 * goes away and comes back loses its ack by having been absent.
 *
 * **3. A capability flag never hides an item — it only disables the action, and
 * names the flag.** A console started without `--allow-run` still has to be
 * told its run is parked on a permission card; hiding the card because the
 * button would not work is the dead end these cards were built to end. So the
 * item is always raised, and `InboxAction.flag` is set on the actions that
 * cannot be taken. See `gatedBy` for the one place that decision lives.
 *
 * **4. Every `href` is built by a `shared/routes.js` helper or by `routeFor`,
 * never by concatenation.** `#/plan/<slug>/autopilot` was written by hand at
 * two call sites, the tab is registered as `run`, and an unknown tab is not an
 * error the router reports — it falls back silently. Every approval
 * notification for the life of that feature opened the wrong tab with nothing
 * saying so. `test/route-contract.test.ts` holds the server to the client's own
 * route table; `test/inbox.test.ts` holds this builder to the same assertion.
 *
 * ------------------------------------------------------------------
 * What is NOT here
 * ------------------------------------------------------------------
 *
 * `stall` and `ruling` were declared in the shared vocabulary and PRODUCED BY
 * NOBODY in Phase 4; both landed later — the stall from the run records' own
 * clocks against `STALL_META`, the ruling from the plans' ledgers. Since
 * zero-touch phase 12 a ruling that names its decision key is a row of its
 * own carrying `remember: plan|global` (the feedback loop chapter 10 ZTD-7
 * found missing: 2 315 rulings that reached no plan and no default); an
 * un-keyed one stays folded into its phase's fyi row. They were in the kind
 * list, the labels and the ack file's key space from the first day precisely
 * so that landing their detector changed no type, no route and no stored ack.
 */

import { brokerPermission, type PermissionDetail } from './permissions/walls.ts';
import { grantRuleOf } from './permissions/grants.ts';
import { GRANT_SCOPE_WORDS, riskOf } from '../shared/turn-model.js';
import { qaVerdictGiven } from '../shared/plan-vocab.js';
import type { HumanStep } from './human-steps.ts';
import { HUMAN_STEP_FOLDS, KIND_META, humanStepView, type HumanStepView } from '../shared/human-step-model.js';
import { accountCauses } from '../shared/account-standing.js';
import { HALT_CATEGORY_LABELS, categoryOfSituation, humanStepCategory, type HaltCategory } from '../shared/halt-categories.js';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  ACK_ABSENT_GRACE_MS, RULING_KIND_LABELS, SESSION_ASK_WAIT_KINDS, STALL_META, VERIFY_HANG_FRACTION,
  VERIFY_HANG_OVERDUE_MS, deriveAttention, inboxItemId, parseInboxItemId, situationRaises, sortInbox,
  type InboxKind, type InboxSeverity,
} from '../shared/attention-model.js';
import { DECISION_KEYS, type DecisionKey } from '../shared/decisions-model.js';
import { instantWords, proofWords } from '../shared/proof-words.js';
import { rungLabel } from '../shared/ladder-model.js';
import { POLICY_DEFAULTS, isAnswerWord } from '../shared/policy-model.js';
import { recommendedOption } from '../shared/relay-model.js';
import { phaseHref, planHref, toHash } from '../shared/routes.js';
import { OPERATOR_ISSUE_SCOPE } from '../shared/issues-model.js';
import { parseSituationKey, situationLabel } from '../shared/situation-model.js';
import { isPersonErrand } from '../shared/recovery-model.js';
import { itemOfErrand, ledgerTurn, rowState, turnOf, withRowWords, type TurnView } from './turn/fold.ts';
import { isRunRequestOf } from './turn/run-requests.ts';
import { parsePromptRef, SESSION_PROMPT_SOURCE } from './turn/session-prompt.ts';
import {
  actTitle, composeErrandTitle, composeStepRow, boundToRun, gateOption, identityAsk, shortTitle, stepGateOf, supervisorTitle, type ApprovalBlock, type AskFacts,
  type TurnOption,
} from './turn/compose.ts';
import { askFor, askOptionsFor, type BoundAskOption } from './runner/ladder.ts';
import { isLiveStatus } from '../shared/status-vocab.js';
import { ISOLATED, pairKey } from '../shared/worktree-model.js';
import { INSTANCE_STATE_DIR } from './config.ts';
import { log } from './log.ts';
import { GATES_ENV_FALLBACK } from './analysis/gates.ts';
import { routeFor } from './push/catalogue.ts';
import { EXTEND_CHOICES_MIN } from './runner/approvals.ts';
import { isDueErrand } from './runner/run-index.ts';
import { KEEPER_STATUSES } from './runner/state.ts';
import { waitBudgetEndOf } from './runner/wait-budget.ts';
import type { Presence } from '../shared/run-lifecycle.js';
import { phaseSettledWell, undrivenPhases } from '../shared/run-lifecycle.js';
import { liveErrandHow, MAX_WATCH_REFS, parseWatchRef, pollableRefs, watchEligible } from './watch-refs.ts';
import { checkRouteOf } from './turn/verdict.ts';
import { holdBinds } from './fleet-hold.ts';
import { UPDATE_SKILL_COMMAND, copyCommit, type SkillCopyReport } from './skill-copy.ts';

/* ------------------------------------------------------------------ *
 * The wire shapes
 *
 * These mirror `client/src/data/api/inbox.ts` field for field — that file was
 * agreed in Phase 3 and is already exported from the client's api barrel, so
 * it is the frozen contract and this is the implementation of it. TypeScript
 * types erase at runtime and cannot be imported across the client/server
 * boundary here, so the pair is held together by `test/inbox.test.ts` (every
 * kind and severity this file emits must be a member of the shared vocabulary,
 * which `test/attention-model.test.ts` in turn holds equal to the client's
 * unions, word for word and in order) — and, since Phase 6, by the type
 * checker too: the unions are IMPORTED above rather than only forwarded, so
 * every `kind:` and `severity:` literal below is checked against them. The
 * bare re-export this line used to be created no local binding, which is why
 * both names were silently `any` here for as long as they have existed.
 * ------------------------------------------------------------------ */

export type { InboxKind, InboxSeverity };

/** One thing a person can do about an item, as the server spells it. */
export type InboxAction = {
  verb: string;
  label: string;
  endpoint: string;
  method: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
  /**
   * Set when — and only when — the capability that gates this action is OFF on
   * this console, so `flag` reads as "this cannot be pressed; restart with
   * `--allow-<flag>`". `InboxAction` has no `disabled` field, so this is the
   * only channel the reason has; making it present-only-when-off means a
   * client renders the disabled state from one fact rather than joining two,
   * which is where a second implementation of the rule would start.
   */
  flag?: string;
  /**
   * This action can carry words, and THIS is the body key they go in.
   *
   * A client performs an action verbatim — endpoint, method and body come off
   * the server and nothing maps a verb to a URL. A note breaks that the moment
   * the client has to know that a gate wants `note` and a permission card
   * wants `reason`, so the server says which. Absent means the action takes no
   * words, and a surface offering a box for it would be offering to send
   * something nowhere.
   *
   * Optional by construction: the field is merged in only when the operator
   * actually typed something, so an empty box is the same request as no box.
   */
  says?: InboxSays;
};

/**
 * The words an action takes. `multiline` and `max` (steady-console phase 26,
 * #568): a gate's note is the person's whole brief — paragraphs, kept whole —
 * so its box is a textarea with a visible count, and a note over `max` (the ONE
 * limit, `GATE_NOTE_MAX` in `scripts/gates.env`) turns the press off and says
 * why: it is refused, never cut.
 */
export type InboxSays = { field: string; label: string; placeholder?: string; multiline?: boolean; max?: number };

export type InboxAck = {
  at: string;
  by?: string;
  /**
   * The answered card's `fingerprint` (steady-console phase 10, #532), stamped
   * when a person answers: an ack whose fingerprint differs from the card's is
   * no ack — the conflict it answered changed. Absent on a legacy ack, which
   * stands while its item stands.
   */
  fingerprint?: string;
  /**
   * ISO — since when the acknowledged `conflict` item has been missing from
   * every build (#532): kept through `ACK_ABSENT_GRACE_MS` of absence, so one
   * build that lacked a run's git facts un-acks nothing. Cleared when it returns.
   */
  absentSince?: string;
};

export type InboxItem = {
  id: string;
  kind: InboxKind;
  severity: InboxSeverity;
  slug?: string;
  phase?: number;
  runId?: string;
  title: string;
  /** What is needed. */
  need: string;
  /** How to give it. */
  how: string;
  /** What was already tried, so nobody tries it again by hand. */
  tried?: string[];
  /**
   * ISO 8601 — since when it has been waiting. EMPTY when the fact carries no
   * stable start clock (see rule 2 in the header): an empty `since` sorts last
   * within its severity rather than first, and an ack on it never goes stale.
   * It is deliberately not "now" — a `since` that moved every poll would make
   * every ack stale on the next request, which is the same as having no acks.
   */
  since: string;
  /**
   * ISO 8601 — when the ask stops being a person's to answer. A relayed
   * question's window (phase 14): the console answers it by rule then, so a
   * surface can count down to it. Absent on every ask that waits for a person
   * however long it takes.
   */
  expiresAt?: string;
  /**
   * ISO 8601 — when a person's act stops being open: a human step's window
   * (turn-by-turn phase 3, #341). Never a countdown to an answer by rule —
   * that is `expiresAt`, a relayed question's alone — and never a deadline.
   */
  openUntil?: string;
  actions: InboxAction[];
  /** Where in the console it lives. */
  href: string;
  /** Acknowledged — seen, not cleared. Absent when it is not. */
  ack?: InboxAck | null;
  /**
   * What the card is ABOUT, hashed (steady-console phase 10, #532): on a
   * radar conflict, 12 hex of sha256 over the pair and its sorted conflicting
   * paths. The ack a person writes is stamped with it, so the same pair
   * conflicting in other files is a new question under the same id.
   */
  fingerprint?: string;
  /**
   * A radar conflict card's selectors (steady-console phase 46, #659): the
   * pair of branches with no repository and no remote spelling, and the runs
   * whose branches they are — what one answer to many cards selects.
   */
  conflict?: { pairClass: string; runs: string[] };
  /**
   * The halt family of what stopped the work (control-tower phase 17,
   * `shared/halt-categories.js`) — the word and its label, so a row on the
   * first-paint path names the kind of stop without loading the family's
   * tables. On errands and the console's own crash loop.
   */
  category?: { word: HaltCategory; label: string };
  /**
   * A person's turn, drawn as ONE family (control-tower phase 44): every row
   * that asks a person for an act — a ledger step, and each card built before
   * the family existed (a sign-in, an MCP sign-in, the verification card, a
   * plan to approve, a gate, a relayed question, a QA verdict, phase 39's
   * protected edit, a silent lane's suspected turn) — carries the same view
   * (`shared/human-step-model.js` `humanStepView`, the fold map
   * `HUMAN_STEP_FOLDS`), so the client draws one card for all of them. The
   * row's `actions` stay what answers it. Absent on a row that is not a
   * person's turn (a lock, a health fault, a ruling …).
   */
  humanStep?: HumanStepView;
  /**
   * The item of Your turn this row is (control-tower phase 132, #209 —
   * `turn/fold.ts`): which item, which record holds it (the ledger, or this
   * row's own — projected), its kind, reason, proof type and group. Every row
   * that asks a person for an act carries one, and two rows naming the same
   * item (an errand and the step it describes) are ONE item in `GET
   * /api/turn`. Absent on a row nothing waits on (health, lock, ruling, policy,
   * message) and on an issue draft, whose home is Repo ▸ Issues.
   */
  turn?: TurnView;
  /**
   * A supervisor card's own facts (control-tower phase 102, #145 E), so the
   * Tower draws the card — its situation, its evidence, its ONE action — and
   * the annunciator counts it under its detection category, rather than
   * parsing a sentence. Only on a `supervisor` row.
   */
  supervisor?: InboxSupervisorView;
  /**
   * The ways on, each bound to the verb that takes it (turn-by-turn phase 4):
   * an errand's from its situation's ASK, a conflict's, a QA verdict's, a
   * relayed question's and a session's ask — at most one recommended. The
   * row's `actions` stay what its buttons press.
   */
  options?: TurnOption[];
  /**
   * The approval block of a row that is a yes or a no (turn-by-turn phase 4):
   * a gate, a plan to approve, a permission card, a supervisor's suggestion —
   * what it is, who asked, what approving does and what denying leaves.
   */
  approval?: ApprovalBlock;
  /** The situation's card words on an errand row (`runner/ladder.ts` `askFor`) — the act, its steps, its check. */
  ask?: AskFacts;
  /**
   * The ledger step an errand row names (`Errand.stepId`) when no open item
   * stands behind it any more (2026-10-20): the card draws that step's words —
   * its guide and its options, answered through the errand — because the
   * phase still waits on what it asked, whatever became of the step itself.
   */
  stepId?: string;
  /** What the parked phase asked a person for, in its session's own words (`declared.reason`). */
  asked?: string;
  /**
   * The row's whole words when its title had to be cut to the title rule
   * (#377, `turn/compose.ts` `shortTitle`): the title is at most 80
   * characters, and this is what it shortened.
   */
  headline?: string;
  /** The landing errand's files, grouped by repository — the card's folded *Details* (#377). */
  files?: { repo: string; paths: string[] }[];
};

/** What a `supervisor` row carries of its card — see `InboxItem.supervisor`. */
export type InboxSupervisorView = {
  card: 'suggestion' | 'escalation';
  situation: string;
  /** Its detection category (`SUPERVISOR_CATEGORIES`). */
  category: string;
  verb: string | null;
  why: string;
  evidence: readonly string[];
  command?: string;
  then?: string | null;
  /** The cap that turned an act into this card: Extend lifts it for one act. */
  cap?: { cap: string; limit: number; count: number };
};

export type InboxView = {
  items: InboxItem[];
  generatedAt: string;
};

/* ------------------------------------------------------------------ *
 * The facts
 * ------------------------------------------------------------------ */

/** The ladder's one ask, as `runner/state.ts` writes it. */
export type InboxErrand = {
  /** `0` means "no phase" — a run-level wall with nothing to hang it on. */
  phase: number;
  situation: string;
  tried: readonly string[];
  need: string;
  how: string;
  /** An act not due yet (control-tower phase 121) — the ledger's *Coming up* row, never this one. */
  upcoming?: boolean;
  at: string;
  /** The act in the composer's words, when the writer composed one — the landing errand's (#377). */
  title?: string;
  /** The landing errand's files, grouped by repository (#377). */
  files?: readonly { repo: string; paths: readonly string[] }[];
  /** The human step the errand is (`Errand.step`, control-tower phase 44) — a protected edit's act and path. */
  step?: { kind: string; act?: string; path?: string };
  /** The ledger item the errand IS (`Errand.stepId`, control-tower phase 132). */
  stepId?: string;
  /** An identity park's two logins (`Errand.identity`, turn-by-turn phase 4). */
  identity?: { was: string; now: string };
};

/**
 * A run, narrowed to what the inbox reads.
 *
 * Structural rather than an `import type { RunState }`: a real `RunState` is
 * assignable to this (every field here is a widening of the real one), and
 * declaring it locally means a test can hand-build one in six lines instead of
 * forty, which is the whole point of the pure/performer split.
 */
/**
 * One phase's run record, narrowed to what a stall row is decided from.
 *
 * Every clock here is a timestamp the runner already writes for its own
 * reasons — `liveness.lastOutputAt` from the stream, `lockWaitSince` from
 * admission, `parkedUntil` from the outcome protocol, `verifyingSince` from
 * the confirm pass. A stall is not a new fact; it is the observation that one
 * of those has stopped moving.
 */
export type InboxRunPhase = {
  phase: number;
  /** `PhaseStatus`. */
  status?: string;
  /** The phase's last verification, narrowed to its lines' verdicts — what a red errand offers to waive (steady-console phase 26). */
  verify?: { ran?: readonly { command: string; ok: boolean }[] };
  /** `runner/liveness.ts` `LaneLiveness`, narrowed. */
  liveness?: {
    lastOutputAt?: string;
    /**
     * When the live attempt's process started, and the retry burst pending
     * since the last productive event — what tells a silent episode that is
     * still the lane's from one an earlier attempt left, or one its own output
     * outlived (steady-console phase 23, N-14; `silentEpisodeHolds`).
     */
    procStartedAt?: string;
    retries?: { count: number; since?: string };
    /** What the lane's silence is (its kind) — `awaiting-person` raises no silent row (steady-console phase 15, N-37). */
    silence?: { kind?: string };
    turnsSinceLastTool?: number;
    openTool?: { name?: string; since?: string; summary?: string };
    /** The last call it finished, when nothing is open (control-tower phase 95). */
    lastCall?: { tool: string; summary?: string };
  };
  /** The live signal, when the runner has one. */
  stall?: {
    signal?: string; since?: string; detail?: string;
    /** `silent` only: the lane's last output read as a person's turn (control-tower phase 44). */
    suspectedStep?: { kind: string; url: string; words: string; where: string; at?: string };
  };
  lockWaitSince?: string;
  /** Who admission said the wait is behind — `autopilot/<runId>` owners. */
  waitingOn?: { slug: string; phase?: number; owner: string }[];
  parkedUntil?: string;
  parkReason?: string;
  verifyingSince?: string;
  /** The plan this phase's session presented (`PhaseRecord.planApproval`) — `pending` offers Approve and Reject. */
  planApproval?: { state?: string; sha?: string; bytes?: number; path?: string };
  /** `PhaseRecord.errandTree` — the stable checkout a person's errand runs in (control-tower phase 90, #123). */
  errandTree?: { dir: string; mounts?: readonly { rel: string; sha: string; pushed: boolean }[] };
  /**
   * `PhaseRecord.declared` — the step a phase is parked on (control-tower phase 132): its errand IS that item;
   * and its clock — `at`, `watch`, `budget` — the wait budget's end is read from (`waitBudgetEndOf`, #475).
   */
  declared?: {
    step?: { id: string }; status?: string; reason?: string;
    at?: string; watch?: readonly string[]; budget?: { ms?: number };
  } | null;
  /**
   * The watch the console keeps on the phase's refs (steady-console phase 18, #481): the refs it
   * names (`watch`, when no declaration does), the rows the watch clock wrote, the refs it retired,
   * and the landing a done phase may still watch — what the `watch-overdue` row reads.
   */
  watch?: readonly string[];
  watchState?: { refs?: readonly { ref: string; state?: string; checkedAt?: string; nextDueAt?: number }[] };
  watchRetired?: readonly string[];
  landing?: { step?: string };
  /** The parked time the wait budget has spent (`PhaseRecord`'s, read by `waitBudgetEndOf`). */
  waitHistory?: readonly unknown[];
  parkedMs?: number;
  parkedMsCarried?: number;
  /**
   * `PhaseRecord.keepsLane` (steady-console phase 14, #475): the lane the phase keeps and the fact it
   * stands on — its own uncommitted `paths`, the `jobs` its last session left running — and the `tree`.
   */
  keepsLane?: {
    at: string; reason: string; paths: number; tree?: string; wrapup?: true;
    jobs?: readonly { pid: number; command: string; startedAt: string | null }[];
    probed?: readonly string[];
  };
  /** `PhaseRecord.undriven`, read only through `undrivenPhases`. */
  undriven?: {
    since: string; board: string; situation: string | null; why: string;
    deferred?: { next: string | null; situation: string; reason: string };
  };
  /**
   * `PhaseRecord.plantedConfig` (steady-console phase 22, #460): the git configuration the phase's
   * session planted, which parked it — ONE item per such phase (`treeConfigDrafts`).
   */
  plantedConfig?: readonly { tree: string; key: string; value: string; file: string }[];
  /**
   * `PhaseRecord.treeLocks` (steady-console phase 45, #682): the orphaned index.locks a
   * `run-tree-locked` halt met, `movable` where *Move it aside* is offered (`treeLockDrafts`).
   */
  treeLocks?: readonly { path: string; tree: string; mtime: string; movable: boolean }[];
  /**
   * `PhaseRecord.lintHeld` (steady-console phase 48, #685): the post-finish plan lint the engine
   * killed at its limit, waiting for the load to fall before its one retry — the `lint-unfinished` item.
   */
  lintHeld?: { at: string; ms: number | null; load: number; cores: number };
  /** `PhaseRecord.halt` — read here for its kind alone. */
  halt?: { kind?: string } | null;
};

export type InboxRun = {
  id: string;
  slug: string;
  /** `RunStatus`. */
  status: string;
  updatedAt?: string;
  /** Keyed by phase number as a string, as `RunState.phases` is. */
  phases?: Readonly<Record<string, InboxRunPhase | undefined>>;
  activePhase?: number | null;
  /** `RunResolution | null` — truthy means someone (or the board) closed it. */
  resolved?: unknown;
  stoppedBy?: 'operator' | 'system';
  /** `{ attempts }` on a real record — read for truthiness only, never shape. */
  autoRecover?: unknown;
  halt?: { at?: string; reason?: string; phase?: number; kind?: string } | null;
  /** The run-level errand — a wall with no phase to hang it on. */
  errand?: InboxErrand | null;
  /**
   * Set with the `unlanded` park (control-tower phase 112, #184): every phase
   * is done and a run branch is not on its trunk. `phase` is the one the merge
   * errand tree is made for.
   */
  unlanded?: { phase?: number | null } | null;
  /**
   * Keyed by phase number as a string; `plan` is a plan-wide repair slot.
   *
   * Narrowed to the three fields this file reads, all optional so a hand-built
   * fixture stays short. `errand` is the ask; `rungs` and `attempts` are how
   * `errandDrafts` tells "the ladder has engaged with this stop" from "nothing
   * has touched it" — `runner/state.ts` types `attempts` as REQUIRED and
   * `service-recovery.ts` seeds every slot it creates with `{ attempts: 0 }`,
   * so on a real record both are always there. `rungs` is read for its length
   * and nothing else, hence `unknown[]`: importing `RungRecord` would pull a
   * runner type across the boundary this structural block exists to keep.
   */
  recoveries?: Readonly<Record<string, {
    errand?: InboxErrand;
    rungs?: readonly unknown[];
    attempts?: number;
  } | undefined>>;
  /**
   * The run-level freeze slot — the LOWEST frozen phase, or null. A mirror of
   * one of `children`, kept for readers that predate lanes.
   */
  freeze?: { phase?: number | null } | null;
  /**
   * Keyed by phase number as a string. Only `frozen` is read here, for
   * truthiness: several lanes can be frozen at once and the single slot above
   * can name only one of them.
   */
  children?: Readonly<Record<string, { phase?: number; frozen?: unknown } | undefined>>;
  /**
   * The console's own lanes, keyed by phase as a string — `RunState.verifying`
   * (steady-console phase 18, #476): the verify-hanging item reads the
   * command's own clock and limit here, never the phase's `verifyingSince`.
   */
  verifying?: Readonly<Record<string, InboxVerifying | undefined>>;
};

/** The fields of a lane entry (`VerifyingLane`) the verify-hanging item reads. */
export type InboxVerifying = {
  purpose: string;
  command: string;
  commandStartedAt: string;
  pid?: number;
  consolePid?: number;
  limitMs?: number;
  limitSource?: 'phase' | 'plan' | 'history' | 'default';
  externalWait?: string;
};

/** Where a command's limit came from, as the hang item says it (#476). */
const LIMIT_SOURCE_WORDS: Readonly<Record<NonNullable<InboxVerifying['limitSource']>, string>> = Object.freeze({
  phase: 'the phase\'s own Verify timeout',
  plan: 'the plan\'s Verify timeout',
  history: 'from its measured runs',
  default: 'the console\'s default',
});

/** A limit as a person reads it: `30 min`, `1h 30m`. */
function limitText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ''}`;
}

/**
 * Is a lane entry's command hanging, and how badly (steady-console phase 18,
 * #476)? Only a verdict's command with its process up: `fyi` once it has run
 * `max(afterMs, VERIFY_HANG_FRACTION × limitMs)` from `commandStartedAt`,
 * `needs-you` once `VERIFY_HANG_OVERDUE_MS` past its limit — `since` the
 * limit's end. Null otherwise.
 */
export function verifyHangOf(
  lane: InboxVerifying, now: number,
): { severity: 'fyi' | 'needs-you'; ranMs: number; limitMs: number | null; since: number } | null {
  if (lane.purpose !== 'verify' || typeof lane.pid !== 'number') return null;
  const started = Date.parse(lane.commandStartedAt);
  if (!Number.isFinite(started)) return null;
  const limitMs = typeof lane.limitMs === 'number' && lane.limitMs > 0 ? lane.limitMs : null;
  const newsAt = started + Math.max(STALL_META['verify-hanging'].afterMs, limitMs != null ? VERIFY_HANG_FRACTION * limitMs : 0);
  if (now < newsAt) return null;
  const ranMs = now - started;
  if (limitMs != null && now >= started + limitMs + VERIFY_HANG_OVERDUE_MS) {
    return { severity: 'needs-you', ranMs, limitMs, since: started + limitMs };
  }
  return { severity: 'fyi', ranMs, limitMs, since: newsAt };
}

/**
 * The phases this run currently holds under SIGSTOP.
 *
 * Every silence row below is triggered by a session producing nothing, and a
 * frozen session produces nothing by construction — so freezing a lane raised
 * the very `needs-you` row the operator had just made unnecessary, telling them
 * something was wrong with the thing they had deliberately just done. Both
 * places a freeze is recorded are read, for the same reason `frozenEntries`
 * reads both: the slot names one lane, the children name all of them.
 */
function frozenPhases(run: InboxRun): Set<number> {
  const out = new Set<number>();
  const slot = run.freeze?.phase;
  if (typeof slot === 'number') out.add(slot);
  for (const [key, child] of Object.entries(run.children ?? {})) {
    if (!child?.frozen) continue;
    const phase = typeof child.phase === 'number' ? child.phase : Number(key);
    if (Number.isFinite(phase)) out.add(phase);
  }
  return out;
}

/** A pending permission card, narrowed. `runner/approvals.ts` `Approval`. */
export type InboxApproval = {
  id: string;
  runId?: string;
  slug?: string;
  phase?: number | null;
  kind?: string;
  /** A card no session holds a hook open for — the ladder's `widen-rule` offer (phase 9). */
  standing?: true;
  /** The call a tool card holds, and the rule its Always… would write — a permission item's record (phase 135). */
  tool?: { name?: string; input?: unknown } | null;
  suggestedRule?: string | null;
  /** What the card's timeout will do, and whether it outlived its hook call (control-tower phase 97, #140). */
  onTimeout?: string;
  converted?: { at: string };
  title?: string;
  detail?: string;
  createdAt?: string;
  expiresAt?: string;
  status?: string;
  /** A relayed question's own part (phase 14) — `runner/approvals.ts` `ApprovalQuestion`, narrowed. */
  question?: {
    items: { key: string; question: string; header?: string; options: { label: string; description?: string }[]; multiSelect?: boolean }[];
    answers?: Record<string, { label: string; by: string }>;
    deferred?: unknown;
  };
};

/** One phase of a plan, as `Service.detail()` already projects it. */
export type InboxPhase = {
  phase: number;
  title?: string;
  /** The board word from the engine — `ctx.board.states[phase]`. */
  state?: string;
  gated?: boolean;
  gateCheck?: string;
  gateKind?: string;
  /**
   * `Service.gateStatus(slug, phase)`. Engine-authoritative and a subprocess
   * per call, so the caller fetches it ONLY for `gated && state !== 'done'`
   * phases and passes it in. Absent means "not asked", which raises nothing.
   */
  gate?: { clear: boolean; kind?: string; detail?: string; approved?: boolean } | null;
  /**
   * Declared and NOT read in Phase 4 — `locks` below is the lock source (it
   * spans plans and carries the lease), and the handoff is what the Phase 5
   * stall detector will want. Gather them if `detail()` already handed them to
   * you; omit them if not.
   */
  lock?: { owner: string; expired: boolean; leaseUntil?: number } | null;
  handoff?: { status?: string; outstanding?: string[] } | null;
};

export type InboxPlan = {
  slug: string;
  title?: string;
  /**
   * `PlanRecord.plan.closed`. A closed plan reports no PROGRESS but a live
   * process keeps its voice — exactly the split `push/catalogue.ts` already
   * draws with `PLAN_PROGRESS_CATEGORIES`, copied rather than reinvented: gate
   * and qa items are silenced on a closed plan, errands, approvals, locks and
   * health are not, because those are claims about a process, not a pulse.
   */
  closed?: boolean;
  /**
   * When the plan was last written. The `since` of a gate, a QA row or a plan
   * health issue, none of which carry a clock of their own: it is stable
   * between polls and it moves exactly when the plan does, which is the only
   * moment "this ask is new again" could be true.
   */
  updatedAt?: string;
  /** `Service.qaMode(slug)` — engine `--qa-mode`. */
  qaMode?: { mode: string; reason?: string };
  /** Per-phase regimes for phases stating their own `- **QA:**` — gathered
   * only where the answer can change a row (a pending verdict on a done
   * phase under a plan whose own word would suppress it). */
  qaModes?: Readonly<Record<number, string>>;
  /** `PlanRecord.qa` — the rows of `## QA status` in `test-status.md`. */
  qa?: readonly { phase: number; result: string; report?: string }[];
  /** `healthIssues(ctx)` — already closure-filtered by the caller. */
  issues?: readonly { slug: string; severity: string; kind: string; message: string; phase?: number }[];
  phases?: readonly InboxPhase[];
  /**
   * The plan's LIVE gate delegations (steady-console phase 26, #564), as the
   * engine read them: a gate one covers says who may approve it, and until when.
   */
  delegations?: readonly InboxDelegation[];
};

/** A live grant, narrowed to what a gate item says of it. */
export type InboxDelegation = {
  id: string; delegate: string; expires: string; phases: readonly number[] | null; class: string | null; covers: readonly string[];
};

/** The live grants that reach a gate: covering `gates`, naming its phase (or none), and its class word (or none). */
export function delegationsReaching(
  grants: readonly InboxDelegation[] | undefined, phase: number, gateCheck: string | undefined,
): InboxDelegation[] {
  const words = new Set((gateCheck ?? '').toLowerCase().split(/[^a-z0-9._-]+/).filter(Boolean));
  return (grants ?? []).filter((grant) => grant.covers.includes('gates')
    && (!grant.phases || grant.phases.includes(phase))
    && (!grant.class || words.has(grant.class.toLowerCase())));
}

/** `runner/scheduler.ts` `LockView`, narrowed. */
export type InboxLock = {
  slug: string;
  phase: number;
  owner: string;
  expired: boolean;
  /** `lease_until` as ms epoch — for an expired lock this is when it lapsed. */
  leaseUntil?: number;
  session?: string;
};

/** `Service.queueSnapshot()`, narrowed to what tells an item it is in the way. */
export type InboxQueue = {
  live?: number;
  queued?: number;
  entries?: readonly {
    slug?: string;
    phase?: number | null;
    /** The run the entry admits — a phase queued for admission was resumed, never overdue (#500). */
    runId?: string;
    since?: number;
    waitingOn?: readonly { kind?: string; slug?: string; phase?: number | null; owner?: string }[];
  }[];
};

/** `accounts/index.ts` `AccountView`, narrowed. */
export type InboxAccount = {
  id: string;
  name?: string;
  email?: string;
  kind?: string;
  /** True for the synthesized machine login — `auth` below is its real source. */
  builtIn?: boolean;
  signedIn?: boolean;
  /** `ok | expiring | expired | signed-out | unknown`. */
  authState?: string;
  /** The login's own word and end (steady-console phase 27) — what `accountCauses` reads. */
  loginState?: string;
  loginEndsAt?: string;
  /** The breaker's word on the credential, and its quarantine when one stands. */
  entitlement?: { state?: string; reason?: string; quarantine?: { at?: string; strikes?: number; reason?: string } };
  /** A person marked it *Not used here* (N-26): it raises nothing. */
  notUsed?: { at?: string; by?: string } | null;
  /**
   * `live` when a run that is live, or waiting on its own clock, pays with it or names it in its
   * pool (steady-console phase 27, #546); `none` otherwise — its items sit under Coming up.
   */
  need?: 'live' | 'none';
};

/** `mcp/index.ts` `McpServerView`, narrowed. */
export type InboxMcpServer = {
  id: string;
  label?: string;
  enabled?: boolean;
  /** `connected | needs-auth | pending | failed | unknown`. */
  status?: string;
  issue?: string;
  toolsChanged?: { added?: string[]; removed?: string[]; seenAt?: string };
  /** `${VAR}`s its own command still names and nothing supplies. */
  needsConfig?: string[];
  /** A person marked it *Not used here* (steady-console phase 27, N-26): it raises no item. */
  notUsed?: { at?: string; by?: string } | null;
  /** `live` when a live or waiting run's plan names it; `none` otherwise — its item sits under Coming up. */
  need?: 'live' | 'none';
};

/**
 * Everything "something needs a person" can be decided from.
 *
 * Every field is optional and every absent field means "nothing to say" — NOT
 * "unknown". That is deliberate: an inbox that throws because one gatherer
 * failed is strictly worse than an inbox missing one row, and the whole surface
 * is a diagnostic. Pass everything you have; the empty object is a legal call
 * and returns an empty view.
 */
/** How the phone reaches this console under `--remote` — `InboxFacts.fleet.remote`. */
export type InboxReach = {
  running: boolean;
  detail?: string;
  forOurPort: boolean;
  hosts: readonly string[];
  occupant?: { port: number; id?: string; name?: string };
};

/**
 * An update that was asked for and stopped at its fetch (measured-console
 * phase 13, #414) — `ServiceBase.restartUpdateFact()`: when it answered, who
 * asked, the sentence it ended on, the commit the console stays on, the
 * fetch's error and tries, and the one line that asks again.
 */
export type InboxRestartUpdate = {
  at: string;
  by: string;
  detail: string;
  from: string;
  error: string;
  tries: number | null;
  command: string;
};

export type InboxFacts = {
  /** `GATE_NOTE_MAX` (`scripts/gates.env`, steady-console phase 26): the one limit a gate note's box carries. */
  gateNoteMax?: number;
  /**
   * Every run across every plan. `Service.allRuns()` — async, and it resolves
   * records against the board (it can close one the board has overtaken), so
   * it is NOT `runStates()`. Carries `errand`, `recoveries[phase].errand`,
   * `resolved`, `stoppedBy`, `autoRecover`, `halt` and `status`.
   */
  runs?: readonly InboxRun[];
  /** `service.approvals.all()`; only `status === 'pending'` raises anything. */
  approvals?: readonly InboxApproval[];
  /** One entry per plan the store holds, assembled from `Service.detail()`. */
  plans?: readonly InboxPlan[];
  /** `Service.allLocks()` — private today; closed plans already excluded. */
  locks?: readonly InboxLock[];
  /**
   * `SessionRegistry.presenceOfLock`, resolved to a map keyed `${slug}:${phase}`
   * so the build stays synchronous and snapshot-consistent. Only `ended` makes
   * an UNEXPIRED lock debris; an owner/time match is display and releases
   * nothing.
   */
  lockPresence?: Readonly<Record<string, Presence>>;
  /** `Service.queueSnapshot()`. */
  queue?: InboxQueue;
  /** `Service.fleetHold()` — a hold that binds a plan asks none of its refs, so none is overdue (#481). */
  fleetHold?: { at?: string; by?: string; plans?: readonly string[] } | null;
  /** The watches' own per-plan answer (`fleetHoldFor`, #434) — a gate past its ceiling binds only plans reaching its repository. */
  holdsPlan?: (slug: string) => boolean;
  /** `Service.listAccounts()` — already redacted. */
  accounts?: readonly InboxAccount[];
  /**
   * `Service.authStatus()` — the MACHINE login, which no `AccountView` covers
   * and which every default-account run spends.
   */
  auth?: { loggedIn?: boolean; email?: string; checkedAt?: string; detail?: string };
  /** `Service.listMcp()`. */
  mcp?: readonly InboxMcpServer[];
  /** `state().environment.issues` — each carries its own `fix` sentence. */
  environment?: readonly { kind: string; detail: string; fix: string; title?: string }[];
  /** The owner keys enrolled and removed (control-tower phase 148) — told in the bell for a week. */
  ownerKeys?: readonly { change: 'enrolled' | 'removed'; keyId: string; label: string; at: string; by: string }[];
  /**
   * This console's reach, and the other consoles of the machine (zero-touch
   * phase 17, FLT-1 iv / FLT-6) — `ServiceBase.inboxFleetFacts()`. A console
   * nobody can reach is work, and so is a sibling that is down or orphaned:
   * each raises a `needs-you` health row (`INSTANCE_HEALTH_KINDS`).
   */
  fleet?: {
    /** The boot doctor's delivery verdict — `probeDelivery` over the live register. */
    delivery?: { ok: boolean; reason: string };
    /** `notifications.unread()`. */
    unread?: number;
    /**
     * This console's own hard endings (`crash-ledger.ts`). A boot that finds no
     * exit record from the one before it used to write a single log line, and
     * the measured consequence was two live runs parked by a console nobody
     * knew had died — so it is a row where a person looks, not only in a file.
     */
    crashed?: { at: string; boots: number; snapshot?: string | null } | null;
    /** Only under `--remote`: whether Tailscale runs and whose port Serve fronts. */
    remote?: InboxReach | null;
    /** Every OTHER registered console, as the census reads it. */
    siblings?: readonly {
      id: string;
      name: string;
      root: string | null;
      liveness: string;
      discrepancies: readonly string[];
      unit: boolean;
      autostart: boolean | 'once';
      stopMarker: boolean;
      lastSeenAt: string | null;
      stoppedAt: string | null;
    }[];
  };
  /** `this.watcher.status()`. A deaf watcher looks fine from everywhere else. */
  watcher?: { healthy?: boolean; watching?: number; expected?: number; failures?: number };
  /**
   * `ServiceBase.skillCopy()` (control-tower phase 98, #151): the skill copy
   * each config dir's sessions load, against the console's commit. A copy at
   * another commit is a `needs-you` health row — every session under that dir
   * reads a procedure its console's scripts no longer match.
   */
  skillCopy?: Pick<SkillCopyReport, 'consoleRev' | 'drift' | 'plugin'>;
  /**
   * `Service.hookFaultFacts()` (#74): sessions one of this console's runs
   * launched whose hook calls are being answered 401 — working with no policy,
   * because the CLI does not block a tool on a failed hook.
   */
  hookFaults?: readonly {
    runId: string; slug: string; phase?: number; sessionId: string; hook: string; count: number; since: string;
  }[];
  /**
   * The last update asked for, when it could not fetch (#414) — a `needs-you`
   * health row while it stands: the console did not restart, and whatever
   * waits on the new build waits on a person.
   */
  restartUpdate?: InboxRestartUpdate | null;
  /**
   * The kept finished run trees past their age or byte budget, as the daily retention sweep last
   * listed them (steady-console phase 7, N-61) — ONE item with one Prune, never a warning a day.
   */
  keptTrees?: readonly {
    slug: string; runId: string; path: string; bytes: number | null; tooLarge: boolean; ageDays: number; why: string;
  }[];
  /** `degradedState()`. */
  degraded?: { healthy?: boolean; recent?: readonly { kind: string; message: string; at?: string }[] };
  /**
   * What a remedy costs. Absent means every capability is off, which is the
   * safe direction: an action is reported as flagged rather than pressable.
   */
  flags?: {
    allowWrites?: boolean;
    allowRun?: boolean;
    allowTerminal?: boolean;
    allowAgent?: boolean;
    allowAccounts?: boolean;
    allowMcp?: boolean;
    /** `--allow-publish` — what Approve on an issue draft needed until phase 115, and still implies. */
    allowPublish?: boolean;
  };
  /**
   * The plans' issue ledgers (phase 12), any order — every draft a session
   * wrote and what became of it. Only two states raise a row: a draft
   * waiting for a person (`pending-approval`) and a close waiting for its
   * phase to land (`pending-landing`); see `issueDrafts`. A FREE type over
   * data the Pro engine feeds — the free tree hands the builder none and
   * draws nothing.
   */
  issueDrafts?: readonly InboxIssueDraft[];
  /**
   * The supervisor's standing cards (control-tower phase 101, #145) — see
   * `supervisorDrafts`. A FREE type over data the Pro engine feeds; the free
   * tree hands the builder none and draws nothing.
   */
  supervisorCards?: readonly InboxSupervisorCard[];
  /**
   * The plans' mailboxes (phase 15 over phase 10), any order — every message
   * a session sent and what became of it. Only the ones addressed to the
   * OPERATOR and still open raise a row (`messages`); a note to a phase is
   * that phase's, and an acked, answered, expired or refused one is over. A
   * FREE type over data the Pro mailbox feeds — the free tree hands the
   * builder none and draws nothing, the `issueDrafts` arrangement.
   */
  messages?: readonly InboxMessage[];
  /**
   * The human steps still OPEN in the ledger (control-tower phase 41,
   * `HumanStepLedger.open()`) — a person's turn each. One row per step, by
   * construction: the row is derived here, never written.
   */
  humanSteps?: readonly InboxHumanStep[];
  /**
   * The plans `server/analysis/stats.ts` already calls stalled: open, with
   * ready phases, untouched for a week.
   *
   * Read rather than re-derived, deliberately. Two computations of "idle for
   * seven days" would disagree the first time one of them learned about a new
   * kind of activity, and the Insights page's list is the one an operator has
   * already seen.
   */
  stalledPlans?: readonly { slug: string; days: number; ready: readonly number[] }[];
  /**
   * The plans' ruling ledgers (`runner/rulings.ts`), any order. Only the
   * recent ones raise a row — see `rulingDrafts`.
   */
  rulings?: readonly {
    id: string; slug: string; phase: number; kind: string; what: string;
    why?: string; costIfWrong?: string; at: string;
    /** Who a DEFERRAL was left for: a phase number, `next` or `all`. */
    for?: string;
    /** The manifest key the ruling answers — what makes it rememberable. */
    decisionKey?: string;
    /** A relayed question's answer (phase 14) — remembered as a relay rule, never as a decision row. */
    relay?: { tool: string; key: string; answer: string; answeredBy: string };
  }[];
  /**
   * What the policy table answered BY ITSELF (zero-touch phase 19) — each open
   * plan's newest run: its journal's `phase.policy-answered` lines and the
   * fingerprints the run keeps on `recoveries[phase].policyAnswered`. Only the
   * recent ones raise a row — see `policyDrafts`.
   */
  policyAnswers?: readonly InboxPolicyAnswer[];
  /** The acks file, keyed by `InboxItem.id`. `readAcks()` below reads it. */
  acks?: Readonly<Record<string, InboxAck>>;
  /**
   * The session registry — `Service.sessionViews()`: presence, kind, and the
   * waiting flag. `sessionAskDrafts` reads it; nothing else does yet.
   */
  sessions?: readonly InboxSession[];
  /**
   * One entry per LIVE run that has a checkout of its own —
   * `Service.runGit(slug)`, which is `null` for every shared run and therefore
   * contributes nothing here. `conflictDrafts` reads it.
   *
   * The radar inside each entry is repository-WIDE, not run-wide: two isolated
   * runs of the same repository both see the same pair and both would raise
   * it. That is why the card's identity is the PAIR (see `conflictDrafts`) —
   * the builder's dedupe then collapses the two into the one row an operator
   * should see.
   */
  git?: readonly InboxGit[];
};

/** One standing supervisor card, narrowed to what its row is drawn from — `pro/supervisor/index.ts`'s `Standing`. */
export type InboxSupervisorCard = {
  id: string;
  kind: 'suggestion' | 'escalation';
  situation: string;
  slug: string;
  phase: number | null;
  runId: string | null;
  since: string;
  verb: string | null;
  why: string;
  evidence: readonly string[];
  command?: string;
  then?: string | null;
  /** The cap that turned an act into this card (phase 102). */
  cap?: { ok?: false; cap: string; limit: number; count: number };
  /** The item an escalation was raised as (control-tower phase 136) — its row is the item's own. */
  item?: string;
  /** An escalation's in-app press, when its verb has a `POST` route (turn-by-turn phase 4; every one since steady-console phase 25, N-28). */
  action?: EscalationAction | null;
  /** An escalation's link, when its verb is a read (steady-console phase 25, N-28): the page that answers it. */
  link?: EscalationLink | null;
};

/** Where in the console a read verb answers: its words and the page's address. */
export type EscalationLink = { label: string; href: string };

/** An escalation's in-app press: its label, and the route with the body it needs. */
export type EscalationAction = { label: string; method: 'POST'; endpoint: string; body?: Record<string, unknown> };

/** An escalation's press as a row's action — gated by --allow-run, like every run verb. */
function escalationAction(action: EscalationAction, flags: InboxFacts['flags']): InboxAction {
  return {
    verb: 'escalation-act', label: action.label, endpoint: action.endpoint, method: action.method,
    ...(action.body ? { body: action.body } : {}),
    ...gatedBy('run', flags?.allowRun),
  };
}

/** One issue draft, narrowed to what its row is decided from — `pro/issues/drafts.ts`'s `IssueDraft` is one. */
export type InboxIssueDraft = {
  id: string;
  slug: string;
  phase: number;
  /** `file` · `comment` · `close`. */
  action: string;
  /** The estate key — `root`, or a submodule path. */
  repo: string;
  title?: string;
  where?: string;
  evidence?: string;
  /** A comment's text, a close's reason. */
  text?: string;
  reason?: string;
  number?: number;
  /** `ISSUE_STATES`. */
  state: string;
  stateAt: string;
  /** The newest state's note — which flag is off, why a close is held. */
  note?: string;
  runId?: string;
  /** Set when the file it names moved after it was written (#118) — `where-changed` · `where-gone`. */
  maybeStale?: { reason: string; at?: string };
};

/** One message, narrowed to what its row is decided from — `pro/messaging/messages.ts`'s `Message` is one. */
export type InboxMessage = {
  id: string;
  slug: string;
  /** The phase that SENT it. */
  phase: number;
  /** `MESSAGE_KINDS` — `note` · `ask` · `reply`. */
  kind: string;
  /** The sender's address (`phase:<slug>/<N>`, `operator:`…). */
  from: string;
  /** The address as written. Only `operator:` raises a row. */
  to: string;
  text: string;
  /** `MESSAGE_STATES`. */
  state: string;
  /** `MESSAGE_PRIORITIES` — `high` makes an ask urgent. */
  priority?: string;
  /** The ask this answers, when `kind` is `reply` — what closes the ask's row. */
  replyTo?: string;
  writtenAt: string;
  runId?: string;
};

/**
 * One run's git probe, narrowed to what a conflict row is decided from.
 *
 * A real `RunGitView` (`runner/worktree.ts`) plus the three facts about the
 * RUN that the view itself does not carry — which plan it belongs to, when it
 * started, and whether it is isolated. The first two are how a branch in a
 * pair is traced back to a run, and the third is the difference between an
 * action that can be offered and one that would 409.
 */
export type InboxGit = {
  slug: string;
  /** The run's own branch. How a radar participant is traced back to a run. */
  branch?: string;
  /** ISO — when this run started. Decides which of two runs is the YOUNGER. */
  startedAt?: string;
  /** `RunState.isolation === 'worktree'`. Only an isolated run can be serialized. */
  isolation?: string;
  /** What the ask GOT — `'worktree' | 'refused' | 'shared'`. */
  checkout?: string;
  /** Which impossibility a refused ask hit, and its sentence. */
  isolationRefusal?: string;
  refusalReason?: string;
  /** What fixes it (`REFUSAL_FIX`), and git's or the quarantine's own words for this run. */
  refusalFix?: string;
  refusalDetail?: string;
  /** The run PARKED on the refusal (`isolation-refused`), rather than running shared after a structural one. */
  parked?: boolean;
  /** A mirror run's mounted repositories, root-relative. */
  mounts?: readonly string[];
  /**
   * The run's phases in flight (`PHASE_IN_FLIGHT`) — while there are any, a
   * change of its isolation is refused (`lockedSettingRefusals`), so a card
   * offers no Serialize for it (steady-console phase 10, #574).
   */
  inFlight?: readonly number[];
  /** `RunGitView.radar`, worst first. Only `conflicted` pairs raise anything. */
  radar?: readonly {
    a: string; b: string; state: string; files?: readonly string[];
    /** The clash zones this pair touches, from the repository radar (phase 7). */
    zones?: readonly string[];
    /** Which conflicting files each side changed since it left `base` (`RadarPair.own`, #574). */
    own?: { readonly a: readonly string[]; readonly b: readonly string[] };
    /** The ref `own` was measured from. */
    base?: string;
  }[];
};

/**
 * A registry session, narrowed to what the drafts read. `SessionView`
 * (`sessions/registry.ts`) is assignable to this — the loose strings keep this
 * file dependency-free the way every other fact type here is.
 */
export type InboxSession = {
  sessionId: string;
  /** 'autopilot' | 'agent' | 'foreign' */
  kind?: string;
  /** Presence */
  presence?: string;
  cwd?: string;
  /** Which terminal, as the hook reported it — what a person looks for (N-25). */
  tty?: string;
  pid?: number;
  /** The session is stopped waiting on a person — see `SessionRecord.waiting`. */
  waiting?: { since?: string; kind?: string; note?: string } | null;
  plan?: { slug?: string; phase?: number; strong?: boolean };
};

/** Request-shaped knobs, which are not facts about the world. */
export type InboxOptions = {
  /** Include acknowledged items. `GET /api/inbox?all=1`. */
  all?: boolean;
};

/* ------------------------------------------------------------------ *
 * Small shared helpers
 * ------------------------------------------------------------------ */

/** A phase number that is really a phase. `0` is the ladder's "no phase". */
function positivePhase(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * The first candidate that parses as a date, else `''`.
 *
 * Never falls back to "now": see the note on `InboxItem.since`. A `since` that
 * moved with the clock would make every acknowledgement stale on the next
 * request, and an inbox whose acks never hold is an inbox nobody acknowledges.
 */
function stableSince(...candidates: (string | number | null | undefined)[]): string {
  for (const candidate of candidates) {
    if (candidate == null || candidate === '') continue;
    const at = typeof candidate === 'number' ? candidate : Date.parse(String(candidate));
    if (Number.isFinite(at)) return new Date(at).toISOString();
  }
  return '';
}

/**
 * The one place a capability decision is made.
 *
 * Returns `{ flag }` when the capability is OFF and `{}` when it is on, so an
 * action is spread with `...gatedBy('run', flags.allowRun)` and never carries
 * `flag: undefined`. Flipping the contract to "always name the gate" is a
 * one-line change here rather than eleven call sites.
 */
/** A phase's red §Verification lines, each once, at most three — what its red errand offers to waive. */
export const WAIVE_LINES_MAX = 3;
export function redLinesOf(record: InboxRunPhase | undefined): string[] {
  const out: string[] = [];
  for (const line of record?.verify?.ran ?? []) {
    if (line.ok || !line.command || out.includes(line.command)) continue;
    out.push(line.command);
    if (out.length === WAIVE_LINES_MAX) break;
  }
  return out;
}

/** The halt family of an errand's situation, for its row (control-tower phase 17). */
function familyOf(situation: string | undefined): { category?: { word: HaltCategory; label: string } } {
  const word = categoryOfSituation(situation);
  return word ? { category: { word, label: HALT_CATEGORY_LABELS[word] } } : {};
}

function gatedBy(flag: string, allowed: boolean | undefined): { flag?: string } {
  return allowed ? {} : { flag };
}

const runVerb = (slug: string, verb: string): string => `/api/run/${encodeURIComponent(slug)}/${verb}`;
const planVerb = (slug: string, ...rest: (string | number)[]): string =>
  [`/api/plans/${encodeURIComponent(slug)}`, ...rest.map((part) => encodeURIComponent(String(part)))].join('/');

/**
 * The draft an item is before it has an id: everything on the wire, plus the
 * `subject` that discriminates it within its (kind, slug, phase, runId) and
 * which deliberately never leaves the server.
 */
type Draft = Omit<InboxItem, 'id' | 'ack'> & { subject?: string };

function mint(draft: Draft): InboxItem {
  const { subject, ...wire } = draft;
  const id = inboxItemId({
    kind: draft.kind,
    ...(draft.slug ? { slug: draft.slug } : {}),
    ...(draft.phase != null ? { phase: draft.phase } : {}),
    ...(draft.runId ? { runId: draft.runId } : {}),
    ...(subject ? { subject } : {}),
  });
  // An option that marks the row seen names the row by its id, which only
  // exists once it is minted (`ackOption`).
  const options = wire.options?.map((option) => {
    const own = option.verb.body as { id?: unknown } | undefined;
    const minted = own?.id === ROW_ID ? { ...option, verb: { ...option.verb, body: { ...own, id } } } : option;
    return { ...minted, verb: boundToRun(minted.verb, draft) };
  });
  const actions = wire.actions.map((action) => boundToRun(action, draft));
  return { id, ...wire, actions, ...(options ? { options } : {}) };
}



/** The placeholder an option's body carries for the row's own id, filled by `mint`. */
const ROW_ID = ':id';

/**
 * An option that does nothing but mark the row seen — the way on when the
 * act happens somewhere the console cannot reach (a foreign terminal, a
 * conflict left for when the branches meet).
 */
function ackOption(id: string, label: string, consequence: string, recommended = false): TurnOption {
  // `answer` names the option (turn-by-turn phase 5): the ack route keeps a
  // settled record for it, so the item moves to Done rather than standing.
  return {
    id, label, consequence,
    ...(recommended ? { recommended: true } : {}),
    verb: { method: 'POST', endpoint: '/api/inbox/ack', body: { id: ROW_ID, answer: id } },
  };
}

/** The flag an action needs, from its option's word. */
function optionFlag(flag: BoundAskOption['flag'], flags: InboxFacts['flags']): { flag?: string } {
  if (flag === null) return {};
  if (flag === 'writes') return gatedBy('writes', flags?.allowWrites);
  return gatedBy('run', flags?.allowRun);
}

/** A bound option as the row's action — the same press, the button's words. */
function actionOfOption(option: TurnOption): InboxAction {
  return {
    verb: option.id, label: option.label, endpoint: option.verb.endpoint, method: option.verb.method,
    ...(option.verb.body !== undefined ? { body: option.verb.body } : {}),
    ...(option.says ? { says: option.says } : {}),
    ...(option.flag ? { flag: option.flag } : {}),
  };
}

/** An action as an option — the same press, with what choosing it does. */
function optionOfAction(action: InboxAction, consequence: string, recommended = false): TurnOption {
  return {
    id: action.verb, label: action.label, consequence,
    ...(recommended ? { recommended: true } : {}),
    verb: { method: action.method, endpoint: action.endpoint, ...(action.body !== undefined ? { body: action.body } : {}) },
    ...(action.says ? { says: action.says } : {}),
    ...(action.flag ? { flag: action.flag } : {}),
  };
}

/**
 * The ack, if it is still one.
 *
 * An ack stamped BEFORE the item's own `since` is not an ack: the ask came
 * back. A QA row that went pending → fail keeps its slug and phase but changes
 * its clock; a lock released and retaken does the same. Where either clock is
 * unparseable the ack stands — "I could not compare" and "it is stale" are
 * different facts, and treating the first as the second would silently re-ask
 * every clockless item on every poll.
 *
 * Two more ways an ack stops being one (steady-console phase 10, #532): its
 * `fingerprint` differs from the item's — the conflict it answered changed —
 * and its item was absent for `ACK_ABSENT_GRACE_MS` or longer (`absentSince`),
 * which a prune that did not run in between would otherwise have missed. An
 * ack with no fingerprint (written before there were any) stands.
 */
function ackFor(
  acks: Readonly<Record<string, InboxAck>> | undefined,
  id: string,
  since: string,
  fingerprint?: string,
  now?: number,
): InboxAck | undefined {
  const ack = acks?.[id];
  if (!ack || typeof ack.at !== 'string') return undefined;
  const ackAt = Date.parse(ack.at);
  const sinceAt = Date.parse(since);
  if (Number.isFinite(ackAt) && Number.isFinite(sinceAt) && ackAt < sinceAt) return undefined;
  if (fingerprint && ack.fingerprint && ack.fingerprint !== fingerprint) return undefined;
  const absent = Date.parse(ack.absentSince ?? '');
  if (now !== undefined && Number.isFinite(absent) && now - absent >= ACK_ABSENT_GRACE_MS) return undefined;
  return ack.by ? { at: ack.at, by: ack.by } : { at: ack.at };
}

/* ------------------------------------------------------------------ *
 * errand
 * ------------------------------------------------------------------ */

/**
 * Every open errand of a run: the phase ones in phase order, then the run-level
 * one. This is `client/src/lib/ladder.ts` `errandsOf` reproduced server-side —
 * including the `/^\d+$/` key filter, without which the `plan` slot (a
 * plan-wide repair, not a phase) leaks in as `phase: NaN`.
 */
/**
 * The human step an errand IS, when it is one (control-tower phase 44): the
 * plan a plan-mode phase presented and a person has not decided (the
 * `plan-approval` fold, a decision — phase 11, #34), and phase 39's protected
 * path (the `protected-path` fold: the act and the path the session named,
 * with the patch to apply by hand or an interactive session here as its
 * offers). Every other errand is the ladder's ask rather than a person's act
 * of the family, and carries none.
 */
function errandStep(errand: InboxErrand, phase: number | null | undefined, planPending: boolean): HumanStepView | undefined {
  if (planPending) {
    return humanStepView({
      kind: HUMAN_STEP_FOLDS['plan-approval'], fold: 'plan-approval',
      title: `Approve or reject the plan phase ${phase} presented`,
      lines: ['The session planned before acting and waits for your answer; approving lets it carry out the plan as written.'],
    });
  }
  if (errand.situation === 'blocked-declared:protected-path') {
    const { act, path } = errand.step ?? {};
    return humanStepView({
      kind: HUMAN_STEP_FOLDS['protected-path'], fold: 'protected-path',
      title: path ? `Make the protected edit on ${path}` : 'Make a protected edit',
      ...(act ? { act } : {}),
      ...(path ? { path } : {}),
      lines: [
        act ? `The edit the session named: ${act}` : null,
        'Apply it by hand in this checkout and commit it on the run branch — or open an interactive session '
          + 'here and make it there — then Retry. No unattended session may make it.',
      ],
    });
  }
  return undefined;
}

function errandsOf(run: InboxRun): InboxErrand[] {
  const phased = Object.entries(run.recoveries ?? {})
    // An act not due yet is the ledger's *Coming up* row, never a needs-you errand (phase 121).
    // One predicate with the run index, which picks the runs this build is handed by it.
    .filter(([key, slot]) => isDueErrand(key, slot))
    .map(([, slot]) => slot!.errand!)
    .sort((a, b) => a.phase - b.phase);
  return [...phased, ...(run.errand ? [run.errand] : [])];
}

/**
 * Runs that are stopped and not already dealt with.
 *
 * `resolved` is annotation, never deletion: the run keeps its record and its
 * place on the Runs page and simply stops being asked about here.
 */
function stoppedRuns(runs: readonly InboxRun[]): InboxRun[] {
  return runs.filter((run) => !run.resolved && !isLiveStatus(run.status) && run.status !== 'finished');
}

/** Dismiss — never flagged. A console that cannot even put a card down is the dead end. */
function dismissAction(run: InboxRun): InboxAction {
  return {
    verb: 'dismiss',
    label: 'Dismiss',
    endpoint: runVerb(run.slug, 'resolve'),
    method: 'POST',
    body: { runId: run.id },
  };
}

function errandDrafts(facts: InboxFacts): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};
  const closedPlans = new Set((facts.plans ?? []).filter((plan) => plan.closed).map((plan) => plan.slug));
  /** The recorded verdict for a phase, from the plan facts — the QA table is the authority. */
  const qaVerdictOf = (slug: string, phase: number | undefined): string | null => {
    if (phase == null) return null;
    const plan = (facts.plans ?? []).find((p) => p.slug === slug);
    const row = plan?.qa?.find((r) => r.phase === phase);
    return row?.result ?? null;
  };

  for (const run of facts.runs ?? []) {
    if (run.resolved || run.status === 'finished') continue;
    const live = isLiveStatus(run.status);
    // A phase-level errand on a LIVE run is the ladder's park-with-errand
    // design doing its job — the run keeps driving, only the errand asks. The
    // loop used to visit stopped runs alone, so the one pointer to a QA hold
    // sat invisible for sixteen hours while its run drove on around it.
    // Run-LEVEL errands stay stopped-only: a wall with no phase to hang it on
    // is a claim about the whole run, and the run is visibly alive.
    // A phase parked on git configuration its session planted has its own item
    // (`treeConfigDrafts`, #460): the healer's generic errand for the same stop
    // is not raised beside it — one item per cause.
    const errands = errandsOf(run)
      .filter((errand) => !live || positivePhase(errand.phase) != null)
      .filter((errand) => !plantedConfigOf(run, positivePhase(errand.phase) ?? positivePhase(run.halt?.phase)));
    const mcpParked = run.halt?.kind === 'mcp-preflight';

    for (const errand of errands) {
      const { id, sub } = parseSituationKey(errand.situation);
      const auth = id === 'resource-wall' && sub === 'auth';
      const phase = positivePhase(errand.phase);
      // A plan a plan-mode phase presented and a person has not decided
      // (control-tower phase 11, #34): the row carries the two answers, live
      // run or stopped. Once decided the errand's ordinary actions return.
      const planPending = phase != null && run.phases?.[String(phase)]?.planApproval?.state === 'pending';
      // A QA errand whose ask the QA table already answers is history, not an
      // ask: nothing dissolves a stored errand while its run drives, and a
      // standing "needs you" over a recorded verdict is how the needs-you
      // band gets muted. The table is the authority — a qa-pending errand is
      // answered by ANY verdict, a qa-failed one by pass/waived.
      if (id === 'qa-pending' || id === 'qa-failed') {
        const verdict = qaVerdictOf(run.slug, phase ?? undefined);
        // Answered by a verdict GIVEN (#570) — `-` and `none` are a review owed.
        const answered = id === 'qa-pending'
          ? qaVerdictGiven(verdict)
          : verdict === 'pass' || verdict === 'waived';
        if (answered) continue;
      }

      // The errand tree, when a person prepared one (control-tower phase 90,
      // #123): the card names WHERE the errand's commands run, because the run's
      // own mirror is pruned on the console's schedule and this tree is not.
      const tree = phase != null ? run.phases?.[String(phase)]?.errandTree : undefined;
      // The run's work is not on its trunk (control-tower phase 112, #184): the
      // row says which branch and which files in its title, it is a conflict,
      // and its first action opens a merge errand tree for the last phase.
      const unlanded = phase == null && !live && run.halt?.kind === 'unlanded';
      const landingPhase = unlanded ? positivePhase(run.unlanded?.phase ?? undefined) : null;
      // The ledger item this errand IS (control-tower phase 132, #209): its
      // row presses that item — one item, one done path.
      const item = planPending ? undefined : errandItemOf(facts, run, errand, phase ?? null);
      // The identity park (turn-by-turn phase 4): the run's account answers
      // another login now, and the person chooses — continue on it, or move
      // the run to a profile of the login it started on. Two options, both
      // bound to the run's identity verb, and nothing else: a sign-in, a
      // re-check or a dismiss would each answer a question nobody asked.
      const identity = auth && !planPending && !unlanded && run.halt?.kind === 'identity-changed'
        ? identityAsk(run.slug, errand.identity?.was, errand.identity?.now)
        : null;
      // The situation's card words and ways on (turn-by-turn phase 4): ONE
      // table, the ladder's ASKS — the act, its steps, its check, and the
      // options bound to their verbs, which the row's actions derive from.
      // A run the MCP preflight parked offers its servers' way on, whatever
      // the errand's situation — save a person's own errand, which they answer.
      const askKey = mcpParked && !isPersonErrand(errand.situation) ? 'mcp-unavailable' : errand.situation;
      // An errand a ledger item stands behind says the ITEM's words and verbs.
      const ask = identity ? identity.ask : planPending || unlanded || item ? null : askFor(askKey);
      const options: TurnOption[] = identity
        ? identity.options
        : planPending || unlanded || item
          ? []
          : askOptionsFor(askKey, { slug: run.slug, phase: phase ?? null, live })
            .map(({ flag, ...option }) => ({ ...option, ...optionFlag(flag, flags) }));
      out.push({
        kind: 'errand',
        severity: 'needs-you',
        subject: errand.situation,
        slug: run.slug,
        ...(phase != null ? { phase } : {}),
        runId: run.id,
        // The act (turn-by-turn phase 3): the item's own title when one stands
        // behind the errand, else what the errand's need names, and where.
        // The landing errand's title is the composer's (#377, `composeLanding`);
        // one an older console wrote says its need, which the title rule below
        // cuts, keeping the whole words as the row's headline.
        title: unlanded
          ? errand.title ?? `Land ${run.slug} on its trunk — ${errand.need.replace(/\.$/, '')}`
          : item ? actTitle(item.title) : composeErrandTitle(errand, run.slug, phase, ask),
        ...(unlanded && errand.files?.length
          ? { files: errand.files.map((group) => ({ repo: group.repo, paths: [...group.paths] })) }
          : {}),
        ...(unlanded ? { category: { word: 'conflict' as const, label: HALT_CATEGORY_LABELS.conflict } } : familyOf(errand.situation)),
        need: errand.need,
        how: tree
          ? `${liveErrandHow(errand, (phase != null ? run.phases?.[String(phase)] : null) as Parameters<typeof liveErrandHow>[1])} Run its commands in the errand tree ${tree.dir} — a stable checkout at the pushed `
            + 'run branch that the console never prunes; never in the run\'s own mirror.'
          : liveErrandHow(errand, (phase != null ? run.phases?.[String(phase)] : null) as Parameters<typeof liveErrandHow>[1]),
        ...(errand.tried?.length ? { tried: [...errand.tried] } : {}),
        humanStep: errandStep(errand, phase, planPending),
        ...(item ? { turn: ledgerTurn(item) } : {}),
        ...(ask ? { ask } : {}),
        ...(options.length ? { options } : {}),
        // The step the errand names, when no open item stands behind it, and
        // what the phase asked for — the card's words (2026-10-20).
        ...(!item && !planPending && !unlanded && errand.stepId ? { stepId: errand.stepId } : {}),
        ...(ask && phase != null && askedOf(run.phases?.[String(phase)]?.declared)
          ? { asked: askedOf(run.phases?.[String(phase)]?.declared)! }
          : {}),
        // A plan a plan-mode phase presented is a yes or a no.
        ...(planPending ? {
          approval: {
            what: `The plan Phase ${phase} of ${run.slug} presented, before it acts`,
            askedBy: `The session of Phase ${phase} of ${run.slug}`,
            ifApproved: 'The session carries the plan out as written',
            ifDenied: 'The session is told your reason, and does not carry the plan out as written',
          },
        } : {}),
        since: stableSince(errand.at, run.halt?.at, run.updatedAt),
        href: planHref(run.slug, 'run'),
        actions: [
          ...(unlanded
            ? [
                ...(landingPhase != null ? [{
                  verb: 'errand-tree',
                  label: 'Open a merge errand tree',
                  endpoint: runVerb(run.slug, 'errand-tree'),
                  method: 'POST' as const,
                  body: { phase: landingPhase },
                  ...gatedBy('run', flags.allowRun),
                }] : []),
                // Once it has landed: prove it again, and finish.
                {
                  verb: 'recover',
                  label: 'Recover & continue',
                  endpoint: runVerb(run.slug, 'recover'),
                  method: 'POST' as const,
                  ...gatedBy('run', flags.allowRun),
                },
              ]
          : planPending
            ? [
                {
                  verb: 'approve-plan',
                  label: 'Approve the plan',
                  endpoint: runVerb(run.slug, 'plan-approval'),
                  method: 'POST' as const,
                  body: { phase: phase ?? 0, decision: 'approve' },
                  ...gatedBy('run', flags.allowRun),
                },
                {
                  verb: 'reject-plan',
                  label: 'Reject the plan',
                  endpoint: runVerb(run.slug, 'plan-approval'),
                  method: 'POST' as const,
                  body: { phase: phase ?? 0, decision: 'reject' },
                  says: { field: 'reason', label: 'Why', placeholder: 'What the plan should do differently' },
                  ...gatedBy('run', flags.allowRun),
                },
              ]
          // A person's ask is answered by the person (control-tower phase
          // 88, #124). When an item stands behind it (phase 132, #209) the
          // answer is *I've done this — check* on that item: the step ends
          // proven and resumes the session, never withdrawn as dismissed.
          : !identity && phase != null && isPersonErrand(errand.situation) && item
            ? (item.kind === 'permission' ? permissionItemActions(item.id, item) : gateBoundActions(item, flags) ?? decisionActions(item) ?? errandItemActions(item.id))
            // Every other errand's buttons ARE its options (turn-by-turn
            // phase 4): the ASK row's ways on, bound where the errand stands —
            // signing in first on an auth wall, because continuing before it
            // is a session that reports success and changes nothing; "Done —
            // continue" on a person's own errand, which records the answer
            // and re-boards the phase; "I did it — look again" on a live run,
            // which Recover refuses; Continue without these servers on an MCP
            // park; Recover & continue on any other stop.
            : options.map(actionOfOption)),
          // A red verification offers *Waive this line* on each red line, at
          // most three (steady-console phase 26): the owner's word that a red
          // is not the phase's, recorded as today — a ruling and the run's
          // waiver — and never a manifest's or a delegation's (an `override`).
          ...(errand.situation === 'verify-red' && phase != null && !identity
            ? redLinesOf(run.phases?.[String(phase)]).map((command) => ({
              verb: 'verify-waive',
              label: `Waive this line: ${command.length > 60 ? `${command.slice(0, 59)}…` : command}`,
              endpoint: runVerb(run.slug, 'verify-waive'),
              method: 'POST' as const,
              body: { phase, line: command, ...(run.id ? { expectRunId: run.id } : {}) },
              says: { field: 'reason', label: 'Why is this red not the phase\'s? It is recorded as a ruling.', placeholder: 'what makes this red another\'s' },
              ...gatedBy('run', flags.allowRun),
            }))
            : []),
          // An identity park offers its two options and nothing else.
          ...(live || identity ? [] : [dismissAction(run)]),
        ],
      });
    }

    if (live) continue;

    if (errands.length) continue;

    // The stop nothing automatic will touch. The ladder climbs only runs that
    // opted into auto-recovery, and only from a console that may run — a stop
    // outside that pair is waiting on a person with no errand to say so, and
    // this is the read-only-console case the dashboard has raised since 2.3.0.
    // `subject: 'unattended-stop'` is a word no situation key can be, so it can
    // never collide with a real errand's id.
    if (!(run.status === 'halted' || run.status === 'interrupted' || run.status === 'parked')) continue;
    if (run.stoppedBy === 'operator') continue;
    // A closed plan keeps its voice for errands, approvals, locks and health —
    // claims about a process, not a pulse (see `InboxPlan.closed`). This row is
    // the one errand that is explicitly a claim about a STOPPED run, and on a
    // plan somebody has closed there is nothing left to continue toward.
    // Measured live: two closed, complete plans were contributing 2 of a
    // console's 16 `needs-you` rows, months after anyone cared.
    if (closedPlans.has(run.slug)) continue;
    // A stop on a planted git configuration is its own item's (#460).
    if (plantedConfigOf(run, positivePhase(run.halt?.phase ?? run.activePhase))) continue;
    // Armed auto-recovery normally DOES own the stop, and saying so here too
    // would be asking twice — that is what this guard is for, and it stays.
    //
    // But it was a promise the ladder cannot always keep. `classifyOpenPhases`
    // skips every record the board reads `done`, so a run whose records ALL read
    // done has no candidate, climbs nothing, and writes no errand — while this
    // row, the one thing that would have told a person their run was waiting on
    // them, stayed suppressed against an errand that could not come. Measured on
    // a real run that sat parked for a day with six phases held behind a QA
    // verdict nobody was asked for.
    //
    // Narrow on purpose: only the shape the ladder provably cannot reach. A run
    // with no records yet, or with one still open, is still the ladder's.
    // "Settled" is the one predicate the drive loop and the read path ask too
    // (`phaseSettledWell`, #43) — `done` or skipped, and no standing errand.
    const records = Object.values(run.phases ?? {});
    const allSettled = records.length > 0
      && records.every((record) => phaseSettledWell(record, run.recoveries?.[String(record?.phase)]?.errand));
    const engaged = Object.values(run.recoveries ?? {})
      .some((slot) => slot?.rungs?.length || slot?.errand || (slot?.attempts ?? 0) > 0);
    if (flags.allowRun && run.autoRecover && !(allSettled && !engaged)) continue;

    const phase = positivePhase(run.halt?.phase ?? run.activePhase);
    out.push({
      kind: 'errand',
      severity: 'needs-you',
      subject: 'unattended-stop',
      slug: run.slug,
      ...(phase != null ? { phase } : {}),
      runId: run.id,
      title: `${run.slug} ${run.status}`,
      need: flags.allowRun
        ? 'Your decision — auto-recovery is off for this run, so nothing climbs this stop by itself.'
        : 'A console that may run — this one is read-only for runs, so nothing climbs this stop by itself.',
      how: flags.allowRun
        ? 'Press Recover & continue to let the ladder climb once, or Dismiss.'
        : 'Restart the console with --allow-run, then press Recover & continue.',
      since: stableSince(run.halt?.at, run.updatedAt),
      href: planHref(run.slug, 'run'),
      actions: [
        {
          verb: 'recover',
          label: 'Recover & continue',
          endpoint: runVerb(run.slug, 'recover'),
          method: 'POST',
          ...gatedBy('run', flags.allowRun),
        },
        dismissAction(run),
      ],
    });
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * approval
 * ------------------------------------------------------------------ */

/**
 * `urgent`, always: a permission card is a session parked dead with a hook
 * open on the far end. It is the one kind where waiting costs money.
 */
function approvalDrafts(facts: InboxFacts): Draft[] {
  const flags = facts.flags ?? {};
  return (facts.approvals ?? [])
    // A relayed question is its own kind, with its own actions (`questionDrafts`).
    .filter((approval) => approval.status === 'pending' && approval.kind !== 'question')
    .map((approval) => {
      const phase = positivePhase(approval.phase);
      const decide = (decision: 'allow' | 'deny', label: string): InboxAction => ({
        verb: decision,
        label,
        endpoint: `/api/approvals/${encodeURIComponent(approval.id)}`,
        method: 'POST',
        // `by` is deliberately absent: who pressed it is the browser's fact,
        // not the server's, and the route already defaults it to `console`.
        body: { decision },
        says: {
          field: 'reason',
          label: 'Why (optional)',
          placeholder: decision === 'deny' ? 'what the session should do instead' : 'anything the session should know',
        },
        ...gatedBy('run', flags.allowRun),
      });
      // A tool card IS a permission item, projected (control-tower phase 135):
      // the call, the rule, the wall and its risk ride the row to Your turn.
      const permission = approval.kind === 'tool' ? brokerPermission(approval) : null;
      return {
        kind: 'approval' as const,
        severity: 'urgent' as const,
        subject: approval.id,
        ...(permission ? { permission } : {}),
        ...(approval.slug ? { slug: approval.slug } : {}),
        ...(phase != null ? { phase } : {}),
        ...(approval.runId ? { runId: approval.runId } : {}),
        title: approval.title || (approval.standing ? 'A phase is parked on a decision' : 'A session is waiting on a decision'),
        // …and what its timeout will do, before it does it (control-tower phase 97, #140).
        need: `${approval.detail || 'A session is parked until you answer.'}`
          + `${approval.onTimeout ? ` If nobody answers, it ${approval.onTimeout}.` : ''}`,
        // A STANDING card (the ladder's `widen-rule` offer, phase 9) holds no
        // hook open: the phase is parked behind it and nothing spends.
        how: approval.converted
          ? 'It outlived its hook call: allow it to resume the phase with this one call granted once, or deny it — the phase is parked, nothing spends, until you do.'
          : approval.standing
            ? 'Allow it to strike the rule for this plan and resume the phase\'s own session, or deny it and do the step by hand — the phase is parked, nothing spends, until you do.'
            : 'Allow it or deny it — the session is holding a hook open until you do.',
        // The verification card (`kind: 'verify'`) is a check by eye — the
        // person-check fold (control-tower phase 44). A tool's permission card
        // is not a person's act, and carries no step.
        humanStep: approval.kind === 'verify'
          ? humanStepView({
            kind: HUMAN_STEP_FOLDS['person-check'], fold: 'person-check',
            title: approval.title || 'Check it by eye', lines: [approval.detail],
          })
          : undefined,
        // Every card here is a yes or a no (turn-by-turn phase 4): what is
        // asked, by whom, and what each answer does.
        approval: approvalBlockOf(approval, phase ?? null),
        since: stableSince(approval.createdAt),
        expiresAt: approval.expiresAt,
        href: approval.slug ? planHref(approval.slug, 'run') : toHash(routeFor('approval')),
        actions: [
          decide('allow', 'Allow'),
          decide('deny', 'Deny'),
          // Not yet (#140): the long Extend — the same verb the expiry push carries.
          {
            verb: 'extend',
            label: `Extend ${EXTEND_CHOICES_MIN[1] / 60} h`,
            endpoint: `/api/approvals/${encodeURIComponent(approval.id)}/extend`,
            method: 'POST',
            body: { minutes: EXTEND_CHOICES_MIN[1] },
            ...gatedBy('run', flags.allowRun),
          },
        ],
      };
    });
}

/**
 * A permission card's or a verification card's approval block: the call (or
 * the check), the session that asked, and what Allow and Deny each do — a
 * standing card strikes its rule for the plan, a converted one grants the one
 * call, a live one lets the call run once.
 */
function approvalBlockOf(
  approval: Pick<InboxApproval, 'kind' | 'title' | 'slug' | 'standing' | 'converted' | 'onTimeout'>, phase: number | null,
): ApprovalBlock {
  const who = approval.slug
    ? `The session of ${phase != null ? `Phase ${phase} of ${approval.slug}` : `the plan ${approval.slug}`}`
    : 'A session on this console';
  if (approval.kind === 'verify') {
    return {
      what: approval.title || 'A check by eye the session cannot make',
      askedBy: who,
      ifApproved: 'You confirm it holds, and the phase goes on',
      ifDenied: 'The phase is told it does not hold',
    };
  }
  return {
    what: approval.title || 'A tool call the session wants to make',
    askedBy: who,
    ifApproved: approval.standing
      ? "The rule is struck for this plan and the phase's own session resumes"
      : approval.converted
        ? 'The phase resumes with this one call granted once'
        : 'The call runs, once, and the session goes on',
    ifDenied: `The session is told to find another way${approval.onTimeout ? ` — and if nobody answers, it ${approval.onTimeout}` : ''}`,
  };
}

/* ------------------------------------------------------------------ *
 * question
 * ------------------------------------------------------------------ */

/**
 * A question a session raised on a relay-armed run (phase 14), one row per
 * question it has not had answered — a call carries 1 to 4 — with one action
 * per option. `urgent`: a session is holding a hook open for it. The row says
 * what the console will answer when the window closes, and when that is
 * (`expiresAt`), so a person deciding whether to bother knows what silence
 * chooses. A deferred card (the console went away with it open) is nobody's to
 * answer from here — its answer is the boot's — and raises nothing.
 */
function questionDrafts(facts: InboxFacts): Draft[] {
  const flags = facts.flags ?? {};
  const out: Draft[] = [];
  for (const approval of facts.approvals ?? []) {
    if (approval.status !== 'pending' || approval.kind !== 'question' || !approval.question || !approval.slug) continue;
    if (approval.question.deferred) continue;
    const phase = positivePhase(approval.phase);
    const answered = approval.question.answers ?? {};
    for (const item of approval.question.items) {
      if (answered[item.key]) continue;
      const marked = recommendedOption(item.options);
      const silence = marked ?? item.options[0]?.label;
      const actions: InboxAction[] = item.options.map((option, index) => ({
        verb: `answer-${index + 1}`,
        label: option.label.slice(0, 80),
        endpoint: runVerb(approval.slug!, 'answer'),
        method: 'POST' as const,
        body: { approvalId: approval.id, key: item.key, label: option.label },
        ...gatedBy('run', flags.allowRun),
      }));
      out.push({
        kind: 'question',
        severity: 'urgent',
        subject: `${approval.id}:${item.key}`,
        slug: approval.slug,
        ...(phase != null ? { phase } : {}),
        ...(approval.runId ? { runId: approval.runId } : {}),
        title: item.question.slice(0, 240),
        need: `${approval.slug}${phase != null ? ` phase ${phase}` : ''} asks${item.header ? ` (${item.header})` : ''} — pick one.`,
        how: `Unanswered, the console answers by its relay rules when the window closes${silence ? ` — "${silence}" unless a rule says otherwise` : ''}.`,
        humanStep: humanStepView({
          kind: HUMAN_STEP_FOLDS.question, fold: 'question', title: item.question.slice(0, 240),
          lines: item.options.map((option) => option.label.slice(0, 80)),
        }),
        since: stableSince(approval.createdAt),
        ...(approval.expiresAt ? { expiresAt: approval.expiresAt } : {}),
        href: planHref(approval.slug, 'run'),
        actions,
        // Its options, the one the session marked recommended named — never
        // the first made primary by its place (turn-by-turn phase 4).
        options: actions.map((action, index) => optionOfAction(
          action,
          item.options[index]?.description || `The session is answered "${item.options[index]?.label ?? action.label}" and goes on.`,
          Boolean(marked) && item.options[index]?.label === marked,
        )),
      });
    }
  }
  return out;
}

/**
 * A Claude session stopped at its own prompt — an agent session, someone's own
 * CLI, or (since 5.0.0, REG-5/TRS-6) an autopilot lane — reported by the
 * machine-wide Notification hook. A lane is left out only while an approval
 * card for its own phase is pending, because that card IS the ask; otherwise
 * its wait is a row in its own right, carrying the question and an answer
 * action, since the console CAN write to a lane's session (`steer`). Only a
 * LIVE session asks — `ended` is over, and `unknown` is a claim nobody can
 * vouch for.
 *
 * The id's subject is the sessionId ALONE — no slug, phase or runId. The weak
 * plan correlation flaps as locks come and go, and an id that moved would shed
 * its ack; "asked again" is carried by `since` (`waiting.since`) instead,
 * which a new episode advances past the old ack by the standing `ackFor` rule.
 *
 * `severity` follows the approval test: a permission prompt is a session
 * parked dead (`urgent`); idle-waiting-for-input is a person's turn
 * (`needs-you`). A foreign or agent row has no actions: the console has no verb
 * that can answer someone else's terminal.
 */
function sessionAskDrafts(facts: InboxFacts): Draft[] {
  const carded = (slug: string | undefined, phase: number | null | undefined) =>
    Boolean(slug) && phase != null && (facts.approvals ?? []).some(
      (approval) => approval.status === 'pending' && approval.slug === slug && approval.phase === phase,
    );
  return (facts.sessions ?? [])
    // `SESSION_ASK_WAIT_KINDS`, not "any Notification": the hook fires for more
    // than a prompt, and every one of them used to become an urgent push. A
    // channel that fires for everything is a channel that gets muted, and the
    // one it gets muted for is the permission card holding a lane dead.
    .filter((session) => session.presence === 'live'
      && SESSION_ASK_WAIT_KINDS.includes(String(session.waiting?.kind ?? ''))
      && !(session.kind === 'autopilot' && carded(session.plan?.slug, positivePhase(session.plan?.phase))))
    .map((session) => {
      const permission = session.waiting?.kind === 'permission';
      const ask = permission ? 'permission' : session.waiting?.kind === 'elicitation' ? 'answer' : 'input';
      const phase = positivePhase(session.plan?.phase);
      const where = session.plan?.slug
        ? `on ${session.plan.slug}${phase != null ? ` phase ${phase}` : ''}`
        : session.cwd
          ? `in ${session.cwd}`
          : 'on this machine';
      // A lane of the autopilot the console knows the plan and phase of can be
      // answered from here: the words go into its session as an instruction.
      const lane = session.kind === 'autopilot' && session.plan?.slug && phase != null
        ? { slug: session.plan.slug, phase }
        : null;
      // Which terminal, by the names the machine gives it — a person may have many open (N-25).
      const terminal = [session.tty, session.pid ? `pid ${session.pid}` : ''].filter(Boolean).join(', ');
      return {
        kind: 'session-ask' as const,
        severity: (permission ? 'urgent' : 'needs-you') as InboxSeverity,
        subject: session.sessionId,
        title: `A session is waiting on your ${ask}`,
        need: session.waiting?.note
          || `A Claude session working ${where} is stopped until you answer it.`,
        how: lane
          ? 'Answer it here — your words reach the lane’s session as an instruction for the rest of the phase.'
          : `Go to the terminal it is running in${terminal ? ` (${terminal})` : ''} and answer the prompt — the console cannot answer for it.`,
        since: stableSince(session.waiting?.since),
        href: toHash(routeFor('session-ask')),
        // Its ways on (turn-by-turn phase 4): a lane is answered from here,
        // in your words; any other session in its own terminal.
        options: lane
          ? [{
            id: 'steer', label: 'Answer it from here', recommended: true,
            consequence: 'Your words reach the session as an instruction for the rest of the phase.',
            verb: { method: 'POST' as const, endpoint: runVerb(lane.slug, 'steer'), body: { phase: lane.phase } },
            says: { field: 'instruction', label: 'Your answer', placeholder: 'What the session should do' },
            ...gatedBy('run', facts.flags?.allowRun),
          }, ackOption('terminal', "I'll answer it in its terminal", 'The console marks this seen; you answer the prompt where the session runs.')]
          : [ackOption('terminal', "I'll answer it in its terminal", 'The console cannot answer for it; this marks it seen, and you answer the prompt where the session runs.')],
        actions: lane
          ? [{
            verb: 'steer',
            label: 'Answer it',
            endpoint: runVerb(lane.slug, 'steer'),
            method: 'POST' as const,
            body: { phase: lane.phase },
            says: { field: 'instruction', label: 'Your answer', placeholder: 'What the session should do' },
            ...gatedBy('run', facts.flags?.allowRun),
          }]
          : [],
      };
    });
}

/* ------------------------------------------------------------------ *
 * gate · qa · plan health
 * ------------------------------------------------------------------ */

/**
 * Health issue kinds a DEDICATED inbox kind already owns.
 *
 * `analysis/stats.ts` turns a failing QA row into `HealthIssue{kind:'qa-fail'}`
 * and an expired lock into `HealthIssue{kind:'stale-lock'}` — the same two
 * facts the `qa` and `lock` kinds raise from their own sources. Without this
 * list one failing QA row is two rows in the inbox, with two ids and two acks,
 * and acknowledging either leaves the other. Dedupe by construction beats
 * dedupe by id, because the ids genuinely differ.
 */
const ISSUE_KINDS_OWNED_ELSEWHERE = new Set(['qa-fail', 'stale-lock']);

/** What choosing each QA road does — the option's consequence. */
const QA_CONSEQUENCES: Readonly<Record<string, string>> = Object.freeze({
  'qa-recover': 'A fix session reads the report, then a fresh review records the next round.',
  'qa-rerun': 'A fresh review runs and records its verdict — for a verdict owed, or one that failed on the environment.',
  'qa-waive': 'The QA table records waived with your reason, and the phases that wait on it may board.',
});

/** A QA row's buttons — the session, then fix → re-review → waive, cheapest belief first (issue #11). */
function qaRowActions(slug: string, phase: number, failed: boolean, mode: string, flags: NonNullable<InboxFacts['flags']>): InboxAction[] {
  return [
    {
      verb: 'qa-session',
      label: 'Start a QA session',
      endpoint: '/api/terminal',
      method: 'POST',
      // `kind` is NOT optional here, even though the route defaults it.
      // A mint with no kind is a SHELL mint, and a shell mint never
      // reaches parseQaRequest/resolveQa/buildAgentLaunch — it drops
      // `intent` on the floor and hands back a bare `$SHELL -l` while
      // the toast says "done", so the phase goes unreviewed. It is also
      // what makes the gate below true: a claude mint is guarded by
      // `guardAgent` (--allow-agent, the flag the QA launcher names
      // too), a shell mint by --allow-terminal, which this row does not
      // claim.
      body: { kind: 'claude', intent: 'qa', slug: slug, phase: phase },
      ...gatedBy('agent', flags.allowAgent),
    },
    // There is deliberately no one-press "Record a verdict" here. There
    // was, and it could not work: the body carried neither `result` nor
    // `report`, both of which `writes.ts` requires, so every press
    // answered with a WriteError — on the one row an operator reaches
    // for when a QA verdict has wedged their plan. It cannot be fixed by
    // filling the fields in either: pass, fail and waived are a
    // judgement, and a button that picks one for you is worse than no
    // button. The verdict form lives on the phase page, which is where
    // `href` points and what `how` now names.
    // The three QA-recovery verbs (issue #11). Before them this row
    // offered one thing — "start a QA session" — which is the right
    // answer to a PENDING verdict and the wrong one to a failed one: a
    // review of unfixed code fails again, and the ladder's own `qa-fix`
    // rung had already spent its caps proving it. `Fix & re-QA` is the
    // loop with settings of its own; `Re-run QA` is the review alone,
    // for a verdict that failed on the environment rather than the
    // work; `Waive` is the decision, and it is the one of the three
    // that carries the operator's own words.
    //
    // Ordered fix → re-review → waive, cheapest BELIEF first: "the work
    // is wrong", then "the review was wrong", then "the finding does
    // not apply". `Fix & re-QA` is offered only on a `fail`, because a
    // pending verdict names no findings for a fix session to read.
    ...(failed
      ? [
          {
            verb: 'qa-recover',
            label: 'Fix & re-QA',
            endpoint: runVerb(slug, 'qa-recover'),
            method: 'POST' as const,
            body: { phase: phase },
            ...gatedBy('run', flags.allowRun),
          },
        ]
      : []),
    {
      verb: 'qa-rerun',
      label: 'Re-run QA',
      endpoint: runVerb(slug, 'qa-rerun'),
      method: 'POST' as const,
      body: { phase: phase },
      ...gatedBy('run', flags.allowRun),
    },
    {
      verb: 'qa-waive',
      label: 'Waive with a reason',
      endpoint: planVerb(slug, 'qa-waive'),
      method: 'POST' as const,
      body: { phase: phase },
      // The one action on this row that takes the operator's own words,
      // and it must: a waiver with no reason is a plan forgetting what
      // it decided not to fix. The server refuses one without it.
      says: {
        field: 'reason',
        label: 'Why this is waived',
        placeholder: 'what does not apply, and why',
      },
      ...gatedBy('writes', flags.allowWrites),
    },
    ...(mode === 'on'
      ? []
      : [
          {
            verb: 'qa-mode',
            label: 'Turn QA on for this plan',
            endpoint: planVerb(slug, 'qa-mode'),
            method: 'POST' as const,
            body: { phase: phase },
            ...gatedBy('writes', flags.allowWrites),
          },
        ]),
  ];
}

/** The errands a phase's manual gate parks a run on — each the gate's own ask, folded into its item (N-27). */
const GATE_ERRANDS: ReadonlySet<string> = new Set(['gated-manual', 'blocked-declared:gate']);

/**
 * Is a session of this phase live (steady-console phase 25, N-27)? Its run's
 * record says it is working or verifying, or the session registry holds a
 * live session on it. A QA verdict is owed only once neither holds.
 */
function phaseSessionLive(facts: InboxFacts, slug: string, phase: number): boolean {
  for (const run of facts.runs ?? []) {
    if (run.slug !== slug) continue;
    const status = run.phases?.[String(phase)]?.status;
    if (status === 'running' || status === 'verifying') return true;
  }
  return (facts.sessions ?? []).some((session) => session.presence === 'live'
    && session.plan?.slug === slug && positivePhase(session.plan?.phase) === phase);
}

/** What a gate item says of the live grants that reach it: who may approve it, and until when. */
function delegatedTo(grants: readonly InboxDelegation[] | undefined, phase: number, gateCheck: string | undefined): string {
  const reaching = delegationsReaching(grants, phase, gateCheck);
  if (!reaching.length) return '';
  return ` A delegation stands: ${reaching.map((grant) => `${grant.delegate} may approve it until ${grant.expires} (delegation ${grant.id})`).join('; ')}.`;
}

function planDrafts(facts: InboxFacts): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};
  /**
   * `slug:phase` for every phase whose situation is NOT one the fact map lets
   * raise a health row — i.e. every phase whose session declared something.
   * Built once from the runs, because the plan's own issue list has no way to
   * know a session spoke.
   */
  const declaredPark = new Set<string>();
  for (const run of facts.runs ?? []) {
    for (const errand of errandsOf(run)) {
      if (!errand.situation || situationRaises('health', errand.situation)) continue;
      declaredPark.add(`${run.slug}:${positivePhase(errand.phase) ?? ''}`);
    }
  }

  for (const plan of facts.plans ?? []) {
    const phases = plan.phases ?? [];
    /**
     * Deliberately EMPTY, and this is the whole of rule 2 above applied.
     *
     * A gate, a QA row and a plan health issue carry no clock of their own, and
     * `plan.updatedAt` was standing in for one. But the plan file is written by
     * every phase that lands, every handoff, every lock claim — so an ack on a
     * gate row was thrown away by the NEXT PHASE COMMITTING, and the operator
     * was asked to approve the same gate again an hour after declining to.
     * An empty `since` means "no clock", which `ackFor` reads as "the ack
     * stands"; an item that genuinely goes away and comes back loses its ack by
     * having been absent, which is `pruneAcks`' job and always was.
     */
    const planSince = '';
    const stateOf = new Map(phases.map((phase) => [phase.phase, phase.state ?? '']));

    /* ---- gate ---- */
    if (!plan.closed) {
      for (const phase of phases) {
        if (!phase.gated) continue;
        if (!phase.gate) continue;
        // The whole decision is `deriveAttention`'s, and the cases it subtracts
        // are the ones that used to raise a row nobody could act on: an `ai`
        // gate (the phase's own session clears it) and one on a phase the board
        // is not calling ready — an act that would change nothing today. A
        // MANUAL gate is never subtracted as "delegated" any more (control-tower
        // phase 107, #174): it is a person's whatever the `gates` row says.
        // Asked here rather than re-derived, because the push category and the
        // chip must agree with this row about which gates are a person's.
        const raises = deriveAttention({
          board: phase.state,
          gate: {
            kind: phase.gateKind,
            clear: phase.gate.clear,
            approved: phase.gate.approved === true,
          },
        }).some((draft) => draft.kind === 'gate');
        if (!raises) continue;
        out.push({
          kind: 'gate',
          severity: 'needs-you',
          // One gate per phase: the phase IS the subject, so there is nothing
          // left to discriminate on.
          slug: plan.slug,
          phase: phase.phase,
          title: `${plan.slug} phase ${phase.phase} — gate needs a person`,
          need: phase.gate.detail || `The gate on phase ${phase.phase} is not clear (${phase.gate.kind ?? 'none'}).`,
          how: phase.gateCheck
            ? `Do what the gate asks — \`${phase.gateCheck}\` — then approve it on the phase page.${delegatedTo(plan.delegations, phase.phase, phase.gateCheck)}`
            : `Do what the gate asks, then approve it on the phase page under Gate.${delegatedTo(plan.delegations, phase.phase, phase.gateCheck)}`,
          humanStep: humanStepView({
            kind: HUMAN_STEP_FOLDS.gate, fold: 'gate', title: `Clear the gate on ${plan.slug} phase ${phase.phase}`,
            lines: [phase.gate.detail, phase.gateCheck ? `What it checks: ${phase.gateCheck}` : null],
          }),
          // A gate is a yes or a no (turn-by-turn phase 4): what it opens, who
          // set it, and what each answer does — never its check command.
          approval: {
            what: `Open the gate on Phase ${phase.phase} of ${plan.slug}`,
            askedBy: `The plan ${plan.slug} — its gate needs a person`,
            ifApproved: `The gate opens, Phase ${phase.phase} boards and the run continues`,
            ifDenied: `Leave it shut: Phase ${phase.phase} does not board until the gate is approved`,
          },
          since: planSince,
          href: phaseHref(plan.slug, phase.phase),
          actions: [
            {
              verb: 'approve',
              label: 'Approve the gate',
              endpoint: planVerb(plan.slug, 'gate', phase.phase),
              method: 'POST',
              body: { approve: true, continueRun: true },
              // `gate-status.md` is read months later by someone reconstructing
              // why a phase was allowed to board. One line of evidence is the
              // difference between a record and a rubber stamp.
              // Kept whole (#568): paragraphs, up to the one limit, never cut.
              says: {
                field: 'note', label: 'Evidence (optional)', placeholder: 'what you checked',
                multiline: true, max: facts.gateNoteMax ?? GATES_ENV_FALLBACK.noteMax,
              },
              ...gatedBy('writes', flags.allowWrites),
            },
          ],
        });
      }
    }

    /* ---- qa ---- */
    if (!plan.closed) {
      const mode = plan.qaMode?.mode ?? 'off';
      for (const row of plan.qa ?? []) {
        // BOTH words are guarded by the regime, and `failed` was not (QA round
        // 1, M1). A plan whose gate has since been turned off — `**QA gate:**
        // off`, which resolves to mode `waived` — still carries every verdict
        // it recorded, and those rows gate nobody; raising a `needs-you` row
        // with a live, POST-able Fix & re-QA button over one is asking a person
        // to spend a session on a hold that does not exist.
        const gates = mode === 'on' || plan.qaModes?.[row.phase] === 'on';
        const failed = row.result === 'fail' && gates;
        // A pending verdict additionally asks only when the work it covers is
        // FINISHED — a pending row on a phase nobody has started is the table's
        // resting state, not an ask.
        // …and only once the session that finished it has ENDED (steady-console
        // phase 25, N-27): the board reads `done` from the handoff while that
        // session still closes out, and its QA round may be the next thing it does.
        const pending = row.result === 'pending' && gates && stateOf.get(row.phase) === 'done'
          && !phaseSessionLive(facts, plan.slug, row.phase);
        if (!failed && !pending) continue;
        const qaActions = qaRowActions(plan.slug, row.phase, failed, mode, flags);
        // Its options (turn-by-turn phase 4): the three verdict roads, the
        // cheapest belief first, one recommended — the fix on a fail, the
        // review on a pending verdict.
        const qaOption = (verb: string): TurnOption | null => {
          const action = qaActions.find((candidate) => candidate.verb === verb);
          return action ? optionOfAction(action, QA_CONSEQUENCES[verb] ?? action.label, verb === (failed ? 'qa-recover' : 'qa-rerun')) : null;
        };
        out.push({
          kind: 'qa',
          // `subject` is the RESULT, so pending → fail re-raises with a new id:
          // the ask genuinely changed, from "give a verdict" to "a verdict was
          // given and it was red", and an ack on the first must not silence the
          // second.
          subject: row.result,
          // Both are `needs-you`, and the owed verdict was the mistake.
          //
          // It was graded `fyi` as "a chore the operator scheduled by turning QA
          // on" — which reads right until you notice what a pending row DOES:
          // `_is_verified` accepts only `pass|waived`, so a pending verdict on a
          // FINISHED phase holds every dependent exactly as hard as a failure,
          // and nothing dispatches QA on its own, so it holds them for ever.
          // The condition above is already the narrow one (QA on, and the phase
          // actually done); only the loudness moves, because the consequence was
          // always this loud. Measured: half of why a real plan was dead sat
          // below forty stale `fyi` rulings.
          severity: 'needs-you',
          slug: plan.slug,
          phase: row.phase,
          title: failed
            ? `${plan.slug} phase ${row.phase} — QA failed`
            : `${plan.slug} phase ${row.phase} — QA verdict owed`,
          need: failed
            ? row.report || 'QA recorded a failure against this phase.'
            : 'A QA verdict — the phase is done, this plan runs QA on, and until one is '
              + 'recorded it holds every phase that depends on it.',
          how: failed
            ? 'Press Fix & re-QA to run the loop again — a fix session carrying this report\u2019s '
              + 'findings, then a fresh review that records the next round. Re-run QA reviews again '
              + 'without a fix session; Waive with a reason records `waived`. Or turn the gate off \u2014 for '
              + 'the plan or for this phase \u2014 from the plan\u2019s QA tab, which writes the directive for you.'
            : 'Press Re-run QA to dispatch the review this gate is waiting for, or Waive with a reason '
              + 'to record `waived`. Fix & re-QA does both, when the phase needs work before it is '
              + 'reviewed. Until a verdict exists, this phase holds every phase that depends on it.',
          humanStep: humanStepView({
            kind: HUMAN_STEP_FOLDS.qa, fold: 'qa',
            title: failed ? `Decide what phase ${row.phase}'s failed QA needs` : `Record phase ${row.phase}'s QA verdict`,
            lines: [failed && row.report ? `The report: ${row.report}` : null],
          }),
          since: planSince,
          href: phaseHref(plan.slug, row.phase),
          options: ['qa-recover', 'qa-rerun', 'qa-waive'].map(qaOption).filter((option): option is TurnOption => option !== null),
          actions: qaActions,
        });
      }
    }

    /* ---- per-plan health ---- */
    for (const issue of plan.issues ?? []) {
      if (issue.severity !== 'error') continue;
      if (ISSUE_KINDS_OWNED_ELSEWHERE.has(issue.kind)) continue;
      // A health row is `plan-broken`'s and nothing else's. The issue list is
      // computed from the plan files alone and cannot see a declaration, so an
      // honest `waiting-external` park showed up here as `stale-handoff` — 92
      // times across 34 runs, the classifier's single most common wrong answer
      // and the reason one sample run sat parked for two days. `situationRaises`
      // asks the fact map, so this guard and the push category cannot drift.
      if (declaredPark.has(`${plan.slug}:${positivePhase(issue.phase) ?? ''}`)) continue;
      const phase = positivePhase(issue.phase);
      out.push({
        kind: 'health',
        severity: 'needs-you',
        subject: issue.kind,
        slug: plan.slug,
        ...(phase != null ? { phase } : {}),
        title: `${plan.slug} — ${issue.kind}`,
        need: issue.message,
        how: 'Fix it in the plan or the handoff, then the board re-reads it on the next change.',
        since: planSince,
        href: phase != null ? phaseHref(plan.slug, phase) : planHref(plan.slug, 'phases'),
        actions: [],
      });
    }
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * sign-in
 * ------------------------------------------------------------------ */

/**
 * The machine login, then each console account that is signed out.
 *
 * Never on `authState: 'unknown'` — that is the permanent and CORRECT state of
 * a setup-token account, which exposes no expiry and no refresh. Raising on it
 * would put a row in the inbox that nothing can ever clear.
 *
 * `builtIn` accounts are skipped: the built-in is the synthesized machine
 * login, which `auth` above already speaks for. Raising both is one fact with
 * two ids and two acks.
 */
function signInDrafts(facts: InboxFacts, now: number): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};
  const queue = facts.queue ?? {};
  const busy =
    (facts.runs ?? []).some((run) => isLiveStatus(run.status)) || (queue.live ?? 0) > 0 || (queue.queued ?? 0) > 0;

  if (facts.auth && facts.auth.loggedIn === false) {
    out.push({
      kind: 'sign-in',
      // Urgent only while something is actually trying to move: a signed-out
      // machine on an idle console is a chore, and the same wall with four
      // lanes queued behind it is a stoppage.
      severity: busy ? 'urgent' : 'needs-you',
      subject: 'machine',
      title: 'Claude is signed out on this machine',
      need: 'A signed-in machine login — nothing starts or resumes under the default account until there is one.',
      how: 'Open a sign-in terminal and run `claude auth login`, or sign a console profile in under Settings ▸ Accounts.',
      humanStep: humanStepView({
        kind: HUMAN_STEP_FOLDS['sign-in'], fold: 'sign-in', title: 'Sign Claude in on this machine', where: 'host',
        openCommand: 'claude auth login',
        lines: ['Nothing starts or resumes under the default account until the machine login is signed in.'],
      }),
      // `auth.checkedAt` is when the PROBE ran, not when the sign-out began; it
      // moves on every poll, so using it would make every ack stale at once.
      since: '',
      href: toHash(routeFor('limits')),
      actions: [
        {
          verb: 'login',
          label: 'Open a sign-in terminal',
          endpoint: '/api/auth/login',
          method: 'POST',
          ...gatedBy('run', flags.allowRun),
        },
        { verb: 'recheck', label: 'Check again', endpoint: '/api/accounts/refresh', method: 'POST' },
      ],
    });
  }

  // One row per account AND cause (steady-console phase 27, #546, Rule 7): signed out, its login
  // ended, or its login ending — the last only while a run needs the account. None for one marked
  // not used, none for a login nobody read (Rule 1); the row leaves by itself when the cause goes.
  for (const account of facts.accounts ?? []) {
    if (account.builtIn) continue;
    const name = account.name || account.email || account.id;
    // Unknown need is Now, as before the need was computed; only a known `none` waits.
    const live = account.need !== 'none';
    for (const cause of accountCauses(account, { now })) {
      if (cause.kind !== 'sign-in') continue;
      if (cause.cause === 'login-ending' && !live) continue;
      out.push({
        kind: 'sign-in',
        severity: live ? 'needs-you' : 'fyi',
        subject: `${account.id}:${cause.cause}`,
        title: `${name} ${cause.words}`,
        need: live
          ? 'A signed-in account — a run that pays with it or names it in its pool cannot start a session on it.'
          : 'A signed-in account before the next run that names it — no live run needs it now.',
        how: 'Sign it in again from Settings ▸ Accounts — the console opens the login in its own config directory — or mark it not used here.',
        humanStep: humanStepView({
          kind: HUMAN_STEP_FOLDS['sign-in'], fold: 'sign-in', title: `Sign ${name} in again`, where: 'host',
          ...(live ? {} : { state: 'upcoming' }),
          lines: [cause.cause === 'login-ending'
            ? 'Only a new sign-in moves a login’s end; the run that needs it stops when it ends.'
            : 'A run that pays with this account cannot start a session on it until it is signed in again.'],
        }),
        since: '',
        href: toHash(routeFor('limits')),
        actions: [
          {
            verb: 'login',
            label: 'Sign this account in',
            endpoint: '/api/accounts/login',
            method: 'POST',
            body: { accountId: account.id },
            ...gatedBy('accounts', flags.allowAccounts),
          },
          {
            verb: 'recheck',
            label: 'Check again',
            endpoint: '/api/accounts/refresh',
            method: 'POST',
            body: { accountId: account.id },
          },
          notUsedAction(account.id, flags.allowAccounts),
        ],
      });
    }
  }

  return out;
}

/** *Not used here* (steady-console phase 27, N-26) as an item's press: the account's rows stop. */
function notUsedAction(id: string, allowAccounts: boolean | undefined): InboxAction {
  return {
    verb: 'not-used',
    label: 'Not used here',
    endpoint: `/api/accounts/${encodeURIComponent(id)}/not-used`,
    method: 'POST',
    body: { notUsed: true },
    ...gatedBy('accounts', allowAccounts),
  };
}

/* ------------------------------------------------------------------ *
 * account
 * ------------------------------------------------------------------ */

/**
 * An account the breaker retired or quarantined (steady-console phase 27, #546): one row per account
 * and cause while it stands, its verbs the row's — Probe entitlement, Clear retired, Not used here.
 * In Now when a live or waiting run needs the account, under Coming up when none does; none for an
 * account marked not used. The machine login is an account like any other here.
 */
function accountDrafts(facts: InboxFacts, now: number): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};
  for (const account of facts.accounts ?? []) {
    const name = account.name || account.email || account.id;
    // Unknown need is Now, as before the need was computed; only a known `none` waits.
    const live = account.need !== 'none';
    for (const cause of accountCauses(account, { now })) {
      if (cause.kind !== 'account') continue;
      const reason = account.entitlement?.quarantine?.reason ?? account.entitlement?.reason;
      out.push({
        kind: 'account',
        severity: live ? 'needs-you' : 'fyi',
        subject: `${account.id}:${cause.cause}`,
        title: `${name} ${cause.words}`,
        need: live
          ? 'An account a run can spend — a run that pays with it or names it in its pool cannot use it while it stands.'
          : 'An account a run can spend before the next run that names it — no live run needs it now.',
        how: cause.cause === 'quarantined'
          ? 'Probe its entitlement once the credential is fixed, or clear it if you know it works; or mark it not used here.'
          : 'Probe its entitlement to ask the API again, or clear the retirement if you know better; or mark it not used here.',
        humanStep: humanStepView({
          kind: HUMAN_STEP_FOLDS.account, fold: 'account', where: 'host',
          title: cause.cause === 'quarantined' ? `Check ${name}’s credential` : `Decide what ${name} is for`,
          ...(live ? {} : { state: 'upcoming' }),
          lines: reason ? [`The breaker’s words: ${reason}`] : [],
        }),
        since: '',
        href: toHash(routeFor('limits')),
        actions: [
          {
            verb: 'probe',
            label: 'Probe entitlement',
            endpoint: `/api/accounts/${encodeURIComponent(account.id)}/probe-entitlement`,
            method: 'POST',
            ...gatedBy('accounts', flags.allowAccounts),
          },
          {
            verb: 'clear-retired',
            label: 'Clear retired',
            endpoint: `/api/accounts/${encodeURIComponent(account.id)}/clear-retired`,
            method: 'POST',
            ...gatedBy('accounts', flags.allowAccounts),
          },
          notUsedAction(account.id, flags.allowAccounts),
        ],
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * mcp-auth
 * ------------------------------------------------------------------ */

/**
 * `blocksBoarding` — `mcp/health.ts`'s own predicate, reproduced over the view's
 * `status` string.
 *
 * `pending` deliberately does not block: a remote server with a cached tool
 * list reports pending and connects on its first tool call. `unknown` means the
 * probe could not RUN, and "I could not check" is not "they are down" — a probe
 * that could not run must never degrade anything.
 */
const blocksBoarding = (status: string | undefined): boolean => status === 'needs-auth' || status === 'failed';

function mcpDrafts(facts: InboxFacts): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};
  // Runs stopped at the MCP preflight — they are what turns a signed-out server
  // from a chore into a stoppage, and they are where `mcp-continue` is offered.
  const parked = stoppedRuns(facts.runs ?? []).filter((run) => run.halt?.kind === 'mcp-preflight');

  for (const server of facts.mcp ?? []) {
    if (!server.enabled) continue;
    // A person said this console does not use it (steady-console phase 27, N-26).
    if (server.notUsed) continue;
    const unconfigured = Boolean(server.needsConfig?.length);
    if (!blocksBoarding(server.status) && !unconfigured) continue;
    const label = server.label || server.id;
    // Under Coming up while no live or waiting run's plan names it (#546); unknown need is now.
    const upcoming = server.need === 'none' && !parked.length;

    out.push({
      kind: 'mcp-auth',
      severity: parked.length ? 'urgent' : upcoming ? 'fyi' : 'needs-you',
      subject: server.id,
      title: unconfigured
        ? `${label} is not finished being registered`
        : `${label} ${server.status === 'needs-auth' ? 'needs signing in' : 'is failing'}`,
      need: unconfigured
        ? `Values for ${server.needsConfig!.join(', ')} — until they are set this server can never connect.`
        : server.issue || 'A signed-in MCP server — a phase that names it boards without it, or parks.',
      how: unconfigured
        ? 'Finish the registration under MCP servers: supply the missing values, then re-check it.'
        : 'Sign it in from the MCP servers page, then re-check it. Or let the parked run continue without it.',
      humanStep: humanStepView({
        kind: HUMAN_STEP_FOLDS['mcp-auth'], fold: 'mcp-auth', where: 'host',
        ...(upcoming ? { state: 'upcoming' } : {}),
        title: unconfigured ? `Finish registering ${label}` : `Sign ${label} in`,
        lines: [unconfigured ? `It needs values for ${server.needsConfig!.join(', ')}.` : server.issue],
      }),
      since: '',
      href: toHash('mcp'),
      actions: [
        // No login action when it `needsConfig`: it can never connect, so a
        // sign-in button would be a button that cannot work. A third state, not
        // a variety of `needs-auth`.
        ...(unconfigured
          ? []
          : [
              {
                verb: 'login',
                label: 'Sign this server in',
                endpoint: `/api/mcp/${encodeURIComponent(server.id)}/login`,
                method: 'POST' as const,
                ...gatedBy('mcp', flags.allowMcp),
              },
            ]),
        { verb: 'refresh', label: 'Check again', endpoint: '/api/mcp/refresh', method: 'POST' },
        ...(server.toolsChanged
          ? [
              {
                verb: 'acknowledge',
                label: 'Acknowledge the tool change',
                endpoint: `/api/mcp/${encodeURIComponent(server.id)}/acknowledge`,
                method: 'POST' as const,
              },
            ]
          : []),
        ...parked.map((run) => ({
          verb: 'mcp-continue',
          label: `Continue ${run.slug} without these servers`,
          endpoint: runVerb(run.slug, 'mcp-continue'),
          method: 'POST' as const,
          ...gatedBy('run', flags.allowRun),
        })),
      ],
    });
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * lock
 * ------------------------------------------------------------------ */

/**
 * Debris, and only debris.
 *
 * An expired lock is debris by the clock. An UNEXPIRED lock is debris only when
 * the session registry says its own `session=` has ENDED — presence is
 * three-valued and an owner/time match is display, releasing nothing. A foreign
 * unexpired lock whose session is live or unknown is a queue to wait in, and
 * the scheduler already owns that wait; putting it in the inbox would ask a
 * person to break something that is working.
 */
/**
 * The planted entries a phase of `run` is parked on (#460) — or null. Only a
 * PARKED record counts: a phase that boarded again (any door's reset clears
 * the field) owes nothing.
 */
function plantedConfigOf(run: InboxRun, phase: number | null | undefined): NonNullable<InboxRunPhase['plantedConfig']> | null {
  if (phase == null) return null;
  const record = run.phases?.[String(phase)];
  return record?.status === 'parked' && record.plantedConfig?.length ? record.plantedConfig : null;
}

/** The run verb a planted-config item presses — `tree-config {phase, act}`. */
function treeConfigAction(
  run: InboxRun, phase: number, act: 'remove' | 'confirm', flags: InboxFacts['flags'],
): InboxAction {
  return {
    verb: `tree-config-${act}`,
    label: act === 'remove' ? 'Remove it and retry' : 'It is mine — retry',
    endpoint: runVerb(run.slug, 'tree-config'),
    method: 'POST',
    body: { phase, act },
    ...gatedBy('run', flags?.allowRun),
  };
}

/**
 * A phase parked because its session planted git configuration the console
 * will not run (steady-console phase 22, #460): ONE item per phase, naming
 * each entry's key, value and tree, with the two presses that board it again —
 * *Remove it and retry* (the entry unset from the file it stands in, read back
 * absent) and *It is mine — retry* (kept; the next attempt's baseline holds it).
 * The halt used to be a journal line and nothing else: the phase read
 * `running` and Your turn held no item, for 26 and 41 minutes.
 */
function treeConfigDrafts(facts: InboxFacts): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};
  for (const run of facts.runs ?? []) {
    if (run.resolved || run.status === 'finished') continue;
    for (const record of Object.values(run.phases ?? {})) {
      const phase = positivePhase(record?.phase);
      const planted = plantedConfigOf(run, phase);
      if (phase == null || !planted) continue;
      const keys = [...new Set(planted.map((p) => p.key))];
      const named = planted.map((p) => `\`${p.key}\` = \`${p.value.slice(0, 120)}\` in ${p.tree} (${p.file})`);
      out.push({
        kind: 'errand',
        severity: 'needs-you',
        subject: 'run-tree-config',
        slug: run.slug,
        phase,
        runId: run.id,
        title: `Phase ${phase}'s session planted \`${keys[0]}\`${keys.length > 1 ? ` and ${keys.length - 1} more` : ''}`.slice(0, 80),
        need: `Your word on git configuration the session wrote and the console will not run under: ${named.join('; ')}.`,
        how: 'Remove it and retry unsets it from the file it stands in and boards the phase again; '
          + 'It is mine — retry keeps it, and the next attempt is not stopped for it.',
        since: stableSince(run.halt?.at, run.updatedAt),
        href: phaseHref(run.slug, phase),
        actions: [
          treeConfigAction(run, phase, 'remove', flags),
          treeConfigAction(run, phase, 'confirm', flags),
        ],
      });
    }
  }
  return out;
}

/**
 * A phase halted `run-tree-locked` over an index.lock a person may move aside
 * (steady-console phase 45, #682): nothing holds it and it is older than this
 * console's boot. ONE item per phase, naming each lock, with the press that
 * renames it beside itself and boards the phase again (`tree-lock {phase}`).
 * A lock that fails either test is not offered: whether a person's git is
 * between writes is theirs to say, and the halt's own sentence says what to do.
 */
function treeLockDrafts(facts: InboxFacts): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};
  for (const run of facts.runs ?? []) {
    if (run.resolved || run.status === 'finished') continue;
    for (const record of Object.values(run.phases ?? {})) {
      const phase = positivePhase(record?.phase);
      if (phase == null || record?.halt?.kind !== 'run-tree-locked') continue;
      const movable = (record.treeLocks ?? []).filter((lock) => lock.movable);
      if (!movable.length) continue;
      out.push({
        kind: 'errand',
        severity: 'needs-you',
        subject: 'run-tree-locked',
        slug: run.slug,
        phase,
        runId: run.id,
        title: `Phase ${phase} is stopped on an index.lock nothing holds`.slice(0, 80),
        need: `Your word on ${movable.map((lock) => `\`${lock.path}\` (since ${lock.mtime})`).join('; ')}: no process holds it, `
          + "and it is older than this console's boot.",
        how: 'Move it aside renames it beside itself — nothing is deleted — and boards the phase again.',
        since: stableSince(undefined, run.updatedAt),
        href: phaseHref(run.slug, phase),
        actions: [{
          verb: 'tree-lock',
          label: 'Move it aside',
          endpoint: runVerb(run.slug, 'tree-lock'),
          method: 'POST',
          body: { phase },
          ...gatedBy('run', flags?.allowRun),
        }],
      });
    }
  }
  return out;
}

function lockDrafts(facts: InboxFacts): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};

  // Which locks something is actually queued behind — the difference between
  // "there is debris" and "there is debris and it is in the way".
  const inTheWay = new Set<string>();
  for (const entry of facts.queue?.entries ?? []) {
    for (const holder of entry.waitingOn ?? []) {
      if (holder.kind !== 'lock') continue;
      if (holder.slug && holder.phase != null) inTheWay.add(`${holder.slug}:${holder.phase}`);
    }
  }

  for (const lock of facts.locks ?? []) {
    const key = `${lock.slug}:${lock.phase}`;
    const ended = facts.lockPresence?.[key] === 'ended';
    if (!lock.expired && !ended) continue;
    const blocking = inTheWay.has(key);

    out.push({
      kind: 'lock',
      severity: blocking ? 'needs-you' : 'fyi',
      subject: lock.expired ? 'expired' : 'ended',
      slug: lock.slug,
      phase: lock.phase,
      title: `${lock.slug} phase ${lock.phase} — ${lock.expired ? 'expired lock' : 'lock with no session'}`,
      need: lock.expired
        ? `The lock ${lock.owner} took on this phase has outlived its lease.`
        : `${lock.owner} holds this phase and the session that took it has ended.`,
      how: blocking
        ? 'Release it — a lane is queued behind it and will board as soon as it goes.'
        : 'Release it when you are sure nothing is still working in that phase.',
      // For an expired lock the lease end IS the "waiting since": it is when
      // the claim stopped meaning anything, and it does not move.
      since: lock.expired ? stableSince(lock.leaseUntil) : '',
      href: phaseHref(lock.slug, lock.phase),
      actions: [
        {
          verb: 'release',
          label: 'Release the lock',
          endpoint: '/api/locks/release',
          method: 'POST',
          body: { slug: lock.slug, phase: lock.phase },
          ...gatedBy('writes', flags.allowWrites),
        },
      ],
    });
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * stall — nominally in flight, and not moving
 * ------------------------------------------------------------------ */

/**
 * The three verbs that answer a session which has stopped being work.
 *
 * `steer` sends a canned nudge rather than opening a compose box: the row is
 * read on a phone at the top of an inbox, and the useful thing to say to a
 * session that has produced nothing for half an hour is the same sentence
 * every time. Anything more specific is a conversation, and the run page is
 * where conversations happen.
 */
function stallActions(slug: string, phase: number, allowRun: boolean | undefined): InboxAction[] {
  return [
    {
      verb: 'steer',
      label: 'Nudge the session',
      endpoint: runVerb(slug, 'steer'),
      method: 'POST',
      body: {
        phase,
        instruction:
          'You have produced nothing for a while. Say in one line what you are waiting on, then either '
          + 'continue or declare an outcome with scripts/phase-outcome.sh. If a tool call is hung, abandon '
          + 'it and take another route.',
      },
      ...gatedBy('run', allowRun),
    },
    {
      verb: 'freeze',
      label: 'Freeze it where it stands',
      endpoint: runVerb(slug, 'freeze'),
      method: 'POST',
      body: { phase },
      ...gatedBy('run', allowRun),
    },
    {
      verb: 'stop',
      label: `Stop phase ${phase}`,
      endpoint: runVerb(slug, 'stop'),
      method: 'POST',
      body: { phase },
      ...gatedBy('run', allowRun),
    },
  ];
}

/** Whole minutes or whole hours, whichever reads as a sentence. */
function agoText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 90) return `${Math.max(1, minutes)} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} d`;
}

/** `slug:phase` (and `slug:phase:runId` when the entry names its run) of every live queue entry (#500). */
function queuedPhases(queue: InboxQueue | undefined): Set<string> {
  const out = new Set<string>();
  for (const entry of queue?.entries ?? []) {
    if (!entry?.slug || entry.phase == null) continue;
    out.add(entry.runId ? `${entry.slug}:${entry.phase}:${entry.runId}` : `${entry.slug}:${entry.phase}`);
  }
  return out;
}

/** Is this run's phase queued for admission — by its run when the entry names one, by its plan and phase when not? */
function isQueued(queued: ReadonlySet<string>, slug: string, phase: number, runId?: string): boolean {
  return queued.has(`${slug}:${phase}`) || (runId !== undefined && queued.has(`${slug}:${phase}:${runId}`));
}

/**
 * What a kept lane stands on, in a person's words, and its fingerprint
 * (steady-console phase 14, #475): each live job — pid, command, how long it
 * has run — or the uncommitted paths. The fingerprint is the fact itself
 * (each job's pid and start, the path count), so a *Keep waiting* stands
 * until a job ends or the paths change.
 */
export function keptLaneFact(
  keep: NonNullable<InboxRunPhase['keepsLane']>,
  now: number,
): { words: string; fingerprint: string } {
  const jobs = keep.jobs ?? [];
  const jobWords = jobs.slice(0, 3).map((job) => {
    const started = Date.parse(job.startedAt ?? keep.at);
    const age = Number.isFinite(started) ? `, running for ${agoText(now - started)}` : '';
    return `pid ${job.pid} — ${job.command.slice(0, 120)}${age}`;
  });
  const more = jobs.length > 3 ? ` and ${jobs.length - 3} more` : '';
  const parts = [
    jobs.length ? `Its own job ${jobs.length === 1 ? 'is' : 'are'} still running: ${jobWords.join('; ')}${more}.` : '',
    keep.paths ? `It left ${keep.paths} uncommitted path${keep.paths === 1 ? '' : 's'} of its own in the tree.` : '',
    !jobs.length && !keep.paths ? `It keeps its lane (${keep.reason}) since ${keep.at}.` : '',
  ].filter(Boolean);
  const fact = [...jobs.map((job) => `${job.pid}@${job.startedAt ?? ''}`).sort(), `paths:${keep.paths}`].join(',');
  return {
    words: parts.join(' '),
    fingerprint: createHash('sha256').update(fact).digest('hex').slice(0, 12),
  };
}

/**
 * The most overdue ref of one phase's watch (steady-console phase 18, #481) —
 * the rotation the watch clock keeps (`dueFor`): the declaration's refs, else
 * the record's, less the retired; a row due `ms` ago, or no row `ms` after the
 * declaration. A refused row is never due again and a landed one is re-offered,
 * not re-asked, so neither is overdue; a row with no clock is terminal.
 */
function overdueWatch(record: InboxRunPhase, now: number, ms: number): {
  ref: string; since: number; checkedAt: string | null; state: string | null; others: number;
} | null {
  if (!watchEligible({ status: record.status ?? '', ...(record.landing ? { landing: record.landing } : {}) })) return null;
  const declared = record.declared;
  const named = declared?.watch?.length ? declared.watch : record.watch ?? [];
  if (!named.length) return null;
  const retired = new Set(record.watchRetired ?? []);
  const rows = record.watchState?.refs ?? [];
  const found: { ref: string; since: number; checkedAt: string | null; state: string | null }[] = [];
  for (const target of pollableRefs([...named]).slice(0, MAX_WATCH_REFS)) {
    if (retired.has(target.ref)) continue;
    const row = rows.find((r) => r.ref === target.ref);
    let since: number;
    if (row) {
      if (row.state === 'refused' || row.state === 'landed' || typeof row.nextDueAt !== 'number') continue;
      since = row.nextDueAt;
    } else {
      since = Date.parse(declared?.at ?? '');
    }
    if (!Number.isFinite(since) || now - since < ms) continue;
    found.push({ ref: target.ref, since, checkedAt: row?.checkedAt ?? null, state: row?.state ?? null });
  }
  if (!found.length) return null;
  found.sort((a, b) => a.since - b.since);
  return { ...found[0]!, others: found.length - 1 };
}

/**
 * The five ways something is nominally in flight and not moving.
 *
 * The clocks are `STALL_META`'s and are longer than the runner's own detector
 * (`shared/attention-model.js` `STALL_DEFAULTS`), deliberately: the runner
 * notices at ten minutes and announces once, because a notification is cheap
 * and dismissable; the inbox is a list of things a person still owes an
 * answer to, and half an hour is where "it is thinking" stops being the likely
 * explanation.
 *
 * Four of the five have no live session at all — a lock nothing is releasing,
 * a park nothing resumed, a plan nobody has opened, a §Verification that will
 * not finish — so each carries the verb that actually answers IT rather than
 * the three that answer a running session.
 */
function stallDrafts(facts: InboxFacts, now: number): Draft[] {
  const out: Draft[] = [];
  const flags = facts.flags ?? {};
  const after = (kind: keyof typeof STALL_META): number => STALL_META[kind].afterMs;
  const older = (at: string | undefined, ms: number): number | null => {
    if (!at) return null;
    const started = Date.parse(at);
    if (!Number.isFinite(started)) return null;
    return now - started >= ms ? started : null;
  };
  // The phases with a live queue entry (steady-console phase 10, #500): the
  // entry IS the resume — the phase is admitted the moment what it waits
  // behind lets go, and the queue already says what that is — so a park whose
  // clock passed while it queues is not overdue, and nothing failed to arm.
  const queued = queuedPhases(facts.queue);

  for (const run of facts.runs ?? []) {
    if (run.resolved || run.status === 'finished') continue;
    const live = isLiveStatus(run.status);
    // A frozen lane is silent because the operator stopped it. Every row below
    // is a silence detector, so none of them may speak for one.
    const frozen = frozenPhases(run);
    for (const record of Object.values(run.phases ?? {})) {
      if (!record || !positivePhase(record.phase)) continue;
      if (frozen.has(record.phase)) continue;
      const phase = record.phase;
      const common = { slug: run.slug, phase, runId: run.id, href: phaseHref(run.slug, phase) };

      // 1. Silent. The runner's own signal is the trigger and its `since` is
      //    the clock, so the row and the push cannot disagree about when the
      //    silence began; the longer floor is applied here.
      // A silent lane whose last output read as a person's turn (control-tower
      // phase 44) is raised at the runner's own clock, not the inbox's longer
      // floor: it is waiting on a person, not thinking.
      // Once a person converted it, the human-step row is the ask; the
      // suspicion stands down and this reads as any other silence.
      const converted = (facts.humanSteps ?? []).some((step) => step.birth === 'console'
        && step.slug === run.slug && step.phase === phase && step.runId === run.id);
      // The runner's episode is the clock only while it is THIS attempt's and
      // the lane has not spoken since it began (steady-console phase 23, N-14):
      // an episode an earlier attempt left on the record, or one the lane's own
      // output has outlived, is no silence — the row measures from the last
      // output alone ("P22 silent for 8 h" while P22 ran again since 07:40Z).
      const episode = record.stall?.signal === 'silent' && silentEpisodeHolds(record.stall.since, record.liveness) ? record.stall : null;
      const suspected = !converted && live && record.status === 'running' && episode ? episode.suspectedStep : undefined;
      // A lane held on a person's card is not silent (steady-console phase 15,
      // N-37): the card itself is the ask, with its own row and its own clock.
      const onPerson = record.liveness?.silence?.kind === 'awaiting-person';
      const silentSince = live && record.status === 'running' && !onPerson
        ? older(episode ? episode.since : record.liveness?.lastOutputAt,
          suspected ? 0 : after('session-silent'))
        : null;
      if (silentSince !== null && suspected) {
        const label = KIND_META[suspected.kind as keyof typeof KIND_META]?.label.toLowerCase() ?? "a person's turn";
        out.push({
          kind: 'stall',
          severity: 'needs-you',
          subject: 'session-silent',
          ...common,
          title: `${run.slug} phase ${phase} — silent for ${agoText(now - silentSince)}, and it looks like your turn`,
          need: `The session went quiet after its last output named a link and said "${suspected.words}": `
            + `${suspected.url}. It reads as "${label}" — something only a person can finish.`,
          how: "Make it a person's turn to get the step with its link, reminders and I did it — the console never "
            + 'opens or converts it by itself. Or nudge, freeze or stop the lane as for any silence.',
          since: new Date(silentSince).toISOString(),
          humanStep: humanStepView({
            kind: suspected.kind, title: `Finish what phase ${phase}'s session is waiting on`, where: suspected.where,
            state: 'declared', suspected: true, openUrl: suspected.url,
            lines: [`The session went silent after saying: "${suspected.words}".`],
          }),
          actions: [
            {
              verb: 'convert-step',
              label: "Make it a person's turn",
              endpoint: '/api/human-steps/suspected',
              method: 'POST',
              body: { slug: run.slug, phase },
            },
            ...stallActions(run.slug, phase, flags.allowRun),
          ],
        });
      } else if (silentSince !== null) {
        // WHAT it is quiet inside (control-tower phase 95, #138): the open
        // call's own command, else the last one it ran.
        const tool = record.liveness?.openTool;
        const last = tool ? undefined : record.liveness?.lastCall;
        const open = tool ? `${tool.name}${tool.summary ? ` — \`${tool.summary.slice(0, 160)}\`` : ''}` : undefined;
        out.push({
          kind: 'stall',
          severity: STALL_META['session-silent'].severity,
          subject: 'session-silent',
          ...common,
          title: `${run.slug} phase ${phase} — silent for ${agoText(now - silentSince)}`,
          need: `The session is still running and still spending, and it has produced nothing for ${agoText(now - silentSince)}.`
            + (open ? ` Its oldest open tool call is ${open}.` : '')
            + (last ? ` Nothing is open; its last call was ${last.tool}${last.summary ? ` \`${last.summary.slice(0, 160)}\`` : ''}.` : ''),
          how: 'Nudge it, freeze it where it stands, or stop this lane. Nothing else is blocked on it — '
            + 'the rest of the run carries on either way.',
          since: new Date(silentSince).toISOString(),
          actions: stallActions(run.slug, phase, flags.allowRun),
        });
      }

      // 1b. Retrying. Same trigger shape as `silent` — the runner's own signal
      //     and its `since` — and a separate row because the remedy is not the
      //     same: nudging a session that cannot reach the API does nothing.
      //     The console's live wall has already applied the run's `onLimit` by
      //     the time this row exists, so it is here BECAUSE that found nowhere
      //     to move the run to.
      const retryingSince = live && record.status === 'running' && record.stall?.signal === 'retrying'
        ? older(record.stall.since, after('session-retrying'))
        : null;
      if (retryingSince !== null) {
        out.push({
          kind: 'stall',
          severity: STALL_META['session-retrying'].severity,
          subject: 'session-retrying',
          ...common,
          title: `${run.slug} phase ${phase} — retrying for ${agoText(now - retryingSince)}`,
          need: `The session is pinned inside the CLI's own retry watchdog — alive, spending, and unable `
            + `to reach the API for ${agoText(now - retryingSince)}.`
            + (record.stall?.detail ? ` ${record.stall.detail}.` : ''),
          how: "The run's on-limit policy has already looked for an account with headroom and found "
            + 'none, so nudging it will not help — it cannot reach the API. Freeze it to hold the '
            + 'session until the window reopens, stop the lane to release its phase lock, or move the '
            + 'run onto another signed-in account from the run page (that one needs a target this row '
            + 'cannot choose for you).',
          since: new Date(retryingSince).toISOString(),
          actions: [
            {
              verb: 'freeze',
              label: 'Hold it until the window reopens',
              endpoint: runVerb(run.slug, 'freeze'),
              method: 'POST',
              body: { phase },
              ...gatedBy('run', flags.allowRun),
            },
            {
              verb: 'stop',
              label: `Stop phase ${phase}`,
              endpoint: runVerb(run.slug, 'stop'),
              method: 'POST',
              body: { phase },
              ...gatedBy('run', flags.allowRun),
            },
          ],
        });
      }

      // 2. Queued behind somebody else's lock. Half the runner's own two-hour
      //    cap: past that the wait becomes a halt with a card of its own, so
      //    this one has to arrive while it is still a queue.
      const queuedSince = live ? older(record.lockWaitSince, after('queued-behind-lock')) : null;
      // Who the lane recorded it queued behind, split at the one line that
      // matters: a holder of THIS run is a sibling lane pipelining through a
      // shared scope — the design working, not a stall (seen live: phase 10
      // flagged "another owner's lock" for 88 minutes of waiting on its own
      // run's phase 9). The owner spelling is the scheduler's
      // `autopilotOwner` contract. Absent holders (a record from before the
      // field, or a restart mid-wait) keep the old anonymous row.
      const waitingOn = record.waitingOn ?? null;
      const foreignHolders = waitingOn
        ? waitingOn.filter((holder) => holder.owner !== `autopilot/${run.id}`)
        : null;
      if (queuedSince !== null && !(foreignHolders && foreignHolders.length === 0)) {
        const holder = foreignHolders?.[0] ?? null;
        out.push({
          kind: 'stall',
          severity: STALL_META['queued-behind-lock'].severity,
          subject: 'queued-behind-lock',
          ...common,
          title: holder
            ? `${run.slug} phase ${phase} — queued behind ${holder.slug}`
              + `${holder.phase == null ? '' : ` phase ${holder.phase}`} for ${agoText(now - queuedSince)}`
            : `${run.slug} phase ${phase} — queued behind a lock for ${agoText(now - queuedSince)}`,
          need: holder
            ? `This lane has been waiting on ${holder.owner}'s claim. It is not failing; it is in a queue.`
            : "This lane has been waiting on another owner's phase lock. It is not failing; it is in a queue.",
          how: 'Release the lock if the session that took it is gone, or stop this lane and let the run '
            + 'spend its parallelism somewhere else.',
          since: new Date(queuedSince).toISOString(),
          actions: [
            {
              verb: 'release',
              label: 'Release the lock',
              endpoint: '/api/locks/release',
              method: 'POST',
              // The BLOCKING claim when the lane recorded who holds it — the
              // old body released this lane's own phase, a lock nobody held.
              body: holder && holder.phase != null
                ? { slug: holder.slug, phase: holder.phase }
                : { slug: run.slug, phase },
              ...gatedBy('writes', flags.allowWrites),
            },
            {
              verb: 'stop',
              label: `Stop phase ${phase}`,
              endpoint: runVerb(run.slug, 'stop'),
              method: 'POST',
              body: { phase },
              ...gatedBy('run', flags.allowRun),
            },
          ],
        });
      }

      // 3. A park whose resume never fired. The waiting was fine; the ARMING
      //    is what failed, which is why the remedy is Recover and not patience.
      //    A phase queued for admission was resumed — it waits its turn (#500).
      const overdue = record.status === 'waiting' && !isQueued(queued, run.slug, phase, run.id)
        ? older(record.parkedUntil, after('park-overdue'))
        : null;
      if (overdue !== null) {
        out.push({
          kind: 'stall',
          severity: STALL_META['park-overdue'].severity,
          subject: 'park-overdue',
          ...common,
          title: `${run.slug} phase ${phase} — ${agoText(now - overdue)} past its own resume time`,
          need: `This phase parked until ${new Date(overdue).toLocaleString()} and nothing resumed it.`
            + (record.parkReason ? ` It said it was waiting on: ${record.parkReason}` : ''),
          how: 'Recover & continue re-reads the board and re-arms the resume. If the external work it '
            + 'was waiting on is genuinely still going, the phase re-files its wait by itself.',
          since: new Date(overdue).toISOString(),
          actions: [
            {
              verb: 'recover',
              label: 'Recover & continue',
              endpoint: runVerb(run.slug, 'recover'),
              method: 'POST',
              body: { runId: run.id },
              ...gatedBy('run', flags.allowRun),
            },
          ],
        });
      }

      // 3b. A watch whose asking stopped (steady-console phase 18, #481): a ref
      //     of a watch-eligible phase ten minutes past its row's `nextDueAt`,
      //     or with no row ten minutes after the declaration that named it.
      //     The wait may be fine; a ref nobody asks can land and wake nothing.
      //     ONE item per phase, naming the most overdue ref and when it was
      //     last asked; Check now asks every ref of the phase at once. A fleet
      //     hold on the plan asks nothing by design, so nothing is overdue.
      const stale = (facts.holdsPlan ? facts.holdsPlan(run.slug) : holdBinds(facts.fleetHold, run.slug)) ? null : overdueWatch(record, now, after('watch-overdue'));
      if (stale) {
        const more = stale.others ? ` (and ${stale.others} more of its refs)` : '';
        out.push({
          kind: 'stall',
          severity: STALL_META['watch-overdue'].severity,
          subject: 'watch-overdue',
          ...common,
          // The ref in words, never its scheme (`proofWords`): a card a
          // person reads says what is waited for, not `cmd:…`.
          title: `${run.slug} phase ${phase} — a check of what it waits for is ${agoText(now - stale.since)} overdue`,
          need: `It waits until ${proofWords(stale.ref)}. `
            + (stale.checkedAt
              ? `The console last checked at ${instantWords(stale.checkedAt) ?? stale.checkedAt} (it read `
                + `${stale.state ?? 'nothing'}) and was due to check again ${agoText(now - stale.since)} ago${more}.`
              : `It was declared ${agoText(now - stale.since)} ago and the console has not checked it yet${more}.`)
            + ' Until something checks, a landing wakes nothing.',
          how: 'Check now asks every ref this phase waits on and resumes it on a landing. If the item comes back, '
            + 'the console\'s watch clock has stopped — restart the console.',
          since: new Date(stale.since).toISOString(),
          actions: [
            {
              verb: 'recheck',
              label: 'Check now',
              endpoint: runVerb(run.slug, 'recheck'),
              method: 'POST',
              body: { phase },
              ...gatedBy('run', flags.allowRun),
            },
          ],
        });
      }

      // 4. A kept lane past its holder's wait budget (steady-console phase 14,
      //    #475). The keep holds every sibling off its tree for as long as its
      //    fact stands — the phase's own job still running, or its uncommitted
      //    paths — and once the budget that bounds the phase's wait has ended,
      //    nothing bounds the keep. ONE item per keep, raised at once; Keep
      //    waiting settles it until the fact changes (its fingerprint), and
      //    Release the lane lets the siblings board (the lane verb `unkeep`).
      const keep = record.keepsLane;
      const budgetEnd = keep && (KEEPER_STATUSES as readonly string[]).includes(record.status ?? '')
        ? waitBudgetEndOf(record as Parameters<typeof waitBudgetEndOf>[0])
        : null;
      if (keep && budgetEnd !== null && now - budgetEnd >= after('lane-kept-overdue')) {
        const fact = keptLaneFact(keep, now);
        const release: InboxAction = {
          verb: 'unkeep',
          label: 'Release the lane',
          endpoint: '/api/lane/unkeep',
          method: 'POST',
          body: { slug: run.slug, phase },
          ...gatedBy('run', flags.allowRun),
        };
        out.push({
          kind: 'stall',
          severity: STALL_META['lane-kept-overdue'].severity,
          subject: 'lane-kept-overdue',
          ...common,
          title: `${run.slug} phase ${phase} keeps its lane past its wait budget`,
          need: `${fact.words} Its wait budget ended ${agoText(now - budgetEnd)} ago, and the keep still holds `
            + `every sibling of this run off ${keep.tree ? keep.tree : 'its tree'}.`,
          how: 'Keep waiting if that is still the phase\'s own work and worth the wait — this is asked again only '
            + 'when it changes. Release the lane to let the siblings board in the tree now; the phase itself '
            + 'waits on as before.',
          since: new Date(budgetEnd).toISOString(),
          fingerprint: fact.fingerprint,
          actions: [release],
          options: [
            ackOption('keep-waiting', 'Keep waiting',
              'Nothing moves: the keep stands and its siblings wait. Asked again when the job ends, or the paths change.'),
            optionOfAction(release,
              'The keep goes: the siblings board in the tree on the next pass, and the phase waits on its own clock as before.'),
          ],
        });
      }

      // 5. A verdict's §Verification command running long (steady-console
      //    phase 18, #476) — read from the lane entry, on the COMMAND's own
      //    clock against its OWN limit: a seat it waited for is not time it
      //    ran, and a suite the plan gave 90 minutes is not hanging at 15.
      //    Only the verdict's pass, and only once the command's process is
      //    up: a baseline, a wrap-up gate and a queued line end on their own
      //    clocks and decide nothing a person can change. News (`fyi`) first;
      //    a person's only once the limit has passed and the console's own
      //    cut is overdue, with `since` at the limit's end, so an earlier
      //    *Leave it running* does not hide it. Where the command waits on a
      //    clock outside this machine it is the runtime half of lint F16.
      // Gated on the RUN being live, like `silent` and `queued-behind-lock`:
      // a halted run's record can still read `verifying` — that is what it
      // was doing when it stopped — and nothing is running then.
      const lane = live && record.status === 'verifying' ? run.verifying?.[String(phase)] : undefined;
      const hang = lane ? verifyHangOf(lane, now) : null;
      if (lane && hang) {
        const command = lane.command.length > 80 ? `${lane.command.slice(0, 79)}…` : lane.command;
        const limit = hang.limitMs != null ? limitText(hang.limitMs) : null;
        const cancel: InboxAction = {
          verb: 'stop',
          label: 'Cancel this verification',
          endpoint: runVerb(run.slug, 'stop'),
          method: 'POST',
          body: { phase },
          ...gatedBy('run', flags.allowRun),
        };
        const source = lane.limitSource ? LIMIT_SOURCE_WORDS[lane.limitSource] : null;
        const ran = `\`${command}\` (pid ${lane.pid}) has run ${agoText(hang.ranMs)}`;
        const of = limit ? ` — its limit is ${limit}${source ? `, ${source}` : ''}` : '';
        const waits = lane.externalWait
          ? ` It waits on a clock outside this machine (${lane.externalWait}), which no limit makes shorter.`
          : ' It is a command on this machine.';
        const overdue = hang.severity === 'needs-you'
          ? ` Its limit ended ${agoText(now - hang.since)} ago, and the console's own cut has not ended it.`
          : '';
        out.push({
          kind: 'stall',
          severity: hang.severity,
          subject: 'verify-hanging',
          ...common,
          title: hang.severity === 'needs-you'
            ? `${run.slug} phase ${phase} — a verification command is past its ${limit ?? 'limit'}`
            : `${run.slug} phase ${phase} — a verification command has run ${agoText(hang.ranMs)}`,
          need: `${ran}${of}.${waits}${overdue}`,
          how: lane.externalWait
            ? 'Cancel this verification, then split the wait out of §Verification behind a Gate-check so the '
              + 'phase can finish and the wait can be declared (F16 warns about this at plan time).'
            : 'Leave it running if it is a slow suite: the console cuts it at its limit and says so. Cancel this '
              + 'verification to end it now — the phase parks unverified, not red and not charged, and Re-check '
              + 'runs it again.',
          since: new Date(hang.since).toISOString(),
          actions: [cancel],
          options: [
            ackOption('leave-running', 'Leave it running',
              'Nothing moves: the command runs on, and the console still cuts it at its limit. Asked again for '
                + 'its next command, or once its limit has passed.'),
            optionOfAction(cancel,
              'The command is ended through the kill ladder, and the phase parks unverified — not red, not '
                + 'charged. Re-check runs its §Verification again.'),
          ],
        });
      }

      // 5b. A plan lint the engine killed at its limit (steady-console phase
      //     48, #685). The phase's verification passed and it waits on the
      //     post-finish lint, which the console asks once more when the
      //     machine's load falls under the guard. News, raised at once: the
      //     retry is the console's own, and this item is what keeps the wait
      //     from being a bare `verifying`. Gated on the live run, as above.
      const held = live && record.status === 'verifying' ? record.lintHeld : undefined;
      if (held) {
        const ran = held.ms != null ? `${Math.round(held.ms / 1000)} s` : 'its limit';
        out.push({
          kind: 'stall',
          severity: STALL_META['lint-unfinished'].severity,
          subject: 'lint-unfinished',
          ...common,
          title: `${run.slug} phase ${phase} — the plan lint could not finish in ${ran} at load ${held.load}`,
          need: `Its verification passed. The plan lint (\`validate.sh ${run.slug}\`) was cut at the engine's ceiling, `
            + `which grows with the load — ${held.load} on ${held.cores} cores — and the phase reads verifying until it answers.`,
          how: 'Nothing to do: the console asks the lint once more when the machine\'s load falls under the guard, and the '
            + 'phase finishes on that answer — or, cut again, finishes unlinted and says so. A lighter machine brings the '
            + 'retry sooner.',
          since: held.at,
          actions: [],
        });
      }
    }

    // 6. Undriven (control-tower phase 79, #114): the board reads the phase in
    //    progress or stuck, and nothing of this live run drives it. The drive
    //    tick stamps the record; `undrivenPhases` is the one reader and answers
    //    only for a live run — a stopped run asks through its halt. The clock
    //    is the episode's, except for a ladder that DEFERRED the phase to the
    //    healer: the healer climbs only a stopped run, so no amount of waiting
    //    changes that, and the row is raised at once.
    for (const row of undrivenPhases(run)) {
      if (frozen.has(row.phase)) continue;
      const since = older(row.since, row.deferred ? 0 : after('undriven'));
      if (since === null) continue;
      const phase = row.phase;
      const next = row.deferred?.next ?? null;
      out.push({
        kind: 'stall',
        severity: STALL_META.undriven.severity,
        subject: 'undriven',
        slug: run.slug, phase, runId: run.id, href: phaseHref(run.slug, phase),
        title: `${run.slug} phase ${phase} — ${row.board} on the board, nothing driving it for ${agoText(now - since)}`,
        need: `The board reads phase ${phase} ${row.board}, and no lane, queue entry, park or errand of this run `
          + `is working on it. ${row.why}`
          + (next
            ? ` The ladder deferred it: its next rung, "${rungLabel(next, undefined, row.deferred?.situation)}" `
              + `(${next}), belongs to the healer, which climbs only a stopped run.`
            : ''),
        how: 'Retry boards it now. If it should not run, stop the run or settle the phase on its plan.',
        // The stamp's own words, so the row and the record never disagree about
        // when the episode began.
        since: row.since,
        actions: [
          {
            verb: 'retry',
            label: `Retry phase ${phase}`,
            endpoint: runVerb(run.slug, 'retry'),
            method: 'POST',
            body: { phase },
            ...gatedBy('run', flags.allowRun),
          },
        ],
      });
    }
  }

  // 4. A plan nobody has touched in a week that still has startable work.
  //    Taken whole from the Insights computation rather than re-derived: two
  //    definitions of "idle" would drift the first time one of them learned
  //    about a new kind of activity.
  const closed = new Set((facts.plans ?? []).filter((plan) => plan.closed).map((plan) => plan.slug));
  for (const idle of facts.stalledPlans ?? []) {
    if (closed.has(idle.slug)) continue;
    const plan = (facts.plans ?? []).find((p) => p.slug === idle.slug);
    out.push({
      kind: 'stall',
      severity: STALL_META['plan-idle'].severity,
      subject: 'plan-idle',
      slug: idle.slug,
      title: `${idle.slug} — ${idle.days} days idle with ${idle.ready.length} phase${idle.ready.length === 1 ? '' : 's'} ready`,
      need: `Nothing has touched this plan for ${idle.days} days, and phase`
        + `${idle.ready.length === 1 ? ` ${idle.ready[0]} is` : `s ${idle.ready.join(', ')} are`} startable.`,
      how: 'Start a run, pick the work up by hand, or close the plan if it is not happening — a plan that '
        + 'is not being worked reports no progress, which is the honest thing for it to say.',
      // The plan's own last write. Stable between polls and it moves exactly
      // when the plan does, which is the only moment this ask is new again.
      since: stableSince(plan?.updatedAt),
      href: planHref(idle.slug, 'phases'),
      actions: [],
    });
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * ruling — a decision worth remembering
 * ------------------------------------------------------------------ */

/**
 * How far back a ruling is still worth a row.
 *
 * A ruling is never resolved and never goes away — the ledger is the record —
 * so without a window every decision a plan ever made would be a row forever.
 * Two weeks is the span over which "somebody should see this happened" is
 * still true; after that it is history, and history is read on the run page.
 */
const RULING_INBOX_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * One `fyi` row per PHASE with recent rulings — and one row per KEYED ruling.
 *
 * `fyi` and not `needs-you`, because nothing is waiting: a ruling has already
 * been acted on by the session that recorded it. The folded row exists so the
 * decision is SEEN once — acknowledging it is the whole interaction, which is
 * why it carries no action of its own beyond the inbox's own ack.
 *
 * A ruling that names its decision key (`phase-outcome.sh … ruling --needs
 * <key>`) is different: it is an answer somebody could keep. It gets its own
 * row, keyed by the ruling id so the ledger's ack (which `--remember` and the
 * route both append) is the row's ack, with two actions — remember it for the
 * plan (a `## Decisions` row, source `ruling`) and, when its words are an
 * answer this console can hold for the key, remember it on this console
 * (`policy.<key>`). Both go through `POST /api/run/<slug>/rulings/<id>/remember`.
 */
function rulingDrafts(facts: InboxFacts, now: number): Draft[] {
  const closed = new Set((facts.plans ?? []).filter((plan) => plan.closed).map((plan) => plan.slug));
  const out: Draft[] = [];
  /**
   * ONE row per phase, not one per ruling.
   *
   * A ruling is a note to a future reader, and a phase that thought carefully
   * writes several. Rendered one-per-ruling they were forty `fyi` rows on a
   * single plan — measured — and the operator's answer to forty rows is to stop
   * reading the list, which costs them the `needs-you` band underneath. The
   * phase is the unit somebody actually navigates to, so it is the unit that
   * asks: the newest ruling is the title, the rest are counted, and the phase
   * page has all of them.
   */
  const byPhase = new Map<string, { slug: string; phase: number; rulings: NonNullable<InboxFacts['rulings']>[number][] }>();

  for (const ruling of facts.rulings ?? []) {
    if (!ruling?.slug || closed.has(ruling.slug)) continue;
    const at = Date.parse(ruling.at);
    if (!Number.isFinite(at) || now - at > RULING_INBOX_WINDOW_MS) continue;
    const phase = positivePhase(ruling.phase);
    if (phase == null) continue;
    if (ruling.decisionKey && ruling.id) {
      out.push(keyedRulingDraft(ruling, phase, facts));
      continue;
    }
    const key = `${ruling.slug}:${phase}`;
    const slot = byPhase.get(key) ?? { slug: ruling.slug, phase, rulings: [] };
    slot.rulings.push(ruling);
    byPhase.set(key, slot);
  }

  for (const { slug, phase, rulings } of byPhase.values()) {
    // Newest first: the title names the most recent decision, which is the one
    // a reader is most likely to be reading about.
    const sorted = [...rulings].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const newest = sorted[0]!;
    const rest = sorted.length - 1;
    const label = rulingLabel(newest);
    out.push({
      kind: 'ruling',
      severity: 'fyi',
      // The phase, not a ruling id: the row IS the phase's rulings, and an id
      // that moved to the next ruling would shed the ack every time a session
      // recorded one. "There is something new here" is carried by `since`,
      // which advances past the old ack by the standing `ackFor` rule.
      subject: 'rulings',
      slug,
      phase,
      title: rest > 0
        ? `${slug} phase ${phase} — ${label} and ${rest} more ruling${rest === 1 ? '' : 's'}`
        : `${slug} phase ${phase} — ${label}`,
      need: newest.what,
      how: newest.why
        ? `Why: ${newest.why}${newest.costIfWrong ? ` · If it was wrong: ${newest.costIfWrong}` : ''}`
        : newest.costIfWrong
          ? `If it was wrong: ${newest.costIfWrong}`
          : 'Nothing is waiting on you. Acknowledge it to take it off the list; it stays in the ledger either way.',
      since: new Date(Date.parse(newest.at)).toISOString(),
      href: phaseHref(slug, phase),
      actions: [],
    });
  }
  return out;
}

/** Where a person sets a console-level answer by hand when the row cannot offer it. */
const POLICY_SETTINGS_POINTER = 'to answer it on every plan, set the key under Settings ▸ Automation ▸ Policy answers';

/**
 * What the row calls a ruling — and, for a deferral, WHO it was left for.
 *
 * `Deferral` on its own says a session left something behind; it does not say
 * the thing is waiting for phase 7, which is the only half an operator can act
 * on. The addressee is the whole point of the kind, so it belongs in the title
 * rather than three clicks away. A deferral written before `--for` existed
 * still reads — it just says less.
 */
function rulingLabel(ruling: { kind: string; for?: string }): string {
  const label = RULING_KIND_LABELS[ruling.kind as keyof typeof RULING_KIND_LABELS] ?? 'Ruling';
  if (ruling.kind !== 'deferral' || !ruling.for) return label;
  if (ruling.for === 'next') return 'Deferred to the next phase';
  if (ruling.for === 'all') return 'Deferred to every later phase';
  return `Deferred to phase ${ruling.for}`;
}

function keyedRulingDraft(
  ruling: NonNullable<InboxFacts['rulings']>[number],
  phase: number,
  facts: InboxFacts,
): Draft {
  const key = String(ruling.decisionKey);
  const label = rulingLabel(ruling);
  const endpoint = runVerb(ruling.slug, `rulings/${encodeURIComponent(ruling.id)}/remember`);
  // A relayed answer (phase 14): the one thing worth remembering is the answer
  // itself, as a relay rule — never a `## Decisions` row, whose value is a
  // policy word, and never a console policy answer.
  if (ruling.relay) {
    return {
      kind: 'ruling',
      severity: 'fyi',
      subject: ruling.id,
      slug: ruling.slug,
      phase,
      title: `${ruling.slug} phase ${phase} — a question answered by ${ruling.relay.answeredBy === 'human' ? 'a person' : 'the relay'}`,
      need: ruling.what,
      how: `${ruling.why ? `Why: ${ruling.why} · ` : ''}Remember it to answer "${ruling.relay.answer}" to this question on every run from now on.`,
      since: new Date(Date.parse(ruling.at)).toISOString(),
      href: phaseHref(ruling.slug, phase),
      actions: [{ verb: 'remember-rule', label: 'Remember as a relay rule', endpoint, method: 'POST', body: { scope: 'rule' } }],
    };
  }
  // `global` only when the ruling's own words are an answer the console can
  // hold for the key: a prose ruling on `qa.exhausted` cannot become a
  // `policy.qa.exhausted` word, and an action that would be refused on
  // arrival is a button that lies.
  const holdable = (DECISION_KEYS as readonly string[]).includes(key) && isAnswerWord(key as DecisionKey, ruling.what);
  const actions: InboxAction[] = [
    {
      verb: 'remember-plan',
      label: 'Remember for this plan',
      endpoint,
      method: 'POST',
      body: { scope: 'plan' },
      ...gatedBy('writes', facts.flags?.allowWrites),
    },
    ...(holdable ? [{
      verb: 'remember-global',
      label: 'Remember on this console',
      endpoint,
      method: 'POST',
      body: { scope: 'global' },
    } satisfies InboxAction] : []),
  ];
  const because = [
    ruling.why ? `Why: ${ruling.why}` : '',
    ruling.costIfWrong ? `If it was wrong: ${ruling.costIfWrong}` : '',
    holdable ? '' : POLICY_SETTINGS_POINTER,
  ].filter(Boolean).join(' · ');
  return {
    kind: 'ruling',
    severity: 'fyi',
    // The ruling id, not the phase: the ledger's ack line names this id, and
    // `--remember` / the route append one — so remembering it is what takes
    // the row off the list, on every clone that reads the ledger.
    subject: ruling.id,
    slug: ruling.slug,
    phase,
    title: `${ruling.slug} phase ${phase} — ${label} · ${key}`,
    need: ruling.what,
    how: because || `A ruling on \`${key}\`. Remember it for the plan, or acknowledge it — it stays in the ledger either way.`,
    since: new Date(Date.parse(ruling.at)).toISOString(),
    href: phaseHref(ruling.slug, phase),
    actions,
  };
}

/* ------------------------------------------------------------------ *
 * policy — what the console decided by itself (zero-touch phase 19)
 * ------------------------------------------------------------------ */

/** One answer the policy table gave in a run's name — a `phase.policy-answered` line, or the run's fingerprint of one. */
export type InboxPolicyAnswer = {
  slug: string;
  runId?: string;
  phase: number;
  decisionKey: string;
  answer: string;
  source: string;
  situation?: string;
  label?: string;
  at: string;
};

/** Where an answer came from, in words a row can say (`POLICY_SOURCES`). */
const POLICY_SOURCE_WORDS: Readonly<Record<string, string>> = {
  run: 'the run’s own start answer',
  plan: 'the plan’s `## Decisions` row',
  console: 'this console’s policy answers',
  default: 'the shipped default',
};

/**
 * One `fyi` row per phase and decision key: the newest answer the policy table
 * gave there, inside the same two-week window as a ruling.
 *
 * `fyi`, because nothing is waiting — the console already acted. What the row is
 * for is the other half of "zero touch": a person must be able to SEE the console
 * deciding in their name, what it decided, by whose word, and what the shipped
 * default would have said, so an answer they disagree with is one they can
 * change (Settings ▸ Automation ▸ Policy answers, or the plan's `## Decisions`).
 * One row per key rather than per line, for the rulings' reason: a phase that
 * waived QA three times is one decision, seen once.
 */
function policyDrafts(facts: InboxFacts, now: number): Draft[] {
  const closed = new Set((facts.plans ?? []).filter((plan) => plan.closed).map((plan) => plan.slug));
  const newest = new Map<string, InboxPolicyAnswer & { phase: number }>();
  for (const answer of facts.policyAnswers ?? []) {
    if (!answer?.slug || !answer.decisionKey || closed.has(answer.slug)) continue;
    const at = Date.parse(answer.at);
    if (!Number.isFinite(at) || now - at > RULING_INBOX_WINDOW_MS) continue;
    const phase = positivePhase(answer.phase);
    if (phase == null) continue;
    const key = `${answer.slug}:${phase}:${answer.decisionKey}`;
    const held = newest.get(key);
    if (!held || Date.parse(held.at) < at) newest.set(key, { ...answer, phase });
  }
  return [...newest.values()].map((answer) => {
    const shipped = (POLICY_DEFAULTS as Readonly<Record<string, unknown>>)[answer.decisionKey];
    const shippedWord = shipped == null ? 'none' : typeof shipped === 'string' ? shipped : JSON.stringify(shipped);
    const from = POLICY_SOURCE_WORDS[answer.source] ?? (answer.source || 'an unnamed source');
    return {
      kind: 'policy',
      severity: 'fyi',
      // The key, not the run: one decision per phase, whichever run met it last —
      // a newer answer moves `since`, which is what re-raises an acknowledged row.
      subject: answer.decisionKey,
      slug: answer.slug,
      phase: answer.phase,
      title: `${answer.slug} phase ${answer.phase} — Policy answered · ${answer.decisionKey}`,
      need:
        `The console answered "${answer.answer}" by ${from}${answer.label ? ` (${answer.label})` : ''}`
        + ' — nobody was asked.',
      how:
        `Shipped default for \`${answer.decisionKey}\`: ${shippedWord}. To answer differently, set it under `
        + 'Settings ▸ Automation ▸ Policy answers, or in the plan’s `## Decisions` table.',
      since: new Date(Date.parse(answer.at)).toISOString(),
      href: phaseHref(answer.slug, answer.phase),
      actions: [],
    } satisfies Draft;
  });
}

/* ------------------------------------------------------------------ *
 * health — the console's own
 * ------------------------------------------------------------------ */

/** What an environment issue is called, in words that are not its enum member. */
const ENV_TITLES: Record<string, string> = {
  'path-missing-dir': 'The console PATH names a directory that is gone',
  'path-foreign-home': 'The console PATH points into another account’s home',
  'push-broken': 'Push notifications cannot be delivered',
};

/** How long a change to the owner keys stays in the bell. */
const OWNER_KEY_BELL_MS = 7 * 24 * 60 * 60_000;

function healthDrafts(facts: InboxFacts): Draft[] {
  const out: Draft[] = [];
  const settings = toHash(routeFor('health'));

  for (const issue of facts.environment ?? []) {
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: issue.kind,
      title: issue.title ?? ENV_TITLES[issue.kind] ?? issue.kind,
      need: issue.detail,
      // Every EnvIssue already carries its own errand sentence. Rewriting it
      // here would be a second copy of an instruction that is version-specific.
      how: issue.fix,
      since: '',
      href: settings,
      actions: [],
    });
  }

  // A change to the owner keys (control-tower phase 148, EC2): every one is in
  // the bell for a week, because a key nobody meant to enrol is the one thing
  // a person must be able to see — fyi, since the console already acted.
  for (const change of facts.ownerKeys ?? []) {
    const at = Date.parse(change.at);
    if (!Number.isFinite(at) || Date.now() - at > OWNER_KEY_BELL_MS) continue;
    out.push({
      kind: 'health',
      severity: 'fyi',
      subject: `owner-key:${change.change}:${change.keyId.slice(0, 16)}:${change.at}`,
      title: change.change === 'enrolled' ? `An owner key was enrolled — ${change.label}` : `An owner key was removed — ${change.label}`,
      need: change.change === 'enrolled'
        ? `${change.label} can press as this console's owner (enrolled by ${change.by}).`
        : `${change.label} no longer presses as this console's owner (removed by ${change.by}).`,
      how: 'If you did not make this change, remove the key and lock every owner session: `phase-console owner lock`.',
      since: new Date(at).toISOString(),
      href: settings,
      actions: [],
    });
  }

  // A run's session refused by the console's own hooks (#74). A health row
  // rather than a log line, because nothing else shows it: the session goes on
  // working, and every tool call it makes skips the policy it was launched under.
  for (const fault of facts.hookFaults ?? []) {
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: `hook-unauthorised:${fault.runId}:${fault.sessionId}`,
      title: `A session of ${fault.slug} is running without the console's hooks`,
      need:
        `Session ${fault.sessionId.slice(0, 8)}${fault.phase != null ? ` (phase ${fault.phase})` : ''} is still working, `
        + `and the console has refused its ${fault.hook} hook ${fault.count} time${fault.count === 1 ? '' : 's'}: `
        + 'its run token is no longer armed, so its tool calls are not checked against the run’s permission policy.',
      how: 'Open the phase and stop that session, or let it finish and review what it did. Restarting the console does not re-arm the token.',
      since: fault.since,
      href: fault.phase != null ? phaseHref(fault.slug, fault.phase) : planHref(fault.slug),
      actions: [],
    });
  }

  // The skill a session reads is at another commit than the console that
  // launches it (#151). One row per config dir, keyed by the dir alone: a copy
  // that moves again is the same ask, and one that catches up clears it.
  for (const copy of facts.skillCopy?.drift ?? []) {
    const at = copyCommit(copy)?.slice(0, 12) ?? 'an unknown commit';
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: `skill-drift:${copy.configDir}`,
      title: 'The skill sessions read is at another commit than this console',
      need:
        `Sessions under ${copy.configDir} load ${facts.skillCopy!.plugin} at ${at} (${copy.install?.installPath ?? 'its plugin cache'}), `
        + `and this console runs ${facts.skillCopy!.consoleRev?.slice(0, 12) ?? 'another commit'} — they follow a procedure its scripts `
        + 'no longer match. Each boot prompt says so to the session it boards.',
      how: `Move the skill to the console: ${UPDATE_SKILL_COMMAND}. Open sessions pick it up on /reload-plugins or a restart.`,
      since: '',
      href: settings,
      actions: [],
    });
  }

  if (facts.watcher && facts.watcher.healthy === false) {
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: 'watcher',
      title: 'The console has stopped hearing file changes',
      need:
        `A working file watch — ${facts.watcher.watching ?? 0} of ${facts.watcher.expected ?? 0} directories are `
        + 'being watched, so plans and handoffs written outside the console may not appear.',
      how: 'Restart the console — the watch is rebuilt from scratch at boot.',
      since: '',
      href: settings,
      actions: [{ verb: 'restart', label: 'Restart the console', endpoint: '/api/restart', method: 'POST' }],
    });
  }

  // An update that was asked for and could not fetch (measured-console phase
  // 13, #414). It used to answer `current` and restart on the build the
  // console already ran, so a phase waiting on the new build sat parked with
  // no word; now the console stays up, and says so here. Keyed by its own
  // clock, so a second failure is a new ask, never one already acknowledged.
  if (facts.restartUpdate) {
    const failed = facts.restartUpdate;
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: 'restart-update-unfetched',
      title: 'The console update could not fetch its remote — it did not restart',
      need:
        `The update ${failed.by} asked for stopped at its fetch`
        + `${failed.tries ? ` after ${failed.tries} tr${failed.tries === 1 ? 'y' : 'ies'}` : ''}: ${failed.error}. `
        + `Nothing changed — the console still runs ${failed.from.slice(0, 12) || 'the build it had'}, `
        + 'and its held work went on.',
      how: `Once this machine reaches the remote again, ask again: ${failed.command}.`,
      since: stableSince(failed.at),
      href: settings,
      actions: [],
    });
  }

  // The kept run trees (steady-console phase 7, N-61, #639): one item for every cause and every
  // tree, keyed by a word no run id can be, so it is acknowledged once and clears when the list
  // empties. Prune never forces — a tree holding work is held, and the answer says why.
  if (facts.keptTrees?.length) {
    const trees = facts.keptTrees;
    const size = (tree: (typeof trees)[number]): string =>
      tree.bytes !== null ? `${Math.round(tree.bytes / (1024 * 1024))} MB` : tree.tooLarge ? 'too large to measure' : 'not measured yet';
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: 'kept-run-trees',
      title: `${trees.length} finished run tree${trees.length === 1 ? ' is' : 's are'} still kept on disk`,
      need:
        'Finished runs whose checkouts are past their keep time or over the disk budget: '
        + trees.slice(0, 8).map((tree) => `${tree.slug} ${tree.runId.slice(0, 8)} (${size(tree)}, ${tree.ageDays} days)`).join('; ')
        + `${trees.length > 8 ? `; and ${trees.length - 8} more` : ''}.`,
      how: 'Prune removes the clean ones. A tree holding uncommitted work or commits its branch lacks is held, and the answer names it.',
      since: '',
      href: settings,
      actions: [{
        verb: 'prune-trees', label: 'Prune', endpoint: '/api/retention/prune-trees', method: 'POST',
        ...gatedBy('writes', facts.flags?.allowWrites),
      }],
    });
  }

  // Only while it is still degraded. A healed degradation that stayed in the
  // list would be a row nothing could ever clear, which is precisely how an
  // inbox reaches 182 unread entries.
  if (facts.degraded && facts.degraded.healthy === false) {
    for (const entry of facts.degraded.recent ?? []) {
      out.push({
        kind: 'health',
        severity: 'fyi',
        subject: entry.kind,
        title: `The console degraded — ${entry.kind}`,
        need: entry.message,
        how: 'Check the console log; a restart clears a subsystem that did not recover by itself.',
        since: stableSince(entry.at),
        href: settings,
        actions: [],
      });
    }
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * instance health — a console nobody can reach, and the siblings
 * ------------------------------------------------------------------ */

/**
 * The console's reach and its siblings as work (zero-touch phase 17, FLT-1 iv,
 * FLT-6, R-F1's rule): every row is `needs-you`, because a console that cannot
 * reach a person, or a console that should be up and is not, is exactly the
 * failure an operator finds out about too late — 36 urgent cards once sat in a
 * file only their own console could read, and a second console was down for
 * thirteen hours with nothing reporting it.
 */
function instanceHealthDrafts(facts: InboxFacts): Draft[] {
  const fleet = facts.fleet;
  if (!fleet) return [];
  const out: Draft[] = [];
  const settings = toHash(routeFor('health'));

  const unread = fleet.unread ?? 0;
  if (fleet.delivery && !fleet.delivery.ok && unread > 0) {
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: 'unread-unheard',
      title: `${unread} notification${unread === 1 ? '' : 's'} nobody was told about`,
      need:
        `A way for this console to reach you — ${fleet.delivery.reason}. Every unread notification here `
        + 'was an announcement that arrived nowhere.',
      how:
        'Subscribe a device (Settings → Notifications, from the phone), set a notifier or register a webhook; '
        + 'then read what was missed in the bell.',
      since: '',
      href: settings,
      actions: [],
    });
  }

  const crashed = fleet.crashed;
  if (crashed) {
    const loop = crashed.boots >= 2;
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: 'previous-run-crashed',
      title: loop
        ? `Phase Console ended hard ${crashed.boots} times — automation is held`
        : 'Phase Console ended hard and restarted',
      need:
        'The console before this one wrote no exit record: it was killed, ran out of heap, or the machine '
        + `stopped. ${loop
          ? 'Three inside ten minutes is a loop, so nothing is re-adopted, nothing converges, and no run is '
            + 're-parked as orphaned until you release it — which is what keeps a supervisor\'s ten-second '
            + 'restart from parking runs that are still working.'
          : 'Any run it was driving kept its own child process, which has been unsupervised since.'}`,
      how: crashed.snapshot
        ? `Debug → the console log around ${crashed.at}; a heap snapshot was written to ${crashed.snapshot}.`
        : `Debug → the console log around ${crashed.at}. Turn on heapSnapshotOnNearLimit in the machine `
          + 'profile if it happens again and the cause is memory.',
      since: crashed.at,
      href: settings,
      category: { word: 'environment', label: HALT_CATEGORY_LABELS.environment },
      // The one recovery, on the row Now already shows (#20): release the
      // hold once the cause is understood. A lone hard stop holds nothing.
      actions: loop
        ? [
            {
              verb: 'release-hold',
              label: 'Release it for this boot',
              endpoint: '/api/automation/hold/release',
              method: 'POST' as const,
              ...gatedBy('run', facts.flags?.allowRun),
            },
          ]
        : [],
    });
  }

  // Is Tailscale the way a phone reaches this machine? In the free tree it is
  // the only way; the Pro region below says otherwise under a direct reach.
  let tailscaleIsTheDoor = true;

  const remote = fleet.remote;
  if (!tailscaleIsTheDoor) {
    /* the Tailscale rows are not this fleet's door */
  } else if (remote && !remote.running) {
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: 'tailscale-stopped',
      title: 'Tailscale is not running — the phone cannot reach this console',
      need:
        `This console answers to ${remote.hosts.join(', ')} only through Tailscale Serve, and Tailscale is `
        + `${remote.detail ? `\`${remote.detail}\`` : 'not running'}.`,
      how: 'Open the Tailscale app and sign in; the console needs no restart.',
      since: '',
      href: settings,
      actions: [],
    });
  } else if (remote && !remote.forOurPort && remote.occupant) {
    const holder = remote.occupant.name
      ? `the console "${remote.occupant.name}" (port ${remote.occupant.port})`
      : `port ${remote.occupant.port}, which no console on this machine claims`;
    out.push({
      kind: 'health',
      severity: 'needs-you',
      subject: 'serve-elsewhere',
      title: 'Tailscale Serve points at another console',
      need: `The phone reaches ${holder}, not this console.`,
      how: 'Settings → Reach this console from your phone names the command that publishes this console without displacing it.',
      since: '',
      href: settings,
      actions: [],
    });
  }


  for (const sibling of fleet.siblings ?? []) {
    if (sibling.liveness === 'orphaned') {
      out.push({
        kind: 'health',
        severity: 'needs-you',
        subject: `sibling-orphaned:${sibling.id}`,
        title: `The console "${sibling.name}" is registered for a directory that is gone`,
        need: `A decision about ${sibling.root ?? 'its root'} — it no longer exists, so that console can never start again.`,
        how: `Forget it: phase-console remove ${sibling.id}. Its state directories are left where they are.`,
        since: '',
        href: settings,
        actions: [],
      });
      continue;
    }
    // Down is work wherever up was expected: a registered console is expected up
    // unless a person said otherwise — Stay off (its stop marker) or autostart
    // false. It died without a clean exit, or it stopped and nothing brought it
    // back: a unit that should have, or — a console with no unit (steady-console
    // phase 12, N-47) — nothing at all. It clears once the console beats again.
    const crashed = sibling.liveness === 'stopped' && sibling.discrepancies.includes('stale-heartbeat');
    const expectedUp = sibling.liveness === 'stopped' && sibling.autostart !== false;
    if ((crashed || expectedUp) && !sibling.stopMarker) {
      const why = crashed
        ? 'It stopped beating without a clean exit'
        : sibling.unit ? 'Its unit should keep it up, and it is not running' : 'It stopped, and it has no launch unit to bring it back';
      out.push({
        kind: 'health',
        severity: 'needs-you',
        subject: `sibling-down:${sibling.id}`,
        title: `The console "${sibling.name}" is down`,
        need:
          `${why}${sibling.lastSeenAt ? ` — last seen ${sibling.lastSeenAt}` : ''}; nothing of ${sibling.root ?? 'its project'} is being watched or driven.`
          + (sibling.unit ? '' : ` If it should stay down, say so: Shut down → Stay off from its own Settings, phase-console autostart ${sibling.name} false, or phase-console remove ${sibling.name}.`),
        how: sibling.unit
          ? `Start it: phase-console start ${sibling.id} — or, if it should stay down, Shut down → Stay off from its own Settings.`
          : `Start it: phase-console start ${sibling.name} — or give it a launch unit: phase-console install ${sibling.name}`,
        since: stableSince(sibling.lastSeenAt ?? sibling.stoppedAt ?? undefined),
        href: settings,
        actions: [],
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * conflict — two live branches that would not merge
 * ------------------------------------------------------------------ */

/**
 * Which run owns each radar participant.
 *
 * A participant is a BRANCH NAME, and the radar's participants are every
 * branch with a live checkout — console-managed or not. So a pair can name a
 * run's branch, the operator's own base, or a worktree somebody made by hand,
 * and only the first of those has a remedy the console can offer.
 */
function runsByBranch(git: readonly InboxGit[]): Map<string, InboxGit> {
  const out = new Map<string, InboxGit>();
  for (const entry of git) {
    if (!entry?.branch || out.has(entry.branch)) continue;
    out.set(entry.branch, entry);
  }
  return out;
}

/**
 * The run to serialize: the YOUNGER of the two, and only when serializing it
 * would actually resolve anything.
 *
 * Three conditions, and each one exists because dropping it produces a button
 * that does not work:
 *
 *  1. **BOTH branches must belong to runs.** Serializing means "stop these two
 *     running at the same time", which is only a sentence about two runs. A
 *     pair of `main × pe/alpha` — the operator's own checkout against a run —
 *     conflicts because the branch has diverged, and moving the run into the
 *     shared checkout would put it on the very tree it conflicts with. There
 *     is no remedy here to offer, so none is offered.
 *  2. **The target must be ISOLATED.** `queue` is the only direction
 *     `RunSettingsPatch.isolation` travels (`api/routes.ts` 409s a raise out
 *     loud), so offering the button on a run that already queues would be a
 *     refusal dressed as a remedy. Lowering the one isolated run of the pair
 *     is enough: two `queue` runs whose scopes intersect are serialized by the
 *     scheduler, which is the whole point.
 *  3. **Younger first**, because the older run has been working in its
 *     checkout longer and has more to lose by moving.
 *
 * Deterministic on facts alone: sorted by start clock then slug, last wins. A
 * run with no clock sorts below one that has one, so an unclocked run is only
 * ever chosen when it is the only candidate — the same benefit of the doubt an
 * empty `since` gets everywhere else in this file.
 */
function serializeTarget(pair: { a: string; b: string }, byBranch: Map<string, InboxGit>): InboxGit | undefined {
  const owners = [byBranch.get(pair.a), byBranch.get(pair.b)];
  if (owners.some((run) => !run)) return undefined;
  const candidates = owners.filter((run): run is InboxGit => run!.isolation === ISOLATED);
  if (!candidates.length) return undefined;
  return candidates.sort((x, y) =>
    String(x.startedAt ?? '').localeCompare(String(y.startedAt ?? '')) || x.slug.localeCompare(y.slug),
  )[candidates.length - 1];
}

/**
 * One row per CONFLICTED pair — not per run that can see one.
 *
 * The radar is repository-wide, so two isolated runs of one repository both
 * report the same pair and both reach this function. The card's identity is
 * therefore `(kind, target slug, pairKey)`: `pairKey` is order-independent and
 * the target is a pure function of the pair, so both producers mint the same
 * id and `buildInbox`'s dedupe keeps one row. An id built from "the run that
 * noticed" would have asked the operator the same question twice, from each
 * side.
 *
 * `since` is EMPTY, and that is the honest answer rather than a shortcut: the
 * radar carries a verdict, not a clock, and `RunGitView.at` is when the probe
 * ran — it moves every five minutes, which would make every acknowledgement
 * stale on the next poll (rule 2 in this file's header). An empty `since` sorts
 * the row last inside `needs-you` and its ack never goes stale; what makes a
 * returning conflict read as new is `pruneAcks`, which drops the ack the moment
 * the pair goes `clean` and stops being produced. That is exactly the
 * arrangement `lockDrafts` uses for a lock with no session.
 *
 * There is no dismiss ACTION here on purpose: every row already carries the
 * generic acknowledge control (`client/src/cards/inbox-row.tsx`), which
 * posts the same `/api/inbox/ack`. A second button would be the same act
 * spelled twice.
 */
/**
 * One row per run that ASKED for its own checkout and was REFUSED (G3).
 *
 * The shape that used to be invisible: the operator ticks "Give this run its
 * own checkout", the preamble refuses by name, and the only witnesses were a
 * journal line and a chip on a page nobody was looking at — while the run
 * queued on scope exactly as if nobody had asked.
 *
 * 🔴 Since control-tower phase 90 (#123 #139) the refused run PARKS rather than
 * degrading, so the row is the errand: what was refused, in the run's own
 * words, and the FIX. Its first action is the repair — a person's word that
 * lets the console move foreign mount content to `stale-mounts/` (never
 * delete it) and rebuild — and "Drop isolation" is the second, the explicit
 * choice to run in the shared checkout. It used to be the only action, and it
 * was the opposite of the fix: on hub 4123 it would have made an eleven-hour
 * shared-checkout fallback permanent.
 *
 * Kind `conflict`, deliberately: the row is about this run CONTENDING for a
 * shared tree, which is the same story the radar's rows tell, and a new kind
 * would be a client-wide vocabulary change for one card style.
 */
function isolationDrafts(facts: InboxFacts): Draft[] {
  const out: Draft[] = [];
  for (const entry of facts.git ?? []) {
    if (entry?.isolation !== ISOLATED || entry.checkout !== 'refused') continue;
    const why = entry.refusalReason
      ?? 'the run root cannot hold an isolated checkout for this plan';
    const draft: Draft = {
      kind: 'conflict',
      severity: 'needs-you',
      subject: `isolation:${entry.slug}`,
      slug: entry.slug,
      href: planHref(entry.slug, 'run'),
      title: entry.parked
        ? `${entry.slug} is parked — its own checkout was refused: ${entry.isolationRefusal ?? 'unavailable'}`
        : `${entry.slug} asked for its own checkout — refused: ${entry.isolationRefusal ?? 'unavailable'}`,
      need: `${entry.refusalDetail ? `${entry.refusalDetail.replace(/[.\s]+$/, '')}. ` : ''}${why}. `
        + (entry.parked
          ? 'Nothing boards in the shared checkout while the run asks for its own.'
          : 'No repair gives this plan a checkout of its own here, so the run shares the console\'s '
            + 'checkout and queues on scope, exactly as before isolation existed.'),
      how: `${entry.refusalFix ?? 'Fix what the refusal names, then Retry the run.'} `
        + (entry.parked
          ? 'Or drop the ask, and the run continues in the shared checkout, queueing on scope.'
          : 'Or drop the ask, so the run record stops promising a checkout it does not have.'),
      since: entry.startedAt ?? '',
      actions: [...(entry.parked ? [{
        verb: 'repair-checkout',
        label: 'Repair checkout',
        endpoint: runVerb(entry.slug, 'repair-checkout'),
        method: 'POST' as const,
        body: {},
        ...gatedBy('run', facts.flags?.allowRun),
      }] : []), {
        verb: 'serialize',
        label: 'Drop isolation',
        endpoint: runVerb(entry.slug, 'settings'),
        method: 'POST',
        body: { isolation: 'queue' },
        ...gatedBy('run', facts.flags?.allowRun),
      }],
    };
    out.push(draft);
  }
  return out;
}

/**
 * Two branches are both editing something that MERGES CLEANLY and is wrong
 * afterwards — a lockfile, a migration, `.gitmodules`, a generated file.
 *
 * `fyi`, never `needs-you`, and that is the whole design of the row. A clash
 * zone is not a conflict: git will merge these happily, which is exactly the
 * problem, and the moment worth telling an operator about is while serializing
 * the two is still cheap. A `needs-you` row for something nothing is broken by
 * yet is how an inbox teaches people to stop reading it.
 *
 * The `conflict` KIND is reused rather than a new one minted — the precedent
 * `isolationDrafts` set one function below: a new kind is a client-wide
 * vocabulary change for one card style, and severity already carries the
 * difference this row needs.
 */
function clashZoneDrafts(facts: InboxFacts): Draft[] {
  const git = facts.git ?? [];
  const byBranch = runsByBranch(git);
  const seen = new Set<string>();
  const out: Draft[] = [];

  for (const entry of git) {
    for (const pair of entry?.radar ?? []) {
      if (!pair?.zones?.length || !pair.a || !pair.b) continue;
      const key = pairKey(pair.a, pair.b);
      if (seen.has(key)) continue;
      seen.add(key);

      const target = serializeTarget(pair, byBranch);
      const zones = [...pair.zones];
      out.push({
        kind: 'conflict',
        severity: 'fyi',
        subject: `zone:${key}`,
        ...(target ? { slug: target.slug } : {}),
        title: `${key} — both branches are editing a clash zone`,
        need: `They both touch ${zones.length === 1 ? zones[0] : zones.join(', ')}. `
          + 'Files like these merge cleanly and are wrong afterwards — a lockfile resolves to a '
          + 'dependency graph neither branch chose, two migrations both claim to be next.',
        how: target
          ? `Nothing is broken yet, which is why this is worth reading now. Serialize ${target.slug} `
            + 'and the two stop editing it at the same time, or merge them in an order you choose.'
          : 'Nothing is broken yet. Merge these two in an order you choose, rather than letting '
            + 'whichever lands second inherit the other\'s resolution.',
        since: '',
        href: target ? planHref(target.slug, 'run') : toHash('runs'),
        actions: target
          ? [{
            verb: 'serialize',
            label: `Serialize ${target.slug}`,
            endpoint: runVerb(target.slug, 'settings'),
            method: 'POST',
            body: { isolation: 'queue' },
            ...gatedBy('run', facts.flags?.allowRun),
          }]
          : [],
      });
    }
  }

  return out;
}

/**
 * One side of a radar pair as the branch it is, however it was spelled
 * (steady-console phase 46, #659): the repository qualifier kept, a full or
 * remote-tracking ref read as its branch — `refs/heads/pe/a`, `origin/pe/a`
 * and `pe/a` are one branch, so one pair is one card.
 */
export function branchOfRef(ref: string): string {
  const at = ref.lastIndexOf(' · ');
  const repo = at >= 0 ? ref.slice(0, at).replace(/^\.\//, '').replace(/\/+$/, '') : '';
  const branch = (at >= 0 ? ref.slice(at + 3) : ref).trim()
    .replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/[^/]+\//, '').replace(/^remotes\/[^/]+\//, '').replace(/^origin\//, '');
  return repo ? `${repo} · ${branch}` : branch;
}

/** The branch alone — no repository: the same two branches in several repositories are one pair class (#659). */
function plainBranchOf(ref: string): string {
  const branch = branchOfRef(ref);
  const at = branch.lastIndexOf(' · ');
  return at >= 0 ? branch.slice(at + 3) : branch;
}

function conflictDrafts(facts: InboxFacts): Draft[] {
  const git = facts.git ?? [];
  const byBranch = runsByBranch(git);
  const seen = new Set<string>();
  const out: Draft[] = [];
  type Pair = NonNullable<InboxGit['radar']>[number];
  const asked: { pair: Pair; key: string; pairClass: string; runs: string[] }[] = [];

  for (const entry of git) {
    for (const pair of entry?.radar ?? []) {
      if (pair?.state !== 'conflicted' || !pair.a || !pair.b) continue;
      // One pair, one card (steady-console phase 46, #659): every spelling of
      // the two branches folds into one key, so a pair read as `origin/pe/a`
      // by one run and `pe/a` by another is asked once.
      const key = pairKey(branchOfRef(pair.a), branchOfRef(pair.b));
      if (seen.has(key)) continue;
      seen.add(key);
      // A conflict neither branch made (#659): both own records known and
      // empty — every conflicting file came from the trunk each inherited at a
      // different time, and goes away when either lands. Nobody is asked.
      if (pair.own && pair.own.a.length === 0 && pair.own.b.length === 0) continue;
      const runs = [...new Set([pair.a, pair.b].map((ref) => byBranch.get(plainBranchOf(ref))?.slug ?? byBranch.get(ref)?.slug)
        .filter((slug): slug is string => Boolean(slug)))].sort();
      asked.push({ pair, key, pairClass: pairKey(plainBranchOf(pair.a), plainBranchOf(pair.b)), runs });
    }
  }
  // How many cards each run and each pair class has: an answer to all of
  // them is offered only where it answers more than the card it is on.
  const perRun = new Map<string, number>();
  const perClass = new Map<string, number>();
  for (const one of asked) {
    for (const slug of one.runs) perRun.set(slug, (perRun.get(slug) ?? 0) + 1);
    perClass.set(one.pairClass, (perClass.get(one.pairClass) ?? 0) + 1);
  }

  for (const { pair: read, key, pairClass, runs } of asked) {
    {
      // The two branches as the card names them — one spelling, whichever the radar read.
      const pair = { ...read, a: branchOfRef(read.a), b: branchOfRef(read.b) };
      const target = serializeTarget(pair, byBranch);
      const files = [...(pair.files ?? [])];
      // What the TARGET's own branch did (steady-console phase 10, #574): the
      // conflicting files it changed itself since it left the base — never the
      // run's capped `files`. None is a conflict inherited from the base, which
      // goes away when the other side lands; unknown recommends nothing.
      const side = target ? (target.branch === pair.a ? 'a' : 'b') : null;
      const other = side === 'a' ? pair.b : pair.a;
      const own = side ? pair.own?.[side] : undefined;
      const base = pair.base ?? 'the trunk';
      const inherited = Boolean(target) && own !== undefined && own.length === 0;
      // A door that opens, or none (Rule 7): while the target has a lane in
      // flight the settings route refuses its isolation (`lockedSettingRefusals`),
      // so the press is left out — and the card says why, and until when.
      const inFlight = target?.inFlight?.length ? [...target.inFlight].sort((x, y) => x - y) : [];
      const offered = Boolean(target) && !inFlight.length;
      const recommend: 'serialize' | 'leave' | null = !target || own === undefined ? null
        : own.length ? (offered ? 'serialize' : null) : 'leave';
      const actions: InboxAction[] = target && offered
        ? [{
          verb: 'serialize',
          label: `Serialize ${target.slug}`,
          endpoint: runVerb(target.slug, 'settings'),
          method: 'POST',
          body: { isolation: 'queue' },
          ...gatedBy('run', facts.flags?.allowRun),
        }]
        : [];
      const inheritedWords = `inherited from ${base} — resolved when ${other} lands`;
      const phasesWords = `phase${inFlight.length === 1 ? '' : 's'} ${inFlight.join(', ')}`;
      const heldWords = target && inFlight.length
        ? `Serialize ${target.slug} is not offered while its ${phasesWords} ${inFlight.length === 1 ? 'is' : 'are'} in flight: `
          + 'its checkout decides where that work lands, so it moves only once they stop.'
        : '';

      out.push({
        kind: 'conflict',
        severity: 'needs-you',
        subject: key,
        ...(target ? { slug: target.slug } : {}),
        title: `${key} — these branches would not merge`,
        need: files.length
          ? `A real merge conflict is already sitting between them, in ${files.length === 1
            ? files[0] : `${files.length} files: ${files.join(', ')}`}.`
          : 'A real merge conflict is already sitting between them.',
        how: !target
          ? 'There is nothing to serialize — either one of these branches belongs to no run this '
            + 'console drives, or both runs already queue. Resolve the conflict where the branches '
            + 'are, or stop one of the checkouts.'
          : inherited
            ? `Leave them: ${target.slug}'s branch changed none of these files since it left ${base}, so the `
              + `conflict is ${inheritedWords}, and serializing ${target.slug} would move a run for nothing.`
              + (heldWords ? ` ${heldWords}` : '')
            : heldWords
              ? `${heldWords} Or leave them and resolve the conflict once, when the branches meet.`
              : `Serialize ${target.slug} — it drops its own checkout, waits its turn in the shared one, `
                + 'and the two stop editing the same files at the same time. Or leave them and resolve the '
                + 'conflict once, when the branches meet.',
        since: '',
        fingerprint: conflictFingerprint(key, files),
        // With no run to move, the Runs page is the only honest destination:
        // it is where every checkout this console knows about is listed, and a
        // plan page would be a claim that one of these branches belongs to a
        // plan when neither does.
        href: target ? planHref(target.slug, 'run') : toHash('runs'),
        // Its steps, numbered (2026-10-20): what conflicts, then each way it can end.
        humanStep: humanStepView({
          kind: HUMAN_STEP_FOLDS.conflict, fold: 'conflict', title: `${key} — these branches would not merge`,
          lines: [
            files.length
              ? `${pair.a} and ${pair.b} conflict in ${files.length === 1 ? files[0] : files.join(', ')}`
              : `${pair.a} and ${pair.b} would not merge`,
            inherited ? `${target!.slug}'s branch changed none of them: the conflict is ${inheritedWords}` : null,
            heldWords || null,
            target && offered ? `Choose Serialize ${target.slug} to stop the two editing the same files at once` : null,
            'Choose Leave them to resolve the conflict once, when the branches meet',
            'Or hand it to the AI, with a note of what it should do',
          ],
        }),
        actions,
        // Its options (turn-by-turn phase 4): serialize the run that can
        // move, or leave the two and resolve the conflict once — recommended
        // by what the target's branch did (#574), never by default.
        options: [
          ...actions.map((action) => optionOfAction(
            action, 'The run drops its own checkout and waits its turn in the shared one, so the two stop editing the same files at once.',
            recommend === 'serialize',
          )),
          inherited
            ? ackOption('leave', `Leave them — ${inheritedWords}`,
              `Nothing moves now; the conflict is ${inheritedWords}. This marks it seen.`, recommend === 'leave')
            : ackOption('leave', 'Leave them, and resolve the conflict when the branches meet',
              'Nothing moves now; the conflict is resolved once, when the branches meet. This marks it seen.', recommend === 'leave'),
          // One answer to many (steady-console phase 46, #659): Leave on every
          // open conflict card of this run, or of this pair of branches in
          // every repository — one press, one build, a settled record each.
          ...leaveAllOptions({ runs, pairClass, perRun, perClass, run: target?.slug ?? runs[0] }),
        ],
        conflict: { pairClass, runs },
      });
    }
  }

  return out;
}

/**
 * *Leave all for this run* and *Leave all for this pair* (steady-console
 * phase 46, #659) — offered only where they answer more than this card: the
 * same answer as Leave, given to every open conflict card the selection names
 * (`POST /api/inbox/ack {run | pairClass, answer: 'leave'}`).
 */
function leaveAllOptions(facts: {
  runs: readonly string[]; pairClass: string; perRun: ReadonlyMap<string, number>; perClass: ReadonlyMap<string, number>; run?: string;
}): TurnOption[] {
  const out: TurnOption[] = [];
  const ofRun = facts.run ? facts.perRun.get(facts.run) ?? 0 : 0;
  if (facts.run && ofRun > 1) {
    out.push({
      id: 'leave-run', label: `Leave all ${ofRun} for this run (${facts.run})`,
      consequence: `Nothing moves now; every open conflict card of ${facts.run} is marked seen and resolved when its branches meet.`,
      verb: { method: 'POST', endpoint: '/api/inbox/ack', body: { run: facts.run, answer: 'leave' } },
    });
  }
  const ofClass = facts.perClass.get(facts.pairClass) ?? 0;
  if (ofClass > 1) {
    out.push({
      id: 'leave-pair', label: `Leave all ${ofClass} for this pair (${facts.pairClass})`,
      consequence: 'Nothing moves now; this pair of branches is left in every repository it conflicts in.',
      verb: { method: 'POST', endpoint: '/api/inbox/ack', body: { pairClass: facts.pairClass, answer: 'leave' } },
    });
  }
  return out;
}

/**
 * What a conflict card is about, as 12 hex (steady-console phase 10, #532):
 * sha256 over the pair's order-independent key and its conflicting paths,
 * sorted. The same pair conflicting in other files is a new question; the same
 * conflict read in another order is not.
 */
function conflictFingerprint(key: string, files: readonly string[]): string {
  return createHash('sha256').update([key, ...[...files].sort()].join('\n')).digest('hex').slice(0, 12);
}

/* ------------------------------------------------------------------ *
 * issue-draft — a session's finding, held for a person (phase 12)
 * ------------------------------------------------------------------ */

/**
 * One row per draft a person owes a decision on.
 *
 * `pending-approval` is the ask: Approve files it on the repository through
 * the console's one writer (behind the filing flag, so the action carries
 * the flag when the console lacks it), Discard drops it, and the two Edits
 * let a person fix the title or rewrite the body before it goes out — the
 * words are a session's, and they reach everyone who reads the repository.
 * `pending-landing` is not an ask: a close the console is holding until the
 * phase's own work has landed. It is shown `fyi` so a person can see WHY a
 * close they expected has not happened, with Discard as the only verb.
 *
 * Keyed on the draft id, which is content-derived and stable across a
 * restart, so an ack survives; `since` is the state's own clock, so a draft
 * that comes back (edited, re-held) reads as new by the standing rule.
 */
function issueDrafts(facts: InboxFacts): Draft[] {
  const closed = new Set((facts.plans ?? []).filter((plan) => plan.closed).map((plan) => plan.slug));
  const out: Draft[] = [];
  for (const draft of facts.issueDrafts ?? []) {
    if (!draft?.slug || closed.has(draft.slug)) continue;
    if (draft.state !== 'pending-approval' && draft.state !== 'pending-landing') continue;
    // An operator's draft (control-tower phase 12, #30) has no plan and phase 0:
    // the same row, the same verbs, named for the ticket that wrote it.
    const operator = draft.slug === OPERATOR_ISSUE_SCOPE;
    const phase = operator ? 0 : positivePhase(draft.phase);
    if (phase == null) continue;
    const held = draft.state === 'pending-landing';
    const target = draft.number ? `${draft.repo}#${draft.number}` : draft.repo;
    const what = draft.action === 'file'
      ? `file an issue on ${target}: "${draft.title ?? ''}"`
      : draft.action === 'comment'
        ? `comment on ${target}`
        : `close ${target}`;
    const words = draft.action === 'file' ? draft.evidence ?? '' : draft.action === 'comment' ? draft.text ?? '' : draft.reason ?? '';
    // A draft whose file moved since it was written may describe code that is
    // gone (#118): the reviewer is told before Approve, not after.
    const stale = draft.maybeStale
      ? draft.maybeStale.reason === 'where-gone'
        ? 'Maybe stale: the file it names is gone.'
        : 'Maybe stale: the file it names changed after it was written — check before approving.'
      : '';
    const need = [
      stale,
      draft.where ? `At \`${draft.where}\`.` : '',
      words ? (words.length > 300 ? `${words.slice(0, 300)}…` : words) : '',
    ].filter(Boolean).join(' ') || (operator ? 'An issue ticket drafted this from a complaint.' : 'A session drafted this outside its phase.');
    const endpoint = (verb: string) => runVerb(draft.slug, `issues/${encodeURIComponent(draft.id)}/${verb}`);
    // The flag Approve needs, and its name: `--allow-publish` until phase 115;
    // since then the narrower `--allow-issues`, which publish implies.
    let filing = facts.flags?.allowPublish === true;
    let filingFlag = 'publish';
    const actions: InboxAction[] = held
      ? [{ verb: 'discard', label: 'Discard', endpoint: endpoint('discard'), method: 'POST' }]
      : [
        { verb: 'approve', label: 'Approve', endpoint: endpoint('file'), method: 'POST', ...gatedBy(filingFlag, filing) },
        { verb: 'discard', label: 'Discard', endpoint: endpoint('discard'), method: 'POST' },
        {
          verb: 'edit-title', label: 'Edit title', endpoint: endpoint('edit'), method: 'POST',
          says: { field: 'title', label: 'New title', ...(draft.title ? { placeholder: draft.title } : {}) },
        },
        {
          verb: 'edit-body', label: 'Rewrite body', endpoint: endpoint('edit'), method: 'POST',
          says: { field: 'body', label: 'New body', placeholder: 'The whole body, as it should be filed — the provenance footer is appended' },
        },
      ];
    out.push({
      kind: 'issue-draft',
      severity: held ? 'fyi' : 'needs-you',
      subject: draft.id,
      slug: draft.slug,
      // No phase on an operator's row: there is none, and "phase 0" would read as one.
      ...(operator ? {} : { phase }),
      ...(draft.runId ? { runId: draft.runId } : {}),
      title: operator
        ? `Issue ticket — ${what}`
        : held
          ? `${draft.slug} phase ${phase} — ${what} waits for phase ${phase} to land`
          : `${draft.slug} phase ${phase} — ${what}`,
      need,
      how: held
        ? `${draft.note ?? `Held until phase ${phase} has landed`} — the console moves it to Approve by itself; Discard drops it now.`
        : `Approve files it on the repository through the console's own writer, with the plan's labels and a provenance footer${
          filing ? '' : ` — this console was started without --allow-${filingFlag}, so Approve is held until it is restarted with it`
        }. Discard drops it. Edit the title or rewrite the body first if a session's words need a person's.${
          draft.note && !held ? ` (${draft.note})` : ''}`,
      since: draft.stateAt,
      href: operator ? toHash('repo/issues') : phaseHref(draft.slug, phase),
      actions,
    });
  }
  return out;
}


/* ------------------------------------------------------------------ *
 * message — what a session said to the OPERATOR (phase 15)
 * ------------------------------------------------------------------ */

/**
 * One row per open message addressed to `operator:`.
 *
 * Phase 10 made the operator an address every session can reach — delivered
 * to "the console's inbox" — and nothing drew it. An `ask` is the row that
 * needs a person: Answer replies to the sender through the operator's own
 * door (`POST …/messages/<id>/reply`, the words carried in `says`), Mark seen
 * acks it. A `note` is `fyi` with Mark seen alone. A `high`-priority ask is
 * `urgent`, the one severity that interrupts.
 *
 * A message is OVER — and raises nothing — once acked, expired or refused,
 * and an ask is over once ANY reply names it (`replyTo`), because the ask's
 * own state never moves when it is answered: the answer is a second message.
 *
 * Keyed on the message id, content-derived and stable across a restart, so
 * an ack survives; `since` is the sender's own clock.
 */
function messageDrafts(facts: InboxFacts): Draft[] {
  const closed = new Set((facts.plans ?? []).filter((plan) => plan.closed).map((plan) => plan.slug));
  const answered = new Set((facts.messages ?? []).map((m) => m?.replyTo).filter((id): id is string => Boolean(id)));
  const out: Draft[] = [];
  for (const message of facts.messages ?? []) {
    if (!message?.slug || closed.has(message.slug)) continue;
    if (message.to !== 'operator:') continue;
    if (message.kind === 'reply') continue;
    if (!['queued', 'delivering', 'delivered', 'held'].includes(message.state)) continue;
    if (answered.has(message.id)) continue;
    const phase = positivePhase(message.phase);
    if (phase == null) continue;
    const ask = message.kind === 'ask';
    const run = facts.flags?.allowRun;
    const endpoint = (verb: string) => runVerb(message.slug, `messages/${encodeURIComponent(message.id)}/${verb}`);
    const seen: InboxAction = { verb: 'seen', label: 'Mark seen', endpoint: endpoint('ack'), method: 'POST' };
    const words = message.text.length > 400 ? `${message.text.slice(0, 400)}…` : message.text;
    out.push({
      kind: 'message',
      severity: ask ? (message.priority === 'high' ? 'urgent' : 'needs-you') : 'fyi',
      subject: message.id,
      slug: message.slug,
      phase,
      ...(message.runId ? { runId: message.runId } : {}),
      title: ask
        ? `${message.slug} phase ${phase} asks you${message.priority === 'high' ? ' (urgent)' : ''}`
        : `${message.slug} phase ${phase} says`,
      need: words || 'A session sent an empty message.',
      how: ask
        ? `Answer replies to phase ${phase}'s session in its own context — it reads your words as a peer's, not as an instruction${
          run ? '' : ' — this console was started without --allow-run, so Answer is held until it is restarted with it'
        }. Mark seen closes the row without answering; the session is told nothing.`
        : 'Nothing is asked. Mark seen closes the row.',
      since: message.writtenAt,
      href: phaseHref(message.slug, phase),
      actions: ask
        ? [
          {
            verb: 'answer', label: 'Answer', endpoint: endpoint('reply'), method: 'POST',
            body: { to: message.from, phase },
            says: { field: 'text', label: 'Your answer', placeholder: 'What the session should know' },
            ...gatedBy('run', run),
          },
          seen,
        ]
        : [seen],
    });
  }
  return out;
}

/** A human step as the inbox reads it — `server/human-steps.ts`'s `HumanStep`, the fields a row needs. */
export type InboxHumanStep = Pick<
  HumanStep, 'id' | 'kind' | 'title' | 'where' | 'slug' | 'phase' | 'runId' | 'declaredAt' | 'until'
  | 'openUrl' | 'openCommand' | 'proof' | 'code' | 'lines'
> & Partial<Pick<HumanStep, 'state' | 'birth' | 'dueWhen' | 'dueAt' | 'snoozeUntil' | 'heldUntil' | 'heldFor' | 'why' | 'proofType' | 'proofWords' | 'source' | 'permission' | 'options'>>;

/**
 * A person's turn (control-tower phase 41): one `needs-you` row per open
 * human step, saying what to do, where, and what proves it — in the step's
 * own words, with the kind's label from `KIND_META` (the one place a kind is
 * named). A device code is in the words, on purpose; nothing else a step
 * holds is a secret, because nothing secret reaches the ledger. The row
 * carries the verbs a card can press verbatim (control-tower phase 43) —
 * *I've done this — check*, *Snooze* and *I can't do this*, the last with the
 * person's reason as its words; *Open* needs the person's own browser, so it
 * is the step card's (phase 42), and the row's `href` is the phase.
 *
 * Keyed on the step id, so an ack survives a restart; `since` is when it was
 * declared and `expiresAt` its window's end.
 */
/** The one label a check press carries, on every row that offers it. */
const CHECK_LABEL = "I've done this — check";

/** The verbs a human-step row offers, each performed verbatim (`POST /api/human-steps/:id/<verb>`). */
function humanStepActions(id: string): InboxAction[] {
  const at = (verb: string): string => `/api/human-steps/${encodeURIComponent(id)}/${verb}`;
  return [
    { verb: 'check', label: CHECK_LABEL, endpoint: at('check'), method: 'POST' },
    { verb: 'snooze', label: 'Snooze an hour', endpoint: at('snooze'), method: 'POST', body: { minutes: 60 } },
    {
      verb: 'cannot', label: "I can't do this", endpoint: at('cannot'), method: 'POST',
      says: { field: 'reason', label: 'Why not?', placeholder: 'Who can do it, or what is in the way' },
    },
  ];
}

/**
 * A permission item's verbs (control-tower phase 135, #212): its Grant — what
 * exists today, labelled as what it is (the broker's Allow or the widen rung's
 * plan strike) and pressed on the card that holds it; none for a `never` item —
 * then *Deny* (the session is told to find another way) and *I'll do it
 * myself* (the item becomes the person's own act, its guide the command).
 */
export function permissionItemActions(id: string, step: PermissionItemFacts): InboxAction[] {
  const at = (verb: string): string => `/api/human-steps/${encodeURIComponent(id)}/${verb}`;
  const permission = step.permission;
  // The scoped grant (control-tower phase 149): one press at the NARROWEST
  // scope the item offers — the wider ones are the page's to offer — and a
  // high one asks for the rule typed back. A never item offers no Grant.
  const scope = permission && !permission.never ? permission.scopes?.[0] : undefined;
  const high = scope ? riskOf({ wall: permission!.wall, family: permission!.family ?? 'any', scope }) === 'high' : false;
  const rule = permission ? grantRuleOf(permission) : '';
  return [
    // A permission errand a plan bullet raised, proven by a ref the console
    // reads (steady-console phase 25, #444): its check runs that probe.
    ...(permissionCheckRef(step) ? [{ verb: 'check', label: CHECK_LABEL, endpoint: at('check'), method: 'POST' as const }] : []),
    ...(scope ? [{
      verb: 'grant', label: `Grant — ${GRANT_SCOPE_WORDS[scope]}`,
      endpoint: at('grant'), method: 'POST' as const, body: { scope },
      says: high
        ? { field: 'rule', label: 'Type the rule to grant it', placeholder: rule.slice(0, 200) }
        : { field: 'reason', label: 'Why (optional)', placeholder: (permission!.grant?.label ?? rule).slice(0, 200) },
    }] : []),
    {
      verb: 'deny', label: 'Deny', endpoint: at('deny'), method: 'POST',
      says: { field: 'reason', label: 'Why (optional)', placeholder: 'What the session should do instead' },
    },
    ...(step.permission?.command ?? step.openCommand
      ? [{ verb: 'convert', label: "I'll do it myself", endpoint: at('convert'), method: 'POST' as const }] : []),
  ];
}

/** What a permission item's verbs read of it. */
export type PermissionItemFacts = Pick<InboxHumanStep, 'permission' | 'openCommand'> & Partial<Pick<InboxHumanStep, 'kind' | 'proof' | 'proofType'>>;

/**
 * The ref a permission item is CHECKED by (steady-console phase 25, #444), or
 * null: only an item that carries NO `permission` block — no wall the console
 * recorded, so no grant to give, the shape a plan bullet raises — and whose
 * proof is a ref the console polls, the route `checkRouteOf` answers `probe`.
 * Its *I've done this — check* runs that probe and settles it as any probe
 * does. An item with a recorded wall, grantable or `never`, answers null: it
 * is answered, never checked, for a check would pass a walled session on a word.
 */
export function permissionCheckRef(step: PermissionItemFacts): string | null {
  if (step.kind !== undefined && step.kind !== 'permission') return null;
  if (step.permission) return null;
  const ref = step.proof?.trim();
  if (!ref || !parseWatchRef(ref)) return null;
  return checkRouteOf({ proofType: step.proofType ?? 'grant', proof: ref, kind: 'permission' }, { judgement: false, ref }) === 'probe' ? ref : null;
}

/**
 * Why a press a permission item does not offer is refused (steady-console
 * phase 25, #444): the sentence names the labels of the item's OWN actions —
 * never a door it does not have, as "Grant it" once did on an item with no rule.
 */
export function permissionRefusal(id: string, step: PermissionItemFacts, verb: 'check' | 'grant' | 'convert'): string {
  const labels = permissionItemActions(id, step).map((action) => `"${action.label}"`);
  const offer = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}` : (labels[0] ?? '"Deny"');
  const lead = verb === 'check' ? 'A permission item is answered, not checked'
    : verb === 'grant' ? 'This permission item offers no grant — it names no rule the console could widen'
    : 'This permission item names no command to run';
  return `${lead}: press ${offer}.`;
}

/**
 * A gate-bound item's verbs (turn-by-turn phase 5): its proof reads a gate's
 * row, so its press is that gate's Approve — through the person's door, the
 * run carried on — never *check* or an answer, which once proved it while the
 * gate stayed shut. *Snooze* and *I can't do this* stand as for any item.
 * Null for an item no gate binds, or one whose gate names no phase.
 */
function gateBoundActions(step: Pick<InboxHumanStep, 'id' | 'proof' | 'title' | 'slug'>, flags: InboxFacts['flags']): InboxAction[] | null {
  const gate = stepGateOf(step);
  if (gate?.phase == null) return null;
  const option = gateOption(step.slug, gate.phase);
  return [
    { ...actionOfOption(option), ...gatedBy('writes', flags?.allowWrites) },
    ...humanStepActions(step.id).filter((action) => action.verb !== 'check'),
  ];
}

/**
 * A decision with options has ONE act (#368): *Send my decision*, pressed from
 * the card's options. *I've done this — check* beside it was a second door that
 * ran the proof without the answer — and, for a proof that reads the answer
 * from a file, could never pass. The answer press now writes the answer and
 * runs the check itself, so the check button is not offered.
 */
function decisionActions(step: Pick<InboxHumanStep, 'id' | 'options'>): InboxAction[] | null {
  if (!step.options?.length) return null;
  return humanStepActions(step.id).filter((action) => action.verb !== 'check');
}

/** What a parked phase asked a person for — its declared reason, only while it stopped to ask. */
function askedOf(declared: InboxRunPhase['declared']): string | null {
  if (!declared?.reason?.trim()) return null;
  return declared.status === 'needs-human' || declared.status === 'blocked' ? declared.reason.trim() : null;
}

/**
 * A person errand's row when an item stands behind it (control-tower phase
 * 132): the item's own verbs — since phase 137 every check carries the one
 * wording, so the errand's row and the step's are the same three.
 */
function errandItemActions(id: string): InboxAction[] {
  return humanStepActions(id);
}

/**
 * The open ledger item a person errand IS (control-tower phase 132, #209):
 * the one it names (`stepId`), the step its phase is parked on, or the
 * `operator-act` item the console raised for it — one item, one done path.
 */
function errandItemOf(facts: InboxFacts, run: InboxRun, errand: InboxErrand, phase: number | null): InboxHumanStep | undefined {
  if (phase == null) return undefined;
  return itemOfErrand(facts.humanSteps ?? [], {
    slug: run.slug, runId: run.id, phase, errand, parkedOn: run.phases?.[String(phase)]?.declared?.step?.id,
  });
}

function humanStepDrafts(facts: InboxFacts): Draft[] {
  const closed = new Set((facts.plans ?? []).filter((plan) => plan.closed).map((plan) => plan.slug));
  const out: Draft[] = [];
  for (const step of facts.humanSteps ?? []) {
    // A session at a prompt may be working no plan at all (steady-console phase 29).
    const planless = !step?.slug && step?.source?.kind === SESSION_PROMPT_SOURCE;
    if (!step || (!planless && (!step.slug || closed.has(step.slug)))) continue;
    // Phase 0 is the plan itself — an act under its `## Operator errands`
    // (control-tower phase 121): a row of the plan, with no phase of its own.
    const own = Number(step.phase) === 0;
    const phase = positivePhase(step.phase);
    if (phase == null && !own && !planless) continue;
    const meta = KIND_META[step.kind];
    if (!meta) continue;
    // *Coming up* (control-tower phase 121, #182): an act born before it is
    // due is shown, never a summons — it becomes one when its ref lands.
    const upcoming = step.state === 'upcoming';
    // The family it lights on the Tower's annunciator (control-tower phase 42):
    // an `operator-act` by its REASON (phase 130), every other kind by its kind
    // — a plan's act at the machine (`why: physical`) is the environment (turn-by-turn phase 1).
    const family = humanStepCategory(step.kind, step.why);
    // The words are the composer's (turn-by-turn phase 3): the act as the
    // title, why only the person fits it, where and how — the proof in words.
    const words = composeStepRow(step);
    out.push({
      kind: 'human-step',
      severity: upcoming ? 'fyi' : 'needs-you',
      subject: step.id,
      ...(step.slug ? { slug: step.slug } : {}),
      ...(phase != null ? { phase } : {}),
      ...(step.runId ? { runId: step.runId } : {}),
      title: words.title,
      category: { word: family, label: HALT_CATEGORY_LABELS[family] },
      need: words.need,
      how: words.how,
      humanStep: humanStepView({
        kind: step.kind, title: step.title, where: step.where, state: step.state, stepId: step.id,
        ...(step.lines ? { lines: step.lines } : {}),
        ...(step.openUrl ? { openUrl: step.openUrl } : {}),
        ...(step.openCommand ? { openCommand: step.openCommand } : {}),
        ...(step.code ? { code: step.code } : {}),
        ...(step.proof ? { proof: step.proof } : {}),
        ...(step.dueWhen ? { dueWhen: step.dueWhen } : {}),
        // A permission item is checked only when its proof is a ref the
        // console reads and it records no wall (#444): the row's offer follows its verbs.
        check: step.kind !== 'permission' || permissionCheckRef(step) !== null,
      }),
      // A step that came due is a new summons: an ack given to its *Coming up*
      // row is older than this, so it no longer hides the row (phase 121).
      since: !upcoming && step.dueAt ? step.dueAt : step.declaredAt,
      // Its window is when the act stops being open — never a relayed
      // question's countdown to an answer by rule (#341).
      ...(step.until ? { openUntil: step.until } : {}),
      // An escalation whose act is a read links to the page that answers it (N-28).
      href: (step.birth === 'supervisor' ? supervisorLinkFor(facts, step.id) : null)
        ?? (planless ? toHash(routeFor('session-ask'))
          : phase != null ? phaseHref(step.slug, phase) : planHref(step.slug)),
      actions: [
        ...(step.kind === 'permission' ? permissionItemActions(step.id, step) : gateBoundActions(step, facts.flags) ?? decisionActions(step) ?? humanStepActions(step.id)),
        // An escalation raised as this item, whose act is pressed in the app
        // (turn-by-turn phase 4): the press rides the item, never its route as text.
        ...(step.birth === 'supervisor' ? supervisorActionFor(facts, step.id) : []),
      ],
    });
  }
  return out;
}

/** The page an escalation's read verb answers on, when the item was raised as one (steady-console phase 25, N-28). */
function supervisorLinkFor(facts: InboxFacts, id: string): string | null {
  return (facts.supervisorCards ?? []).find((candidate) => candidate.kind === 'escalation' && candidate.item === id && candidate.link)?.link?.href ?? null;
}

/** The in-app press of the escalation an item was raised as, if it has one. */
function supervisorActionFor(facts: InboxFacts, id: string): InboxAction[] {
  const card = (facts.supervisorCards ?? []).find((candidate) => candidate.kind === 'escalation' && candidate.item === id && candidate.action);
  return card?.action ? [escalationAction(card.action, facts.flags)] : [];
}

/* ------------------------------------------------------------------ *
 * The build
 * ------------------------------------------------------------------ */


/**
 * A `silent` episode on a record still holds (steady-console phase 23, N-14):
 * it began within the lane's current attempt — not before its process started
 * — and the lane has worked since it began only if its last output is newer
 * and no retry burst is pending. `lastOutputAt` stamps retries too, and the
 * silent clock is the PRODUCTIVE one, so output that may be a retry burst
 * alone leaves the episode standing. A record written before the liveness
 * stamp existed has no such clocks, and its episode is believed.
 */
export function silentEpisodeHolds(
  since: string | null | undefined,
  liveness: { procStartedAt?: string | null; lastOutputAt?: string | null; retries?: { count: number } | null } | null | undefined,
): boolean {
  const began = Date.parse(since ?? '');
  if (!Number.isFinite(began)) return false;
  const attemptAt = Date.parse(liveness?.procStartedAt ?? '');
  if (Number.isFinite(attemptAt) && began < attemptAt) return false;
  const spokeAt = Date.parse(liveness?.lastOutputAt ?? '');
  return !(Number.isFinite(spokeAt) && spokeAt > began && !liveness?.retries?.count);
}
/**
 * Everything that needs a person, in one list, sorted worst-and-oldest first.
 *
 * Pure: no filesystem, no subprocess, no clock but the `now` it is handed. The
 * caller gathers, this decides, the route performs.
 *
 * `options.all` is not a fact about the world — it is the request's own
 * `?all=1` — which is why it is a third argument rather than a field on
 * `InboxFacts`. Two-argument calls behave as the route's default: acknowledged
 * items are hidden.
 */
export function buildInbox(facts: InboxFacts = {}, now: number = Date.now(), options: InboxOptions = {}): InboxView {
  const drafts = [
    ...errandDrafts(facts),
    ...approvalDrafts(facts),
    ...questionDrafts(facts),
    ...sessionAskDrafts(facts),
    ...planDrafts(facts),
    ...signInDrafts(facts, now),
    ...accountDrafts(facts, now),
    ...mcpDrafts(facts),
    ...lockDrafts(facts),
    ...treeConfigDrafts(facts),
    ...treeLockDrafts(facts),
    ...stallDrafts(facts, now),
    ...rulingDrafts(facts, now),
    ...policyDrafts(facts, now),
    ...conflictDrafts(facts),
    ...clashZoneDrafts(facts),
    ...isolationDrafts(facts),
    ...healthDrafts(facts),
    ...instanceHealthDrafts(facts),
    ...issueDrafts(facts),
    ...messageDrafts(facts),
    ...humanStepDrafts(facts),
  ];

  // Dedupe by id, first writer wins. The builders are written so that two
  // drafts with one id cannot happen (see ISSUE_KINDS_OWNED_ELSEWHERE and the
  // `builtIn` skip); this is the belt, because a duplicate id would mean one
  // ack silencing two rows and the operator seeing the same ask twice.
  const seen = new Set<string>();
  const items: InboxItem[] = [];
  // Every row that asks a person for an act is an item of Your turn (phase 132).
  const steps = new Map((facts.humanSteps ?? []).map((step) => [step.id, step]));
  // A card a permission item's Grant presses (control-tower phase 135) is that
  // ITEM's row — the widen card is no longer a card of its own.
  const cards = new Map((facts.humanSteps ?? []).flatMap((step) => {
    const grant = step.kind === 'permission' ? step.permission?.grant : undefined;
    return grant && 'approvalId' in grant ? [[grant.approvalId, step] as const] : [];
  }));
  // One gate is one item (steady-console phase 25, N-27): a run parked on a
  // phase's manual gate asks what that gate's own row asks, so its errand row
  // takes the gate row's view — the two fold into the gate's item.
  const gateViews = new Map(drafts.filter((draft) => draft.kind === 'gate' && draft.phase != null).map((draft) => {
    const id = inboxItemId({ kind: 'gate', slug: draft.slug, phase: draft.phase });
    return [`${draft.slug}:${draft.phase}`, turnOf(draft, id, () => undefined)] as const;
  }));
  // The item a session's wait raised (steady-console phase 29, N-6): its ask row is that item's.
  const prompts = new Map((facts.humanSteps ?? []).flatMap((step) => {
    const ref = step.source?.kind === SESSION_PROMPT_SOURCE ? parsePromptRef(step.source.ref) : null;
    return ref ? [[ref.sessionId, step] as const] : [];
  }));
  for (const draft of drafts) {
    const item = mint(draft);
    if (seen.has(item.id)) continue;
    const own = turnOf(draft, item.id, (id) => steps.get(id), (cardId) => cards.get(cardId), (session) => prompts.get(session));
    const gate = draft.kind === 'errand' && GATE_ERRANDS.has(String(draft.subject ?? '')) && own?.record !== 'ledger'
      ? gateViews.get(`${draft.slug}:${draft.phase}`) : undefined;
    const turn = gate ?? own;
    // The card's words ride the row (turn-by-turn phase 10): what the Runs
    // home, the bell and a push say is what the card says.
    if (turn) {
      const step = turn.record === 'ledger' ? steps.get(turn.item) : undefined;
      // The title rule (#377): a row that asks a person leads with the act in
      // sentence case and at most 80 characters, as its card does; the whole
      // words ride along as `headline` when they had to be cut.
      const said = shortTitle(item.title);
      if (said.headline) item.headline = said.headline;
      item.title = said.title;
      item.turn = withRowWords(turn, {
        state: step?.state ?? rowState(item.humanStep),
        dueWhen: step?.dueWhen ?? item.humanStep?.dueWhen ?? null,
        // A snooze and a hold (steady-console phase 25, #561 and N-27): the row
        // sits under Coming up with its card, and the bell counts neither.
        snoozeUntil: step?.snoozeUntil ?? null,
        heldUntil: step?.heldUntil ?? null,
        heldFor: step?.heldFor ?? null,
        hasOptions: Boolean(item.options?.length || step?.options?.length),
        // A run request is a yes or a no (turn-by-turn phase 6): `turnView`
        // gives its item the approval block the row does not carry.
        hasApproval: Boolean(item.approval) || Boolean(step && isRunRequestOf(step)),
        now,
      });
    }
    seen.add(item.id);
    const ack = ackFor(facts.acks, item.id, item.since, item.fingerprint, now);
    if (ack) {
      if (!options.all) continue;
      item.ack = ack;
    }
    items.push(item);
  }

  return { items: sortInbox(items), generatedAt: new Date(now).toISOString() };
}

/**
 * Every id the current facts can produce, acknowledged or not — what
 * `pruneAcks` must be given as its keep-set.
 *
 * A separate pass rather than a flag on `buildInbox` because the route needs
 * both answers from one snapshot: the list to show, and the full id space to
 * prune against. Deriving the second from a filtered first would delete the ack
 * of every item the filter just hid, which is the opposite of what an ack does.
 */
export function inboxIds(facts: InboxFacts = {}, now: number = Date.now()): string[] {
  return buildInbox(facts, now, { all: true }).items.map((item) => item.id);
}

/* ------------------------------------------------------------------ *
 * The acks file
 *
 * Small, written rarely, read at boot: the `mcp/store.ts` shape — synchronous,
 * a `version: 1` envelope, mkdir 0700, temp-then-rename, 0600, and a read half
 * that degrades to empty and warns only on a non-ENOENT error. No debounce:
 * `notifications.ts` needs one because it rewrites a growing log on every
 * announcement; this file is touched when a person presses a button.
 *
 * Every function takes its directory as a parameter so a test never goes near
 * the operator's real state directory — the `launcher.ts` rule, for the same
 * reason. `INBOX_ACKS_DIR` is the one the console actually uses.
 * ------------------------------------------------------------------ */

/** Where the console's own acks live. Per instance, like approvals and push. */
export const INBOX_ACKS_DIR = INSTANCE_STATE_DIR;

const ACKS_FILENAME = 'inbox-acks.json';

/**
 * How many acks the file may hold.
 *
 * An ack is written per press and removed by `pruneAcks` when its item goes
 * away — but a console whose route forgets to prune would grow the file
 * forever, and a JSON file read synchronously at boot is exactly the wrong
 * place for unbounded growth. Oldest go first.
 */
const MAX_ACKS = 2000;

/** An ack this old is dropped even if its item is still asking. Six weeks. */
const DEFAULT_ACK_MAX_AGE_MS = 42 * 24 * 60 * 60 * 1000;

type AcksFile = { version: 1; acks: Record<string, InboxAck> };

export function acksFile(dir: string): string {
  return join(dir, ACKS_FILENAME);
}

/** An unreadable or absent acks file degrades to "nothing is acknowledged". */
export function readAcks(dir: string = INBOX_ACKS_DIR): Record<string, InboxAck> {
  try {
    const parsed = JSON.parse(readFileSync(acksFile(dir), 'utf8')) as AcksFile;
    if (parsed?.version === 1 && parsed.acks && typeof parsed.acks === 'object') {
      const out: Record<string, InboxAck> = {};
      for (const [id, ack] of Object.entries(parsed.acks)) {
        if (!id || !ack || typeof ack.at !== 'string') continue;
        out[id] = {
          at: ack.at,
          ...(typeof ack.by === 'string' && ack.by ? { by: ack.by } : {}),
          ...(typeof ack.fingerprint === 'string' && ack.fingerprint ? { fingerprint: ack.fingerprint } : {}),
          ...(typeof ack.absentSince === 'string' && ack.absentSince ? { absentSince: ack.absentSince } : {}),
        };
      }
      return out;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.warn('inbox.acks.unreadable', { error: (error as Error).message });
    }
  }
  return {};
}

function writeAcks(dir: string, acks: Record<string, InboxAck>): void {
  const entries = Object.entries(acks);
  // Oldest first, so the slice keeps the newest MAX_ACKS.
  if (entries.length > MAX_ACKS) {
    entries.sort((a, b) => (Date.parse(a[1].at) || 0) - (Date.parse(b[1].at) || 0));
    entries.splice(0, entries.length - MAX_ACKS);
  }
  const body: AcksFile = { version: 1, acks: Object.fromEntries(entries) };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = acksFile(dir);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, target);
}

/**
 * Acknowledge one item — seen, not cleared.
 *
 * `at` is a parameter so a test can stamp one, and because the staleness rule
 * compares it against the item's own `since`: an ack stamped from a clock the
 * caller controls is the only way to test "the thing came back".
 *
 * `fingerprint` is the answered item's (#532) — the service stamps it from the
 * last build, so the ack answers THAT conflict and no later one.
 */
export function writeAck(
  dir: string, id: string, by?: string, at: string = new Date().toISOString(), fingerprint?: string,
): InboxAck {
  const ack: InboxAck = { at, ...(by ? { by } : {}), ...(fingerprint ? { fingerprint } : {}) };
  const acks = readAcks(dir);
  acks[id] = ack;
  writeAcks(dir, acks);
  return ack;
}

/**
 * Acknowledge many at once — one read, one write.
 *
 * `writeAck` is read-modify-write-the-whole-file, which is correct for one and
 * wrong for seventeen: the file holds up to 2000 entries, so a bulk press
 * would rewrite it seventeen times and fsync-rename seventeen times to record
 * a change it could have made once.
 *
 * Returns the ack stamped against each id, in the order given, so a caller can
 * report per item instead of one boolean for the batch.
 */
export function writeAckMany(
  dir: string,
  ids: string[],
  by?: string,
  at: string = new Date().toISOString(),
  fingerprints: Readonly<Record<string, string>> = {},
): Record<string, InboxAck> {
  const acks = readAcks(dir);
  const written: Record<string, InboxAck> = {};
  for (const id of ids) {
    const fingerprint = fingerprints[id];
    const ack: InboxAck = { at, ...(by ? { by } : {}), ...(fingerprint ? { fingerprint } : {}) };
    acks[id] = ack;
    written[id] = ack;
  }
  if (ids.length) writeAcks(dir, acks);
  return written;
}

/**
 * Un-acknowledge many at once. Answers per id, because "some of them were not
 * acked" is a different fact from "the call failed" and the undo path needs to
 * be able to tell them apart.
 */
export function removeAckMany(dir: string, ids: string[]): Record<string, boolean> {
  const acks = readAcks(dir);
  const removed: Record<string, boolean> = {};
  let touched = false;
  for (const id of ids) {
    const had = id in acks;
    removed[id] = had;
    if (had) {
      delete acks[id];
      touched = true;
    }
  }
  if (touched) writeAcks(dir, acks);
  return removed;
}

/** Un-acknowledge one item. False when there was nothing to remove. */
export function removeAck(dir: string, id: string): boolean {
  const acks = readAcks(dir);
  if (!(id in acks)) return false;
  delete acks[id];
  writeAcks(dir, acks);
  return true;
}

/**
 * Drop acks for items that are no longer asking, and acks that have gone stale
 * with age.
 *
 * This is the second half of the un-ack rule, and it is what makes an ack safe
 * on an item with no clock. An account that is signed out records no WHEN, so
 * `since` is empty and no timestamp comparison can tell a returning sign-out
 * from the one that was acknowledged. Absence can: the item vanished from the
 * build when the account was signed in, its ack was pruned then, and when the
 * account signs out again the item comes back unacknowledged.
 *
 * `keep` must therefore be EVERY id the current facts produce — `inboxIds`,
 * not the filtered list — or pruning would delete the acks of exactly the items
 * the filter hid, un-acking everything on the next request.
 *
 * A `conflict` ack is the exception (steady-console phase 10, #532): its item
 * is computed from runner caches one build can lack — a run's git facts
 * missing for one build un-acked a card a person had answered Leave — so its
 * absence is stamped (`absentSince`) and it is dropped only after
 * `ACK_ABSENT_GRACE_MS` of it; back within the grace, the stamp is cleared.
 *
 * Returns how many were dropped. Writes nothing when nothing changed.
 */
export function pruneAcks(
  dir: string,
  keep: Iterable<string>,
  options: { maxAgeMs?: number; now?: number } = {},
): number {
  const acks = readAcks(dir);
  const ids = keep instanceof Set ? keep : new Set(keep);
  const now = options.now ?? Date.now();
  const maxAge = options.maxAgeMs ?? DEFAULT_ACK_MAX_AGE_MS;

  let dropped = 0;
  let stamped = false;
  for (const [id, ack] of Object.entries(acks)) {
    const at = Date.parse(ack.at);
    const tooOld = Number.isFinite(at) && now - at > maxAge;
    const absent = Date.parse(ack.absentSince ?? '');
    const graceOver = Number.isFinite(absent) && now - absent >= ACK_ABSENT_GRACE_MS;
    if (ids.has(id) && !tooOld && !graceOver) {
      if (ack.absentSince) { delete ack.absentSince; stamped = true; }
      continue;
    }
    if (!tooOld && !ids.has(id) && parseInboxItemId(id)?.kind === 'conflict' && !graceOver) {
      if (!ack.absentSince) { ack.absentSince = new Date(now).toISOString(); stamped = true; }
      continue;
    }
    delete acks[id];
    dropped += 1;
  }
  if (dropped || stamped) writeAcks(dir, acks);
  return dropped;
}

/** Forget every ack — the reset behind a "clear acknowledgements" control. */
export function clearAcks(dir: string): void {
  try {
    rmSync(acksFile(dir), { force: true });
  } catch (error) {
    log.warn('inbox.acks.unclearable', { error: (error as Error).message });
  }
}

/**
 * The human label of an errand's situation, for a surface that wants to say
 * WHAT kind of stop it was rather than repeat the errand's own sentence.
 * Re-exported from the shared model so a caller needs one import, not two.
 */
export function situationTitle(key: string | undefined): string {
  const { id, sub } = parseSituationKey(key ?? '');
  return situationLabel(id, sub);
}
