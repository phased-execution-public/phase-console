/**
 * `ServiceLive` — link 2 of the `Service` chain.
 *
 * One contiguous section of a class that outgrew one file. The chain is a
 * FILE boundary, not a design boundary: members keep their order, their
 * bodies and their single prototype, so `Service` behaves exactly as it did
 * when this was one declaration — including for the tests that reach its
 * private members. `protected` here means "another link uses it", nothing
 * more. Read the chain in order; `service.ts` holds the concrete class.
 */
import { basename, join } from 'node:path';
import { homedir, loadavg } from 'node:os';
import { existsSync, mkdirSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import { instanceId } from '../shared/instances.mjs';
import {
  BOOTED_AT, INSTANCE, INSTANCE_STATE_DIR, SKILL_DIR, STATE_DIR, agentEnabled, bootRev, checkRoot, distRev, rememberRoot, loadPrefs,
  savePrefs, serverIsStale, staticRoot,
  type Flags, type Prefs, type RootCheck,
} from './config.ts';
import {
  SessionRegistry, correlate, parseHookPayload,
  type RunLink, type SessionEventName, type SessionRecord, type SessionView,
} from './sessions/registry.ts';
import { hooksStatus, installHooks, uninstallHooks, type HooksStatus, type HooksWrite } from './hooks-install.ts';
import { REFUSAL_FIX, REFUSAL_REASON } from './runner/worktree.ts';
import { Store, handoffFor, lockFor, lockOnlySlugs, qaFor, readLock, type PlanRecord } from './store.ts';
import {
  ConvergeScheduler, convergePlan, HALT_DELAY_MS, type ConvergeDeps, type ConvergeReport, type ConvergeTrigger, convergeView, type ConvergeView } from './converge.ts';
import { planWrite, runWrite, WriteError } from './writes.ts';
import {
  DelegationEvents, delegatedRows, delegationReaches, foldDelegationEvents, readDelegations, type Delegation,
} from './gate-delegations.ts';
import {
  run, invalidate, engineQueue, readMemoryBlock, readQaMode, readSessionPlan, readLint, readGateStatus,
  readText, readBoardText, readNotes, type Board, type QaMode, type SessionPlan, type LintResult,
  type GateStatus,
} from './engine.ts';
import type { Note } from './parse/notes.ts';
import {
  composeFollowUp, isReviewVerdict, MAX_COMMENTS, phaseDiff, reviewHold,
  type CommentSide, type PhaseDiff, type ReviewRecord, type ReviewVerdict,
} from './review.ts';
import type { ReviewerFacts, ReviewerReport, ReviewerVerdictPolicy } from './reviewer.ts';
import { SearchIndex, type SearchResult } from './search.ts';
import { listSkills, type SkillInfo } from './skills.ts';
import { DocsWatcher } from './watch.ts';
import {
  degradedState, hasShutdownWork, onDegraded, requestRestart, requestShutdown, stopPlan, supervisor,
} from './lifecycle.ts';
import { log } from './log.ts';
import {
  CATEGORIES, Push, isPlanProgress, routeFor, sanitiseCategories, tagFor, type CategoryId,
} from './push/index.ts';
import { isCategory } from './push/catalogue.ts';
import {
  BUDGET_LABELS, BUDGET_WARN_PCT, budgetAmount, budgetArithmetic, budgetHeadline, isBudgetKind, type BudgetFact,
} from '../shared/budget-model.js';
import { Notifications, type NotificationQuery, type NotificationRecord } from './notifications.ts';
import {
  branchState, commitsInRange, repoInfo, lastCommit, commitsTouching,
  type BranchState, type GitRepoInfo, type GitFileInfo,
} from './git.ts';
import {
  composeLanding, landingFile, planWindow, readLanding,
  type LandingPacket, type LandingWindow,
} from './landing.ts';
import { findMemory, memoryIndexLines } from './memory.ts';
import {
  loadSizing, loadMcpSurcharge, indexGraph, routeLayout, analysePhases, criticalPath, remainingWork,
  resolveBudget, weightOf, type Sizing, type McpSizing, type PhaseAnalysis,
} from './analysis/graph.ts';
import { loadGateVocab, gateKindOf, type GateVocab, type GateKind } from './analysis/gates.ts';
import {
  planCost, rungsToday, spendSummary, type PlanCostView, type SpendRunView, type SpendView,
} from './analysis/spend.ts';
import {
  buildInbox, inboxIds, pruneAcks, readAcks, removeAck, writeAck,
  INBOX_ACKS_DIR, type InboxAck, type InboxFacts, type InboxView,
} from './inbox.ts';
import {
  LOCAL_WAIT_LABEL, STALL_ESCALATE_MS, STALL_SIGNAL_META, inboxItemId, parseInboxItemId,
} from '../shared/attention-model.js';
import { isLiveStatus } from '../shared/status-vocab.js';
import { waitSentence } from '../shared/status-model.js';
import { deriveEvidence } from '../shared/evidence-model.js';
import {
  DOCUMENT_PLAN_FIELDS, HANDOFF_PROSE_FIELDS, PROSE_PHASE_FIELDS, omit, summarizeRun, wants,
} from '../shared/projection.js';
import { mergeDecisions } from '../shared/decisions-model.js';
import { heldIdsCached } from './credentials-probe.ts';
import {
  planStats, portfolio, etaSamples, etaEvidence, etaFrom, rateFor, phaseEtaFor, healthIssues, isClosedStatus, splitRepos,
  dutyCycle, forecastFrom,
  type PlanStats, type Portfolio, type PlanContext, type EtaEstimate, type EtaSample,
  type PhaseEta, type RateReading, type Forecast,
} from './analysis/stats.ts';
import { landFor, mcpServersFor, pluginKindsFor, waitsOnFor, type Plan, type PhaseDetail, type PhaseRow, type PhaseSize } from './parse/plan.ts';
import {
  bootFloorLine, FORECAST_UNIT, forecastLine, forecastSessions, sessionsPerPhaseOf, shippedContextModel,
} from './analysis/sizing-model.ts';
import {
  Runner, applySettings, VERIFICATION_PARK_NOTE, MCP_PARK_NOTE,
  type AskResult, type RecoverMode, type RunSettingsPatch, type StartOptions,
} from './runner/runner.ts';
import { Scheduler, lockLapsed, type LockView } from './runner/scheduler.ts';
import { offeredModels } from './runner/models.ts';
import {
  continueMcpParkedRecord, mcpParkDueAt, DEFAULT_MCP_REQUIRE_TIMEOUT_MS, type McpContinueResult,
} from './runner/mcp-park.ts';
import {
  classifySituation, collectEvidence, summariseEvidence,
  type EvidenceDeps, type PhaseEvidence, type Situation,
} from './runner/situation.ts';
import {
  accountRung, errandFor, ladderCaps, nextRung, rungsFor, settleRung, type Rung,
} from './runner/ladder.ts';
import type { Actor, McpDegradation, PhaseRecord as RunPhaseRecord } from './runner/state.ts';
import { runSummaries } from './runner/run-index.ts';
import { asActor, pressActor, pressDoorOf } from './actor.ts';
import { isPersonDoor, type OwnerDoorMode, type PressDoor } from '../shared/door-model.js';
import { ownerDoorMode } from './owner/door.ts';
import { formatScope, scopeOfRow, scopesIntersect } from '../shared/scope.js';
import {
  KIND_PROFILE, NO_HANDOFF_AUTO_RE, VERIFICATION_AUTO_RE, isRecoveryClass, recoveryActionsFor,
} from '../shared/recovery-model.js';
import { environmentReport, type EnvIssue } from './env-doctor.ts';
import { Terminals, type SessionEvent, type SessionInfo, type SessionKind } from './terminal.ts';
import { Journal } from './runner/journal.ts';
import {
  FREEZE_ESCALATE_MS, escalatePersistedFreeze, freezeVerdict, type PersistedEscalation,
} from './runner/freeze.ts';
import type { LaneLiveness } from './runner/liveness.ts';
import { DEFAULT_WAIT_BUDGET, waitBudgetFrom, type WaitBudget } from './runner/wait-budget.ts';
import { dateOfRef, learnWorkflowTimeouts, waitTimeoutsCached } from './watch-refs.ts';
import { appendAck as appendRulingAck, ingestRulings, readRulings, rulingsFile, type Ruling } from './runner/rulings.ts';
import {
  autoResolveRun, childrenOf, latestRun, listRuns, loadRun, newRun, phaseRecord, pidAlive,
  reconcileRecordsAgainstBoard, resetForRetry, resolveRunsAgainst, saveRun,
  slugsNeedingBoard, runDir, waitReasonOf, IN_FLIGHT, PHASE_IN_FLIGHT, RESOLVABLE, isMcpPolicy, mcpReasonText,
  type BoardingBrief, type Errand, type McpPolicy, type PreflightWarning, type RungRecord, type RunState, type VerifySummary,
} from './runner/state.ts';
import {
  consumeOutcome, inboxOutcomePhase, outcomeFileFor, outcomeInboxDir, readOutcome, type PhaseOutcome,
} from './runner/outcome.ts';
import { readTranscript, transcriptFile, type TranscriptEntry } from './runner/transcript.ts';
import { extractCommands, resolveLead, unresolvableLeads, verifyPhase } from './runner/verify.ts';
import { loadVerifyEnv } from './runner/verify-env.ts';
import { checkAuth, checkAuthFor, forgetAuth, openLoginTerminal, openCommandTerminal, shellQuote, type AuthStatus } from './runner/auth.ts';
import { Accounts, DEFAULT_ACCOUNT_ID, profileConfigDir, type AccountView } from './accounts/index.ts';
import { Mcp, type McpServerView } from './mcp/index.ts';
import { portTranscript } from './accounts/transcripts.ts';
import { FULL_FLAGS, installDesktopLauncher, launcherPlan } from './launcher.ts';
import { accessLedger } from './api/access.ts';
import { wireFrame, type WireFrameDeps } from './api/wire-frames.ts';

/** How many runs' wire revisions are held (N-58) — far more runs than one console moves between restarts. */
const RUN_REVS_MAX = 4096;

/** This process's part of every page revision: a restart never answers at a revision a page holds from before it. */
const PROCESS_REV = randomBytes(6).toString('hex');

/** A page revision: a short, comparable name for a set of inputs. */
export function revisionOf(inputs: string): string {
  return createHash('sha256').update(inputs).digest('base64url').slice(0, 16);
}

/** Your turn's revision: the inbox's and the turn's own. */
export function turnRevOf(inboxRev: string, turnRevision: number): string {
  return revisionOf(`${inboxRev}|t${turnRevision}`);
}

/**
 * A session's hook line in a run's journal (`PreToolUse`, `SessionStart` …,
 * steady-console phase 43): about a third of what a live lane journals (the
 * hub, 2026-12-11), and nothing a person is asked about — a permission ask is
 * an `approval`, a session's coming and going a `sessions` beat. The runner's
 * own lines are dotted (`phase.*`) and keep moving the inbox.
 */
export function isHookLine(event: string, data: unknown): boolean {
  if (event !== 'run:journal') return false;
  const line = (data as { event?: unknown } | null | undefined)?.event;
  return typeof line === 'string' && /^[A-Z][A-Za-z]+$/.test(line);
}

/**
 * The runner's telemetry lines (steady-console phase 43, #652): what it writes
 * about a lane as it goes, none of it anything Your turn or the inbox shows.
 * On the hub, 2026-12-11 14:20–14:49Z, they were 3,669 of the 3,792 dotted
 * lines its run journals took in 30 minutes (`run.git-radar` 3,427 — the
 * radar's verdicts, which reach the inbox through `repo:radar`;
 * `phase.otel-hook` 150; `phase.resources` 62; `phase.lock-refreshed` 19;
 * `phase.hook` 11), so each moved the inbox's revision and cost every open
 * page a read. Every other dotted line still moves it.
 */
export const RUNNER_TELEMETRY_LINES: readonly string[] = Object.freeze([
  'run.git-radar', 'phase.resources', 'phase.lock-refreshed', 'phase.hook',
  // A verification's own bookkeeping (steady-console phase 17): the Docker
  // engine's probe, the pass going on past a red, a baseline line measured
  // again — read on the phase page, never an item of Your turn.
  'phase.verify-probe', 'phase.verify-continued', 'phase.verify-baseline-remeasured',
]);

/** Is this frame one of the runner's telemetry lines? */
export function isTelemetryLine(event: string, data: unknown): boolean {
  if (event !== 'run:journal' || !data || typeof data !== 'object') return false;
  const line = (data as { event?: unknown }).event;
  return typeof line === 'string' && RUNNER_TELEMETRY_LINES.includes(line);
}

/** An `accounts` frame that moved only today's tally (`emitAccounts('tally')`)? */
export function isTallyOnly(event: string, data: unknown): boolean {
  return event === 'accounts' && (data as { tally?: unknown } | null | undefined)?.tally === true;
}

/** Does this event move the inbox's input revision? */
export function movesInbox(event: string, data: unknown): boolean {
  if (!INBOX_SOURCES.some((prefix) => event.startsWith(prefix))) return false;
  return !INBOX_QUIET_EVENTS.includes(event) && !isHookLine(event, data) && !isTelemetryLine(event, data)
    && !isTallyOnly(event, data);
}

/** Does this event move the runs list's input revision? A run frame or the radar — not a partial, a digest or a hook line. */
export function movesRuns(event: string, data: unknown): boolean {
  if (!event.startsWith('run:') && !event.startsWith('repo:')) return false;
  return !INBOX_QUIET_EVENTS.includes(event) && !isHookLine(event, data);
}
import {
  RECOVERY_TITLES, recoveryKey,
  type RecoveryClass, type RecoveryFacts, type RecoveryRequest,
} from './recovery.ts';
import { buildAgentLaunch, phasedExecutionSkillId } from './agent.ts';
import {
  isVerdict, qaKey, type QaFacts, type QaRequest,
} from './qa-session.ts';
import {
  Approvals, classifyTool, matchedDenyRule, loadPolicy, loadPolicyFor, policyExtras, addPolicyRules,
  editPolicy, planPolicyPath, effectivePlanPolicyPath, notifyOutOfBand, carvedPolicy, suggestedRule,
  autoApproveFor, neverAutoApproves, hitsHidden, struckFor,
  parseRule, inertRules, HOOK_TOOLS, WRAPPERS_NOT_STRIPPED, type Approval,
  PERMISSION_PROFILES, PROFILE_LABELS, DEFAULT_PERMISSION_PROFILE,
  DEFAULT_DENY, DEFAULT_ASK, DEFAULT_ALLOW, POLICY_PATH,
  type Evidence, type PolicyScope, type PermissionProfile,
} from './runner/approvals.ts';
import {
  AUTO_GRANT_REASONS, ETA_POOL_MS, EVENT_BUFFER, HOOK_EVENTS_PER_MINUTE, HookPayloadError, HookRateError, INBOX_QUIET_EVENTS, INBOX_SOURCES, MAX_TIMER_MS, OUTCOME_INBOX_DEBOUNCE_MS, OUTCOME_INBOX_MAX_AGE_MS, PhaseClaimedError, RecoveryBusyError, UNSUPERVISED_WAIT_DEFAULT_MS, autoRecoveryClass, bucketLabel, describeExit, describeToolInput, effortOf, gitPorcelain, gitRead, lockView, modelAlias, phaseLive, ptyClaudeSessions, recoveryActions, recoveryOwner, seedSkills, situationOfHalt, titleOf, etaPhaseFacts, remainingFloors, type AutoRecoverResult, type Cached, type ControlResult, type DriveVehicle, type EtaPool, type EvidenceView, type LiveEvent, type LiveListener, type LockRelease, type PhaseDiagnosis, type PhaseLive, type PhaseLockView, type PhaseView, type PlanDetail, type PlanSizing, type PlanSummary, type QaOutcome, type RecoveryAction, type RouteView, blockedByView, qaHeldBy,
} from './service-core.ts';
import { factsFor, splitSituation } from '../shared/fact-map.js';
import type { Service } from './service.ts';
import { ServiceBase, trimOldest, NOTIFIED_CAP } from './service-base.ts';
import { parseQaRounds, type QaRoundRow } from './parse/folder.ts';
import { errandIsItem, errandTurnInput } from './turn/index.ts';
import { wallErrand } from './turn/fold.ts';
import { guardWall } from './turn/guard.ts';
import { isRunRequestOf, runActOf, runRequestTurnInput } from './turn/run-requests.ts';
import { RUN_ACT_META, type RunAct } from '../shared/verb-model.js';
import { G5_ERRAND_HOW } from '../shared/turn-model.js';
import { answeredByItem, grantedByItem, ruleFamilyOf, wallOfHookDenial } from './permissions/walls.ts';
import { callMatches, callSubject } from './permissions/grants.ts';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { haltedPushWords } from './turn/compose.ts';

/**
 * How long a board read that timed out stays this revision's cached answer
 * before the next read asks the engine again (#44). Long enough that a loaded
 * machine is not asked on every request, short enough that a page does not sit
 * on a stale board once the machine has recovered.
 */
export const BOARD_RETRY_MS = 60_000;

/**
 * How long a lint verdict that RAN and is red stays the answer with no file
 * changed (steady-console phase 4, #487): one converge period. A green verdict
 * keeps the revision; a red one is asked again after this, and Recover asks
 * again over a held red at once (`lint(slug, { fresh: true })`).
 */
export const RED_LINT_TTL_MS = 5 * 60_000;

export abstract class ServiceLive extends ServiceBase {
  /**
   * The phase record a declaration's errand is announced for — the LIVE
   * runner's own, while it holds that run, else the stored run's. The errand is
   * announced on the runner's event before the run reaches the disk, so a read
   * of the stored run alone still said `running` with nothing declared, and a
   * live run's request or wall raised no item (turn-by-turn phase 11, found by
   * the tower rehearsal's run-request trip).
   */
  protected declaredRecordOf(slug: string, runId: string, phase: number): RunPhaseRecord | undefined {
    const live = this.runners.get(slug)?.current();
    if (live && live.id === runId && live.phases[String(phase)]?.declared) return live.phases[String(phase)];
    if (!this.root?.ok) return undefined;
    const run = latestRun(this.root.path, slug, this.liveRunIds());
    return run && run.id === runId ? run.phases[String(phase)] : undefined;
  }

  /**
   * A `blocked --needs permission` declaration's item (control-tower phase
   * 135): G5 — the wall it cites among those recorded for its lane (the
   * console's own deny with a rule included) — raised through the one door,
   * whatever wall it was. False when nothing recorded a wall it names: the
   * declaration is refused (journalled), and its errand stands as before.
   */
  protected raiseDeclaredWall(slug: string, runId: string, phase: number): boolean {
    const record = this.declaredRecordOf(slug, runId, phase);
    if (!record) return false;
    const walls = [...(record.walls ?? [])];
    const denied = record.toolDenied;
    if (denied && denied.rule !== 'in-turn-wait' && !walls.some((wall) => wall.rule === denied.rule)) {
      walls.push(wallOfHookDenial(denied, denied.at));
    }
    const verdict = guardWall({ rule: record.declared?.rule ?? null, command: record.declared?.command ?? null }, walls);
    if (!verdict.ok) {
      log.warn('turn.guard-refused', { slug, phase, kind: 'permission', rule: verdict.rule, exit: verdict.exit, sentence: verdict.sentence, stage: 'ingest' });
      return false;
    }
    return this.raisePermissionItem({
      slug, runId, phase, ...(record.sessionId ? { sessionId: record.sessionId } : {}),
      wall: verdict.wall, need: record.declared?.reason ?? null,
    }) !== null;
  }

  /**
   * A run request's item (turn-by-turn phase 6, #286, §Architecture 5.1): ONE
   * approval per (run, act), every declaring phase a waiter on it — raised
   * through the one door for the first phase that asks, a waiter added for
   * each that asks again. Listed but never pushed when the supervisor will take
   * the act itself (`supervisorTakes`). False when the record names no run
   * act: the errand stands as it is.
   */
  protected raiseRunRequest(slug: string, runId: string, phase: number): boolean {
    const record = this.declaredRecordOf(slug, runId, phase);
    const act = runActOf(record?.declared);
    if (!record || !act) return false;
    const ledger = this.humanStepsNow();
    const open = ledger.open().find((step) => isRunRequestOf(step) === act && step.slug === slug && step.runId === runId);
    if (open) {
      if (Number(open.phase) !== phase) {
        ledger.addWaiter(open.id, { slug, phase, runId, ...(record.sessionId ? { sessionId: record.sessionId } : {}) });
        log.info('turn.waiter-added', { id: open.id, kind: open.kind, slug, phase });
      }
      return true;
    }
    const meta = RUN_ACT_META[act];
    const raised = this.raiseTurn(
      runRequestTurnInput({ slug, phase, runId, ...(record.sessionId ? { sessionId: record.sessionId } : {}) },
        act, record.declared?.reason ?? null, record.declared?.compat === true),
      {
        quiet: this.supervisorTakes(slug, act),
        message: { title: `${slug} · ${meta.title}`, body: `Phase ${phase} asked the run for it. ${meta.ifApproved}`.slice(0, 200) },
      },
    );
    return Boolean(raised && !('refused' in raised));
  }

  /**
   * Will the supervisor take this run act itself, now (Pro)? The Free console
   * has none, so every run request is a person's ONE approval.
   */
  protected supervisorTakes(_slug: string, _act: RunAct): boolean {
    return false;
  }

  /** A released lock's phase stops fencing its scope — `ServiceRuns.noteFenceReleased`. */
  protected abstract noteFenceReleased(slug: string, phase: number): void;

  /**
   * The attention inbox's input revision (control-tower phase 56, #75): moved
   * by every event that can change the inbox (`INBOX_SOURCES`), by an ack, and
   * by a gate answer landing. `Service.attention` memoises on it.
   */
  protected inboxRevision = 0;
  /** True only while the debounced tick emits — see `nudgeInbox`. */
  private inboxEcho = false;
  /** The runs list's input revision: every run frame but a partial or a hook line, the radar, an inbox write. */
  protected runsRevision = 0;
  /** Boards read since start: a plan list built while one was being read is rebuilt once it lands (#684). */
  protected boardsLanded = 0;

  /** What the inbox is a function of, shapes aside — one comparable string. */
  protected inboxInputs(): string {
    const plans = (this.store?.list() ?? []).map((record) => `${record.slug}@${record.revision}`).join(',');
    return `g${this.generation}|r${this.inboxRevision}|${plans}`;
  }

  /**
   * The revisions a page read of the inbox and of Your turn would answer at
   * now, named without building anything — what `x-phase-console-rev` and the
   * stream's `inbox` and `turn` frames carry (#652 item 5). A process's own:
   * a restart starts every revision again, so a page never matches across one.
   */
  pageRevs(): { inbox: string; turn: string } {
    const inbox = revisionOf(`${PROCESS_REV}|${this.inboxInputs()}`);
    return { inbox, turn: turnRevOf(inbox, this.turnRevision) };
  }

  /** Move the input revisions an event moves — before its frame is written. */
  private moveRevisions(event: string, data: unknown): void {
    // `??=`-safe: an emit from a base constructor runs before these fields exist.
    if (event === 'inbox') {
      // A direct `inbox` event — an ack, an issue draft, a gate answer landing
      // — says the inbox changed. The debounced tick is only the echo of a
      // source event that has already moved the revision.
      if (!this.inboxEcho) {
        this.inboxRevision++;
        this.runsRevision = (this.runsRevision ?? 0) + 1;
      }
      return;
    }
    if (event === 'turn') {
      this.turnRevision = (this.turnRevision ?? 0) + 1;
      return;
    }
    if (movesRuns(event, data)) this.runsRevision = (this.runsRevision ?? 0) + 1;
    if (movesInbox(event, data)) this.inboxRevision++;
  }

  /* ---------------------------------------------------------------- *
   * Live updates
   * ---------------------------------------------------------------- */

  onEvent(listener: LiveListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Events a reconnecting client missed. Browsers resend `Last-Event-ID`
   * automatically, so a dropped SSE connection no longer loses updates — which
   * stops mattering only as long as nothing important flows through here, and
   * run progress will.
   */
  eventsSince(id: number): LiveEvent[] {
    return this.eventLog.filter((entry) => entry.id > id);
  }

  /** The run's live lanes — `ServiceRuns.runLiveness`, which a run frame's summary reads. */
  abstract runLiveness(slug: string, state: RunState | null): LaneLiveness[];

  /**
   * Each run's wire revision (steady-console phase 7, N-58): moved by every
   * `run:run` and `run:state` it emits, newest-touched last, and bounded — a
   * run past the bound starts again at 1, which no reader compares across.
   */
  private runRevs = new Map<string, number>();
  private nextRunRev(runId: string): number {
    // `??=`: an emit from a base constructor runs before this field exists.
    const revs = (this.runRevs ??= new Map());
    const rev = (revs.get(runId) ?? 0) + 1;
    revs.delete(runId);
    revs.set(runId, rev);
    if (revs.size > RUN_REVS_MAX) revs.delete(revs.keys().next().value!);
    return rev;
  }

  emit(event: string, data: unknown): void {
    const id = ++this.eventCursor;
    // The revisions move BEFORE the frame is written (steady-console phase 43,
    // #652 item 5): a page's `inbox` and `turn` ticks carry the revision a read
    // would answer at, so a tick whose revision the page already holds costs
    // no request at all — and an ack's own tick must name the revision it made.
    this.moveRevisions(event, data);
    if ((event === 'inbox' || event === 'turn') && data && typeof data === 'object' && !('rev' in data)) {
      data = { ...(data as Record<string, unknown>), rev: this.pageRevs() };
    }
    // What a stream writes (N-58): a run frame is its summary and a revision,
    // and the log keeps THAT, never the record by reference — a replay of 200
    // events once held up to 200 whole records. Listeners in this process
    // still receive the record itself; the wire form rides fourth.
    const deps: WireFrameDeps = {
      rev: (runId) => this.nextRunRev(runId),
      liveness: (slug, state) => this.runLiveness(slug, state),
      boardDone: (slug) => this.heldBoardDone(slug),
    };
    const wire = wireFrame(event, data, deps);
    this.eventLog.push({ id, event, data: wire });
    if (this.eventLog.length > EVENT_BUFFER) this.eventLog.shift();
    for (const listener of this.listeners) {
      try { listener(event, data, id, wire); } catch { /* a dead client must not stop the others */ }
    }
    this.nudgeInbox(event, data);
    // A run that reads resolved has its trees swept now, not at the next boot (#333).
    if (event === 'run:state') this.noteRunResolved((data as { state?: RunState } | null)?.state);
  }

  /**
   * Tell the client its attention inbox may have changed — at most once a beat.
   *
   * The inbox is computed on read from a dozen sources, so it has no single
   * event of its own: an approval, a park, a lock, a sign-in and a health
   * flip all change it. Rather than teach each of them, anything that could
   * change it schedules ONE `inbox` tick, which the client answers with a
   * single fetch. Debounced because a boarding run emits a burst and an inbox
   * that refetched per event would be the noisiest thing on the wire.
   */
  private nudgeInbox(event: string, data: unknown): void {
    // A direct `inbox` event moved its revision in `moveRevisions`; a `turn`
    // event is its own tick.
    if (event === 'inbox' || event === 'turn') return;
    if (!movesInbox(event, data)) return;
    // The inbox's input revision moved at once (`moveRevisions`) — the memo in
    // `attention()` is keyed on it (#75) — while the client's refetch tick
    // below stays debounced.
    if (this.inboxTimer) return;
    this.inboxTimer = setTimeout(() => {
      this.inboxTimer = null;
      this.inboxEcho = true;
      try { this.emit('inbox', { at: new Date().toISOString() }); } finally { this.inboxEcho = false; }
    }, 400);
    this.inboxTimer.unref?.();
  }

  /**
   * Tell the page to read its inbox again WITHOUT saying the inbox changed
   * (#681): a rebuild that has just landed is the current one, so its revision
   * stays — the same echo the debounced tick above sends.
   */
  protected tellInbox(): void {
    this.inboxEcho = true;
    try { this.emit('inbox', { at: new Date().toISOString() }); } finally { this.inboxEcho = false; }
  }

  /**
   * Everything the runner emits, plus the two moments worth waking someone for.
   *
   * A run that halts at 2am and a run that finishes are the only states where
   * nothing further happens until a person acts, so they are the only ones that
   * earn an out-of-band notification. Announcing every phase would train the
   * habit of ignoring them, which costs exactly the halt that mattered.
   */
  protected onRunnerEvent(event: string, data: unknown): void {
    this.emit(event, data);
    // A phase reaching done, or re-opened, is a board transition: every watch
    // ref naming it is asked NOW, not on its cadence (control-tower phase 88,
    // #129 — P50 would have noticed P43's completion 3 h 20 min late).
    const moved = data as { slug?: string; phase?: number; status?: string; event?: string } | undefined;
    if (moved?.slug && typeof moved.phase === 'number'
      && ((event === 'run:phase' && moved.status === 'done')
        || (event === 'run:journal' && (moved.event === 'phase.reopened' || moved.event === 'phase.verification-failed')))) {
      this.watchClock.boardMoved(moved.slug, moved.phase);
    }
    // A declaration was just parked (`phase.waiting`): its refs get their first
    // STORED reading on a pass fired now, not when the timer next wakes
    // (one-pool phase 23, #337 #303).
    if (event === 'run:journal' && moved?.event === 'phase.waiting') this.watchClock.poke();
    if (event === 'run:phase') {
      // A `require` MCP park starts its clock here — the service owns the
      // timer because only the service can restart a run the park stopped.
      const parked = data as { slug?: string; runId?: string; phase?: number; mcpPark?: { at: string } } | undefined;
      if (parked?.slug && parked.runId && typeof parked.phase === 'number' && parked.mcpPark?.at) {
        const due = mcpParkDueAt(
          { status: 'parked', mcpPark: { at: parked.mcpPark.at, degraded: [] } } as never,
          this.mcpRequireTimeoutMs(),
        );
        if (due !== null) this.armMcpRequireTimer(parked.slug, parked.phase, due);
      }
      this.announcePhase(data);
      // `parkWithErrand` puts the errand on this same event; announcing here
      // rather than at the park keeps the one dedupe in one place.
      this.announceErrand(data);
      // `maybeQaVerdict` exiting with the verdict still owed rides the same
      // event — the one arise-moment a LIVE run has (stopped runs reach the
      // channel through the healer's errand).
      this.announceQaHold(data);
      // Second of the three ways a stall stops being true: the phase it was
      // about is over. A lane that stalled and then FINISHED never emits a
      // liveness clear — the ticker stops with the lane — so without this the
      // card would outlive its own subject.
      const ended = data as { slug?: string; runId?: string; phase?: number; status?: string } | undefined;
      // `PHASE_IN_FLIGHT` is the owner of "this phase still has a loop behind
      // it" — read, never re-derived: a second list of running statuses is the
      // shape that lets two readers disagree.
      if (ended?.slug && typeof ended.phase === 'number' && ended.status
        && !PHASE_IN_FLIGHT.includes(ended.status as never)) {
        this.retractStall(
          { runId: ended.runId, slug: ended.slug, phase: ended.phase },
          `phase ${ended.phase} ended (${ended.status})`,
        );
      }
      return;
    }
    if (event === 'run:budget') { this.announceBudget(data); return; }
    if (event === 'run:liveness') { this.announceStall(data); return; }
    if (event === 'run:watchdog') { this.announceWatchdog(data); return; }
    if (event !== 'run:run') return;

    const state = (data as { state?: RunState } | undefined)?.state;
    if (!state) return;
    // A halt that DISSOLVED retracts its urgent card. Reconcile closing the
    // records, a continue, a recovery — whatever moved the run past the halt
    // makes the earlier "halted" notification stale, and 5 of 9 real urgent
    // halts were superseded within 60 seconds. Before the dedupe check on
    // purpose: the retraction must fire exactly when the status changes.
    // `interrupted` rides the `halted` category (below) and so must be retracted
    // by the same rule — the memory holds the STATUS, so both spellings count.
    const said = this.notifiedRun.get(state.id);
    if (!state.halt && (said === 'halted' || said === 'interrupted')) {
      this.retractHalt(state, 'the board moved past the halt', { push: false });
    }
    // Third of the three: the run settled. Whatever a lane was doing when it
    // went quiet, it is not doing it now — and a stall card that outlives its
    // run is exactly how the inbox came to hold 26 of them and release none.
    if (!isLiveStatus(state.status)) {
      this.retractStall({ runId: state.id, slug: state.slug }, `the run ${state.status}`);
    }
    // A stop is also the convergence trigger — a pass a minute out, decided
    // entirely by the loop when it runs: the run may have been continued,
    // fixed by hand or opted out by then. Every stopped shape, not only the
    // halted and verification-parked ones — the loop reads the situation and
    // leaves alone what it must (an operator's stop, a resolved run).
    if (state.status === 'halted' || state.status === 'parked' || state.status === 'interrupted') {
      this.scheduleAutoRecover(state.slug);
    }
    // The wait clock is BOOKKEEPING, not an announcement, so it is armed
    // before the dedupe below and on every waiting emit. It used to live
    // inside the `waiting` case: a run announced `waiting` at its FIRST park
    // kept that status when a SECOND park moved `waitUntil`, the dedupe
    // returned early, and the new clock was never armed — run 258e1cc7 then
    // slept past its own 02:53Z clock until a person pressed Recheck at
    // 06:52Z. `armLimitResume` is a no-op when the clock is already armed.
    if (state.status === 'waiting' && state.waitUntil) this.armLimitResume(state.slug, state);
    // A run paused on a usage window resumes from its clock too (`resumeLimitPaused`), and a
    // re-read moves that clock (measured-console phase 24, #388): armed again on every emit.
    else if (state.status === 'paused' && state.waitReason === 'usage-limit' && !state.pause && state.waitUntil) {
      this.armLimitResume(state.slug, state);
    }
    // Dedupe on the run *and* its status. Keying on the run alone — which this
    // did — meant a run announced once as parked could later halt, or finish,
    // in silence.
    // Per RUN, not one slot for the console. With two runs live, a single slot
    // makes each announcement erase the other's memory of itself — so the same
    // halt is announced again on the next event, and again, for as long as its
    // neighbour keeps persisting.
    if (this.notifiedRun.get(state.id) === state.status) return;

    const push = (category: 'halted' | 'parked' | 'finished', title: string, body: string) => {
      this.notifiedRun.set(state.id, state.status);
      // Tagged by CATEGORY, not by status: `interrupted` rides `halted`, and
      // the corrective in `retractHalt` rides the halted tag — a status-keyed
      // tag left an interrupted run's urgent card with no card to replace it,
      // and a second, quiet "resolved" card beside it forever.
      this.announce(category, {
        title, body, tag: tagFor('run', state.id, category),
      }, { slug: state.slug, runId: state.id });
    };

    switch (state.status) {
      case 'halted': {
        // The composer's words — a reached spend cap's are the card's and the bell's (one-pool phase 11).
        const said = haltedPushWords(state.slug, state.halt);
        push('halted', said.title, said.body);
        break;
      }
      case 'interrupted':
        // Nothing is driving it and nothing said why — the failure mode that
        // otherwise looks exactly like a run still working.
        push('halted', `${state.slug} interrupted`, 'nothing is driving this run any more');
        break;
      case 'parked':
        push('parked', `${state.slug} parked`, state.halt?.reason ?? 'every remaining phase needs a person');
        break;
      case 'waiting': {
        const parked = waitReasonOf(state) === 'external';
        // What it waits on and when it resumes, in the words the Runs list
        // uses (control-tower phase 88, #148): the watch ref or the park's
        // reason, and the clock. The stored reason is the fallback.
        push('parked', `${state.slug} is waiting`,
          waitSentence(state as Parameters<typeof waitSentence>[0]) ?? (parked
            ? state.finishedReason ?? 'waiting on external work; resumes on its own'
            // The runner writes "usage limit — resets <time>" here; saying
            // when is the whole of what the operator wants from this card.
            : state.finishedReason ?? 'asleep until a usage window reopens'));
        // The resume clock is armed ABOVE the dedupe, not here — an arm that
        // rides an announcement is silenced with it.
        break;
      }
      case 'finished': {
        const done = Object.values(state.phases).filter((p) => p.status === 'done').length;
        push('finished', `${state.slug} finished`,
          `${done} phase(s) done · $${state.spentUsd.toFixed(2)} spent`);
        break;
      }
      default:
        break;
    }
  }

  /**
   * A halt the SERVICE wrote on a stored run, with no runner to emit it — the
   * identity park of a run no loop drives (steady-console phase 5, N-1, N-35):
   * the page is told, and the halt is announced exactly as a runner's is,
   * once per run and status (`notifiedRun`), in the composer's words.
   */
  protected announceStoredHalt(state: RunState): void {
    this.emit('run:state', { state });
    if (state.status !== 'halted' || this.notifiedRun.get(state.id) === state.status) return;
    this.notifiedRun.set(state.id, state.status);
    const said = haltedPushWords(state.slug, state.halt);
    this.announce('halted', {
      title: said.title, body: said.body, tag: tagFor('run', state.id, 'halted'),
    }, { slug: state.slug, runId: state.id });
  }

  /**
   * Stand a stale "halted" notification down: its subject dissolved.
   *
   * The inbox half annotates (`resolved` + read) — never deletes. The push
   * half sends ONE quiet corrective riding the SAME tag, so the service
   * worker replaces the displayed alarm and an undelivered pending push is
   * superseded by web-push topic — and only when a changed record is younger
   * than 30 minutes (older history must not buzz anew). No new inbox record:
   * a correction annotates, it does not add. `notifiedRun` is cleared so the
   * next REAL halt announces fresh.
   */
  protected retractHalt(state: RunState, reason: string, opts: { push: boolean }): void {
    const changed = this.notifications.resolveWhere({ runId: state.id, category: 'halted' }, reason);
    this.notifiedRun.delete(state.id);
    if (!changed.length) return;
    for (const record of changed) this.emit('notification', record);
    const young = changed.some((record) => Date.now() - Date.parse(record.at) < 30 * 60_000);
    if (opts.push && young) {
      this.push.announce('halted', {
        title: `${state.slug}: resolved on its own`,
        body: reason,
        tag: tagFor('run', state.id, 'halted'),
        url: routeFor('halted', { slug: state.slug }),
        // `replace`: this rides the alarm's own tag ON PURPOSE — without it the
        // 5-second same-tag dedupe reads a fast resolve as a re-render and
        // swallows the all-clear, leaving the stale alarm on the lock screen.
      }, Date.now(), undefined, { urgent: false, replace: true });
    }
    log.info('run.halt-retracted', { slug: state.slug, runId: state.id, reason, records: changed.length });
  }

  /**
   * Each phase as it lands — and the one that lands on a question.
   *
   * `awaiting-verification` reached neither announcer before: `announcePhase`
   * returned early on anything but `done|failed`, and `announceRun` only ever
   * looks at the run. So the single state where a phase has done its work and
   * stopped dead on a check nobody but a person can make was the one state that
   * told nobody. It is not a failure and not a success, so it gets its own
   * category rather than being smuggled into either.
   */
  /**
   * The one ask for a person the ladder leaves behind, pushed once.
   *
   * This is the gap the 2.3.0 ladder shipped with: a phase would exhaust its
   * rungs, park with a perfectly good `Errand {need, how, tried}`, and the
   * operator would find out by opening the console. The errand was written to
   * the record, journalled and rendered — and never pushed. A ladder whose
   * whole promise is "a person is asked once, with an errand" has to do the
   * asking.
   *
   * `needs-you` and not `phase`: this is not progress, it is a request. The
   * category is the one an operator keeps on when they have turned the rest
   * off.
   */
  protected announceErrand(data: unknown): void {
    const event = data as {
      slug?: string; runId?: string; phase?: number;
      /** The errand settles an item already proven (control-tower phase 132) — announce it, raise nothing. */
      settled?: boolean;
      errand?: {
        at?: string; need?: string; how?: string; tried?: string[]; situation?: string; budget?: BudgetFact; upcoming?: boolean;
        stepId?: string;
      };
    } | undefined;
    const { slug, runId, phase, errand } = event ?? {};
    // An act not due yet summons nobody (control-tower phase 121, #182): its
    // ONE push is the step's own, when its due-when ref lands.
    if (errand?.upcoming) return;
    // One turn, one announcer (control-tower phase 132, #209): an errand that
    // IS an item — the step a session declared, a preflight's credential — was
    // announced by that item's own push, once, under the item's tag.
    if (errand?.stepId) return;
    // An errand a BUDGET wrote (a ladder cap, a spent wait) is announced as the
    // budget it is (control-tower phase 14, #40), under `budget` and through the
    // one dedupe, never as a second, mismatched needs-you card beside it.
    if (slug && errand?.budget) {
      this.announceBudget({ slug, runId, phase: phase ?? null, state: 'spent', fact: errand.budget });
      return;
    }
    // A RUN-level errand carries no phase — converge writes one for a stop that
    // belongs to no single phase, and `ConvergeDeps.announceErrand` types the
    // parameter `number | null` precisely to allow it. This guard read `typeof
    // phase !== 'number'` and dropped every one of them on the floor: the ask
    // was stored on the run and rendered on the run page, and never pushed. The
    // whole point of an errand is that it reaches somebody who is not looking.
    if (!slug || !errand?.need) return;
    if (phase != null && typeof phase !== 'number') return;

    const key = `${runId ?? slug}:${phase ?? 'run'}:${errand.at ?? ''}`;
    if (this.notifiedErrand.has(key)) return;
    this.notifiedErrand.add(key);
    // The set is per-process and unbounded only in theory; a console that ran
    // long enough to matter has restarted for other reasons first. Trimmed all
    // the same, oldest-first, so a very long-lived instance cannot grow it.
    if (this.notifiedErrand.size > 500) {
      const oldest = this.notifiedErrand.values().next().value;
      if (oldest) this.notifiedErrand.delete(oldest);
    }

    const title = phase != null ? this.store?.get(slug)?.plan?.phases[phase]?.title : undefined;
    // A person errand IS an `operator-act` item (§Architecture 19): raised
    // through the one door, it is announced ONCE — in the errand's own words,
    // under the item's tag — and answered by *I've done this — check* on it.
    // A second announcement of the same errand is the same item, unpushed.
    // A permission errand IS the permission item its lane's recorded wall
    // raises (control-tower phase 135, #212) — the session's declaration held
    // to G5 — announced ONCE as that item. Nothing recorded: the errand below.
    // A run request (turn-by-turn phase 6) IS the one approval per run and act.
    if (runId && phase != null && !event?.settled && errand.situation === 'blocked-declared:run'
      && this.raiseRunRequest(slug, runId, phase)) return;
    if (runId && phase != null && !event?.settled && errand.situation && wallErrand(errand.situation)) {
      if (this.raiseDeclaredWall(slug, runId, phase)) return;
      // G5 refused it (turn-by-turn phase 6, the honest path): no item was
      // raised, so the push must not say Your turn holds one.
      errand.how = G5_ERRAND_HOW;
    }
    if (runId && phase != null && !event?.settled && errand.situation && errandIsItem(errand.situation)) {
      const raised = this.raiseTurn(
        errandTurnInput({ slug, phase, runId }, { situation: errand.situation, need: errand.need, ...(errand.how ? { how: errand.how } : {}) }),
        {
          message: {
            title: `${slug} · phase ${phase} needs you`,
            body: errand.need.slice(0, 200),
            ...(errand.how ? { detail: `${errand.how}${title ? ` — ${title}` : ''}`.slice(0, 400) } : {}),
          },
        },
      );
      if (raised && !('refused' in raised)) return;
    }
    // WHICH channel, from the fact map rather than from here. A `gated-manual`
    // errand is a gate: it waits on a decision, nothing is spending while it
    // waits, and the door is one button on the phase page — so it announces on
    // the `gate` category, which an operator can keep on separately from the
    // urgent one. Everything else keeps `needs-you`, which is the category
    // somebody keeps on when they have turned the rest off. A situation whose
    // mapped category is null (a live session, a superseded record) is not an
    // errand and never reaches here.
    const mapped = errand.situation ? factsFor(...splitSituation(errand.situation)) : null;
    // The fact map's word is honoured whenever it is a category: `qa-failed`
    // announces on `qa`, a resource wall on `limits`, a broken plan on
    // `health`, a red verification on `halted`. It used to honour `gate` alone
    // and rewrite the other five to `needs-you` — so an operator who kept `qa`
    // on and muted `needs-you`, the catalogue's own advice, heard nothing.
    const category: CategoryId = isCategory(mapped?.pushCategory) ? mapped.pushCategory : 'needs-you';
    // A gate's card is the SAME card the live runner raised when the phase
    // gated (`announcePhase`): same category, same tag, same Approve button —
    // the errand replaces it rather than standing a second, buttonless copy
    // beside it. Every other ask names its situation in the tag, so two
    // different asks about one phase are two cards rather than one silent
    // replacement.
    const gate = category === 'gate' && phase != null;
    this.announce(category, {
      title: phase != null ? `${slug} · phase ${phase} needs you` : `${slug} needs you`,
      body: errand.need.slice(0, 200),
      // The how is the actionable half; a push that says only "it is stuck"
      // makes the operator open the console to learn what to do.
      ...(errand.how ? { detail: `${errand.how}${title ? ` — ${title}` : ''}`.slice(0, 400) } : {}),
      tag: gate ? tagFor('gate', slug, phase) : tagFor(category, slug, phase, errand.situation),
    }, {
      slug,
      ...(phase != null ? { phase } : {}),
      ...(runId ? { runId } : {}),
      ...(gate ? { answer: { item: inboxItemId({ kind: 'gate', slug, phase }), verbs: ['approve'] } } : {}),
    });
  }

  /**
   * A budget at its warning line, or spent (control-tower phase 14, #40).
   *
   * Every budget the console keeps could stop a run and none of them said so:
   * a spent wait budget parked under a card describing CI, a spent run budget
   * halted under the generic "Run halted", and the operator learned which
   * budget from a paragraph in the phase record. This is the one announcer for
   * all five, fed by the runner's `budget` event, by an errand carrying a
   * `BudgetFact`, and by the two service paths that park a stored run (the
   * unsupervised inbox and the boot's overdue ruling).
   *
   * The body is the budget's headline — which budget, then the arithmetic —
   * so the lock screen says what the card says. Once per spend (the fact's
   * stamp) and once per warning key (the attempt and the limit), so a raise
   * that moves the limit is warned about again and nothing else is.
   */
  protected announceBudget(data: unknown): void {
    const event = data as {
      slug?: string; runId?: string; phase?: number | null; state?: string; key?: string; crossesAt?: string;
      fact?: BudgetFact;
    } | undefined;
    const fact = event?.fact;
    if (!event?.slug || !fact || !isBudgetKind(fact.budget)) return;
    const state: 'approaching' | 'spent' = event.state === 'approaching' ? 'approaching' : 'spent';
    const phase = typeof event.phase === 'number' ? event.phase : typeof fact.phase === 'number' ? fact.phase : null;
    const key = `${event.runId ?? event.slug}:${phase ?? 'run'}:${fact.budget}:${state}:`
      + (state === 'approaching' ? event.key ?? String(fact.limit) : fact.at);
    if (this.notifiedBudget.has(key)) return;
    this.notifiedBudget.add(key);
    if (this.notifiedBudget.size > 500) {
      const oldest = this.notifiedBudget.values().next().value;
      if (oldest) this.notifiedBudget.delete(oldest);
    }
    const label = BUDGET_LABELS[fact.budget];
    const crosses = state === 'approaching' && event.crossesAt && Date.parse(event.crossesAt) > Date.now()
      ? event.crossesAt : null;
    const body = crosses
      ? `${label[0].toUpperCase()}${label.slice(1)} reaches ${BUDGET_WARN_PCT}% at ${crosses.slice(11, 16)} UTC — `
        + budgetArithmetic(fact)
      : budgetHeadline(fact, state);
    const went = fact.spentOn.slice(0, 3)
      .map((s) => (typeof s.amount === 'number' ? `${s.what} ${budgetAmount(fact.budget, s.amount, fact.unit)}` : s.what))
      .join(', ');
    const raise = fact.budget === 'streak'
      ? 'Clear the streak on the run page to go on.'
      : fact.budget === 'wait'
        ? 'Raise it on the run page — +30m, +60m or any amount — and the phase retries in the same press.'
        : 'Raise it on the run page and the work retries in the same press.';
    this.announce('budget', {
      title: `${event.slug}${phase != null ? ` · phase ${phase}` : ''} · ${label} `
        + (state === 'spent' ? (fact.budget === 'streak' ? 'reached' : 'spent') : `at ${BUDGET_WARN_PCT}%`),
      body: body.slice(0, 200),
      detail: `${went ? `Spent on ${went}. ` : ''}${raise}`.slice(0, 400),
      tag: tagFor('budget', event.slug, phase ?? 'run', fact.budget),
    }, {
      slug: event.slug,
      ...(phase != null ? { phase } : {}),
      ...(event.runId ? { runId: event.runId } : {}),
    });
  }

  /**
   * A QA hold arising on a LIVE run: the finish dispatcher (`maybeQaVerdict`)
   * exited with the phase's verdict still owed, so the pending row now holds
   * every dependent and nothing records a verdict by itself. Announced once
   * per (slug, phase, verdict); a closed plan claims nothing about progress,
   * so it is silenced the same way the inbox's qa rows are.
   */
  protected announceQaHold(data: unknown): void {
    const event = data as { slug?: string; runId?: string; phase?: number; qaVerdict?: string } | undefined;
    const { slug, runId, phase, qaVerdict } = event ?? {};
    if (!slug || typeof phase !== 'number' || !qaVerdict) return;
    // `fail` is the catalogue's other half ("or QA recorded a fail") and had no
    // announcer at all: the category's urgent switch guarded a card that was
    // never sent.
    if (qaVerdict !== 'pending' && qaVerdict !== 'none' && qaVerdict !== 'fail') return;
    if (this.isClosedPlan(slug)) return;

    const key = `${slug}:${phase}:${qaVerdict}`;
    if (this.notifiedQaHold.has(key)) return;
    this.notifiedQaHold.add(key);
    if (this.notifiedQaHold.size > 500) {
      const oldest = this.notifiedQaHold.values().next().value;
      if (oldest) this.notifiedQaHold.delete(oldest);
    }

    const failed = qaVerdict === 'fail';
    this.announce('qa', {
      title: failed
        ? `${slug} · phase ${phase} — QA failed`
        : `${slug} · phase ${phase} — QA verdict owed`,
      body: failed
        ? 'QA recorded a fail and this plan gates on QA: every phase that depends on this one is held '
          + 'until the fix lands and a fresh verdict reads pass or waived.'
        : 'The phase is done and this plan gates on QA: until a verdict is recorded it holds '
          + 'every phase that depends on it.',
      detail: failed
        ? 'The report is under docs/handoffs/<slug>/reports/; fix, then re-run QA from the phase page.'
        : 'Run QA from the phase page (the QA launcher) or record pass/waived with qa-record.sh.',
      // One tag per phase: a fail REPLACES the "owed" card rather than joining it.
      tag: tagFor('qa', slug, phase),
    }, { slug, phase, ...(runId ? { runId } : {}) });
  }

  /**
   * A lane that is still running and has stopped being work.
   *
   * Deliberately NOT urgent (`push/catalogue.ts`): nothing is blocked on the
   * operator and the run has not stopped — this is the money question, not the
   * permission question, and a card that buzzed a wrist for it would be turned
   * off inside a week, taking the signal with it.
   *
   * Fires only on a transition, because the runner only emits a stall on one:
   * the ticker evaluates every lane every minute and journals nothing when the
   * answer has not changed. The dedupe here is the belt — a console restarted
   * mid-episode has an empty map and will say it once more, which is right.
   */
  private announceStall(data: unknown): void {
    const event = data as {
      slug?: string; runId?: string; phase?: number; attempt?: number; ended?: boolean;
      stall?: {
        signal?: string; detail?: string; since?: string; scope?: string; overBudget?: boolean;
        chain?: { key?: string; calls?: number };
      } | null;
    } | undefined;
    const { slug, runId, phase, stall } = event ?? {};
    if (!slug || typeof phase !== 'number') return;
    // The CLEAR half of the same event. `evaluateLane` emits with `stall: null`
    // the moment a lane starts producing work again — which is the one moment
    // at which "nothing is happening" became false, and therefore the moment
    // the card about it must stand down. Without this every stall card ever
    // raised stayed open forever: 26 issued, 0 resolved, against 34 of 37
    // `halted` cards resolving themselves.
    if (!stall?.signal) {
      // …or the lane ENDED, which clears its stall too (#80) and says so.
      this.retractStall({ runId, slug, phase }, event?.ended ? 'the lane ended' : 'the lane started producing work again');
      return;
    }
    // A wait on the session's OWN job is the wait procedure being followed, so
    // it is silent — no card, no push — until its chain outlives the local-job
    // budget, and then it is said once (control-tower phase 47, #67): 233
    // cards in a week, one per 10-minute slice, led to no action at all.
    const wait = stall.signal === 'external-wait';
    if (wait && stall.scope === 'local' && !stall.overBudget) return;

    // One card per EPISODE: for a wait that is its chain (`since`) and stage,
    // so the next slice of the same chain is not news and a new chain is.
    const episode = wait ? `:${stall.since ?? ''}${stall.overBudget ? ':over' : ''}` : '';
    const key = `${runId ?? ''}:${phase}:${stall.signal}:${event?.attempt ?? 0}${episode}`;
    if (this.notifiedStall.has(key)) return;
    // A new episode on a phase whose earlier one is still carded replaces it.
    if (runId && [...this.notifiedStall].some((said) => said.startsWith(`${runId}:${phase}:`))) {
      this.retractStall({ runId, slug, phase }, 'a new stall episode began on the lane');
    }
    this.notifiedStall.add(key);
    // The same bound the errand set keeps, for the same reason: a set that only
    // ever grows is a leak in a console that runs for weeks.
    if (this.notifiedStall.size > 500) {
      const oldest = this.notifiedStall.values().next().value;
      if (oldest) this.notifiedStall.delete(oldest);
    }

    const meta = STALL_SIGNAL_META[stall.signal as keyof typeof STALL_SIGNAL_META];
    const title = this.store?.get(slug)?.plan?.phases[phase]?.title;
    const label = wait && stall.scope === 'local' ? LOCAL_WAIT_LABEL : meta?.label;
    const headline = `${slug} · phase ${phase} — ${label?.toLowerCase() ?? stall.signal}`;
    const body = stall.detail ?? meta?.blurb ?? 'the session has stopped producing work';
    this.announce('stalled', {
      title: headline,
      body,
      ...(title ? { detail: title.slice(0, 200) } : {}),
      tag: tagFor('stalled', slug, phase, stall.signal),
    }, { slug, phase, ...(runId ? { runId } : {}) });
    this.armStallEscalation(key, {
      slug, phase, runId, signal: stall.signal, title: headline, body, at: Date.now(),
      ...(stall.since ? { since: stall.since } : {}),
    });
  }

  /**
   * The silent-session watchdog acted on a lane. Say so, once, honestly.
   *
   * The rule this follows is the one `retractStall` was written for: a card
   * must not outlive its subject. A stall card raised at minute ten is about a
   * session; when the watchdog RECYCLES, that session no longer exists, so the
   * card is retracted and replaced by one line saying what the console did.
   * Without this the operator sees a stall card quietly vanish and has no way
   * to know whether it was fixed, ignored, or lost.
   *
   * The three actions get three different amounts of noise, deliberately:
   *
   *   - `nudged`   — nothing. It is one line written to a session that may
   *     answer it in seconds; a push for every nudge is the "we do not buzz for
   *     every stall" policy being spent on the cheapest event of the three. It
   *     is in the journal, which is where a curious operator is already looking;
   *   - `recycled` — one quiet card, plus the retraction. A process was killed
   *     on the operator's behalf and they are owed the sentence;
   *   - `parked`   — nothing HERE. Parking emits `run:phase` carrying the
   *     errand, which `announceErrand` already announces with the one dedupe
   *     that keeps a park from being said twice. A second announcement here
   *     would be the same event twice under two names.
   */
  private announceWatchdog(data: unknown): void {
    const event = data as {
      slug?: string; runId?: string; phase?: number; action?: string;
      recycles?: number; sessionId?: string | null;
    } | undefined;
    const { slug, runId, phase, action } = event ?? {};
    if (!slug || typeof phase !== 'number') return;
    if (action !== 'recycled') return;
    this.retractStall({ runId, slug, phase }, 'the console recycled the silent session');
    const title = this.store?.get(slug)?.plan?.phases[phase]?.title;
    // A sentence is a claim, so it may only use what the writer wrote — the
    // journal renderer's own rule, and it applies here too. A session with no
    // id yet is re-boarded from its boot prompt, and telling the operator it
    // was resumed would be a false sentence in the one place they cannot check
    // it. `checkpointLane` makes exactly the same distinction in its note.
    const resumed = typeof event?.sessionId === 'string' && event.sessionId
      ? 'the session was ended and the phase re-boarded on the same session id. Nothing was lost.'
      : 'the session was ended and the phase re-boarded. It had no session id yet, so it starts '
        + 'again from its boot prompt — and it had done nothing to lose.';
    // `stalled` and not `phase`: the operator who switched stall cards on is
    // exactly the one who wants to know a stall was acted on, and one who muted
    // them does not want a recycle card either. It also keeps the retraction
    // above and the line that replaces it in the same channel, which is what
    // makes them read as one event rather than two.
    this.announce('stalled', {
      title: `${slug} · phase ${phase} — silent session recycled`,
      body: `It produced no output at all and never made a tool call, so ${resumed}`,
      ...(title ? { detail: title.slice(0, 200) } : {}),
      tag: tagFor('watchdog', slug, phase, String(event?.recycles ?? 1)),
    }, { slug, phase, ...(runId ? { runId } : {}) });
  }

  /**
   * Start the second clock on a stall episode.
   *
   * Every stall card this console ever issued was quiet and none was ever
   * re-said, so a 70-minute hang cost exactly one buzz at minute ten. The fix
   * is not a louder first card — at minute ten "it is thinking" is still the
   * likely explanation — but a SECOND look, once, at
   * `stallEscalateMs` (45 min shipped, `STALL_ESCALATE_MS`).
   */
  private armStallEscalation(key: string, info: {
    slug: string; phase: number; runId?: string; signal: string;
    title: string; body: string; at: number; since?: string;
  }): void {
    if (this.stallEscalations.has(key)) return;
    // Zero is the off switch, not a zero-length timer: an operator who wants
    // the pre-escalation behaviour back sets it, and gets exactly one quiet
    // card per episode as before. `Math.max(1, …)` here would have turned that
    // into an escalation on the next tick — the precise inverse.
    const wanted = this.prefs.stallEscalateMs ?? STALL_ESCALATE_MS;
    if (!(wanted > 0)) return;
    const after = Math.min(wanted, MAX_TIMER_MS);
    const timer = setTimeout(() => { this.escalateStall(key); }, after);
    timer.unref?.();
    this.stallEscalations.set(key, { timer, ...info });
  }

  /**
   * The escalation threshold arrived and nothing resolved this stall.
   *
   * ONE re-announcement, urgent, and then the entry is dropped whatever
   * happens next: a loop here would be the thing the non-urgent policy exists
   * to prevent. The record is fresh rather than a re-send of the first one —
   * a new tag, so the phone shows it beside (not instead of) the quiet card
   * the operator already dismissed an hour ago.
   */
  private escalateStall(key: string): void {
    const open = this.stallEscalations.get(key);
    this.stallEscalations.delete(key);
    if (!open) return;
    clearTimeout(open.timer);
    // The stall must STILL be the lane's state. A run whose process died
    // without emitting a clear leaves an armed timer behind, and waking
    // somebody for a lane that is not running any more is worse than silence.
    const live = open.runId ? this.runners.get(open.slug)?.current() : null;
    if (!live || live.id !== open.runId || !isLiveStatus(live.status)) return;
    // …and the PHASE must still be running, in the episode this was armed for
    // (control-tower phase 47, #80): a finished phase's leftover stall, or a
    // later episode on the same lane, is not the stall this timer is about.
    const record = live.phases[open.phase];
    const stall = record?.stall;
    if (!stall || record.status !== 'running') return;
    if (stall.signal !== open.signal || (open.since !== undefined && stall.since !== open.since)) return;

    const minutes = Math.max(1, Math.round((Date.now() - open.at) / 60_000));
    const said = this.announce('stalled', {
      title: `Still stalled after ${minutes} min — ${open.title}`,
      body: `${open.body} Nothing has changed since the first notice; the lane is still spending.`,
      tag: tagFor('stalled', open.slug, open.phase, open.signal, 'escalated'),
    }, {
      slug: open.slug, phase: open.phase, ...(open.runId ? { runId: open.runId } : {}),
    }, { urgent: true });
    // Remembered so that the all-clear can replace the card this one left on a
    // lock screen — but only when it actually LEFT one. An escalation the
    // prefs gate suppressed earned no buzz, so it is owed no all-clear push
    // later; remembering it anyway is how "the stall cleared" wakes a phone
    // for an alarm that never sounded. Bounded like every other in-memory
    // dedupe here.
    if (said) {
      this.escalatedStalls.set(key, {
        slug: open.slug, phase: open.phase, runId: open.runId, signal: open.signal,
      });
      if (this.escalatedStalls.size > 200) {
        const oldest = this.escalatedStalls.keys().next().value;
        if (oldest) this.escalatedStalls.delete(oldest);
      }
    }
    log.info('run.stall-escalated', {
      slug: open.slug, phase: open.phase, runId: open.runId, signal: open.signal, minutes,
    });
  }

  /**
   * Stand every open stall card for this scope down: its subject dissolved.
   *
   * The `halted` category has had this since the halt-retraction work
   * (`retractHalt`); `stalled` had nothing, which is why the inbox accumulated
   * every stall it ever raised. Three callers, one per way a stall can stop
   * being true: the lane produced work again, the phase ended, the run
   * settled.
   *
   * No corrective push for the quiet card — it never buzzed, so there is
   * nothing to take back and a push saying "never mind" would be the second
   * interruption the policy exists to avoid. The one exception is an episode
   * that was ESCALATED: that one did buzz, urgently, so the all-clear rides
   * the same tag to replace the card it left on the lock screen.
   */
  protected retractStall(
    scope: { runId?: string; slug?: string; phase?: number },
    reason: string,
  ): void {
    const escalated = this.disarmStallEscalations(scope);
    // `resolveWhere` refuses an empty scope (it would match everything), and
    // a run with no id is a run nothing can be keyed to.
    const query = scope.runId
      ? { runId: scope.runId, category: 'stalled', ...(typeof scope.phase === 'number' ? { phase: scope.phase } : {}) }
      : scope.slug
        ? { slug: scope.slug, category: 'stalled', ...(typeof scope.phase === 'number' ? { phase: scope.phase } : {}) }
        : null;
    if (!query) return;
    // The first-announcement dedupe forgets the episode too, or a lane that
    // stalls, recovers and stalls AGAIN on the same signal and attempt is never
    // announced a second time — and never armed for its 45-minute re-say. The
    // key is `runId:phase:signal:attempt`; slug-only scopes cannot be matched
    // against it, and (per the runner) every stall event carries a runId.
    if (scope.runId) {
      const prefix = `${scope.runId}:`;
      for (const key of [...this.notifiedStall]) {
        if (!key.startsWith(prefix)) continue;
        // The phase is the first segment AFTER the run id, whatever the id holds.
        const ph = key.slice(prefix.length).split(':')[0];
        if (typeof scope.phase === 'number' && ph !== String(scope.phase)) continue;
        this.notifiedStall.delete(key);
      }
    }
    const changed = this.notifications.resolveWhere(query, reason);
    if (!changed.length) return;
    for (const record of changed) this.emit('notification', record);
    for (const key of escalated) {
      this.push.announce('stalled', {
        title: `${key.slug}: the stall cleared`,
        body: reason,
        tag: tagFor('stalled', key.slug, key.phase, key.signal, 'escalated'),
        url: routeFor('stalled', { slug: key.slug, phase: key.phase }),
        // Same-tag replacement as the halt corrective: without `replace`, an
        // escalation resolved inside the dedupe window keeps its urgent card.
      }, Date.now(), undefined, { urgent: false, replace: true });
    }
    log.info('run.stall-retracted', { ...scope, reason, records: changed.length });
  }

  /**
   * Drop the escalation clocks this scope covers, and report which of them had
   * already fired — those are the ones an all-clear push is owed to.
   */
  private disarmStallEscalations(
    scope: { runId?: string; slug?: string; phase?: number },
  ): { slug: string; phase: number; signal: string }[] {
    const covers = (open: { slug: string; phase: number; runId?: string }): boolean => {
      if (scope.runId && open.runId !== scope.runId) return false;
      if (!scope.runId && scope.slug && open.slug !== scope.slug) return false;
      if (typeof scope.phase === 'number' && open.phase !== scope.phase) return false;
      return true;
    };
    for (const [key, open] of [...this.stallEscalations]) {
      if (!covers(open)) continue;
      clearTimeout(open.timer);
      this.stallEscalations.delete(key);
    }
    // An episode that already fired is no longer in the armed map — it removes
    // itself when it escalates — so the ones that BUZZED are remembered
    // separately. They are the only ones owed an all-clear.
    const fired: { slug: string; phase: number; signal: string }[] = [];
    for (const [key, open] of [...this.escalatedStalls]) {
      if (!covers(open)) continue;
      this.escalatedStalls.delete(key);
      fired.push({ slug: open.slug, phase: open.phase, signal: open.signal });
    }
    return fired;
  }

  private announcePhase(data: unknown): void {
    const event = data as {
      slug?: string; phase?: number; status?: string; notRun?: number;
      gate?: { clear?: boolean; kind?: string; detail?: string };
      reviewHold?: unknown[];
    } | undefined;
    const { slug, phase, status } = event ?? {};
    if (!slug || typeof phase !== 'number') return;
    if (status !== 'done' && status !== 'failed' && status !== 'awaiting-verification'
      && status !== 'gated') return;

    const key = `${slug}:${phase}`;
    if (this.notifiedPhase.get(key) === status) return;
    this.notifiedPhase.set(key, status);
    // Its sibling `notifiedErrand` has always trimmed at 500 and this one never
    // did, though it grows on exactly the same axis — one entry per phase of
    // every plan this console has ever watched pass through four statuses, kept
    // for the life of the process. Re-inserting on the far side of a trim is
    // harmless: the worst case is one duplicate announcement of a phase nobody
    // has looked at in 500 phase-events.
    trimOldest(this.notifiedPhase, NOTIFIED_CAP);

    const title = this.store?.get(slug)?.plan?.phases[phase]?.title;

    /* ---- gated ----
     * A gate is the one stop that was reachable by nothing but looking. The
     * runner has always recorded it and the inbox has always raised it, but no
     * category announced it, so a run that parked on an operator's gate at
     * midnight said nothing at all until someone opened the console. It rides
     * the `gate` category — its own, since the catalogue grew one: a gate waits
     * on a DECISION, nothing is spending, and the door is one button. (It rode
     * `needs-you` before that category existed; the healer's later errand for
     * the same gate then announced on `gate`, so one stop became two cards on
     * two categories with the Approve button on the wrong one. Now both ride
     * this tag, and the second replaces the first.)
     *
     * The Approve button is attached only for a PERSON's gate that is really
     * not clear — the inbox raises a gate item for exactly those, and the
     * button looks the item up. An `ai`/`auto` gate is a session's or a
     * machine's to clear; a button on it answered 410 and opened the app. The
     * engine spells a person's gate `manual:` / `OVERDUE:` (`--gate-status`;
     * the word `human` is `--gate-kind`'s), and an unevaluated cmd gate is a
     * read that declined to run, not a decision — the same family
     * `runner-loop.ts` boards on and `situation.ts` classifies. `gated` is also
     * the status of a phase the console's own review hold is keeping back
     * (`runner-loop.ts` says why it reuses the word), and there is no gate on
     * that phase to approve — the reviewer has to lift their own hold. Same
     * notification, no button: the difference is what the button would DO, not
     * how loud the stop is.
     */
    if (status === 'gated') {
      const gate = event?.gate;
      const humanGate = /^(manual|human|OVERDUE)$/i.test(gate?.kind ?? '')
        && !/\bnot executed\b/i.test(gate?.detail ?? '');
      const approvable = Boolean(gate) && gate?.clear === false && humanGate;
      this.announce('gate', {
        title: `${slug} · phase ${phase} is gated`,
        body: event?.reviewHold?.length
          ? `${title ?? 'the phase'} is held by a review`
          : gate?.detail || `${title ?? 'the phase'} is waiting on a gate (${gate?.kind ?? 'manual'})`,
        tag: tagFor('gate', slug, phase),
        ...(title ? { detail: title.slice(0, 200) } : {}),
      }, {
        slug,
        phase,
        ...(approvable
          ? { answer: { item: inboxItemId({ kind: 'gate', slug, phase }), verbs: ['approve'] } }
          : {}),
      });
      return;
    }

    if (status === 'awaiting-verification') {
      const checks = Number(event?.notRun) || 0;
      this.announce('needs-you', {
        title: `${slug} · phase ${phase} needs you`,
        body: checks
          ? `${checks} check${checks === 1 ? '' : 's'} the runner will not make for you — ${title ?? 'the phase is waiting'}`
          : `${title ?? 'the phase'} is waiting to be verified`,
        // Named: the errand path tags its asks by situation, and this one used
        // to share `needs-you:slug:phase` with all of them — two different
        // asks about one phase collapsed into one silent replacement.
        tag: tagFor('needs-you', slug, phase, 'awaiting-verification'),
      }, { slug, phase });
      return;
    }

    // "Each phase as it lands, with what it cost" is the catalogue's promise;
    // the event carries neither the cost nor a failure's reason, but the runner
    // holding the phase record does.
    const record = this.runners.get(slug)?.current()?.phases?.[phase] as
      { costUsd?: number; note?: string } | undefined;
    const cost = typeof record?.costUsd === 'number' && record.costUsd > 0 ? ` · $${record.costUsd.toFixed(2)}` : '';
    const why = status === 'failed' && record?.note ? ` — ${record.note.slice(0, 160)}` : '';
    this.announce('phase', {
      title: `${slug} · phase ${phase} ${status}`,
      body: `${title ?? (status === 'done' ? 'the phase landed' : 'the phase did not land')}${cost}${why}`,
      tag: tagFor('phase', slug, phase, status),
    }, { slug, phase });
  }

  /**
   * Drop every cached answer about one plan.
   *
   * Shared by the watcher and by `reread()`, because "the files changed" and
   * "something we cannot see changed the files" have to forget exactly the
   * same things — a caller that forgets one map serves a stale board from it
   * forever, and the revision key hides the mistake.
   */
  private forget(slug: string): void {
    invalidate(slug);
    this.boards.delete(slug);
    this.qaModes.delete(slug);
    // …and the PER-PHASE QA entries, which are keyed `<slug>#<phase>`.
    //
    // `qaMode(slug, phase)` has always written those, and `forget` has always
    // deleted only the bare `<slug>`. So a plan whose phases state their own
    // `- **QA:** on|off` kept its per-phase regime for the life of the process:
    // editing the bullet, or turning QA on for the plan, changed the answer
    // nowhere the proof panel could see — and `deriveEvidence` reads that word
    // to decide whether a recorded verdict HOLDS dependents. The revision key
    // cannot save this one, because the stale entry is never consulted again
    // under its old revision; it is simply never removed.
    for (const key of [...this.qaModes.keys()]) if (key.startsWith(`${slug}#`)) this.qaModes.delete(key);
    this.lints.delete(slug);
    this.boardTexts.delete(slug);
    for (const key of [...this.sessionPlans.keys()]) if (key.startsWith(`${slug}::`)) this.sessionPlans.delete(key);
    const record = this.store?.get(slug);
    if (record) this.search.update(record);
  }

  /**
   * Re-read one plan from disk right now, without waiting for the watcher.
   *
   * The watcher is debounced and a session's last commit lands milliseconds
   * before its process exits, so "check what the recovery achieved" cannot
   * trust the cache. Emits `changed` (so open pages re-render) but deliberately
   * does NOT announce it: a re-read the console asked for is not news, and the
   * outcome notification is sent separately with something to say.
   */
  protected reread(slug: string): void {
    const record = this.store?.get(slug);
    if (this.store && record?.planPath) this.store.refresh([record.planPath]);
    this.forget(slug);
    this.portfolioCache = null;
    this.generation++;
    this.emit('changed', { slugs: [slug], generation: this.generation });
  }

  protected onChange(paths: string[]): void {
    if (!this.store) return;
    const store = this.store;
    const slugOf = (p: string) => store.slugForPath(p);
    // Paths the store does not model (a save's scratch name under the plans
    // directory, a subdirectory's file) name no plan — `Store.ignores`.
    const relevant = paths.filter((p) => !store.ignores(p));
    // A plan touched ONLY through its `.locks/` keeps its cached answers (#44).
    // The store re-reads its locks and carries its revision, since a lock is
    // not in the fingerprint and neither `phase-graph.sh` nor `validate.sh`
    // reads one — forgetting here threw away the board of the plan an autopilot
    // is working on every claim, lease refresh and release. The lock ledger and
    // the scheduler below still see every one of those writes.
    const lockOnly = lockOnlySlugs(relevant, slugOf);
    // …and so does a plan the batch neither named nor moved (2026-10-05,
    // engine queue 588, temp-file rescans). A rescan returns EVERY slug and
    // already carries each unchanged plan's revision (`carryRevision`), but
    // forgetting all of them anyway dropped ~160 boards and re-indexed every
    // plan in search, so the next page poll queued ~320 engine reads — and a
    // session saving a plan each minute kept that queue from ever draining.
    // A plan is forgotten when it MOVED (new or deleted counts) or a path
    // NAMED it: the fingerprint does not cover every file the engine reads
    // (`landing.md`; `gate-status.md` moves the revision since 2026-10-20), so
    // a write to one must still drop that plan's cached answers. A path no plan
    // owns is a directory flush — something changed, not what — and still
    // forgets every plan (PR-1c).
    const named = new Set(relevant.map(slugOf).filter((s): s is string => Boolean(s)));
    const flush = relevant.some((p) => !slugOf(p));
    const before = new Map(store.list().map((r) => [r.slug, r.revision]));
    const all = store.refresh(paths);
    const moved = (slug: string) => store.get(slug)?.revision !== before.get(slug);
    // The plans this batch changed — every one of them for a flush — are also
    // the only ones told downstream: an unrelated plan is not news.
    const slugs = flush ? all : all.filter((slug) => named.has(slug) || moved(slug));
    for (const slug of slugs) {
      if (lockOnly.has(slug) && !moved(slug)) continue;
      this.forget(slug);
    }
    for (const slug of before.keys()) if (!store.get(slug)) this.forget(slug);
    // A gate approved outside the console — `gate-approve.sh` in a terminal, an
    // AI session's row (#371): the plan's gate-bound items are read again now,
    // not at the next round.
    const gated = new Set(relevant.filter((p) => /(^|[\\/])gate-status\.md$/.test(p)).map(slugOf).filter((s): s is string => Boolean(s)));
    for (const slug of gated) {
      void this.gateOpened(slug, null, { by: 'watch' }).catch((error: unknown) => {
        log.warn('human-steps.clock-failed', { pass: 'gate-opened', error: (error as Error)?.message ?? String(error) });
      });
    }
    this.portfolioCache = null;
    this.generation++;
    void this.refreshRepoInfo();
    this.emit('changed', { slugs, generation: this.generation });

    // The watcher is the one place external actors become visible, so both
    // consumers that used to be blind to them are poked here. The scheduler:
    // lock churn lives under docs/handoffs/**/.locks, and a foreign release
    // is exactly the admission the queue may be waiting on. The live loops:
    // a handoff written by a manual session used to go unseen until a lane
    // settled — hours, on a one-lane run.
    if (paths.some((p) => p.includes('/.locks/'))) this.scheduler.poll();
    for (const slug of slugs) this.runners.get(slug)?.noteDocsChanged();
    // …and a run whose PLAN file moved reads every open gate again (measured-console phase 30, #416).
    for (const slug of slugs) if (paths.some((p) => p.endsWith(`/plans/${slug}.md`))) this.runners.get(slug)?.notePlanChanged();
    // …and every OTHER live run holding a phase on a gate (one-pool phase 23,
    // #239): a `plan <slug>:<N>` gate reads another plan's handoff, so the
    // change that opens it is never this run's own slug.
    for (const [slug, runner] of this.runners) if (!slugs.includes(slug)) runner.noteForeignDocs();
    // …and the convergence loop, debounced: a handoff written by hand, a lock
    // released, a plan edited — any of them may be what a stopped run waited on.
    if (this.convergeAutomatic()) for (const slug of slugs) this.converger.request(slug, 'change');

    if (!slugs.length) return;
    this.announce('changed', {
      title: 'Plans changed',
      body: slugs.length === 1 ? `${slugs[0]} was written` : `${slugs.length} plans were written`,
      tag: tagFor('changed', ...slugs),
      // One plan lands on that plan; several have nowhere better than the list.
    }, slugs.length === 1 ? { slug: slugs[0] } : {});
    void this.announceReady(slugs);
  }

  /**
   * A phase that became startable because what it was waiting on finished.
   *
   * Worth its own category because it is the one notification that is not about
   * a run: it fires just as readily for work you finished yourself in a
   * terminal, which is exactly when nothing else would tell you the graph moved.
   *
   * The first pass after a restart only takes a snapshot. Everything looks new
   * to a console that has just started, and announcing all of it would be a
   * notification per ready phase in the library.
   */
  private async announceReady(slugs: string[]): Promise<void> {
    if (!this.store) return;
    try {
      const boards = await Promise.all(
        this.store.list().map(async (r) => [r.slug, await this.board(r.slug).catch(() => null)] as const),
      );
      const now = new Set<string>();
      for (const [slug, board] of boards) {
        for (const phase of board?.ready ?? []) now.add(`${slug}:${phase}`);
      }

      const before = this.readySnapshot;
      this.readySnapshot = now;
      if (!before) return;

      // Only phases in plans that actually changed — a board recomputed for an
      // unrelated reason is not news. And never a closed plan: the announce gate
      // cannot catch the many-phases case, which carries no slug at all, so a
      // closed plan would still be counted into "4 phases became ready".
      const touched = new Set(slugs);
      const fresh = [...now].filter((key) => {
        const [slug] = key.split(':');
        return !before.has(key) && touched.has(slug) && !this.isClosedPlan(slug);
      });
      if (!fresh.length) return;

      const [first] = fresh;
      const [slug, phase] = first.split(':');
      this.announce('ready', {
        title: fresh.length === 1 ? `${slug} · phase ${phase} is ready` : `${fresh.length} phases became ready`,
        body: fresh.length === 1
          ? (this.store.get(slug)?.plan?.phases[Number(phase)]?.title ?? 'nothing is blocking it now')
          : fresh.join(', '),
        tag: tagFor('ready', ...fresh),
      }, fresh.length === 1 ? { slug, phase: Number(phase) } : {});
    } catch (error) {
      log.warn('push.ready-failed', { error });
    }
  }

  /* ---------------------------------------------------------------- *
   * Stale claims
   * ---------------------------------------------------------------- */

  /**
   * Release a claim, using the owner the lock file already records.
   *
   * The console has always *had* this verb — `writes.ts` `lock-release` — and
   * has never been able to offer it usefully, because `phase-lock.sh release`
   * refuses unless `--owner` matches, and the only place that owner was written
   * down was the lock file the operator could not see. So the UI asked a person
   * to retype `sam.doe@example.com/opus-p2` from a dashboard card that did
   * not show it, and offered "Claim phase" instead — which takes the phase
   * rather than freeing it.
   *
   * Reading the owner from the file closes that, and it is not a weakening of
   * the check: the owner still has to match at release time, so a phase
   * re-claimed between the read and the write fails exactly as it should.
   *
   * A live lease is refused unless `force` is set. A lease that has not run out
   * is someone working, and no card on this dashboard is worth interrupting
   * them for — but a live claim now BLOCKS a run, so refusing with no way past
   * it would strand an operator whose holder is a session that died without
   * releasing. `force` is that way past, and it is never a default: the caller
   * confirms it explicitly, and the audit line below records that it was used.
   */
  async releaseLock(slug: string, phase: number, force = false): Promise<LockRelease> {
    if (!this.flags.allowWrites) throw new Error('Writes are disabled. Restart with --allow-writes to enable them.');
    const handoffsDir = this.root?.handoffsDir;

    // Already gone is a success, not an error — including a source with no
    // handoff folder at all, which cannot be holding a claim. On a bulk release
    // two clients can both be right about a lock only one of them removed.
    const lock = handoffsDir ? readLock(handoffsDir, slug, phase) : null;
    if (!lock) return { slug, phase, ok: true, owner: null, detail: 'already free' };
    // Presence beats the lease — through THE lock clock, not a fourth copy of
    // it. `lockLapsed` is the one definition every reader shares (pinned by
    // `test/invariants.test.ts` and `test/evidence-parity.test.ts`), and this
    // file already imported it. `lockPresenceFor` is the registry's word with
    // this console's own live runs carved out; see its header for why a
    // VERIFYING lane's claim is not debris even though its session has ended.
    //
    // Without this the inbox raised a needs-you Release button the server
    // refused every single time, telling the operator to "stop that session"
    // about a session the same console had just declared ended. Force still
    // overrides everything, an expired lease still releases, and `unknown` — a
    // stopped or zombie holder, a lock with no `session=`, a session this
    // console never saw — still refuses.
    const lapsed = lockLapsed(lock, Date.now(), this.lockPresenceFor(lock));
    if (!lapsed && !force) {
      return {
        slug,
        phase,
        ok: false,
        owner: lock.owner,
        detail: `${lock.owner} is still working this phase — the lease runs until `
          + `${lock.leaseUntil ? new Date(lock.leaseUntil).toISOString() : 'an unrecorded time'}. `
          + 'Stop that session, or release it from a terminal with --force.',
      };
    }

    const outcome = await runWrite(
      planWrite(
        { action: 'lock-release', slug, phase, owner: lock.owner, ...(force ? { force: true } : {}) },
        { root: this.root!.path },
      ),
      { scriptsDir: this.flags.scriptsDir, root: this.root!.path },
    );
    // Every release is audited. A claim vanishing with no record of who removed
    // it is indistinguishable from a lock file that was never written — and a
    // FORCED one, taken from a session that had not finished, is the line
    // someone will come looking for.
    log.info('lock.released', {
      slug, phase, owner: lock.owner, ok: outcome.ok, code: outcome.code,
      claimedAt: lock.claimedAt, leaseUntil: lock.leaseUntil,
      ...(force ? { forced: true, wasLive: !lock.expired } : {}),
      // Which of the three doors this release came through: expired lease,
      // forced, or a claim taken on the registry's word while its lease still
      // ran. The third one names the session it judged — the one fact someone
      // reconstructing "who removed my lock" will want.
      ...(!lock.expired && lapsed ? { debris: true, session: lock.session } : {}),
    });
    if (outcome.ok) {
      this.invalidateAll();
      // A released wall stops fencing its scope (control-tower phase 6, #19).
      try { this.noteFenceReleased(slug, phase); } catch { /* the release stands; a fence still lifts at its budget's end */ }
    }
    return {
      slug,
      phase,
      ok: outcome.ok,
      owner: lock.owner,
      detail: (outcome.ok ? outcome.stdout : outcome.stderr).trim() || undefined,
    };
  }

  /**
   * Every expired claim, in one action, reporting each one separately.
   *
   * Serial rather than concurrent on purpose: each release shells out to a
   * script that pulls, removes a file and may sync — and the whole point of the
   * per-lock result is that one failure does not obscure the others.
   */
  async releaseExpiredLocks(): Promise<LockRelease[]> {
    const expired = (this.store?.list() ?? []).flatMap((record) =>
      record.locks.filter((lock) => lock.expired).map((lock) => ({ slug: record.slug, phase: lock.phase })));

    const results: LockRelease[] = [];
    for (const { slug, phase } of expired) {
      try {
        results.push(await this.releaseLock(slug, phase));
      } catch (error) {
        results.push({ slug, phase, ok: false, owner: null, detail: (error as Error).message });
      }
    }
    return results;
  }

  /** Invalidate everything after a write the console itself performed. */
  invalidateAll(): void {
    if (!this.store) return;
    this.store.scan();
    this.search.rebuild(this.store.list());
    this.boards.clear();
    this.qaModes.clear();
    this.lints.clear();
    this.sessionPlans.clear();
    this.portfolioCache = null;
    invalidate();
    this.generation++;
    this.emit('changed', { slugs: this.store.list().map((r) => r.slug), generation: this.generation });
  }

  /* ---------------------------------------------------------------- *
   * Engine-backed reads (the only source of truth for status)
   * ---------------------------------------------------------------- */

  protected engineOpts() {
    return {
      scriptsDir: this.flags.scriptsDir,
      root: this.root!.path,
      // What the engine needs for F15, which it cannot read for itself. Always
      // passed — an empty registry is a real answer and must warn, while an
      // ABSENT one (a bare skill install, with no console) turns the check off.
      mcpServers: this.mcp.enabledIds(),
      // …and the run-level policy behind it, so F15 names the consequence this
      // console would actually produce rather than the default one.
      mcpPolicy: this.prefs.mcpPolicy ?? 'continue',
      // …and the F15 family's other two inputs (phase 11): the credential ids
      // whose probes answered `ok` inside their cache window, and every account
      // this instance has registered. Always passed, for the same reason as
      // `mcpServers` — empty is a real answer, absent is a bare install.
      credentials: heldIdsCached(),
      // …and the skills its sessions load, for F47 (measured-console phase 11)
      // — only under `console-set`, the set the console owns.
      ...((): { skills?: string[] } => {
        const loads = this.sessionLoads();
        return loads.mode === 'console-set' ? { skills: loads.skills } : {};
      })(),
      accounts: [DEFAULT_ACCOUNT_ID, ...this.accounts.accountIds()],
      // F36 is told the workflow timeouts this console has learned (phase 14).
      waitTimeouts: waitTimeoutsCached(),
    };
  }

  /**
   * The per-Service, per-revision cache — and the second half of the
   * single-flight the engine cache now provides.
   *
   * The entry is written with the **promise**, before the work is awaited. It
   * used to be written after: `produce()` was awaited and only then stored, so
   * ten concurrent asks about one uncached plan all found an empty map and all
   * called `produce()`. `engine.ts` deduplicates identical script runs, but not
   * every producer here is one script, and nothing should depend on a lower
   * layer to avoid work this layer already knows is in flight.
   *
   * A rejected producer is dropped rather than remembered, so a transient
   * failure does not become this revision's permanent answer.
   */
  private cached<T>(
    map: Map<string, Cached<T>>, key: string, revision: number, produce: () => Promise<T>,
  ): Promise<T> {
    const hit = map.get(key);
    if (hit && hit.revision === revision) return hit.value;
    const value = produce();
    const entry: Cached<T> = { revision, value };
    map.set(key, entry);
    value.then(
      (result) => { if (map.get(key) === entry) entry.settled = result; },
      () => { if (map.get(key) === entry) map.delete(key); },
    );
    return value;
  }

  /**
   * The cached answer IF it has already landed — never a reason to compute one.
   *
   * The read path's companion to `cached()`: a page that has to paint now asks
   * this, gets whatever is already there for the current revision, and lets the
   * real computation arrive over the stream instead of holding the response.
   */
  private settled<T>(map: Map<string, Cached<T>>, key: string, revision: number): T | undefined {
    const hit = map.get(key);
    return hit && hit.revision === revision ? hit.settled : undefined;
  }

  async board(slug: string): Promise<Board> {
    const record = this.store?.get(slug);
    if (!record || !this.root) {
      return readMemoryBlock({ code: 1, stdout: '', stderr: 'no such plan', ms: 0, timedOut: false });
    }
    if (!record.plan?.phased) {
      // The same shape `readMemoryBlock` returns for a board with nothing in
      // it (engine.ts `EMPTY_BOARD`): an empty parse yields `{}` for both, and
      // readers of the `blocked:` contract must not have to tell a non-phased
      // board apart from an empty one.
      return {
        phased: false, states: {}, done: [], inProgress: [], stuck: [], ready: [], waiting: [],
        blockedBy: {}, qa: {},
      };
    }
    // Cached per Service and per plan revision (`this.boards`) — but deliberately
    // NOT in `engine.ts`'s module-level result cache, which is why no
    // `{ slug, revision }` key is passed to `run`.
    //
    // The engine key now carries the source ROOT (`4864db8`, re-instated in P10
    // after P9 re-measured it), so cross-root bleed is closed at the source and
    // this read no longer depends on avoiding that cache to stay correct. It
    // still passes no key, for the smaller reason that survives: the board is
    // the read the HEALER decides on, and this Service's own `boards` map
    // already provides the hit, so a second cache buys nothing and adds a way
    // to be wrong. (`boardStates`, which this replaced, passed no key either;
    // the suite went red the moment one was added, on a plan slug two test
    // roots happened to share — the bug the root in the key now prevents.)
    //
    // On the retraction, because the figure outlived the fact: `4864db8` was
    // once reverted (`c67624b`) on a claim that root-in-the-key cost 10× — two
    // engine-parity tests going ~100 s → 1007 s and 1893 s. The same test then
    // took 2556 s with the change already reverted, so the key never caused it;
    // a foreign VM at 361–494% CPU and ~1,740 leaked `pc-*` scratch dirs did.
    // P9 settled it by MECHANISM rather than a stopwatch: same-root Services
    // still share, different-root Services stop sharing, and adding a field to
    // a cache key can only split entries that DIFFER in that field — so the
    // 10× is structurally impossible, not merely unobserved. **Never quote it
    // as a measured fact.** See the P6 and P9 handoffs.
    //
    // A read that TIMED OUT is not an answer (#44), nor one that died — a
    // signal, an exit at 128 or above, exit 70, a spawn that never started
    // (#497, steady-console phase 2): it stays cached — so a busy machine is
    // not asked again on every request — but only for `BOARD_RETRY_MS`, after
    // which the next read tries the engine again. It used to be this revision's
    // board until the plan next moved, which after lock writes stopped moving
    // the revision could be hours.
    const hit = this.boards.get(slug);
    if (hit?.revision === record.revision && (hit.settled?.timedOut || hit.settled?.unreadable)
      && Date.now() - (this.boardTimeouts.get(slug) ?? 0) >= BOARD_RETRY_MS) this.boards.delete(slug);
    return this.cached(this.boards, slug, record.revision, async () => {
      // A closed plan whose kept board is current costs no engine call (N-59).
      const kept = this.keptBoard(record);
      if (kept) return kept;
      const read = this.readStamp(record);
      const started = read.from;
      const result = await run(this.engineOpts(), 'phase-graph.sh', [slug, '--memory-block']);
      const board = readMemoryBlock(result);
      // A plan list answered without this board is built again once it lands (#684).
      this.boardsLanded = (this.boardsLanded ?? 0) + 1;
      if (!board.error) this.rememberGoodBoard(slug, board, read);
      else if (board.unreadable && !board.timedOut) this.boardTimeouts.set(slug, Date.now());
      else if (board.timedOut) {
        const now = Date.now();
        const good = this.lastGoodBoard(slug);
        this.boardTimeouts.set(slug, now);
        // What a person reconstructing a slow page needs: how long the read
        // really took (queue wait included — `ms` on `engine.command` is the
        // script alone), how loaded the machine was, and what the page got.
        // …and which class of the pool the read queued in (N-59): a board
        // read is a page read, the runner's own reads go ahead of it.
        log.warn('engine.board-timeout', {
          slug, class: 'page', ms: now - started, runMs: result.ms, load: loadavg().map((l) => Math.round(l * 100) / 100),
          ...engineQueue(), served: good ? 'last-good' : 'empty', ...(good ? { ageMs: now - good.at } : {}),
        });
      }
      return board;
    });
  }

  /**
   * The board a PAGE shows (#44): `board()`, except that a read that timed out
   * is replaced by the last good board this console read, marked stale with its
   * age — never the empty board, which paints every phase `waiting` on a plan a
   * live run is working. Only the plan page and the list read this. The healer,
   * plan health and the runs keep seeing the timeout as the unreadable board it
   * is: acting on an old board is how a finished phase gets boarded twice.
   */
  protected pageBoard(board: Board, slug: string): Board {
    // …and so is one that died (#497): the page shows the last good board,
    // marked stale, never the empty one.
    if (!board.timedOut && !board.unreadable) return board;
    // The previous process's reading too (#96): a restart must not turn "the
    // board is slow" into "nothing is done".
    const good = this.lastGoodBoard(slug);
    if (!good) return board;
    return { ...good.board, stale: { at: good.at, ageMs: Math.max(0, Date.now() - good.at) } };
  }

  /**
   * The lint a PAGE shows (#44): this revision's verdict once it has landed and
   * proved something; else the last verdict that did, marked stale with its
   * revision — while the new one is still running, or when it timed out. A lint
   * that CRASHED is shown as it is: "the engine cannot run on this plan" is
   * news, and hiding it behind an old verdict would bury it.
   */
  protected pageLint(slug: string, revision: number): LintResult | null {
    const now = this.settled(this.lints, slug, revision);
    if (now && !now.timedOut) return now;
    const known = this.knownLints.get(slug);
    if (!known) return now ?? null;
    // This revision's own verdict, whose cache entry a directory flush dropped
    // while the revision was carried: fresh, not stale.
    if (known.revision === revision) return known.lint;
    return { ...known.lint, stale: { at: known.at, revision: known.revision } };
  }

  /** The engine pool right now — `GET /api/engine`, for a page whose read is still queued (#44). */
  engineQueue(): { active: number; queued: number; max: number } {
    return engineQueue();
  }

  /**
   * What one phase costs a session: its size PLUS its MCP surcharge.
   *
   * `_phase_weight` in `phase-graph.sh` has always charged both; this side
   * charged only the size, so the console drew, batched and forecast every
   * MCP-bearing phase as cheaper than the engine batching it — and
   * `references/sizing.md` documented a surcharge no JavaScript had ever read.
   * The server count is the plan-wide line unioned with the phase's own bullet,
   * exactly as `mcp_for_phase` resolves it.
   */
  protected weightOfPhase(plan: Plan | undefined, phase: number): number {
    return weightOf(
      plan?.phases[phase]?.size, this.sizing, mcpServersFor(plan, phase).length, this.mcpSizing,
    );
  }

  /**
   * The sizing model as it reads one plan (control-tower phase 59, #83): the
   * phases left in sessions — each its size's measured sessions per phase, the
   * console's own once its census has landed — and a session's context model,
   * with the repository's boot floor as its own line.
   */
  protected planSizing(rows: readonly PhaseRow[], board: Board, sizes: ReadonlyMap<number, PhaseSize>): PlanSizing {
    const census = this.sizingCensus();
    const table = census?.sessions ?? sessionsPerPhaseOf([], this.sizing);
    const open = rows.filter((r) => board.states[r.phase] !== 'done').map((r) => ({ size: sizes.get(r.phase) ?? 'M' }));
    const forecast = forecastSessions(open, table);
    const context = census?.context ?? shippedContextModel(this.sizing);
    const measured = (['S', 'M', 'L'] as const).some((s) => table[s].basis === 'measured');
    return {
      unit: FORECAST_UNIT,
      forecast: { sessions: forecast.sessions, phases: forecast.phases, basis: measured ? 'measured' : 'shipped' },
      forecastLine: forecastLine(forecast, table),
      context: {
        floor: Math.round(context.floor), slope: Math.round(context.slope * 100) / 100, boot: context.boot,
        work: Math.round(context.work), basis: context.basis, samples: context.samples,
      },
      bootLine: bootFloorLine(context.bootMeasured, this.sizing.bootFloor),
    };
  }

  /** Every phase's weight, computed once — see `weightOfPhase`. */
  protected phaseWeights(plan: Plan | undefined): ReadonlyMap<number, number> {
    const out = new Map<number, number>();
    for (const row of plan?.graph ?? []) out.set(row.phase, this.weightOfPhase(plan, row.phase));
    return out;
  }

  /**
   * The QA regime — for the PLAN, or for one phase of it.
   *
   * With a phase, the engine answers that phase's own `- **QA:** on|off` bullet
   * where it has one and the plan's word otherwise, and says which in the
   * reason. Cached per phase for the same revision, because every candidate
   * classification asks and the answer only moves when the plan file does.
   */
  async qaMode(slug: string, phase?: number): Promise<QaMode> {
    const record = this.store?.get(slug);
    if (!record?.plan?.phased) return { mode: 'off' };
    const key = phase == null ? slug : `${slug}#${phase}`;
    const args = phase == null
      ? [slug, '--qa-mode']
      : [slug, '--qa-mode', String(phase)];
    // An unreadable `unknown` is not this revision's regime (#497): kept
    // `BOARD_RETRY_MS` at most, the board's rule, then read again.
    const hit = this.qaModes.get(key);
    if (hit?.revision === record.revision && hit.settled?.unreadable
      && Date.now() - (this.qaTimeouts.get(key) ?? 0) >= BOARD_RETRY_MS) this.qaModes.delete(key);
    return this.cached(this.qaModes, key, record.revision, async () => {
      // A closed plan's plan-level regime, kept and current, costs no engine
      // call (N-59) — the board's rule (`keptBoard`).
      const keeps = phase == null && this.isClosedPlan(slug);
      const kept = keeps ? this.keptQaMode(record) : null;
      if (kept) return kept;
      const read = this.readStamp(record);
      // A regime that will be kept is read fresh, never from the engine's
      // revision cache: an answer cached from a read that started before a
      // file moved would be kept as read after it.
      const mode = readQaMode(await run(this.engineOpts(), 'phase-graph.sh', args, keeps ? undefined : { slug, revision: record.revision }));
      if (mode.unreadable) this.qaTimeouts.set(key, Date.now());
      else if (keeps) this.rememberQaMode(record, mode, read);
      // The last regime the engine answered, for a build that cannot wait on
      // the next read (`contextKnown`, #681).
      if (phase == null && !mode.unreadable) this.lastQaModes.set(slug, mode);
      return mode;
    });
  }

  /**
   * The structural validator — still the engine's word, still cached by
   * revision, and no longer on the plan-detail read path.
   *
   * `GET /api/plans/<slug>/lint` calls this and waits, which is what a caller
   * that has ASKED for the lint should get. `detail()` does not; see the note
   * there.
   */
  async lint(slug: string, opts: { fresh?: boolean } = {}): Promise<LintResult | null> {
    const record = this.store?.get(slug);
    if (!record?.plan?.phased) return null;
    // A verdict that timed out or could not run is not an answer: cached for
    // `BOARD_RETRY_MS`, as the board's is (#44), then asked again. Converge and
    // Recover decide a stop about the plan on this read (control-tower phase 81,
    // #97), and a busy minute must not become the revision's answer.
    //
    // A verdict that RAN and is red lives `RED_LINT_TTL_MS` at most
    // (steady-console phase 4, #487), then is asked again with no file changed:
    // the revision moves only with the plan's and the handoffs' mtimes, so one
    // spurious `VALIDATE FAIL` stayed the answer for Recover and Converge until
    // somebody `touch`ed a handoff — the workaround #487 and #474 both wrote
    // down. `fresh` asks again over a held red at once: Recover's press.
    // F36 is TOLD the workflow timeouts (control-tower phase 14, #40): learn the
    // ones this plan's `Waits on:` refs name before the lint reads them — once
    // per run id, bounded — and a newly learned one re-lints this revision.
    const plan = record.plan;
    const runRefs = Object.keys(plan.phases)
      .flatMap((phase) => waitsOnFor(plan, Number(phase)))
      .filter((ref) => ref.startsWith('gh:') && ref.includes('#run/'));
    if (runRefs.length && await learnWorkflowTimeouts(runRefs)) this.lints.delete(slug);
    const hit = this.lints.get(slug);
    if (hit?.revision === record.revision && (hit.settled?.timedOut || hit.settled?.crashed)
      && Date.now() - (this.lintTimeouts.get(slug) ?? 0) >= BOARD_RETRY_MS) this.lints.delete(slug);
    else if (hit?.revision === record.revision && hit.settled && !hit.settled.ok) {
      // When the held red landed: `knownLints` remembers it with its time —
      // the same verdict, by identity; anything else is read as expired.
      const known = this.knownLints.get(slug);
      const landed = known?.lint === hit.settled ? known.at : 0;
      if (opts.fresh || Date.now() - landed >= RED_LINT_TTL_MS) {
        this.lints.delete(slug);
        // The engine keys the same verdict by the same revision, for longer.
        invalidate(slug, 'validate.sh');
      }
    }
    return this.cached(this.lints, slug, record.revision, async () => {
      const lint = readLint(await run(this.engineOpts(), 'validate.sh', [slug], { slug, revision: record.revision }));
      // Remembered past this revision only when it proved something (#44).
      if (!lint.timedOut && !lint.crashed) this.knownLints.set(slug, { at: Date.now(), revision: record.revision, lint });
      else this.lintTimeouts.set(slug, Date.now());
      return lint;
    });
  }

  /**
   * Compute the lint off the request, and push it when it lands.
   *
   * Fire-and-forget by design: the caller is a response that has already been
   * built. A failure is swallowed for the same reason — the page rendered
   * without the lint a moment ago and is no worse off, and `GET .../lint` will
   * report the failure to anyone who asks for it directly.
   *
   * The revision is captured, not re-read: by the time this resolves the plan
   * may have been written again, and pushing a lint labelled with the current
   * revision when it was computed against an older one is exactly the kind of
   * stale-but-confident answer the revision key exists to prevent.
   */
  private lintInBackground(slug: string, revision: number): void {
    // Deferred to a later turn, not merely un-awaited.
    //
    // Starting it inline would put `validate.sh` into the engine's 8-slot
    // semaphore alongside the reads this very response is still waiting on —
    // the response would queue behind the walk it just stopped awaiting, which
    // is most of the cost back. A macrotask hop puts it strictly after the
    // response is built. `unref` so a pending lint can never be the reason a
    // process stays alive.
    setTimeout(() => this.lintNow(slug, revision), 0).unref();
  }

  private lintNow(slug: string, revision: number): void {
    // The plan may have been rewritten during the hop, in which case this
    // revision's lint is nobody's answer any more.
    if (this.store?.get(slug)?.revision !== revision) return;
    void this.lint(slug).then((lint) => {
      if (!lint) return;
      // Dropped rather than pushed if the plan moved underneath us: the next
      // read starts a fresh one against the revision that is actually current.
      if (this.store?.get(slug)?.revision !== revision) return;
      this.emit('plan:lint', { slug, revision, lint: this.pageLint(slug, revision) ?? lint });
    }, () => { /* the direct route reports this; a page that never had it is unharmed */ });
  }

  async sessionPlan(slug: string, model?: string): Promise<SessionPlan | null> {
    const record = this.store?.get(slug);
    if (!record?.plan?.phased) return null;
    const alias = model || record.plan.sessionBudget.targetModel || '';
    // This repository's measured boot floor, when the census has one (control-tower
    // phase 59): the engine's `Boot floor:` line and its session floor then say
    // what THIS repository's sessions read first, not the shipped default.
    const boot = this.sizingCensus()?.context.bootMeasured ?? null;
    const env = boot ? { PE_BOOT_FLOOR: String(boot.tokens), PE_BOOT_FLOOR_SAMPLES: String(boot.samples) } : undefined;
    return this.cached(this.sessionPlans, `${slug}::${alias}::${boot?.tokens ?? ''}`, record.revision, async () =>
      readSessionPlan(await run(
        this.engineOpts(), 'phase-graph.sh',
        alias ? [slug, '--session-plan', alias] : [slug, '--session-plan'],
        { slug, revision: record.revision },
        env ? { env } : undefined,
      )));
  }

  /**
   * The board as the terminal draws it — `GET /api/plans/<slug>/board`, and
   * the detail's `boardText` once read for the revision (N-59: the detail
   * never waits for it).
   */
  async boardText(slug: string): Promise<string> {
    const record = this.store?.get(slug);
    if (!record) return '';
    const revision = record.revision;
    const text = readBoardText(await run(this.engineOpts(), 'phase-graph.sh', [slug], { slug, revision }));
    this.boardTexts.set(slug, { revision, text });
    return text;
  }

  /** Each plan's board text as last read, and for which revision — `detail()` carries it only for the current one. */
  private readonly boardTexts = new Map<string, { revision: number; text: string }>();

  /** The boot prompt for a phase, copied verbatim from the engine. */
  async bootPrompt(slug: string, phase: number): Promise<string> {
    const record = this.store?.get(slug);
    if (!record) return '';
    return readText(await run(
      this.engineOpts(), 'phase-graph.sh', [slug, '--boot-prompt', String(phase)],
      { slug, revision: record.revision },
    ));
  }

  /** The end-of-phase banner: board, batching advice and every ready prompt. */
  async nextPhasePrompt(slug: string, completed: string): Promise<string> {
    const record = this.store?.get(slug);
    if (!record) return '';
    return readText(await run(
      this.engineOpts(), 'next-phase-prompt.sh', [slug, completed],
      { slug, revision: record.revision },
    ));
  }

  /**
   * A phase's wait budget, through the engine — the service's twin of
   * `RunnerBase.waitBudgetOf`, for the paths no runner drives: the unsupervised
   * inbox and the boot's overdue ruling. An engine that cannot answer reads as
   * the console default with nothing countersigned.
   */
  async waitBudget(slug: string, phase: number): Promise<WaitBudget> {
    const record = this.store?.get(slug);
    if (!record) return DEFAULT_WAIT_BUDGET;
    try {
      const [line, refs, count] = await Promise.all([
        run(this.engineOpts(), 'phase-graph.sh', [slug, '--wait-budget', String(phase)], { slug, revision: record.revision }),
        run(this.engineOpts(), 'phase-graph.sh', [slug, '--waits-on', String(phase)], { slug, revision: record.revision }),
        // The plan's declared-wait count (control-tower phase 121, #40).
        run(this.engineOpts(), 'phase-graph.sh', [slug, '--wait-count', String(phase)], { slug, revision: record.revision }),
      ]);
      const text = (result: typeof line): string => (result.code === 0 && !result.timedOut ? result.stdout : '');
      return waitBudgetFrom(text(line), text(refs), dateOfRef, text(count));
    } catch {
      return DEFAULT_WAIT_BUDGET;
    }
  }

  /**
   * A gate opened (#371): every open Your turn item bound to it settles —
   * `ServiceRecovery.gateOpened`. `phase: null` asks of every gate-bound item
   * of the plan (its `gate-status.md` changed outside the console). The ids
   * settled.
   */
  protected async gateOpened(_slug: string, _phase: number | null, _opts: { by: string; actor?: Actor }): Promise<string[]> {
    return [];
  }

  /**
   * A gate's answer the console just read after writing it (2026-10-20) —
   * the newest there is, handed to the inbox, which holds its gate answers
   * off the request path (`Service.inboxGates`) and would otherwise draw the
   * gate a press just opened as shut until its refill lands.
   */
  protected gateRead(_slug: string, _phase: number, _gate: GateStatus | null): void {
    /* the inbox's, in Service */
  }

  async gateStatus(slug: string, phase: number) {
    const record = this.store?.get(slug);
    if (!record) return null;
    return readGateStatus(await run(
      this.engineOpts(), 'phase-graph.sh', [slug, '--gate-status', String(phase)],
      { slug, revision: record.revision },
    ));
  }

  /**
   * This console's owner-door mode (control-tower phase 131, #208) —
   * `unenrolled` until phase 148's owner keys: `local` presses what it could
   * before. One reader, so the gate's person test, the router's door check and
   * `/api/state` cannot disagree.
   */
  ownerDoorMode(): OwnerDoorMode {
    return ownerDoorMode();
  }

  /**
   * Approve (or revoke) a phase's gate — the clearance record every gate kind
   * honours (`gate-approve.sh` → docs/handoffs/<slug>/gate-status.md). The
   * verdict is the POSTCONDITION read back from the engine, not the script's
   * exit code, the same shape as activateQa. With `continueRun`, a run that
   * parked on this gate is retried at once — approving from the phase page is
   * one action, not two. Revoking reports the write's own outcome: an auto
   * gate may legitimately still read clear on its own merits afterwards.
   */
  async approveGate(
    slug: string,
    phase: number,
    opts: {
      approve: boolean; by?: string; note?: string; continueRun?: boolean; actor?: Actor;
      /**
       * The door the press came through (control-tower phase 131, #208; a
       * person's press since phase 107, #174): the Gate card's request, a
       * phone's signed Approve (`device`), a supervisor-chat act a person
       * confirmed on its card (that person's door), or the chat on its own
       * (`supervisor`). Only a PERSON's door (`isPersonDoor`: `owner`,
       * `device`, and `local` on a console with no owner key) opens a MANUAL
       * gate, and only one is written through the console's door — absent is
       * no person.
       */
      door?: PressDoor;
      /**
       * A delegate's approval (steady-console phase 26, #564): the grant it is
       * made under. Read live from the engine and held to its scope — the
       * delegate it names (`by`), its phases and class, its expiry, its
       * revocation — and never through a run's lane (`session`), whatever
       * name the press claims. A grant that reaches the gate opens it as
       * `Door: delegated:<id>`; one that does not refuses, and the gate stays shut.
       */
      delegation?: string;
    },
  ): Promise<{ ok: boolean; gate: GateStatus | null; detail: string; resumed?: boolean; status?: number; delegation?: string }> {
    if (!this.flags.allowWrites) {
      return { ok: false, gate: null, detail: 'Writes are disabled. Restart with --allow-writes to enable them.' };
    }
    const record = this.store?.get(slug);
    if (!record || !this.root) return { ok: false, gate: null, detail: `No plan named ${slug}.` };
    const delegation = opts.approve && typeof opts.delegation === 'string' ? opts.delegation.trim() : '';
    if (delegation) {
      const refused = await this.delegatedRefusal(slug, {
        id: delegation, by: opts.by ?? '', cover: 'gates', phase, ...(opts.door ? { door: opts.door } : {}),
      });
      if (refused) return { ok: false, gate: null, status: 403, detail: `Refused: ${refused}. The gate stays shut.` };
    }
    // A manual gate is a person's (#174) — and since phase 131 (#208) the test
    // is the press's DOOR, not its User-Agent: a session's token, the
    // supervisor's bearer or a chat act nobody confirmed is refused here with
    // the sentence that says where a person approves it — before the script is
    // asked, which refuses the same act on its own (`gate-approve.sh`'s door).
    const gateDetail = record.plan?.phases[phase];
    const mode = this.ownerDoorMode();
    const person = isPersonDoor(opts.door, mode);
    const manual = gateKindOf(gateDetail?.gateCheck, gateDetail?.gated ?? false, this.gateVocab) === 'human';
    if (opts.approve && !person && manual && !delegation) {
      log.warn('gate.approve-refused', { slug, phase, by: opts.by, via: opts.actor?.via ?? null, door: opts.door ?? null });
      return {
        ok: false,
        gate: null,
        detail: `Phase ${phase}'s gate is manual — a person's to clear. Approve it on the phase's Gate card in the console `
          + 'or from a notification on your phone; a session, the supervisor or an unconfirmed chat act cannot.',
      };
    }
    // With no owner key a press from this machine is taken as a person's, as it
    // always was — and the approval says so, so nobody reads more into it.
    const unenrolled = opts.approve && manual && opts.door === 'local' && mode === 'unenrolled' && !delegation
      ? ' It came through the local door: this console has no owner key yet, so a press from this machine counts as a person\'s.'
      : '';

    let outcome;
    try {
      outcome = await runWrite(
        planWrite(
          {
            action: 'gate-approve' as const, slug, phase, by: opts.by, reason: opts.note, revoke: !opts.approve,
            ...(delegation ? { delegation } : person ? { door: 'console' as const } : {}),
          },
          { root: this.root.path, docsDir: this.root.docsDir, noteMax: this.gateVocab.noteMax },
        ),
        { scriptsDir: this.flags.scriptsDir, root: this.root.path },
      );
    } catch (error) {
      // A note over the one limit (#568) is the request's fault — refused, never cut.
      return { ok: false, gate: null, detail: (error as Error).message, ...(error instanceof WriteError ? { status: 400 } : {}) };
    }

    // The write touched one file of one plan (`gate-status.md`, which moves
    // that plan's revision), so that plan alone is read again — never the
    // portfolio: dropping every plan's cached board made the next page read
    // re-shell 186 plans on the hub, ~45 s after each press (2026-10-20).
    this.reread(slug);
    const gate = await this.gateStatus(slug, phase);
    this.gateRead(slug, phase, gate);
    const ok = opts.approve ? Boolean(gate?.clear) : outcome.ok;
    log.info('gate.approve', {
      slug, phase, approve: opts.approve, ok, by: opts.by, code: outcome.code,
      door: delegation ? `delegated:${delegation}` : opts.door ?? null, ...(delegation ? { delegation } : {}),
    });
    // Every use of a grant is recorded as what it is (#564): once, under the
    // key the record's fold reads the same row by, so a restart writes no second line.
    if (ok && delegation) {
      this.delegationEvents().note(`used:${slug}:${delegation}:gate:${phase}:${new Date().toISOString().slice(0, 10)}`, 'gate.delegation-used', {
        slug, id: delegation, delegate: opts.by ?? null, kind: 'gate', phase, door: opts.door ?? null,
      });
    }
    // Every Your turn item bound to this gate settles with it (#371): its
    // proof reads the gate's row, and the gate now reads clear.
    if (ok && opts.approve) {
      try { await this.gateOpened(slug, phase, { by: opts.by ?? opts.actor?.by ?? 'a person', ...(opts.actor ? { actor: opts.actor } : {}) }); } catch (error) {
        log.warn('human-steps.clock-failed', { pass: 'gate-opened', error: (error as Error)?.message ?? String(error) });
      }
    }
    // A gate a person approved is Done on Your turn (turn-by-turn phase 5): a
    // gate writes no run journal line, so its settled record is kept here.
    if (ok && opts.approve && (person || delegation)) {
      this.recordSettled({
        item: inboxItemId({ kind: 'gate', slug, phase }), at: new Date().toISOString(), source: 'gate', outcome: 'passed',
        by: opts.by ?? opts.actor?.by ?? 'a person', title: `Open the gate on Phase ${phase} of ${slug}`,
        what: delegation ? `Approved the gate under delegation ${delegation}` : 'Approved the gate', slug, phase,
      });
    }

    let resumed = false;
    if (ok && opts.approve && opts.continueRun) {
      try {
        // "Approve and continue" is a person's press on the gate — the
        // request's own actor, through the operator's door.
        resumed = Boolean(await this.retryPhase(slug, phase, undefined, pressActor(opts.actor ?? asActor(opts.by, 'Service.approveGate'))));
      } catch (error) {
        return {
          ok, gate, detail: `Gate approved, but the run did not continue: ${(error as Error).message}`,
        };
      }
    }
    return {
      ok,
      gate,
      ...(resumed ? { resumed } : {}),
      ...(delegation && ok ? { delegation } : {}),
      detail: ok
        ? (opts.approve
          ? `Gate approved for ${slug} phase ${phase}${delegation ? ` by ${opts.by} under delegation ${delegation}` : ''}${resumed ? ' — the run is continuing' : ''}.${unenrolled}`
          : `Gate approval revoked for ${slug} phase ${phase} — the gate is back in force.`)
        : (outcome.stderr || outcome.stdout).trim() || 'The write did not change the gate.',
    };
  }

  /* ---------------------------------------------------------------- *
   * Gate delegations (steady-console phase 26, #564, N-23)
   * ---------------------------------------------------------------- */

  private delegationRecord: DelegationEvents | null = null;

  /** The once-only record of what happened to the grants — granted, used, revoked, expired, refused. */
  delegationEvents(): DelegationEvents {
    this.delegationRecord ??= new DelegationEvents(join(INSTANCE_STATE_DIR, 'gate-delegation-events.ndjson'));
    return this.delegationRecord;
  }

  /**
   * Why a delegate's press is refused, or null when its grant carries it — the
   * one test the gate route, the card route and the supervisor's two tools
   * share. The door first: a run's lane (`session`) never acts as a delegate,
   * whatever name it claims, and the console's own door and a checker carry no
   * delegation. Then the grant, read LIVE from the engine (a grant expires on
   * the clock): it must be this plan's, live, name the delegate the press
   * names, cover what is pressed and — for a gate — reach that phase's gate.
   * A read that died is "could not be read", never "delegated". Every refusal
   * is recorded (`gate.delegation-refused`).
   */
  async delegatedRefusal(
    slug: string, press: { id: string; by: string; cover: string; door?: PressDoor; phase?: number; card?: string },
  ): Promise<string | null> {
    const why = await (async (): Promise<string | null> => {
      if (press.door === 'session') return 'a lane of a run never acts as a delegate, whatever name it claims';
      if (!press.door || press.door === 'checker' || press.door === 'console') {
        return `the ${press.door ?? 'unnamed'} door carries no delegation — a delegate presses through this machine's console or the supervisor`;
      }
      if (!/^[0-9a-f]{12}$/.test(press.id)) return 'a delegation is named by its grant id: twelve hex characters';
      if (!press.by.trim()) return 'a delegate\'s press names the delegate (`by`)';
      const read = await readDelegations(this.engineOpts(), slug, press.cover === 'gates' ? press.phase : undefined);
      if (read.kind === 'unreadable') return `${slug}'s delegations could not be read (${read.detail}) — a grant that cannot be read carries nothing`;
      return delegationReaches(read.grants.find((grant) => grant.id === press.id), {
        id: press.id, slug, by: press.by.trim(), cover: press.cover,
      });
    })();
    if (why) {
      this.delegationEvents().note(`refused:${slug}:${press.id}:${Date.now()}:${randomBytes(4).toString('hex')}`, 'gate.delegation-refused', {
        slug, id: press.id, by: press.by, door: press.door ?? null, cover: press.cover,
        ...(press.phase ? { phase: press.phase } : {}), ...(press.card ? { card: press.card } : {}), why,
      });
    }
    return why;
  }

  /**
   * Delegate a plan's manual gates — and, as `covers` says, its approval
   * cards — to a named delegate until an expiry (steady-console phase 26,
   * #564). A PERSON's press only: the router already refused an agent's door
   * and asked the owner's fresh touch on a console with a key; here a press
   * that is not a person's door is refused again, and `gate-approve.sh`
   * refuses any door but the console's and a terminal on its own. A grant is
   * immutable: wider or longer is a NEW grant.
   */
  async grantGateDelegation(
    slug: string,
    grant: { delegate: string; expires: string; phases?: number[]; class?: string; covers?: string[]; by?: string; actor?: Actor; door?: PressDoor },
  ): Promise<{ ok: boolean; status: number; detail: string; grant?: Delegation }> {
    if (!this.flags.allowWrites) return { ok: false, status: 403, detail: 'Writes are disabled. Restart with --allow-writes to enable them.' };
    const record = this.store?.get(slug);
    if (!record?.plan || !this.root) return { ok: false, status: 404, detail: `No plan named ${slug}.` };
    if (!isPersonDoor(grant.door, this.ownerDoorMode())) {
      this.delegationEvents().note(`refused:${slug}:grant:${Date.now()}:${randomBytes(4).toString('hex')}`, 'gate.delegation-refused', {
        slug, delegate: grant.delegate, door: grant.door ?? null, why: 'a grant comes only through a person\'s door',
      });
      return { ok: false, status: 403, detail: `A delegation of ${slug}'s gates is a person's to grant — the ${grant.door ?? 'unnamed'} door grants nothing.` };
    }
    let outcome;
    try {
      outcome = await runWrite(
        planWrite({
          action: 'gate-delegate', slug, delegate: grant.delegate, expires: grant.expires,
          ...(grant.phases?.length ? { phases: grant.phases } : {}), ...(grant.class ? { class: grant.class } : {}),
          ...(grant.covers?.length ? { covers: grant.covers } : {}),
          by: grant.by ?? grant.actor?.by, door: 'console',
        }, { root: this.root.path, docsDir: this.root.docsDir }),
        { scriptsDir: this.flags.scriptsDir, root: this.root.path },
      );
    } catch (error) {
      return { ok: false, status: error instanceof WriteError ? 400 : 500, detail: (error as Error).message };
    }
    const id = /delegation ([0-9a-f]{12}) to /.exec(`${outcome.stdout ?? ''}`)?.[1];
    if (!outcome.ok || !id) {
      return { ok: false, status: outcome.code === 2 ? 400 : 409, detail: `${outcome.stderr || outcome.stdout}`.trim() || 'The grant was not written.' };
    }
    this.reread(slug);
    const read = await readDelegations(this.engineOpts(), slug);
    const made = read.kind === 'ok' ? read.grants.find((one) => one.id === id) : undefined;
    if (made) foldDelegationEvents(this.delegationEvents(), slug, [made]);
    return {
      ok: true, status: 200, ...(made ? { grant: made } : {}),
      detail: `Delegated ${slug}'s gates to ${grant.delegate}${made ? ` until ${made.expires}` : ''} (delegation ${id}).`,
    };
  }

  /** End a grant — from any door: ending one only takes authority away. */
  async revokeGateDelegation(
    slug: string, id: string, opts: { by?: string; actor?: Actor; door?: PressDoor } = {},
  ): Promise<{ ok: boolean; status: number; detail: string; grant?: Delegation }> {
    if (!this.flags.allowWrites) return { ok: false, status: 403, detail: 'Writes are disabled. Restart with --allow-writes to enable them.' };
    if (!this.store?.get(slug) || !this.root) return { ok: false, status: 404, detail: `No plan named ${slug}.` };
    let outcome;
    try {
      outcome = await runWrite(
        planWrite({
          action: 'gate-delegate', slug, revokeDelegation: id, by: opts.by ?? opts.actor?.by,
          ...(isPersonDoor(opts.door, this.ownerDoorMode()) ? { door: 'console' as const } : {}),
        }, { root: this.root.path, docsDir: this.root.docsDir }),
        { scriptsDir: this.flags.scriptsDir, root: this.root.path },
      );
    } catch (error) {
      return { ok: false, status: error instanceof WriteError ? 400 : 500, detail: (error as Error).message };
    }
    if (!outcome.ok) {
      const text = `${outcome.stderr || outcome.stdout}`.trim();
      return { ok: false, status: /holds no delegation/.test(text) ? 404 : 409, detail: text || 'The grant was not ended.' };
    }
    this.reread(slug);
    const read = await readDelegations(this.engineOpts(), slug);
    const ended = read.kind === 'ok' ? read.grants.find((one) => one.id === id) : undefined;
    if (ended) foldDelegationEvents(this.delegationEvents(), slug, [ended]);
    return { ok: true, status: 200, ...(ended ? { grant: ended } : {}), detail: `Delegation ${id} of ${slug}'s gates is revoked.` };
  }

  /**
   * Every grant of every plan, as the engine reads it now — Settings ▸
   * Permissions' list. Reading is also when the record learns what happened
   * since: a grant made in a person's terminal (granted), one past its expiry
   * (expired), one ended (revoked) and each gate row a delegate wrote (used),
   * each logged once. A plan whose grants cannot be read is named, never
   * dropped and never read as holding none.
   */
  async gateDelegations(): Promise<{ grants: Delegation[]; unreadable: { slug: string; detail: string }[] }> {
    const grants: Delegation[] = [];
    const unreadable: { slug: string; detail: string }[] = [];
    if (!this.store || !this.root) return { grants, unreadable };
    const handoffs = this.root.handoffsDir ?? (this.root.docsDir ? join(this.root.docsDir, 'handoffs') : null);
    if (!handoffs) return { grants, unreadable };
    for (const record of this.store.list()) {
      if (record.kind !== 'plan') continue;
      const dir = join(handoffs, record.slug);
      if (!existsSync(join(dir, 'gate-delegations.md'))) continue;
      const read = await readDelegations(this.engineOpts(), record.slug);
      if (read.kind === 'unreadable') { unreadable.push({ slug: record.slug, detail: read.detail }); continue; }
      let uses: ReturnType<typeof delegatedRows> = [];
      try { uses = delegatedRows(readFileSync(join(dir, 'gate-status.md'), 'utf8')); } catch { /* no gate rows yet */ }
      foldDelegationEvents(this.delegationEvents(), record.slug, read.grants, uses);
      grants.push(...read.grants);
    }
    return { grants, unreadable };
  }


  /** A plan's grants as the engine reads them now (the inbox's gate items, the Gate card). */
  async planDelegations(slug: string, phase?: number): Promise<Delegation[] | null> {
    const handoffs = this.root?.handoffsDir ?? (this.root?.docsDir ? join(this.root.docsDir, 'handoffs') : null);
    if (!handoffs || !existsSync(join(handoffs, slug, 'gate-delegations.md'))) return [];
    const read = await readDelegations(this.engineOpts(), slug, phase);
    return read.kind === 'ok' ? read.grants : null;
  }

  /* ---------------------------------------------------------------- *
   * Review — the diff, and the verdict on it (`review.ts`)
   * ---------------------------------------------------------------- */

  /**
   * A phase's diff, with this console's verdict on it.
   *
   * Read-only and unflagged. Looking at what a session changed is display —
   * the same class as reading its handoff — and a console started with no
   * flags at all is exactly where an operator most wants to check the work
   * before deciding whether to turn anything on.
   */
  async phaseReview(
    slug: string, phase: number, opts: { base?: string; tip?: string } = {},
  ): Promise<{ diff: PhaseDiff; review: ReviewRecord | null; staleTip: boolean } | null> {
    const record = this.store?.get(slug);
    if (!record || !this.root) return null;
    const handoff = handoffFor(record, phase);
    const diff = await phaseDiff({
      root: this.root.path,
      slug,
      phase,
      ...(handoff?.path ? { handoffPath: handoff.path } : {}),
      ...(record.handoffDir ? { handoffDir: record.handoffDir } : {}),
      ...(opts.base ? { base: opts.base } : {}),
      ...(opts.tip ? { tip: opts.tip } : {}),
    });
    const review = this.reviews.get(slug, phase) ?? null;
    // The one thing only this call can answer: was the verdict given on THIS
    // tip? Computed here rather than in `detail()` because it needs the window,
    // and the window is a `git log` — per phase, that would make opening a plan
    // cost N subprocesses to decorate a chip nobody asked to see.
    const staleTip = Boolean(
      review?.tip && diff.window.tip && review.tip !== diff.window.tip,
    );
    return { diff, review, staleTip };
  }

  /* ---------------------------------------------------------------- *
   * Landing — how a finished plan leaves the machine (`landing.ts`)
   * ---------------------------------------------------------------- */

  /** `runs/<instance>/<slug>/landing`, or null with no source root open. */
  protected landingDir(slug: string): string | null {
    return this.root ? join(STATE_DIR, 'runs', instanceId(this.root.path), slug, 'landing') : null;
  }

  /**
   * The plan's landing: the branch it sits on, the range it would carry, and
   * the packet if one has been composed.
   *
   * Read-only and unflagged, like the review. The branch state and the commit
   * count are the operator's answer to "is this finished work actually
   * anywhere?" — the question a console with no flags on is exactly the right
   * place to ask, and answering it costs two `git rev-parse`s.
   *
   * `finished` is the board's, not a guess: every phase `done`. It decides how
   * loudly the card presents itself, never whether composing is allowed — a
   * half-finished plan whose first phases need handing to somebody else is a
   * real use, and refusing it would only teach people to wait.
   */
  async landing(slug: string): Promise<{
    slug: string;
    repo: BranchState;
    window: LandingWindow;
    commitCount: number;
    finished: boolean;
    packet: LandingPacket | null;
    /** Composing is a write; the card says so instead of offering a button that 403s. */
    writable: boolean;
  } | null> {
    const record = this.store?.get(slug);
    if (!record || !this.root) return null;
    const dir = this.landingDir(slug);

    const repo = await branchState(this.root.path);
    const window = repo.available
      ? await planWindow({
        root: this.root.path,
        ...(record.planPath ? { planPath: record.planPath } : {}),
        ...(record.handoffDir ? { handoffDir: record.handoffDir } : {}),
      })
      : { kind: 'none' as const, note: 'That source directory is not a git repository.' };

    // The count, not the list: the plan page wants "34 commits", and the list
    // is what the composed packet carries. Asking for the range's whole log to
    // render one number is the shape that made `staleTip` expensive in P13.
    const commits = repo.available && window.kind !== 'none'
      ? await commitsInRange(this.root.path, window.base, repo.branch ?? 'HEAD', 1_000)
      : [];

    const board = await this.board(slug);
    const finished = board.phased
      && board.done.length > 0
      && board.ready.length === 0 && board.waiting.length === 0
      && board.inProgress.length === 0 && board.stuck.length === 0;

    return {
      slug,
      repo,
      window,
      commitCount: commits.length,
      finished,
      packet: dir ? readLanding(dir) ?? null : null,
      writable: this.flags.allowWrites,
    };
  }

  /**
   * Write the landing packet — a bundle and a patch series, on this machine.
   *
   * `--allow-writes`, and no more than that. It creates files under the run's
   * own state directory and runs two git verbs that touch no ref and no remote
   * (`git.ts` §Landing plumbing), so it is the same class of act as recording a
   * verdict: it changes this console's state, never the repository's and never
   * anybody else's. Pushing what it produces stays a person's decision, which
   * is the entire reason the packet is a file.
   */
  async composeLandingPacket(
    slug: string, opts: { base?: string; tip?: string } = {},
  ): Promise<{ ok: boolean; packet: LandingPacket | null; detail: string }> {
    if (!this.flags.allowWrites) {
      return { ok: false, packet: null, detail: 'Writes are disabled. Restart with --allow-writes to enable them.' };
    }
    const record = this.store?.get(slug);
    const dir = this.landingDir(slug);
    if (!record || !this.root || !dir) {
      return { ok: false, packet: null, detail: `No plan named ${slug} in the open source directory.` };
    }
    const outcome = await composeLanding({
      root: this.root.path,
      slug,
      dir,
      ...(record.planPath ? { planPath: record.planPath } : {}),
      ...(record.handoffDir ? { handoffDir: record.handoffDir } : {}),
      ...(opts.base ? { base: opts.base } : {}),
      ...(opts.tip ? { tip: opts.tip } : {}),
    });
    log.info('landing.compose', {
      slug, ok: outcome.ok, commits: outcome.packet?.commitCount, files: outcome.packet?.files.length,
    });
    if (outcome.ok) this.emit('landing', { slug, at: outcome.packet.at });
    return outcome.ok
      ? { ok: true, packet: outcome.packet, detail: outcome.detail }
      : { ok: false, packet: null, detail: outcome.detail };
  }

  /**
   * The absolute path of one artefact, or null.
   *
   * The manifest is the whitelist — see `landingFile`. Resolving through it
   * rather than sanitising the requested name is what makes a traversal
   * uninteresting: a name is served because the packet says it exists.
   */
  landingArtifact(slug: string, name: string): string | null {
    const dir = this.landingDir(slug);
    return dir ? landingFile(dir, name) : null;
  }

  /**
   * Everything an auto reviewer needs to read a phase: its diff, what it was
   * asked to deliver, and how it was meant to prove it.
   *
   * Null when there is no plan or no source root — the runner journals that as
   * a skip rather than reviewing a diff it could not resolve.
   */
  async reviewerFacts(
    slug: string, phase: number, policy: ReviewerVerdictPolicy,
  ): Promise<ReviewerFacts | null> {
    const record = this.store?.get(slug);
    if (!record || !this.root) return null;
    const handoff = handoffFor(record, phase);
    const detail = record.plan?.phases[phase];
    const diff = await phaseDiff({
      root: this.root.path,
      slug,
      phase,
      ...(handoff?.path ? { handoffPath: handoff.path } : {}),
      ...(record.handoffDir ? { handoffDir: record.handoffDir } : {}),
    });
    // `extractCommands` returns `{ commands, notRun }` — the second half is
    // the leads that cannot run on this machine, which is the verifier's
    // business and not a reviewer's.
    const commands = detail?.verification ? extractCommands(detail.verification).commands : [];
    return {
      slug,
      phase,
      ...(detail?.title ? { title: detail.title } : {}),
      // The plan's own words, not a paraphrase: a reviewer told what the phase
      // "was about" reviews an impression, and the exit criteria are the only
      // text in this system that says what finished MEANS for this phase.
      ...(detail?.exitCriteria ? { exitCriteria: detail.exitCriteria } : {}),
      ...(commands.length ? { verification: { commands } } : {}),
      diff,
      policy,
    };
  }

  /**
   * Store what a reviewer session found: the verdict, then each finding as an
   * ordinary comment.
   *
   * Ordinary on purpose — a finding is written through the same `addComment`
   * an operator's own comment uses, so Send back composes one follow-up over
   * both without knowing which came from a machine. `by` is what tells them
   * apart, and it is stamped here rather than trusted from the session.
   */
  recordReviewerReport(slug: string, phase: number, report: ReviewerReport): void {
    const by = 'auto-reviewer';
    this.reviews.set(slug, phase, {
      verdict: report.verdict,
      ...(report.note ? { note: report.note } : {}),
      by,
    });
    for (const f of report.findings) {
      this.reviews.addComment(slug, phase, {
        path: f.path,
        ...(f.line != null ? { line: f.line } : {}),
        ...(f.side ? { side: f.side } : {}),
        body: f.body,
        by,
      });
    }
    this.invalidateAll();
    this.emit('review', { slug, phase, verdict: report.verdict });
  }

  /**
   * Add, resolve or delete an inline comment on a phase's diff.
   *
   * Behind `--allow-writes` like the verdict, and for a subtler reason than
   * the verdict's: a comment is not itself a hold, but Send back turns a
   * comment set into a re-boarded phase, and a read-only console must not be
   * able to put a finished phase back to work by two clicks.
   */
  async commentOnReview(
    slug: string, phase: number,
    input:
      | { action: 'add'; path: string; line?: number; side?: CommentSide; hunk?: string; code?: string; body: string; by?: string }
      | { action: 'resolve' | 'unresolve' | 'delete'; id: string },
  ): Promise<{ ok: boolean; review: ReviewRecord | null; detail: string }> {
    if (!this.flags.allowWrites) {
      return { ok: false, review: null, detail: 'Writes are disabled. Restart with --allow-writes to enable them.' };
    }
    const record = this.store?.get(slug);
    if (!record || !this.root) return { ok: false, review: null, detail: `No plan named ${slug}.` };

    let review: ReviewRecord | null = null;
    let detail = '';
    if (input.action === 'add') {
      const body = (input.body ?? '').trim();
      if (!body) return { ok: false, review: null, detail: 'A comment needs something in it.' };
      if (!input.path) return { ok: false, review: null, detail: 'A comment needs the file it is about.' };
      review = this.reviews.addComment(slug, phase, {
        path: input.path,
        ...(Number.isInteger(input.line) ? { line: input.line } : {}),
        ...(input.side ? { side: input.side } : {}),
        ...(input.hunk ? { hunk: input.hunk } : {}),
        ...(input.code ? { code: input.code } : {}),
        body,
        ...(input.by ? { by: input.by } : {}),
      });
      if (!review) {
        return {
          ok: false, review: null,
          detail: `Phase ${phase} already has ${MAX_COMMENTS} comments — send the phase back before adding more.`,
        };
      }
      detail = `Comment added on ${slug} phase ${phase}.`;
    } else if (input.action === 'delete') {
      review = this.reviews.removeComment(slug, phase, input.id);
      detail = review ? 'Comment deleted.' : `There is no comment ${input.id} on ${slug} phase ${phase}.`;
    } else {
      review = this.reviews.resolveComment(slug, phase, input.id, input.action === 'resolve');
      detail = review
        ? (input.action === 'resolve' ? 'Comment marked answered.' : 'Comment reopened.')
        : `There is no comment ${input.id} on ${slug} phase ${phase}.`;
    }
    if (!review) return { ok: false, review: null, detail };

    log.info('review.comment', { slug, phase, action: input.action, comments: review.comments?.length ?? 0 });
    this.invalidateAll();
    this.emit('review', { slug, phase, verdict: review.verdict });
    return { ok: true, review, detail };
  }

  /**
   * Send a reviewed phase back to work with its comments as the instruction.
   *
   * The prompt is composed HERE, from the stored comments, and never taken
   * from the request body. Same rule the QA and recovery briefings follow in
   * `agent.ts`: a browser names WHICH phase to send back, never what the
   * session is told — otherwise the review surface is an arbitrary
   * prompt-injection endpoint wearing a review's name.
   *
   * `--allow-run` and not `--allow-writes`: this spawns a session that edits a
   * repository. Reading a diff, recording a verdict and starting work on it
   * are three different permissions and this is the third.
   */
  async sendBackReview(
    slug: string, phase: number, opts: { by?: string } = {},
  ): Promise<{ ok: boolean; detail: string; followUp?: string; boarded?: boolean }> {
    if (!this.flags.allowRun) {
      return { ok: false, detail: 'Running sessions is disabled. Restart with --allow-run to enable it.' };
    }
    const record = this.store?.get(slug);
    if (!record || !this.root) return { ok: false, detail: `No plan named ${slug}.` };

    const review = this.reviews.get(slug, phase);
    const comments = review?.comments ?? [];
    const open = comments.filter((c) => !c.resolved);
    if (!open.length && !review?.note) {
      // Nothing to say means nothing to send. Re-boarding here would look
      // exactly like a Retry to the phase and exactly like a follow-up to the
      // operator, which is the worst of both.
      return {
        ok: false,
        detail: `There is nothing to send back on ${slug} phase ${phase} — no unresolved comments and no note.`,
      };
    }

    const followUp = composeFollowUp({
      slug, phase, comments,
      ...(review?.verdict ? { verdict: review.verdict } : {}),
      ...(review?.note ? { note: review.note } : {}),
      ...(review?.by ? { by: review.by } : {}),
    });

    // `runnerFor` MAKES a runner when there is none, so a missing run is not
    // detectable here — it is detectable inside `sendBack`, which refuses an
    // unloaded state by name. Letting that refusal be the single answer keeps
    // one message for one condition instead of two that can drift.
    const outcome = this.runnerFor(slug).sendBack(phase, followUp, opts.by ?? 'console');
    if (!outcome.ok) return { ok: false, detail: outcome.reason, followUp };

    log.info('review.send-back', { slug, phase, comments: open.length, boarded: outcome.boarded });
    this.invalidateAll();
    this.emit('review', { slug, phase, verdict: review?.verdict ?? null });
    return {
      ok: true,
      followUp,
      boarded: outcome.boarded,
      detail: `Phase ${phase} of ${slug} was sent back with ${open.length} comment`
        + `${open.length === 1 ? '' : 's'}`
        + (outcome.boarded
          ? ' — the run will board it next.'
          : ' — it is queued; start or resume the run to board it.'),
    };
  }

  /**
   * Record (or withdraw) a verdict on a phase's diff.
   *
   * Behind `--allow-writes` — not because it touches the repository (it does
   * not; the verdict lives under `runs/`) but because `requested-changes`
   * HOLDS every dependent phase from boarding, and a console the operator
   * started read-only should not be able to stop a run.
   */
  async setReview(
    slug: string, phase: number,
    input: { verdict: ReviewVerdict | 'withdraw'; note?: string; by?: string; base?: string; tip?: string },
  ): Promise<{ ok: boolean; review: ReviewRecord | null; detail: string }> {
    if (!this.flags.allowWrites) {
      return { ok: false, review: null, detail: 'Writes are disabled. Restart with --allow-writes to enable them.' };
    }
    const record = this.store?.get(slug);
    if (!record || !this.root) return { ok: false, review: null, detail: `No plan named ${slug}.` };

    if (input.verdict === 'withdraw') {
      const had = this.reviews.clear(slug, phase);
      log.info('review.withdraw', { slug, phase, had });
      this.invalidateAll();
      this.emit('review', { slug, phase, verdict: null });
      return {
        ok: had,
        review: null,
        detail: had
          ? `Review withdrawn for ${slug} phase ${phase} — nothing is held by it any more.`
          : `There was no review on ${slug} phase ${phase}.`,
      };
    }
    if (!isReviewVerdict(input.verdict)) {
      return { ok: false, review: null, detail: `Unknown verdict "${String(input.verdict)}".` };
    }

    const review = this.reviews.set(slug, phase, {
      verdict: input.verdict,
      ...(input.note ? { note: input.note } : {}),
      ...(input.by ? { by: input.by } : {}),
      ...(input.base ? { base: input.base } : {}),
      ...(input.tip ? { tip: input.tip } : {}),
    });
    log.info('review.record', { slug, phase, verdict: review.verdict, by: review.by });
    this.invalidateAll();
    this.emit('review', { slug, phase, verdict: review.verdict });
    return {
      ok: true,
      review,
      detail: review.verdict === 'requested-changes'
        ? `Changes requested on ${slug} phase ${phase} — every phase that depends on it is held until this is approved or withdrawn.`
        : review.verdict === 'approved'
          ? `Phase ${phase} of ${slug} approved.`
          : `Note recorded on ${slug} phase ${phase} — nothing is held by it.`,
    };
  }


  async qaPrompt(slug: string, phase: number): Promise<string> {
    const record = this.store?.get(slug);
    if (!record) return '';
    return readText(await run(
      this.engineOpts(), 'phase-graph.sh', [slug, '--qa-prompt', String(phase)],
      { slug, revision: record.revision },
    ));
  }

  async memoryBlock(slug: string): Promise<string> {
    const record = this.store?.get(slug);
    if (!record) return '';
    return readText(await run(
      this.engineOpts(), 'phase-graph.sh', [slug, '--memory-block'],
      { slug, revision: record.revision },
    ));
  }

  /**
   * What earlier phases left for phase N — handoff notes, deferral rulings and
   * boot-deliverable mail, in the order the phase's own boot prompt carries
   * them.
   *
   * Asked of the ENGINE rather than of `parse/notes.ts`, even though the twin
   * is right there: the engine is what the session will actually be handed,
   * and a drawer that showed a second reading of the same files would be a
   * page quietly disagreeing with the prompt. The twin's job is to be held to
   * this answer by `notes-boot-parity.test.ts`, not to replace it.
   *
   * NOT cached by revision alone: a message or a ruling is appended to a
   * ledger OUTSIDE `docs/`, so the plan's revision does not move when one
   * arrives. `revision` still keys the entry, and the ledgers' own writers
   * invalidate — see `Runner.boardPhase`, which drops the slug's entries
   * before it reads the boot prompt.
   */
  async notes(slug: string, phase: number): Promise<Note[]> {
    const record = this.store?.get(slug);
    if (!record) return [];
    return readNotes(await run(
      this.engineOpts(), 'phase-graph.sh', [slug, '--notes', String(phase)],
      { slug, revision: record.revision },
    ));
  }

  /* ---------------------------------------------------------------- *
   * Composed views
   * ---------------------------------------------------------------- */

  /**
   * `planRuns` is an OPTIONAL pre-read of this plan's run files.
   *
   * `detail()` needs the same directory scan for its own verification pass, and
   * used to do it separately — one `listRuns` here and another there, over the
   * same directory, in the same request, for facts that cannot differ between
   * them. The caller that already has them passes them in; every other caller
   * is unchanged.
   */
  protected async context(record: PlanRecord, planRuns?: RunState[]): Promise<PlanContext> {
    const [board, qaMode] = await Promise.all([this.board(record.slug), this.qaMode(record.slug)]);
    // The plan's runs ride along for the record-vs-board check (`healthIssues`
    // `record-ahead-of-board`): a run file is the only place a phase can read
    // done while the board does not. From the run index (steady-console phase
    // 6, N-56) — a summary per run, never a parse — unless the caller already
    // holds the records (`detail()`).
    if (!this.root || !record.plan?.phased) return { record, board, qaMode, runs: [] };
    const runs = planRuns
      ? planRuns.map((run) => ({
        id: run.id, status: run.status, phases: run.phases,
        // …and its start-door answers, so plan health does not report as
        // unanswered a command the operator already approved.
        ...(run.verifyApprovals ? { verifyApprovals: run.verifyApprovals } : {}),
      }))
      : runSummaries(this.root.path, record.slug);
    return { record, board, qaMode, runs };
  }

  /**
   * A plan's context from what this console ALREADY knows, without a read of
   * the engine (#681) — or `undefined` when no board of the plan was ever read
   * (there is then nothing to show but the read itself).
   *
   * The board is this revision's when it has landed and proved something, else
   * the last good one — this process's, or the one before the restart — marked
   * stale with its age, `pageBoard`'s rule. The QA regime is this revision's
   * when it has landed, else the last one the engine answered, else `unknown`,
   * which raises no QA row: the reading a failed read has always given.
   *
   * For a build that answers a PAGE and may not wait: the inbox's. It was
   * `await board()` for every plan, so the first Your turn after a restart
   * waited for the engine to read all 213 of the hub's plans — 74.7 s — and
   * every later one waited again each time a session wrote a handoff. Nothing
   * that ACTS reads this: the healer, the runs and a press at a door keep
   * reading the engine, and a stale board never resolves a run.
   */
  protected contextKnown(record: PlanRecord): PlanContext | undefined {
    if (!this.root || !record.plan?.phased) return undefined;
    const landed = this.settled(this.boards, record.slug, record.revision);
    let board: Board | undefined = landed && !landed.timedOut && !landed.unreadable ? landed : undefined;
    if (!board) {
      const good = this.lastGoodBoard(record.slug);
      if (!good) return undefined;
      board = { ...good.board, stale: { at: good.at, ageMs: Math.max(0, Date.now() - good.at) } };
    }
    const regime = this.settled(this.qaModes, record.slug, record.revision);
    const qaMode: QaMode = regime && !regime.unreadable
      ? regime
      : this.lastQaModes.get(record.slug) ?? this.keptQaMode(record) ?? { mode: 'unknown' };
    return { record, board, qaMode, runs: runSummaries(this.root.path, record.slug) };
  }

  /** `context()` with the board a page shows (`pageBoard`) — the plan page, the list and the portfolio (#44). */
  private async pageContext(record: PlanRecord, planRuns?: RunState[]): Promise<PlanContext> {
    const ctx = await this.context(record, planRuns);
    const board = this.pageBoard(ctx.board, record.slug);
    return board === ctx.board ? ctx : { ...ctx, board };
  }

  private toSummary(ctx: PlanContext, ownSamples?: EtaSample[], ownMissing?: number): PlanSummary {
    const stats = planStats(ctx, this.sizing, this.mcpSizing, this.sizingCensus()?.sessions);
    const issueCounts = { error: 0, warning: 0, info: 0 };
    for (const issue of stats.issues) issueCounts[issue.severity]++;
    // `remainingWork` already excludes done phases by weight; the phase count
    // beside it is only metadata on the estimate, so it is derived rather than
    // recomputed from the graph a second time.
    const plan = ctx.record.plan;
    const open = (plan?.graph ?? []).filter((r) => ctx.board.states[r.phase] !== 'done').map((r) => r.phase);
    const facts = etaPhaseFacts(plan, (phase) => this.weightOfPhase(plan, phase));
    const eta = etaFrom(this.planRate(stats.slug, ownSamples, ownMissing), {
      weight: stats.remainingWeight,
      phases: Math.max(0, stats.phases - stats.done),
      floors: remainingFloors(facts, open),
    });
    return {
      ...stats,
      ...this.progressOf(ctx, stats.phases),
      engineError: ctx.board.error,
      ...(ctx.board.stale ? { boardStale: ctx.board.stale } : {}),
      issueCounts,
      hasHandoffs: ctx.record.handoffs.length > 0,
      ...(eta && !ctx.board.error ? { eta } : {}),
    };
  }

  /**
   * What a summary may claim about progress (control-tower phase 84, #96). A
   * board the engine could not read this time — it failed, or it timed out —
   * is `unknown`, never "done 0, 0 %", which is what the empty board it falls
   * back to used to summarise as while `boardText` beside it said 41/72. The
   * last good reading rides beside the word with its age: the one the page is
   * already drawing (a timed-out read, #44), else the one this console — or
   * the one before its restart — last took. With no reading anywhere, `done`
   * and `percent` are null: nothing was read, so nothing is claimed.
   */
  private progressOf(ctx: PlanContext, phases: number): Partial<PlanSummary> {
    const board = ctx.board;
    if (!board.error && !board.stale) return {};
    const now = Date.now();
    const good = board.stale ? { at: board.stale.at, board } : this.lastGoodBoard(ctx.record.slug);
    const lastGood = good ? {
      done: good.board.done.length,
      phases,
      percent: phases ? Math.round((good.board.done.length / phases) * 100) : 0,
      at: good.at,
      ageMs: Math.max(0, now - good.at),
    } : undefined;
    return {
      progress: 'unknown',
      ...(lastGood ? { lastGood } : {}),
      ...(board.error ? { done: null, percent: null } : {}),
    };
  }

  /**
   * `GET /api/plans`. A plan the person hid is left out (steady-console phase 7,
   * N-33, #611) unless `withHidden` asks for them, and then every plan comes
   * and each hidden one carries `hidden: true` — the Plans toolbar's "N hidden"
   * list reads exactly that.
   */
  async summaries(opts: { withHidden?: boolean } = {}): Promise<PlanSummary[]> {
    const hidden = new Set(this.prefs.hiddenPlans ?? []);
    const records = (this.store?.list() ?? []).filter((r) => opts.withHidden || !hidden.has(r.slug));
    const contexts = await Promise.all(records.map((r) => this.pageContext(r)));
    return contexts
      .map((ctx) => (hidden.has(ctx.record.slug) ? { ...this.toSummary(ctx), hidden: true as const } : this.toSummary(ctx)))
      .sort((a, b) => b.activity - a.activity);
  }

  /**
   * The plan list from what this console ALREADY knows (steady-console phase
   * 43, #684) — what `GET /api/plans` answers when the boards it waits on are
   * slower than `INBOX_SOON_MS`: each plan on this revision's board when it
   * has landed, else on its last good one, marked stale with its age; a plan
   * whose board was never read is its roster row — its name, title and path,
   * `progress: 'unknown'` and `boardPending: true`, never a 0 that was not
   * read. No engine read starts here, and nothing here waits.
   */
  summariesKnown(opts: { withHidden?: boolean } = {}): PlanSummary[] {
    const hidden = new Set(this.prefs.hiddenPlans ?? []);
    const records = (this.store?.list() ?? []).filter((r) => opts.withHidden || !hidden.has(r.slug));
    return records
      .map((record) => {
        const known = this.contextKnown(record);
        const summary: PlanSummary = known ? this.toSummary(known) : this.rosterSummary(record);
        return hidden.has(record.slug) ? { ...summary, hidden: true as const } : summary;
      })
      .sort((a, b) => b.activity - a.activity);
  }

  /** A plan no board of which was ever read: its roster row (#684). */
  private rosterSummary(record: PlanRecord): PlanSummary {
    const phased = record.plan?.phased === true;
    const board: Board = {
      phased, states: {}, done: [], inProgress: [], stuck: [], ready: [], waiting: [], blockedBy: {}, qa: {},
      ...(phased ? { error: 'the board is being read' } : {}),
    };
    const runs = this.root && phased ? runSummaries(this.root.path, record.slug) : [];
    const { engineError: _reading, ...summary } = this.toSummary({ record, board, qaMode: { mode: 'unknown' }, runs });
    return phased ? { ...summary, boardPending: true } : summary;
  }

  async portfolio(): Promise<Portfolio> {
    if (this.portfolioCache?.generation === this.generation) return this.portfolioCache.value;
    const records = this.store?.list() ?? [];
    const contexts = await Promise.all(records.map((r) => this.pageContext(r)));
    // `rateFor([], pool)` and not `rateFor(pool)`: the number IS the pool, so it
    // has to be labelled `portfolio` — reading it as one plan's own evidence
    // would put "(estimate)" under a figure that is an average of everything.
    const pool = this.etaPool();
    const value = portfolio(contexts, this.sizing, rateFor([], pool.all, { shape: pool.shape }), this.mcpSizing, this.sizingCensus()?.sessions);
    this.portfolioCache = { generation: this.generation, value };
    return value;
  }

  /**
   * One plan, projected to what the caller asked for.
   *
   * `include` names the groups from `shared/projection.js`; an empty set is the
   * BOARD projection — what the Route tab, the dashboard rows, the gate card
   * and the command palette all read — and `full` is the shape this method
   * returned before projections existed.
   *
   * The full object is assembled first and projected last, deliberately. Every
   * field here comes from a record the store has already parsed, so building it
   * costs nothing measurable; what cost 286.5 KB was serializing and shipping
   * it. Projecting at the end is therefore the cheap half AND the safe one:
   * there is exactly one construction path, so `include=full` cannot drift away
   * from the default response by an edit that touches only one of two branches.
   */
  async detail(slug: string, model?: string, include?: Set<string>): Promise<PlanDetail | null> {
    const record = this.store?.get(slug);
    if (!record || !this.root) return null;

    // The plan's own run files, read ONCE for every reader on this path: the
    // record-vs-board check inside `context`, the per-phase verification scan,
    // the money, the rate and the duty cycle behind the forecast date. It used
    // to be one `listRuns` per reader — one directory scan each, in the same
    // request, for facts that cannot differ between them.
    const planRuns = listRuns(this.root.path, slug, this.liveRunId());

    const ctx = await this.pageContext(record, planRuns);
    const plan = record.plan;
    const rows = plan?.graph ?? [];
    const sizes = new Map(rows.map((r) => [r.phase, plan?.phases[r.phase]?.size ?? 'M' as const]));
    const budget = resolveBudget(plan?.sessionBudget.targetModel, this.sizing);
    const index = indexGraph(rows);
    const weights = this.phaseWeights(plan);
    // This plan's OWN finished phases, from the runs already in hand.
    //
    // Every eta reading below used to reach `etaPool()`, which scans the run
    // directory of EVERY plan in the portfolio — 121 of them, to render one. The
    // pool is still the fallback and still the right answer when this plan has
    // no evidence of its own (`planRate` asks for it then, and only then), but
    // opening one plan no longer pays for all the others as a matter of course.
    const facts = etaPhaseFacts(plan, (phase) => this.weightOfPhase(plan, phase));
    const evidence = etaEvidence(planRuns, facts);
    const ownSamples = evidence.samples;
    const summary = this.toSummary(ctx, ownSamples, evidence.missing.length);
    const measuredSessions = this.sizingCensus()?.sessions;
    const critical = criticalPath(index, ctx.board, sizes, this.sizing, budget, weights, measuredSessions);
    const analyses = analysePhases(rows, ctx.board, sizes, this.sizing, critical.phases, weights);
    const layout = routeLayout(index);

    // One rate for the whole page. The plan total and every phase row are the
    // same reading applied to different weights, so they cannot drift apart —
    // and the `basis` each carries is the same basis, which is what lets the
    // header and a row hedge in the same words.
    const rate = this.planRate(slug, ownSamples, evidence.missing.length);
    const open = rows.filter((r) => ctx.board.states[r.phase] !== 'done').map((r) => r.phase);
    const eta = {
      plan: etaFrom(rate, {
        ...remainingWork(rows, ctx.board, sizes, this.sizing, budget, weights, measuredSessions),
        floors: remainingFloors(facts, open),
      }),
      perPhase: rows.map((row) =>
        phaseEtaFor(row.phase, this.weightOfPhase(plan, row.phase), rate, facts.get(row.phase)?.floorMs)),
    };

    // What it cost, and when it lands. The forecast is deliberately NOT
    // `now + eta`: `forecastFrom` stretches the working estimate by a measured
    // duty cycle and reports every assumption it used, because a date is quoted
    // long after the caveats around it are forgotten.
    const cost = planCost({ slug, runs: planRuns });
    const now = Date.now();
    const forecast = forecastFrom(eta.plan, dutyCycle(ownSamples, now), now);

    // THE LINT IS NOT AWAITED HERE — and it is the reason this whole phase
    // exists.
    //
    // `lint()` shells `validate.sh`, which re-enters `phase-graph.sh` once per
    // handoff file, serially, each re-parsing the whole plan and every handoff.
    // Measured on the live hub: 11.27 s for the 22-handoff plan somebody was
    // actually working on, against 0.58 s for a closed one — closed plans
    // short-circuit and never walk, so the slow case is exactly an open plan
    // with a full handoff set. Every plan-page view paid it before it could
    // paint a table that does not show the lint.
    //
    // Nothing is removed. The lint is still computed, still revision-keyed,
    // still reachable synchronously at `GET /api/plans/<slug>/lint`, and now
    // arrives on the page over SSE (`plan:lint`) the moment it lands. What the
    // response carries is whatever has ALREADY landed for this revision — a
    // second open, or a reload, has it immediately.
    const lint = this.pageLint(slug, record.revision);

    // The board TEXT is not awaited either (steady-console phase 6, N-59): the
    // terminal's board is a bash run of its own — 27 s on a 42-phase plan
    // under `/bin/bash` 3.2 at load ~30 — and the page draws it only when its
    // Source fold opens, from `GET /api/plans/<slug>/board`. The detail carries
    // it when this revision's is already read, and otherwise leaves it out.
    const knownText = this.boardTexts.get(slug);
    const boardText = plan?.phased && knownText?.revision === record.revision ? knownText.text : undefined;
    const [batches, gitInfo] = await Promise.all([
      this.sessionPlan(slug, model),
      record.planPath ? lastCommit(this.root.path, record.planPath) : Promise.resolve({}),
    ]);

    // Verification is recorded on a RUN, not on a plan, so the page that says
    // "done" has to go and look for the proof. One scan for the whole detail,
    // not one per phase — and the newest record wins, because a phase that was
    // retried is evidenced by its latest attempt, not its first.
    const latestRecords = new Map<number, {
      verification?: unknown; status?: string; attempts?: number; verifiedIn?: string; runId?: string;
      inFlight?: boolean; sessionId?: string; pid?: number;
    }>();
    for (const run of planRuns) {
      // The lanes this run recorded, so a phase still in flight can name the
      // process behind it. `listRuns` has already run `settle`, so a record
      // that is STILL in flight here is one whose child held work when the
      // probe was asked — or one this console is driving itself.
      const pids = new Map<number, number>();
      for (const child of childrenOf(run)) pids.set(child.phase, child.pid);
      for (const [key, rec] of Object.entries(run.phases ?? {})) {
        const n = Number(key);
        if (!Number.isInteger(n) || !rec) continue;
        const prev = latestRecords.get(n);
        const at = rec.endedAt ?? rec.startedAt ?? '';
        if (!prev || at >= ((prev as { at?: string }).at ?? '')) {
          const pid = pids.get(n);
          latestRecords.set(n, {
            verification: rec.verification, status: rec.status, attempts: rec.attempts,
            verifiedIn: rec.verifiedIn, runId: run.id,
            inFlight: PHASE_IN_FLIGHT.includes(rec.status),
            ...(rec.sessionId ?? rec.resumeSessionId ? { sessionId: rec.sessionId ?? rec.resumeSessionId } : {}),
            ...(pid ? { pid } : {}),
            ...({ at } as object),
          });
        }
      }
    }
    // The plan-wide regime, plus a per-phase reading for every phase that
    // states its own `- **QA:** on|off`.
    //
    // `deriveEvidence` uses this word to decide whether a recorded verdict
    // HOLDS dependents, so applying the plan's answer to every phase told the
    // proof panel a phase's verdict gated when the phase had opted out (and the
    // reverse). Asking the engine per phase for all N would be N subprocesses
    // per cold read of a plan detail; asking only for the phases that said
    // something is one extra call in the case that exists, and none otherwise.
    // The JS reading decides only WHETHER to ask — the engine still answers, so
    // a mis-parse here degrades to exactly the old behaviour and never invents
    // a regime.
    const planQaMode = (await this.qaMode(slug)).mode;
    const stated = rows.filter((row) => plan?.phases[row.phase]?.qa);
    // The whole answer is kept, not only the word: its reason names WHICH
    // line decided (`phase directive` or the plan's), and that is what the
    // phase view's `qaMode.source` reports.
    const perPhaseQa = new Map<number, QaMode>();
    await Promise.all(stated.map(async (row) => {
      const mode = await this.qaMode(slug, row.phase).catch(() => null);
      if (mode) perPhaseQa.set(row.phase, mode);
    }));

    // The rounds ledger, read once per detail — the same file `record.qa` came
    // from, parsed for its SECOND table. Per phase: how many rounds, and the
    // latest, so a surface can say "round 3 · fail" without fetching the run.
    const roundsByPhase = new Map<number, QaRoundRow[]>();
    if (record.handoffDir) {
      let ledger = '';
      try { ledger = readFileSync(join(record.handoffDir, 'test-status.md'), 'utf8'); } catch { ledger = ''; }
      for (const round of parseQaRounds(ledger)) {
        const list = roundsByPhase.get(round.phase) ?? [];
        list.push(round);
        roundsByPhase.set(round.phase, list);
      }
    }

    // This console's review verdicts for the plan, read once. Cheap — one
    // readdir over a directory with at most one small JSON per phase — and
    // deliberately NOT a git call: `staleTip` and the diff itself belong to
    // `phaseDiff`, which is asked for one phase at a time. A plan detail that
    // shelled `git log` per phase to decorate a chip would make opening a plan
    // cost N subprocesses for something nobody had asked to see.
    const reviewBy = new Map(this.reviews.all(slug).map((r) => [r.phase, r]));

    // The console's own live claude ptys, once per detail — `phaseLive` uses
    // the set to name the ACTOR behind a lock- or registry-witnessed session.
    const ptyClaude = ptyClaudeSessions(this.terminals.state().sessions);

    // The HELD state per holder, computed once — projected onto each view below.
    const heldBy = qaHeldBy(ctx.board);
    const phases: PhaseView[] = rows.map((row) => {
      const detail: PhaseDetail | undefined = plan?.phases[row.phase];
      const handoff = handoffFor(record, row.phase);
      const lock = lockFor(record, row.phase);
      const qa = qaFor(record, row.phase);
      const rec = latestRecords.get(row.phase);
      const analysis = analyses.find((a) => a.phase === row.phase);
      const recorded = reviewBy.get(row.phase);
      const rounds = roundsByPhase.get(row.phase);
      const review = recorded ? {
        verdict: recorded.verdict,
        at: recorded.at,
        ...(recorded.by ? { by: recorded.by } : {}),
        ...(recorded.note ? { note: recorded.note } : {}),
        ...(recorded.base ? { base: recorded.base } : {}),
        ...(recorded.tip ? { tip: recorded.tip } : {}),
      } : undefined;
      // Direct dependencies only — the same shape the engine's own readiness
      // rule has. `reviewHold` is imported rather than re-derived so the runner
      // and this view can never disagree about what holds a phase.
      const hold = reviewHold(analysis?.dependsOn ?? [], [...reviewBy.values()]);
      // What is ACTUALLY working this phase, asked before the claim is
      // described — `deriveEvidence` needs it to tell a stale `in-progress`
      // from a live one, and the chips need it to decide whether to pulse or
      // to link. Every input is already in hand: the settled run record, the
      // store's lock with the registry's word on its session, and the
      // registry's own word on the session the record last named.
      const live = phaseLive({
        run: rec ? { inFlight: rec.inFlight === true, ...(rec.sessionId ? { session: rec.sessionId } : {}), ...(rec.pid ? { pid: rec.pid } : {}) } : null,
        lock: lock ? {
          expired: lock.expired,
          presence: this.lockPresenceFor(lock),
          ...(lock.session ? { session: lock.session } : {}),
          ...(lock.session ? { kind: this.sessions.get(lock.session)?.kind } : {}),
        } : null,
        registry: rec?.sessionId ? {
          session: rec.sessionId,
          presence: this.sessions.presence(rec.sessionId),
          kind: this.sessions.get(rec.sessionId)?.kind,
        } : null,
        ptySessions: ptyClaude,
      });
      const proof = deriveEvidence({
        phase: row.phase,
        board: ctx.board.states?.[row.phase],
        // Ambiguity 9 — `null`, never an absent key: this caller LOOKED.
        live: live ?? null,
        ...(ctx.board.error ? { boardError: ctx.board.error } : {}),
        // `handoffFor` answers undefined for a phase with no handoff file at
        // all, which is most of a young plan — the missing `?.` here crashed
        // every plan detail that had one.
        // `handoffFor` answers the parsed handoff or `undefined` — there is no
        // `exists` field on a `Handoff`, so `handoff?.exists` was ALWAYS
        // undefined and every phase with a real handoff derived `{exists:
        // false}`. The same API response then carried `phase.handoff.status:
        // 'complete'` beside `proof.handoff: 'absent'`, and the phase card said
        // "board: done but the store reads handoff absent — re-scan" about a
        // file that was present, complete and parsed. Holding it IS existing.
        handoff: handoff
          ? { exists: true, status: handoff.status, ...(handoff.outstanding ? { outstanding: handoff.outstanding } : {}) }
          : { exists: false },
        ...(rec?.verification ? { verification: rec.verification as never } : {}),
        qa: {
          mode: perPhaseQa.get(row.phase)?.mode ?? planQaMode,
          ...(qa?.result ? { result: qa.result } : {}),
        },
        ...(rec ? { record: {
          ...(rec.status ? { status: rec.status } : {}),
          ...(rec.attempts != null ? { attempts: rec.attempts } : {}),
          ...(rec.verifiedIn ? { verifiedIn: rec.verifiedIn } : {}),
          ...(rec.runId ? { runId: rec.runId } : {}),
        } } : {}),
      });
      return {
        phase: row.phase,
        title: detail?.title || row.title,
        state: ctx.board.states[row.phase] ?? 'waiting',
        proof,
        ...(live ? { live } : {}),
        size: detail?.size ?? 'M',
        weight: this.weightOfPhase(plan, row.phase),
        gated: detail?.gated ?? false,
        gates: detail?.gates,
        gateCheck: detail?.gateCheck,
        gateKind: gateKindOf(detail?.gateCheck, detail?.gated ?? false, this.gateVocab),
        // The plan's `Land:` word for this phase and which level said it —
        // through the parser's own resolver, the same reading the runner
        // lands by (phase 15's chip on the phase table and drawer). FREE:
        // the word is the plan's; only the engine that acts on it is Pro.
        land: landFor(plan, row.phase),
        model: detail?.model,
        effort: detail?.effort,
        goal: detail?.goal,
        readFirst: detail?.readFirst,
        files: detail?.files,
        steps: detail?.steps,
        exitCriteria: detail?.exitCriteria,
        verification: detail?.verification,
        mcpServers: detail?.mcpServers,
        // The plan's kinds for this phase, line ∪ bullet — what the launch's chips start from (measured-console phase 27).
        ...(pluginKindsFor(plan, row.phase).length ? { plugins: pluginKindsFor(plan, row.phase) } : {}),
        handoffMustRecord: detail?.handoffMustRecord,
        bullets: detail?.bullets ?? [],
        row,
        analysis,
        qa: qa ? { result: qa.result, report: qa.report } : undefined,
        qaMode: {
          mode: perPhaseQa.get(row.phase)?.mode ?? planQaMode,
          source: /phase directive/.test(perPhaseQa.get(row.phase)?.reason ?? '') ? 'phase' : 'plan',
        },
        ...(rounds?.length ? {
          qaRounds: {
            count: rounds.length,
            latest: {
              round: rounds[rounds.length - 1].round,
              result: rounds[rounds.length - 1].result,
              ...(rounds[rounds.length - 1].report ? { report: rounds[rounds.length - 1].report } : {}),
            },
          },
        } : {}),
        blockedBy: blockedByView(ctx.board, row.phase),
        ...(heldBy[row.phase]?.length ? { qaHeld: heldBy[row.phase] } : {}),
        ...(review ? { review } : {}),
        ...(hold.length ? { reviewHold: hold } : {}),
        lock: lockView(lock),
        handoff: handoff ? {
          file: handoff.file, status: handoff.status, completed: handoff.completed,
          title: handoff.title, outstanding: handoff.outstanding,
          skillsUsed: handoff.skillsUsed, prompts: handoff.prompts.length,
        } : undefined,
      };
    });

    const memoryKey = plan?.memoryKey ?? `project_${slug}`;
    const memoryEntry = findMemory(memoryKey);

    // Scheduled HERE — after the response is fully built, and never earlier.
    //
    // The hop has to be the last thing this function does. Scheduled where the
    // lint is READ, a hundred lines above, the timer fires during the awaits
    // that follow it and `validate.sh` is running before the caller ever sees
    // a response — which is the thing this phase removed.
    //
    // `plan?.phased` guards it because `lint()` answers `null` for a document
    // rather than running anything: without the guard, every open of every
    // non-plan document in the library would arm a timer to discover that.
    if (lint === null && plan?.phased) this.lintInBackground(slug, record.revision);

    // What this caller asked for. Read once, applied in four places below.
    const wantProse = wants(include, 'prose');
    const wantDocument = wants(include, 'document');
    const wantHandoffs = wants(include, 'handoffs');
    const wantMemory = wants(include, 'memory');

    return {
      summary,
      plan: plan ? omit({
        slug, title: plan.title, provenance: plan.provenance, context: plan.context,
        architecture: plan.architecture, endToEnd: plan.endToEnd, sessionBudget: plan.sessionBudget,
        graph: plan.graph, callouts: plan.callouts,
        // Board, not document: the run page's launch form advises from it, and it
        // is a few short excerpts where the prose it is read out of is 64.7 KB.
        reviewers: plan.reviewers,
        sections: plan.sections.map((s) => ({ title: s.title, body: s.body })),
        // The manifest as it HOLDS — the plan's rows with the twin merged over
        // them, the same answer `phase-graph.sh --decisions` prints — then each
        // phase's OWN rows merged the same way (`--decisions N`, zero-touch
        // phase 19), so a per-phase answer is shown rather than dropped.
        decisions: [
          ...mergeDecisions(plan.decisions, record.decisionsTwin),
          ...[...new Set(
            [...plan.decisions, ...(record.decisionsTwin ?? [])]
              .map((row) => row.phase)
              .filter((phase): phase is number => typeof phase === 'number'),
          )]
            .sort((a, b) => a - b)
            .flatMap((phase) =>
              mergeDecisions(plan.decisions, record.decisionsTwin, phase).filter((row) => row.phase === phase)),
        ],
        path: record.planPath,
      }, wantDocument ? [] : DOCUMENT_PLAN_FIELDS) : null,
      // The handoff REFERENCE stays on every phase — a `handoff <status>` chip
      // is board furniture. Only its `outstanding` paragraph is projected, and
      // only when it is present: a phase with no handoff keeps `undefined`
      // rather than gaining an empty object.
      phases: wantProse && wantHandoffs
        ? phases
        : phases.map((phase) => {
          const projected = wantProse ? phase : omit(phase, PROSE_PHASE_FIELDS);
          if (wantHandoffs || !projected.handoff) return projected;
          return { ...projected, handoff: omit(projected.handoff, HANDOFF_PROSE_FIELDS) };
        }),
      route: {
        nodes: layout.map((node) => {
          const detail = plan?.phases[node.phase];
          const nodeLock = lockFor(record, node.phase);
          return {
            phase: node.phase, layer: node.layer, row: node.row,
            state: ctx.board.states[node.phase] ?? 'waiting',
            size: detail?.size ?? 'M',
            gated: detail?.gated ?? false,
            title: detail?.title || rows.find((r) => r.phase === node.phase)?.title || `Phase ${node.phase}`,
            locked: nodeLock ? (nodeLock.expired ? 'stale' as const : 'live' as const) : undefined,
          };
        }),
        edges: rows.flatMap((row) => (index.deps.get(row.phase) ?? []).map((dep) => ({ from: dep, to: row.phase }))),
        layers: layout.reduce((max, n) => Math.max(max, n.layer + 1), 0),
        rows: layout.reduce((max, n) => Math.max(max, n.row + 1), 0),
      },
      batches,
      sizing: this.planSizing(rows, ctx.board, sizes),
      ...(boardText !== undefined ? { boardText } : {}),
      lint,
      handoffs: record.handoffs.map((h) => ({
        phase: h.phase, file: h.file, title: h.title, status: h.status, completed: h.completed,
        bytes: h.bytes, mtime: h.mtime, prompts: h.prompts.length, skillsUsed: h.skillsUsed,
      })),
      index: record.index,
      eta,
      cost,
      forecast,
      qa: record.qa,
      qaHeld: qaHeldBy(ctx.board),
      locks: record.locks.map((l) => ({ phase: l.phase, ...lockView(l)! })),
      git: { ...gitInfo, dirty: record.planPath ? this.repo.dirty.some((d) => record.planPath!.endsWith(d)) : undefined },
      // ABSENT when it was not asked for, rather than `null`.
      //
      // `null` already means something here — "this plan has no memory file" —
      // and a default response that said `null` for "you did not ask" would
      // make the Source tab render "no memory recorded" about a file that is
      // sitting on disk. One reader (the Source tab), 18 KB, so it asks.
      ...(wantMemory
        ? {
          memory: memoryEntry
            ? { key: memoryKey, path: memoryEntry.path, text: memoryEntry.text, indexLines: memoryIndexLines(memoryKey) }
            : null,
        }
        : {}),
    };
  }

  /**
   * A live run without its transcripts — what `/api/state` carries by default.
   *
   * One live run of a long plan is a 340 KB record, and `/api/state` is fetched
   * by every page on every navigation. `phases[].verification` alone was 227 KB
   * of it (the captured stdout of every command every phase ran) and the run's
   * `rulings` ledger another 58 KB. Nothing reads either off this endpoint —
   * the run views fetch `/api/runs` and `/api/run/<slug>`, which are unchanged.
   *
   * The drop lists are OMISSIONS (`shared/projection.js`), so a field added to
   * `RunState` tomorrow appears here without anyone remembering to add it. The
   * full records stay one query parameter away at `?include=runs`.
   */
  private runSummaries(): RunState[] {
    return this.runStates().map((run) => summarizeRun(run));
  }

  handoff(slug: string, phase: number) {
    const record = this.store?.get(slug);
    const handoff = record ? handoffFor(record, phase) : undefined;
    if (!handoff) return null;
    return {
      ...handoff,
      frontMatter: handoff.frontMatter.values,
      sections: handoff.sections.map((s) => ({ title: s.title, body: s.body })),
    };
  }

  searchAll(query: string): SearchResult { return this.search.search(query); }

  /**
   * Every skill a phase of this plan could invoke.
   *
   * Read from the Claude home the spawned session will use, not from wherever
   * this file happens to live — the console can be started from any of several
   * homes and the child inherits its environment.
   */
  skills(): SkillInfo[] { return listSkills(this.root?.path); }

  /**
   * The rules an unattended session runs under, and — the part that matters —
   * which layer actually enforces each one.
   *
   * `deny` is evaluated inside the CLI and was measured holding with this
   * console unreachable. `ask` goes through the HTTP hook, and that hook FAILS
   * OPEN: with nothing listening the tool call simply proceeds. Presenting the
   * two as one list would be the most dangerous thing this page could do.
   */
  policy(slug?: string | null) {
    const rules = [
      ...DEFAULT_DENY, ...DEFAULT_ASK, ...DEFAULT_ALLOW,
      ...policyExtras().deny, ...policyExtras().ask, ...policyExtras().allow,
    ];
    return {
      defaults: { deny: DEFAULT_DENY, ask: DEFAULT_ASK, allow: DEFAULT_ALLOW },
      extra: policyExtras(),
      // The plan's own file, so the editor can show which scope a rule is at
      // rather than presenting one merged list nobody can edit confidently.
      // `path` is where an edit would be WRITTEN (always keyed to this
      // instance); `extra` is what is currently in force, which on a machine
      // that predates instances is still the unkeyed file. They differ exactly
      // once per plan — until the first edit rewrites it to the keyed path.
      plan: slug ? { slug, path: planPolicyPath(slug), extra: policyExtras(effectivePlanPolicyPath(slug)) } : null,
      effective: loadPolicyFor(slug ?? null),
      // Who answers permission asks: plan ?? global ?? the shipped default
      // (ON). Nulls are "this scope says nothing", which is what lets the
      // editor render provenance instead of one flattened answer.
      autoApprove: autoApproveFor(slug ?? null),
      // Which shipped defaults have been struck, as a fact rather than as a
      // gap. `mergePolicy` has computed these since strikes shipped and only
      // ever subtracted them, so a reader could see the EFFECT of a strike and
      // never the strike — it had to diff the effective list against the
      // shipped one and infer. That is the wrong shape for the deny half in
      // particular: striking a shipped deny widens what every future run may
      // do, and a page that can only infer it cannot say so plainly.
      struck: struckFor(slug ?? null),
      // The profile a new run here would get. `profiles` below is the
      // CATALOGUE — it says what exists, never which one is chosen, so a
      // composed view built from it alone could not answer the first question
      // anybody asks a permissions page. There is no profile PREFERENCE: it is
      // per-run, and this is the word the run door falls back to.
      profile: DEFAULT_PERMISSION_PROFILE,
      file: POLICY_PATH,
      profiles: PERMISSION_PROFILES.map((id) => ({ id, label: PROFILE_LABELS[id] })),
      // What the syntax accepts but nothing honours, named rather than left to
      // be discovered at 3am — judged against the tools this console has seen
      // sessions offer, so a tool newer than the shipped list is never inert.
      inert: inertRules(loadPolicyFor(slug ?? null), this.toolsSeen),
      // What the policy in force cannot do (phase 12, TRS-9): an empty ask
      // list, a struck deny wall — each with whether it was acknowledged
      // against exactly these rules. Non-empty until a person has read it.
      advisory: this.policyAdvisories(slug ?? null),
      // Which of these this console can enforce itself, and which are the CLI's
      // job — the distinction that decides whether a rule you just wrote will
      // hold at the hook.
      support: [...new Set(rules)]
        .map((rule) => parseRule(rule, this.toolsSeen))
        .filter((parsed): parsed is NonNullable<typeof parsed> => parsed !== null)
        .map(({ raw, tool, form, support, note }) => ({ raw, tool, form, support, note })),
      hookTools: HOOK_TOOLS,
      wrappersNotStripped: WRAPPERS_NOT_STRIPPED,
      /** Every tool this console has actually seen a call for. */
      seen: [...this.toolsSeen].sort(),
    };
  }

  addPolicy(rules: { deny?: string[]; ask?: string[] }) {
    addPolicyRules(rules);
    return this.policy();
  }

  /**
   * Add or remove rules at one scope. The widening direction is deliberate —
   * see `editPolicy` — and every call says who asked.
   */
  editPolicy(edit: {
    scope?: PolicyScope;
    slug?: string | null;
    add?: { deny?: string[]; ask?: string[]; allow?: string[] };
    remove?: { deny?: string[]; ask?: string[]; allow?: string[] };
    /** Return these parts to stock at the chosen scope — see `approvals.editPolicy`. */
    reset?: ('deny' | 'ask' | 'allow')[];
    /** Forgive individual strikes against shipped defaults — deny included. */
    restore?: { deny?: string[]; ask?: string[]; allow?: string[] };
    /** Set (true/false) or clear (null) the auto-grant scalar at this scope. */
    set?: { autoApprove?: boolean | null };
    by?: string;
  }) {
    const scope: PolicyScope = edit.scope === 'plan' ? 'plan' : 'global';
    if (scope === 'plan' && !edit.slug) throw new Error('a plan-scoped rule needs a plan');
    const file = scope === 'plan' ? planPolicyPath(edit.slug as string) : POLICY_PATH;
    editPolicy({
      add: edit.add, remove: edit.remove, reset: edit.reset, restore: edit.restore,
      ...(edit.set ? { set: edit.set } : {}),
      by: edit.by ?? 'console',
      // A rule naming a tool this console has seen is never refused as inert.
      known: this.toolsSeen,
    }, file);
    this.journalPolicy(scope, edit);
    // The answer says what it wrote (N-18): a caller that put the plan in the
    // wrong place read a 200 and its own plan's view, and never learned the
    // edit had landed in the machine's file instead.
    const written = { scope, slug: scope === 'plan' ? edit.slug as string : null, file };
    return { ...this.policy(edit.slug ?? null), written };
  }

  /**
   * Answer one card, optionally writing the rule that stops it coming back.
   *
   * The rule is written *before* the decision is settled, so the session's very
   * next call is already classified under it. The other order has a real gap:
   * the session resumes the instant it is answered, and a fast phase can reach
   * the same command before the file lands — which looks exactly like "Always
   * allow didn't work".
   *
   * A rule that will not parse is refused and nothing is written, but the card
   * is still answered: the operator's decision about *this* call stands on its
   * own, and swallowing it because the remembering failed would be the worse
   * half to lose.
   */
  decideApproval(
    id: string,
    decision: 'allow' | 'deny',
    by: string,
    reason: string | undefined,
    remember?: { scope: PolicyScope; rule: string },
    actor?: Actor,
    fresh?: boolean,
  ): { ok: boolean; decision?: string; wrote?: string; scope?: PolicyScope; error?: string } {
    const approval = this.approvals.all().find((entry) => entry.id === id);
    // The door the answer came through (phase 131, #208) rides to the card's
    // waiter: a supervisor-chat act is a person's press only when a person's
    // door allowed its card. With it, whether that door PROVED a fresh owner
    // touch (phase 149) — the engine judges a high grant by that, never by
    // the door's name alone.
    const answered = this.settleApproval(id, decision, by, reason, remember, approval, actor ? pressDoorOf(actor) : undefined, fresh);
    // A card that outlived its hook call and stood (control-tower phase 97,
    // #140): the session was told no long ago and the run is parked on it. A
    // person's Allow is the answer it was waiting for — the call is granted
    // ONCE, and the phase resumes through the Resume press, so the session
    // asks again and is let through.
    // Granted on its permission item (phase 149): the item's grant covers the
    // call and its road back resumes the session — nothing to grant again here.
    if (answered.ok && decision === 'allow' && approval?.converted && approval.tool && approval.phase != null && !grantedByItem(reason)) {
      this.grantOnce(approval, by, actor ? pressDoorOf(actor) : undefined);
      const instruction = `A person allowed ${approval.title} on its standing approval card after your hook call `
        + 'ended — run that exact call again: it is granted once, then asks as usual.';
      void this.pressResume(approval.slug, approval.phase, 'resume', {
        instruction, actor: pressActor(actor ?? asActor(by, 'Service.decideApproval')),
      }).catch((error: unknown) => log.warn('approval.resume-failed', { id, error: String(error) }));
    }
    // The permission item whose Grant this card is (control-tower phase 135):
    // answered on the card itself, the item is answered too — an Allow is the
    // grant that covers it (withdrawn, its waiters resumed by the card's own
    // road), a Deny a person's denial. One the ITEM answered is settled already.
    if (answered.ok && !answeredByItem(reason)) this.settleCardItem(id, decision, by);
    return answered;
  }

  /** Settle the open permission item a card is the Grant of, once the card is answered on its own. */
  private settleCardItem(cardId: string, decision: 'allow' | 'deny', by: string): void {
    try {
      const ledger = this.humanStepsNow();
      for (const step of ledger.open()) {
        const grant = step.kind === 'permission' ? step.permission?.grant : undefined;
        if (!grant || !('approvalId' in grant) || grant.approvalId !== cardId) continue;
        if (decision === 'allow') ledger.move(step.id, 'dismissed', { by, verb: 'dismiss', note: `granted on its card — ${grant.label}` });
        else ledger.move(step.id, 'declined', { by, verb: 'decline', note: 'denied on its card' });
      }
    } catch (error) {
      log.warn('human-steps.ledger-unwritable', { cardId, error: (error as Error)?.message ?? String(error) });
    }
  }

  /**
   * Extend a pending card (control-tower phase 97, #140) — the route, the
   * inbox and the expiry push all come here. The broker judges the number and
   * the hook's hard limit; see `Approvals.extend`.
   */
  extendApproval(
    id: string, minutes: number, by: string,
  ): { ok: true; approval: Approval; standing: boolean } | { ok: false; status: number; error: string } {
    return this.approvals.extend(id, minutes, by);
  }

  /**
   * A call a person allowed on a standing card (#140) is a `call` GRANT since
   * control-tower phase 149: one use, kept in the ledger rather than in this
   * process's memory — so a restart loses nothing, and the row says who, which
   * card and when — spent when the session asks again.
   */
  private grantOnce(approval: Approval, by: string, door?: PressDoor): void {
    const tool = approval.tool!.name;
    const applied = this.grantsNow().apply({
      scope: 'call', wall: 'ask', tool, rule: approval.suggestedRule ?? tool,
      command: callSubject(tool, approval.tool!.input) ?? null, input: approval.tool!.input, family: 'any',
      slug: approval.slug, phase: approval.phase!, runId: approval.runId, card: approval.id, via: 'card',
      by, door: door ?? null, reason: 'allowed on its standing approval card after the hook call ended',
    });
    if (!applied.ok) log.warn('approval.resume-failed', { id: approval.id, error: applied.error });
  }

  /**
   * Spend a one-time grant (#140): the card's id — and the grant spent — when a
   * person allowed exactly this call of this phase on a standing card; false
   * for anything else. Read from the grant ledger (phase 149).
   */
  takeOneTimeGrant(runId: string, phase: number, tool: string, input: unknown): string | false {
    const row = this.grantsNow().live().find((one) => one.scope === 'call' && one.card && one.runId === runId
      && one.phase === phase && callMatches(one, tool, input));
    if (!row) return false;
    this.grantsNow().spend(row);
    return row.card!;
  }

  private settleApproval(
    id: string,
    decision: 'allow' | 'deny',
    by: string,
    reason: string | undefined,
    remember: { scope: PolicyScope; rule: string } | undefined,
    approval: Approval | undefined,
    door?: PressDoor,
    fresh?: boolean,
  ): { ok: boolean; decision?: string; wrote?: string; scope?: PolicyScope; error?: string } {
    let wrote: string | undefined;
    let failed: string | undefined;

    // Nothing is remembered for a card that is not up (phase 149): the rule
    // is written only beside an answer that lands.
    if (remember?.rule && !this.approvals.isPending(id)) return { ok: false, error: 'no such pending approval' };
    if (remember?.rule) {
      const rule = remember.rule.trim();
      if (!parseRule(rule)) {
        failed = `"${rule}" is not a rule this syntax accepts — nothing was written`;
      } else if (remember.scope === 'plan' && !approval?.slug) {
        failed = 'this card is not attached to a plan, so it cannot write a plan-scoped rule';
      } else if (decision === 'allow') {
        // An allow with *remember* is a GRANT (control-tower phase 149): the
        // engine writes the allow rule for this plan or for every plan on this
        // machine WITH its row — listed, journalled, announced and revocable
        // like every grant — and refuses a rule on the never list.
        const tool = approval?.tool?.name ?? parseRule(rule)?.tool ?? 'Bash';
        const applied = this.grantsNow().apply({
          scope: remember.scope === 'plan' ? 'plan' : 'always', wall: 'ask', tool, rule,
          family: ruleFamilyOf({ tool, rule }),
          slug: approval?.slug ?? null, phase: approval?.phase ?? null, runId: approval?.runId ?? null,
          card: id, via: 'card', by, door: door ?? null, reason: reason ?? 'remembered on its approval card',
          // The owner door holds a high remember (every plan on this machine)
          // on a console with a key — touched inside five minutes, as the
          // press's own door reading proved it; the engine reads the key itself.
          ...(typeof fresh === 'boolean' ? { fresh } : {}),
        });
        if (applied.ok) wrote = rule;
        else failed = `${applied.error} — nothing was written`;
      } else {
        // A deny writes an ask rule rather than a deny one: narrowing to the
        // wall from a card is not offered at all — `deny` is what holds when
        // this console is dead, and it should take more than a tap to put
        // something there. A narrowing is no grant: it gives nothing away.
        this.editPolicy({
          scope: remember.scope,
          slug: approval?.slug ?? null,
          add: { ask: [rule] },
          by,
        });
        wrote = rule;
      }
    }

    const settled = this.approvals.settle(id, decision, by, reason, door, fresh);
    if (!settled) return { ok: false, error: 'no such pending approval' };
    return {
      ok: true,
      decision,
      ...(wrote ? { wrote, scope: remember?.scope } : {}),
      ...(failed ? { error: failed } : {}),
    };
  }

  /**
   * Write the rule change into the live run's journal.
   *
   * A policy file records what the rules ARE. It cannot record that the run
   * which was interrupted at 02:14 is the reason one of them exists — and that
   * is the question anyone reviewing an unattended run actually asks.
   */
  private journalPolicy(scope: PolicyScope, edit: {
    add?: { deny?: string[]; ask?: string[]; allow?: string[] };
    remove?: { deny?: string[]; ask?: string[]; allow?: string[] };
    set?: { autoApprove?: boolean | null };
    by?: string;
  }): void {
    const flatten = (part?: { deny?: string[]; ask?: string[]; allow?: string[] }) => [
      ...(part?.deny ?? []).map((rule) => `deny ${rule}`),
      ...(part?.ask ?? []).map((rule) => `ask ${rule}`),
      ...(part?.allow ?? []).map((rule) => `allow ${rule}`),
    ];
    const added = flatten(edit.add);
    const removed = flatten(edit.remove);
    // A scalar flip is as much a rule change as a list edit: from the very
    // next hook call, asks answer themselves (or stop doing so).
    const set = edit.set && 'autoApprove' in edit.set ? edit.set : undefined;
    if (!added.length && !removed.length && !set) return;
    // Every live run's journal. A policy edit changes what each of them is
    // allowed to do from its very next tool call, so recording it in one run's
    // journal and not the others would leave the rest unexplainable.
    for (const runner of this.liveRunners()) {
      runner.note('policy.edited', {
        scope, by: edit.by ?? 'console',
        ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}),
        ...(set ? { set } : {}),
      });
    }
  }

  /**
   * The console's own state. `include=runs` (or `full`) restores the complete
   * run records; the default carries summaries — see `runSummaries()`.
   */
  state(include?: Set<string>) {
    return {
      root: this.root,
      prefs: this.prefs,
      // What the doctor found about this process's own environment (PATH rot,
      // and — appended at runtime — broken push delivery). Additive; the
      // client renders it on the dashboard's console-health block.
      environment: this.environment,
      // Which console this is. The client needs all three: the name for the tab
      // title (two consoles are indistinguishable in a tab strip otherwise),
      // `pinned` to know whether the source picker can do anything, and the id
      // because it is what every message and lifecycle verb identifies it by.
      instance: { id: INSTANCE.id, name: INSTANCE.name, pinned: INSTANCE.pinned },
      allowWrites: this.flags.allowWrites,
      // The owner door's mode (control-tower phase 131, #208): `unenrolled`
      // until an owner key exists (phase 148) — a browser's press is `local`,
      // and `local` presses what it could before. A page says so where a
      // press would need an owner (the manual gate's card).
      ownerDoor: this.ownerDoorMode(),
      // Present only on a server that has the run endpoints at all. The client
      // is read from disk per request but the server is whatever Node loaded at
      // startup, so upgrading the skill under a running console leaves a new UI
      // talking to an old API. Without something to test, that shows up as a
      // wall of 404s and error toasts instead of "restart me".
      autopilot: true,
      // True once a later revision than the one this process booted touched
      // what the server loads — `viewer/server`, `viewer/shared`, `scripts`,
      // `bin` — a git fact, with the files' mtimes only where git cannot
      // answer (steady-console phase 11, N-44). The browser reloads from
      // disk; this process cannot.
      serverStale: serverIsStale(),
      // This process's start, which is also its identity: a restart is over
      // for a page when the console answers with a different one.
      bootedAt: new Date(BOOTED_AT).toISOString(),
      // The revision this process BOOTED — its copy's HEAD at start, read once
      // (N-42, N-43). Not `distRev`, the client it serves: a client-only
      // build moves that and leaves the process where it was.
      bootRev: bootRev(),
      // Which client this server would serve right now — `dist` once a build
      // exists, else the legacy `web/`. Picked per request, so it can change
      // under a long-lived process; Settings reports it rather than leaving the
      // answer in a startup log written hours ago.
      staticRoot: staticRoot(),
      // Which commit `dist` was built from — the Settings Interface row
      // compares this against the tab's own baked rev to say whether the page
      // someone is looking at is the page this server serves.
      distRev: distRev(),
      // …and the skill copy each Claude Code config dir's sessions load
      // against it (#151) — Settings ▸ Instance names the ONE copy in use and
      // warns when it is another commit. The reader is cached five seconds.
      skillCopy: this.skillCopy(),
      // Whether a clean exit comes back. The Restart button is only honest if
      // it knows this before it is pressed — under `./run` there is nothing to
      // restart it, and a button that ends the console is not a Restart button.
      supervisor: supervisor(),
      // The node arguments this process was started with (#71): the half of
      // its command line `process.argv` never carries, and so the only proof
      // of the heap this console actually has.
      execArgv: process.execArgv,
      unread: this.notifications.unread(),
      // How many cards this console has put in front of a person, and since when
      // (TRS-5): "0 cards in N days" visible rather than assumed benign.
      approvals: { ...this.approvals.counts(), pending: this.approvals.pending().length },
      allowRun: this.flags.allowRun,
      // The shell gate, so the nav can offer a Terminal only where there is one
      // to offer. `/api/terminal` carries the richer answer (whether node-pty
      // actually loaded, and what is open); this is the one bit the shell needs
      // on every page.
      allowTerminal: this.flags.allowTerminal,
      // The agent gate, same shape — the nav-level fact; the richer answer
      // still lives on `/api/terminal` (`agentAllowed` beside `allowed`).
      allowAgent: agentEnabled(this.flags),
      // The account-registration gate. The meters and the account LIST are not
      // behind it — watching your own quota is display — this only decides
      // whether the Add/Sign-in/Remove verbs exist.
      allowAccounts: this.flags.allowAccounts,
      // The MCP-registration gate. The registry LIST, the catalog and the
      // connection statuses are not behind it — seeing what your own sessions
      // connect to is display — this only decides whether Add/Remove/Sign-in exist.
      allowMcp: this.flags.allowMcp,
      // The outbound-webhook gate. The registered LIST is not behind it —
      // seeing where your own console would speak is display — this decides
      // whether the Add/Remove/Test verbs exist AND whether any POST is made.
      allowWebhooks: this.flags.allowWebhooks,
      // The outward-write gate (phase 8's eighth flag): whether a finished
      // phase's `pe/*` branch may be pushed and an issue draft filed. Served
      // so the launch form and Settings ▸ Automation can say beside the
      // `Issues:` and `Landing:` controls what a word will actually do on
      // THIS console — `file` holds drafts for a person, `pr` never pushes.
      allowPublish: this.flags.allowPublish,
      // Every live run. The old singular `run` — "the FIRST live run of any
      // plan" — was dropped once the pool made it a lie: with two plans
      // driving, any consumer of it read plan B's run while looking at plan A.
      // Grep found zero readers, and a stale tab is carried over the gap by
      // the console's own reload machinery (`generation`/`serverStale`).
      runs: wants(include, 'runs') ? this.runStates() : this.runSummaries(),
      // What the scheduler is doing, so a header can say "2 of 3 running, 1
      // queued" instead of leaving a queued phase looking like a stalled one.
      concurrency: this.concurrency(),
      // The panic button's state. On `/api/state` rather than only on
      // `/api/queue` because the banner it drives renders app-wide, on every
      // destination — a console that is frozen must say so on the page the
      // operator happens to be looking at, not only on the one about runs.
      // The runs this console's own restart stopped, waiting on an answer. An
      // empty list is the normal case and costs one array; the app opens the
      // question only when there is one.
      resumeAsk: [...this.resumeAsks.values()]
        .filter((ask) => !this.resumeDecisions.has(ask.runId))
        .map((ask) => ({ ...ask, phases: [...ask.phases] })),
      fleet: this.fleetState(),
      // Why this console holds its automation, when it does (SHD-5, FLT-9) —
      // the banner and Settings' release read it.
      bootHold: this.bootHold(),
      scriptsDir: this.flags.scriptsDir,
      // Which hostnames this console answers to besides localhost, and who may
      // arrive through them. Both are on the state rather than only on
      // `/api/tailscale` because the interesting question is a *disagreement*
      // between two places: `tailscale serve` can be publishing this port with
      // no `--remote` flag set (every request 421s), or the flags can name a
      // host nothing is serving (the URL never resolves). Either way the
      // console looks broken from the phone and fine from here, so Settings
      // needs both halves to say which one it is.
      remoteHosts: this.flags.remoteHosts,
      remoteUsers: this.flags.remoteUsers,
      // Where those settings — and the notifier, the webhook rows, the device
      // defaults and the machine ceiling — came from: a flag, the environment,
      // this console's own override in `fleet.json`, or the machine profile
      // every console reads (FLT-3). An inherited setting is visible, not a surprise.
      profile: this.flags.profile ?? null,
      // What this console has SERVED, by scope, and when a phone last reached it
      // (FLT-10) — the counters that make "has the phone path ever worked?"
      // answerable. Logins are hashed; none is ever carried in clear.
      access: accessLedger.snapshot(),
      // The port this console is actually on, because the setup commands the
      // Settings card prints embed it. A card that hard-codes 4123 tells
      // somebody on `--port 5000` to publish a port nothing is listening on,
      // and the resulting 502 looks like a Tailscale problem.
      port: this.flags.port,
      // For the same setup cards: which OS this server runs on (the commands
      // differ), and the home dir so absolute paths render as "$HOME/…" —
      // portable to paste, and free of the username in a screenshot.
      platform: process.platform,
      home: homedir(),
      // `REFUSAL_REASON`, so a surface that meets a run record's
      // `isolationRefusal` KEY can render the sentence (G-20). The record
      // stores the key alone, deliberately — prose stored beside it would
      // drift from the code that decided the refusal — so the table travels
      // once, here, by reference, and every card looks its key up in it.
      refusalReasons: REFUSAL_REASON,
      // …and what fixes each (control-tower phase 90): a refused run PARKS, so
      // the card owes the remedy, not only the reason.
      refusalFixes: REFUSAL_FIX,
      // What a NEW run would start with, so the picker can pre-check them and
      // say where they came from. Not what any existing run has — that is on
      // the run.
      defaultSkills: this.flags.defaultSkills,
      // The model lineup, from the one file that defines it. The client used
      // to carry its own copy of this list, which is a second source of truth
      // for a vocabulary the server 400s on — so the form now asks.
      models: offeredModels(),
      sizing: this.sizing,
      generation: this.generation,
      repo: this.repo,
      recentRoots: this.prefs.recentRoots.map((path) => ({ path, label: basename(path) })),
      searchDocs: this.search.size,
      // Health, so the UI can say "stale" instead of quietly showing an old
      // board: a deaf watcher and a crashed subsystem both look fine otherwise.
      watcher: this.watcher.status(),
      health: degradedState(),
    };
  }

}
