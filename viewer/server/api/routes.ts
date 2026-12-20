/**
 * The API surface.
 *
 * Reads are plain GETs. Writes are POSTs that require the `--allow-writes`
 * flag, a same-origin request and an `x-phase-console` header — a browser will
 * not send that header cross-origin without a CORS preflight, and no CORS
 * headers are ever sent, so another site cannot drive this server.
 */

import { isPluginKind } from '../../shared/plugin-sets.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';

import { HookPayloadError, HookRateError, PhaseClaimedError, RecoveryBusyError, type PageAnswer, type PageHeld, type Service } from '../service.ts';
import { GIT_STRATEGY_ACKS, GitStrategyRefusal, PreludeRefusal } from '../prelude.ts';
import { AGENT_INTENTS, RELAY_MODES, SETTING_VERBS, type RelayMode } from '../../shared/run-settings.js';
import { withPhaseClocks } from '../../shared/phase-clocks.js';
import { withWallReadings } from '../../shared/situation-model.js';
import { parseLockFilter } from '../locks.ts';
import { DECISION_KEYS } from '../../shared/decisions-model.js';
import type { AccountRequirement, PressAnswer } from '../runner/state.ts';
import type {
  BootHoldView, LaneUnkeepAnswer, LockRows, PhaseActivity, PhaseAttempts, PreludeAnswer, RulingList, RunDetail, RunJournal,
  RunLedger, RunProofs, RunScopes, RunTimeline, RunTranscript, RunVerifications, TriggerList,
} from '../../shared/wire/runs.js';
import { classify as classifyAccess, hostnameOf, isLoopbackHost, originRefusal } from './access.ts';
import { isLoopbackRequest } from './loopback.ts';
import { ACTOR_LABEL_MAX, actorOfRequest } from './actor.ts';
import {
  SSE_MAX_RUN_ID_CHARS, SSE_MAX_STREAMS, SSE_REPLAY_MAX_BYTES, SSE_RETRY_MS, createSseWriter, dropSseConnection,
  registerSseConnection, replayCursorOf, sseConnection, streamsOfParam,
} from './sse.ts';
import { compactReplay, replayBytes } from './wire-frames.ts';
import { PolicyRuleError } from '../runner/approvals.ts';
import { POLICY_ADVISORY_KINDS } from '../../shared/ops-vocab.js';
import { isAgentDoor, pressActor, pressDoorOf } from '../actor.ts';
import {
  authorityRefusal, markReplay, ownerDoorMode, ownerDoorState, ownerState, stampDoor, stampedDoor, transportDoor,
  type DoorReading,
} from '../owner/door.ts';
import {
  OWNER_DOOR_MODES, authorityRouteOf, doorMay, pressRiskOf, type AuthorityRoute,
} from '../../shared/door-model.js';
import { RISK_TIERS } from '../../shared/turn-model.js';
import { requestView } from '../owner/requests.ts';
import { Readable } from 'node:stream';
import { bodyCarriesSecret } from '../human-steps.ts';
import { RUN_SWITCH_WORDS } from '../../shared/verb-model.js';
import { liveVerifying, slimRun } from '../runs-projection.ts';
import { agentEnabled, checkRoot, distRev, gitDoorRefusal, listDirs } from '../config.ts';
import { BUILD_REV_HEADER, outdatedPress } from './build-check.ts';
import { fromAutomation } from '../../shared/automation-model.js';
import { buildAgentLaunch, type ResumeTarget } from '../agent.ts';
import { parseRecoveryRequest, type RecoveryFacts } from '../recovery.ts';
import { parseQaRequest, type QaFacts } from '../qa-session.ts';
import { isClientDisconnect, log, LEVELS, levelState, revertLevel, setLevel, type Level } from '../log.ts';
import { EFFORTS, isEffort, PERMISSION_MODES } from '../runner/spawn.ts';
import {
  DEFAULT_PERMISSION_PROFILE, isPermissionProfile, type PolicyScope,
} from '../runner/approvals.ts';
import {
  BASH_MAX_OUTPUT_MAX, BASH_MAX_OUTPUT_MIN, CACHE_TTL_AB_MODES, KEEP_WARM_MAX_SEC, QA_FIX_STRATEGIES,
  COMPACTION_MODES, COMPACTION_WINDOW_MAX, COMPACTION_WINDOW_MIN, HUMAN_STEP_MODES, type CompactionMode, type HumanStepMode,
  type CacheTtlAb, type QaFixStrategy,
} from '../../shared/run-settings.js';
import { PUSH_ACTION_TTL_MS, readActionToken } from '../push/actions.ts';
import { MODEL_FALLBACK as MODELS } from '../runner/errors.ts';
import { isKnownModel } from '../runner/models.ts';
import { PLAN_MAX_BYTES } from '../runner/plan-approval.ts';
import { transcriptQuery } from '../runner/transcript.ts';
import { activityQuery } from '../sessions/scope-inference.ts';
import { planWrite, runWrite, openInEditor, WriteError, type WriteRequest } from '../writes.ts';
import { TERMINAL_PATH, type LaunchSpec } from '../terminal.ts';
import { tailscaleStatus } from '../tailscale.ts';
import { ACCOUNT_ID_RE, DEFAULT_ACCOUNT_ID, ProbeInFlightError } from '../accounts/index.ts';
import type {
  AccountAnswer, AccountLoginStart, AccountProbeResult, AccountRefreshAnswer, AccountRemoved, AccountsState,
  AuthLoginStart, SpendView,
} from '../../shared/wire/accounts.js';
import { searchCatalog } from '../mcp/index.ts';
import { MCP_ID_RE } from '../mcp/store.ts';
import { isMcpPolicy, isModelPolicy, isOnLimitPolicy, type PhaseOptions } from '../runner/state.ts';
import { METRICS_CONTENT_TYPE } from '../analysis/metrics.ts';
import { debugFor, runBundleDeps } from '../debug/deps.ts';
import { parseSince, runBundle } from '../debug/bundle.ts';
import { isRunId, isSlug, parseDebugQuery } from '../debug/index.ts';
import { ReportQueryError } from '../analysis/report-view.ts';
import type { DebugEntry } from '../debug/sources.ts';
import { compress, etagMatches, sendBody, sendSettled } from '../http/compress.ts';
import { admitPageRead, PAGE_REV_HEADER } from '../http/page-reads.ts';
import { LANE_VERBS, QUEUE_VERBS, RUN_PRIORITIES, type RunPriority } from '../../shared/orchestration-model.js';
import {
  AUTONOMY_MODES, SWITCH_WHEN, ULTRA_REVIEW_MODES, undrivenPhases, type SwitchWhen, type UltraReviewMode,
} from '../../shared/run-lifecycle.js';
import { PLAN_INCLUDES, STATE_INCLUDES, parseInclude } from '../../shared/projection.js';
import type {
  DelegationList, DelegationOutcome, GateApprovalOutcome, GateRead, HandoffDetail, IsolationPreflight, LandingComposeOutcome, LandingView, LintRead,
  PhaseNotes, PhaseReview, PlanDetail, PlanList, PlanVisibilityOutcome, PlanWork, QaModeAnswer, QaReportView,
  QaWaiveOutcome, ReviewOutcome, SendBackOutcome, SessionPlanRead, VerifyPreflight,
} from '../../shared/wire/plans.js';
import type {
  BootResumeAnswer, ConsoleState as WireConsoleState, EventsSubscribeAnswer, PrefsSchemaAnswer,
} from '../../shared/wire/state.js';
import type {
  DirListing as WireDirListing, InstancesView, LauncherPlanView, OwnerView, Portfolio as WirePortfolio,
  RestartReadiness as WireRestartReadiness, RootCheck as WireRootCheck, SearchResult as WireSearchResult,
  ShutdownReadiness as WireShutdownReadiness, SkillInfoList, StartCeilingCounters, StrayConsoles,
  TailscaleStatus as WireTailscaleStatus,
} from '../../shared/wire/system.js';
import type { PolicyAdvisoryAck, PolicyEdited as WirePolicyEdited, PolicyView as WirePolicyView } from '../../shared/wire/policy.js';
import type {
  DebugIndex as WireDebugIndex, DebugLevelState, DebugRuns, DoctorReport as WireDoctorReport,
  HealthSeriesView as WireHealthSeriesView, RetentionReport as WireRetentionReport, PrunedTrees as WirePrunedTrees,
} from '../../shared/wire/debug.js';
import type {
  RepoBranches, RepoCheckouts, RepoDiff, RepoGraph, RepoSettles, RepoTargets,
} from '../../shared/wire/repo.js';
import type { IssuesPayload } from '../../shared/wire/issues.js';
import {
  ISOLATED, ISOLATION_MODES, SETTLE_STRATEGIES, retentionOf,
  type IsolationMode, type SettleStrategy,
} from '../../shared/worktree-model.js';
import { CONFLICT_POLICIES, LAND_POLICIES, type ConflictPolicy, type LandPolicy } from '../../shared/landing-model.js';
import { DEFAULT_ISSUES, ISSUE_MODES, type IssueMode } from '../../shared/issues-model.js';
import { MESSAGING_WORDS, type MessagingWord } from '../../shared/message-model.js';
import {
  branchExists, issuesModeLoosens, lockedSettingRefusals, type RefusedSetting, type RunSettingsPatch,
} from '../runner/runner-core.ts';
import { QA_DIRECTIVES } from '../../shared/plan-vocab.js';
import type {
  McpAcknowledgeAnswer, McpCatalogResult, McpFlowAnswer, McpLoginStart, McpRemoveAnswer, McpServerAnswer,
  McpServersAnswer, McpState,
} from '../../shared/wire/mcp.js';
import type {
  PushActionAnswer, PushDeviceAnswer, PushSubscribeAnswer, PushUnsubscribeAnswer, WebhookAnswer,
  WebhookRemoveAnswer,
} from '../../shared/wire/notifications.js';
import type { FleetFreezeAnswer, FleetFreezeView } from '../../shared/wire/fleet.js';
import type {
  GrantsList, HooksView, SessionEventsAnswer, SessionHookAnswer,
  SessionRegistryView, SessionReleaseAnswer, TerminalDeleteAnswer, TerminalState, TerminalVerbAnswer,
} from '../../shared/wire/sessions.js';
import type {
  BulkAckResult, HumanStepsList, InboxAckOne, StepVerbAnswer, TurnAnswer as WireTurnAnswer,
  TurnCannotAnswer, TurnExplainAnswer, TurnHandOffAnswer, TurnNoteAnswer,
} from '../../shared/wire/turn.js';
import type { QueueActAnswer, QueuePolicyAnswer } from '../../shared/wire/queue.js';
import { withLiveErrands } from '../watch-refs.ts';

/**
 * `limitPageReads`: the listening server's word that its requests came over
 * the network, so a page's reads meet their client's bucket (steady-console
 * phase 43, #652 item 6). An in-process caller — a replay, a test's stand-in
 * request — leaves it unset and is never limited.
 */
export type ApiContext = { service: Service; limitPageReads?: boolean };

/**
 * How often a follow-tail looks for new rows, and how many it may send per
 * pass.
 *
 * Two seconds is under the threshold where a log stops feeling live and well
 * over the cost of one bounded tail read; the row cap keeps a burst (a lane
 * that just wrote four hundred journal lines) from arriving as one frame the
 * client renders in a single paint.
 */
const DEBUG_TAIL_MS = 2000;
const DEBUG_TAIL_ROWS = 200;

/**
 * What a reader may keep, and for how long.
 *
 * `no-store` was the blanket answer, and it is the right one for a mutation's
 * receipt, an error, or anything carrying a token. It is the wrong one for a
 * read: `no-store` forbids the browser from keeping the body at all, so it can
 * never send an `If-None-Match`, so the `ETag` below could never be acted on
 * and `GET /api/plans/<slug>` would keep costing 288 KB to answer "nothing
 * changed".
 *
 * `private, no-cache` is the pair that fixes it without loosening freshness by
 * one millisecond: `no-cache` means REVALIDATE BEFORE EVERY USE — the browser
 * still asks on every read and still shows only what this server just
 * confirmed — and `private` keeps the body out of any shared cache, which
 * matters on `--remote`, where the reader is a phone across a tailnet.
 *
 * Applied only to a 200 answering a GET. A POST's response is a receipt for
 * something that already happened; a 4xx is not an entity worth revalidating.
 */
function cacheControl(res: ServerResponse, status: number): string {
  const req = (res as ServerResponse & { req?: IncomingMessage }).req;
  return status === 200 && req?.method === 'GET' ? 'private, no-cache' : 'no-store';
}

/**
 * A page answer (steady-console phase 43, #652 item 4): a conditional GET
 * whose validator the console holds for the inputs as they stand is answered
 * `304` before anything is built; else the memoised body, packed once per
 * coding. Either way `x-phase-console-rev` names the page revision the answer
 * stands at — what the stream's `inbox` and `turn` frames are compared with.
 */
async function sendPage(
  req: IncomingMessage, res: ServerResponse, held: PageHeld | null, answer: () => Promise<PageAnswer>,
): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', 'cache-control': cacheControl(res, 200) };
  if (held && etagMatches(req.headers['if-none-match'], held.etag)) {
    if (held.rev) headers[PAGE_REV_HEADER] = held.rev;
    await sendBody(res, 200, Buffer.alloc(0), headers, { revalidate: true, etag: held.etag });
    return;
  }
  const built = await answer();
  if (built.rev) headers[PAGE_REV_HEADER] = built.rev;
  await sendBody(res, 200, built.body, headers, {
    revalidate: true,
    etag: built.etag,
    packed: (encoding) => (built.packed[encoding] ??= compress(built.body, encoding)),
  });
}

/** A page answer whose value is the route's wire shape — the parameter is the check (WP-4). */
function wireAnswer<W>(answer: PageAnswer<W>): PageAnswer {
  return answer;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  // `?? 'null'`: `JSON.stringify(undefined)` is `undefined`, and the old
  // `Buffer.byteLength` of that threw a TypeError from inside the responder —
  // a 500 with no body, for a route that meant to answer 200.
  const encoded = JSON.stringify(body) ?? 'null';
  sendBody(res, status, Buffer.from(encoded, 'utf8'), {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': cacheControl(res, status),
  }, { revalidate: true });
}

/**
 * A run verb's answer: the run it acted on, or 409 with `refusal` when there
 * was none to act on (control-tower phase 53). `200 {run: null}` read exactly
 * like success to every client, which is how a button came to "work" while
 * doing nothing at all.
 */
/**
 * A press bound to a run that is not the run it would act on (turn-by-turn
 * phase 5, §Architecture 4): an option carries `expectRunId`, the run it was
 * raised for, and the route answers 409 with a sentence when the plan's run is
 * another one now — a successor, none at all, or one that was dismissed — so a
 * card left open on a page never presses the run that came after it. `resolve`
 * already names its run (`runId`), so its binding is that name. Null: press it.
 */
async function staleBinding(
  service: Service, slug: string, body: Record<string, unknown>, verb: string,
): Promise<{ error: string; stale: { expected: string; current: string | null } } | null> {
  const expected = typeof body.expectRunId === 'string' ? body.expectRunId.slice(0, 64) : '';
  if (!expected) return null;
  let current: string | null;
  let dismissed = false;
  if (verb === 'resolve' || verb === 'unresolve') {
    current = typeof body.runId === 'string' ? body.runId.slice(0, 64) : null;
  } else {
    const run = await service.runFor(slug);
    current = run?.id ?? null;
    dismissed = Boolean(run?.resolved) && verb !== 'unresolve';
  }
  if (current === expected && !dismissed) return null;
  const error = current === null
    ? `This was asked of run ${expected} of ${slug}, and no run of ${slug} stands now — nothing was pressed.`
    : current === expected
      ? `Run ${expected} of ${slug} was dismissed — nothing was pressed. Read the plan's run again for what it needs now.`
      : `This was asked of run ${expected} of ${slug}, and the plan's run is ${current} now — nothing was pressed. `
        + 'Read the item again: it says what the new run needs.';
  log.info('turn.press-stale', { slug, verb, expected, current });
  return { error, stale: { expected, current } };
}

function answerRun(res: ServerResponse, run: unknown, refusal: string): void {
  if (run) json(res, 200, { run });
  else json(res, 409, { error: refusal });
}

/**
 * A press's answer (control-tower phase 53, #54 #55 #56): the run and what it
 * `launched`, or the refusal's status with its reason — and the session that
 * holds the phase when that is why, so the client can open it.
 */
function answerPress(res: ServerResponse, answer: PressAnswer & { rulingId?: string }): void {
  if (answer.ok) {
    // `launched` only when the phase boarded at this admission; `queued` with
    // its position otherwise (control-tower phase 86, RS-5).
    json(res, 200, {
      run: answer.run,
      ...('launched' in answer ? { launched: answer.launched } : { queued: answer.queued }),
      ...(answer.rulingId ? { rulingId: answer.rulingId } : {}),
    });
    return;
  }
  json(res, answer.status, { error: answer.error, ...(answer.sessionId ? { sessionId: answer.sessionId } : {}) });
}

function text(res: ServerResponse, status: number, body: string): void {
  sendBody(res, status, Buffer.from(String(body ?? ''), 'utf8'), {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': cacheControl(res, status),
  }, { revalidate: true });
}

/**
 * A file from disk, as a download.
 *
 * `application/octet-stream` for everything, deliberately: a `.patch` is text
 * and a browser would happily render it, but the point of the landing packet
 * is that the operator ends up with FILES they can hand to git. The caller has
 * already checked the path against the packet's manifest — this function does
 * no resolution of its own, so there is exactly one place where "is this name
 * allowed" is decided.
 */
function sendFile(res: ServerResponse, file: string, name: string): void {
  let body: Buffer;
  try {
    body = readFileSync(file);
  } catch {
    json(res, 404, { error: 'That file is no longer on disk. Compose the packet again.' });
    return;
  }
  // Only the basename reaches the header, and only characters a filename can
  // safely carry: a header value cannot contain a newline or a quote without
  // becoming a different header.
  const filename = (name.split('/').pop() ?? 'download').replace(/[^A-Za-z0-9._-]+/g, '-');
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-store',
    'content-length': body.length,
  });
  res.end(body);
}

/**
 * One read of a request's body, shared: the door check (control-tower phase
 * 148) may need what a press says before its route runs, and the route then
 * reads the same parse — a stream cannot be read twice.
 */
const BODIES = new WeakMap<object, Promise<Record<string, unknown>>>();

/** The default body cap — every route's, unless it names one. */
export const BODY_MAX_DEFAULT = 256 * 1024;

function readBody(req: IncomingMessage, max = BODY_MAX_DEFAULT): Promise<Record<string, unknown>> {
  const held = BODIES.get(req);
  if (held) return held;
  const pending = readBodyOnce(req, max);
  BODIES.set(req, pending);
  return pending;
}

async function readBodyOnce(req: IncomingMessage, max: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new Error('request body too large');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
}

/** The largest OpenTelemetry export `/otel/v1/*` reads (`server/otel/receiver.ts` `OTEL_MAX_BODY`). */
const OTEL_BODY_LIMIT = 1024 * 1024;

/**
 * A request's raw body, or null past `limit` bytes — the read stops there and the rest is
 * drained unread, so an oversized export costs no more memory than the bound.
 */
async function readRawBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  for await (const chunk of req) {
    if (over) continue;
    size += (chunk as Buffer).length;
    if (size > limit) { over = true; chunks.length = 0; continue; }
    chunks.push(chunk as Buffer);
  }
  return over ? null : Buffer.concat(chunks);
}

/** A write must come from this app, in this browser, with writes enabled. */
function guardWrite(req: IncomingMessage, service: Service): string | null {
  return guardMutation(req, service.flags.allowWrites
    ? null
    : 'Writes are disabled. Restart with --allow-writes to enable them.');
}

/**
 * Starting a run is its own decision. `--allow-writes` scaffolds a file;
 * `--allow-run` spawns agent sessions that edit a repository unattended, so it
 * is a separate flag and a separate guard rather than a wider reading of one.
 */




function guardRun(req: IncomingMessage, service: Service): string | null {
  return guardMutation(req, service.flags.allowRun
    ? null
    : 'Runs are disabled. Restart with --allow-run to enable the autopilot.');
}

/**
 * The shell gate — a third capability, not a wider reading of the other two.
 *
 * `--allow-run` spawns an agent inside a permission policy this console
 * enforces and can revoke; `--allow-terminal` hands over a shell where the only
 * policy is the person typing. Minting a ticket is also the only place the
 * cross-site check can be made — the WebSocket upgrade that follows cannot make
 * it, because CORS does not apply to upgrades and Origin is forgeable there.
 */
function guardTerminal(req: IncomingMessage, service: Service): string | null {
  return guardMutation(req, service.flags.allowTerminal
    ? null
    : 'The terminal is disabled. Restart with --allow-terminal to enable it.');
}

/**
 * The agent gate — a fourth capability, again not a wider reading of any
 * other. An agent session is an interactive `claude` under the person's own
 * eyes: its argv is server-built from allowlisted fields (`agent.ts`) and the
 * CLI asks before it acts, which is less than a raw shell hands over and more
 * than the autopilot's policy allows. `agentEnabled()` rather than the flag,
 * so folding the capability into `--allow-terminal` stays a one-line change.
 */
function guardAgent(req: IncomingMessage, service: Service): string | null {
  return guardMutation(req, agentEnabled(service.flags)
    ? null
    : 'Agent sessions are disabled. Restart with --allow-agent to enable them.');
}

/**
 * The accounts gate — a fifth capability. Registering a Claude account stores
 * a credential (a profile login, a pasted token) that runs can then spend
 * quota as; holding credentials is its own decision, so it is its own flag.
 * READING the list and the meters is deliberately not behind it.
 */
function guardAccounts(req: IncomingMessage, service: Service): string | null {
  return guardMutation(req, service.flags.allowAccounts
    ? null
    : 'Account registration is disabled. Restart with --allow-accounts to enable it.');
}

/**
 * For verbs on an EXISTING session of either kind — reattach, close. Either
 * capability opens the door; `mint()` still gates by the session's own kind,
 * so an agent-only console can never be talked into handing out a live shell.
 */
function guardAnySession(req: IncomingMessage, service: Service): string | null {
  // `allowAccounts` opens this door too, because a login terminal is a session
  // an accounts-only console legitimately minted. The per-KIND decision still
  // happens inside `mint()` — a shell or a free-form agent session is refused
  // there regardless of which flag admitted the caller here.
  return guardMutation(
    req,
    (service.flags.allowTerminal || agentEnabled(service.flags) || service.flags.allowAccounts)
      ? null
      : 'The terminal is disabled. Restart with --allow-terminal to enable it.',
  );
}

/**
 * Registering an MCP server points this console's sessions at somebody else's
 * tools, whose descriptions enter the prompt and whose results a model acts on.
 * Its own flag, for the same reason accounts have one. READING the registry,
 * the catalog and the connection statuses is not gated — seeing what your own
 * sessions connect to is display.
 */
function guardMcp(req: IncomingMessage, service: Service): string | null {
  return guardMutation(req, service.flags.allowMcp
    ? null
    : 'MCP registration is disabled. Restart with --allow-mcp to enable it.');
}

/**
 * The webhook gate — a seventh capability, and the only one that points OUT.
 *
 * The other six widen what may happen on this machine. This one makes the
 * console POST to a URL somebody typed, unattended, on every matching event,
 * from inside whatever network the laptop is on. Registering the URL is
 * therefore the gated act; READING the registered list is not, for the same
 * reason the MCP registry and the account list are readable — seeing where your
 * own console would speak is display, and the URLs are never served back.
 *
 * The flag is checked again at delivery (`Webhooks#announce`), so this guard
 * being wrong could at worst let a row be written, never let one be sent.
 */
function guardWebhooks(req: IncomingMessage, service: Service): string | null {
  return guardMutation(req, service.flags.allowWebhooks
    ? null
    : 'Webhooks are disabled. Restart with --allow-webhooks to enable them.');
}

/**
 * The cross-site check on its own, for POSTs that are not a capability.
 *
 * Choosing a source directory and saving a theme both have to work in a
 * read-only console, so neither belongs behind `--allow-writes`. They still
 * must not be drivable by another page, which is what this is.
 */
function guardCsrf(req: IncomingMessage): string | null {
  return guardMutation(req, null);
}

/**
 * The `--remote` hosts of the console a request reached, registered at the
 * API's one door (`routeApi`) so every write guard holds an Origin to the
 * console's own names without each guard taking the service (DX-001). A
 * request that never passed that door is judged against the loopback names
 * alone: fail-closed for a remote page, unchanged for this machine.
 */
const ANSWERED_HOSTS = new WeakMap<IncomingMessage, readonly string[]>();

/**
 * The console header, then the Origin — held to the names this console answers
 * to, and to the Host it was sent to (`originRefusal`). Never the request's own
 * Host alone: a DNS-rebinding page writes that itself (DX-001).
 */
function guardMutation(req: IncomingMessage, disabled: string | null): string | null {
  if (disabled) return disabled;
  if (req.headers['x-phase-console'] !== '1') return 'Missing console header.';
  return originRefusal(req, ANSWERED_HOSTS.get(req) ?? []);
}

/**
 * The keys that make a mark-read request *scoped*.
 *
 * Presence, not usefulness: see the note at the call site. A body carrying any
 * of these is asking about something in particular, and must never be answered
 * by clearing the whole inbox.
 */
const SCOPE_KEYS = ['slug', 'category', 'runId', 'sessionId', 'phase'] as const;

/**
 * An account choice a browser sent. Checked against the instance's own
 * registry rather than passed through, because the value becomes a child
 * process's environment: a known id, the literal `auto` (the service resolves
 * it against the cached meters), or nothing — never an arbitrary string.
 */
/**
 * The launch draft's answers to the prelude's verification probe (2026-09-18):
 * `approve` is a list of `commandFingerprint`s, `waive` of `<phase>:<fp>`.
 * Fingerprints only — a command's text is not an answer, because the prelude
 * resolves every fp against its own reviews and the door never trusts a string
 * it was sent. Anything off shape is dropped; nothing left is no answer.
 */
function verifyAnswersOf(approve: unknown, waive: unknown): { approve: string[]; waive: string[] } | undefined {
  const list = (value: unknown, shape: RegExp) => (Array.isArray(value) ? value : [])
    .filter((entry): entry is string => typeof entry === 'string' && shape.test(entry))
    .slice(0, 512);
  const answers = { approve: list(approve, /^[0-9a-f]{64}$/), waive: list(waive, /^\d{1,4}:[0-9a-f]{64}$/) };
  return answers.approve.length || answers.waive.length ? answers : undefined;
}

/**
 * The accounts a start may name, checked against the instance's own registry
 * (phase 11): the machine login always, a registered id, `auto` never (the
 * prelude wants a LIST to judge, not a choice to make). A minimum outside
 * 0–100 is clamped; an unknown id is dropped rather than passed to the run.
 */
function accountRequirements(value: unknown, service: Service): AccountRequirement[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: AccountRequirement[] = [];
  for (const entry of value) {
    const id = typeof entry === 'string' ? entry : (entry as { id?: unknown })?.id;
    if (typeof id !== 'string' || !id) continue;
    if (id !== DEFAULT_ACCOUNT_ID && !(ACCOUNT_ID_RE.test(id) && service.accounts.has(id))) continue;
    const raw = typeof entry === 'string' ? 0 : Number((entry as { minHeadroomPct?: unknown })?.minHeadroomPct ?? 0);
    const min = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : 0;
    if (!out.some((a) => a.id === id)) out.push({ id, minHeadroomPct: min });
  }
  return out;
}

function accountChoice(value: unknown, service: Service): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  if (value === 'auto') return 'auto';
  if (value === DEFAULT_ACCOUNT_ID) return DEFAULT_ACCOUNT_ID;
  return ACCOUNT_ID_RE.test(value) && service.accounts.has(value) ? value : undefined;
}

/**
 * MCP server ids from the browser, checked against the LIVE registry.
 *
 * Never passed through, for the same reason `accountChoice` is not: the value
 * becomes part of a child process's configuration. An id that no longer
 * resolves is dropped here rather than parked on later — the browser's list may
 * simply be a few seconds stale, and silently attaching nothing would be worse
 * than either. What a PLAN names is a different matter and is checked at
 * boarding, where the operator can be told which server is missing.
 */
/**
 * Whether the person pressing is at this machine — a loopback Host, no login a
 * proxy or the fleet vouched for, no paired device. What decides whether an
 * MCP sign-in may open a browser here (#372).
 */
function atThisMachine(req: IncomingMessage, service: Service): boolean {
  const actor = actorOfRequest(req, service.flags);
  return actor.origin === 'local' && !actor.remoteUser && actor.pressDoor !== 'device';
}

function mcpList(value: unknown, service: Service): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value
    .filter((id): id is string => typeof id === 'string' && MCP_ID_RE.test(id))
    .filter((id) => service.mcp.isEnabled(id));
  return [...new Set(ids)];
}

/** Env maps cross into `LaunchSpec.env`, which is `Record<string, string>`. */
function toStringEnv(env: NodeJS.ProcessEnv | null): Record<string, string> | null {
  if (!env) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

function numberOrNull(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * A run's own rung cap as the start door reads it (#14): absent or blank is
 * "you did not say", `null` is a clear — kept, because on a Continue it hands
 * the run back to the console's preference — and anything else is the number
 * `intProblem` has already held to its range.
 */
function rungCapOf(value: unknown): number | null | undefined {
  if (value === undefined || value === '') return undefined;
  return value === null ? null : Number(value);
}

/**
 * The phase a run control was aimed at, when it named one.
 *
 * Absent means "whatever is running", which is what every control meant before
 * they could be aimed — so an omitted or unusable value must read as null and
 * never as phase 0. The service compares it against the live child and refuses
 * by name rather than acting on whichever phase happens to be running now.
 */
function targetPhase(body: Record<string, unknown>): number | null {
  const n = Number(body.phase);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** A phase list from a browser: whole positive integers only, deduped, capped. */
function phaseList(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const phases = [...new Set(value.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  return phases.slice(0, 500);
}

/**
 * The client's idempotency key for a write to a live session.
 *
 * Read from the header first because that is where the convention lives, and
 * from the body as a fallback so a `curl` or `bin/btw` can send one too. Kept
 * short and to a safe alphabet: it is used as a map key and echoed back.
 */
function idempotencyKey(req: IncomingMessage, body: Record<string, unknown>): string | undefined {
  const raw = req.headers['idempotency-key'] ?? body.key;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return undefined;
  const key = value.trim().slice(0, 100);
  return /^[\w.:-]{8,100}$/.test(key) ? key : undefined;
}

/** A skill id: what `/name` or `/plugin:name` accepts, and nothing else. */
const SKILL_ID = /^[a-z0-9][\w.-]{0,63}(:[a-z0-9][\w.-]{0,63})?$/i;

function skillList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && SKILL_ID.test(v)))].slice(0, 40);
}

/**
 * A model name from a browser, or the reason it is not one.
 *
 * `isKnownModel` and not membership of `MODELS`. `MODELS` is the escalation
 * ladder — four bare aliases, strongest first — and using it as the door's
 * allow-list rejected `claude-opus-5`, the spelling the CLI's own `--help`
 * offers as its example, and `opus[1m]`, the only way to ask for the 1M
 * window. Worse, the two doors disagreed about the refusal: the agent launcher
 * answered 400 while a per-phase override was dropped in silence and the phase
 * ran on the run's default, with nothing anywhere saying so.
 */
function modelProblem(value: unknown, field = 'model'): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return `${field} must be a string.`;
  if (!isKnownModel(value)) {
    return `${field} must name a Claude model: an alias (${MODELS.join(', ')}), a full id `
      + `(claude-opus-5), or either with the 1M window suffix (opus[1m]).`;
  }
  return null;
}

/** An effort level from a browser, or the reason it is not one. */
function effortProblem(value: unknown, field = 'effort'): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (!isEffort(value)) return `${field} must be one of: ${EFFORTS.join(', ')}.`;
  return null;
}

/**
 * A run-level permission mode from a browser, or the reason it is not one
 * (control-tower phase 11, #34). Refused, never dropped — the per-phase select
 * once dropped words silently and a phase boarded under a mode nobody chose.
 * `bypass` plus a mode is refused too: bypass is the ABSENCE of a mode, and
 * `spawn.ts` would quietly let the profile win over the word.
 */
function permissionModeProblem(value: unknown, profile: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (!(PERMISSION_MODES as readonly unknown[]).includes(value)) {
    return `permissionMode must be one of: ${PERMISSION_MODES.join(', ')}.`;
  }
  if (profile === 'bypass') {
    return 'permissionMode cannot be combined with the bypass profile: bypass runs with no permission mode at all.';
  }
  return null;
}

/**
 * A whole number in range, or the reason it is not one.
 *
 * Explicitly rejecting rather than coercing, because `Number(undefined)` is
 * NaN and `Number('')` is 0 — both of which used to reach the runner as a
 * setting the operator never chose.
 */
function intProblem(value: unknown, field: string, min: number, max: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  // `max` guarded: it comes from `flags.maxSessions`, and a comparison against
  // an undefined ceiling is silently `false` — i.e. no ceiling at all, which
  // is the opposite of what a clamp is for.
  const ceiling = Number.isFinite(max) ? max : min;
  if (!Number.isInteger(n) || n < min || n > ceiling) {
    return `${field} must be a whole number between ${min} and ${ceiling}.`;
  }
  return null;
}

/**
 * The session's environment from a browser (measured-console phase 6), or the
 * reason it is not one — the four judged on `start` and `settings` alike.
 * Silence (`undefined`, `null`, `''`) is never a problem: on `settings` it
 * clears the field back to its default, on `start` it is the default. Each
 * door reads the four off the body inline (`run-settings-parity.test.ts`
 * reads the case blocks as text).
 */
function sessionEnvProblem(body: Record<string, unknown>): string | null {
  const ab = body.cacheTtlAb;
  if (ab !== undefined && ab !== null && ab !== '' && !(CACHE_TTL_AB_MODES as readonly unknown[]).includes(ab)) {
    return `cacheTtlAb must be one of: ${CACHE_TTL_AB_MODES.join(', ')}.`;
  }
  return intProblem(body.keepWarmSec, 'keepWarmSec', 0, KEEP_WARM_MAX_SEC)
    ?? modelProblem(body.subagentModel, 'subagentModel')
    ?? intProblem(body.bashMaxOutput, 'bashMaxOutput', BASH_MAX_OUTPUT_MIN, BASH_MAX_OUTPUT_MAX)
    ?? wordProblem(body.humanStepMode, 'humanStepMode', HUMAN_STEP_MODES)
    ?? wordProblem(body.compaction, 'compaction', COMPACTION_MODES)
    ?? intProblem(body.compactionWindow, 'compactionWindow', COMPACTION_WINDOW_MIN, COMPACTION_WINDOW_MAX);
}

/** A word off its vocabulary, or silence (measured-console phase 12). */
function wordProblem(value: unknown, field: string, words: readonly string[]): string | null {
  if (value === undefined || value === null || value === '') return null;
  return words.includes(value as string) ? null : `${field} must be one of: ${words.join(', ')}.`;
}

/** The most links a launch sends back as shown (control-tower phase 139), and the longest one. */
const AUTO_OPEN_LINKS_MAX = 20;
const AUTO_OPEN_LINK_MAX = 2048;

/**
 * The launch form's `autoOpen`, or the reason it is not one (control-tower phase
 * 139): the links it showed in full and sends back, so the launch door may open a
 * plan's `auto-open: host` step on the machine. Refused whole and never trimmed
 * to fit — a list the door cannot read in full is a list nobody was shown in
 * full, and opening anything off it would break "shown in full first". Silence
 * (absent, or `null`) is a launch that opens nothing.
 */
function autoOpenProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return 'autoOpen must be an array of the links the launch form showed in full.';
  if (value.length > AUTO_OPEN_LINKS_MAX) return `autoOpen may name at most ${AUTO_OPEN_LINKS_MAX} links.`;
  if (value.some((link) => typeof link !== 'string' || link.length > AUTO_OPEN_LINK_MAX)) {
    return `every autoOpen link must be a string of at most ${AUTO_OPEN_LINK_MAX} characters.`;
  }
  return null;
}

/**
 * A retention word the vocabulary knows — a `WORKTREE_RETENTION` member or a
 * readable `ttl:<h>` — lower-cased; anything else is `undefined`, "you did
 * not say". Membership is asked of the owner's coercer because the vocabulary
 * is OPEN (the ttl member has a parameter), and a word the coercer had to
 * fall back on is dropped rather than stored: a typo must never be the reason
 * a tree was deleted.
 */
function retentionWord(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const word = value.trim().toLowerCase();
  return word && retentionOf(word) === word ? word : undefined;
}

/**
 * How much operator prose one attempt's addendum may carry.
 *
 * Generous — it is a paragraph or two of instruction, not a document — but
 * bounded, because it is written into a run checkpoint that is re-read and
 * re-serialised on every tick, and an unbounded string on that path is a way to
 * make a console slow that nobody would ever look for.
 */
const ADDENDUM_MAX = 8_000;

/**
 * The first thing wrong with a per-phase options object, or null.
 *
 * `phaseOptions()` below still filters — defence in depth, since it is what
 * actually builds the argv — but a filter alone means a typo disappears
 * quietly. This runs first so the browser is told.
 */
function phaseOptionsProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, 500)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const problem = modelProblem(item.model, `phase ${key} model`)
      ?? effortProblem(item.effort, `phase ${key} effort`)
      // console-token-usage C1: the run door's own words and bounds, per phase.
      ?? wordProblem(item.compaction, `phase ${key} compaction`, COMPACTION_MODES)
      ?? intProblem(item.compactionWindow, `phase ${key} compactionWindow`, COMPACTION_WINDOW_MIN, COMPACTION_WINDOW_MAX);
    if (problem) return problem;
    if (item.autoApprove !== undefined && typeof item.autoApprove !== 'boolean') {
      return `phase ${key} autoApprove must be true or false.`;
    }
    // …and C2: a phase's claude.ai connectors are a choice either way, never a guess.
    if (item.claudeAiConnectors !== undefined && typeof item.claudeAiConnectors !== 'boolean') {
      return `phase ${key} claudeAiConnectors must be true or false.`;
    }
  }
  return null;
}

/**
 * Per-phase choices from a browser.
 *
 * Everything is checked against a known set rather than passed through: these
 * values end up in a child process's argv, so "whatever the client sent" is not
 * an acceptable definition of any of them.
 */
function phaseOptions(value: unknown, service: Service): Record<string, PhaseOptions> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, PhaseOptions> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, 500)) {
    const phase = Number(key);
    if (!Number.isInteger(phase) || phase <= 0) continue;
    const option = onePhaseOptions(raw, service);
    if (Object.keys(option).length) out[String(phase)] = option;
  }
  return out;
}


/**
 * ONE phase's choices, coerced.
 *
 * Lifted out of `phaseOptions` when Retry-with-edits arrived needing exactly
 * this and nothing else. Not duplicated: a second copy of a coercion table
 * whose whole job is to keep unvetted values out of a child's argv is a second
 * place for a field to be forgotten, and the field that gets forgotten is the
 * one nobody thought was dangerous.
 */
function onePhaseOptions(raw: unknown, service: Service): PhaseOptions {
  const option: PhaseOptions = {};
  if (!raw || typeof raw !== 'object') return option;
  const item = raw as Record<string, unknown>;
  if (typeof item.model === 'string' && isKnownModel(item.model)) option.model = item.model;
  if (isEffort(item.effort)) option.effort = item.effort;
  if (typeof item.permissionMode === 'string'
      && (PERMISSION_MODES as readonly string[]).includes(item.permissionMode)) {
    option.permissionMode = item.permissionMode;
  }
  if (Array.isArray(item.tools)) {
    const tools = item.tools.filter((t): t is string => typeof t === 'string' && /^[A-Za-z_][\w]{0,63}$/.test(t));
    if (tools.length) option.tools = [...new Set(tools)].slice(0, 40);
  }
  const skills = skillList(item.skills);
  if (skills?.length) option.skills = skills;
  // Only ever written when true: `skillsOff: false` and absent mean the same
  // thing, and storing the false would put a key in every phase's options and
  // make the emptiness check in `phaseOptions` claim the operator chose something.
  if (item.skillsOff === true) option.skillsOff = true;
  const servers = mcpList(item.mcpServers, service);
  if (servers?.length) option.mcpServers = servers;
  // Only ever written when true, exactly as `skillsOff` is and for the same
  // reason: a stored `false` would claim the operator chose something.
  if (item.mcpOff === true) option.mcpOff = true;
  // Both values are stored here, unlike `mcpOff` — because this is the ONE
  // level that can overrule the plan, and "the operator said continue for
  // this phase" has to be distinguishable from "nobody said anything", which
  // would fall through to a plan that says require.
  if (isMcpPolicy(item.mcpPolicy)) option.mcpPolicy = item.mcpPolicy;
  // Plugin kinds (measured-console phase 27): the owner's words only, once each.
  if (Array.isArray(item.plugins)) {
    const kinds = [...new Set(item.plugins.filter(isPluginKind))];
    if (kinds.length) option.plugins = kinds;
  }
  // Both values stored, same reasoning as `mcpPolicy` one line up: the phase
  // is the one level that can overrule the plan's and the console's answer,
  // so "ask me in this phase" (false) is a choice, never silence.
  if (typeof item.autoApprove === 'boolean') option.autoApprove = item.autoApprove;
  // Both values again, and for `autoApprove`'s reason: "fan out in this phase"
  // and "not in this phase" are each a choice about one phase's work, and
  // silence is what inherits the run's answer.
  if (typeof item.ultracode === 'boolean') option.ultracode = item.ultracode;
  // Who compacts this phase and at what window (console-token-usage C1): each
  // kept only when it is a word of the vocabulary or a whole number inside the
  // CLI's bounds — the most specific of `resolveCompaction`'s five levels.
  if ((COMPACTION_MODES as readonly unknown[]).includes(item.compaction)) {
    option.compaction = item.compaction as CompactionMode;
  }
  const window = item.compactionWindow === '' || item.compactionWindow === null ? Number.NaN : Number(item.compactionWindow);
  if (Number.isInteger(window) && window >= COMPACTION_WINDOW_MIN && window <= COMPACTION_WINDOW_MAX) {
    option.compactionWindow = window;
  }
  // claude.ai connectors (C2): both values, `ultracode`'s reason — "not in
  // this phase" under a run that loads them is a choice.
  if (typeof item.claudeAiConnectors === 'boolean') option.claudeAiConnectors = item.claudeAiConnectors;
  return option;
}

/**
 * One of the words the run's cloud-review vocabulary holds, or nothing.
 *
 * Membership rather than a ternary chain, because the list is the owner's
 * (`shared/run-lifecycle.js`) and a route that spelled the words again would be
 * the copy `vocab-owners.test.ts` exists to prevent.
 */
function ultraReviewMode(value: unknown): UltraReviewMode | undefined {
  return typeof value === 'string' && (ULTRA_REVIEW_MODES as readonly string[]).includes(value)
    ? value as UltraReviewMode
    : undefined;
}

/** The tier whose press, through the owner's door, needs the key touched inside five minutes. */
const HIGH_RISK = RISK_TIERS[2];

/**
 * The one door check (control-tower phase 131, #208; made real by 148), read
 * before any route runs, so a route can neither forget it nor answer first.
 * True when it answered the request itself.
 *
 *   - an owner-key route (`self`) decides its own door: only an agent's is
 *     refused here;
 *   - on a console with no owner key a person's press is what it always was,
 *     and an agent's presses only what the plan's manifest already allows;
 *   - on a console with a key the door table decides. A press the door may
 *     make goes ahead — the owner's HIGH-risk press only with the key touched
 *     inside five minutes (401, `reassert`). One it may not make is written
 *     down as a REQUEST for the owner (202): never applied, never dropped.
 */
async function doorCheck(
  service: Service, req: IncomingMessage, res: ServerResponse, reading: DoorReading, pressed: AuthorityRoute, path: string,
): Promise<boolean> {
  const agent = isAgentDoor(reading.door);
  const refuse = (error: string): true => {
    service.noteDoorRefused?.(reading, pressed, path);
    json(res, 403, { error, door: reading.door, press: pressed.verb, authority: pressed.authority });
    return true;
  };
  if (pressed.self) {
    return agent ? refuse(authorityRefusal(reading, pressed, { mode: OWNER_DOOR_MODES[0], manifest: false }) ?? pressed.summary) : false;
  }
  // A row no agent's door ever presses (steady-console phase 26): a
  // delegation's grant and the evaluator turned off — refused in every mode,
  // under any manifest or delegation, and never written down as a request a
  // later confirmation could turn into the act.
  if (pressed.agentsRefused && agent) {
    return refuse(authorityRefusal(reading, pressed, { mode: OWNER_DOOR_MODES[0], manifest: false })
      ?? `${pressed.summary.split(' — ')[0]} is a person's to press: the ${reading.door} door never presses it.`);
  }
  const mode = ownerDoorMode();
  if (mode === OWNER_DOOR_MODES[0] && !agent) return false;
  let body: Record<string, unknown>;
  try {
    body = await readBody(req);
  } catch {
    json(res, 413, { error: 'That body is over 256 KB.' });
    return true;
  }
  // A press that names a delegation (steady-console phase 26, #564, N-23) is
  // carried as a manifest's is — a gate's approval or a card's answer, through
  // a door a delegate presses from — and the route's service then reads the
  // grant live and refuses what it does not carry. A lane never acts as one.
  const carried = typeof service.delegationCarries === 'function' ? service.delegationCarries(reading, pressed, body) : 'none';
  if (typeof carried === 'object') return refuse(carried.refusal);
  if (mode === OWNER_DOOR_MODES[0]) {
    const refusal = authorityRefusal(reading, pressed, {
      mode, manifest: carried === 'carry' || service.manifestNamesPress?.(reading, pressed, path) === true,
    });
    return refusal ? refuse(refusal) : false;
  }
  const authority = agent || typeof service.pressAuthorityOf !== 'function'
    ? pressed.authority
    : service.pressAuthorityOf(pressed, path, body);
  if (authority === null) return false;
  // A grant's press is priced by its OWN cell — wall × family × scope —
  // rather than the verb's flat tier (control-tower phase 149), and a never
  // cell or a capability through a paired device is refused here, with why.
  const priced = typeof service.pressRiskFor === 'function' ? service.pressRiskFor(reading, pressed, path, body) : null;
  if (priced?.refusal) return refuse(priced.refusal);
  const risk = priced?.risk ?? pressed.risk ?? pressRiskOf(authority);
  const manifest = carried === 'carry' || service.manifestNamesPress?.(reading, pressed, path) === true;
  const verdict = doorMay(reading.door, authority, { risk, mode, manifest });
  if (verdict === 'refuse') {
    return refuse(authorityRefusal(reading, pressed, { mode, manifest }) ?? `the ${reading.door} door presses nothing`);
  }
  if (verdict === 'press') {
    if (reading.door === 'owner' && risk === HIGH_RISK && reading.fresh !== true) {
      json(res, 401, {
        error: `${pressed.summary.split(' — ')[0]} carries high risk: touch your owner key again — the last touch was over five minutes ago.`,
        reassert: true, press: pressed.verb, authority,
      });
      return true;
    }
    return false;
  }
  // A request is written for the owner to confirm, so it must come from this
  // app as any press must — the console's header and the same origin — or a
  // page on another site could plant one for the owner to confirm.
  const forged = guardMutation(req, null);
  if (forged) { json(res, 403, { error: forged }); return true; }
  // The label is the door's proof alone — the reading's name, else the
  // transport's class of asker — never the body's own `by` (#277): a script
  // that says `by: the owner` is recorded as `script`, and what it calls
  // itself rides beside as a claim the owner reads quoted.
  const offered = typeof body.by === 'string' ? body.by.trim().slice(0, ACTOR_LABEL_MAX) : '';
  const outcome = typeof service.requestAuthority === 'function'
    ? service.requestAuthority(reading, pressed, {
      method: req.method ?? 'POST', path, body, authority, risk,
      label: reading.label ?? actorOfRequest(req, service.flags).by,
      ...(offered ? { claims: offered } : {}),
    })
    : { status: 403, answer: { error: `${pressed.summary.split(' — ')[0]} is the owner's to press, and this console records no requests.` } };
  json(res, outcome.status, outcome.answer);
  return true;
}

/**
 * Press a CONFIRMED request again, as the owner (control-tower phase 148): the
 * same method, path and body the asker sent, through this router, with the
 * door marked the owner's (`owner-confirm`) — so every check a route makes
 * reads the owner, and nothing the asker's door could not do is done twice.
 */
async function pressConfirmed(
  ctx: ApiContext, request: { method: string; path: string; body: Record<string, unknown> }, owner: DoorReading, host: string,
): Promise<{ status: number; answer: unknown }> {
  const encoded = Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');
  const fake = Object.assign(Readable.from([encoded]), {
    method: request.method,
    url: request.path,
    headers: { 'x-phase-console': '1', host, 'content-type': 'application/json', 'content-length': String(encoded.length) },
    socket: { remoteAddress: '127.0.0.1' },
  });
  markReplay(fake, owner);
  let status = 0;
  const chunks: Buffer[] = [];
  const res = {
    req: fake,
    statusCode: 200,
    headersSent: false,
    writeHead(code: number) { status = code; this.statusCode = code; this.headersSent = true; return this; },
    setHeader() { return this; },
    getHeader() { return undefined; },
    removeHeader() {},
    write(chunk: string | Buffer) { chunks.push(Buffer.from(chunk)); return true; },
    end(chunk?: string | Buffer) { if (chunk) chunks.push(Buffer.from(chunk)); this.writableEnded = true; return this; },
    writableEnded: false,
    on() { return this; },
    once() { return this; },
    off() { return this; },
  };
  await handleApi(ctx, fake as unknown as IncomingMessage, res as unknown as ServerResponse, new URL(`http://${host}${request.path}`));
  const raw = Buffer.concat(chunks).toString('utf8');
  let answer: unknown = raw;
  try { answer = raw ? JSON.parse(raw) : null; } catch { answer = raw; }
  return { status: status || res.statusCode, answer };
}

/**
 * The first key is enrolled AT THE MACHINE: a loopback socket, a loopback
 * Host, and nothing a proxy or the fleet vouched for — a door of `local`.
 */
function atTheMachine(req: IncomingMessage, reading: DoorReading): boolean {
  return isLoopbackRequest(req) && reading.door === 'local' && isLoopbackHost(hostnameOf(req.headers.host));
}

/**
 * The API's one door. A body worth compressing is packed off the event loop
 * (control-tower phase 56, #75), so a route's `json(…)` may return before its
 * response has ended; this resolves only once it has — which is what every
 * caller of the old synchronous writer could assume.
 */
export async function handleApi(
  ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL,
): Promise<boolean> {
  const handled = await routeApi(ctx, req, res, url);
  await sendSettled(res);
  return handled;
}

async function routeApi(
  ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL,
): Promise<boolean> {
  const { service } = ctx;
  const path = url.pathname;
  if (!path.startsWith('/api/') && path !== '/events' && !path.startsWith('/hooks/') && !path.startsWith('/otel/')) return false;
  // The names this console answers to, for the write guards' Origin rule.
  ANSWERED_HOSTS.set(req, service?.flags?.remoteHosts ?? []);

  // A hook call is one request (steady-console phase 9, #536): its answer
  // closes the socket, so no socket a hook used is ever reused — the CLI
  // cannot write a later call onto one this server closed (`read ECONNRESET`,
  // and `onFailure: "block"` refusing the call over it). `index.ts` says the
  // same for an answer made before this router.
  if (path.startsWith('/hooks/')) { try { res.setHeader('connection', 'close'); } catch { /* already sent */ } }

  // A page's read passes its client's bucket before anything is read or built
  // (steady-console phase 43, #652 item 6): past it, `429` with `Retry-After`.
  // Hooks, POSTs, the stream, the CLI and scripts never meet a bucket; only
  // the listening server (`index.ts`) asks for one.
  if (ctx.limitPageReads && !admitPageRead(req, res, path)) return true;

  /* ---------------- the approval hook ---------------- */
  if (path === '/hooks/pre-tool-use') {
    // Deliberately not `guardWrite`: the caller is a `claude` child process,
    // which sends neither the console header nor an origin. Its credential is
    // the per-run bearer token, compared in constant time and dead the moment
    // the run ends.
    if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
    if (!service.approvals.verify(req.headers.authorization)) {
      const reason = service.approvals.armed() ? 'bad token' : 'no run is armed';
      const refused = await readBody(req).catch(() => null);
      log.warn('hook.rejected', { reason });
      json(res, 401, { error: 'bad or expired run token' });
      // A refusal from a session one of our runs launched is a run-level
      // fault, not a log line (#74) — the CLI does not block a tool on it.
      service.noteHookUnauthorised('pre-tool-use', refused, reason);
      return true;
    }
    // Authentication is unchanged — `verify` above still decides that. This
    // asks the second question the same token can answer: WHICH run sent it, so
    // the decision is made under that run's profile rather than under whichever
    // run happens to be current. One runner makes those the same; a pool does
    // not, and threading the id now is what keeps that change to one place.
    const hookRunId = service.approvals.runIdFor(req.headers.authorization);
    const hookInput = await readBody(req);
    let decided = await service.decideToolUse(hookInput, hookRunId);
    json(res, 200, decided);
    return true;
  }

  /* ---------------- the relay's transport (PermissionRequest) ---------------- */
  if (path === '/hooks/permission-request') {
    // Phase 14 (spike S2): the event a relay-armed child posts for every call
    // that reached the permission step. The approval hook's trust model — the
    // caller is a `claude` child with neither the console header nor an origin,
    // so `guardWrite` does not apply and the per-run bearer token, compared in
    // constant time, is the whole credential — plus the session hook's rule:
    // only from this machine. A request that arrived through the `--remote`
    // proxy is refused before the token is looked at, because a Serve handler
    // pointed at the wrong console must not expose a permission-deciding POST.
    if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
    const loopback = isLoopbackRequest(req, { inProcess: true });
    // A harness's flags may carry no remote hosts at all, which is a local-only
    // console — the same reading `classify` gives an empty list.
    const access = Array.isArray(service.flags.remoteHosts)
      ? classifyAccess(req, service.flags)
      : { ok: true as const, scope: 'local' as const };
    if (!loopback || !access.ok || access.scope !== 'local') {
      log.warn('hook.rejected', { reason: !loopback ? 'not loopback' : 'not local', hook: 'permission-request' });
      json(res, 403, { error: 'the permission hook is accepted from this machine only' });
      return true;
    }
    if (!service.approvals.verify(req.headers.authorization)) {
      const reason = service.approvals.armed() ? 'bad token' : 'no run is armed';
      const refused = await readBody(req).catch(() => null);
      log.warn('hook.rejected', { reason });
      json(res, 401, { error: 'bad or expired run token' });
      service.noteHookUnauthorised('permission-request', refused, reason);
      return true;
    }
    const permissionRunId = service.approvals.runIdFor(req.headers.authorization);
    json(res, 200, await service.decidePermissionRequest(await readBody(req), permissionRunId));
    return true;
  }

  /* ---------------- the closeout (Stop) hook ---------------- */
  if (path === '/hooks/stop') {
    // Same trust model as the approval hook above: the caller is a `claude`
    // child, its credential is the per-run bearer token, and `guardWrite`
    // deliberately does not apply.
    if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
    if (!service.approvals.verify(req.headers.authorization)) {
      const reason = service.approvals.armed() ? 'bad token' : 'no run is armed';
      const refused = await readBody(req).catch(() => null);
      log.warn('hook.rejected', { reason });
      json(res, 401, { error: 'bad or expired run token' });
      service.noteHookUnauthorised('stop', refused, reason);
      return true;
    }
    const stopRunId = service.approvals.runIdFor(req.headers.authorization);
    json(res, 200, await service.decideStop(await readBody(req), stopRunId));
    return true;
  }

  /* ---------------- the compaction hooks (measured-console phase 12, A10) ---------------- */
  if (path === '/hooks/compact') {
    // The Stop hook's trust model: a `claude` child, the per-run bearer token.
    if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
    if (!service.approvals.verify(req.headers.authorization)) {
      log.warn('hook.rejected', { reason: service.approvals.armed() ? 'bad token' : 'no run is armed', hook: 'compact' });
      json(res, 401, { error: 'bad or expired run token' });
      return true;
    }
    json(res, 200, service.noteCompaction(await readBody(req), service.approvals.runIdFor(req.headers.authorization)));
    return true;
  }

  /* ---------------- the OpenTelemetry receiver (measured-console phase 19) ---------------- */
  if (path === '/otel/v1/logs' || path === '/otel/v1/metrics') {
    // A session's OTLP/HTTP JSON exporter, pointed here by `childEnv`. Its
    // credential is the run's telemetry bearer, which the receiver checks; the
    // socket must be this machine's, and the body is read to 1 MB and no more.
    if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
    if (!isLoopbackRequest(req)) { json(res, 403, { error: 'the telemetry receiver answers this machine only' }); return true; }
    // A declared length past the bound is refused unread; an undeclared one is read to the bound.
    const declared = Number(req.headers['content-length']);
    const body = Number.isFinite(declared) && declared > OTEL_BODY_LIMIT ? null : await readRawBody(req, OTEL_BODY_LIMIT);
    if (!body) { json(res, 413, { error: 'an export is at most 1 MB' }); return true; }
    const encoding = req.headers['content-encoding'];
    const answer = service.otelExport(
      path.endsWith('/logs') ? 'logs' : 'metrics', req.headers.authorization, req.headers['content-type'], body,
      Array.isArray(encoding) ? encoding.join(',') : encoding,
    );
    json(res, answer.status, answer.body);
    return true;
  }
  if (path.startsWith('/otel/')) { json(res, 404, { error: 'OTLP traces are not received here' }); return true; }

  /* ---------------- the ingest probe (control-tower phase 50, #86) ---------------- */
  if (path === '/hooks/declaration') {
    // The caller is `phase-outcome.sh`, run by a session on this machine,
    // supervised or not — so no run token (a hand session has none) and no
    // console header. The presence hook's trust model: loopback, and never
    // through the `--remote` proxy. What it may ask is bounded by the service,
    // which reads the refs from the staged file in ITS OWN state directory and
    // never from this body (`declared-probe.ts`): the door makes the console
    // ask sooner what its timer would have asked anyway.
    if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
    const loopback = isLoopbackRequest(req, { inProcess: true });
    const access = Array.isArray(service.flags.remoteHosts)
      ? classifyAccess(req, service.flags)
      : { ok: true as const, scope: 'local' as const };
    if (!loopback || !access.ok || access.scope !== 'local') {
      log.warn('hook.rejected', { reason: !loopback ? 'not loopback' : 'not local', hook: 'declaration' });
      json(res, 403, { error: 'a declaration is probed for a session on this machine only' });
      return true;
    }
    const answer = await service.probeDeclaration(await readBody(req));
    json(res, answer.status, answer);
    return true;
  }

  /* ---------------- the session-presence hook ---------------- */
  if (path === '/hooks/session') {
    // The caller is `scripts/session-hook.sh`, run by Claude Code for ANY
    // session on this machine — there is no run, so no run token; it is not a
    // browser, so no console header or origin. What it has instead: it is on
    // this machine. The console binds to 127.0.0.1, so every socket is
    // loopback; the one other way in is the `--remote` proxy, and a request
    // that arrived through it (the proxy's identity header, or a non-local
    // Host) is refused — presence forged from a phone could release a lock a
    // real session holds. Then the service caps the body and the rate.
    if (req.method !== 'POST') { json(res, 405, { error: 'POST only' }); return true; }
    const remote = req.socket?.remoteAddress ?? '';
    const loopback = isLoopbackRequest(req, { inProcess: true });
    const verdict = classifyAccess(req, service.flags);
    if (!loopback || !verdict.ok || verdict.scope !== 'local') {
      log.warn('hook.session-rejected', { reason: !loopback ? 'not loopback' : 'not local', remote });
      json(res, 403, { error: 'session presence is accepted from this machine only' });
      return true;
    }
    try {
      const record = service.ingestSessionEvent(await readBody(req));
      // A starting session is told who else is in its repository (REG-3 iv):
      // the hook copies `peers` into the session's additionalContext.
      const peers = record.lastEvent?.event === 'SessionStart' ? service.sessionPeersSentence(record) : null;
      // …and, once per run, that the queue waits on it (control-tower phase
      // 82, #119): the hook prints `notice` to the person in the session.
      const notice = record.lastEvent?.event === 'SessionEnd' ? null : service.sessionBlockingNotice(record);
      json(res, 200, {
        ok: true,
        session: { sessionId: record.sessionId, presence: service.sessions.presence(record.sessionId) },
        ...(peers ? { peers } : {}),
        ...(notice ? { notice } : {}),
      } satisfies SessionHookAnswer);
    } catch (error) {
      if (error instanceof HookPayloadError) json(res, 400, { error: error.message });
      else if (error instanceof HookRateError) json(res, 429, { error: error.message });
      else throw error;
    }
    return true;
  }

  /* ---------------- live updates ---------------- */
  if (path === '/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    let closed = false;
    // Declared before `stop` can run: a client that vanishes between the header
    // and the first write makes `send` call `stop` immediately, and reaching a
    // `const` declared further down would be a ReferenceError inside the very
    // handler whose job is to survive dead clients. The writer is built here for
    // the same reason — `stop` closes it.
    let ping: NodeJS.Timeout | undefined;
    let off: (() => void) | undefined;
    /**
     * A browser that navigated away, slept, or crashed leaves a socket that
     * fails under the next write; one that stopped READING leaves a socket that
     * accepts every write and holds it. The writer answers both — the first by
     * retiring this listener, the second by capping what it may hold first.
     */
    const writer = createSseWriter(res, { label: 'events', onDrop: () => stop() });
    // The stream's name: its hello carries it, and `POST /api/events/subscribe`
    // finds this writer by it. Held exactly as long as the stream is open —
    // `stop` drops it.
    const connection = registerSseConnection(writer);
    const stop = () => {
      if (closed) return;
      closed = true;
      if (ping) clearInterval(ping);
      writer.close();
      dropSseConnection(connection);
      off?.();
    };

    const send = (chunk: string): void => {
      if (closed || res.writableEnded || res.destroyed) { stop(); return; }
      writer.send(chunk);
    };

    // Partial `run:stream` frames are opt-in, per run. A surface that renders a
    // transcript asks for them; every other listener moves on `run:progress`
    // instead and never buffers a byte of output it will not paint. One
    // browser's stream serves all of its tabs, so `?stream=` may name a
    // comma-separated few, and the subscribe route changes them later.
    writer.subscribeMany(streamsOfParam(url.searchParams.get('stream')));

    // The reconnect delay, first (steady-console phase 7, N-58): one number
    // for every browser, so a console restart is not met by every tab at once.
    send(`retry: ${SSE_RETRY_MS}\n\n`);

    // Replay anything the client missed while reconnecting. Browsers resend the
    // last id automatically, so a dropped connection costs no events — which
    // matters once a run is streaming phase progress through here. A page that
    // reopens the stream itself cannot set that header, and says it as `?last=`.
    // The log holds each event's WIRE form, and a replay carries only the
    // newest run frame per run (N-58): an older one is superseded already.
    const lastSeen = replayCursorOf(req.headers['last-event-id'], url.searchParams.get('last'));
    const missed: { id: number; event: string; data: unknown }[] = [];
    for (const item of lastSeen === null ? [] : compactReplay(service.eventsSince(lastSeen))) {
      missed.push(item);
    }
    // A replay that would not fit is not written (N-58): it would pass the
    // writer's cap, retire this client, and the browser's reconnect would ask
    // for the same replay again — the "Reconnecting" loop. One `reset` instead,
    // at the cursor, which the page answers by refetching everything; its id
    // moves the browser's `Last-Event-ID` past what it will never be sent.
    const replayed = replayBytes(missed, writer.streams);
    const reset = replayed > SSE_REPLAY_MAX_BYTES;
    const cursor = service.eventCursor;
    if (reset) log.info('sse.replay-reset', { events: missed.length, bytes: replayed, cursor, from: lastSeen });

    send(`event: hello\ndata: ${JSON.stringify({
      generation: service.generation,
      cursor,
      replayed: reset ? 0 : missed.length,
      connection,
    })}\n\n`);
    if (reset) writer.event('reset', { cursor }, cursor);
    else for (const item of missed) writer.event(item.event, item.data, item.id);

    off = service.onEvent((event, data, id, wire) => {
      if (closed) return;
      // The wire form (N-58) — a run frame's summary, never its record. A
      // service that hands no wire form (a test's) is written as it emitted.
      writer.event(event, wire === undefined ? data : wire, id);
    });
    ping = setInterval(() => send(': ping\n\n'), 25_000);
    // The client may already have gone during the replay above, in which case
    // `stop` ran before either of these existed. Retire them now.
    if (closed) { clearInterval(ping); off(); }

    res.on('error', (error) => {
      if (!isClientDisconnect(error)) log.warn('sse.socket', { error });
      stop();
    });
    res.on('close', stop);
    req.on('close', stop);
    req.on('error', stop);
    return true;
  }

  // The door (control-tower phase 131, #208): read ONCE, from what the request
  // proves — a session's token, the supervisor's bearer, a device somebody
  // verified, else `local` — and stamped, so every actor this request's route
  // builds carries it whatever its body says. Then the one door check: an
  // agent's door on a route `AUTHORITY_ROUTES` names presses only what the
  // plan's manifest already allows. Before any route runs, so a route can
  // neither forget the check nor answer first.
  // (A harness that stands the router up with no Service behind it gets the
  // transport's reading alone: no token is anybody's there.)
  // A write from a page an earlier release served (#373): refused before the
  // door and before any route, so nothing it asks for is done. Only a page
  // sends the header; `distRev` is the build this console serves (a fake
  // service in a test may name its own).
  const outdated = path.startsWith('/api/')
    ? outdatedPress(req.method, req.headers[BUILD_REV_HEADER],
      (service as { servedRev?: () => string | null }).servedRev?.() ?? distRev())
    : null;
  if (outdated) {
    log.info('press.outdated', { path, page: outdated.build.page.slice(0, 12), console: outdated.build.console.slice(0, 12) });
    json(res, 409, outdated);
    return true;
  }

  const reading = stampDoor(req, typeof service.doorOf === 'function' ? service.doorOf(req) : transportDoor(req, service.flags ?? {}));
  const pressed = req.method && req.method !== 'GET' && req.method !== 'HEAD' ? authorityRouteOf(req.method, path) : null;
  if (pressed && await doorCheck(service, req, res, reading, pressed, path)) return true;

  const segments = path.replace(/^\/api\//, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [head, ...rest] = segments;

  try {

    /* ---------------- live updates: which runs a stream takes partials for ---------------- */
    // `POST /api/events/subscribe {connection, streams?: string[], stream?: string | null}`:
    // the stream whose hello carried `connection` takes `run:stream` partials
    // for exactly these runs from now on — `streams` when it is a list, else
    // `stream`; `[]`, `null` or neither takes none. One browser's stream serves
    // all of its tabs, so the set changes while the socket stays open, and this
    // changes it without a reopen and its replay. The cross-site check and no
    // flag: choosing what your own page is sent is display. A name this process
    // does not hold — the stream closed, or another console greeted it — is a
    // 404 with `reopen`, and the page opens `/events?stream=…&last=…` again.
    if (head === 'events') {
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'subscribe') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        let raw: unknown;
        try { raw = await readBody(req); } catch { json(res, 413, { error: 'That body is over 256 KB.' }); return true; }
        const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
        const connection = body.connection;
        if (typeof connection !== 'string' || !connection) {
          json(res, 400, { error: "connection must be the name the stream's hello frame carried" });
          return true;
        }
        const named: unknown = body.streams ?? (body.stream === undefined || body.stream === null ? [] : [body.stream]);
        if (!Array.isArray(named)) { json(res, 400, { error: 'streams must be a list of run ids' }); return true; }
        const runIds = named.filter((id): id is string => typeof id === 'string' && id !== '' && id.length <= SSE_MAX_RUN_ID_CHARS);
        if (runIds.length !== named.length || runIds.length > SSE_MAX_STREAMS) {
          json(res, 400, { error: `Name at most ${SSE_MAX_STREAMS} runs, each a run id of at most ${SSE_MAX_RUN_ID_CHARS} characters.` });
          return true;
        }
        const writer = sseConnection(connection);
        if (!writer) {
          json(res, 404, {
            error: 'No stream of this console is open under that name — open /events again with ?stream= and ?last=.',
            reopen: true,
          });
          return true;
        }
        writer.subscribeMany(runIds);
        json(res, 200, { ok: true, connection, streams: writer.streams } satisfies EventsSubscribeAnswer);
        return true;
      }
      json(res, 405, { error: 'POST /api/events/subscribe — the stream itself is GET /events' });
      return true;
    }

    /* ---------------- session + source directory ---------------- */
    /* ---------------- the owner key (control-tower phase 148, #208) ---------------- */
    // A passkey proves a press is the owner's. Ten routes, every one in both
    // editions and behind no capability flag — proving who you are is not a
    // capability — and every press among them in `AUTHORITY_ROUTES` as a
    // `self` row: the hook guard fences them from a session, and each holds
    // its own rule below.
    if (head === 'owner') {
      const owner = ownerState();
      const rp = service.ownerRelyingParty(req);
      const ownSession = reading.door === 'owner' && reading.proof === 'owner-session' && reading.sessionId
        ? (owner.sessions.live().find((session) => session.id === reading.sessionId) ?? null)
        : null;
      // GET /api/owner — the door's state here, the keys (no key material), this
      // browser's session, the requests waiting and the relying party this host names.
      if ((req.method === 'GET' || req.method === 'HEAD') && rest.length === 0) {
        json(res, 200, {
          state: ownerDoorState(reading),
          mode: ownerDoorMode(),
          keys: owner.registry.list(),
          session: ownSession,
          requests: owner.requests.open().map(requestView),
          relyingParty: rp.ok ? { id: rp.rpId, origin: rp.origin } : { refused: rp.reason },
        } satisfies OwnerView);
        return true;
      }
      if (req.method !== 'POST' && req.method !== 'DELETE') { json(res, 405, { error: 'GET /api/owner; the rest are POST, and a key is removed with DELETE' }); return true; }
      const refusal = guardCsrf(req);
      if (refusal) { json(res, 403, { error: refusal }); return true; }
      let body: Record<string, unknown> = {};
      try { body = await readBody(req); } catch { json(res, 413, { error: 'That body is over 256 KB.' }); return true; }
      const by = actorOfRequest(req, service.flags, body).by;
      // The owner's one press on a request: confirmed, it is pressed again as
      // asked, through the owner's door (`pressConfirmed`); refused, by nobody.
      if (req.method === 'POST' && rest[0] === 'requests' && rest.length === 3 && (rest[2] === 'confirm' || rest[2] === 'refuse')) {
        const answered = await service.answerOwnerRequest({ id: rest[1]!, answer: rest[2], reading, by },
          (request) => pressConfirmed(ctx, request, reading, req.headers.host ?? `127.0.0.1:${service.flags.port}`));
        json(res, answered.status, answered.body);
        return true;
      }
      const pressed = service.ownerPress(req, {
        method: req.method ?? 'POST', rest, reading, body, by, atTheMachine: atTheMachine(req, reading),
      });
      if (pressed?.cookie) res.setHeader('set-cookie', pressed.cookie);
      json(res, pressed?.status ?? 500, pressed?.body);
      return true;
    }

    if (head === 'state' && req.method === 'GET') {
      // The owner door as THIS request sees it (phase 148): `unlocked` when it
      // carries a live owner session.
      const state = service.state(parseInclude(url.searchParams.get('include'), STATE_INCLUDES));
      json(res, 200, (state && typeof state === 'object' ? { ...state, ownerDoor: ownerDoorState(reading) } : state) satisfies WireConsoleState);
      return true;
    }
    // `GET /api/engine`: the engine pool now — reads running, reads queued behind
    // them, the slot count. A plan page asks while its own read waits, so it can
    // say "computing the board (N queued)" instead of looking dead (#44).
    if (head === 'engine' && rest.length === 0 && req.method === 'GET') {
      json(res, 200, service.engineQueue());
      return true;
    }

    /* ---------------- session presence: the registry + the hook installer ---------------- */
    // `GET /api/sessions/registry`: every Claude session the hook reported for
    // this instance, with its presence and the plan+phase it works. Reading it
    // needs no flag — seeing who is in your repository is display.
    if (head === 'sessions' && rest[0] === 'registry' && req.method === 'GET') {
      json(res, 200, { sessions: service.registryViews() } satisfies SessionRegistryView);
      return true;
    }

    // `GET /api/sessions/<id>/events`: the raw hook payloads, in order. The
    // registry's record says what is true NOW; this says how it got that way,
    // which is the only form in which a presence bug is arguable. A read, so
    // no flag — and the credentials were filtered at the write, not here, so
    // there is nothing on this path that could forget to.
    if (head === 'sessions' && rest[1] === 'events' && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit'));
      json(res, 200, {
        sessionId: rest[0],
        events: service.sessionEvents(rest[0] ?? '', Number.isFinite(limit) && limit > 0 ? limit : undefined),
      } satisfies SessionEventsAnswer);
      return true;
    }
    // `POST /api/sessions/<id>/release` {hours?}: an operator says a terminal
    // session is not working in this repository (control-tower phase 82, #119)
    // — for `hours`, or for as long as it lives. The queue stops waiting on it
    // at once. Behind `--allow-run`: it decides what the autopilot may board.
    if (head === 'sessions' && rest[1] === 'release' && req.method === 'POST') {
      const refusal = guardRun(req, service);
      if (refusal) { json(res, 403, { error: refusal }); return true; }
      const body = (await readBody(req).catch(() => ({}))) as { hours?: unknown; by?: unknown };
      const hours = typeof body?.hours === 'number' ? body.hours : undefined;
      const record = service.releaseSessionHold(rest[0] ?? '', { hours, by: actorOfRequest(req, service.flags, body).by });
      if (!record) { json(res, 404, { error: `no session ${rest[0] ?? ''} in this console's registry` }); return true; }
      json(res, 200, { ok: true, sessionId: record.sessionId, holdReleased: record.holdReleased } satisfies SessionReleaseAnswer);
      return true;
    }
    // `GET /api/converge`: the convergence loop's standing — on or off for this
    // console, the sweep interval, what is queued, and its last pass per plan
    // (the Pulse's convergence line). Display only: no flag.
    if (head === 'converge' && req.method === 'GET') {
      json(res, 200, service.convergeStatus());
      return true;
    }
    // `GET /api/hooks-install`: is the session-presence hook in ~/.claude/settings.json?
    // `POST /api/hooks-install {action: install|uninstall}`: write it (or take it out) —
    // a write OUTSIDE the console's own state, so `--allow-writes` gates it.
    if (head === 'hooks-install') {
      if (req.method === 'GET') { json(res, 200, service.hooksStatus()); return true; }
      if (req.method === 'POST') {
        const refused = guardWrite(req, service);
        if (refused) { json(res, 403, { error: refused }); return true; }
        const body = await readBody(req) as { action?: string };
        const action = body.action === 'uninstall' ? 'uninstall' : body.action === 'install' ? 'install' : null;
        if (!action) { json(res, 400, { error: 'action must be install or uninstall' }); return true; }
        try {
          json(res, 200, action === 'install' ? service.installSessionHook() : service.uninstallSessionHook());
        } catch (error) {
          json(res, 409, { error: (error as Error).message });
        }
        return true;
      }
      json(res, 405, { error: 'GET or POST' });
      return true;
    }

    // `GET /api/hooks` (measured-console phase 28, D3): every hook the console
    // knows — the plugin's, the user's, the project's and a run's own — with
    // its event, source, `onFailure` and timeout, and each plan's hookify
    // rules as its row writes them and as they stand on disk. Display only:
    // reading what is installed needs no flag, and nothing here writes.
    if (head === 'hooks' && req.method === 'GET' && rest.length === 0) {
      json(res, 200, service.hooksInventory() satisfies HooksView);
      return true;
    }

    if (head === 'fs' && req.method === 'GET') {
      json(res, 200, listDirs(url.searchParams.get('path') ?? '') satisfies WireDirListing);
      return true;
    }

    /* ---------------- the repository browse surface ---------------- */
    // `GET /api/repo/<surface>`: the git facts the Repo destination renders —
    // `targets` (which repositories may be asked about at all), `graph`,
    // `branches`, `checkouts`, `diff` and `settles`.
    //
    // No flag, for the same reason `sessions/registry` needs none: seeing the
    // history of the repository you pointed this console at is DISPLAY. The
    // reads themselves are fenced in `server/git-browse.ts` — an allowlist of
    // directories chosen from the console's own state rather than from the
    // query string, validation of every ref and path, argv arrays, a built
    // environment, and a truncation flag beside every list.
    //
    // `repo=` names a target BY KEY (`root`, or a path relative to it), never
    // by directory. An unknown key is a 404 rather than a silent fall back to
    // the root, which would render one repository's history under another's
    // name.
    if (head === 'repo' && req.method === 'GET') {
      const surface = rest[0] ?? '';
      const query = url.searchParams;
      const repo = query.get('repo') ?? undefined;
      const count = (name: string, floor = 1): number | undefined => {
        // 🔴 ABSENCE is tested BEFORE the coercion, and that order is the whole
        // point: `query.get` answers `null` for a parameter nobody sent, and
        // `Number(null)` is `0`. With a floor of 1 that fell out as `undefined`
        // by luck — but the moment `unified` was given a floor of 0 to let an
        // explicit `unified=0` through, an ABSENT `unified` became `0` too, and
        // every default patch came back with no context lines at all. Fixing a
        // Low created a High. (P8 QA round 2.) An empty value is absence for
        // the same reason: `Number('')` is also 0.
        const raw = query.get(name);
        if (raw === null || raw.trim() === '') return undefined;
        const value = Number(raw);
        return Number.isFinite(value) && value >= floor ? value : undefined;
      };

      if (surface === 'targets') {
        json(res, 200, { targets: await service.repoTargets() } satisfies RepoTargets);
        return true;
      }

      if (surface === 'graph') {
        const graph = await service.repoGraph({
          repo,
          // Repeatable, and each one is checked for MEMBERSHIP of the
          // repository's own ref list downstream — a shape check alone would
          // still admit an arbitrary revision.
          refs: query.getAll('ref'),
          all: query.get('all') === '1',
          limit: count('limit'),
          cursor: query.get('cursor') ?? undefined,
        });
        if (graph === 'unknown-repo') { json(res, 404, { error: 'unknown repository' }); return true; }
        // Named refs, none of which this repository has. A 200 carrying the
        // DEFAULT graph would be a picture of something the caller did not ask
        // about. Partial resolution is a 200 — see `commitGraph`.
        if (!graph) { json(res, 400, { error: 'no such ref here' }); return true; }
        json(res, 200, graph satisfies RepoGraph);
        return true;
      }

      if (surface === 'branches') {
        const branches = await service.repoBranches(repo);
        if (!branches) { json(res, 404, { error: 'unknown repository' }); return true; }
        json(res, 200, branches satisfies RepoBranches);
        return true;
      }

      // Deliberately repository-WIDE and takes no `repo=`: the registry is one
      // fact about one object database, and asking it from a linked checkout
      // would return the same list under a different name.
      if (surface === 'checkouts') {
        const checkouts = await service.repoCheckouts();
        if (!checkouts) { json(res, 404, { error: 'no source directory' }); return true; }
        json(res, 200, checkouts satisfies RepoCheckouts);
        return true;
      }

      if (surface === 'diff') {
        const diff = await service.repoDiff({
          repo,
          base: query.get('base') ?? undefined,
          tip: query.get('tip') ?? undefined,
          path: query.get('path') ?? undefined,
          bytes: count('bytes'),
          // Floor ZERO, unlike every other count here: `--unified=0` is a real
          // and useful request (hunks with no context), and a `> 0` reader
          // dropped it as if it were a typo. (P8 QA round 1, Low.)
          unified: count('unified', 0),
        });
        if (diff === 'unknown-repo') { json(res, 404, { error: 'unknown repository' }); return true; }
        // One 400 for two causes — a ref that did not validate and a ref that
        // does not resolve here — on purpose: telling a caller WHICH of its
        // guesses had the right shape is an oracle for the next guess.
        if (!diff) { json(res, 400, { error: 'unusable range or path' }); return true; }
        json(res, 200, diff satisfies RepoDiff);
        return true;
      }

      if (surface === 'settles') {
        json(res, 200, service.repoSettles({
          limit: count('limit'),
          slug: query.get('slug') ?? undefined,
          runs: count('runs'),
          entries: count('entries'),
        }) satisfies RepoSettles);
        return true;
      }


      json(res, 404, { error: 'unknown repository surface' });
      return true;
    }

    /* ---------------- the issue estate ---------------- */
    // `GET /api/issues` — every repository this console stands on with whatever
    // issues are cached for it, and `POST /api/issues/refresh` to go and ask.
    //
    // No flag on either, for the same reason the repo surface needs none:
    // reading the issues of the repositories you pointed this console at is
    // DISPLAY, and a refresh reaches GitHub read-only through `gh`, which holds
    // its own credentials. Minting a plan session FROM these issues is a
    // different act and stays behind the ticket door's `--allow-agent`.
    //
    // The GET never fetches, so it never blocks on the network: a board renders
    // at whatever age its data has, and that age is in the payload. The POST is
    // header-guarded like every other state-changing verb here, and single-
    // flighted downstream, so two browsers pressing Refresh is one `gh` call.
    if (head === 'issues') {
      if (req.method === 'GET') {
        json(res, 200, service.issues.list() satisfies IssuesPayload);
        return true;
      }
      if (req.method === 'POST' && rest[0] === 'refresh') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        // A repository is named by its INVENTORY KEY — `root`, or the
        // root-relative submodule path — never by a directory and never by an
        // `owner/repo` the caller made up. An unknown key is a 404 rather than
        // a silent refresh of everything, which is the same rule the repo
        // surface follows and for the same reason.
        const key = typeof body.repo === 'string' && body.repo ? body.repo : undefined;
        const payload = await service.issues.refresh(key);
        if (payload === 'unknown-repo') { json(res, 404, { error: 'unknown repository' }); return true; }
        json(res, 200, payload satisfies IssuesPayload);
        return true;
      }
      json(res, 405, { error: 'GET /api/issues or POST /api/issues/refresh' });
      return true;
    }

    if (head === 'root') {
      if (req.method === 'GET') {
        json(res, 200, checkRoot(url.searchParams.get('path') ?? '') satisfies WireRootCheck);
        return true;
      }
      if (req.method === 'POST') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const path = String(body.path ?? '');
        // 409, not 400: the request is well-formed and the directory may be
        // perfectly valid. What is wrong is the state of THIS console — it
        // already belongs to another project — and a conflict is the status
        // that says so.
        const pinned = service.pinnedRefusal(path);
        if (pinned) { json(res, 409, { error: pinned, state: service.state() }); return true; }
        const check = service.open(path);
        json(res, check.ok ? 200 : 400, { check, state: service.state() });
        return true;
      }
    }

    // `GET /api/prefs/schema` (quiet-console phase 25): every preference and
    // machine-profile field, described (`shared/prefs-model.js`), with its
    // shipped default, the value the console runs with, where that came from,
    // whether a page can write it and the line that changes it. A read.
    if (head === 'prefs' && rest.length === 1 && rest[0] === 'schema' && req.method === 'GET') {
      json(res, 200, service.prefsSchema() satisfies PrefsSchemaAnswer);
      return true;
    }

    // A key sent as `null` goes back to its shipped default and leaves the file
    // (`savePreferences`, `savePrefs`' `unset`).
    if (head === 'prefs' && rest.length === 0 && req.method === 'POST') {
      const refusal = guardCsrf(req);
      if (refusal) { json(res, 403, { error: refusal }); return true; }
      const body = await readBody(req);
      // The git door, asked of the RESULTING shape — but only when this patch
      // is about the git shape at all.
      //
      // 🔴 Judging every patch against the merged shape locked an install that
      // was ALREADY in the bad pair out of its own settings page: with
      // `isolation: worktree` and `default-branch` on disk, a patch changing
      // the QA default, a ladder cap or a notify category merged into a
      // refusable shape and 400'd, so the one population this door exists for
      // could change nothing at all. A door that refuses a setting nobody was
      // editing is not a guard, it is a lock.
      // Flattened FIRST, so the door sees an `automation.git` edit exactly as
      // it sees a flat one — `savePreferences` accepts either shape, and a
      // guard that only knew the flat spelling would be a wall with a gate
      // beside it.
      const raw = body as Record<string, unknown>;
      const patch = { ...fromAutomation(raw.automation), ...raw };
      if ('isolation' in patch || 'gitMode' in patch) {
        const shape = { ...service.prefs, ...patch };
        const bad = gitDoorRefusal(shape as { isolation?: string; gitMode?: string });
        if (bad) { json(res, 400, { error: bad }); return true; }
      }
      // Attributed (phase 12): a changed policy answer is journalled with who
      // changed it — the actor rule, as every other mutating door records.
      json(res, 200, service.savePreferences(body, { by: actorOfRequest(req, service.flags, body).by }));
      return true;
    }

    /**
     * The answer to "your restart stopped these runs — shall I pick them up?"
     *
     * Run-class, like every other door that can start a session: answering
     * `continue` is asking this console to spend money, and the flag that
     * governs that is `--allow-run`. Answering `dismiss` needs the same flag
     * for a duller reason — a console that cannot run has nothing to dismiss,
     * so the question is never asked there in the first place.
     */
    if (head === 'boot-resume' && req.method === 'POST') {
      const refusal = guardRun(req, service);
      if (refusal) { json(res, 403, { error: refusal }); return true; }
      // `?? {}` because `readBody` answers `null` for an empty or unparseable
      // body, and a door that 500s on one is a door that reports a client's
      // typo as a server fault. (The same shape is reachable on many other
      // doors here and is not this phase's to fix; this one is new, so it
      // starts correct.)
      const body = (await readBody(req) ?? {}) as { decision?: unknown; runId?: unknown };
      const decision = body.decision === 'continue' ? 'continue'
        : body.decision === 'dismiss' ? 'dismiss' : null;
      if (!decision) {
        json(res, 400, { error: "decision must be 'continue' or 'dismiss'" });
        return true;
      }
      // A named run, or every run still waiting. "Continue all" is the answer
      // an operator gives most often and it must not be four presses.
      const asks = typeof body.runId === 'string'
        ? [...service.resumeAsks.values()].filter((a) => a.runId === body.runId)
        : [...service.resumeAsks.values()];
      for (const ask of asks) service.resumeDecisions.set(ask.runId, decision);
      // Converge again for the ones being picked up: the decision is a fact the
      // planner reads, so the same pass that deferred now relaunches. Dismissed
      // runs need no pass — nothing about them changed except that nobody is
      // being asked any more.
      if (decision === 'continue') {
        for (const slug of new Set(asks.map((a) => a.slug))) {
          void service.converger.converge(slug, 'button').catch(() => { /* reported on the run */ });
        }
      }
      json(res, 200, { answered: asks.map((a) => a.runId), decision } satisfies BootResumeAnswer);
      return true;
    }

    /* ---------------- a person's turn: the human-step verbs ----------------
     *
     * Control-tower phase 43. Reading is ungated — the steps carry no secret,
     * because nothing secret reaches the ledger. Every verb is a mutation with
     * the cross-site check and is attributed; `open` on the MACHINE is behind
     * `--allow-terminal` or `--allow-agent` (asked inside the service, which
     * answers the full URL for confirmation before anything opens), and a
     * command step's embedded terminal is behind the terminal's own gate.
     *
     *   GET  /api/human-steps[?open=1]
     *   POST /api/human-steps/:id/open     {where?: 'here'|'host', what?: 'url'|'command', confirm?: <the url>}
     *   POST /api/human-steps/:id/check    {note?} — never a secret: a body carrying one is refused (phase 133)
     *   POST /api/human-steps/:id/snooze   {minutes?}
     *   POST /api/human-steps/:id/cannot   {reason}
     *   POST /api/human-steps/:id/dismiss  {note?}
     *
     * The owner's moves (control-tower phase 133, #210) — `answer` and
     * `decline` are `AUTHORITY_ROUTES` rows, so an agent's door is refused
     * before any route runs; `ask` and `evidence` carry no authority, and an
     * agent's door is refused here instead (a session raises, a supervisor
     * reads — neither asks or attaches in a person's name):
     *   POST /api/human-steps/:id/answer   {option?, note?} — one of them at least
     *   POST /api/human-steps/:id/decline  {reason} — where the item allows it
     *   POST /api/human-steps/:id/ask      {text}
     *   POST /api/human-steps/:id/evidence {kind: note|image|file, text? | data (base64), mime?, name?}
     *
     * The check (control-tower phase 134, #211) — `check` only ASKS for one;
     * `override` is the ONE route that writes a verdict, the owner's, and
     * `rewrite` is the escalation's first way out. Both are `AUTHORITY_ROUTES`
     * rows:
     *   POST /api/human-steps/:id/override {note?} — Accept anyway: passed, the owner's, unverified
     *   POST /api/human-steps/:id/rewrite  {note?} — withdraw it; its raiser is resumed to send a new version
     *   POST /api/human-steps/:id/undo     {} — turn-by-turn phase 5: a running check taken back; the item
     *        returns to To do (or Redo), and a verdict arriving after it is dropped by its attempt
     *   POST /api/human-steps/suspected    {slug, phase} — phase 44: a silent lane's suspected
     *        person's turn made a step on a person's request (the inbox's silent row posts it)
     */
    // Your turn's one read (control-tower phase 132, #209): every inbox row
    // that asks a person for an act, as ONE item per thing to do, grouped,
    // with the ledger's detail. A read — unguarded like the rest.
    // `?seen=<ISO>` (control-tower phase 136): the person's last look, which
    // the headline's handled count is taken from. `GET /api/turn/:id` explains
    // one item — what it asks, its guide, its attempts, why it is a person's.
    if (head === 'turn') {
      if (req.method === 'GET' && rest.length === 0) {
        // The page's read: answered from the last build when a rebuild is slow
        // (#681), and with a 304 from the turn's inputs before any build (#652).
        const seen = url.searchParams.get('seen');
        await sendPage(req, res, service.turnEtag(seen), async () => wireAnswer<WireTurnAnswer>(await service.turnEntity(seen, { soon: true })));
        return true;
      }
      if (req.method === 'GET' && rest.length === 1) {
        const answer = await service.turnItemExplain(rest[0]!);
        // The service types the item loosely (`Record<string, unknown>`), so this names the wire, unchecked.
        if (answer.ok) json(res, 200, answer as TurnExplainAnswer);
        else json(res, answer.status, { error: answer.error });
        return true;
      }
      // A person's word on any open item (2026-10-20): *I can't do this*
      // `{reason}`, *Hand it to the AI* `{note?}`, a comment to the AI `{text}`.
      // A person's only — a session or the supervisor raises an item and is
      // told how it ended; neither speaks for the person who would answer it.
      if (req.method === 'POST' && rest.length === 2 && (rest[1] === 'cannot' || rest[1] === 'hand-off' || rest[1] === 'note')) {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const reading = stampedDoor(req) ?? transportDoor(req, service.flags ?? {});
        if (isAgentDoor(reading.door)) {
          json(res, 403, {
            error: `This is the person's word on an item — this request proves it is a `
              + `${reading.door === 'session' ? "session's" : "supervisor's"}, which raises an item and is told how it ended.`,
            door: reading.door,
          });
          return true;
        }
        const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
        const actor = actorOfRequest(req, service.flags, body);
        const opts = { by: actor.by, actor: pressActor(actor) };
        const result = rest[1] === 'cannot' ? await service.cannotTurnItem(rest[0]!, body, opts)
          : rest[1] === 'hand-off' ? await service.handOffTurnItem(rest[0]!, body, opts)
            : await service.noteTurnItem(rest[0]!, body, opts);
        if (result.ok) { json(res, 200, result satisfies TurnCannotAnswer | TurnHandOffAnswer | TurnNoteAnswer); return true; }
        json(res, result.status, { error: result.error });
        return true;
      }
      json(res, 405, { error: 'GET /api/turn · GET /api/turn/:id · POST /api/turn/:id/cannot|hand-off|note' });
      return true;
    }

    if (head === 'human-steps') {
      if (req.method === 'GET' && rest.length === 0) {
        json(res, 200, service.humanStepsView({ open: url.searchParams.get('open') === '1' }) satisfies HumanStepsList);
        return true;
      }
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'suspected') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
        const result = service.convertSuspectedStep(body, { by: actorOfRequest(req, service.flags, body).by });
        if (result.ok) { json(res, 200, result satisfies StepVerbAnswer); return true; }
        const { status, ...rest2 } = result;
        json(res, status, rest2);
        return true;
      }
      if (req.method === 'POST' && rest.length === 2) {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const [id, verb] = rest;
        // A person's question and a person's evidence: never an agent's door.
        const reading = stampedDoor(req) ?? transportDoor(req, service.flags ?? {});
        if ((verb === 'ask' || verb === 'evidence') && isAgentDoor(reading.door)) {
          json(res, 403, {
            error: `${verb === 'ask' ? 'A question' : 'Evidence'} is a person's to give — this request proves it is a `
              + `${reading.door === 'session' ? "session's" : "supervisor's"}, which raises an item and is resumed with its answer.`,
            door: reading.door,
          });
          return true;
        }
        let body: Record<string, unknown>;
        try {
          body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
        } catch {
          json(res, 413, { error: 'That body is over 256 KB — one piece of evidence is at most 160 KB.' });
          return true;
        }
        const actor = actorOfRequest(req, service.flags, body);
        const by = actor.by;
        const moves = { by, actor: pressActor(actor) };
        const result = verb === 'open' ? await service.openHumanStep(id, body, { by })
          : verb === 'check' ? await service.checkHumanStep(id, {
            ...moves, body, ...(typeof body.note === 'string' && body.note.trim() ? { note: body.note.trim().slice(0, 2_000) } : {}),
          })
            : verb === 'snooze' ? service.snoozeHumanStep(id, body, { by })
              : verb === 'cannot' ? service.cannotHumanStep(id, body, { by })
                : verb === 'dismiss' ? service.dismissHumanStep(id, body, { by })
                  : verb === 'answer' ? await service.answerHumanStep(id, body, moves)
                    : verb === 'decline' ? await service.declineHumanStep(id, body, moves)
                      : verb === 'ask' ? service.askHumanStep(id, body, moves)
                        : verb === 'evidence' ? service.attachHumanStepEvidence(id, body, moves)
                          : verb === 'override' ? await service.overrideHumanStep(id, body, moves)
                            : verb === 'rewrite' ? await service.rewriteHumanStep(id, body, moves)
                              // Turn-by-turn phase 5: a running check taken back.
                              : verb === 'undo' ? service.undoHumanStep(id, body, moves)
                              : verb === 'deny' ? await service.denyHumanStep(id, body, moves)
                                : verb === 'convert' ? await service.convertHumanStep(id, body, moves)
                                  // The scoped grant (control-tower phase 149): the door
                                  // and its freshness ride to the engine, which judges
                                  // the grant's own risk again.
                                  : verb === 'grant' ? await service.grantHumanStep(id, body, {
                                    ...moves, door: reading.door, ...(typeof reading.fresh === 'boolean' ? { fresh: reading.fresh } : {}),
                                  })
                                    : { ok: false as const, status: 404, error: `a step has no verb ${verb}` };
        if (result.ok) { json(res, 200, result satisfies StepVerbAnswer); return true; }
        const { status, ...rest2 } = result;
        json(res, status, rest2);
        return true;
      }
      json(res, 405, { error: 'GET /api/human-steps, POST /api/human-steps/suspected, or POST /api/human-steps/:id/<open|check|snooze|cannot|dismiss|answer|decline|ask|evidence|override|rewrite|undo|deny|convert|grant>' });
      return true;
    }

    /* ---------------- the scoped grants (control-tower phase 149) ---------------- */
    // Every grant is a row: who, which door, the item, the wall, the rule, the
    // scope, the end and exactly what it changed. A revoke takes authority
    // away, so it needs no owner door — the door table lets `local`, `device`
    // and the owner decline — and it undoes exactly what the row says.
    if (head === 'permissions' && rest[0] === 'grants') {
      if (req.method === 'GET' && rest.length === 1) {
        json(res, 200, service.grantsView() satisfies GrantsList);
        return true;
      }
      if (req.method === 'POST' && (rest.length === 2 && rest[1] === 'revoke-all' || rest.length === 3 && rest[2] === 'revoke')) {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
        if (bodyCarriesSecret(body)) { json(res, 400, { error: 'A reason never carries a token, a password or a code — nothing was revoked.' }); return true; }
        const by = actorOfRequest(req, service.flags, body).by;
        const result = rest[1] === 'revoke-all'
          ? service.revokeAllGrants(body, { by })
          : service.revokeGrant(decodeURIComponent(rest[1]!), body, { by });
        if (result.ok) { json(res, 200, result); return true; }
        const { status, ...answer } = result;
        json(res, status, answer);
        return true;
      }
      json(res, 405, { error: 'GET /api/permissions/grants, POST /api/permissions/grants/:id/revoke, or POST /api/permissions/grants/revoke-all' });
      return true;
    }

    /* ---------------- push notifications ---------------- */
    if (head === 'push') {
      // Reading the catalogue and the public key is harmless. Everything that
      // changes who gets woken is a mutation, and gets the cross-site check —
      // but not `--allow-writes`: subscribing a device writes nothing in a
      // repository, and a read-only console is exactly where you would want
      // to be told a run needs you.
      if (req.method === 'GET' && rest.length === 0) { json(res, 200, service.push.state()); return true; }

      if (req.method === 'POST') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const action = rest[0] ?? '';

        if (action === 'subscribe') {
          const result = service.push.subscribe(body.subscription, body.categories, body.label);
          if ('error' in result) { json(res, 400, result); return true; }
          json(res, 200, { device: result, state: service.push.state() } satisfies PushSubscribeAnswer);
          return true;
        }
        if (action === 'unsubscribe') {
          json(res, 200, {
            removed: service.push.unsubscribe(body.id ?? body.endpoint), state: service.push.state(),
          } satisfies PushUnsubscribeAnswer);
          return true;
        }
        if (action === 'categories') {
          const device = service.push.setCategories(body.id, body.categories);
          if (!device) { json(res, 404, { error: 'no such device' }); return true; }
          json(res, 200, { device, state: service.push.state() } satisfies PushDeviceAnswer);
          return true;
        }
        if (action === 'quiet') {
          // Delivery quiet hours for one device: `quiet` is `{ start, end,
          // allowUrgent }` or null to clear. Validation lives with the
          // register (`parseQuietHours`); a bad shape is a 400, not a coerce.
          const device = service.push.setQuiet(body.id, body.quiet);
          if (!device) { json(res, 404, { error: 'no such device' }); return true; }
          if ('error' in device) { json(res, 400, device); return true; }
          json(res, 200, { device, state: service.push.state() } satisfies PushDeviceAnswer);
          return true;
        }
        if (action === 'test') {
          json(res, 200, await service.push.test(String(body.id ?? '')));
          return true;
        }

        /* Answering from the notification itself.
         *
         * The ONE route a service worker may act through, and the reason the
         * payload can carry buttons at all. What arrives is a signed token —
         * minted over `(inbox item id, allowed verbs, expiry)` by
         * `push/actions.ts` — and the verb that was pressed. What does NOT
         * arrive is an endpoint, a method or a body: a worker that could be
         * told where to POST would be a request generator sitting in a
         * notification shade for as long as the operator left the card there.
         *
         * The capability check is deliberately NOT here. `performInboxAction`
         * reads the `flag` off the inbox action itself, so this route cannot
         * disagree with the card the same action is rendered on. It takes the
         * cross-site check like every other push mutation and nothing more.
         *
         * Every refusal is a plain status the worker treats identically — it
         * opens the console — so the sentences are for the log and for a
         * person reading it, not for a branch in the worker. */
        if (action === 'action') {
          const grant = readActionToken(body.token);
          if ('error' in grant) { json(res, 403, { error: grant.error }); return true; }

          const verb = String(body.action ?? '');
          if (!grant.verbs.includes(verb as never)) {
            // Signed, unexpired, and asking for something it was not minted
            // for. The token names its own verbs precisely so this is a
            // refusal rather than a lookup.
            json(res, 403, { error: 'that button was not offered by this notification' });
            return true;
          }
          if (!service.pushActions.claim(grant.nonce, Date.now() + PUSH_ACTION_TTL_MS)) {
            // A double-tap, or a notification answered on two devices. The
            // operations underneath refuse a second answer on their own; this
            // just makes the second one cheap and gives it an honest word.
            json(res, 409, { error: 'this notification has already been answered' });
            return true;
          }

          // A signed lock-screen action is the `device` door (phase 131,
          // #208): the token was minted for the push a person's device received.
          stampDoor(req, { door: 'device', label: 'notification', proof: 'push-token' });
          const outcome = await service.performInboxAction(
            grant.item, verb, 'notification', actorOfRequest(req, service.flags, { by: 'notification' }),
          );
          if (outcome.ok) { json(res, 200, outcome satisfies PushActionAnswer); return true; }
          json(res, outcome.status, { error: outcome.error });
          return true;
        }
      }
    }

    /* ---------------- outbound webhooks ---------------- */
    if (head === 'webhooks') {
      // Reading is ungated, like the MCP registry and the account list. What
      // comes back carries origins and masked tails, never a URL: each one is a
      // bearer credential for somebody's chat channel, and a console that hands
      // it back to any caller who can reach the port has leaked it.
      if (req.method === 'GET' && rest.length === 0) { json(res, 200, service.webhooks.state()); return true; }

      if (req.method === 'POST') {
        const refusal = guardWebhooks(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const action = rest[0] ?? '';

        if (action === 'add') {
          const result = service.webhooks.add(body.url, body.label, body.categories);
          if ('error' in result) { json(res, 400, result); return true; }
          json(res, 200, { hook: result, state: service.webhooks.state() } satisfies WebhookAnswer);
          return true;
        }
        if (action === 'remove') {
          json(res, 200, {
            removed: service.webhooks.remove(body.id),
            state: service.webhooks.state(),
          } satisfies WebhookRemoveAnswer);
          return true;
        }
        if (action === 'categories') {
          const hook = service.webhooks.setCategories(body.id, body.categories);
          if (!hook) { json(res, 404, { error: 'no such webhook' }); return true; }
          json(res, 200, { hook, state: service.webhooks.state() } satisfies WebhookAnswer);
          return true;
        }
        if (action === 'test') {
          json(res, 200, await service.webhooks.test(body.id));
          return true;
        }
      }
    }

    /* ---------------- the notification inbox ---------------- */
    if (head === 'notifications') {
      // Reads are unguarded like the rest of the read API. Mutations take the
      // cross-site check but NOT `--allow-writes`: marking a notification read
      // writes nothing in a repository, and a read-only console is exactly
      // where you would want to clear an inbox.
      if (req.method === 'GET') {
        json(res, 200, service.inbox({
          category: url.searchParams.get('category'),
          unreadOnly: url.searchParams.get('unread') === '1',
          limit: Number(url.searchParams.get('limit') ?? 50),
          before: url.searchParams.get('before'),
        }));
        return true;
      }

      if (req.method === 'POST' && rest[0] === 'read') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);

        // A scope marks read only what it matches — this is the auto-read a
        // run or plan page fires when you open it.
        //
        // The branch is chosen by which KEYS the body carries, never by whether
        // their values are usable. `{slug: ""}` is a page whose route has not
        // parsed yet, and reading it as "no scope" sends it down the bulk path,
        // where it clears the entire inbox — observed doing exactly that on a
        // scratch console. Asking to read *something* can never be answered by
        // reading *everything*: a blank scope reaches `markReadWhere`, which
        // matches nothing, and 0 records change.
        const scoped = SCOPE_KEYS.some((key) => key in body);
        if (scoped) {
          const str = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 128) : undefined);
          json(res, 200, service.markNotificationsReadFor({
            ...(str(body.slug) ? { slug: str(body.slug) } : {}),
            ...(str(body.category) ? { category: str(body.category) } : {}),
            ...(str(body.runId) ? { runId: str(body.runId) } : {}),
            ...(str(body.sessionId) ? { sessionId: str(body.sessionId) } : {}),
            ...(Number.isInteger(body.phase) ? { phase: Number(body.phase) } : {}),
          }));
          return true;
        }

        // No `ids` means every unread one — "mark all read" is the common case
        // and does not deserve the client enumerating an inbox to express it.
        const ids = Array.isArray(body.ids)
          ? body.ids.filter((v): v is string => typeof v === 'string').slice(0, 1_000)
          : null;
        json(res, 200, service.markNotificationsRead(ids));
        return true;
      }

      // Put back (#334): the named records become unread again. Only ids —
      // no scope, and no "all": an empty or missing list changes nothing.
      if (req.method === 'POST' && rest[0] === 'unread') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const ids = Array.isArray(body.ids)
          ? body.ids.filter((v): v is string => typeof v === 'string').slice(0, 1_000)
          : [];
        json(res, 200, service.markNotificationsUnread(ids));
        return true;
      }

      if (req.method === 'DELETE') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = url.searchParams.get('id');
        const scope = url.searchParams.get('scope');
        // Explicit or nothing: an unrecognised scope clears nothing rather than
        // falling through to the most destructive reading of it.
        if (id) { json(res, 200, service.clearNotifications({ id })); return true; }
        if (scope === 'read' || scope === 'all') { json(res, 200, service.clearNotifications(scope)); return true; }
        json(res, 400, { error: 'pass ?id=<id>, ?scope=read or ?scope=all' });
        return true;
      }
    }

    /* ---------------- restarting the console itself ---------------- */
    if (head === 'restart') {
      if (req.method === 'GET') { json(res, 200, service.restartReadiness() satisfies WireRestartReadiness); return true; }
      if (req.method === 'POST') {
        // Run-class, not write-class: this ends a process that may be
        // supervising agent sessions.
        const refusal = guardRun(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        // Derived, not supplied (SHD-3): the client used to send the literal
        // `'console'`, so a click, a script and a tailnet caller were one
        // record. The body may still offer a LABEL; the transport is read.
        const actor = actorOfRequest(req, service.flags, body);
        // `update: false` is the plain restart; anything else lets a console
        // that can update itself come back on the latest version, and
        // `whenIdle` lets a press made mid-run wait for the live sessions
        // instead of being refused. Both are answered at once with 202 — the
        // process goes down only once the update, or the wait, is over.
        // `session` is the id of the run session asking, when a session asks —
        // the CLI sends `$PE_SESSION_ID` — so the restart is attributed to it
        // and written onto its run (control-tower phase 48, #69).
        // `requireUpdate` (measured-console phase 13, #414): the update is
        // what was asked for (`phase-console update` sends it) — a fetch that
        // cannot reach the remote restarts nothing. Unsaid, `whenIdle` implies
        // it; `false` restarts on what the copy has whatever the fetch did.
        const outcome = service.restart(actor, body.force === true, {
          update: body.update !== false,
          ...(body.whenIdle === true ? { whenIdle: true } : {}),
          ...(typeof body.requireUpdate === 'boolean' ? { requireUpdate: body.requireUpdate } : {}),
          ...(typeof body.session === 'string' && body.session ? { session: body.session.slice(0, 128) } : {}),
        });
        json(res, outcome.ok ? (outcome.updating || outcome.waiting ? 202 : 200) : 409, outcome);
        return true;
      }
    }

    /* ---------------- stopping the console itself ---------------- */
    if (head === 'shutdown') {
      if (req.method === 'GET') { json(res, 200, service.shutdownReadiness() satisfies WireShutdownReadiness); return true; }
      if (req.method === 'POST') {
        // Deliberately `guardCsrf` and NOT `guardRun`, unlike restart. Turning
        // a process off is the one verb every console must have: gating it on
        // `--allow-run` would mean a read-only console — the common case — has
        // no off switch at all, which is the bug. The cross-site check still
        // applies, so another page cannot press it for you.
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        // An explicit confirmation in the body, so a bare POST — a stray curl, a
        // replayed request — cannot end the console by accident.
        if (body.confirm !== true) {
          json(res, 400, { error: 'pass {"confirm":true} — shutting the console down is not a default.' });
          return true;
        }
        // …and the strength, and the acknowledgement (SHD-1, SHD-2): `mode` is
        // `exit` (the default) or `unload` ("stay off"); `acknowledge: true`
        // is what a press over a non-empty inventory — and every `unload` —
        // must add. A refusal answers with the inventory it is about.
        const outcome = service.shutdown(actorOfRequest(req, service.flags, body), {
          mode: body.mode, acknowledge: body.acknowledge,
        });
        json(res, outcome.ok ? 200 : (outcome.status ?? 409), outcome);
        return true;
      }
    }

    /* ---------------- the terminal ---------------- */
    if (head === 'terminal') {
      // Deliberately above the "no source directory is open" wall below: a
      // shell is exactly what you want on a machine where there is nothing to
      // open yet.
      if (req.method === 'GET') { json(res, 200, service.terminalState() satisfies TerminalState); return true; }

      // Freeze / continue / stop one session — the runner's lane verbs at
      // session size, so a recovery agent mid-flight can be held or ended
      // politely instead of only killed. Same gate as DELETE: any session
      // capability admits the controls for sessions that exist.
      if (req.method === 'POST' && rest.length === 2 && ['freeze', 'thaw', 'stop'].includes(rest[1])) {
        const refusal = guardAnySession(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const by = actorOfRequest(req, service.flags, body).by;
        const outcome = rest[1] === 'freeze' ? service.terminals.freeze(rest[0], by)
          : rest[1] === 'thaw' ? service.terminals.thaw(rest[0])
          : service.terminals.stop(rest[0], by);
        json(res, outcome.ok ? 200 : 409, { ...outcome, state: service.terminalState() } satisfies TerminalVerbAnswer);
        return true;
      }

      if (req.method === 'POST') {
        // The body decides which gate applies, so it is read first; the
        // guards still run before anything is created or looked up.
        const body = await readBody(req);
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.slice(0, 64) : undefined;
        const kind = body.kind === 'claude' ? 'claude'
          : body.kind == null || body.kind === 'shell' ? 'shell'
          : null;
        if (kind === null) { json(res, 400, { error: "unknown session kind — 'shell' or 'claude'." }); return true; }

        // A briefing intent is a CLAUDE session's word, and `kind` DEFAULTS to
        // shell — so a caller that names an intent and forgets the kind was
        // handed a bare login shell with its briefing dropped on the floor.
        // The inbox's own "Start a QA session" shipped exactly that body and
        // toasted "done" over a `$SHELL -l` while the phase went unreviewed.
        // Refused rather than upgraded: a mint that guessed the kind from a
        // field would be spending --allow-agent on the strength of something
        // the shell path never reads. Answered HERE, beside the unknown-kind
        // 400 and ahead of the guards for the same reason it is — a body-shape
        // refusal reads nothing, creates nothing, and naming the real mistake
        // beats a 403 about a flag that was never the point.
        if (kind !== 'claude' && body.intent != null && body.intent !== '') {
          json(res, 400, {
            error: `intent (${AGENT_INTENTS.join(', ')}) is a claude-session field — send kind: 'claude'.`,
          });
          return true;
        }

        // Reattach goes by the session's own kind (mint checks it); a fresh
        // session goes by the kind being asked for.
        const refusal = sessionId ? guardAnySession(req, service)
          : kind === 'claude' ? guardAgent(req, service)
          : guardTerminal(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }

        let launch: LaunchSpec | undefined;
        if (!sessionId && kind === 'claude') {
          // A recovery names its target; the SERVER reads the board, the run,
          // the diagnosis and the lock and composes the briefing from those.
          // The browser never dictates what an agent session is told, and the
          // three guards (autopilot driving, already recovering, signed out)
          // live with the facts they are about.
          let recovery: RecoveryFacts | undefined;
          if (body.intent === 'recovery') {
            const parsed = parseRecoveryRequest(body);
            if (!parsed.ok) { json(res, parsed.status, { error: parsed.error }); return true; }
            const resolved = await service.resolveRecovery(parsed.request);
            if (!resolved.ok) {
              json(res, resolved.status, {
                error: resolved.error,
                ...(resolved.sessionId ? { sessionId: resolved.sessionId } : {}),
              });
              return true;
            }
            recovery = resolved.facts;
          }

          // Same split for a review, and the same reason: the browser names the
          // phase, the SERVER reads the plan, the handoff, the history and the
          // board. The guard that keeps a review independent lives with those
          // facts, not in the page that offered the button.
          let qa: QaFacts | undefined;
          if (body.intent === 'qa') {
            const parsed = parseQaRequest(body);
            if (!parsed.ok) { json(res, parsed.status, { error: parsed.error }); return true; }
            const resolved = await service.resolveQa(parsed.request);
            if (!resolved.ok) {
              json(res, resolved.status, {
                error: resolved.error,
                ...(resolved.sessionId ? { sessionId: resolved.sessionId } : {}),
              });
              return true;
            }
            qa = resolved.facts;
          }

          // The account, resolved HERE like the briefings above: the browser
          // names an id, the id is checked against the registry, and only the
          // environment the accounts module answers travels onto the spec.
          //
          // `auto` resolves against the meters exactly as `startRun` does, and
          // for the same reason: a recovery or a review is a session that
          // spends a window, so "the one with headroom" has to mean something
          // here too. It used to fall through to `undefined` — the machine
          // login — which is the WORST answer on the day you reach for auto,
          // because the machine login is usually the account you just spent.
          const chosen = accountChoice(body.accountId, service);
          const accountId = chosen === 'auto'
            ? service.accounts.pickAccount(null, typeof body.model === 'string' ? body.model : undefined)
              ?? undefined
            : chosen;
          const account = accountId
            ? { id: accountId, env: toStringEnv(await service.accounts.envFor(accountId)) }
            : undefined;

          // A resume names a CONVERSATION, and a conversation was had somewhere.
          // `--resume` resolves the id globally, so a resume started from the
          // console's own root does not fail — it succeeds in the wrong
          // directory, which is worse. The browser sends the id; the registry —
          // the same read-only view `GET /api/sessions/registry` serves —
          // answers where the session was working. An id the registry does not
          // know resolves to nothing and the mint behaves as it did before.
          const resumeId = typeof body.resume === 'string' ? body.resume : undefined;
          const known = resumeId
            ? service.sessionViews().find((view) => view.sessionId === resumeId)
            : undefined;
          const resumeTarget: ResumeTarget | undefined = known
            ? {
                ...(known.cwd ? { cwd: known.cwd } : {}),
                ...(known.plan ? { plan: { slug: known.plan.slug, phase: known.plan.phase } } : {}),
                ...(known.owner ? { owner: known.owner } : {}),
                ...(known.kind ? { kind: known.kind } : {}),
              }
            : undefined;

          // The issues, resolved HERE like the briefings and the account above:
          // the browser sends `owner/repo#12` refs, the inventory is the
          // allowlist they are looked up in, and only text this console already
          // held travels onto the prompt. A ref that resolves to nothing comes
          // back in `unknown` and the validator turns it into a 400 that names
          // it — never a session quietly briefed on fewer issues than were
          // chosen. Resolution is skipped entirely for a non-plan ticket, whose
          // validator refuses the field anyway.
          let resolvesIssues = body.intent === 'plan';
          const issues = resolvesIssues && Array.isArray(body.issues) && body.issues.length
            ? await service.issues.resolve(body.issues.map((ref) => String(ref)))
            : undefined;

          const built = buildAgentLaunch(body, {
            skills: () => service.skills(),
            scriptsDir: service.flags.scriptsDir,
            rootOpen: Boolean(service.store),
            // The root's PATH beside the fact that one is open: a QA session
            // derives its task inbox from it (`PE_TASKS_FILE`), and the healer's
            // mint already hands it over — a reviewer minted from the button
            // used to be the one session with no channel.
            ...(service.root?.ok ? { root: service.root.path } : {}),
            ...(recovery ? { recovery } : {}),
            ...(qa ? { qa } : {}),
            ...(issues ? { issues } : {}),
            ...(account ? { account } : {}),
            ...(resumeTarget ? { resumeTarget } : {}),
            // The plan wizard opens by reading this repository's ledgers — the
            // manifests, their twins and the rulings — digested by the service.
            ...(body.intent === 'plan' && service.store ? { plan: service.planFacts() } : {}),
          });
          if (!built.ok) { json(res, built.status, { error: built.error }); return true; }
          launch = built.launch;
        }

        const minted = await service.terminals.mint(sessionId, {
          cols: Number(body.cols), rows: Number(body.rows),
        }, launch);
        if (!minted.ok) { json(res, minted.status, { error: minted.error }); return true; }
        // The socket path travels with the ticket so the client never has to
        // hard-code it — one source of truth for where the terminal lives.
        json(res, 200, { ...minted, path: TERMINAL_PATH });
        return true;
      }

      if (req.method === 'DELETE') {
        const refusal = guardAnySession(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = url.searchParams.get('id') ?? rest[0] ?? '';
        // Two different verbs on the same record, and conflating them is how a
        // "tidy the list" button ends up killing a working session. `dismiss`
        // drops a record whose process is already gone and refuses on a live
        // one; the default closes the session.
        if (url.searchParams.get('action') === 'dismiss') {
          const outcome = service.terminals.dismiss(id);
          json(res, outcome.ok ? 200 : 409, { ...outcome, state: service.terminalState() });
          return true;
        }
        json(res, 200, { closed: service.terminals.kill(id), state: service.terminalState() } satisfies TerminalDeleteAnswer);
        return true;
      }
    }

    /* ---------------- reaching this console from a phone ----------------
     * Above the source-directory guard on purpose: whether Tailscale can reach
     * this machine has nothing to do with whether a docs root is open, and
     * Settings — where this renders — is the page you are on precisely when no
     * root is chosen yet. Behind the standard access gate like every other
     * read, which is the part worth stating: on a `--remote` console it answers
     * only to the proxy carrying an allowlisted login, so the device list is
     * not something an unauthenticated caller can ask for. It shells out, so it
     * can take a moment; Settings polls it only while it is open. */
    if (head === 'tailscale' && req.method === 'GET') {
      json(res, 200, (await tailscaleStatus(service.flags.port)) satisfies WireTailscaleStatus);
      return true;
    }

    /* ---------------- the consoles of this machine (zero-touch phase 17) ----------------
     * The census (FLT-5, FLT-6): every console the registry, the state
     * directories, the prefs files, the units and the launchers know of, one row
     * each, with the liveness word `phase-console list --json` prints for the
     * same row — both are `census()` itself. Above the source-directory guard:
     * an instance fact, read on Settings before any root is open. Behind the
     * access gate like every read; it names roots, never a secret. */
    if (head === 'instances' && req.method === 'GET' && rest.length === 0) {
      json(res, 200, service.instancesView() satisfies InstancesView);
      return true;
    }

    /* The machine profile (`~/.config/phase-console/fleet.json`, FLT-3), and
     * what THIS console takes from it — each field's source named, so an
     * override is visible rather than a surprise. Read-only here; it is written
     * by `instances.mjs profile-set` / `phase-console profile set`. */

    if (head === 'fleet' && rest[0] === 'profile' && rest.length === 1 && req.method === 'GET') {
      json(res, 200, service.fleetProfileView());
      return true;
    }

    /* ---------------- MCP servers ----------------
     * Above the source-directory guard for the same reason as accounts: the
     * registry is an INSTANCE fact, not a project one, and Settings — where
     * registration lives — is exactly where you are before a root is open. The
     * list is redacted by construction (`McpServerView` carries no secret and
     * no path); the mutating verbs are behind `--allow-mcp`. */
    if (head === 'mcp') {
      if (req.method === 'GET' && rest.length === 0) {
        json(res, 200, {
          servers: await service.readMcp(),
          allowMcp: service.flags.allowMcp,
          // What one attached server costs every turn, `scripts/mcp.env` (measured-console phase 27, D8).
          contextTokens: service.mcpSizing.surcharge,
        } satisfies McpState);
        return true;
      }
      // The catalog is a read, and deliberately ungated: browsing what exists
      // is how somebody decides whether to turn the flag on at all.
      if (req.method === 'GET' && rest[0] === 'catalog') {
        const query = url.searchParams.get('q') ?? '';
        const registry = url.searchParams.get('registry') !== '0';
        try {
          json(res, 200, (await searchCatalog(query, { includeRegistry: registry })) satisfies McpCatalogResult);
        } catch (error) {
          json(res, 502, { error: (error as Error).message });
        }
        return true;
      }
      if (req.method === 'POST' && rest[0] === 'refresh') {
        // A probe spawns a process per distinct server set, so it is a POST and
        // it is CSRF-guarded — but it is not behind `--allow-mcp`: re-checking
        // whether your own servers are up changes nothing.
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        try {
          json(res, 200, { servers: await service.refreshMcp(true) } satisfies McpServersAnswer);
        } catch (error) {
          json(res, 500, { error: (error as Error).message });
        }
        return true;
      }
      if (req.method === 'POST' && rest.length === 0) {
        const refusal = guardMcp(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        try {
          json(res, 200, { server: await service.addMcpServer(body) } satisfies McpServerAnswer);
        } catch (error) {
          json(res, 400, { error: (error as Error).message });
        }
        return true;
      }
      if (rest.length >= 1) {
        const id = rest[0];
        if (!MCP_ID_RE.test(id)) { json(res, 400, { error: 'not an MCP server id' }); return true; }

        if (req.method === 'DELETE' && rest.length === 1) {
          const refusal = guardMcp(req, service);
          if (refusal) { json(res, 403, { error: refusal }); return true; }
          json(res, 200, { removed: await service.removeMcpServer(id) } satisfies McpRemoveAnswer);
          return true;
        }
        if (req.method === 'PATCH' && rest.length === 1) {
          const refusal = guardMcp(req, service);
          if (refusal) { json(res, 403, { error: refusal }); return true; }
          const body = await readBody(req);
          try {
            const server = await service.patchMcpServer(id, body);
            if (!server) { json(res, 404, { error: `no MCP server called ${id}` }); return true; }
            json(res, 200, { server } satisfies McpServerAnswer);
          } catch (error) {
            json(res, 400, { error: (error as Error).message });
          }
          return true;
        }
        if (req.method === 'POST' && rest[1] === 'login' && rest.length === 2) {
          const refusal = guardMcp(req, service);
          if (refusal) { json(res, 403, { error: refusal }); return true; }
          // `accountId` is optional and names the PROFILE whose config dir the
          // token should land in — the operator saying "sign it in for the
          // identity my runs spend" rather than for this console's own. Absent
          // means the console's own dir, which is the one the health probe
          // reads, so the default keeps sign-in and status agreeing.
          const body = await readBody(req);
          try {
            json(res, 200, await service.beginMcpLogin(id, {
              ...(typeof body.accountId === 'string' && body.accountId ? { accountId: body.accountId } : {}),
              // `--no-browser` only for a person who is not at this machine
              // (#372): a browser the CLI opened would open here, unseen.
              remote: !atThisMachine(req, service),
            }) satisfies McpLoginStart);
          } catch (error) {
            json(res, 400, { error: (error as Error).message });
          }
          return true;
        }
        // The guided flow as it stands (#372) — the sheet's steps, the sign-in
        // page's address once the CLI printed it, the deadline, the ending.
        if (req.method === 'GET' && rest[1] === 'login' && rest.length === 2) {
          const flow = service.mcpLoginFlow(id);
          if (!flow) { json(res, 404, { error: `no sign-in for ${id} has been started on this console` }); return true; }
          json(res, 200, { flow } satisfies McpFlowAnswer);
          return true;
        }
        // The paste-back: the address the browser landed on, typed into the
        // CLI waiting for it. Never logged.
        if (req.method === 'POST' && rest[1] === 'login' && rest[2] === 'paste') {
          const refusal = guardMcp(req, service);
          if (refusal) { json(res, 403, { error: refusal }); return true; }
          const body = await readBody(req);
          try {
            json(res, 200, {
              flow: service.pasteMcpLogin(id, typeof body.url === 'string' ? body.url : ''),
            } satisfies McpFlowAnswer);
          } catch (error) {
            json(res, 400, { error: (error as Error).message });
          }
          return true;
        }
        if (req.method === 'POST' && rest[1] === 'acknowledge') {
          const refusal = guardCsrf(req);
          if (refusal) { json(res, 403, { error: refusal }); return true; }
          json(res, 200, { acknowledged: service.mcp.acknowledgeDrift(id) } satisfies McpAcknowledgeAnswer);
          return true;
        }
      }
      json(res, 405, { error: 'method not allowed' });
      return true;
    }


    /* ---------------- Claude accounts ----------------
     * Also above the source-directory guard, for the same reason as tailscale:
     * accounts are an instance fact, the header meters render on every page,
     * and Settings — where registration lives — is exactly where you are when
     * no root is open yet. The list is redacted by construction (`AccountView`
     * carries no token and no credential path); the mutating verbs are behind
     * `--allow-accounts`. */
    if (head === 'accounts') {
      if (req.method === 'GET' && rest.length === 0) {
        json(res, 200, {
          accounts: await service.listAccounts(),
          allowAccounts: service.flags.allowAccounts,
          // The removed registrations the learned store still answers for
          // (phase 15). Read defensively: an older service has no such method.
          tombstones: typeof service.accountTombstones === 'function' ? service.accountTombstones() : [],
        } satisfies AccountsState);
        return true;
      }
      if (req.method === 'POST' && rest[0] === 'login') {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const accountId = typeof body.accountId === 'string' && ACCOUNT_ID_RE.test(body.accountId)
          ? body.accountId : undefined;
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 64) : '';
        try {
          json(res, 200, await service.beginAccountLogin({
            ...(accountId ? { accountId } : {}),
            ...(name ? { name } : {}),
            // The person's answer to the machine-login warning (phase 13, #131).
            ...(body.confirm !== undefined ? { confirm: body.confirm } : {}),
            // Who pressed: the licence for the one check a finished sign-in may run (#541).
          }, actorOfRequest(req, service.flags, body)) satisfies AccountLoginStart);
        } catch (error) {
          json(res, 400, { error: (error as Error).message });
        }
        return true;
      }
      // Replace a token account's credential, keeping its id (control-tower
      // phase 13, #33) — the repair that used to mint a second account.
      // Registration-class, like adding one. 404 for no such account, 400 for
      // a request that will never work (no token, or an account with no token
      // to replace — a login is signed in again, through `login`).
      if (req.method === 'PUT' && rest.length === 2 && rest[1] === 'credential') {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = rest[0] ?? '';
        if (!ACCOUNT_ID_RE.test(id)) { json(res, 400, { error: 'Not an account id.' }); return true; }
        const body = await readBody(req);
        const token = typeof body.token === 'string' ? body.token.trim() : '';
        if (!token) { json(res, 400, { error: 'Paste the new token from `claude setup-token`.' }); return true; }
        try {
          const view = await service.replaceTokenAccount(id, token);
          if (!view) { json(res, 404, { error: 'No such account.' }); return true; }
          json(res, 200, { account: view });
        } catch (error) {
          json(res, (error as { status?: number }).status ?? 400, { error: (error as Error).message });
        }
        return true;
      }
      if (req.method === 'POST' && rest[0] === 'refresh') {
        // A re-read, not a registration — CSRF only, so "I signed in over
        // there, look again" works on a read-mostly console too.
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        // No id means EVERY account. The panels ask that way — one press to
        // re-read the whole picture is the question an operator actually has,
        // and asking per-account in a loop is how a five-account console
        // spends its courtesy budget on a rate limit.
        if (body.accountId === undefined || body.accountId === null || body.accountId === '') {
          json(res, 200, { accounts: await service.refreshAllAccounts() } satisfies AccountRefreshAnswer);
          return true;
        }
        const id = typeof body.accountId === 'string' && ACCOUNT_ID_RE.test(body.accountId)
          ? body.accountId : DEFAULT_ACCOUNT_ID;
        const view = await service.refreshAccount(id);
        if (!view) { json(res, 404, { error: 'No such account.' }); return true; }
        json(res, 200, { account: view });
        return true;
      }
      // The operator's clearance of a RETIRED account (zero-touch-console
      // phase 8): the one transition out of the breaker's `retired`, for the
      // credential and every account in its organisation. Registration-class,
      // like add/remove — it widens what every future run may spend — and
      // attributed to the request, never to the console.
      if (req.method === 'POST' && rest.length === 2 && rest[1] === 'clear-retired') {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = rest[0] ?? '';
        if (!ACCOUNT_ID_RE.test(id)) { json(res, 400, { error: 'Not an account id.' }); return true; }
        const body = await readBody(req);
        try {
          const view = await service.clearRetiredAccount(id, actorOfRequest(req, service.flags, body));
          if (!view) { json(res, 404, { error: 'No such account.' }); return true; }
          json(res, 200, { account: view });
        } catch (error) {
          json(res, 400, { error: (error as Error).message });
        }
        return true;
      }
      // Sign a PROFILE out (steady-console phase 27, #548): the CLI's own
      // `claude auth logout` under the profile's config dir — the console never
      // edits the CLI's store — and the registration stays whole. The machine
      // login and a token answer 400, a live session paying on it 409 naming the
      // runs, a CLI with no `auth logout` 501. Registration-class, like the
      // clearance: it ends a login every future run could have spent.
      if (req.method === 'POST' && rest.length === 2 && rest[1] === 'sign-out') {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = rest[0] ?? '';
        if (!ACCOUNT_ID_RE.test(id)) { json(res, 400, { error: 'Not an account id.' }); return true; }
        const body = await readBody(req);
        try {
          const out = await service.signOutAccount(id, actorOfRequest(req, service.flags, body));
          if (!out.ok) {
            json(res, out.status, { error: out.error, ...(out.runs?.length ? { runs: out.runs } : {}) });
            return true;
          }
          json(res, 200, { account: out.account } satisfies AccountAnswer);
        } catch (error) {
          json(res, 400, { error: (error as Error).message });
        }
        return true;
      }
      // *Not used here* (steady-console phase 27, N-26): `{notUsed: boolean}` sets
      // or clears a person's mark — the account leaves every pool and raises no
      // Your turn item while it stands; the login and the registration stay as
      // they are. The machine login may be marked too.
      if (req.method === 'POST' && rest.length === 2 && rest[1] === 'not-used') {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = rest[0] ?? '';
        if (!ACCOUNT_ID_RE.test(id)) { json(res, 400, { error: 'Not an account id.' }); return true; }
        const body = await readBody(req);
        const on = (body as { notUsed?: unknown } | null)?.notUsed;
        if (typeof on !== 'boolean') { json(res, 400, { error: 'notUsed must be true or false.' }); return true; }
        try {
          const account = await service.markAccountNotUsed(id, on, actorOfRequest(req, service.flags, body));
          if (!account) { json(res, 404, { error: `No account ${id}.` }); return true; }
          json(res, 200, { account } satisfies AccountAnswer);
        } catch (error) {
          json(res, 400, { error: (error as Error).message });
        }
        return true;
      }
      // Does the API take this account's work? One declared one-turn session
      // under the account (zero-touch-console phase 15): the same gate as the
      // clearance, because its answer can retire an organisation, and the
      // same derived actor, because a person asked. Held open for the answer —
      // at most the session's own clock — and 409 while one is running.
      if (req.method === 'POST' && rest.length === 2 && rest[1] === 'probe-entitlement') {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = rest[0] ?? '';
        if (!ACCOUNT_ID_RE.test(id)) { json(res, 400, { error: 'Not an account id.' }); return true; }
        const body = await readBody(req);
        try {
          const out = await service.probeAccountEntitlement(id, actorOfRequest(req, service.flags, body));
          if (!out) { json(res, 404, { error: 'No such account.' }); return true; }
          json(res, 200, out satisfies AccountProbeResult);
        } catch (error) {
          json(res, error instanceof ProbeInFlightError ? 409 : 400, { error: (error as Error).message });
        }
        return true;
      }
      if (req.method === 'POST' && rest.length === 0) {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 64) : '';
        const token = typeof body.token === 'string' ? body.token.trim() : '';
        if (!name) { json(res, 400, { error: 'Name the account — a token has no email to show.' }); return true; }
        if (!token) { json(res, 400, { error: 'Paste the token from `claude setup-token`.' }); return true; }
        try {
          json(res, 200, { account: await service.addTokenAccount(name, token) } satisfies AccountAnswer);
        } catch (error) {
          // 409 for a name an account already has, pointing at it (phase 13,
          // #33): a re-paste minted a second account for one identity.
          const existing = (error as { existing?: unknown }).existing;
          json(res, (error as { status?: number }).status ?? 400, {
            error: (error as Error).message, ...(existing ? { existing } : {}),
          });
        }
        return true;
      }
      if (req.method === 'DELETE') {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = rest[0] ?? url.searchParams.get('id') ?? '';
        if (!ACCOUNT_ID_RE.test(id)) { json(res, 400, { error: 'Not an account id.' }); return true; }
        try {
          const removed = await service.removeAccount(id);
          json(res, removed ? 200 : 404, removed ? ({ removed: true } satisfies AccountRemoved) : { error: 'No such account.' });
        } catch (error) {
          // 409 when the request is fine and the moment is not — a live run
          // paying as this account, or a live session signed into its config
          // directory (#22). 400 stays what it was: a request that will never
          // work.
          json(res, (error as { status?: number }).status ?? 400, { error: (error as Error).message });
        }
        return true;
      }
      // "Use credits past plan limits" (control-tower phase 93, #146): 409
      // with the account's own reason when its credit state says no.
      if (req.method === 'POST' && rest.length === 2 && rest[1] === 'overage') {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = rest[0] ?? '';
        if (!ACCOUNT_ID_RE.test(id)) { json(res, 400, { error: 'Not an account id.' }); return true; }
        const body = await readBody(req);
        if (typeof body.allowed !== 'boolean') { json(res, 400, { error: 'allowed must be true or false.' }); return true; }
        const capUsd = typeof body.capUsd === 'number' && Number.isFinite(body.capUsd) && body.capUsd >= 0 ? body.capUsd : null;
        try {
          const result = await service.setAccountOverage(id, body.allowed, capUsd);
          if (!result.ok) { json(res, /^no account /.test(result.reason) ? 404 : 409, { error: result.reason }); return true; }
          json(res, 200, { account: result.account });
        } catch (error) {
          json(res, (error as { status?: number }).status ?? 400, { error: (error as Error).message });
        }
        return true;
      }
      // Rename — the display name only, and the same registration-class gate
      // as add/remove: what an account is CALLED is part of how work gets
      // attributed, not a cosmetic read.
      if (req.method === 'PATCH' && rest.length === 1) {
        const refusal = guardAccounts(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = rest[0] ?? '';
        if (!ACCOUNT_ID_RE.test(id)) { json(res, 400, { error: 'Not an account id.' }); return true; }
        const body = await readBody(req);
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 64) : '';
        try {
          const view = await service.renameAccount(id, name);
          if (!view) { json(res, 404, { error: 'No such account.' }); return true; }
          json(res, 200, { account: view });
        } catch (error) {
          json(res, 400, { error: (error as Error).message });
        }
        return true;
      }
    }

    /* ---------------- the desktop launcher ----------------
     * Above the wall like tailscale and accounts: Settings is where this
     * renders, and neither the PLAN (where would it land, is this platform
     * supported) nor the file itself needs a root open — since LAUNCHER_REV 12
     * the launcher carries no root and picks its console when it runs. */
    if (head === 'launcher') {
      if (req.method === 'GET') {
        json(res, 200, service.launcherPlan() satisfies LauncherPlanView);
        return true;
      }
      if (req.method === 'POST') {
        // A write gate, not only CSRF: this puts a 0755 executable on the
        // Desktop that starts a console with every capability on. A console
        // running read-only should refuse to mint that from a browser exactly
        // as it refuses every other write.
        const refusal = guardWrite(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        try {
          json(res, 200, service.createDesktopLauncher());
        } catch (error) {
          // 400 for an unsupported platform or a template problem.
          json(res, 400, { error: (error as Error).message });
        }
        return true;
      }
    }

    /* ---------------- the permission policy ----------------
     * Above the source-directory wall, beside launcher/tailscale/accounts and
     * for the same reason: the GLOBAL policy is an instance fact that exists
     * with no root open, and the Settings card that renders it used to vanish
     * silently — the whole strike-and-restore surface gone with no banner —
     * on any console that had not opened a root. Plan-scoped reads degrade
     * honestly (the plan list is empty until a root opens). */
    if (head === 'policy') {
      if (req.method === 'GET') {
        json(res, 200, service.policy(url.searchParams.get('slug')) satisfies WirePolicyView);
        return true;
      }
      // `POST /api/policy/advisory/acknowledge {kind}` — the operator has read
      // a standing advisory (phase 12). A receipt, not a policy edit: it needs
      // the mutation guard and no capability flag, and it changes no rule.
      if (req.method === 'POST' && rest[0] === 'advisory' && rest[1] === 'acknowledge') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const kind = typeof body.kind === 'string' ? body.kind : '';
        if (!(POLICY_ADVISORY_KINDS as readonly string[]).includes(kind)) {
          json(res, 400, { error: `pass {"kind": "${POLICY_ADVISORY_KINDS.join('" | "')}"}` });
          return true;
        }
        const acknowledged = service.acknowledgePolicyAdvisory(kind);
        json(res, acknowledged ? 200 : 404, acknowledged
          ? ({ ok: true, kind, advisory: service.policyAdvisories() } satisfies PolicyAdvisoryAck)
          : { error: `no ${kind} advisory stands right now` });
        return true;
      }
      if (req.method === 'POST') {
        const refusal = guardWrite(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        // The edit reads its body and nothing else (N-18): `?slug=<plan>` on a
        // POST was never read, so the plan's edit fell to the machine's file
        // and answered 200. A parameter the route does not read is refused,
        // naming where it belongs, before anything is written.
        const ignored = [...new Set(url.searchParams.keys())];
        if (ignored.length) {
          json(res, 400, {
            error: `POST /api/policy reads its body, not its query — ${ignored.map((key) => `?${key}=`).join(', ')} `
              + 'was not read and nothing was written. Send the edit as a body: '
              + '{"scope": "plan", "slug": "<plan>", "add": {"allow": ["<rule>"]}} — '
              + 'or "scope": "global" for every plan on this console.',
            ignored,
          });
          return true;
        }
        const body = await readBody(req);

        // `add`/`remove` is the editor's shape and may widen — deliberately,
        // named, scoped and journaled (see `editPolicy`). `set` rides the same
        // shape for the scalars (auto-grant), because it moves through the same
        // door with the same attribution. A bare `{deny, ask}` body is the old
        // tightening-only contract and still means what it did.
        if ('add' in body || 'remove' in body || 'reset' in body || 'restore' in body
            || 'set' in body) {
          const rules = (value: unknown) => (Array.isArray(value)
            ? value.filter((v): v is string => typeof v === 'string') : []);
          const lists = (value: unknown) => {
            const part = (value ?? {}) as Record<string, unknown>;
            return { deny: rules(part.deny), ask: rules(part.ask), allow: rules(part.allow) };
          };
          // Only the three part names mean anything; a typo resets nothing
          // rather than something unexpected.
          const resets = rules(body.reset)
            .filter((part): part is 'deny' | 'ask' | 'allow' => part === 'deny' || part === 'ask' || part === 'allow');
          const slug = typeof body.slug === 'string' ? body.slug : null;
          const scope: PolicyScope = body.scope === 'plan' ? 'plan' : 'global';
          if (scope === 'plan' && !slug) {
            json(res, 400, { error: 'a plan-scoped rule needs a plan' });
            return true;
          }
          const restorePart = (body.restore ?? {}) as Record<string, unknown>;
          const restore = {
            deny: rules(restorePart.deny), ask: rules(restorePart.ask), allow: rules(restorePart.allow),
          };
          // set.autoApprove: true|false writes the scalar at the chosen scope,
          // null clears it back to inheriting. Anything else is a typo told out
          // loud rather than a silent no-op.
          let set: { autoApprove?: boolean | null } | undefined;
          if ('set' in body) {
            const part = (body.set ?? {}) as Record<string, unknown>;
            if ('autoApprove' in part) {
              if (part.autoApprove !== null && typeof part.autoApprove !== 'boolean') {
                json(res, 400, { error: 'set.autoApprove must be true, false or null (inherit)' });
                return true;
              }
              set = { autoApprove: part.autoApprove as boolean | null };
            }
          }
          try {
            json(res, 200, service.editPolicy({
              scope,
              slug,
              add: lists(body.add),
              remove: lists(body.remove),
              ...(resets.length ? { reset: resets } : {}),
              ...(restore.deny.length || restore.ask.length || restore.allow.length ? { restore } : {}),
              ...(set ? { set } : {}),
              by: actorOfRequest(req, service.flags, body).by,
            }) satisfies WirePolicyEdited);
          } catch (error) {
            // A rule that would parse and never match is refused with the
            // rules named (phase 12, TRS-12), not written and shown as enforced.
            if (error instanceof PolicyRuleError) {
              json(res, 400, { error: error.message, rules: error.rules });
              return true;
            }
            throw error;
          }
          return true;
        }

        if ('allow' in body) {
          json(res, 400, {
            error: 'to widen, post {add:{allow:[…]}, scope:"plan"|"global"} — a bare allow list is '
              + 'the old tightening-only shape and cannot say who asked or at what scope',
          });
          return true;
        }
        try {
          json(res, 200, service.addPolicy({
            deny: Array.isArray(body.deny) ? body.deny.filter((v): v is string => typeof v === 'string') : [],
            ask: Array.isArray(body.ask) ? body.ask.filter((v): v is string => typeof v === 'string') : [],
          }));
        } catch (error) {
          // The old shape writes through the same editor, so it refuses the same rules (#559).
          if (error instanceof PolicyRuleError) {
            json(res, 400, { error: error.message, rules: error.rules });
            return true;
          }
          throw error;
        }
        return true;
      }
    }

    // What this console has spent, and against which ceilings.
    //
    // Above the "no source directory" wall on purpose, like the notification
    // inbox: a console with no plan directory open has spent nothing, and
    // "nothing" is a true and renderable answer. A 409 here would put an error
    // in a header widget that is meant to be quietly correct.
    if (head === 'spend' && req.method === 'GET') { json(res, 200, service.spend() satisfies SpendView); return true; }

    // Every open plan's newest runs, their ledgers per plan and per account
    // (phase 19) — Insights. Above the wall for `spend`'s reason: no plan
    // directory is an empty summary, not an error.
    if (head === 'ledger' && req.method === 'GET' && rest.length === 0) {
      json(res, 200, service.ledgerSummary());
      return true;
    }

    // Logs ▸ Health over time (measured-console phase 31, F2): the bounded series per measure —
    // gate time, load, persist time and (Pro) the reconciliation's delta. A read, above the wall.
    if (head === 'health' && req.method === 'GET' && rest.length === 1 && rest[0] === 'series') {
      json(res, 200, service.healthSeriesView() satisfies WireHealthSeriesView);
      return true;
    }


    // The scrape endpoint. Above the wall for the same reason as `spend`: a
    // console with no plan directory open still has a version, an instance and
    // a day's spend, and a 409 in a scrape loop is an alert about nothing.
    //
    // Its own writer rather than `text()` — a Prometheus scraper reads the
    // `version=0.0.4` parameter off the content type to decide which parser to
    // use, and `text/plain; charset=utf-8` is not the same declaration.
    if (head === 'metrics' && req.method === 'GET') {
      const body = await service.metrics();
      // Its own headers, `sendBody`'s wire: a scrape loop is the highest-rate
      // reader this console has, and exposition text compresses roughly 10:1.
      // `no-store` stays — a scraper must never be handed a cached sample —
      // which is exactly why `revalidate` is off here: an ETag it can never
      // send back is decoration.
      sendBody(res, 200, Buffer.from(body, 'utf8'), {
        'content-type': METRICS_CONTENT_TYPE,
        'cache-control': 'no-store',
      });
      return true;
    }

    /* ---------------- thin reads of the console and the machine (quiet-console phase 25) ---------------- */
    //
    // Above the "no source directory" wall for `spend`'s reason: the start
    // ceiling, the credentials this machine holds and its stray consoles are
    // the console's and the machine's, open plan directory or not. Reads, so
    // no capability flag; the one press (a re-probe) takes the console header.
    //
    // `GET /api/ceiling`: the start ceiling's live counters — starts and
    // dollars in the sliding hour, the limits, the doors, the limit the next
    // automatic start would meet and when it frees — and the MCP probe's own.
    if (head === 'ceiling' && rest.length === 0 && req.method === 'GET') {
      json(res, 200, service.startCeilingView() satisfies StartCeilingCounters);
      return true;
    }
    // `GET /api/credentials`: every credential id this machine is asked about
    // — the CLI's own two and each an open plan names — held or not, with the
    // plans that name it; a word and a reason, never a value.
    // `POST /api/credentials/probe {ids?}` asks them (or those ids) again now
    // rather than reading the minute-long cache.
    if (head === 'credentials') {
      if (req.method === 'GET' && rest.length === 0) {
        json(res, 200, await service.credentialsView());
        return true;
      }
      if (req.method === 'POST' && rest.length === 1 && rest[0] === 'probe') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        let raw: unknown;
        try { raw = await readBody(req); } catch { json(res, 413, { error: 'That body is over 256 KB.' }); return true; }
        const named = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).ids : undefined;
        const ids = Array.isArray(named)
          ? named.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200).slice(0, 64)
          : [];
        json(res, 200, await service.credentialsView(ids));
        return true;
      }
    }
    // `GET /api/doctor/strays`: the console processes on this machine whose
    // code is gone (`bin/stray-consoles.mjs`), listed — stopping them stays
    // the CLI's (`phase-console doctor --stop-strays`). Before `doctor`, whose
    // GET answers any path under its head.
    if (head === 'doctor' && rest.length === 1 && rest[0] === 'strays' && req.method === 'GET') {
      json(res, 200, (await service.strayConsoles()) satisfies StrayConsoles);
      return true;
    }

    /* ---------------- doctor: the prelude's probes with no plan, and the machine ---------------- */
    //
    // Above the "no source directory" wall for the same reason `debug` is: a
    // console that could not open its directory is exactly the one somebody
    // runs `phase-console doctor` against, and the CLI prefers this answer to
    // its own off-line reading whenever a console is up. A read; no guard.
    if (head === 'doctor' && req.method === 'GET') {
      json(res, 200, (await service.doctor()) satisfies WireDoctorReport);
      return true;
    }

    /* ---------------- debug: the logs, the journals, and one bundle ---------------- */
    //
    // Above the "no source directory" wall, deliberately and for the strongest
    // reason on this page: a console with no plan directory open is EXACTLY the
    // console somebody debugs. Its own log, the supervisor's stdout/stderr pair
    // and the environment doctor's findings are all still there, and they are
    // the three things that explain why no directory opened.
    /**
     * How loud this console is, and for how long.
     *
     * Turning debug on used to mean restarting with an environment variable —
     * which loses the very run you were trying to look at. The override reverts
     * by ITSELF, on a deadline compared against the clock rather than a timer,
     * because a console left writing debug lines until somebody remembers is a
     * console writing debug lines forever.
     *
     * Local scope and the console header, like every other POST that changes
     * this process: it is not a capability (a read-only console must still be
     * able to explain itself) but it is nobody else's page's business.
     */
    /*
     * `GET /api/debug/retention`: every sink's bytes, its policy row, and what
     * the next sweep would do. A read, so no flag and no CSRF header — "what is
     * using my disk" is display, and it was the question this console could not
     * answer at all. The list of actions is the SAME list the sweep performs,
     * so the card can promise it rather than describing a second computation.
     */
    if (head === 'debug' && rest[0] === 'retention' && req.method === 'GET') {
      json(res, 200, service.retentionNow() satisfies WireRetentionReport);
      return true;
    }

    /*
     * `POST /api/retention/prune-trees`: the one Prune press of the Your-turn item that lists the
     * kept finished run trees (steady-console phase 7, N-61, #639). It removes a checkout from disk,
     * so `--allow-writes` and the console header gate it; it never forces, and the answer names every
     * tree it held and why.
     */
    if (head === 'retention' && rest[0] === 'prune-trees' && req.method === 'POST') {
      const refused = guardWrite(req, service);
      if (refused) { json(res, 403, { error: refused }); return true; }
      json(res, 200, (await service.pruneKeptTrees()) satisfies WirePrunedTrees);
      return true;
    }

    if (head === 'debug' && rest[0] === 'level') {
      if (req.method === 'GET') {
        json(res, 200, { ...levelState(), levels: LEVELS } satisfies DebugLevelState);
        return true;
      }
      if (req.method === 'DELETE') {
        const refused = guardCsrf(req);
        if (refused) { json(res, 403, { error: refused }); return true; }
        revertLevel();
        log.info('log.level-reverted', { by: actorOfRequest(req, service.flags).by });
        json(res, 200, { ...levelState(), levels: LEVELS });
        return true;
      }
      if (req.method === 'POST') {
        const refused = guardCsrf(req);
        if (refused) { json(res, 403, { error: refused }); return true; }
        const body = await readBody(req);
        const level = body.level === undefined ? undefined : String(body.level);
        const debugSpec = body.debug === undefined ? undefined : String(body.debug).slice(0, 200);
        const ttlMs = Number.isFinite(Number(body.ttlMs)) ? Number(body.ttlMs) : undefined;
        try {
          const state = setLevel({
            ...(level === undefined ? {} : { level: level as Level }),
            ...(debugSpec === undefined ? {} : { debug: debugSpec }),
            ...(ttlMs === undefined ? {} : { ttlMs }),
          });
          log.info('log.level-changed', {
            level: state.level, debug: state.debug, until: state.until,
            by: actorOfRequest(req, service.flags, body).by,
          });
          json(res, 200, { ...state, levels: LEVELS });
        } catch (error) {
          json(res, 400, { error: String((error as Error)?.message ?? error) });
        }
        return true;
      }
    }

    if (head === 'debug' && req.method === 'GET') {
      const debug = debugFor(service);

      // A slug reaches `runDir()`, which is a bare `join` — so an unchecked
      // one is a path traversal, and these are the first endpoints that return
      // file CONTENTS through a query-parameter slug. Same shape `recovery.ts`
      // and `qa-session.ts` enforce. Refused with a 400 rather than silently
      // ignored: a filter that does nothing is the defect one rung up.
      const slugParam = url.searchParams.get('slug');
      if (slugParam !== null && !isSlug(slugParam)) {
        json(res, 400, { error: 'slug must be a plan slug: letters, digits, dot, dash, underscore' });
        return true;
      }
      // `?run=` reaches the SAME bare `join` the slug does, and guarding one of
      // a pair is the shape of most traversal fixes that do not work. This one
      // also WROTE: `Journal`'s constructor `mkdirSync`s its parent, so a GET
      // with `?run=../../../x` created a directory outside the state dir.
      const runParam = url.searchParams.get('run');
      if (runParam !== null && !isRunId(runParam)) {
        json(res, 400, { error: 'run must be a run id: 8-32 hex characters' });
        return true;
      }


      // The log explorer's read: every source, merged and filtered.
      if (rest[0] === 'index') {
        json(res, 200, debug.index(parseDebugQuery(url.searchParams)) satisfies WireDebugIndex);
        return true;
      }

      // Which runs a plan has a journal for. Its own endpoint rather than a
      // field on `index`, because the run picker must offer every run even
      // when the row cap dropped the older ones' entries.
      if (rest[0] === 'runs') {
        if (!slugParam) { json(res, 400, { error: 'a slug is required' }); return true; }
        json(res, 200, { slug: slugParam, runs: debug.runIds(slugParam) } satisfies DebugRuns);
        return true;
      }

      // One redacted snapshot, for a model. `?download=1` makes it a file the
      // browser saves rather than renders; the default is a plain read so
      // `curl /api/debug/bundle` is the one-liner the docs can promise.
      if (rest[0] === 'bundle') {
        // `?run=` asks a different question — "why did THIS run do that" —
        // and gets a different artefact: a tar.gz of one run's own files.
        // Always a download, because a gzip rendered inline is nothing.
        if (runParam) {
          if (!slugParam) {
            json(res, 400, { error: 'a run bundle needs its plan: pass slug=<plan> with run=<id>' });
            return true;
          }
          try {
            const built = await runBundle(
              {
                slug: slugParam,
                runId: runParam,
                since: parseSince(url.searchParams.get('since'), Date.now()),
              },
              runBundleDeps(service, slugParam, runParam),
            );
            sendBody(
              res,
              200,
              built.body,
              {
                'content-type': 'application/gzip',
                'content-disposition': `attachment; filename="${built.filename}"`,
                'cache-control': 'no-store',
              },
              // Already compressed: a `vary` and a second encoding would only
              // make it bigger and confuse every proxy between here and a phone.
              { compressible: false },
            );
          } catch (error) {
            json(res, 404, { error: String((error as Error)?.message ?? error) });
          }
          return true;
        }
        const bundle = await debug.bundle(slugParam ? { slug: slugParam } : {});
        if (url.searchParams.get('download') === '1') {
          const body = Buffer.from(`${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
          const stamp = bundle.generatedAt.replace(/[:.]/g, '-');
          sendBody(res, 200, body, {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': `attachment; filename="phase-console-debug-${stamp}.json"`,
            'cache-control': 'no-store',
          });
          return true;
        }
        json(res, 200, bundle);
        return true;
      }

      // Follow mode. Its own event stream rather than a name on `/events`,
      // because a tail is per-QUERY — two tabs following different sources are
      // two different subscriptions — and because it must stop costing anything
      // the moment the tab closes. The shape below is `/events`'s, including
      // the ordering that keeps `stop` reachable from `send`.
      if (rest[0] === 'tail') {
        const query = parseDebugQuery(url.searchParams);
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });

        let closed = false;
        let timer: NodeJS.Timeout | undefined;
        // The same writer `/events` uses, for the same reason: this tail writes
        // 200 rows every two seconds to whoever is holding the Debug page open,
        // and a page nobody is reading is the cheapest way there is to fill a
        // write buffer nobody drains.
        const writer = createSseWriter(res, { label: 'debug-tail', onDrop: () => stop() });
        const stop = () => {
          if (closed) return;
          closed = true;
          if (timer) { clearInterval(timer); timer = undefined; }
          writer.close();
          try { res.end(); } catch { /* already gone */ }
        };
        const send = (chunk: string): void => {
          if (res.writableEnded || res.destroyed) { stop(); return; }
          writer.send(chunk);
        };
        // Every stream opens with the reconnect delay (N-58), as `/events` does.
        send(`retry: ${SSE_RETRY_MS}\n\n`);

        // The newest row already on screen. Everything strictly newer than
        // this is news; everything at or before it the client already has.
        //
        // `Last-Event-ID` first, then `?after=`, then the current top of the
        // log. The header is what makes a RECONNECT continue rather than skip:
        // the browser resends the last id it saw by itself, and without it the
        // server re-seeded from the top and every row written while a laptop
        // slept was dropped with no marker. `?after=` is the same value for a
        // caller that is not a browser.
        const resumeFrom = String(req.headers['last-event-id'] ?? '')
          || url.searchParams.get('after')
          || '';
        const top = debug.index({ ...query, limit: 1 }).entries[0]?.at;
        let cursor = resumeFrom || top || new Date().toISOString();
        // A resumed stream says whether it can still bridge the gap. It cannot
        // know what it missed — it can know that it is starting behind, which
        // is the difference between a tail that resumed and a tail that lied.
        // `resumed` is a FACT about this connection and nothing more.
        //
        // The first cut also sent `behind`, computed here, and the client drew
        // "rows were written while it was away — they are not below". That was
        // false: `pass()` reads `since: cursor`, so the gap IS bridged on the
        // next tick. The only real loss is a gap wider than one pass's row cap,
        // which this handshake cannot know and the pass below can — so the
        // claim moved there, where it is measured instead of guessed.
        const resumed = Boolean(resumeFrom);
        send(`event: hello\ndata: ${JSON.stringify({
          cursor, intervalMs: DEBUG_TAIL_MS, resumed,
        })}\n\n`);

        const pass = () => {
          if (closed) return;
          let fresh: DebugEntry[] = [];
          try {
            fresh = debug.index({ ...query, since: cursor, limit: DEBUG_TAIL_ROWS }).entries
              // An UNDATED row (`at: ''`) can never be ordered against a cursor,
              // so it would be invisible to follow mode forever — and the row
              // class that has no time is `outcome.unreadable`, the one
              // `readOutcomes` exists to surface. It rides every pass; the
              // client de-duplicates.
              .filter((entry) => !entry.at || entry.at > cursor);
          } catch (error) {
            log.warn('debug.tail-read', { error: String(error) });
            return;
          }
          if (!fresh.length) { send(': ping\n\n'); return; }
          // Oldest first on the wire: the client appends, and a reader
          // watching a tail scroll upward is reading history backwards.
          const ordered = [...fresh].reverse();
          const dated = ordered.filter((entry) => entry.at);
          if (dated.length) cursor = dated[dated.length - 1].at;
          // A pass that filled its row cap means rows between this frame and
          // the last one were dropped. This is the ONLY loss a tail actually
          // has, and it is measured here rather than guessed at the handshake.
          const capped = ordered.length >= DEBUG_TAIL_ROWS;
          // The frame's `id:` is the cursor, so the browser resends it as
          // `Last-Event-ID` on a reconnect without the client doing anything.
          send(`id: ${cursor}\nevent: entries\ndata: ${JSON.stringify({ entries: ordered, cursor, capped })}\n\n`);
        };

        timer = setInterval(pass, DEBUG_TAIL_MS);
        timer.unref?.();
        // The one line that stops this leaking, and it is not defensive.
        //
        // `stop()` is reachable from `send()`, and the handshake `send()` above
        // runs BEFORE this interval exists. A client already gone at that
        // moment sets `closed` with `timer` still undefined; `stop()` has
        // nothing to clear, this line then creates an interval, and every
        // later close/error handler short-circuits on `closed`. Measured
        // 1 created / 0 cleared, retaining `res`, `req`, the query and the
        // facade, firing every 2 s for the life of the process. A `stop()`
        // that cleared unconditionally would NOT fix it — the clear has to
        // happen after the create, which is here.
        if (closed) { clearInterval(timer); timer = undefined; }
        res.on('error', stop);
        res.on('close', stop);
        req.on('close', stop);
        req.on('error', stop);
        return true;
      }
    }

    /* ---------------- the attention inbox ---------------- */
    //
    // Above the wall for the same reason as the notification inbox: a sign-in,
    // an MCP server that needs authenticating and a failing watcher all need a
    // person whether or not a plan directory happens to be open.
    if (head === 'inbox') {
      // Reads are unguarded like the rest of the read API.
      if (req.method === 'GET') {
        const all = url.searchParams.get('all') === '1';
        // A 304 decided from the inbox's input revisions, before any body is
        // built or hashed (#75) — the tabs that ask on every beat are answered
        // for the cost of comparing two strings. The page's read: answered
        // from the last build when a rebuild is slow (#681).
        const held = service.inboxEtag(all);
        await sendPage(req, res, held ? { etag: held, rev: service.pageRevs().inbox } : null, async () => {
          const entity = await service.attentionEntity(all, { soon: true });
          return { ...entity, rev: entity.rev ?? '', value: null };
        });
        return true;
      }

      // Mutations take the cross-site check but NOT `--allow-writes`: an ack is
      // an annotation on a view, it writes nothing in a repository, and a
      // read-only console is exactly where someone would want to tidy a list
      // they cannot otherwise act on.
      if (req.method === 'POST' && rest[0] === 'ack') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        // Always attributed: a ruling's ledger ack is refused without a name
        // (phase 12), and the browser never sends one — the actor rule
        // (`operator` for a browser or the CLI, `script` otherwise, the
        // offered `by` when there is one) is what every other door records.
        const by = actorOfRequest(req, service.flags, body).by.slice(0, 64);

        // `{ids}` is the bulk form. It answers per item, the way
        // `/api/locks/release {expired:true}` does — seventeen acknowledgements
        // where one refuses is not a failed call, and it is not a clean one
        // either; the caller has to be able to see which. The 1000 cap is the
        // notification inbox's, and is here for the same reason.
        // An item's option bound to the ack (turn-by-turn phase 5): `answer`
        // names it, and its settled record moves the item to Done. A person's
        // answer only: a session's or the supervisor's ack marks the row seen
        // and moves nothing off a person's page.
        const door = stampedDoor(req) ?? transportDoor(req, service.flags ?? {});
        const answer = typeof body.answer === 'string' && body.answer ? body.answer.slice(0, 80) : '';
        // One answer to many (steady-console phase 46, #659): every open
        // conflict card of a run, of a pair class, or both — one build, one
        // write, a settled record per card.
        const run = typeof body.run === 'string' ? body.run.slice(0, 128) : '';
        const pairClass = typeof body.pairClass === 'string' ? body.pairClass.slice(0, 512) : '';
        if (!Array.isArray(body.ids) && (run || pairClass)) {
          const answered = await service.answerInboxMany(
            { ...(run ? { run } : {}), ...(pairClass ? { pairClass } : {}) }, answer || 'leave', by, { settle: !isAgentDoor(door.door) },
          );
          json(res, 200, answered satisfies BulkAckResult);
          return true;
        }
        if (Array.isArray(body.ids)) {
          const ids = body.ids
            .filter((v: unknown): v is string => typeof v === 'string' && v.length > 0)
            .slice(0, 1000)
            .map((v: string) => v.slice(0, 256));
          if (!ids.length) { json(res, 400, { error: 'pass {"ids": ["<inbox item id>", …]}' }); return true; }
          if (answer) {
            const answered = await service.answerInboxMany({ ids }, answer, by, { settle: !isAgentDoor(door.door) });
            json(res, 200, answered satisfies BulkAckResult);
            return true;
          }
          const results = service.ackInboxMany(ids, by);
          json(res, 200, { results, acked: results.filter((r) => r.ok).length } satisfies BulkAckResult);
          return true;
        }

        const id = typeof body.id === 'string' ? body.id.slice(0, 256) : '';
        if (!id) { json(res, 400, { error: 'pass {"id": "<inbox item id>"}, {"ids": […]}, or {"run": "<slug>"} / {"pairClass": "<a × b>"}' }); return true; }
        const ok = service.ackInbox(id, by);
        if (ok && typeof body.answer === 'string' && body.answer && !isAgentDoor(door.door)) {
          await service.settleAnsweredRow(id, body.answer.slice(0, 80), by);
        }
        json(res, 200, { ok } satisfies InboxAckOne);
        return true;
      }

      if (req.method === 'DELETE' && rest[0] === 'ack') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        // `?id=` repeated is the bulk form, and it is what Undo presses. A
        // repeated parameter rather than a body because DELETE bodies are
        // widely allowed and nowhere guaranteed.
        const many = url.searchParams.getAll('id').filter(Boolean).slice(0, 1000);
        // No id means no clear-everything. The most destructive reading must
        // never be the default — the notification inbox pins the same rule.
        if (!many.length) { json(res, 400, { error: 'pass ?id=<inbox item id>' }); return true; }
        if (many.length === 1) { json(res, 200, { ok: service.unackInbox(many[0]) } satisfies InboxAckOne); return true; }
        const results = service.unackInboxMany(many.map((v) => v.slice(0, 256)));
        json(res, 200, { results, unacked: results.filter((r) => r.ok).length } satisfies BulkAckResult);
        return true;
      }
    }

    if (!service.store) { json(res, 409, { error: 'No source directory is open.' }); return true; }

    /* ---------------- thin reads of the plan directory's runs (quiet-console phase 25) ---------------- */
    // Below the wall: both read the open directory's stored runs.
    //
    // `GET /api/sizing`: what a session may spend, measured from this
    // console's own sessions — the cap table beside the shipped one, the caps a
    // phase spawns under, the context model and sessions per phase.
    if (head === 'sizing' && rest.length === 0 && req.method === 'GET') {
      json(res, 200, service.sessionSizing());
      return true;
    }
    // `GET /api/report?since=&until=&replay=1`: the week in numbers — the
    // report, its ETA backtest and its holder ETA — over the window (the week
    // before `until`, now, by default), remembered five minutes per question;
    // `replay=1` re-derives with today's models, as `phase-console report --replay`.
    if (head === 'report' && rest.length === 0 && req.method === 'GET') {
      const q = url.searchParams;
      try {
        const answer = service.weekReport({
          since: q.get('since'), until: q.get('until'), replay: q.get('replay') === '1' || q.get('replay') === 'true',
        });
        if (!answer) { json(res, 409, { error: 'No source directory is open.' }); return true; }
        json(res, 200, answer);
      } catch (error) {
        if (!(error instanceof ReportQueryError)) throw error;
        json(res, 400, { error: error.message });
      }
      return true;
    }

    /* ---------------- portfolio ---------------- */
    // `?hidden=1` brings the plans this console hides too, each marked `hidden: true`
    // (steady-console phase 7, N-33, #611); without it they are left out.
    // A 304 from the roster's inputs before any build, and never a wait on a
    // board past `INBOX_SOON_MS` (steady-console phase 43, #652 item 4, #684).
    if (head === 'plans' && rest.length === 0) {
      const withHidden = url.searchParams.get('hidden') === '1';
      await sendPage(req, res, service.plansEtag(withHidden), async () => wireAnswer<PlanList>(await service.plansEntity(withHidden)));
      return true;
    }
    if (head === 'stats') { json(res, 200, (await service.portfolio()) satisfies WirePortfolio); return true; }
    // Every plan's gate delegations, as the engine reads them now (steady-console
    // phase 26, #564) — Settings ▸ Permissions' Delegations group.
    if (head === 'delegations' && rest.length === 0 && req.method === 'GET') {
      json(res, 200, (await service.gateDelegations()) satisfies DelegationList);
      return true;
    }

    if (head === 'search') {
      json(res, 200, service.searchAll(url.searchParams.get('q') ?? '') satisfies WireSearchResult);
      return true;
    }
    if (head === 'skills' && req.method === 'GET') { json(res, 200, service.skills() satisfies SkillInfoList); return true; }

    /* ---------------- one plan ---------------- */
    if (head === 'plans' && rest.length >= 1) {
      const slug = rest[0];
      const sub = rest[1];
      const arg = rest[2];

      if (!sub) {
        const detail = await service.detail(
          slug,
          url.searchParams.get('model') ?? undefined,
          parseInclude(url.searchParams.get('include'), PLAN_INCLUDES),
        );
        if (!detail) { json(res, 404, { error: `No plan named ${slug}` }); return true; }
        json(res, 200, detail satisfies PlanDetail);
        return true;
      }

      if (sub === 'raw') {
        const record = service.store.get(slug);
        text(res, record?.plan ? 200 : 404, record?.plan?.body ?? 'not found');
        return true;
      }

      if (sub === 'handoff' && arg) {
        const handoff = service.handoff(slug, Number(arg));
        if (!handoff) { json(res, 404, { error: 'No handoff for that phase' }); return true; }
        json(res, 200, handoff satisfies HandoffDetail);
        return true;
      }

      // The QA report itself — the one document every QA surface only ever
      // showed as a path. Read-only, and the service reads only the file the
      // chooser mints for (phase, round); anything else is a 404, never a read.
      if (sub === 'qa-report' && arg) {
        const phase = Number(arg);
        const roundParam = url.searchParams.get('round');
        const round = roundParam == null || roundParam === '' ? undefined : Number(roundParam);
        if (!Number.isInteger(phase) || phase < 1 || (round !== undefined && (!Number.isInteger(round) || round < 1))) {
          json(res, 400, { error: 'phase and round are whole numbers from 1' });
          return true;
        }
        const report = service.qaReport(slug, phase, round);
        if (!report) { json(res, 404, { error: 'No QA report on file for that phase and round' }); return true; }
        json(res, 200, report satisfies QaReportView);
        return true;
      }

      if (sub === 'prompt' && arg) { text(res, 200, await service.bootPrompt(slug, Number(arg))); return true; }
      if (sub === 'next-prompt') {
        text(res, 200, await service.nextPhasePrompt(slug, arg ?? 'none'));
        return true;
      }
      if (sub === 'qa-prompt' && arg) { text(res, 200, await service.qaPrompt(slug, Number(arg))); return true; }
      if (sub === 'memory-block') { text(res, 200, await service.memoryBlock(slug)); return true; }
      /* What earlier phases left for this one — the same block its boot prompt
       * carries, so a person can read a phase's mail before boarding it and
       * after, and see whether the session was ever handed the thing somebody
       * meant it to have.
       *
       * Unflagged and GET-only: it reads three files a `--allow-writes`-less
       * console may already read (a handoff, a rulings ledger, a messages
       * ledger) and answers with the engine's own words. Mounted
       * `plans/<slug>/notes/<N>` like `gate`, `qa-prompt` and `review`. */
      if (sub === 'notes' && arg) {
        if (req.method !== 'GET') { json(res, 405, { error: 'GET' }); return true; }
        const phase = Number(arg);
        if (!Number.isInteger(phase) || phase < 1) {
          json(res, 400, { error: 'the notes route needs a phase number' });
          return true;
        }
        json(res, 200, { slug, phase, notes: await service.notes(slug, phase) } satisfies PhaseNotes);
        return true;
      }
      // Read-only: what boarding will find before any money is spent —
      // missing leads, cwd-unpinned commands, human-only fragments, phases
      // that would park. The plan page badges from this.
      if (sub === 'verify-preflight') {
        const report = await service.verifyPreflightReport(slug);
        if (!report) { json(res, 404, { error: `No phased plan named ${slug}` }); return true; }
        json(res, 200, report satisfies VerifyPreflight);
        return true;
      }
      // Read-only: what "Give this run its own checkout" would DO — granted
      // (and for a superproject, which repositories the mirror would mount),
      // or refused by name. The launch dialog renders this instead of a
      // checkbox that is guaranteed to be refused (G6).
      if (sub === 'isolation-preflight') {
        const report = await service.isolationPreflight(slug);
        if (!report) { json(res, 404, { error: `No phased plan named ${slug}` }); return true; }
        json(res, 200, report satisfies IsolationPreflight);
        return true;
      }
      if (sub === 'board') { text(res, 200, await service.boardText(slug)); return true; }
      /* The review surface: a phase's diff, and the verdict on it.
       *
       * Mounted under the plan like `gate` and `qa-prompt` rather than at a
       * top-level `/api/review`, because every other per-phase resource in
       * this console is addressed `plans/<slug>/<thing>/<phase>` and the
       * client's plan module, its query keys and `route-contract.test.ts` are
       * all built on that shape. Recorded as a deviation in the phase handoff.
       *
       * GET is unflagged — reading what a session changed is display, the same
       * class as reading its handoff, and a console started with no flags is
       * exactly where an operator wants to check the work before turning
       * anything on. POST is `--allow-writes`, because `requested-changes`
       * holds every dependent phase from boarding. */
      if (sub === 'review' && arg) {
        const phase = Number(arg);
        if (!Number.isInteger(phase) || phase < 1) {
          json(res, 400, { error: 'the review route needs a phase number' });
          return true;
        }
        if (req.method === 'POST') {
          const refusal = guardMutation(req, guardWrite(req, service));
          if (refusal) { json(res, 403, { error: refusal }); return true; }
          const body = await readBody(req);
          const outcome = await service.setReview(slug, phase, {
            verdict: String(body.verdict ?? '') as never,
            ...(typeof body.note === 'string' ? { note: body.note } : {}),
            ...(typeof body.by === 'string' ? { by: body.by } : {}),
            ...(typeof body.base === 'string' ? { base: body.base } : {}),
            ...(typeof body.tip === 'string' ? { tip: body.tip } : {}),
          }) satisfies ReviewOutcome;
          // On refusal `error` carries the detail, so ApiError.message says WHY
          // rather than "Request failed (409)" — the same shape as the gate.
          json(res, outcome.ok ? 200 : 409, outcome.ok ? outcome : { ...outcome, error: outcome.detail });
          return true;
        }
        if (req.method !== 'GET') { json(res, 405, { error: 'GET or POST' }); return true; }
        const view = await service.phaseReview(slug, phase, {
          ...(url.searchParams.get('base') ? { base: String(url.searchParams.get('base')) } : {}),
          ...(url.searchParams.get('tip') ? { tip: String(url.searchParams.get('tip')) } : {}),
        });
        if (!view) { json(res, 404, { error: `No plan named ${slug}` }); return true; }
        json(res, 200, view satisfies PhaseReview);
        return true;
      }
      /* A phase's inline comments. Split from the verdict route rather than
       * folded into it because the two are different acts with different
       * consequences: a verdict can HOLD dependents, a comment cannot, and one
       * endpoint that does both would have to be documented as the stronger
       * one. Write-class — see the service method for why a read-only console
       * must not be able to reach Send back. */
      if (sub === 'review-comment' && arg) {
        const phase = Number(arg);
        if (!Number.isInteger(phase) || phase < 1) {
          json(res, 400, { error: 'the review-comment route needs a phase number' });
          return true;
        }
        if (req.method !== 'POST') { json(res, 405, { error: 'POST' }); return true; }
        const refusal = guardMutation(req, guardWrite(req, service));
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const action = String(body.action ?? 'add');
        if (action !== 'add' && action !== 'resolve' && action !== 'unresolve' && action !== 'delete') {
          json(res, 400, { error: 'action must be add, resolve, unresolve or delete' });
          return true;
        }
        const outcome = await service.commentOnReview(slug, phase, action === 'add'
          ? {
            action: 'add',
            path: String(body.path ?? ''),
            body: String(body.body ?? ''),
            ...(Number.isInteger(body.line) ? { line: Number(body.line) } : {}),
            ...(body.side === 'old' || body.side === 'new' ? { side: body.side } : {}),
            ...(typeof body.hunk === 'string' ? { hunk: body.hunk } : {}),
            ...(typeof body.code === 'string' ? { code: body.code } : {}),
            ...(typeof body.by === 'string' ? { by: body.by } : {}),
          }
          : { action, id: String(body.id ?? '') }) satisfies ReviewOutcome;
        json(res, outcome.ok ? 200 : 409, outcome.ok ? outcome : { ...outcome, error: outcome.detail });
        return true;
      }

      /* Send a reviewed phase back to work with its comments.
       *
       * `--allow-run`, not `--allow-writes`: this re-boards a phase, which
       * spawns a session that edits a repository. The body names the phase and
       * nothing else — the follow-up prompt is composed server-side from the
       * stored comments, so this cannot be used to put arbitrary words in
       * front of a session. */
      if (sub === 'review-send-back' && arg) {
        const phase = Number(arg);
        if (!Number.isInteger(phase) || phase < 1) {
          json(res, 400, { error: 'the send-back route needs a phase number' });
          return true;
        }
        if (req.method !== 'POST') { json(res, 405, { error: 'POST' }); return true; }
        const refusal = guardMutation(req, guardRun(req, service));
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const outcome = await service.sendBackReview(slug, phase, {
          ...(typeof body.by === 'string' ? { by: body.by } : {}),
        }) satisfies SendBackOutcome;
        json(res, outcome.ok ? 200 : 409, outcome.ok ? outcome : { ...outcome, error: outcome.detail });
        return true;
      }

      /* The landing packet: what a finished plan hands the operator.
       *
       * GET is unflagged for the same reason the review's is — "which branch
       * is this work on, is it pushed anywhere, how many commits is it" is
       * display, and a console with no flags is exactly where somebody checks
       * before turning anything on. POST is `--allow-writes`: it writes files
       * under the run's state directory. Neither one can push; see
       * `server/landing.ts` and `viewer/test/never-push.test.ts`.
       *
       * With a trailing name — `landing/<slug>.bundle`, `landing/patches/0001-….patch`
       * — it serves that artefact. The name is matched against the manifest's
       * own file list rather than sanitised, so a traversal is not a
       * near-miss: it is a name the packet does not contain. */
      if (sub === 'landing') {
        if (req.method === 'POST') {
          if (arg) { json(res, 405, { error: 'compose posts to /landing, without a file name' }); return true; }
          const refusal = guardMutation(req, guardWrite(req, service));
          if (refusal) { json(res, 403, { error: refusal }); return true; }
          const body = await readBody(req);
          const outcome = await service.composeLandingPacket(slug, {
            ...(typeof body.base === 'string' ? { base: body.base } : {}),
            ...(typeof body.tip === 'string' ? { tip: body.tip } : {}),
          }) satisfies LandingComposeOutcome;
          json(res, outcome.ok ? 200 : 409, outcome.ok ? outcome : { ...outcome, error: outcome.detail });
          return true;
        }
        if (req.method !== 'GET') { json(res, 405, { error: 'GET or POST' }); return true; }

        // Everything after `landing/` is the artefact name, joined back
        // together: a patch lives one directory down, so `rest` has four
        // segments and `arg` alone would name the directory.
        const name = rest.slice(2).join('/');
        if (name) {
          const file = service.landingArtifact(slug, name);
          if (!file) { json(res, 404, { error: 'That file is not in this plan\'s landing packet.' }); return true; }
          sendFile(res, file, name);
          return true;
        }
        const view = await service.landing(slug);
        if (!view) { json(res, 404, { error: `No plan named ${slug}` }); return true; }
        json(res, 200, view satisfies LandingView);
        return true;
      }

      // A delegation of the plan's manual gates (steady-console phase 26, #564):
      // granted through a person's door only — the door check already refused
      // an agent's door and asked the owner's fresh touch on a console with a
      // key — and ended from any. A grant is immutable (wider or longer is a NEW
      // grant), so no route edits one.
      // gated: POST /api/plans/:slug/delegations
      // gated: POST /api/plans/:slug/delegations/:id/revoke
      if (sub === 'delegations' && req.method === 'POST' && (!arg || (rest[3] === 'revoke' && rest.length === 4))) {
        const refusal = guardWrite(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const actor = actorOfRequest(req, service.flags, body);
        const by = typeof body.by === 'string' && body.by.trim() ? body.by.trim() : actor.by;
        const outcome = arg
          ? await service.revokeGateDelegation(slug, arg, { by, actor, door: pressDoorOf(actor) })
          : await service.grantGateDelegation(slug, {
            delegate: typeof body.delegate === 'string' ? body.delegate : '',
            expires: typeof body.expires === 'string' ? body.expires : '',
            ...(Array.isArray(body.phases) ? { phases: body.phases.map(Number) } : {}),
            ...(typeof body.class === 'string' && body.class.trim() ? { class: body.class } : {}),
            ...(Array.isArray(body.covers) ? { covers: body.covers.filter((word): word is string => typeof word === 'string') } : {}),
            by, actor, door: pressDoorOf(actor),
          });
        json(res, outcome.status, (outcome.ok ? outcome : { ...outcome, error: outcome.detail }) satisfies DelegationOutcome);
        return true;
      }
      if (sub === 'gate' && arg) {
        if (req.method === 'POST') {
          /* Approve (or revoke) a phase's gate — the clearance record every
           * gate kind honours. Write-class: it writes gate-status.md, so it
           * sits behind --allow-writes like the other plan writes. */
          const refusal = guardWrite(req, service);
          if (refusal) { json(res, 403, { error: refusal }); return true; }
          const phase = Number(arg);
          if (!Number.isInteger(phase) || phase < 1) {
            json(res, 400, { error: 'the gate route needs a phase number' });
            return true;
          }
          const body = await readBody(req);
          // The gate's Approve bound to an item names its run too (turn-by-turn phase 5).
          const stale = await staleBinding(service, slug, body, 'gate');
          if (stale) { json(res, 409, stale); return true; }
          const actor = actorOfRequest(req, service.flags, body);
          const outcome = await service.approveGate(slug, phase, {
            approve: body.approve !== false,
            by: typeof body.by === 'string' ? body.by : undefined,
            note: typeof body.note === 'string' ? body.note : undefined,
            continueRun: body.continueRun === true,
            actor,
            door: pressDoorOf(actor),
            // A delegate's approval names its grant (steady-console phase 26,
            // #564); the service reads the grant live and holds it to its scope.
            ...(typeof body.delegation === 'string' && body.delegation.trim() ? { delegation: body.delegation } : {}),
          }) satisfies GateApprovalOutcome;
          // On refusal, `error` carries the detail so ApiError.message says
          // WHY rather than "Request failed (409)": a note over the limit is
          // 400 (#568), a delegation that does not carry the press 403.
          json(res, outcome.ok ? 200 : outcome.status ?? 409, outcome.ok ? outcome : { ...outcome, error: outcome.detail });
          return true;
        }
        // The read carries the note's one limit and the live grants reaching the
        // gate (steady-console phase 26): the Gate card counts against the same
        // number the script and the route refuse over, and says who may approve it.
        const gate = await service.gateStatus(slug, Number(arg));
        const reaching = gate ? ((await service.planDelegations(slug, Number(arg))) ?? [])
          .filter((grant) => grant.state === 'live' && grant.covers.includes('gates') && grant.reaches === 'yes') : [];
        json(res, 200, (gate
          ? { ...gate, noteMax: service.gateVocab.noteMax, ...(reaching.length ? { delegations: reaching } : {}) }
          : null) satisfies GateRead);
        return true;
      }
      // Hide a plan from this console, or show it again (steady-console phase 7,
      // N-33, #611). A display choice kept in prefs, so it needs the cross-site
      // check and NOT `--allow-writes` — a read-only console can still tidy its
      // own list, as it can save a theme. A plan with a live run is refused 409.
      if (sub === 'visibility' && !arg && req.method === 'POST') {
        const refusal = guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        if (typeof body.hidden !== 'boolean') { json(res, 400, { error: 'hidden must be true or false' }); return true; }
        const outcome = service.setPlanVisibility(slug, body.hidden, actorOfRequest(req, service.flags, body).by);
        json(res, outcome.ok ? 200 : outcome.status, outcome.ok ? outcome satisfies PlanVisibilityOutcome : { error: outcome.error });
        return true;
      }
      if (sub === 'session-plan') {
        json(res, 200, (await service.sessionPlan(slug, url.searchParams.get('model') ?? undefined)) satisfies SessionPlanRead);
        return true;
      }
      if (sub === 'lint') { json(res, 200, (await service.lint(slug)) satisfies LintRead); return true; }
      if (sub === 'work') { json(res, 200, (await service.work(slug)) satisfies PlanWork); return true; }

      /* Turn QA on for a plan that has it off. Write-class — it creates
       * `test-status.md` and backfills the already-complete phases — so it sits
       * behind `--allow-writes`, not behind the agent flag: activating QA and
       * minting a reviewer are two different permissions. */
      if (sub === 'qa-mode' && req.method === 'POST') {
        const refusal = guardWrite(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const phase = body.phase == null || body.phase === '' ? undefined : Number(body.phase);
        if (phase !== undefined && (!Number.isInteger(phase) || phase < 1)) {
          json(res, 400, { error: 'phase must be a whole number from 1' });
          return true;
        }
        // `{mode, phase?}` SETS the regime — plan-wide or for one phase — through
        // `qa-mode.sh` (2026-09-07). A body with a phase and no mode keeps
        // meaning "activate": the older client's only verb, still honoured.
        if (body.mode != null && body.mode !== '') {
          const mode = typeof body.mode === 'string' ? body.mode : '';
          if (!(QA_DIRECTIVES as readonly string[]).includes(mode)) {
            json(res, 400, { error: `mode must be one of ${QA_DIRECTIVES.join(', ')}` });
            return true;
          }
          const outcome = await service.setQaMode(slug, {
            mode: mode as (typeof QA_DIRECTIVES)[number], ...(phase !== undefined ? { phase } : {}),
          }) satisfies QaModeAnswer;
          json(res, outcome.ok ? 200 : 409, outcome);
          return true;
        }
        if (phase === undefined) {
          json(res, 400, { error: 'pass {mode, phase?} to set the QA regime, or {phase} to activate QA — activation records that phase and waives the rest' });
          return true;
        }
        const outcome = (await service.activateQa(slug, phase)) satisfies QaModeAnswer;
        json(res, outcome.ok ? 200 : 409, outcome);
        return true;
      }

      /* Waive a recorded verdict with a reason — the third QA-recovery verb
       * (issue #11), and the only one that starts nothing. Write-class for
       * `qa-mode`'s reason and sited beside it rather than with the two run
       * verbs: what it does is write one row of `test-status.md`, and a console
       * that may write but may not run must still be able to release a gate. */
      if (sub === 'qa-waive' && req.method === 'POST') {
        const refusal = guardWrite(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const phase = Number(body.phase);
        if (!Number.isInteger(phase) || phase < 1) {
          json(res, 400, { error: 'pass {phase, reason} — a waiver names the phase and why' });
          return true;
        }
        const outcome = await service.qaWaive(slug, phase, {
          reason: typeof body.reason === 'string' ? body.reason.slice(0, 280) : '',
          by: actorOfRequest(req, service.flags, body).by,
        }) satisfies QaWaiveOutcome;
        json(res, outcome.ok ? 200 : 409, outcome);
        return true;
      }
    }

    /* ---------------- the admission queue ----------------
     * Read-only, and unauthenticated like every other read: it says what is
     * holding a scope and what is waiting on it. `waitingOn` is the part that
     * matters — "queued" alone is the same non-answer `pausing` used to be,
     * naming a thing that is not happening without naming what would have to
     * change for it to happen. */
    if (head === 'queue' && req.method === 'GET') {
      // The snapshot, plus the ordering ADVICE — remaining weight and an ETA
      // per queued plan. It rides this GET rather than the `run:queue` event
      // or the `state` payload deliberately: both of those are emitted on
      // every admission change, and a board read per queued plan on those
      // paths would charge every reader for what one page asked for. Here,
      // asking is the request. See `ServiceRuns.queueAdvice`.
      //
      // `hinted` (control-tower phase 86, #128 #114): the phases a re-board
      // asked for that no scheduler entry holds yet — serial behind their own
      // run's lane, or waiting for one of its lanes — each with its hint time.
      // They are not the scheduler's to list; without this they were on no page.
      //
      // Widened (control-tower phase 99, #135 A, I, J): every entry with its
      // plan, phase, title, class, clocks, holder in words, account and the
      // REASON it sits where it does, in the order it will board; `lanes` and
      // who each holds up (a lane polling its own job named so, #67);
      // `hinted` and `withdrawn` each with the press that moves it; `audit`,
      // every queue change with who and why. Everything the queue page draws,
      // so the CLI and the supervisor read what a person sees.
      json(res, 200, { ...service.queueView(), advice: await service.queueAdvice() } satisfies import('../../shared/wire/state.js').QueueView);
      return true;
    }


    /* ---------------- one entry to the front of its class ----------------
     * Run-class, not write-class: it changes what STARTS, which is the same
     * authority `start` and `stop` need and a different one from editing a
     * file in the repository. See `Scheduler.bump` for why it is by entry id
     * and why it never crosses a class boundary. */
    /* ---------------- an operator's word on one phase's place ----------------
     * `POST /api/queue/<verb>` (control-tower phase 99, #135 B, E, J) — one of
     * `QUEUE_VERBS`: bump, hold, release, defer {until}, withdraw, requeue
     * {position?: 'front'}, reorder {slug, phases}. The target is an entry
     * (`entryId`) or any phase of a run (`{slug, phase}` — a terminal knows the
     * phase, never the scheduler's id; control-tower phase 98, #144). Durable:
     * the mark is on the phase's record, so it outlives the entry. 404, not
     * 200-with-a-false, for an entry that has since boarded — "we moved
     * nothing" and "we moved it" must not be the same response. */
    if (head === 'queue' && req.method === 'POST' && rest.length === 1 && (QUEUE_VERBS as readonly string[]).includes(rest[0] ?? '')) {
      const refusal = guardRun(req, service);
      if (refusal) { json(res, 403, { error: refusal }); return true; }
      const body = await readBody(req);
      const phase = Number(body.phase);
      const target = {
        ...(typeof body.entryId === 'string' && body.entryId ? { entryId: body.entryId } : {}),
        ...(typeof body.slug === 'string' && body.slug ? { slug: body.slug } : {}),
        ...(body.phase !== undefined && Number.isSafeInteger(phase) ? { phase } : {}),
      };
      // Every verb answers the verdict it would have had, and a `no` refuses
      // it (one-pool phase 39, #380): the check runs first. Free has no check.
      let verdict: unknown = null;
      const out = service.queueControl(rest[0] ?? '', {
        ...(typeof body.entryId === 'string' && body.entryId ? { entryId: body.entryId } : {}),
        ...(typeof body.slug === 'string' && body.slug ? { slug: body.slug } : {}),
        ...(body.phase !== undefined && Number.isSafeInteger(phase) ? { phase } : {}),
      }, actorOfRequest(req, service.flags, body), {
        ...(typeof body.until === 'string' ? { until: body.until } : {}),
        ...(body.position === 'front' ? { position: 'front' as const } : {}),
        ...(Array.isArray(body.phases) ? { phases: body.phases.map(Number) } : {}),
      });
      if (!out.ok) { json(res, out.status, { error: out.error }); return true; }
      json(res, 200, {
        ...service.queueSnapshot(), change: { verb: rest[0]!, slug: out.slug, phase: out.phase, changed: out.changed },
        ...(verdict ? { verdict } : {}),
      } satisfies Omit<QueueActAnswer, 'verdict'>);
      return true;
    }

    /* ---------------- the scheduling policy and the load guard ----------------
     * `POST /api/queue/policy {policy?, slug?, loadFactor?, capacityPause?, reason?}` (control-
     * tower phase 100, #135 F.24, G.27, J.32): the console's policy, a plan's
     * own (`slug`; `policy: null` gives it back), the load guard's factor.
     * Run-class, like the queue verbs: it changes what STARTS. */
    if (head === 'queue' && req.method === 'POST' && rest.length === 1 && rest[0] === 'policy') {
      const refusal = guardRun(req, service);
      if (refusal) { json(res, 403, { error: refusal }); return true; }
      const body = await readBody(req);
      const out = service.setSchedulingPolicy({
        ...('policy' in body ? { policy: body.policy === null ? null : String(body.policy) } : {}),
        ...(typeof body.slug === 'string' && body.slug ? { slug: body.slug } : {}),
        ...(body.loadFactor !== undefined ? { loadFactor: typeof body.loadFactor === 'string' ? Number(body.loadFactor) : body.loadFactor as number } : {}),
        ...(body.capacityPause !== undefined ? { capacityPause: String(body.capacityPause) } : {}),
      }, actorOfRequest(req, service.flags, body));
      if (!out.ok) { json(res, out.status, { error: out.error }); return true; }
      json(res, 200, { policy: service.schedulingPolicies(), load: service.loadGuard() } satisfies QueuePolicyAnswer);
      return true;
    }

    /* ---------------- an operator's word on a LANE ----------------
     * `POST /api/lane/<verb>` (control-tower phase 100, #135 B.8, D.15–16,
     * J.32; #150 ask 2) — one of `LANE_VERBS`, each naming `{slug, phase}`:
     * pin / unpin and reserve / unreserve are marks on the phase's record
     * (the queue door's), yield `{to?}` hands a live lane over, unkeep lets a
     * kept lane go (steady-console phase 14, #475), and phase 90's
     * isolate-phase / isolate are the same table's other two rows. */
    if (head === 'lane' && req.method === 'POST' && rest.length === 1) {
      const verb = rest[0] ?? '';
      if (!(LANE_VERBS as readonly string[]).includes(verb)) {
        json(res, 404, { error: `no lane verb ${verb} — one of ${LANE_VERBS.join(', ')}` });
        return true;
      }
      const refusal = guardRun(req, service);
      if (refusal) { json(res, 403, { error: refusal }); return true; }
      const body = await readBody(req);
      const actor = actorOfRequest(req, service.flags, body);
      const slug = typeof body.slug === 'string' ? body.slug : '';
      const phase = Number(body.phase);
      const target = { ...(slug ? { slug } : {}), ...(body.phase !== undefined && Number.isSafeInteger(phase) ? { phase } : {}) };
      if (verb === 'isolate') {
        answerRun(res, service.isolateRun(slug, actor.by), `No shared-checkout run of ${slug} to switch to its own checkout.`);
        return true;
      }
      if (verb === 'isolate-phase') {
        const answer = await service.isolatePhase(slug, phase, actor.by);
        if (answer.ok) json(res, 200, { run: answer.run });
        else json(res, answer.status, { error: answer.error });
        return true;
      }
      if (verb === 'unkeep') {
        // Only the keep goes (steady-console phase 14, #475): the phase stays queued or parked as it was.
        const out = service.unkeepLane(target, actor);
        if (!out.ok) { json(res, out.status, { error: out.error }); return true; }
        json(res, 200, { ...service.queueSnapshot(), unkeep: { slug: out.slug, phase: out.phase, kept: out.kept } } satisfies LaneUnkeepAnswer);
        return true;
      }
      if (verb === 'yield') {
        // `{slug, phase}`, or the CLI's `<slug>/<N>`.
        const spelled = typeof body.to === 'string' ? /^([\w.-]+)[/:](\d+)$/.exec(body.to.trim()) : null;
        const to = spelled ? { slug: spelled[1], phase: spelled[2] }
          : body.to && typeof body.to === 'object' ? body.to as { slug?: unknown; phase?: unknown } : null;
        const named = to && typeof to.slug === 'string' && Number.isSafeInteger(Number(to.phase)) ? { slug: to.slug, phase: Number(to.phase) } : undefined;
        const out = service.yieldLane(target, named, actor);
        if (!out.ok) { json(res, out.status, { error: out.error }); return true; }
        json(res, 200, { ...service.queueSnapshot(), yield: out });
        return true;
      }
      // The lane marks answer their verdict too, and a `no` refuses (one-pool phase 39).
      let verdict: unknown = null;
      const out = service.queueControl(verb, target, actor);
      if (!out.ok) { json(res, out.status, { error: out.error }); return true; }
      json(res, 200, {
        ...service.queueSnapshot(), change: { verb, slug: out.slug, phase: out.phase, changed: out.changed },
        ...(verdict ? { verdict } : {}),
      });
      return true;
    }

    /* ---------------- the panic button ----------------
     * Run-class, and deliberately not write-class: a console with
     * `--allow-run` off starts nothing on its own, so there is nothing for a
     * fleet freeze to stop and the button would be theatre. The same authority
     * that lets this console spawn sessions is the one that may stop them all.
     *
     * `GET` is unguarded — reading whether your own console is frozen is
     * display, exactly as reading the account meters and the webhook list are.
     *
     * 409 with a reason when there is nothing to do, rather than a cheerful
     * 200: pressing Freeze on an already-frozen console must not read as
     * having just frozen it, because the `at` an operator then quotes would be
     * the wrong moment. */
    /* ---------------- the boot hold (SHD-5, FLT-9) ----------------
     * Run-class, like the thaw it mirrors: releasing the hold re-adopts and
     * converges, and both end in spawned sessions. */
    if (head === 'automation' && rest[0] === 'hold') {
      if (req.method === 'GET') { json(res, 200, { bootHold: service.bootHold() } satisfies BootHoldView); return true; }
      if (req.method === 'POST' && rest[1] === 'release') {
        const refusal = guardRun(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const outcome = await service.releaseBootHold(actorOfRequest(req, service.flags, body));
        json(res, outcome.ok ? 200 : 409, outcome.ok ? { ...outcome, bootHold: service.bootHold() } : { error: outcome.reason, bootHold: service.bootHold() });
        return true;
      }
      json(res, 405, { error: 'method not allowed' });
      return true;
    }

    if (head === 'fleet') {
      if (req.method === 'GET' && rest.length === 0) {
        json(res, 200, { fleet: service.fleetState(), allowRun: service.flags.allowRun } satisfies FleetFreezeView);
        return true;
      }
      if (req.method === 'POST' && (rest[0] === 'freeze' || rest[0] === 'thaw')) {
        const refusal = guardRun(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const by = actorOfRequest(req, service.flags, body).by;
        const outcome = rest[0] === 'freeze'
          ? service.freezeFleet(by)
          : await service.thawFleet(by);
        json(res, outcome.ok ? 200 : 409, outcome.ok
          ? ({ fleet: service.fleetState(), runs: outcome.runs } satisfies FleetFreezeAnswer)
          : { error: outcome.reason, fleet: service.fleetState() });
        return true;
      }
      json(res, 405, { error: 'method not allowed' });
      return true;
    }

    /* ---------------- stale claims ----------------
     * Release reads the owner out of the lock file rather than asking a person
     * to retype it — see `Service.releaseLock`. Write-class, because it removes
     * a file inside the repository. */
    // #24: every lock claim this console can see, one row each, worst-first —
    // `?held=1`, `?lapsed=1`, `?scope=<repo>` narrow it (`server/locks.ts`).
    if (head === 'locks' && req.method === 'GET' && rest.length === 0) {
      json(res, 200, {
        rows: service.lockRows(parseLockFilter(url.searchParams)),
      } satisfies LockRows);
      return true;
    }
    if (head === 'locks' && req.method === 'POST' && rest[0] === 'release') {
      const refusal = guardWrite(req, service);
      if (refusal) { json(res, 403, { error: refusal }); return true; }
      const body = await readBody(req);

      // `{expired: true}` is the bulk verb: every stale claim in the source, one
      // result per lock so a single refusal cannot hide the rest.
      if (body.expired === true) {
        const results = await service.releaseExpiredLocks();
        json(res, 200, { results, released: results.filter((r) => r.ok).length });
        return true;
      }

      const slug = typeof body.slug === 'string' ? body.slug : '';
      const phase = Number(body.phase);
      if (!slug || !Number.isInteger(phase)) {
        json(res, 400, { error: 'pass {slug, phase} for one lock, or {expired: true} for every stale one' });
        return true;
      }
      // `force` takes a claim whose lease is still running — the only way past a
      // live claim, now that one refuses a run. Still write-guarded above; the
      // console confirms it with the operator before it ever gets here.
      const result = await service.releaseLock(slug, phase, body.force === true);
      // 409 rather than 400 on a live lease: the request is well formed, the
      // phase is simply still being worked. `error` carries the explanation
      // because that is the field `client/src/data/http.ts` turns into the
      // thrown message — without it a refusal reads as "Request failed (409)".
      json(res, result.ok ? 200 : 409, result.ok ? result : { ...result, error: result.detail });
      return true;
    }

    /* ---------------- runs + approvals ---------------- */
    if (head === 'runs' && req.method === 'GET') {
      // Bounded (control-tower phase 98, #75's 2026-09-24T17:08:10Z comment):
      // `?latest=1` answers each plan's LATEST run only — `&slug=` one plan's —
      // in the slim projection (status, halt, children, liveness, one word per
      // phase), which is what `run status`, `run wait` and the long poll read.
      // The bare route answers that same slim shape over every run
      // (steady-console phase 7, N-15) — the whole list was 28 MB on the hub
      // and timed out; `?view=slim` stays as its alias. Whole records are ONE
      // plan's at a time, `?view=full&slug=<plan>`: there is no answer that
      // carries every run whole any more.
      const q = url.searchParams;
      if (q.get('latest') === '1') {
        const slug = q.get('slug');
        const slugs = slug ? [slug] : service.planSlugs();
        json(res, 200, slugs.map((one) => service.slimRunFor(one)).filter((run) => run !== null));
        return true;
      }
      const view = q.get('view');
      if (view !== 'full') {
        // Memoised at the run index's revision and the run frames since, with a
        // 304 decided before any build (steady-console phase 43, #652 item 4).
        await sendPage(req, res, service.runsEtag(), async () => wireAnswer<ReturnType<typeof slimRun>[]>(await service.runsEntity()));
        return true;
      }
      const slug = q.get('slug');
      if (!slug) {
        json(res, 400, { error: 'the whole records are one plan\'s: add &slug=<plan>' });
        return true;
      }
      const clockedAt = Date.now();
      // `undriven` (control-tower phase 79, #114): the phases the board reads in
      // progress that nothing of this live run drives — the Runs page's card.
      // Every usage wall is read NOW (control-tower phase 86, #132): its
      // sentence and card come from the absolute reset and the current holder.
      json(res, 200, (await service.allRuns(slug)).map((one) => ({
        ...withLiveErrands(withWallReadings(withPhaseClocks(one, clockedAt), clockedAt)),
        undriven: undrivenPhases(one),
        // The console's own lanes, live ones only (control-tower phase 89, #68).
        verifying: liveVerifying(one),
      })));
      return true;
    }

    // Signing in. The GET is a read of `claude auth status` — memoised, free,
    // and safe to poll. The POST opens a terminal, so it is a run-class action.
    if (head === 'auth') {
      if (req.method === 'GET') {
        json(res, 200, await service.authStatus(url.searchParams.get('force') === '1'));
        return true;
      }
      if (req.method === 'POST' && rest[0] === 'login') {
        const refusal = guardRun(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        json(res, 200, (await service.startLogin()) satisfies AuthLoginStart);
        return true;
      }
    }

    if (head === 'approvals') {
      if (req.method === 'GET') { json(res, 200, service.approvals.all()); return true; }
      // Extend (control-tower phase 97, #140): `{minutes}` later, inside the
      // hook's window; past it the card stands. The broker judges the number.
      if (req.method === 'POST' && rest[0] && rest[1] === 'extend') {
        const refusal = guardRun(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const answer = service.extendApproval(rest[0], Number(body.minutes), actorOfRequest(req, service.flags, body).by);
        json(res, answer.ok ? 200 : answer.status, answer);
        return true;
      }
      if (req.method === 'POST' && rest[0]) {
        const refusal = guardRun(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        const decision = body.decision === 'allow' ? 'allow' : 'deny';
        // `remember: "plan" | "global"` turns this one answer into a rule. Any
        // other value is just an answer — a typo must not widen anything.
        const scope = body.remember === 'plan' ? 'plan'
          : body.remember === 'global' ? 'global' : null;
        const actor = actorOfRequest(req, service.flags, body);
        // A delegate's answer names its grant (steady-console phase 26, N-23):
        // Allow once or Deny, held to the grant's plan, kinds, delegate and
        // expiry — and never a remembered rule or a high card.
        if (typeof body.delegation === 'string' && body.delegation.trim()) {
          const delegated = await service.decideDelegatedApproval(
            rest[0], decision, typeof body.by === 'string' && body.by.trim() ? body.by.trim().slice(0, 64) : actor.by,
            typeof body.reason === 'string' ? body.reason.slice(0, 500) : undefined, body.delegation.trim(),
            { remember: Boolean(body.remember), actor, door: pressDoorOf(actor) },
          );
          json(res, delegated.status, delegated);
          return true;
        }
        // Whether the owner door's touch was inside five minutes rides with the
        // answer (phase 149): a high grant the card makes is judged by it.
        const answered = service.decideApproval(
          rest[0], decision,
          actor.by,
          typeof body.reason === 'string' ? body.reason.slice(0, 500) : undefined,
          scope && typeof body.rule === 'string' && body.rule
            ? { scope, rule: body.rule.slice(0, 200) } : undefined,
          actor,
          stampedDoor(req)?.fresh === true,
        );
        json(res, answered.ok ? 200 : 404, answered);
        return true;
      }
    }

    if (head === 'run' && rest.length >= 1) {
      const slug = rest[0];
      const verb = rest[1];

      if (req.method === 'GET') {
        if (verb === 'journal') {
          const id = rest[2] ?? service.runIdFor(slug);
          json(res, 200, (id ? service.runJournal(slug, id, Number(url.searchParams.get('limit') ?? 500)) : []) satisfies RunJournal);
          return true;
        }
        // The run on a time axis. Read from the journal rather than the
        // checkpoint: the checkpoint holds one row per phase and cannot say
        // when attempt 2 started, which is the whole question a Gantt answers.
        if (verb === 'timeline') {
          json(res, 200, service.runTimeline(slug, rest[2]) satisfies RunTimeline);
          return true;
        }
        // One phase's boardings, with each consecutive pair diffed. `?run=` to
        // read a finished run rather than the newest one.
        if (verb === 'attempts') {
          const phase = Number(rest[2] ?? url.searchParams.get('phase'));
          if (!Number.isFinite(phase)) { json(res, 400, { error: 'a phase number is required' }); return true; }
          json(res, 200, service.phaseAttempts(slug, phase, url.searchParams.get('run') ?? undefined) satisfies PhaseAttempts);
          return true;
        }
        // Why each start happened, what every session cost and ran, what each
        // rung spent — the journal's ledger, held to the run's spend (phase 19).
        if (verb === 'ledger') {
          json(res, 200, service.runLedger(slug, rest[2]) satisfies RunLedger);
          return true;
        }
        // One phase, read live (control-tower phase 95). `activity`: the last
        // events of its live (or latest) session, from that session's OWN log
        // and from its end — whatever the replay's size (#138); marked
        // untrusted, because it is a model's words. `report`: what it is
        // doing, done and left, waiting on, why slow and when — composed by
        // rules, every figure naming its source (#163). `?run=` reads a named run.
        if (verb === 'phase' && (rest[3] === 'activity' || rest[3] === 'report')) {
          const phase = Number(rest[2]);
          if (!rest[2] || !/^\d+$/.test(rest[2]) || !Number.isSafeInteger(phase)) {
            json(res, 400, { error: 'a phase number is required' });
            return true;
          }
          if (rest[3] === 'activity') {
            json(res, 200, service.phaseActivity(slug, phase, activityQuery(url.searchParams)) satisfies PhaseActivity);
          } else {
            const { run } = activityQuery(url.searchParams);
            const report = service.phaseReport(slug, phase, run ? { run } : {});
            json(res, 'error' in report ? 404 : 200, report);
          }
          return true;
        }
        // `?phase=N` reads that phase's own replay file (control-tower phase
        // 94, #133); without it, the run's files merged. Either way from the
        // END, with a bounded `limit` — `?limit=abc` used to mean the whole file.
        if (verb === 'transcript') {
          const { limit, phase } = transcriptQuery(url.searchParams);
          json(res, 200, service.runTranscript(slug, rest[2], limit, phase) satisfies RunTranscript);
          return true;
        }
        // Why a phase is not done, in one payload: the command output, the
        // session's closing words, the lint summary, the board-vs-handoff
        // disagreement, and what can still be done about it. All of it was
        // already on disk; none of it was reachable from the page.
        if (verb === 'diagnosis') {
          const phase = Number(rest[2] ?? url.searchParams.get('phase'));
          if (!Number.isFinite(phase)) { json(res, 400, { error: 'a phase number is required' }); return true; }
          const diagnosis = await service.phaseDiagnosis(slug, phase);
          json(res, diagnosis ? 200 : 404, diagnosis ?? { error: `no record of phase ${phase} in any run of ${slug}` });
          return true;
        }
        // What each phase of this plan touches, and what that collides with
        // right now. Read from the same Repos column and the same live locks
        // admission uses, so the page cannot show one answer while the
        // scheduler acts on another.
        if (verb === 'scopes') {
          json(res, 200, { scopes: service.phaseScopes(slug) } satisfies RunScopes);
          return true;
        }
        // What this plan's sessions DECIDED, oldest first. Read from the
        // ledger file rather than from a run, so it answers for a plan nobody
        // has ever started a run on — which is every plan somebody is driving
        // by hand.
        // The run-start prelude for the launch form's DRAFT (phase 11): the
        // manifest rendered and the probes run over the console's own
        // facts, before Launch is pressed — the same computation the start
        // door makes, so what the form shows is what the door will judge.
        // The draft's answers ride in the query.
        if (verb === 'prelude') {
          const q = url.searchParams;
          const accounts = q.get('accounts')
            ? accountRequirements(q.get('accounts')!.split(',').map((pair) => {
              const [id, min] = pair.split(':');
              return { id: id?.trim(), minHeadroomPct: min === undefined || min === '' ? 0 : Number(min) };
            }), service)
            : undefined;
          const relay = (RELAY_MODES as readonly string[]).includes(q.get('relay') ?? '') ? q.get('relay')! : undefined;
          const resume = q.get('resumeOnRestart');
          const ack = (q.get('ack') ?? '').split(',').map((k) => k.trim()).filter(Boolean);
          // Probe 5's question: which phases the run will drive, under which
          // autonomy, and the draft's answers so far (fingerprints only).
          const only = (q.get('only') ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
          const autonomy = (AUTONOMY_MODES as readonly string[]).includes(q.get('autonomy') ?? '') ? q.get('autonomy')! : undefined;
          const verifyAnswers = verifyAnswersOf((q.get('approve') ?? '').split(','), (q.get('waive') ?? '').split(','));
          try {
            const prelude = await service.prelude(slug, {
              ...(accounts?.length ? { accounts } : {}),
              ...(relay ? { relay } : {}),
              ...(resume === 'true' || resume === 'false' ? { resumeOnRestart: resume === 'true' } : {}),
              ...(ack.length ? { acknowledgedWaivers: ack } : {}),
              ...(q.get('model') ? { model: q.get('model')! } : {}),
              ...(q.get('profile') ? { permissionProfile: q.get('profile')! } : {}),
              ...(q.get('mcpPolicy') ? { mcpPolicy: q.get('mcpPolicy')! } : {}),
              ...(only.length ? { onlyPhases: only } : {}),
              ...(autonomy ? { autonomy } : {}),
              ...(verifyAnswers ? { verifyAnswers } : {}),
              // The draft's checkout, when the client says (probe 6) — absent
              // reads as the launch door's own defaults.
              ...(q.get('gitMode') ? { gitMode: q.get('gitMode')! } : {}),
              ...(q.get('isolation') ? { isolation: q.get('isolation')! } : {}),
            });
            json(res, 200, { prelude } satisfies PreludeAnswer);
          } catch (error) {
            json(res, 404, { error: String((error as Error)?.message ?? error) });
          }
          return true;
        }
        if (verb === 'rulings') {
          json(res, 200, { rulings: service.runRulings(slug) } satisfies RulingList);
          return true;
        }
        // The long poll (control-tower phase 98, #137 item 4, #144): answers
        // when `for` holds or `timeout` seconds pass, whichever is first — one
        // request where a script held an SSE stream or polled every 20 s.
        // Unauthenticated like every read; a client that goes away ends it.
        if (verb === 'wait') {
          const q = url.searchParams;
          const timeout = q.get('timeout');
          const stop = new AbortController();
          req.on?.('close', () => stop.abort());
          const answer = await service.waitFor(slug, q.get('for') ?? '', timeout === null || timeout === '' ? null : Number(timeout), stop.signal);
          json(res, answer.status, answer.body);
          return true;
        }
        // The plan a plan-mode phase presented (control-tower phase 17, #34):
        // what the halt card's reader draws beside Approve and Reject.
        if (verb === 'plan-text') {
          const phase = Number(url.searchParams.get('phase'));
          if (!Number.isInteger(phase) || phase < 1) { json(res, 400, { error: 'plan-text needs ?phase=N' }); return true; }
          const answer = service.planText(slug, phase);
          if (!answer.ok) json(res, answer.status, { error: answer.error });
          else json(res, 200, answer);
          return true;
        }
        // The plan's stored triggers, armed first (control-tower phase 98, #137).
        if (verb === 'triggers') {
          json(res, 200, { triggers: service.listTriggers(slug) } satisfies TriggerList);
          return true;
        }
        // What the plan's sessions proved (`proofs.ndjson`, the last proof of
        // each command by phase) and every run of its §Verification lines
        // (`verifications.ndjson`, newest first, `?run=` one run's, `?limit=`
        // rows) — from the FILES, like the rulings, so a finished run's answer
        // too (quiet-console phase 25). `?phase=` narrows either to one phase.
        // Both return file CONTENTS through the path's slug, which reaches
        // `runDir()`'s bare `join`, so a slug that is not one is refused (the
        // debug routes' rule) rather than read one directory up.
        if (verb === 'proofs' || verb === 'verifications') {
          if (!isSlug(slug)) {
            json(res, 400, { error: 'slug must be a plan slug: letters, digits, dot, dash, underscore' });
            return true;
          }
          const q = url.searchParams;
          const phase = q.get('phase');
          if (phase !== null && phase !== '' && !/^[1-9]\d{0,5}$/.test(phase)) {
            json(res, 400, { error: '?phase= is a phase number' });
            return true;
          }
          const which = phase ? Number(phase) : undefined;
          if (verb === 'proofs') {
            json(res, 200, service.runProofs(slug, which) satisfies RunProofs);
            return true;
          }
          const limit = q.get('limit');
          if (limit !== null && limit !== '' && !/^\d{1,6}$/.test(limit)) {
            json(res, 400, { error: '?limit= is a whole number of rows' });
            return true;
          }
          const run = (q.get('run') ?? '').slice(0, 200);
          json(res, 200, service.runVerifications(slug, {
            ...(which !== undefined ? { phase: which } : {}), ...(run ? { run } : {}), ...(limit ? { limit: Number(limit) } : {}),
          }) satisfies RunVerifications);
          return true;
        }
        // `eta` rides along rather than getting an endpoint of its own: it is
        // derived from exactly this run plus the plan's board, and a second
        // request could be answered against a board that had moved on.
        // `phaseEta` is the same estimate per open lane; the run is read once
        // and handed to it, so the three figures cannot describe different runs.
        const current = await service.runFor(slug);
        // #28: every phase carries its labelled clocks, and `durationMs` is
        // `workedMs` — a projection onto a copy, never onto a live state.
        const clockedAt = Date.now();
        json(res, 200, {
          run: withLiveErrands(withWallReadings(withPhaseClocks(current, clockedAt), clockedAt)),
          history: (await service.runsFor(slug)).map((one) => withPhaseClocks(one, clockedAt)),
          eta: await service.runEta(slug),
          phaseEta: service.runPhaseEta(slug, current),
          // Per live lane: last output, last tool call, turns since one,
          // commits and tree state, the call open longest, and the stall
          // episode if it is in one. Rides along for the same reason `eta`
          // does — a second request could be answered against a different
          // moment, and "is this lane working" is a question about one.
          liveness: service.runLiveness(slug, current),
          // Where this run's branch stands and what it would collide with, from
          // the runner's cache. Rides along for `eta`'s reason and one more:
          // it is `null` far more often than not (every shared run), and an
          // endpoint that mostly 404s teaches a client to stop asking.
          git: service.runGit(slug),
        } satisfies RunDetail);
        return true;
      }



      // `POST /api/run/:slug/rulings/:id/remember {scope: plan|global}` — a
      // ruling becomes a standing answer (phase 12). Before the run-verb block
      // because it is not a run verb: `plan` edits a versioned docs file and
      // sits behind `--allow-writes`; `global` writes a console preference and
      // sits behind nothing but the mutation guard, like `/api/prefs`. The
      // inbox's two actions and `phase-outcome.sh … --remember` all arrive here.
      if (req.method === 'POST' && verb === 'rulings' && rest[3] === 'remember') {
        const body = await readBody(req);
        const scope = body.scope === 'plan' ? 'plan' : body.scope === 'global' ? 'global' : body.scope === 'rule' ? 'rule' : null;
        if (!scope) { json(res, 400, { error: 'pass {"scope": "plan"}, {"scope": "global"} or {"scope": "rule"}' }); return true; }
        // `rule` (phase 14) writes a console preference, like `global`.
        const refusal = scope === 'plan' ? guardWrite(req, service) : guardCsrf(req);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const id = String(rest[2] ?? '').slice(0, 64);
        const outcome = await service.rememberRuling(slug, id, scope, actorOfRequest(req, service.flags, body).by);
        if (!outcome.ok) { json(res, outcome.status, { error: outcome.error }); return true; }
        json(res, 200, outcome);
        return true;
      }

      if (req.method === 'POST') {
        const refusal = guardRun(req, service);
        if (refusal) { json(res, 403, { error: refusal }); return true; }
        const body = await readBody(req);
        // A bound option names the run it was raised for (turn-by-turn phase
        // 5): a stale card never acts on the run that came after it.
        if (verb !== 'start') {
          const stale = await staleBinding(service, slug, body, verb);
          if (stale) { json(res, 409, stale); return true; }
        }

        // `POST /api/run/:slug/phase/:n/errand-answered {note}` — "Done —
        // continue" (control-tower phase 88, #124): a person answers the errand
        // the phase is parked on; the answer is recorded, the stale ask spent,
        // and the phase re-boarded with the note, as a Resume would board it.
        if (verb === 'phase' && rest[3] === 'errand-answered') {
          const phase = Number(rest[2]);
          if (!rest[2] || !/^\d+$/.test(rest[2]) || !Number.isSafeInteger(phase) || phase < 1) {
            json(res, 400, { error: 'a phase number is required' });
            return true;
          }
          const note = typeof body.note === 'string' ? body.note.slice(0, 8_000) : '';
          // The option of the step the errand names, when the card offered its options (2026-10-20).
          const choice = typeof body.choice === 'string' && body.choice ? body.choice.slice(0, 64) : undefined;
          answerPress(res, await service.answerErrand(slug, phase, note, pressActor(actorOfRequest(req, service.flags, body)), choice));
          return true;
        }

        switch (verb) {
          case 'start': {
            // Everything the operator can get wrong, answered before a run
            // exists. These used to be coerced away one by one — an unknown
            // model passed straight through to argv, an unknown effort became
            // `undefined`, a per-phase typo vanished — so the run started,
            // looked healthy, and simply was not the run that was asked for.
            const problem = modelProblem(body.model)
              ?? effortProblem(body.effort)
              ?? permissionModeProblem(body.permissionMode, body.permissionProfile)
              ?? (body.gitStrategyAck === undefined || body.gitStrategyAck === null || body.gitStrategyAck === ''
                || (GIT_STRATEGY_ACKS as readonly unknown[]).includes(body.gitStrategyAck)
                ? null : `gitStrategyAck must be one of: ${GIT_STRATEGY_ACKS.join(', ')}.`)
              // The links the form showed in full (phase 139) — refused, not trimmed.
              ?? autoOpenProblem(body.autoOpen)
              // QA's own tier is judged exactly as hard as the builder's, and
              // for the same reason: an unknown model would go straight to argv
              // and an unknown effort would be dropped, so the reviewing would
              // silently not be the reviewing that was asked for.
              ?? modelProblem(body.qaModel, 'qaModel')
              ?? effortProblem(body.qaEffort, 'qaEffort')
              ?? intProblem(body.maxParallel, 'maxParallel', 1, service.flags.maxSessions)
              ?? intProblem(body.maxConsecutiveFailures, 'maxConsecutiveFailures', 1, 50)
              // At least one round, or QA could never run at all; the ceiling is
              // arbitrary but finite, because "keep reviewing forever" is the
              // behaviour this budget exists to end.
              ?? intProblem(body.qaMaxRounds, 'qaMaxRounds', 1, 20)
              ?? intProblem(body.approvalTimeoutMinutes, 'approvalTimeoutMinutes', 1, 59)
              // The session's environment (measured-console phase 6).
              ?? sessionEnvProblem(body)
              // The per-repository threshold (phase 15): a whole number, and
              // a ceiling that is merely finite — the console's own cap clamps
              // it at admission, so the door need not know that number.
              ?? intProblem(body.maxConcurrentPerRepo, 'maxConcurrentPerRepo', 1, 99)
              // The run's own ladder rung caps (control-tower phase 5, #14):
              // zero is a legal cap (nothing climbs), a negative is not a cap.
              ?? intProblem(body.ladderPerRunRungs, 'ladderPerRunRungs', 0, 1000)
              ?? intProblem(body.ladderPerPhaseRungs, 'ladderPerPhaseRungs', 0, 100)
              ?? phaseOptionsProblem(body.phaseOptions);
            if (problem) { json(res, 400, { error: problem }); return true; }

            // The prelude's required answers (phase 11, ZTD-2/QRL-2): a FRESH
            // start says how it resumes after a restart, whether the relay is
            // armed, and which accounts it may spend. A resume answered these
            // at its own door. Refused here, by name, rather than defaulted:
            // a default silently answering `resume.on-restart` is exactly the
            // unrecorded decision the audit filed 17 times.
            if (typeof body.resumeRunId !== 'string' || !body.resumeRunId) {
              const missing: string[] = [];
              if (typeof body.resumeOnRestart !== 'boolean') missing.push('resumeOnRestart');
              if (!(RELAY_MODES as readonly string[]).includes(body.relay as string)) missing.push('relay');
              if (!Array.isArray(body.accounts) || !body.accounts.length) missing.push('accounts');
              if (missing.length) {
                json(res, 400, {
                  error: `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} required to start a run — `
                    + 'the Decisions stage answers them (resumeOnRestart: true or false; relay: off, or last-resort; accounts: [{id, minHeadroomPct}]).',
                  missing,
                });
                return true;
              }
            }

            // The git door. Asked of the RESOLVED pair, because `undefined` on
            // this door means "you did not say" and the stored preference then
            // decides — so the combination that would actually run is the one
            // that has to be judged, not the half of it the body carries.
            // `?.` on the preferences, not because they are ever missing on a
            // real console but because this door must not be the reason a
            // request 500s: a refusal is a judgement about the operator's
            // input, and it has nothing to say when there is no stored
            // preference to resolve against.
            const gitBad = gitDoorRefusal({
              isolation: (body.isolation as string) ?? service.prefs?.isolation,
              gitMode: (body.gitMode as string) ?? service.prefs?.gitMode,
            });
            if (gitBad) { json(res, 400, { error: gitBad }); return true; }

            const state = await service.startRun(slug, {
              // The one door a person opens: the request's derived actor,
              // through `OPERATOR_DOOR`. Never counted by the start ceiling.
              actor: pressActor(actorOfRequest(req, service.flags, body)),
              model: typeof body.model === 'string' && body.model ? body.model : undefined,
              // Checked above rather than passed through: the CLI only *warns*
              // on an unknown effort and carries on at its own default, so a
              // typo would quietly run every phase of a plan at the wrong one.
              effort: isEffort(body.effort) ? body.effort : undefined,
              // The run's DEFAULT permission mode (control-tower phase 11) —
              // checked above, so only a mode reaches here.
              permissionMode: (PERMISSION_MODES as readonly unknown[]).includes(body.permissionMode)
                ? body.permissionMode as (typeof PERMISSION_MODES)[number] : undefined,
              // The launch form's answer to the prelude's git-strategy rows
              // (#18). This is the one door a person presses, so it is the
              // one that must answer: while a row stands and this is absent,
              // the start is a 409 naming the rows (`GitStrategyRefusal`).
              gitStrategyAck: (GIT_STRATEGY_ACKS as readonly unknown[]).includes(body.gitStrategyAck)
                ? body.gitStrategyAck as (typeof GIT_STRATEGY_ACKS)[number] : undefined,
              gitStrategyAckRequired: true,
              // The links the form showed in full (control-tower phase 139) — the
              // launch door opens a plan's `auto-open: host` step only for one of
              // these, exactly as spelled. This is the one door that sends it:
              // converge, a webhook and `bin/` send nothing, so nothing opens there.
              autoOpenShown: Array.isArray(body.autoOpen) ? body.autoOpen as string[] : undefined,
              // Lanes this run may hold at once. Clamped to the console's own
              // ceiling as well as validated, because `--max-sessions` is a
              // machine-level promise about this host and a run may not
              // outbid it.
              maxParallel: body.maxParallel === undefined || body.maxParallel === null || body.maxParallel === ''
                ? undefined
                : Math.min(Number(body.maxParallel), service.flags.maxSessions || Number(body.maxParallel)),
              maxConsecutiveFailures: body.maxConsecutiveFailures === undefined
                || body.maxConsecutiveFailures === null || body.maxConsecutiveFailures === ''
                ? undefined
                : Number(body.maxConsecutiveFailures),
              // Only the two words mean anything, and silence is `undefined`
              // (control-tower phase 77, #102): a fresh run takes `newRun`'s
              // `keep-going`, and a RESUME keeps its own — the door used to
              // write `keep-going` over a `halt-on-everything` run the body
              // never mentioned.
              autonomy: body.autonomy === 'halt-on-everything' || body.autonomy === 'keep-going'
                ? body.autonomy : undefined,
              // Presence, not value, for the same reason: `null` is a choice
              // ("no ceiling") and travels as one, and an absent budget on a
              // resume is the run's own — never a ceiling silently removed.
              phaseBudgetUsd: 'phaseBudgetUsd' in body ? numberOrNull(body.phaseBudgetUsd) : undefined,
              runBudgetUsd: 'runBudgetUsd' in body ? numberOrNull(body.runBudgetUsd) : undefined,
              resumeRunId: typeof body.resumeRunId === 'string' ? body.resumeRunId : undefined,
              onlyPhases: phaseList(body.onlyPhases),
              phaseOptions: phaseOptions(body.phaseOptions, service),
              skills: skillList(body.skills),
              mcpServers: mcpList(body.mcpServers, service),
              // Absent lets the stored preference (fresh run) or the run's own
              // sticky choice (resume) decide, like `autoRecover` below. A typo
              // reads as absent rather than as `require`: the fail-safe here is
              // the side that keeps plans moving.
              mcpPolicy: isMcpPolicy(body.mcpPolicy) ? body.mcpPolicy : undefined,
              // Anything unrecognised is `guarded`. A typo must not be the
              // reason a run takes the guard rails off. SILENCE on a resume is
              // the run's own profile (control-tower phase 77, #102): filling
              // it with the console default turned a `bypass` run `guarded`
              // for a person who only pressed Continue.
              permissionProfile: isPermissionProfile(body.permissionProfile)
                ? body.permissionProfile
                : body.permissionProfile == null && typeof body.resumeRunId === 'string' && body.resumeRunId
                  ? undefined
                  : DEFAULT_PERMISSION_PROFILE,
              // Same posture for the git strategy: only the two exact literals
              // mean anything; everything else is `undefined`, which lets the
              // stored preference decide. A typo must never mint a branch.
              gitMode: body.gitMode === 'new-branch' ? 'new-branch'
                : body.gitMode === 'default-branch' ? 'default-branch' : undefined,
              openPr: typeof body.openPr === 'boolean' ? body.openPr : undefined,
              // And isolation once more: only the two exact words are read, and
              // anything else is `undefined` so the stored preference decides.
              // Note this door does NOT use `isolationMode()` — that coercer
              // folds a typo to `queue`, which would silently override the
              // operator's preference with the very value they turned off.
              // Unrecognised means "you did not say", not "you said queue".
              isolation: ISOLATION_MODES.includes(body.isolation as never)
                ? body.isolation as IsolationMode : undefined,
              // And settle by the same posture, for the same reason: the door
              // reads only a word the vocabulary knows, and `undefined` means
              // "you did not say" so the stored preference decides. Note it
              // does NOT use `settleStrategy()` here — that coercer folds a
              // typo to `pr`, which would override an operator whose
              // preference is `keep` with the one strategy that pushes.
              settle: SETTLE_STRATEGIES.includes(body.settle as never)
                ? body.settle as SettleStrategy : undefined,
              // The same posture once more: only the three exact words are
              // read. A typo is `undefined` — "you did not say" — so a fresh
              // run lands in `normal` and a resume keeps the class it already
              // had, rather than being silently demoted by a stale client.
              priority: RUN_PRIORITIES.includes(body.priority as never)
                ? body.priority as RunPriority : undefined,
              // A plan slug to begin after. Trimmed and length-capped like
              // every other free text that reaches a run file. Whether the
              // plan EXISTS is deliberately not checked: the chain resolves
              // against the fleet at every scan, so a slug that names nothing
              // settles at once (`planRunSettled`) rather than 400ing a start
              // over a plan the operator is about to create.
              // `''` is passed THROUGH rather than folded to `undefined`: on a
              // resume, absent means "keep the chain this run already has", so
              // an empty string is the only way an operator can take one off.
              // `newRun` ignores a falsy value, so it is still no chain on a
              // fresh run.
              startAfter: typeof body.startAfter === 'string'
                ? body.startAfter.trim().slice(0, 128) : undefined,
              // `undefined` lets the stored preference decide, exactly like
              // `gitMode` above. The POLICY takes only its one exact word —
              // a typo must never turn a reviewer into something that can
              // park every phase behind the one it read.
              reviewEachPhase: typeof body.reviewEachPhase === 'boolean' ? body.reviewEachPhase : undefined,
              reviewerPolicy: body.reviewerPolicy === 'may-hold' ? 'may-hold'
                : body.reviewerPolicy === 'comment-only' ? 'comment-only' : undefined,
              // The two ultra opt-ins, read the same cautious way: a boolean or
              // nothing, and for the mode only a word the vocabulary holds. A
              // typo must never be the reason a run starts fanning out dozens
              // of agents or billing cloud reviews the operator did not ask for.
              ultracode: typeof body.ultracode === 'boolean' ? body.ultracode : undefined,
              ultraReview: ultraReviewMode(body.ultraReview),
              attachDefaultSkills: typeof body.attachDefaultSkills === 'boolean' ? body.attachDefaultSkills : undefined,
              qa: typeof body.qa === 'boolean' ? body.qa : undefined,
              // QA's own three. `undefined` means "you did not say", so the
              // reviewer keeps inheriting the builder's model and effort and
              // the round budget falls back to its default — which is exactly
              // what every run before these existed did.
              qaModel: typeof body.qaModel === 'string' && body.qaModel ? body.qaModel : undefined,
              qaEffort: isEffort(body.qaEffort) ? body.qaEffort : undefined,
              ...(body.approvalTimeoutMinutes === undefined || body.approvalTimeoutMinutes === null
                || body.approvalTimeoutMinutes === '' ? {} : { approvalTimeoutMinutes: Number(body.approvalTimeoutMinutes) }),
              // The session's environment (measured-console phase 6): named, it
              // is the run's; `null` on a Continue clears it, on a fresh run it
              // is silence — the defaults are stored as no key either way.
              ...('cacheTtlAb' in body ? { cacheTtlAb: body.cacheTtlAb ? body.cacheTtlAb as CacheTtlAb : null } : {}),
              ...('keepWarmSec' in body ? { keepWarmSec: numberOrNull(body.keepWarmSec) } : {}),
              ...('subagentModel' in body
                ? { subagentModel: typeof body.subagentModel === 'string' && body.subagentModel ? body.subagentModel : null } : {}),
              ...('bashMaxOutput' in body ? { bashMaxOutput: numberOrNull(body.bashMaxOutput) } : {}),
              // The platform's pieces (measured-console phase 12): the same rule.
              ...('humanStepMode' in body ? { humanStepMode: body.humanStepMode ? body.humanStepMode as HumanStepMode : null } : {}),
              ...('compaction' in body ? { compaction: body.compaction ? body.compaction as CompactionMode : null } : {}),
              ...('compactionWindow' in body ? { compactionWindow: numberOrNull(body.compactionWindow) } : {}),
              // claude.ai connectors (console-token-usage C2): a boolean or
              // nothing, `ultracode`'s posture — a typo must never be the reason
              // a run's sessions carry an account's connectors.
              claudeAiConnectors: typeof body.claudeAiConnectors === 'boolean' ? body.claudeAiConnectors : undefined,
              qaMaxRounds: body.qaMaxRounds === undefined || body.qaMaxRounds === null || body.qaMaxRounds === ''
                ? undefined
                : Number(body.qaMaxRounds),
              // QA recovery's two. A word off the vocabulary is `undefined`,
              // which means "you did not say" and lets the shipped default
              // (`resume`) decide — a typo must never be the reason a recovery
              // stops resuming and starts paying for fresh sessions.
              qaFixStrategy: QA_FIX_STRATEGIES.includes(body.qaFixStrategy as never)
                ? body.qaFixStrategy as QaFixStrategy : undefined,
              qaRoundBudgetUsd: body.qaRoundBudgetUsd === undefined
                ? undefined : numberOrNull(body.qaRoundBudgetUsd),
              // The run's own rung caps — beat the console's preference (#14).
              // `null` travels as null: on a Continue it CLEARS the run's cap
              // (the settings door's reading), and a fresh run reads it as silence.
              ladderPerRunRungs: rungCapOf(body.ladderPerRunRungs),
              ladderPerPhaseRungs: rungCapOf(body.ladderPerPhaseRungs),
              // Checked against the instance's own registry, never passed
              // through — this value becomes a child's environment. Unknown
              // ids (a removed account, a typo) read as "the machine login";
              // `auto` resolves in the service against the cached meters.
              accountId: accountChoice(body.accountId, service),
              onLimit: isOnLimitPolicy(body.onLimit) ? body.onLimit : undefined,
              // #91: `pinned` or `ladder`, and nothing else — a typo is "you did
              // not say", and the plan's line or `ladder` decides.
              modelPolicy: isModelPolicy(body.modelPolicy) ? body.modelPolicy : undefined,
              // Phase 15's seven, read by the posture every word above takes:
              // only a member of the owner's vocabulary means anything, and
              // everything else is `undefined` — "you did not say" — so the
              // plan's line, the stored preference or the shipped default
              // decides. A typo must never fork a branch from a ref nobody
              // named, delete a tree, or let a session file an issue.
              baseBranch: typeof body.baseBranch === 'string' && body.baseBranch.trim()
                ? body.baseBranch.trim().slice(0, 128) : undefined,
              maxConcurrentPerRepo: body.maxConcurrentPerRepo === undefined || body.maxConcurrentPerRepo === null
                || body.maxConcurrentPerRepo === '' ? undefined : Number(body.maxConcurrentPerRepo),
              worktreeRetention: retentionWord(body.worktreeRetention),
              landing: LAND_POLICIES.includes(body.landing as never) ? body.landing as LandPolicy : undefined,
              conflictPolicy: CONFLICT_POLICIES.includes(body.conflictPolicy as never)
                ? body.conflictPolicy as ConflictPolicy : undefined,
              messaging: MESSAGING_WORDS.includes(body.messaging as never) ? body.messaging as MessagingWord : undefined,
              issuesMode: ISSUE_MODES.includes(body.issuesMode as never) ? body.issuesMode as IssueMode : undefined,
              // A boolean or nothing: absent lets the stored preference (fresh
              // run) or the run's own sticky choice (resume) decide.
              autoRecover: typeof body.autoRecover === 'boolean' ? body.autoRecover : undefined,
              // The prelude's answers (phase 11). Checked above for a fresh
              // start; coerced here so a typo never reaches the run as an
              // answer: an unknown account id is dropped (the prelude then
              // judges what is left), a minimum outside 0–100 is clamped, a
              // waiver key outside the vocabulary is ignored.
              resumeOnRestart: typeof body.resumeOnRestart === 'boolean' ? body.resumeOnRestart : undefined,
              relay: (RELAY_MODES as readonly string[]).includes(body.relay as string) ? (body.relay as RelayMode) : undefined,
              accounts: accountRequirements(body.accounts, service),
              acknowledgedWaivers: Array.isArray(body.acknowledgedWaivers)
                ? body.acknowledgedWaivers.filter((k): k is string => typeof k === 'string' && (DECISION_KEYS as readonly string[]).includes(k))
                : undefined,
              // The one recorded way past a blocking row: `{rows?, by?}`; the
              // rows are the prelude's own list, `by` is the request's actor
              // unless the body names a person.
              manifestOverride: body.manifestOverride && typeof body.manifestOverride === 'object'
                ? {
                  rows: Array.isArray((body.manifestOverride as { rows?: unknown }).rows)
                    ? ((body.manifestOverride as { rows: unknown[] }).rows).filter((k): k is string => typeof k === 'string').slice(0, 32)
                    : [],
                  by: typeof (body.manifestOverride as { by?: unknown }).by === 'string' && (body.manifestOverride as { by: string }).by.trim()
                    ? (body.manifestOverride as { by: string }).by.trim().slice(0, 64)
                    : actorOfRequest(req, service.flags, body).by,
                }
                : undefined,
              // Probe 5's answers (2026-09-18): fingerprints only. A command's
              // TEXT is not an answer — the prelude resolves each fp against
              // its own reviews, so the door never trusts a string it was sent.
              ...(() => {
                const draft = body.verifyAnswers && typeof body.verifyAnswers === 'object'
                  ? body.verifyAnswers as { approve?: unknown; waive?: unknown } : null;
                const verifyAnswers = draft ? verifyAnswersOf(draft.approve, draft.waive) : undefined;
                return verifyAnswers ? { verifyAnswers } : {};
              })(),
            });
            // Advisory, best-effort: which phases will park at boarding for an
            // unrunnable §Verification, and which are claimed by a live holder
            // this run will have to queue behind. The run is already created
            // either way — these lines are why the operator hears it now and
            // not hours in. A claim never REFUSES a whole-plan start: a foreign
            // unexpired lock queues, and the scheduler owns that wait.
            //
            // ONE try EACH, deliberately: they are independent advisories, and
            // wrapping both in a single catch meant a throw in the second
            // silently erased the first. Advisory means "may be missing", not
            // "may take another warning down with it".
            const only = phaseList(body.onlyPhases);
            const preflight: string[] = [];
            try {
              preflight.push(...await service.verificationPreflight(slug, only));
            } catch { /* advisory only — a start never fails over its warning */ }
            try {
              preflight.push(...service.claimPreflight(slug, only));
            } catch { /* ditto */ }
            json(res, 200, { run: state, preflight });
            return true;
          }
          // Every one of these goes through the service, not the runner: after a
          // console restart there is no in-memory run to act on, and the
          // runner's own methods return silently — a button that answers 200
          // and does nothing. The service edits the checkpoint on disk instead.
          case 'ask':
          case 'steer': {
            // 409 rather than 400: the request is well formed, there is simply
            // nothing listening — and the difference is what tells the console
            // to say "no session is running" instead of "bad request".
            const actor = actorOfRequest(req, service.flags, body);
            const by = actor.by;
            const key = idempotencyKey(req, body);
            // A steer takes a reason (control-tower phase 96, #142); an ask does
            // not — its question IS what it says, and why somebody asked is the question.
            const sent = verb === 'ask'
              ? service.askRun(slug, String(body.question ?? ''), by, key, targetPhase(body))
              : service.steerRun(
                slug, String(body.instruction ?? body.question ?? ''), by, key, targetPhase(body), actor.reason,
              );
            json(res, sent.ok ? 200 : 409, sent);
            return true;
          }
          // A person's answer to a relayed question (phase 14): `{approvalId,
          // answers: [{key|question, label}]}`, or one `{approvalId, key, label}`.
          // Behind `--allow-run` like the permission card beside it: it answers a
          // session that is holding a hook open. 409 when the window has closed.
          case 'answer': {
            const approvalId = typeof body.approvalId === 'string' ? body.approvalId.slice(0, 80) : '';
            if (!approvalId) { json(res, 400, { error: 'an approvalId is required' }); return true; }
            const raw = Array.isArray(body.answers) ? body.answers : [body];
            const picks = raw.flatMap((entry) => {
              const pick = entry as { key?: unknown; question?: unknown; label?: unknown } | null;
              if (typeof pick?.label !== 'string' || !pick.label.trim()) return [];
              return [{
                label: pick.label.slice(0, 200),
                ...(typeof pick.key === 'string' ? { key: pick.key.slice(0, 200) } : {}),
                ...(typeof pick.question === 'string' ? { question: pick.question } : {}),
              }];
            }).slice(0, 4);
            if (!picks.length) { json(res, 400, { error: 'pass at least one {key, label}' }); return true; }
            const answered = service.answerQuestion(slug, approvalId, picks, actorOfRequest(req, service.flags, body).by);
            json(res, answered.ok ? 200 : answered.status === 404 ? 409 : answered.status, answered);
            return true;
          }
          // A verb that found nothing to act on REFUSES, with the reason
          // (control-tower phase 53, #54–#56): each of these answered `200
          // {run: null}` — indistinguishable from working — when no run of the
          // plan was there to take it.
          case 'pause': {
            // Recorded, or refused by name (steady-console phase 45, #646): a
            // 200 only for a pause the run's record now carries — on its loop,
            // or on the stored run no loop drives — never for a press that left
            // the run as it was.
            const answer = service.pauseRun(slug, actorOfRequest(req, service.flags, body));
            if (answer.ok) json(res, 200, { run: answer.run, paused: answer.paused });
            else json(res, answer.status, { error: answer.error });
            return true;
          }
          case 'resume': {
            // A pause the loop has not reached is taken back; one that has
            // SETTLED is lifted — the run started again with its own
            // settings (control-tower phase 77, #102). Either way the answer
            // says which, and a run with no pause is refused with the reason.
            const answer = await service.resumeRun(slug, pressActor(actorOfRequest(req, service.flags, body)));
            if (answer.ok) json(res, 200, { run: answer.run, resumed: answer.resumed });
            else json(res, answer.status, { error: answer.error });
            return true;
          }
          // A person's answer to an identity park (control-tower phase 91,
          // #131): `continue` on the login the account answers now, or `move`
          // to a registered account that answers the identity the run started
          // on (`accountId`, else the first that does). Both resume the run.
          // A phase's run request (turn-by-turn phase 6, #286): the ONE approval
          // per run and act, answered as its item is — Approve takes the act.
          case 'run-request': {
            const actor = actorOfRequest(req, service.flags, body);
            const result = await service.answerRunRequest(slug, body, { by: actor.by, actor: pressActor(actor) });
            if (result.ok) { json(res, 200, result); return true; }
            const { status, ...refused } = result;
            json(res, status, refused);
            return true;
          }
          case 'identity': {
            const choice = body.choice === 'continue' || body.choice === 'move' ? body.choice : null;
            if (!choice) { json(res, 400, { error: 'pass {"choice": "continue"} or {"choice": "move", "accountId"?: "<id>"}' }); return true; }
            const accountId = typeof body.accountId === 'string' && body.accountId ? body.accountId.slice(0, 64) : undefined;
            const answer = await service.answerIdentity(slug, choice, pressActor(actorOfRequest(req, service.flags, body)), accountId);
            if (answer.ok) json(res, 200, { run: answer.run ?? null, accountId: answer.accountId });
            else json(res, answer.status ?? 409, { error: answer.reason });
            return true;
          }
          // Their own verbs and NOT `settings` fields, for the reason
          // `switch-account` is one: a hold is an act with a moment and an
          // author, not a value the next phase reads. Beside Pause/Resume
          // because that is the pair an operator compares them with — pause
          // settles the run at the next boundary, hold refuses the next
          // ADMISSION and lets the running phases finish.
          case 'hold': {
            answerRun(res, service.holdRun(slug, actorOfRequest(req, service.flags, body)), `No run of ${slug} to hold.`);
            return true;
          }
          case 'release': answerRun(res, service.releaseRun(slug, actorOfRequest(req, service.flags, body)), `No run of ${slug} to release.`); return true;
          // Its own verb, not a `settings` field: settings say what the NEXT
          // phase uses; this acts now — a live session is checkpointed and the
          // phase re-attempted under the other account without waiting.
          case 'switch-account': {
            const choice = accountChoice(body.accountId, service) ?? DEFAULT_ACCOUNT_ID;
            // `when` (control-tower phase 78, #107): `now` — the default —
            // or `boundary`, which cuts no live lane. A word the verb does not
            // know is refused rather than read as `now`: a typo must never be
            // the reason a live session was killed.
            if (body.when !== undefined && !(SWITCH_WHEN as readonly unknown[]).includes(body.when)) {
              json(res, 400, { error: `when must be one of ${SWITCH_WHEN.join(', ')}` });
              return true;
            }
            // ACT-11: the client never sent `by`, and the default was the
            // literal `'console'` — twenty of twenty-one lifetime switches
            // read as the console's own. The actor is the request's now.
            // `dry: true` (control-tower phase 25) previews the lanes it would
            // checkpoint and the ones it would leave to finish, and acts on nothing.
            const outcome = service.switchAccountRun(slug, choice, actorOfRequest(req, service.flags, body), {
              ...(body.when !== undefined ? { when: body.when as SwitchWhen } : {}),
              ...(body.dry === true ? { dry: true } : {}),
            });
            // A refusal carries `error` beside `reason`, the shape every other
            // refusal here has — the client reads `error` (control-tower phase 53).
            json(res, outcome.ok ? 200 : 409, outcome.ok ? outcome : { ...outcome, error: outcome.reason });
            return true;
          }
          // Freeze/thaw act on a live child, so unlike pause they have no
          // on-disk fallback: a null run here means this console is not the one
          // driving, which the client reports rather than papering over.
          case 'freeze': {
            const done = service.freezeRun(slug, actorOfRequest(req, service.flags, body).by, targetPhase(body));
            // `?.ok === false` rather than `!done.ok`: a refusal now carries the
            // reason the operator needs, and the optional chain keeps a service
            // that answers nothing at all reading as "it happened" exactly as
            // it did before this returned a result object.
            json(res, done?.ok === false ? 409 : 200,
              done?.ok === false ? { error: done.reason } : { run: done?.run });
            return true;
          }
          case 'thaw': {
            const done = service.thawRun(slug, targetPhase(body));
            json(res, done?.ok === false ? 409 : 200,
              done?.ok === false ? { error: done.reason } : { run: done?.run });
            return true;
          }
          case 'stop': {
            // The one control that cannot be taken back, so a phase named in
            // the body is ruled on before anything is signalled — see
            // `Service.stopRun`: named, it stops that lane only and the run
            // carries on. Same 409-with-a-reason shape the recovery verbs use.
            try {
              json(res, 200, {
                run: await service.stopRun(slug, targetPhase(body), actorOfRequest(req, service.flags, body)),
              });
            } catch (error) {
              json(res, 409, { error: (error as Error)?.message ?? 'the run could not be stopped' });
            }
            return true;
          }
          // Dismissing a stopped run's card, and taking that back. Addressed by
          // run id rather than "this plan's run": the card belongs to the run
          // that raised it, which on a plan that has run since is not the
          // latest one. Nothing is deleted — see `RunResolution`.
          case 'resolve':
          case 'unresolve': {
            const runId = typeof body.runId === 'string' ? body.runId.slice(0, 64) : '';
            if (!runId) { json(res, 400, { error: 'a runId is required' }); return true; }
            const actor = actorOfRequest(req, service.flags, body);
            const run = verb === 'resolve'
              ? await service.resolveRun(slug, runId, {
                note: typeof body.note === 'string' ? body.note.slice(0, 500) : undefined,
                by: actor.by,
                actor,
              })
              : service.unresolveRun(slug, runId);
            json(res, run ? 200 : 404, run ? { run } : { error: `no run ${runId} of ${slug}` });
            return true;
          }
          // Notes on a run (control-tower phase 96, #142): `{text, pinned?,
          // phase?}` writes one, `{id, pinned}` pins or unpins it. Behind the
          // run flag like every verb here, and for the steer's reason: a pinned
          // note is read into the boot prompt of every phase that boards after it.
          case 'notes': {
            const actor = actorOfRequest(req, service.flags, body);
            if (typeof body.id === 'string') {
              if (typeof body.pinned !== 'boolean') { json(res, 400, { error: 'pass {"id": "<note>", "pinned": true|false}' }); return true; }
              const out = service.pinRunNote(slug, body.id.slice(0, 64), body.pinned, actor);
              json(res, out.ok ? 200 : out.status, out.ok ? { note: out.note, run: out.run } : { error: out.error });
              return true;
            }
            const phase = body.phase === undefined || body.phase === null ? undefined : Number(body.phase);
            if (phase !== undefined && !(Number.isInteger(phase) && phase > 0)) {
              json(res, 400, { error: 'phase must be a phase number' });
              return true;
            }
            if (typeof body.text !== 'string') { json(res, 400, { error: 'pass {"text": "…", "pinned"?: true, "phase"?: N}' }); return true; }
            const out = service.noteRun(slug, { text: body.text, pinned: body.pinned === true, ...(phase !== undefined ? { phase } : {}) }, actor);
            json(res, out.ok ? 200 : out.status, out.ok ? { note: out.note, run: out.run } : { error: out.error });
            return true;
          }
          case 'skip': answerRun(res, service.skipPhase(slug, Number(body.phase)), `No run of ${slug} holds phase ${Number(body.phase)} to skip.`); return true;
          // Zero the consecutive-failure streak, and nothing else. Its own verb
          // rather than a corner of Retry because the thing that is wrong is
          // the COUNTER — an outage spent it, there is no phase to retry, and
          // a run at 3 of a maximum 2 had no way back at all (#37).
          // Raise the budget that stopped the work, where it was declared, and
          // retry — one press (control-tower phase 14, #40). A wait writes the
          // plan, so it answers 403 without --allow-writes; the dollars and the
          // ladder's rungs are the run's own settings. Body: {budget, phase?,
          // add? | to?, scope?: 'phase' | 'plan', reason?}.
          case 'raise-budget': {
            const raised = await service.raiseBudget(slug, {
              budget: body.budget, phase: body.phase, add: body.add, to: body.to, scope: body.scope,
            }, actorOfRequest(req, service.flags, body));
            if (!raised.ok) { json(res, raised.status, { error: raised.error }); return true; }
            json(res, 200, raised);
            return true;
          }
          case 'clear-streak': {
            const cleared = service.clearFailureStreak(slug, actorOfRequest(req, service.flags, body));
            if (!cleared.ok) { json(res, cleared.status, { error: cleared.error }); return true; }
            json(res, 200, { run: cleared.run, was: cleared.was });
            return true;
          }
          case 'retry': {
            // Retry-with-edits: an addendum for the boot prompt and/or settings
            // for this one attempt. Both optional — a bare `{phase}` is the
            // plain Retry this route has always answered, and must stay
            // byte-identical to it (`retryOverrideFrom` returns undefined).
            //
            // The options go through the SAME coercer the run-setup form's do:
            // these values reach a child process's argv, and a second door into
            // that argv with its own idea of what is allowed is how the first
            // one stops being a wall.
            const problem = body.addendum !== undefined && typeof body.addendum !== 'string'
              ? 'addendum must be a string.'
              : phaseOptionsProblem({ [String(body.phase)]: body.options });
            if (problem) { json(res, 400, { error: problem }); return true; }
            const addendum = typeof body.addendum === 'string' ? body.addendum.slice(0, ADDENDUM_MAX) : undefined;
            const actor = actorOfRequest(req, service.flags, body);
            // The act it caused, or a refusal (control-tower phase 53, #56):
            // `launched` names the run and the fresh session boarding in the
            // person slot, outside the automatic ladder. A LIVE phase's
            // addendum is delivered to its session instead, answered
            // `{delivered: 'message'}` (measured-console phase 13, #424).
            const retried = await service.pressRetry(slug, Number(body.phase), {
              ...(addendum ? { addendum } : {}),
              options: onePhaseOptions(body.options, service),
              by: actor.by,
            }, pressActor(actor));
            if (retried.ok && 'delivered' in retried) {
              json(res, 200, { run: retried.run, delivered: retried.delivered, message: retried.message });
              return true;
            }
            answerPress(res, retried);
            return true;
          }
          // One verb rather than "set the policy, then retry these three
          // phases": the two halves are useless apart, and a browser that
          // managed only the first would leave the run parked under a setting
          // saying it should not be.
          // One press, three honest steps — confirm against the board, stand
          // down what it settled, recover or continue what is real. See
          // Service.recoverPlan for why this cannot corrupt the orchestration.
          case 'recover': {
            try {
              json(res, 200, await service.recoverPlan(slug, pressActor(actorOfRequest(req, service.flags, body))));
            } catch (error) {
              json(res, 409, { error: (error as Error)?.message ?? 'the plan could not be recovered' });
            }
            return true;
          }
          // Re-run ONE recorded verification command in the operator's own
          // shell; the exit reflects back onto the record on session exit.
          case 'verify-command': {
            const result = await service.verifyInTerminal(
              slug, Number(body.phase),
              typeof body.command === 'string' ? body.command.slice(0, 2_000) : '');
            if (!result.ok) { json(res, result.status, { error: result.error }); return true; }
            json(res, 200, result);
            return true;
          }
          case 'mcp-continue': {
            try {
              json(res, 200, { run: await service.continueWithoutMcp(slug, pressActor(actorOfRequest(req, service.flags, body))) });
            } catch (error) {
              json(res, 409, { error: (error as Error)?.message ?? 'the run could not be continued' });
            }
            return true;
          }
          // The three QA-recovery verbs (issue #11). A recorded `fail` — and a
          // `pending` — holds every dependent phase, and until these existed
          // there was nothing any surface could POST: the ladder climbed inside
          // a run somebody had already started, spent its caps and parked with
          // an errand naming no action, and a hand-driven plan had no rung at
          // all.
          //
          // `qa-recover` and `qa-rerun` share a door because they share a loop
          // and differ by one word — whether a FIX session runs before the
          // review. `qa-waive` is deliberately separate: it starts nothing,
          // writes one row, and is gated on `--allow-writes` rather than
          // `--allow-run`.
          case 'qa-recover':
          case 'qa-rerun': {
            // The same coercer the run door's fields get, and for the same
            // reason: these values reach a child process's argv, and a second
            // door into that argv with its own idea of what is allowed is how
            // the first one stops being a wall.
            const problem = modelProblem(body.model)
              ?? effortProblem(body.effort)
              ?? modelProblem(body.qaModel, 'qaModel')
              ?? effortProblem(body.qaEffort, 'qaEffort')
              ?? intProblem(body.qaMaxRounds, 'qaMaxRounds', 1, 20);
            if (problem) { json(res, 400, { error: problem }); return true; }
            const phase = Number(body.phase);
            if (!Number.isInteger(phase) || phase < 1) {
              json(res, 400, { error: 'a phase number is required' }); return true;
            }
            try {
              const run = await service.qaRecover(slug, phase, {
                verb: verb === 'qa-rerun' ? 'qa-rerun' : 'qa-recover',
                // A word off the vocabulary is `undefined`, which lets the
                // run's own choice decide — a typo must never be the reason a
                // loop stops resuming and starts paying for fresh sessions.
                ...(QA_FIX_STRATEGIES.includes(body.strategy as never)
                  ? { strategy: body.strategy as QaFixStrategy } : {}),
                ...(body.qaMaxRounds === undefined || body.qaMaxRounds === null || body.qaMaxRounds === ''
                  ? {} : { qaMaxRounds: Number(body.qaMaxRounds) }),
                // `null` is a real value here — "no per-round stop" — so this
                // reads `undefined` rather than truthiness.
                ...(body.qaRoundBudgetUsd === undefined
                  ? {} : { qaRoundBudgetUsd: numberOrNull(body.qaRoundBudgetUsd) }),
                settings: {
                  ...(typeof body.model === 'string' ? { model: body.model } : {}),
                  ...(body.effort !== undefined ? { effort: String(body.effort ?? '') } : {}),
                  ...(typeof body.qaModel === 'string' ? { qaModel: body.qaModel } : {}),
                  ...(body.qaEffort !== undefined ? { qaEffort: String(body.qaEffort ?? '') } : {}),
                  ...(body.skills !== undefined ? { skills: skillList(body.skills) } : {}),
                  ...(body.mcpServers !== undefined ? { mcpServers: mcpList(body.mcpServers, service) } : {}),
                  ...(isMcpPolicy(body.mcpPolicy) ? { mcpPolicy: body.mcpPolicy } : {}),
                  ...(isPermissionProfile(body.permissionProfile)
                    ? { permissionProfile: body.permissionProfile } : {}),
                },
                by: actorOfRequest(req, service.flags, body).by,
                actor: actorOfRequest(req, service.flags, body),
              });
              json(res, 200, { run });
            } catch (error) {
              json(res, 409, {
                error: (error as Error)?.message ?? 'the QA recovery could not be started',
                ...(error instanceof RecoveryBusyError ? { sessionId: error.sessionId } : {}),
              });
            }
            return true;
          }
          // One cloud review of this run's branch, now. Guarded like every run
          // verb above it and deliberately not a setting: it is billed work on
          // the operator's own account, so each press is exactly one review and
          // nothing here can be left switched on by accident. The answer is the
          // review's own three-state result, never a run — a review that could
          // not happen must not read as one that found nothing.
          case 'ultrareview': {
            try {
              json(res, 200, await service.ultraReviewNow(slug));
            } catch (error) {
              json(res, 409, { error: (error as Error)?.message ?? 'the review could not be started' });
            }
            return true;
          }
          // The middle ground between Retry and Skip: re-check what is on disk,
          // or ask the phase's own session to finish what it started. Every one
          // of these ends in the same three checks, so none of them can mark a
          // phase done that the board does not agree about.
          case 'recheck': {
            try {
              const run = await service.recoverPhase(slug, Number(body.phase), 'recheck', {
                by: actorOfRequest(req, service.flags, body).by,
              });
              json(res, 200, { run });
            } catch (error) {
              json(res, 409, {
                error: (error as Error)?.message ?? 'the phase could not be recovered',
                ...(error instanceof RecoveryBusyError ? { sessionId: error.sessionId } : {}),
              });
            }
            return true;
          }
          // The two that board a session answer with the one they boarded
          // (control-tower phase 53, #54, #55): the phase's own session when it
          // can be resumed, else a FRESH session carrying the resume brief and
          // the instruction — never a 200 over a recovery that launched nothing.
          // One act where there were two (control-tower phase 98, #137 item 3):
          // board this phase at the next boundary with these words, ahead of
          // every other candidate — the pause and the resume-phase in one press.
          case 'board-at-boundary': {
            answerPress(res, await service.boardAtBoundary(slug, Number(body.phase), {
              ...(typeof body.instruction === 'string' ? { instruction: body.instruction.slice(0, 8_000) } : {}),
              actor: pressActor(actorOfRequest(req, service.flags, body)),
            }));
            return true;
          }
          // Stored triggers (control-tower phase 98, #137): `{when, verb, body?,
          // every?, expiresAt?, note?}` arms one; `/:id/cancel` cancels it.
          case 'triggers': {
            const actor = actorOfRequest(req, service.flags, body);
            if (rest[2]) {
              if (rest[3] !== 'cancel') { json(res, 404, { error: 'a trigger takes /cancel' }); return true; }
              const out = service.cancelTrigger(slug, String(rest[2]).slice(0, 32), actor);
              json(res, out.ok ? 200 : out.status, out.ok ? { trigger: out.trigger } : { error: out.error });
              return true;
            }
            const out = service.armTrigger(slug, {
              when: body.when, verb: body.verb ?? body.then, body: body.body, every: body.every, mode: body.mode,
              expiresAt: body.expiresAt, note: body.note,
            }, actor);
            json(res, out.ok ? 200 : out.status, out.ok ? { trigger: out.trigger } : { error: out.error });
            return true;
          }
          case 'closeout':
          case 'resume-phase': {
            answerPress(res, await service.pressResume(slug, Number(body.phase), verb === 'closeout' ? 'closeout' : 'resume', {
              ...(typeof body.instruction === 'string' ? { instruction: body.instruction.slice(0, 8_000) } : {}),
              actor: pressActor(actorOfRequest(req, service.flags, body)),
            }));
            return true;
          }
          // Checkout survives sessions (control-tower phase 90, #123 #139 #150):
          // the parked refusal's repair, the two escapes from a run-long branch
          // hold, and a stable tree for a person's errand.
          case 'repair-checkout': {
            const answer = await service.repairCheckout(slug, pressActor(actorOfRequest(req, service.flags, body)));
            if (answer.ok) json(res, 200, { run: answer.run });
            else json(res, answer.status, { error: answer.error });
            return true;
          }
          case 'isolate': {
            answerRun(res, service.isolateRun(slug, actorOfRequest(req, service.flags, body).by),
              `No shared-checkout run of ${slug} to switch to its own checkout.`);
            return true;
          }
          case 'isolate-phase': {
            const answer = await service.isolatePhase(slug, Number(body.phase), actorOfRequest(req, service.flags, body).by);
            if (answer.ok) json(res, 200, { run: answer.run });
            else json(res, answer.status, { error: answer.error });
            return true;
          }
          // An operator's waiver of ONE §Verification line for one phase,
          // mid-run (one-pool phase 21, #267): a ruling on the plan's ledger
          // and an entry on the run, which the next verification honours.
          case 'verify-waive': {
            const phase = Number(body.phase);
            if (!Number.isInteger(phase) || phase < 1 || typeof body.line !== 'string' || !body.line.trim()) {
              json(res, 400, { error: 'verify-waive needs {phase, line, reason}.' });
              return true;
            }
            // The waiver taken back (steady-console phase 26): `{phase, line, revoke: true}`.
            if (body.revoke === true) {
              const taken = await service.revokeVerifyWaiver(
                slug, phase, body.line.slice(0, 8_000), pressActor(actorOfRequest(req, service.flags, body)),
                typeof body.expectRunId === 'string' ? body.expectRunId : undefined,
              );
              if (taken.ok) json(res, 200, { waiver: taken.waiver, run: taken.run });
              else json(res, taken.status, { error: taken.error });
              return true;
            }
            const answer = await service.waiveVerifyLine(
              slug, phase, body.line.slice(0, 8_000), typeof body.reason === 'string' ? body.reason : '',
              pressActor(actorOfRequest(req, service.flags, body)),
              typeof body.expectRunId === 'string' ? body.expectRunId : undefined,
            );
            if (answer.ok) json(res, 200, { waiver: answer.waiver, run: answer.run });
            else json(res, answer.status, { error: answer.error });
            return true;
          }
          case 'errand-tree': {
            const answer = await service.errandTree(slug, Number(body.phase), actorOfRequest(req, service.flags, body).by);
            if (answer.ok) json(res, 200, { tree: answer.tree, adopted: answer.adopted });
            else json(res, answer.status, { error: answer.error });
            return true;
          }
          // A phase parked on git configuration its session planted
          // (steady-console phase 22, #460): `remove` unsets each entry from
          // the file it stands in, `confirm` keeps it; either boards the phase.
          case 'tree-config': {
            const phase = Number(body.phase);
            const act = body.act === 'remove' || body.act === 'confirm' ? body.act : null;
            if (!Number.isInteger(phase) || phase < 1 || !act) {
              json(res, 400, { error: "tree-config needs {phase, act: 'remove' | 'confirm'}." });
              return true;
            }
            answerPress(res, await service.treeConfig(slug, phase, act, pressActor(actorOfRequest(req, service.flags, body))));
            return true;
          }
          // Move aside an orphaned index.lock a `run-tree-locked` halt offered
          // (steady-console phase 45, #682), and board the phase again.
          case 'tree-lock': {
            const phase = Number(body.phase);
            if (!Number.isInteger(phase) || phase < 1) { json(res, 400, { error: 'tree-lock needs {phase}.' }); return true; }
            answerPress(res, await service.treeLock(slug, phase, pressActor(actorOfRequest(req, service.flags, body))));
            return true;
          }
          // "Delegate to the session" (control-tower phase 53, #54): the acts a
          // phase declared for a person (`--needs human-acts`) handed to its
          // session — a ruling naming who delegated, and a resume with the words.
          case 'delegate': {
            const phase = Number(body.phase);
            if (!Number.isInteger(phase) || phase < 1) { json(res, 400, { error: 'a phase number is required' }); return true; }
            const words = typeof body.instruction === 'string' ? body.instruction.slice(0, 8_000) : '';
            answerPress(res, await service.delegatePhase(slug, phase, words, pressActor(actorOfRequest(req, service.flags, body))));
            return true;
          }
          case 'plan-approval': {
            // A person's answer to a plan a plan-mode phase presented
            // (control-tower phase 11, #34): approve resumes the SAME session
            // in acceptEdits, reject records why and leaves the phase parked.
            const decision = body.decision === 'approve' || body.decision === 'reject' ? body.decision : null;
            const phase = Number(body.phase);
            if (!decision || !Number.isInteger(phase) || phase < 1) {
              json(res, 400, { error: 'plan-approval needs {phase, decision: "approve" | "reject"}.' });
              return true;
            }
            try {
              const result = await service.decidePlan(
                slug, phase, decision, actorOfRequest(req, service.flags, body).by,
                typeof body.reason === 'string' && body.reason.trim() ? body.reason.slice(0, 2_000) : undefined,
              );
              if (!result.ok) json(res, result.status, { error: result.error });
              else json(res, 200, result);
            } catch (error) {
              json(res, 409, { error: (error as Error)?.message ?? 'the plan could not be decided' });
            }
            return true;
          }
          case 'settings': {
            // Read once: the coercer folds a typo to `undefined`, and two reads of it in one
            // expression were two chances to disagree. (P14 QA round 1, Low.)
            const ultraReview = ultraReviewMode(body.ultraReview);
            // The same door as `start`, and for the same reason: a settings
            // patch reaches the very next phase to board, so a value nobody
            // checked is a value that quietly changes the rest of the run.
            const problem = modelProblem(body.model)
              ?? effortProblem(body.effort)
              ?? permissionModeProblem(body.permissionMode, body.permissionProfile)
              // QA's own tier is judged exactly as hard as the builder's, and
              // for the same reason: an unknown model would go straight to argv
              // and an unknown effort would be dropped, so the reviewing would
              // silently not be the reviewing that was asked for.
              ?? modelProblem(body.qaModel, 'qaModel')
              ?? effortProblem(body.qaEffort, 'qaEffort')
              ?? intProblem(body.maxParallel, 'maxParallel', 1, service.flags.maxSessions)
              ?? intProblem(body.maxConsecutiveFailures, 'maxConsecutiveFailures', 1, 50)
              // At least one round, or QA could never run at all; the ceiling is
              // arbitrary but finite, because "keep reviewing forever" is the
              // behaviour this budget exists to end.
              ?? intProblem(body.qaMaxRounds, 'qaMaxRounds', 1, 20)
              ?? intProblem(body.approvalTimeoutMinutes, 'approvalTimeoutMinutes', 1, 59)
              // The session's environment (measured-console phase 6).
              ?? sessionEnvProblem(body)
              ?? intProblem(body.maxConcurrentPerRepo, 'maxConcurrentPerRepo', 1, 99)
              ?? intProblem(body.ladderPerRunRungs, 'ladderPerRunRungs', 0, 1000)
              ?? intProblem(body.ladderPerPhaseRungs, 'ladderPerPhaseRungs', 0, 100)
              ?? phaseOptionsProblem(body.phaseOptions);
            if (problem) { json(res, 400, { error: problem }); return true; }

            // Isolation goes ONE WAY mid-run, and this is where the other way
            // is refused out loud rather than dropped. `applySettings` ignores
            // a raise, which is the right behaviour for a machine and the wrong
            // answer for a person: an operator who ticked the box and got a 200
            // would believe the run had moved. A 409 that names the way forward
            // is the difference. See `RunSettingsPatch.isolation` for why the
            // raise cannot be honoured at all.
            if (body.isolation === ISOLATED) {
              const live = await service.runFor(slug);
              if (live?.isolation !== ISOLATED) {
                json(res, 409, {
                  error: 'A run cannot be moved into its own checkout while it is running — '
                    + 'its commits are on the branch in the checkout it started in. '
                    + 'Stop the run and start it again with isolation on.',
                });
                return true;
              }
            }
            // Two more one-way words (phase 15), refused out loud for
            // isolation's reason. The base branch is a fact about the PAST
            // once the run's branch has been cut: a new word would describe a
            // fork that never happened. Re-asserting the word the run already
            // has stays a 200 — a form that resubmits every field must not
            // 409 on the one it did not touch.
            if (typeof body.baseBranch === 'string' && body.baseBranch.trim()) {
              const live = await service.runFor(slug);
              if (live && branchExists(live) && live.baseBranch !== body.baseBranch.trim()) {
                json(res, 409, {
                  error: `The run's branch has already been cut${live.baseBranch ? ` from ${live.baseBranch}` : ''} — `
                    + 'a base branch can be changed only before the first phase boards. '
                    + 'Stop the run and start it again with the new base.',
                });
                return true;
              }
            }
            // The run's account pool, after launch (control-tower phase 77,
            // #101): checked against the registry exactly as `start` checks it.
            // A list naming nothing this console knows is refused by name —
            // stored, an empty pool would read as "every account".
            const pool = accountRequirements(body.accounts, service);
            if (Array.isArray(body.accounts) && !pool?.length) {
              json(res, 400, {
                error: 'accounts must name at least one account this console knows — '
                  + '[{id, minHeadroomPct}], where "default" is the machine login.',
              });
              return true;
            }
            // …and `issuesMode` may only TIGHTEN: loosening it would let the
            // sessions already boarded file on the repository under a word
            // nobody launched them with.
            // A run with no word of its own files under this console's
            // (phase 115), so it is judged by that word: moving a `draft` run
            // to `off` on a console that files would widen it.
            if (ISSUE_MODES.includes(body.issuesMode as never)) {
              const live = await service.runFor(slug);
              const consoleWord = service.consoleIssueWord();
              if (live && issuesModeLoosens(live, body.issuesMode as string, consoleWord)) {
                const at = live.issuesMode
                  ? `is at ${live.issuesMode}`
                  : `has no word of its own and files under this console's (${consoleWord ?? 'off'})`;
                const widened = body.issuesMode === DEFAULT_ISSUES && live.issuesMode
                  ? `; ${DEFAULT_ISSUES} would hand it this console's ${consoleWord}`
                  : '';
                json(res, 409, {
                  error: `A run's issues word may only tighten mid-run (file → draft → off) — this run ${at}${widened}. `
                    + 'Stop the run and start it again to widen it.',
                });
                return true;
              }
            }

            const patch: RunSettingsPatch = {
              ...(typeof body.model === 'string' && body.model ? { model: body.model } : {}),
              // `''` is not a failed check here — it is the operator asking for
              // this machine's own default, which `newRun` stores as no key at
              // all. An unknown value never reaches this line any more; it 400s
              // above, where it can still be explained.
              ...('effort' in body ? { effort: isEffort(body.effort) ? body.effort : '' } : {}),
              // The run's default permission mode, read at the next boarding;
              // `''` clears it back to `acceptEdits` (control-tower phase 11).
              ...('permissionMode' in body
                ? { permissionMode: (PERMISSION_MODES as readonly unknown[]).includes(body.permissionMode)
                  ? body.permissionMode as (typeof PERMISSION_MODES)[number] : '' as const }
                : {}),
              // Both already understood by `applySettings`; only the door was
              // missing, so a browser could not change either mid-run.
              ...('maxParallel' in body
                ? { maxParallel: body.maxParallel === null || body.maxParallel === ''
                    ? 0
                    : Math.min(Number(body.maxParallel), service.flags.maxSessions || Number(body.maxParallel)) } : {}),
              ...(typeof body.autoRecover === 'boolean' ? { autoRecover: body.autoRecover } : {}),
              ...(body.autonomy === 'keep-going' || body.autonomy === 'halt-on-everything'
                ? { autonomy: body.autonomy } : {}),
              ...('phaseBudgetUsd' in body ? { phaseBudgetUsd: numberOrNull(body.phaseBudgetUsd) } : {}),
              ...('runBudgetUsd' in body ? { runBudgetUsd: numberOrNull(body.runBudgetUsd) } : {}),
              // Was a bare `Number(...)`, which turned an absent or empty value
              // into NaN and a garbage string into NaN too — a run could be
              // told its failure ceiling was NaN and compare against it forever.
              ...('maxConsecutiveFailures' in body && body.maxConsecutiveFailures !== null
                && body.maxConsecutiveFailures !== ''
                ? { maxConsecutiveFailures: Number(body.maxConsecutiveFailures) } : {}),
              ...('onlyPhases' in body ? { onlyPhases: phaseList(body.onlyPhases) ?? null } : {}),
              ...('phaseOptions' in body ? { phaseOptions: phaseOptions(body.phaseOptions, service) ?? null } : {}),
              ...('skills' in body ? { skills: skillList(body.skills) ?? null } : {}),
              ...('mcpServers' in body ? { mcpServers: mcpList(body.mcpServers, service) ?? null } : {}),
              ...(isMcpPolicy(body.mcpPolicy) ? { mcpPolicy: body.mcpPolicy } : {}),
              ...(isPermissionProfile(body.permissionProfile)
                ? { permissionProfile: body.permissionProfile } : {}),
              ...(body.gitMode === 'new-branch' || body.gitMode === 'default-branch'
                ? { gitMode: body.gitMode } : {}),
              ...(typeof body.openPr === 'boolean' ? { openPr: body.openPr } : {}),
              // Only a value the vocabulary knows is passed on; the raise has
              // already 409'd above, so what reaches `applySettings` here is
              // either a drop or the no-op of re-asserting what the run is.
              ...(ISOLATION_MODES.includes(body.isolation as never)
                ? { isolation: body.isolation as IsolationMode } : {}),
              // Both directions here, unlike isolation — and with no 409 above
              // it, because there is no impossible direction to refuse: settle
              // decides what happens to the branch when the run ENDS, and that
              // has not happened yet whichever way it is moved.
              ...(SETTLE_STRATEGIES.includes(body.settle as never)
                ? { settle: body.settle as SettleStrategy } : {}),
              // Both directions here, unlike isolation: `normal` is a real
              // instruction ("put this back in the ordinary queue"), not the
              // absence of one, and `applySettings` stores it as the omission
              // it has always been.
              ...(RUN_PRIORITIES.includes(body.priority as never)
                ? { priority: body.priority as RunPriority } : {}),
              ...(typeof body.reviewEachPhase === 'boolean' ? { reviewEachPhase: body.reviewEachPhase } : {}),
              ...(body.reviewerPolicy === 'may-hold' || body.reviewerPolicy === 'comment-only'
                ? { reviewerPolicy: body.reviewerPolicy } : {}),
              ...(typeof body.ultracode === 'boolean' ? { ultracode: body.ultracode } : {}),
              // `off` IS a value here, unlike on `start`: a patch that omits the
              // field means "leave it alone", so an operator turning the cloud
              // reviewer back off has to be able to say the word.
              ...(ultraReview ? { ultraReview } : {}),
              ...(typeof body.attachDefaultSkills === 'boolean'
                ? { attachDefaultSkills: body.attachDefaultSkills } : {}),
              // QA's own three, mid-run and in both directions. An operator who
              // sees a run burning rounds on one phase must be able to stop
              // THAT without stopping the run — the same reason
              // `reviewEachPhase` is patchable. Omitting a field still means
              // "leave it alone"; the validation above has already refused an
              // unknown model, an unknown effort or a round budget out of range.
              // Presence, not truthiness — for the reason `effort` above has:
              // `''` is the operator taking the override OFF, which
              // `applySettings` stores as no key at all, and a truthiness test
              // could never deliver it. `qaEffort` had exactly that dead branch
              // (QA F6): it could be set mid-run and never cleared.
              //
              // Do not write the `in body` idiom with a placeholder name in a
              // comment here: `run-settings-parity.test.ts` reads this file as
              // TEXT, and it read the placeholder as a field the door accepts.
              ...('qaModel' in body
                ? { qaModel: typeof body.qaModel === 'string' ? body.qaModel : '' } : {}),
              ...('qaEffort' in body
                ? { qaEffort: isEffort(body.qaEffort) ? body.qaEffort : '' } : {}),
              ...(body.qaMaxRounds === undefined || body.qaMaxRounds === null || body.qaMaxRounds === ''
                ? {} : { qaMaxRounds: Number(body.qaMaxRounds) }),
              // `null` or '' puts the card back on the hook call's hour (#140).
              ...('approvalTimeoutMinutes' in body
                ? { approvalTimeoutMinutes: body.approvalTimeoutMinutes ? Number(body.approvalTimeoutMinutes) : null } : {}),
              // The session's environment (measured-console phase 6): `null` or
              // '' puts a field back to its default; each lands on the next spawn.
              ...('cacheTtlAb' in body ? { cacheTtlAb: body.cacheTtlAb ? body.cacheTtlAb as CacheTtlAb : null } : {}),
              ...('keepWarmSec' in body ? { keepWarmSec: numberOrNull(body.keepWarmSec) } : {}),
              ...('subagentModel' in body
                ? { subagentModel: typeof body.subagentModel === 'string' && body.subagentModel ? body.subagentModel : null } : {}),
              ...('bashMaxOutput' in body ? { bashMaxOutput: numberOrNull(body.bashMaxOutput) } : {}),
              // The platform's pieces (measured-console phase 12): the same rule.
              ...('humanStepMode' in body ? { humanStepMode: body.humanStepMode ? body.humanStepMode as HumanStepMode : null } : {}),
              ...('compaction' in body ? { compaction: body.compaction ? body.compaction as CompactionMode : null } : {}),
              ...('compactionWindow' in body ? { compactionWindow: numberOrNull(body.compactionWindow) } : {}),
              // claude.ai connectors (console-token-usage C2), both directions
              // mid-run: `false` keeps them out from the next spawn.
              ...(typeof body.claudeAiConnectors === 'boolean' ? { claudeAiConnectors: body.claudeAiConnectors } : {}),
              // Both directions mid-run, like `qaModel`/`qaEffort` above: a
              // value off the vocabulary clears the override rather than
              // setting one, and `null` on the round budget is a real value
              // ("no per-round stop") rather than an absence.
              ...('qaFixStrategy' in body
                ? {
                  qaFixStrategy: QA_FIX_STRATEGIES.includes(body.qaFixStrategy as never)
                    ? body.qaFixStrategy as QaFixStrategy : undefined,
                }
                : {}),
              ...(body.qaRoundBudgetUsd === undefined
                ? {} : { qaRoundBudgetUsd: numberOrNull(body.qaRoundBudgetUsd) }),
              ...(isOnLimitPolicy(body.onLimit) ? { onLimit: body.onLimit } : {}),
              ...(isModelPolicy(body.modelPolicy) ? { modelPolicy: body.modelPolicy } : {}),
              // Phase 15's seven. The two refusals have already 409'd above,
              // so what reaches `applySettings` here is a move it may make or
              // the no-op of re-asserting what the run is. Presence, not
              // truthiness, on the three that can be CLEARED (`''`/`null` is
              // the operator taking the run's word off, which `applySettings`
              // stores as no key); a word off a closed vocabulary is dropped.
              ...(typeof body.baseBranch === 'string' ? { baseBranch: body.baseBranch.trim().slice(0, 128) } : {}),
              ...('maxConcurrentPerRepo' in body
                ? { maxConcurrentPerRepo: body.maxConcurrentPerRepo === null || body.maxConcurrentPerRepo === ''
                    ? null : Number(body.maxConcurrentPerRepo) } : {}),
              // Raised (or cleared) mid-run — the verb a spent cap's errand
              // names, and the one phase 14's raise announces (#14).
              ...('ladderPerRunRungs' in body
                ? { ladderPerRunRungs: body.ladderPerRunRungs === null || body.ladderPerRunRungs === ''
                    ? null : Number(body.ladderPerRunRungs) } : {}),
              ...('ladderPerPhaseRungs' in body
                ? { ladderPerPhaseRungs: body.ladderPerPhaseRungs === null || body.ladderPerPhaseRungs === ''
                    ? null : Number(body.ladderPerPhaseRungs) } : {}),
              ...('worktreeRetention' in body ? { worktreeRetention: retentionWord(body.worktreeRetention) ?? null } : {}),
              ...(LAND_POLICIES.includes(body.landing as never) ? { landing: body.landing as LandPolicy } : {}),
              ...(CONFLICT_POLICIES.includes(body.conflictPolicy as never)
                ? { conflictPolicy: body.conflictPolicy as ConflictPolicy } : {}),
              ...(MESSAGING_WORDS.includes(body.messaging as never) ? { messaging: body.messaging as MessagingWord } : {}),
              ...(ISSUE_MODES.includes(body.issuesMode as never) ? { issuesMode: body.issuesMode as IssueMode } : {}),
              // Three of the prelude's answers, after launch (control-tower
              // phase 77, #101): a boolean, a relay word, a pool — anything
              // else is "you did not say", the posture every word above takes.
              ...(typeof body.resumeOnRestart === 'boolean' ? { resumeOnRestart: body.resumeOnRestart } : {}),
              ...((RELAY_MODES as readonly string[]).includes(body.relay as string) ? { relay: body.relay as RelayMode } : {}),
              ...(pool?.length ? { accounts: pool } : {}),
            };
            // What the patch cannot carry is refused BY NAME, in one 409, and
            // the rest applied (control-tower phase 13, #31): the sheet opens
            // while a lane is wedged, and a person must be told which of their
            // changes did not land. Two kinds — a field a live lane holds
            // (`lockedSettingRefusals`: only a real move, never a re-assertion),
            // and the account, which is its own verb.
            const refused: RefusedSetting[] = lockedSettingRefusals(await service.runFor?.(slug) ?? null, patch);
            for (const { field } of refused) delete patch[field as keyof RunSettingsPatch];
            if ('accountId' in body) {
              refused.push({
                field: 'accountId',
                verb: SETTING_VERBS.accountId,
                why: `a run's account moves through its own verb, ${SETTING_VERBS.accountId} `
                  + `(POST /api/run/${slug}/${SETTING_VERBS.accountId}), which checkpoints the live sessions first`,
              });
            }
            // The plan's QA gate (#31): written here, before the patch, by the
            // one QA writer — refused by name without the person's
            // confirmation or `--allow-writes`, and journalled with the patch
            // when it moved.
            // The derived actor, whole — `reason` included (phase 96's note).
            const actor = actorOfRequest(req, service.flags, body);
            let before: Record<string, unknown> | undefined;
            if (typeof body.qa === 'boolean') {
              const moved = await service.setRunQa(slug, body.qa, { confirm: body.confirm, by: actor.by });
              if (!moved.ok) refused.push({ field: 'qa', why: moved.why });
              else if (moved.from !== moved.to) {
                patch.qa = body.qa;
                before = { qa: moved.from };
              }
            }
            const run = refused.length && !Object.keys(patch).length
              ? await service.runFor?.(slug) ?? null
              : service.configureRun(slug, patch, actor, before ? { before } : {});
            if (refused.length) {
              json(res, 409, {
                error: `${refused.map((row) => `${row.field} was not applied — ${row.why}`).join('; ')}. `
                  + 'Everything else in the patch was applied.',
                refused,
                run,
              });
              return true;
            }
            json(res, 200, { run });
            return true;
          }
          default:
            // The table is the list (control-tower phase 98): a word it does not
            // hold is no verb of this console's, whoever sent it.
            json(res, 404, { error: `No run verb "${verb}" — the table's are ${RUN_SWITCH_WORDS.join(', ')}` });
            return true;
        }
      }
    }

    /* ---------------- guarded writes ---------------- */
    if (head === 'write' && req.method === 'POST') {
      const refusal = guardWrite(req, service);
      if (refusal) { json(res, 403, { error: refusal }); return true; }

      const body = (await readBody(req)) as WriteRequest;
      const root = service.root!;

      if (body.action === 'open-editor') {
        const outcome = await openInEditor(String(body.path ?? ''), root.docsDir ?? root.path);
        json(res, outcome.ok ? 200 : 500, outcome);
        return true;
      }

      // A gate's door is the REQUEST's, never the body's (control-tower phase
      // 129, #218): `door: 'console'` in a body once let any caller past
      // guardWrite approve a MANUAL gate through the console's own door.
      delete body.door;
      const plan = planWrite(body, { root: root.path, docsDir: root.docsDir });
      if (url.searchParams.get('dry') === '1') {
        json(res, 200, { dryRun: true, command: `${plan.script} ${plan.args.join(' ')}`, description: plan.description });
        return true;
      }
      // …so an approval here asks what the gate route asks: the same Service
      // door, the same person test, the same refusal of a manual gate.
      if (body.action === 'gate-approve') {
        const actor = actorOfRequest(req, service.flags, body as Record<string, unknown>);
        const outcome = await service.approveGate(String(body.slug), Number(body.phase), {
          approve: body.revoke !== true,
          by: body.by,
          note: body.reason,
          actor,
          door: pressDoorOf(actor),
        });
        json(res, outcome.ok ? 200 : 409, {
          ...outcome, ...(outcome.ok ? {} : { error: outcome.detail }), description: plan.description,
        });
        return true;
      }
      const outcome = await runWrite(plan, { scriptsDir: service.flags.scriptsDir, root: root.path });
      service.invalidateAll();
      json(res, outcome.ok ? 200 : 500, { ...outcome, description: plan.description });
      return true;
    }

    json(res, 404, { error: `No API route for ${path}` });
    return true;
  } catch (error) {
    const message = error instanceof WriteError ? error.message : String((error as Error)?.message ?? error);
    // 409 for a claimed phase: the request is well formed and the caller did
    // nothing wrong — somebody else is simply working that phase. 500 would
    // read as a console fault and send the operator looking for the wrong bug.
    const status = error instanceof PhaseClaimedError || error instanceof RecoveryBusyError || error instanceof PreludeRefusal
      || error instanceof GitStrategyRefusal ? 409
      : error instanceof WriteError ? 400
        : 500;
    json(res, status, {
      error: message,
      ...(error instanceof PhaseClaimedError
        ? { claimed: { slug: error.slug, phase: error.phase, ...error.lock } }
        : {}),
      // 409 for the prelude too (phase 11): the request is well formed and the
      // console is fine — the manifest still owes an answer. The body lists
      // every unanswered row so the form can name them all, not the first.
      ...(error instanceof PreludeRefusal
        ? { unanswered: error.unanswered, prelude: error.prelude }
        : {}),
      // …and for the plan's git lines (control-tower phase 11, #18): every
      // line this launch does not honour, so the form can offer the choice.
      ...(error instanceof GitStrategyRefusal
        ? { gitStrategy: { lines: error.lines, ack: error.ack } }
        : {}),
      // The same 409-with-sessionId shape `resolveRecovery` refusals use, so
      // the client navigates to the live session instead of erroring.
      ...(error instanceof RecoveryBusyError ? { sessionId: error.sessionId } : {}),
    });
    return true;
  }
}
