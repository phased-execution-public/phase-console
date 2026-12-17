/**
 * `RunnerLoop` — link 3 of the `Runner` chain.
 *
 * One contiguous section of a class that outgrew one file. The chain is a
 * FILE boundary, not a design boundary: members keep their order, their
 * bodies and their single prototype, so `Runner` behaves exactly as it did
 * when this was one declaration — including for the tests that reach its
 * private members. `protected` here means "another link uses it", nothing
 * more. Read the chain in order; `runner.ts` holds the concrete class.
 */
import { doorActor } from '../actor.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { log } from '../log.ts';
import { onShutdown, offShutdown } from '../lifecycle.ts';
import { run as engineRun, describeUnreadable, readMemoryBlock, readBootPrompt, readGateStatus, readLint, readNotes, readText, type Board, type GateStatus, type Unreadable } from '../engine.ts';
import { FOLLOW_UP_RUNG, reviewHoldNote } from '../review.ts';
import {
  DEFAULT_REVIEWER_POLICY, parseReviewerReport, reviewerLabel, reviewerPrompt,
  type ReviewerVerdictPolicy,
} from '../reviewer.ts';
import { credentialsDirective, freshGraphs, knowledgeGraphDirective, mcpDirective, skillDirective, ultracodeDirective } from '../skills.ts';
import { graphToolOf, refreshGraphs } from './graph-refresh.ts';
import { policyForKey } from './policy.ts';
import {
  classify, fallbackChain, limitBucket, nextModel, resetWaitUntil, MODEL_FALLBACK, type Disposition,
} from './errors.ts';
import { continueMcpParkedRecord, type McpContinueResult } from './mcp-park.ts';
import { laneSessionName, markFor, spawnClaude, type SpawnFn, type SpawnHandle, type SpawnOutcome, type StreamEvent } from './spawn.ts';
import { killLadder, stopWhereItStands, wake } from './signals.ts';
import { capsFor, remainingTurns, type Cap } from './session-record.ts';
import { closeWaitEntry, evaluateWait, hoursText, parkedMsOf, waitBudgetFact, waitsMaxOf, type WaitBudget } from './wait-budget.ts';
import { budgetFact, budgetHeadline } from '../../shared/budget-model.js';
import { pollableRefs, standingWait, stillLiveRefs } from '../watch-refs.ts';
import {
  lastFinishedPhase, ultraReviewJob, ULTRAREVIEW_EVENTS,
} from './ultrareview.ts';
import {
  FREEZE_ESCALATE_MS, checkpointFrozenRecord, escalatePersistedFreeze, freezeVerdict,
  type PersistedEscalation,
} from './freeze.ts';
import { extractCommands, resolveLead, unresolvableLeads, verifyPhase } from './verify.ts';
import { baselineBootBlock } from './verify-ledger.ts';
import { loadVerifyEnv, type VerifyEnv } from './verify-env.ts';
import {
  failureContext, resumeBrief, resumeInstruction, unblockBrief, type BriefFacts,
} from './failure-context.ts';
import {
  applyEvent, evaluateStall, isProductiveEvent, livenessOf, newLaneSignals, stallThresholds,
  type LaneLiveness, type LaneSignals, type StallState, type StallThresholds,
} from './liveness.ts';
import { ingestRulings, rulingsFile, type Ruling } from './rulings.ts';
import type { PhasePluginSet } from './loads.ts';
import {
  acquireLane, checkAvailable, copyEnvFiles, discardFreshMounts, discardFreshTree,
  ensureIntegration, ensureDetachedIntegration, ensureMirror, landLane, holdsBranch, landIntegration, pruneRun, reclaimBranch, defaultBranchOf, sweepUnmanaged, deleteMergedBranches,
  lockTree, resolveRootBase, worktreeLockReason, copyIncluded, type BaseResolution, type ForeignLock,
  baseBranch, checkedOutIn, commitOf, commitsWithPaths, parseGitmodulesPaths, realish, runBranches, holdsDetached, type Reclaim,
  pruneRunTree, reattachMirror, refreshMirrorMounts, repairMirror, resolveMounts, runSetup, scopeConfined, sweepStale, validateMirror,
  linkMirrorLayout, unlinkMirrorLayout,
  partitionScope,
  ISOLATION_PARKS, REFUSAL_FIX, REFUSAL_REASON, UNUSABLE_TREE, heldElsewhere, detachHandTree, worktreesRoot,
  type LandResult, type LaneNames, type MirrorMount, type Quarantined, type StructuralConflict, type WorktreeRefusal,
  ensureStaging, uncoveredCommits, STAGING_BRANCH, returnTree,
  landingProofInputs, landingProofs, reseatLandedBranch, reseatLandedMounts, type LandingProof, type Reseat,
} from './worktree.ts';
import {
  foreignTrees, foreignTreeWarning, readHolds, readTrees, reposUnder, removeHold, writeHold, type TreeHold,
} from './tree-state.ts';
import { runFile } from './run-paths.ts';
import {
  classifySituation, collectEvidence, situation as situationOf, workEvidence,
  type EvidenceDeps, type PhaseEvidence, type Situation,
} from './situation.ts';
import {
  accountRung, errandFor, nextRung, rungKey, rungsFor, DEFAULT_LADDER_CAPS, PERSON_SLOT_BY, type LadderCaps, type Rung,
} from './ladder.ts';
import type { RungRecord } from './state.ts';
import {
  childrenOf, latestEnding, loadRun, newRun, phaseRecord, procIdentity, retirePhaseHalt, saveRun, pidAlive, pidHoldsWork, processState, IN_FLIGHT, SETTLED,
  setPhaseState, consumeDeclaration, DECLARATION_CONSUMED_EVENT, endLockWait, isSessionGone,
  PHASE_IN_FLIGHT, reconcileRecordsAgainstBoard, mcpReasonText, prepareReboard, resetForRetry, consoleStoppedNote, scopeLeftOpen, scopeNotDoneSentence,
  settleInFlightRecords, consoleRunsDir, type Autonomy, type BoardingBrief, type BoardingHint, type ChildRef, type Errand, type HaltHolder, type HaltKind,
  type McpDegradation, type McpPolicy,
  type OnLimitPolicy, type PhaseOptions, type PhaseRecord, type PreflightWarning,
  type RunState, type PhaseStatus, type RunStatus, type VerifySummary,
  syncWaitClock, retireSpentBudget, carryWaitClock,
  setRunState, owesVerification, onRetryStormPark,
} from './state.ts';
import { PHASE_HALT_KINDS, isPersonErrand } from '../../shared/recovery-model.js';
import { fleetHoldSentence, SHUTDOWN_CONTINUES } from '../../shared/orchestration-model.js';
import { consumeOutcome, outcomeFileFor, readOutcome, type PhaseOutcome } from './outcome.ts';
import {
  AdmissionAborted, AdmissionCapped, AdmissionSerial, AdmissionWithdrawn, applyScopeFence, autopilotOwner, type Scheduler, type ScopeGrant, type SessionPeerView,
} from './scheduler.ts';
import { claimsDisjoint, formatScope, normalizeToken, scopesIntersect, SHARED_CHECKOUT_TOKEN, uncoveredTokens } from '../../shared/scope.js';
import { creditDrift, declaredScope } from './scope-drift.ts';
import { closeQueueEpisode, foldRunBlocked, restartedAt } from './queue-episodes.ts';
import { boardingOrderOf } from './boarding-order.ts';
import { withdrawnReason } from '../../shared/orchestration-model.js';
import { resolvePhaseChoice, resolvePermissionMode } from '../../shared/run-settings.js';
import { gitOverrideInstruction, readPlanBranch } from '../prelude.ts';
import {
  ISOLATED, SETTLE_UNSUPPORTED_MULTI, settleOf, WORKTREE_DEFAULTS,
  directiveIsolates, reclaimModeOf, detachedRef, type SettleStrategy,
} from '../../shared/worktree-model.js';
import { DEFAULT_BASE_BRANCH, landPolicyOf } from '../../shared/landing-model.js';
import { runEndedBadly, runResumable } from '../../shared/run-lifecycle.js';
import { Journal } from './journal.ts';
import { Transcript } from './transcript.ts';
import { checkAuth, type AuthStatus } from './auth.ts';
import {
  buildSettings, writeSettingsFile, loadPolicyFor,
  type Approvals, type PermissionProfile,
} from './approvals.ts';
import {
  CLOSEOUT_MAX_TURNS, DEFAULT_BUDGET_RAISE_PCT, ENGINE_BUSY_BACKOFF_MS, ENGINE_BUSY_MAX_WAITS, LADDER_STATES, ladderClassifies, LEASE_REFRESH_MS, LIMIT_ACTION_COOLDOWN_MS, LIMIT_RETRY_BURST, LIMIT_RETRY_WINDOW_MS, LIVENESS_GIT_EVERY_MS, LIVENESS_TICK_MS, LOCK_BACKOFF_MAX_MS, LOCK_CAP_PARK_BY_CAP, LOCK_CAP_PARK_NOTE, LOCK_WAIT_CAP_MS, lockStatusHolder, PROVISIONAL_LEASE_S, PROVISIONAL_REFUSAL_LIMIT, MAX_ATTEMPTS, MAX_INJECT_KEYS, MCP_AUTH_PARK_NOTE, MCP_PARK_NOTE, SHUTDOWN_LADDER_MS, SIGTERM_GRACE_MS, TEARDOWN_SETTLES, VERIFICATION_PARK_NOTE, VERIFY_ANSWER_MS, VERIFY_TIMEOUT_MS, DEFAULT_WAIT_BUDGET_MS, WAIT_DEFAULT_MS, WAIT_MAX_PER_PHASE, applySettings, authRefusal, briefForRung, answeredStepsBlock, closeoutPrompt, condenseSaid, consoleFilesBlock, escalateModel, fixVerificationInstruction, frameQuestion, frameSteer, mergeQueuePrompt, lateMessagesBlock, messagesBlock, pinnedNotesBlock, prBlockText, preflight, raiseEffort, reasonOf, retryAddendumBlock, survivingChildren, ultracodeOn, unattendedDirective, waitResumePrompt, wakeSignal, type AskResult, type Lane, type McpResolution, type ReboardRequest, type RecoverMode, type RecoverOptions, type RunSettingsPatch, type RunnerDeps, type RunnerEvent, type StartOptions,
  LOCK_MIRROR_ENV,
} from './runner-core.ts';
import { reboardResumeBrief, resumePolicyInstruction, sessionLostInstruction, settleVehicle, type VettedResume } from './runner-core.ts';
import { consoleSkillDirective } from './runner-core.ts';
import { SCRIPTS_REF } from '../skill-copy.ts';
import { composeLanding } from '../turn/compose.ts';
import type { Runner } from './runner.ts';
import { RunnerControl } from './runner-control.ts';
import { enter, runTraceId } from '../trace.ts';
import { INSTANCE } from '../config.ts';
import { REAP_SAMPLE_MS, sessionReaper } from './reap.ts';
import { KEEPER_STATUSES, LANE_UNKEPT_EVENT, keptOnJobsAlone, laneUnkeptData } from './state.ts';
import { credentialTurnInput } from '../turn/index.ts';
import type { HumanStep } from '../human-steps.ts';

export { KEEPER_STATUSES, keptOnJobsAlone } from './state.ts';

/** A closeout brief's turn cap, as the brief composed it. */
const closeoutBriefTurns = (value: number): Cap => ({ value, source: 'closeout', basis: 'a closeout brief' });

/**
 * "Something asked this run to stop admitting" — as a function, and the
 * function is the load-bearing part.
 *
 * Both callers sit after an `await` and re-test a status the loop top has
 * already tested. TypeScript's flow analysis strips `pausing` and `halting`
 * from `state.status` at those two guards and never re-widens the property
 * across an `await`, so testing them inline is a TS2367 "no overlap" error
 * against a type that is simply wrong: `pause()` (runner-control.ts),
 * `halt()` (runner.ts) and `park()` (runner-control.ts — the approval-timeout
 * hook, from outside this loop while a lane is live) all write that field
 * during exactly those awaits. Passing the value through a parameter restores
 * its declared type, so the check stays the check it was and a misspelled
 * status word is still a compile error.
 *
 * `frozen` belongs here for the same reason and was missing: `freeze()` stops
 * the sessions that EXIST, and said nothing about the next one. A run frozen
 * while the loop sat in an await — or woken afterwards by a docs change — went
 * on to admit a fresh lane and spawn a fresh session underneath a run the
 * console, the card and the badge all called frozen. "Frozen" has to mean the
 * run admits nothing, or it means very little.
 */
function stopAdmitting(status: RunStatus): boolean {
  return status === 'pausing' || status === 'halting' || status === 'frozen';
}

/**
 * One person's press, as a stop boundary's once-only rule names it (#531): the
 * phase and its person-slot hint's own `at` — a second press writes a new hint.
 */
function personPressKey(state: RunState, phase: number): string {
  return `${phase}@${phaseRecord(state, phase).boardingHint?.at ?? ''}`;
}

/**
 * Why a boarding stopped, in the operator's words.
 *
 * One table for all three gates, because they had three copies of the same
 * ternary and only two of them read the verdict they were handed — the last
 * re-derived it from `state`, so a stop that arrived as an abort signal was
 * reported as "the run was stopped" while a freeze would have been reported the
 * same way, which is how a fourth reason had nowhere to appear.
 */
function notStartedReason(
  blocked: 'stopped' | 'halted' | 'pause' | 'frozen', when: string,
): string {
  switch (blocked) {
    case 'pause': return `a pause was armed ${when}`;
    case 'halted': return `the run halted ${when}`;
    case 'frozen': return `the run was frozen ${when}`;
    case 'stopped': return `the run was stopped ${when}`;
  }
}

/**
 * What an operator is told when a lane will not merge (W10).
 *
 * A pure function because the one thing that matters about this sentence is the
 * hardest part to reach through a Runner: a conflict is BY DEFINITION about two
 * pieces of work, and a message naming only the lane that happened to finish
 * second sends whoever reads it to look at half the problem. The audit verified
 * the behaviour by reading it and noted that nothing tested it; this is the
 * shape that can be.
 */
export function laneConflictHalt(opts: {
  phase: number;
  names: Pick<LaneNames, 'runBranch' | 'laneBranch' | 'dir' | 'integration'>;
  files: string[];
  detail: string;
  /** The other lanes live at this instant — the second half of the problem. */
  others: number[];
  /**
   * The conflicted paths that are NOT content clashes — named by kind, because
   * "both added `x`" and "one deleted what the other edited" are judgements
   * about intent that no merge tool and no rebase session is asked to make.
   */
  structural?: StructuralConflict[];
}): string {
  const { phase, names, files, detail, others, structural = [] } = opts;
  return `phase ${phase}'s worktree would not merge into ${names.runBranch}: `
    + `${detail}. Conflicted: ${files.join(', ')}. `
    + (structural.length
      ? `Structural, not a text clash: ${structural.map((c) => `${c.kind} ${c.file}`).join(', ')}. `
      : '')
    + `The merge was ABORTED and nothing was lost — every commit is still on `
    + `${names.laneBranch}, checked out at ${names.dir}. `
    + (others.length
      ? `The other lane(s) that wrote the same branch: ${others.map((p) => `phase ${p}`).join(', ')}. `
      : '')
    + `Resolve it by hand in ${names.integration}, then Retry phase ${phase}.`;
}

/**
 * Who holds a run the drive loop parked with nothing ready, as DATA
 * (control-tower phase 5) — the same facts the park's sentence is built from,
 * one row per phase: what holds it (`HALT_HOLDER_KINDS`) and the ONE verb that
 * clears it (`HALT_HOLDER_VERBS`). The sentence stays for people and for the
 * readers that predate this; phase 17's halt card lists these instead.
 *
 * Every phase appears once, in the order the sentence names them: errands
 * first (a named ask), then the ready records, the blocked handoffs and the QA
 * verdicts that hold the plan. A spent-cap errand is a `cap`, cleared by its
 * setting — a Retry would park it again one second later (#14).
 */
export function haltHolders(input: {
  readyRecords: readonly { p: number; record: PhaseRecord }[];
  /**
   * Every outstanding phase withdrawn from the queue, whatever its board word
   * (steady-console phase 22, #483) — held by the withdrawal, cleared by the
   * queue's Re-queue; Retry refuses it.
   */
  withdrawn?: readonly { p: number; record: PhaseRecord }[];
  errands: readonly { p: number; errand: Errand }[];
  stuck: readonly number[];
  qaHolders: readonly { p: number; verdict: string; blocks?: readonly number[] }[];
  lockCapPark?: (note: string) => boolean;
  mcpPark?: (note: string) => boolean;
  verificationPark?: (note: string) => boolean;
}): HaltHolder[] {
  const lockCap = input.lockCapPark ?? ((note: string) => LOCK_CAP_PARK_NOTE.test(note));
  const mcp = input.mcpPark ?? ((note: string) => MCP_PARK_NOTE.test(note));
  const verification = input.verificationPark ?? ((note: string) => VERIFICATION_PARK_NOTE.test(note));
  const holders: HaltHolder[] = [];
  const seen = new Set<number>();
  const add = (holder: HaltHolder) => { if (!seen.has(holder.phase)) { seen.add(holder.phase); holders.push(holder); } };
  for (const { p, record } of input.withdrawn ?? []) {
    add({ phase: p, kind: 'withdrawn', verb: 'requeue', why: `phase ${p} is ${withdrawnReason(record.queueControl?.withdrawn)}` });
  }
  for (const { p, errand } of input.errands) {
    // A person's ask is answered by the person — "Done — continue", the card's
    // primary button (control-tower phase 88, #124); a Retry that re-read the
    // stale declaration re-derived it. A machine's spent ladder keeps Retry.
    add(errand.cap
      ? { phase: p, kind: 'cap', verb: 'settings', why: errand.need, ...(errand.setting ? { setting: errand.setting } : {}) }
      : {
        phase: p, kind: 'errand', verb: isPersonErrand(errand.situation) ? 'errand-answered' : 'retry', why: errand.need,
        ...(errand.situation ? { situation: errand.situation } : {}),
      });
  }
  for (const { p, record } of input.readyRecords) {
    const note = record.note ?? '';
    const why = note || `phase ${p} is ${record.status}`;
    if (record.status === 'gated') {
      add({
        phase: p, kind: 'gate', verb: 'approve-gate', why,
        ...(record.gate?.detail ? { gate: record.gate.detail } : {}),
        ...(record.gate?.kind ? { gateKind: record.gate.kind } : {}),
      });
    } else if (record.status === 'parked' && mcp(note)) {
      add({ phase: p, kind: 'mcp', verb: 'mcp-continue', why });
    } else if (record.status === 'parked' && verification(note)) {
      add({ phase: p, kind: 'verification', verb: 'retry', why });
    } else if (record.status === 'parked' && lockCap(note)) {
      add({ phase: p, kind: 'lock', verb: 'retry', why });
    } else {
      add({ phase: p, kind: 'retry', verb: 'retry', why: `phase ${p} is ${record.status}${note ? ` (${note})` : ''}` });
    }
  }
  for (const p of input.stuck) {
    add({ phase: p, kind: 'blocked', verb: 'retry', why: `phase ${p}'s handoff is marked blocked — its Outstanding section says why` });
  }
  for (const { p, verdict, blocks } of input.qaHolders) {
    add({
      phase: p, kind: 'qa', verb: 'qa-recover',
      why: `phase ${p} is done but its QA verdict is ${verdict}`
        + (blocks?.length ? `, which holds phase${blocks.length === 1 ? '' : 's'} ${blocks.join(', ')}` : ''),
    });
  }
  return holders;
}

/**
 * The runs each scheduler has driven (#81). A scheduler is the queue, and it
 * dies with the console that made it — so the first drive of a run under a
 * scheduler that has never seen it is a console that came back, and a queue
 * episode still open then was ended by the restart.
 */
const drivenRuns = new WeakMap<Scheduler, Set<string>>();

/**
 * The record half of a park on a SPENT wait budget (control-tower phase 45,
 * #59) — `RunnerLoop.parkOnSpentBudget`'s, and the inbox's for a declaration
 * no runner is driving, so the two cannot drift. See that method for why.
 * Mutates the record and its recovery slot; answers the errand it filed and
 * the `phase.wait-budget-spent` line for the caller's journal.
 */
export function spentBudgetPark(state: RunState, phase: number, opts: {
  ledger: 'waits' | 'budget' | 'watchdog';
  refusal: string;
  budget: WaitBudget;
  declared?: NonNullable<PhaseRecord['declared']>;
  at?: string;
}): { errand: Errand | null; fact: ReturnType<typeof budgetFact>; data: Record<string, unknown> } {
  const record = phaseRecord(state, phase);
  const at = opts.at ?? new Date().toISOString();
  // A park still holding ended here, on its own stamps — the time the phase
  // waits on a spent budget is not charged to the next budget a person gives it.
  closeWaitEntry(record, at);
  record.parkedMs = parkedMsOf(record, Date.parse(at));
  const declared = opts.declared ?? record.declared;
  record.status = 'waiting';
  record.parkedUntil = undefined;
  syncWaitClock(state);
  endLockWait(record);
  if (declared) {
    record.declared = { ...declared, budgetSpent: { at, ledger: opts.ledger } };
    record.parkReason = declared.reason ?? record.parkReason;
    record.watch = declared.watch?.length ? declared.watch : undefined;
  }
  if (!isSessionGone(record, record.sessionId)) record.resumeSessionId ??= record.sessionId;
  const refs = stillLiveRefs(record).map((target) => target.ref);
  // A wait on a ref that still polls is a WAIT (control-tower phase 121, #40's
  // 2026-10-01 asks): its note leads with what it waits on, and nothing below
  // asks a person to re-check by hand what the console is still watching. A
  // `date:` alone is no such ref — it is a clock, and the budget bounded it —
  // and neither is one the watch clock has refused, for good.
  record.note = refs.length
    ? `waiting on ${refs.join(', ')} — its wait budget is spent, so it has no clock of its own and resumes when one lands; ${opts.refusal}`
    : `waiting on a spent wait budget — ${opts.refusal}`;
  const raise = opts.ledger === 'waits'
    ? 'raise the count with `- **Wait count:** <n>` on this phase (or `**Wait count:** <n>` in §Session budget), then Retry'
    : 'raise the budget with `- **Waits on:** <ref> · <max>` on this phase (or `**Wait budget:**` in '
      + '§Session budget), then Retry';
  const slot = ((state.recoveries ??= {})[String(phase)] ??= { attempts: 0, lastAt: at });
  // The budget as a fact (control-tower phase 14, #40) — the limit, what the
  // parks accrued, what was asked — and its headline as the errand's FIRST
  // line: a phase waiting on a spent budget is not "waiting on CI".
  const requested = declared?.requested ? Date.parse(declared.requested) : NaN;
  // Which ledger ran out decides the fact: the COUNT of declared waits is its
  // own budget (#40's 2026-09-28 thread — the 5th wait of a release phase),
  // and a phase stopped by it still has minutes left.
  const fact = opts.ledger === 'waits'
    ? budgetFact({
      budget: 'wait', phase, limit: waitsMaxOf(opts.budget), spent: record.waits ?? waitsMaxOf(opts.budget), unit: 'waits',
      spentOn: (record.waitHistory ?? []).filter((entry) => entry.by !== 'watchdog' && entry.by !== 'ladder')
        .map((entry) => ({ what: `declared ${entry.parkedFrom.slice(11, 16)} UTC` })),
      at,
    })
    : waitBudgetFact(record, opts.budget, {
      now: Date.parse(at), at,
      askedMs: Number.isFinite(requested) ? Math.max(0, requested - Date.parse(declared?.at ?? at)) : null,
    });
  const data = {
    ledger: opts.ledger, refusal: opts.refusal, waits: record.waits ?? 0, parkedMs: record.parkedMs,
    budgetMs: opts.budget.budgetMs, budgetSource: opts.budget.source,
    ...(opts.ledger === 'waits' ? { waitsMax: waitsMaxOf(opts.budget), waitsSource: opts.budget.waitsSource ?? 'default' } : {}),
    watch: refs, parked: true, by: declared?.by ?? 'session', polling: refs.length > 0,
  };
  // Still polling: a wait, with no errand — a budget errand standing from an
  // earlier spend of this phase goes too, or the inbox would still say "needs you".
  if (refs.length) {
    if (slot.errand?.decisionKey === 'budgets') delete slot.errand;
    return { errand: null, fact, data };
  }
  slot.errand = {
    ...errandFor('waiting-external', slot.rungs ?? [], phase, at, null),
    decisionKey: 'budgets',
    need: `${budgetHeadline(fact, 'spent')} — it needs more wait budget for phase ${phase} to wait on a clock again: `
      + opts.refusal,
    budget: fact,
    how: `Nothing it named can be watched, so only a person moves it: ${raise} — or resume its session with a ref to declare.`
      + (opts.ledger === 'waits' ? '' : ' (A plan raises how MANY waits a phase may declare with `- **Wait count:** <n>`.)'),
  };
  return { errand: slot.errand, fact, data };
}

/** `setTimeout`'s ceiling: a longer delay fires at once (Node clamps it to 1 ms). */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The note a gate's hold writes — what `rereadGates` recognises a gate hold by (a review hold writes its own). */
export const GATE_HELD_NOTE = 'gate not clear:';

/**
 * How often a live run re-reads a gate it is holding a phase on (one-pool
 * phase 23, #239): a minute, the watch clock's own floor — a `--gate-status`
 * read is one engine call, and a docs change anywhere reads it at once besides.
 */
export const GATE_REREAD_MS = 60_000;


export abstract class RunnerLoop extends RunnerControl {
  /* ---------------------------------------------------------------- *
   * The loop
   * ---------------------------------------------------------------- */

  /**
   * Clear away a DEAD run's worktrees before this one asks for any.
   *
   * The boot sweep (`service-base.ts`) covers the console that comes back after
   * a crash; this covers the one that never went away — a run killed mid-phase
   * inside a console that kept running leaves the same wedged `integration/`,
   * and the next run of that plan would degrade to a shared checkout with
   * nothing but a `phase.worktree-failed` line to say why. Runs the sweep
   * against THIS plan only, and only for runs this console is not driving.
   *
   * Cheap enough to be unconditional: with no `worktrees/` directory it returns
   * before touching git at all, which is every run of every plan that never
   * opted in.
   */
  /**
   * The base this run's branch is cut from, resolved to a commit, ONCE.
   *
   * Plan first, then the console's preference, then the shipped word — the
   * `mcpPolicy` ordering, and the same justification: the plan's statement is
   * versioned and describes the work, while a preference describes this
   * machine. The resolution is journalled the first time it is asked for,
   * because `run.base-branch {ref, sha, source}` is the only record of WHICH
   * arm answered, and "we forked from main" means four different things.
   *
   * A word that resolves to nothing — an operator's `release/9.9` that does
   * not exist — answers `{}`, and `ensureCheckout` then does what it always
   * did. Said out loud, because forking from the trunk while the journal
   * reports the ref that was asked for would be a record worse than none.
   */
  private async baseFor(): Promise<{ base?: BaseResolution }> {
    const state = this.state!;
    if (this.baseResolved) return this.baseResolved;
    // Four arms, in rank: the plan's line, then the RUN's own word (phase 15
    // — the launch form's, which speaks only where the plan is silent), then
    // the console's preference, then the fresh cut.
    const word = this.deps.planBaseBranch?.(state.slug)
      ?? state.baseBranch
      ?? this.deps.worktreePrefs?.().baseBranch
      ?? DEFAULT_BASE_BRANCH;
    const source = this.deps.planBaseBranch?.(state.slug) ? 'plan'
      : state.baseBranch ? 'run'
        : this.deps.worktreePrefs?.().baseBranch ? 'console' : 'default';
    let base: BaseResolution | undefined;
    try {
      // FETCHED first for the default word, and origin's copy of the trunk
      // whatever the local trunk holds (steady-console phase 22, N-7): this
      // is the ROOT repository, where the console's own docs commits land.
      base = await resolveRootBase(state.root, word);
    } catch {
      // A repository git cannot read is `ensureCheckout`'s problem, not this
      // preamble's: it degrades to the fork it always made.
      base = undefined;
    }
    this.baseResolved = base ? { base } : {};
    // On the RECORD too (phase 15), not only in this process and the journal:
    // the Now page's lane row and the git card read the run file, and "what was
    // every lane cut from" is asked most by whoever arrives after the console
    // that resolved it. Written once; a word that resolved to nothing writes
    // nothing, and the fork then happened wherever `ensureCheckout` put it.
    if (base) state.base = { ref: base.ref, sha: base.sha, source: base.source, declaredBy: source };
    this.record('run.base-branch', {
      asked: word, declaredBy: source,
      ...(base ? {
        ref: base.ref, sha: base.sha, source: base.source,
        ...(base.fetched ? { fetched: base.fetched } : {}),
        ...(base.detail ? { detail: base.detail } : {}),
        // What the fork left out (N-7): commits the local trunk holds that
        // origin's copy lacks — never on a root run branch, and said.
        ...(base.localAhead ? { localAhead: base.localAhead } : {}),
      } : { resolved: false }),
    });
    return this.baseResolved;
  }

  /**
   * Say, once per tree, that a sweep left something alone because somebody
   * else locked it.
   *
   * Once, because a sweep runs at every boot and every drive and the answer
   * does not change until the person unlocks it — a line per drive would be a
   * journal an operator learns to scroll past, which is a journal that has
   * stopped working (the rule `run.isolation`'s refusal gate already follows).
   */
  private reportForeignLocks(locks: readonly ForeignLock[]): void {
    for (const lock of locks) {
      if (this.reportedForeignLocks.has(lock.dir)) continue;
      this.reportedForeignLocks.add(lock.dir);
      this.record('run.worktree-locked-foreign', { dir: lock.dir, reason: lock.reason });
    }
  }

  private async sweepStaleWorktrees(): Promise<void> {
    const state = this.state!;
    // 🔴 EVERY live run of this console, not just this one (SWP-2) — and the
    // same set every run read below states (control-tower phase 110, #175).
    const live: ReadonlySet<string> = new Set([state.id, ...(this.deps.liveRunIds?.() ?? [])]);
    try {
      const result = await sweepStale(state.root, {
        homes: this.worktreeHomes().all,
        slug: state.slug,
        // 🔴 EVERY live run of this console, not just this one (SWP-2). A
        // Runner drives one plan and cannot see past it, so `[state.id]` was
        // the honest answer to a question it could not ask — and `sweepStale`
        // reads "not live" as OVER: a second plan's run sitting between phases,
        // or a second console on the same root, had its checkout
        // `worktree remove --force`'d out from under a live lane. The Service
        // answers; absent (a harness) it is this run's id alone, as before.
        liveRunIds: live,
        children: (runId) => childrenOf(
          loadRun(state.root, state.slug, runId, live) ?? ({ phases: {} } as RunState),
        ).map((child) => child.pid),
        probe: (pid) => pidHoldsWork(pid),
        // Each dead run's OWN word first (phase 15 — the launch form's), then
        // the console's. A run whose file is gone is answered by the console.
        retention: (runId) => loadRun(state.root, state.slug, runId, live)?.worktreeRetention
          ?? this.deps.worktreePrefs?.().retention,
        // A run whose record says it ended badly keeps its tree under
        // `keep-on-failure`: a red run's checkout holds the only copy of what
        // went wrong, and it is the first thing an operator opens.
        failed: (runId) => runEndedBadly(loadRun(state.root, state.slug, runId, live)),
        // …and a run that is only STOPPED — paused, halted, waiting, interrupted
        // with `resumeOnRestart` — keeps every tree it has (#94): another run
        // of this plan, or a second console, sweeping here must not take the
        // mounts it will resume into.
        resumable: (runId) => runResumable(loadRun(state.root, state.slug, runId, live)),
      });
      if (result.removed.length || result.kept.length) {
        this.record('run.worktrees-swept', {
          removed: result.removed.length, kept: result.kept, runs: result.runs,
        });
      }
      this.reportForeignLocks(result.lockedForeign);
      // The registrations the sweep above cannot see, because they were never
      // ours: a prunable one (whose directory is gone and which is still
      // holding a branch) is repaired, and a hand-made checkout on a `pe/*`
      // branch is REPORTED and never removed — it may hold work, and the
      // whole discipline of these sweeps is that a checkout holding work is
      // kept and named.
      // 🔴 EVERY plan's managed directory, not this one's. `managed` is what
      // "the console did not make this" is decided against, so passing one
      // plan's dir made every OTHER plan's lane read as hand-made — reported,
      // on every drive, for trees this console minted itself.
      // `consoleRunsDir` is the parent of all of them.
      const stray = await sweepUnmanaged(state.root, {
        managed: this.managedDirs(),
        // 🔴 …and every MOUNTED repository (MIR-1). A mirror's mounts are
        // worktrees of the submodules, so their registrations live in
        // `.git/modules/<sub>/worktrees/*` and a sweep of the root alone never
        // saw one. A mount whose directory a failed build removed went on
        // holding `pe/<slug>` in that submodule forever, and every later run of
        // the plan refused `branch-in-use` for a checkout nobody could find.
        repos: (state.mountedRepos ?? [])
          .filter(Boolean)
          .map((rel) => join(state.root, rel)),
      });
      if (stray.pruned.length) {
        this.record('run.worktrees-pruned', { unmanaged: stray.pruned });
      }
      // Once per DECISION, not once per drive — the rule every other line in
      // this preamble follows. The set of hand-made trees does not change
      // between drives, and a line an operator learns to scroll past has
      // stopped working.
      const trees = stray.unmanaged.map((tree) => `${tree.dir} (${tree.branch})`);
      const mark = trees.sort().join('|');
      if (trees.length && this.unmanagedNoted !== mark) {
        this.unmanagedNoted = mark;
        this.record('run.worktrees-unmanaged', {
          trees,
          reason: 'a working tree this console did not make is holding a run branch — '
            + 'it is left exactly as it is; switch or remove it if the branch is wanted',
        });
      }
      // …and the branches of this plan's FINISHED runs, once their work is
      // provably on the trunk. Not the live run's own — see `pruneRunBranches`.
      await this.pruneRunBranches(state);
    } catch (error) {
      // A sweep that fails must never stop a run: the worst case is the state
      // the repository was already in.
      log.warn('run.worktree-sweep-failed', { slug: state.slug, error });
    }
  }

  /**
   * Give this RUN its own checkout, or leave it in the console's — and say
   * which, once, in the journal.
   *
   * The per-run counterpart of `acquireWorktree`, and it answers a different
   * question. A LANE exists so two phases of one plan do not fight over one
   * tree; a run CHECKOUT exists so two *runs* whose repository scopes overlap
   * can be admitted at the same time instead of queueing (phase 8 reads
   * `state.checkout` to decide that). Same machinery, same refusal vocabulary,
   * different unit.
   *
   * Every impossibility DEGRADES, none fails the run — a refused run works in
   * the shared checkout with queue semantics, which is exactly what every run
   * did before isolation existed. The one thing that must never happen is a
   * silent degrade: an operator who turned isolation on and got queueing anyway
   * with nothing saying why.
   *
   * The order is not arbitrary. The cheap questions come first, and the two
   * that CREATE something come last, so a refusal leaves nothing on disk:
   *
   *   1. `checkAvailable` — opted in, new-branch, a repo, no submodules.
   *   2. the cap — `worktreeMaxConcurrent` across this console's live isolated
   *      runs. A full checkout per run is the cost the cap exists to bound.
   *   3. scope confinement — every phase's Repos token inside the root, or the
   *      tree would not contain the work (`worktree.ts` §`scopeConfined`).
   *   4. `ensureIntegration` — the tree itself. Its "already checked out at …"
   *      refusal is this feature's `branch-in-use`.
   *   5. the operator's setup command, in a tree this call CREATED. On failure
   *      that fresh tree is discarded: a half-prepared checkout fails a session
   *      somewhere far from the cause.
   *   6. the `.env*` copy, which cannot fail the checkout at all.
   *
   * 🔴 IDEMPOTENT, never memoized, and the difference is a shipped defect.
   * This ran once per run id, because "the tree is a fact about this run,
   * decided once". It is not: `Service.runnerFor` pools ONE `Runner` per plan
   * for the console's lifetime, `drive()` is re-entered by every resume, and
   * the state it would have skipped re-deciding has moved underneath it —
   * a clean settle deleted `workRoot`, or an operator dropped isolation. The
   * memo made a resumed run keep spawning in a tree that no longer existed and
   * claim a carve-out it no longer had. So every step re-runs, and the two
   * that COST something guard themselves instead: `ensureIntegration` adopts a
   * registered tree without touching git, and the setup command runs only for
   * a tree this call minted (`created`).
   */
  private async ensureRunCheckout(): Promise<void> {
    try {
      await this.decideRunCheckout();
    } finally {
      // A Repair checkout press is spent by the decision it was pressed for.
      if (this.state?.repairCheckout) delete this.state.repairCheckout;
    }
  }

  private async decideRunCheckout(): Promise<void> {
    // Before ANY decision about a tree: the previous drive of this plan may
    // still be sweeping the last one away. See `prunePending`.
    if (this.prunePending) { try { await this.prunePending; } catch { /* journalled by the sweep */ } }
    const state = this.state!;

    /**
     * The ONE way this preamble records a refusal.
     *
     * 🔴 One way, because the two times it had two, both defects were in the
     * copy. `ensureIntegration`'s failure branch used to set the three fields
     * inline "so it could report git's own words", and in doing so it omitted
     * `delete state.workRoot` — so a resume that met `branch-in-use` (its tree
     * removed by hand, its branch checked out elsewhere) read `refused` while
     * still pointing at the vanished directory, spawned its session into a cwd
     * that does not exist, and handed it `PE_BRANCH=pe/<slug>`: the carve-out
     * phase 8 admits on, claimed by a run that had just been refused. `reason`
     * is a parameter precisely so that branch has nothing left to justify a
     * second copy.
     */
    const refuse = (refusal: WorktreeRefusal, detail?: string): void => {
      // Gated on the DECISION, not the drive — the mirror of the success path's
      // `!already`, and the same reason. This preamble re-runs on every resume
      // by design, so a permanently-refused run (`scope-outside-root` is what
      // every hub-rooted plan gets, for ever) appended one more identical line
      // each time. That is not news, and a journal an operator learns to scroll
      // past is a journal that has stopped working.
      const changed = state.checkout !== 'refused' || state.isolationRefusal !== refusal;
      state.checkout = 'refused';
      state.isolationRefusal = refusal;
      // 🔴 …and the detached decision goes with the tree, for exactly the
      // reason `workRoot` does one line below. `branchFor` reads `detachAt`,
      // so a refused run that kept it wrote `PE_BRANCH=detached@<sha>` and a
      // lock qualified by a commit its session is not standing at — the
      // shared root is on a branch. Reachable precisely because a detached
      // run's `holding` probe is the one that had no answer at all.
      delete state.detachAt;
      // 🔴 CLEARED, not merely left unset. This is re-evaluated on every drive,
      // so it also runs on a RESUME — and a resume that dropped isolation, or
      // one that meets a refusal the first drive did not, would otherwise keep
      // the tree the first drive minted: `laneRoot` reads `workRoot` before
      // `root`, so the run would report `refused` in the operator's face while
      // every session carried on in the worktree.
      //
      // 🔴 And that is ALL it does. Round 5 made this release the tree too —
      // `pruneRunTree` — on the reasoning that forgetting a path is not giving
      // a resource back. The reasoning was right and the remedy was a
      // catastrophe: `pruneRunTree` calls `pruneRun` with NO phases, so the
      // lane loop that fills `kept` never runs, `kept` is empty however much
      // lane work is on disk, and the terminal `rm -rf <stateDir>/worktrees/
      // <runId>` took every lane checkout of the run with it — including one
      // the settle had deliberately KEPT because it was dirty. A refusal is not
      // allowed to delete a session's uncommitted work.
      //
      // Nothing needs releasing here any more, because nothing that HOLDS a
      // tree reaches this function: `ensureRunCheckout` exempts a run already
      // standing on its checkout from every refusal, which is the other remedy
      // round 5's report offered and the one that cannot lose work. The settle
      // still prunes the tree the ordinary way, with the run's real phases.
      delete state.workRoot;
      delete state.mountedRepos;
      // Kept for the park that follows (`parkRefusedIsolation`) and the inbox
      // errand: git's own words, or the occupied mounts', not only the category.
      if (detail) state.isolationRefusalDetail = detail.slice(0, 2_000);
      else delete state.isolationRefusalDetail;

      if (!changed) return;
      this.record('run.isolation', {
        checkout: 'refused', refusal,
        reason: detail ?? REFUSAL_REASON[refusal],
        ...(detail ? { detail } : {}),
      });
    };

    const names = this.laneNamesFor(0);

    /**
     * Does this run ALREADY stand on its checkout?
     *
     * 🔴 Every refusal below is about TAKING a checkout, and none of them is a
     * question about a run that has already taken one. The preamble re-runs on
     * every drive by design, so without this a resume re-asked them all and a
     * later `yes` — the cap now full, a scope that moved, a plan that gained
     * submodules — took a tree away from a run that had been using it perfectly
     * well. Rounds 1-5 all fixed what that left BEHIND (a record pointing at a
     * vanished tree, then a tree nobody pointed at, then a release that deleted
     * lane work). This asks the question that stops it arising: the slot is
     * spent, so it is not re-competed for, and the refusal takes effect at the
     * NEXT run, where it costs nothing.
     *
     * All three clauses earn their place. `existsSync` because a registration
     * whose directory an operator deleted must fall through to
     * `ensureIntegration`'s rebuild, not be adopted; `holdsBranch` rather than
     * `isRegistered` because a tree switched to another branch is not this
     * run's checkout however registered it is, and adopting it would hand a
     * session `PE_BRANCH=pe/<slug>` for a tree standing elsewhere.
     */
    // Mirror-aware: a mirror is N checkouts, so the question `holdsBranch`
    // answers for a single tree is asked of every mount the manifest names.
    // A mirror whose state file lost `mountedRepos` fails the single-tree
    // probe (the integration dir is not a worktree of the root), falls
    // through to the build, and is re-adopted mount by mount — self-healing.
    // 🔴 …and DETACHED-aware, which the first cut was not. `holdsBranch` can
    // never be true of a tree that owns no branch, so a detached run concluded
    // on EVERY drive that it held nothing, fell through to the build, and met
    // a rebuild path that force-removed the tree the moment the trunk moved.
    // The mirror half was already safe because `validateMirror` learned
    // `manifest.detached`; the single-tree probe had no equivalent until now.
    const standing = state.checkout === 'worktree'
      && Boolean(state.workRoot)
      && existsSync(names.integration);
    // 🔴 A mirror that FAILED this question used to fail it silently, and the
    // caller could only act on the union of three very different facts (MIR-2).
    // The one that actually happens is a mount an operator's — or a session's —
    // `git submodule update` DETACHED, and it is the one that is cheap to
    // repair: the tree is there, it is this run's, and only the ref it stands
    // on is wrong. Falling through to the rebuild instead meets `branch-in-use`
    // on the sibling mount still holding the branch, and the whole run degrades
    // to the shared checkout permanently.
    if (standing && state.mountedRepos?.length) {
      let verdict = await validateMirror(names.integration, names.runBranch, { explain: true });
      // 🔴 A LOST mount is rebuilt, never degraded around (#94). A sweep that
      // read a stopped run as over (fixed in `sweepStale`, but an older console
      // or a person may still do it) left the mirror with holes; the rebuild
      // below then refused and the whole run fell back to the shared checkout,
      // where `pe/<slug>` was still checked out in the surviving mounts. The
      // manifest names every mount, so the repair is exact.
      if (!verdict.ok && verdict.refusal === 'mount-missing') {
        // A mount path a session filled (a clone, a stray checkout) reads as
        // missing too: it is not the mount's registered worktree. The repair
        // quarantines it — by itself when clean and pushed, on a person's
        // confirmed press otherwise (#139) — and never deletes it.
        const fixed = await repairMirror(names, {
          runId: state.id, slug: state.slug, ...this.confirmedRepair(state),
        });
        this.noteQuarantined(fixed.quarantined ?? []);
        this.record('run.mirror-repaired', {
          dir: names.integration, branch: names.runBranch,
          missing: verdict.missing ?? [], created: fixed.created, ok: fixed.ok,
          ...(fixed.detail ? { detail: fixed.detail } : {}),
        });
        if (fixed.refusal === 'mount-occupied') {
          // Standing on a mirror with a hole a person must answer: the run is
          // refused its checkout, by name, and parks (`parkRefusedIsolation`).
          return refuse('mount-occupied', fixed.detail);
        }
        verdict = await validateMirror(names.integration, names.runBranch, { explain: true });
      }
      if (!verdict.ok && verdict.refusal === 'mirror-drifted') {
        const moved = await reattachMirror(names.integration, names.runBranch);
        this.record('run.mirror-drifted', {
          dir: names.integration, branch: names.runBranch,
          drifted: verdict.drifted ?? [],
          reattached: moved.moved,
          ...(moved.ok ? {} : { detail: moved.detail }),
        });
        // A mount a session detached ON the trunk over a squash-landed branch
        // went to what landed, not back to the old tip (#183).
        this.noteReseated(moved.reseated);
      }
    }
    let holding = standing
      && (state.mountedRepos?.length
        ? await validateMirror(names.integration, names.runBranch)
        : state.detachAt
          ? await holdsDetached(state.root, names.integration)
          : await holdsBranch(state.root, names.integration, names.runBranch));

    /**
     * Give the tree back, for the paths that MUST degrade.
     *
     * 🔴 The invariant this preamble owes: a run is never degraded to the
     * shared root while a console-managed tree still holds `pe/<slug>`. Two
     * ways to honour it — don't degrade, or free the branch — and which one
     * applies is not a matter of taste. A refusal about POLICY (the cap, a
     * scope that moved) can simply not apply to a run that already has its
     * tree. A refusal that says the tree itself is UNUSABLE — the repository
     * gained submodules, so the worktree's submodule directories are empty —
     * cannot be waved away, and neither can the operator deliberately turning
     * isolation off. Those degrade, and so they must release.
     *
     * When the tree cannot go — it is dirty, or a lane still has to land in it
     * — it is KEPT, because uncommitted work outranks a tidy branch. Nothing is
     * recorded about that here: the boot prompt asks git who holds the branch
     * at the moment it is written (`heldElsewhere`), which is the only form of
     * the answer that is right for a NEW run meeting this tree, and still right
     * after an operator removes it.
     */
    const release = async (why: string): Promise<void> => {
      try {
        const { removed, kept } = await pruneRunTree(state.root, {
          home: this.worktreeHomes().active, runId: state.id, slug: state.slug,
        });
        if (removed.length || kept.length) {
          this.record('run.worktree-released', { why, removed, kept });
        }
      } catch (error) {
        // Never fails the run: the worst case is the state it was already in.
        log.warn('run.worktree-release-failed', { slug: state.slug, error });
      }
    };

    /** Keep the checkout this run already has, and say so at most once. */
    const keep = (overridden?: WorktreeRefusal): void => {
      state.workRoot = names.integration;
      state.checkout = 'worktree';
      delete state.isolationRefusal;
      delete state.isolationRefusalDetail;
      if (!overridden) return;
      // Gated per run+reason, like every other line this preamble writes: a
      // permanently-out-of-scope run drives more than once, and a journal an
      // operator learns to scroll past has stopped working.
      const mark = `${state.id}:${overridden}`;
      if (this.keptRefusalFor === mark) return;
      this.keptRefusalFor = mark;
      this.record('run.isolation-kept', {
        checkout: 'worktree', refusal: overridden, dir: names.integration,
        reason: `${REFUSAL_REASON[overridden]} — but this run already has its checkout, `
          + 'so it keeps it; the refusal applies to the next run',
      });
    };

    // `checkAvailable` speaks the plan-directive dialect (`'on' | 'off'`); the
    // run's own request is translated into it rather than the check being
    // forked, so "this repository has submodules" has exactly one spelling.
    const refusal = await checkAvailable({
      root: state.root,
      gitMode: state.gitMode,
      directive: state.isolation === ISOLATED ? 'on' : 'off',
    });
    if (refusal === 'not-opted-in') {
      // The default, true of essentially every run. Not a refusal and not
      // journalled: nobody asked for anything.
      //
      // `workRoot` goes for the same reason it goes on a refusal, and this is
      // the path a mid-run DROP arrives on: isolation is one-way DOWN
      // (`RunSettingsPatch.isolation`), so the resume that turned it off lands
      // here, and leaving the field would move nothing at all — the run would
      // read `shared` and keep spawning in the tree.
      //
      // 🔴 And the TREE goes with the pointer. A drop after a dirty settle used
      // to leave the console's own worktree standing on `pe/<slug>` while the
      // run degraded to the shared root — where the boot prompt tells the
      // session to check `pe/<slug>` out, and git answers `fatal: … is already
      // used by worktree at …`. The exemption above makes this the ONLY way to
      // degrade a run that holds a tree, so it is the one path that must get
      // the release right.
      if (holding) await release('isolation was turned off');
      state.checkout = 'shared';
      delete state.workRoot;
      delete state.mountedRepos;
      delete state.isolationRefusal;
      delete state.isolationRefusalDetail;
      // …and the detach decision goes with the shape, exactly as in `refuse()`:
      // this is the SECOND door out of the worktree checkout, and a dropped run
      // that kept `detachAt` wrote `PE_BRANCH=detached@<sha>` for a session
      // working in the shared root — a commit it is not standing at.
      delete state.detachAt;
      return;
    }
    const mirrorable = refusal === 'has-submodules';
    if (refusal && !mirrorable) {
      // A tree that is unusable, or a run that never had a branch to stand on,
      // is not a policy question — see `release`.
      if (holding && !UNUSABLE_TREE.has(refusal)) return keep(refusal);
      if (holding) await release(`the checkout became unusable: ${refusal}`);
      return refuse(refusal);
    }
    if (mirrorable && holding && !state.mountedRepos?.length) {
      // The repository gained submodules under a run holding a ROOT worktree.
      // That tree's submodule directories are empty — the unusable shape — so
      // it is released exactly as before, and the run takes a MIRROR below.
      await release('the checkout became unusable: has-submodules');
      holding = false;
    }

    const prefs = this.deps.worktreePrefs?.() ?? {};
    const cap = prefs.maxConcurrent ?? WORKTREE_DEFAULTS.worktreeMaxConcurrent;
    // Asked of the console, not counted here: this Runner drives one plan and
    // the cap is about the machine's disk. Absent — a harness with no service
    // behind it — means nothing else holds one, which is true of a harness.
    const capped = (this.deps.isolatedCheckouts?.(state.id) ?? 0) >= cap;
    // 🔴 Asked HERE rather than inside `buildRunCheckout`, where it lived, for
    // two reasons. A run that already holds its checkout never reaches the
    // build half at all, so a scope that moved would have overridden a refusal
    // the operator was never told about — silent, which is the one thing this
    // preamble may not be. And it shortens the reserved window below: the check
    // stats the disk, and it creates nothing that a cap slot needs holding for.
    // The documented order is unchanged for a run that is taking a tree:
    // available → cap → scope → create.
    // 🔴 Cell by cell, never the union (#94). One phase naming a repository
    // outside the root refused the checkout for every phase of the plan; now
    // the run is refused only when NOTHING it names is under the root (the hub
    // shape — the checkout would contain nobody's work), and a phase whose own
    // cell reaches outside is refused on its own (`notePhaseOutsideRoot`: its
    // claim is unqualified, `qualificationFor`). The mirror mounts only what
    // the root contains.
    const planScope = this.deps.planScope?.(state.slug) ?? [];
    const split = partitionScope(state.root, planScope);
    const outOfScope = split.outside.length > 0 && split.inside.length === 0;
    // For a superproject, WHICH repositories the scope lives in — resolved even
    // for a holding run, because a scope that moved to the root (or grew a
    // mount) is news the keep-with-override path has to be able to tell.
    let mounts: MirrorMount[] = [];
    let mountsSkipped: string[] = [];
    let mountRefusal: { refusal: WorktreeRefusal; detail: string } | null = null;
    if (mirrorable && !outOfScope) {
      const resolved = await resolveMounts(
        state.root, planScope.filter((token) => !split.outside.includes(normalizeToken(token))),
      );
      if (resolved.ok) {
        mounts = resolved.mounts;
        mountsSkipped = resolved.skipped;
      } else {
        mountRefusal = resolved;
      }
    }
    if (holding) {
      const grows = mirrorable && mounts.length
        ? mounts.some((mount) => !(state.mountedRepos ?? []).includes(mount.rel))
        : false;
      if (!grows || outOfScope || mountRefusal) {
        return keep(capped ? 'cap-reached'
          : outOfScope ? 'scope-outside-root'
            : mountRefusal ? mountRefusal.refusal : undefined);
      }
      // The scope grew: fall through to the build, which adopts every mount
      // that stands and mounts what the plan now names. Growing takes no new
      // slot of the cap — it is still this run's one checkout (one-pool
      // phase 20, #356) — so a full cap never keeps a phase out of its
      // repository.
    }
    if (capped && !holding) return refuse('cap-reached');
    if (outOfScope) return refuse('scope-outside-root');
    if (mountRefusal) return refuse(mountRefusal.refusal, mountRefusal.detail);
    // The repositories this run's checkout will be built out of — one for a
    // single tree, one per mount for a mirror. Both halves below need exactly
    // this list: the reclaim may move only trees of these repositories, and the
    // detached shape resolves each one's own trunk.
    const repos = mirrorable && mounts.length
      ? mounts.map((mount) => ({ rel: mount.rel, source: mount.source }))
      : [{ rel: '', source: state.root }];

    // 🔴 BEFORE anything tries to take the branch, and after every refusal
    // above has had its say. A checkout sitting on `pe/<slug>` is what
    // `ensureIntegration` refuses `branch-in-use` for — and the checkout
    // sitting on it is, overwhelmingly, the operator's own root, because the
    // new-branch strategy told the last session to check it out there. A tree
    // with nothing in it to lose can simply be moved aside; a tree holding
    // work is not touched and its paths ride the refusal.
    // 🔴 …but FIRST, the one holder the reclaim must never move: a PREVIOUS
    // run of this same plan whose `integration/` the settle KEPT (G9). A kept
    // tree is kept for exactly one reason — it held work — so reclaiming it
    // switches somebody's unfinished work off the branch it belongs on, and
    // refusing `branch-in-use` degrades this run for a tree the console made
    // itself and can simply have back. Adopted with the `run.isolation-adopted`
    // line, which is the only trace that this run's checkout is older than it.
    if (!mirrorable && await this.adoptKeptCheckout(state, names.runBranch)) return;

    const dirty = await this.reclaimRunBranch(state, names.runBranch, repos);

    // …and only now can the run know whether it needs the DETACHED shape: the
    // reclaim may just have freed the branch, so asking before it would detach
    // a run that could perfectly well have stood on its own ref.
    await this.decideDetach(state, names.runBranch);

    // 🔴 RESERVED from here, released in the `finally`. Everything past this
    // point AWAITS — a scope check that stats the disk, `git worktree add`, a
    // setup command that may run for ten minutes — while the count above reads
    // `checkout: 'worktree'`, which is not written until the very end. Two runs
    // starting together therefore both saw the pre-count and both passed a cap
    // of one. The reservation is what makes the check mean anything, and it has
    // to be visible to the SERVICE, which is the only thing that can see both.
    this.reservingCheckout = true;
    try {
      if (mirrorable) {
        await this.buildRunMirror(state, names, prefs, refuse, mounts, mountsSkipped, dirty);
      } else {
        await this.buildRunCheckout(state, names, prefs, refuse, dirty);
      }
    } finally {
      this.reservingCheckout = false;
    }
  }

  /**
   * Take the run branch back from a CLEAN checkout that is sitting on it.
   *
   * The wedge this ends is one the console itself creates: the new-branch
   * strategy tells every session to check `pe/<slug>` out, so the operator's
   * own root ends up standing on it — and from then on every run of that plan
   * meets `branch-in-use` and silently degrades to sharing that very checkout,
   * for ever, because nothing ever switches it back.
   *
   * 🔴 Every precondition lives in `reclaimBranch`, not here, and that is
   * deliberate: `previewIsolation` asks the same function with `dryRun` so the
   * preflight and the decide cannot answer differently — the exact dishonesty
   * ("mirror, three mounts" against a decide that always refused) the
   * preflight was built to end.
   *
   * Returns the sentence a refusal should carry when a tree holds work — the
   * `branch-in-use` detail then names the paths, which is the one fact that
   * makes the situation fixable — or null when nothing is in the way.
   */
  /** A person's Repair checkout press, as `ensureMirror`'s option — see `RunState.repairCheckout`. */
  private confirmedRepair(state: RunState): { quarantine?: 'confirmed' } {
    return state.repairCheckout ? { quarantine: 'confirmed' } : {};
  }

  /** One `run.mount-quarantined` line per mount moved aside — where from, where to, and whose word. */
  private noteQuarantined(moved: readonly Quarantined[]): void {
    for (const mount of moved) {
      this.record('run.mount-quarantined', {
        mount: mount.rel || '.', from: mount.dir, to: mount.to, kind: mount.kind,
        ...(mount.branch ? { branch: mount.branch } : {}),
        dirty: mount.dirty, unpushed: mount.unpushed, confirmed: mount.confirmed,
        ...(mount.confirmed && this.state?.repairCheckout ? { by: this.state.repairCheckout.by } : {}),
      });
    }
  }

  /**
   * An isolated run whose checkout was REFUSED parks with an errand
   * (control-tower phase 90, #123 #139). It used to degrade: `refuse()` set
   * `checkout: 'refused'`, `admissionClaim` then gave every phase the shared
   * checkout's token, and a run that asked for its own tree queued for hours
   * behind another plan's run-long branch hold on repositories it never
   * touched — while the only action on offer was "Drop isolation". A run that
   * asked for a checkout of its own never becomes a shared claimant without a
   * person saying so: the park names the refusal and the fix, and dropping
   * isolation is that person's explicit choice.
   *
   * Returns true when the run must not board — it parked, or a halt that
   * already stands keeps its own word (`park` never overwrites one); either way
   * nothing boards in the shared checkout.
   */
  protected parkRefusedIsolation(): boolean {
    const state = this.state;
    if (!state || state.isolation !== ISOLATED || state.checkout !== 'refused') return false;
    const refusal = state.isolationRefusal ?? 'worktree-failed';
    // A STRUCTURAL refusal keeps the visible shared fallback — see
    // `ISOLATION_PARKS` for why parking on it would stop every default run.
    if (!ISOLATION_PARKS.has(refusal)) return false;
    const detail = this.refusalDetail(state);
    this.park(
      `${state.slug} asked for its own checkout and was refused (${refusal}): `
        + `${(detail ?? REFUSAL_REASON[refusal]).replace(/[.\s]+$/, '')}. ${REFUSAL_FIX[refusal] ?? REFUSAL_FIX['worktree-failed']} `
        + 'Nothing boarded in the shared checkout; Drop isolation runs it there instead.',
      null, 'isolation-refused',
    );
    return true;
  }

  /** The refusal's own words for this run — git's, or the occupied mounts' — when it had any. */
  private refusalDetail(state: RunState): string | undefined {
    return state.isolationRefusalDetail;
  }

  /**
   * Before a boarding: does the isolated run's checkout still stand? (RB-1,
   * #123, and the #150 switch.) The drive preamble decides the checkout once
   * per drive, and every boarding after it trusted that answer — so a mirror
   * pruned under a parked run, or holed by a session, was only noticed by the
   * NEXT drive, and a recovery or an automatic resume boarded into it first.
   * Asked at a boundary only (no lane of this run live), so nothing is switched
   * or moved under a working session; a run that must still wait for one says
   * yes and is asked again at the next fill.
   *
   * Also where a shared run's `isolateAtBoundary` is applied — the same
   * boundary, the same decision.
   *
   * Returns false when the run parked (its isolation was refused).
   */
  protected override async checkoutBeforeBoarding(): Promise<boolean> {
    const state = this.state;
    if (!state) return true;
    if (state.isolateAtBoundary) {
      if (this.lanes.size) return true;
      return this.switchToIsolation(state);
    }
    if (state.isolation !== ISOLATED) return true;
    if (this.lanes.size) return true;
    if (state.checkout === 'worktree' && state.workRoot && await this.runTreeStands(state)) {
      // A mirror whose plan now names a repository it lacks GROWS here, at a
      // boundary with no lane live (one-pool phase 20, #356). Measured: a
      // phase added mid-drive with a third repository in its Repos cell was
      // admitted into a mirror of the first two, its baseline red from its
      // own `cd <repo>`, and the session could only park — this
      // returned early on a mirror that stood, so the scope-grew build ran
      // only when a drive started.
      const lacking = await this.mirrorLacks(state);
      if (lacking.length) return this.growMirror(state, lacking);
      // A boundary, no lane live: the moment a branch a release squash-merged
      // can be put on what landed without moving a tree under a session (#183).
      await this.reseatLanded(state);
      // …and the moment a mount no phase scopes follows its fetched trunk
      // (measured-console phase 13, #403): a sibling's tests read it, and one
      // left at the run-start commit read them red for a day. Never fatal.
      if (state.mountedRepos?.length) {
        const fresh = await refreshMirrorMounts({
          integration: state.workRoot, runBranch: this.laneNamesFor(0).runBranch,
          root: state.root, scope: this.deps.planScope?.(state.slug) ?? [],
        }).catch(() => null);
        if (fresh && (fresh.moved.length || fresh.warnings.length)) {
          this.record('run.mirror-refreshed', { dir: state.workRoot, moved: fresh.moved, warnings: fresh.warnings });
          this.persist();
        }
        // …and the layout around a bare mirror's mounts (#516): idempotent, so
        // a boundary links only what the shared root gained since — never fatal.
        await linkMirrorLayout(state.workRoot, state.root, state.mountedRepos).catch(() => null);
      }
      return true;
    }
    const was = state.checkout;
    await this.ensureRunCheckout();
    if (state.checkout === 'worktree') {
      this.record('run.checkout-rebuilt', {
        dir: state.workRoot ?? null, was: was ?? null,
        reason: 'the run\'s checkout did not stand at a boundary, and was rebuilt before the next boarding',
      });
      this.persist();
      return true;
    }
    return !this.parkRefusedIsolation();
  }

  /**
   * The repositories the plan's Repos cells now name that this run's MIRROR
   * does not mount — the same reading the preamble's scope-grew build uses
   * (`partitionScope`, then `resolveMounts`), so the two cannot disagree.
   * Empty for a single-tree run, or when the scope cannot be resolved (the
   * preamble names that refusal itself).
   */
  private async mirrorLacks(state: RunState): Promise<string[]> {
    if (!state.mountedRepos?.length) return [];
    const planScope = this.deps.planScope?.(state.slug) ?? [];
    const split = partitionScope(state.root, planScope);
    if (!split.inside.length) return [];
    const resolved = await resolveMounts(
      state.root, planScope.filter((token) => !split.outside.includes(normalizeToken(token))),
    ).catch(() => null);
    if (!resolved?.ok) return [];
    return resolved.mounts.map((mount) => mount.rel).filter((rel) => !(state.mountedRepos ?? []).includes(rel));
  }

  /**
   * Grow a standing mirror to mount what the plan now names (#356), through
   * the one preamble that builds it — journalled `run.mirror-grown`. A mirror
   * that could not grow never boards a phase into a tree without its
   * repository: the run parks `isolation-refused`, naming the repositories.
   */
  private async growMirror(state: RunState, lacking: readonly string[]): Promise<boolean> {
    const before = [...(state.mountedRepos ?? [])];
    await this.ensureRunCheckout();
    const after = state.mountedRepos ?? [];
    const added = after.filter((rel) => !before.includes(rel));
    const still = lacking.filter((rel) => !after.includes(rel));
    if (state.checkout === 'worktree' && !still.length) {
      this.record('run.mirror-grown', { dir: state.workRoot ?? null, added, mounts: [...after] });
      this.persist();
      return true;
    }
    if (state.checkout === 'refused') return !this.parkRefusedIsolation();
    this.record('run.mirror-grow-refused', {
      dir: state.workRoot ?? null, lacking: still, mounts: [...after],
      ...(state.isolationRefusal ? { refusal: state.isolationRefusal } : {}),
    });
    this.persist();
    this.park(
      `${state.slug}'s plan now names ${still.map((rel) => `\`${rel}\``).join(', ')}, which this run's checkout `
        + `does not mount, and the checkout could not grow to mount ${still.length === 1 ? 'it' : 'them'}. `
        + 'Nothing boarded into a tree without its repository: initialise the repository in the run root '
        + '(`git submodule update --init <path>`) and Retry, or Drop isolation to run in the shared checkout.',
      null, 'isolation-refused',
    );
    return false;
  }

  /**
   * The isolated checkout this run holds, asked of the disk — the preamble's
   * `holding`, without its repairs. Of `workRoot`, never of this run's own
   * `integration/` path: an ADOPTED checkout (a previous run's kept tree,
   * `adoptKeptCheckout`) lives under another run's directory.
   */
  private async runTreeStands(state: RunState): Promise<boolean> {
    const tree = state.workRoot;
    if (!tree || !existsSync(tree)) return false;
    const runBranch = this.laneNamesFor(0).runBranch;
    return state.mountedRepos?.length
      ? validateMirror(tree, runBranch)
      : state.detachAt
        ? holdsDetached(state.root, tree)
        : holdsBranch(state.root, tree, runBranch);
  }

  /**
   * Apply `isolateAtBoundary` (#150): the run asks for its own checkout from
   * here on, and the preamble takes one exactly as it would at launch —
   * reclaiming the run branch from the shared root when that tree is clean. A
   * checkout the preamble refuses leaves the run SHARED, as it was, and says
   * why: the switch was an escape the operator offered, and failing it must
   * not stop a run that was working.
   */
  private async switchToIsolation(state: RunState): Promise<boolean> {
    const asked = state.isolateAtBoundary!;
    delete state.isolateAtBoundary;
    if (state.gitMode !== 'new-branch' || state.checkout === 'worktree') {
      this.persist();
      return true;
    }
    state.isolation = ISOLATED;
    await this.ensureRunCheckout();
    // Re-read: the preamble moved it, which the narrowing above cannot know.
    if (this.state?.checkout === 'worktree') {
      this.record('run.isolation-switched', {
        dir: state.workRoot ?? null, branch: `pe/${state.slug}`, by: asked.by, asked: asked.at,
      });
    } else {
      const refusal = state.isolationRefusal;
      delete state.isolation;
      state.checkout = 'shared';
      delete state.isolationRefusal;
      delete state.isolationRefusalDetail;
      this.record('run.isolation-switch-refused', {
        by: asked.by, refusal: refusal ?? null,
        reason: `${refusal ? REFUSAL_REASON[refusal] : 'the checkout could not be taken'} — the run stays in the shared checkout`,
      });
    }
    this.persist();
    return true;
  }

  /**
   * Take over a previous run's KEPT `integration/`, when it is this plan's own.
   *
   * The shape: a run settles `keep`, or its prune leaves the tree standing
   * because a killed session left it dirty, and the tree goes on holding
   * `pe/<slug>`. The next run of the plan then met `branch-in-use` and degraded
   * to the shared checkout with a refusal naming a directory the console itself
   * had made — and nothing in the journal said the tree was ours, so the
   * operator's only remedy was to delete a tree that was kept because it held
   * work.
   *
   * Three things must ALL be true, and each one is what stops this from being
   * a way to steal a tree: the holder is under one of this console's own
   * worktree homes, its directory is named `integration` under a RUN directory
   * of THIS plan's home (so another plan's tree is never taken), and it stands
   * on this run's branch. Nothing is moved, nothing is removed, and no setup
   * command runs — the tree was prepared when it was made.
   */
  private async adoptKeptCheckout(state: RunState, runBranch: string): Promise<boolean> {
    if (state.workRoot) return false;
    const held = await checkedOutIn(state.root, runBranch);
    if (!held) return false;
    const dir = realish(held);
    // This plan's own homes, and only the run directories under them.
    const homes = this.worktreeHomes().all.map((home) => realish(home));
    const ours = homes.some((home) => `${dir}/`.startsWith(`${home}/`));
    if (!ours || basename(dir) !== 'integration') return false;
    // …and not a tree of the run this loop is driving, which `ensureIntegration`
    // adopts by itself two lines later and would journal twice.
    if (dir === realish(this.laneNamesFor(0).integration)) return false;
    if (!(await holdsBranch(state.root, dir, runBranch))) return false;

    state.workRoot = dir;
    state.checkout = 'worktree';
    delete state.mountedRepos;
    delete state.isolationRefusal;
    delete state.isolationRefusalDetail;
    this.record('run.isolation-adopted', {
      checkout: 'worktree', mode: ISOLATED, dir, branch: runBranch,
      from: basename(dirname(dir)),
      reason: "a previous run of this plan left this checkout standing on the run branch — "
        + 'it holds work, so it is adopted rather than reclaimed or rebuilt',
    });
    return true;
  }

  private async reclaimRunBranch(
    state: RunState,
    runBranch: string,
    repos: { rel: string; source: string }[],
  ): Promise<string | null> {
    if (reclaimModeOf(this.deps.worktreePrefs?.().reclaim) === 'never') return null;
    // Precondition 4: the live claims on this plan's scope, from the Service's
    // lock files — the same list `previewIsolation` is handed, so the preflight
    // cannot promise a reclaim this decide would refuse. The whole plan's scope
    // (the union `scopeConfined` was just asked about), never one phase's: the
    // preamble decides one tree for every phase of the drive. This run's OWN
    // claims are dropped — its lock is never a reason to refuse it a checkout.
    const own = autopilotOwner(state.id);
    const occupied = (this.deps.occupiedTrees?.(this.deps.planScope?.(state.slug) ?? ['all']) ?? [])
      .filter((claim) => claim.owner !== own);
    // This plan's own hand checkouts (`phase-lane.sh`, or a session that met a
    // missing mirror and made its own): detached, never moved and never a
    // reason to refuse the run its OWN branch (control-tower phase 90, #123).
    const handRoot = realish(join(worktreesRoot(state.root), 'hand', state.slug));
    for (const repo of repos) {
      const held = await checkedOutIn(repo.source, runBranch);
      if (!held) continue;
      if (`${realish(held)}${sep}`.startsWith(`${handRoot}${sep}`)) {
        const freed = await detachHandTree({ tree: held, branch: runBranch, occupied });
        if (freed.kind === 'detached') {
          this.record('run.isolation-reclaimed', {
            tree: freed.tree, from: runBranch, to: 'detached', detached: true,
            ...(repo.rel ? { repo: repo.rel } : {}),
          });
          continue;
        }
        if (freed.kind === 'held') return `${freed.tree} is held by a live session (${freed.by})`;
      }
      let result: Reclaim;
      try {
        result = await reclaimBranch({
          root: repo.source, held, branch: runBranch, allowed: [repo.source], occupied,
        });
      } catch (error) {
        // Never fails the run: without the reclaim the build simply refuses
        // `branch-in-use`, which is the state the repository was already in.
        log.warn('run.isolation-reclaim-failed', { slug: state.slug, held, error });
        continue;
      }
      if (result.kind === 'reclaimed') {
        this.record('run.isolation-reclaimed', {
          tree: result.tree, from: result.from, to: result.to,
          ...(repo.rel ? { repo: repo.rel } : {}),
        });
        continue;
      }
      if (result.kind === 'dirty') {
        return `${result.tree} holds uncommitted work (${result.paths.join(', ')})`;
      }
      // A LIVE session's tree, clean at this instant. The refusal names the
      // holder rather than the files, because "switch that checkout" is
      // advice about somebody else's terminal (QA round 1's F9).
      if (result.kind === 'held') {
        return `${result.tree} is held by a live session (${result.by})`;
      }
      // `foreign` and `skipped` are not news: the branch stays taken, the
      // build refuses `branch-in-use` naming the tree, and that sentence
      // already says everything an operator can act on.
    }
    return null;
  }

  /**
   * Decide whether this run's checkout must own no branch at all.
   *
   * Two ways in, and they answer the same question from opposite ends:
   *
   *  - the plan SAYS so (`- **Checkout:** main` on a phase of this run) — a
   *    plan that knows its work continues after the pull request merges;
   *  - the branch is GONE. A run whose `pe/<slug>` has been merged and deleted
   *    still has phases to drive, and the ordinary shape would cheerfully
   *    re-create the branch from HEAD — re-opening work the merge just closed
   *    and taking a ref the next run of the plan would then queue behind.
   *
   * A detached tree at the default branch's head is a real checkout of the
   * right code that claims no ref, so any number of them can stand beside each
   * other. `undefined` — the ordinary case — leaves every other decision in
   * this preamble exactly as it was.
   *
   * 🔴 Re-decided on every drive like the rest of the preamble, and CLEARED
   * when it no longer applies. A run that detached because its branch was gone
   * and then had the branch re-created (a person, a revert) must go back to
   * standing on it, or `branchFor` would keep qualifying its locks with a
   * commit nothing is at any more.
   */
  private async decideDetach(state: RunState, runBranch: string): Promise<void> {
    // 🔴 A missing ref is NOT on its own a reason to detach. A brand-new run's
    // `pe/<slug>` does not exist either — it is minted by `worktree add -b` a
    // moment later — so "the branch is gone" only means anything about a run
    // that has already had its branch settled. Without `settledAt` here every
    // first drive detached, which is the whole concurrency suite red.
    // 🔴 Asked of EVERY MOUNT, not only the root (MIR-3). A mirror is N
    // repositories that merely share a ref name, and `pruneRunBranches` deletes
    // per mount — so the root's `pe/<slug>` going while a submodule's survives
    // made this answer "gone", detached every mount, and then the mount whose
    // branch still held unmerged work refused, which degrades the WHOLE mirror.
    // The branch is gone when it is gone everywhere; anywhere else and there is
    // still a ref for the run to stand on.
    const mounts = state.mountedRepos?.length
      ? state.mountedRepos.map((rel) => (rel ? join(state.root, rel) : state.root))
      : [state.root];
    const present = await Promise.all(
      mounts.map((repo) => commitOf(repo, `${runBranch}^{commit}`)),
    );
    const gone = Boolean(state.settledAt) && present.every((sha) => !sha);
    const asked = state.gitMode === 'new-branch' && (this.planWantsDetach(state) || gone);
    if (!asked) { delete state.detachAt; return; }
    const trunk = await defaultBranchOf(state.root);
    const sha = trunk ? await commitOf(state.root, trunk) : '';
    // No trunk, or a repository that cannot resolve it: NOT detached. The
    // ordinary shape then runs and either finds the branch or mints it, which
    // is what this console has always done — a degrade, never a failure.
    if (!sha) { delete state.detachAt; return; }
    if (state.detachAt !== sha) {
      state.detachAt = sha;
      this.record('run.isolation-detached', { at: sha, branch: detachedRef(sha), trunk });
    }
  }

  /**
   * Does any phase this run may drive ask to leave the run branch?
   *
   * Scoped to `onlyPhases` for a scoped run, and to the whole plan otherwise —
   * asked of the PARSED PLAN, never of `state.phases`, which `phaseRecord`
   * fills lazily and which is therefore empty on the drive that matters most:
   * the first one, before anything has boarded.
   */
  private planWantsDetach(state: RunState): boolean {
    return Boolean(this.deps.detachRequested?.(
      state.slug,
      state.onlyPhases?.length ? state.onlyPhases : undefined,
    ));
  }

  /**
   * The half of the preamble that creates things, split out so the cap
   * reservation is released on exactly one path however this returns.
   */
  private async buildRunCheckout(
    state: RunState,
    names: LaneNames,
    prefs: { maxConcurrent?: number; setup?: string; copyEnv?: boolean },
    refuse: (refusal: WorktreeRefusal, detail?: string) => void,
    /** A tree the reclaim could not move, and why — see `reclaimRunBranch`. */
    dirty?: string | null,
  ): Promise<void> {
    const made = state.detachAt
      ? await ensureDetachedIntegration(state.root, names.integration, state.detachAt)
      : await ensureIntegration(state.root, names, await this.baseFor());
    if (!made.ok) {
      // `ensureIntegration` refuses for exactly one reason that is not a git
      // failure — the branch is checked out somewhere else — and it says so in
      // words. Anything else is git declining for a reason worth reporting
      // verbatim rather than folding into a category.
      //
      // Through `refuse()` like every other refusal. This branch used to write
      // the three fields by hand in order to carry git's own words, and forgot
      // the one line that matters (`delete state.workRoot`) — see `refuse`.
      const held = /already checked out at/.test(made.detail ?? '');
      // git's own words either way. Parameterising `refuse()` had dropped them
      // for `branch-in-use` — and the sentence that replaced them, the generic
      // constant, happens to CONTAIN "already checked out", so the test guarding
      // it stayed green while the one fact an operator needs (WHICH tree holds
      // the branch) vanished. With F5-1 that holder is often the console's own
      // orphan, so the path is the whole remedy.
      return refuse(
        held ? 'branch-in-use' : 'worktree-failed',
        // …and, when the reclaim met a tree it could not move, WHICH FILES
        // stopped it. "Switch that checkout to another branch" is advice an
        // operator cannot act on until they know why the console would not do
        // it for them, which it otherwise would have.
        `${made.detail ?? 'git worktree add failed'}${dirty ? ` — ${dirty}` : ''}`,
      );
    }

    // Locked while the run holds it — the run-level twin of the lane's lock.
    // Re-fastened on every drive rather than only on the one that minted the
    // tree: a resume adopts a tree an earlier console made, and the belt is
    // worth exactly as much to it.
    await lockTree(state.root, names.integration, worktreeLockReason({
      kind: 'run', slug: state.slug, runId: state.id,
    }));

    // Only for a tree this call MINTED. An adopted one — a resume, a second
    // drive — was prepared when it was made, and re-running `npm ci` over a
    // checkout a session has been working in is somewhere between wasteful and
    // destructive.
    const setup = (prefs.setup ?? '').trim();
    if (setup && made.created) {
      const ran = await runSetup(names.integration, setup);
      this.record('run.worktree-setup', {
        dir: names.integration, command: setup, ok: ran.ok, output: ran.output,
      });
      if (!ran.ok) {
        // 🔴 `discardFreshTree`, NOT `pruneRunTree`, and the distinction was a
        // wedge. `pruneRunTree` refuses a DIRTY tree — rightly — and a setup
        // command that fails is exactly what leaves files behind, so the
        // refusal fired every time: the half-prepared tree stayed registered
        // holding `pe/<slug>`, `workRoot` was cleared so nothing pointed at it,
        // `sweepStale` kept it forever because it was dirty, and every LATER
        // run of the plan refused `branch-in-use`. Force-removing is safe here
        // and nowhere else: this call created the tree seconds ago and no
        // session has been near it.
        const gone = await discardFreshTree(state.root, names);
        if (!gone.removed) {
          log.warn('run.worktree-discard-failed', {
            slug: state.slug, dir: names.integration, detail: gone.detail,
          });
        }
        this.record('run.worktree-setup-discarded', {
          dir: names.integration, removed: gone.removed,
          ...(gone.detail ? { detail: gone.detail } : {}),
        });
        return refuse('setup-failed');
      }
    }

    // 🔴 Also only for a tree this call MINTED, and for a sharper reason than
    // the setup command's: `copyFile` OVERWRITES. This preamble re-runs on
    // every drive, so a resume re-copied the root's `.env` over one an operator
    // had edited inside the tree — silently, as the price of the idempotence
    // that fixed the resume in the first place. A seeding step seeds once.
    let envFiles: string[] = [];
    if (prefs.copyEnv && made.created) {
      envFiles = await copyEnvFiles(state.root, names.integration);
      // …and whatever else the repository says a fresh checkout needs. Behind
      // the same switch and the same `created` guard, because it is the same
      // decision: copying ignored files into a second directory is something
      // an operator turns on, never something they discover.
      const included = await copyIncluded(state.root, names.integration);
      envFiles.push(...included.copied);
      if (included.refused.length) {
        this.record('run.worktree-include-refused', {
          dir: names.integration, refused: included.refused,
        });
      }
    }

    // Both, together, or neither — the rule `Lane.worktree`/`branch` follow: a
    // run that degraded must never claim a tree it does not have.
    const already = state.checkout === 'worktree' && state.workRoot === names.integration
      && !state.mountedRepos;
    state.workRoot = names.integration;
    state.checkout = 'worktree';
    // A repository that LOST its submodules takes a single tree again; a mount
    // list left over from its superproject days would misdescribe it.
    delete state.mountedRepos;
    delete state.isolationRefusal;
    delete state.isolationRefusalDetail;
    // Once per DECISION, not once per drive. The preamble re-runs on every
    // resume by design, and journalling an unchanged answer each time turns
    // "this run got its checkout" into a line an operator learns to scroll
    // past. The plan asks for one line; a repeated one is not news.
    if (!already) {
      this.record('run.isolation', {
        checkout: 'worktree', mode: ISOLATED, dir: names.integration, branch: names.runBranch,
        // 🔴 WHERE THE BRANCH FORKED FROM (BASE-1, S12). A run branch is minted
        // once, from the trunk, and nothing anywhere said which commit that was
        // — so "why does this plan's work sit on top of another plan's?" was a
        // question nobody could answer from the record. Present only for the
        // drive that MINTED the branch; an adopted one forked before this run.
        ...(made.base ? { base: made.base, baseSha: made.baseSha } : {}),
        ...(envFiles.length ? { envFiles } : {}),
      });
    }
  }

  /**
   * The mirror's spelling of `buildRunCheckout`: N mounts instead of one tree,
   * the same all-or-nothing discipline per step, the same one door out
   * (`refuse`). `ensureMirror` inherits every single-repo lesson per mount —
   * adoption, prunable registrations, `branch-in-use` by name — and the setup
   * command and `.env` copy run once per mount THIS call minted.
   */
  private async buildRunMirror(
    state: RunState,
    names: LaneNames,
    prefs: { maxConcurrent?: number; setup?: string; copyEnv?: boolean },
    refuse: (refusal: WorktreeRefusal, detail?: string) => void,
    mounts: MirrorMount[],
    skipped: string[],
    /** A tree the reclaim could not move, and why — see `reclaimRunBranch`. */
    dirty?: string | null,
  ): Promise<void> {
    // The layout a bare mirror linked (#516) goes first, every time: a mount
    // this build adds stands where a link may stand (the plan grew to name a
    // repository the mirror only linked, #356), and a mirror that now mounts
    // its ROOT holds the root's own tree there. A bare mirror links again below.
    await unlinkMirrorLayout(names.integration).catch(() => []);
    // The ROOT mount's base is the run's own word, resolved once (`baseFor`,
    // N-7) — asked only when the root's run branch is still to be cut, so a
    // resumed mirror pays no fetch for a branch that already holds its work.
    const rootBase = !state.detachAt && mounts.some((mount) => mount.rel === '')
      && !(await commitOf(state.root, `refs/heads/${names.runBranch}`))
      ? (await this.baseFor()).base
      : undefined;
    const made = await ensureMirror({
      names, runId: state.id, slug: state.slug, mounts,
      // Per MOUNT, resolved inside `ensureMirror`: a mirror's repositories are
      // unrelated object databases, so each detaches at its OWN trunk's head
      // rather than at the sha the run-level decision happens to hold.
      ...(state.detachAt ? { detach: true } : {}),
      ...(rootBase ? { rootBase } : {}),
      ...this.confirmedRepair(state),
    });
    // A mount a session detached on the trunk over a squash-landed branch was
    // adopted on what landed, not refused (control-tower phase 112, #183).
    this.noteReseated(made.reseated ?? []);
    this.noteQuarantined(made.quarantined);
    if (!made.ok) {
      return refuse(
        made.refusal ?? 'worktree-failed',
        `${made.detail ?? 'git worktree add failed'}${dirty ? ` — ${dirty}` : ''}`,
      );
    }

    const setup = (prefs.setup ?? '').trim();
    if (setup && made.created.length) {
      for (const rel of made.created) {
        const dir = join(names.integration, rel);
        const ran = await runSetup(dir, setup);
        this.record('run.worktree-setup', { dir, command: setup, ok: ran.ok, output: ran.output });
        if (ran.ok) continue;
        // All-or-nothing, the single-repo rule applied per mount: a mirror
        // with one half-prepared mount boards a session into a tree that
        // fails far from the cause, so every mount this call minted goes.
        const fresh = mounts.filter((mount) => made.created.includes(mount.rel));
        const gone = await discardFreshMounts(names, fresh, { integration: !made.adopted.length });
        if (!gone.removed) {
          log.warn('run.worktree-discard-failed', {
            slug: state.slug, dir: names.integration, detail: gone.detail,
          });
        }
        this.record('run.worktree-setup-discarded', {
          dir, removed: gone.removed,
          ...(gone.detail ? { detail: gone.detail } : {}),
        });
        return refuse('setup-failed');
      }
    }

    const envFiles: string[] = [];
    if (prefs.copyEnv && made.created.length) {
      for (const rel of made.created) {
        const source = mounts.find((mount) => mount.rel === rel)?.source ?? join(state.root, rel);
        const copied = await copyEnvFiles(source, join(names.integration, rel));
        envFiles.push(...copied.map((name) => join(rel, name)));
        // Per MOUNT: a mirror's repositories each have their own ignored
        // files, and a single read at the superproject would find none of them.
        const included = await copyIncluded(source, join(names.integration, rel));
        envFiles.push(...included.copied.map((name) => join(rel, name)));
        if (included.refused.length) {
          this.record('run.worktree-include-refused', {
            dir: join(names.integration, rel), repo: rel, refused: included.refused,
          });
        }
      }
    }

    const rels = mounts.map((mount) => mount.rel);
    // What a line climbs to around the mounts — the docs root's `docs/`, a
    // sibling repository, a root file — linked from the shared root where the
    // mirror lacks it (steady-console phase 19, #516). Never fatal.
    await linkMirrorLayout(names.integration, state.root, rels).catch(() => null);
    const already = state.checkout === 'worktree' && state.workRoot === names.integration
      && JSON.stringify(state.mountedRepos ?? []) === JSON.stringify(rels);
    state.workRoot = names.integration;
    state.checkout = 'worktree';
    state.mountedRepos = rels;
    delete state.isolationRefusal;
    delete state.isolationRefusalDetail;
    if (!already) {
      this.record('run.isolation', {
        checkout: 'worktree', mode: ISOLATED, dir: names.integration, branch: names.runBranch,
        mounts: rels,
        ...(skipped.length ? { skipped } : {}),
        ...(envFiles.length ? { envFiles } : {}),
      });
    }
  }

  /**
   * Delete this plan's own `pe/*` branches once their work is on the trunk.
   *
   * A console that drives thirty runs otherwise leaves thirty `pe/<slug>` refs
   * and every lane branch beside them, for ever. After the pull request merges
   * the commits are on the target and the branch is a name for something that
   * already happened.
   *
   * 🔴 Evidence, not assumption, and git is the only witness this process has:
   * nothing records the PR number (the SESSION opens it), so "merged" is asked
   * of the object database — is this branch reachable from the trunk — and
   * `git branch -d` asks the same question again on its own account. A
   * squash-merge whose commits the local trunk has not fetched simply reads as
   * unmerged, and the branch survives; that is the safe direction, and the
   * next drive after somebody fetches will delete it. `-D` is not reachable
   * from here at all (`never-push.test.ts`).
   *
   * 🔴 NEVER the live run's own branches. Called from the drive preamble,
   * where this run is about to stand on `pe/<slug>` — deleting it under the
   * run that is using it would be this function undoing the preamble two lines
   * later. `checkedOutIn` inside `deleteMergedBranches` is a second guard for
   * the same thing, and the settle's own call reaches here after the run has
   * finished with the branch.
   */
  /**
   * Is `phase` this run's LAST? Every OTHER phase on the board is done, this is
   * the only live lane, and the run is the whole plan (a scoped run finishing
   * is not the plan finishing). Two leaves finishing together therefore never
   * both read final — `run.pr-pending` at finish covers that honestly instead.
   * The pull-request block asks it, and so does the settle before a final
   * phase's §Verification (control-tower phase 62, #47).
   */
  protected isFinalPhase(board: Board, phase: number): boolean {
    const state = this.state!;
    const phases = Object.keys(board.states).map(Number);
    return !state.onlyPhases?.length
      && phases.filter((p) => p !== phase).every((p) => board.done.includes(p))
      && this.livePhases().every((p) => p === phase);
  }

  private async pruneRunBranches(state: RunState, opts?: { includeOwn?: boolean }): Promise<void> {
    if (this.deps.worktreePrefs?.().deleteMergedBranches === false) return;
    const repos = state.mountedRepos?.length
      ? state.mountedRepos.map((rel) => ({ rel, source: join(state.root, rel) }))
      : [{ rel: '', source: state.root }];
    const own = `pe/${state.slug}`;
    const swept: string[] = [];
    for (const repo of repos) {
      const trunk = await defaultBranchOf(repo.source);
      if (!trunk) continue;
      const branches = (await runBranches(repo.source, state.slug, {
        // 🔴 Every OTHER plan's run branch is subtracted (SWP-1). `pe/demo-p9`
        // is this plan's phase-9 lane AND plan `demo-p9`'s run branch, and the
        // only thing that can tell them apart is knowing the other plan exists.
        // This list feeds a DELETE.
        otherSlugs: this.deps.knownSlugs?.() ?? [],
      })).filter((branch) => opts?.includeOwn || branch !== own);
      if (!branches.length) continue;
      const result = await deleteMergedBranches({ repos: [repo], branches, target: trunk });
      swept.push(...result.deleted);
    }
    if (swept.length) this.record('run.branches-pruned', { deleted: swept });
  }

  /**
   * The phases a stop boundary carries on for (steady-console phase 5, #531):
   * `pending` in the PERSON slot (`boardingHint.by === PERSON_SLOT_BY`, which
   * only a person's Retry or resume writes), inside the run's scope, not
   * withdrawn from the queue, and not already carried for the same press.
   * Ascending. Whether each can board is the candidate pass's question, asked
   * of the board like every other boarding's.
   */
  private personRetriedAtStop(carried: ReadonlySet<string>): number[] {
    const state = this.state!;
    const asked = state.onlyPhases?.length ? new Set(state.onlyPhases) : null;
    return Object.values(state.phases)
      .filter((r) => r.status === 'pending' && r.boardingHint?.by === PERSON_SLOT_BY)
      .filter((r) => (!asked || asked.has(r.phase)) && !r.queueControl?.withdrawn)
      .map((r) => r.phase)
      .filter((p) => !carried.has(personPressKey(state, p)))
      .sort((a, b) => a - b);
  }

  /**
   * The run is about to PARK on one phase's stop while a sibling phase holds an
   * external-wait clock (#53): wait on that clock instead, and let the stop
   * stand beside it. Answers whether it did.
   *
   * Measured on another plan: a lane ended needs-human (a credential errand)
   * while its sibling waited on a CD window; the run was written `parked`,
   * nothing drives a parked run, the waiting phase settled `clock-unarmed` and
   * sat 65 minutes past its clock until a person pressed Start. The two stops
   * were unrelated, and the errand's cost to the wait was the whole wait.
   *
   * Only a PHASE's stop — no run halt at all (an ending the loop reads as "do
   * not carry on"), or a halt whose kind `PHASE_HALT_KINDS` owns and which names
   * its phase. A run-level halt stops the run whatever else is waiting, and its
   * park carries the clock instead (`carryWaitClock`). The run-level halt a
   * phase's park wrote goes: the run is waiting, and the stop lives where it
   * always lived as well — its phase's record, its declaration, its errand —
   * which is what the inbox, the classifier and the ladder read. When the clock
   * fires, `resumeOverdueWait` boards the waiting phase; the parked one stays
   * `parked` (settled, never a candidate) until a person answers it.
   */
  protected waitBesideStop(): boolean {
    const state = this.state;
    if (!state) return false;
    const halt = state.halt;
    if (halt && (halt.phase == null || !(PHASE_HALT_KINDS as readonly string[]).includes(halt.kind ?? ''))) return false;
    const last = halt ? null : latestEnding(Object.values(state.phases));
    const phase = halt?.phase ?? last?.phase;
    if (phase == null) return false;
    const reason = (halt?.reason ?? last?.halt?.reason ?? last?.note ?? `phase ${phase} settled and did not carry on`)
      .replace(/\s+/g, ' ').slice(0, 300);
    const nowIso = new Date(this.now().getTime()).toISOString();
    // A phase that ended on a wait of its own is not a stop BESIDE the wait.
    const beside = state.phases[String(phase)]?.status === 'waiting' ? null : { phase, kind: halt?.kind ?? null, reason };
    if (!this.enterRunWaiting(nowIso, null, beside)) return false;
    this.parkPending = false;
    state.halt = null;
    return true;
  }

  /**
   * One drive, inside the run's own span.
   *
   * The id is DERIVED from (instance, slug, runId), not minted — which is the
   * whole reason it is worth having. A console that restarts and resumes this
   * run recomputes the same id from three facts it re-reads off disk, so the
   * second half of a run joins the first; a random id would split one run's
   * evidence in two at exactly the moment somebody is looking. It is the same
   * function the `Journal` uses, so every journal line and every console.log
   * line written under this drive carries one id and `grep` answers "what
   * happened to run X".
   */
  protected async drive(): Promise<void> {
    const state = this.state!;
    return enter(
      { traceId: runTraceId(INSTANCE.id, state.slug, state.id), name: 'run.drive' },
      () => this.driveInSpan(),
    );
  }

  private async driveInSpan(): Promise<void> {
    const state = this.state!;
    // One snapshot line per drive, so a reader who has only the journal can
    // find the id without knowing how it is derived.
    this.record('run.trace', {
      traceId: runTraceId(INSTANCE.id, state.slug, state.id),
      instance: INSTANCE.id,
      pid: process.pid,
    });
    // Before anything asks for a lane — a previous run's wedged `integration/`
    // is why the whole feature silently stops working (D10).
    await this.sweepStaleWorktrees();
    // …and before the first phase boards, because `laneRoot` reads `workRoot`
    // and a session spawned before this settled would run in the shared tree
    // while the run's own record said otherwise.
    await this.ensureRunCheckout();
    // A queue episode no admission of THIS loop owns is over (#81): nothing is
    // queued before this loop boards anything. The first loop this process
    // drives for the run found it left open by a console that went away —
    // `restarted`, ended where it was last seen waiting — and a later loop by
    // one that ended without withdrawing it. The entry's age stays either way.
    this.closeOrphanedEpisodes();
    // …and a phase the console's shutdown took out of the queue goes back in
    // it as it was boarding, before the ladder can classify it (#553).
    this.requeueAfterShutdown();
    this.persist();
    // …and only now, because the preamble is what decides whether this run has
    // a checkout of its own at all. Armed here rather than at `start()` so a
    // run that was REFUSED one — or that dropped isolation on a resume — never
    // arms a probe with nothing to probe.
    this.syncGitProbe();
    /**
     * The lanes this loop is waiting on, keyed by phase.
     *
     * Never rejects — `laneOf` converts a throw into a settled lane, because
     * `Promise.race` rejecting on one lane would abandon every other lane
     * still holding a live session.
     */
    const inFlight = new Map<number, Promise<{ phase: number; carryOn: boolean }>>();
    /** Something said stop. Admit nothing more; let what is running finish. */
    let stopping = false;
    /** The phases whose lanes told the loop not to carry on — read by the usage-wall rule below (#78). */
    const stoppers = new Set<number>();
    /**
     * A person's Retry at a stop boundary (steady-console phase 5, #531): the
     * phases the stop branch carries on for, for ONE admission pass, and only
     * they board in it — the stop still stands for everything else. `carried`
     * keys each press by its hint's own `at`, so a carried phase that could not
     * board does not turn the boundary into a loop: the run parks as before,
     * and a later press of the same phase is a new word and is carried again.
     */
    let carryOnFor: Set<number> | null = null;
    const carried = new Set<string>();

    /**
     * Wait for the next lane to settle. The only place the loop advances.
     *
     * The empty guard is not defensive clutter: `Promise.race([])` returns a
     * promise that never settles, so one wrong path into here would hang the
     * loop forever with no error, no log line and a run that reads `running`
     * for as long as the console lives.
     */
    const settleOne = async (): Promise<void> => {
      if (!inFlight.size) return;
      // The race includes the wake signal: a handoff written by an OUTSIDE
      // session (a manual terminal, another console) used to be invisible
      // until a lane settled — on a one-lane run, hours. The docs watcher
      // resolves the signal; the loop top re-reads the board. `docsDirty` is
      // the truth and the promise only ends the sleep, so a poke landing
      // between the race settling and the re-arm is still seen.
      const done = await Promise.race([
        ...inFlight.values(),
        this.wake.promise.then(() => null),
      ]);
      this.wake = wakeSignal();
      if (done === null) { this.docsDirty = false; return; }
      inFlight.delete(done.phase);
      this.persist();
      // A phase settling is the moment the run branch moved — its session
      // committed, or its lane landed. Fire-and-forget for the reason
      // `pruneWorktrees` is: the loop must not wait on git to admit the next
      // phase, and a probe that arrives a second late is a probe.
      void this.refreshGit();
      // A stop whose halt was lifted before its lane settled is no stop (#504).
      if (!done.carryOn && !this.liftedStops.delete(done.phase)) { stopping = true; stoppers.add(done.phase); }
    };

    /**
     * Drain before concluding anything.
     *
     * Every ending below — paused, halted, finished, out of budget — is a
     * statement about the whole run, and making it while a lane is still
     * editing a repository would be false. So each one waits its turn: with a
     * single lane this is exactly the old `break`, and with several it is the
     * difference between "the run stopped" and "the run stopped, and two
     * sessions carried on writing without a supervisor".
     */
    const draining = async (): Promise<boolean> => {
      if (!inFlight.size) return false;
      await settleOne();
      return true;
    };
    /**
     * Board reads that TIMED OUT in a row (control-tower phase 81, #104): each
     * is waited out on the `engine-busy` back-off, and the first read that
     * answers clears the count. In memory on purpose — a restart reads afresh.
     */
    let engineBusy = 0;

    try {
      // 🔴 A run that asked for its own checkout and was refused for a reason a
      // person can fix PARKS here, with the refusal and its fix, before a single
      // phase boards (control-tower phase 90, #123 #139) — it never becomes a
      // silent shared-checkout claimant. Inside the `try`, so the loop's own
      // `finally` settles and checkpoints the parked run like any other ending.
      if (this.parkRefusedIsolation()) return;
      this.liftedStops.clear();
      // When this loop began: a wait whose clock ran out BEFORE it was waited
      // out by no loop at all — the relaunch is what found it (#540).
      const loopStartedMs = Date.now();
      while (true) {
        // A halt `resume` lifted (#504, `retryUnreadableHalt`): the stop its
        // lane gave is forgotten, so the loop admits again.
        if (this.liftedStops.size) {
          for (const p of [...this.liftedStops]) if (stoppers.delete(p)) this.liftedStops.delete(p);
          if (!stoppers.size) stopping = false;
        }
        if (this.abort?.signal.aborted) {
          if (await draining()) continue;
          // A halt that stands keeps its word (`runRecovery`'s rule, now the
          // loop's too): `paused` beside a live halt is two stories at once.
          setRunState(state, state.halt ? 'halted' : 'paused');
          state.pause = null;
          if (this.shuttingDown) {
            // The console is going away under a run that was working. Said
            // so, and stamped as the system's stop: the convergence loop picks
            // it up at the next boot (`resumeAtBoot`), which it would never do
            // for a stop the operator asked for. Its promise is true only
            // while no hold that outlives the process binds the run: under a
            // freeze or a machine hold the sentence names the hold instead —
            // who, when, and the one act that ends it (control-tower phase 81,
            // #93). A restart's own hold lifts with the process, so it keeps it.
            state.stoppedBy = 'system';
            const held = this.fleetFrozen();
            state.finishedReason ??= 'the console shut down while this run was working — '
              + (held && held.scope !== 'restart' ? fleetHoldSentence(held) : SHUTDOWN_CONTINUES);
          } else {
            const stamp = this.stopStamp();
            state.stoppedBy = stamp.stoppedBy;
            state.finishedReason ??= stamp.note;
          }
          break;
        }
        if (state.status === 'frozen') {
          // A freeze stops ADMITTING, and `stopAdmitting` alone was not enough:
          // it `continue`s, and the loop top had no branch for `frozen`, so the
          // run fell through to the board read and came straight back — a tight
          // loop spawning a `phase-graph.sh` per iteration, forever.
          //
          // Draining IS the wait while lanes are frozen: they settle when their
          // own 15-minute escalation converts them, which is the only clock
          // allowed to end a freeze.
          if (await draining()) continue;
          // Nothing is left to drive. That state is reachable without any lane
          // ever having been stopped: a lane frozen between admission and spawn
          // is refused at boarding and deleted by `runPhase`'s `finally`, which
          // left the run reading `frozen` with no lane in it — unthawable
          // (`thaw()` had nothing to thaw) and escapable only by Stop.
          //
          // Reached only with `draining()` exhausted, so nothing is running and
          // no child survives — which is exactly the condition under which this
          // loop's own `finally` clears `state.freeze`. So the slot does NOT
          // survive this exit, and the operator must not be told it will: the
          // freeze stopped nothing that is still stopped, and Continue simply
          // picks the run up from the next ready phase. (A freeze that DID stop
          // a live child leaves that child surviving, the `finally` keeps the
          // slot, and the halt built from it carries the `kill -CONT` remedy.)
          setRunState(state, 'paused');
          state.stoppedBy = 'operator';
          state.pause = null;
          state.finishedReason ??= `frozen by ${state.freeze?.by ?? 'the operator'} with nothing left running `
            + '— Continue picks this run up from the next ready phase';
          this.record('run.frozen-idle', { phase: state.freeze?.phase ?? null });
          break;
        }
        if (state.status === 'pausing') {
          // A pause stops ADMITTING. What is already running is left to finish
          // — that is what "after this phase" has always meant, and with lanes
          // it means after all of them.
          if (await draining()) continue;
          setRunState(state, 'paused');
          state.stoppedBy = 'operator';
          this.record('run.paused', { afterPhase: state.pause?.afterPhase ?? null });
          state.finishedReason = state.pause?.afterPhase != null
            ? `paused by ${state.pause.by} after phase ${state.pause.afterPhase} finished`
            : `paused by ${state.pause?.by ?? 'the operator'} at a phase boundary`;
          state.pause = null;
          break;
        }
        if (state.status === 'halting') {
          // The reconcile pass below can CLEAR a halt whose anchor phase the
          // board has overtaken (someone finished it by hand mid-drain). A
          // halting run whose halt is gone is not halting any more — it goes
          // back to driving instead of finalizing a stop about nothing.
          if (!state.halt) {
            setRunState(state, this.resumedStatus());
            this.record('run.halt-superseded', { note: 'the board overtook the halt while lanes drained' });
            continue;
          }
          // …and a park a timed-out approval raised lifts once the phase it was
          // about has completed (#140): the lane it drained for WAS that phase.
          if (this.liftApprovalPark()) continue;
          // A halt in one lane stops ADMITTING; what is already running drains
          // — the same shape as a pause, with a worse reason. Only when the
          // last lane settles may the run read `halted`: "halted" with live
          // sessions still editing trees is a lie, and one reconcile would
          // compound (halted is not IN_FLIGHT, so a dead console mid-drain
          // would never pid-check those children).
          if (await draining()) continue;
          // A PHASE's park does not cost a sibling its wait clock (#53): the
          // run waits on that clock and the park stands beside it.
          if (this.parkPending && this.waitBesideStop()) break;
          setRunState(state, this.parkPending ? 'parked' : 'halted');
          this.parkPending = false;
          carryWaitClock(state);
          break;
        }
        // An out-of-band park — the approval-timeout hook is the one that
        // matters — sets `state.halt` and `parked` from OUTSIDE this loop, and
        // the loop had no branch for it. So it fell through, re-read the board
        // and admitted candidates: `runPhase` then read the gate, took a lock
        // and boarded a phase on a run the console had already stopped, two
        // bash subprocesses and a journal line per turn, indefinitely. Fires at
        // the default single lane too, as soon as the parked phase's own
        // session finishes.
        if (state.status === 'parked' && state.halt) {
          if (this.liftApprovalPark()) continue;
          if (await draining()) continue;
          if (!this.waitBesideStop()) carryWaitClock(state);
          break;
        }
        if (stopping) {
          if (await draining()) continue;
          // Every lane that stopped the loop parked ITSELF on a usage wall
          // (#78, control-tower phase 54). Such a stop is not "do not carry
          // on": it is a clock. A wall that lifted while the loop drained (a
          // spend beside it, a fresh reading) boards on the next tick; one that
          // still stands puts the run in `waiting` on its clock — the service
          // resumes a waiting run from that clock, and a re-read that lifts it
          // moves the clock to now. It used to land on `parked`, which nothing
          // drives: the phase sat past its reset until a person pressed Start.
          // A retry-storm park is the same kind of stop (steady-console phase
          // 10, #530): a clock, which the connectivity probe's recovery moves
          // to now (`releaseRetryStorm`). Landing it `parked` left an outage's
          // ten minutes to a person's Retry.
          const walls = [...stoppers].map((p) => state.phases[String(p)]);
          if (!state.halt && (state.status === 'running' || state.status === 'queued') && walls.length
            && walls.every((r) => r?.status === 'waiting' && (Boolean(r.usageWall) || onRetryStormPark(r))
              && Boolean(r.parkedUntil))) {
            if (walls.some((r) => Date.parse(r!.parkedUntil!) <= Date.now())) {
              stopping = false;
              stoppers.clear();
              continue;
            }
            if (this.enterRunWaiting(new Date().toISOString(), null, null)) break;
          }
          // A terminal word, because nothing else writes one here any more.
          // Until the halt-kind split, "a phase settled and told the loop not
          // to carry on" was ALWAYS accompanied by a run-level halt, and
          // `halt()` wrote the status; a phase-level ending writes
          // `record.halt` and deliberately leaves the run alone — which left it
          // reading `running` for ever, with nothing running. The run is
          // `parked`: work remains, and the reason is the phase's own words
          // rather than a sentence invented here.
          // `queued` as well as `running` (QA F5): a lane can settle while the
          // run reads `queued` because another lane is waiting on its scope, and
          // falling through in that word is the same "reads live for ever with
          // nothing running" shape this branch exists to fix.
          //
          // 🔴 `waiting` is deliberately NOT in the list. It is not a live word
          // that leaked — it is the word an external-wait park DELIBERATELY
          // wrote, with `waitUntil` beside it, and overwriting it with `parked`
          // loses the clock the run resumes on (caught by
          // `runner.test.ts` "a lane inside a poll loop is parked"). `frozen`,
          // `pausing`, `halting` and every settled word are owned by branches
          // above, for the same reason.
          if (!state.halt && (state.status === 'running' || state.status === 'queued')) {
            // …unless a PERSON retried a phase while the loop was stopping
            // (steady-console phase 5, #531): their press outranks "do not
            // carry on" for the phases it names. Measured on the hub, run
            // e336e5bca960: two lanes stopped the loop, a person retried both
            // while a third ran, and the third's ending parked the run with
            // neither admitted. A `pending` phase in the person slot boards at
            // this boundary — the candidate pass below still asks the board,
            // the scope and every hold — and nothing else does: an automatic
            // hint (the ladder's, a watch's, the console's own Retry) never
            // overrides a stop. Checked before the wait-beside rule, or a
            // sibling's external clock would hold a person's press for it.
            const pressed = this.personRetriedAtStop(carried);
            if (pressed.length) {
              for (const key of pressed.map((p) => personPressKey(state, p))) carried.add(key);
              carryOnFor = new Set(pressed);
              stopping = false;
              continue;
            }
            // …unless a sibling holds an external-wait clock (#53): then the
            // run waits on it, and this phase's ending stands beside the wait.
            if (this.waitBesideStop()) break;
            // The ending that happened LAST, not the highest phase number —
            // `Object.values(state.phases)` is integer-keyed. Shared with the
            // end-of-plan headline below so the two cannot drift.
            const last = latestEnding(Object.values(state.phases));
            setRunState(state, 'parked');
            state.stoppedBy = 'system';
            // Assigned, not `??=`: the newest stop is the headline. A sentence
            // left from an earlier phase's stop would describe a phase this run
            // has since moved past.
            state.finishedReason = last?.halt
              ? `phase ${last.phase}: ${last.halt.reason}`
              : 'a phase settled and this run was not told to carry on.';
            carryWaitClock(state);
            this.record('run.parked', { reason: state.finishedReason });
          }
          break;
        }
        if (state.runBudgetUsd && state.spentUsd >= state.runBudgetUsd) {
          if (await draining()) continue;
          // The budget wall's one rung — raise once within the policy cap —
          // then the errand. `continue` re-enters the loop top with the new cap.
          if (this.raiseBudgetOnce()) continue;
          this.haltOnBudget();
          break;
        }

        const board = await this.board();
        this.noteBoard(board);
        // Re-read, because `board()` is a `phase-graph.sh` subprocess and the
        // whole gap between the check at the top of this loop and here is time
        // an operator can press Pause in. They did, repeatedly, and watched the
        // next phase start anyway: the flag was set a few hundred milliseconds
        // after the only line that read it. Going back to the top rather than
        // breaking here keeps ONE piece of pause bookkeeping, up there.
        // `halting` for the same reason: a lane can halt the run while the
        // board subprocess is in flight, and the loop top owns that bookkeeping.
        if (stopAdmitting(state.status)) continue;
        if (board.error) {
          if (await draining()) continue;
          // A read that could not ANSWER is the machine, not the plan: one that
          // TIMED OUT (#104), or one bash died under — a signal, an exit at 128
          // or above, exit 70, a spawn that never started (steady-console phase
          // 2, #473, #509). It is waited out on the back-off, charging nothing,
          // and read again. Only one that outlasts the whole series stops the
          // run — saying how many reads failed and how the last one ended (its
          // exit or signal and its last words, `describeUnreadable`), so the
          // stop is not read as a broken plan. A read that ANSWERED with an
          // error — a non-zero exit with the engine's own words — is the plan's,
          // and halts at once.
          const unreadable = board.unreadable ?? null;
          if ((unreadable || board.timedOut) && engineBusy < ENGINE_BUSY_MAX_WAITS) {
            engineBusy += 1;
            await this.waitOutEngineBusy(engineBusy, board.error, unreadable);
            continue;
          }
          const timedOut = unreadable ? unreadable.why === 'timeout' : board.timedOut === true;
          this.halt(timedOut
            ? `the engine timed out reading the plan ${engineBusy + 1} times in a row — the machine was too busy to `
              + `read it, which says nothing about the plan: ${board.error}`
            : unreadable
              ? `the engine could not read the plan ${engineBusy + 1} times in a row — no read answered, which says `
                + `nothing about the plan: ${board.error}`
              : `the engine could not read the plan: ${board.error}`, undefined, 'plan-unreadable');
          break;
        }
        if (engineBusy) {
          this.record('run.engine-busy-cleared', { waits: engineBusy });
          engineBusy = 0;
        }

        // Records first: resolutions queued by recoveries, then anything the
        // board has overtaken — a phase finished outside this run flips to
        // done HERE, halts anchored to it clear, and the loop never spends a
        // session on work somebody already did.
        await this.applyReconcile(board);
        // A lock-cap park re-arms the moment the lock it waited on is gone —
        // the docs watcher wakes this tick on the release. See `rearmLockCapParks`.
        await this.rearmLockCapParks(board);
        // …and every park's own clock is armed, whoever wrote the park (#132).
        this.armOwnParkPokes();
        // …and a phase this live run left `gated` has its gate read again
        // (one-pool phase 23, #239): a `gated` record is settled, so nothing
        // else here ever asked a cross-plan `plan <slug>:<N>` gate a second
        // time — Wave B sat 50 minutes on free lanes after the other plan's
        // phase verified, until a person retried each phase.
        await this.rereadGates(board);

        const outstanding = [...board.ready, ...board.waiting, ...board.inProgress, ...board.stuck];
        // A run asked for specific phases is finished when THOSE are settled —
        // not when the plan is. Restricting the candidate list here rather than
        // in the caller keeps one definition of "ready" (the engine's).
        const asked = state.onlyPhases?.length ? new Set(state.onlyPhases) : null;
        const nowIso = new Date().toISOString();

        // A declared wait that STANDS is never boarded on a relaunch (steady-
        // console phase 3, #540): it is restated `waiting` on its own clock
        // before the ladder or the candidate set can see it.
        for (const record of Object.values(state.phases)) {
          if (!asked || asked.has(record.phase)) this.restateStandingWait(record.phase, Date.parse(nowIso), loopStartedMs);
        }

        // The ladder's own pass, after reconcile and before the candidate set:
        // records the last boarding settled badly (`interrupted`, `failed`) and
        // phases whose handoff exists but is not complete are CLASSIFIED
        // (runner/situation.ts) and, when a rung this runner can drive exists,
        // reset to `pending` with a boarding hint — so a resumed run whose only
        // open record is an interrupted never-started phase boards it fresh on
        // this very tick, and a failed phase with unfinished work on disk
        // resumes its own session, with nobody pressing anything.
        // Not in a carry-on pass (#531): the ladder's climbs are automatic
        // boardings, and a person's press carries on for its own phases only.
        if (!carryOnFor) await this.climbLadder(board, asked);

        // A waiting-external phase whose window has elapsed re-boards through
        // the normal lanes — but from the board's point of view it may read
        // `in-progress` (the session wrote the durable pause marker before
        // parking), which `board.ready` never lists. So expired waits join the
        // candidate set explicitly, and unexpired ones are filtered out below.
        // `stuck` is in the list too: a session that wrote a `blocked` handoff
        // AND declared a wait used to be a phase that was never a candidate
        // yet always "waiting" — the run re-entered `waiting` with a past
        // clock forever (the measured livelock). Its own session is resumed
        // exactly like the in-progress shape.
        // A retry-storm park whose clock ran out is released by it (steady-
        // console phase 10, #530) — said once, as it boards with the others.
        for (const record of Object.values(state.phases)) {
          if ((!asked || asked.has(record.phase)) && record.parkedUntil && record.parkedUntil <= nowIso) {
            this.releaseRetryStorm(record.phase, 'clock');
          }
        }
        const expiredWaits = Object.values(state.phases)
          .filter((r) => r.status === 'waiting' && r.parkedUntil && r.parkedUntil <= nowIso)
          .map((r) => r.phase)
          .filter((p) => board.states[p] === 'ready' || board.states[p] === 'in-progress' || board.states[p] === 'stuck');
        // Phases the ladder (or a `start({reboard})`) asked to board: `pending`
        // with a hint, on a board that does not read done — `in-progress` and
        // `stuck` included, which `board.ready` never lists.
        const hinted = Object.values(state.phases)
          .filter((r) => r.status === 'pending' && r.boardingHint)
          .map((r) => r.phase)
          .filter((p) => {
            const at = board.states[p] ?? '';
            if (['ready', 'in-progress', 'stuck'].includes(at)) return true;
            // The ONE boarding that deliberately targets a phase the board
            // reads `done`: a review follow-up. The phase finished and wrote a
            // `complete` handoff — that is WHY there was a diff to review —
            // so the board will go on reading it done until the next handoff
            // lands, and every other hint must keep being filtered out here.
            // Widening this to `done` in general would let the ladder re-board
            // finished work on a stale record.
            //
            // The SECOND boarding that targets a done phase on purpose: a QA
            // rung. `qa-failed` and `qa-pending` are DEFINED by the board
            // reading done — the phase finished, then the verdict came back —
            // so `climbLadder` admits the holder and `climb` hints it, and
            // this filter dropped the hint every time: a rung spent, no
            // session run (RC4, measured on phase-console-commerce).
            const hint = phaseRecord(state, p).boardingHint;
            // The THIRD: a phase this run re-opened on a red final verdict
            // (control-tower phase 62, #68) — its fix rung boards a phase the
            // board reads done for the same reason a QA rung does.
            return at === 'done'
              && (hint?.rung === FOLLOW_UP_RUNG || String(hint?.situation ?? '').startsWith('qa-')
                || Boolean(phaseRecord(state, p).reopened));
          });
        // A §Verification a restart cut (control-tower phase 48, #69): owed
        // before anything else is decided about its phase, whatever the board
        // reads — it read `done` the moment the handoff landed — and whatever
        // status the teardown left on the record.
        const reverifying = Object.values(state.phases).filter((r) => owesVerification(r)).map((r) => r.phase);
        // A phase whose gate the engine could not read twice (steady-console
        // phase 3, #508) waits out its re-read clock with its record as it was;
        // an expired hold is forgotten, and its next boarding reads the gate.
        const nowMs = this.now().getTime();
        for (const [p, until] of [...this.gateUnreadUntil]) if (until <= nowMs) this.gateUnreadUntil.delete(p);
        const gateUnread = new Set(this.gateUnreadUntil.keys());
        const candidates = [...new Set([...reverifying, ...board.ready, ...expiredWaits, ...hinted])]
          .filter((p) => !asked || asked.has(p))
          .filter((p) => !SETTLED.includes(phaseRecord(state, p).status) || owesVerification(phaseRecord(state, p)))
          .filter((p) => {
            const record = phaseRecord(state, p);
            if (record.status !== 'waiting') return true;
            return !!record.parkedUntil && record.parkedUntil <= nowIso;
          })
          // A phase this loop is already driving is not a candidate to start
          // again. The board cannot know — it reads handoffs, and a phase in
          // flight has not written one yet.
          .filter((p) => !inFlight.has(p))
          // …nor one an operator WITHDREW from the queue (control-tower phase
          // 99, #135 E.21): it takes no lane, its siblings board instead, and
          // the run names it until it is re-queued.
          .filter((p) => !phaseRecord(state, p).queueControl?.withdrawn);
        // The candidates an unreadable gate holds this tick — owed a read, not a boarding.
        const gateHeld = candidates.filter((p) => gateUnread.has(p) && !owesVerification(phaseRecord(state, p)));
        if (gateHeld.length) candidates.splice(0, candidates.length, ...candidates.filter((p) => !gateHeld.includes(p)));

        // The scope fence (control-tower phase 6, #19): a phase parked on a
        // declared EXTERNAL wall holds back the candidates whose scope
        // intersects its own — they read `queued` behind it, and a disjoint
        // one boards as `keep-going` always meant. The fenced are still
        // outstanding work, never "finished".
        const fenced = await this.fenceCandidates(candidates);
        // …and a phase whose dependency this run RE-OPENED waits for it to
        // verify green (control-tower phase 62, #68). Held, not settled: it
        // stays outstanding, and boards the tick the hold lifts.
        const held = this.verificationHeld(candidates);
        // …and a KEPT lane holds its tree for its phase while that phase cannot
        // board yet (one-pool phase 21, #354 #295): a partial's uncommitted WIP,
        // a wait on its own detached verify. A sibling in the same tree waits
        // (`run.lane-held`); one in a worktree of its own boards.
        // A keep that stood only on its phase's own jobs goes the tick they
        // have all ended (steady-console phase 14, #475).
        await this.releaseEndedKeeps();
        const laneHeld = await this.keptLaneHolds(candidates.filter((p) => !fenced.has(p) && !held.has(p)), inFlight, held);
        // …and a phase ahead of its OWN unmet dependency is never admitted
        // (one-pool phase 23, #288), whatever its handoff's word: a `blocked`
        // or `in-progress` handoff puts it in a bucket the board reads before
        // its dependencies, and the dependency boards first. An owed
        // re-verification is not a boarding and is never held.
        const depHeld = new Set<number>();
        const heldKeys = new Set<string>();
        for (const p of candidates) {
          const candidate = phaseRecord(state, p);
          if (owesVerification(candidate)) continue;
          // …and one whose direct dependency's §Verification VERDICT this run
          // still owes (steady-console phase 14, N-30): the parent's handoff
          // reads complete, its record is still closing or verifying.
          const owed = this.verdictOwedOf(p, board);
          // A PERSON's re-board is a person's word (Retry, resume-phase): it
          // outranks the rule, as it outranks every console ordering. Only the
          // console's own boardings are held — and a person's boarding on an
          // unverified parent is said, once per parent set (N-30).
          if (candidate.boardingHint?.by === PERSON_SLOT_BY) {
            if (owed.length && candidate.boardedUnverified?.join(',') !== owed.join(',')) {
              candidate.boardedUnverified = owed;
              this.record('phase.boarded-unverified', { parents: owed }, p);
            }
            continue;
          }
          const unmet = this.dependencyHeld(board, p);
          const reason = unmet ? 'dependency' : 'verdict';
          const holds = unmet ?? (owed.length ? owed : null);
          if (!holds) continue;
          depHeld.add(p);
          const key = `${reason === 'verdict' ? 'v' : ''}${p}:${holds.join(',')}`;
          heldKeys.add(key);
          if (this.admissionRefused.has(key)) continue;
          this.admissionRefused.add(key);
          this.record('phase.dependency-held', { reason, unmet: holds, board: board.states[p] ?? null }, p);
        }
        // A hold that lifted is forgotten, so the same unmet set held again
        // later — a dependency re-opened — is said again.
        for (const key of this.admissionRefused) if (!heldKeys.has(key)) this.admissionRefused.delete(key);
        const carryingOn = carryOnFor;
        let boardable = this.boardingOrder(candidates.filter((p) => !fenced.has(p) && !held.has(p) && !laneHeld.has(p) && !depHeld.has(p)
          && (!carryingOn || carryingOn.has(p))));
        // The canary (measured-console phase 24): a changed model or effort boards one S phase
        // alone first; the rest wait for its verdict — held, not settled, and not undriven.
        const canaryHeld = new Set<number>();
        // A carry-on (#531) boards what it can and says so first; one whose
        // phases cannot board this pass — the board, the scope, a hold — goes
        // back to the stop it interrupted, which parks as it always did. The
        // press was carried once and is not carried again.
        if (carryingOn) {
          if (!boardable.length) { carryOnFor = null; stopping = true; continue; }
          this.record('run.carry-on', {
            phases: [...boardable].sort((a, b) => a - b),
            why: 'a person retried them while this run was told not to carry on — the press outranks the stop for the phases it names',
          });
        }
        // What nothing drives, named (control-tower phase 79, #114): a phase the
        // board reads in progress that no lane, queue entry, hint, park or
        // errand of this run holds. Stamped every tick, so it is never stale.
        // A lane still settling is driven (#192): its attempt has not returned.
        // A phase held on its dependency is driven by that dependency.
        // Not in a carry-on pass: the stop still holds every other phase, and
        // the boundary after it says so in the park's own words.
        // A sibling a kept lane, the scope fence or a re-verification holds is
        // driven by its holder (steady-console phase 14, #475): the hold is a
        // placement, and the holder's own clock or job moves it.
        if (!carryingOn) {
          this.noteUndriven(board, new Set([
            ...boardable, ...inFlight.keys(), ...depHeld, ...canaryHeld, ...gateHeld, ...laneHeld.keys(), ...fenced, ...held,
          ]));
        }

        // Nothing to start, but something is running: it may be about to make
        // more phases ready. Concluding "finished" here is the fastest way to
        // stop a plan one phase in.
        if (!boardable.length && await draining()) continue;

        // Nothing else to start, and a phase waits only on the ENGINE's clock —
        // a gate read it could not answer (#508), a boot prompt it could not
        // compose (#504): the run waits on that clock in the loop — `waiting`
        // on `engine-busy`, nothing charged — and reads again, never parking
        // `nothing-ready` over a gate nobody has seen, nor ending the loop on
        // a few seconds of the machine's load.
        if (!boardable.length && await this.waitOutEngine(gateHeld, nowIso, asked)) continue;

        // Everything startable is parked on an external clock: the RUN waits —
        // restart-safe (`waiting`→`paused` keeps the clock on reconcile, and
        // the service re-arms the resume at boot, exactly like a usage-window
        // sleep) — instead of halting a plan that is merely early. Checked
        // before the scoped-run ending, or a run scoped to a waiting phase
        // would declare itself finished mid-wait.
        // Only waits whose clock is still AHEAD: an expired one is either a
        // candidate above, or — when its board state cannot board (`waiting`,
        // `done`) — not a reason to hold the run on a clock that has passed.
        // Counting expired waits here was the other half of the livelock: the
        // run went back to `waiting` with a `waitUntil` in the past.
        // …and a sibling held only behind a keep that stands on its phase's
        // own live job (steady-console phase 14, #475): the run waits in the
        // loop, reading the job again, and the tick it ends the sibling boards.
        if (!boardable.length && await this.waitOutJobs(laneHeld, nowIso)) continue;

        if (!boardable.length && this.enterRunWaiting(nowIso, asked)) break;

        // "Settled" here has to mean settled WELL. `SETTLED` includes `parked`,
        // `gated` and `failed`, so a scoped run whose one phase parked used to
        // report itself finished — "this run was scoped to phase 1, and it is
        // settled" — which is true of the status field and false about the
        // world, and it hid the park's own explanation entirely. A scoped run
        // that ends on a phase needing a person falls through to the halt
        // below, which names the blocker and its remedy like any other run.
        //
        // …and it was fixed one status short (#43): a `pending` phase with an
        // open errand and one that never boarded both read as settled, and the
        // run said "those are settled" over them. Settled-well is now an
        // allow-list — `done`, or skipped by the operator, with no standing
        // errand (`phaseSettledWell`, through `scopeLeftOpen`) — so a status
        // added tomorrow is unsettled until somebody says otherwise.
        const unsettled = asked
          ? [...new Set([...scopeLeftOpen(state), ...[...asked].filter((p) => fenced.has(p) || held.has(p))])].sort((a, b) => a - b)
          : [];
        if (asked && !boardable.length && !unsettled.length) {
          // A scoped run finishes HERE and never reaches the settle below, so
          // the at-settle review has to be asked for in both places or an
          // operator who ran two phases and asked for one cloud review would
          // silently get none. Settled-well is the condition either way:
          // `unsettled` is empty, so nothing on this tree is still owed.
          await this.ultraReviewAtSettle();
          // …and a scoped run that completed the WHOLE board is the plan's
          // last word too: it is finished only once its work has landed
          // (control-tower phase 112, #184). One with phases left is mid-plan
          // — its branch is still being built, and no landing is owed yet.
          if (!outstanding.length && await this.parkUnlanded(board)) break;
          setRunState(state, 'finished');
          // The single most-reported "it doesn't go to the next phase". The run
          // was scoped — usually from a per-row "Run only this" control — did
          // exactly what it was asked, and then said nothing about why it
          // stopped one phase in. It says so now, and the console offers the
          // one-click widening beside it.
          const list = [...asked].join(', ');
          state.finishedReason = `this run was scoped to phase ${list}, and ${asked.size === 1 ? 'it is' : 'those are'} `
            + 'settled. Continue with the scope cleared to carry on through the rest of the plan.';
          this.record('run.finished', {
            onlyPhases: [...asked],
            note: 'the phases this run was asked for are settled',
          });
          break;
        }

        if (!boardable.length) {
          // Every phase's landing that is still in flight settles BEFORE the
          // run does: the `pr` settle reads which phase pull requests exist,
          // and a park must not leave a landing session running unwatched.
          await this.awaitLandings();
          // What happens to the finished branch is a CHOICE now (P12), and
          // `settleRun` is where the four words become four behaviours. Only a
          // run that finished everything settles: a parked run still has work
          // on that branch, and folding it anywhere — or asking a person to
          // read it — would be claiming it is done.
          // A phase that ENDED BADLY keeps the run out of `finished`, even when
          // the board has nothing left to offer. Since the halt-kind split a
          // phase-level ending settles its own phase and the loop carries on —
          // which is the point — but "every phase of X is done" must not be the
          // sentence a run gets when one of them failed its verification and the
          // board happens to read that phase done from a handoff it wrote
          // anyway. `record.halt` is exactly the marker for it.
          const badly = Object.values(state.phases)
            .filter((r) => r.halt).sort((x, y) => x.phase - y.phase);
          const endedBadly = badly.length > 0;
          // The at-settle cloud review, on the SAME condition the settle runs
          // on minus the git mode: a run that parked or ended badly still has
          // work outstanding on that tree, and billing a review of unfinished
          // work is the one way this tier could waste an operator's money
          // without them ever asking for anything. The git mode is deliberately
          // not part of it — a default-branch run has no branch to settle and
          // still has a finished body of work the operator asked to have read.
          if (!outstanding.length && !endedBadly) await this.ultraReviewAtSettle();
          const settled = !outstanding.length && !endedBadly && state.gitMode === 'new-branch'
            ? await this.settleRun()
            : null;
          // A scoped run whose asked phases are not settled well is never
          // finished, even with the board read out (#43).
          const scopeOpen = asked ? unsettled : [];
          // Settled means LANDED (control-tower phase 112, #184): after the
          // settle has done what its strategy does, every repository's run
          // branch is proved against its trunk's remote copy, and a run whose
          // work is not there parks `unlanded` with one errand — it never
          // reports `finished` with nothing outstanding over it.
          if (!outstanding.length && !endedBadly && !scopeOpen.length && await this.parkUnlanded(board, settled)) break;
          setRunState(state, outstanding.length || endedBadly || scopeOpen.length ? 'parked' : 'finished');
          if (outstanding.length || endedBadly || scopeOpen.length) state.stoppedBy = 'system'; else delete state.stoppedBy;
          // Name the phases AND attribute the sentence. Quoting one unlabelled
          // reason under "3 phases did not finish cleanly" sends a person to the
          // wrong phase page, which is the one thing this line exists to prevent.
          // The quote is the ending that happened LAST — the one an operator
          // reading this the moment the run parks is asking about.
          const latest = latestEnding(badly);
          state.finishedReason = outstanding.length
            ? undefined
            : endedBadly
              ? `${badly.length === 1 ? 'phase' : 'phases'} ${badly.map((r) => r.phase).join(', ')} `
                + `did not finish cleanly — phase ${latest!.phase}: ${latest!.halt!.reason}`
              : `every phase of ${state.slug} is done.`;
          if (settled) state.finishedReason = settled;
          if (!outstanding.length && scopeOpen.length) {
            state.finishedReason = `${scopeNotDoneSentence(scopeOpen)} — ${state.finishedReason ?? 'nothing is left to run for them'}`;
          }
          if (outstanding.length) {
            // Parking with work left is not self-explanatory: every phase this
            // loop will not pick up again needs its ACTUAL blocker named — a
            // gated phase parked with "is parked", and a blocked-handoff phase
            // hid behind "waiting on a gate or an earlier phase", and both
            // read as dead ends (reported twice, with two real plans).
            const readyRecords = board.ready.map((p) => ({ p, record: phaseRecord(state, p) }));
            // Every outstanding phase withdrawn from the queue, WHATEVER its
            // board word (steady-console phase 22, #483): the candidates'
            // filter skips it, so a withdrawn `in-progress` phase held the run
            // while the park said "nothing is ready" for three days.
            const withdrawnRecords = [...new Set(outstanding)].sort((x, y) => x - y)
              .filter((p) => state.phases[String(p)]?.queueControl?.withdrawn)
              .map((p) => ({ p, record: phaseRecord(state, p) }));
            const withdrawnPhases = new Set(withdrawnRecords.map(({ p }) => p));
            // Phases the ladder parked with an ERRAND — one named ask for a
            // person, written after every automatic rung was tried or when the
            // situation was a person's from the start. Named first: they are
            // the doors that exist, whatever the board reads for them.
            // A `pending` record's errand is named too (#43): the healer files
            // an errand without touching the record, and a scoped run that
            // parked over one used to quote everything but the ask.
            const errands = Object.entries(state.recoveries ?? {})
              .filter(([key, slot]) => slot.errand && /^\d+$/.test(key)
                // …and a phase WAITING on a spent budget (control-tower phase
                // 45): it has no clock, so nothing above names it, and its
                // `budgets` errand is exactly what this park is waiting for.
                && (['parked', 'pending'].includes(state.phases[key]?.status ?? '')
                  || (state.phases[key]?.status === 'waiting' && Boolean(state.phases[key]?.declared?.budgetSpent)))
                && (!asked || asked.has(Number(key))))
              .map(([key, slot]) => ({ p: Number(key), errand: slot.errand! }));
            const errandPhases = new Set(errands.map((e) => e.p));
            // The phases whose QA verdict is holding the DAG, read from the
            // board rather than from this run's records — the blocker is a
            // phase the board reads DONE, so it has no open record to find it
            // by. Everything below used to derive from `readyRecords`, which is
            // empty in exactly the case that most needs explaining: a plan
            // wedged with nothing ready at all.
            const qaHolders = Object.entries(board.qa ?? {})
              .filter(([, verdict]) => verdict !== 'pass' && verdict !== 'waived')
              .map(([phase, verdict]) => ({ p: Number(phase), verdict }))
              .filter(({ p }) => Number.isFinite(p))
              .sort((x, y) => x.p - y.p);
            const heldByQa = (p: number): number[] => Object.entries(board.blockedBy ?? {})
              .filter(([, deps]) => deps.includes(p)).map(([blocked]) => Number(blocked)).sort((x, y) => x - y);
            const held = [
              // An operator's withdrawal is the whole reason (control-tower
              // phase 99), and it is named first, whatever the board word.
              ...withdrawnRecords.map(({ p, record }) => `phase ${p} is ${withdrawnReason(record.queueControl!.withdrawn)}`),
              ...errands.filter(({ p }) => !withdrawnPhases.has(p)).map(({ p, errand }) => `phase ${p} needs you — ${errand.need} (${errand.how})`),
              ...readyRecords.filter(({ p }) => !errandPhases.has(p) && !withdrawnPhases.has(p)).map(({ p, record }) =>
                `phase ${p} is ${record.status}${record.note ? ` (${record.note})` : ''}`),
              ...board.stuck.filter((p) => !errandPhases.has(p) && !withdrawnPhases.has(p)).map((p) =>
                `phase ${p}'s handoff is marked blocked — its Outstanding section says why`),
              ...qaHolders.filter(({ p }) => !errandPhases.has(p)).map(({ p, verdict }) => {
                const blocks = heldByQa(p);
                return `phase ${p} is done but its QA verdict is ${verdict}`
                  + (blocks.length ? `, which holds phase${blocks.length === 1 ? '' : 's'} ${blocks.join(', ')}` : '');
              }),
            ].join('; ');

            // The remedy tail names only doors that exist. It used to be one
            // fixed sentence advertising gate confirmation and Repair with AI
            // to runs with no gate and no blocked handoff — an operator did
            // nothing on that advice, correctly, and the run stayed down.
            const verificationParked = readyRecords.filter(({ record }) =>
              record.status === 'parked' && VERIFICATION_PARK_NOTE.test(record.note ?? ''));
            const remedies: string[] = [];
            if (errands.length) remedies.push('a phase parked with an errand takes that errand, then Retry');
            if (withdrawnRecords.length) {
              remedies.push('a withdrawn phase takes Re-queue on the queue page (POST /api/queue/requeue) — Retry refuses it');
            }
            if (readyRecords.some(({ record }) => record.status === 'gated')) {
              remedies.push('Gates need your confirmation (then Retry re-checks them)');
            }
            if (board.stuck.length) remedies.push('a blocked handoff has Repair with AI');
            if (readyRecords.some(({ record }) => record.status === 'failed')) {
              remedies.push('failed phases take Retry or Skip');
            }
            if (verificationParked.length) {
              remedies.push('an unrunnable §Verification takes a plan edit or Repair with AI, then Retry');
            }
            // Two doors, because there genuinely are two — and neither was ever
            // named. A recorded verdict is not a defect the autopilot can clear:
            // somebody has to give a verdict, or say the gate does not apply.
            if (qaHolders.length) {
              remedies.push('a QA verdict that holds the plan takes Record a verdict on that phase '
                + '(pass or waived), or a fresh QA session — or "**QA gate:** off" in the plan\'s '
                + '§Session budget if this plan should not gate on QA at all');
            }
            // The MCP park had NO remedy string at all, which is how a run
            // parked on three signed-out servers ended with a halt sentence
            // that named the problem and then stopped talking. Two doors,
            // because there genuinely are two: fix the server, or decide the
            // phase does not need it. The second is one button.
            const mcpParked = readyRecords.filter(({ record }) =>
              record.status === 'parked' && MCP_PARK_NOTE.test(record.note ?? ''));
            if (mcpParked.length) {
              const signIn = mcpParked.some(({ record }) => MCP_AUTH_PARK_NOTE.test(record.note ?? ''));
              remedies.push(signIn
                ? 'a signed-out MCP server takes Settings ▸ MCP (the parked phase requeues itself once it '
                  + 'connects), or Continue without these servers'
                : 'an MCP server this console cannot reach takes Settings ▸ MCP, or Continue without these servers');
            }
            // A lock-cap park is the same shape of dead end and had the same
            // silence: the holder is named in the note, but nothing said the
            // wait can simply be restarted.
            //
            // Two sentences, because since D28 there are two causes and the
            // wrong one sends a person looking for a lock file that does not
            // exist. Two INDEPENDENT `if`s, like every other remedy in this
            // block: a halt can hold one of each, and an `else if` here made a
            // single cap-parked phase swallow the lock sentence for every other
            // parked phase in the same halt — one wrong sentence traded for one
            // missing one. Each predicate is asked about its own records:
            // `BY_CAP` is the specific case and `NOTE` is the broad one that
            // matches it too, so the lock arm excludes what the cap arm claimed.
            const parkedRecords = readyRecords.filter(({ record }) => record.status === 'parked');
            if (parkedRecords.some(({ record }) => LOCK_CAP_PARK_BY_CAP.test(record.note ?? ''))) {
              remedies.push('a phase that waited two hours for a free lane takes Retry (or raise the '
                + 'session cap in Settings) — it re-arms by itself when a lane frees');
            }
            if (parkedRecords.some(({ record }) => LOCK_CAP_PARK_NOTE.test(record.note ?? '')
              && !LOCK_CAP_PARK_BY_CAP.test(record.note ?? ''))) {
              remedies.push('a phase that waited out another plan\'s lock takes Retry once the holder releases');
            }
            const tail = remedies.length ? ` ${remedies.join('; ')}.` : '';

            // When the ONLY thing in the way is verification parks, the halt
            // carries a machine-readable kind (and a phase to anchor on) so
            // auto-recovery can pick it up instead of a person. MCP parks get
            // the same treatment for the console's sake rather than a repair
            // agent's — no agent can sign a server in, but the run page can
            // offer the one button that releases the run, and it needs to know
            // that is what it is looking at.
            const allVerification = verificationParked.length > 0
              && verificationParked.length === readyRecords.length && !board.stuck.length;
            const allMcp = mcpParked.length > 0
              && mcpParked.length === readyRecords.length && !board.stuck.length;
            // A plan nothing can move: no ready phase, no lane in flight, and a
            // QA verdict holding the rest. It is anchored on the HOLDING phase
            // — the one a person can actually act on — which is a phase the
            // board reads done, and therefore one no record-derived anchor
            // could ever have found.
            const deadlocked = qaHolders.length > 0 && !board.ready.length && !board.inProgress.length;
            // The same facts as data: one holder per phase, each with the verb
            // that clears it (control-tower phase 5) — never parsed back out
            // of the sentence below.
            const holders = haltHolders({
              readyRecords, errands, stuck: board.stuck, withdrawn: withdrawnRecords,
              qaHolders: qaHolders.map(({ p, verdict }) => ({ p, verdict, blocks: heldByQa(p) })),
            });
            // A scoped run says first that its SCOPE is what is not done —
            // the sentence a person reads instead of "those are settled" (#43).
            const scopeClause = scopeOpen.length ? `${scopeNotDoneSentence(scopeOpen)} — ` : '';
            state.halt ??= {
              holders,
              at: new Date().toISOString(),
              reason: scopeClause + (held
                ? `nothing left to run on its own — ${held}.${tail}`
                : `nothing is ready to run: ${outstanding.length} phase(s) are still waiting on a gate or an earlier phase.`),
              ...(deadlocked
                ? { kind: 'plan-deadlocked', phase: qaHolders[0].p }
                : allVerification
                  ? { kind: 'verification-preflight', phase: verificationParked[0].p }
                  : allMcp
                    ? { kind: 'mcp-preflight', phase: mcpParked[0].p }
                    // The rest — gates, errands, failed phases awaiting Retry,
                    // blocked handoffs, lock-cap parks, in any mixture — used
                    // to park with NO kind at all, which is how 4 of the hub's
                    // 53 run files came to carry a halt nothing could classify
                    // (LFC-1). `held` above names every holder; the kind names
                    // the shape.
                    : { kind: 'nothing-ready' }),
            };
            state.finishedReason = state.halt.reason;
          }
          this.record(outstanding.length ? 'run.parked' : 'run.finished', {
            outstanding, done: board.done,
          });
          break;
        }

        // Fill every free lane this run is allowed, then wait for the first to
        // settle. One lane makes this exactly what it was: start a phase, wait
        // for it, go round again. A landing's reservation boards first, and a
        // sibling whose scope it intersects waits one tick behind it rather
        // than racing it into the scheduler (`boardingOrder`, `landingHeld`).
        //
        // 🔴 A phase whose scope meets a lane of this run in the same tree —
        // one live, or one boarded earlier in this very pass — is SERIAL work
        // behind it (#64), not a queue: it stays ready with `serialBehind`,
        // never joins the scheduler, and boards when that lane ends. Before
        // this, every sibling of a plan whose phases share a repository sat
        // `queued` behind its own lane, with a badge, a `waitedMs` and a
        // whole-plan ETA — 78 % of all queued lane-time was a run queued
        // behind itself.
        // RB-1 (control-tower phase 90, #123): the checkout this run boards
        // into is asked again at a boundary, not only at the drive's start — a
        // mirror pruned or holed since is rebuilt before the next session, and
        // a refusal parks. `isolateAtBoundary` (#150) is applied here too.
        if (boardable.length && !(await this.checkoutBeforeBoarding())) {
          if (inFlight.size) continue;
          break;
        }
        const ahead = this.ownLanes();
        // A wrap-up KEEPS its lane (control-tower phase 109, #192): its lane is
        // torn down — grant released, `noteLaneFreed` waking this pass — a
        // moment before its attempt settles, and in that moment it is in
        // flight, so no candidate, and its scope looked free: P13 was admitted
        // one second after P7's `partial`, over P7's uncommitted red WIP. Its
        // claim stands for it until it boards again.
        for (const phase of inFlight.keys()) {
          if (this.lanes.get(phase)?.grant || !phaseRecord(state, phase).keepsLane) continue;
          ahead.push(await this.laneClaim(phase));
        }
        // A keep over UNCOMMITTED work holds its tree from the pass's first
        // candidate on (steady-console phase 14, #533): whatever ranks or is
        // reserved ahead of it — a person's board-at-boundary included — is
        // serial behind it, never admitted into its files. Not one held on a
        // re-verification (the two would hold each other) nor one withdrawn.
        for (const record of Object.values(state.phases)) {
          if (!record.keepsLane || record.keepsLane.paths <= 0 || !KEEPER_STATUSES.includes(record.status)) continue;
          if (inFlight.has(record.phase) || this.lanes.get(record.phase)?.grant || held.has(record.phase) || record.queueControl?.withdrawn) continue;
          ahead.push(await this.laneClaim(record.phase));
        }
        // A sibling a kept lane holds is serial behind its holder (#475), and
        // stays marked so until the hold lifts.
        const serialNow = new Set<number>(laneHeld.keys());
        for (const phase of boardable) {
          const behind = await this.serialBehindOf(phase, ahead);
          // A keeper this pass cannot board still holds its scope against the
          // siblings after it (#192) — it is first in `boardingOrder`, so only
          // they can be behind it, never a phase ahead of it. Serial behind a
          // live lane too (one-pool phase 21): a sibling disjoint from that
          // lane but not from the keeper's WIP must not board over it.
          const keeps = Boolean(phaseRecord(state, phase).keepsLane);
          if (behind !== null) {
            serialNow.add(phase);
            this.markSerial(phase, behind);
            if (keeps) ahead.push(await this.laneClaim(phase));
            continue;
          }
          if (inFlight.size >= this.maxLanes()) {
            if (keeps) ahead.push(await this.laneClaim(phase));
            continue;
          }
          if (await this.landingHeld(phase, [...boardable, ...inFlight.keys()])) {
            if (keeps) ahead.push(await this.laneClaim(phase));
            continue;
          }
          // The same re-check as the one above the board read, and for the
          // same reason: `rearmLockCapParks` and `climbLadder` both await
          // between there and here, so a pause or a halt can land in the gap —
          // and it must stop the SECOND lane of a burst as well as the first.
          if (stopAdmitting(state.status)) break;
          this.clearSerial(phase);
          this.takeAdmissionTurn(phase);
          inFlight.set(phase, this.laneOf(phase, board));
          ahead.push(await this.laneClaim(phase));
        }
        // What this pass decided, for a press that asks whether it boarded
        // (`boardingVerdict`, control-tower phase 86 RS-5).
        this.lastFill = { at: Date.now(), order: [...boardable], inFlight: [...inFlight.keys()], max: this.maxLanes() };
        // The carry-on was ONE pass (#531): the stop stands again for what
        // remains, and the boundary after these lanes drain asks it afresh.
        if (carryingOn) { carryOnFor = null; stopping = true; }
        // Serial behind nothing any more, or no longer a candidate at all.
        for (const record of Object.values(state.phases)) {
          if (record.serialBehind != null && !serialNow.has(record.phase) && !inFlight.has(record.phase)) {
            this.clearSerial(record.phase);
          }
        }
        await settleOne();
      }
    } catch (error) {
      // A throw in here would otherwise be an unhandled rejection, which is one
      // of the ways this console used to disappear.
      log.error('runner.crashed', { error });
      this.halt(`the runner itself failed: ${(error as Error)?.message ?? error}`, undefined, 'runner-crashed');
    } finally {
      // A landing still in flight when the loop leaves — a stop, a halt, a
      // `break` past the settle — is drained here, so `driving` never resolves
      // under a landing session nobody supervises. A stop's abort already
      // reached that session; this only waits for it to end.
      await this.awaitLandings();
      // …and so is a baseline still measuring beside a session that ended
      // without a verdict (a halt, a stop): it is kept, never dropped
      // (control-tower phase 105); a stop's abort ends its command.
      await this.settleBaselines();
      // No lane of this loop beats any more: a reader must not take the last
      // beat for one that does (control-tower phase 105).
      delete state.laneBeat;
      // A drain the loop never finished — a `break` that bypassed the loop top,
      // or the `catch` above halting with lanes still recorded — must still
      // land on the final word: nothing is running past this line. A park that
      // was draining lands on `parked`; only a halt lands on `halted`.
      if (state.status === 'halting') {
        setRunState(state, this.parkPending ? 'parked' : 'halted');
        this.parkPending = false;
      }
      // Park pokes die with the loop: a stopped run's resume is the service's
      // boot/timer decision, made from `waitUntil` on the record — not a
      // callback into a loop that no longer exists.
      for (const timer of this.parkPokes.values()) clearTimeout(timer);
      this.parkPokes.clear();
      // …and the ladder's re-check poke (#114): a next loop arms its own.
      this.clearLadderRecheck();
      // The wall re-probes (#78) outlive a loop that settles `waiting`: the
      // service resumes that run from its clock, and a probe that finds the
      // account open moves the clock to now. Any other ending stops them —
      // the record keeps `usageWall`, and the next re-read arms them again.
      if (state.status !== 'waiting') {
        for (const timer of this.wallProbes.values()) clearTimeout(timer);
        this.wallProbes.clear();
        // …and so do the retry-storm parks' ears on the connectivity probe
        // (#530): a run that is not waiting on their clocks is nobody's to
        // resume early.
        this.dropStormProbes();
      }
      // …and so do landing reservations: the landing is on the record, and the
      // next loop resumes that elapsed wait like any other (`landingReserve`).
      this.landingReserve.clear();
      // …and so do the places its lanes held without a session (#677): the grants went with the loop.
      delete state.places;
      // Whatever is left is not running any more, whichever way the loop left.
      for (const lane of this.lanes.values()) this.clearFreezeTimer(lane);
      this.lanes.clear();
      this.disarmLivenessTicker();
      // The branch probe dies with the loop for the liveness ticker's reason:
      // nothing is committing any more, so a five-minute re-read of a
      // repository would be a subprocess spent to learn the same thing for as
      // long as the console lives. The CACHE stays — the last answer is still
      // the true one, and it is what the run's page renders after it stops.
      this.disarmGitProbe();
      // The worktrees this run created, removed unless they still hold commits
      // the run branch does not have. Deliberately fire-and-forget: the loop's
      // `finally` is not a place to await minutes of git, and a worktree left
      // behind is a directory, not a lost commit. Whatever survives is named in
      // the journal and `git worktree prune` collects it next time.
      // Held, not awaited: the next drive of this plan waits on it in
      // `ensureRunCheckout`, and nothing else does.
      this.prunePending = this.pruneWorktrees().finally(() => { this.prunePending = null; });
      void this.prunePending;
      // The lane table is gone, so `syncMirror` now has only the persisted
      // entries to work from — and it keeps the ones the probe still finds.
      // The comment above this block used to read "whatever is left is not
      // running any more, whichever way the loop left", and that is exactly
      // the assertion that was false: a loop aborted while a child was frozen
      // leaves a child that is very much still there. Erasing `children` and
      // `freeze` here destroyed the only two facts `reconcileRun`'s orphan
      // branch needed, which is why a stopped child was never found again.
      this.syncMirror();
      const survivors = survivingChildren(state);
      const live = Object.keys(survivors).length;
      if (live) {
        state.children = survivors;
        state.child = survivors[String(Math.min(...Object.keys(survivors).map(Number)))] ?? null;
      } else {
        state.child = null;
        delete state.children;
      }
      this.childPid = null;
      this.handle = null;
      // A freeze cannot outlive the loop that would have thawed it — UNLESS its
      // process is still there, in which case the freeze is the fact that
      // explains why, and the halt built from it is what tells the operator to
      // `kill -CONT`. Cleared only once nothing survives.
      if (!live) state.freeze = null;
      // The token dies with the loop — unless a child launched under it is
      // among the survivors above, which keeps it armed until that child goes
      // (#74). Otherwise anything still waiting on a decision is answered
      // rather than left holding a socket nobody is watching — this run's cards
      // only, because another run's are still answerable.
      this.releaseRunToken(state);
      // …and neither does the question it was asking. A phase left reading
      // `awaiting-verification` on a run that has stopped goes on presenting as
      // "Waiting on you" — a card whose broker is disarmed, whose run is over,
      // and which no answer can reach. The state file for the halted 02:55 run
      // still said this hours later.
      this.settleAwaitingVerification();
      // …and the records that still claim to be running. This block reaches
      // here holding ZERO lanes, which is the strongest evidence this process
      // will ever have that a `running` record is stale — and until now it
      // touched no record at all, so a run that parked here kept its in-flight
      // phases exactly as they were and only `reconcileRun` could ever close
      // them, which it refuses to do for a `parked` run. Settled BEFORE
      // `persist()`, so the terminal status and the records it implies reach
      // disk together rather than one restart apart.
      for (const phase of settleInFlightRecords(
        state, this.now().toISOString(), TEARDOWN_SETTLES,
      )) {
        this.emit('phase', { phase, status: 'interrupted' });
      }
      // The RUN has settled — finished, or stopped by an operator — so the
      // shared trees it held are released, and returned to the branch they
      // were found on where that is safe (control-tower phase 40, #41).
      // Bounded: a few git reads and one switch per held repository.
      if (state.treeHolds?.length && this.treesSettle()) await this.releaseTrees().catch(() => { /* named per tree */ });
      // `persistNow`, not `persist`: this is the run's TERMINAL checkpoint and
      // the loop is about to unwind, so there is no later save to fold into.
      // A debounced write here is the one a process exits before paying.
      this.persistNow();
      this.emit('run', { state });
    }
  }

  /**
   * Apply the scope fence to this tick's candidates (control-tower phase 6,
   * #19) and answer which of them must not board. The one rule lives in
   * `applyScopeFence`, which the healer asks too; this is only its drive-loop
   * wiring — the journal, the emits and the save.
   */
  /**
   * The candidates a RE-OPENED phase holds (control-tower phase 62, #68): a
   * phase whose direct dependency's §Verification came back red after its
   * handoff read complete waits until that dependency verifies green. Direct
   * dependencies only — the engine's readiness rule is direct, and a phase two
   * removes away is already waiting on the one in between. The held phase keeps
   * its status (it is outstanding work, never settled); its note names the
   * holder, and `phase.verification-held` is written once per change of it.
   */
  private verificationHeld(candidates: readonly number[]): Set<number> {
    const state = this.state!;
    const held = new Set<number>();
    const reopened = new Set(Object.values(state.phases).filter((r) => r.reopened).map((r) => r.phase));
    const dependencies = this.deps.phaseDependencies;
    if (!reopened.size || !dependencies) return held;
    for (const phase of candidates) {
      if (reopened.has(phase)) continue;
      let deps: number[] = [];
      try { deps = dependencies(state.slug, phase) ?? []; } catch { deps = []; }
      const by = deps.filter((dep) => reopened.has(dep)).sort((a, b) => a - b);
      if (!by.length) continue;
      held.add(phase);
      const record = phaseRecord(state, phase);
      const note = `verification hold: ${by.map((p) => `P${p}`).join(', ')} re-opened — `
        + `${by.length === 1 ? 'its' : 'their'} §Verification is red although the handoff reads complete`;
      if (record.note !== note) {
        record.note = note;
        this.record('phase.verification-held', { held: by }, phase);
      }
    }
    return held;
  }

  private async fenceCandidates(candidates: readonly number[]): Promise<Set<number>> {
    const state = this.state!;
    const records = Object.values(state.phases);
    // Nothing can fence and nothing is fenced: no scope read, no pass.
    if (!records.some((r) => (r.status === 'parked' && r.declared) || r.waitingOn?.some((h) => h.kind === 'fence'))) {
      return new Set();
    }
    const scopes = new Map<number, string[]>();
    for (const phase of new Set([...candidates, ...records.map((r) => r.phase)])) {
      scopes.set(phase, await this.scopeFor(phase));
    }
    let changed = false;
    const fenced = applyScopeFence(state, candidates, (phase) => scopes.get(phase) ?? ['all'], this.now().getTime(), {
      journal: (event, data, phase) => this.record(event, data, phase),
      changed: (phase, record) => {
        changed = true;
        this.emit('phase', { phase, status: record.status, ...(record.waitingOn ? { waitingOn: record.waitingOn } : {}) });
      },
    });
    if (changed) {
      this.persist();
      this.emit('run', { state });
    }
    return fenced;
  }

  /**
   * The claims of this run's LIVE lanes — the ones holding a grant (#64). No
   * scheduler, no admission, and nothing is serial: a harness that is not
   * about concurrency boards exactly as it always did.
   */
  private ownLanes(): { phase: number; scope: string[]; branch?: string; tree?: string }[] {
    if (!this.deps.scheduler) return [];
    const out: { phase: number; scope: string[]; branch?: string; tree?: string }[] = [];
    for (const [phase, lane] of this.lanes) {
      if (!lane.grant) continue;
      out.push({
        // What the lane HOLDS — its grant ∪ what its session's lock added (#488).
        phase, scope: this.heldScopeOf(phase) ?? lane.grant.scope,
        ...(lane.grant.branch ? { branch: lane.grant.branch } : {}),
        ...(lane.grant.tree ? { tree: lane.grant.tree } : {}),
      });
    }
    return out;
  }

  /**
   * The candidates a KEPT lane holds back (one-pool phase 21, #354 #295), each
   * mapped to its holder: a phase of this run with `keepsLane` that is
   * resumable (`KEEPER_STATUSES`), holds no grant, is not in flight and is not
   * itself boardable in this pass — a keeper that boards now holds its scope
   * through the fill pass instead. A candidate whose claim meets the holder's
   * in the same tree (the scheduler's own test, `serialBehindOf`) waits, and
   * is journalled `run.lane-held` once per holder, sibling and keep.
   */
  private async keptLaneHolds(
    pool: readonly number[], inFlight: ReadonlyMap<number, unknown>, verificationHeld: ReadonlySet<number> = new Set(),
  ): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    const state = this.state!;
    // Never a keeper held on a dependency's re-verification — the fix it waits
    // for may share its scope, and the two would hold each other with nothing
    // in flight — nor one an operator withdrew from the queue (its siblings
    // board instead, control-tower phase 99).
    const holders = Object.values(state.phases).filter((record) => record.keepsLane
      && KEEPER_STATUSES.includes(record.status) && !inFlight.has(record.phase)
      && !this.lanes.get(record.phase)?.grant && !pool.includes(record.phase)
      && !verificationHeld.has(record.phase) && !record.queueControl?.withdrawn);
    if (!holders.length) return out;
    const claims = await Promise.all(holders.map((record) => this.laneClaim(record.phase)));
    for (const phase of pool) {
      const behind = await this.serialBehindOf(phase, claims);
      if (behind === null) continue;
      out.set(phase, behind);
      // Serial behind its holder, as behind a live lane (steady-console phase
      // 14, #475): a placement, never undriven work.
      this.markSerial(phase, behind);
      const keep = phaseRecord(state, behind).keepsLane!;
      const key = `${behind}:${phase}:${keep.at}`;
      if (this.laneHeldJournalled.has(key)) continue;
      this.laneHeldJournalled.add(key);
      // A keep its phase's own job holds says so, naming the job (#451 #475).
      const live = Boolean(keep.jobs?.length);
      this.record('run.lane-held', {
        holder: behind, reason: live ? 'live-job' : keep.reason, paths: keep.paths, since: keep.at,
        holderStatus: phaseRecord(state, behind).status, ...(keep.watch ? { watch: keep.watch } : {}),
        ...(live ? { jobs: keep.jobs, kept: keep.reason } : {}),
        ...(keep.probed?.length ? { probed: keep.probed } : {}), ...(keep.wrapup ? { wrapup: true } : {}),
      }, phase);
    }
    return out;
  }

  /**
   * A keep whose only fact was its phase's own live jobs goes the tick they
   * have all ended (steady-console phase 14, #475): nothing of the phase is
   * left in the tree, and its siblings board — `phase.lane-unkept {by:
   * 'console', why: 'job-ended'}`. Asked of the process table alone
   * (`stillRunning`, at most `REAP_SAMPLE_MS` old), so a keep recorded before
   * a console restart is answered too. A keep that also stands on uncommitted
   * paths, a probed file or a wrap-up stays: those end at its boarding — but
   * its `jobs` follow the ones still running, as a jobs-only keep's do while
   * one of several runs on, so what the keep names is what holds the tree.
   */
  private async releaseEndedKeeps(): Promise<void> {
    const state = this.state!;
    const reaper = this.deps.reaper ?? sessionReaper;
    for (const record of Object.values(state.phases)) {
      const keep = record.keepsLane;
      if (!keep?.jobs?.length) continue;
      const running = await reaper.stillRunning(keep.jobs).catch(() => keep.jobs!);
      if (running.length === keep.jobs.length) continue;
      if (!keptOnJobsAlone(keep) || running.length) {
        // Some ended, or the keep stands on more than its jobs: it keeps what
        // still runs, so the item that names it names the jobs as they are.
        if (running.length) keep.jobs = running; else delete keep.jobs;
        this.persist();
        continue;
      }
      delete record.keepsLane;
      this.record(LANE_UNKEPT_EVENT, laneUnkeptData(keep, { by: 'console', why: 'job-ended' }), record.phase);
      this.persist();
      this.emit('phase', { phase: record.phase, status: record.status });
    }
  }

  /**
   * Nothing to start, and a sibling held only behind a keep that stands on
   * its phase's own live jobs (steady-console phase 14, #475): the run waits
   * IN the loop — `waiting` on `external`, nothing charged — and reads the
   * jobs again every `REAP_SAMPLE_MS` (`deps.jobCheckMs`), so the tick the
   * last one ends `releaseEndedKeeps` drops the keep and the sibling boards.
   * A wait clock that ends first, a wake (a person's press, a handoff written
   * outside) or a stop ends the wait too, and the loop reads the board again.
   * Any other hold is the loop's usual ending (`enterRunWaiting`).
   */
  private async waitOutJobs(laneHeld: ReadonlyMap<number, number>, nowIso: string): Promise<boolean> {
    const state = this.state!;
    const keeps = [...new Set(laneHeld.values())]
      .map((holder) => phaseRecord(state, holder).keepsLane)
      .filter((keep): keep is NonNullable<PhaseRecord['keepsLane']> => Boolean(keep && keptOnJobsAlone(keep)));
    if (!keeps.length) return false;
    const clocks = Object.values(state.phases)
      .filter((r) => r.status === 'waiting' && r.parkedUntil && r.parkedUntil > nowIso)
      .map((r) => Date.parse(r.parkedUntil!)).filter(Number.isFinite);
    const clock = clocks.length ? Math.min(...clocks) : Infinity;
    const until = Number.isFinite(clock) ? new Date(clock).toISOString() : null;
    const step = this.deps.jobCheckMs ?? REAP_SAMPLE_MS;
    const reaper = this.deps.reaper ?? sessionReaper;
    state.waitUntil = until;
    setRunState(state, 'waiting', { kind: 'external', until });
    this.persist();
    this.emit('run', { state });
    for (;;) {
      const left = clock - this.now().getTime();
      if (left <= 0) break;
      const woke = await Promise.race([this.sleep(Math.min(step, left)).then(() => false), this.wake.promise.then(() => true)]);
      if (this.abort?.signal.aborted) return true;
      if (woke) { this.wake = wakeSignal(); break; }
      const ended = await Promise.all(keeps.map(async (keep) => !(await reaper.stillRunning(keep.jobs!).catch(() => keep.jobs!)).length));
      if (ended.some(Boolean)) break;
    }
    if (state.status === 'waiting') setRunState(state, this.resumedStatus());
    state.waitUntil = null;
    state.waitReason = null;
    this.persist();
    this.emit('run', { state });
    return true;
  }

  /** The kept-lane holds this loop already journalled, by `holder:phase:at`. */
  private readonly laneHeldJournalled = new Set<string>();

  /**
   * A phase just boarded this pass, as a claim the rest of the pass is serial
   * behind — and a candidate's own claim. A phase whose lane already holds a
   * grant claims what it HOLDS (`heldScopeOf`, #488), never less.
   */
  private async laneClaim(phase: number): Promise<{ phase: number; scope: string[]; branch?: string; tree?: string }> {
    const claim = await this.admissionClaim(phase);
    const scope = this.heldScopeOf(phase) ?? claim.admitScope;
    return { phase, scope, ...(claim.branch ? { branch: claim.branch } : {}), ...(claim.tree ? { tree: claim.tree } : {}) };
  }

  /**
   * The scope this phase's lane HOLDS (steady-console phase 8, #488 #489): its
   * grant ∪ the `scope=` of its own lock file, read live (`RunnerDeps.liveLock`).
   *
   * A session may widen its own claim — `phase-lock.sh claim --scope a,b` —
   * when its work reaches a repository its Repos cell did not name; the lock is
   * then the truth about what it edits, and the grant only what it was admitted
   * on. Every reader used to weigh the grant: a sibling meeting only the added
   * repository boarded into the same mirror and found the lock held (#488), and
   * the keepalive re-claimed with the grant, so the lock FILE lost the
   * repository too and another run was admitted over uncommitted work (#489).
   *
   * ONE reading for every reader: the fill pass's serial check (`ownLanes`,
   * `laneClaim`), the boarding claim and the keepalive (`refreshLease`). A
   * widening is pushed to the scheduler (`Scheduler.widenGrant`), so another
   * run's admission weighs it without a scan reading lock files; a grant only
   * ever widens, never narrows mid-lane. Each new widening is journalled once:
   * `phase.lock-scope-widened {grant, held, added}`.
   *
   * Only a lock of THIS run counts (`autopilot/<runId>`) — a foreign holder's
   * scope is not this lane's to hold — and a lock that names no scope adds
   * nothing. `admitted` stands in for the grant when the lane holds none (a
   * harness with no scheduler); null when there is neither, and the caller's
   * own claim stands.
   */
  protected heldScopeOf(phase: number, admitted?: readonly string[]): string[] | null {
    const state = this.state;
    const lane = this.lanes.get(phase);
    const grant = lane?.grant ?? null;
    const base = grant?.scope ?? admitted;
    if (!state || !base) return null;
    let lock: { owner: string; scope?: readonly string[] } | null | undefined;
    try { lock = this.deps.liveLock?.(state.slug, phase); } catch { lock = null; }
    const added = lock && lock.owner === autopilotOwner(state.id) ? uncoveredTokens(lock.scope ?? [], base) : [];
    if (!added.length) return [...base];
    const held = [...base, ...added];
    if (grant) {
      // The scheduler's grant IS the lane's (`Scheduler.grant` resolves the
      // same object); widened here too in case it was released under us.
      this.deps.scheduler?.widenGrant(grant.id, held);
      grant.scope = [...grant.scope, ...uncoveredTokens(held, grant.scope)];
    }
    const fresh = lane ? added.filter((token) => !(lane.heldAdded ?? []).includes(token)) : [];
    if (lane && fresh.length) {
      lane.heldAdded = [...(lane.heldAdded ?? []), ...fresh];
      const visible = (tokens: readonly string[]): string[] => tokens.filter((token) => token !== SHARED_CHECKOUT_TOKEN);
      this.record('phase.lock-scope-widened', { grant: visible(base), held: visible(held), added }, phase);
    }
    return held;
  }

  /**
   * The lowest phase of this run whose lane this phase's claim meets in the
   * same tree — the scheduler's own test (`scopesIntersect`, and not carved
   * apart by `claimsDisjoint`) — or null. See the boarding loop (#64).
   */
  private async serialBehindOf(
    phase: number, ahead: readonly { phase: number; scope: string[]; branch?: string; tree?: string }[],
  ): Promise<number | null> {
    if (!this.deps.scheduler || !ahead.length) return null;
    const claim = await this.laneClaim(phase);
    const hits = ahead.filter((other) => other.phase !== phase
      && scopesIntersect(other.scope, claim.scope) && !claimsDisjoint(other, claim));
    return hits.length ? Math.min(...hits.map((other) => other.phase)) : null;
  }

  /**
   * The boot's half of the shutdown's requeue stamp (steady-console phase 3,
   * #553): a phase that was waiting in the queue when the console went away
   * re-enters it on this drive's first pass, exactly as it was boarding —
   * its hint kept (a recovery's written at the stamp), a park that was ending
   * put back `waiting` with its window past, a board-ready phase as itself —
   * at the age and reservation the withdrawal kept (`queueSince`,
   * `queueReserving`, #81), and never classified by the ladder on the way: the
   * restart withdrew it, nothing was tried, and a classification is what
   * turned the measured landing into `foreign-live`, `phase.undriven` and a
   * run parked "nothing is ready" for a minute. `phase.readopt-requeued` says
   * so. A record an attempt has moved since the stamp is its own story.
   */
  protected requeueAfterShutdown(): void {
    const state = this.state!;
    this.requeuedThisDrive.clear();
    for (const record of Object.values(state.phases)) {
      const stamp = record.requeue;
      if (!stamp) continue;
      delete record.requeue;
      if (record.attemptStartedAt && record.attemptStartedAt > stamp.at) continue;
      if (record.status !== 'pending' && record.status !== 'queued' && record.status !== 'waiting') continue;
      if (stamp.as === 'park') {
        record.status = 'waiting';
        if (!record.parkedUntil || record.parkedUntil > stamp.at) record.parkedUntil = stamp.at;
      } else if (record.status === 'queued') {
        record.status = 'pending';
      }
      delete record.waitingOn;
      this.requeuedThisDrive.add(record.phase);
      this.record('phase.readopt-requeued', {
        as: stamp.as, intent: stamp.intent, stampedAt: stamp.at,
        age: record.queueSince ?? stamp.since ?? null, reserving: Boolean(record.queueReserving ?? stamp.reserving),
        ...(record.boardingHint ? { hint: record.boardingHint.rung, brief: record.boardingHint.brief } : {}),
      }, record.phase);
    }
  }

  /**
   * Close every queue episode no admission of this loop owns (#81) — see the
   * call in `driveInSpan`. `restarted` when the queue that held it is gone
   * (this scheduler has never driven the run: a new console), ended where it
   * was last seen waiting; `withdrawn` when a loop of this console ended
   * without withdrawing it. The record goes back to startable, its entry's
   * age and reservation kept for the next admission.
   */
  protected closeOrphanedEpisodes(): void {
    const state = this.state!;
    const scheduler = this.deps.scheduler;
    if (!scheduler) return;
    let seen = drivenRuns.get(scheduler);
    if (!seen) drivenRuns.set(scheduler, seen = new Set());
    const restarted = !seen.has(state.id);
    seen.add(state.id);
    const now = this.now().toISOString();
    // The run's blocked stretch ends where its LAST waiting phase was last seen
    // (#64) — after a restart, never through the downtime; otherwise now.
    let lastSeen = restarted ? Date.parse(state.blockedOpen?.since ?? '') : Date.parse(now);
    for (const record of Object.values(state.phases)) {
      if (!record.queuedAt) continue;
      const end = restarted ? restartedAt(record, now) : now;
      if (!(Date.parse(end) <= lastSeen)) lastSeen = Date.parse(end);
      const closed = restarted
        ? closeQueueEpisode(record, 'restarted', end)
        : closeQueueEpisode(record, 'withdrawn', now, 'stop');
      if (closed) this.record('phase.queue-closed', closed, record.phase);
      // A dead claim's two hours restart with the console that measures them.
      record.lockWaitSince = undefined;
      if (record.status === 'queued') {
        record.status = 'pending';
        delete record.waitingOn;
      }
    }
    foldRunBlocked(state, Number.isFinite(lastSeen) ? new Date(lastSeen).toISOString() : now);
  }

  /**
   * Read every gate this live run is holding a phase on again (one-pool phase
   * 23, #239) — on the drive tick, at most once per `GATE_REREAD_MS` per phase,
   * and at once after a docs change anywhere in the docs root
   * (`noteForeignDocs`): the gate a `plan <slug>:<N>` check reads is ANOTHER
   * plan's handoff, a change this run's own watcher filter never named. A gate
   * that now reads clear puts its phase back to `pending` — the board lists it
   * ready, and the boarding's own gate read decides it as it always does; one
   * still closed keeps its record and its note, and nothing is journalled. A
   * review hold is not a gate and is not re-read here.
   *
   * In EVERY board bucket but `done` (steady-console phase 3, #508 ask 2): a
   * phase whose handoff says in-progress — any resumed phase — sits in the
   * engine's `in-progress` bucket, and a hold read only for `ready` phases was
   * never read again. A read that could not answer leaves the record alone.
   */
  private async rereadGates(board: Board): Promise<void> {
    const state = this.state!;
    const now = this.now().getTime();
    const dirty = this.gatesDirty;
    this.gatesDirty = false;
    const planChanged = this.planDirty;
    this.planDirty = false;
    let anyHeld = false;
    for (const record of Object.values(state.phases)) {
      // A plan change that gives a QUEUED phase a dependency not yet done
      // (steady-console phase 45, #673's queue half) takes it out of the queue:
      // the board now reads it `waiting`, so it is not ready work, and an entry
      // left standing kept its seniority, aged into a reservation against other
      // runs' phases and read `queued` on every surface. Back to `pending`; the
      // pass that reads its dependency done boards it, and it queues again.
      if (planChanged && record.status === 'queued' && !this.lanes.has(record.phase)) {
        const unmet = board.states[record.phase] === 'waiting' ? board.blockedBy?.[record.phase] ?? [] : [];
        if (unmet.length && this.leaveQueueForPlan(record, unmet)) continue;
      }
      // The plan itself changed (measured-console phase 30, #416): an OPEN record
      // that is not held on a gate reads its gate again too, so a phase added to a
      // live plan — or one whose Gate-check was rewritten — shows its true kind
      // before it boards. Only the record's gate moves here; whether it boards is
      // still `runPhase`'s gate read, which re-reads after an admission that
      // outlived a plan change.
      if (planChanged && (record.status === 'pending' || record.status === 'queued') && !this.lanes.has(record.phase)
        && (record.gate || board.states[record.phase] === 'ready')) {
        const gate = await this.readGate(record.phase);
        if (!gate) continue;
        const was = record.gate ?? null;
        if (!was || was.kind !== gate.kind || was.clear !== gate.clear || was.detail !== gate.detail) {
          record.gate = gate;
          this.record('phase.gate-reread', { gate, was, by: 'plan-change' }, record.phase);
          this.emit('phase', { phase: record.phase, status: record.status, gate });
        }
        continue;
      }
      if (record.status !== 'gated' || !record.note?.startsWith(GATE_HELD_NOTE)) continue;
      if (board.states[record.phase] === 'done' || this.lanes.has(record.phase)) continue;
      anyHeld = true;
      const last = this.gateReadAt.get(record.phase) ?? 0;
      if (!dirty && now - last < this.gateRereadMs()) continue;
      this.gateReadAt.set(record.phase, now);
      const gate = await this.readGate(record.phase);
      if (!gate) continue;
      if (!gate.clear) { record.gate = gate; continue; }
      const was = record.note;
      record.status = 'pending';
      record.gate = gate;
      delete record.note;
      this.gateReadAt.delete(record.phase);
      this.record('phase.gate-cleared', { gate, was: was ?? null, by: dirty ? 'docs-change' : 'reread' }, record.phase);
      this.emit('phase', { phase: record.phase, status: record.status, gate });
    }
    // While a gate holds a phase the loop wakes on the re-read's own clock —
    // a lane can run for hours, and its settling is the loop's only other wake.
    if (anyHeld) this.armLadderRecheck(now + this.gateRereadMs());
  }

  /**
   * Phases a plan change took out of the queue, with the dependencies it gave
   * them (#673's queue half) — read by the lane's own catch, which says so
   * instead of naming an operator's withdrawal.
   */
  private replannedOut = new Map<number, number[]>();

  /**
   * Take a queued phase out of the queue because the plan now has it wait on
   * `unmet` (#673's queue half). The episode closes `withdrawn` with
   * `why: 'plan-change'` and the holders it named go with it; the scheduler's
   * withdrawal ends the lane's admission, and the lane puts the record back to
   * `pending`. False when no entry of this run stands for it.
   */
  private leaveQueueForPlan(record: PhaseRecord, unmet: readonly number[]): boolean {
    const state = this.state!;
    const scheduler = this.deps.scheduler;
    const entry = scheduler?.entryOf(state.id, record.phase);
    if (!scheduler || !entry) return false;
    const at = new Date(this.now().getTime()).toISOString();
    const closed = closeQueueEpisode(record, 'withdrawn', at, 'plan-change');
    if (closed) this.record('phase.queue-closed', closed, record.phase);
    endLockWait(record);
    this.replannedOut.set(record.phase, [...unmet]);
    scheduler.withdrawEntry(entry.id);
    foldRunBlocked(state, at);
    this.persist();
    return true;
  }

  /**
   * The declaration decides (steady-console phase 3, #540). A phase whose
   * `waiting-external` STANDS (`standingWait`: the session's own declaration,
   * nothing landed, its budget unspent, a pollable ref pending, its `date:`
   * backstop ahead) is never boarded on a door that RELAUNCHED its run — a
   * person's, the clock's, the usage limit's, the boot's: the #245 rule
   * (`cutWaitsForResume`) carried to the doors it did not reach. Such a record
   * — `waiting` on a clock that ran out before this loop began, or settled to
   * `pending` while the run stood — is restated `waiting` on the wait's own
   * clock (the backstop, else the budget's end), its refs left to the watch
   * clock, and journalled `phase.wait-restored`; a landing resumes it, the
   * backstop or the budget's end brings it up. A window that ends while this
   * loop drives resumes its session as it always did, and a landing
   * (`landingReserve`), a person's re-board and an owed verification are never
   * held here. True when it restated the record.
   */
  private restateStandingWait(phase: number, nowMs: number, loopStartedMs: number): boolean {
    const state = this.state!;
    const record = state.phases[String(phase)];
    if (!record || record.engineWait || owesVerification(record) || this.landingReserve.has(phase) || this.lanes.has(phase)) return false;
    // A park the last console's loop had already ended — it was boarding, in
    // the queue, when the console went away (#553) — is not a wait any more.
    if (this.requeuedThisDrive.has(phase)) return false;
    if (record.boardingHint?.by === PERSON_SLOT_BY) return false;
    const ranOut = record.status === 'waiting' && Boolean(record.parkedUntil) && Date.parse(record.parkedUntil!) <= loopStartedMs;
    const settled = record.status === 'pending' && !record.parkedUntil;
    if (!ranOut && !settled) return false;
    const standing = standingWait(record, nowMs);
    if (!standing) return false;
    const was = { status: record.status, clock: record.parkedUntil ?? null };
    record.status = 'waiting';
    record.parkedUntil = standing.until;
    delete record.boardingHint;
    record.note = `waiting on ${standing.refs.join(', ')} — its declaration stands, so the relaunch did not board it; `
      + `a landing resumes it, ${standing.backstop ? `its backstop (${standing.backstop}) or ` : ''}its clock at ${standing.until} brings it up`;
    syncWaitClock(state);
    this.record('phase.wait-restored', {
      was: was.status, clock: was.clock, until: standing.until, refs: standing.refs, backstop: standing.backstop,
    }, phase);
    this.persist();
    this.emit('phase', { phase, status: record.status, note: record.note });
    return true;
  }

  /**
   * Wait IN the loop on the engine's own clocks (steady-console phase 3) when
   * nothing else can board: a gate the engine could not read (#508,
   * `gateUnreadUntil`) and a phase parked on an unreadable boot prompt (#504,
   * `engineWait`). These are seconds to minutes of the machine's load, never
   * somebody else's clock, so the loop does not end on them the way a declared
   * wait ends it (`enterRunWaiting`): the run reads `waiting` on `engine-busy`
   * until the soonest, cut short by a stop or a halt, and the loop reads again.
   * A declared wait due sooner goes first, through `enterRunWaiting`. False:
   * no engine clock to wait on.
   */
  private async waitOutEngine(gateHeld: readonly number[], nowIso: string, asked: Set<number> | null): Promise<boolean> {
    const state = this.state!;
    const open = Object.values(state.phases).filter((r) => r.status === 'waiting' && r.parkedUntil && r.parkedUntil > nowIso
      && (!asked || asked.has(r.phase)));
    const engine = [
      ...gateHeld.map((p) => this.gateUnreadUntil.get(p)),
      ...open.filter((r) => r.engineWait).map((r) => Date.parse(r.parkedUntil!)),
    ].filter((at): at is number => at !== undefined && Number.isFinite(at));
    if (!engine.length) return false;
    const at = Math.min(...engine);
    const other = open.filter((r) => !r.engineWait).map((r) => Date.parse(r.parkedUntil!)).filter(Number.isFinite);
    if (other.length && Math.min(...other) < at) return false;
    const until = new Date(at).toISOString();
    state.waitUntil = until;
    setRunState(state, 'waiting', { kind: 'engine-busy', until });
    this.persist();
    this.emit('run', { state });
    await this.sleep(Math.max(0, at - this.now().getTime()));
    if (this.abort?.signal.aborted) return true;
    if (state.status === 'waiting') setRunState(state, this.resumedStatus());
    state.waitUntil = null;
    state.waitReason = null;
    this.persist();
    this.emit('run', { state });
    return true;
  }

  /**
   * The phase-level stop that keeps the admission's place (steady-console
   * phase 3, #504): a boot prompt still unreadable after its two re-reads parks
   * the PHASE `waiting` on the next step of the engine-busy series — never a run
   * halt, never a charge, never a rung, its siblings driving on — with its
   * `queueSince` kept, so it is the first admitted once the engine answers.
   * Only `ENGINE_BUSY_MAX_WAITS` such parks in a row halt `plan-unreadable`,
   * naming the read. The provisional lock is already given back.
   */
  private waitOnEngine(phase: number, unreadable: Unreadable): boolean {
    const state = this.state!;
    const record = phaseRecord(state, phase);
    const waits = (record.engineWait?.waits ?? 0) + 1;
    const error = describeUnreadable(unreadable);
    if (waits > ENGINE_BUSY_MAX_WAITS) {
      delete record.engineWait;
      this.halt(`the engine could not compose the boot prompt for phase ${phase} ${waits * 3} times in a row — no read `
        + `answered, which says nothing about the plan: ${error}`, phase, 'plan-unreadable');
      return false;
    }
    // The NEXT step of the series: its first two steps were the in-place
    // re-reads, so the first wait is the third (60 s), the last repeated.
    const series = this.deps.engineBusyBackoffMs ?? ENGINE_BUSY_BACKOFF_MS;
    const delayMs = series[Math.min(waits + 1, series.length - 1)] ?? 0;
    const now = this.now().getTime();
    const at = new Date(now).toISOString();
    const until = new Date(now + delayMs).toISOString();
    record.status = 'waiting';
    record.parkedUntil = until;
    record.engineWait = { at, until, waits, why: unreadable.why, code: unreadable.code, error };
    record.parkReason = `the engine could not read its boot prompt — read again at ${until}`;
    record.note = `waiting on the engine: its boot prompt could not be read (${error}) — it boards first once the engine answers`;
    // The queue age stays: an admission it waited for is not given away.
    record.queueSince ??= at;
    syncWaitClock(state);
    // A sibling's lane can run for hours: the clock wakes the drain, so the
    // phase is read again when its wait ends, not when that lane settles.
    this.armLadderRecheck(now + delayMs);
    this.record('phase.boot-prompt-unreadable', {
      reads: 3, waits, delayMs, until, why: unreadable.why, code: unreadable.code, signal: unreadable.signal,
      ms: unreadable.ms, error, queueSince: record.queueSince ?? null, heldMail: Boolean(record.heldBootMail),
    }, phase);
    this.persist();
    this.emit('phase', { phase, status: record.status, note: record.note });
    return true;
  }

  /** How long a held or unreadable gate waits before it is read again — `GATE_REREAD_MS`, or the test seam. */
  protected gateRereadMs(): number {
    return this.deps.gateRereadMs ?? GATE_REREAD_MS;
  }

  /**
   * A re-read of one phase's gate for `rereadGates`: the verdict, or null when
   * there is nothing to act on — the read threw, or it could not answer
   * (steady-console phase 3, #508), in which case the record is left exactly
   * as it was and the console log says why. Never a gate of kind `unreadable`.
   */
  private async readGate(phase: number): Promise<GateStatus | null> {
    const state = this.state!;
    let gate: GateStatus;
    try {
      gate = readGateStatus(await this.engine(['--gate-status', String(phase)], { PHASE_EXEC_GATES: '1' }));
    } catch (error) {
      log.warn('runner.gate-reread-failed', { slug: state.slug, phase, error });
      return null;
    }
    if (gate.unreadable) {
      log.warn('runner.gate-reread-failed', { slug: state.slug, phase, error: gate.detail, why: gate.unreadable.why });
      return null;
    }
    return gate;
  }

  /**
   * What a boarding drops before it journals `phase.start` (steady-console
   * phase 3, #508 ask 3, #540): a gate verdict of kind `none` or `unreadable`
   * — what a dead read wrote before this phase, never a gate — the
   * `gate not clear:` note a hold left, and a run-level `nothing-ready` halt,
   * which a phase starting disproves. The measured record read `running` with
   * all three still on it after its phase was live again.
   *
   * A boarding IS a phase starting. A recovery's start is not yet one — a
   * closeout or a recheck spawns nothing, and a resume that cannot resume ends
   * before any session does — so a recovery drops the record's two here and
   * lifts the run's halt where its session starts (`liftNothingReady`).
   */
  protected dropStaleHolds(record: PhaseRecord, why: 'boarded' | 'recovery'): void {
    if (record.gate && !record.gate.clear && (record.gate.kind === 'none' || record.gate.kind === 'unreadable')) delete record.gate;
    if (record.note?.startsWith(GATE_HELD_NOTE)) delete record.note;
    if (why === 'boarded') this.liftNothingReady(record.phase, why);
  }

  /** The run-level `nothing-ready` halt, lifted because phase N's session starts. */
  protected liftNothingReady(phase: number, why: 'boarded' | 'recovery'): void {
    const state = this.state!;
    if (state.halt?.kind !== 'nothing-ready') return;
    this.record('run.halt-cleared', { kind: state.halt.kind, reason: state.halt.reason, why, phase });
    if (state.finishedReason === state.halt.reason) delete state.finishedReason;
    state.halt = null;
  }

  /**
   * The order this pass boards its candidates in — SENIORITY (control-tower
   * phase 86, #128 #132 #114), never "the board's ready phases first":
   *
   *   1. a PERSON's re-board (`boardingHint.by` is the person slot): an
   *      operator's resume-phase or Retry outranks every console candidate;
   *   ⅒. a wrap-up that KEEPS its lane (`keepsLane`, control-tower phase 109,
   *      #192) — it handed off `partial` with its own WIP uncommitted in a
   *      shared tree, so no sibling boards into that tree before it;
   *   ¼. an operator's PIN, then a lane KEPT for it (control-tower phase
   *      100, #135 B.8, D.16) — the plan's next lane, by a person's word;
   *   1½. a phase whose committed WIP is RED (`wipRed`, control-tower phase
   *      89, #127) — a rank, not a seniority clock: its red is every
   *      sibling's base, so it boards first however young its claim;
   *   1¾. a phase the scheduling POLICY promotes (control-tower phase 100):
   *      under `blocker-first` one a sibling declared itself blocked on, under
   *      `critical-path` one on the plan's critical path — the higher rank first;
   *   2. a landing's reservation (`landWatch`);
   *   3. an owed re-verification (`record.reverify`);
   *   4. every phase with a seniority clock (`seniorityOf` — queue age, hint
   *      time, an expired park), OLDEST first;
   *   5. the rest — phases that never waited — in the board's own order.
   *
   * Stable: a tie keeps the candidate order, which is the board's. The candidate
   * list was `[reverifying, board.ready, expiredWaits, hinted]` and the fill
   * stops at `maxLanes()`, so a phase that had already worked — a wrap-up, a
   * checkpoint, a wall — lost every free lane to phases that never started. A
   * phase this order moves past earlier candidates is journalled once per claim
   * (`phase.seniority`), so "why did P59 board before P80" has an answer.
   */
  private boardingOrder(phases: number[]): number[] {
    if (phases.length < 2) return phases;
    const state = this.state!;
    // The ranker is pure and shared with the queue forecast (one-pool phase 39,
    // #380): `runner/boarding-order.ts`, its ranks in its header.
    const ordered = boardingOrderOf(phases, {
      slug: state.slug,
      recordOf: (phase) => phaseRecord(state, phase),
      now: this.now().toISOString(),
      promotionOf: (phase) => this.promotionOf(phase),
      landingReserve: this.landingReserve,
    });
    ordered.forEach((row, position) => {
      if (!row.why) return;
      const ahead = ordered.slice(position + 1).filter((other) => other.index < row.index).map((other) => other.phase);
      if (!ahead.length) return;
      const key = `${row.phase}:${row.why.clock}:${row.why.since}`;
      if (this.seniorityJournalled.has(key)) return;
      this.seniorityJournalled.add(key);
      this.record('phase.seniority', { clock: row.why.clock, since: row.why.since, ahead }, row.phase);
    });
    return ordered.map((row) => row.phase);
  }


  /**
   * Every park this run holds has its clock armed (control-tower phase 86,
   * #132). A park written before this loop began — a resumed run, a restart,
   * a stored record — had no poke: its reset passed with nothing to fire it,
   * and the phase waited for some OTHER lane to end before a fill pass read it
   * (vca P19: 41 minutes, while its sibling took the lane). A clock past the
   * timer ceiling is left for a later tick; arming it would fire at once.
   */
  private armOwnParkPokes(): void {
    const now = Date.now();
    for (const record of Object.values(this.state!.phases)) {
      if (record.status !== 'waiting' || !record.parkedUntil || this.parkPokes.has(record.phase)) continue;
      const delay = Date.parse(record.parkedUntil) - now;
      if (delay > 0 && delay < MAX_TIMER_MS) this.armParkPoke(record.phase, record.parkedUntil);
    }
  }

  /** The seniority decisions this loop already journalled, by `phase:clock:since`. */
  private readonly seniorityJournalled = new Set<string>();

  /**
   * The fill's admission order (steady-console phase 44, #662). The lanes one
   * fill starts run their reads before admission side by side — the boarding
   * gate is an engine subprocess — and each asked the scheduler the moment its
   * own read answered. Under load phase 2's read could answer first and take the
   * one seat a braked account had, its sibling phase 1 queued behind the brake:
   * which phase boarded, and on which account, was the machine's to decide. So
   * each lane a fill starts takes a turn here, in boarding order, and asks the
   * scheduler only once the lane before it has asked, or has left without
   * asking: the queue meets the plan's order whatever the reads' timing was.
   */
  private admissionTail: Promise<void> = Promise.resolve();
  private readonly admissionTurns = new Map<number, { prior: Promise<void>; pass: () => void }>();

  /** A lane the fill is starting joins the end of the admission order. */
  private takeAdmissionTurn(phase: number): void {
    this.passAdmissionTurn(phase);
    const prior = this.admissionTail;
    let pass: () => void = () => {};
    this.admissionTail = new Promise<void>((resolve) => { pass = resolve; });
    this.admissionTurns.set(phase, { prior, pass });
  }

  /** This lane has asked the scheduler, or will not ask: the next lane may. Idempotent. */
  private passAdmissionTurn(phase: number): void {
    const turn = this.admissionTurns.get(phase);
    if (!turn) return;
    this.admissionTurns.delete(phase);
    turn.pass();
  }

  /**
   * Does a landing reservation that has not been admitted yet — one boarding
   * in this fill, or in a lane still waiting on its scope — share this phase's
   * scope? Then this phase waits a tick behind it rather than racing it into
   * the scheduler: `runPhase` reads the gate before it admits, and a sibling
   * whose gate answered first would take the lane the landing was promised.
   */
  private async landingHeld(phase: number, starting: readonly number[]): Promise<boolean> {
    if (!this.landingReserve.size || this.landingReserve.has(phase)) return false;
    // A keep over uncommitted work is never held for a reserved landing
    // (steady-console phase 14, #533): the landing would board into its files.
    if ((phaseRecord(this.state!, phase).keepsLane?.paths ?? 0) > 0) return false;
    const reserved = [...this.landingReserve].filter((p) => p !== phase && starting.includes(p));
    if (!reserved.length) return false;
    const scope = await this.scopeFor(phase);
    for (const p of reserved) {
      if (scopesIntersect(await this.scopeFor(p), scope)) return true;
    }
    return false;
  }

  /**
   * One lane, as a promise that always settles.
   *
   * `Promise.race` is how the loop waits, and a race rejects the moment ANY
   * racer does — which would drop the loop out of its `while` while other
   * lanes still held live sessions, with nothing left to reap them. So a lane
   * that throws becomes a lane that finished badly.
   */
  private laneOf(phase: number, board: Board): Promise<{ phase: number; carryOn: boolean }> {
    return this.runPhase(phase, board).then(
      (carryOn) => { this.passAdmissionTurn(phase); return { phase, carryOn }; },
      (error: unknown) => {
        this.passAdmissionTurn(phase);
        log.error('runner.lane.crashed', { phase, error });
        this.halt(`phase ${phase} failed inside the runner: ${(error as Error)?.message ?? error}`, phase, 'phase-crashed');
        return { phase, carryOn: false };
      },
    );
  }

  /**
   * The `gates` row's answer for this run (phase 11): `delegated` — a manual
   * gate is briefed to the phase's own session to evidence and clear — or
   * `operator`. The plan's row, else this console's word, else the shipped
   * `delegated`; the legacy `delegateHumanGates` dep is the console's word for
   * a harness that supplies nothing else.
   */
  private gatesPolicy(): { answer: string; source: string } {
    const prefs = this.deps.policyPrefs?.()
      ?? (this.deps.delegateHumanGates ? { delegateHumanGates: this.deps.delegateHumanGates() } : null);
    const resolved = policyForKey('gates', this.state, prefs);
    return resolved ? { answer: resolved.answer, source: resolved.source } : { answer: 'operator', source: 'default' };
  }

  /**
   * The credential preflight (phase 11, ZTD-4): the ids the plan names for
   * this phase, asked of the registry by id. Answers `null` when nothing is
   * named or the harness has no registry; `{ park }` under `require` with a
   * missing id (the phase is parked with the class's errand, nothing spent);
   * otherwise records the missing ones on the record under `continue` and
   * updates the run's manifest row in place.
   */
  private async preflightCredentials(phase: number): Promise<{ park: string | null } | null> {
    const state = this.state!;
    const record = phaseRecord(state, phase);
    delete record.credentialsMissing;
    const named = this.deps.planCredentials?.(state.slug, phase);
    if (!named?.ids.length || !this.deps.credentialsHeld) return null;
    const policy = named.policy
      ?? policyForKey('credentials', state, this.deps.policyPrefs?.() ?? null)?.answer
      ?? 'continue';
    let verdicts: { id: string; status: string; reason: string }[];
    try {
      verdicts = await this.deps.credentialsHeld(named.ids);
    } catch (error) {
      // A registry that could not answer refuses nothing — the MCP preflight's
      // rule: "I could not check" and "it is missing" are different facts.
      this.record('phase.credential-preflight', {
        ids: named.ids, held: [], missing: [], policy, skipped: String((error as Error)?.message ?? error),
      }, phase);
      return null;
    }
    const held = verdicts.filter((v) => v.status === 'ok').map((v) => v.id);
    const missing = verdicts.filter((v) => v.status === 'fail').map((v) => ({ id: v.id, reason: v.reason }));
    this.record('phase.credential-preflight', {
      ids: named.ids, held, missing: missing.map((m) => m.id), policy,
      ...(verdicts.some((v) => v.status === 'skip') ? { unprobed: verdicts.filter((v) => v.status === 'skip').map((v) => v.id) } : {}),
    }, phase);
    if (!missing.length) return null;
    const manifestRow = state.manifest?.decisions.find((row) => row.key === 'credentials');
    if (manifestRow) {
      manifestRow.state = 'outstanding';
      manifestRow.value = `${missing.map((m) => `\`${m.id}\``).join(', ')} not held on this console (phase ${phase}); policy ${policy}`;
    }
    if (policy === 'require') {
      const slot = ((state.recoveries ??= {})[String(phase)] ??= { attempts: 0, lastAt: new Date().toISOString() });
      const situation: Situation = {
        id: 'blocked-declared', sub: 'credential', key: 'blocked-declared:credential',
        label: 'Declared blocked · credential', blurb: '', actor: 'person',
        why: missing.map((m) => `${m.id}: ${m.reason}`),
      };
      const errand = errandFor(situation.key, slot.rungs ?? [], phase, undefined, null, null, null, null,
        this.policyFor(situation.key));
      errand.need = `The credential${missing.length === 1 ? '' : 's'} the plan names for phase ${phase} and this console does not hold: `
        + `${missing.map((m) => `\`${m.id}\` (${m.reason})`).join('; ')}.`;
      // A missing credential is an item of Your turn (control-tower phase 132,
      // #209): a `secret-entry` per id whose proof is `credential:<id>` —
      // presence by name, the value never taken — and the errand IS the first,
      // so the item's own push is the one announcement.
      const items = missing
        .map((m) => this.deps.humanStep?.(credentialTurnInput({ slug: state.slug, phase, runId: state.id }, m.id, m.reason)) ?? null)
        .filter((step): step is HumanStep => step !== null && !('refused' in step));
      if (items[0]) errand.stepId = items[0].id;
      slot.errand = errand;
      record.endedAt ??= errand.at;
      this.record('phase.errand', { ...errand, label: situation.label, reason: 'credential policy is require', by: 'preflight' }, phase);
      return { park: `credential policy is require and ${missing.map((m) => m.id).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not held — ${errand.how}` };
    }
    record.credentialsMissing = missing;
    return { park: null };
  }

  /** Returns false when the run must stop. */
  private async runPhase(phase: number, board: Board): Promise<boolean> {
    const state = this.state!;
    const record = phaseRecord(state, phase);
    // The identity the run started on, checked before anything boards
    // (control-tower phase 91, #131): a re-login as somebody else between two
    // phases parks the run here — it never spends a session on their login.
    if (this.identityDrifted(phase)) return false;
    // …and a run an automatic switch moved off its account goes back once that
    // account has reset (control-tower phase 92, #100): at this boarding, the
    // lanes' boundary, before the phase spawns anywhere.
    this.switchBackAtBoundary(phase);
    // `activePhase` is set at SPAWN time by `syncMirror`, never here. The gap
    // between this line and the spawn is three subprocesses and possibly a
    // queue wait; a phase can still turn out not to start, and one that never
    // starts must not have the run claiming to be on it — the pointer feeds
    // the header chip, the "in-progress" row, the ask box and run:state emits,
    // and an early write here is what made an armed pause look ignored.

    /* ---- review hold ----
     * Checked BEFORE the gate, and before any subprocess: a phase whose
     * dependency has requested changes is not going to board whatever the gate
     * says, and the cheapest honest refusal is the one that spends nothing.
     *
     * `gated` is the right status even though no gate is involved. The reader's
     * next move is identical — somebody must answer something before this can
     * run — and inventing a status word would mean teaching the ladder, the
     * situation classifier, the run page's queued tab and every "is anything
     * ready?" summary a vocabulary they would all have to agree on. The NOTE is
     * what tells the two apart, and it says whose hold this is: the console's,
     * not the engine's. `phase.review-held` is its own journal line for the
     * same reason `phase.gate-delegated` is: an audit has to be able to tell
     * "a person's gate" from "a person's review" without parsing prose. */
    const held = this.deps.reviewHold?.(this.state!.slug, phase) ?? [];
    if (held.length) {
      record.status = 'gated';
      record.note = reviewHoldNote(held);
      this.record('phase.review-held', { held }, phase);
      this.emit('phase', { phase, status: record.status, reviewHold: held });
      // Other ready phases may still be runnable — a hold is not a halt.
      return true;
    }

    /* ---- gate ----
     * PHASE_EXEC_GATES=1 is the deliberate opt-in `cmd` gates wait for — the
     * runner is the automation the comment in phase-graph.sh names, and it was
     * the one caller that forgot to say so, leaving every cmd gate reporting
     * "not executed" forever. Page views still never execute plan-authored
     * commands: Service.gateStatus passes no env. */
    // The plan as this read sees it: an admission that outlives a change to it reads again (#416).
    const gateEpoch = this.planEpoch;
    const readBoardingGate = async () => readGateStatus(await this.engine(['--gate-status', String(phase)], { PHASE_EXEC_GATES: '1' }));
    let gate = await readBoardingGate();
    // Rule 1 (steady-console phase 3, #508): a read the engine could not answer
    // is not a gate. It is read once more, on the engine-busy series' first
    // step; still unreadable, the record stays exactly as it was — never
    // `gated`, never a gate of kind `none`, never a halt — the phase is not a
    // candidate again until the re-read clock has passed, and the loop wakes
    // for it then. The measured record: a dead read stored as
    // `{clear: false, kind: 'none'}` and the phase parked `gated` on it.
    if (gate.unreadable) {
      const series = this.deps.engineBusyBackoffMs ?? ENGINE_BUSY_BACKOFF_MS;
      await this.sleep(series[0] ?? 0);
      const blocked = this.boardingBlocked();
      if (blocked) {
        this.record('phase.not-started', { reason: notStartedReason(blocked, 'while its gate was read again') }, phase);
        return true;
      }
      gate = await readBoardingGate();
    }
    if (gate.unreadable) {
      const until = this.now().getTime() + this.gateRereadMs();
      this.gateUnreadUntil.set(phase, until);
      this.armLadderRecheck(until);
      this.record('phase.gate-unreadable', {
        reads: 2, why: gate.unreadable.why, code: gate.unreadable.code, signal: gate.unreadable.signal,
        error: gate.detail, until: new Date(until).toISOString(),
      }, phase);
      this.emit('phase', { phase, status: record.status, gateUnreadable: gate.detail });
      return true;
    }
    this.gateUnreadUntil.delete(phase);
    record.gate = gate;
    // A `human` gate the operator has DELEGATED behaves like an ai-clearable
    // one: the boot prompt briefs the session to verify each condition against
    // evidence it can cite and record the clearance, or stop with the condition
    // it could not verify named. Off unless asked for — see `delegateHumanGates`.
    // `--gate-status` reports the human family as `manual:` (the *kind* word
    // `human` comes from `--gate-kind`), so match the same set the classifier
    // does. An unevaluated `cmd` gate is excluded: that is a read that declined
    // to run the command, not a person's decision. Since P9 the engine says so
    // in the kind (`unevaluated:`), which does not match this regex at all; the
    // detail sniff stays for a gate read by an older engine on the same box.
    const humanFamily = /^(manual|human|OVERDUE)$/i.test(gate.kind)
      && !/\bnot executed\b/i.test(gate.detail ?? '');
    // The `gates` row's answer (phase 11, ZTD-5): the plan's `## Decisions`
    // row, else this console's `policy.gates` (the legacy `delegateHumanGates`
    // switch folds in), else the shipped `delegated` — operator decision 11.
    const gatesPolicy = this.gatesPolicy();
    // A gate the plan marks MANUAL is a person's, whatever that row says
    // (control-tower phase 107, #174): a session boarded on a delegated manual
    // gate recorded its own approval as `ai-session-delegated` and went on to
    // change production data. The KIND is the engine's (`--gate-kind`: `human`
    // for `manual` and for a type it does not know, which it reads as manual),
    // asked only for a closed gate in the human family. A read that fails, or
    // answers a word that is not a kind a session may take, is a person's gate
    // — the safe side. Delegation still reaches a human-family VERDICT on a
    // gate the plan did not mark manual (an overdue deadline).
    const personsGate = !gate.clear && humanFamily
      && (await this.engine(['--gate-kind', String(phase)]).then(
        (result) => result.code !== 0 || !['ai', 'auto', 'none'].includes(readText(result).trim()),
        () => true,
      ));
    const delegated = humanFamily && gatesPolicy.answer === 'delegated' && !personsGate;
    // A delegated gate the session cannot EVIDENCE stops here, before the
    // spend: a `manual` gate whose conditions are not written cannot be
    // verified against anything a session could cite, and boarding it buys a
    // session whose first task is impossible.
    // (`readGateStatus` echoes the whole verdict as `detail` when nothing
    // follows the colon, so a bare `manual:` reads as no conditions too.)
    const detail = (gate.detail ?? '').trim();
    const conditions = detail === gate.kind || detail === `${gate.kind}:` ? '' : detail;
    const unevidenceable = delegated && !conditions;
    if (!gate.clear) {
      if (gate.kind === 'ai' || (delegated && !unevidenceable)) {
        // An ai-clearable gate is the session's FIRST task, not a wall: the
        // engine's own boot prompt orders it to verify each condition, do the
        // work to make failing ones true, and record the clearance before
        // implementing. Booting is exactly how this gate gets cleared. A
        // delegated human gate rides the same path under its own journal line,
        // because "a person's gate a session was asked to verify" is a
        // different fact from "a gate the plan marked ai-clearable" and an
        // audit has to be able to tell them apart.
        this.record(delegated ? 'phase.gate-delegated' : 'phase.gate-ai', {
          gate, ...(delegated ? { decisionKey: 'gates', source: gatesPolicy.source } : {}),
        }, phase);
      } else {
        // human or auto: nothing this run can do — a person must approve (the
        // phase page's Gate card), or the world must change. `gated`, not
        // `parked`: the reader's next move is different, and so is the label.
        const why = unevidenceable
          ? 'delegated, but the gate states no condition a session could evidence — a person approves it'
          : personsGate && gatesPolicy.answer === 'delegated'
            ? 'a gate the plan marks manual is a person\'s — never delegated to a session, whatever the gates row says'
            : null;
        record.status = 'gated';
        record.note = `${GATE_HELD_NOTE} ${gate.kind}${gate.detail ? ` — ${gate.detail}` : ''}${why ? ` (${why})` : ''}`;
        this.record('phase.gated', { gate, ...(why ? { why, decisionKey: 'gates', source: gatesPolicy.source } : {}) }, phase);
        this.emit('phase', { phase, status: record.status, gate });
        // Other ready phases may still be runnable, so this is not a halt.
        return true;
      }
    }

    // A pause, halt or stop armed while the gate subprocess ran must end the
    // boarding BEFORE admission — past this point the phase visibly queues
    // (journal line, queued tab, run:state emit) for a run that has already
    // decided to stop.
    const blockedAfterGate = this.boardingBlocked();
    if (blockedAfterGate) {
      this.record('phase.not-started', {
        reason: notStartedReason(blockedAfterGate, 'while the gate was checked'),
      }, phase);
      return true;
    }

    /* ---- admission ----
     * Before the lock belt-check, and deliberately so. The lock answers "is
     * this PHASE taken"; admission answers "may anything touch these REPOS
     * right now", which is the larger question and the one that can make a
     * phase wait rather than fail. Asking it after the gate keeps a gated
     * phase from occupying a queue slot it was never going to use.
     *
     * A park that is ending — an elapsed wait, or a landing `landWatch` handed
     * this loop — goes through the queue as itself. `admit` stamps `queued`
     * while the scope is held, the honest word for that wait, but
     * `runPhaseAdmitted` asks "is this the wait's own resume?" of `waiting`: a
     * park that had to queue — a landing's reservation meeting its busy scope,
     * the very case the reservation exists for — boarded as a fresh attempt,
     * with the engine's boot text instead of the landing, no
     * `phase.wait-resume`, and the park's clock left on a running record. The
     * word comes back the moment the queue is left. */
    const endingPark = record.status === 'waiting';
    let grant: ScopeGrant | null = null;
    for (;;) {
      try {
        // In the fill's boarding order (#662): the lane before this one has
        // asked first, and this one's turn passes the moment its own request
        // is in the queue — not when it is granted.
        await this.admissionTurns.get(phase)?.prior;
        grant = await this.admit(phase, 'phase', { onRequested: () => this.passAdmissionTurn(phase) });
        this.passAdmissionTurn(phase);
      } catch (error) {
        this.passAdmissionTurn(phase);
        // Serial behind a live lane of its own run (#64): `admit` has already
        // marked it; it stays startable — a park that was ending stays the park
        // it was — and the loop boards it when that lane ends.
        if (error instanceof AdmissionSerial) {
          if (record.status === 'queued') record.status = endingPark ? 'waiting' : 'pending';
          return true;
        }
        // Waited two hours behind somebody else's lock. `admit` has already
        // parked the phase and named the holder, so there is nothing to add and
        // nothing to start — the loop carries on to whatever else is ready.
        if (error instanceof AdmissionCapped) return true;
        if (!(error instanceof AdmissionAborted)) throw error;
        // Stopped while it waited. Nothing started, so nothing is owed an
        // explanation beyond the journal — and the phase stays startable: a park
        // stays the park it was, so the next loop resumes it (a landing too, which
        // rides on its declaration) rather than boarding it fresh.
        if (record.status === 'queued') record.status = endingPark ? 'waiting' : 'pending';
        // …or the plan changed under it and gave it a dependency not yet done
        // (#673's queue half): it waits on the board, and queues again from there.
        const replanned = error instanceof AdmissionWithdrawn ? this.replannedOut.get(phase) : undefined;
        this.replannedOut.delete(phase);
        this.record('phase.not-started', {
          // …or an operator took this one entry out of the queue (control-tower
          // phase 99): the run carries on, and boards its other phases instead.
          reason: replanned
            ? `the plan now has it depend on phase ${replanned.join(', ')}, not done yet — it left the queue and queues again once that is done`
            : error instanceof AdmissionWithdrawn
              ? withdrawnReason(record.queueControl?.withdrawn)
              : 'the run was stopped while this phase waited for its scope',
          ...(replanned ? { by: 'plan-change', unmet: replanned } : {}),
        }, phase);
        return true;
      }
      // The wait inside `admit` can be hours (control-tower phase 86, #136): a
      // phase queued while the board read its dependency done must not board on
      // the board it read BEFORE the wait. A grant that waited re-reads a fresh
      // one; a dependency it shows not done HOLDS the phase — the grant goes
      // back, and the phase re-enters the queue with its age and an `after`
      // holder naming the dependency. Never withdrawn: it boards the scan its
      // dependency is done. An unreadable board is no evidence either way.
      if (!this.admittedAfterWait.delete(phase)) break;
      const fresh = await this.board();
      if (fresh.error || !fresh.phased) break;
      this.noteBoard(fresh);
      board = fresh;
      const after = this.awaitingOf(phase);
      if (!after) break;
      this.deps.scheduler?.release(grant);
      grant = null;
      this.record('phase.admission-held', { after, age: record.queueSince ?? null }, phase);
      this.persist();
    }
    // The plan changed while it queued (measured-console phase 30, #416): the gate
    // it read was the old plan's — a phase appended live read its graph row before
    // its section existed, and an `ai` gate with no detail boarded a person's
    // release. The grant goes back and the phase stays startable; the next pass
    // boards it through this same gate read, over the plan as it now stands.
    if (this.planEpoch !== gateEpoch) {
      if (grant) this.deps.scheduler?.release(grant);
      grant = null;
      if (record.status === 'queued') record.status = endingPark ? 'waiting' : 'pending';
      this.record('phase.gate-reread', { gate: record.gate ?? null, was: record.gate ?? null, by: 'admitted-after-plan-change' }, phase);
      this.persist();
      return true;
    }
    // Compare-and-set: a word somebody else wrote during the wait (a skip, a
    // per-phase stop) is theirs, and `runPhaseAdmitted` answers it on arrival.
    if (endingPark && record.status === 'queued') record.status = 'waiting';

    // The lane exists from here on, so every control can find this phase even
    // before its child has a pid — and so the `finally` below has exactly one
    // place to undo all of it. Its start instant is what the ladder's
    // attempt-end settlement measures from: a rung climbed BEFORE it is this
    // lane's to settle; one climbed inside it on the way out is the next's.
    const laneStartedAt = new Date().toISOString();
    const lane: Lane = {
      phase, pid: null, handle: null, grant, frozen: null, freezeTimer: null, stopped: null, checkpointed: false, checkpointNote: null, leaseTimer: null,
      // What a per-lane stop fires: the lane's sessionless work runs under it (#528).
      abort: new AbortController(),
      // The stalemate counter is the phase's, not the lane's: three attempts
      // that changed nothing is a claim about the phase, and each of those
      // attempts had a lane of its own.
      signals: newLaneSignals(this.now().getTime(), { idleAttempts: record.idleAttempts }),
    };
    this.lanes.set(phase, lane);
    this.armLivenessTicker();

    // Its own checkout, if this plan asked for one. Before the session, because
    // the worktree IS the session's cwd; after admission, because a phase that
    // never got its scope must not leave a directory behind.
    const boardable = await this.acquireWorktree(phase, lane);
    await this.notePhaseOutsideRoot(phase, lane);
    // Where every repository this phase is NOT scoped to stands right now, so
    // the `finally` can tell whether the phase committed in one (S6).
    const unscopedBefore = await this.unscopedHeads(phase, lane);
    // Where each SHARED repository of the scope stood before this run's first
    // session in it — the branch its settle returns it to (phase 40, #41).
    if (boardable) await this.noteTreesFound(phase, lane);

    try {
      // `false` means it halted on a resync conflict. The `finally` still runs,
      // so the grant, the lane and the mirror are released exactly as they are
      // for every other way out of this method.
      return boardable ? await this.runPhaseAdmitted(phase, board, lane) : false;
    } finally {
      // 🔴 The settle's git work may THROW — a landing's rebase session that
      // cannot start is the measured case (#117) — and a throw here skipped
      // every line below it: the grant stayed held against every queued phase
      // that overlapped the lane, the lane stayed in the table and nothing was
      // persisted. Journalled, then re-thrown once the scope is given back, so
      // the lane's catch halts `phase-crashed` exactly as it always has.
      let settleError: unknown = null;
      try {
        await this.reportScopeDrift(phase, unscopedBefore, lane);
        this.clearLeaseTimer(lane);
        // Before the scope is released: the merge reads and moves the run branch,
        // and a sibling lane admitted the instant this one let go could otherwise
        // start its own worktree from a branch mid-merge.
        await this.landWorktree(phase, lane);
        // Before the grant goes, so no phase of this console is admitted into a
        // tree between this lane letting go and the run's hold on it being on
        // record: the lock is the PHASE's, the branch is the RUN's (#41).
        await this.noteTreeHolds(phase, lane);
      } catch (error) {
        settleError = error;
        this.clearLeaseTimer(lane);
        this.record('phase.landing-threw', { error: (error as Error)?.message ?? String(error) }, phase);
      }
      this.deps.scheduler?.release(lane.grant);
      this.clearLanePlace(phase);
      this.clearFreezeTimer(lane);
      // The lane's stall ends with it (#80) — before the lane is gone, while
      // its signals can still be read.
      this.endLaneStall(phase);
      this.lanes.delete(phase);
      // Nothing is serial behind a lane that has ended (#671): its siblings are
      // ready again from this instant, whatever the next pass decides.
      this.sweepSerialBehind(phase);
      // A lane ending may be exactly what a phase the ladder left standing was
      // waiting on (#114): the pass looks again at any whose scope meets it.
      this.noteLaneFreed(phase, lane.grant?.scope ?? await this.scopeFor(phase).catch((): string[] => ['all']));
      // No rung stays `running` past its attempt (RCV-6): whatever the
      // outcome-driven settles above left open is settled here from the
      // record the attempt left, so `chargeRung` can never book the NEXT
      // attempt's spend onto this one's rung.
      this.settleRungsAfterAttempt(phase, laneStartedAt);
      this.syncMirror();
      this.persist();
      // Re-thrown only after the lane has given everything back.
      // eslint-disable-next-line no-unsafe-finally
      if (settleError) throw settleError;
    }
  }

  /**
   * Give this lane its own worktree, or leave it sharing the root — and say
   * which, once, in the journal.
   *
   * Every refusal is NAMED (`worktree.ts` §REFUSAL_REASON) and none of them is
   * fatal: a run that cannot have worktree lanes is a run that behaves exactly
   * as every run behaved before this feature, which is the correct fallback for
   * an optimisation. The one thing that must never happen is a silent one — a
   * plan that says `Worktrees: on` and gets shared checkouts anyway, with
   * nothing anywhere saying why.
   *
   * `not-opted-in` is deliberately silent. It is the default, it is true of
   * essentially every run, and journalling it would put a line in every phase
   * of every plan to report that a feature nobody asked for was not used.
   *
   * Answers whether the phase may BOARD. Only one thing says no: a resync
   * conflict (D9), which halts for the same reason a landing conflict does —
   * git declined to guess which of two edits to the same lines is right, and
   * boarding a session onto a lane in that state would have it work from a base
   * a person has already told the console is wrong.
   */
  private async acquireWorktree(phase: number, lane: Lane): Promise<boolean> {
    const state = this.state!;
    // The PHASE outranks the plan-wide directive, in both directions — a
    // phase that must see its siblings' work as it lands carves itself OUT of
    // a plan-wide `on` exactly as often as one doing isolated work carves
    // itself in. Silence inherits: `isolationFor` answers `undefined` rather
    // than inventing `shared`, which is what keeps the plan's own word
    // reachable on every plan ever written.
    // An operator's `isolate-phase` (control-tower phase 90, #150) outranks
    // the plan for this phase alone: it is the escape from a run-long branch
    // hold, pressed by a person who read the wait.
    const own = state.isolatePhases?.includes(phase)
      ? 'worktree'
      : this.deps.planIsolation?.(state.slug, phase);
    const directive = own
      ? (directiveIsolates(own) ? 'on' : 'off')
      : this.deps.planWorktrees?.(state.slug);
    const refusal = await checkAvailable({
      root: state.root, gitMode: state.gitMode, directive,
    });
    if (refusal) {
      if (refusal !== 'not-opted-in' && !this.worktreeRefusalNoted) {
        this.worktreeRefusalNoted = true;
        this.record('run.worktree-unavailable', {
          refusal,
          // For a run standing on a MIRROR, the stock has-submodules sentence
          // ("a scoped phase would board a session into an empty tree") is
          // false — its phases share the run's mounted checkout, and that is
          // the honest thing to say.
          reason: refusal === 'has-submodules' && this.state?.mountedRepos?.length
            ? 'the run root has submodules, so per-phase lanes are unavailable — '
              + "phases share the run's mirror checkout instead"
            : REFUSAL_REASON[refusal],
        }, phase);
      }
      return true;
    }

    const names = this.laneNamesFor(phase);
    // Locked while it lives (phase 7). `git worktree prune` skips a locked
    // tree and `worktree remove` refuses one, so the belt protects the lane
    // from every direction at once — this console's own sweeps, a second
    // console's, and a person's `git worktree remove` in the wrong terminal.
    const lock = worktreeLockReason({ kind: 'lane', slug: state.slug, phase, runId: state.id });
    const got = await acquireLane(state.root, names, { lock, ...(await this.baseFor()) });
    if (got.resync) {
      // Every resync is journalled, including the one that changed nothing:
      // "this retry started from the same place the last one did" is exactly
      // what an operator staring at a repeated failure needs to know.
      this.record('phase.worktree-resynced', {
        branch: names.laneBranch, from: names.runBranch, ...got.resync,
      }, phase);
      if (got.resync.kind === 'conflict') {
        this.halt(
          `phase ${phase}'s worktree could not be caught up with ${names.runBranch}: `
          + `${got.resync.detail}. Conflicted: ${got.resync.files.join(', ')}. `
          + `The merge was ABORTED and nothing was lost — the lane still holds every commit `
          + `it made, at ${names.dir}. `
          + `Resolve it there (merge ${names.runBranch} in by hand), then Retry phase ${phase}.`,
          phase,
          'worktree-merge',
        );
        return false;
      }
    }
    if (!got.ok || !got.dir) {
      this.record('phase.worktree-failed', {
        dir: names.dir, branch: names.laneBranch, detail: got.detail,
      }, phase);
      return true;
    }
    lane.worktree = got.dir;
    // Both, together, or neither: `syncMirror` writes the branch only alongside
    // the directory, so a lane that shares the root never claims a branch of
    // its own. This is the one place either is decided.
    lane.branch = names.laneBranch;
    // …and the lock, only on git's word (phase 15). A retry re-fastens it, so
    // a stale reason from a first attempt is overwritten or dropped here too.
    if (got.locked) lane.lockReason = lock;
    else delete lane.lockReason;
    this.worktreePhases.add(phase);
    this.record('phase.worktree', {
      dir: got.dir, branch: names.laneBranch, into: names.runBranch,
    }, phase);
    return true;
  }

  /**
   * Fold a settled lane's commits into the run branch.
   *
   * A conflict HALTS with `worktree-merge`, names both lanes and lists the
   * conflicted files. It is the one halt in this file whose remedy is neither a
   * rung of the ladder nor a retry: git declined to guess which of two edits to
   * the same lines is right, and no automated rung knows either. Nothing is
   * lost — the merge was aborted, and the lane branch still holds every commit.
   */
  /**
   * Remove this run's worktrees at the end of the loop.
   *
   * Never destructive about work: `pruneRun` leaves any lane whose branch still
   * holds commits the run branch does not have — the state after a conflict
   * halt — and never deletes a branch at all. What it removes is checkouts that
   * have nothing the run branch is missing.
   */
  private async pruneWorktrees(): Promise<void> {
    const state = this.state;
    if (!state) return;
    // 🔴 A loop that ends RESUMABLE keeps its trees (#94). A pause, a halt, a
    // wait on a clock — the run comes back to the checkout it left, and this
    // prune took every clean mount of a paused run's mirror, so the resume met
    // a mirror with holes in it. Retention is a question about a run that is
    // OVER; a run that is only stopped has not reached it. Decided on the
    // status the loop's `finally` has already settled (`halting` → `halted`).
    if (runResumable(state)) {
      const homes = this.worktreeHomes();
      if (this.worktreePhases.size || homes.all.some((home) => existsSync(join(home, state.id)))) {
        this.record('run.worktrees-kept', { status: state.status, reason: 'resumable', ...(state.workRoot ? { dir: state.workRoot } : {}) });
      }
      return;
    }
    // Gated on the DIRECTORY, not on state, and that is the load-bearing part.
    //
    // Two shapes reach here — a run that took per-phase LANES, and an isolated
    // run whose own checkout is the integration tree — and a third that is
    // neither: a run that HAD a tree and dropped isolation mid-run, whose state
    // now says `shared` while the tree it minted is still registered and still
    // holding `pe/<slug>`. Gating on `worktreePhases` left every isolated run's
    // tree standing forever; gating on `state.checkout` would leave the dropped
    // one's. Asking the filesystem covers all three and cannot go stale, and it
    // costs one `existsSync` on a path that does not exist for any run that
    // never opted into anything.
    const homes = this.worktreeHomes();
    if (!this.worktreePhases.size && !homes.all.some((home) => existsSync(join(home, state.id)))) return;
    const phases = [...this.worktreePhases];
    try {
      const { removed, kept, lockedForeign, preserved, held } = await pruneRun(state.root, {
        home: homes.active, runId: state.id, slug: state.slug, phases,
        // The run's own word (phase 15), else the console's, read fresh.
        retention: state.worktreeRetention ?? this.deps.worktreePrefs?.().retention,
        failed: runEndedBadly(state),
      });
      this.reportForeignLocks(lockedForeign);
      this.worktreePhases.clear();
      this.landedLanes.clear();
      // `workRoot` goes when the directory does — it points at a tree, and a
      // path to nothing would send the next reader (a recovery, a QA ticket,
      // the run page) somewhere that no longer exists. `checkout` STAYS
      // `worktree`: it records what this run got, which is a fact about its
      // history and does not stop being true when the tree is swept up after
      // it. Kept means DIRTY — `pruneRun`'s one refusal — so the path is still
      // real and the operator still wants it.
      // A mirror's `removed` names its MOUNTS, never the integration directory
      // itself — `pruneMirror` deletes that wholesale once nothing is kept —
      // so the pointer also goes when the directory it names no longer exists.
      if (state.workRoot && (removed.includes(state.workRoot) || !existsSync(state.workRoot))) {
        delete state.workRoot;
        delete state.mountedRepos;
        // …and the detach decision goes with the tree — the FIFTH door out of
        // the worktree shape, after `refuse()`, the `not-opted-in` arm and
        // `decideDetach`'s own re-decision. `branchFor` reads `detachAt`
        // unconditionally, so a finished detached run whose tree this just
        // removed went on answering `detached@<sha>` to the lease refresh of
        // a later recovery lane and to anything else that asked — a lock and
        // an env qualified by a commit its session, now in the shared root,
        // is not standing at. The next drive re-decides it from scratch.
        delete state.detachAt;
        // …and WRITTEN. This runs after the loop's `finally` has already
        // checkpointed — it is fired and not awaited there — so without this
        // the file on disk keeps a `workRoot` pointing at a directory this
        // function has just deleted, which is the one thing the field must
        // never say. Guarded on identity because a new run may have started on
        // this Runner while the prune's git calls were in flight; persisting
        // then would write THIS run's object over that one's.
        //
        // `persistNow`, because "WRITTEN" above is the whole point: this fires
        // AFTER the loop's `finally` has checkpointed, so there is no later
        // save to ride on. Through the debounce the run can end first and the
        // file keeps a `workRoot` naming a directory this function has just
        // deleted — the one thing the field must never say.
        if (this.state === state) this.persistNow();
      }
      // The run's settle (steady-console phase 25, #562): every phase's
      // unpushed record read again now its trees are gone or pushed — a tree
      // the prune removed holds no work, and a head on `origin` is landed.
      // BEFORE the pruned line, and written at once (`persistNow`, as the
      // workRoot above is): the line marks the prune's last write to the run
      // file, so whoever waits for it — a resume, a hand repair — reads a
      // settled record that nothing of the prune overwrites after it.
      if (this.state === state) {
        await this.rereadUnpushed({ persistNow: true }).catch((error) => log.warn('runner.unpushed-failed', { error: String(error) }));
      }
      this.record('run.worktrees-pruned', {
        removed: removed.length, kept,
        // Untracked files moved aside so their mounts could go (#184).
        ...(preserved.length ? { preserved } : {}),
      });
      // A mount kept because it holds WORK is a person's act, named with the
      // paths — never a silent `kept` nobody reads (control-tower phase 112,
      // #184: a kept mount pinned two run branches until a hand check).
      if (held.length) {
        const mounts = held.map((one) => one.mount);
        this.record('run.errand', {
          need: `the run's mirror kept ${held.length === 1 ? 'a mount' : `${held.length} mounts`} that hold uncommitted work: `
            + mounts.map((mount) => (mount ? `\`${mount}\`` : 'the root')).join(', '),
          how: held.map((one) => `${one.mount || 'the root'} (${one.dir}) holds ${one.paths.join(', ') || 'what git could not read'}`)
            .join('; ')
            + ' — commit it on the run branch or discard it, then remove the tree with `git worktree remove`; '
            + 'until then the mount keeps its branch checked out.',
          mounts,
          reason: 'the prune kept a mount that holds uncommitted work',
          by: 'runner',
        });
      }
    } catch (error) {
      this.record('run.worktrees-pruned', {
        removed: 0, kept: phases.map(String),
        error: (error as Error)?.message ?? String(error),
      });
    }
  }

  /**
   * Every repository under the run root this phase's scope does NOT name,
   * with the commit it stands at — the baseline `reportScopeDrift` compares to.
   *
   * 🔴 Nothing detected a phase committing OUTSIDE its declared scope (S6). The
   * Repos cell is what admission carves on, what the lock records and what two
   * plans are allowed to run concurrently on the strength of — and it was
   * enforced nowhere at all. Under a mirror the commit does not even land in an
   * isolated tree: an unmounted repository is read through `--add-dir` from the
   * SHARED checkout, so the commit goes on whatever trunk that checkout has out.
   *
   * This is DETECTION, not containment — the boarding-time `--add-dir`
   * narrowing is Pro (phase 6). A journal line is what makes the next
   * "where did this commit come from?" answerable in one read instead of six.
   */
  private async unscopedHeads(
    phase: number, lane: Lane,
  ): Promise<{ scope: string[]; heads: Map<string, string>; laneBranch?: string }> {
    const state = this.state!;
    const heads = new Map<string, string>();
    // The phase's OWN scope, and the grant's only as a cross-check: the grant
    // is absent for a run with no scheduler, and reporting the drift against an
    // empty scope would name no rule for the commit to have broken.
    const declared = [...(lane.grant?.scope ?? []), ...await this.scopeFor(phase)];
    try {
      const scope = new Set(declared);
      // `all` claims every repository, so nothing is out of scope and there is
      // nothing to measure — the honest answer, and the cheap one.
      if (scope.has('all')) return { scope: [...scope], heads };
      const rels = ['', ...parseGitmodulesPaths(state.root)];
      for (const rel of rels) {
        if (scope.has(rel || basename(state.root))) continue;
        if (rel && scope.has(rel)) continue;
        const repo = rel ? join(state.root, rel) : state.root;
        if (!existsSync(join(repo, '.git'))) continue;
        const sha = await commitOf(repo, 'HEAD');
        if (sha) heads.set(rel, sha);
      }
    } catch {
      // A baseline that could not be taken is no baseline: `reportScopeDrift`
      // then compares nothing, which is the only safe direction for a probe.
    }
    // The branch the lane's commits ride — the credit's "on the lane's branch".
    const laneBranch = this.branchFor(phase);
    return { scope: [...new Set(declared)], heads, ...(laneBranch ? { laneBranch } : {}) };
  }

  /**
   * Journal any repository outside the phase's scope that gained commits THIS
   * PHASE made (control-tower phase 63, #88).
   *
   * A moved HEAD is not a phase's drift: every writer on the machine commits
   * into the docs root, and a shared submodule moves under other plans. So each
   * new commit goes through `creditDrift` (`scope-drift.ts`) — never a
   * `phase-lock:` commit, never another plan's, never a write inside the
   * declared scope (the Repos tokens plus the docs root's per-slug token), and
   * only one on the lane's branch or printed by its own session. A repository
   * with nothing credited says nothing; one with something says what was left
   * out beside it, so a reader can see the line was filtered and by how much.
   */
  private async reportScopeDrift(
    phase: number, before: { scope: string[]; heads: Map<string, string>; laneBranch?: string }, lane?: Lane,
  ): Promise<void> {
    if (!before.heads.size) return;
    const state = this.state!;
    try {
      for (const [rel, start] of before.heads) {
        const repo = rel ? join(state.root, rel) : state.root;
        const now = await commitOf(repo, 'HEAD');
        if (!now || now === start) continue;
        const standing = before.laneBranch ? await baseBranch(repo) : undefined;
        const { credited, excluded } = creditDrift(await commitsWithPaths(repo, start), {
          slug: state.slug,
          scope: before.scope,
          rel,
          onLaneBranch: !!before.laneBranch && standing === before.laneBranch,
          sessionCommits: lane?.sessionCommits ?? [],
        });
        if (!credited.length) continue;
        this.record('phase.scope-drift', {
          repo: rel || '.',
          scope: formatScope(declaredScope(before.scope, state.slug)),
          from: start.slice(0, 12),
          to: now.slice(0, 12),
          commits: credited.map(({ sha, subject }) => ({ sha, subject })),
          ...(Object.keys(excluded).length ? { excluded } : {}),
          reason: 'this phase committed in a repository its Repos cell does not name — '
            + 'admission, the lock and every concurrent plan were told it would not',
        }, phase);
      }
    } catch (error) {
      log.warn('runner.scope-drift-probe', { slug: state.slug, phase, error });
    }
  }

  /* ---------------------------------------------------------------- *
   * The landing policy engine's seams (many-plans-one-repo phase 8)
   * ---------------------------------------------------------------- */

  /**
   * The remote halves in flight, by phase. A landing is fire-and-tracked: the
   * loop never waits on one to board the next phase, and `awaitLandings`
   * drains them before the settle and on stop. Free: an empty map costs
   * nothing, and the free tree never fills it.
   */
  protected landings = new Map<number, Promise<void>>();

  /** Wait for every tracked landing; a landing that throws is journalled, never re-thrown. */
  protected async awaitLandings(): Promise<void> {
    while (this.landings.size) {
      const pending = [...this.landings.values()];
      await Promise.allSettled(pending);
      for (const [phase, promise] of [...this.landings]) {
        if (pending.includes(promise)) this.landings.delete(phase);
      }
    }
  }


  private async landWorktree(phase: number, lane: Lane): Promise<void> {
    if (!lane.worktree) return;
    const names = this.laneNamesFor(phase);
    const result = await this.landLaneOnce(phase, names);
    if (result.kind !== 'conflict') return;

    // Which other lanes wrote the same branch — live right now, or landed on it
    // earlier in this drive. Naming them is the point: a conflict is by
    // definition about two pieces of work, and a message that named only the
    // lane that happened to finish second would send whoever reads it to look
    // at half the problem. The live set alone was not enough: the lane whose
    // commits this one collides with has usually SETTLED already (it landed
    // first — that is what makes this the loser), and had left the lane table.
    const others = [...new Set([...this.livePhases(), ...this.landedLanes])]
      .filter((p) => p !== phase).sort((a, b) => a - b);
    this.halt(
      laneConflictHalt({ phase, names, files: result.files, detail: result.detail, structural: result.structural, others }),
      phase,
      'worktree-merge',
    );
  }

  /**
   * One landing of the lane into the run branch, with the Git card refreshed.
   *
   * 🔴 Journalled BEFORE the merge (CRASH-1). A console killed between the
   * merge and the `landed` line left the commits on the run branch and NO
   * record that this lane had landed — so the resume merged the same lane
   * again (duplicate commits, or a conflict against its own work) and the
   * settle history showed a lane that never landed at all. An intent written
   * first is recoverable; an outcome written last is not.
   */
  private async landLaneOnce(phase: number, names: LaneNames): Promise<LandResult> {
    const state = this.state!;
    this.record('phase.worktree-landing', {
      branch: names.laneBranch, into: names.runBranch, at: names.integration,
    }, phase);
    const result = await landLane(state.root, names);
    this.record('phase.worktree-landed', {
      branch: names.laneBranch, into: names.runBranch, ...result,
    }, phase);
    if (result.kind === 'merged') {
      this.landedLanes.add(phase);
      await this.refreshGraphsAt(phase, existsSync(names.integration) ? names.integration : state.root);
    }
    // The one event that moves every number on the Git card at once: the run
    // branch gained commits, a lane branch stopped being ahead, and a pair the
    // radar was watching may have just resolved — or, on a conflict, may have
    // just been proved right. Awaited here, unlike the settle's, because this
    // is already the slow path and the halt reads better beside a card that
    // agrees with it.
    await this.refreshGit();
    return result;
  }


  /**
   * The landing refreshes the knowledge graphs of the repositories it moved
   * (measured-console phase 11, D6): `<tool> update .` in each one under
   * `root` the phase reaches that keeps a `<tool>-out/`, bounded, never red
   * — one `phase.graph-refresh` line per repository that has a graph. Nothing
   * while the console's `graphTool` setting names no tool.
   */
  private async refreshGraphsAt(phase: number, root: string): Promise<void> {
    const tool = this.graphToolNamed();
    if (!tool) return;
    try {
      const repos = await reposUnder(root, await this.scopeFor(phase).catch((): string[] => []));
      const done = await (this.deps.graphRefresh ?? ((dirs: string[], name: string) => refreshGraphs(dirs, { tool: name })))(
        repos.map((repo) => repo.dir), tool,
      );
      for (const one of done) {
        if (one.result === 'no-graph') continue;
        const rel = repos.find((repo) => repo.dir === one.repo)?.rel || '.';
        this.record('phase.graph-refresh', {
          repo: rel, result: one.result, ms: one.ms, ...(one.detail ? { detail: one.detail } : {}),
        }, phase);
      }
    } catch (error) {
      this.record('phase.graph-refresh', { repo: '.', result: 'failed', ms: 0, detail: String((error as Error)?.message ?? error).slice(0, 200) }, phase);
    }
  }

  /**
   * Say, once per phase per run, that this phase's own Repos cell reaches
   * outside the root the run's checkout was taken from (control-tower phase 82,
   * #94). The run keeps its isolation; this phase cannot have it for the part
   * outside — its session edits that repository wherever it stands — so its
   * claim goes unqualified (`qualificationFor`) and collides with every claim it
   * intersects, which is the truth the console can vouch for. Outside every
   * `!pro:` region: every boarding calls it, the free tree's too (#161).
   */
  private async notePhaseOutsideRoot(phase: number, lane: Lane): Promise<void> {
    const state = this.state!;
    if (state.checkout !== 'worktree' && !lane.worktree) return;
    const scope = lane.grant?.scope ?? await this.scopeFor(phase).catch((): string[] => []);
    const { outside } = partitionScope(state.root, scope);
    if (!outside.length) return;
    const mark = `${state.id}:${phase}`;
    if (this.outsideRootNoted.has(mark)) return;
    this.outsideRootNoted.add(mark);
    this.record('phase.isolation-refused', {
      refusal: 'scope-outside-root', tokens: outside,
      reason: `${outside.join(', ')} is not under this run's root, so this phase cannot be isolated there — `
        + "it runs in the run's checkout with an unqualified claim; the rest of the run keeps its isolation",
    }, phase);
  }

  private readonly outsideRootNoted = new Set<string>();


  /**
   * The phase itself, once its scope is held. Split out so the grant, the lane
   * and the mirror are released in exactly one place however this returns.
   */
  /* ---- shared trees and the run that holds them (control-tower phase 40, #41) ---- */

  /** Does this phase's session stand in the SHARED checkout — not a mirror, not an isolated run, not a lane? */
  private sharesTheCheckout(lane?: Lane): boolean {
    return this.state!.checkout !== 'worktree' && !lane?.worktree;
  }

  /** Has the RUN settled in the sense a tree hold ends on: finished, or stopped by an operator? */
  private treesSettle(): boolean {
    const state = this.state!;
    return state.status === 'finished' || (state.status === 'interrupted' && state.stoppedBy === 'operator');
  }

  private standingHolds(): readonly TreeHold[] {
    try { return this.deps.treeHolds?.() ?? readHolds(); } catch { return []; }
  }

  /**
   * Before a phase of a new-branch run boards into the SHARED checkout: the
   * branch each repository of its scope stands on, recorded ONCE per
   * repository per run — what the run's settle returns it to.
   */
  private async noteTreesFound(phase: number, lane: Lane): Promise<void> {
    const state = this.state!;
    if (state.gitMode !== 'new-branch' || !this.sharesTheCheckout(lane)) return;
    try {
      const trees = await readTrees(state.root, await this.scopeFor(phase));
      let changed = false;
      for (const tree of trees) {
        if (state.treesFound?.[tree.dir] !== undefined) continue;
        (state.treesFound ??= {})[tree.dir] = tree.branch ?? (tree.head ? detachedRef(tree.head) : '');
        changed = true;
      }
      if (changed) this.persist();
    } catch { /* a tree that cannot be read has nothing to be returned to */ }
  }

  /**
   * After a phase's session in the SHARED checkout: every repository of its
   * scope the session left on this run's branch is HELD by the RUN until it
   * settles — `run.tree-hold`, once per repository, and a record under
   * `<state>/trees/` that the scheduler and `phase-lock.sh conflicts` both
   * read. The phase's lock goes with the phase; this does not.
   */
  private async noteTreeHolds(phase: number, lane: Lane): Promise<void> {
    const state = this.state!;
    if (state.gitMode !== 'new-branch' || !this.sharesTheCheckout(lane)) return;
    const branch = `pe/${state.slug}`;
    try {
      const trees = await readTrees(state.root, await this.scopeFor(phase));
      let changed = false;
      for (const tree of trees) {
        if (tree.branch !== branch || state.treeHolds?.some((hold) => hold.dir === tree.dir)) continue;
        const foundOn = state.treesFound?.[tree.dir] || undefined;
        const at = this.now().toISOString();
        writeHold({
          run: state.id, slug: state.slug, owner: autopilotOwner(state.id), repo: tree.dir, rel: tree.rel,
          root: state.root, branch, ...(foundOn ? { foundOn } : {}), at, runFile: runFile(state.root, state.slug, state.id),
        });
        (state.treeHolds ??= []).push({ repo: tree.rel || '.', dir: tree.dir, branch, ...(foundOn ? { foundOn } : {}), at });
        this.record('run.tree-hold', {
          repo: tree.rel || '.', branch, ...(tree.head ? { head: tree.head } : {}), ...(foundOn ? { foundOn } : {}), phase,
        });
        changed = true;
      }
      if (changed) this.persist();
    } catch { /* unread is unheld: the lock still covered the phase itself */ }
  }

  /**
   * The run has settled: every tree it held is released (`run.tree-released`),
   * and one it found on another branch goes back there when no other run
   * holds it, it still stands on this run's branch, and it is clean. A tree
   * that cannot be moved is released all the same, with why it stayed.
   */
  private async releaseTrees(): Promise<void> {
    const state = this.state!;
    for (const hold of state.treeHolds ?? []) {
      removeHold(state.id, hold.dir);
      let to: string | undefined;
      let kept: string | undefined;
      if (!hold.foundOn) kept = 'the branch it was found on is not known';
      else if (hold.foundOn.startsWith('detached@')) kept = 'it was found on a detached HEAD';
      else if (hold.foundOn === hold.branch) kept = 'it was found on this run\'s branch';
      else if (this.standingHolds().some((other) => other.run !== state.id && realish(other.repo) === realish(hold.dir))) {
        kept = 'another run holds it';
      } else {
        const moved = await returnTree(hold.dir, hold.branch, hold.foundOn);
        if (moved.kind === 'returned') to = hold.foundOn;
        else kept = moved.reason;
      }
      this.record('run.tree-released', { repo: hold.repo, branch: hold.branch, ...(to ? { to } : { kept }) });
    }
    delete state.treeHolds;
  }

  /**
   * The boot prompt's loud block: a repository of this phase's scope stands on
   * another plan's `pe/` branch — held by a run that has not settled (then this
   * phase was admitted past it only by an operator's word), or left behind by
   * one. Empty in a tree of the run's own.
   */
  /** The skills the console's sessions load, when it owns the set (`console-set`) — what qualifies a run-chosen skill. */
  private loadedSkills(): string[] {
    try {
      const loads = this.deps.sessionLoads?.();
      return loads?.mode === 'console-set' ? loads.skills : [];
    } catch {
      return [];
    }
  }

  /** The operator's knowledge-graph tool (`graphTool`), or '' — off. */
  private graphToolNamed(): string {
    try { return graphToolOf(this.deps.graphTool?.() ?? ''); } catch { return ''; }
  }

  /**
   * The knowledge-graph directive for this phase's repositories whose
   * `<tool>-out/graph.json` is newer than their last landing (measured-console
   * phase 11, D6), named relative to the session's root. Empty when none is,
   * or when no tool is named.
   */
  private async graphBlock(phase: number): Promise<string> {
    const tool = this.graphToolNamed();
    if (!tool) return '';
    try {
      const root = this.laneRoot(phase);
      const repos = await reposUnder(root, await this.scopeFor(phase));
      const fresh = freshGraphs(repos.map((repo) => repo.dir), tool);
      if (!fresh.length) return '';
      const named = fresh.map((dir) => repos.find((repo) => repo.dir === dir)?.rel || '.');
      this.record('phase.graph-fresh', { repos: named }, phase);
      return knowledgeGraphDirective(named);
    } catch {
      return '';
    }
  }

  private async foreignTreeBlock(phase: number, lane: Lane): Promise<string> {
    const state = this.state!;
    if (!this.sharesTheCheckout(lane)) return '';
    try {
      const foreign = foreignTrees(await readTrees(state.root, await this.scopeFor(phase)), this.standingHolds(), state.slug);
      return foreignTreeWarning(foreign, state.gitMode === 'new-branch' ? `pe/${state.slug}` : undefined);
    } catch {
      return '';
    }
  }

  /**
   * Park a phase on a SPENT wait budget (control-tower phase 45, #59).
   *
   * A budget is a budget, not a verdict. The refusal this replaces set the
   * record `failed`, consumed the declaration with its refs, charged the
   * failure streak and halted `waiting-external-timeout` — measured: one phase
   * refused three times with 0.3 h left, its refusals counted as "2 phases
   * failed in a row", and nothing watched the builds it waited on, two of which
   * finished inside the next eighteen minutes. Now the phase WAITS: status
   * `waiting` with no clock of its own, its declaration kept and stamped
   * `budgetSpent` so the watch clock goes on polling every ref (a `cmd:` one
   * too, past the budget's end), and ONE errand under the `budgets` key saying
   * what would give it a clock again. Nothing here is `failed`, nothing charges
   * the streak, and no rung is climbed — the healer never climbs a wait. A
   * landing resumes the phase's own session through the ordinary door;
   * raising the budget and Retry is the person's.
   *
   * `declared` is the declaration being refused when the park is NEW
   * (`parkWaiting`); absent, the one already on the record stands (a park that
   * ended over its budget).
   */
  protected parkOnSpentBudget(phase: number, opts: {
    ledger: 'waits' | 'budget' | 'watchdog';
    refusal: string;
    budget: WaitBudget;
    declared?: NonNullable<PhaseRecord['declared']>;
  }): void {
    const state = this.state!;
    const record = phaseRecord(state, phase);
    this.clearParkPoke(phase);
    const { errand, fact, data } = spentBudgetPark(state, phase, opts);
    this.record('phase.wait-budget-spent', data, phase);
    // A wait whose ref still polls files no errand (control-tower phase 121).
    if (errand) this.record('phase.errand', { ...errand }, phase);
    // No errand on the event: a budget park is not a summons. It announces as
    // what it is instead — a spent budget, under `budget` (control-tower phase
    // 14, #40) — and the run keeps driving its other phases.
    this.emit('phase', { phase, status: 'waiting', note: record.note });
    this.emit('budget', { phase, state: 'spent', fact });
    this.persist();
    this.emit('run', { state });
  }

  /**
   * A recovery's fresh boarding, on the grant it holds (steady-console phase 14,
   * #502). `runRecovery` waited for its scope, then found the session it meant
   * to resume not worth resuming (`{lost, policy}`) or not resumable at all
   * (`{lost}`). It used to park the run and give the grant back — on the hub,
   * under the usage brake, the phase third in line took the account's one lane —
   * and the landing re-delivered later queued behind it. The fresh session with
   * the resume brief boards HERE instead, inside the recovery's own lane, through
   * the loop's own boarding: never released, never re-queued, never `parked`
   * between `phase.admitted` and `phase.start`.
   *
   * The hint is left on the record first, so a boarding abandoned on arrival (a
   * pause, a stop, a lock race) keeps it for the next one — the road the
   * recovery's park used to leave.
   */
  protected async boardFreshOnGrant(phase: number, lane: Lane, hint: BoardingHint, lost: string): Promise<boolean> {
    const record = phaseRecord(this.state!, phase);
    // The recovery chose to drive this phase — a failed, parked or interrupted
    // ending included, which its resume used to flip straight to `running` — so
    // a settled record is re-boarded as the ladder re-boards one; a person's
    // `done` or `skipped` is left for the boarding's own settled check to refuse.
    if (SETTLED.includes(record.status) && record.status !== 'done' && record.status !== 'skipped') prepareReboard(record);
    record.boardingHint = hint;
    // A landing ends its wait whatever window the declaration asked for — the
    // instant `landWatch` writes for the loop's own lanes, so the boarding reads
    // the wait's resume (its words, its `phase.wait-resume`), never a console park.
    if (record.status === 'waiting' && record.declared?.landed && record.parkedUntil
      && Date.parse(record.parkedUntil) > Date.now()) {
      record.parkedUntil = new Date().toISOString();
    }
    // Rule 1: a board the engine could not read is asked once more; still
    // unreadable, the boarding goes on over it — the brief says so — rather
    // than giving the lane away on a read that answered nothing.
    let board = await this.board();
    if (board.error) board = await this.board();
    // The halt standing now is the one this recovery is ABOUT — `armRecovery`
    // keeps it until the recovery succeeds, and a halt written while it queued
    // withdrew its admission — so it does not refuse the boarding it asked for.
    return this.runPhaseAdmitted(phase, board, lane, { hint, lost, halt: this.state!.halt ?? null });
  }

  private async runPhaseAdmitted(
    phase: number, board: Board, lane: Lane,
    /**
     * A boarding a RECOVERY hands in (`boardFreshOnGrant`, #502): its hint is
     * the brief, whatever the record's wait reads, `lost` the session it starts
     * over from, and `halt` the stop the recovery is about, which does not
     * refuse it on arrival.
     */
    given: { hint: BoardingHint; lost: string; halt: RunState['halt'] } | null = null,
  ): Promise<boolean> {
    const state = this.state!;
    const record = phaseRecord(state, phase);
    // A waiting-external phase whose window elapsed boards as a RESUME of its
    // own session, never a fresh boot — its context is the whole point.
    // Decided here, before anything rewrites the status, and from the
    // DECLARATION and the clock rather than the status word alone (SLF-5): a
    // console's retry-storm park is `waiting` with nothing declared and boots
    // with the engine's own text, and a declaration a licence already spent
    // says nothing about a wait any more.
    const wasWaiting = record.status === 'waiting';
    // …a wait on the ENGINE (#504) is none of those: the boarding it interrupted
    // boards as it would have — never a declared wait's resume of a session.
    const engineWaited = wasWaiting && Boolean(record.engineWait);
    // A declaration whose watch LANDED resumes the same way whichever park it
    // was — a `needs-human` wall included, which `landWatch` turned into an
    // elapsed wait (control-tower phase 6, #15).
    const landedResume = Boolean(record.declared?.landed)
      && ['waiting-external', 'needs-human', 'blocked'].includes(record.declared?.status ?? '');
    // …and a block the runner parked on its refs (`poll-park`, control-tower
    // phase 87) is a wait like any other: its elapsed window resumes its own
    // session too, never a fresh boot.
    const resuming = wasWaiting && !engineWaited
      && (record.declared?.status === 'waiting-external' || record.declared?.parked === 'poll-park' || landedResume)
      && (!record.parkedUntil || Date.parse(record.parkedUntil) <= Date.now());
    // The ladder's instruction for this boarding, if it left one. Read here for
    // the same reason, and consumed (deleted) only when the session actually
    // spawns, so a boarding abandoned at the gate, the queue or a preflight
    // park keeps its hint for the next tick. A recovery's own hint (#502) is
    // the brief even over a wait's resume: its gate already refused the session.
    const hint = given?.hint ?? (resuming ? undefined : record.boardingHint);

    /* ---- arrived from the queue into a run that stopped wanting it ----
     * The wait inside `admit()` can be minutes. A halt from another lane, an
     * armed pause or a stop during it must abandon this phase on arrival —
     * before the lock read, the boot prompt and the spawn — with the record
     * restored so the phase stays startable. */
    // A recovery's own boarding (#502) is ABOUT the halt that stood when it
    // armed, so that halt alone never refuses it; a stop, a pause, a freeze or
    // a halt written since still do — here and at each later check.
    const blockedNow = (): 'stopped' | 'halted' | 'pause' | 'frozen' | null => {
      const blocked = this.boardingBlocked();
      return blocked === 'halted' && given && state.halt === given.halt ? null : blocked;
    };
    const blockedOnArrival = blockedNow();
    if (blockedOnArrival) {
      if (record.status === 'queued') record.status = 'pending';
      this.record('phase.not-started', {
        reason: notStartedReason(blockedOnArrival, 'while this phase waited for its scope'),
      }, phase);
      return true;
    }

    // Owed the verification a restart cut (control-tower phase 48, #69): no
    // session — the work was handed off before the console went — just the
    // §Verification again, settled by its verdict exactly as the attempt's end
    // would have been. Before the settled check below, because the teardown
    // that cut it wrote `interrupted`, which is settled.
    if (owesVerification(record)) return this.reverifyAfterRestart(phase);

    // Settled while it waited — a per-phase stop or a skip landed during the
    // queue. The guard above only asks about run-level blocks, so a phase
    // skipped or stopped in the queue still spawned a session for work nobody
    // wanted. The record keeps the status the settling verb gave it.
    if (SETTLED.includes(record.status)) {
      this.record('phase.not-started', {
        reason: `this phase was settled (${record.status}) while it waited for its scope`,
      }, phase);
      return true;
    }

    /* ---- a park that is ending: is it still inside its allowance? ----
     * The budget is evaluated at RESUME too, through the same `evaluateWait`
     * the park used (WAI-4). A declared park whose parked time ran past the
     * budget — a console outage counts, it is time the phase spent parked —
     * does not board a session onto a clock hours stale (the measured case
     * resumed 9.7 h late with 11.76 h of an 8 h budget spent, and produced
     * nothing). It is a BUDGET event since control-tower phase 45 (#59): the
     * phase parks on its refs with a `budgets` errand — never `failed`, never a
     * streak charge — and a landing still resumes it.
     *
     * A LANDING is not asked at all: the thing the session waited for is done,
     * and the ref's landing — not the window, not the budget — is what ends a
     * wait on a ref. And a window rule 7 SHORTENED (it asked past the budget,
     * named a pollable ref, and was granted what was left) that elapses with
     * nothing landed has spent the budget exactly: that too is the budget park,
     * not a session resumed to find the same build still running. */
    const budget = await this.waitBudgetOf(phase);
    const resumeAt = Date.now();
    // Evaluated for EVERY resume, because the resume prompt states the budget
    // either way — and ACTED on only when nothing landed. Phase 45 skipped the
    // evaluation for a landing, and the prompt, which read the same verdict,
    // then fell through to the engine's fresh boot text: a landed wait boarded
    // as a new attempt instead of its own session told what landed (the three
    // landing cases in `runner-parallel.test.ts`, red since `3cec598a`).
    const standing = resuming
      ? evaluateWait({
        purpose: 'resume', now: resumeAt, parkedMs: parkedMsOf(record, resumeAt), waits: record.waits ?? 0, budget,
        ledger: record.declared?.by === 'watchdog' ? 'watchdog' : 'session',
      })
      : null;
    const parked = landedResume ? null : standing;
    const askedPast = record.declared?.requested ? Date.parse(record.declared.requested) : NaN;
    const cutShort = Boolean(parked) && parked?.verdict !== 'timeout' && record.declared?.by !== 'watchdog'
      && Number.isFinite(askedPast) && askedPast > resumeAt
      && pollableRefs(record.declared?.watch ?? []).length > 0
      && parkedMsOf(record, resumeAt) >= budget.budgetMs;
    if (parked?.verdict === 'timeout' || cutShort) {
      this.parkOnSpentBudget(phase, {
        ledger: parked?.verdict === 'timeout' ? parked.ledger : 'budget',
        refusal: parked?.verdict === 'timeout'
          ? parked.reason
          : `the phase asked to wait until ${record.declared!.requested} and was granted what was left of its `
            + `${hoursText(budget.budgetMs)} wait budget, which ran out before anything it watches landed`,
        budget,
      });
      return true;
    }

    /* ---- lock ----
     * Checked, not claimed. The boot prompt already tells the session to claim
     * its own phase, and a lock the runner took first is a lock the session
     * reads as a stranger's — it then refuses to touch the phase, exactly as
     * the skill's concurrency guardrail says it should, and the supervisor
     * deadlocks against its own worker. Seen in a real run twice.
     *
     * So the entity doing the work holds the lock. The runner only looks, so it
     * can park rather than start a session that would immediately stop.
     *
     * A LAPSED lease is not a holder. `phase-lock.sh status` prints `held by X`
     * for an expired claim too and appends `(EXPIRED — free to take over)`;
     * this used to read only the first half, so a session that died without
     * releasing parked every attempt at its phase — for the thirty minutes of
     * the lease, and then forever after, since nothing renews a dead claim. The
     * script is still the one deciding what a claim means; we just read the
     * whole sentence it wrote.
     *
     * **KNOWN TOCTOU, deliberately open.** This read and the spawn below are
     * not atomic, and they cannot be made so here: the CHILD claims the lock,
     * by design (see the paragraph above — a lock the runner took first is one
     * its own session refuses to touch). So between `status` answering "free"
     * and the child running `claim`, a foreign session can claim the phase, and
     * both proceed believing they hold it.
     *
     * Not closed in this phase, and the reasons are worth writing down rather
     * than rediscovering:
     *   - Closing it means the runner claiming and HANDING the claim to the
     *     child — a different ownership model for the lock, touching
     *     `phase-lock.sh`, the boot prompt and the skill's concurrency
     *     guardrail together. That is a design change, not a defect fix.
     *   - The window is small (one process spawn) and the consequence is
     *     bounded: two sessions on one phase, which the LOSER detects on its own
     *     `claim` — `phase-lock.sh claim` refuses a phase already held, and the
     *     boot prompt orders the session to stop and declare `blocked`.
     *   - Three independent narrowings already sit in front of it: the
     *     scheduler's admission (one lane per scope), the presence check above,
     *     and this belt-check itself. It is the residue after all three, not a
     *     bare race.
     * Anything that changes lock ownership should close it; until then it is a
     * known, named gap rather than an unexamined one. */
    const owner = autopilotOwner(state.id);
    const status = await this.script('phase-lock.sh', [state.slug, 'status', String(phase)]);
    const expired = status.stdout.includes('EXPIRED');
    let holder = expired ? undefined : lockStatusHolder(status.stdout);
    const heldSession = /\[session: ([A-Za-z0-9._-]+)\]/.exec(status.stdout)?.[1];
    if (holder && holder !== owner && heldSession
      && this.deps.lockPresence?.({ slug: state.slug, phase, owner: holder, session: heldSession }) === 'ended') {
      // Presence beats the lease (Phase 5): the holder's session has ended —
      // the registry saw its SessionEnd, or its process is gone — so the claim
      // is debris, released AS the holder (the runner's own release, `--git`
      // never passed), journalled, and boarding goes on. The scheduler reached
      // the same verdict one layer up (`SchedulerDeps.presence`); this is the
      // belt-check's half of it, for the lock file the session itself reads.
      const released = await this.script('phase-lock.sh', [state.slug, 'release', String(phase), '--owner', holder]);
      this.record('phase.lock-debris-released', {
        holder, session: heldSession, ok: released.code === 0, by: 'boarding',
        detail: (released.stdout + released.stderr).trim().slice(0, 160),
      }, phase);
      if (released.code === 0) holder = undefined;
    }
    if (holder && holder !== owner) {
      /* This used to park — TERMINALLY, since `parked` is settled — so a phase
       * a person was working by hand never boarded again for the life of the
       * run (observed live). The scheduler now treats a foreign same-phase
       * lock as an ordinary holder, so the right disposition is back to the
       * queue: admission waits on the lock with the holder named, wakes on
       * the docs watcher, the lease timer, and the idle poll — and this check
       * shrinks to what it always really was, the race window between grant
       * and spawn. Bounded: past the cap, the park returns, honestly worded. */
      // Without a scheduler there is no queue to wait in, so the historical
      // terminal park is the only honest disposition (harness configurations
      // only — the console always wires one).
      if (!this.deps.scheduler) {
        setPhaseState(record, 'parked', { kind: 'scope-cap' });
        record.note = `phase ${phase} is locked by ${holder} — ${status.stdout.trim().slice(0, 160)}`;
        this.record('phase.lock-refused', { holder, detail: record.note }, phase);
        return true;
      }
      /* Guard-independent since D1, and this is the belt-check's half of the
       * rule `Scheduler.blocking` now applies one layer up. Every lock this
       * check can possibly see is a lock on THIS phase — the script was asked
       * about this slug and this phase — so a foreign holder here is always
       * two actors on one unit of work, which is not something a scope policy
       * gets to license. It used to journal `phase.lock-ignored` and walk
       * straight past: a phase somebody was working by hand got a second
       * session spawned into the same checkout, on the same phase, writing the
       * same handoff. The guard's real purpose (disjoint-scope contention
       * between DIFFERENT work) is untouched — that decision is made in the
       * scheduler, over holders this check never reads. */
      {
        // The belt-check's half of `isCappableBlocker`: a lock whose session the
        // registry reports LIVE is a person (or another console) working right
        // now, and their lease is not a deadline for them. Only a claim nobody
        // is behind may be capped into a park. (The `ended` case never gets
        // here — it is released as debris above.)
        const holderIsLive = !!heldSession
          && this.deps.lockPresence?.({ slug: state.slug, phase, owner: holder, session: heldSession }) === 'live';
        record.lockWaitSince ??= new Date().toISOString();
        const waitedMs = Date.now() - Date.parse(record.lockWaitSince);
        if (waitedMs > LOCK_WAIT_CAP_MS && !holderIsLive) {
          // The reason is STATED, not left to be re-derived. `lockWaitSince` is
          // cleared a few lines below — the clock stops with the wait — so by
          // the time anything reads this record the only evidence that it is a
          // scope park has been erased, and the fold answers "parked, reason
          // unknown", which paints `needs-you`. That is the wrong half of the
          // one paint change 3.5.0 makes: nobody is being asked for anything
          // here, the lock is somebody else's and it will free on its own.
          setPhaseState(record, 'parked', { kind: 'scope-cap' });
          record.note = `phase ${phase} is locked by ${holder} and has waited `
            + `${Math.round(waitedMs / 60_000)} minutes for it — ${status.stdout.trim().slice(0, 160)}`;
          // `kind: 'lock'` explicitly — admission's twin says which sort of
          // holder capped it (D2 made that ambiguous), and a reader that has to
          // infer the field's absence as 'lock' is a reader that will get it
          // wrong the first time a third path writes this event.
          this.record('phase.lock-wait-capped', { holder, waitedMs, kind: 'lock' }, phase);
          this.emit('phase', { phase, status: 'parked', note: record.note });
          // The clock stops with the wait. It used to survive the park — it is
          // only cleared after a SUCCESSFUL claim, below — so the next Retry
          // measured from the original timestamp, found itself still over the
          // cap, and parked again without waiting a second. Retry now means the
          // two hours start over, which is the only thing it could sensibly mean.
          record.lockWaitSince = undefined;
          return true;
        }
        record.status = 'queued';
        record.note = `queued behind ${holder} — ${status.stdout.trim().slice(0, 160)}`;
        // Back off, doubling to a half-minute cap: the store's watcher-debounced
        // lock view can lag what the script just read off disk, and at a flat
        // one-second floor this re-boarded at ~1 Hz (three bash subprocesses a
        // second, measured) until the store caught up. The scheduler owns the
        // real wait — and reads this very phase's lock file live on every scan
        // (`SchedulerDeps.liveLock`), so in the console this window is one
        // refusal wide; the backoff bounds a harness or a console without it.
        const backoffMs = Math.min(LOCK_BACKOFF_MAX_MS, (record.lockBackoffMs ?? 0) * 2 || 1_000);
        record.lockBackoffMs = backoffMs;
        this.record('phase.lock-race', { holder, detail: record.note, backoffMs }, phase);
        this.emit('phase', { phase, status: 'queued', note: record.note });
        await this.sleep(backoffMs);
        return true;
      }
    }
    /* ---- the peer belt-check (REG-3) ----
     * The lock answers "has somebody claimed this phase". A session that has
     * started and not claimed yet — the first minutes of every hand session,
     * exactly when two sessions collide, bounded by its claim window
     * (`PEER_CLAIM_WINDOW_MS`) — holds no lock, and admission read the
     * registry for it a moment ago; this asks again for the grant→spawn window.
     * A peer queues the phase, NAMED (session, pid, cwd), with the lock race's
     * backoff: it never parks it, never force-releases anything, and the
     * scheduler owns the wait. */
    if (this.deps.scheduler && this.deps.peers) {
      let peers: readonly SessionPeerView[] = [];
      // This run's own sessions are already left out by their `autopilot/<runId>`
      // owner; a session of this phase started by anyone else — a hand
      // `claude --resume` of the same id included — is exactly a peer.
      // The tree this lane works in rides along (#459): an isolated run's own
      // checkout is held only by a session standing in it.
      try { peers = this.deps.peers(state.slug, phase, [record.sessionId], lane.grant?.tree ?? this.treeFor(phase)); } catch { peers = []; }
      const peer = peers.find((p) => p.presence === 'live') ?? peers[0];
      if (peer) {
        record.status = 'queued';
        record.note = `queued behind a Claude session in this repository that holds no lock — `
          + `${peer.sessionId.slice(0, 8)}${peer.pid ? ` (pid ${peer.pid})` : ''} in ${peer.cwd}`;
        const backoffMs = Math.min(LOCK_BACKOFF_MAX_MS, (record.lockBackoffMs ?? 0) * 2 || 1_000);
        record.lockBackoffMs = backoffMs;
        this.record('phase.peer-race', {
          session: peer.sessionId, pid: peer.pid, cwd: peer.cwd, owner: peer.owner, presence: peer.presence,
          scope: formatScope([...peer.scope]), backoffMs,
        }, phase);
        this.emit('phase', { phase, status: 'queued', note: record.note });
        await this.sleep(backoffMs);
        return true;
      }
    }
    record.lockWaitSince = undefined;
    delete record.lockBackoffMs;

    /* ---- the provisional claim (S1-a) ----
     * Both belt-checks have passed, so this phase is ours — and until now
     * nothing said so ON DISK until the child got around to claiming. Between
     * the grant and that first `claim` there is a process spawn, a prompt
     * build, an MCP preflight and a verification preflight, and the keepalive
     * does not fire for ten minutes. `phase-lock.sh conflicts` scans FILES: a
     * hand session asking in that window found nothing and was told "safe to
     * start" against a console lane that was booting.
     *
     * The old reason not to claim here has stopped applying. It was that a lock
     * the runner took first is one its own session reads as a stranger's, so
     * the session refuses the phase and the supervisor deadlocks against its
     * own worker (seen twice). But the session runs as `autopilot/<runId>` —
     * the same owner this claim uses — so its own `claim` is a SAME-OWNER
     * claim, which `phase-lock.sh` treats as a refresh and which preserves
     * every field the session did not restate.
     *
     * SHORT lease, deliberately. The child refreshes it to the full
     * `RUNNER_LEASE_S` within a minute of starting, so this number is not how
     * long the phase may run — it is how long the world is wrong for if the
     * child never starts at all (a spawn that throws, a console killed between
     * the two). Fifteen minutes is longer than any boarding and far shorter
     * than a phase.
     *
     * Never fatal: a claim that could not be written leaves exactly the window
     * that was there before, and the child's own claim is still the one that
     * matters. It is journalled either way, because a provisional lock that
     * silently is not there is the gap it was added to close. */
    {
      // What the lane HOLDS (#489): a same-owner claim rewrites the `scope=`
      // line, so a re-boarding whose earlier session widened its own lock must
      // claim the union, never the bare grant.
      const held = this.heldScopeOf(phase, lane.grant?.scope ?? await this.scopeFor(phase)) ?? [];
      const claim = await this.script('phase-lock.sh', [
        state.slug, 'claim', String(phase), '--owner', owner,
        '--scope', formatScope(held),
        '--lease', String(PROVISIONAL_LEASE_S),
        // The PAIR only. `qualificationFor` also answers `repo` — the
        // per-repository cap's key, a path — and mapping every key that was not
        // `tree` to `--branch` passed that path LAST, so it overwrote the real
        // branch: the lock read `branch=<the run root>` (control-tower phase 63).
        ...(({ tree, branch }) => [
          ...(tree ? ['--worktree', tree] : []),
          ...(branch ? ['--branch', branch] : []),
        ])(this.qualificationFor(phase, held)),
      ]);
      const detail = (claim.stdout + claim.stderr).trim().slice(0, 160);
      this.record('phase.lock-provisional', { ok: claim.code === 0, leaseS: PROVISIONAL_LEASE_S, detail }, phase);
      // The claim reaches git from here, off the session's turn (#85) — the
      // session's own claim is file-only under `LOCK_MIRROR_ENV`.
      if (claim.code === 0) void this.mirrorLock(phase, 'claim');
      if (claim.code !== 0) {
        // REFUSED — and this is the TOCTOU itself, caught for the first time.
        // The `status` read a moment ago said free; between that read and this
        // claim somebody else took the phase. Before, the runner had no way to
        // learn that: it spawned, and the child's own claim discovered it a
        // process later, by which time two sessions believed they held one unit
        // of work. An atomic claim is what turns the known, named gap into an
        // observable event.
        //
        // PARKED, not requeued. A requeue here loops: the loop re-boards the
        // phase, `status` is read again, the claim is refused again, and nothing
        // in that circuit is bounded — the lock-race arm above is bounded by a
        // holder that eventually releases and by the scheduler's wait cap, and
        // this arm has neither. The note is worded to match
        // `LOCK_CAP_PARK_BY_LOCK`, so `rearmLockCapParks` asks
        // `phase-lock.sh status` on the next drive and un-parks the phase the
        // moment the holder is gone — which is the same recovery the cap park
        // gets, and the reason a park here is not the dead end it used to be.
        const holder = lockStatusHolder(claim.stdout + claim.stderr) ?? 'another session';
        const refusals = (this.provisionalRefusals.get(phase) ?? 0) + 1;
        this.provisionalRefusals.set(phase, refusals);
        setPhaseState(record, 'parked', { kind: 'scope-cap' });
        // BOUNDED, because the re-arm is a cycle by construction: a re-armable
        // park is re-boarded the moment `phase-lock.sh status` reads free, and a
        // state where `status` says free while `claim` is refused re-boards for
        // ever. Past the bound the park stays put, worded so no re-arm pattern
        // matches it, and a person is told the two answers disagree — which is
        // a broken lock script or a filesystem that cannot create the file, and
        // neither gets better by trying again.
        record.note = refusals >= PROVISIONAL_REFUSAL_LIMIT
          ? `phase ${phase} could not be claimed ${refusals} times running while phase-lock.sh status read free `
            + `— the claim and the status disagree, so this needs a person (${detail})`
          : `phase ${phase} is locked by ${holder} and has waited since the grant — `
            + `it claimed first, between this run's check and its own claim (${detail})`;
        this.record('phase.lock-refused', { holder, refusals, detail: record.note, at: 'provisional-claim' }, phase);
        this.emit('phase', { phase, status: 'parked', note: record.note });
        return true;
      }
    }

    // The child holds the lock; the supervisor keeps its lease alive. A live
    // 47-minute session must never silently lose its 30-minute claim mid-work.
    this.armLeaseTimer(lane, owner);

    /* ---- verification preflight ----
     * Before the prompt and the spawn: only "nothing would run at all" parks;
     * everything else is a journal warning. See `preflightVerification`. */
    const unrunnable = await this.preflightVerification(phase);
    if (unrunnable) {
      record.status = 'parked';
      record.note = unrunnable;
      // The claim taken to board goes back: nothing boards this phase until a
      // person repairs the plan, and the park's own advice — "then Retry" — is
      // refused while the phase is claimed (control-tower phase 33, the tower
      // rehearsal: the Retry was told to wait out the provisional lease).
      this.clearLeaseTimer(lane);
      await this.release(phase, owner);
      this.record('phase.verify-preflight-parked', { reason: unrunnable }, phase);
      this.emit('phase', { phase, status: 'parked', note: unrunnable });
      return true;
    }

    /* ---- MCP preflight ----
     * Same place and same reasoning as the verification preflight: before the
     * prompt and before the spawn, because a phase whose GitHub server was
     * never signed in will otherwise spend an hour discovering that, and the
     * session cannot fix it — there is no `/mcp` panel in `-p`, and the CLI
     * says so to the model rather than to anyone who could act.
     *
     * What CHANGED is the verdict, not the timing. `require` still parks here.
     * `continue` — the default — boards without the servers it could not reach
     * and tells the session exactly which, because the alternative turned out
     * to be worse than the problem: a run whose ready phases all park has
     * nothing left to do, so one signed-out server halted an eleven-phase plan
     * that named no MCP servers at all.
     *
     * Resolved ONCE and carried to the spawn: the set that was probed has to be
     * the set that is passed, or the preflight answered about something else. */
    const chosenOptions = this.optionsFor(phase);
    const mcp = await this.resolveMcp(phase, chosenOptions);
    if (mcp.park) {
      // The one park every spawn that does the phase's work takes (#575).
      this.parkOnMcp(phase, mcp);
      return true;
    }
    if (mcp.degraded.length) {
      record.mcpDegraded = mcp.degraded;
      const summary = mcp.degraded
        .map((row) => `${row.id} (${row.detail ?? mcpReasonText(row.reason)})`)
        .join(', ');
      this.record('phase.mcp-degraded', { degraded: mcp.degraded, attached: mcp.usable }, phase);
      this.emit('phase', { phase, mcpDegraded: mcp.degraded });
      this.deps.onMcpDegraded?.(state, phase, mcp.degraded);
      log.warn('runner.mcp-degraded', { slug: state.slug, phase, summary });
    } else {
      delete record.mcpDegraded;
    }

    /* ---- credential preflight ----
     * Same place, same reasoning (phase 11, ZTD-4): the credentials the plan
     * names for this phase are asked about by id before the spawn — the
     * operator's own plan spent three phases discovering, one at a time, that
     * three service accounts did not exist. `require` parks here with the
     * class's errand and spends nothing; `continue` boards and tells the
     * session which are missing, and the run's manifest row reads
     * `outstanding` so the run page says so too. Never a value, only a name. */
    const missingCredentials = await this.preflightCredentials(phase);
    if (missingCredentials?.park) {
      record.status = 'parked';
      record.note = missingCredentials.park;
      this.emit('phase', { phase, status: 'parked', note: missingCredentials.park });
      return true;
    }

    /* ---- prompt ---- */
    /* The phase's MAIL is claimed BEFORE the engine reads its boot prompt —
     * 5.1.0, and the order is the whole point.
     *
     * `deliverBoot` marks each message delivered as it hands it over (the
     * prompt is the transport and there is no second signal), and the engine's
     * `--notes` reports only mail still queued or held. Read the prompt first
     * and the same message rides in it twice: once as a plain note inside the
     * engine's own "Notes from earlier phases" block, once framed at the very
     * end. Claiming first leaves exactly one copy — the framed one, which is
     * the copy that carries the mark, the reply command and the sentence that
     * tells the recipient to ignore a duplicate.
     *
     * A hand-driven session pasting `--boot-prompt` has no console to claim
     * anything, so the engine's block carries its mail instead. Both paths
     * deliver each message once; only the frame differs, and only where a
     * frame can be honoured.
     *
     * `sessionId` decorates the mailbox's journal line. It is the session the
     * mail is actually going to — the one being resumed, if any — which is
     * known here; `composeBrief`'s `resumeId` is the same value, decided later
     * only because the brief needs it later. */
    const boundSession = record.resumeSessionId ?? (resuming ? record.sessionId : undefined);
    // Mail an earlier boarding claimed and never delivered rides first (#504):
    // it was marked delivered when that boarding claimed it — and the claim is
    // told what that held text carries, so a next-attempt note in it (still
    // held until a session starts) is not framed a second time (#525).
    const claimedMail = [record.heldBootMail, this.deps.messaging?.deliverBoot?.(state.slug, phase, {
      ...(boundSession ? { sessionId: boundSession } : {}),
      ...(record.heldBootMail ? { carried: record.heldBootMail } : {}),
    })].filter((block): block is string => Boolean(block?.trim())).join('\n\n');
    const mail = messagesBlock(claimedMail);
    // No `PE_GATE_DELEGATE` any more (control-tower phase 107, #174): it swapped
    // the human-gate block for a brief telling the session to clear a MANUAL
    // gate itself, which is the act #174 forbids — a manual gate is a person's,
    // and the engine's block says so whatever this run's `gates` row answers.
    // `LOCK_MIRROR_ENV` makes the prompt's claim and conflicts lines FILE-ONLY
    // (control-tower phase 63, #85): this console mirrors the lock to git
    // itself, outside the session's turn. The copyable prompt a person reads
    // (`Service.bootPrompt`) never carries it, and keeps `--git`.
    const readBoot = async () => readBootPrompt(
      await this.engine(['--boot-prompt', String(phase)], { ...LOCK_MIRROR_ENV, ...this.issuePolicyEnv(), ...this.briefEnv() }));
    let boot = await readBoot();
    // A prompt the engine could not compose is the MACHINE, not the plan (#504,
    // steady-console phase 3): read twice more in place, on the engine-busy
    // series' first two steps, holding the admission and the provisional lock —
    // the measured halts came 150 ms after the claim, over a plan that read in
    // full a minute later, and handed the lane an hour's wait had bought to the
    // next plan in the queue.
    const series = this.deps.engineBusyBackoffMs ?? ENGINE_BUSY_BACKOFF_MS;
    for (let read = 1; boot.kind === 'unreadable' && read <= 2; read += 1) {
      const delayMs = series[read - 1] ?? 0;
      this.record('phase.boot-prompt-retry', {
        read, delayMs, why: boot.unreadable.why, code: boot.unreadable.code, signal: boot.unreadable.signal,
        ms: boot.unreadable.ms, error: describeUnreadable(boot.unreadable),
      }, phase);
      await this.sleep(delayMs);
      const blocked = blockedNow();
      if (blocked) {
        this.clearLeaseTimer(lane);
        await this.release(phase, owner);
        if (claimedMail) record.heldBootMail = claimedMail;
        if (record.status === 'queued') record.status = 'pending';
        this.record('phase.not-started', { reason: notStartedReason(blocked, 'while its boot prompt was read again') }, phase);
        return true;
      }
      boot = await readBoot();
    }
    if (boot.kind !== 'ok') {
      this.clearLeaseTimer(lane);
      await this.release(phase, owner);
      // The mail this boarding claimed is the phase's still: its next prompt carries it.
      if (claimedMail) record.heldBootMail = claimedMail;
      if (boot.kind === 'error') {
        // The engine ANSWERED, with its own words: the plan's, and a halt at once.
        delete record.engineWait;
        this.halt(`the engine could not compose the boot prompt for phase ${phase}: ${boot.error}`, phase, 'plan-unreadable');
        return false;
      }
      return this.waitOnEngine(phase, boot.unreadable);
    }
    delete record.engineWait;
    delete record.heldBootMail;
    const engineText = boot.prompt;
    // Appended, never woven in: `phase-graph.sh` stays the only thing that
    // decides what a boot prompt says about the plan — including the plan's own
    // skills line. This is the operator adding to it for one run.
    // `skillsOff` drops the RUN's list for this phase and keeps the phase's own:
    // "not the default here" and "nothing at all here" are different asks, and a
    // phase that names a skill has clearly asked for that one.
    // The RESOLVED options, not the raw `state.phaseOptions` row this used to
    // read: since Retry-with-edits there are two per-phase levels, and reading
    // the stored one directly meant an attempt override could change the model
    // (which goes through `optionsFor`) but not the skills or the MCP servers
    // (which did not) — a settings dialog that honoured half of itself.
    const own = chosenOptions;
    const extraSkills = own.skillsOff
      ? [...(own.skills ?? [])]
      : [...(state.skills ?? []), ...(own.skills ?? [])];
    // A retry used to get the SAME prompt as the first attempt, because the
    // engine's boot prompt describes the job and the job did not change. So a
    // second session opened knowing everything about what to do and nothing
    // about the eleven failures the first one left behind — and re-derived them
    // by running the suite again, or did not, and wrote the same code twice.
    //
    // Between the engine's text and the skill directive, so the plan still
    // speaks first and the directive still has the last word.
    const context = this.retryContext(record);
    // The git strategy sits between the failure context and the directive: the
    // plan still speaks first, the operator's branch rule is stated before the
    // work begins, and the skill directive keeps the last word.
    const git = await this.gitStrategy(phase, board);
    // The MCP directive names only what the CONSOLE added: the engine's own text
    // already names what the plan asked for, and repeating it would read as two
    // authorities saying the same thing slightly differently.
    //
    // The degraded ids are subtracted, because the directive's first sentence
    // says the servers were "verified connected before it started" and that has
    // to keep being true. They come back in the directive's second half, named
    // as unavailable — which the plan's own servers need too, so `degraded` is
    // passed whole rather than filtered to the console's additions.
    const dropped = new Set(mcp.degraded.map((row) => row.id));
    const ownMcp = (own.mcpOff
      ? [...(own.mcpServers ?? [])]
      : [...(state.mcpServers ?? []), ...(own.mcpServers ?? [])]).filter((id) => !dropped.has(id));
    // A wait-resume replaces the engine's boot text — the session already has
    // the whole boot context; what it needs is the elapsed-window instruction.
    // Everything appended after (git strategy, directives) applies to both.
    // A ladder hint picks one of the five briefs instead (`composeBrief`):
    // `fresh` is the engine text alone, `resume`/`unblock` append a brief to
    // it, `continue`/`closeout` resume the phase's own session and carry no
    // engine text — the session has it — unless that session cannot be
    // resumed, in which case they degrade to the self-contained `resume`.
    const requestedAt = record.declared?.requested ? Date.parse(record.declared.requested) : NaN;
    const clockAt = record.parkedUntil ? Date.parse(record.parkedUntil) : NaN;
    const landing = resuming ? record.declared?.landed : undefined;
    const waitCause = landing
      ? 'landed' as const
      : record.declared?.by === 'watchdog'
        ? 'watchdog' as const
        : Number.isFinite(requestedAt) && Number.isFinite(clockAt) && requestedAt > clockAt
          ? 'budget-elapsed' as const
          : 'declared-window' as const;
    const lateMs = Number.isFinite(clockAt) ? Math.max(0, resumeAt - clockAt) : 0;
    let base = resuming && standing
      ? waitResumePrompt({
        // `$PE_SCRIPTS`, which every spawn states: the scripts of the console
        // resuming it, never a clone's path (#151).
        scriptsDir: SCRIPTS_REF, slug: state.slug, phase,
        reason: record.parkReason ?? record.declared?.reason, watch: record.watch,
        cause: waitCause, lateMs,
        ...(landing ? { landed: { ref: landing.ref, ...(landing.detail ? { detail: landing.detail } : {}), ...(landing.step ? { step: landing.step } : {}) } } : {}),
        externalLeftMs: Number.isFinite(requestedAt) && requestedAt > resumeAt ? requestedAt - resumeAt : null,
        budgetMs: standing.budgetMs, budgetRemainingMs: standing.budgetRemainingMs, budgetSource: standing.budgetSource,
      })
      : engineText;
    let failureInsert = context;
    let resumeId: string | undefined;
    // The gate's own verdict when the brief asked it (control-tower phase 86,
    // #134) — handed to the attempt so the spawn door does not ask again.
    let resumeVetted: VettedResume | undefined;
    let cappedTurns: number | undefined;
    // A resume this boarding makes WITHOUT a ladder hint — the wait's own session,
    // or one a freeze, a shutdown or a live-session hold left named — is put to
    // the gate here, before the prompt is final (autopilot-token-drain phase 4).
    // A session not worth resuming (`resumePolicy`) boards fresh, and a fresh
    // session needs the boot prompt and the resume brief — never a continuation
    // it has no context for. The spawn door's own gate stays the backstop, and a
    // resume the policy allows is left to it alone: asking the whole gate twice
    // would carry a transcript to another account twice.
    // A recovery's fresh boarding over a wait's resume (#502) carries the wait's
    // own words — what was waited on, what landed — under its hint, exactly as
    // the boarding's own refusal below does (`reboardResumeBrief`'s `under`).
    let boarding = given && resuming && hint
      ? { ...hint, instruction: [hint.instruction, base].filter(Boolean).join('\n\n') }
      : hint;
    // The session a fresh brief starts over from, named on `phase.brief`.
    let over: string | undefined = given?.lost;
    let notWorth = Boolean(given);
    if (!hint) {
      const named = record.resumeSessionId ?? (resuming ? record.sessionId : undefined);
      const situation = resuming ? 'waiting-external' : 'work-in-progress';
      // The wait-resume's own words ride UNDER whichever brief we build: what
      // was waited on, the refs, and how to pick up the closeout.
      const under = resuming ? base : null;
      const lost = Boolean(named) && isSessionGone(record, named);
      const refusable = Boolean(named) && !lost
        && this.resumePolicyFor(record, named!, { quiet: true }).choice === 'fresh';
      const gate = named && refusable ? this.resumableSession(record, named) : null;
      if (named && gate && !gate.ok && gate.why === 'fresh' && gate.policy) {
        notWorth = true;
        over = named;
        record.resumeSessionId = undefined;
        boarding = reboardResumeBrief(resumePolicyInstruction(gate.policy, named), { situation, under });
      } else if (named && lost) {
        // The session is gone: the boarding is FRESH either way (SLF-10 already
        // refuses the --resume), but it used to be fresh with the bare wait
        // prompt — no engine boot text and no account of what it inherited. A
        // lost session needs the resume brief MORE than a refused one, not less:
        // nothing else will tell it there is uncommitted work in the tree.
        // (console-open-findings O3.)
        //
        // `noteGoneResume` is called HERE rather than left to the re-arm guard
        // below: that guard is skipped once `notWorth` is set, and the lost
        // resume must still be journalled exactly once (SLF-10).
        notWorth = true;
        over = named;
        this.noteGoneResume(record, named);
        record.resumeSessionId = undefined;
        boarding = reboardResumeBrief(sessionLostInstruction(named, 'gone'), { situation, under });
      }
    }
    if (boarding) {
      const composed = await this.composeBrief(phase, board, boarding, engineText);
      base = composed.prompt;
      resumeId = composed.resume;
      resumeVetted = composed.vetted;
      cappedTurns = composed.maxTurns;
      // The briefs carry the failure evidence themselves; a second copy of it
      // after them would be the same log quoted twice.
      failureInsert = '';
      this.record('phase.brief', {
        brief: composed.brief, asked: boarding.brief, situation: boarding.situation, rung: boarding.rung,
        resume: resumeId ?? null, bytes: Buffer.byteLength(composed.prompt),
        ...(composed.degraded ? { degraded: composed.degraded } : {}),
        // The session a fresh brief starts over from, and — for a recovery's
        // boarding (#502) — that it boards on the grant the recovery holds.
        ...(over && !resumeId ? { sessionId: over } : {}),
        ...(given ? { grant: 'held' } : {}),
      }, phase);
    }
    // The operator's words for THIS attempt, after the failure evidence and
    // before the git strategy: they are almost always a reaction to that
    // evidence ("the suite is fine, the fixture is stale — fix the fixture"),
    // so they read as a reply to it, and the directives still have the last
    // word. Carried on a `resume`/`continue` brief too, which is the case that
    // matters most: a session being resumed is the one already going wrong.
    const addendum = record.retryOverride?.addendum?.trim();
    // The ultracode licence rides with the other directives, and it rides HERE
    // and nowhere else in this runner. Every prompt this line reaches is the
    // phase's own work — the fresh boot and all five briefs, since a brief
    // replaces `base` and the directives are still appended. The bounded
    // sessions the console spawns beside a phase (the auto reviewer, the QA
    // verdict, the closeout, the PR and merge-queue sessions) each compose
    // their own prompt and get no licence to fan out, which is the point: they
    // are asked for one artefact and given the budget for one.
    // Everything after the brief, built once: a brief swapped in place under
    // this lane's grant (`attempt`, #134) keeps the operator's addendum, the
    // git strategy and every directive exactly as this boarding composed them.
    const tail = (addendum ? `\n\n${retryAddendumBlock(addendum)}\n` : '')
      // The operator's pinned notes (control-tower phase 96, #142), beside the
      // retry's addendum — both are a person's words about THIS run — and read
      // from the state at boarding, so a note pinned mid-run reaches the next
      // phase without a restart.
      + pinnedNotesBlock(state.notes, phase)
      // …and a person's answers to this phase's own steps (#578), on every
      // boarding: the fresh boot that never saw them most of all.
      + answeredStepsBlock(record.answeredSteps)
      + git
      // The console's own files and the git-config rule (steady-console phase
      // 22: N-52, #460), on EVERY boot prompt whatever the git mode — a
      // default-branch run's sessions meet the console's commits just the same.
      + `\n\n${consoleFilesBlock(state.slug)}\n`
      + await this.foreignTreeBlock(phase, lane)
      // Work in the tree that is not this session's, and debts that are
      // (control-tower phase 89): a sibling's red WIP, its uncommitted files,
      // reds owed here, a job a checkpoint killed.
      + await this.boardingWipBlock(phase, lane)
      + unverifiedParentsBlock(record, this.verdictOwedOf(phase))
      + skillDirective(extraSkills, { loaded: this.loadedSkills() }) + mcpDirective(ownMcp, mcp.degraded)
      // A knowledge graph newer than its repository's last landing
      // (measured-console phase 11, D6) — said only then, for the repositories
      // this phase reaches.
      + await this.graphBlock(phase)
      + credentialsDirective(record.credentialsMissing ?? [])
      + ultracodeDirective(ultracodeOn(state, own))
      + unattendedDirective(SCRIPTS_REF, state.slug, phase, {
        budgetMs: budget.budgetMs, source: budget.source,
        ...(budget.waitsMax !== undefined ? { waitsMax: budget.waitsMax, waitsSource: budget.waitsSource ?? 'default' } : {}),
      })
      // The console's commit, and the session's skill copy when it is at
      // another one (#151) — after the contract, before a peer's mail.
      + consoleSkillDirective(this.consoleSkillFacts())
      // Mail a peer left for this phase (5.1.0), LAST — after every directive,
      // because a peer's words have the least authority of anything in this
      // prompt and must not appear to qualify the plan or the operator's own
      // instructions. Claimed at the top of this block, before the engine read,
      // so it appears here and not also inside the engine's notes block.
      // Guarded rather than marked: the free tree supplies no `deliverBoot`,
      // so it is `undefined` there and `messagesBlock` answers ''.
      + mail;
    const prompt = base + (failureInsert ? `\n\n${failureInsert}\n` : '') + tail;
    // What earlier phases LEFT for this one, as a fact the operator can see.
    // The block itself is inside `engineText` — the engine owns every word of
    // the boot prompt — so nothing else would ever record that it was handed
    // over, and "the note was written but the session never got it" is the
    // failure this whole feature exists to prevent. A second engine read
    // rather than a regex over the prompt: the prompt is prose, and parsing it
    // back would be a worse second reader of the thing we just built.
    const notes = readNotes(await this.engine(['--notes', String(phase)]));
    if (notes.length) {
      this.record('phase.notes-booted', {
        count: notes.filter((note) => note.kind !== 'trailer').length,
        bytes: notes.reduce((total, note) => total + Buffer.byteLength(note.text), 0),
        kinds: [...new Set(notes.map((note) => note.kind))],
        ids: notes.filter((note) => note.id && note.id !== '-').map((note) => note.id),
      }, phase);
    }
    if (failureInsert) this.record('phase.retry-context', { bytes: Buffer.byteLength(failureInsert) }, phase);
    if (extraSkills.length) this.record('phase.skills', { skills: [...new Set(extraSkills)] }, phase);

    /* ---- the last chance to not start ----
     * The gate check, the lock check and the boot prompt are three subprocesses
     * — seconds, sometimes more. A pause armed during them used to be read only
     * after the session had already been spawned, which is the same defect as
     * the one at the top of `drive` and needs the same answer in the one place
     * that can still act on it: immediately before the phase is marked running.
     * `true` because the run carries on to the loop top, which owns every piece
     * of pause bookkeeping and will stop there. */
    const blockedBeforeStart = blockedNow();
    if (blockedBeforeStart) {
      await this.release(phase, owner);
      this.record('phase.not-started', {
        reason: notStartedReason(blockedBeforeStart, 'before it started'),
      }, phase);
      return true;
    }

    /* ---- what this phase runs as ---- */
    const chosen = this.optionsFor(phase);

    /* ---- the account door, asked at every boarding (RCV-1's admission half) ----
     * The breaker is machine-wide and moves between boardings: a credential
     * refused under another run of this console — or under another console —
     * is retired for its organisation, and a phase this run had queued before
     * the refusal must not board on it. The run's own preflight asked once, at
     * start; this asks at the door, and reads ONE word. `retired` IS the
     * credential wall, so the run halts on it exactly as the classifier's arm
     * would have, without a session spent finding out. Every other verdict (a
     * spent window, a wall) stays the preflight's and the live wall's. */
    const door = this.deps.accountHeadroom?.(state.accountId, record.model ?? chosen.model);
    if (door && !door.ok && door.kind === 'retired') {
      await this.release(phase, owner);
      const paying = state.accountId ?? 'the machine login';
      this.record('run.admission-refused', {
        phase, reason: 'account-retired', account: paying, detail: door.reason,
      }, phase);
      record.status = 'parked';
      record.note = `${door.reason} (account: ${paying})`;
      // The cause on the record, as the classifier's arm stamps it: the wall
      // is the same, and a Continue past it re-boards this phase by the cause.
      record.cause = {
        kind: 'credential-refused', reason: door.reason, at: new Date().toISOString(),
        ...(state.accountId ? { account: state.accountId } : {}),
      };
      this.halt(record.note, phase, 'credential-refused');
      return true;
    }
    // A wait-resume continues the phase's work — the thing it waited on landed,
    // and the next step is the phase's — so it runs under what is left of the
    // phase's turns, never the closeout's 60 it used to get (control-tower
    // phase 46, #61: vca-refactor P2, size L, ran 116 minutes into that cap).
    // Read before the boarding's own spawn adds to `record.turns`.
    const waitResumeTurns = resuming ? remainingTurns(this.capTable(), record.turns ?? 0, 'a wait-resume') : null;
    if (wasWaiting) {
      // The park is over: close it on its own stamps (so `parkedMsOf` measures
      // the time it actually held — the console may have been down past
      // `parkedUntil`), and clear the clock so a crash mid-resume re-parks
      // cleanly rather than double-firing. The session to resume was named at
      // park time; a record that named none gets its own session — but never
      // one already stamped gone, which `??=` used to re-arm (SLF-10). A park
      // with NO declaration (the console's retry-storm park, a record from
      // before declarations) still resumes its session; only the prompt, the
      // budget and the turn cap belong to a declared wait.
      const endedAt = new Date().toISOString();
      closeWaitEntry(record, endedAt);
      record.parkedMs = parkedMsOf(record, Date.parse(endedAt));
      // A park on a spent budget ends here too — a landing is what boards it —
      // and its `budgets` errand is answered (control-tower phase 45).
      retireSpentBudget(state, phase);
      if (!engineWaited && !record.resumeSessionId && record.sessionId && !notWorth) {
        if (isSessionGone(record, record.sessionId)) this.noteGoneResume(record, record.sessionId);
        else record.resumeSessionId = record.sessionId;
      }
      record.parkedUntil = undefined;
      // The run's clock follows the waiters that remain (WAI-6).
      syncWaitClock(state);
      this.clearParkPoke(phase);
      const declarer = record.sessionId ? this.deps.sessionPresence?.(record.sessionId) : undefined;
      this.record('phase.wait-resume', {
        waits: record.waits ?? 0, parkedMs: record.parkedMs, lateMs,
        cause: resuming ? waitCause : engineWaited ? 'engine-busy' : 'console-park',
        ...(resuming && parked ? {
          budgetMs: parked.budgetMs, budgetSource: parked.budgetSource, budgetRemainingMs: parked.budgetRemainingMs,
          capSource: waitResumeTurns?.source ?? 'remaining',
          ...(parked.extendedBy ? { extendedBy: parked.extendedBy } : {}),
        } : {}),
        ...(record.declared?.by === 'watchdog' ? { watchdogParks: record.watchdogParks ?? 0 } : {}),
        sessionId: record.sessionId ?? null,
        // Whose declaration this resume answers, and whether that session is
        // still around — an ended author is recorded, never silently resumed
        // over (SHD-6).
        declaredBy: { by: record.declared?.by ?? (resuming ? 'session' : null), presence: declarer?.presence ?? 'unknown' },
      }, phase);
    }
    // The phase's §Verification BASELINE (control-tower phase 83, #103): what
    // its lines read on the tree it boards on, before its session touches it —
    // so a red already there is inherited, never charged to it. Once per phase
    // per run, at a FRESH first boarding: never a resume, never a phase the
    // board already reads started, both of which stand on the phase's own
    // work. Since control-tower phase 105 (#190) it no longer holds the
    // boarding: what is not reused runs BESIDE the session, in a clean
    // checkout of this head, and the verdict awaits it — a superproject's too,
    // with each submodule its lines enter checked out at its own head
    // (steady-console phase 19, #524). Only a tree git will not export at all
    // is still measured here first — before the boarding is stamped, so that
    // wait is not counted as the session's working time.
    //
    // The order a line runs in is ONE contract (steady-console phase 20;
    // `references/plan-format.md` states it for a plan's author):
    //   reused     — `reusableRun` (tree, command, `lineEnvDigest`, dir; under
    //                a day): not run, compared at the verdict;
    //   ordinary   — beside the session on the export, niced; the verdict awaits it;
    //   heavy      — beside, with a seat asked `urgent: false`; one not started
    //                when the verdict begins is withdrawn and `deferred`, measured
    //                on the boarding export only when the verdict's own run of it
    //                is red on its final attempt (#696);
    //   port-bound — `portBoundOf`: never beside a live session of the run in its
    //                repository (#428). Its longest recent run within
    //                `PORT_BOUND_BEFORE_MAX_MS`: measured HERE, before the
    //                boarding, on the export, holding the admission and no
    //                session; longer or never measured: `deferred`, measured
    //                FIRST in the verdict's pass (`awaitBaseline`) on
    //                `exportBoardingTree`. Either waits while another live lane
    //                of the run holds its repository (`phase.verify-port-wait`).
    // A partial's next attempt boards while the baseline goes on: the wrap-up's
    // WIP gate never awaits it (#430).
    let bootBaseline: string | null = null;
    if (!resuming && !resumeId && record.attempts === 0 && !record.baseline
      && board.states[phase] === 'ready' && this.deps.verifyBaseline?.() === true) {
      await this.takeBaseline(phase);
      // Measured here, before boarding: what it could not run reaches the
      // session in its boot prompt (steady-console phase 17, #470) — a
      // baseline beside the session tells it by note instead.
      const taken = phaseRecord(this.state!, phase).baseline;
      if (taken && !taken.concurrent) bootBaseline = baselineBootBlock(taken);
    }
    // A per-lane stop met no session (steady-console phase 16, #528): pressed
    // while the baseline measured — the stop's `lane.abort` cut it — or while
    // the boarding read its gate, lock and prompt. It never reaches `attempt`:
    // the phase settles `interrupted` (`phase.stopped {before: 'baseline'}`),
    // its lock goes back here and its grant in the lane's `finally`, so a phase
    // queued behind it is admitted and the run drives its other lanes.
    if (lane.stopped) {
      this.clearLeaseTimer(lane);
      await this.release(phase, owner);
      this.settleStoppedLane(lane, phase, 'baseline');
      this.persist();
      return true;
    }
    lane.boardedFrom = record.status === 'queued' || record.status === 'running' ? 'pending' : record.status;
    record.status = 'running';
    // The previous attempt's ending IS retired here — unlike the declaration
    // below, a halt is the console's own account of a stop that this boarding
    // supersedes, and nothing downstream wants it once a session is running
    // again. (`resetForRetry` covers the operator's Retry; this covers every
    // re-board the ladder makes without one.)
    retirePhaseHalt(record);
    // …and so are the wall and the denial it last stopped on: the door above
    // just proved the account can board, and a denial belongs to the attempt
    // it happened in (phase 9). `prepareReboard` deliberately keeps both, so a
    // console re-board that never reaches a spawn carries them forward.
    delete record.cause;
    delete record.toolDenied;
    delete record.walls;
    // …and the index.locks the last boarding met (#682): this one met none.
    delete record.treeLocks;
    // A usage wall ends with its park (#78): whatever this attempt parks on
    // next is its own, and a wall it meets writes a fresh one.
    delete record.usageWall;
    this.clearWallProbe(phase);
    // The last declaration is NOT deleted here. It used to be — "a new attempt
    // consumes it" — and the delete ran before the spawn, so a boarding that
    // queued, capped or failed to start threw away the session's own testimony
    // about why it stopped (R1). It is spent by the session PRODUCING something
    // instead (`consumeDeclaration(record, 'session-productive')` in
    // `onStream`), which is the first moment the claim "it is running again"
    // is true rather than hoped for.
    // `startedAt` is the PHASE's first start — the commit window `producedWork`
    // measures from, which a second boarding must not move forward past the
    // first attempt's commits. `attemptStartedAt` is THIS boarding's, and is
    // what the outcome file's staleness guard compares against.
    const boardedAt = new Date().toISOString();
    record.startedAt ??= boardedAt;
    record.attemptStartedAt = boardedAt;
    // The hint is spent: the session it asked for is about to exist.
    if (hint) delete record.boardingHint;
    // …and a wrap-up's kept lane is taken (control-tower phase 109, #192).
    delete record.keepsLane;
    // …and so are the unverified parents it was told of (N-30).
    delete record.boardedUnverified;
    // …and so is the retry override, for the same reason and at the same
    // moment. Journalled first, verbatim: the record is about to lose it, and
    // "why did phase 7 run on Opus that once" has to stay answerable from the
    // journal alone. `options` is recorded as chosen, not as resolved — what
    // the operator asked for is the interesting half; what it resolved to is
    // already in `phase.start`'s `source`.
    if (record.retryOverride) {
      const override = record.retryOverride;
      this.record('phase.retry-override', {
        ...(override.addendum ? { addendum: override.addendum } : {}),
        ...(override.options && Object.keys(override.options).length ? { options: override.options } : {}),
        by: override.by ?? null,
        at: override.at,
      }, phase);
      delete record.retryOverride;
    }
    // A brief the boarding COMPOSED decided the resume, whatever it was
    // (#134): its session, or none — a checkpoint left on the record must not
    // reach the spawn door and be asked about a second time.
    if (boarding || resumeId) record.resumeSessionId = resumeId;
    // The phase is now genuinely starting: the active-phase pointer follows
    // the lane table (the mirror rule), written here and nowhere earlier.
    this.syncMirror();
    record.model = record.model ?? chosen.model;
    record.effort = record.effort ?? chosen.effort;
    if (hint?.escalate === 'model') {
      if (this.modelPolicyOf(phase) === 'pinned') {
        // #91: a pinned run's rung keeps the model it names — "the next
        // model/effort step" is the effort step alone.
        const from = record.effort;
        const to = raiseEffort(from);
        if (to && to !== from) record.effort = to;
        this.record('phase.model-held', {
          model: record.model ?? null, why: 'rung', rung: hint.rung, effortFrom: from ?? null, effortTo: record.effort ?? null,
        }, phase);
      } else {
        const stronger = escalateModel(record.model);
        if (stronger && stronger !== record.model) {
          this.record('phase.model-escalated', { from: record.model, to: stronger, rung: hint.rung }, phase);
          record.model = stronger;
        }
      }
    }
    this.dropStaleHolds(record, 'boarded');
    this.record('phase.start', {
      // The attempt number this boarding's first session takes (control-tower
      // phase 89, #130) — what `phase.session`, `phase.tokens` and
      // `record.attempts` carry, so `/attempts` numbers boardings the same way.
      attempt: (record.attempts ?? 0) + 1,
      model: record.model, effort: record.effort ?? null,
      // Where each choice came from, so a phase that ran on an unexpected model
      // can be explained without re-reading three files.
      source: chosen.source,
      ...(chosen.tools?.length ? { tools: chosen.tools } : {}),
      ...(chosen.permissionMode ? { permissionMode: chosen.permissionMode } : {}),
      title: board.states[phase],
      ...(boarding ? { brief: boarding.brief, situation: boarding.situation, rung: boarding.rung } : {}),
      ...(resuming ? { waitResume: true, waitCause } : {}),
    }, phase);
    this.emit('phase', { phase, status: 'running', model: record.model, effort: record.effort });

    /* ---- the second boot claim (steady-console phase 16, #525) ----
     * The first claim ran before the engine read the prompt, and a boarding can
     * wait a long time between it and this spawn — a baseline measured in place,
     * a held admission, a slow engine read. A `boot` note sent in that gap found
     * the phase not live and was held, then waited for a boarding that might
     * never come. So the mailbox is asked again HERE, immediately before the
     * spawn, on every boarding: it answers only what the prompt does not carry
     * yet, and that rides the prompt's tail, under the first claim's block.
     * Guarded like the first: the free tree supplies no `deliverBoot`. */
    const lateMail = this.deps.messaging?.deliverBoot?.(state.slug, phase, {
      ...(boundSession ? { sessionId: boundSession } : {}), carried: claimedMail, late: true,
    });
    const lateBlock = lateMessagesBlock(claimedMail, lateMail);
    const boarded = prompt + lateBlock + (bootBaseline ? `\n\n${bootBaseline}` : '');

    /* ---- the session, with the error policy driving retries ---- */
    const settled = await this.attempt(phase, boarded, record.model!, owner, lane, chosen, {
      // A wait-resume continues the phase: what is left of its turns
      // (`remainingTurns`). A `closeout` brief is paperwork and keeps the
      // closeout's cap, so a session that misreads the ask and starts new work
      // runs out; a `continue` is the phase itself and gets the whole row.
      ...(waitResumeTurns ? { maxTurns: waitResumeTurns } : cappedTurns ? { maxTurns: closeoutBriefTurns(cappedTurns) } : {}),
      mcp,
      ...(resumeVetted ? { vetted: resumeVetted } : {}),
      // The brief swapped IN PLACE (control-tower phase 86, #134): the session
      // this attempt would continue is not worth resuming, so the lane — and
      // the grant it holds — boards the resume brief instead of re-queueing.
      rebrief: async (next, why) => {
        if (why.unspawned) this.supersedeOpenRung(phase, why.why);
        const composed = await this.composeBrief(phase, board, next, engineText);
        this.record('phase.brief', {
          brief: composed.brief, asked: boarding?.brief ?? (resuming ? 'wait-resume' : 'fresh'),
          situation: next.situation, rung: next.rung, resume: null, bytes: Buffer.byteLength(composed.prompt),
          rebrief: true, grant: 'held', sessionId: why.sessionId, why: why.why,
        }, phase);
        record.note = `session ${why.sessionId} is not worth resuming — ${why.why} — the brief was swapped in place `
          + 'and the lane kept its grant';
        this.persist();
        this.emit('phase', { phase, status: record.status, note: record.note });
        // The late mail rides a swapped brief too: it is marked delivered.
        return composed.prompt + tail + lateBlock;
      },
    });
    if (!settled.carryOn) { await this.release(phase, owner); return false; }
    if (!settled.completed) { await this.release(phase, owner); return true; }

    /* ---- independent verification ----
     * The lock is held across this, and released after. It used to be released
     * first, which meant a phase sitting in `awaiting-verification` — up to
     * twelve hours — was unlocked and read `ready` to every other session that
     * looked. Closeout needs it held too: it resumes the session that owns it. */
    try {
      // `confirmed()` answers "is this phase DONE". This function's boolean is
      // the lane's `carryOn` — a different question, and conflating them is what
      // made the halt-kind split cosmetic: a phase-level ending left `state.halt`
      // empty (so no sibling was drained with `phase.not-started`) and then
      // stopped the loop anyway, so the queued sibling the split exists to
      // protect still never boarded.
      //
      // A RUN-level halt stops the loop, exactly as it always did. A phase-level
      // ending obeys the same rule a plain phase failure does — the run's
      // autonomy: `keep-going` moves on to the other candidates (the settled
      // record is not one of them), `halt-on-everything` stops, which is what
      // asking for it means. A plan that keeps failing still halts on the
      // streak, run-level, one phase later.
      if (await this.confirmed(phase)) return true;
      // An ending read off a board nobody could read settled nothing about the
      // phase (#522): the run carries on whatever its autonomy, and the next
      // board that answers reconciles the phase.
      if (this.unreadAtClose.delete(phase)) return !this.state!.halt;
      return !this.state!.halt && this.state!.autonomy === 'keep-going';
    } finally {
      await this.release(phase, owner);
    }
  }

  /**
   * Re-run a §Verification the console's going-down cut (control-tower phase
   * 48, #69), and settle the phase by its verdict.
   *
   * The phase's session finished and handed off before the console went; what
   * the restart took was the proof — measured once as a phase closed done with
   * 0 of its 5 commands run. So nothing is spawned: `confirmed` runs the same
   * three checks an attempt's end runs (board, §Verification, the verdict's
   * settle), under the scope this lane was admitted with, and the lock is
   * released after, as it is there. The marker is consumed first, so a cut
   * that repeats writes it again rather than looping on the old one.
   */
  private async reverifyAfterRestart(phase: number): Promise<boolean> {
    const state = this.state!;
    const record = phaseRecord(state, phase);
    const cut = record.reverify!;
    delete record.reverify;
    const owner = autopilotOwner(state.id);
    this.record('phase.reverify-after-restart', {
      cutAt: cut.at, cause: cut.cause,
      ...(cut.ran != null ? { ran: cut.ran } : {}),
      ...(cut.notRun != null ? { notRun: cut.notRun } : {}),
      was: record.status,
    }, phase);
    this.persist();
    try {
      if (await this.confirmed(phase)) return true;
      if (this.unreadAtClose.delete(phase)) return !this.state!.halt;
      return !this.state!.halt && this.state!.autonomy === 'keep-going';
    } finally {
      await this.release(phase, owner);
    }
  }

  /**
   * What the previous attempt(s) at this phase left behind, as prompt text.
   *
   * One method rather than two call sites building it, because the retry path
   * and the resume path must tell the session the same story — they differ in
   * what surrounds the context, never in the context itself.
   *
   * `halt` is passed in rather than read off the run, because by the time any
   * of this is assembled `state.halt` is always null: `retry()`, `recover()` and
   * a resumed `start()` all clear the banner first, deliberately — a run being
   * worked on must not go on looking stopped. The caller that still has the
   * reason hands it over; the callers that never had one pass nothing. Whoever
   * passes it must have checked it belongs to THIS phase: a stop recorded
   * against phase 3 would open phase 5's session with an authoritative account
   * of a failure in code it is not about to touch.
   */
  protected retryContext(record: PhaseRecord, halt?: string | null): string {
    // Nothing has run yet: no attempt, no verdict, no closing words. There is
    // no story to tell and a header promising one would be a lie.
    if (!(record.attempts > 0 || record.verification || record.said)) return '';
    return failureContext(record, halt);
  }

  /** Journalled once per run: the plan and the console disagree about branches. */
  /**
   * A worktree refusal is journalled ONCE per run, not once per phase. The
   * reason it refused — no run branch, submodules, not a repo — is a property
   * of the run, so repeating it every boarding would be noise pretending to be
   * news.
   */
  private worktreeRefusalNoted = false;

  /** Phases that got a worktree this run, so the prune at run end knows which. */
  private worktreePhases = new Set<number>();
  /**
   * The lanes this drive has MERGED into the run branch — the other party a
   * later lane's conflict names. In memory like `worktreePhases`, for the same
   * reason: a lane that landed before a restart is on the branch either way.
   */
  private landedLanes = new Set<number>();

  /**
   * The previous drive's worktree sweep, while it is still running.
   *
   * The sweep is fire-and-forget on purpose (the loop's `finally` is not a
   * place to await minutes of git), and that is fine for everything except the
   * NEXT drive of the same plan: `Service.runnerFor` pools one Runner per plan
   * for the console's lifetime, so a Continue pressed while the sweep is still
   * deleting directories reaches `ensureRunCheckout` mid-removal — and a
   * checkout adopted there is a session spawned into a cwd that stops existing
   * a moment later. That is the same ending `ensureIntegration`'s refusal
   * branch was fixed for, reached by timing instead of by a wrong word.
   */
  private prunePending: Promise<void> | null = null;

  /**
   * This run is between "the cap said yes" and "the checkout exists".
   *
   * The cap counts runs whose `checkout` reads `worktree`, and that word is not
   * written until the tree is made, prepared and journalled — minutes later, in
   * the worst case, because an operator's setup command sits in the middle.
   * Without this flag two runs starting together both read the pre-count and
   * both passed a cap of one, which is how a "maximum three checkouts" setting
   * comes to be a suggestion. `Service.isolatedCheckouts` reads it through
   * `holdsIsolatedCheckout()`.
   */
  protected reservingCheckout = false;

  /**
   * `<runId>:<refusal>` of the last refusal this run OVERRODE by keeping the
   * checkout it already had — so the line is journalled once per decision
   * rather than once per drive, the rule every other line in the preamble
   * follows.
   */
  private keptRefusalFor?: string;

  /**
   * The base resolution, held for the life of the drive.
   *
   * Resolved once and reused, because a base is a point in time: asking again
   * on the next lane would answer a different commit if the trunk moved, and
   * two lanes of one run forking from two different bases is exactly the thing
   * a chosen base exists to prevent. `{}` is a real answer — "the word could
   * not be resolved" — and is cached for the same reason.
   */
  private baseResolved?: { base?: BaseResolution };

  /** Trees somebody else locked, already named once. See `reportForeignLocks`. */
  private readonly reportedForeignLocks = new Set<string>();

  /**
   * The hand-made worktrees this run has already reported, joined.
   *
   * Same rule as `keptRefusalFor`: the sweep runs on every drive and the set of
   * trees an operator made by hand does not change between them, so an
   * unconditional line is one an operator learns to scroll past.
   */
  private unmanagedNoted?: string;


  private branchMismatchNoted = false;

  /** Whether any phase of this run was handed the PR block. See `run.pr-pending`. */
  private prBlockEmitted = false;

  /** The phase this loop most recently verified green — the last leaf, when the plan ends. */
  protected lastDonePhase: number | null = null;

  /**
   * What happens to the work branch now that every phase of the plan is done.
   *
   * Four strategies, one door (`shared/worktree-model.js` owns the words):
   *
   *  - `pr` — the behaviour every new-branch run has always had: the last leaf's
   *    own session is asked to push and open the pull request, and when none can
   *    be resumed the run ends saying the branch awaits one.
   *  - `keep` — nothing. The branch and its checkout stay exactly where they
   *    are, for a person who wants to look before anything moves.
   *  - `integration` — the console merges the branch into its own staging tree
   *    (`pe/integration`) and stops. No remote is touched at all, which is why
   *    this one runs INSIDE the console rather than in a session: merge verbs
   *    in `worktree.ts` are the console's one repository-mutating exemption,
   *    and a conflict aborts with every commit intact.
   *  - `merge-queue` — a session is boarded to rebase the branch on whatever
   *    landed while this run drove, re-run the plan's end-to-end verification,
   *    and push only if that passes. The console never rebases a branch itself;
   *    a rebase rewrites history, which is precisely the class of act the push
   *    wall exists to keep out of this process.
   *
   * Returns the run's closing sentence, or null to leave the plain one standing.
   */
  private async settleRun(): Promise<string | null> {
    const state = this.state!;
    const strategy = settleOf(state);
    const branch = `pe/${state.slug}`;
    // 🔴 Stamped AFTER the strategy, not before it (S10). The field's one
    // consumer is `decideDetach`, which reads it as *"this run's branch has had
    // its fate decided, so a missing ref means MERGED AWAY rather than not yet
    // created"*. Stamping it first made that true of a run whose settle had not
    // run yet — and of one whose settle then failed — so a `pr` settle that
    // could not spend a session left the run claiming its branch was settled
    // while `run.pr-pending` said the opposite two lines later. It is set on
    // every path out of this method, including the refusals, by the `finally`
    // below; what changes is only that it is set once the fate really is
    // decided.
    try {
      return await this.settleStrategy(strategy, branch);
    } finally {
      state.settledAt ??= new Date(this.now().getTime()).toISOString();
    }
  }

  /**
   * Is the run's work on its trunk? If not, park the run `unlanded` and say
   * so — returns true when it parked (control-tower phase 112, #184).
   *
   * Measured on a hub console: a run settled `keep` and reported `run.finished
   * {outstanding: []}` while its ROOT repository's `pe/<slug>` held the last
   * two phases' docs, conflicting with `main` in six files and never pushed —
   * the plan read closed complete, and the work existed on one local branch
   * nobody was told about. So a run that owns a branch finishes only when every
   * repository's run branch — each mount of its mirror, the root's included,
   * or its one repository — passes `landingProofs`: tree containment in
   * `origin/<trunk>` (`git merge-tree --write-tree <trunk> <tip>` writing
   * `<trunk>^{tree}`, never `git cherry`), asked in each repository itself.
   * Anything else is not a silent keep: the run PARKS, kind `unlanded`, with
   * ONE errand naming the branch, the repository and the files — the card's
   * first action opens a merge errand tree — and keeps its trees, because a
   * parked run is resumable. Only a person's press relaunches it
   * (`PRESS_ONLY_HALT_KINDS`): the board cannot change what is outstanding,
   * a landing can, and Recover & continue proves it again.
   */
  private async parkUnlanded(board: Board, settled?: string | null): Promise<boolean> {
    const state = this.state!;
    if (state.gitMode !== 'new-branch') return false;
    const names = this.laneNamesFor(0);
    const mounts = state.mountedRepos?.length ? state.mountedRepos : undefined;
    let proofs: LandingProof[];
    try {
      // The same question Recover & continue asks of a parked run (#519).
      proofs = await landingProofs(landingProofInputs(state, names));
    } catch (error) {
      proofs = [{
        mount: '', branch: names.runBranch, tip: '', into: '', state: 'unknown', files: [],
        detail: (error as Error)?.message ?? String(error),
      }];
    }
    const unlanded = proofs.filter((proof) => proof.state !== 'contained');
    this.record('run.landing-proof', {
      branch: names.runBranch, landed: !unlanded.length, repos: proofs,
    });
    if (!unlanded.length) {
      // Landed since the park — a person's Recover & continue after the merge:
      // the errand that asked for it is answered, and goes with the record.
      if (state.unlanded) {
        if (state.errand?.at === state.unlanded.at) state.errand = null;
        delete state.unlanded;
      }
      return false;
    }

    const trunkOf = (proof: LandingProof): string => proof.into.replace(/^origin\//, '') || 'its trunk';
    // The words are the composer's (#377): a short title that names the act,
    // the need that adds the branch and how many files, and the files grouped
    // by repository for the card's folded Details — never a path list in a title.
    const landing = composeLanding(state.slug, unlanded, { mounted: Boolean(mounts) });
    const conflicted = unlanded.filter((proof) => proof.state === 'conflicted');
    const policy = landPolicyOf(state.landing);
    const into = unlanded[0]!.into || 'its trunk';
    const at = new Date(this.now().getTime()).toISOString();
    // The phase the errand tree is made for: the last one this run finished.
    const finalPhase = Math.max(0, ...Object.values(state.phases)
      .filter((record) => record.status === 'done').map((record) => record.phase), ...board.done);
    const need = landing.need;
    const how = `Every phase of ${state.slug} is done, but its work is not on ${into} yet, so the run is parked, not `
      + `finished — its landing is \`${policy}\`, and nothing moves \`${names.runBranch}\` onto the trunk by itself. `
      + 'Open a merge errand tree (a checkout at the run branch that the console never prunes), merge '
      + `${into} into it${conflicted.length ? ` and resolve ${conflicted.flatMap((proof) => proof.files).join(', ')}` : ''}, `
      + `and land the result on ${trunkOf(unlanded[0]!)} — push it, or merge its pull request. Then Recover & continue: `
      + `the run finishes once every repository's \`${names.runBranch}\` passes the landing proof `
      + `(\`git merge-tree --write-tree ${into} <tip>\` writing \`${into}^{tree}\`).`;
    const errand: Errand = { phase: 0, situation: 'unknown', tried: [], need, how, at, title: landing.title, files: landing.files };
    // The settle's own sentence leads — what the strategy did is still true
    // (a staging merge, a pull request opened) — and the landing follows it.
    const reason = `${settled ? settled.trim().replace(/[.\s]+$/, '') : `every phase of ${state.slug} is done`}, `
      + `but its work is not on ${into}. ${need}`;
    state.unlanded = { at, phase: finalPhase || null, repos: unlanded };
    state.errand = errand;
    state.halt = { at, reason, kind: 'unlanded' };
    setRunState(state, 'parked');
    state.stoppedBy = 'system';
    state.finishedReason = reason;
    this.record('run.errand', { ...errand, reason: 'the run\'s branch is not on its trunk', by: 'runner' });
    this.record('run.parked', {
      outstanding: [], done: board.done,
      unlanded: unlanded.map((proof) => ({
        mount: proof.mount, branch: proof.branch, state: proof.state, into: proof.into, files: proof.files,
      })),
    });
    return true;
  }

  /**
   * Put every squash-landed run branch on what landed, at a boundary
   * (control-tower phase 112, #183) — `reseatLandedBranch` holds the fences.
   * Only the run's OWN checkout, never the shared root, never a run whose
   * checkout is detached by design.
   */
  protected async reseatLanded(state: RunState): Promise<void> {
    if (state.checkout !== 'worktree' || !state.workRoot || state.detachAt) return;
    const runBranch = this.laneNamesFor(0).runBranch;
    try {
      const done = state.mountedRepos?.length
        ? await reseatLandedMounts(state.workRoot, runBranch)
        : await reseatLandedBranch({ source: state.root, dir: state.workRoot, mount: '', runBranch })
          .then((out) => (out.reseated ? [out.reseated] : []));
      this.noteReseated(done);
    } catch (error) {
      log.warn('runner.reseat', { slug: state.slug, error: (error as Error)?.message ?? String(error) });
    }
  }

  /** One `run.branch-reseated` line per branch moved, carrying its proof. */
  protected noteReseated(reseats: readonly Reseat[]): void {
    for (const reseat of reseats) {
      this.record('run.branch-reseated', {
        ...reseat,
        proof: `git merge-tree --write-tree ${reseat.into} ${reseat.from} wrote ${reseat.into}^{tree}`,
      });
    }
  }

  /** The four strategies, split out so `settleRun` owns the stamping alone. */
  private async settleStrategy(
    strategy: SettleStrategy, branch: string,
  ): Promise<string | null> {
    const state = this.state!;
    // A mirror run's work lives in N repositories; the two strategies that end
    // at ONE tree — the staging merge, a single-upstream rebase — cannot
    // finish it. Refused BY NAME and degraded to keep-shaped honesty: the
    // commits are all on `pe/<slug>` in each mounted repository, and a person
    // (or the pr settle) can take them from there.
    if (state.mountedRepos?.length && SETTLE_UNSUPPORTED_MULTI.has(strategy)) {
      this.record('run.settle-unsupported', {
        strategy, branch, mounts: state.mountedRepos,
        reason: "the run holds a mirror of several repositories, and this strategy ends at one tree",
      });
      return `every phase of ${state.slug} is done. The \`${strategy}\` settle cannot span the `
        + `${state.mountedRepos.length} repositories this run's mirror mounts, so ${branch} was `
        + 'left as it stands in each of them — merge by hand, or use the pr settle.';
    }
    if (strategy === 'keep') {
      // Journalled rather than silent: "the run finished and nothing happened
      // to the branch" is a fact an operator asked for, and an unrecorded
      // no-op is indistinguishable from a settle that was never wired.
      this.record('run.settled', {
        strategy, branch,
        note: 'the branch and its checkout were left as they are',
      });
      return `every phase of ${state.slug} is done. ${branch} was left as it is — `
        + 'this run settles by keeping its branch.';
    }
    if (strategy === 'integration') return this.settleIntegration(branch);
    if (strategy === 'merge-queue') return this.settleMergeQueue(branch);

    // `pr`, and byte-for-byte what this block did before the strategies
    // existed — including the `prBlockEmitted` guard that stops a run whose
    // last phase already opened the PR from asking a second time.
    if (this.prBlockEmitted) return null;
    // N-19: the last-leaf session obeys the final phase's rule — no session is
    // spent on a pull request under `hold`, or where the plan does not allow
    // the run branch's push.
    const asked = this.runBranchPr(this.lastDonePhase ?? 0, branch);
    if (!asked.allowed) {
      const note = asked.land === 'hold'
        ? `landing is \`hold\`, so no session was asked to open a pull request — ${branch} stays as it is until a person lands it`
        : `the plan does not allow \`git push origin ${branch}\`, so no session was asked to push it or open a pull request`;
      this.record('run.settled', {
        strategy: 'pr', branch, note, land: asked.land, push: asked.push,
        ...(state.mountedRepos?.length ? { mounts: state.mountedRepos } : {}),
      });
      return `every phase of ${state.slug} is done, and ${note}.`;
    }
    const prEnding = await this.openPrFromLastLeaf();
    if (prEnding) {
      // 🔴 The `pr` settle was the ONE strategy that never journalled its own
      // completion (S12): `keep`, `integration` and `merge-queue` all write a
      // line, and the settle history is read from those lines — so a finished
      // `pr` run showed nothing at all where the others show their ending.
      this.record('run.settled', {
        strategy: 'pr', branch,
        ...(state.mountedRepos?.length ? { mounts: state.mountedRepos } : {}),
      });
      // …and, under a MIRROR, the errand nothing anywhere stated (S3-a). The
      // console never moves a superproject's recorded gitlink shas — by design,
      // and `docs/controls.md` says so — so a mirror `pr` settle leaves N pull
      // requests open and the superproject still pointing at the OLD commit of
      // each. Nobody was told. It is an operator's act (the bump itself is
      // phase 7's landing session), and an errand nobody can find is an errand
      // nobody does.
      if (state.mountedRepos?.length) {
        this.record('run.errand', {
          need: 'bump the superproject gitlinks',
          gitlink: state.mountedRepos.filter(Boolean),
          how: `once each pull request for ${branch} has merged, update the recorded commit of `
            + `each submodule in ${state.root} and commit the pointer bump there — `
            + 'the console never moves a gitlink itself',
        });
      }
      // The run is finished with its branches, so its OWN `pe/<slug>` joins the
      // candidates. Ordinarily nothing happens — the pull request was opened
      // seconds ago and its commits are not on the trunk — and that is right:
      // the deletion is evidence-gated (`pruneRunBranches`), and the drive
      // sweep of the next run of this plan will take them once they land.
      // The auto-merge case, where the PR merges before this returns, is the
      // one that deletes here.
      await this.pruneRunBranches(state, { includeOwn: true });
      return prEnding;
    }
    this.record('run.pr-pending', { branch });
    return `every phase of ${state.slug} is done. The work branch `
      + `${branch} still awaits its PR — no phase ran as the plan's last and no `
      + 'session could be resumed to open it, so push it and open one by hand, or re-run the final phase.';
  }

  /**
   * May the run branch be asked for a pull request at `phase` (steady-console
   * phase 22, N-19)? Only when the phase's landing word — `planLand`, else the
   * run's — is not `hold` AND the plan's `permission.destructive` row allows
   * `git push origin <branch>`. The final phase's PR block and the last-leaf
   * settle session both ask this one question.
   */
  private runBranchPr(phase: number, branch: string): { land: string; push: boolean; allowed: boolean } {
    const state = this.state!;
    const land = landPolicyOf(this.deps.planLand?.(state.slug, phase) ?? state.landing);
    const push = this.mayPushBranch(phase, branch);
    return { land, push, allowed: land !== 'hold' && push };
  }


  /**
   * Merge the finished run branch into the console's staging tree.
   *
   * Every ending here is journalled with the same `run.settled` event, because
   * the four outcomes — merged, nothing to merge, conflicted, failed — are all
   * things the operator has to be able to find later, and three of them leave
   * the branch needing a person. A conflict does NOT halt the run: every phase
   * is done, the commits are all on `pe/<slug>`, and nothing was lost — what is
   * owed is a person merging by hand, which is an errand and not a failure.
   */
  private async settleIntegration(branch: string): Promise<string | null> {
    const state = this.state!;
    const staging = await this.stagingFor();
    let result: LandResult;
    try {
      result = await landIntegration(state.root, { branch, staging });
    } catch (error) {
      result = { kind: 'failed', detail: (error as Error)?.message ?? String(error) };
    }
    this.record('run.settled', { strategy: 'integration', branch, into: staging.branch, ...result });
    const head = `every phase of ${state.slug} is done.`;
    if (result.kind === 'merged') {
      return `${head} ${branch} was merged into ${staging.branch}`
        + `${result.fastForward ? ' (fast-forward)' : ''} — ${result.commits} commit`
        + `${result.commits === 1 ? '' : 's'}. Nothing was pushed; the staging checkout is at ${staging.dir}.`;
    }
    if (result.kind === 'empty') {
      return `${head} ${staging.branch} already contains everything on ${branch}, so there was nothing to merge.`;
    }
    if (result.kind === 'conflict') {
      return `${head} ${branch} conflicts with ${staging.branch} in `
        + `${result.files.slice(0, 5).join(', ')}${result.files.length > 5 ? ` and ${result.files.length - 5} more` : ''}`
        + ` — nothing was merged and every commit is still on ${branch}. Merge it by hand in ${staging.dir}.`;
    }
    // Somebody is IN the staging tree. Not a failure and not an errand: the
    // settle simply did not happen, and the next one will. Phase 8's landing
    // engine turns this into a `staging-locked` park with a retry; until then
    // it is a sentence, which is strictly better than the merge it replaces.
    if (result.kind === 'locked') {
      return `${head} ${staging.branch} is locked by somebody else (${result.by}), so `
        + `${branch} was NOT merged into it — every commit is still on ${branch}. `
        + `Unlock ${staging.dir} (\`git worktree unlock\`) and settle again.`;
    }
    return `${head} ${branch} could not be merged into ${staging.branch}: ${result.detail}. `
      + `Nothing was changed and every commit is still on ${branch}.`;
  }


  /**
   * Board one more session to rebase, re-verify and then push.
   *
   * The console composes the instruction and spends a session on it; it does
   * not rebase anything itself. That split is the whole design: a rebase
   * rewrites history and a push publishes, and both are on the deny wall this
   * process runs behind — so the act happens where the carve-out already
   * exists (a `claude` under `openPrCarveOut`, which `SETTLE_PUSHES` opens for
   * exactly this strategy and `pr`), with the verification standing between
   * the rebase and the push.
   */
  private async settleMergeQueue(branch: string): Promise<string | null> {
    const state = this.state!;
    if (this.prBlockEmitted) return null;
    const said = await this.settleSession(branch, mergeQueuePrompt(branch, state.slug), 'merge queue');
    if (said === null) {
      this.record('run.settle-pending', { strategy: 'merge-queue', branch });
      return `every phase of ${state.slug} is done. ${branch} is queued to merge, but no session `
        + 'could be resumed to rebase and re-verify it — do it by hand, or re-run the final phase.';
    }
    return `every phase of ${state.slug} is done. A session was asked to rebase ${branch}, re-run `
      + `the plan's verification and push it${said ? ` — it said: ${said.slice(0, 300)}` : ''}.`;
  }

  /**
   * Ask the last leaf's own session to push the work branch and open the
   * pull request — the git-strategy PR block, verbatim, as one more resumed
   * turn. Two DAG leaves finishing together is how a new-branch run used to
   * end with `run.pr-pending` and a sentence; the session that landed last
   * holds the branch, the commits and the context, and is the right one to
   * finish the job. Answers the run's ending sentence when a session was
   * spent on it (whatever it then managed — its words are journalled, the
   * branch's state lives on the remote), null when none could be resumed —
   * the honest "awaiting its PR" ending stays for that.
   */
  private async openPrFromLastLeaf(): Promise<string | null> {
    const state = this.state!;
    const branch = `pe/${state.slug}`;
    const title = this.deps.planTitle?.(state.slug) ?? state.slug;
    const mounts = state.mountedRepos ?? [];
    const prompt = `Every phase of ${state.slug} is done now, and yours was the last to land — so the pull `
      + `request falls to you. Your handoff is written; do not reopen the work.\n\n${prBlockText(branch, title)}`
      + (mounts.length
        ? `\n\nThis run worked in a MIRROR of ${mounts.length} repositories; the candidate set for `
          + `pushes and PRs is exactly: ${mounts.join(', ')} (each relative to the run root, each `
          + `checked out under ${state.workRoot ?? 'the run worktree'}). Check each for commits on `
          + `\`${branch}\`; open one PR per repository that has any.`
        : '');
    const said = await this.settleSession(branch, prompt, 'pull request');
    if (said === null) return null;
    return `every phase of ${state.slug} is done. The last phase's session was asked to push ${branch} and `
      + `open the pull request${said ? ` — it said: ${said.slice(0, 300)}` : ''}.`;
  }

  /**
   * Spend one resumed session on the settle instruction, whatever it says.
   *
   * The shared vehicle behind `pr` and `merge-queue`: find the phase that
   * landed last and still has a transcript, refuse under a fleet freeze, resume
   * it with a closeout-shaped budget, book what it spent, and answer with what
   * it said — `''` when it said nothing, and `null` when no session could be
   * spent at all. Both callers turn that into their own ending sentence, which
   * is the ONE thing that differs between them; everything above it is the same
   * spawn, and a second copy of it is a second place to forget the freeze gate,
   * the `--add-dir` for a worktree run, or the cost booking.
   */
  private async settleSession(branch: string, prompt: string, what = 'pull request'): Promise<string | null> {
    const state = this.state!;
    const done = Object.values(state.phases)
      .filter((r) => r.status === 'done' && r.sessionId)
      .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))
      .map((r) => r.phase);
    const candidates = [...new Set([this.lastDonePhase, ...done])].filter((p): p is number => p != null);
    const phase = candidates.find((p) => {
      const r = state.phases[String(p)];
      return Boolean(r?.sessionId) && this.transcriptFollows(r) && !isSessionGone(r, r.sessionId);
    });
    if (phase == null) return null;
    // …and not under a fleet freeze. A PR session is a `claude` that never
    // passes through `admit()`, so the scheduler's holder cannot see it.
    //
    // `null` is the shape this method already uses for "no session could be
    // resumed", and it leaves the run's own "awaiting its PR" ending standing.
    // Be exact about what that means: **nothing re-reaches this by itself.**
    // The run finishes, the branch is pushed, and opening the pull request
    // becomes an operator errand — which is the honest outcome, because the
    // only alternative is starting a `claude` under a freeze. The journal line
    // and the ending sentence are together what make the errand findable.
    const frozen = this.fleetFrozen('paperwork');
    if (frozen) {
      this.record('run.pr-session-skipped', {
        reason: `the console is frozen${frozen.by ? ` by ${frozen.by}` : ''} — the ${what} did not run`,
        errand: `settle ${branch} by hand, or Continue this run once the console is thawed`,
      }, phase);
      return null;
    }
    const record = phaseRecord(state, phase);
    // The one gate every `--resume` takes. This site only asked whether the
    // transcript followed; a session still running, or one the CLI already
    // refused, was resumed for the pull request anyway (SLF-10).
    const gate = this.resumableSession(record, record.sessionId);
    // A refused resume is not automatically a refused pull request. The policy's
    // `fresh` means the session is healthy and merely not worth re-reading, and
    // this prompt is self-contained — so it runs, without `--resume`. The rest
    // genuinely have no conversation to carry. (console-open-findings O2.)
    if (!gate.ok) {
      const vehicle = settleVehicle(gate.why, what);
      if ('skip' in vehicle) {
        this.record('run.pr-session-skipped', {
          reason: `the last phase's session ${record.sessionId} cannot be resumed (${gate.why}) — the ${what} did not run`,
          errand: `settle ${branch} by hand, or ${vehicle.skip}`,
        }, phase);
        return null;
      }
    }
    // The tree that phase worked in. Its lane is gone from `this.lanes` by now
    // — every phase has settled, that is what makes this the last leaf — so the
    // question has to be put to git (D7). In a worktree run the shared root is
    // on whatever branch the operator left it on, and a session told to push
    // `pe/<slug>` from there is being resumed into a checkout it has never seen.
    const prCwd = (await this.registeredLane(phase))?.dir ?? this.laneRoot(phase);
    this.record('phase.pr-session', { sessionId: record.sessionId, branch }, phase);
    this.emit('phase', { phase, prSession: true });

    let outcome;
    try {
      outcome = await this.spawnSession(phase, 'pr', {
        prompt,
        cwd: prCwd,
        addDirs: resolve(prCwd) === resolve(state.root) ? undefined : [state.root],
        model: record.model ?? state.model,
        effort: record.effort ?? state.effort,
        name: laneSessionName(state.slug, phase, what),
        // `undefined` when the policy declined the resume: a fresh session on the
        // same self-contained prompt (console-open-findings O2).
        resumeFrom: gate.ok ? gate.resume : undefined,
        settings: this.settingsPath ?? undefined,
        permissionProfile: this.profile(),
        partialMessages: this.deps.stream?.partialMessages ?? true,
        subagentText: this.deps.stream?.subagentText ?? true,
        hookEvents: this.deps.stream?.hookEvents ?? true,
        onHandle: (handle) => { this.attachHandle(phase, handle); },
        env: await this.sessionEnv({
          ...(await this.claimEnv(phase)),   // all four claim fields (LCK-6)
          ...this.messagingEnv(),
          // …and where it records a finding outside its phase (phase 12), from the
          // sibling helper, so a site cannot state the mailbox and forget the ledger.
          ...this.issuesEnv(),
          PE_OUTCOME_FILE: this.outcomePath(phase),
          // Where a decision goes. Separate from the outcome file on purpose:
          // an outcome is read once and consumed, a ruling is appended and
          // kept, and a session must be able to record the second without
          // touching the first.
          PE_RULINGS_FILE: rulingsFile(this.state!.root, this.state!.slug),
        }),
        signal: this.abort?.signal,
        onPid: (pid) => {
          this.attachPid(phase, pid);
          this.persist();
          this.emit('run', { state });
        },
        onEvent: (event) => this.onStream(phase, event),
      }, {
        // Paperwork, like a closeout: a quarter of the phase's dollars and a
        // closeout's turns, so a confused session cannot re-open the work it
        // was asked only to publish.
        caps: capsFor({ mode: 'pr', table: this.capTable(), phaseBudgetUsd: state.phaseBudgetUsd }),
      });
    } catch (error) {
      this.record('phase.pr-session-failed', { error: (error as Error)?.message ?? String(error) }, phase);
      return null;
    } finally {
      this.attachPid(phase, null);
      this.attachHandle(phase, null);
    }

    // The dollars — the run's, the phase's, the rung's — were booked by the
    // spawn door (`bookSpend`).
    record.turns = (record.turns ?? 0) + outcome.turns;
    const said = outcome.resultText ? outcome.resultText.replace(/\s+/g, ' ').slice(0, 1_200) : undefined;
    const ok = classify(outcome.signal).kind === 'ok';
    this.prBlockEmitted = true;
    this.record('phase.pr-session-done', { ok, costUsd: outcome.bookedUsd ?? outcome.costUsd, turns: outcome.turns, said }, phase);
    // 🔴 A session that did not END WELL has not settled anything (S10). It was
    // spent — the dollars are booked above and the line is journalled — but a
    // usage wall, a permission refusal or a crash leaves `resultText` non-null,
    // and returning it made the caller answer *"the last phase's session was
    // asked to push and open the pull request"* and mark the run FINISHED. The
    // branch was never pushed. `null` is the shape both callers already have
    // for "no session could be spent", and both turn it into the honest
    // `pr-pending` / `settle-pending` ending that leaves the errand standing.
    if (!ok) {
      this.record('run.settle-pending', {
        branch,
        reason: `the ${what} session ended ${classify(outcome.signal).kind} — nothing was published`,
        ...(said ? { said } : {}),
      }, phase);
      return null;
    }
    // `''` and `null` are different answers and the callers depend on it: the
    // empty string is "a session ran and said nothing", `null` is "no session
    // ran", and only the second leaves the branch owing a person something.
    return said ?? '';
  }

  /**
   * The tools an auto reviewer gets: read the repository, and nothing else.
   *
   * The prompt already says "do not edit, do not commit, do not run the
   * build". This is the version of that sentence the session cannot decline.
   * `Bash` is absent for the reason `Edit` and `Write` are — a reviewer with a
   * shell can `git commit`, and a reviewer that changes the diff it is
   * reviewing is not a second reader, it is a second author.
   */
  protected static readonly REVIEWER_TOOLS = ['Read', 'Grep', 'Glob'] as const;

  /**
   * Review the phase that just finished, in a session that did not write it.
   *
   * Every exit here is journalled. A reviewer that was asked for and did not
   * happen is a fact an operator needs — the alternative is a run that quietly
   * stops reviewing (the surface unwired, the facts unresolvable, the spawn
   * throwing) while the setting still reads on, which is precisely how a
   * safety net becomes a belief.
   */
  protected async autoReview(phase: number): Promise<void> {
    const state = this.state;
    if (!state?.reviewEachPhase) return;
    const record = phaseRecord(state, phase);

    if (!this.deps.reviewer) {
      this.record('phase.review-session-skipped', { reason: 'no review surface is wired to this runner' }, phase);
      return;
    }
    // Before the diff is even read. A reviewer is a whole `claude` session that
    // never passes through `admit()`, so the scheduler's fleet holder cannot
    // see it — this is the gate. Skipped rather than deferred: a review is
    // advisory paperwork over a phase that is already done, and the run is
    // about to park frozen anyway; the journal says so, and Recover & continue
    // after the thaw re-reaches it.
    const frozen = this.fleetFrozen('paperwork');
    if (frozen) {
      this.record('phase.review-session-skipped', {
        reason: `the console is frozen${frozen.by ? ` by ${frozen.by}` : ''} — no session is started under a freeze`,
      }, phase);
      return;
    }
    const policy: ReviewerVerdictPolicy = state.reviewerPolicy === 'may-hold' ? 'may-hold' : DEFAULT_REVIEWER_POLICY;

    let facts;
    try {
      facts = await this.deps.reviewer.facts(state.slug, phase, policy);
    } catch (error) {
      this.record('phase.review-session-skipped', { reason: (error as Error)?.message ?? String(error) }, phase);
      return;
    }
    if (!facts) {
      this.record('phase.review-session-skipped', { reason: 'the phase diff could not be resolved' }, phase);
      return;
    }
    if (facts.diff.failed || !facts.diff.files.length) {
      // Not a silent skip and not an approval: a reviewer shown nothing would
      // "approve" an empty diff, which is a clean bill of health for a phase
      // nobody read.
      this.record('phase.review-session-skipped', {
        reason: facts.diff.failed ? 'git could not produce this phase\'s diff' : 'this phase\'s window is empty',
      }, phase);
      return;
    }

    // One of the fourteen automatic starts (SLF-1): the reviewer names its
    // door, asks the instance's ceiling, and is skipped by name past it —
    // advisory paperwork is the first thing a ceiling should cost.
    const actor = doorActor('auto-reviewer', {
      by: 'runner', via: 'event', origin: 'phase-finish',
      trigger: `reviewEachPhase:${policy}`, guard: 'non-empty diff,!fleetFrozen', counter: 'one per phase',
    });
    const admitted = this.deps.startCeiling?.admit(actor) ?? { ok: true as const };
    if (!admitted.ok) {
      this.record('run.start-refused', { ...actor, ceiling: admitted.ceiling, limit: admitted.limit, count: admitted.count, until: admitted.until }, phase);
      this.record('phase.review-session-skipped', { reason: `the start ceiling refused the reviewer (${admitted.ceiling}) until ${admitted.until}` }, phase);
      return;
    }
    this.deps.startCeiling?.charge(actor, state.slug);
    this.record('phase.session-start', { ...actor, mode: 'review' }, phase);
    this.record('phase.review-session', {
      policy, files: facts.diff.files.length,
      additions: facts.diff.additions, deletions: facts.diff.deletions,
    }, phase);
    this.emit('phase', { phase, reviewSession: true });

    let outcome;
    try {
      outcome = await this.spawnSession(phase, 'review', {
        prompt: reviewerPrompt(facts),
        cwd: state.root,
        model: record.model ?? state.model,
        effort: record.effort ?? state.effort,
        name: reviewerLabel({ slug: state.slug, phase }),
        // NEVER `resume`. A review inherited from the session that built the
        // phase is not a review — it is the author agreeing with themselves,
        // which is the entire failure this feature exists to avoid. Same rule
        // the QA intent in `agent.ts` states for the same reason.
        tools: [...RunnerLoop.REVIEWER_TOOLS],
        settings: this.settingsPath ?? undefined,
        permissionProfile: this.profile(),
        partialMessages: this.deps.stream?.partialMessages ?? true,
        subagentText: this.deps.stream?.subagentText ?? true,
        hookEvents: this.deps.stream?.hookEvents ?? true,
        // Recorded, like the closeout's — and for the reason the closeout's own
        // comment gives. A session the console holds no handle or pid for is a
        // session it can never freeze, thaw or stop: a fleet freeze pressed
        // mid-review left a reviewer running and spending, invisibly, because
        // there was nothing to signal. The gate above stops one STARTING; this
        // is what makes one already running stoppable.
        onHandle: (handle) => { this.attachHandle(phase, handle); },
        onPid: (pid) => {
          this.attachPid(phase, pid);
          this.persist();
          this.emit('run', { state });
        },
        env: await this.sessionEnv({}),
        signal: this.abort?.signal,
      }, {
        // Reading, like paperwork: a quarter of the phase's dollars and the
        // closeout's turn cap, so a confused reviewer cannot spend a phase's
        // worth of money re-deriving the work.
        caps: capsFor({ mode: 'review', table: this.capTable(), phaseBudgetUsd: state.phaseBudgetUsd }),
      });
    } catch (error) {
      this.record('phase.review-session-failed', { error: (error as Error)?.message ?? String(error) }, phase);
      return;
    }

    // The money was booked by the spawn door like every session's (`bookSpend`),
    // so it appears in the cost panels without those panels knowing this
    // feature exists.
    const booked = outcome.bookedUsd ?? outcome.costUsd;
    record.turns = (record.turns ?? 0) + outcome.turns;

    const report = parseReviewerReport(
      outcome.resultText, policy, facts.diff.files.map((f) => f.path),
    );
    if (!report) {
      // No fabricated verdict. "The reviewer produced nothing parseable" is a
      // fact; inventing `approved` from it would be a clean bill of health
      // manufactured by a parser bug.
      this.record('phase.review-session-done', {
        ok: false, costUsd: booked, turns: outcome.turns,
        reason: 'the reviewer did not answer in the required format',
        said: outcome.resultText ? outcome.resultText.replace(/\s+/g, ' ').slice(0, 600) : undefined,
      }, phase);
      this.persist();
      return;
    }

    try {
      this.deps.reviewer.record(state.slug, phase, report);
    } catch (error) {
      this.record('phase.review-session-done', {
        ok: false, costUsd: booked, turns: outcome.turns,
        reason: `the verdict could not be stored: ${(error as Error)?.message ?? String(error)}`,
      }, phase);
      this.persist();
      return;
    }

    this.record('phase.review-session-done', {
      ok: true, costUsd: booked, turns: outcome.turns,
      verdict: report.verdict, findings: report.findings.length,
      // Present only when the run's policy overrode what the session asked
      // for — the one line that explains a `commented` chip on a review whose
      // note plainly says the work must change.
      ...(report.askedFor ? { askedFor: report.askedFor, downgradedBy: policy } : {}),
    }, phase);
    this.emit('phase', { phase, reviewSession: false, reviewVerdict: report.verdict });
    this.persist();
  }


  /**
   * The cloud review, when the run asked for one at this moment.
   *
   * Sited beside `autoReview` and awaited the same way, with the same contract:
   * it never changes whether the phase passed, and every exit is journalled. It
   * differs from its neighbour in exactly one way that matters — this is a
   * child process the RUNNER spawns, not a session, because `claude
   * ultrareview` blocks for up to half an hour and a wait that long inside a
   * phase session's turn is precisely what the wait-denial exists to stop.
   *
   * Which checkout it reads is the whole of the `each-phase` / `at-settle`
   * distinction: a lane worktree holds the phase's own commits and nothing
   * else, and the run root at settle holds all of them.
   */
  protected async maybeUltraReview(
    phase: number, occasion: 'each-phase' | 'at-settle',
  ): Promise<void> {
    const state = this.state;
    if (!state || state.ultraReview !== occasion) return;

    // Same gate and same reasoning as the auto reviewer's: no child is started
    // under a freeze, and a skip an operator can read beats a child they cannot
    // signal. Recover & continue after the thaw reaches this again.
    const frozen = this.fleetFrozen('paperwork');
    if (frozen) {
      this.record(ULTRAREVIEW_EVENTS.skipped, {
        occasion,
        reason: `the console is frozen${frozen.by ? ` by ${frozen.by}` : ''} — no review is started under a freeze`,
      }, phase);
      return;
    }

    // One of the fourteen automatic starts (SLF-1): billed cloud work, so it
    // names its door and asks the ceiling before a dollar is spent.
    const actor = doorActor('ultrareview', {
      by: 'runner', via: 'event', origin: occasion === 'each-phase' ? 'phase-finish' : 'run-settle',
      trigger: `ultraReview:${occasion}`, guard: '!fleetFrozen', counter: 'one per phase',
    });
    const admitted = this.deps.startCeiling?.admit(actor) ?? { ok: true as const };
    if (!admitted.ok) {
      this.record('run.start-refused', { ...actor, ceiling: admitted.ceiling, limit: admitted.limit, count: admitted.count, until: admitted.until }, phase);
      this.record(ULTRAREVIEW_EVENTS.skipped, {
        occasion, reason: `the start ceiling refused the cloud review (${admitted.ceiling}) until ${admitted.until}`,
      }, phase);
      return;
    }
    this.deps.startCeiling?.charge(actor, state.slug);
    this.record('phase.session-start', { ...actor, mode: 'ultrareview' }, phase);
    await ultraReviewJob({
      occasion, slug: state.slug, phase,
      cwd: occasion === 'each-phase' ? this.laneRoot(phase) : state.root,
      env: await this.sessionEnv({}),
      policy: state.reviewerPolicy === 'may-hold' ? 'may-hold' : DEFAULT_REVIEWER_POLICY,
      record: (event, data, at) => { this.record(event, data, at); },
      store: this.deps.reviewer
        ? (slug, at, report) => { this.deps.reviewer!.record(slug, at, report); }
        : undefined,
      signal: this.abort?.signal,
      ...(this.deps.ultraReviewSpawn ? { spawn: this.deps.ultraReviewSpawn } : {}),
    });
    this.persist();
  }

  /**
   * The run-wide cloud review, before the branch's fate is decided.
   *
   * Called from the drive loop when the run has nothing left and nothing ended
   * badly — BEFORE `settleRun`, so the reviewer reads the branch while it is
   * still a branch: three of the four settle strategies change what is on disk
   * (a merge into the staging checkout, a rebase, a pull request that may
   * auto-merge), and a review of a branch that has been merged away is a review
   * of nothing. It is deliberately outside `settleRun` rather than inside it,
   * because that only runs under `gitMode: 'new-branch'` and a default-branch
   * run has the same finished body of work to read.
   *
   * Its findings hang on the last phase this run finished — the closest thing a
   * DAG has to "the end of the work", and the row an operator opening the run
   * looks at first. A run that finished none is skipped rather than reviewed
   * against nothing. It never changes what the settle does: a review that could
   * stop a run from finishing its own branch would be a hold with no card to
   * clear it on.
   */
  protected async ultraReviewAtSettle(): Promise<void> {
    const state = this.state;
    if (!state || state.ultraReview !== 'at-settle') return;
    const phase = lastFinishedPhase(state.phases);
    if (phase == null) {
      this.record(ULTRAREVIEW_EVENTS.skipped, {
        occasion: 'at-settle',
        reason: 'this run finished no phase, so there is nothing to hang a review on',
      });
      return;
    }
    await this.maybeUltraReview(phase, 'at-settle');
  }

  /**
   * The operator's git strategy for this phase's session, or '' — which is the
   * only value a default-branch run ever gets, so every prompt composed before
   * this feature existed is byte-identical after it.
   *
   * The console never runs a git write itself; these are instructions to the
   * session, which is the entity that holds the lock and owns the tree. Three
   * escalations ride on the base block: a WORKTREE variant when someone else
   * is live in a shared repository right now (switching branches in a shared
   * checkout would swap files under the other session mid-edit — the skill's
   * conventions name a linked worktree as the escape hatch, and this automates
   * exactly that); a MISMATCH note when the plan's own §Session budget names a
   * different branch; and the PR block when this is the plan's last remaining
   * phase and the run was asked to open one.
   */
  private async gitStrategy(phase: number, board: Board): Promise<string> {
    const state = this.state!;
    // A run that cuts no branch says nothing — unless it was launched OVER
    // the plan's branch (#322), when the session must hear that it works on
    // the checkout's own branch rather than stop on the plan's.
    if (state.gitMode !== 'new-branch') return gitOverrideInstruction(state.gitStrategyOverride?.lines, '', phase, false);
    const branch = `pe/${state.slug}`;
    const scope = await this.scopeFor(phase);

    // Does this phase ALREADY have a checkout of its own? `acquireWorktree`
    // runs before the prompt is composed, so the answer is settled by now —
    // and it is read from the lane rather than from the plan directive, so a
    // refusal or a git failure reads as "shared root" here exactly as it does
    // everywhere else. When it is true, every bullet below about acquiring a
    // tree is not merely unnecessary but WRONG: `pe/<slug>` is checked out in
    // the run's integration worktree, so checking it out is impossible and
    // `git worktree add`-ing it is a hard git failure.
    const laneDir = this.lanes.get(phase)?.worktree;

    // …and does the RUN have one? The second, orthogonal shape: no lane, but
    // every session of this run works in the console's managed checkout of
    // `pe/<slug>` itself. Read from `state.checkout` rather than from the
    // isolation REQUEST, so a refused run reads as shared here exactly as it
    // does everywhere else — the whole point of keeping the two words apart.
    const runDir_ = !laneDir && state.checkout === 'worktree' ? state.workRoot : undefined;
    // The third checkout shape: the run's tree is a MIRROR — a plain directory
    // of per-repository worktrees — and the single-tree bullet's every claim
    // ("a worktree of this repository", "do not switch branches in it") would
    // be false of it.
    const mirrorRepos = runDir_ ? state.mountedRepos ?? [] : [];

    // The honesty probe, guard-independent: it fires under guard-off by
    // design, and on a guard-on race where a foreign lock appeared after
    // admission. Either way the session must know it is not alone. A phase
    // with a checkout of its own — lane or run — is exempt: it already HAS the
    // isolation the probe would advise, and telling it to `git worktree add`
    // its own branch a second time is a hard git failure.
    const overlaps = (laneDir || runDir_) ? [] : (this.deps.scheduler?.overlapsFor({
      slug: state.slug, phase, runId: state.id, scope,
      // Both qualification dimensions — or neither — so the honesty probe
      // agrees with the admission that just ran: a caution about a collision
      // admission had decided does not exist would be the console arguing
      // with itself (D-F). One function answers both (`qualificationFor`).
      ...this.qualificationFor(phase, scope),
    }) ?? []);
    const worktree = overlaps.length > 0;
    if (worktree) {
      this.record('phase.shared-checkout', {
        scope,
        holders: overlaps.map((h) => `${h.slug} P${h.phase ?? '?'} (${h.owner})`),
        guard: this.deps.scheduler?.snapshot().guard === false ? 'off' : 'on(race)',
      }, phase);
    }

    // The plan's Branch prose, read only to warn. The default idioms —
    // "current branch", "no new branch", "default" — are not a named branch.
    // `readPlanBranch` is the start door's reader too (#235): a backticked
    // token only, and a line naming the run branch agrees with it.
    const reading = readPlanBranch(this.deps.planBranch?.(state.slug), branch);
    const planNames = reading.agrees ? undefined : reading.named;
    if (planNames && !this.branchMismatchNoted) {
      this.branchMismatchNoted = true;
      this.record('run.branch-mismatch', { plan: planNames, run: branch });
    }

    const final = this.isFinalPhase(board, phase);
    // N-19: the landing words come from the plan. A final phase is asked for
    // the run-branch pull request only when its landing word is not `hold` and
    // the plan allows `git push origin <branch>`; the launch's `openPr` never
    // overrides `Landing: hold`.
    const asked = this.runBranchPr(phase, branch);
    let pr = final && state.openPr !== false && asked.allowed;
    if (pr) this.prBlockEmitted = true;

    const laneBranch = laneDir
      ? this.laneNamesFor(phase).laneBranch
      : '';

    // 🔴 Asked of git, every time the prompt is written. `pe/<slug>` can be held
    // by a tree this run never owned — the PREVIOUS run's checkout, kept at
    // settle because a killed session left it dirty — and it can be freed by an
    // operator between two phases of one run. Neither is a fact a run can carry
    // in its own state, which is what the first attempt at this did: it recorded
    // the holder on `RunState` when a release could not remove a tree, so it was
    // never set for the new-run case at all, and went stale the moment the
    // operator did what the bullet asked.
    // Asked only when the answer can change what the session is told. A lane or
    // a run-tree session already HAS its checkout and is told so by the arms
    // above, so the question cannot move them — and skipping it keeps a
    // `git worktree list` off the boot path of every ISOLATED run's sessions.
    const heldAt = !laneDir && !runDir_ ? await heldElsewhere(state.root, branch) : undefined;

    const checkoutBullet = laneDir
      ? `- Your cwd is ALREADY this phase's own worktree, on its own branch\n`
        + `  \`${laneBranch}\`, taken from \`${branch}\`:\n`
        + `      ${laneDir}\n`
        + `  Do all of this phase's work here and commit here. Do NOT check out\n`
        + `  \`${branch}\` — the run holds it in another worktree, so git will refuse —\n`
        + `  and do NOT run \`git worktree add\` yourself; you already have one. The\n`
        + `  console merges \`${laneBranch}\` into \`${branch}\` when the phase settles, and\n`
        + `  removes the worktree afterwards, so leave it in place.\n`
        + `- Work-state — the handoff, INDEX, \`.locks/\`, QA rows, gate approvals — does\n`
        + `  NOT live here. It belongs to the run's primary root:\n`
        + `      ${state.root}\n`
        + `  \`$DOCS_ROOT\` is already set to it, so every skill script writes there by\n`
        + `  itself and needs no flag from you. Commit those files IN THAT CHECKOUT if\n`
        + `  the skill's rules say to — never commit code there, and never copy the\n`
        + `  handoff into this worktree.`
      : runDir_ && mirrorRepos.length
      ? `- Your cwd is a console-built MIRROR of this superproject${mirrorRepos.includes('')
          ? ' — a checkout of\n  the superproject itself, with a checkout of each scoped submodule under it'
          : ' — a plain\n  directory, NOT a repository itself'}:\n`
        + `      ${runDir_}\n`
        + `  It holds one worktree per scoped repository, each ALREADY ${state.detachAt
          ? 'DETACHED at its own default-branch head (owning NO branch)'
          : `on \`${branch}\``}:\n`
        // 🔴 The ROOT mount is `rel: ''`, and printing that renders a bare
        // slash — a path the session cannot act on and would read as a bug.
        // It is the mirror directory itself, so it says so.
        + mirrorRepos.map((rel) => `      ${rel ? `${rel}/` : './  (the superproject itself)'}\n`).join('')
        + `  Do all of this phase's work inside those repositories and commit in each\n`
        + `  one you touch. Do NOT switch branches in any of them, and do NOT run\n`
        + `  \`git worktree add\` yourself — each already has its checkout, and\n`
        + `  \`${branch}\` cannot be checked out twice. Any repository NOT listed above\n`
        + `  lives only in the shared root at ${state.root} — read it there if you need\n`
        + `  it (\`${state.root}/<repo>\`, READ-ONLY), and do not edit it from this session${mirrorRepos.includes('')
          ? `; here it is an EMPTY\n  directory, which is what an unmounted submodule looks like, not a repo\n  whose files went missing`
          // A bare mirror links the shared checkout's entries around its
          // mounts (steady-console phase 19, #516): the same copy, still read-only.
          : `; here it is a LINK to that\n  shared copy, so \`../<repo>\` reads what it reads there — still READ-ONLY`}. NEVER \`git clone\` (or \`gh repo clone\`) into this tree and NEVER\n`
        + `  run \`git submodule update --init\` in it: a clone at a mount path breaks the\n`
        + `  run's own checkout at its next rebuild, so the console refuses the first and\n`
        + `  asks a person about the second. The console made this mirror, keeps\n`
        + `  it for every phase of this run, and removes it when the run settles, so\n`
        + `  leave it in place.\n`
        + `- Work-state — the handoff, INDEX, \`.locks/\`, QA rows, gate approvals — does\n`
        + `  NOT live here. It belongs to the run's primary root:\n`
        + `      ${state.root}\n`
        + `  \`$DOCS_ROOT\` is already set to it, so every skill script writes there by\n`
        + `  itself and needs no flag from you. Commit those files IN THAT CHECKOUT if\n`
        + `  the skill's rules say to — never commit code there, and never copy the\n`
        + `  handoff into the mirror.`
      // The DETACHED single-tree shape (a `Checkout: main` phase, or the run
      // branch gone post-settle). The arm below this one would tell the session
      // it is "already on `pe/<slug>`" and, later, to commit only there — a
      // branch its tree does not own and that may not exist at all. A prompt
      // that gives a session an impossible order has told it nothing.
      : runDir_ && state.detachAt
      ? `- Your cwd IS a console-managed checkout of this repository, DETACHED at\n`
        + `  \`${detachedRef(state.detachAt)}\` — the default branch's head. It owns NO branch\n`
        + `  (\`git branch\` shows none here, and \`${branch}\` may not exist any more):\n`
        + `      ${runDir_}\n`
        + `  Do all of this phase's work here. Do NOT switch branches, do NOT create\n`
        + `  one, and do NOT run \`git worktree add\` yourself. Commits you make here\n`
        + `  ride the detached HEAD — the console preserves a tree holding work — so\n`
        + `  name every commit sha in your handoff, so an operator can land them.\n`
        + `- Work-state — the handoff, INDEX, \`.locks/\`, QA rows, gate approvals — does\n`
        + `  NOT live here. It belongs to the run's primary root:\n`
        + `      ${state.root}\n`
        + `  \`$DOCS_ROOT\` is already set to it, so every skill script writes there by\n`
        + `  itself and needs no flag from you. Commit those files IN THAT CHECKOUT if\n`
        + `  the skill's rules say to — never commit code there, and never copy the\n`
        + `  handoff into this worktree.`
      : runDir_
      ? `- Your cwd IS a console-managed worktree of this repository, already on\n`
        + `  \`${branch}\`:\n`
        + `      ${runDir_}\n`
        + `  Do all of this phase's work here and commit here. Do NOT switch branches\n`
        + `  in it, and do NOT run \`git worktree add\` yourself — you already have a\n`
        + `  checkout, and \`${branch}\` cannot be checked out twice. The console made\n`
        + `  this tree, keeps it for every phase of this run, and removes it when the\n`
        + `  run settles, so leave it in place.\n`
        + `- Work-state — the handoff, INDEX, \`.locks/\`, QA rows, gate approvals — does\n`
        + `  NOT live here. It belongs to the run's primary root:\n`
        + `      ${state.root}\n`
        + `  \`$DOCS_ROOT\` is already set to it, so every skill script writes there by\n`
        + `  itself and needs no flag from you. Commit those files IN THAT CHECKOUT if\n`
        + `  the skill's rules say to — never commit code there, and never copy the\n`
        + `  handoff into this worktree.`
      // 🔴 FIRST of the shared arms, above the neighbour CAUTION, because a
      // held branch beats every piece of advice that involves TAKING it — and
      // the CAUTION's advice is `git worktree add … ${branch}`, which is the
      // same request as `git checkout ${branch}` and refused for the same
      // reason. Below the CAUTION, one prompt told a session to worktree-add a
      // branch git would refuse AND, two bullets later, to commit on the branch
      // it was already on. When both are true the neighbour still matters, so
      // its warning rides along rather than being replaced.
      //
      // Deliberately says only what is TRUE OF ANY HOLDER. It used to claim the
      // tree was "console-managed" and "holds uncommitted work" — the case that
      // prompted it — but `heldElsewhere` asks about every worktree of the
      // repository, so the holder may be the operator's own checkout, and a
      // sentence that guesses wrong about it is worse than one that does not
      // guess.
      : heldAt
      ? `- \`${branch}\` is checked out in another working tree at\n`
        + `      ${heldAt}\n`
        + `  and git allows a branch only one, so it is NOT available in this checkout.\n`
        + `  Do NOT try to check \`${branch}\` out, and do NOT \`git worktree add\` it —\n`
        + `  those are the same request, and git refuses both.${overlaps.length
          ? `\n  A live session also shares a repository with this phase right now\n`
            + `  (${overlaps.map((h) => `${h.slug} P${h.phase ?? '?'} (${h.owner})`).join('; ')}), so do NOT switch\n`
            + `  branches in this checkout either: that would swap files under it mid-edit.`
          : ''}\n`
        + `  Work in this checkout on the branch that is already current and commit\n`
        + `  there, then say in your handoff that \`${branch}\` is held at that path, so\n`
        + `  an operator can land or discard what is in it.`
      // 🔴 This arm used to PRESCRIBE making a sibling worktree by hand.
      // It was well-meant and it was the source of the mess: nothing in the
      // console sweeps a session-made tree or branch (`pruneWorktrees` covers
      // only lane dirs and never deletes a branch), so every session that took
      // the advice left a permanent checkout behind — five under /private/tmp,
      // plus branches nobody could attribute. The console makes trees when the
      // plan asks for lanes; a session must not make its own. What is left is
      // the true half of the warning and a way OUT that costs nothing: declare
      // the block, name the lock, and let admission queue behind the holder.
      : worktree
      ? `- CAUTION — another live session shares a repository with this phase right now\n`
        + `  (${overlaps.map((h) => `${h.slug} P${h.phase ?? '?'} (${h.owner})`).join('; ')}), so you must NOT switch\n`
        + `  branches in the shared checkout: that would swap files under the other\n`
        + `  session mid-edit. Do NOT create a worktree either — nothing removes one\n`
        + `  afterwards, so it becomes permanent debris under somebody else's name.\n`
        + `  Work in this checkout, on the branch that is already current, and only in\n`
        + `  files this phase's scope names. If you genuinely cannot proceed without\n`
        + `  \`${branch}\`, do not take it — declare the block and stop:\n`
        + `      bash <scripts>/phase-outcome.sh ${state.slug} <N> blocked \\\n`
        + `        --reason "<what you need>" --watch lock:${state.slug}/<N>\n`
        + `  The console queues this phase behind the holder and resumes it when the\n`
        + `  scope frees, which is the same wait without the wreckage.`
        : `- In each scoped repository, BEFORE editing anything: if \`${branch}\` exists\n`
          + `  (locally or on the remote), check it out; otherwise create it from the\n`
          + `  repository's trunk — \`main\`, \`master\`, or whatever \`origin/HEAD\` names —\n`
          + `  and NOT from whatever this checkout happens to have out, which is often\n`
          + `  another plan's branch. Later phases of this run reuse it — leave it\n`
          + `  checked out when you finish.`;

    // A run launched OVER the plan's git lines (control-tower phase 11, #18)
    // tells the session the concrete thing to do with each; only a run that
    // recorded no override (started before the answer existed) still asks
    // for the discrepancy to be written down.
    const overridden = gitOverrideInstruction(state.gitStrategyOverride?.lines, branch, phase);
    const mismatch = overridden || (planNames
      ? `\n- Note: the plan's §Session budget names the branch \`${planNames}\`. This run\n`
        + `  was started with the console's new-branch strategy, which wins for sessions\n`
        + `  the console mints: use \`${branch}\`, and record the discrepancy in your\n`
        + `  handoff so the plan can be updated.`
      : '');

    const title = this.deps.planTitle?.(state.slug) ?? state.slug;
    const prBlock = pr ? `\n\n${prBlockText(branch, title)}` : '';
    // The phase's landing word, as the landing engine reads it — a detached
    // checkout owns no branch to land, so it is told nothing about one.
    const landingHold = !state.detachAt && asked.land === 'hold';
    const trunk = landingHold ? (await defaultBranchOf(state.root).catch(() => undefined)) ?? 'main' : 'main';
    // …and what the session does with the run branch under `hold` (N-19): a
    // session that commits on `branch` itself pushes it where the plan's
    // `permission.destructive` row allows that push, and never opens a pull
    // request. A lane's commits reach `branch` through the console's merge, and
    // a held branch is not this checkout's, so those two are told no PR alone.
    const commitsOnBranch = !laneDir && !(heldAt && !runDir_);
    const holdPush = !landingHold ? ''
      : !commitsOnBranch
        ? `- Open no pull request.\n`
        : asked.push
          ? `- Push \`${branch}\` with \`git push origin ${branch}\` after each commit — that\n`
            + `  one command, alone — and open no pull request.\n`
          : `- Do not push \`${branch}\`, and open no pull request: the plan's\n`
            + `  \`permission.destructive\` row does not allow \`git push origin ${branch}\`.\n`;

    this.record('phase.git-strategy', {
      mode: 'new-branch', branch, worktree, pr, land: asked.land, push: asked.push,
      // Which of the three checkout bullets the session actually got. Without
      // it the journal cannot answer "was this phase told it had a tree?" —
      // which is the first question of every isolation bug report.
      checkout: laneDir ? 'lane' : mirrorRepos.length ? 'mirror'
        : runDir_ ? (state.detachAt ? 'detached' : 'run') : 'shared',
    }, phase);

    return `\n\nGit strategy for this run — set by the operator in the console. For this run\n`
      + `it overrides whatever §Session budget says about branches:\n\n`
      + `- All work for this plan lands on ONE plan-wide branch: \`${branch}\`, in every\n`
      + `  repository in this phase's scope (${scope.join(', ')}).\n`
      + `${checkoutBullet}\n`
      + (runDir_ && !laneDir && state.detachAt
        // Same agreement rule as the branch-held case below: the cwd bullet
        // above says the tree owns no branch, so the commit order may not name
        // one. This covers the detached mirror too — every mount is detached.
        ? `- This checkout is DETACHED — there is no branch to commit to here. Commit\n`
          + `  only what the phase requires (the commits ride the detached HEAD and are\n`
          + `  preserved), do not push, and name every commit sha in your handoff.\n`
        : heldAt && !laneDir && !runDir_
        // 🔴 The two bullets have to agree. The honest one above says "commit
        // on the branch this checkout is already on"; this one said "Commit
        // only to `pe/<slug>`. Never commit to the default branch" — with the
        // root standing on `main`, and `pe/<slug>` held in a tree the session
        // was just told not to touch. A prompt that gives a session two
        // incompatible orders has told it nothing.
        ? `- Because \`${branch}\` is held elsewhere, commit on the branch this checkout\n`
          + `  is already on. Do not create another branch, and do not push. Say in your\n`
          + `  handoff where your commits landed, so they can be moved onto\n`
          + `  \`${branch}\` once the held tree is dealt with.\n`
        : `- Commit only to \`${branch}\`. Never commit to the default branch, never push\n`
          + `  the default branch, and do not create any other branch.\n`)
      // What becomes of the branch, said plainly (control-tower phase 112,
      // #184): a closing session on a hub wrote "the console lands it" into
      // its handoff under `hold`, and the work sat on a local branch nobody
      // landed. Under `hold` nothing does, and the run now parks until it has.
      + (landingHold
        ? `- Landing is \`hold\`: nothing moves \`${branch}\` onto \`${trunk}\` by itself —\n`
          + `  the console never merges a run branch into the trunk or pushes the trunk.\n`
          + `  The run finishes only once every repository's \`${branch}\` is held by\n`
          + `  \`origin/${trunk}\` (a \`git merge-tree\` proof); until then it parks\n`
          + `  \`unlanded\` with a merge errand. So never tell a reader that somebody will\n`
          + `  land it: say in your handoff what is not on the trunk yet.\n`
        : '')
      + holdPush
      + `- Handoff, INDEX and lock commits in the docs repository follow the skill's\n`
      + `  usual rules — do not invent a separate branch just for docs.${mismatch}${prBlock}\n`;
  }

  /**
   * What one phase runs as, resolved from the three places that may say.
   *
   * Order is deliberate and never rearranged: what the operator chose for THIS
   * ATTEMPT wins, then what they chose for this RUN, because both are more
   * recent and more specific than the plan; then the plan, because it is the
   * durable statement of what the phase needs; then the run's defaults.
   * `source` records which of the four answered, so the journal can explain a
   * surprising model rather than merely recording it.
   *
   * The attempt level is Retry-with-edits (`RetryOverride`), and it is the one
   * level that is SPENT: it exists only until the boarding it asked for starts.
   *
   * The ranking itself is `resolvePhaseChoice` (`shared/run-settings.js`), which
   * the launch form's per-phase table displays — one rule, so the form cannot
   * show one effort while the phase boards on another.
   */
  protected optionsFor(phase: number): PhaseOptions & { source: Record<string, string> } {
    const state = this.state!;
    const attempt = phaseRecord(state, phase).retryOverride?.options ?? {};
    const chosen = state.phaseOptions?.[String(phase)] ?? {};
    const plan = this.deps.phaseDefaults?.(state.slug, phase) ?? {};
    const source: Record<string, string> = {};
    // The paying account's own defaults (EI-21): asked only when nothing above them speaks.
    const account = this.deps.accountDefaults?.(state.accountId) ?? {};

    const pick = (key: 'model' | 'effort', fallback?: string): string | undefined => {
      // A run default the run never named is the shipped word, which the account's own outranks.
      const shipped = state.unnamed?.includes(key) && account[key] !== undefined;
      const resolved = resolvePhaseChoice({
        retry: attempt[key], run: chosen[key], plan: plan[key], fallback: shipped ? undefined : fallback, account: account[key],
      });
      if (resolved.source) source[key] = resolved.source;
      return resolved.value;
    };
    const permissionModeOf = (): string | undefined => {
      const resolved = resolvePermissionMode({
        retry: attempt.permissionMode, run: chosen.permissionMode,
        planPhase: plan.permissionMode, runDefault: state.permissionMode,
      });
      if (!resolved.source) return undefined;
      source.permissionMode = resolved.source;
      return resolved.value;
    };

    return {
      model: pick('model', state.model),
      effort: pick('effort', state.effort),
      // The list-valued fields take the attempt's answer WHOLE when it has one,
      // rather than merging: an operator narrowing this attempt to two tools
      // means those two, and a union with the run's list would quietly hand
      // back exactly what they were trying to take away. Absence still
      // inherits, so an override that names only a model changes only the
      // model.
      tools: attempt.tools ?? chosen.tools,
      // control-tower phase 11 (#34): six levels, not four — the attempt, the
      // run's per-phase choice, the plan's bullet, the plan's line, the run's
      // default, then `acceptEdits` (`resolvePermissionMode`). Undefined when
      // nothing spoke, so a run that never names a mode boards and journals
      // exactly as it always did and the CLI's default stands.
      permissionMode: permissionModeOf(),
      skills: attempt.skills ?? chosen.skills,
      skillsOff: attempt.skillsOff ?? chosen.skillsOff,
      mcpServers: attempt.mcpServers ?? chosen.mcpServers,
      mcpOff: attempt.mcpOff ?? chosen.mcpOff,
      // Passed through rather than resolved here: `mcpPolicyFor` consults the
      // plan BEFORE the run, which is the opposite of this function's
      // run-beats-plan rule, and folding it in would hide that reversal.
      mcpPolicy: attempt.mcpPolicy ?? chosen.mcpPolicy,
      // The kinds this phase's set adds (measured-console phase 27): the
      // attempt's list WHOLE when it has one, like the other lists.
      plugins: attempt.plugins ?? chosen.plugins,
      // Absence inherits the RUN's answer rather than defaulting to off, which
      // is why this stops at the phase levels — `ultracodeOn` is the one place
      // the run is consulted, so a reader never has to ask which of two
      // resolutions won.
      ultracode: attempt.ultracode ?? chosen.ultracode,
      source,
    };
  }

  /**
   * Every MCP server this phase runs with, deduped, first-seen order.
   *
   * Three contributors, and they compose rather than override: what the PLAN
   * says the phase needs (its §Session budget line plus its own `**MCP:**`
   * bullet, from the engine), what the operator chose for this RUN, and what
   * they chose for this PHASE. `mcpOff` drops only the run's — the plan's
   * statement is versioned and survives, because a phase that says it needs
   * Playwright is describing the work, not somebody's preference for one run.
   */
  /**
   * This phase's plugin set (measured-console phase 27, D5): the plan's kinds
   * for it and the run's per-phase choice, resolved by the service against
   * what the session loads. One phase's — never a union across phases — and
   * `undefined` when no kind is named or the service cannot say.
   */
  protected pluginSetFor(phase: number, chosen: PhaseOptions): PhasePluginSet | undefined {
    const state = this.state!;
    try {
      const set = this.deps.phasePlugins?.(state.slug, phase, chosen.plugins ?? [], chosen.permissionMode) ?? null;
      // The set exists when its kinds OR the plan's named skills resolved to
      // something (steady-console phase 31, N-17).
      return set && (set.kinds.length || set.named.length) ? set : undefined;
    } catch {
      return undefined;
    }
  }

  protected mcpFor(phase: number, chosen: PhaseOptions): string[] {
    const state = this.state!;
    const fromPlan = this.deps.planMcp?.(state.slug, phase) ?? [];
    const fromRun = chosen.mcpOff ? [] : (state.mcpServers ?? []);
    return [...new Set([...fromPlan, ...fromRun, ...(chosen.mcpServers ?? [])])].filter(Boolean);
  }
}

/**
 * The boot prompt's words for a phase a person boarded on an unverified parent
 * (steady-console phase 14, N-30): the parents whose §Verification verdict was
 * not in when the person boarded it, and still is not.
 */
export function unverifiedParentsBlock(record: Pick<PhaseRecord, 'boardedUnverified'>, owed: readonly number[]): string {
  const parents = (record.boardedUnverified ?? []).filter((p) => owed.includes(p));
  if (!parents.length) return '';
  const names = parents.map((p) => `phase ${p}`).join(', ');
  const one = parents.length === 1;
  return `\n\nBOARDED ON AN UNVERIFIED PARENT: ${names} handed off complete, but ${one ? 'its' : 'their'} §Verification `
    + `verdict is not in yet — a person boarded you before it. Build on what ${one ? 'it' : 'they'} committed; if `
    + `${one ? 'it comes' : 'one comes'} back red, say so in your handoff, and do not paper over a failure that is ${one ? 'its' : 'theirs'}.\n`;
}
