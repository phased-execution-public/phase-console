/**
 * `ServiceRecovery` — link 4 of the `Service` chain.
 *
 * One contiguous section of a class that outgrew one file. The chain is a
 * FILE boundary, not a design boundary: members keep their order, their
 * bodies and their single prototype, so `Service` behaves exactly as it did
 * when this was one declaration — including for the tests that reach its
 * private members. `protected` here means "another link uses it", nothing
 * more. Read the chain in order; `service.ts` holds the concrete class.
 */
import { basename, join, resolve as resolvePath, sep } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, mkdirSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import { instanceId } from '../shared/instances.mjs';
import {
  INSTANCE, INSTANCE_STATE_DIR, SKILL_DIR, STATE_DIR, agentEnabled, checkRoot, distRev, rememberRoot, loadPrefs, savePrefs,
  serverIsStale, staticRoot, CHECK_DEFAULTS,
  type Flags, type Prefs, type RootCheck,
} from './config.ts';
import {
  SessionRegistry, correlate, parseHookPayload,
  type RunLink, type SessionEventName, type SessionRecord, type SessionView,
} from './sessions/registry.ts';
import { hooksStatus, installHooks, uninstallHooks, type HooksStatus, type HooksWrite } from './hooks-install.ts';
import { Store, handoffFor, lockFor, qaFor, readLock, type PlanRecord } from './store.ts';
import {
  ConvergeScheduler, convergePlan, evidenceFingerprint, phaseFingerprint, HALT_DELAY_MS, MAX_BOOT_RESUMES, type ConvergeDeps, type ConvergeReport, type ConvergeTrigger, convergeView, type ConvergeView } from './converge.ts';
import { RECOVER_MAX_PER_PHASE, resumePolicyInstruction } from './runner/runner-core.ts';
import { resumePolicy } from './runner/usage.ts';
import { planWrite, runWrite } from './writes.ts';
import {
  run, invalidate, readMemoryBlock, readQaMode, readSessionPlan, readLint, readGateStatus,
  readText, readBoardText, type Board, type QaMode, type SessionPlan, type LintResult,
  type GateStatus,
} from './engine.ts';
import { SearchIndex, type SearchResult } from './search.ts';
import { listSkills, type SkillInfo } from './skills.ts';
import { DocsWatcher } from './watch.ts';
import {
  degradedState, hasShutdownWork, onDegraded, requestRestart, requestShutdown, stopPlan, supervisor,
} from './lifecycle.ts';
import { log } from './log.ts';
import { qaVerdictGiven } from '../shared/plan-vocab.js';
import { count } from './counters.ts';
import {
  CATEGORIES, Push, isPlanProgress, routeFor, sanitiseCategories, tagFor, type CategoryId,
} from './push/index.ts';
import { Notifications, type NotificationQuery, type NotificationRecord } from './notifications.ts';
import { repoInfo, lastCommit, commitsTouching, type GitRepoInfo, type GitFileInfo } from './git.ts';
import { findMemory, memoryIndexLines } from './memory.ts';
import {
  loadSizing, loadMcpSurcharge, indexGraph, routeLayout, analysePhases, criticalPath, remainingWork,
  resolveBudget, weightOf, type Sizing, type McpSizing, type PhaseAnalysis,
} from './analysis/graph.ts';
import { loadGateVocab, gateKindOf, type GateVocab, type GateKind } from './analysis/gates.ts';
import { rungsToday, spendSummary, type SpendRunView, type SpendView } from './analysis/spend.ts';
import {
  buildInbox, inboxIds, permissionCheckRef, permissionRefusal, pruneAcks, readAcks, removeAck, writeAck,
  INBOX_ACKS_DIR, type InboxAck, type InboxFacts, type InboxView,
} from './inbox.ts';
import { STALL_SIGNAL_META, inboxItemId, parseInboxItemId } from '../shared/attention-model.js';
import { deriveEvidence } from '../shared/evidence-model.js';
import {
  planStats, portfolio, etaSamples, etaFrom, rateFor, phaseEtaFor, healthIssues, isClosedStatus, splitRepos,
  type PlanStats, type Portfolio, type PlanContext, type EtaEstimate, type EtaSample,
  type PhaseEta, type RateReading,
} from './analysis/stats.ts';
import { mcpServersFor, type Plan, type PhaseDetail, type PhaseRow } from './parse/plan.ts';
import {
  Runner, applySettings, VERIFICATION_PARK_NOTE, MCP_PARK_NOTE,
  type AskResult, type RecoverMode, type RunSettingsPatch, type StartOptions,
} from './runner/runner.ts';
import {
  Scheduler, applyScopeFence, errandFoldTarget, foldStands, isExternalWall, lockLapsed, type LockView,
} from './runner/scheduler.ts';
import { canonicalModelId, loadModelsEnv, offeredModels } from './runner/models.ts';
import {
  continueMcpParkedRecord, mcpParkDueAt, DEFAULT_MCP_REQUIRE_TIMEOUT_MS, type McpContinueResult,
} from './runner/mcp-park.ts';
import {
  classifySituation, collectEvidence, gitIn, newEvidenceCache, summariseEvidence, workEvidence,
  type EvidenceDeps, type PhaseEvidence, type Situation,
} from './runner/situation.ts';
import {
  accountRung, accountWallForgives, capErrand, capRefusal, countedRungs, errandFor, errandSaid, forgiveRungs, ladderCaps, lastSettledRung,
  nextRung, openRunRungs, parseSituationKey, progressExtension, retryForgives, runLadderCaps,
  policyAnsweredPayload,
  type RungCause,
  rungSettledPayload, rungWasWithdrawn, RUNG_WITHDRAWN_NOTE, TREE_LOCKED_RUNG_NOTE, personRetryOwed, rungsFor, sameErrand, settleRung, situationLabel, undrivableSentence, type Rung, widenCard, widenInstruction,
  grantedInstruction,
} from './runner/ladder.ts';
import { policyForSituation, policyPrefsOf } from './runner/policy.ts';
import {
  ciRefusedErrand, landingDirective, MAX_CMD_RUNS_PER_PHASE, nextDueFor, parseWatchRef, pollableRefs, redeliverAfter, watchClause,
  watchSummary, WATCH_POLL_MS, type WatchState,
} from './watch-refs.ts';

/**
 * How many times a landing's drive may REJECT before the landing becomes an
 * errand (RCV-8) — the same three as `MAX_BOOT_RESUMES`, because a rejection
 * and a void resume are two ways of the same landing buying nothing.
 */
const MAX_WATCH_REJECTIONS = MAX_BOOT_RESUMES;
import type { WatchLandingOutcome } from './watch-scheduler.ts';
import type { Actor, ClassifiedBy, McpDegradation, PhaseRecord as RunPhaseRecord } from './runner/state.ts';
import { asActor, doorActor, isAutomatic, pressActor, pressDoorOf, viaOfTrigger, type StartActor } from './actor.ts';
import { isRunRequestOf, runRequestInstruction } from './turn/run-requests.ts';
import { isRunAct, type RunAct } from '../shared/verb-model.js';
import { stepGateOf } from './turn/compose.ts';
import { stalePass } from './turn/stale.ts';
import { answerLine, lastAssistantText, TERMINAL_QUESTION_SOURCE, terminalQuestionStep } from './turn/terminal-question.ts';
import { createHash } from 'node:crypto';
import { ceilingSentence } from './start-ceiling.ts';
import { consoleEnded } from './runner/session-record.ts';
import { formatScope, scopeOfRow, scopesIntersect } from '../shared/scope.js';
import {
  KIND_PROFILE, NO_HANDOFF_AUTO_RE, PRESS_ONLY_HALT_KINDS, VERIFICATION_AUTO_RE, isRecoveryClass, recoveryActionsFor,
} from '../shared/recovery-model.js';
import { environmentReport, type EnvIssue } from './env-doctor.ts';
import { Terminals, type SessionEvent, type SessionInfo, type SessionKind } from './terminal.ts';
import { Journal } from './runner/journal.ts';
import {
  HUMAN_STEP_CLOCK_MS, HUMAN_STEPS_LISTED, STEP_TERMINAL_SCRIPT, STEP_WITHDRAW_GRACE_MS, dueHumanStep, isOpenStep, releaseHumanStep, provenDetail, provenInstruction,
  answeredInstruction, askedLines, bodyCarriesSecret, declinedInstruction, deniedInstruction, refusedMove,
  rewriteGuideInstruction, secretPlace,
  stepJournalFields, stepViewOf, tickHumanSteps, windowEndOf,
  type HumanStep, type ReminderQuiet, type StepAnswer, type StepClockPass, type StepEvidence, type StepQuestion, type StepVerbResult,
  type StepView,
  otherWaiters,
} from './human-steps.ts';
import {
  ITEM_CONVERTED_REASON, ITEM_DENIED_REASON, ITEM_GRANTED_REASON, answeredByItem, convertedTurnInput, grantedByItem, ruleFamilyOf,
  strikeLabel, wallOfHookDenial,
} from './permissions/walls.ts';
import {
  CAPABILITY_DEVICE_REFUSAL, grantCovers, grantEndWords, grantRuleOf, type GrantRow,
} from './permissions/grants.ts';
import { GRANT_SCOPE_WORDS, RISK_TIERS, riskOf, type GrantScope } from '../shared/turn-model.js';
import { SETTLED_WELL } from '../shared/run-lifecycle.js';
import { fleetHoldSentence } from '../shared/orchestration-model.js';
import { DEFAULT_QA_MAX_ROUNDS } from '../shared/run-settings.js';
import { EVIDENCE_DIR, EVIDENCE_PER_ATTEMPT, isEvidenceRefusal, readEvidence, screenEvidence, storeEvidence } from './turn/evidence.ts';
import { checkRouteOf, probeReadWords, returnedSentence, shapeVerdict, type StepVerdict } from './turn/verdict.ts';
import { answerFileWords, answerLineFor, answerTargetOf, writeAnswer } from './turn/answer-target.ts';
import { composePlanItem, type PlanItemWords } from './turn/plan-items.ts';
import { cmdOfRef, proofWords, whenWords } from '../shared/proof-words.js';
import { guideCommands } from '../shared/guide-grammar.js';
import { whyPersonWords } from '../shared/turn-model.js';
import { CHECK_EVIDENCE_MAX, CHECK_TIMEOUT_MS, TurnChecker, type CheckResult } from './turn/checker.ts';
import { spawnClaude, type SpawnFn } from './runner/spawn.ts';
import { grantedPush, humanStepEscalationPush, humanStepReturnedPush } from './push/catalogue.ts';
import { DELEGATION_COVER_OF_CARD, OWNER_DOOR_MODES, isPersonDoor, type AuthorityRoute, type PressDoor } from '../shared/door-model.js';
import { ownerDoorMode, type DoorReading } from './owner/door.ts';
import {
  HUMAN_STEP_SNOOZE_DEFAULT_MS, HUMAN_STEP_SNOOZE_MAX_MS, KIND_META, holdRefOf, REMINDER_SERIES_MS, isOpenableUrl, redactSecrets,
} from '../shared/human-step-model.js';
import {
  FREEZE_ESCALATE_MS, escalatePersistedFreeze, freezeVerdict, type PersistedEscalation,
} from './runner/freeze.ts';
import type { LaneLiveness } from './runner/liveness.ts';
import { appendAck as appendRulingAck, ingestRulings, readRulings, rulingsFile, type Ruling } from './runner/rulings.ts';
import {
  autoResolveRun, childrenOf, latestRun, listRuns, loadRun, newRun, owesVerification, phaseRecord, pidAlive, pidHoldsWork, procIdentity,
  rememberAnsweredStep, retirePhaseHalt, runIsOver, reconcileRecordsAgainstBoard, resetForRetry, resetStreak, resolveRunsAgainst, saveRun, setRunState, streakSpent, syncWaitClock,
  slugsNeedingBoard, runDir, waitReasonOf, IN_FLIGHT, PHASE_IN_FLIGHT, RESOLVABLE, isMcpPolicy, mcpReasonText,
  mergeRunChanges, type BoardingBrief, type Errand, type McpPolicy, type PreflightWarning, type RungRecord, type RunState, type VerifySummary, mergeQaHistory, DECLARATION_CAP_SITUATION,
} from './runner/state.ts';
import { openWaitEntry } from './runner/wait-budget.ts';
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
import {
  RECOVERY_TITLES, recoveryKey, recoveryPrompt,
  type RecoveryClass, type RecoveryFacts, type RecoveryRequest,
} from './recovery.ts';
import { buildAgentLaunch, phasedExecutionSkillId } from './agent.ts';
import {
  isVerdict, qaKey, type QaFacts, type QaRequest,
} from './qa-session.ts';
import {
  Approvals, classifyTool, matchedDenyRule, loadPolicy, loadPolicyFor, policyExtras, addPolicyRules,
  editPolicy, planPolicyPath, effectivePlanPolicyPath, notifyOutOfBand, carvedPolicy, suggestedRule,
  autoApproveFor, neverAutoApproves, hitsHidden,
  parseRule, inertRules, HOOK_TOOLS, WRAPPERS_NOT_STRIPPED,
  PERMISSION_PROFILES, PROFILE_LABELS,
  DEFAULT_DENY, DEFAULT_ASK, DEFAULT_ALLOW, POLICY_PATH,
  type Evidence, type PolicyScope, type PermissionProfile,
} from './runner/approvals.ts';
import {
  AUTO_GRANT_REASONS, ETA_POOL_MS, EVENT_BUFFER, HOOK_EVENTS_PER_MINUTE, HookPayloadError, HookRateError, INBOX_SOURCES, MAX_TIMER_MS, OUTCOME_INBOX_DEBOUNCE_MS, OUTCOME_INBOX_MAX_AGE_MS, PhaseClaimedError, RecoveryBusyError, RunBusyError, UNSUPERVISED_WAIT_DEFAULT_MS, autoRecoveryClass, bucketLabel, describeExit, describeToolInput, effortOf, gitPorcelain, gitRead, lockView, modelAlias, recoveryActions, recoveryOwner, seedSkills, situationOfHalt, titleOf, type AutoRecoverResult, type Cached, type ControlResult, type DriveVehicle, type EtaPool, type EvidenceView, type LiveEvent, type LiveListener, type LockRelease, type PhaseDiagnosis, type PhaseLockView, type PhaseView, type PlanDetail, type PlanSummary, type QaOutcome, type RecoveryAction, type RouteView,
} from './service-core.ts';
import type { Service } from './service.ts';
import { ServiceRuns, owedProofWords } from './service-runs.ts';
import { vettedBash } from './vetted-bash.ts';

/*
 * How many times one landed watch ref may resume a phase before the landing
 * becomes a person's errand instead: `MAX_BOOT_RESUMES`, imported from
 * `converge.ts`.
 *
 * It used to be a `MAX_WATCH_RESUMES = 3` of its own here, declared with the
 * note that three "is the same number the boot-resume ladder uses". Two
 * constants agreeing by convention is one constant with a second chance to
 * drift, and the reason it existed at all was that Phase 1 needed the bound
 * before this phase's design was written (its own handoff records the
 * deferral). It is one number now.
 */

/** Owned by `watch-refs.ts` since control-tower phase 6 — the runner's live-lane resume says it too. */
export { landingDirective };

/** A press that may be high is priced as high when its item cannot be read (control-tower phase 149). */
const HIGH_RISK = RISK_TIERS[2];

/**
 * The id a pressed route names (`/api/<head>/<id>/…`), read exactly as the
 * router reads its path — empty segments dropped, each decoded — so a press
 * spelled `/api//human-steps/<id>/grant` is priced by the item it reaches
 * (control-tower phase 149). Empty when it names none or will not decode.
 */
export function routeIdOf(path: string): string {
  const segments = (path.split('?')[0] ?? '').replace(/^\/api\//, '').split('/').filter(Boolean);
  try { return decodeURIComponent(segments[1] ?? ''); } catch { return ''; }
}

/**
 * Is this a `lock:` ref the CONSOLE added around a declared phase rather than
 * one the session declared — the scheduler's implied ref from `waitingOn`, or
 * a minted one? Such a ref never resumes the declaration and never writes an
 * errand (control-tower phase 6, #15 ask 3).
 */
export function consoleLockRef(
  record: { declared?: { watch?: string[]; minted?: string[] }; watch?: string[] }, ref: string,
): boolean {
  if (parseWatchRef(ref)?.kind !== 'lock') return false;
  const own = record.declared?.watch?.length ? record.declared.watch : record.watch ?? [];
  return !own.includes(ref) || Boolean(record.declared?.minted?.includes(ref));
}

/**
 * The sentence `startRun` refuses a plan with when a session it is not
 * driving still works one of its phases — read by `guardRefusal`.
 */
const LIVE_SESSION_REFUSAL = /is still being worked by a live session \(pid \d+/;

/**
 * Was this error a GUARD's refusal rather than a remedy that failed
 * (steady-console phase 5, #514)? A healer vehicle whose start or retry met
 * one never ran anything: the phase's own session is live (`startRun`'s
 * live-session sentence), its lock is leased (`assertNotClaimed`'s
 * `PhaseClaimedError`), the runner is busy (`RunBusyError`) or a recovery
 * session is editing it (`RecoveryBusyError`). Answers which, or null for
 * every other error. One reader, so the vehicles' `.catch` blocks cannot
 * disagree about what a guard is.
 */
export function guardRefusal(error: unknown): 'live-session' | 'lease' | 'run-busy' | 'recovery-busy' | null {
  if (error instanceof PhaseClaimedError) return 'lease';
  if (error instanceof RunBusyError) return 'run-busy';
  if (error instanceof RecoveryBusyError) return 'recovery-busy';
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return LIVE_SESSION_REFUSAL.test(message) ? 'live-session' : null;
}


/** The most a person's answer note or decline reason may say (control-tower phase 133). */
const ANSWER_NOTE_MAX = 2_000;
/** How long an answer waits for the lane that parked on it to leave before it is pressed again (turn-by-turn phase 11). */
const ROAD_BACK_LANE_WAIT_MS = 30_000;

/** The most one question may say, and the most questions one item holds. */
const QUESTION_MAX = 1_000;
const QUESTIONS_MAX = 20;

export abstract class ServiceRecovery extends ServiceRuns {
  /* ---------------------------------------------------------------- *
   * Recovery sessions
   * ---------------------------------------------------------------- */

  /**
   * The live recovery session already working on a target, if there is one.
   *
   * Keyed by `(slug, phase)` rather than by class: two sessions repairing the
   * same phase from different angles would edit the same files, and the second
   * one is never what anybody meant to press. The client reads the same fact
   * off the sessions list it already holds, so the button becomes a chip
   * without a round trip.
   */
  liveRecoveryFor(link: { slug?: string; phase?: number }): SessionInfo | undefined {
    const key = recoveryKey(link);
    return this.terminals.state().sessions.find((session) =>
      !session.exited && session.meta?.recovery && recoveryKey(session.meta.recovery) === key);
  }

  /**
   * Turn "recover this" into the briefing a session can act on — or say why not.
   *
   * The browser names the target; every fact in the prompt is read here, from
   * the board, the run record, the phase diagnosis, the lock file and the
   * health issues. That split is the security property (a page cannot dictate
   * what an agent session is told) and the honesty property: a prompt cannot
   * claim a phase failed verification unless the recorded verification failed.
   *
   * Three refusals, all of them 409s that say what to do instead.
   */
  async resolveRecovery(
    request: RecoveryRequest,
  ): Promise<
    { ok: true; facts: RecoveryFacts }
    | { ok: false; status: number; error: string; sessionId?: string }
  > {
    const refuse = (status: number, error: string, sessionId?: string) =>
      ({ ok: false as const, status, error, ...(sessionId ? { sessionId } : {}) });

    const root = this.root?.path;
    if (!root) return refuse(409, 'No source directory is open.');

    const record = this.store?.get(request.slug);
    if (!record) return refuse(404, `No plan named ${request.slug}.`);

    // 1. The autopilot owns the working tree while it drives. A recovery
    //    session editing the same files under it is the one failure mode that
    //    corrupts work that was going to be fine.
    //
    //    Asked of the TARGET plan first. "Is anything running" was the same
    //    question while there was one runner; with the pool it stops being one,
    //    and a check written as "is the current run busy" would then refuse a
    //    recovery on plan A because plan B was mid-phase — or, worse, allow one
    //    because `current()` happened to answer about a third plan.
    const own = this.drivingRun(request.slug);
    if (own) {
      return refuse(409,
        `${own.slug} is mid-run (${own.status}) — pause or stop it before starting a recovery session.`);
    }
    //    A run on ANOTHER plan is a refusal only when it shares this one's
    //    tree. That used to be unconditional — one console, one working tree —
    //    and it is the arm phase 4 replaced with a scope intersection: two
    //    plans in different repositories have no way to collide, and refusing
    //    them bought nothing but a serialised operator.
    const wanted = request.phase != null
      ? this.scopeOf(request.slug, request.phase) ?? ['all']
      : ['all'];
    for (const other of this.runStates()) {
      const held = this.scheduler.granted(other.id);
      // A run holding no grant yet is between phases: nothing is editing
      // anything, so there is nothing to collide with. And a grant whose TREE
      // is not this console's root belongs to a run working in its own mirror
      // checkout (superproject isolation): a recovery session runs in the
      // root, so the two cannot physically collide however their scopes read.
      const sameGround = (a: string, b: string) => {
        const x = resolvePath(a);
        const y = resolvePath(b);
        return x === y || x.startsWith(y + sep) || y.startsWith(x + sep);
      };
      const overlapping = held.filter((grant) => scopesIntersect(grant.scope, wanted)
        && (!grant.tree || sameGround(grant.tree, root)));
      if (!overlapping.length) continue;
      return refuse(409,
        `${other.slug} is mid-run (${other.status}) in ${formatScope(overlapping[0].scope)}, which a `
        + `recovery session for ${request.slug} would edit under. Pause or stop it first — or leave `
        + `it: when the scope frees, the autopilot's own repair retries by itself (and the button works again).`);
    }

    // 2. Signing in is the fix for an auth halt; an AI session would spend a
    //    turn discovering it cannot authenticate and report success anyway.
    //    Probed as the RUN's account — the machine login being healthy says
    //    nothing about the profile the halted run was paying with.
    if (request.class === 'auth-interrupted') {
      const haltedAccount = request.runId && this.root?.ok
        ? loadRun(this.root.path, request.slug, request.runId, this.liveRunId())?.accountId
        : this.runStates().find((run) => run.slug === request.slug)?.accountId;
      const auth = haltedAccount
        ? await checkAuthFor(root, await this.accounts.envFor(haltedAccount), haltedAccount, true)
        : await this.authStatus(true);
      if (!auth.loggedIn) {
        return refuse(409,
          `${haltedAccount ? `${this.accounts.labelFor(haltedAccount)} is` : 'Claude is'} signed out `
          + '— sign in first, then continue the run. A recovery session cannot authenticate for you.');
      }
    }

    // 3. One recovery per target.
    const already = this.liveRecoveryFor(request);
    if (already) {
      return refuse(409,
        `A recovery session for ${request.slug}${request.phase != null ? ` phase ${request.phase}` : ''} `
        + 'is already running.', already.id);
    }

    const [board, runState, diagnosis] = await Promise.all([
      this.board(request.slug),
      request.runId
        ? Promise.resolve(loadRun(root, request.slug, request.runId, this.liveRunId()))
        : this.runFor(request.slug),
      request.phase != null ? this.phaseDiagnosis(request.slug, request.phase) : Promise.resolve(null),
    ]);

    const rows = record.plan?.graph ?? [];
    const facts: RecoveryFacts = {
      ...request,
      scriptsDir: this.flags.scriptsDir,
      skillId: phasedExecutionSkillId(this.skills()),
      newOwner: recoveryOwner(request),
      ...(titleOf(rows, request.phase) ? { phaseTitle: titleOf(rows, request.phase) } : {}),
      ...(runState?.status ? { runStatus: runState.status } : {}),
      ...(runState?.halt?.reason ? { haltReason: runState.halt.reason } : {}),
      // A recovery of a branched run must commit where the run commits — the
      // discipline block flips its branch bullet on this.
      ...(runState?.gitMode === 'new-branch'
        ? { gitStrategy: { branch: `pe/${request.slug}` } }
        : {}),
      // When the interruption WAS a usage limit, say so: the session must know
      // the stop was quota, not the work. It must ALSO not be told that about a
      // park on external work, which shares the clock — `waitReason` is the
      // recorded answer, and reading it beats the regex over prose this used to
      // run, which called any reason without the words "usage limit" a limit.
      ...(runState?.waitUntil && waitReasonOf(runState) === 'usage-limit'
        ? {
          limit: {
            account: this.accounts.labelFor(runState.accountId),
            resetsAt: new Date(runState.waitUntil).toLocaleString(),
          },
        }
        : {}),
      board: rows.length
        ? rows.map((row) => ({
          phase: row.phase,
          state: board.states[row.phase] ?? 'unknown',
          ...(row.title ? { title: row.title } : {}),
        }))
        : Object.entries(board.states).map(([phase, state]) => ({ phase: Number(phase), state })),
      ...(diagnosis
        ? {
          diagnosis: {
            blockedOn: diagnosis.blockedOn,
            boardState: diagnosis.boardState,
            said: diagnosis.said,
            verification: diagnosis.verification,
            lint: diagnosis.lint,
            workingTree: diagnosis.workingTree,
            ...(diagnosis.workingTreeUnreadable ? { workingTreeUnreadable: diagnosis.workingTreeUnreadable } : {}),
            sessionId: diagnosis.sessionId,
            resumable: diagnosis.resumable,
          },
        }
        : {}),
    };

    if (request.class === 'stale-claim-takeover') {
      // The FILE, not the store's scan — a claim re-taken since the last scan
      // must read as live, exactly as `releaseLock` insists.
      const handoffsDir = this.root?.handoffsDir;
      const lock = handoffsDir ? readLock(handoffsDir, request.slug, request.phase!) : null;
      if (lock) {
        facts.lockOwner = lock.owner;
        facts.lockDetail = lock.expired
          ? 'the lease has expired'
          : `the lease is still live until ${lock.leaseUntil ? new Date(lock.leaseUntil).toISOString() : 'an unrecorded time'}`;
      }
      const detail = await this.phaseLock(request.slug, request.phase!);
      if (detail) facts.lockDetail = detail;
    }

    if (request.class === 'plan-repair') {
      // Refused outright, and said plainly. Closure already demotes this plan's
      // issues to `info`, so the scan below would find nothing and answer "the
      // board and its artefacts agree" — true of the severities, misleading about
      // the plan. Repairing a closed plan is a real thing to want; it just starts
      // with reopening it.
      if (this.isClosedPlan(request.slug)) {
        return refuse(409,
          `${request.slug} is closed — reopen it before repairing it, or its board will go quiet again the moment it is fixed.`);
      }
      const issues = healthIssues(await this.context(record))
        .filter((issue) => issue.severity === 'error' || issue.severity === 'warning')
        // A phase-scoped repair only wants that phase's issues; a plan-wide one
        // takes them all.
        .filter((issue) => request.phase == null || issue.phase == null || issue.phase === request.phase);
      if (!issues.length) {
        // Say what IS true when the phase's §Verification is what stopped it
        // (run f0da619a): a command the runner merely does not know is
        // answered by one exact approval — the operator's to give, never a
        // paid session's — and a park the facts have already cleared by Retry.
        const [review] = request.phase != null
          ? await this.verificationReviews(request.slug, { onlyPhases: [request.phase], run: runState ?? null })
          : [];
        const answers = review?.items.filter((item) => item.approvable) ?? [];
        if (review && answers.length) {
          return refuse(409,
            `phase ${request.phase}'s §Verification needs your approval, not a repair: `
            + `${answers.map((item) => item.text).join('; ')} — approve it when the run is started again `
            + '(the Decisions stage lists it), and the phase boards with no session spent.');
        }
        const parked = request.phase != null ? runState?.phases?.[String(request.phase)] : undefined;
        if (review && review.verdict !== 'parks' && parked?.status === 'parked'
          && VERIFICATION_PARK_NOTE.test(parked.note ?? '')) {
          return refuse(409,
            `phase ${request.phase}'s §Verification is runnable now — Retry boards it; nothing needs repairing.`);
        }
        return refuse(409,
          `${request.slug} has no plan errors to repair — the board and its artefacts agree.`);
      }
      facts.issues = issues.map((issue) => ({
        kind: issue.kind,
        message: issue.message,
        severity: issue.severity,
        ...(issue.phase != null ? { phase: issue.phase } : {}),
      }));
    }

    return { ok: true, facts };
  }

  /**
   * The gate in front of every recovery: is there anything left to recover?
   *
   * (1) Reconcile records against the live board — a phase finished outside
   * the run closes here, the halt anchored to it dissolves, and the answer is
   * `superseded` with nothing spawned. (2) A standing `resolved` on the run
   * is an answer somebody (or the board resolver) already gave — honored, not
   * relitigated.
   *
   * `owed` (#690, #658): the board reads the phase done and the console still
   * owes its §Verification (`owesVerification`). The board's `done` is the
   * handoff that proof is about, so it supersedes nothing — the reconcile
   * above has already declined the record, and the halt about it stands.
   * A person's recovery goes on with it (`recoverPhase`: Re-check, or Resume
   * of the phase's own session, whose checks then run the proof); every other
   * door leaves it owing for the drive or such a press to run.
   */
  protected async preRecoveryGate(
    slug: string, state: RunState, phase: number,
    /**
     * `verb: true` is the operator's `recover` (`recoverPhase`), which is also
     * held to its own ledger (RCV-4): `unchanged` when the phase's evidence
     * fingerprint is the one the last recovery ran under, `capped` past
     * `RECOVER_MAX_PER_PHASE`. The healer's two calls never ask — its dedup is
     * the situation fingerprint (RCV-9), and an `interrupted` rung must stay
     * re-climbable once over evidence a restart did not move.
     */
    opts: {
      verb?: boolean;
      /**
       * How the gate writes what it reconciled — the healer's merge onto the
       * record as it stands (control-tower phase 110, #178); a whole-copy save
       * for every other caller, which read the run just now.
       */
      persist?: () => void;
    } = {},
  ): Promise<'proceed' | 'superseded' | 'resolved' | 'unchanged' | 'capped' | 'owed'> {
    const write = opts.persist ?? (() => saveRun(state));
    // `if (board)` used to be dead code: `boardStates` caught internally and
    // always returned an object, so this branch ran against an EMPTY board and
    // reconciled records against a read that had never happened. `board.error`
    // is the fact that was missing — an unreadable board supersedes nothing,
    // and the gate falls through to the `resolved` check below.
    const read = await this.board(slug).catch(() => null);
    const board = read && !read.error ? read.states : null;
    let owed = false;
    if (board) {
      const pooled = this.runners.get(slug);
      const holder = pooled?.current()?.id === state.id && !pooled.busy() ? pooled : null;
      const result = holder
        ? holder.reconcileAgainstBoard(board)
        : reconcileRecordsAgainstBoard(state, board);
      if (!holder && result.changed) {
        try { write(); } catch { /* a failed write must not block the verdict */ }
        this.emit('run:state', { state });
      }
      // "The board moved past the halt" is tested by `board[phase] === 'done'`,
      // which is exactly true of a phase a QA verdict is HOLDING — and exactly
      // the wrong conclusion about it. That phase is settled as work and
      // unsettled as a blocker: the engine keeps every dependent behind it, and
      // the ladder has a rung for it. The gate refused that rung one line before
      // the spawn, answering "the board had already moved past the halt —
      // records reconciled, nothing to launch" about a plan where nothing had
      // moved past anything.
      //
      // Keyed on the BOARD FACT, deliberately, and NOT on the halt's kind: the
      // run that exposed this was parked by an earlier build, so its halt
      // carries no `kind` and no `phase` at all. A fix that reads the halt
      // leaves every run parked before it shipped wedged for ever — and those
      // are precisely the runs that need it.
      // No `wedgeCleared` term. It asked "does the BOARD have anything ready or
      // in flight?" — a plan-wide fact answering a per-phase question. Whether
      // some unrelated chain has work says nothing about whether THIS phase's
      // verdict is holding its own dependents, so on any plan with a parallel
      // branch the exemption silently evaporated and the gate refused the rung
      // again. It only ever looked right because the run that exposed the bug
      // happened to have an empty ready set.
      // An owed §Verification first (#690, #658): the board's `done` is the
      // handoff the proof is about, so it answers nothing — and "superseded"
      // was what every door then acted on, standing the halt down as
      // "resolved on its own" over a phase nobody had verified. The reconcile
      // above declined the record, so `result.closed` never names it.
      const record = state.phases[String(phase)];
      owed = board[phase] === 'done' && Boolean(record) && owesVerification(record!);
      if (!owed && board[phase] === 'done' && await this.qaHolds(slug, phase)) return 'proceed';
      // `superseded` means THIS pass's reconcile closed the phase, or its record
      // already reads done (steady-console phase 22, #494). A board-done phase
      // whose record the reconcile HELD — reopened, a `failed` record over a red
      // verification that ran, an adjudicated halt — is still open work: the
      // board's `done` is a handoff that cannot outrank the red. It used to
      // answer `superseded`, so Re-check returned the run untouched with no
      // journal line, and Recover anchored on a gated sibling instead.
      const held = Boolean(record) && record!.status !== 'done' && !result.closed.includes(phase);
      if (!owed && !held && (result.closed.includes(phase) || board[phase] === 'done')) {
        const now = new Date().toISOString();
        const slot = ((state.recoveries ??= {})[String(phase)] ??= { attempts: 0, lastAt: now });
        slot.lastAt = now;
        slot.lastOutcome = 'superseded';
        if (!state.resolved) autoResolveRun(state, board);
        try { write(); } catch { /* as above */ }
        this.emit('run:state', { state });
        // The urgent card this halt raised is now about nothing — stand it
        // down, with the quiet corrective push (same tag replaces the alarm).
        this.retractHalt(state, `the board already shows phase ${phase} done — records reconciled`, { push: true });
        return 'superseded';
      }
    }
    // An owed proof is not a stop somebody answered: a standing `resolved`
    // does not settle what nobody verified.
    if (!owed && state.resolved) return 'resolved';
    // …while a person's Re-check of one stays held to its own ledger (RCV-4):
    // the cap and the unchanged-evidence refusal both name Retry, which keeps
    // the proof owed (#658), so neither closes anything.
    if (opts.verb) {
      const ledger = state.recoveries?.[String(phase)]?.recovers;
      if (ledger && ledger.count >= RECOVER_MAX_PER_PHASE) return 'capped';
      if (ledger?.lastFingerprint && board) {
        const now = this.fingerprintFor(slug, state, board, read?.qa);
        if (now === ledger.lastFingerprint) return 'unchanged';
      }
    }
    return owed ? 'owed' : 'proceed';
  }

  /**
   * The evidence fingerprint over THIS console's facts — the converge pass's
   * function over the same inputs (`allLocks`, the gate stamp, the board's
   * QA), so a direct caller (the Recover press, the healer without a pass, a
   * test) answers "unchanged" exactly as the loop would.
   */
  protected fingerprintFor(slug: string, state: RunState, board: Record<number, string>, qa?: Parameters<typeof evidenceFingerprint>[4]): string {
    return evidenceFingerprint(
      state, board, this.allLocks().filter((lock) => lock.slug === slug), this.gateStampFor(slug), qa, Date.now(), this.accountsStampFor(),
    );
  }

  /**
   * What a finished recovery session actually achieved, checked rather than
   * assumed.
   *
   * The whole point of linking a session to a target is that its exit can be
   * answered with evidence: the board is re-read, the run re-resolved, the
   * plan re-validated. "The session ended" is not an outcome — every session
   * ends.
   */
  async recoveryOutcome(link: {
    kind: string; slug?: string; phase?: number; runId?: string;
  }): Promise<{ fixed: boolean; noDefect?: boolean; headline: string; detail: string }> {
    const slug = link.slug;
    if (!slug || !this.root) {
      return { fixed: false, headline: 'Recovery finished', detail: 'Nothing to check it against.' };
    }

    // The watcher may not have noticed the session's writes yet, and every
    // engine answer is cached by revision — so ask for a fresh read before
    // judging what the session achieved.
    this.reread(slug);

    if (link.kind === 'plan-repair') {
      // A repair launched for a verification-preflight park is judged by the
      // thing that parked the run: does every open phase now extract at least
      // one runnable command? `lint.ok` cannot judge it — F14 is warning-tier
      // and leaves lint green before AND after, which would call every such
      // repair "fixed" no matter what the session did.
      const pooled = this.runners.get(slug)?.current();
      const target = pooled && pooled.slug === slug && (!link.runId || pooled.id === link.runId)
        ? pooled
        : link.runId ? loadRun(this.root.path, slug, link.runId, this.liveRunId()) : null;
      if (target?.halt?.kind === 'verification-preflight') {
        // Judged by the rule that parked it — the verification review, under
        // the run's own start-door answers — never by the session's word, and
        // never by "is anything runnable", which called a repair fixed while
        // `Person-check: halt` would park the same phase again.
        const parks = (await this.verificationReviews(slug, {
          ...(target.onlyPhases?.length ? { onlyPhases: target.onlyPhases } : {}), run: target,
        })).filter((review) => review.verdict === 'parks').map((review) => review.park!);
        const fixed = parks.length === 0;
        return {
          fixed,
          headline: fixed ? `${slug}'s §Verification is runnable` : `${slug} still has unrunnable §Verification`,
          detail: fixed
            ? 'Every open phase now reviews clear — boarding will pass.'
            : parks.join('; '),
        };
      }
      const lint = await this.lint(slug);
      const fixed = Boolean(lint?.ok);
      return {
        fixed,
        headline: fixed ? `${slug} validates` : `${slug} still has plan errors`,
        detail: fixed
          ? 'validate.sh exits 0 — the plan, its handoffs and its INDEX agree again.'
          : lint?.summary ?? 'validate.sh is still red — open the plan and look.',
      };
    }

    const phase = link.phase;
    if (phase == null) {
      return { fixed: false, headline: `Recovery for ${slug} finished`, detail: 'Check the board.' };
    }

    const board = await this.board(slug);
    const state = board.states[phase] ?? 'unknown';
    const fixed = state === 'done';
    if (fixed) {
      return {
        fixed,
        headline: `${slug} P${phase} is done`,
        detail: `The board now reads done — ${RECOVERY_TITLES[link.kind as RecoveryClass] ?? 'the recovery'} worked.`,
      };
    }
    // Before scoring a miss a failure, ask whether there was anything to fix:
    // a verification-shaped recovery whose commands all pass found NO DEFECT,
    // and "found nothing wrong" must not read as "failed to fix" — that
    // scoring is what left halts standing over healthy phases.
    if (link.kind === 'halted-verification') {
      const run = this.runners.get(slug)?.current()
        ?? (this.root ? listRuns(this.root.path, slug, this.liveRunId()).find((r) => r.phases[String(phase)]) : null);
      const record = run?.phases[String(phase)];
      const text = this.store?.get(slug)?.plan?.phases[phase]?.verification;
      if (run && text) {
        try {
          const verification = await verifyPhase(text, {
            cwd: join(run.root, record?.verifiedIn ?? '.'),
            timeoutMs: 5 * 60_000,
          });
          if (verification.ran.length && verification.ran.every((r) => r.ok)) {
            return {
              fixed: false,
              noDefect: true,
              headline: `${slug} P${phase}: nothing to fix`,
              detail: 'Every verification command is green — the recovery found no defect, '
                + 'so the halt is stood down rather than re-armed.',
            };
          }
        } catch { /* an unrunnable re-check keeps the honest miss below */ }
      }
    }
    return {
      fixed,
      headline: `${slug} P${phase} is still ${state}`,
      detail: 'The recovery session ended without moving the board — inspect it before starting another.',
    };
  }

  /**
   * Move the run record to where the board says it now is — the write-back
   * half of a recovery session's exit.
   *
   * `recoveryOutcome` computes the verdict; this makes it true on the run. For
   * a while the verdict went only into a notification, so the phase stayed
   * `failed`, the run stayed `halted`, and the button that had just worked was
   * offered again. Three rules keep the write safe:
   *
   *  - **Never under a live loop.** A busy runner owns its state, and the
   *    resumed loop re-reads the board anyway.
   *  - **The pooled object first.** `runFor` prefers an idle Runner's
   *    in-memory state over disk, so when the pool still holds this run, THAT
   *    object is the one rewritten — a disk-only edit would be shadowed until
   *    the next restart.
   *  - **Annotation on a miss.** A not-fixed outcome only records the attempt;
   *    the halt keeps standing and keeps its words.
   *
   * On success the run lands on `parked` with `Runner.recover`'s own wording —
   * one vocabulary for both recovery paths, and the state auto-continue and
   * the Continue button both already consume.
   */
  syncRecoveredRun(
    link: { kind: string; slug?: string; phase?: number; runId?: string },
    outcome: { fixed: boolean; noDefect?: boolean; headline?: string; detail?: string },
    by = 'an AI recovery session',
  ): RunState | null {
    const slug = link.slug;
    if (!slug || !this.root?.ok) return null;

    const pooled = this.runners.get(slug);
    if (pooled?.busy()) {
      // The loop owns the state — hand it the write instead of skipping it.
      // Returning null here (which this did) is how records stayed `failed`
      // forever while the resumed run drove past them: auto-continue
      // restarts the run inside the same exit handler, so the race was
      // structural, not incidental. Only positive verdicts are queued; a
      // true miss keeps the halt standing by design.
      if (link.phase != null && link.kind !== 'plan-repair' && (outcome.fixed || outcome.noDefect)) {
        pooled.enqueueResolution({
          phase: link.phase,
          outcome: outcome.fixed ? 'done' : 'no-defect',
          by,
        });
        return pooled.current();
      }
      return null;
    }
    const held = pooled?.current();
    const target = held && held.slug === slug && (!link.runId || held.id === link.runId)
      ? held
      : link.runId
        ? loadRun(this.root.path, slug, link.runId, this.liveRunId())
        : latestRun(this.root.path, slug, this.liveRunId());
    if (!target) return null;
    if (!RESOLVABLE.includes(target.status) && target.status !== 'parked') return null;

    const now = new Date().toISOString();
    const phase = link.phase;

    // A plan repair for a run that PARKED at the verification preflight: the
    // parked phases never ran, so "fixed" must not mark anything done — they
    // go back to pending, the halt clears, and the auto-continue resume
    // boards them again through the same preflight that parked them. Checked
    // by the halt's own kind, read BEFORE anything clears it, and checked
    // ahead of the generic phase branch below — which would otherwise write
    // `done` on a phase that has not spent a minute.
    if (link.kind === 'plan-repair' && target.halt?.kind === 'verification-preflight') {
      const slotKey = phase != null ? String(phase) : 'plan';
      return this.writeStoredRun(target, (state) => {
        const slot = ((state.recoveries ??= {})[slotKey] ??= { attempts: 0, lastAt: now });
        slot.lastAt = now;
        if (!outcome.fixed) {
          if (state.halt?.reason) slot.lastReason = state.halt.reason;
          delete slot.fixed;
          return;
        }
        for (const record of Object.values(state.phases)) {
          if (record.status !== 'parked') continue;
          if (!VERIFICATION_PARK_NOTE.test(record.note ?? '')) continue;
          record.status = 'pending';
          record.note = undefined;
          record.endedAt = undefined;
          delete record.preflight;
          delete record.mcpDegraded;
        }
        slot.fixed = true;
        delete slot.lastReason;
        state.halt = null;
        resetStreak(state);
        state.resolved = null;
        state.reopenedAt = null;
        setRunState(state, 'parked');
        state.finishedReason = `the plan's §Verification is runnable again — repaired by ${by}. `
          + 'Continue to carry on through the rest of the plan.';
      });
    }

    if (link.kind === 'plan-repair' && phase == null) {
      if (!outcome.fixed) return null;
      // A repair may only clear a halt that was ABOUT the plan's paperwork —
      // by kind, or by the words on a record written before kinds existed.
      const halt = target.halt;
      const lintHalt = halt != null
        && (halt.kind === 'plan-lint' || (!halt.kind && /validate\.sh|plan error/i.test(halt.reason)));
      if (!lintHalt) return null;
      return this.writeStoredRun(target, (state) => {
        state.halt = null;
        state.resolved = null;
        state.reopenedAt = null;
        setRunState(state, 'parked');
        state.finishedReason = `the plan validates again — closed by ${by}. `
          + 'Continue to carry on through the rest of the plan.';
        const slot = ((state.recoveries ??= {}).plan ??= { attempts: 0, lastAt: now });
        slot.lastAt = now;
        slot.fixed = true;
      });
    }

    if (phase == null) return null;

    return this.writeStoredRun(target, (state) => {
      const slot = ((state.recoveries ??= {})[String(phase)] ??= { attempts: 0, lastAt: now });
      slot.lastAt = now;
      if (outcome.noDefect && !outcome.fixed) {
        // The recovery concluded nothing was wrong. Clearing the halt and
        // resolving the stop is the honest write; inventing `done` on a
        // phase the board does not show done is not — the record keeps its
        // status, annotated by the resolution.
        slot.lastOutcome = 'no-defect';
        delete slot.lastReason;
        state.halt = null;
        retirePhaseHalt(state.phases[String(phase)]);
        resetStreak(state);
        state.resolved ??= {
          at: now,
          auto: true,
          reason: `a recovery by ${by} found nothing wrong — ${outcome.detail ?? outcome.headline ?? 'verification passes'}`,
        };
        return;
      }
      if (!outcome.fixed) {
        // The failed attempt is bookkeeping the auto-recovery budget reads;
        // the halt keeps standing so the operator still sees why it stopped.
        if (state.halt?.reason) slot.lastReason = state.halt.reason;
        delete slot.fixed;
        slot.lastOutcome = 'failed';
        return;
      }
      const record = phaseRecord(state, phase);
      record.status = 'done';
      record.endedAt ??= now;
      record.note = `closed by ${by}`;
      slot.fixed = true;
      slot.lastOutcome = 'fixed';
      delete slot.lastReason;
      state.halt = null;
      // The stored twin of `Runner.runRecovery`'s retire. Without it a phase its
      // own recovery had just closed still carried a `verify-failed` ending, and
      // the classifier read it (arm 11, `verify-red`) over the `done-unrecorded`
      // the evidence actually supports.
      retirePhaseHalt(record);
      resetStreak(state);
      // Same rule as `start` on resume: the resolution was about the stop this
      // recovery just ended, and left in place it silences the next one's card.
      state.resolved = null;
      state.reopenedAt = null;
      setRunState(state, 'parked');
      state.finishedReason = `phase ${phase} was closed by ${by}. `
        + 'Continue to carry on through the rest of the plan.';
    });
  }

  /**
   * Launch the recovery agent for a halted run, if — and only if — every guard
   * passes. The unattended half of the Fix-with-AI button.
   *
   * The guards run in the order a person would apply them: is the run even
   * asking to be healed, is the halt a kind an agent clears, is the console
   * allowed to spawn agents, is there budget left, and did the *identical*
   * failure already burn an attempt (a loop that fails the same way twice is a
   * person's to read, not a third session's). The attempt counter is bumped
   * and persisted BEFORE the mint, so a console that dies mid-recovery
   * relaunches at most what the budget still allows on the next boot.
   */
  /**
   * Commits that landed since the newest settled rung began — the evidence
   * `ladderExtendOnProgress` extends a spent rung count on. Counted in the
   * phase's scoped repositories, the way `workEvidence` counts for the
   * classifier; null when no rung has settled yet (nothing to count from).
   */
  private async progressSinceLastRung(
    slug: string, phase: number, slot: { rungs?: RungRecord[] } | undefined,
  ): Promise<{ commits: number; since: string } | null> {
    const last = lastSettledRung(slot);
    if (!last) return null;
    const deps = this.evidenceDeps(slug);
    const dirs = await Promise.resolve(deps.repos?.(slug, phase) ?? []).catch((): string[] => []);
    const work = await workEvidence(deps.git ?? gitIn(deps.root), last.at, dirs).catch(() => null);
    return { commits: work?.commits ?? 0, since: last.at };
  }

  /**
   * Why the ladder's rungs cannot be driven on THIS console — named on the
   * errand, because `nextRung`'s "no rung … is available on this console yet"
   * reached the journal and never the person who could act (measured: four
   * `plan-broken` stand-downs and two `foreign-stale`, each with a card that
   * read as if no rung existed). It used to answer for three situations by
   * name; since phase 10 (RCV-7) it answers for EVERY table `resolveVehicle`
   * refuses, rung by rung, from the refusal reasons themselves — the flag, the
   * preference, the clock, the account, the missing ref. Null only when some
   * rung is drivable, because then the ladder climbs and no sentence is owed.
   * The drive loop reads the same answer through `RunnerDeps.rungUnavailable`.
   */
  protected unavailableRungHint(
    situation: Situation, record: RunPhaseRecord | undefined, evidence: PhaseEvidence | null,
    slug: string, state: RunState | null,
  ): string | null {
    return undrivableSentence(situation.key, this.rungRefusals(situation, record, evidence, slug, state));
  }

  /**
   * The `wait-heal` rung, driven (phase 10): a `require` MCP park still on
   * its clock. The timer is re-armed — a restart may have lost it — and the
   * rung is accounted ONCE per park, so the ladder card says who is working
   * and the flip (`continueMcpParkedRecord`) settles it when the clock fires.
   * Written through `slot.rungs` directly rather than `accountRung`, like the
   * flip: nothing launched, so the legacy launch counter must not move.
   */
  private driveWaitHeal(
    slug: string, state: RunState, phase: number, situation: Situation,
    vehicle: { kind: 'wait-heal'; until: string }, journal: Journal, signed: { by: string; trigger: string },
  ): void {
    const record = state.phases[String(phase)];
    const parkedAt = record?.mcpPark?.at ?? '';
    const slot = ((state.recoveries ??= {})[String(phase)] ??= { attempts: 0, lastAt: new Date().toISOString() });
    const held = (slot.rungs ?? []).some((r) => r.rung === 'wait-heal' && r.situation === situation.key && r.at >= parkedAt);
    if (!held) {
      const at = new Date().toISOString();
      (slot.rungs ??= []).push({ situation: situation.key, rung: 'wait-heal', at, outcome: 'running', note: `waits until ${vehicle.until}` });
      slot.lastAt = at;
      journal.append('phase.rung', {
        situation: situation.key, rung: 'wait-heal', params: null, vehicle: 'timer', attempt: countedRungs(slot.rungs ?? []).length,
        by: signed.by, trigger: signed.trigger, until: vehicle.until,
      }, phase);
      try { saveRun(state); } catch { /* the timer matters more than the write */ }
    }
    this.armMcpRequireTimer(slug, phase, Date.parse(vehicle.until));
  }

  /**
   * The service's ONE settlement door (phase 10, RCV-6): settle the phase's
   * newest open rung and write `phase.rung-settled` with the whole payload —
   * situation, params, cost, note. Every `settleRung` under `service*.ts`
   * goes through here (`test/invariants.test.ts` holds it), so the journal
   * can never again carry a settlement that says only `{outcome, rung}`.
   * Answers the settled record, or null when nothing was open.
   */
  protected settleRungOn(
    state: RunState, phase: number, outcome: NonNullable<RungRecord['outcome']>, note?: string, costUsd?: number,
    cause?: RungCause, haltKind?: string | null,
  ): RungRecord | null {
    const slot = state.recoveries?.[String(phase)];
    if (!slot) return null;
    const settled = settleRung(slot, outcome, costUsd, note, cause, haltKind);
    if (settled && this.root?.ok) {
      Journal.for(this.root.path, state.slug, state.id).append('phase.rung-settled', rungSettledPayload(settled), phase);
    }
    return settled;
  }

  /**
   * A healer vehicle whose start threw (steady-console phase 5, #514): a
   * guard's refusal (`guardRefusal`) settles the rung `withdrawn` with
   * `cause: 'guard'` — nothing ran, nothing is spent, the phase's counted
   * rungs stay where they were. Any other error settles `failed`, as ever.
   */
  protected settleVehicleError(slug: string, state: RunState, phase: number, error: unknown): void {
    const message = (error as Error)?.message ?? String(error);
    const guard = guardRefusal(error);
    log.warn('run.auto-recovery-failed', { slug, phase, error, ...(guard ? { guard } : {}) });
    if (guard) {
      this.settleRungOn(state, phase, 'withdrawn', `refused by a guard (${guard}) before anything ran — ${message.slice(0, 200)}`, undefined, 'guard');
      return;
    }
    this.settleRungOn(state, phase, 'failed', message);
  }

  /**
   * The phases whose OWN session is live under this run (steady-console
   * phase 5, #514): a child of the run whose pid still holds work, or a lock
   * owned by `autopilot/<runId>` whose session the registry reads live. The
   * healer's candidate walk judges none of them.
   */
  /**
   * How much of the run's QA round budget a phase has spent (#539): its FAILED
   * rounds — the ledger merged onto the record, the runner's count — against
   * `qaMaxRounds`. Read only when its gating verdict is `fail`; any other
   * verdict spends nothing here.
   */
  protected async qaBudgetOf(
    slug: string, state: RunState, phase: number, evidence: PhaseEvidence,
  ): Promise<{ rounds: number; max: number; spent: boolean }> {
    const max = state.qaMaxRounds ?? DEFAULT_QA_MAX_ROUNDS;
    if (evidence.qa?.mode !== 'on' || evidence.qa.result !== 'fail') return { rounds: 0, max, spent: false };
    const record = state.phases[String(phase)];
    if (record) mergeQaHistory(record, await this.qaHistory(slug, phase));
    const rounds = (record?.qa ?? []).filter((entry) => entry.verdict === 'fail').length;
    return { rounds, max, spent: max > 0 && rounds >= max };
  }

  protected phasesLiveUnderRun(
    state: RunState, locks: readonly { owner: string; session?: string; slug?: string; phase?: number }[],
  ): Set<number> {
    const live = new Set<number>();
    for (const child of childrenOf(state)) {
      try { if (pidHoldsWork(child.pid, procIdentity(child))) live.add(child.phase); } catch { /* an unreadable pid is no evidence */ }
    }
    const owner = `autopilot/${state.id}`;
    for (const lock of locks) {
      if (lock.owner !== owner || typeof lock.phase !== 'number') continue;
      try { if (this.lockPresenceFor(lock) === 'live') live.add(lock.phase); } catch { /* unknown presence is no evidence */ }
    }
    return live;
  }

  /**
   * Why a run a rung just FIXED must not continue by itself — or null when it
   * may (control-tower phase 81, #105). Asked of evidence read now: the board,
   * re-read from disk (the session's last commit lands a moment before its
   * process exits), must show the phase done; a `halt-on-everything` run is one
   * the operator continues; and a standing errand is a decision still owed.
   */
  protected async recoveryContinueRefusal(slug: string, after: RunState, phase: number): Promise<string | null> {
    this.reread(slug);
    const board = await this.board(slug).catch(() => null);
    if (!board || board.error) return `the board could not be read after the recovery${board?.error ? ` (${board.error})` : ''} — nothing continues on a guess`;
    if (board.states[phase] !== 'done') return `the board reads phase ${phase} ${board.states[phase] ?? 'unknown'}, not done — the recovery's fix is not on disk`;
    if (after.autonomy === 'halt-on-everything') return 'the run is halt-on-everything — the operator continues it';
    if (after.errand) return `a decision is owed first: ${after.errand.need}`;
    return null;
  }

  async maybeAutoRecover(
    slug: string,
    pass: { trigger?: string; fingerprint?: string; gates?: Record<number, string> } = {},
  ): Promise<AutoRecoverResult> {
    const no = (reason: string, extra: Partial<AutoRecoverResult> = {}): AutoRecoverResult =>
      ({ launched: false, reason, ...extra });
    // Who is classifying (RCV-9): the healer, on whichever trigger woke the
    // convergence loop — every `phase.situation` and `phase.rung` this pass
    // writes carries the word, the runner's own climb writes `drive`.
    const by: ClassifiedBy = 'heal';
    const trigger = pass.trigger ?? 'direct';
    const healActor = (situation: string, rung: string, attempt: number, perPhase: number): StartActor =>
      doorActor('converge-heal', {
        by, via: viaOfTrigger(trigger), origin: `converge:${trigger}`,
        trigger: situation, guard: `ladder:${rung}`, counter: `ladderPerPhaseRungs:${attempt}/${perPhase}`,
      });
    if (!this.root?.ok) return no('no source directory is open');
    if (this.liveRunner(slug)) return no('the run is live again');

    const state = await this.runFor(slug);
    if (!state) return no('no run of that plan');
    if (!state.autoRecover) return no('the run opted out of auto-recovery');

    /* What this pass READ, and the fence around it (control-tower phase 110,
     * #178). A pass can spend minutes classifying under load, and the halt it
     * was woken for may be answered meanwhile — the operator's Retry boarded
     * attempt 3 of this plan's P33 while a heal due "a minute after the halt"
     * read attempt 2 for five, then saved that copy over the live run. So the
     * pass never writes its copy back: what it changes is MERGED onto the record
     * as it stands (`mergeRunChanges`, through the stored-run writer, which
     * hands a live run's edit to its own runner); and before it writes or acts
     * it re-reads, and drops the pass when the run is live again or a phase
     * holds a newer attempt than it read. `copy` is the record as this pass
     * last read or wrote it, so its own merged changes never read as somebody
     * else's. */
    let copy = structuredClone(state);
    const movedOn = (): string | null => {
      if (this.liveRunner(slug)) return 'the run is live again';
      const now = this.root?.ok ? loadRun(this.root.path, slug, state.id, this.liveRunIds()) : null;
      if (!now) return 'the run can no longer be read';
      if (IN_FLIGHT.includes(now.status) && !IN_FLIGHT.includes(state.status)) return `the run reads ${now.status} again`;
      for (const [key, record] of Object.entries(now.phases)) {
        const was = copy.phases[key]?.attempts ?? 0;
        if ((record.attempts ?? 0) > was) return `phase ${key} has a newer attempt than this pass read (${record.attempts} > ${was})`;
      }
      if (now.resolved && !state.resolved) return 'the stop was resolved';
      return null;
    };
    /** The pass's changes since its last write, onto the record as it stands. */
    const merge = (): void => {
      try {
        this.editStoredRunById(slug, state.id, (current) => {
          mergeRunChanges(copy, state, current as unknown as Record<string, unknown>);
        });
        copy = structuredClone(state);
      } catch { /* the verdict matters more than the write */ }
    };
    /** `merge`, unless the run moved on — then nothing is written, and the reason is the answer. */
    const persist = (): string | null => {
      const moved = movedOn();
      if (moved) return moved;
      merge();
      return null;
    };
    const dropped = (why: string, extra: Partial<AutoRecoverResult> = {}): AutoRecoverResult => {
      log.info('run.heal-dropped', { slug, runId: state.id, trigger, why });
      return no(`the run moved on while this pass read it — ${why}; nothing was done on the old reading`, { ...extra, stale: true });
    };

    // Settle every rung left open by an earlier climb — by the RUNG'S OWN
    // GOAL, never by the record. `record.status === 'done'` was the old
    // judge, and for a QA rung it is always true (the phase finished before
    // the verdict was owed): a shutdown-killed resume with zero turns settled
    // `fixed`, the one-rung table exhausted, and a pending verdict held nine
    // phases for sixteen hours. A rung whose session never effectively ran
    // settles `interrupted` and may climb again (the numeric caps still count
    // it); a rung whose goal is met settles `fixed` even when its phase has
    // left the candidate list — which is also why this runs BEFORE the early
    // returns below, and persists what it settles.
    {
      let touched = false;
      for (const [key, slot] of Object.entries(state.recoveries ?? {})) {
        if (!slot?.rungs?.some((r) => r.outcome === 'running')) continue;
        const phaseNo = Number(key);
        if (!Number.isFinite(phaseNo)) continue;
        const record = state.phases[key];
        const open = [...slot.rungs].reverse().find((r) => r.outcome === 'running')!;
        const sitId = String(open.situation ?? '').split(':')[0];
        let outcome: 'fixed' | 'no-defect' | 'failed' | 'interrupted' | 'withdrawn';
        let note: string;
        // A standing `widen-rule` card is a rung still running (phase 9): the
        // record is `parked` with a declaration behind it, which the `no-defect`
        // arm below would otherwise score on the very next pass — exhausting
        // the one-rung table while the card was still up. Its answer settles
        // it (`widenDecided`, the healer's `decided`); a card that is GONE with
        // the rung still open is a console restart, and reads `interrupted`.
        if (open.rung === 'widen-rule') {
          if (open.cardId && this.approvals.isPending(open.cardId)) continue;
          outcome = 'interrupted';
          note = 'the widen card is gone — the console restarted under it, or it was answered before the rung could settle';
        } else if (open.rung === 'wait-heal' && record?.mcpPark) {
          // A `require` park's wait rung is the timer's (phase 10): the flip
          // settles it when the clock fires — or the healer's own next pass,
          // past the clock, climbs `mcp-continue` and flips. Scoring it here
          // ("the record reads parked") settled it `failed` before the flip,
          // which then wrote a second `wait-heal` retroactively.
          continue;
        } else if (sitId === 'qa-pending' || sitId === 'qa-failed') {
          const verdict = await this.qaVerdict(slug, phaseNo);
          // A verdict GIVEN settles a qa-pending rung (#570): `-` is a review
          // still owed, never a `fixed`.
          const met = sitId === 'qa-pending'
            ? qaVerdictGiven(verdict)
            : verdict === 'pass' || verdict === 'waived';
          // The record follows the ledger here too, not only when the ladder
          // next climbs: a round the resumed session recorded lands on the
          // run page now, and a situation the verdict has answered does not
          // go on painting "QA failed" over a pass (measured: an hour on
          // phase-console-commerce phase 8).
          if (record) {
            if (mergeQaHistory(record, await this.qaHistory(slug, phaseNo))) touched = true;
            if (met && String(record.situation?.key ?? '').startsWith('qa-')) { delete record.situation; touched = true; }
          }
          if (met) { outcome = 'fixed'; note = `a QA verdict is recorded (${verdict})`; }
          else if (!open.turns) { outcome = 'interrupted'; note = 'the session never effectively ran — no turns before it ended'; }
          else if (consoleEnded(open.endedBy)) { outcome = 'interrupted'; note = `the console ended the session (${open.endedBy}) before its turn was done`; }
          else { outcome = 'failed'; note = `the verdict is still ${verdict}`; }
        } else if (rungWasWithdrawn(record, open) && personRetryOwed(record, open)) {
          // A person's Retry a halt withdrew before it boarded (control-tower
          // phase 91, #131): still owed — left open, boarded first on resume.
          continue;
        } else if (rungWasWithdrawn(record, open)) {
          // NOTHING HAPPENED. The lane was never spawned — a sibling took the
          // scope, a park or a console restart withdrew the queue entry it was
          // waiting in — and no attempt after the rung is the PROOF of that,
          // not a verdict against the rung, whatever the record reads now
          // (steady-console phase 3, #553: a restart's withdrawal over a record
          // reading `gated` settled `failed` on merit). Scored `failed`, it
          // exhausted a one-rung table over a phase nothing was wrong with and
          // parked the run for five hours (#16). Void it: no cost, no count, the
          // rung still available. Asked BEFORE the record's word, which is what
          // the attempt that never happened would have answered.
          outcome = 'withdrawn';
          note = RUNG_WITHDRAWN_NOTE;
        } else if (open.rung === 'resume-own-session' && !open.turns && record?.status !== 'done') {
          outcome = 'interrupted'; note = 'the session never effectively ran — no turns before it ended';
        } else if (open.rung === 'resume-own-session' && consoleEnded(open.endedBy) && record?.status !== 'done') {
          // Interrupted turns are booked honestly now, so zero turns is no
          // longer the only witness to a session the console cut short.
          outcome = 'interrupted'; note = `the console ended the session (${open.endedBy}) before its turn was done`;
        } else if (record?.status === 'done') {
          outcome = 'fixed'; note = 'the record reads done';
        } else if ((record?.status === 'parked' || record?.status === 'waiting') && record?.declared) {
          // The rung's session did its job: it re-checked and DECLARED the
          // phase parked (a wait, a blocker, a person). Scoring that `failed`
          // is what escalated a production outage up the model ladder and
          // spent the budget on three identical confirmations.
          outcome = 'no-defect';
          note = `the session declared ${record.declared.status}`
            + (record.declared.reason ? `: ${record.declared.reason.replace(/\s+/g, ' ').slice(0, 120)}` : '');
        } else if (record?.status === 'pending' && record.halt?.kind === 'run-tree-locked') {
          // The boarding met an index.lock before any session (#682): the rung
          // was not tried, and the record says so rather than failing it.
          outcome = 'interrupted'; note = TREE_LOCKED_RUNG_NOTE;
        } else {
          outcome = 'failed'; note = `the record reads ${record?.status ?? 'absent'}`;
        }
        // A withdrawal carries the run-level halt that caused it (N-34), so a
        // streak of them under one halt counts toward the phase's caps.
        if (this.settleRungOn(state, phaseNo, outcome, note, undefined, undefined, outcome === 'withdrawn' ? state.halt?.kind ?? null : null)) touched = true;
      }
      // A standing qa errand whose ask is now ANSWERED dissolves with the
      // same sweep — the verdict is the rung's goal, and a satisfied ask left
      // on the record renders as a false "needs you" for as long as the run
      // lives (the inbox suppresses it from the same authority; this heals
      // the record itself).
      for (const [key, slot] of Object.entries(state.recoveries ?? {})) {
        const sitId = String(slot?.errand?.situation ?? '').split(':')[0];
        if (sitId !== 'qa-pending' && sitId !== 'qa-failed') continue;
        const phaseNo = Number(key);
        if (!Number.isFinite(phaseNo)) continue;
        const verdict = await this.qaVerdict(slug, phaseNo);
        const answered = sitId === 'qa-pending'
          ? qaVerdictGiven(verdict)
          : verdict === 'pass' || verdict === 'waived';
        if (!answered) continue;
        delete slot!.errand;
        const record = state.phases[key];
        if (record) {
          mergeQaHistory(record, await this.qaHistory(slug, phaseNo));
          if (String(record.situation?.key ?? '').startsWith('qa-')) delete record.situation;
        }
        touched = true;
        Journal.for(this.root.path, slug, state.id).append(
          'phase.errand-cleared', { situation: sitId, verdict }, phaseNo,
        );
      }
      if (touched) {
        const moved = persist();
        if (moved) return dropped(moved);
      }
    }

    /* A halt only a person lifts is neither classified nor climbed
     * (steady-console phase 5, N-1). The hub's identity park was classified
     * `never-started` here, its `reboard-fresh` rung resumed the run on the
     * changed login, the run parked again and the withdrawn rung was free to
     * climb again: 151 halts in four hours. The open rungs above still settle;
     * nothing below runs, no phase errand is written — the halt's own ask is
     * the one — and the refusal is said once per halt. The one exception is
     * the lapsed login that answers again on the same identity (#147). */
    const haltKind = state.halt?.kind;
    if (state.status === 'halted' && state.halt && haltKind && PRESS_ONLY_HALT_KINDS.includes(haltKind)
      && !(haltKind === 'credential-refused' && this.loginRestoredFor(state))) {
      this.noteHealRefused(slug, state.id, { kind: haltKind, haltAt: state.halt.at, trigger, by });
      return no(`its ${haltKind} halt is lifted by a person's press — the healer climbs nothing for it`);
    }

    /* Resolve-first, for the halt's own phase when there is one: the board is
     * re-read, records it has overtaken close, the halt about them dissolves
     * and nothing is launched for finished work. A standing resolution is an
     * answer somebody already gave. (The same gate runs again on the anchor
     * below — idempotent, and the anchor may be a different phase.) */
    if (state.halt?.phase != null) {
      const gate = await this.preRecoveryGate(slug, state, state.halt.phase, { persist: () => { persist(); } });
      if (gate === 'superseded') {
        return no('the board had already moved past the halt — records reconciled, nothing to launch');
      }
      if (gate === 'owed') return no(owedProofWords(state.halt.phase));
      if (gate === 'resolved') return no('the stop is already resolved');
    } else if (state.resolved) {
      return no('the stop is already resolved');
    }

    /* The anchor is no longer "the halt's phase, else the active phase": every
     * open record is CLASSIFIED (runner/situation.ts) and the anchor is the
     * first whose situation has a rung this console can climb (runner/
     * ladder.ts). That is what cures the measured dead end — a parked run
     * whose only open record was `interrupted` had no halt phase and no active
     * phase, so the old derivation answered "no phase to anchor a recovery
     * on" about a phase that had simply never started. */
    // A board the console could not read is not evidence of anything, and this
    // is the one caller that SPENDS on what it concludes. `boardStates` handed
    // it `{}` — no phase done, no phase waiting — and the healer classified,
    // chose an anchor and could climb a billed rung on that emptiness. Refuse.
    const read = await this.board(slug);
    if (read.error) return no(`the console could not read the board: ${read.error}`);
    const board = read.states;

    /* An errand must not outlive the condition that made it (#16, ask 3).
     *
     * A `never-started` errand says "the ladder could not board this phase".
     * When the record still reads `pending`, the board still reads `ready`,
     * and nothing holds a queue entry for it, that sentence is simply false —
     * and a heal pass looking at those three facts has everything it needs to
     * board the phase itself. The measured cost of not doing so: an errand
     * standing since 15:17Z refused ~60 heal passes over five hours, and a
     * bare Retry boarded the phase first time.
     *
     * The rungs the errand was built on are re-settled by the SAME rule the
     * doors use, because they are the same claim: a rung over a record that
     * never moved was withdrawn, whatever an older build wrote on it. That is
     * what makes the remedy available again rather than merely un-asked. */
    for (const [key, slot] of Object.entries(state.recoveries ?? {})) {
      if (parseSituationKey(String(slot?.errand?.situation ?? '')).id !== 'never-started') continue;
      const phaseNo = Number(key);
      if (!Number.isFinite(phaseNo)) continue;
      const record = state.phases[key];
      // `pending` IS "holds no queue entry": the scheduler writes `queued` on a
      // phase it has admitted, and the withdrawal that produced this state is
      // exactly what put the word back to `pending` (`phase.not-started`). A
      // live lane of this run is the other way the phase could be in hand.
      if (record?.status !== 'pending' || board[phaseNo] !== 'ready') continue;
      if (Object.values(state.children ?? {}).some((child) => child?.phase === phaseNo)) continue;
      // A streak of withdrawals one run-level halt caused COUNTED (N-34): the
      // ladder did climb, again and again, into the same halt. That errand
      // is true, and clearing it would only have the next pass write it again.
      if (countedRungs(slot!.rungs ?? []).some((r: { outcome?: string }) => r.outcome === 'withdrawn')) continue;
      const voided = (slot!.rungs ?? []).filter((r) => r.outcome !== 'withdrawn' && rungWasWithdrawn(record, r) && !personRetryOwed(record, r));
      for (const rung of voided) {
        rung.outcome = 'withdrawn';
        rung.note = RUNG_WITHDRAWN_NOTE;
      }
      delete slot!.errand;
      this.editStoredRunById(slug, state.id, (stored) => {
        const held = stored.recoveries?.[key];
        if (!held) return;
        delete held.errand;
        for (const rung of held.rungs ?? []) {
          if (rung.outcome !== 'withdrawn' && rungWasWithdrawn(stored.phases[key], rung)) {
            rung.outcome = 'withdrawn';
            rung.note = RUNG_WITHDRAWN_NOTE;
          }
        }
      });
      Journal.for(this.root.path, slug, state.id).append(
        'phase.errand-cleared', { reason: 'never-ran', withdrew: voided.length }, phaseNo,
      );
    }
    /* A resource wall's errand must not outlive the wall either (#36, ask 3).
     *
     * `resource-wall:auth` and `resource-wall:usage` ask for an ACCOUNT — "a
     * signed-in Claude account for this run … then Continue". Once the breaker
     * says one is usable that ask is answered, so the errand is retracted and
     * the rungs the wall defeated are forgiven (`accountWallForgives`): the
     * ladder climbs the remedy the errand named instead of quoting it. The
     * measured latch: an outage retired every account, the one `switch-account`
     * rung failed with nowhere to switch to, and Recover answered the same
     * errand for two and a half hours after the accounts were cleared. The
     * accounts stamp in the fingerprint is what brings the healer here. */
    const usable = this.accountsUsable();
    if (usable.total > 0 && usable.unusable < usable.total) {
      const accountWall = (situation: string | undefined): boolean => {
        const { id, sub } = parseSituationKey(String(situation ?? ''));
        return id === 'resource-wall' && (sub === 'auth' || sub === 'usage');
      };
      for (const [key, slot] of Object.entries(state.recoveries ?? {})) {
        if (!slot?.errand || !accountWall(slot.errand.situation)) continue;
        const phaseNo = Number(key);
        if (!Number.isFinite(phaseNo)) continue;
        const at = new Date().toISOString();
        const situation = slot.errand.situation;
        delete slot.errand;
        const forgave = forgiveRungs(slot, accountWallForgives, at, 'accounts-changed').length;
        // The run's own errand about the same wall is the same false ask.
        const alsoRun = accountWall(state.errand?.situation);
        if (alsoRun) delete state.errand;
        this.editStoredRunById(slug, state.id, (stored) => {
          const held = stored.recoveries?.[key];
          if (held) { delete held.errand; forgiveRungs(held, accountWallForgives, at, 'accounts-changed'); }
          if (alsoRun && accountWall(stored.errand?.situation)) delete stored.errand;
        });
        Journal.for(this.root.path, slug, state.id).append('phase.errand-cleared', {
          reason: 'accounts-changed', situation, forgave, usable: usable.total - usable.unusable, total: usable.total,
          ...(alsoRun ? { alsoRun: true } : {}),
        }, phaseNo);
      }
    }
    // ONE cache for the whole pass (RCV-9): `git status` per scope directory,
    // the plan's health and each gate read are asked once, however many
    // candidates there are.
    const cache = newEvidenceCache();
    // Each phase is judged on its OWN evidence (control-tower phase 51, #84):
    // its record, board word, locks, watch refs and the pass's gate verdict.
    // The run-wide fingerprint this compared against moved whenever anything
    // anywhere did, so every candidate was re-journalled on every such move.
    const planLocks = this.allLocks().filter((lock) => lock.slug === slug);
    const own = (phase: number) => phaseFingerprint(state, phase, board, planLocks, pass.gates?.[phase]);
    // A standing needs-human declaration is re-examined only when what it
    // NAMES changes — it is re-declared, or a ref it watches moves — never
    // because a sibling's evidence did. Its ask already stands (an errand, or
    // a fold into a sibling's), so there is nothing a re-read could add; the
    // measured cost was 77 passes re-deriving one declaration over 5.5 hours.
    const standing: number[] = [];
    for (const record of Object.values(state.phases)) {
      if (record.declared?.status !== 'needs-human' || board[record.phase] === 'done') continue;
      const seen = record.situation;
      if (!seen?.fingerprint || !seen.key.startsWith('blocked-declared') || seen.fingerprint !== own(record.phase)) continue;
      if (!state.recoveries?.[String(record.phase)]?.errand && !foldStands(state, record.phase)) continue;
      standing.push(record.phase);
    }
    // A phase whose OWN session is live under this run is being worked
    // (steady-console phase 5, #514): judged `work-in-progress`, every rung
    // fired at it met a guard and settled as a failure on merit, and two live
    // phases spent their ladders without one attempt launched. Not classified,
    // not climbed — no `phase.situation`, no rung.
    const working = this.phasesLiveUnderRun(state, planLocks);
    // A phase parked at its declarations cap is a person's (#539): the count
    // is the operator's Retry to clear, and nothing automatic clears it — so
    // no rung boards a session into the very refusal that parked it. Measured:
    // the heal read the handoff's Outstanding line as `blocked-declared` and
    // re-boarded phase 17 with its ledger still full, and the next wrap-up
    // `partial` was refused and parked the run again.
    const capped = Object.entries(state.recoveries ?? {})
      .filter(([key, slot]) => /^\d+$/.test(key) && slot?.errand?.situation === DECLARATION_CAP_SITUATION)
      .map(([key]) => Number(key));
    const candidates = await this.classifyOpenPhases(slug, state, board, cache, new Set([...standing, ...working, ...capped]));
    // The re-read point (#178): classifying is the slow part of a pass, and
    // nothing below it is said or written about a run that has moved on.
    {
      const moved = movedOn();
      if (moved) return dropped(moved);
    }
    if (!candidates.length && working.size) {
      const live = [...working].sort((a, b) => a - b);
      return no(`phase ${live.join(', ')} ${live.length === 1 ? 'is' : 'are'} being worked by ${live.length === 1 ? 'its own live session' : 'their own live sessions'} under this run — nothing to climb while ${live.length === 1 ? 'it works' : 'they work'}`, { phase: live[0] });
    }
    if (!candidates.length && capped.length) {
      capped.sort((a, b) => a - b);
      return no(`phase ${capped.join(', ')} ${capped.length === 1 ? 'is' : 'are'} parked at the declarations cap — `
        + 'a person\'s Retry clears the ledger, and nothing automatic boards a session into that refusal', { phase: capped[0] });
    }
    if (!candidates.length && standing.length) {
      standing.sort((a, b) => a - b);
      // Still a sentence about the park, so it says what the watch clock will
      // actually do with each phase's refs (`watchClause`, control-tower phase
      // 6) — read off the record, so nothing is classified for it. The
      // operator's Recover quotes this refusal as its reason.
      const watching = standing
        .map((phase) => ({ phase, clause: watchClause(watchSummary(state.phases[String(phase)]), phase) }))
        .filter((w) => w.clause);
      return no(
        `phase ${standing.join(', ')} declared needs-human — nothing ${standing.length === 1 ? 'it names' : 'they name'} has changed since it was last read`
        + watching.map((w) => (standing.length === 1 ? ` — ${w.clause}` : ` — phase ${w.phase}: ${w.clause}`)).join(''),
        { phase: standing[0] },
      );
    }
    if (!candidates.length) {
      // No candidate does NOT mean nothing is wrong. The candidate list is
      // deliberately record-shaped — a phase the board reads done is closed by
      // reconcile, not diagnosed — so a plan wedged by a SETTLED phase (a
      // recorded QA verdict holding its dependents) yields none, and this used
      // to return here, before the errand/journal/push machinery. Converge then
      // swept the run every five minutes for ever, refused with the same
      // sentence each time, and never asked the one person who could fix it.
      //
      // The halt names the phase now (`plan-deadlocked`), and `classifyPhase`
      // reads the board and the QA table directly, so the ask is recoverable
      // without letting a done phase back into the candidate list.
      const anchor = state.halt?.phase;
      if (anchor == null) return no('no open phase of this run has a record to act on');
      try {
        const { situation } = await this.classifyPhase(slug, anchor, state, board, cache);
        if (situation.actor === 'person' || situation.actor === 'machine') {
          const journal = Journal.for(this.root.path, slug, state.id);
          const errand = errandFor(situation.key, [], anchor, undefined,
            errandSaid(situation, state.phases[String(anchor)]?.said));
          // A standing errand is not rewritten: this arm runs on every sweep,
          // and each rewrite re-pushed the same ask with a fresh clock.
          const standing = state.recoveries?.[String(anchor)]?.errand;
          if (sameErrand(standing, errand)) {
            return no(`phase ${anchor} reads ${situation.label} — ${situation.label} is a person's to settle (the errand has stood since ${standing!.at})`,
              { phase: anchor, situation: situation.key, label: situation.label });
          }
          this.editStoredRunById(slug, state.id, (stored) => {
            ((stored.recoveries ??= {})[String(anchor)] ??= { attempts: 0, lastAt: errand.at }).errand = errand;
          });
          journal.append('phase.errand', { ...errand }, anchor);
          this.announceErrand({ slug, runId: state.id, phase: anchor, errand });
          return no(`phase ${anchor} reads ${situation.label} — ${situation.label} is a person's to settle`,
            { phase: anchor, situation: situation.key, label: situation.label });
        }
      } catch (error) {
        log.warn('run.anchor-classify-failed', { slug, phase: anchor, error });
      }
      return no('no open phase of this run has a record to act on');
    }

    const journal = Journal.for(this.root.path, slug, state.id);
    // ONE per-phase ceiling: the ladder's, from Settings ▸ Automation.
    //
    // There used to be a second — `state.autoRecover.attempts`, hardcoded `2`
    // by `newRun` and unreachable from the UI (the launch dialog's field is a
    // boolean). Both bounded the SAME counter: `accountRung` bumps
    // `slot.attempts` and appends to `slot.rungs` together, so an operator who
    // set `ladderPerPhaseRungs` to 3 still got two, with nothing on any screen
    // saying why — the measured run parked one rung short of its own fix,
    // refusing forever with "recovery budget is spent (2 launches)".
    // `autoRecover` now means only what the dialog offers: opted in, or not.
    // The console's caps with the RUN's own rung caps over them (#14 ask 6).
    const caps = runLadderCaps(state, this.prefs);
    const recoveries = (state.recoveries ??= {});
    // The ONE run-wide counter (#14 ask 4) — the runner's climb reads the same
    // helper. It used to be raw `Σ slot.attempts` here and `countedRungs` of a
    // flattened history there, which agreed only by coincidence.
    const run = openRunRungs(recoveries, (p) => board[p] === 'done');

    let chosen: {
      phase: number; evidence: PhaseEvidence; situation: Situation; rung: Rung; vehicle: DriveVehicle;
    } | null = null;
    let firstRefusal: AutoRecoverResult | null = null;
    const refuse = (reason: string, c: { phase: number; situation: Situation }) => {
      firstRefusal ??= { launched: false, reason, phase: c.phase, situation: c.situation.key, label: c.situation.label };
    };

    // The scope fence (control-tower phase 6, #19) — the SAME rule the drive
    // loop applies, asked of the phases this pass could BOARD: a phase of this
    // run parked on a declared external wall holds back every such phase
    // whose scope intersects its own. The measured shape was exactly this
    // pass: a run parked on one session's `needs-human --needs external`, and
    // the heal boarded the next ready sibling into the same wall, three times.
    const fenceable = candidates
      .filter((c) => {
        const record = state.phases[String(c.phase)];
        const declared = record?.declared?.status;
        return Boolean(record) && ['pending', 'queued', 'failed', 'interrupted'].includes(record!.status)
          && !(declared && ['needs-human', 'waiting-external', 'blocked'].includes(declared));
      })
      .map((c) => c.phase);
    const fenced = applyScopeFence(state, fenceable, (p) => this.scopeOf(slug, p) ?? ['all'], Date.now(), {
      journal: (event, data, phase) => journal.append(event, { ...data, by: 'heal' }, phase),
    });

    let reJournalled = 0;
    let unchanged = 0;
    for (const c of candidates) {
      const key = String(c.phase);
      const record = state.phases[key];
      const slot = recoveries[key];
      // Signed, and written ONCE per evidence (RCV-9): the same key from the
      // same fingerprint is what the record already says, and every pass
      // used to write it again — 1 332 lines, 1 249 of them unsigned, most
      // of them "still parked". The candidate is still walked and may still
      // climb; only the journal line is spared. The evidence is the PHASE's
      // own (#84), never the run's.
      const fingerprint = own(c.phase);
      const same = record?.situation?.key === c.situation.key && record?.situation?.fingerprint === fingerprint;
      if (same) unchanged += 1; else {
        reJournalled += 1;
        journal.append('phase.situation', {
          situation: c.situation.key, sub: c.situation.sub ?? null, label: c.situation.label, why: c.situation.why,
          by, trigger, fingerprint: fingerprint.slice(0, 200),
        }, c.phase);
      }
      if (record) record.situation = { key: c.situation.key, at: c.evidence.at, why: c.situation.why, fingerprint, by };

      // Fenced: boarding it would board into a wall a sibling declared. Its
      // record already says so (`queued`, the `fence` holder, the note).
      if (fenced.has(c.phase)) {
        refuse(`phase ${c.phase} is ${record?.note ?? 'fenced behind a declared external wall in its scope'}`, c);
        continue;
      }

      /* A DECLARED park is the session's own testimony — a person was asked
       * (needs-human), or the world is being waited on. The ladder does not
       * spend sessions on testimony: it polls the machine-checkable refs and
       * resumes the phase's own session the moment they land; until then it
       * keeps the declared errand standing (replacing one a mis-classification
       * wrote over it) and stands down. A declared `blocked` WITHOUT checkable
       * refs keeps its designed one-shot unblock rung below. This arm is what
       * ended the aug-27 pattern: three sessions boarded overnight against a
       * production outage, each re-declaring the same park, each scored
       * `failed`, the ladder spent, the errand rewritten as "repair the plan".
       */
      const declaredPark = record?.declared
        && ['needs-human', 'waiting-external', 'blocked'].includes(record.declared.status)
        ? record.declared : null;
      const declaredRefs = declaredPark ? pollableRefs(declaredPark.watch ?? record?.watch) : [];
      if (declaredPark && record && (declaredPark.status !== 'blocked' || declaredRefs.length)) {
        // No poll here any more. Watching moved to `watch-scheduler.ts`, which
        // runs on its own timer and calls `onWatchLanded` the moment something
        // lands — rather than whenever a five-minute convergence sweep happened
        // to visit this plan, behind a `noops` latch that had every right to say
        // nothing had changed. What stays is this arm's real job: standing down,
        // and keeping the declared errand standing while it does.
        const slot2 = (recoveries[key] ??= { attempts: 0, lastAt: new Date().toISOString() });
        // What the watch clock will ACTUALLY do with the refs, read from
        // `watchState` — never "watching its refs" with none of them live
        // (control-tower phase 6, #19 ask 4).
        const watching = watchClause(watchSummary(record), c.phase);
        const situationKey = c.situation.id === 'blocked-declared' ? c.situation.key : 'blocked-declared:unknown';
        // A fold that still stands is this phase's errand (#19 ask 2): another
        // phase's errand names it, and nothing is written or announced here.
        const folded = foldStands(state, c.phase);
        if (declaredPark.status === 'needs-human' && !folded
          && (!slot2.errand || parseSituationKey(slot2.errand.situation).id !== 'blocked-declared')) {
          // The same external wall a sibling already stood up folds into its
          // errand — the declaration the inbox delivered wrote no errand, so
          // this is where a second copy would otherwise be born.
          const into = situationKey === 'blocked-declared:external' && isExternalWall(record, { situation: situationKey })
            ? errandFoldTarget(state, c.phase, (p) => this.scopeOf(slug, p) ?? ['all'])
            : null;
          const target = into !== null ? recoveries[String(into)]?.errand : undefined;
          if (into !== null && target) {
            target.alsoPhases = [...new Set([...(target.alsoPhases ?? []), c.phase])].sort((a, b) => a - b);
            slot2.foldedInto = into;
            delete slot2.errand;
            journal.append('phase.errand-folded', { into, situation: situationKey, need: declaredPark.reason ?? null, by }, c.phase);
          } else {
            delete slot2.foldedInto;
            const errand: Errand = {
              phase: c.phase,
              situation: situationKey,
              at: new Date().toISOString(),
              tried: (slot2.rungs ?? []).map((r) => `${r.rung}${r.outcome ? ` → ${r.outcome}` : ''}`),
              need: declaredPark.reason ?? record.note ?? 'the session asked for a person',
              // The sub-kind's own remedy. One sentence for every kind of blocker
              // was the errand nobody could act on: a permission wall names the
              // policy, a credential names the sign-in. The watch note is DERIVED
              // wherever the errand is shown (`liveErrandHow`, control-tower
              // phase 88, #125) — frozen here it outlived the ref's refusal.
              how: errandFor(situationKey, [], c.phase).how,
              ...(pollableRefs(declaredPark.watch).length ? { watching: true } : {}),
            };
            slot2.errand = errand;
            journal.append('phase.errand', { ...errand }, c.phase);
            this.announceErrand({ slug, runId: state.id, phase: c.phase, errand });
          }
        }
        const into = recoveries[key]?.foldedInto;
        refuse(
          `phase ${c.phase} declared ${declaredPark.status}`
          + (declaredPark.reason ? `: ${declaredPark.reason.replace(/\s+/g, ' ').slice(0, 140)}` : '')
          + (into !== undefined && foldStands(state, c.phase) ? ` — the same wall as phase ${into}'s errand` : '')
          + (watching ? ` — ${watching}` : " — a person's to settle"),
          c,
        );
        continue;
      }

      if (c.situation.actor === 'wait' || c.situation.actor === 'none') {
        refuse(`phase ${c.phase} reads ${c.situation.label} — nothing to climb`, c);
        continue;
      }
      // The QA round budget (#539): a phase whose QA has failed the rounds this
      // run allows is a person's — Fix & re-QA, Re-run QA or Waive. Its `qa-*`
      // situations meet the budget in `nextRung` (the runner's rule, which the
      // healer never passed it); ANY other situation it reads — the
      // declaration its session made after recording the last fail — boards no
      // fix session past it, and the QA card stands.
      const qaBudget = await this.qaBudgetOf(slug, state, c.phase, c.evidence);
      if (qaBudget.spent && c.situation.id !== 'qa-failed' && c.situation.id !== 'qa-pending') {
        refuse(`phase ${c.phase}'s QA has failed ${qaBudget.rounds} of the ${qaBudget.max} rounds this run allows on a phase — `
          + 'a person decides what it needs (Fix & re-QA, Re-run QA or Waive), and no rung boards a fix session past it', c);
        continue;
      }
      // A `require` MCP park still on its clock is the `wait-heal` rung being
      // climbed — by the timer, which continues the phase without its servers
      // when the clock runs out (re-armed here in case the console that parked
      // it is gone), while `healMcpParks` requeues it sooner if the server
      // heals. The rung is accounted ONCE per park (phase 10, RCV-10: the row
      // was refused by name and never climbed, 0 against 104 `phase.mcp`), so
      // the ladder card and the journal say who is working; the flip settles
      // it when the clock fires. Not an errand — that is written when the
      // clock fires, not while it is running.
      if (c.situation.id === 'mcp-unavailable') {
        const held = this.resolveVehicle(rungsFor(c.situation.key)[0], c.situation, record, c.evidence, slug, state);
        if ('vehicle' in held && held.vehicle.kind === 'wait-heal') {
          this.driveWaitHeal(slug, state, c.phase, c.situation, held.vehicle, journal, { by, trigger });
          refuse(`phase ${c.phase} is parked on an MCP server — it continues without it at `
            + `${held.vehicle.until} unless the server heals first`, c);
          continue;
        }
      }
      // The run's per-run cap still bounds the healer up front, for the records
      // and readers that predate rungs; the ladder's other caps apply on top.
      //
      // It writes the errand before refusing. It used to `refuse` and move on
      // in silence — and a spent budget is exactly when a person has to be
      // told. (`ladder.ts`'s own exhaustion path always did.)
      // No per-phase check here any more — `nextRung` owns it (`perPhaseRungs`
      // against `history.length`), writes the errand through the exhaustion
      // path below, and says which cap and how much of it is spent.
      //
      // The run-wide ceiling is the LADDER's, not a second hardcoded number.
      // A hardcoded `>= 5` over raw attempts contradicted `ladderPerRunRungs` in Settings:
      // an operator who raised the budget to 20 still got five, with nothing
      // saying why.
      //
      // It counts through `openRunRungs` now, and says so honestly: which cap,
      // the arithmetic, the share on phases already done, and the setting —
      // never "N launches", a count of launches nobody made.
      if (run.open >= caps.perRunRungs) {
        const refused = nextRung({ situation: c.situation.key, history: [], run, caps });
        const key2 = String(c.phase);
        const slot2 = (recoveries[key2] ??= { attempts: 0, lastAt: new Date().toISOString() });
        if (!slot2.errand) {
          const errand = capErrand(refused, {
            phase: c.phase, tried: slot2.rungs ?? [], onDonePhases: run.onDonePhases,
            replenishes: countedRungs(slot2.rungs ?? []).some(retryForgives),
          });
          slot2.errand = errand;
          const cap = capRefusal(refused);
          if (cap) journal.append('phase.ladder-refused', { situation: c.situation.key, ...cap, by, trigger }, c.phase);
          journal.append('phase.errand', { ...errand }, c.phase);
          this.announceErrand({ slug, runId: state.id, phase: c.phase, errand });
          // Written down before the early return — the loop's own save below is
          // never reached from here, and an errand only the push saw is an ask
          // no page can show. Merged onto the record as it stands (#178).
          merge();
        }
        return no(`the run's ladder budget is spent (${run.open} of ${caps.perRunRungs} rungs on its open phases`
          + `${run.onDonePhases ? `; ${run.onDonePhases} more on phases already done no longer count` : ''}) — raise ladderPerRunRungs`,
          { phase: c.phase, situation: c.situation.key, label: c.situation.label });
      }

      // A legacy slot that tried the identical failure once, before rungs were
      // recorded, is read as having climbed the rung the old healer drove —
      // the own session when it had one, the agent otherwise — so the ladder
      // escalates from there instead of repeating it.
      const history: RungRecord[] = slot?.rungs ? [...slot.rungs] : [];
      if (!slot?.rungs && slot?.lastReason && state.halt?.reason === slot.lastReason && (slot.attempts ?? 0) >= 1) {
        const resumable = Boolean(record?.sessionId ?? record?.resumeSessionId);
        for (const rung of rungsFor(c.situation.key)) {
          const own = rung.vehicle === 'resume-own-session' || rung.vehicle === 'closeout-own-session' || rung.vehicle === 'unblock-session';
          const agent = rung.vehicle === 'fix-agent' || rung.vehicle === 'closeout-agent' || rung.vehicle === 'plan-repair-agent';
          if ((resumable && own) || (!resumable && agent)) {
            history.push({ situation: c.situation.key, rung: rung.vehicle, at: slot.lastAt, outcome: 'failed', ...(rung.params ? { params: rung.params } : {}) });
          }
        }
      }
      // A launch this phase already SPENT counts against the phase's one
      // ceiling even when no rung records it. `accountRung` moves `attempts`
      // and `rungs` together, so for anything this build wrote they are equal
      // and this pads nothing; it matters only for slots written before rungs
      // existed, where `attempts` is the sole record of the spend. Without it,
      // deleting the old `autoRecover.attempts` cap (P6/D5) would have handed
      // exactly those runs a fresh budget — the opposite of one ceiling. The
      // padding is opaque on purpose: it names no vehicle, so it can only be
      // COUNTED, never mistaken for a rung already tried.
      for (let i = history.length; i < (slot?.attempts ?? 0); i += 1) {
        history.push({ situation: c.situation.key, rung: 'legacy-attempt', at: slot!.lastAt, outcome: 'failed' });
      }

      const climbInput = {
        // The same day budget the runner's own climb counts against, so the
        // loop's rungs and the healer's cannot each spend it in full.
        situation: c.situation.key, history, run, caps, dayHistory: this.dayRungs(),
        // QA's round budget, as the runner's climb passes it (#539).
        qaRounds: qaBudget.rounds, qaMaxRounds: qaBudget.max,
        available: (rung: Rung) => this.vehicleForRung(rung, c.situation, record, c.evidence, slug, state) !== null,
      };
      let next = nextRung(climbInput);
      // One more rung when the newest settled rung landed commits
      // (`ladderExtendOnProgress`, off by default; once per phase; the dollar
      // caps stand). Measured before this existed: fourteen work-in-progress
      // errands for phases whose sessions were committing right up to the count.
      if (!next.ok && next.exhausted && this.prefs.ladderExtendOnProgress === true && !slot?.extended) {
        const progress = await this.progressSinceLastRung(slug, c.phase, slot);
        const widened = progressExtension(next, slot, caps, (progress?.commits ?? 0) > 0, true);
        if (widened && progress) {
          const at = new Date().toISOString();
          (recoveries[key] ??= { attempts: 0, lastAt: at }).extended = {
            at, commits: progress.commits, since: progress.since, situation: c.situation.key,
          };
          journal.append('phase.ladder-extended', {
            situation: c.situation.key, commits: progress.commits, since: progress.since,
            was: next.reason, perPhaseRungs: widened.perPhaseRungs, by: 'ladderExtendOnProgress',
          }, c.phase);
          next = nextRung({ ...climbInput, caps: { ...caps, ...widened } });
        }
      }
      if (!next.ok) {
        if (next.exhausted || c.situation.actor === 'person') {
          // A `plan-broken` card quotes the health issue that raised it. The
          // table's fixed sentence ("make it pass validate.sh") was written 50
          // times for plans whose validate.sh was green — an instruction nobody
          // could act on, about a defect nobody could find (R3).
          const planIssue = c.situation.id === 'plan-broken'
            ? c.evidence?.health?.find((i) => i.phase == null || i.phase === c.phase)
            : null;
          // A spent CAP writes the cap's own errand (#14 ask 5), which no policy
          // row answers; anything else is the situation's.
          const capped = capRefusal(next)
            ? capErrand(next, {
              phase: c.phase, tried: slot?.rungs ?? [], onDonePhases: run.onDonePhases,
              replenishes: !String(next.ok ? '' : next.cap ?? '').endsWith('usd')
                && countedRungs(slot?.rungs ?? []).some(retryForgives),
            })
            : null;
          const errand = capped ?? errandFor(
            c.situation.key, slot?.rungs ?? [], c.phase, undefined,
            // The session's own words when they ARE the evidence — the one
            // rule for both paths (RCV-7, `errandSaid`): a refusal, a skill
            // that would not load, the organisation that said no.
            errandSaid(c.situation, record?.said),
            c.situation.id === 'plan-broken'
              ? {
                kind: planIssue?.kind ?? c.situation.sub,
                detail: planIssue?.detail ?? c.situation.why[0],
                // `plan-broken:lint` IS the lint being red; nothing else here
                // has run validate.sh, and claiming a verdict we do not have is
                // exactly the failure this errand exists to stop repeating.
                ...(c.situation.sub === 'lint' ? { validateOk: false } : {}),
              }
              : null,
            null,
            // The console's own denial, so a permission errand names the rule
            // and the command rather than "a tool" (LFC-3).
            record?.toolDenied && record.toolDenied.rule !== 'in-turn-wait' ? record.toolDenied : null,
            // The answer in force for this situation's manifest row (phase 11,
            // ZTD-10): the run's manifest, this console's `policy.<key>`, the
            // shipped default — the same reading the drive loop makes.
            policyForSituation(c.situation.key, state, policyPrefsOf(this.prefs)),
            // …and, where the console recorded no rule, what the session
            // declared: the act and the path the errand then names (#43).
            record?.declared ?? null,
          );
          // A class whose row answered AUTOMATICALLY is not a person's: the
          // ruling is journalled under its decision key, once per answer per
          // phase, and acted on where the console can act — never an errand,
          // never a push. `blocked-declared:unknown` is pinned and never lands here.
          if (errand.policy) {
            const answered = recoveries[key]?.policyAnswered;
            if (answered && answered.decisionKey === errand.decisionKey && answered.answer === errand.policy.answer) {
              refuse(`phase ${c.phase} reads ${c.situation.label} — answered by policy (${errand.decisionKey} = ${errand.policy.answer}, since ${answered.at})`, c);
              continue;
            }
            (recoveries[key] ??= { attempts: 0, lastAt: errand.at }).policyAnswered = {
              decisionKey: errand.decisionKey!, answer: errand.policy.answer, source: errand.policy.source, at: errand.at,
            };
            journal.append('phase.policy-answered', {
              ...policyAnsweredPayload({ ...errand, decisionKey: errand.decisionKey! }),
              label: c.situation.label, reason: next.reason, by, trigger,
            }, c.phase);
            if (errand.decisionKey === 'qa.exhausted' && errand.policy.answer === 'waive') {
              const rounds = (record?.qa ?? []).filter((entry) => entry.verdict === 'fail').length;
              const result = await this.qaWaive(slug, c.phase, {
                reason: `QA exhausted after ${rounds} failed round${rounds === 1 ? '' : 's'} — waived by policy `
                  + `(qa.exhausted: waive, from the ${errand.policy.source})`,
                by: 'policy',
              }).catch((error: unknown) => ({ ok: false, detail: String((error as Error)?.message ?? error) }));
              if (result.ok) {
                journal.append('phase.qa-waived', {
                  by: 'policy', decisionKey: errand.decisionKey, source: errand.policy.source, rounds,
                }, c.phase);
              } else {
                // The policy could not act: the person's ask stands after all.
                const { policy: _policy, ...asked } = errand;
                recoveries[key]!.policyAnswered = undefined;
                recoveries[key]!.errand = asked;
                journal.append('phase.errand', {
                  ...asked, reason: `qa.exhausted: waive could not record the verdict — ${result.detail}`, by,
                }, c.phase);
                this.announceErrand({ slug, runId: state.id, phase: c.phase, errand: asked });
              }
            }
            refuse(`phase ${c.phase} reads ${c.situation.label} — answered by policy (${errand.decisionKey} = ${errand.policy.answer}, from the ${errand.policy.source})`, c);
            continue;
          }
          // The ladder's rungs were there and THIS console could not drive
          // them: name each and why, or the card reads as if no rung existed.
          const hint = /^no rung for /.test(next.reason)
            ? this.unavailableRungHint(c.situation, record, c.evidence, slug, state)
            : null;
          if (hint) errand.how = `${errand.how} ${hint}`;
          // A declared block PARKS its phase when the ladder has nothing left
          // to drive (#43). This writer used to leave the record `pending`
          // under the errand it had just written (or found standing) — and a `pending` phase with
          // an open errand is the shape a scoped run then called "settled".
          // Only a phase nothing is driving or re-boarding: a hint means a
          // door already chose to board it.
          if (record && c.situation.id === 'blocked-declared' && record.status === 'pending' && !record.boardingHint) {
            record.status = 'parked';
            record.note = `${c.situation.label} — ${errand.need}`;
            record.endedAt ??= errand.at;
          }
          // A standing errand is not rewritten: this path runs on every sweep
          // for every person's situation, and each rewrite re-pushed the same
          // ask with a fresh clock (51 times in a day for one manual gate).
          // The RUN's own errand counts as standing too (phase 9): a credential
          // wall writes its errand at the halt, run-level, and a phase-level
          // twin here would be one wall asked about twice.
          const standing = recoveries[key]?.errand
            ?? (state.errand && state.errand.situation === c.situation.key ? state.errand : undefined);
          if (sameErrand(standing, errand) || (standing && standing === state.errand)) {
            refuse(`phase ${c.phase} reads ${c.situation.label} — ${next.reason} (the errand has stood since ${standing!.at})`, c);
            continue;
          }
          (recoveries[key] ??= { attempts: 0, lastAt: errand.at }).errand = errand;
          // A cap refusal is a journal line, not only a sentence (RCV-6):
          // written beside the errand it produced, once — the errand's own
          // dedupe above is what keeps a sweep from repeating it.
          const cap = capRefusal(next);
          if (cap) journal.append('phase.ladder-refused', { situation: c.situation.key, ...cap, by, trigger }, c.phase);
          journal.append('phase.errand', { ...errand }, c.phase);
          // The healer's errands push on the same channel and through the same
          // dedupe as the runner's. Which of the two exhausted the ladder is an
          // implementation detail; being asked twice is not.
          this.announceErrand({ slug, runId: state.id, phase: c.phase, errand });
        }
        refuse(`phase ${c.phase} reads ${c.situation.label} — ${next.reason}`, c);
        continue;
      }
      const vehicle = this.vehicleForRung(next.rung, c.situation, record, c.evidence, slug, state);
      if (!vehicle) { refuse(`phase ${c.phase} reads ${c.situation.label} — ${next.rung.label} cannot be driven here`, c); continue; }
      chosen = { ...c, rung: next.rung, vehicle };
      break;
    }
    {
      // Merged, never the copy (#178) — and not at all over a run that moved on.
      const moved = persist();
      if (moved) return dropped(moved);
    }
    this.emit('run:state', { state });
    log.info('run.heal-pass', {
      slug, runId: state.id, trigger, candidates: candidates.length, journalled: reJournalled, unchanged,
      shellOutsSaved: cache.hits, chose: chosen ? chosen.phase : null,
    });
    if (!chosen) return firstRefusal ?? no('nothing the autopilot can climb');

    const { phase, situation, rung, vehicle } = chosen;
    const key = String(phase);
    /* A plan repair over a stop whose only evidence is the ENGINE's say-so —
     * the lint went red, or the engine could not read the plan — climbs only
     * over a lint that RAN and is red NOW (control-tower phase 81, #104).
     * Measured at a load average of 35–42: a timed-out read halted a run
     * `plan-unreadable`, and four `plan-repair-script` rungs and a paid repair
     * session were spent on a plan `validate.sh` called clean that same minute —
     * each rung needing the very engine read that was timing out. A clean lint
     * says the stop was the machine; converge relaunches it once the plan reads.
     * A lint that could not run proves nothing either way, so nothing is spent. */
    if (situation.id === 'plan-broken' && (situation.sub === 'lint' || situation.sub === 'unreadable')) {
      const lint = await this.lint(slug);
      const said = { phase, situation: situation.key, label: situation.label };
      if (!lint || lint.timedOut || lint.crashed) {
        return no(`phase ${phase} reads ${situation.label} — the plan's lint could not run`
          + `${lint?.timedOut ? ' (it timed out)' : ''}, so nothing shows the plan is broken; no repair is spent until one does`, said);
      }
      if (lint.ok) {
        return no(`phase ${phase} reads ${situation.label}, but the plan lints clean (${lint.summary.slice(0, 120)}) — `
          + 'the stop was the engine, not the plan; the run is relaunched once the plan reads', said);
      }
    }
    const gate = await this.preRecoveryGate(slug, state, phase, { persist: () => { persist(); } });
    if (gate === 'superseded') {
      return no('the board had already moved past the halt — records reconciled, nothing to launch', { phase, situation: situation.key, label: situation.label });
    }
    if (gate === 'owed') return no(owedProofWords(phase), { phase, situation: situation.key, label: situation.label });
    if (gate === 'resolved') return no('the stop is already resolved', { phase, situation: situation.key, label: situation.label });
    // The last read before anything is climbed or launched (#178).
    {
      const moved = movedOn();
      if (moved) return dropped(moved, { phase, situation: situation.key, label: situation.label });
    }
    // 🔴 Said once the rung is CHOSEN and the gate has let it through — not
    // inside `climb()`, and not before `preRecoveryGate`. A plan-shaped
    // repair that had to skip its FREE rung must say so however the climb then
    // ends — and the case that most needs saying is a console with NEITHER flag,
    // where the launch refuses before `climb()` ever runs and the operator was
    // told only about `--allow-agent`: the expensive one. `vehicleForRung`
    // answers null for the script without `--allow-writes`, which is right (a
    // rung that reported "climbable" and then refused made the paid rung behind
    // it unreachable) — but silence there charges an operator for a session they
    // could have had for nothing and never tells them why.
    if (situation.id === 'plan-broken' && !this.flags.allowWrites && rung.vehicle !== 'plan-repair-script') {
      journal.append('phase.rung-unavailable', {
        rung: 'plan-repair-script',
        chose: rung.vehicle,
        reason: 'the deterministic repair edits INDEX.md, handoff frontmatter and lock files, so it needs '
          + '--allow-writes; this console reached for the paid rung instead',
      }, phase);
    }

    const answer = (extra: Partial<AutoRecoverResult> = {}): AutoRecoverResult =>
      ({ launched: true, phase, situation: situation.key, label: situation.label, rung: rung.vehicle, vehicle: vehicle.kind, ...extra });
    const now = new Date().toISOString();
    const slot = (recoveries[key] ??= { attempts: 0, lastAt: now });
    const climb = () => {
      // Recorded BEFORE the spend, so a console that dies mid-rung still
      // remembers it tried — and the old `attempts`/`lastAt` move with it.
      accountRung(slot, { situation: situation.key, rung: rung.vehicle, params: rung.params, at: now, note: rung.label });
      // The rung's NUMBER is what the caps count (steady-console phase 5,
      // N-34): `countedRungs`, the new rung included — never the legacy
      // launch counter, which every withdrawn re-climb moved (the hub's loop
      // printed 124 of 3).
      const rungNo = countedRungs(slot.rungs ?? []).length;
      if (state.halt?.reason) slot.lastReason = state.halt.reason;
      merge();
      this.emit('run:state', { state });
      journal.append('phase.rung', {
        situation: situation.key, rung: rung.vehicle, params: rung.params ?? null, vehicle: vehicle.kind, attempt: rungNo, by, trigger,
        // The `switch-account` rung's own reading (control-tower phase 78, #106):
        // why it resumed where the run is instead of moving it.
        ...(vehicle.kind === 'switch-account' && vehicle.why ? { why: vehicle.why } : {}),
      }, phase);
      log.info('run.auto-recovery', { slug, runId: state.id, phase, situation: situation.key, rung: rung.vehicle, vehicle: vehicle.kind, attempt: rungNo });
      // Plan progress about a phase, not a session ending — on `session` the
      // deep link landed on the terminal list and the card read "A session
      // ended" about a recovery that had just begun.
      this.announce('phase', {
        title: `Auto-recovery started · ${slug} P${phase}`,
        body: `${situation.label} — ${rung.label} (rung ${rungNo} of ${caps.perPhaseRungs}). The run resumes by itself when the board reads fixed.`,
        tag: tagFor('phase', state.id, `auto-recover-${phase}-${slot.attempts}`),
      }, { slug, runId: state.id, phase });
    };

    /* The runner's own re-board: reset the record and continue the run under
     * normal admission — the cheapest vehicle there is, and the right one for
     * a phase that never started. */
    if (vehicle.kind === 'retry') {
      if (!this.flags.allowRun) return no('the runner re-board needs --allow-run', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      climb();
      void this.retryPhase(slug, phase, undefined, healActor(situation.key, rung.vehicle, countedRungs(slot.rungs ?? []).length, caps.perPhaseRungs))
        .catch((error) => {
          this.settleVehicleError(slug, state, phase, error);
          merge();
        });
      return answer();
    }

    /* The `widen-rule` card on a STOPPED run (phase 9, TRS-10): a standing
     * approval card for the deny rule the console's own hook refused. Free —
     * the rung is recorded as climbed with the card's id, nothing spends until
     * a person answers, and `disarm()` never answers it for them. Allow strikes
     * the rule for this plan and resumes the phase's OWN session through the
     * recover verb; Deny or the card's clock settles the rung `failed`, and the
     * next pass writes the errand. (A LIVE run drives the same rung itself —
     * `Runner.offerWidenRule` — so the two never race for one phase.) */
    if (vehicle.kind === 'card') {
      const { approval, decided } = this.approvals.offer(widenCard({ runId: state.id, slug, phase, denied: vehicle.denied }));
      const climbed = accountRung(slot, { situation: situation.key, rung: rung.vehicle, params: rung.params, at: now, note: rung.label });
      climbed.cardId = approval.id;
      if (state.halt?.reason) slot.lastReason = state.halt.reason;
      const record = state.phases[key];
      if (record) {
        record.note = `${situation.label} — a person is asked to widen \`${vehicle.denied.rule}\` (approval card ${approval.id}); nothing spends until they answer`;
      }
      // …as ONE permission item (control-tower phase 135), the card its Grant.
      const item = this.raisePermissionItem({
        slug, runId: state.id, phase, ...(record?.sessionId ? { sessionId: record.sessionId } : {}),
        wall: [...(record?.walls ?? [])].reverse().find((kept) => kept.rule === vehicle.denied.rule)
          ?? wallOfHookDenial(vehicle.denied, vehicle.denied.at),
        need: record?.declared?.reason ?? null,
        grant: { effect: 'strike', approvalId: approval.id, label: strikeLabel(vehicle.denied.rule) },
      });
      merge();
      this.emit('run:state', { state });
      journal.append('phase.rung', {
        situation: situation.key, rung: rung.vehicle, params: rung.params ?? null, vehicle: 'card', cardId: approval.id,
        attempt: countedRungs(slot.rungs ?? []).length, by, trigger, ...(item ? { item } : {}),
      }, phase);
      log.info('run.auto-recovery', { slug, runId: state.id, phase, situation: situation.key, rung: rung.vehicle, vehicle: 'card', attempt: countedRungs(slot.rungs ?? []).length });
      const denied = vehicle.denied;
      void decided.then((outcome) => {
        const fresh = loadRun(this.root!.path, slug, state.id, null);
        const freshSlot = fresh?.recoveries?.[key];
        const open = freshSlot?.rungs?.find((r) => r.cardId === approval.id && r.outcome === 'running');
        const line = Journal.for(this.root!.path, slug, state.id);
        line.append('phase.widen-decided', {
          decision: outcome.decision, by: outcome.by, rule: denied.rule, cardId: approval.id,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        }, phase);
        // Granted on its permission ITEM (control-tower phase 149): the engine
        // applied the grant at the scope a person chose — no plan strike here —
        // and the item's road back resumes the session. The rung is superseded.
        if (outcome.decision === 'allow' && grantedByItem(outcome.reason)) {
          if (fresh && freshSlot && open) {
            this.settleRungOn(fresh, phase, 'superseded', 'granted on its permission item');
            try { saveRun(fresh); } catch { /* best effort */ }
            this.emit('run:state', { state: fresh });
          }
          return;
        }
        // The card's own Allow is a grant (phase 149): the engine strikes the
        // rule for this plan with its row — and refuses a never rule, and on a
        // console with an owner key a strike whose answer did not come through
        // the owner door with a fresh touch.
        const widened = outcome.decision === 'allow'
          ? this.widenGrant(slug, denied.rule, outcome.by, {
            runId: state.id, phase, card: approval.id, door: outcome.door ?? null,
            ...(typeof outcome.fresh === 'boolean' ? { fresh: outcome.fresh } : {}),
          })
          : null;
        if (widened === true) {
          // `journalPolicy` notes live runners only; this run is stopped.
          line.append('policy.edited', { scope: 'plan', by: outcome.by, removed: [`deny ${denied.rule}`] });
          void this.recoverPhase(slug, phase, 'resume', { instruction: widenInstruction(denied), by: outcome.by })
            .catch((error) => log.warn('run.auto-recovery-failed', { slug, phase, error }));
          return;
        }
        if (fresh && freshSlot && open) {
          this.settleRungOn(fresh, phase, 'failed', typeof widened === 'string'
            ? `the widen card was allowed by ${outcome.by}, but no grant was made — ${widened}`
            : `the widen card was ${outcome.by === 'timeout' ? 'not answered' : `denied by ${outcome.by}`}`);
          try { saveRun(fresh); } catch { /* best effort */ }
          this.emit('run:state', { state: fresh });
        }
        // Answered on its item (phase 135): the item's road back resumes it.
        if (answeredByItem(outcome.reason)) return;
        this.scheduleAutoRecover(slug);
      }).catch((error) => log.warn('run.auto-recovery-failed', { slug, phase, error }));
      return answer({ vehicle: 'card' });
    }

    /* A `require` MCP park past its clock: continue without the servers. No
     * `climb()` — the flip writes both rungs and the errand itself, and the
     * journal line below is the healer's own voice. */
    if (vehicle.kind === 'mcp-continue') {
      if (!this.flags.allowRun) return no('continuing without the MCP server needs --allow-run', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      journal.append('phase.rung', { situation: situation.key, rung: rung.vehicle, params: null, vehicle: 'mcp-continue', attempt: countedRungs(slot.rungs ?? []).length + 1, by, trigger }, phase);
      void this.continueMcpParkedPhase(slug, phase, 'auto-recovery')
        .catch((error) => { log.warn('run.auto-recovery-failed', { slug, phase, error }); });
      return answer();
    }

    /* A `require` MCP park still on its clock (phase 10): the same act the
     * candidate walk makes before any climb — the timer re-armed, the rung
     * accounted once — reachable here only for a caller that climbs the
     * table directly. Nothing launches: the clock is the vehicle. */
    if (vehicle.kind === 'wait-heal') {
      this.driveWaitHeal(slug, state, phase, situation, vehicle, journal, { by, trigger });
      return no(`phase ${phase} is parked on an MCP server — it continues without it at ${vehicle.until} unless the server heals first`,
        { phase, situation: situation.key, label: situation.label, rung: rung.vehicle, vehicle: 'wait-heal' });
    }

    /* The watch clock, one pass now (phase 10): the `waiting-external` row's
     * one act, for a caller that climbs a wait's table directly — the healer's
     * own walk stands down before it. Nothing is accounted: a pass of the
     * clock is not a remedy for a failure. */
    if (vehicle.kind === 'watch-clock') {
      journal.append('phase.rung', { situation: situation.key, rung: rung.vehicle, params: null, vehicle: 'watch-clock', attempt: countedRungs(slot.rungs ?? []).length + 1, by, trigger }, phase);
      void this.watchClock.tick().catch((error: unknown) => log.warn('run.auto-recovery-failed', { slug, phase, error }));
      return no(`phase ${phase} waits on its refs — the watch clock ran a pass`,
        { phase, situation: situation.key, label: situation.label, rung: rung.vehicle, vehicle: 'watch-clock' });
    }

    /* The resource walls and the parks on a STOPPED run (phase 10, LFC-2):
     * each moves the run's own record — the account, the budget, the clock —
     * and then relaunches (or arms the resume) through the run's ordinary
     * door. The rung is accounted first, like every rung, so a console that
     * dies between the edit and the launch still remembers it climbed. */
    if (vehicle.kind === 'switch-account') {
      if (!this.flags.allowRun) return no('the account switch relaunches the run, which needs --allow-run', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      climb();
      // Staying on the run's own account is a relaunch, not a switch: nothing
      // is moved, and no `run.account-switched` line claims otherwise.
      const staying = vehicle.accountId === vehicle.from;
      const moved: { ok: boolean; reason?: string } = staying ? { ok: true } : this.switchAccountRun(slug, vehicle.accountId,
        doorActor('converge-heal', { by, via: viaOfTrigger(trigger), origin: `converge:${trigger}`, trigger: situation.key, guard: `ladder:${rung.vehicle}` }));
      if (!moved.ok) {
        this.settleRungOn(state, phase, 'failed', moved.reason ?? 'the account switch was refused');
        merge();
        return no(`phase ${phase} reads ${situation.label} — the switch to ${vehicle.accountId} was refused: ${moved.reason ?? 'unknown'}`,
          { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      }
      if (!staying) journal.append('run.account-switched', { at: 'ladder', reason: situation.key, from: vehicle.from, account: vehicle.accountId, by, phase });
      void this.startRun(slug, {
        actor: healActor(situation.key, rung.vehicle, countedRungs(slot.rungs ?? []).length, caps.perPhaseRungs),
        resumeRunId: state.id,
        accountId: vehicle.accountId,
        ...(state.onlyPhases?.length ? { onlyPhases: state.onlyPhases } : {}),
        skills: state.skills ?? [],
      }).catch((error) => {
        this.settleVehicleError(slug, state, phase, error);
        merge();
      });
      return answer();
    }

    if (vehicle.kind === 'raise-budget') {
      if (!this.flags.allowRun) return no('the budget raise relaunches the run, which needs --allow-run', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      climb();
      const raised = this.editStoredRunById(slug, state.id, (stored) => {
        stored.budgetRaise = { from: vehicle.from, to: vehicle.to, pct: vehicle.pct, at: now };
        stored.runBudgetUsd = vehicle.to;
        // The halt this rung answers dissolves with the raise: the run has
        // budget again, and a standing `budget` halt would refuse the relaunch.
        if (stored.halt?.kind === 'budget') { stored.halt = null; setRunState(stored, 'parked'); }
        if (stored.errand?.situation === 'resource-wall:budget') delete stored.errand;
      });
      if (!raised) {
        this.settleRungOn(state, phase, 'failed', 'the stored run could not be edited');
        merge();
        return no('the run could not be edited for the raise', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      }
      journal.append('run.budget-raised', { from: vehicle.from, to: vehicle.to, pct: vehicle.pct, cap: vehicle.cap, spentUsd: state.spentUsd, by, rung: rung.vehicle });
      void this.startRun(slug, {
        actor: healActor(situation.key, rung.vehicle, countedRungs(slot.rungs ?? []).length, caps.perPhaseRungs),
        resumeRunId: state.id,
        ...(state.onlyPhases?.length ? { onlyPhases: state.onlyPhases } : {}),
        skills: state.skills ?? [],
      }).catch((error) => {
        this.settleVehicleError(slug, state, phase, error);
        merge();
      });
      return answer();
    }

    if (vehicle.kind === 'timed-park') {
      climb();
      const parked = this.editStoredRunById(slug, state.id, (stored) => {
        const rec = stored.phases[key];
        if (!rec) return;
        const sessionId = rec.resumeSessionId ?? rec.sessionId;
        rec.status = 'waiting';
        rec.parkedUntil = vehicle.until;
        rec.parkedFrom = now;
        rec.parkReason = vehicle.why;
        rec.note = vehicle.why;
        if (vehicle.refs?.length) rec.watch = vehicle.refs;
        // The console's own park, stamped like the watchdog's: shown on the
        // record, never charged to the session's declared budget (WAI-5).
        openWaitEntry(rec, { parkedFrom: now, parkedUntil: vehicle.until, by: 'ladder' }, Date.now());
        // The clock's resume boards the phase's own session with the
        // instruction to re-check — the ladder's hint, read at boarding.
        rec.boardingHint = {
          situation: situation.key, rung: rung.vehicle, brief: sessionId ? 'continue' : 'resume',
          ...(sessionId ? { sessionId } : {}),
          instruction: vehicle.wait === 'usage-limit'
            ? 'The usage window you were parked on has reopened. Continue the phase from where it stopped.'
            : 'The console parked this phase for a while because you declared it blocked on something outside the '
              + 'session. Re-check that blocker now: if it has landed, continue the phase to its exit criteria; if it has '
              + 'not, declare `waiting-external` with a machine-checkable `--watch` ref (a gh run or PR, a date, a lock, '
              + 'a cmd) so the console can watch it instead of you.',
          at: now, by: 'auto-recovery',
        };
        // A halt only a person lifts — and a spent streak — stand (N-36): the
        // phase waits on its clock, the run stays down for a person's press.
        // Clearing deal-stage-v2's failure-streak halt here made the run read
        // `waiting`, and its clock proposed a refused relaunch every five
        // minutes for 30 h.
        const pinned = Boolean(stored.halt?.kind && PRESS_ONLY_HALT_KINDS.includes(stored.halt.kind)) || streakSpent(stored);
        if (!pinned) {
          if (stored.halt?.phase === phase) stored.halt = null;
          setRunState(stored, 'waiting', { kind: vehicle.wait, until: vehicle.until });
          syncWaitClock(stored);
        }
      });
      if (!parked) {
        this.settleRungOn(state, phase, 'failed', 'the stored run could not be edited');
        merge();
        return no('the run could not be edited for the park', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      }
      journal.append('phase.waiting', {
        reason: vehicle.why, until: vehicle.until, watch: vehicle.refs ?? [], by: 'ladder', rung: rung.vehicle, wait: vehicle.wait,
      }, phase);
      this.emit('run:state', { state: parked });
      this.armLimitResume(slug, parked);
      return answer();
    }

    /* The runner's own re-board WITH A BRIEF: resume the run with the phase
     * reset and hinted, and let boarding assemble the resume/unblock brief.
     * `start({reboard})` does not account the rung — this healer did, above. */
    if (vehicle.kind === 'reboard') {
      if (!this.flags.allowRun) return no('the runner re-board needs --allow-run', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      climb();
      const record = state.phases[key];
      void this.startRun(slug, {
        actor: healActor(situation.key, rung.vehicle, countedRungs(slot.rungs ?? []).length, caps.perPhaseRungs),
        resumeRunId: state.id,
        reboard: [{
          phase, situation: situation.key, rung: rung.vehicle, brief: vehicle.brief,
          ...(record?.sessionId ?? record?.resumeSessionId ? { sessionId: record?.sessionId ?? record?.resumeSessionId } : {}),
          ...(vehicle.escalate ? { escalate: vehicle.escalate } : {}),
          by: 'auto-recovery',
        }],
        ...(state.onlyPhases?.length ? { onlyPhases: state.onlyPhases } : {}),
        skills: state.skills ?? [],
      }).catch((error) => {
        this.settleVehicleError(slug, state, phase, error);
        merge();
      });
      return answer();
    }

    /* The phase's own session through the RUNNER — `claude -p --resume`, with
     * the settings file, the deny rules, the hooks and the journal all
     * applying, under `--allow-run` — never a fresh interactive agent with
     * none of that. */
    if (vehicle.kind === 'session') {
      if (!this.flags.allowRun) return no('session recovery needs --allow-run', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      // A `repair` carries no instruction of its own: its briefing is built
      // here, from the SAME `resolveRecovery` facts the pty agent used, plus
      // the situation the ladder chose the rung for. Built BEFORE `climb()` —
      // a rung must not be accounted for a session a refusal is about to stop.
      let instruction = vehicle.instruction;
      if (vehicle.mode === 'repair') {
        const built = await this.repairBriefing(slug, phase, vehicle.cls, chosen);
        if (!built.ok) {
          return no(built.error, { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
        }
        instruction = built.prompt;
      }
      climb();
      void this.recoverPhase(slug, phase, vehicle.mode, {
        by: 'auto-recovery',
        ...(instruction ? { instruction } : {}),
        ...(vehicle.mode === 'repair' && vehicle.cls ? { cls: vehicle.cls } : {}),
        ...(vehicle.mode === 'repair' ? { situation: situation.key } : {}),
        // The verdict below is read at the recovery's END (control-tower phase
        // 81, #105). Without this the promise resolved the moment the recovery
        // was ARMED — the run reading `running` — so a rung that went on to fix
        // its phase was read as "still driving", and the continue never fired:
        // a keep-going run sat parked on a Continue sentence with work ready.
        settled: true,
      })
        .then(async () => {
          const after = this.runners.get(slug)?.current()
            ?? (this.root ? loadRun(this.root.path, slug, state.id, this.liveRunIds()) : null);
          if (!after || after.id !== state.id) return;
          const afterSlot = ((after.recoveries ??= {})[key] ??= { attempts: 0, lastAt: now });
          if (after.status === 'parked' && !after.halt) {
            // No cost here any more: `chargeRung` books each attempt's own
            // spend as it ends. This line passed `PhaseRecord.costUsd`, which
            // is CUMULATIVE across attempts, so a phase that climbed twice
            // would have had its whole history added again on the second
            // settle. Outcome only — the cost half already happened.
            // Only when this settle actually CLAIMED the rung. Since a repair
            // session's own declaration settles it at the recovery's tail, the
            // rung is usually already closed by the time this runs — and
            // stamping `fixed` over it unconditionally would relabel a rung
            // that honestly reported `no-defect` as one that fixed something.
            // `settleRung` answers null when nothing is open; first writer
            // wins, and the first writer is the session that was there.
            const settled = this.settleRungOn(after, phase, 'fixed', 'the board reads fixed');
            if (settled) {
              afterSlot.fixed = true;
              afterSlot.lastOutcome = 'fixed';
              delete afterSlot.lastReason;
            }
            delete afterSlot.errand;
            saveRun(after);
            // …and not while the console is frozen. A recovery that FIXED
            // something still has to ask, because continuing the run spawns a
            // session — the freeze deliberately makes no exception for the
            // recovery family (see `SchedulerDeps.fleetHold`), and a fix that
            // relaunched under it would be the console starting work the
            // instant the operator stopped it. The verdict is already saved
            // above, so the thaw's converge kick picks the run up.
            const frozen = this.fleetHoldFor(slug);
            // The run continues only on evidence, and parks only for a decision
            // (#105): the board re-read must show the phase done, and a run the
            // operator set to halt on everything — or one with an ask standing —
            // parks, saying which, on the run's own record.
            const parkWhy = frozen ? null : await this.recoveryContinueRefusal(slug, after, phase);
            const runJournal = this.root ? Journal.for(this.root.path, slug, after.id) : null;
            if (frozen) {
              log.info('run.recovery-continue-frozen', { slug, runId: after.id, by: frozen.by });
            } else if (parkWhy) {
              runJournal?.append('run.recovery-parked', { phase, situation: situation.key, rung: rung.vehicle, why: parkWhy }, phase);
              log.info('run.recovery-parked', { slug, runId: after.id, phase, why: parkWhy });
            } else if (this.prefs.autoContinueRecovery !== false && this.flags.allowRun && !this.liveRunner(slug)) {
              runJournal?.append('run.recovery-continue', { phase, situation: situation.key, rung: rung.vehicle }, phase);
              log.info('run.recovery-continue', { slug, runId: after.id });
              await this.startRun(slug, {
                // The recovery session's exit is an observation: the run goes
                // on because the board reads fixed after the rung it climbed.
                actor: doorActor('recovery-continue', {
                  by: 'console', via: 'event', origin: `recovery:${vehicle.mode}`,
                  trigger: `${situation.key}:fixed`, guard: 'autoContinueRecovery,allowRun,!liveRunner,!fleetHold',
                  counter: `ladderPerPhaseRungs:${afterSlot.attempts}/${caps.perPhaseRungs}`,
                }),
                resumeRunId: after.id,
                ...(after.onlyPhases?.length ? { onlyPhases: after.onlyPhases } : {}),
                skills: after.skills ?? [],
              });
            }
          } else if (after.status === 'waiting' && after.waitUntil) {
            // The honest middle: the session declared the external clock has
            // still not landed. The park machinery owns it from here.
            this.settleRungOn(after, phase, 'no-defect', 'the session declared an external wait');
            saveRun(after);
            this.armLimitResume(slug, after);
          } else if (IN_FLIGHT.includes(after.status) || this.liveRunner(slug)) {
            // Still driving. `running` is not a verdict — it is the ABSENCE of
            // one — and a run that is still going has not failed at anything.
            // This branch settled it `failed` the moment `recoverPhase`
            // resolved, which on a recovery that hands off to the drive loop is
            // while its own `claude` process is minutes into doing exactly what
            // it was asked. Observed live: a `qa-fix` rung recorded
            // "the run reads running" as a failure at eight minutes in.
            //
            // The rung is left OPEN. It is settled by evidence later — the next
            // climb's `settleRung(... record.status === 'done' ...)` in
            // `maybeAutoRecover`, or the drive loop's own settle when the lane
            // ends — which is the only honest reading of an outcome that has not
            // happened yet. The cost of the old behaviour was a lie in the
            // ledger and a premature escalation to the more expensive rung.
            log.info('run.rung-still-driving', { slug, phase, status: after.status });
          } else if (after.phases[key]?.declared) {
            // The recovery session re-checked and DECLARED the park again (a
            // wait, a blocker, a person). That is the rung doing its job, not
            // failing at it — `failed` here is what escalated a production
            // outage up the model ladder. The declared errand stands.
            const d = after.phases[key]!.declared!;
            this.settleRungOn(after, phase, 'no-defect',
              `the session declared ${d.status}${d.reason ? `: ${d.reason.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`);
            saveRun(after);
          } else {
            this.settleRungOn(after, phase, 'failed', `the run reads ${after.status}${after.halt ? ` — ${after.halt.reason.slice(0, 120)}` : ''}`);
            saveRun(after);
          }
        })
        .catch((error) => {
          this.settleVehicleError(slug, state, phase, error);
          merge();
        });
      return answer();
    }

    // Naming the flag rather than skipping the rung is deliberate (see
    // `vehicleForRung`) — but the reason reached only a journal line and a
    // HealResult, and the one person who can restart the console with the flag
    // was never asked. A capability wall is a person's to clear, which is what
    // an errand is for.
    const blockedBy = (need: string, how: string, reason: string): AutoRecoverResult => {
      const slot2 = ((state.recoveries ??= {})[String(phase)] ??= { attempts: 0, lastAt: new Date().toISOString() });
      if (!slot2.errand) {
        const errand: Errand = { phase, situation: situation.key, tried: (slot2.rungs ?? []).map((r) => r.rung), need, how, at: new Date().toISOString() };
        slot2.errand = errand;
        merge();
        journal.append('phase.errand', { ...errand }, phase);
        this.announceErrand({ slug, runId: state.id, phase, errand });
      }
      return no(reason, { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
    };

    /* The deterministic repair: `scripts/repair-artefacts.sh`, through the
     * engine's own `execFile`. No session, no money, no model — which is why it
     * is `plan-broken`'s FIRST rung and the agent its second. `fixed` iff
     * `validate.sh` exits 0 afterwards, which is the honest bar HERE (unlike
     * the agent brief's) because every repair this script makes is one the
     * validator checks. */
    if (vehicle.kind === 'script') {
      // No `--allow-writes` check here: `vehicleForRung` already answers null
      // without the flag, so this branch is only ever reached WITH it. The
      // refusal that used to live here was unreachable the moment the vehicle
      // became conditional — and an unreachable errand is worse than none,
      // because it reads as a promise that a person will be told. The flag is
      // named in the journal at `climb()` instead, which is where the timeline
      // an operator actually reads gets it.
      climb();
      void this.runRepairScript(slug, phase, state)
        .catch((error) => {
          this.settleVehicleError(slug, state, phase, error);
          merge();
        });
      return answer();
    }

    /* A fresh REVIEW through the QA recovery loop — `qaRecover` with the verb
     * `qa-rerun` and the `fresh` strategy: `qa-pending`'s second rung, for a
     * phase whose own session cannot be resumed. A session boarded from the
     * boot prompt dispatches the fresh-context QA subagent and records the
     * verdict, and the rung settles by what the ledger then says — the same
     * bar the sweep applies to every QA rung. Needs `--allow-run`, like every
     * vehicle that spends a session. */
    if (vehicle.kind === 'qa-rerun') {
      if (!this.flags.allowRun) return no('a fresh QA review needs --allow-run', { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
      climb();
      void this.qaRecover(slug, phase, {
        verb: 'qa-rerun', strategy: 'fresh', qaMaxRounds: 1, by: 'auto-recovery', settled: true,
        actor: healActor(situation.key, rung.vehicle, countedRungs(slot.rungs ?? []).length, caps.perPhaseRungs),
      })
        .then(async () => {
          const after = this.runners.get(slug)?.current()
            ?? (this.root ? loadRun(this.root.path, slug, state.id, this.liveRunIds()) : null);
          if (!after || after.id !== state.id) return;
          const afterSlot = ((after.recoveries ??= {})[key] ??= { attempts: 0, lastAt: now });
          const verdict = await this.qaVerdict(slug, phase);
          const met = qaVerdictGiven(verdict);
          const settled = met
            ? this.settleRungOn(after, phase, 'fixed', `a QA verdict is recorded (${verdict})`)
            : this.settleRungOn(after, phase, 'failed', 'the review recorded no verdict');
          if (settled && met) {
            afterSlot.fixed = true;
            afterSlot.lastOutcome = 'fixed';
            delete afterSlot.lastReason;
            delete afterSlot.errand;
          }
          saveRun(after);
        })
        .catch((error) => {
          this.settleVehicleError(slug, state, phase, error);
          merge();
        });
      return answer();
    }

    /* A fresh briefed pty agent — for plan-shaped repairs, for phases whose
     * own session is gone, and for the stronger second try. */
    if (!agentEnabled(this.flags)) {
      // Both flags, when both are missing. Naming only `--allow-agent` sent an
      // operator to the EXPENSIVE remedy: for a plan-shaped repair the free
      // deterministic rung would have been tried first if the console could
      // write, and a person told to restart for the agent never learns that.
      const alsoWrites = situation.id === 'plan-broken' && !this.flags.allowWrites;
      return blockedBy(
        `A console that may run agent sessions — phase ${phase} reads ${situation.label} and the `
          + 'only remaining rung is an agent session, which this console is not allowed to spawn.'
          + (alsoWrites
            ? ' This plan\'s FREE deterministic repair was also unavailable, because it edits '
              + 'INDEX.md, handoff frontmatter and lock files and this console may not write.'
            : ''),
        alsoWrites
          ? 'Restart the console with --allow-writes AND --allow-agent (--allow-writes alone lets the '
            + 'free rung run first), then press Recover & continue — or run the free rung by hand now, '
            + `scripts/repair-artefacts.sh ${slug} --apply, and Retry.`
          : 'Restart the console with --allow-agent, then press Recover & continue — or clear the phase by hand.',
        'agent auto-recovery needs --allow-agent',
      );
    }
    if (this.terminals.availability() === 'no') {
      return blockedBy(
        `A working pty layer — phase ${phase} reads ${situation.label} and the only remaining rung `
          + 'is an agent session, which needs node-pty.',
        'Reinstall the console so node-pty builds (see Settings ▸ Diagnostics), then press Recover & continue.',
        'agent sessions are unavailable (node-pty)',
      );
    }

    const request: RecoveryRequest = { class: vehicle.cls, slug, phase, runId: state.id };
    const resolved = await this.resolveRecovery(request);
    if (!resolved.ok) return no(resolved.error, { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });

    // Spawn as the run's own account: the run's quota, the run's identity.
    const env = state.accountId ? await this.accounts.envFor(state.accountId) : null;
    const account = state.accountId
      ? {
        id: state.accountId,
        env: env
          ? Object.fromEntries(Object.entries(env)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
          : null,
      }
      : undefined;

    const built = buildAgentLaunch(
      { kind: 'claude', intent: 'recovery', model: state.model },
      {
        skills: () => this.skills(),
        scriptsDir: this.flags.scriptsDir,
        rootOpen: Boolean(this.store),
        ...(this.root?.ok ? { root: this.root.path } : {}),
        recovery: resolved.facts,
        ...(account ? { account } : {}),
      },
    );
    if (!built.ok) return no(built.error, { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });

    // One of the fourteen automatic starts (SLF-1): the pty agent names its
    // door and asks the ceiling before a rung is charged for it.
    const agentActor = doorActor('ladder-pty-agent', {
      by, via: viaOfTrigger(trigger), origin: `converge:${trigger}`,
      trigger: situation.key, guard: `ladder:${rung.vehicle},allowAgent,pty`, counter: `ladderPerPhaseRungs:${countedRungs(slot.rungs ?? []).length + 1}/${caps.perPhaseRungs}`,
    });
    const admitted = this.admitStart(agentActor, slug, state.id);
    if (!admitted.ok) return no(ceilingSentence(admitted), { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
    this.startCeiling.charge(agentActor, slug);
    journal.append('phase.session-start', { ...agentActor, mode: 'pty-agent' }, phase);

    // Bumped before the session exists — see `climb`.
    climb();
    const minted = await this.terminals.mint(undefined, undefined, built.launch);
    if (!minted.ok) {
      this.settleRungOn(state, phase, 'failed', minted.error);
      merge();
      return no(minted.error, { phase, situation: situation.key, label: situation.label, rung: rung.vehicle });
    }
    this.runners.get(slug)?.note('run.auto-recovery', { phase, class: vehicle.cls, situation: situation.key, rung: rung.vehicle, attempt: countedRungs(slot.rungs ?? []).length }, phase);
    return answer();
  }

  /**
   * The briefing a `repair` session gets — the pty agent's facts, plus WHY.
   *
   * `resolveRecovery` already assembles everything a prompt builder may use
   * (board, run, diagnosis, health issues, lock detail); this adds the two
   * things only the ladder knows — the situation it chose the rung for and the
   * evidence that decided it — and the run's own work root, so the discipline
   * block can name the tree instead of leaving a session to go looking for a
   * branch it cannot check out.
   */
  private async repairBriefing(
    slug: string, phase: number, cls: RecoveryClass | undefined,
    chosen: { situation: Situation; evidence: PhaseEvidence },
  ): Promise<{ ok: true; prompt: string } | { ok: false; error: string }> {
    if (!cls) return { ok: false, error: 'a repair session was chosen with no briefing class' };
    const resolved = await this.resolveRecovery({ class: cls, slug, phase });
    if (!resolved.ok) return { ok: false, error: resolved.error };

    const { situation, evidence } = chosen;
    // Measured, never assumed. `plan-broken:lint` IS the lint being red; for
    // every other sub-kind the validator is usually GREEN, and a brief that
    // did not say so sent sessions to satisfy a test they could not fail.
    // `null` (unreadable) stays absent — an unknown is not a convenient yes.
    let validateOk: boolean | undefined;
    if (situation.id === 'plan-broken') {
      if (situation.sub === 'lint') validateOk = false;
      else {
        const lint = await this.lint(slug).catch(() => null);
        if (lint) validateOk = lint.ok;
      }
    }
    const issue = situation.id === 'plan-broken'
      ? (evidence.health ?? []).find((i) => i.phase == null || i.phase === phase)
      : null;
    const declared = evidence.record?.declared ?? null;

    const facts: RecoveryFacts = {
      ...resolved.facts,
      situation: {
        key: situation.key,
        why: situation.why.slice(0, 6),
        ...(declared
          ? {
            declared: {
              status: declared.status,
              ...(declared.reason ? { reason: declared.reason } : {}),
              ...(declared.at ? { at: declared.at } : {}),
            },
          }
          : {}),
        ...(issue || situation.sub
          ? {
            issue: {
              kind: issue?.kind ?? situation.sub ?? situation.id,
              detail: issue?.detail ?? situation.why[0] ?? situation.blurb,
              ...(validateOk === undefined ? {} : { validateOk }),
            },
          }
          : {}),
      },
      // Where the run's branch is actually checked out. Absent for a run with
      // no branch strategy, which is the majority and needs no bullet.
      ...(resolved.facts.gitStrategy && this.root?.path
        ? { gitStrategy: { ...resolved.facts.gitStrategy, workRoot: this.root.path } }
        : {}),
    };
    return { ok: true, prompt: recoveryPrompt(facts) };
  }

  /**
   * Drive the FREE `plan-broken` rung: `scripts/repair-artefacts.sh --apply`.
   *
   * `fixed` iff `validate.sh` exits 0 afterwards. That IS the honest bar here,
   * unlike in the agent's brief: every repair this script makes — an INDEX
   * status cell, a `depends_on` line, lock debris, a did-not-start marker — is
   * one the validator checks, so a green validator afterwards means the thing
   * the script was for is actually gone. A script that changed nothing settles
   * `no-defect`: it looked, and there was nothing mechanical to fix.
   *
   * `--reset-not-started` is fed from the RUN, which is the only place the fact
   * lives: a `blocked` handoff on a phase with `attempts === 0` was written by
   * nothing, so it is a marker rather than testimony.
   */
  private async runRepairScript(slug: string, phase: number, state: RunState): Promise<void> {
    const key = String(phase);
    const slot = ((state.recoveries ??= {})[key] ??= { attempts: 0, lastAt: new Date().toISOString() });
    const journal = this.root ? Journal.for(this.root.path, slug, state.id) : null;
    // 🔴 THIS rung's phase, and only when THIS run can prove nothing wrote its
    // handoff. `attempts === 0` across every record is a far weaker warrant than
    // the script's own contract: `phaseRecord()` mints a zero-attempt record for
    // any phase the loop merely READS (and for a recovery's own anchor), and a
    // `blocked` handoff on such a phase may have been written by a previous run,
    // a peer session or a person. Rewriting that to `pending` makes the board
    // read it as not-started and the autopilot boards straight over the blocker.
    // Three signals, all of which must hold: the record exists, it has no
    // attempts, and it has no session and no start — nothing ever ran here.
    const own = state.phases[key];
    const neverRan = own && (own.attempts ?? 0) === 0
      && !own.sessionId && !own.resumeSessionId && !own.startedAt
      ? key
      : '';

    const args = [slug, '--apply', ...(neverRan ? ['--reset-not-started', neverRan] : [])];
    let summary = '';
    try {
      const out = await run(this.engineOpts(), 'repair-artefacts.sh', args);
      summary = out.stdout.trim();
    } catch (error) {
      this.settleRungOn(state, phase, 'failed', `the repair script could not run: ${(error as Error)?.message ?? String(error)}`);
      try { saveRun(state); } catch { /* best effort */ }
      journal?.append('phase.repair-script', { ok: false, error: String(error) }, phase);
      return;
    }

    // The plan's engine answers are now stale by construction — the script just
    // rewrote the artefacts they were computed from.
    invalidate(slug);

    // 🔴 A summary we cannot READ is not a summary saying zero. Reading it as
    // zero settled the rung "found nothing mechanical to fix" over a run that
    // had just rewritten two files — a verdict with no way to know whether it
    // was true, which is the exact shape this plan's QA has caught three times.
    let changed: number | null = null;
    let declined = 0;
    try {
      const parsed = JSON.parse(summary) as { changed?: unknown; declined?: unknown };
      changed = typeof parsed.changed === 'number' && Number.isFinite(parsed.changed) ? parsed.changed : null;
      // Rows the script REPORTED and refused to act on. They are evidence for a
      // person, never work done: counted into `changed` they made this settle
      // `fixed` — stamping `slot.fixed` and DELETING the errand — on a run that
      // had applied nothing at all.
      declined = typeof parsed.declined === 'number' && Number.isFinite(parsed.declined) ? parsed.declined : 0;
    } catch { changed = null; }
    if (changed === null) {
      this.settleRungOn(state, phase, 'failed',
        'the deterministic repair ran but its summary could not be read — what it changed is unknown');
      try { saveRun(state); } catch { /* best effort */ }
      journal?.append('phase.repair-script', { ok: false, reason: 'unreadable summary', summary: summary.slice(0, 2_000) }, phase);
      this.emit('run:state', { state });
      return;
    }
    const lint = await this.lint(slug).catch(() => null);
    const outcome = changed === 0
      ? 'no-defect' as const
      : lint?.ok ? 'fixed' as const : 'failed' as const;
    const declinedNote = declined ? ` (${declined} further disagreement(s) reported and NOT repaired — a person's)` : '';
    this.settleRungOn(state, phase, outcome,
      (changed === 0
        ? 'the deterministic repair found nothing mechanical to fix'
        : lint?.ok
          ? `the deterministic repair fixed ${changed} artefact(s) and validate.sh now passes`
          : `the deterministic repair fixed ${changed} artefact(s) but validate.sh still fails`) + declinedNote);
    // The errand is retired only by a real fix. A run that DECLINED something is
    // exactly the run whose errand a person still needs.
    if (outcome === 'fixed') { slot.fixed = true; slot.lastOutcome = 'fixed'; delete slot.lastReason; if (!declined) delete slot.errand; }
    try { saveRun(state); } catch { /* the verdict matters more than the write */ }
    journal?.append('phase.repair-script', { ok: true, changed, declined, validateOk: lint?.ok ?? null, summary: summary.slice(0, 2_000) }, phase);
    this.emit('run:state', { state });
  }

  /* ---------------------------------------------------------------- *
   * Watch refs — the free half of a declared park
   * ---------------------------------------------------------------- */

  /**
   * Watch-landed delivery drives that have not settled — `"<slug>#<phase>"`.
   *
   * In-memory ON PURPOSE. The promise this tracks dies with the process, and
   * so does the entry — which is the honesty wanted: a console that died
   * mid-drive holds nothing, the landing is offered again on reboot, and the
   * refusals that already exist (`adopt`, the busy guards) answer for whatever
   * survived. Persisting it would recreate H1 — a stamp outliving the thing it
   * describes.
   */
  private watchDrives = new Set<string>();

  /**
   * The scheduler's hold: is a delivery of this phase's landing still being
   * driven? True while the drive's own promise is un-settled, while a runner
   * is driving the plan (a `recoverPhase` would only refuse "in progress"),
   * or while an agent recovery holds the phase. Each of these is a thing the
   * console OBSERVES, not an intent it recorded.
   */
  watchResumeInFlight(slug: string, phase: number): boolean {
    return this.watchDrives.has(`${slug}#${phase}`)
      // A live runner holds the offer only while IT holds the landing — handed
      // to `landWatch` and not boarded yet, or boarded (control-tower phase 6,
      // #15). It used to hold every landing for as long as the run was live,
      // which under `keep-going` is the whole run: the landing waited out
      // every sibling lane, and the one that reached `recoverPhase` meanwhile
      // was refused as "in progress" and charged.
      || Boolean(this.liveRunner(slug)?.landingPending(phase))
      || Boolean(this.liveRecoveryFor({ slug, phase }));
  }

  /**
   * Un-charge a delivery whose drive settled without a session ever existing.
   * Guarded on the count still being ours: anything that moved it since has
   * better information than this settlement does. The stamp goes with the
   * charge — both were written in `resumeOnWatchLanded`, which is what makes
   * them reachable from here at all (QA round 3, H1: the scheduler used to
   * write the stamp AFTER the rollback had run, so the delete was a no-op).
   */
  private voidWatchDelivery(record: RunPhaseRecord, ref: string, resumes: number): void {
    if (record.watchResumes === resumes) {
      if (resumes <= 1) delete record.watchResumes;
      else record.watchResumes = resumes - 1;
    }
    const row = record.watchState?.refs.find((r) => r.ref === ref);
    if (row) delete row.deliveredAt;
  }

  /**
   * A landing's drive REJECTED (SLF-8, RCV-8): charge the rejection ledger,
   * back the re-offer off, and say so once per distinct reason per lease.
   *
   * `voidWatchDelivery` un-charges `watchResumes` — correctly, the drive
   * launched nothing — which is exactly why the over-cap errand could never be
   * reached for this class: a foreign lease outside the phase rejected every
   * minute for the whole lease, un-charged every time, 134 warnings in 108
   * minutes and no errand. `watchRejections` is the counter that CAN reach it,
   * and the row's `nextDueAt` is moved to `redeliverAfter` — the series step,
   * or the rejection's own clock (a lock's `lease_until`) when that is later —
   * so the scheduler's next offer waits for the thing to change. Returns
   * whether the cap was hit, so the caller writes the errand.
   */
  private chargeWatchRejection(
    record: RunPhaseRecord, ref: string, error: unknown, now = Date.now(),
  ): { count: number; capped: boolean; until: number | null; reason: string; repeated: boolean } {
    const reason = ((error as Error)?.message ?? String(error)).slice(0, 300);
    const until = error instanceof PhaseClaimedError && typeof error.lock.leaseUntil === 'number' && Number.isFinite(error.lock.leaseUntil)
      ? error.lock.leaseUntil : null;
    const previous = record.watchRejections;
    const count = (previous?.count ?? 0) + 1;
    // Repeated: the same words inside the same lease (or, clockless, the same
    // words again) — logged once, however many minutes the lease has left.
    const repeated = previous !== undefined && previous.reason === reason && (previous.until ?? null) === until;
    record.watchRejections = { count, lastAt: new Date(now).toISOString(), reason, ...(until !== null ? { until } : {}) };
    const row = record.watchState?.refs.find((r) => r.ref === ref);
    if (row && row.state === 'landed') row.nextDueAt = redeliverAfter(count, now, until);
    return { count, capped: count >= MAX_WATCH_REJECTIONS, until, reason, repeated };
  }

  /**
   * The errand a landing becomes when its resumes are spent — over the delivery
   * cap, or over the rejection cap (RCV-8, where it was unreachable). Written
   * ONCE per DECLARATION — `watchLandedErrandFor` is the stamp, and it is
   * cleared with the declaration's bookkeeping — so a phase whose several refs
   * land gets one errand, not one per ref (control-tower phase 6, #15 ask 3);
   * and never for a `lock:` ref the console added around the phase.
   */
  private landingErrand(
    slug: string, state: RunState, record: RunPhaseRecord, c: { phase: number; situation: { id: string; key: string } },
    landed: WatchState, need: string, journal: Journal,
    how = 'Open the phase, settle what its Outstanding section names, then Retry — or resume the session with an instruction.',
  ): boolean {
    if (record.watchLandedErrandFor !== undefined || consoleLockRef(record, landed.ref)) return false;
    record.watchLandedErrandFor = landed.ref;
    const errand: Errand = {
      phase: c.phase,
      situation: c.situation.id === 'blocked-declared' ? c.situation.key : 'blocked-declared:external',
      at: new Date().toISOString(),
      tried: [],
      need,
      how,
    };
    ((state.recoveries ??= {})[String(c.phase)] ??= { attempts: 0, lastAt: errand.at }).errand = errand;
    journal.append('phase.errand', { ...errand }, c.phase);
    this.announceErrand({ slug, runId: state.id, phase: c.phase, errand });
    try { saveRun(state); } catch { /* the errand matters more than the write */ }
    return true;
  }

  /**
   * A watched run GitHub refused to start (control-tower phase 111, #166):
   * ONE errand on the waiting phase — what GitHub said, the budget as read,
   * where to raise it, and what happens when it has room (the watch lands the
   * ref and the session re-runs the failed jobs). The scheduler says it only
   * when a row's reading changes, and an unchanged need is not re-written;
   * the phase keeps waiting, and the pass that called this saves the run.
   */
  protected onCiNotRun(slug: string, state: RunState, phase: number, verdict: WatchState): void {
    const record = state.phases[String(phase)];
    if (!record || !verdict.notRun || !this.root?.ok) return;
    const { need, how } = ciRefusedErrand(verdict.notRun, verdict.ref);
    const at = new Date().toISOString();
    const slot = ((state.recoveries ??= {})[String(phase)] ??= { attempts: 0, lastAt: at });
    if (slot.errand?.need === need) return;
    const errand: Errand = { phase, situation: record.situation?.key ?? 'waiting-external', at, tried: [], need, how };
    slot.errand = errand;
    Journal.for(this.root.path, slug, state.id).append('phase.errand', { ...errand, ref: verdict.ref, cause: verdict.notRun.cause }, phase);
    this.announceErrand({ slug, runId: state.id, phase, errand });
  }

  /* ------------------------------------------------------------------ *
   * A person's turn — the verbs (control-tower phase 43)
   *
   * Every verb goes through the ledger's one door (`HumanStepLedger.move`),
   * journals on the step's own run, and — when it settles the step short of
   * proven — rewrites the park's errand in the step's words. A proven step
   * resumes the SAME session through the declared-resume path a landed watch
   * ref takes (`resumeOnWatchLanded`), told what was proven.
   * ------------------------------------------------------------------ */

  /*
   * `hostOpener` — the platform opener, a seam so no test opens a browser — and
   * `openedTo` live in `ServiceRuns` since control-tower phase 139: the launch
   * door opens a plan's `auto-open: host` step through the same two.
   */

  /**
   * Where a `secret-entry` item's value is kept when it names a registry id
   * and no proof of its own (control-tower phase 133): the directory its
   * presence-by-name proof reads on a machine with no keychain. The console
   * never writes it — the person does.
   */
  protected stepSecretsDir(): string {
    return join(INSTANCE_STATE_DIR, 'secrets');
  }

  /**
   * A body that carries a secret, refused whole (control-tower phase 133,
   * #210): nothing moved, nothing stored, the value never echoed — and the
   * sentence names where the value goes instead.
   */
  private secretRefusal(step: HumanStep): StepVerbResult {
    const place = secretPlace(step, { dir: this.stepSecretsDir() });
    return {
      ok: false, status: 400,
      error: `The console never takes a secret, and nothing was stored. The value goes in ${place.where} — put it there yourself, `
        + "then press I've done this — check: the check reads it there by name, never the value.",
      where: place.where,
    };
  }

  /**
   * The quiet hours a reminder waits out — ONE setting, the devices' own
   * (control-tower phase 138, #215): the window of every push device that
   * hears a person's turn (`needs-you`). A reminder waits while all of them are
   * inside theirs, to the first one's end; none to wait out — no device, or
   * one that is never quiet — and it goes out when it is due.
   */
  protected reminderQuiet(): ReminderQuiet[] {
    return this.push.reminderWindows('needs-you').map(({ start, end }) => ({ start, end }));
  }

  /** The run and phase record a step was declared under — the live objects while its loop drives. */
  private stepRun(step: Pick<HumanStep, 'slug' | 'phase' | 'runId'>): { state: RunState; record: RunPhaseRecord; journal: Journal } | null {
    if (!this.root?.ok || !step.runId) return null;
    const live = this.liveRunner(step.slug)?.current();
    const state = live?.id === step.runId ? live : loadRun(this.root.path, step.slug, step.runId, this.liveRunId());
    const record = state?.phases[String(step.phase)];
    if (!state || !record) return null;
    return { state, record, journal: Journal.for(this.root.path, step.slug, state.id) };
  }

  /** One journal line about a step, on its run's journal (ids and words — never a code). */
  private stepJournal(step: HumanStep, event: string, data: Record<string, unknown>): void {
    try {
      this.stepRun(step)?.journal.append(event, { stepId: step.id, kind: step.kind, ...data }, step.phase);
    } catch { /* the ledger is the durable fact */ }
  }

  /** One step as the API answers it, with its moves. */
  private stepView(id: string): StepView | undefined {
    const row = this.humanStepsNow().withHistory().find((entry) => entry.step.id === id);
    return row ? this.withSecretWhere(stepViewOf(row.step, row.moves, this.reminderQuiet())) : undefined;
  }

  /** A `secret-entry` item's view says where its value goes (phase 133) — the page draws that, never a field. */
  private withSecretWhere(view: StepView): StepView {
    return view.kind === 'secret-entry' ? { ...view, secretWhere: secretPlace(view, { dir: this.stepSecretsDir() }).where } : view;
  }

  /**
   * `GET /api/human-steps` — every step, or (`open`) the ones still waiting on
   * a person. `reminders.windows` are the devices' quiet hours a reminder waits
   * out (control-tower phase 138) — all of them, or none; `reminders.quiet` is
   * the one window when every such device shares it, else null.
   */
  humanStepsView(opts: { open?: boolean } = {}): {
    steps: StepView[];
    reminders: { series: number[]; quiet: ReminderQuiet | null; windows: ReminderQuiet[] };
    can: { openHost: boolean; terminal: boolean; resume: boolean };
  } {
    const windows = this.reminderQuiet();
    const shared = windows.length && windows.every((one) => one.start === windows[0]!.start && one.end === windows[0]!.end)
      ? windows[0]! : null;
    const rows = this.humanStepsNow().withHistory().filter(({ step }) => !opts.open || isOpenStep(step));
    return {
      steps: rows.slice(-HUMAN_STEPS_LISTED).map(({ step, moves }) => this.withSecretWhere(stepViewOf(step, moves, windows))),
      reminders: { series: [...REMINDER_SERIES_MS], quiet: shared, windows },
      can: {
        openHost: Boolean(this.flags.allowTerminal) || agentEnabled(this.flags),
        terminal: Boolean(this.flags.allowTerminal),
        resume: Boolean(this.flags.allowRun),
      },
    };
  }

  /**
   * *Make it a person's turn* (control-tower phase 44): a silent lane whose
   * last output read as a sign-in or an approval (`phase.human-step-suspected`)
   * becomes a human step, `birth: 'console'` — on a PERSON's request, never by
   * itself. The step carries the link the reading saw and the words that
   * raised it. The lane is not parked: its session is still waiting on that
   * link and carries on by itself the moment the person finishes, so nothing is
   * resumed either — proving the step settles it, and the ledger's clock
   * reminds meanwhile. 409 once the lane is not silent on a suspicion any more:
   * it spoke, or it ended, and there is nothing left to convert.
   */
  convertSuspectedStep(input: { slug?: unknown; phase?: unknown }, opts: { by: string }): StepVerbResult {
    const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
    const phase = Number(input.phase);
    if (!slug || !Number.isInteger(phase) || phase <= 0) return { ok: false, status: 400, error: 'a plan and a phase are required' };
    const state = this.liveRunner(slug)?.current();
    const record = state?.phases[String(phase)];
    if (!state || !record) return { ok: false, status: 404, error: `no live run of ${slug} holds phase ${phase}` };
    const seen = record.status === 'running' && record.stall?.signal === 'silent' ? record.stall.suspectedStep : undefined;
    if (!seen) {
      return { ok: false, status: 409, error: `phase ${phase} is not silent on a suspected person's turn any more — it spoke, or it ended` };
    }
    // One step per suspicion: a second press — a double click, the phone and
    // the desk — answers the step the first one made, and pushes nothing.
    const held = this.humanStepsNow().open()
      .find((step) => step.birth === 'console' && step.slug === slug && step.phase === phase && step.runId === state.id);
    if (held) return { ok: true, already: true, step: this.stepView(held.id) };
    const step = this.recordHumanStep({
      slug, phase, birth: 'console', runId: state.id,
      ...(record.sessionId ? { sessionId: record.sessionId } : {}),
      step: {
        kind: seen.kind,
        title: `Finish what phase ${phase}'s session is waiting on`,
        open_url: seen.url,
        where: seen.where,
        lines: [
          `The session went silent after saying: "${seen.words}".`,
          'Open the link and do what it asks; the session carries on by itself once it is done. Then press I did it.',
        ],
      },
    });
    if (!step) return { ok: false, status: 500, error: 'the step could not be recorded — the ledger refused the write' };
    this.stepJournal(step, 'phase.human-step-converted', {
      ...stepJournalFields(step), by: opts.by, url: seen.url, words: seen.words, suspectedAt: seen.at,
    });
    return { ok: true, step: this.stepView(step.id) };
  }

  /** A step still open, or the refusal a verb answers. */
  private openStepOf(id: string): { step: HumanStep; refusal?: undefined } | { step?: undefined; refusal: StepVerbResult } {
    const step = this.humanStepsNow().get(id);
    if (!step) return { refusal: { ok: false, status: 404, error: 'no such step' } };
    if (!isOpenStep(step)) {
      return { refusal: { ok: false, status: 409, error: `this step is ${step.state} — nothing more can be done to it`, state: step.state } };
    }
    return { step };
  }

  /**
   * *Open* and *Open again* — any number of times, in any state short of
   * settled. A link: `here` answers it for the caller's own browser; `host`
   * opens it on the machine, behind `--allow-terminal` or `--allow-agent`, and
   * only once the caller has been shown the FULL URL and sent it back as
   * `confirm` (until then nothing opens and nothing is counted). A command: the
   * embedded terminal, with the command shown and run on the person's Enter
   * (`STEP_TERMINAL_SCRIPT`) — without `--allow-terminal`, the command to run
   * in a terminal of their own. Anything but http(s) is refused. Every open is
   * counted and journalled (`phase.human-step-opened`).
   */
  async openHumanStep(
    id: string, input: { where?: unknown; what?: unknown; confirm?: unknown }, opts: { by: string },
  ): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    const ledger = this.humanStepsNow();
    const where: 'here' | 'host' = input.where === 'host' ? 'host' : 'here';
    const what: 'url' | 'command' = input.what === 'command' || (input.what !== 'url' && !step.openUrl && step.openCommand)
      ? 'command' : 'url';
    if (what === 'url') {
      const url = step.openUrl;
      if (!url) return { ok: false, status: 409, error: 'this step names no link to open' };
      if (!isOpenableUrl(url)) return { ok: false, status: 400, error: 'only an http or https link is opened' };
      if (where === 'host') {
        if (!(this.flags.allowTerminal || agentEnabled(this.flags))) {
          return { ok: false, status: 403, error: 'Opening on the machine is disabled. Restart with --allow-terminal or --allow-agent to enable it.' };
        }
        if (input.confirm !== url) return { ok: true, confirm: { url, where: 'host' }, step: this.stepView(id) };
        const opened = await this.hostOpener(url);
        if (!opened.opened) return { ok: false, status: 502, error: opened.detail ?? 'the machine did not open it', url };
      }
      const moved = ledger.move(id, this.openedTo(id), { by: opts.by, verb: 'open', where });
      if ('refused' in moved) return refusedMove(moved);
      this.stepJournal(moved, 'phase.human-step-opened', { n: moved.opened, where, what, by: opts.by });
      return { ok: true, opened: { n: moved.opened, where, what, url }, step: this.stepView(id) };
    }
    const command = step.openCommand;
    if (!command) return { ok: false, status: 409, error: 'this step names no command to run' };
    const ticket = this.flags.allowTerminal
      ? await this.terminals.mint(undefined, undefined, {
        kind: 'shell',
        // A person's own shell stays theirs; only the fallback is the vetted one (#509).
        file: process.env.SHELL || vettedBash(),
        args: ['-ilc', STEP_TERMINAL_SCRIPT, command],
        label: `Your turn · ${KIND_META[step.kind].label}`,
        ...(this.root?.path ? { cwd: this.root.path } : {}),
        meta: { humanStep: { id: step.id } },
      })
      : null;
    const via: 'terminal' | 'here' = ticket?.ok ? 'terminal' : 'here';
    const moved = ledger.move(id, this.openedTo(id), { by: opts.by, verb: 'open', where: via });
    if ('refused' in moved) return refusedMove(moved);
    this.stepJournal(moved, 'phase.human-step-opened', { n: moved.opened, where: via, what, by: opts.by });
    return {
      ok: true,
      opened: {
        n: moved.opened, where: via, what, command,
        ...(ticket?.ok ? { terminal: { sessionId: ticket.sessionId, token: ticket.token, expiresAt: ticket.expiresAt } } : {}),
        ...(ticket && !ticket.ok ? { why: ticket.error } : {}),
        ...(!ticket ? { why: 'The embedded terminal is disabled (restart with --allow-terminal) — run the command in a terminal of your own.' } : {}),
      },
      step: this.stepView(id),
    };
  }

  /**
   * *I did it — check now*: run the proof NOW. A `cmd:` or `gh:` proof is asked
   * through the watch clock's own probe (`probeNow`); a terminal's exit is the
   * proof when the step names none; a step with no proof at all is proven on a
   * PERSON's word — never on the supervisor's (`byPerson: false`, phase 27). A
   * landed proof moves the step to `proven`, journals it and resumes the SAME
   * session saying what was proven; an unlanded one answers what the proof
   * read, in its own words, and the step waits on.
   */
  async checkHumanStep(
    id: string,
    opts: {
      by: string; terminalExit?: number; byPerson?: boolean; note?: string; actor?: StartActor;
      /**
       * The body a route was sent (control-tower phase 133): screened whole —
       * a `secret` field, or any value shaped like one, refuses the check.
       */
      body?: Record<string, unknown>;
      /** Pressed from the item's ERRAND row — "Done — continue" (phase 132): resume through the errand's answer. */
      resumeVia?: 'errand';
    },
  ): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    // A permission item ends by a grant, a denial or the person taking it over
    // (control-tower phase 135) — never by a check, which would pass it on the
    // person's word and resume a session that is still walled. The one
    // exception (steady-console phase 25, #444): an item that records NO wall
    // and is proven by a ref the console reads — a plan bullet's permission
    // errand — is checked by that probe, and settles as any probe does. The
    // refusal names only the presses the item offers.
    if (found.step.kind === 'permission' && !permissionCheckRef(found.step)) {
      return { ok: false, status: 409, error: permissionRefusal(id, found.step, 'check') };
    }
    const { step } = found;
    // The console never takes a secret (control-tower phase 133, #210): a
    // `secret-entry` item says where its value goes and is proven there by
    // NAME. A body carrying one is refused before anything moves.
    if (bodyCarriesSecret(opts.body)) return this.secretRefusal(step);
    // One check of an item at a time: a judgement already running is the
    // answer to a second press, never a second session.
    if (this.checksInFlight.has(id) || this.checksAsked.has(id)) {
      return { ok: false, status: 409, error: 'This item is being checked now — its verdict arrives on the item.', state: step.state };
    }
    // Every check, a probe's 60 s included, holds the item until its verdict is
    // written: a second press meanwhile is the 409 above, never a second verdict.
    this.checksAsked.add(id);
    try {
      return await this.runCheck(id, step, opts);
    } finally {
      this.checksAsked.delete(id);
    }
  }

  /**
   * The attempts a person took back (*Undo*, turn-by-turn phase 5), as
   * `<id>:<attempt>`: a probe's or a terminal's verdict for one is dropped.
   * In memory, like the checks in flight it answers — a restart ends both.
   */
  private readonly undoneChecks = new Set<string>();

  /** The checks being asked now (a probe's, a terminal's) — a judgement's stay in `checksInFlight` once it is started. */
  private readonly checksAsked = new Set<string>();

  /** One check, by proof type — `checkHumanStep`'s body, run while the item is held. */
  private async runCheck(
    id: string, step: HumanStep,
    opts: { by: string; terminalExit?: number; byPerson?: boolean; note?: string; actor?: StartActor; resumeVia?: 'errand' },
  ): Promise<StepVerbResult> {
    const ledger = this.humanStepsNow();
    // A plan item's proof is read from its bullet as the plan says it NOW
    // (#345): a plan fixed after launch unsticks the item it raised.
    const reread = this.rereadProof(step);
    // The note rides the move that starts the attempt (turn-by-turn phase 5):
    // kept for every proof type, where only a judgement once read it.
    const begun = ledger.move(id, 'checking', {
      by: opts.by, verb: 'check', ...(opts.note ? { sent: opts.note } : {}), ...(reread ? { proof: reread } : {}),
    });
    if ('refused' in begun) return refusedMove(begun);
    const attempt = begun.attempts;
    const ref = begun.proof
      ?? (step.kind === 'secret-entry' ? secretPlace(step, { dir: this.stepSecretsDir() }).ref : undefined);
    const at = () => new Date().toISOString();
    // The check by proof type (control-tower phase 134, #211): a terminal's
    // exit and a probe READ; an answer is the result; an attest is the
    // owner's word; a judgement is the checker's.
    if (opts.terminalExit !== undefined && (opts.terminalExit !== 0 || !ref)) {
      const read = `the command exited ${opts.terminalExit}`;
      const verdict = shapeVerdict(opts.terminalExit === 0
        ? { state: 'passed', note: 'The command exited 0 in the embedded terminal.', read: [read] }
        : { state: 'rejected', note: `The command exited ${opts.terminalExit}.`, redo: ['Run the command again and let it finish with exit 0.'], read: [read] },
      { by: 'probe', attempt, at: at() })!;
      return this.settleCheck(id, verdict, read, opts, ref);
    }
    const route = checkRouteOf(step, { judgement: this.prefs?.checkJudgement !== false, ref: ref ?? null });
    if (route === 'probe' && ref) {
      // Fold first (steady-console phase 46, #694): a proof that reads a run's
      // record reads what the console reads, never a base its delta log is ahead of.
      this.foldStoredRuns(step.slug, 'check');
      const probed = await this.watchClock.probeNow(ref);
      // A proof that cannot run says nothing about the act (#374): the item is
      // never sent back on it — it goes back to where it stood, saying which
      // file is missing and where, and nothing is decided.
      if (probed.state === 'unrunnable') return this.unrunnableCheck(id, step, ref, probed.detail, opts);
      // Said in words (#368): what the proof checks and what it read — never
      // the ref, never a watch-state word.
      const said = proofWords(ref);
      const read = ServiceRecovery.readWords(probeReadWords(probed.state, probed.detail));
      // A miss is a rejection quoting what the proof read (TV-4).
      const verdict = shapeVerdict(probed.state === 'landed'
        ? { state: 'passed', note: `The proof holds: ${said}.`, read: [`${said} — ${read}`] }
        : { state: 'rejected', note: `The proof did not hold: ${said} — ${read}.`, redo: [this.redoHead(begun, said), ...this.sourceSteps(begun)], read: [`${said} — ${read}`] },
      { by: 'probe', attempt, at: at() })!;
      return this.settleCheck(id, verdict, read, opts, ref);
    }
    if (route === 'answer') {
      // A decision is proven by its answer (`answer`, phase 133) — a check of
      // one with none says what to send (TV-5).
      const verdict = shapeVerdict(step.answer
        ? { state: 'passed', note: `It was answered${step.answer.label ? `: ${step.answer.label}` : ''}.`, read: ['the answer on the item'] }
        : { state: 'needs-info', note: 'A decision is proven by its answer, and this one has none yet.', redo: ['Answer it — choose one of its options, or write a note.'], read: ['the item'] },
      { by: 'probe', attempt, at: at() })!;
      return this.settleCheck(id, verdict, verdict.state === 'passed' ? 'it was answered' : 'it has no answer', opts);
    }
    if (route === 'judgement') return this.startJudgement(id, begun, attempt, opts);
    // `attest` — and a `grant` checked by hand: the person's word, through a
    // person's door only, recorded as the owner's and UNVERIFIED (TV-6). The
    // supervisor's re-check (`byPerson: false`) and any agent's door proves
    // nothing: the item goes back to waiting, saying why.
    // Fail closed: only a press whose door is a person's — the card, the
    // errand's Done, the signed lock-screen button each carry theirs. A call
    // with no actor names no door, and no door is nobody's word.
    const door = opts.actor ? pressDoorOf(opts.actor) : null;
    const person = opts.byPerson !== false && door !== null && isPersonDoor(door, ownerDoorMode());
    if (!person) {
      const read = 'it names no proof the console can read, so only a person can say it is done';
      ledger.move(id, 'notified', { by: opts.by, verb: 'check', note: read });
      this.stepJournal(step, 'phase.human-step-checked', { landed: false, proof: ref ?? null, read, by: opts.by });
      return { ok: true, check: { landed: false, read }, step: this.stepView(id) };
    }
    const verdict = shapeVerdict({
      state: 'passed', note: route === 'attest' && step.proofType === 'judgement'
        ? 'Accepted on the person\'s word — judgement checks are switched off, so nothing read it.'
        : 'Accepted on the person\'s word — it names no proof the console can read.',
      read: [],
    }, { by: 'owner', attempt, at: at(), unverified: true })!;
    return this.settleCheck(id, verdict, 'it named no proof, and a person said it is done (unverified)', opts);
  }

  /**
   * A plan item's proof as its bullet says it NOW, when that differs from the
   * one the item was raised with (#345): `undefined` for any other item, or
   * when nothing changed. Logged `turn.proof-reread`.
   */
  private rereadProof(step: HumanStep): string | undefined {
    if (step.birth !== 'plan' || !step.proof) return undefined;
    const now = this.planWordsOf(step)?.proof;
    if (!now || now === step.proof) return undefined;
    log.info('turn.proof-reread', { slug: step.slug, phase: step.phase, stepId: step.id, from: step.proof, to: now });
    return now;
  }

  /** A plan-born item's bullet as the plan says it now — its proof, its guide (a Redo's steps). */
  private planWordsOf(step: HumanStep): PlanItemWords | undefined {
    if (step.birth !== 'plan') return undefined;
    const plan = this.store?.get(step.slug)?.plan;
    if (!plan) return undefined;
    try { return composePlanItem(step, plan, this.root?.ok ? this.root.path : undefined); } catch { return undefined; }
  }

  /** A Redo's first line: what is missing, for a decision the answer that did not take. */
  private redoHead(step: HumanStep, said: string): string {
    const title = step.title.replace(/[.\s]+$/, '');
    if (step.answer) {
      const chose = step.answer.label ? `"${step.answer.label}"` : 'your answer';
      return `Your decision (${chose}) was sent, but the console still cannot see that ${said}: follow the steps below, then send your decision again`;
    }
    return `Finish ${title}, then check again — the console checks that ${said}`;
  }

  /**
   * The steps a Redo carries (#367): the item's own guide — its plan bullet's
   * as the plan says it now, else the one it was raised with — each with its
   * command, so a returned card says how, not only that.
   */
  private sourceSteps(step: HumanStep): string[] {
    const guide = this.planWordsOf(step)?.guide ?? step.guide;
    return (guide?.steps ?? []).slice(0, 8).map((one, n) => {
      const text = String(one.text ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim();
      const code = one.code ? ` Run: ${String(one.code).replace(/[\u0000-\u001f]+/g, ' ').trim()}` : '';
      return `${n + 1}. ${text}${code}`.slice(0, 300);
    }).filter((line) => line.length > 3);
  }

  /**
   * A gate opened (#371): every open item whose proof reads that gate's row
   * (`stepGateOf`) settles as Passed — "Gate approved by … at …" — once the
   * engine reads the gate clear, through the same verdict a check writes
   * (`settleCheck`), so it resumes what waited on it exactly once. `phase:
   * null` reads every gate-bound item of the plan: its `gate-status.md`
   * changed outside the console, or the round asks. An item whose gate is
   * still shut is left as it is.
   */
  protected override async gateOpened(slug: string, phase: number | null, opts: { by: string; actor?: StartActor }): Promise<string[]> {
    const out: string[] = [];
    const ledger = this.humanStepsNow();
    for (const step of ledger.open()) {
      if (step.slug !== slug || step.state === 'upcoming' || step.state === 'checking' || step.kind === 'permission') continue;
      if (this.checksAsked.has(step.id) || this.checksInFlight.has(step.id)) continue;
      const at = stepGateOf(step)?.phase;
      if (at == null || (phase !== null && at !== phase)) continue;
      let gate: Awaited<ReturnType<ServiceRecovery['gateStatus']>> = null;
      try { gate = await this.gateStatus(slug, at); } catch { gate = null; }
      if (!gate?.clear) continue;
      const when = new Date().toISOString();
      const who = opts.by && opts.by !== 'watch' ? opts.by : null;
      const read = ServiceRecovery.readWords(`the gate on Phase ${at} reads clear${gate.detail ? ` (${gate.detail})` : ''}`);
      const verdict = shapeVerdict({
        state: 'passed', note: `Gate approved${who ? ` by ${who}` : ''} at ${when.slice(0, 16).replace('T', ' ')} UTC — the gate on Phase ${at} of ${slug} is open.`,
        read: [read],
      }, { by: 'probe', attempt: step.attempts ?? 0, at: when });
      if (!verdict) continue;
      const actor = opts.actor ?? doorActor('watch-landed', { by: 'watch', via: 'timer', origin: 'turn-round', trigger: `gate:${slug}/${at}`, guard: '!fleetHold' });
      const settled = await this.settleCheck(step.id, verdict, read, { by: who ?? 'watch', actor }, step.proof);
      if (settled.ok) {
        out.push(step.id);
        log.info('turn.gate-settled', { slug, phase: at, stepId: step.id, by: who ?? 'watch' });
      }
    }
    return out;
  }

  /**
   * A check whose proof could not run (#374): exit 126 or 127, the script it
   * names missing from the console's checkout or not executable. Not a
   * rejection — no Redo, no rejection counted towards escalation, nothing
   * resumed: the item goes back to where it stood (*Redo* when an earlier
   * check sent it back, else *To do*), its `read` naming what is missing and
   * where, and the check is journalled skipped with why.
   */
  private unrunnableCheck(
    id: string, step: HumanStep, ref: string, detail: string | undefined, opts: { by: string },
  ): StepVerbResult {
    const read = ServiceRecovery.readWords(detail || 'the proof itself cannot run');
    const root = this.root?.ok ? this.root.path : null;
    const note = `${read.charAt(0).toUpperCase()}${read.slice(1)}${root ? ` (the console runs it from ${root})` : ''}. `
      + 'Nothing was decided about the act: fix the proof, or check again once the script is on the console\'s checkout.';
    const to = step.verdict ? 'returned' : 'notified';
    const moved = this.humanStepsNow().move(id, to, { by: opts.by, verb: 'check', note });
    if ('refused' in moved) return refusedMove(moved);
    this.stepJournal(moved, 'phase.human-step-check-skipped', { attempt: moved.attempts, why: 'unrunnable', read, proof: ref });
    return { ok: true, check: { landed: false, state: 'unrunnable', read: note, ref }, step: this.stepView(id) };
  }

  /** What a proof read, as one bounded, redacted line. */
  private static readWords(text: string): string {
    return redactSecrets(text.replace(/[\u0000-\u001f]+/g, ' ')).slice(0, 280);
  }

  /**
   * A judgement outlives nothing (control-tower phase 134): an item still
   * `checking` past the checker's clock with no check of this console's in
   * flight was being read when a console stopped — it goes back to waiting,
   * saying so, rather than reading "Being checked" for ever. Nothing was
   * decided and nothing is resumed; the person checks again.
   */
  protected sweepInterruptedChecks(now = Date.now()): string[] {
    const swept: string[] = [];
    const ledger = this.humanStepsNow();
    for (const step of ledger.open()) {
      if (step.state !== 'checking' || this.checksInFlight.has(step.id)) continue;
      // A check queued behind a hold waits for as long as the hold stands: it was not being read (#434).
      if (step.checkQueued) continue;
      if (now - Date.parse(step.at) < CHECK_TIMEOUT_MS + 60_000) continue;
      const moved = ledger.move(step.id, 'notified', {
        by: 'console', verb: 'check', note: 'The check was interrupted — the console stopped while it ran. Nothing was decided; check again.',
      });
      if ('refused' in moved) continue;
      this.stepJournal(moved, 'phase.human-step-check-skipped', { attempt: moved.attempts, why: 'interrupted' });
      swept.push(step.id);
    }
    return swept;
  }

  /**
   * Start the judgement checks a hold kept waiting (steady-console phase 21, #434): each item `checking`
   * with a `checkQueued` whose plan no hold binds now, with the person's note as they sent it. Called at
   * the thaw, at a machine release and by the reminder clock (a restart in between loses nothing — the
   * queue is on the item).
   */
  protected override resumeQueuedChecks(): void {
    const ledger = this.humanStepsNow();
    for (const step of ledger.open()) {
      if (step.state !== 'checking' || !step.checkQueued) continue;
      if (this.checksInFlight.has(step.id) || this.checksAsked.has(step.id)) continue;
      if (this.fleetHoldFor(step.slug, { start: 'check' })) continue;
      const sent = [...(step.notes ?? [])].reverse().find((note) => note.attempt === step.attempts);
      const started = ledger.move(step.id, 'checking', { by: sent?.by ?? 'console', verb: 'check', queued: null });
      if ('refused' in started) continue;
      this.startJudgement(step.id, started, started.attempts, {
        by: sent?.by ?? 'console', ...(sent?.text ? { note: sent.text } : {}),
        actor: doorActor('turn-checker', { by: 'console', via: 'event', origin: 'queuedCheck' }),
      });
    }
  }

  /** Each running judgement's stop — aborted when its item settles. */
  private readonly checkAborts = new Map<string, AbortController>();

  /** An item settled while its check ran: the checking session it no longer needs is stopped. */
  protected override stepChanged(step: HumanStep): void {
    if (!isOpenStep(step)) this.checkAborts?.get(step.id)?.abort();
  }

  /** The judgements running now, by item — one at a time each; a test awaits the promise. */
  protected readonly checksInFlight = new Map<string, Promise<StepVerbResult>>();

  /** The checking session's spawn — the runner's `spawnClaude`; a test hands a scripted one. */
  protected checkerSpawn: SpawnFn = spawnClaude;

  /**
   * The checking session's host (control-tower phase 134): every seam the
   * console's own — the runner's spawn for its one process, the docs root to
   * read, the account the quota door would board, the evidence store's
   * reader, and the admission: a frozen console starts no check, and the
   * start ceiling counts each as an automatic start through its own door.
   */
  protected turnChecker(): TurnChecker {
    const actor = doorActor('turn-checker', { by: 'console', via: 'event', origin: 'checkHumanStep' });
    return new TurnChecker({
      spawn: (request) => this.checkerSpawn(request),
      root: () => (this.root?.ok ? this.root.path : null),
      account: (model) => this.accounts.pickAccount(null, model) ?? DEFAULT_ACCOUNT_ID,
      accountEnv: (id) => this.accounts.envFor(id, this.root?.ok ? [this.root.path] : []),
      admit: (slug) => {
        // `check`: a release gate's hold never binds a person's judgement answer (#434).
        const frozen = this.fleetHoldFor(slug, { start: 'check' });
        if (frozen) {
          log.info('turn.check-frozen', { slug, by: frozen.by ?? null });
          return { ok: false, why: `the console is frozen${frozen.by ? ` by ${frozen.by}` : ''} — no check is started under a freeze` };
        }
        const verdict = this.startCeiling.admit(actor);
        return verdict.ok ? { ok: true } : { ok: false, why: ceilingSentence(verdict) };
      },
      charge: (slug) => this.startCeiling.charge(actor, slug),
      spent: (usd) => this.startCeiling.spendUsd(usd),
      evidence: (ref) => readEvidence(join(INSTANCE_STATE_DIR, EVIDENCE_DIR), ref),
    });
  }

  /**
   * A `judgement` proof's check: the checking session reads the attempt's
   * submission against the proof's words. It answers the press at once —
   * `checking`, by the checker — and the verdict lands on the item when the
   * session ends (the page hears it as a `human-step` event).
   */
  private startJudgement(
    id: string, step: HumanStep, attempt: number, opts: { by: string; note?: string; actor?: StartActor; resumeVia?: 'errand' },
  ): StepVerbResult {
    // Under a hold other than a release gate's the person's answer is kept on the item and the check
    // queued — it starts by itself at the thaw or the release, never "check again" (#434). A gates
    // hold never binds a `check` start, so it answers `null` here and the check runs at once.
    const held = this.fleetHoldFor(step.slug, { start: 'check' });
    if (held) {
      const hold = fleetHoldSentence(held);
      const queued = this.humanStepsNow().move(id, 'checking', {
        by: opts.by, verb: 'check', queued: { since: new Date().toISOString(), hold },
      });
      if ('refused' in queued) return refusedMove(queued);
      log.info('turn.check-queued', { slug: step.slug, phase: step.phase, id, attempt, by: opts.by, hold });
      return {
        ok: true, check: { state: 'queued', by: 'checker', attempt, hold }, step: this.stepView(id),
      };
    }
    const model = canonicalModelId(this.prefs?.checkModel || CHECK_DEFAULTS.checkModel, loadModelsEnv(this.flags.scriptsDir))
      ?? CHECK_DEFAULTS.checkModel;
    const effort = this.prefs?.checkEffort || CHECK_DEFAULTS.checkEffort;
    this.stepJournal(step, 'phase.human-step-check-started', { attempt, model, effort, by: opts.by });
    // What the person sent that no verdict has read yet: this attempt's, and
    // any a check that could not run left unread (the newest, bounded).
    const judged = Math.max(0, ...(step.verdicts ?? []).map((verdict) => verdict.attempt));
    const evidence = (step.evidence ?? []).filter((piece) => piece.attempt > judged && piece.attempt <= attempt).slice(-CHECK_EVIDENCE_MAX);
    // The item settling (an override, a decline, I can't) stops the session it
    // no longer needs — `stepChanged` aborts it.
    const stop = new AbortController();
    this.checkAborts.set(id, stop);
    const running = (async (): Promise<StepVerbResult> => {
      let result: CheckResult;
      try {
        result = await this.turnChecker().check({
          step, attempt, ...(opts.note ? { note: opts.note } : {}), evidence, model, effort, signal: stop.signal,
        });
      } catch (error) {
        result = { ran: false, why: redactSecrets((error as Error)?.message ?? String(error)).slice(0, 200) };
      }
      const now = this.humanStepsNow().get(id);
      // The item moved on while the session read (an override, a decline):
      // its verdict answers nothing any more, and is dropped.
      if (!now || now.state !== 'checking' || now.attempts !== attempt) {
        return { ok: true, check: { state: 'superseded', attempt }, step: this.stepView(id) };
      }
      if (!result.ran || !result.verdict) {
        const why = redactSecrets(result.ran ? result.why ?? 'it produced no verdict' : result.why);
        const note = `The check could not run — ${why}. Nothing was decided; check again when you are ready.`;
        this.humanStepsNow().move(id, 'notified', { by: 'console', verb: 'check', note });
        count('turn_checks_total', ['checker', 'none']);
        if (result.ran && result.costUsd > 0) count('turn_check_usd_total', [result.model ?? model], result.costUsd);
        this.stepJournal(now, 'phase.human-step-check-skipped', {
          attempt, why, ...(result.ran ? { costUsd: result.costUsd, turns: result.turns } : {}),
        });
        return { ok: true, check: { state: 'not-run', why, attempt }, step: this.stepView(id) };
      }
      // No agent marks its own item passed: the item's words are the raising
      // session's, so a pass must rest on something the PERSON sent for it — a
      // note or a piece of evidence. With nothing sent, a "passed" is asked for.
      const sent = Boolean(opts.note?.trim()) || evidence.length > 0;
      const verdict = result.verdict.state === 'passed' && !sent
        ? shapeVerdict({
          state: 'needs-info', note: 'Nothing was sent to check against the proof, so it cannot pass on the item\'s own words.',
          redo: ['Send what shows it is done — a note, a screenshot or a file — then check again.'], read: result.verdict.read,
        }, { by: 'checker', attempt, at: result.verdict.at })!
        : result.verdict;
      const read = verdict.read.join('; ') || 'what was submitted';
      return this.settleCheck(id, verdict, read, opts, undefined, { costUsd: result.costUsd, turns: result.turns, model: result.model ?? model });
    })().finally(() => { this.checksInFlight.delete(id); this.checkAborts.delete(id); });
    this.checksInFlight.set(id, running);
    return { ok: true, check: { state: 'checking', by: 'checker', attempt }, step: this.stepView(id) };
  }

  /**
   * A verdict, written: a pass moves the item to `proven` and resumes every
   * waiter once, through the one gate, saying what was proven, by whom and what
   * the check read; a rejection or a needs-info moves it to `returned`, tells
   * the person ONCE what to redo, resumes NOTHING — and the `turnEscalateAfter`
   * rejection escalates it to the owner, once.
   */
  private async settleCheck(
    id: string, verdict: StepVerdict, read: string,
    opts: { by: string; note?: string; actor?: StartActor; resumeVia?: 'errand' }, ref?: string,
    cost?: { costUsd: number; turns: number; model: string },
  ): Promise<StepVerbResult> {
    const ledger = this.humanStepsNow();
    const step = ledger.get(id);
    if (!step) return { ok: false, status: 404, error: 'no such step' };
    // The check was taken back (*Undo*, turn-by-turn phase 5) or overtaken
    // while its proof was read: a verdict for an attempt that is no longer the
    // one being checked answers nothing, and is dropped by its attempt.
    if (this.undoneChecks.has(`${id}:${verdict.attempt}`) || (step.state === 'checking' && step.attempts !== verdict.attempt)) {
      this.stepJournal(step, 'phase.human-step-check-skipped', { attempt: verdict.attempt, why: 'superseded' });
      return { ok: true, check: { state: 'superseded', attempt: verdict.attempt }, step: this.stepView(id) };
    }
    count('turn_checks_total', [verdict.by, verdict.state]);
    if (cost && cost.costUsd > 0) count('turn_check_usd_total', [cost.model], cost.costUsd);
    const check = { landed: verdict.state === 'passed', read, state: verdict.state, by: verdict.by, attempt: verdict.attempt, ...(ref ? { ref } : {}) };
    if (verdict.state !== 'passed') {
      const rejections = (step.verdicts ?? []).filter((one) => one.state === 'rejected').length + (verdict.state === 'rejected' ? 1 : 0);
      const after = this.prefs?.turnEscalateAfter ?? CHECK_DEFAULTS.turnEscalateAfter;
      const escalate = verdict.state === 'rejected' && rejections >= after && !step.escalatedAt;
      const returned = ledger.move(id, 'returned', {
        by: opts.by, verb: 'return', note: returnedSentence(verdict), verdict, read, ...(escalate ? { escalated: true as const } : {}),
      });
      if ('refused' in returned) return refusedMove(returned);
      this.stepJournal(returned, 'phase.human-step-returned', {
        verdict: verdict.state, by: verdict.by, attempt: verdict.attempt, redo: verdict.redo.length, ...(cost ?? {}),
      });
      // Told ONCE: the returned push, or — the rejection that escalates — the
      // escalation's, which says the same and offers the three ways out.
      if (escalate) {
        this.stepJournal(returned, 'phase.human-step-escalated', { rejections, after, attempts: returned.attempts });
        this.announceHumanStep(returned, 0, humanStepEscalationPush({ ...returned, label: KIND_META[returned.kind].label }, rejections).message);
      } else {
        this.announceHumanStep(returned, 0, humanStepReturnedPush({ ...returned, label: KIND_META[returned.kind].label }, verdict).message);
      }
      return { ok: true, check, verdict, ...(escalate ? { escalated: true } : {}), step: this.stepView(id) };
    }
    const proven = ledger.move(id, 'proven', { by: opts.by, verb: 'prove', note: read, verdict });
    if ('refused' in proven) return refusedMove(proven);
    this.stepJournal(proven, 'phase.human-step-proven', { proof: ref ?? null, read, by: opts.by, verdictBy: verdict.by, attempt: verdict.attempt, ...(cost ?? {}) });
    return this.resumeAfterPass(proven, read, opts, check, verdict);
  }

  /**
   * A pass resumes whatever was waiting (control-tower phase 134): an item an
   * ERRAND is resumes the way the errand's own answer does (phase 132); one a
   * phase is parked on resumes through the declared resume (phase 133's
   * ruling); every other waiter (G7) once, each told the same proof.
   */
  private async resumeAfterPass(
    proven: HumanStep, read: string, opts: { by: string; note?: string; actor?: StartActor; resumeVia?: 'errand' },
    check: Record<string, unknown>, verdict: StepVerdict,
  ): Promise<StepVerbResult> {
    // Every other lane that met the same wall (G7, control-tower phase 130)
    // is resumed once too, on the road back (phase 133): through the one press
    // and the one resume gate, told the same proof.
    const others = () => this.roadBack(proven, 'proven', provenInstruction(proven, read, opts.by), opts,
      `${opts.by}'s check proved it`, true);
    // The supervisor's item (control-tower phase 136) parks no phase as its
    // declared step: what waited on it — its own lane included — is resumed
    // through the road back, each lane once.
    if (proven.birth === 'supervisor') {
      // A chat's raise decided nothing and holds no lane: nothing is resumed on it.
      const resumes = proven.source?.ref?.startsWith('chat:') ? []
        : await this.roadBack(proven, 'proven', provenInstruction(proven, read, opts.by), opts, `${opts.by}'s check proved it`, false, true);
      return { ok: true, check, verdict, resumes, step: this.stepView(proven.id) };
    }
    if (opts.resumeVia === 'errand' || this.errandBorne(proven)) {
      // The round's landing answers no errand where its door may not resume.
      const held = this.automaticResumeHeld(opts.actor, proven.slug);
      const press = held ? { ok: false as const, status: 409, error: held }
        : await this.resumeAnsweredErrand(proven.slug, proven.phase, opts.note ?? '',
          opts.actor ?? pressActor(asActor(opts.by, 'human-step-check')), { title: proven.title, read, asked: askedLines(proven) });
      const resumes = await others();
      return {
        ok: true, check, verdict,
        resumed: press.ok ? { launched: true } : { launched: false, why: press.error }, press, resumes, step: this.stepView(proven.id),
      };
    }
    const resumed = this.resumeProvenStep(proven, read, opts.by);
    const resumes = await others();
    return { ok: true, check, verdict, resumed, resumes, step: this.stepView(proven.id) };
  }

  /**
   * *Accept anyway* (control-tower phase 134, #211) — the ONE route that writes
   * a verdict: the owner's, `passed` and UNVERIFIED, over an item whatever its
   * proof said; it resumes every waiter exactly as a pass does. The door table
   * opens it to the owner alone (on a console with no key, a `local` press, as
   * every authority verb there) and the hook's forge guard denies it to a
   * supervised session; here an agent's door, the checker's and the console's
   * are refused once more, so no agent marks its own item passed.
   */
  async overrideHumanStep(id: string, input: Record<string, unknown>, opts: { by: string; actor?: StartActor }): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    // Only a person's door writes the owner's verdict — fail closed: no actor
    // is no door, and an agent's, the checker's and the console's are refused.
    const door = opts.actor ? pressDoorOf(opts.actor) : null;
    if (!door || !isPersonDoor(door, ownerDoorMode())) {
      return { ok: false, status: 403, error: `Accept anyway is the owner's verdict — ${door ? `the ${door} door` : 'a press with no door'} writes none.`, door };
    }
    if (bodyCarriesSecret(input)) return this.secretRefusal(step);
    const note = ServiceRecovery.words(input.note, ANSWER_NOTE_MAX);
    const verdict = shapeVerdict({
      state: 'passed', note: note ? `Accepted anyway by the owner: ${note}` : 'Accepted anyway by the owner — nothing read a proof.', read: [],
    }, { by: 'owner', attempt: step.attempts, at: new Date().toISOString(), unverified: true })!;
    const read = `accepted anyway by ${opts.by} (unverified)`;
    const proven = this.humanStepsNow().move(id, 'proven', { by: opts.by, verb: 'override', note: read, verdict });
    if ('refused' in proven) return refusedMove(proven);
    this.stepJournal(proven, 'phase.human-step-overridden', { by: opts.by, door: door ?? null, attempts: proven.attempts });
    return this.resumeAfterPass(proven, read, opts, { landed: true, read, state: 'passed', by: 'owner', attempt: step.attempts }, verdict);
  }

  /**
   * *Rewrite the guide* (control-tower phase 134) — the escalation's first way
   * out: the item is withdrawn and the session that raised it is resumed, once,
   * with every rejection side by side, told to raise a NEW version — a guide a
   * person can follow, a proof that reads what they can show.
   */
  async rewriteHumanStep(id: string, input: Record<string, unknown>, opts: { by: string; actor?: StartActor }): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    const door = opts.actor ? pressDoorOf(opts.actor) : null;
    if (!door || !isPersonDoor(door, ownerDoorMode())) {
      return { ok: false, status: 403, error: `Rewrite the guide is the owner's to ask — ${door ? `the ${door} door` : 'a press with no door'} asks none.`, door };
    }
    if (bodyCarriesSecret(input)) return this.secretRefusal(step);
    const moved = this.humanStepsNow().move(id, 'dismissed', {
      by: opts.by, verb: 'rewrite', note: `${opts.by} asked for a new version of it`,
    });
    if ('refused' in moved) return refusedMove(moved);
    this.stepJournal(moved, 'phase.human-step-rewrite', { by: opts.by, attempts: moved.attempts, verdicts: moved.verdicts?.length ?? 0 });
    const resumes = await this.roadBack(moved, 'dismissed', rewriteGuideInstruction(moved), opts, `${opts.by} asked for a new version of it`);
    return { ok: true, rewrite: { at: moved.at }, resumes, step: this.stepView(id) };
  }

  /**
   * *Undo* (turn-by-turn phase 5, §Architecture 4) — a check taken back while
   * it runs: the item goes back to where it stood, *Redo* when an earlier check
   * sent it back, else *To do*, and a judgement still reading is stopped. A
   * verdict that arrives after it is dropped by its attempt (`settleCheck`,
   * `startJudgement`), so nothing is proven or sent back on a check the person
   * took back. A settled item stays settled — undo is for `checking` only. A
   * person's press: a session or the supervisor takes back no person's check.
   */
  undoHumanStep(id: string, _input: Record<string, unknown>, opts: { by: string; actor?: StartActor }): StepVerbResult {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    // Fail closed, as Accept anyway and Rewrite do: no actor is no door, and
    // only a person's door takes a person's check back.
    const door = opts.actor ? pressDoorOf(opts.actor) : null;
    if (!door || !isPersonDoor(door, ownerDoorMode())) {
      return { ok: false, status: 403, error: `Undo takes back a person's check — ${door ? `the ${door} door` : 'a press with no door'} takes back none.`, door };
    }
    if (step.state !== 'checking') {
      return { ok: false, status: 409, error: `Only a check that is still running can be taken back — this item is ${step.state}.`, state: step.state };
    }
    const to = step.verdict ? 'returned' : 'opened';
    const moved = this.humanStepsNow().move(id, to, { by: opts.by, verb: 'undo', note: `${opts.by} took the check back` });
    if ('refused' in moved) return refusedMove(moved);
    // The attempt is spent: whatever its proof reads later is dropped (`settleCheck`).
    this.undoneChecks.add(`${id}:${moved.attempts}`);
    this.checkAborts.get(id)?.abort();
    this.stepJournal(moved, 'phase.human-step-undone', { attempt: moved.attempts, to, by: opts.by });
    return { ok: true, undo: { to, attempt: moved.attempts }, step: this.stepView(id) };
  }

  /**
   * Resume the phase a proven step parked — its OWN session, told what was
   * proven. A proof with a watch ref is offered again by the watch clock if
   * the resume cannot start now; one with none (a terminal's exit, a person's
   * word) becomes an errand saying the step is done and a Retry carries on.
   */
  private resumeProvenStep(step: HumanStep, read: string, by: string): { launched: boolean; why?: string } {
    const run = this.stepRun(step);
    if (!run) return { launched: false, why: 'no run holds this step — Retry the phase to carry on' };
    const { state, record, journal } = run;
    if (record.declared?.status !== 'needs-human' || record.declared.step?.id !== step.id) {
      return { launched: false, why: 'the phase is no longer parked on this step' };
    }
    // A step deferred at its call (measured-console phase 12, B2): the resumed
    // session's re-fired hook hands this answer to the very call that asked.
    if (record.deferred) {
      const said = step.answer === undefined || step.answer === null ? ''
        : `; the answer: ${typeof step.answer === 'string' ? step.answer : JSON.stringify(step.answer)}`;
      const answer = `${provenDetail(step, read, by)}${said}`;
      if (!this.runnerByRunId(state.id)?.answerDeferred(step.phase, answer, step.id)) {
        record.deferred = { ...record.deferred, answer, stepId: step.id };
      }
    }
    const key = record.situation?.key ?? 'blocked-declared:human-acts';
    const parsed = parseSituationKey(key);
    const driven = this.resumeOnWatchLanded(
      step.slug, state,
      { phase: step.phase, situation: { id: parsed.id, key, label: situationLabel(parsed.id, parsed.sub) } },
      record,
      { ref: step.proof ?? `human-step:${step.id}`, state: 'landed', detail: provenDetail(step, read, by) },
      journal,
      { instruction: provenInstruction(step, read, by), step: { id: step.id, kind: step.kind, by } },
    );
    if (driven?.launched) return { launched: true };
    const why = !this.flags.allowRun ? 'runs are disabled on this console (--allow-run)' : 'its resume could not start now';
    if (!step.proof) {
      this.writeStepErrand(state, journal, step,
        `The step is done — ${KIND_META[step.kind].label.toLowerCase()}: ${step.title} — but phase ${step.phase} could not be resumed: ${why}.`,
        'Retry the phase to carry on from where it parked.');
    }
    return { launched: false, why };
  }

  /**
   * Is this item one an ERRAND stands for (control-tower phase 132) rather
   * than the step its phase is parked on — so a proof resumes the phase
   * through the errand's answer, not the declared step's?
   */
  private errandBorne(step: HumanStep): boolean {
    const run = this.stepRun(step);
    if (!run) return false;
    if (run.record.declared?.status === 'needs-human' && run.record.declared.step?.id === step.id) return false;
    return Boolean(run.state.recoveries?.[String(step.phase)]?.errand);
  }

  /** The park's errand, rewritten in the step's words — once per settle. */
  private writeStepErrand(state: RunState, journal: Journal, step: HumanStep, need: string, how: string): void {
    // It names the step it settles (control-tower phase 132): an errand about
    // an item already settled is not a new item, and its push is this one.
    const errand: Errand = {
      phase: step.phase, situation: 'blocked-declared:human-acts', at: new Date().toISOString(), tried: [], need, how,
      stepId: step.id,
    };
    ((state.recoveries ??= {})[String(step.phase)] ??= { attempts: 0, lastAt: errand.at }).errand = errand;
    journal.append('phase.errand', { ...errand }, step.phase);
    // Announced as the errand it is — "Retry the phase" — never as a new item.
    this.announceErrand({ slug: step.slug, runId: state.id, phase: step.phase, errand: { ...errand, stepId: undefined }, settled: true });
    try { saveRun(state); } catch { /* the ledger is the durable fact */ }
    this.emit('run:state', { state });
  }

  /**
   * A step settled short of proven — its window closed, a person said *I can't
   * do this*, or it was withdrawn — written onto the phase it parked: its proof
   * leaves the watch (`declared.step.settled`) and the errand says what a
   * person does now. The phase stays parked; a person's Retry moves it.
   */
  private settleStepOnPhase(step: HumanStep, settled: 'expired' | 'cannot' | 'dismissed', need: string, how: string): void {
    // The item's own lane, then every other lane waiting on it (G7).
    for (const lane of [step, ...otherWaiters(step).map((w) => ({ ...step, ...w }))]) {
      const run = this.stepRun(lane);
      if (!run || run.record.declared?.step?.id !== step.id) continue;
      run.record.declared.step.settled = settled;
      this.writeStepErrand(run.state, run.journal, lane, need, how);
    }
  }

  /**
   * *Snooze* and *Hold until…* — one verb (steady-console phase 25, #561 and
   * N-27). `{minutes}`: the item is NOT YET, under Coming up, and unreminded
   * until then — an hour when unsaid, a day at most, and the answer says when
   * the ask was cut (`askedMinutes`, `minutes`, `capped`). `{until: <ref>}`:
   * held — NOT YET and never reminded until the due pass reads the ref landed
   * and releases it with ONE push; the ref is a watch ref of a hold's schemes
   * (`holdRefOf`), or a GitHub pull-request or run link taken as its `gh:`
   * ref, and anything else is a 400 that changes nothing. `{until: null}`
   * takes it back at once. A hold has no cap but the item's own window.
   */
  snoozeHumanStep(id: string, input: { minutes?: unknown; until?: unknown }, opts: { by: string }): StepVerbResult {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    // A snooze while the item is being checked keeps it `checking` (phase 134):
    // the check lands its verdict, and the reminders wait as asked.
    const to = found.step.state === 'checking' ? 'checking' : 'notified';
    if (input.until !== undefined) {
      if (input.until === null) {
        const was = found.step.heldUntil ?? null;
        const moved = this.humanStepsNow().move(id, to, { by: opts.by, verb: 'snooze', heldUntil: null });
        if ('refused' in moved) return refusedMove(moved);
        this.stepJournal(moved, 'phase.human-step-released', { ref: was, by: opts.by, pushed: false });
        return { ok: true, released: { ref: was }, sentence: 'Taken back: it is due now.', step: this.stepView(id) };
      }
      const ref = holdRefOf(input.until);
      if (!ref) {
        return {
          ok: false, status: 400,
          error: 'A hold waits on a date and time, a pull request or CI run link, or a phase — '
            + `"${String(input.until).slice(0, 80)}" is none of them, so nothing changed.`,
        };
      }
      const moved = this.humanStepsNow().move(id, to, { by: opts.by, verb: 'snooze', heldUntil: ref });
      if ('refused' in moved) return refusedMove(moved);
      const when = whenWords(ref);
      this.stepJournal(moved, 'phase.human-step-snoozed', { until: null, ref, by: opts.by });
      return {
        ok: true, held: { ref, when },
        sentence: `Held: it waits under Coming up, with no reminder, and comes back ${when}.`,
        step: this.stepView(id),
      };
    }
    const asked = Number(input.minutes);
    const askedMinutes = Number.isFinite(asked) && asked > 0 ? asked : null;
    const most = HUMAN_STEP_SNOOZE_MAX_MS / 60_000;
    const minutes = askedMinutes === null ? HUMAN_STEP_SNOOZE_DEFAULT_MS / 60_000 : Math.min(askedMinutes, most);
    const capped = askedMinutes !== null && askedMinutes > most;
    const until = new Date(Date.now() + minutes * 60_000).toISOString();
    const moved = this.humanStepsNow().move(id, to, { by: opts.by, verb: 'snooze', snoozeUntil: until });
    if ('refused' in moved) return refusedMove(moved);
    this.stepJournal(moved, 'phase.human-step-snoozed', { until, askedMinutes, minutes, capped, by: opts.by });
    const back = `Snoozed: it waits under Coming up, with no reminder, and comes back ${whenWords(`date:${until}`)}.`;
    return {
      ok: true, snoozed: { until, askedMinutes, minutes, capped },
      sentence: capped ? `${back} A snooze is at most a day, so ${askedMinutes} minutes became ${minutes}.` : back,
      step: this.stepView(id),
    };
  }

  /**
   * *I can't do this*: the step settles at once and becomes an errand carrying
   * the person's reason — never a loop, and no reminder follows it.
   */
  cannotHumanStep(id: string, input: { reason?: unknown }, opts: { by: string }): StepVerbResult {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason) return { ok: false, status: 400, error: 'say why — the errand this becomes carries your reason' };
    const moved = this.humanStepsNow().move(id, 'cannot', { by: opts.by, verb: 'cannot', note: reason });
    if ('refused' in moved) return refusedMove(moved);
    this.stepJournal(moved, 'phase.human-step-cannot', { reason: moved.note ?? null, by: opts.by });
    this.settleStepOnPhase(moved, 'cannot',
      `${opts.by} can't do this — ${KIND_META[moved.kind].label.toLowerCase()}: ${moved.title}. Their reason: ${moved.note}.`,
      'Someone who can must do it and then Retry the phase — or change the plan so the phase no longer needs it.');
    return { ok: true, step: this.stepView(id) };
  }

  /** *Dismiss*: withdraw the step. The phase's park stands, and its errand says so. */
  dismissHumanStep(id: string, input: { note?: unknown }, opts: { by: string }): StepVerbResult {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : 'withdrawn by a person';
    const moved = this.humanStepsNow().move(id, 'dismissed', { by: opts.by, verb: 'dismiss', note });
    if ('refused' in moved) return refusedMove(moved);
    this.stepJournal(moved, 'phase.human-step-dismissed', { note: moved.note ?? null, by: opts.by });
    this.settleStepOnPhase(moved, 'dismissed',
      `${opts.by} withdrew the step — ${KIND_META[moved.kind].label.toLowerCase()}: ${moved.title} (${moved.note}).`,
      'Retry the phase to board it again, or resume its session with an instruction.');
    return { ok: true, step: this.stepView(id) };
  }

  /* ------------------------------------------------------------------ *
   * The owner's moves (control-tower phase 133, #210)
   *
   * Beside check, snooze and cannot: `answer` (a decision's option, a note,
   * or both), `decline` (with a reason, where the item allows it), `ask` (a
   * question about the task) and `attach` (evidence). An answer and a decline
   * carry the owner's authority — their routes are `AUTHORITY_ROUTES` rows, so
   * an agent's door is refused at the router and a supervised session's call
   * at the hook — and each ends in the ONE road back: a resume per waiter,
   * composed by the console. A question and a piece of evidence resume
   * nothing; a question rides the raising session's next resume instead.
   * ------------------------------------------------------------------ */

  /** A person's words for a move: control characters folded, bounded. */
  private static words(raw: unknown, max: number): string {
    return typeof raw === 'string' ? raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
  }

  /**
   * *Answer*: a decision's answer — one of its options (by id, or by its exact
   * label), a note, or both. An item that names a `## Decisions` key has its
   * answer written to the plan's twin through `decisions.sh` FIRST; then the
   * item is proven by the answer (`proofType: answer` — the answer IS the
   * result) and every waiter is resumed once: "The operator answered
   * `<option>`: <note>".
   */
  async answerHumanStep(
    id: string, input: Record<string, unknown>, opts: { by: string; actor?: StartActor; handOff?: boolean },
  ): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    if (bodyCarriesSecret(input)) return this.secretRefusal(step);
    // A gate-bound item is done when its gate opens (turn-by-turn phase 5): an
    // answer or a note once proved it while the gate stayed shut.
    const gate = stepGateOf(step);
    if (gate) return { ok: false, status: 409, error: gateBoundRefusal(gate.phase) };
    const answerable = step.proofType === 'answer' || Boolean(step.options?.length) || step.kind === 'decision' || step.why === 'decision';
    if (!answerable) {
      return { ok: false, status: 409, error: "This item is not a decision — there is nothing to answer. Press I've done this — check, or I can't do this." };
    }
    const asked = ServiceRecovery.words(input.option, 120);
    const option = asked ? (step.options ?? []).find((o) => o.id === asked || o.label === asked) : undefined;
    if (asked && !option) {
      return {
        ok: false, status: 400,
        error: step.options?.length
          ? `Choose one of its options: ${step.options.map((o) => `${o.id} (${o.label})`).join(', ')}.`
          : 'This decision offers no options — answer it with a note.',
      };
    }
    const note = ServiceRecovery.words(input.note, ANSWER_NOTE_MAX);
    if (!option && !note) {
      return { ok: false, status: 400, error: step.options?.length ? 'Choose one of its options, write a note, or both.' : 'Write your answer in the note.' };
    }
    const door = opts.actor ? pressDoorOf(opts.actor) : undefined;
    // A recovery terminal's closing question (steady-console phase 25, N-22):
    // the answer is TYPED into that terminal, never a resume.
    if (step.source?.kind === TERMINAL_QUESTION_SOURCE) return this.answerTerminalQuestion(step, option, note, opts, door);
    // A run request (turn-by-turn phase 6, #286): Approve TAKES the act before
    // anything is told — a refusal leaves the item open, its sentence the answer.
    const runAct = isRunRequestOf(step);
    if (runAct && option?.id === 'approve') {
      // One answer at a time: the act is taken before the item settles, so a
      // second press racing the first would take it twice.
      if (this.runRequestsTaking.has(step.id)) return { ok: false, status: 409, error: 'This run request is being answered already.' };
      this.runRequestsTaking.add(step.id);
      try {
        const taken = await this.takeRunAct(step, runAct, note, opts);
        if (!taken.ok) return taken;
      } finally {
        this.runRequestsTaking.delete(step.id);
      }
    }
    if (step.decisionKey) {
      const written = await this.writeDecisionAnswer(step, option?.label ?? '', note, opts.by);
      if (!written.ok) return written;
    }
    const answer: StepAnswer = {
      ...(option ? { option: option.id, label: option.label } : {}),
      ...(note ? { note: redactSecrets(note) } : {}),
      at: new Date().toISOString(), by: opts.by, ...(door ? { door } : {}),
    };
    // A decision whose proof the console reads is CHECKED, not passed on the
    // press (#367, #368): the answer is written where the proof looks, when it
    // names such a place, then the proof is run — To do → Checking → Passed,
    // or Redo with the source's steps.
    if (!runAct) {
      const checked = await this.answerThenCheck(step, answer, note, opts);
      if (checked) {
        if (checked.ok && this.humanStepsNow().get(id)?.state === 'proven') await this.tellPlanDecision(step, answer, opts);
        return checked;
      }
    }
    const moved = this.humanStepsNow().move(id, 'proven', {
      by: opts.by, verb: 'answer', note: option ? `answered ${option.label}` : 'answered with a note', answer,
    });
    if ('refused' in moved) return refusedMove(moved);
    this.stepJournal(moved, 'phase.human-step-answered', {
      option: option?.id ?? null, noted: Boolean(note), by: opts.by, door: door ?? null, decisionKey: step.decisionKey ?? null,
    });
    if (runAct) {
      this.stepJournal(moved, 'run.run-request-decided', {
        act: runAct, answer: option?.id ?? null, by: opts.by, door: door ?? null,
        phases: [step.phase, ...otherWaiters(step).filter((w) => w.slug === step.slug).map((w) => w.phase)],
      });
    }
    const told = runAct && (option?.id === 'approve' || option?.id === 'deny')
      ? runRequestInstruction(runAct, option.id, opts.by, note || undefined)
      : answeredInstruction(moved, answer);
    // Kept on the phase it answers, and handed to the call it deferred (#578).
    if (!runAct) this.rememberAnswer(moved, answer, { deferredAnswer: told });
    // An approved stop stopped the run the waiters belong to: resuming them
    // would undo it. Every other answer goes back to the phases that asked.
    const resumes = runAct === 'stop' && option?.id === 'approve' ? [] : await this.roadBack(moved, 'proven', told, opts,
      `${opts.by} answered ${option ? `"${option.label}"` : 'with a note'}${note ? ` — "${note.slice(0, 200)}"` : ''}`);
    if (!runAct) await this.tellPlanDecision(step, answer, opts);
    return {
      ok: true, answered: answer, resumes,
      ...(step.decisionKey ? { decision: { key: step.decisionKey, written: true } } : {}),
      step: this.stepView(id),
    };
  }

  /** The closing words each recovery terminal's open question was raised from — the same words at a second `Stop` raise nothing. */
  private readonly terminalAsked = new Map<string, string>();

  /**
   * A recovery terminal's `Stop` (steady-console phase 25, N-22). The session
   * runs without the CLI's question tool and is told to end its turn on its
   * question; its closing words are read from its transcript's tail, and a
   * question there is ONE Decision item on Your turn, sourced to the terminal
   * (`turn/terminal-question.ts`) and answered by typing into it
   * (`answerHumanStep`). A turn that ends on no question closes the terminal's
   * open question: the session carried on without it (`turn.closed-stale`).
   */
  protected terminalQuestionAtStop(record: SessionRecord): void {
    const terminal = this.terminals.state().sessions.find((session) => session.meta?.recovery
      && session.meta.claudeSessionId === record.sessionId && !session.exited);
    const recovery = terminal?.meta?.recovery;
    if (!terminal || !recovery?.slug) return;
    const slug = recovery.slug;
    try {
      const text = lastAssistantText(record.transcript);
      const step = terminalQuestionStep(text, terminal.id);
      if (!step) {
        this.terminalAsked.delete(terminal.id);
        this.closeTerminalQuestion(terminal.id, 'the recovery session carried on — its turn ended on no question');
        return;
      }
      const said = createHash('sha256').update(text ?? '').digest('hex').slice(0, 16);
      if (this.terminalAsked.get(terminal.id) === said) return;
      const phase = recovery.phase ?? 0;
      const raised = this.raiseTurn({
        slug, phase, birth: 'console', step, ...(recovery.runId ? { runId: recovery.runId } : {}),
      });
      if (!raised || 'refused' in raised) return;
      this.terminalAsked.set(terminal.id, said);
      log.info('terminal.question-raised', {
        id: raised.id, terminal: terminal.id, slug, phase, runId: recovery.runId ?? null,
        recovery: recovery.kind, options: step.options.length, recommended: step.recommended ?? null,
      });
    } catch {
      // A transcript or a ledger that cannot be read raises nothing: the
      // terminal is still there to be answered in, and the next Stop reads again.
    }
  }

  /** Close a recovery terminal's open question — dismissed by the console, with the reason on it. */
  private closeTerminalQuestion(terminalId: string, reason: string): void {
    const ledger = this.humanStepsNow();
    for (const step of ledger.open().filter((open) => open.source?.kind === TERMINAL_QUESTION_SOURCE && open.source.ref === terminalId)) {
      const moved = ledger.move(step.id, 'dismissed', { by: 'console', verb: 'dismiss', note: `Closed — ${reason}.` });
      if ('refused' in moved) continue;
      log.info('turn.closed-stale', { id: step.id, kind: step.kind, slug: step.slug, phase: step.phase, runId: step.runId ?? null, reason });
      this.recordHandled({
        source: 'console', slug: step.slug, phase: step.phase, ...(step.runId ? { runId: step.runId } : {}),
        what: `Closed “${step.title}” — ${reason}`,
      });
    }
  }

  /**
   * Type a person's answer into the recovery terminal that asked
   * (steady-console phase 25, N-22): the chosen option's label, their note, a
   * carriage return — the session takes it as its next prompt, and the item
   * reads Passed. A terminal that has ended has nowhere to put it: 409, and the
   * item closes saying so.
   */
  private answerTerminalQuestion(
    step: HumanStep, option: { id: string; label: string } | undefined, note: string,
    opts: { by: string }, door: string | undefined,
  ): StepVerbResult {
    const terminal = step.source?.ref ?? '';
    const line = answerLine({ label: option?.label, note });
    if (!line || !this.terminals.input(terminal, line)) {
      this.closeTerminalQuestion(terminal, 'the recovery session that asked it has ended, so an answer has nowhere to go');
      return {
        ok: false, status: 409,
        error: 'The recovery session that asked this has ended — the answer has nowhere to go, so the item is closed. '
          + 'Start a new recovery from the phase if the question still stands.',
      };
    }
    const answer: StepAnswer = {
      ...(option ? { option: option.id, label: option.label } : {}),
      ...(note ? { note: redactSecrets(note) } : {}),
      at: new Date().toISOString(), by: opts.by, ...(door ? { door } : {}),
    };
    const moved = this.humanStepsNow().move(step.id, 'proven', {
      by: opts.by, verb: 'answer', note: `answered ${option ? option.label : 'with a note'} — typed into the recovery terminal`, answer,
    });
    if ('refused' in moved) return refusedMove(moved);
    this.stepJournal(moved, 'phase.human-step-answered', {
      option: option?.id ?? null, noted: Boolean(note), by: opts.by, door: door ?? null, decisionKey: step.decisionKey ?? null,
    });
    log.info('terminal.question-answered', {
      id: step.id, terminal, slug: step.slug, phase: step.phase, option: option?.id ?? null, noted: Boolean(note), by: opts.by,
    });
    return { ok: true, answered: answer, resumes: [], step: this.stepView(step.id) };
  }

  /**
   * Keep a person's answer on every phase that waits on the step
   * (steady-console phase 22, #578), so every re-board's prompt carries it
   * (`answeredStepsBlock`) — a fresh boot most of all, which used to start with
   * neither the option nor the words and ask again. `deferredAnswer`: the
   * answer is final, so the call the phase's session deferred is handed it
   * when the resumed session fires it again (`phase.deferred-resumed`
   * `answered: true`); it used to be handed only by a checked step's passing
   * proof (`resumeProvenStep`), so an answer on the card re-fired the call
   * bare and the session declared the same question once more.
   */
  private rememberAnswer(step: HumanStep, answer: StepAnswer, opts: { deferredAnswer?: string } = {}): void {
    const seen = new Set<string>();
    for (const lane of [step, ...otherWaiters(step).map((w) => ({ ...step, ...w }))]) {
      const key = `${lane.slug}#${lane.phase}#${lane.runId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const run = this.stepRun(lane);
      if (!run) continue;
      const { state, record } = run;
      rememberAnsweredStep(record, {
        id: step.id, title: step.title,
        ...(answer.option ? { option: answer.option } : {}), ...(answer.label ? { label: answer.label } : {}),
        ...(answer.note ? { note: answer.note } : {}), at: answer.at, by: answer.by ?? 'a person',
      });
      const deferred = record.deferred;
      if (opts.deferredAnswer && deferred && !deferred.answer && (!record.declared?.step?.id || record.declared.step.id === step.id)) {
        if (!this.runnerByRunId(state.id)?.answerDeferred(lane.phase, opts.deferredAnswer, step.id)) {
          record.deferred = { ...deferred, answer: opts.deferredAnswer, stepId: step.id };
        }
      }
      try { saveRun(state); } catch { /* the ledger is the durable fact; the next answer writes it again */ }
    }
  }

  /**
   * A plan's own decision, answered with words (2026-10-20). No session waits
   * on a plan-born item — its one waiter is the plan itself — so the note,
   * which is the person's word to the AI, reached nobody: it is pinned on every
   * phase the item unblocks, read into that phase's next boot prompt, behind
   * the run flag as the notes route is. In Pro the supervisor is told as well
   * (`Service`). Never for a session's own question: its waiter hears the
   * answer, note and all, when it resumes.
   */
  protected async tellPlanDecision(
    step: HumanStep, answer: StepAnswer, opts: { by: string; actor?: StartActor },
  ): Promise<{ notes: string[]; chat: string | null }> {
    const said = answer.note?.trim();
    if (step.birth !== 'plan' || !said || !this.flags.allowRun) return { notes: [], chat: null };
    const actor = opts.actor ?? pressActor(asActor(opts.by, 'human-step-answer'));
    const text = `The owner's note with their decision on “${step.title}”${answer.label ? ` (they chose ${answer.label})` : ''}: ${said}`;
    const lanes = new Map<string, { slug: string; phase?: number }>();
    for (const unblocked of step.unblocks ?? []) {
      const slug = unblocked.slug || step.slug;
      lanes.set(`${slug}#${unblocked.phase}`, { slug, phase: unblocked.phase });
    }
    if (!lanes.size) lanes.set(step.slug, { slug: step.slug });
    const notes: string[] = [];
    for (const lane of lanes.values()) {
      const noted = this.noteRun(lane.slug, { text, pinned: true, ...(lane.phase ? { phase: lane.phase } : {}) }, actor);
      if (noted.ok) notes.push(noted.note.id);
    }
    return { notes, chat: null };
  }

  /**
   * A decision answered whose proof the console can read (#367, #368) — null
   * when the item names no such proof, and the answer is the result as before.
   * The answer is written where the proof reads it (`answer-target.ts`: a
   * `grep '^<key>: answered' <file>` proof gains its line, a `test -f <file>`
   * proof its file), recorded on the item as it starts its check, and the
   * proof is run through the same check *I've done this — check* runs, so the
   * card reads Checking, then Passed — or Redo, saying what the proof read and
   * the steps from its source.
   */
  private async answerThenCheck(
    step: HumanStep, answer: StepAnswer, note: string, opts: { by: string; actor?: StartActor; handOff?: boolean },
  ): Promise<StepVerbResult | null> {
    const proof = this.rereadProof(step) ?? step.proof;
    if (!proof || !parseWatchRef(proof)) return null;
    const words = {
      ...(answer.option ? { option: answer.option } : {}),
      ...(answer.label ? { label: answer.label } : {}),
      ...(answer.note ? { note: answer.note } : {}),
      at: answer.at,
    };
    // A place the proof reads only counts when the proof would accept a line
    // this answer can say; else nothing is written and the proof decides alone.
    const found = answerTargetOf(proof);
    const target = found && answerLineFor(found, words) !== null ? found : null;
    let wrote: string | undefined;
    let madeFolder: string | undefined;
    // Why the console wrote nothing the proof reads, when a hand-off goes on without it (#692).
    let unwritten: string | undefined;
    if (target) {
      const root = this.root?.ok ? this.root.path : null;
      if (!root) return { ok: false, status: 409, error: 'No repository is open.' };
      if (!this.flags.allowWrites) {
        return {
          ok: false, status: 403,
          error: `This decision is proven by ${target.file}, which its answer is written to first — writes are disabled. Restart with --allow-writes to enable them.`,
        };
      }
      const handoffs = this.root?.ok ? (this.root.handoffsDir ?? (this.root.docsDir ? join(this.root.docsDir, 'handoffs') : join(root, 'docs', 'handoffs'))) : join(root, 'docs', 'handoffs');
      const written = writeAnswer(target, join(handoffs, step.slug), root, words);
      // Said as what it is (#660): the press was NOT saved, and which file the
      // console could not write. A hand-off goes on: the decision is the AI's,
      // and the plan's next session records it where the console may not (#692).
      if (!written.ok && !opts.handOff) {
        return {
          ok: false, status: 409,
          error: `Your decision was not saved — the console could not write ${answerFileWords(target.file)}: ${written.why}. Nothing was recorded; press it again once that is fixed.`,
        };
      }
      if (written.ok) {
        wrote = written.file;
        madeFolder = written.madeFolder;
      } else {
        unwritten = written.why;
      }
    }
    if (this.checksInFlight.has(step.id) || this.checksAsked.has(step.id)) {
      return { ok: false, status: 409, error: 'This item is being checked now — its verdict arrives on the item.', state: step.state };
    }
    // Nothing the proof reads was written (#692): read it once, and when it
    // does not hold, the decision goes to the session that can record it — the
    // plan's next — and the card waits for that session, never Redo. A session
    // already parked on the item hears the answer through its own road back.
    if (!wrote && !this.sessionWaitsOn(step)) {
      this.foldStoredRuns(step.slug, 'check');
      const probed = await this.watchClock.probeNow(proof);
      if (probed.state !== 'landed' && probed.state !== 'unrunnable') {
        const handed = await this.answerToNextSession(step, answer, proof, {
          read: ServiceRecovery.readWords(probeReadWords(probed.state, probed.detail)), note, ...(unwritten ? { unwritten } : {}),
        }, opts);
        if (handed) return handed;
      }
    }
    const recorded = this.humanStepsNow().move(step.id, 'checking', {
      by: opts.by, verb: 'answer', note: answer.label ? `answered ${answer.label}` : 'answered with a note', answer,
      ...(proof !== step.proof ? { proof } : {}),
    });
    if ('refused' in recorded) return refusedMove(recorded);
    this.stepJournal(recorded, 'phase.human-step-answered', {
      option: answer.option ?? null, noted: Boolean(note), by: opts.by, door: answer.door ?? null,
      decisionKey: step.decisionKey ?? null, checked: true, ...(wrote ? { wrote } : {}), ...(madeFolder ? { madeFolder } : {}),
    });
    // Kept on the phase now; the deferred call is handed it only once the proof passes (`resumeProvenStep`).
    this.rememberAnswer(recorded, answer);
    this.checksAsked.add(step.id);
    let checked: StepVerbResult;
    try {
      checked = await this.runCheck(step.id, recorded, { by: opts.by, ...(opts.actor ? { actor: opts.actor } : {}) });
    } finally {
      this.checksAsked.delete(step.id);
    }
    return {
      ...checked, answered: answer, ...(wrote ? { wrote } : {}),
      ...(step.decisionKey ? { decision: { key: step.decisionKey, written: true } } : {}),
    } as StepVerbResult;
  }

  /** Whether a session is parked on this item now — its own road back carries the answer to it. */
  private sessionWaitsOn(step: HumanStep): boolean {
    for (const lane of [step, ...otherWaiters(step).map((w) => ({ ...step, ...w }))]) {
      const run = this.stepRun(lane);
      if (run && !runIsOver(run.state) && run.record.declared?.step?.id === step.id) return true;
    }
    return false;
  }

  /**
   * A decision answered whose proof the console could not make hold (#692):
   * nothing it may write is what the proof reads — a line outside the plan's
   * handoffs folder, or a proof that is no line in a file. The answer goes to
   * the plan's NEXT session — a pinned note on each phase the item unblocks
   * that the board does not read done, else on its own phase — saying what was
   * chosen and the check to make pass, and the card waits for that session
   * (`heldFor`), held until its phase is done: the due pass proves it the
   * moment the proof holds, and a phase that ends without it brings the card
   * back with one push. Null when nobody can be told — the run flag is off, or
   * no phase is left to tell — and then the answer is checked as before.
   */
  private async answerToNextSession(
    step: HumanStep, answer: StepAnswer, proof: string,
    facts: { read: string; note: string; unwritten?: string }, opts: { by: string; actor?: StartActor },
  ): Promise<StepVerbResult | null> {
    if (!this.flags.allowRun) return null;
    const lanes = new Map<string, { slug: string; phase: number }>();
    for (const unblocked of step.unblocks ?? []) {
      const slug = unblocked.slug || step.slug;
      if (Number.isInteger(unblocked.phase) && unblocked.phase > 0) lanes.set(`${slug}#${unblocked.phase}`, { slug, phase: unblocked.phase });
    }
    if (!lanes.size && step.phase > 0) lanes.set(`${step.slug}#${step.phase}`, { slug: step.slug, phase: step.phase });
    const done = new Map<string, Set<number> | null>();
    const open: { slug: string; phase: number }[] = [];
    for (const lane of lanes.values()) {
      if (!done.has(lane.slug)) {
        const board = await this.board(lane.slug).catch(() => null);
        done.set(lane.slug, board && !board.error ? new Set(board.done) : null);
      }
      if (!done.get(lane.slug)?.has(lane.phase)) open.push(lane);
    }
    open.sort((a, b) => (a.slug === b.slug ? a.phase - b.phase : a.slug < b.slug ? -1 : 1));
    if (!open.length) return null;
    const chosen = answer.label ? `“${answer.label}”${answer.option ? ` (option ${answer.option})` : ''}` : 'with a note';
    const command = proof.startsWith('cmd:') ? cmdOfRef(proof.slice(4)) : '';
    const text = `A decision for you to record — “${step.title}” was answered ${chosen} by ${answer.by ?? 'a person'}`
      + `${answer.note ? `, with the note: ${answer.note}` : ''}. The console could not write it where its proof reads`
      + `${facts.unwritten ? ` (${facts.unwritten})` : ''}, so record it before you go on: make this check pass — ${proofWords(proof)}`
      + `${command ? ` (\`${command}\`)` : ''}. The item on Your turn waits for you and closes by itself once the check passes.`;
    const actor = opts.actor ?? pressActor(asActor(opts.by, 'human-step-answer'));
    const notes: string[] = [];
    const told: { slug: string; phase: number }[] = [];
    for (const lane of open) {
      const noted = this.noteRun(lane.slug, { text, pinned: true, phase: lane.phase }, actor);
      if (noted.ok) {
        notes.push(noted.note.id);
        told.push(lane);
      }
    }
    const first = told[0];
    if (!first) return null;
    const heldFor = `the next session of Phase ${first.phase}${first.slug !== step.slug ? ` of ${first.slug}` : ''}`;
    const ledger = this.humanStepsNow();
    const recorded = ledger.move(step.id, 'checking', {
      by: opts.by, verb: 'answer', note: answer.label ? `answered ${answer.label}` : 'answered with a note', answer,
      ...(proof !== step.proof ? { proof } : {}),
    });
    if ('refused' in recorded) return refusedMove(recorded);
    const heldUntil = `phase:${first.slug}/${first.phase}`;
    const held = ledger.move(step.id, 'notified', {
      by: opts.by, verb: 'snooze', heldUntil, heldFor, note: `waiting for ${heldFor} — the proof reads ${facts.read}`,
    });
    if ('refused' in held) return refusedMove(held);
    this.stepJournal(held, 'phase.human-step-answered', {
      option: answer.option ?? null, noted: Boolean(facts.note), by: opts.by, door: answer.door ?? null,
      decisionKey: step.decisionKey ?? null, checked: true,
      waitsFor: { phases: told.map((lane) => ({ slug: lane.slug, phase: lane.phase })), notes, heldUntil, read: facts.read },
    });
    this.rememberAnswer(held, answer);
    return {
      ok: true, answered: answer,
      told: { notes, to: told.map((lane) => `the next session of Phase ${lane.phase}${lane.slug !== step.slug ? ` of ${lane.slug}` : ''}`) },
      held: { ref: heldUntil, when: `waiting for ${heldFor}` },
      step: this.stepView(step.id),
    };
  }

  /**
   * A phase's run request answered (turn-by-turn phase 6, #286) — `POST
   * /api/run/:slug/run-request {phase, answer, note?}`, the ladder's errand
   * option and the CLI's `run-request`: the ONE open approval the phase waits
   * on, answered exactly as its item is (`answerHumanStep`).
   */
  async answerRunRequest(
    slug: string, body: Record<string, unknown>, opts: { by: string; actor?: StartActor },
  ): Promise<StepVerbResult> {
    const phase = Number(body.phase);
    if (!Number.isInteger(phase) || phase < 1) return { ok: false, status: 400, error: 'a phase number is required' };
    const answer = body.answer === 'approve' || body.answer === 'deny' ? body.answer : null;
    if (!answer) return { ok: false, status: 400, error: 'pass {"answer": "approve"} or {"answer": "deny"}' };
    const act = isRunAct(body.act) ? body.act : undefined;
    const run = await this.runFor(slug);
    let item = run ? this.runRequestItemOf(slug, run.id, phase, act) : undefined;
    // A request the phase declared whose item is not raised yet — the
    // supervisor reads the journal line before the park announces its errand
    // (turn-by-turn phase 11, the tower rehearsal's run-request trip) — is
    // raised now, from the run's own record, and then answered.
    if (!item && run && this.raiseRunRequest(slug, run.id, phase)) item = this.runRequestItemOf(slug, run.id, phase, act);
    if (!item) return { ok: false, status: 404, error: `Phase ${phase} of ${slug} has no open run request${act ? ` to ${act}` : ''}.` };
    return this.answerHumanStep(item.id, { option: answer, ...(body.note !== undefined ? { note: body.note } : {}) }, opts);
  }

  /** Run-request items whose act is being taken right now — one answer at a time. */
  private readonly runRequestsTaking = new Set<string>();

  /**
   * The open run-request item phase `phase` of run `runId` waits on — its own,
   * or one it joined as a waiter — for `act` when one is named (the
   * supervisor's press always names the act it decided on).
   */
  protected runRequestItemOf(slug: string, runId: string, phase: number, act?: RunAct): HumanStep | undefined {
    return this.humanStepsNow().open().find((step) => isRunRequestOf(step) && (!act || isRunRequestOf(step) === act) && step.slug === slug
      && [step, ...otherWaiters(step)].some((w) => w.slug === slug && Number(w.phase) === phase && (w.runId ?? step.runId) === runId));
  }

  /**
   * Take a run request's act (turn-by-turn phase 6) through the run verb of
   * its name — each the operator's own verb, so the run journals it as it
   * journals a press: isolate at the next boundary, hold, switch to the
   * account with the most headroom at the boundary, raise the phase's dollar
   * budget by the amount the note names, stop. A run that moved on, or a verb
   * that refuses, answers 409 with its sentence and the item stays open.
   */
  protected async takeRunAct(
    step: HumanStep, act: RunAct, note: string, opts: { by: string; actor?: StartActor },
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const actor = opts.actor ?? pressActor(asActor(opts.by, 'run-request'));
    const run = await this.runFor(step.slug);
    if (!run || run.id !== step.runId) {
      return { ok: false, status: 409, error: `The run that asked (${step.runId ?? 'unknown'}) is no longer ${step.slug}'s run — nothing to take.` };
    }
    switch (act) {
      case 'isolate': {
        if (run.checkout === 'worktree') return { ok: true };
        if (this.isolateRun(step.slug, actor.by)) return { ok: true };
        return {
          ok: false, status: 409,
          error: `${step.slug}'s run commits on the branch its shared checkout stands on, so it cannot take a checkout of its own in place — `
            + 'stop it and start it again isolated (Runs ▸ the run ▸ Start, with a checkout of its own).',
        };
      }
      case 'hold':
        return this.holdRun(step.slug, actor) ? { ok: true } : { ok: false, status: 409, error: `No run of ${step.slug} to hold.` };
      case 'switch-account': {
        const moved = this.switchAccountRun(step.slug, 'auto', actor, { when: 'boundary' });
        return moved.ok ? { ok: true } : { ok: false, status: 409, error: moved.reason ?? 'The run could not be moved to another account.' };
      }
      case 'raise-budget': {
        // Money: the note must BE the amount — "10", "$12.50" — never a number
        // read out of a sentence. The raise's own ceiling refuses a typo.
        const add = Number(/^\$?\s*(\d+(?:\.\d{1,2})?)$/.exec(note.trim())?.[1]);
        if (!Number.isFinite(add) || add <= 0) {
          return { ok: false, status: 400, error: "Write only how many dollars to add to the phase's budget in the note — for example \"10\" or \"$12.50\"." };
        }
        const raised = await this.raiseBudget(step.slug, { budget: 'phase-usd', phase: step.phase, add }, actor);
        return raised.ok ? { ok: true } : { ok: false, status: raised.status, error: raised.error };
      }
      case 'stop':
        await this.stopRun(step.slug, null, actor);
        return { ok: true };
    }
  }

  /**
   * A decision item's answer written to the plan's `## Decisions` twin
   * through `decisions.sh` — the phase's own row (the plan's for phase 0) —
   * behind `--allow-writes`, before anything else is told.
   */
  private async writeDecisionAnswer(
    step: HumanStep, label: string, note: string, by: string,
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const root = this.root?.ok ? this.root.path : null;
    if (!root) return { ok: false, status: 409, error: 'No repository is open.' };
    if (!this.flags.allowWrites) {
      return {
        ok: false, status: 403,
        error: `This decision answers the plan's ${step.decisionKey} row, which is written to its decisions table first — `
          + 'writes are disabled. Restart with --allow-writes to enable them.',
      };
    }
    const value = [label, note].filter(Boolean).join(' — ').replace(/[|\u0060]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
    let outcome;
    try {
      outcome = await runWrite(planWrite({
        action: 'decisions-answer', slug: step.slug, key: step.decisionKey, value,
        by: by.replace(/[^\w .@+-]+/g, ' ').trim().slice(0, 64) || 'operator',
        evidence: `human-step ${step.id}`, ...(step.phase > 0 ? { phase: step.phase } : {}),
      }, { root, docsDir: this.root?.docsDir }), { scriptsDir: this.flags.scriptsDir, root });
    } catch (error) {
      return { ok: false, status: 400, error: (error as Error).message };
    }
    if (!outcome.ok) {
      return { ok: false, status: 409, error: (outcome.stderr || outcome.stdout).trim().slice(0, 300) || 'decisions.sh refused the answer.' };
    }
    try { this.reread(step.slug); } catch { /* the watcher re-reads it */ }
    return { ok: true };
  }

  /**
   * *Not doing this* — a person's decline, with a reason, on an item that
   * allows it (`allowDecline`). The item settles `declined` (the console's own
   * withdrawal stays `dismissed`), and every waiter is resumed once: "The
   * operator declined: <reason>. Do not ask again; find another way inside
   * the plan or say what remains".
   */
  async declineHumanStep(
    id: string, input: Record<string, unknown>, opts: { by: string; actor?: StartActor },
  ): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    if (bodyCarriesSecret(input)) return this.secretRefusal(step);
    if (step.allowDecline !== true) {
      return {
        ok: false, status: 409,
        error: "This item does not allow declining. If you can't do it, press I can't do this and say why — it becomes an errand.",
      };
    }
    const reason = ServiceRecovery.words(input.reason, ANSWER_NOTE_MAX);
    if (!reason) return { ok: false, status: 400, error: 'Say why — the waiting session is told your reason.' };
    const moved = this.humanStepsNow().move(id, 'declined', { by: opts.by, verb: 'decline', note: reason });
    if ('refused' in moved) return refusedMove(moved);
    const door = opts.actor ? pressDoorOf(opts.actor) : undefined;
    this.stepJournal(moved, 'phase.human-step-declined', { by: opts.by, door: door ?? null });
    const said = moved.note ?? reason;
    const resumes = await this.roadBack(moved, 'declined', declinedInstruction(moved, said), opts, `${opts.by} declined it — "${said.slice(0, 200)}"`);
    return { ok: true, declined: { reason: said, at: moved.at }, resumes, step: this.stepView(id) };
  }

  /**
   * *Deny* on a permission item (control-tower phase 135, #212): the item
   * settles `declined` — a person's answer, never the console's withdrawal —
   * the card behind it, if one holds a hook or a widen rung, is answered `deny`
   * so nothing waits on it, and every waiter is resumed ONCE on the road back:
   * "Denied — do not retry; find another way inside the plan or say what
   * remains". The reason is optional: a denial needs none.
   */
  async denyHumanStep(id: string, input: Record<string, unknown>, opts: { by: string; actor?: StartActor }): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    if (step.kind !== 'permission') {
      return { ok: false, status: 409, error: `Deny answers a permission item — this is ${KIND_META[step.kind].label.toLowerCase()}: decline it, or press I can't do this.` };
    }
    if (bodyCarriesSecret(input)) return this.secretRefusal(step);
    const reason = ServiceRecovery.words(input.reason, ANSWER_NOTE_MAX);
    const moved = this.humanStepsNow().move(id, 'declined', { by: opts.by, verb: 'decline', note: reason ? `denied: ${reason}` : 'denied' });
    if ('refused' in moved) return refusedMove(moved);
    const door = opts.actor ? pressDoorOf(opts.actor) : undefined;
    this.stepJournal(moved, 'phase.human-step-declined', { by: opts.by, door: door ?? null, denied: true });
    this.settleItemCard(moved, ITEM_DENIED_REASON, opts.by);
    const resumes = await this.roadBack(moved, 'declined', deniedInstruction(moved, reason), opts,
      `${opts.by} denied it${reason ? ` — "${reason.slice(0, 200)}"` : ''}`);
    return { ok: true, denied: { ...(reason ? { reason } : {}), at: moved.at }, resumes, step: this.stepView(id) };
  }

  /**
   * *I'll do it myself* (control-tower phase 135, #212): the permission item
   * becomes the person's own act — an `operator-act` whose guide is the
   * command in both copy forms, raised through the one door for the same lane
   * and every other waiter — and the permission item is withdrawn as replaced.
   * The lane's errand names the new act, so its *I've done this* resumes the
   * session through the errand's answer, the road back's own door.
   */
  async convertHumanStep(id: string, input: Record<string, unknown>, opts: { by: string; actor?: StartActor }): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    if (step.kind !== 'permission') {
      return { ok: false, status: 409, error: `I'll do it myself turns a permission item into your own act — this is ${KIND_META[step.kind].label.toLowerCase()}.` };
    }
    if (bodyCarriesSecret(input)) return this.secretRefusal(step);
    const run = this.stepRun(step);
    const tree = run ? (run.state.workRoot ?? run.state.root ?? null) : null;
    const raise = convertedTurnInput(step, { tree });
    if (!raise) return { ok: false, status: 409, error: permissionRefusal(id, step, 'convert') };
    const moved = this.humanStepsNow().move(id, 'dismissed', { by: opts.by, verb: 'dismiss', note: `converted — ${opts.by} runs it themself` });
    if ('refused' in moved) return refusedMove(moved);
    this.settleItemCard(moved, ITEM_CONVERTED_REASON, opts.by);
    const raised = this.raiseTurn(raise);
    if (!raised || 'refused' in raised) {
      return { ok: false, status: 500, error: 'the act could not be raised — the permission item was withdrawn; Resume the phase with what you did' };
    }
    for (const waiter of otherWaiters(step)) this.humanStepsNow().addWaiter(raised.id, waiter);
    this.stepJournal(moved, 'phase.human-step-converted', { by: opts.by, into: raised.id, kind: raised.kind, from: 'permission' });
    if (run && !runIsOver(run.state)) {
      this.writeStepErrand(run.state, run.journal, raised,
        `${opts.by} runs it themself: ${raised.openCommand ?? raised.title}`,
        "Run it, then press I've done this on the item — the session resumes and is told you ran it.");
    }
    return { ok: true, converted: { from: id, into: raised.id }, step: this.stepView(raised.id) };
  }

  /**
   * *Grant* on a permission item (control-tower phase 149, #212): ONE press,
   * `{scope, rule?, reason?}`. The engine judges its risk — never refused at
   * every door; high only with the rule typed back and, on a console with an
   * owner key, only through the owner door touched inside five minutes; a
   * capability only at the machine — and applies it. The card behind the item
   * is answered allow with the item's marker: a held hook call at no cost (a
   * `call` grant is spent by that answer), the widen rung superseded, a
   * standing card's call covered by this row. The item settles `proven`
   * ("granted …"), every waiter is resumed ONCE on the road back with "The
   * operator granted …", and every OTHER open item the grant covers withdraws
   * itself (`grantApplied`).
   */
  async grantHumanStep(
    id: string, input: Record<string, unknown>,
    opts: { by: string; actor?: StartActor; door?: string | null; fresh?: boolean },
  ): Promise<StepVerbResult> {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    const permission = step.kind === 'permission' ? step.permission : undefined;
    if (!permission) {
      return {
        ok: false, status: 409,
        error: step.kind === 'permission'
          ? permissionRefusal(id, step, 'grant')
          : `Grant answers a permission item — this is ${KIND_META[step.kind].label.toLowerCase()}.`,
      };
    }
    if (bodyCarriesSecret(input)) return this.secretRefusal(step);
    const scopes: readonly string[] = permission.scopes ?? [];
    if (permission.never || !scopes.length) {
      return {
        ok: false, status: 403,
        error: `No grant is offered through any door: ${permission.never?.why ?? 'it is on the never list'}. ${permission.never?.manual ?? ''}`.trim(),
      };
    }
    const scope = typeof input.scope === 'string' ? input.scope : scopes[0]!;
    if (!scopes.includes(scope)) return { ok: false, status: 400, error: `This item offers ${scopes.join(', ')} — choose one of them.` };
    const card = permission.grant && 'approvalId' in permission.grant ? permission.grant.approvalId : null;
    const door = opts.door ?? (opts.actor ? pressDoorOf(opts.actor) : null);
    const reason = ServiceRecovery.words(input.reason, ANSWER_NOTE_MAX);
    const applied = this.grantsNow().apply({
      scope: scope as GrantScope, wall: permission.wall, tool: permission.tool ?? 'Bash', rule: grantRuleOf(permission),
      ...(permission.command ? { command: permission.command } : {}), family: permission.family ?? 'any',
      slug: step.slug, phase: step.phase, runId: step.runId ?? null, item: step.id, ...(card ? { card } : {}),
      by: opts.by, door, ...(reason ? { reason } : {}),
      typed: typeof input.rule === 'string' ? input.rule : null,
      enrolled: ownerDoorMode() === OWNER_DOOR_MODES[1],
      ...(typeof opts.fresh === 'boolean' ? { fresh: opts.fresh } : {}),
      live: this.liveRunRefs(),
    });
    if (!applied.ok) {
      const { ok: _ok, ...refused } = applied;
      return { ok: false, ...refused };
    }
    const row = applied.row;
    // The card behind the item, answered allow with the item's marker.
    let heldCall = false;
    if (card) {
      const approval = this.approvals.pending().find((one) => one.id === card);
      heldCall = Boolean(approval && !approval.standing && !approval.converted);
      try { this.decideApproval(card, 'allow', opts.by, ITEM_GRANTED_REASON); } catch { /* the grant stands; the card times out */ }
      if (heldCall) this.grantsNow().spend(row);
    }
    const moved = this.humanStepsNow().move(id, 'proven', {
      by: opts.by, verb: 'answer',
      note: `granted \`${row.rule}\` for ${GRANT_SCOPE_WORDS[row.scope]} until ${grantEndWords(row)} (grant ${row.id})`,
    });
    if ('refused' in moved) return refusedMove(moved);
    // A held hook call was answered by the card itself — that IS its road back.
    const resumes = heldCall ? [] : await this.roadBack(moved, 'proven', grantedInstruction(row), opts, `${opts.by} granted it`);
    return { ok: true, granted: this.grantsNow().get(row.id) ?? row, resumes, step: this.stepView(id) };
  }

  /** `GET /api/permissions/grants` — every grant, newest first: who, which door, the wall, the rule, the scope, the end, what it changed. */
  grantsView(): { grants: GrantRow[]; live: number } {
    const grants = this.grantsNow().list();
    return { grants, live: grants.filter((row) => row.state === 'live').length };
  }

  /**
   * Revoke one live grant (control-tower phase 149): its row says exactly what
   * it changed, and that — no more — is undone. It takes authority away, so it
   * needs no owner door.
   */
  revokeGrant(id: string, input: Record<string, unknown>, opts: { by: string }): StepVerbResult {
    const row = this.grantsNow().get(id);
    if (!row) return { ok: false, status: 404, error: `no grant ${id}` };
    if (row.state !== 'live') return { ok: false, status: 409, error: `grant ${id} is already ${row.state}` };
    const reason = ServiceRecovery.words(input.reason, ANSWER_NOTE_MAX);
    const ended = this.grantsNow().end(id, 'revoked', opts.by, reason || undefined);
    return ended ? { ok: true, grant: ended } : { ok: false, status: 409, error: `grant ${id} could not be revoked` };
  }

  /** *Revoke all* — every live grant ends, each undoing exactly what it changed. */
  revokeAllGrants(input: Record<string, unknown>, opts: { by: string }): StepVerbResult {
    const reason = ServiceRecovery.words(input.reason, ANSWER_NOTE_MAX);
    const ended = this.grantsNow().revokeAll(opts.by, reason || 'revoke all');
    return { ok: true, revoked: ended.length, grants: ended };
  }

  /**
   * A grant press priced by its OWN cell (control-tower phase 149): the door
   * check reads `riskOf(wall × family × scope)` rather than the verb's flat
   * tier — a high grant needs the owner door touched inside five minutes, a
   * low one is one press — and refuses here, with the reason, a never cell and
   * a capability asked through a paired device.
   */
  /**
   * A delegate's answer to an approval card (steady-console phase 26, N-23):
   * *Allow once* or *Deny* — never a remembered rule — on a pending card of the
   * plan its grant is, of a kind the grant's `covers` names (`card-tool`,
   * `card-verify`, `card-question`), and never on a card whose call prices
   * `high` or `never` at `call` scope, nor a standing card whose Allow strikes
   * a deny rule: those stay a person's. The grant is read live and held to its
   * delegate and expiry like a gate's; the card records the delegate (`by`)
   * and the grant (`delegation`), and the use is logged once.
   */
  async decideDelegatedApproval(
    id: string, decision: 'allow' | 'deny', by: string, reason: string | undefined, delegation: string,
    opts: { remember?: boolean; actor?: Actor; door?: PressDoor } = {},
  ): Promise<{ ok: boolean; status: number; decision?: string; error?: string }> {
    const card = this.approvals.pending().find((one) => one.id === id);
    if (!card) return { ok: false, status: 404, error: `No pending card ${id}.` };
    const cover = DELEGATION_COVER_OF_CARD[card.kind as keyof typeof DELEGATION_COVER_OF_CARD] ?? `card-${card.kind}`;
    const family = card.tool ? ruleFamilyOf({ tool: card.tool.name, rule: card.suggestedRule ?? card.tool.name }) : null;
    const tier = family ? riskOf({ wall: 'ask', family, scope: 'call' }) : null;
    const early = opts.remember ? 'a delegate answers Allow once or Deny — never a remembered rule'
      : tier === HIGH_RISK || tier === 'never' ? `this card's call prices ${tier} at call scope — a person's to answer, not a delegate's`
        : card.standing && card.suggestedRule ? 'a standing card\'s Allow strikes a deny rule — a person\'s grant, not a delegate\'s'
          : null;
    if (early) {
      this.delegationEvents().note(`refused:${card.slug}:${delegation}:${id}:${Date.now()}`, 'gate.delegation-refused', {
        slug: card.slug, id: delegation, by, door: opts.door ?? null, cover, card: id, why: early,
      });
      return { ok: false, status: 403, error: `Refused: ${early}.` };
    }
    const why = await this.delegatedRefusal(card.slug, { id: delegation, by, cover, card: id, ...(opts.door ? { door: opts.door } : {}) });
    if (why) return { ok: false, status: 403, error: `Refused: ${why}.` };
    // The card says who answered and under which grant — `decidedDoor` keeps the transport's door.
    this.approvals.update(id, (approval) => { approval.delegation = delegation; });
    const answered = this.decideApproval(id, decision, by, reason, undefined, opts.actor);
    if (answered.ok) {
      this.delegationEvents().note(`used:${card.slug}:${delegation}:card:${id}`, 'gate.delegation-used', {
        slug: card.slug, id: delegation, delegate: by, kind: card.kind, card: id, decision, door: opts.door ?? null,
      });
    }
    return { ...answered, status: answered.ok ? 200 : 404 };
  }

  pressRiskFor(reading: DoorReading, row: AuthorityRoute, path: string, body: Record<string, unknown>): { risk: string; refusal?: string } | null {
    // A card's Allow that writes a rule is a grant too: *remember* for every
    // plan on this machine is `always` (high), for this plan medium; the
    // widen card's Allow strikes a deny rule for the plan (high, or never).
    // One Allow may do both, so it is priced at the higher of the two.
    if (row.verb === 'answer-card' && body.decision === 'allow') {
      const cardId = routeIdOf(path);
      const card = cardId ? this.approvals.pending().find((one) => one.id === cardId) : undefined;
      const remember = body.remember === 'global' ? 'always' : body.remember === 'plan' ? 'plan' : null;
      const rule = typeof body.rule === 'string' && body.rule.trim() ? body.rule.trim() : card?.suggestedRule ?? null;
      const tool = card?.tool?.name ?? 'Bash';
      const priced: { rule: string; risk: string }[] = [];
      if (remember && rule) priced.push({ rule, risk: riskOf({ wall: 'ask', family: ruleFamilyOf({ tool, rule }), scope: remember }) });
      if (card?.standing && card.suggestedRule) {
        priced.push({ rule: card.suggestedRule, risk: riskOf({ wall: 'deny', family: ruleFamilyOf({ tool, rule: card.suggestedRule }), scope: 'plan' }) });
      }
      const never = priced.find((one) => one.risk === 'never');
      if (never) return { risk: 'never', refusal: `No grant is offered through any door: \`${never.rule}\` is on the never list.` };
      if (!priced.length) return null;
      return { risk: priced.reduce((top, one) => (RISK_TIERS.indexOf(one.risk as never) > RISK_TIERS.indexOf(top as never) ? one.risk : top), priced[0]!.risk) };
    }
    if (row.verb !== 'grant-step') return null;
    const id = routeIdOf(path);
    const step = id ? this.humanStepsNow().get(id) : null;
    const permission = step?.kind === 'permission' ? step.permission : undefined;
    // A grant whose item cannot be read here is priced as the highest it could be — never under-priced.
    if (!permission) return { risk: HIGH_RISK };
    const scope = typeof body.scope === 'string' ? body.scope : permission.scopes?.[0] ?? 'call';
    const risk = riskOf({ wall: permission.wall, family: permission.family ?? 'any', scope });
    if (risk === 'never') return { risk, refusal: `No grant is offered through any door: ${permission.never?.why ?? 'it is on the never list'}.` };
    if (permission.wall === 'capability' && reading.door === 'device') return { risk: 'never', refusal: CAPABILITY_DEVICE_REFUSAL };
    return { risk };
  }

  /** The runs this console drives now — what a grant's blast radius names. */
  private liveRunRefs(): { runId: string; slug: string }[] {
    return this.runStates().filter((state) => !runIsOver(state)).map((state) => ({ runId: state.id, slug: state.slug }));
  }

  /** The runs a grant reaches now: its own lane's below plan scope; the plan's live runs; every live run past it. */
  private grantReach(row: GrantRow): string[] {
    const live = this.runStates().filter((state) => !runIsOver(state));
    const ids = row.scope === 'call' || row.scope === 'phase' ? []
      : row.scope === 'plan' ? live.filter((state) => state.slug === row.slug).map((state) => state.id)
        : live.map((state) => state.id);
    if (row.runId && !ids.includes(row.runId)) ids.unshift(row.runId);
    return ids;
  }

  /** One grant line on a run's journal — through its live runner, else its own journal file. */
  private noteGrant(runId: string, row: GrantRow, event: 'policy.grant-applied' | 'policy.grant-ended', data: Record<string, unknown>): void {
    const phase = runId === row.runId ? row.phase ?? undefined : undefined;
    try {
      const runner = this.runnerByRunId(runId);
      if (runner) { runner.note(event, data, phase); return; }
      if (runId === row.runId && row.slug && this.root) Journal.for(this.root.path, row.slug, runId).append(event, data, phase);
    } catch (error) {
      log.warn(event, { id: row.id, runId, note: 'the journal line could not be written', error: String(error) });
    }
  }

  /**
   * What a grant does once applied (control-tower phase 149): journalled on
   * every run it reaches with EXACTLY what it changed, announced (`granted`),
   * the settings of those runs written again, and every OTHER open item it
   * covers withdrawn — "the AI can do this itself now" — its waiters resumed.
   */
  protected override grantApplied(row: GrantRow): void {
    const reached = this.grantReach(row);
    const data = {
      id: row.id, by: row.by, door: row.door, item: row.item, wall: row.wall, rule: row.rule, scope: row.scope,
      risk: row.risk, until: row.until, changed: row.changed, ...(row.reason ? { reason: row.reason } : {}),
      ...(row.blast ? { blast: row.blast.sentence } : {}),
    };
    for (const runId of reached) this.noteGrant(runId, row, 'policy.grant-applied', data);
    for (const runId of reached) {
      try { this.runnerByRunId(runId)?.refreshSettings?.(); } catch { /* the hook still enforces it */ }
    }
    try {
      // Opens Settings ▸ Permissions ▸ Grants AT this grant (control-tower phase 138, #215).
      this.announce('granted', grantedPush(row), {
        slug: row.slug, phase: row.phase, ...(row.runId ? { runId: row.runId } : {}), grantId: row.id,
      });
    } catch (error) {
      log.warn('policy.grant-applied', { id: row.id, note: 'the granted push could not be sent', error: String(error) });
    }
    this.withdrawCovered(row);
  }

  /** What a grant does once ended: journalled with how and why, the settings it lowered raised for the next child. */
  protected override grantEnded(row: GrantRow): void {
    const reached = this.grantReach(row);
    const data = {
      id: row.id, how: row.state, by: row.endedBy ?? null, rule: row.rule, scope: row.scope,
      ...(row.endReason ? { reason: row.endReason } : {}), undone: row.state === 'revoked' ? row.changed : [],
    };
    for (const runId of reached) this.noteGrant(runId, row, 'policy.grant-ended', data);
    for (const runId of reached) {
      try { this.runnerByRunId(runId)?.refreshSettings?.(); } catch { /* raised at the next write */ }
    }
  }

  /** Every OTHER open permission item a grant now covers withdraws itself (GE-5), its waiters resumed — the ids withdrawn. */
  private withdrawCovered(row: GrantRow, actor?: StartActor): string[] {
    const out: string[] = [];
    let ledger;
    try { ledger = this.humanStepsNow(); } catch { return out; }
    for (const other of ledger.open()) {
      if (other.id === row.item || other.kind !== 'permission' || !other.permission || other.permission.never) continue;
      if (!grantCovers(row, { slug: other.slug, phase: other.phase, runId: other.runId ?? null, permission: other.permission })) continue;
      const moved = ledger.move(other.id, 'dismissed', {
        by: 'console', verb: 'dismiss',
        note: `the AI can do this itself now — ${row.by} granted \`${row.rule}\` for ${GRANT_SCOPE_WORDS[row.scope]} (grant ${row.id})`,
      });
      if ('refused' in moved) continue;
      out.push(other.id);
      const card = other.permission.grant && 'approvalId' in other.permission.grant ? other.permission.grant.approvalId : null;
      if (card) { try { this.decideApproval(card, 'allow', row.by, ITEM_GRANTED_REASON); } catch { /* the card times out */ } }
      void this.roadBack(moved, 'dismissed', grantedInstruction(row), { by: row.by, ...(actor ? { actor } : {}) }, `${row.by} granted it`)
        .catch((error: unknown) => log.warn('policy.grant-applied', { id: row.id, item: other.id, note: 'a covered item could not resume its waiters', error: String(error) }));
    }
    return out;
  }

  /** The grants' clock (control-tower phase 149): a grant whose clock ran out, or whose phase settled, expires. */
  protected override sweepGrants(): number {
    return this.grantsNow().sweep((row) => this.grantPhaseSettled(row)).length;
  }

  /** Has the phase a lane grant was given for settled — finished, failed, or its run over? */
  protected grantPhaseSettled(row: Pick<GrantRow, 'slug' | 'phase' | 'runId'>): boolean {
    if (!row.slug || row.phase == null || !row.runId) return true;
    const run = this.stepRun({ slug: row.slug, phase: row.phase, runId: row.runId });
    if (!run) return true;
    return runIsOver(run.state) || (SETTLED_WELL as readonly string[]).includes(run.record.status) || run.record.status === 'failed';
  }

  /**
   * The card a permission item's Grant presses today — the broker's held call
   * or the widen rung's — answered `deny` when the item is settled another way,
   * so no hook and no rung waits on a card nobody will answer. Bookkeeping: it
   * never costs the press.
   */
  private settleItemCard(step: HumanStep, reason: string, by: string): void {
    const card = step.permission?.grant && 'approvalId' in step.permission.grant ? step.permission.grant.approvalId : null;
    if (!card) return;
    try { this.decideApproval(card, 'deny', by, reason); } catch { /* the item is settled; the card times out */ }
  }

  /**
   * *Ask about this*: a person's question about an open item, recorded with
   * its time. Nothing is resumed for it; the raising session is handed it in
   * its next resume ("The person asked: …") — the road back's composers carry
   * every question the item holds.
   */
  askHumanStep(id: string, input: Record<string, unknown>, opts: { by: string; actor?: StartActor }): StepVerbResult {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    if (bodyCarriesSecret(input)) return this.secretRefusal(step);
    const text = ServiceRecovery.words(input.text, QUESTION_MAX);
    if (!text) return { ok: false, status: 400, error: 'Write the question.' };
    if ((step.question?.length ?? 0) >= QUESTIONS_MAX) {
      return { ok: false, status: 409, error: `This item already holds ${QUESTIONS_MAX} questions — the raising session is handed them with its next resume.` };
    }
    const door = opts.actor ? pressDoorOf(opts.actor) : undefined;
    const question: StepQuestion = { at: new Date().toISOString(), text: redactSecrets(text), by: opts.by, ...(door ? { door } : {}) };
    const recorded = this.humanStepsNow().record(id, 'ask', { by: opts.by, question });
    if ('refused' in recorded) return refusedMove(recorded);
    this.stepJournal(recorded, 'phase.human-step-asked', { by: opts.by, door: door ?? null, chars: text.length });
    return { ok: true, asked: question, step: this.stepView(id) };
  }

  /**
   * *Attach evidence*: a note, an image or a file, screened and stored by
   * content hash outside every tree a session reads (`turn/evidence.ts`) —
   * at most `EVIDENCE_PER_ATTEMPT` pieces for the attempt it belongs to (the
   * next check). The ledger keeps its record; the journal says only its kind
   * and size; nothing is resumed and nothing is pushed.
   */
  attachHumanStepEvidence(id: string, input: Record<string, unknown>, opts: { by: string; actor?: StartActor }): StepVerbResult {
    const found = this.openStepOf(id);
    if (found.refusal) return found.refusal;
    const { step } = found;
    if ('secret' in input) return this.secretRefusal(step);
    const screened = screenEvidence(input);
    if (isEvidenceRefusal(screened)) return { ok: false, status: screened.status, error: screened.error };
    const attempt = (step.attempts ?? 0) + 1;
    const held = (step.evidence ?? []).filter((piece) => piece.attempt === attempt).length;
    if (held >= EVIDENCE_PER_ATTEMPT) {
      return { ok: false, status: 409, error: `This attempt already holds ${EVIDENCE_PER_ATTEMPT} pieces of evidence — check it, then attach to the next.` };
    }
    let stored;
    try {
      stored = storeEvidence(join(INSTANCE_STATE_DIR, EVIDENCE_DIR), screened);
    } catch (error) {
      return { ok: false, status: 500, error: `the evidence could not be stored: ${redactSecrets((error as Error)?.message ?? String(error)).slice(0, 160)}` };
    }
    const evidence: StepEvidence = {
      attempt, kind: stored.kind, ref: stored.ref, bytes: stored.bytes, mime: stored.mime,
      ...(stored.name ? { name: redactSecrets(stored.name) } : {}), at: new Date().toISOString(), by: opts.by,
    };
    const recorded = this.humanStepsNow().record(id, 'attach', { by: opts.by, evidence });
    if ('refused' in recorded) return refusedMove(recorded);
    // Its kind and size — never its bytes, its name or its hash.
    this.stepJournal(recorded, 'phase.human-step-evidence', { evidence: stored.kind, bytes: stored.bytes, attempt, by: opts.by });
    return { ok: true, attached: { ref: stored.ref, kind: stored.kind, bytes: stored.bytes, attempt }, step: this.stepView(id) };
  }

  /**
   * Why the console's OWN act may not resume a session here — or null when it
   * may, or when a person pressed. An automatic door (the round, on its clock)
   * resumes only where the watch's own landing would: a console with
   * --allow-run, and a plan the fleet does not hold. Every resume path the
   * round reaches asks this one gate (the push review: sibling-path parity).
   */
  private automaticResumeHeld(actor: StartActor | undefined, slug: string): string | null {
    if (!actor || !isAutomatic(actor)) return null;
    if (!this.flags.allowRun) return 'this console runs without --allow-run, so its own clock resumes no session';
    let hold: ReturnType<ServiceRecovery['fleetHold']> | null;
    try { hold = this.fleetHold(); } catch { hold = null; }
    return hold && (!hold.plans || hold.plans.includes(slug)) ? 'the fleet holds this plan' : null;
  }

  /**
   * The road back (control-tower phase 133, #210): ONE resume per waiter,
   * composed by the console — an answer or a decline goes through
   * `pressResume` (and so through the one resume gate, `resumeOffer` /
   * `resumePolicy`), or, for a lane whose ERRAND is the item, through the
   * errand's answer, which records it on the run first. Each lane still
   * waiting on the item is resumed once: the item's own, then every other
   * waiter (G7). A lane parked on the item as its declared step has the
   * step marked settled, so its proof leaves the watch. A lane the press
   * cannot reach gets an errand carrying what the person said.
   */
  private async roadBack(
    step: HumanStep, ending: 'proven' | 'declined' | 'dismissed', instruction: string, opts: { by: string; actor?: StartActor }, said: string,
    /** Only the OTHER waiters (G7) — the item's own lane was resumed already, by a pass's declared resume (phase 134). */
    othersOnly = false,
    /**
     * A supervisor's item (phase 136) parks no lane of its own: only a PARKED
     * lane that no other open item holds is resumed — never one waiting on a
     * clock, and never one parked on another person's item still open.
     */
    freeOnly = false,
    /**
     * What every lane BUT the item's own is told, when it must not hear the
     * item's own words (phase 136's second look: another session's title and
     * commands are never delivered to a lane that did not write them).
     */
    othersInstruction?: string,
  ): Promise<{ slug: string; phase: number; launched: boolean; why?: string }[]> {
    const actor = opts.actor ?? pressActor(asActor(opts.by,
      ending === 'declined' ? 'human-step-decline' : ending === 'dismissed' ? 'human-step-rewrite' : 'human-step-answer'));
    // A lane the console's own act may not resume gets the errand, exactly
    // as one the press could not reach (`automaticResumeHeld`).
    const out: { slug: string; phase: number; launched: boolean; why?: string }[] = [];
    const seen = new Set<string>();
    const ownKey = `${step.slug}#${step.phase}#${step.runId ?? ''}`;
    if (othersOnly) seen.add(ownKey);
    for (const lane of [step, ...otherWaiters(step).map((w) => ({ ...step, ...w }))]) {
      const key = `${lane.slug}#${lane.phase}#${lane.runId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const told = othersInstruction !== undefined && key !== ownKey ? othersInstruction : instruction;
      const run = this.stepRun(lane);
      if (!run || runIsOver(run.state)) continue;
      const { state, record, journal } = run;
      const parkedOnIt = record.declared?.step?.id === step.id;
      const errandOnIt = state.recoveries?.[String(lane.phase)]?.errand?.stepId === step.id;
      if (!parkedOnIt && !errandOnIt && record.status !== 'parked' && record.status !== 'waiting') continue;
      if (freeOnly && !parkedOnIt && !errandOnIt) {
        if (record.status !== 'parked') continue;
        const held = record.declared?.step?.id ?? state.recoveries?.[String(lane.phase)]?.errand?.stepId;
        const other = held && held !== step.id ? this.humanStepsNow().get(held) : undefined;
        if (other && isOpenStep(other)) continue;
      }
      if (parkedOnIt && record.declared?.step) {
        record.declared.step.settled = ending;
        try { saveRun(state); } catch { /* the press re-reads the run; the ledger is the durable fact */ }
      }
      const held = this.automaticResumeHeld(actor, lane.slug);
      const pressNow = () => (errandOnIt && !parkedOnIt
        ? this.resumeAnsweredErrand(lane.slug, lane.phase, '', actor, undefined, told)
        : this.pressResume(lane.slug, lane.phase, 'resume', { instruction: told, actor }));
      let press: { ok: boolean; error?: string } = held ? { ok: false, error: held } : await pressNow();
      // An answer that came while the lane that parked on it was still winding
      // down — the supervisor answers within seconds of the park — waits for
      // the lane to leave and is pressed once more, never lost to an errand
      // (turn-by-turn phase 11, the tower rehearsal's run-request trip).
      if (!press.ok && !held && this.liveRunner(lane.slug)?.laneHeld(lane.phase)) {
        for (let waited = 0; waited < ROAD_BACK_LANE_WAIT_MS && this.liveRunner(lane.slug)?.laneHeld(lane.phase); waited += 250) {
          await new Promise((resolve) => { setTimeout(resolve, 250); });
        }
        press = await pressNow();
      }
      out.push({ slug: lane.slug, phase: lane.phase, launched: press.ok, ...(press.ok ? {} : { why: press.error }) });
      if (!press.ok) {
        // A lane that must not hear the item's words is not given them here
        // either: its errand reaches its session at the next Done press.
        const named = told === instruction ? step.title : `item ${step.id}`;
        this.writeStepErrand(state, journal, lane,
          `${said} — ${KIND_META[step.kind].label.toLowerCase()}: ${named} — but phase ${lane.phase} could not be resumed: ${press.error}`,
          'Resume the phase with an instruction that carries their answer, or Retry it — the answer is on the item.');
      }
    }
    return out;
  }

  /** One due pass at a time: it awaits probes, and the clock that starts it is a minute. */
  private humanStepDueRunning = false;
  /** Per step, the earliest the due pass asks its refs again — each ref's own cadence, `cmd:` backing off. */
  private readonly humanStepDueNext = new Map<string, number>();
  /** Per step and `cmd:` ref, how often the due pass has RUN it — bounded as the watch clock bounds a phase's. */
  private readonly humanStepDueRuns = new Map<string, number>();

  /**
   * The operator-acts pass (control-tower phase 121, #182): every `upcoming`
   * step's due-when ref, and every open PLAN act's proof, asked through the
   * watch clock's one-ref probe — so a `cmd:` ref runs only where it would run
   * on the timer, and a `unit:` ref goes over the same ssh — each at its
   * scheme's own cadence, a `cmd:` one backing off as the timer's does and
   * run at most `MAX_CMD_RUNS_PER_PHASE` times. A frozen console asks nothing,
   * as the timer asks nothing. A landed due-when makes the step due: ONE push,
   * "NOW: <command>" (`dueHumanStep`); so does a REFUSED one, its refusal
   * named, because a ref that can never land would hold the act back, unseen,
   * for ever. A landed proof proves a plan act, which parks no phase and so
   * has no record for the scheduler to poll. A SESSION's act is not probed for
   * its proof here: its phase is parked on it, the scheduler polls the proof
   * from the record (`stepProofOf`), and that landing resumes the phase.
   */
  async humanStepDuePass(now = Date.now()): Promise<{ due: string[]; proven: string[]; released: string[] }> {
    const out = { due: [] as string[], proven: [] as string[], released: [] as string[] };
    if (this.humanStepDueRunning) return out;
    let hold: ReturnType<ServiceRecovery['fleetHold']> | null;
    try { hold = this.fleetHold(); } catch { hold = null; }
    if (hold && !hold.plans) return out;
    this.humanStepDueRunning = true;
    try {
      const ledger = this.humanStepsNow();
      // One board per plan per pass — the service's own, cached per revision.
      const doneOf = new Map<string, ReadonlySet<number> | null>();
      for (const step of ledger.open()) {
        if (hold?.plans?.includes(step.slug)) continue;
        // A plan act held until the phase it unblocks is next (steady-console
        // phase 23, #486): due — ONE push, its window from now — once the board
        // reads every phase it waits on done. An unreadable board decides
        // nothing; the next pass asks again.
        if (step.state === 'upcoming' && step.dueAfter?.length && !step.dueWhen) {
          if (!doneOf.has(step.slug)) {
            const board = await this.board(step.slug).catch(() => null);
            doneOf.set(step.slug, board && !board.error ? new Set(board.done) : null);
          }
          const done = doneOf.get(step.slug);
          if (done && step.dueAfter.every((phase) => done.has(phase))) {
            const due = dueHumanStep({ ledger, announce: (st) => this.announceHumanStep(st) }, step.id, { after: step.dueAfter });
            if (!('refused' in due)) {
              out.due.push(step.id);
              this.stepJournal(due, 'phase.human-step-due', { after: [...step.dueAfter], pushed: due.pushed ?? false });
            }
          }
        }
        const asks: { ref: string; why: 'due' | 'held' | 'proof' }[] = [];
        if (step.state === 'upcoming' && step.dueWhen) asks.push({ ref: step.dueWhen, why: 'due' });
        // A decision held for the session that records it (steady-console
        // phase 46, #692) is proven the moment its proof holds — asked BEFORE
        // the hold, so a session that recorded it and finished proves the
        // item rather than sending it back to the person.
        const forSession = Boolean(step.heldFor && step.heldUntil && step.proof);
        if (forSession) asks.push({ ref: step.proof!, why: 'proof' });
        // A person's hold (steady-console phase 25, N-27): released — ONE
        // push — when its ref lands, or is refused and so can never land.
        if (step.heldUntil) asks.push({ ref: step.heldUntil, why: 'held' });
        if (step.birth === 'plan' && step.proof && !forSession) asks.push({ ref: step.proof, why: 'proof' });
        if (!asks.length || now < (this.humanStepDueNext.get(step.id) ?? 0)) continue;
        let next = Infinity;
        for (const ask of asks) {
          const target = pollableRefs([ask.ref])[0];
          const runsKey = `${step.id}\n${ask.ref}`;
          const runs = this.humanStepDueRuns.get(runsKey) ?? 0;
          let answer: WatchState;
          if (target?.kind === 'cmd' && runs >= MAX_CMD_RUNS_PER_PHASE) {
            answer = { ref: ask.ref, state: 'refused', detail: `run ${MAX_CMD_RUNS_PER_PHASE} times without landing` };
          } else {
            answer = await this.watchClock.probeNow(ask.ref);
            if (target?.kind === 'cmd') this.humanStepDueRuns.set(runsKey, runs + 1);
          }
          if (target) {
            const at = nextDueFor(target, answer.state, now, runs + (target.kind === 'cmd' ? 1 : 0));
            if (at !== null) next = Math.min(next, at);
          }
          const refusedDue = (ask.why === 'due' || ask.why === 'held') && answer.state === 'refused';
          if (answer.state !== 'landed' && !refusedDue) continue;
          if (ask.why === 'held') {
            const said = refusedDue
              ? `its ref was refused${answer.detail ? ` — ${answer.detail}` : ''}, so it is back now`
              : answer.detail;
            const detail = said ? redactSecrets(said).slice(0, 280) : undefined;
            const released = releaseHumanStep({ ledger, announce: (st) => this.announceHumanStep(st) }, step.id, {
              ref: ask.ref, ...(detail ? { detail } : {}),
            });
            if (!('refused' in released)) {
              out.released.push(step.id);
              this.stepJournal(released.step, 'phase.human-step-released', {
                ref: ask.ref, detail: detail ?? null, pushed: released.pushed, by: 'watch', ...(refusedDue ? { refused: true } : {}),
              });
            }
            continue;
          }
          if (ask.why === 'proof') {
            const read = redactSecrets(`landed${answer.detail ? ` — ${answer.detail}` : ''}`).slice(0, 280);
            const proven = ledger.move(step.id, 'proven', { by: 'watch', verb: 'prove', note: read });
            if (!('refused' in proven)) {
              out.proven.push(step.id);
              this.stepJournal(proven, 'phase.human-step-proven', { proof: ask.ref, read, by: 'watch' });
            }
            break;
          }
          const detail = refusedDue
            ? `its due-when ref was refused${answer.detail ? ` — ${answer.detail}` : ''}, so it is due now`
            : answer.detail;
          const due = dueHumanStep({ ledger, announce: (st) => this.announceHumanStep(st) }, step.id, {
            ref: ask.ref, ...(detail ? { detail: redactSecrets(detail).slice(0, 280) } : {}),
          });
          if (!('refused' in due)) {
            out.due.push(step.id);
            this.stepJournal(due, 'phase.human-step-due', {
              ref: ask.ref, detail: detail ?? null, pushed: due.pushed ?? false, ...(refusedDue ? { refused: true } : {}),
            });
          }
        }
        this.humanStepDueNext.set(step.id, Math.max(now + HUMAN_STEP_CLOCK_MS, Number.isFinite(next) ? next : now + 6 * 3_600_000));
      }
    } finally {
      this.humanStepDueRunning = false;
    }
    return out;
  }

  /** The reminder clock's pass: remind what is due, expire what is past its window, withdraw the orphans. */
  protected humanStepClockTick(now = Date.now()): StepClockPass {
    this.sweepInterruptedChecks(now);
    this.resumeQueuedChecks();
    return tickHumanSteps({
      ledger: this.humanStepsNow(), now, quiet: this.reminderQuiet(),
      remind: (step, n) => {
        const pushed = this.announceHumanStep(step, n);
        this.stepJournal(step, 'phase.human-step-reminded', { n, pushed });
        return pushed;
      },
      expired: (step) => {
        this.stepJournal(step, 'phase.human-step-expired', { until: new Date(windowEndOf(step)).toISOString() });
        this.settleStepOnPhase(step, 'expired',
          `The step's window closed with nothing proven — ${KIND_META[step.kind].label.toLowerCase()}: ${step.title}.`,
          'Do it, then Retry the phase — or change the plan so the phase no longer needs it.');
      },
      // An item several lanes wait on (G7, control-tower phase 130) is withdrawn
      // only once EVERY lane would withdraw it — one closed phase never takes
      // the turn away from another still parked on it.
      withdrawn: (step) => {
        const why = [step, ...otherWaiters(step).map((lane) => ({ ...step, ...lane }))]
          .map((lane) => this.withdrawnLaneOf(lane, now));
        return why.every(Boolean) ? why[0]! : null;
      },
    });
  }

  /** Why ONE lane of a step no longer needs it, or null while it still does. */
  private withdrawnLaneOf(step: HumanStep, now: number): string | null {
    // The launch door asks before any run exists (control-tower phase 44),
    // so a plan step names none: its phase's handoff reading `complete`
    // is what says the turn is no longer needed.
    if (step.birth === 'plan' && this.handoffComplete(step.slug, step.phase)) return 'the phase closed';
    const run = this.stepRun(step);
    if (!run) return null;
    if (run.record.status === 'done' || run.record.status === 'skipped') return 'the phase closed';
    if (run.record.declared?.step?.id === step.id) return null;
    const aged = now - Date.parse(step.declaredAt) > STEP_WITHDRAW_GRACE_MS;
    // A converted suspicion was raised for the session waiting on its
    // link: once that lane is not running, the session it served is gone.
    // An item a source raised for its phase — an errand's, a preflight's, the
    // relay's (control-tower phase 132) — stands until its phase closes.
    if (step.birth === 'console' && (!step.source || step.source.kind === 'console' || step.source.kind === 'stall')) {
      return aged && run.record.status !== 'running' ? 'the session it was raised for is no longer running' : null;
    }
    // A session's DECISION its phase moved past (#290, turn-by-turn phase 7):
    // a new attempt began after it was declared and no longer declares it —
    // the supervisor applied one of its options and resumed the phase, or a
    // person Retried. That act settled it; it closes, saying so, and is never
    // answered a second time (an answer would resume the phase again).
    if (step.birth === 'session' && step.kind === 'decision') {
      const attempt = run.record.attemptStartedAt ?? run.record.startedAt;
      if (attempt && Date.parse(attempt) > Date.parse(step.declaredAt)) {
        return `settled by the act that resumed phase ${step.phase} at ${attempt} — the phase moved past it`;
      }
    }
    // Nothing else is withdrawn while its phase is open (control-tower phase
    // 132, #209): a phase resumed PAST a step — the person answered its errand,
    // or Retried — is not a step nobody needs. A step the person did is proven
    // by its check; one still undone stands until its window closes or the
    // phase does, and is never written down as dismissed.
    return null;
  }

  /* ------------------------------------------------------------------ *
   * The round's own passes (control-tower phase 136, #213)
   * ------------------------------------------------------------------ */

  /**
   * What the AI can now do is withdrawn (§Architecture 19 "each round asks the
   * same of every open item"): an open permission item a LIVE grant covers —
   * a grant made after the item, or one the item met before its own Grant was
   * pressed — is withdrawn and its waiters resumed, exactly as at the grant
   * (GE-5); and a supervisor's item about another item goes once that item has
   * settled — there is nothing left for it to ask.
   */
  protected turnCoveredPass(): string[] {
    const out: string[] = [];
    let live: GrantRow[] = [];
    try { live = this.grantsNow().live(); } catch { live = []; }
    // A grant the round finds covering an item is the console's act on its
    // clock — the person pressed the grant, not this resume.
    for (const row of live) {
      out.push(...this.withdrawCovered(row, doorActor('wait-clock', {
        by: row.by, via: 'timer', origin: 'turn-round', trigger: `grant:${row.id}`, guard: '!fleetHold,allowRun',
      })));
    }
    let ledger;
    try { ledger = this.humanStepsNow(); } catch { return out; }
    for (const step of ledger.open()) {
      const about = step.birth === 'supervisor' && step.source?.ref ? /^turn-[a-z-]+:turn:([^:]+):/.exec(step.source.ref)?.[1] : undefined;
      if (!about) continue;
      const subject = ledger.get(about);
      if (subject && isOpenStep(subject)) continue;
      const moved = ledger.move(step.id, 'dismissed', {
        by: 'console', verb: 'dismiss', note: `the item it was about is settled${subject ? ` — ${subject.state}` : ''}; nothing is left to do`,
      });
      if (!('refused' in moved)) out.push(step.id);
    }
    return out;
  }

  /**
   * The stale pass (turn-by-turn phase 7, `turn/stale.ts`): every open item
   * whose run was superseded, resolved or finished, whose phase the board reads
   * done, or whose errand is gone closes — dismissed by the console, with its
   * reason on the item, a row under *Handled by the AI* and `turn.closed-stale`
   * — and a world act on a superseded run moves to the successor's lane
   * (`turn.moved-to-successor`), still open. One board read and one run list
   * per plan per pass; a plan held by the fleet is left alone, and a frozen
   * console moves nothing.
   */
  protected async turnStalePass(now = Date.now()): Promise<{ closed: string[]; moved: string[] }> {
    const out = { closed: [] as string[], moved: [] as string[] };
    if (!this.root?.ok) return out;
    let hold: ReturnType<ServiceRecovery['fleetHold']> | null;
    try { hold = this.fleetHold(); } catch { hold = null; }
    if (hold && !hold.plans) return out;
    let ledger;
    try { ledger = this.humanStepsNow(); } catch { return out; }
    const open = ledger.open().filter((step) => !hold?.plans?.includes(step.slug));
    if (!open.length) return out;
    const root = this.root.path;
    const live = this.liveRunIds();
    const boards = new Map<string, Readonly<Record<number, string>> | null>();
    for (const slug of new Set(open.flatMap((step) => [step.slug, ...step.waiters.map((w) => w.slug)]))) {
      try {
        const read = await this.board(slug);
        boards.set(slug, read.error ? null : read.states);
      } catch { boards.set(slug, null); }
    }
    const runLists = new Map<string, RunState[]>();
    const runsOf = (slug: string) => {
      if (!runLists.has(slug)) {
        let runs: RunState[] = [];
        try { runs = listRuns(root, slug, live); } catch { runs = []; }
        runLists.set(slug, runs);
      }
      return runLists.get(slug)!;
    };
    const actions = stalePass(open, {
      run: (slug, runId) => runsOf(slug).find((run) => run.id === runId) ?? null,
      runs: runsOf,
      board: (slug) => boards.get(slug) ?? null,
      live,
      errandStands: (run, phase, situation) => (run.recoveries?.[phase]?.errand?.situation === situation)
        || (run.errand?.phase === phase && run.errand.situation === situation),
      mcpNotUsed: (id) => this.mcp.isNotUsed(id),
      now, graceMs: STEP_WITHDRAW_GRACE_MS,
    });
    for (const action of actions) {
      const step = ledger.get(action.id);
      if (!step) continue;
      if ('close' in action) {
        const moved = ledger.move(step.id, 'dismissed', {
          by: 'console', verb: 'dismiss', note: `Closed — nobody needs it any more: ${action.close}.`,
        });
        if ('refused' in moved) continue;
        out.closed.push(step.id);
        log.info('turn.closed-stale', { id: step.id, kind: step.kind, slug: step.slug, phase: step.phase, runId: step.runId ?? null, reason: action.close });
        this.recordHandled({
          source: 'console', slug: step.slug, phase: step.phase, ...(step.runId ? { runId: step.runId } : {}),
          what: `Closed “${step.title}” — nobody needs it any more: ${action.close}`,
        });
        continue;
      }
      let moved = false;
      for (const lane of action.move) {
        const after = ledger.relane(step.id, { slug: step.slug, phase: lane.phase, from: lane.from, to: lane.to });
        if (!('refused' in after)) moved = true;
      }
      if (!moved) continue;
      out.moved.push(step.id);
      const to = action.move.map((lane) => lane.to).filter((id, i, all) => all.indexOf(id) === i);
      log.info('turn.moved-to-successor', { id: step.id, kind: step.kind, slug: step.slug, lanes: action.move, reason: action.reason });
      this.recordHandled({
        source: 'console', slug: step.slug, phase: step.phase, runId: to[0],
        what: `Moved “${step.title}” to run ${to.join(', ')} — it is still owed: ${action.reason}`,
      });
    }
    return out;
  }

  /**
   * An item returned `turnEscalateAfter` times that never escalated — the
   * preference lowered after its rejections — escalates ONCE: back to the
   * person's turn with the escalation's words and its one push.
   */
  protected turnEscalatePass(): string[] {
    const out: string[] = [];
    const after = this.prefs?.turnEscalateAfter ?? CHECK_DEFAULTS.turnEscalateAfter;
    let ledger;
    try { ledger = this.humanStepsNow(); } catch { return out; }
    for (const step of ledger.open()) {
      if (step.state !== 'returned' || step.escalatedAt) continue;
      const rejections = (step.verdicts ?? []).filter((one) => one.state === 'rejected').length;
      if (rejections < after) continue;
      const moved = ledger.move(step.id, 'notified', {
        by: 'console', verb: 'notify', escalated: true,
        note: `Stuck after ${rejections} checks — rewrite the guide, say you can't, or accept it anyway; every attempt is on the item.`,
      });
      if ('refused' in moved) continue;
      out.push(step.id);
      this.stepJournal(moved, 'phase.human-step-escalated', { rejections, after, attempts: moved.attempts, by: 'round' });
      this.announceHumanStep(moved, 0, humanStepEscalationPush({ ...moved, label: KIND_META[moved.kind].label }, rejections).message);
    }
    return out;
  }

  /** Per item, the earliest the round reads its proof again — each ref's own cadence. */
  private readonly turnProofNext = new Map<string, number>();

  /**
   * Open proofs re-read on their back-off (§Architecture 19): an item the
   * CONSOLE or the SUPERVISOR raised with a proof — a watch ref, or
   * `credential:<id>` — is read again through the watch clock's one-ref probe
   * at its scheme's own cadence; a landed proof proves it exactly as a check's
   * probe does (`settleCheck`, `by: watch`) and resumes what waited. A plan
   * act's proof is the due pass's; a session's is the scheduler's, from the
   * record of the phase parked on it. A miss says nothing to the person — it
   * is read again later. A frozen console reads nothing.
   *
   * The round READS and never RUNS (the push review of b5542fdd): a `cmd:` or
   * `unit:` proof is never asked here, whatever raised the item — the console's
   * own births name `credential:` proofs, and a supervisor's names one the
   * console reads (a date, a phase, a pull request). And what a landed proof
   * resumes is the CONSOLE's act, pressed through its own door
   * (`watch-landed`, on its clock) — never the operator's, which only a
   * person's press may use.
   */
  protected async turnProofPass(now = Date.now()): Promise<string[]> {
    const out: string[] = [];
    let hold: ReturnType<ServiceRecovery['fleetHold']> | null;
    try { hold = this.fleetHold(); } catch { hold = null; }
    if (hold && !hold.plans) return out;
    const ledger = this.humanStepsNow();
    for (const step of ledger.open()) {
      if ((step.birth !== 'console' && step.birth !== 'supervisor') || !step.proof) continue;
      if (step.state === 'upcoming' || step.state === 'checking' || hold?.plans?.includes(step.slug)) continue;
      if (now < (this.turnProofNext.get(step.id) ?? 0)) continue;
      const ref = step.proof;
      const target = pollableRefs([ref])[0];
      if (/^(cmd|unit):/i.test(ref.trim()) || target?.kind === 'cmd' || target?.kind === 'unit') continue;
      let answer: WatchState;
      try { answer = await this.watchClock.probeNow(ref); } catch { continue; }
      const due = target ? nextDueFor(target, answer.state, now, 0) : null;
      this.turnProofNext.set(step.id, Math.max(now + HUMAN_STEP_CLOCK_MS, due ?? now + 5 * 60_000));
      if (answer.state !== 'landed') continue;
      const said = proofWords(ref);
      const read = ServiceRecovery.readWords(probeReadWords('landed', answer.detail));
      const verdict = shapeVerdict(
        { state: 'passed', note: `The proof holds: ${said}.`, read: [`${said} — ${read}`] },
        { by: 'probe', attempt: step.attempts ?? 0, at: new Date(now).toISOString() },
      );
      if (!verdict) continue;
      const actor = doorActor('watch-landed', { by: 'watch', via: 'timer', origin: 'turn-round', trigger: ref, guard: '!fleetHold' });
      const settled = await this.settleCheck(step.id, verdict, read, { by: 'watch', actor }, ref);
      if (settled.ok) out.push(step.id);
    }
    // A gate-bound item (#371), whatever its birth or its proof's scheme,
    // settles the round its gate reads clear — however the gate was opened.
    const gated = new Set(ledger.open()
      .filter((step) => step.state !== 'upcoming' && stepGateOf(step)?.phase != null && !hold?.plans?.includes(step.slug))
      .map((step) => step.slug));
    for (const slug of gated) out.push(...await this.gateOpened(slug, null, { by: 'watch' }));
    return out;
  }

  /**
   * `GET /api/turn/:id` — one item explained (control-tower phase 136): what
   * it asks, its guide, its proof, its attempts and verdicts, and why it is a
   * person's — the words of its reason, and whether that reason was declared
   * or inferred. A read; the chat's `turn-explain` calls it.
   */
  turnExplain(id: string): { ok: true; item: Record<string, unknown> } | { ok: false; status: number; error: string } {
    let step: HumanStep | null = null;
    try { step = this.humanStepsNow().get(id) ?? null; } catch { step = null; }
    if (!step) return { ok: false, status: 404, error: 'no such item' };
    return {
      ok: true,
      item: {
        id: step.id, kind: step.kind, title: step.title, state: step.state, birth: step.birth, slug: step.slug, phase: step.phase,
        why: step.why, whySource: step.whySource,
        // The sentence alone (#332): the inspector's row labels it, so the label is not said again.
        whyPerson: whyPersonWords(step.why),
        ...(step.guide ? { guide: step.guide, commands: guideCommands(step.guide) } : {}),
        ...(step.lines?.length ? { lines: step.lines } : {}),
        proofType: step.proofType, ...(step.proof ? { proof: step.proof } : {}), ...(step.proofWords ? { proofWords: step.proofWords } : {}),
        attempts: step.attempts ?? 0, verdicts: step.verdicts ?? [], ...(step.escalatedAt ? { escalatedAt: step.escalatedAt } : {}),
        waiters: step.waiters, declaredAt: step.declaredAt, at: step.at,
        ...(step.source ? { source: step.source } : {}), ...(step.note ? { note: step.note } : {}),
      },
    };
  }


  /** Does the plan's handoff for this phase read `complete` — the store's own read, no engine call. */
  private handoffComplete(slug: string, phase: number): boolean {
    try {
      return (this.store?.get(slug)?.handoffs ?? []).some((handoff) => handoff.phase === phase && handoff.status === 'complete');
    } catch {
      return false;
    }
  }

  /** A human step's embedded terminal exited: its exit is checked as the step's proof. */
  protected async humanStepTerminalExited(id: string, code: number): Promise<void> {
    const step = this.humanStepsNow().get(id);
    if (!step || !isOpenStep(step)) return;
    await this.checkHumanStep(id, { by: 'terminal', terminalExit: code });
  }

  /**
   * A watched ref landed — the scheduler's one call into the healer.
   *
   * The probing that used to live here is gone: `watch-scheduler.ts` owns the
   * clock, the rotation, the per-ref dedupe and `record.watchState`. What is
   * left is the judgement, which was always the part that belonged with the
   * ladder — whether this landing may resume a session, and how many times.
   */
  protected async onWatchLanded(
    slug: string, state: RunState, phase: number, landed: WatchState,
  ): Promise<WatchLandingOutcome> {
    const record = state.phases[String(phase)];
    if (!record) return 'done';
    // Only a phase that is actually WAITING on this is resumed. The scheduler
    // reports the world without opinions about it; a ref that lands under a
    // phase whose session has since moved on is news for the journal and
    // nothing more — and `done` retires the row, because nothing is waiting.
    const declared = record.declared;
    if (!declared || !['needs-human', 'waiting-external', 'blocked'].includes(declared.status)) return 'done';
    // A `lock:` ref the CONSOLE put around this phase — derived from a stale
    // `waitingOn`, or minted — is not what the declaration waits on, so its
    // landing resumes nothing and can never become an errand (control-tower
    // phase 6, #15 ask 3). Measured: four of them landed around one parked
    // phase and each wrote the phase another errand line.
    if (consoleLockRef(record, landed.ref)) return 'done';
    // A pause a person pressed on a run no loop drives, stored on it
    // (steady-console phase 45, #646), is lifted by their Resume, never by a
    // landing: the row stays landed — the Resume asks every ref again before it
    // relaunches — and is offered again on the next pass, so nothing is lost
    // and nothing boards under the pause. A live loop's own `pausing` is its
    // drain's to settle, as before.
    if (state.pause && !this.liveRunner(slug)) return 'deferred';
    // On a LIVE run a phase no longer parked on its declaration — failed,
    // interrupted, gated, finished — has nothing a landing could resume in
    // this run; the row retires rather than being offered every minute. A
    // FAILED one still holding the declaration this ref answers is said, not
    // retired in silence (control-tower phase 87, #126): see `landedOnFailed`.
    const live = this.liveRunner(slug)?.current();
    const liveStatus = live && live.id === state.id ? live.phases[String(phase)]?.status : undefined;
    if (liveStatus && !['waiting', 'parked', 'pending', 'queued'].includes(liveStatus)) {
      if (liveStatus === 'failed') this.landedOnFailed(slug, live!, phase, landed);
      return 'done';
    }
    if (!this.root?.ok) return 'deferred';
    const key = record.situation?.key ?? 'blocked-declared:external';
    const parsed = parseSituationKey(key);
    const journal = Journal.for(this.root.path, slug, state.id);
    // A person's turn (control-tower phase 43): the ref that landed is an open
    // human step's PROOF. The step is proven — once; a re-offer finds it proven
    // already — and the session is resumed told what was proven, not that
    // "external work" landed.
    const onStep = record.declared?.step;
    if (onStep?.proof === landed.ref && !onStep.settled) {
      const ledger = this.humanStepsNow();
      let step = ledger.get(onStep.id);
      if (step && isOpenStep(step)) {
        const read = redactSecrets(`landed${landed.detail ? ` — ${landed.detail}` : ''}`).slice(0, 280);
        const proven = ledger.move(step.id, 'proven', { by: 'watch', verb: 'prove', note: read });
        if (!('refused' in proven)) {
          step = proven;
          journal.append('phase.human-step-proven', { stepId: step.id, kind: step.kind, proof: landed.ref, read, by: 'watch' }, phase);
        }
      }
      if (step?.state === 'proven') {
        const by = step.provenBy ?? 'watch';
        const drove = this.resumeOnWatchLanded(
          slug, state,
          { phase, situation: { id: parsed.id, key, label: situationLabel(parsed.id, parsed.sub) } },
          record, { ...landed, detail: provenDetail(step, step.read, by) }, journal,
          { instruction: provenInstruction(step, step.read, by), step: { id: step.id, kind: step.kind, by } },
        );
        return drove?.launched ? 'resumed' : 'deferred';
      }
    }
    const driven = this.resumeOnWatchLanded(
      slug, state,
      { phase, situation: { id: parsed.id, key, label: situationLabel(parsed.id, parsed.sub) } },
      record, landed, journal,
    );
    // A report, not a receipt. `launched` here means exactly "a delivery drive
    // was started" — nothing about it may gate the offer, because at this
    // moment nobody can know whether a session will exist (QA round 3, H1:
    // `recoverPhase` can resolve without launching, and a receipt signed now
    // gated a landing for ever). The hold lives where the knowledge lives —
    // `watchResumeInFlight` while the drive settles, the record's own status
    // while a session runs — and the drive's settlement un-charges a delivery
    // that launched nothing. Every non-drive answer — a freeze, `--allow-run`
    // off, the over-cap errand, a drive already in flight — is a DEFERRAL:
    // nothing spent, asked again (QA round 2, G1).
    return driven?.launched ? 'resumed' : 'deferred';
  }

  /**
   * A watched ref LANDED on a phase this live run reads `failed`
   * (control-tower phase 87, #126) — a declared block the old build settled
   * `failed` instead of parking it, or a park a person's Stop ended. Nothing in
   * the run resumes a failed phase by itself, and #126 measured the landing
   * retired in silence: P50 and P41 sat `failed` for hours behind watches that
   * had landed, and nothing on the card said a Retry was all it took. Now the
   * landing is journalled (`resumed: false`) and becomes ONE errand per
   * declaration naming it and the press that acts on it; the caller answers
   * `done`, which the scheduler keeps on the record, so it is never re-offered.
   */
  private landedOnFailed(slug: string, state: RunState, phase: number, landed: WatchState): void {
    const record = state.phases[String(phase)];
    if (!record || !this.root?.ok) return;
    const journal = Journal.for(this.root.path, slug, state.id);
    const journalled = record.watchLandedJournalledFor ?? [];
    if (!journalled.includes(landed.ref)) {
      record.watchLandedJournalledFor = [...journalled, landed.ref];
      journal.append('phase.watch-landed', {
        ref: landed.ref, detail: landed.detail ?? null, resumed: false, why: 'the phase reads failed',
      }, phase);
    }
    const key = record.situation?.key ?? 'blocked-declared:external';
    const what = `${landed.ref} landed${landed.detail ? ` (${landed.detail})` : ''}`;
    this.landingErrand(slug, state, record, { phase, situation: { id: parseSituationKey(key).id, key } }, landed,
      `${what}, but phase ${phase} reads failed, and nothing in this run resumes a failed phase by itself.`,
      journal,
      'Press Retry to board it again now that what it waited on has landed — or resume its session with an instruction.');
  }

  /**
   * The declared resume: the external thing the session parked on has landed,
   * so its OWN session continues — the rung table's `poll-park` promise, made
   * real. No rung is accounted: this is not a remedy for a failure, it is the
   * plan the session itself declared, and charging it against the ladder's
   * three would exhaust a phase for waiting well.
   */
  private resumeOnWatchLanded(
    slug: string, state: RunState,
    // Only the three fields this path reads, not a whole `Situation`. It is
    // now called from the watch scheduler, which has a record and a stored
    // situation KEY and no reason to reconstruct a classification around them.
    c: { phase: number; situation: { id: string; key: string; label: string } },
    record: RunPhaseRecord, landed: WatchState, journal: Journal,
    // A proven human step (control-tower phase 43) resumes through this same
    // path, with its own words and the step on the landing.
    opts: { instruction?: string; step?: { id: string; kind: string; by: string } } = {},
  ): AutoRecoverResult | null {
    const frozen = this.fleetHoldFor(slug);
    if (frozen) {
      log.info('run.watch-landed-frozen', { slug, phase: c.phase, ref: landed.ref, by: frozen.by });
      return null;
    }
    if (!this.flags.allowRun) return null;
    // One drive per phase at a time. A second ref of the same phase landing in
    // the same pass must not start a second recovery under the first — it
    // would only reject on the busy guard and buy a rollback. Deferred: the
    // landing is offered again once the drive in flight has settled.
    const driveKey = `${slug}#${c.phase}`;
    if (this.watchDrives.has(driveKey)) return null;
    // A run whose loop is LIVE is written through its own objects — the
    // watch clock usually hands us exactly those (`watchableRuns`), and a copy
    // read from disk a moment before the loop started would have its writes
    // overwritten by the loop's next save. The landing then goes to that
    // loop's own lanes (`landWatch`, below), never to `recoverPhase`.
    const liveLane = this.liveRunner(slug);
    const liveState = liveLane?.current();
    if (liveLane && liveState?.id === state.id && liveState !== state) {
      state = liveState;
      record = liveState.phases[String(c.phase)] ?? record;
    }
    // Once per LANDING, not once per delivery. The landing is re-offered until
    // a resume actually starts, so a line written here unconditionally appeared
    // four times for one event — three of them saying the world had landed
    // again when nothing had changed but the console's own willingness to act
    // (QA round 2, G6). `watchLandedJournalledFor` is the stamp, and it is
    // cleared with the rest of the watch bookkeeping. A SET, per ref (RCV-8):
    // as one string, two refs landing on one phase overwrote each other's stamp
    // on alternate deliveries and both re-journalled every minute — 56 lines
    // for two landings.
    const journalled = record.watchLandedJournalledFor ?? [];
    if (!journalled.includes(landed.ref)) {
      record.watchLandedJournalledFor = [...journalled, landed.ref];
      journal.append('phase.watch-landed', { ref: landed.ref, detail: landed.detail ?? null }, c.phase);
    }
    const sessionId = record.sessionId ?? record.resumeSessionId;
    // The declaration is NOT deleted here (R1). It used to be — three deletes
    // and a save, BEFORE admission or spawn — so a resume that queued behind
    // another plan's scope, hit the lock-wait cap, or failed to spawn lost the
    // session's own testimony for good, and the phase's next classification
    // read "no handoff, no declaration" and called the plan broken. The
    // declaration is the session's, and only the session producing work
    // (`consumeDeclaration(record, 'session-productive')`) spends it.
    //
    // What IS bounded here is the re-firing: the ref stays landed, so without a
    // count this arm would resume the phase on every sweep. Three, then the
    // landing becomes an errand a person can read.
    const resumes = (record.watchResumes ?? 0) + 1;
    if (resumes > MAX_BOOT_RESUMES) {
      // Once per LANDING, not once per sweep (QA F3). A landed ref stays landed
      // and `watchVerdict` dedupes only its journal line, so without this stamp
      // the errand was re-written with a fresh `at`, re-announced and re-saved
      // on every converge pass — an errand that never ages and a push that
      // never stops. `watchResumes` alone could not carry it: it is already
      // over the cap on the pass that writes the errand.
      this.landingErrand(slug, state, record, c, landed,
        `${landed.ref} landed${landed.detail ? ` (${landed.detail})` : ''}, and ${MAX_BOOT_RESUMES} `
          + 'resumes of this phase produced nothing. Read what it is really waiting for.', journal);
      return null;
    }
    // The other cap: the drive has REJECTED this landing `MAX_WATCH_REJECTIONS`
    // times (a foreign lease, a recovery already in flight) — see
    // `chargeWatchRejection`. An errand a person can read, instead of a
    // re-offer every minute for the whole lease.
    if ((record.watchRejections?.count ?? 0) >= MAX_WATCH_REJECTIONS) {
      this.landingErrand(slug, state, record, c, landed,
        `${landed.ref} landed${landed.detail ? ` (${landed.detail})` : ''}, and ${record.watchRejections!.count} attempts to resume `
          + `this phase were refused — last: ${record.watchRejections!.reason}. Settle that, then Retry.`, journal);
      return null;
    }
    record.watchResumes = resumes;
    const onLiveLane = Boolean(liveLane) && liveLane!.current()?.id === state.id;
    // One of the automatic resumes, journalled in the one shape with what
    // woke it (LFC-7). Its bound is its own — a landing's deliveries, which
    // retire with the declaration they answer — so it is counted there. The
    // live-lane delivery journals its own line (`landWatch`, path `live-lane`).
    if (!onLiveLane) {
      journal.append('phase.resume-automatic', {
        trigger: 'watch', path: 'watch-landed', count: resumes, sessionId: sessionId ?? null, ref: landed.ref, by: 'watch',
        ...(opts.step ? { stepId: opts.step.id } : {}),
      }, c.phase);
    }
    // The delivery stamp — written HERE, beside the charge, where the
    // settlement below can still reach it, and never by the scheduler. Round
    // 3's H1: the scheduler stamped it after `onLanded` returned, so a fast
    // rejection's rollback ran FIRST and its delete was a no-op on a row that
    // had no stamp yet — a receipt nothing could revoke. What it records is
    // "a delivery attempt began"; a settlement that finds the drive launched
    // nothing deletes it again, so a standing value marks the last delivery
    // that actually launched (or one still in flight).
    const offerAt = Date.now();
    const stampRow = record.watchState?.refs.find((r) => r.ref === landed.ref);
    if (stampRow) stampRow.deliveredAt = offerAt;
    // What the record's own bookkeeping said BEFORE the drive: `endedAt` is
    // written by every attempt teardown and unset only by `resetForRetry` — a
    // park writes `parkedFrom` since 5.0.0, never `endedAt` — so it moving past
    // this point is the drive's proof that a session really ran.
    const endedBefore = record.endedAt ? Date.parse(record.endedAt) : null;
    // The landing goes ON the declaration, not beside it.
    //
    // Two things follow from that and both are the point. It is retired with
    // the declaration — `consumeDeclaration` drops both together — so a landing
    // can never outlive the wait it answers and resume a phase against nothing.
    // And a fresh session reading the record sees the session's own testimony
    // and the world's answer to it as one fact, which is how a resume brief can
    // say what was waited on AND what happened, rather than only that something
    // did.
    if (record.declared) {
      record.declared.landed = {
        ref: landed.ref,
        ...(landed.detail ? { detail: landed.detail } : {}),
        at: new Date().toISOString(),
        resumes,
        ...(opts.step ? { step: opts.step } : {}),
      };
      // A landing takes a declared wall down as a FENCE (control-tower phase
      // 6, #19): its siblings read `landed` as why, whatever happens next.
      if (record.declared.status === 'needs-human' || record.declared.status === 'blocked') {
        record.fenceLifted = { why: 'landed', at: record.declared.landed.at };
      }
    }
    if (onLiveLane) {
      // The run's loop is driving: the landing boards through its own lanes,
      // ahead of its scope, and no `recoverPhase` is called — so there is no
      // "in progress" refusal to charge (control-tower phase 6, #15).
      if (!liveLane!.landWatch(c.phase, landed, { count: resumes, sessionId: sessionId ?? null })) {
        this.voidWatchDelivery(record, landed.ref, resumes);
        return null;
      }
      this.announce('phase', {
        title: opts.step ? `A person's turn is done · ${slug} P${c.phase}` : `External work landed · ${slug} P${c.phase}`,
        body: `${landed.ref}${landed.detail ? ` (${landed.detail})` : ''} — the phase's own session resumes in this run's next lane.`,
        tag: tagFor('phase', state.id, `watch-landed-${c.phase}`),
      }, { slug, runId: state.id, phase: c.phase });
      return {
        launched: true, phase: c.phase, situation: c.situation.key, label: c.situation.label,
        rung: 'poll-park', vehicle: sessionId ? 'session' : 'retry',
      };
    }
    try { saveRun(state); } catch { /* the launch matters more than the write */ }
    this.emit('run:state', { state });
    const instruction = opts.instruction ?? `The external work this phase declared it was waiting on has landed: `
      + `${landed.ref}${landed.detail ? ` (${landed.detail})` : ''}. ${landingDirective(landed)} then carry the `
      + 'phase to its exit criteria — verify, commit, and write the handoff — or declare the next '
      + 'honest outcome with phase-outcome.sh.';
    // `settled: true`: the continue below decides from the run's state AFTER the
    // recovery, not from the state it had while the recovery was still being
    // admitted. `recover()` answers synchronously, so this `.then` used to run
    // against `status: running` and do nothing at all (R7).
    const watchActor = doorActor('watch-landed', {
      by: 'watch', via: 'timer', origin: 'watch-scheduler', trigger: landed.ref,
      guard: 'autoContinueRecovery,allowRun,!liveRunner,!fleetHold', counter: `watchResumes:${resumes}`,
    });
    // A session not worth resuming (autopilot-token-drain phase 4, `resumePolicy`)
    // is not handed to the resume vehicle, whose gate would refuse it every
    // delivery: the phase re-boards fresh, the landing and the reason as its words.
    const notWorth = sessionId
      ? resumePolicy(record, sessionId, { now: Date.now(), paying: state.accountId ?? 'default' })
      : null;
    const resumeIt = Boolean(sessionId) && notWorth?.choice !== 'fresh';
    const drive = resumeIt
      ? this.recoverPhase(slug, c.phase, 'resume', { by: 'watch', instruction, settled: true })
      : this.retryPhase(
        slug, c.phase,
        notWorth?.choice === 'fresh' && sessionId
          ? { addendum: `${resumePolicyInstruction(notWorth, sessionId)}\n\n${instruction}` }
          : undefined,
        watchActor,
      );
    // The drive is registered BEFORE anything can observe it and released by
    // whichever settlement handler runs — the scheduler holds the landed offer
    // back exactly as long as this entry lives (`watchResumeInFlight`).
    this.watchDrives.add(driveKey);
    void drive
      .then(async (result) => {
        this.watchDrives.delete(driveKey);
        // The drive settled. What it KNOWS is read from what it left behind,
        // never from the intent that started it: for the retry vehicle a
        // non-null run means the runner is now driving the phase; for the
        // session vehicle the record's own attempt bookkeeping moved iff a
        // session really ran (`endedAt` — see `endedBefore` above), and a
        // record answering `running`/`verifying` is one still alive under it.
        const after = this.runners.get(slug)?.current()
          ?? (this.root ? loadRun(this.root.path, slug, state.id, this.liveRunIds()) : null);
        const rec = after && after.id === state.id ? after.phases[String(c.phase)] : null;
        let launched: boolean;
        if (!resumeIt) launched = result != null;
        else if (!rec) launched = true; // the run moved on — nothing left to un-charge against
        else {
          const endedAfter = rec.endedAt ? Date.parse(rec.endedAt) : null;
          launched = rec.status === 'running' || rec.status === 'verifying'
            || (endedAfter !== null && (endedBefore === null || endedAfter > endedBefore));
        }
        if (!launched) {
          // `recoverPhase` RESOLVED without a session ever existing — an adopt
          // refusal, a cancelled or capped admission, a superseded gate, a
          // retry with nothing to edit. Round 3's H1(a): stamped as a delivery,
          // this shape gated the landing for ever with no errand, because
          // `endedAt` was never going to move. Un-charge it: the offer was not
          // spent, and the landing is offered again on the next cadence.
          log.info('run.watch-resume-void', { slug, phase: c.phase, ref: landed.ref });
          this.voidWatchDelivery(record, landed.ref, resumes);
          if (rec && rec !== record) this.voidWatchDelivery(rec, landed.ref, resumes);
          // The FRESH copy is saved when there is one — the drive may have
          // written state of its own (a pause, a reconcile) that a save of
          // this pass's snapshot would regress.
          const target = rec && !this.liveRunner(slug) ? after : state;
          try { saveRun(target ?? state); } catch { /* the next pass re-derives it */ }
          return;
        }
        // The same continue the session vehicle performs after a fix: a run
        // left parked with the phase healthy again resumes under its own
        // admission. Every guard the freeze/flags family imposes re-applies.
        if (!after || after.id !== state.id) return;
        if (after.status !== 'parked' || after.halt) return;
        if (this.fleetHoldFor(slug) || this.prefs.autoContinueRecovery === false || !this.flags.allowRun || this.liveRunner(slug)) return;
        await this.startRun(slug, {
          actor: watchActor,
          resumeRunId: after.id,
          ...(after.onlyPhases?.length ? { onlyPhases: after.onlyPhases } : {}),
          skills: after.skills ?? [],
        });
      }, (error) => {
        this.watchDrives.delete(driveKey);
        // ROLL THE RESUME BACK. The drive REJECTED — a recovery already in
        // flight, a spawn that could not start, a foreign lease — so nothing was
        // resumed, and leaving the charge standing is how three offers were
        // spent in three minutes on a phase where no session had started at all
        // (QA round 2, G1). The stamp is written above, in this same function,
        // which is the only reason this delete reaches it: when the scheduler
        // wrote it, it wrote AFTER this handler had already run (QA round 3,
        // H1(b)). The REJECTION is charged on its own ledger, the re-offer
        // backed off, and the warning said once per reason per lease (SLF-8,
        // RCV-8) — the un-charged offer used to come back every minute.
        this.voidWatchDelivery(record, landed.ref, resumes);
        // The console busy with ITSELF is not a rejection of the landing
        // (control-tower phase 6, #15 ask 2): this plan's runner went live
        // between the offer and the drive. Un-charged above, never counted,
        // and offered again — to `landWatch`, now that a loop is driving.
        if (error instanceof RunBusyError) {
          log.info('run.watch-resume-void', { slug, phase: c.phase, ref: landed.ref, busy: true });
          try { saveRun(state); } catch { /* the next pass re-derives it anyway */ }
          return;
        }
        const rejection = this.chargeWatchRejection(record, landed.ref, error);
        if (!rejection.repeated) {
          log.warn('run.watch-resume-failed', {
            slug, phase: c.phase, ref: landed.ref, error: rejection.reason, rejections: rejection.count,
            ...(rejection.until !== null ? { until: new Date(rejection.until).toISOString() } : {}),
          });
        }
        if (rejection.capped) {
          this.landingErrand(slug, state, record, c, landed,
            `${landed.ref} landed${landed.detail ? ` (${landed.detail})` : ''}, and ${rejection.count} attempts to resume `
              + `this phase were refused — last: ${rejection.reason}. Settle that, then Retry.`, journal);
        }
        try { saveRun(state); } catch { /* the next pass re-derives it anyway */ }
      })
      .catch((error) => {
        // The RESOLVED handler itself failed (a load, a save, a start). The
        // drive settled and its accounting stands; there is nothing here to
        // roll back — say what happened and leave the next cadence to it.
        this.watchDrives.delete(driveKey);
        log.warn('run.watch-resume-settle-failed', { slug, phase: c.phase, ref: landed.ref, error: (error as Error)?.message ?? String(error) });
      });
    this.announce('phase', {
      title: opts.step ? `A person's turn is done · ${slug} P${c.phase}` : `External work landed · ${slug} P${c.phase}`,
      body: `${landed.ref}${landed.detail ? ` (${landed.detail})` : ''} — the phase's own session resumes to finish.`,
      tag: tagFor('phase', state.id, `watch-landed-${c.phase}`),
    }, { slug, runId: state.id, phase: c.phase });
    return {
      launched: true, phase: c.phase, situation: c.situation.key, label: c.situation.label,
      rung: 'poll-park', vehicle: sessionId ? 'session' : 'retry',
    };
  }

}

/** Why a gate-bound item takes no answer or note (turn-by-turn phase 5) — the gate's Approve is its press. */
function gateBoundRefusal(phase: number | null): string {
  return phase != null
    ? `This item is done when the gate on Phase ${phase} opens — approve the gate; an answer or a note does not open it.`
    : 'This item is done when its gate opens — approve the gate on its phase; an answer or a note does not open it.';
}
