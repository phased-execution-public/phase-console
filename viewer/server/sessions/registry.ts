/**
 * The session registry — who is in this repository right now.
 *
 * Until this existed an interactive `claude`, a console agent and an autopilot
 * lane could see each other only through lock files and leases: a person's
 * session that ended with its lock still on disk held the queue for the rest
 * of the lease, and a live one read no differently from a dead one. The
 * user-scope hook (`scripts/session-hook.sh`, installed from Settings or
 * `phase-console install-hooks`) now reports SessionStart / Stop / SessionEnd
 * for every Claude session on the machine whose working directory a console
 * owns — by POST while the console is up, by a file in the instance's inbox
 * while it is not — and this module keeps the answer.
 *
 * Three rules the code is built around. **Presence is a three-valued answer**:
 * `ended` (the hook said so, or the session's process is gone), `live` (seen
 * recently and nothing says otherwise), `unknown` (nobody reports it; lease
 * rules apply) — a reader that cannot tell `unknown` from `ended` would turn
 * an un-hooked machine into a machine where every lock is debris. **Only a
 * STRONG correlation may make a lock debris**: the lock's own `session=` line
 * naming the session. Matching by `<user>@<host>` and time is for display —
 * a person with two sessions ends one, and the other still holds its lock.
 * **The hook is the writer and this is the reader**: nothing here invents a
 * session; a payload is validated, capped and applied, never trusted.
 *
 * State lives under `INSTANCE_STATE_DIR/sessions/` — per instance, like the
 * accounts and MCP registries and for the same reason: two consoles on one
 * machine are two projects. `<id>.json` is the record; `inbox/` is where the
 * hook drops events it could not POST, ingested at boot, on a watcher event
 * and on a slow poll, then deleted.
 */

import type { InferredScope } from './scope-inference.ts';
import {
  appendFileSync,
  closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync,
  writeSync, type FSWatcher,
} from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';

import { CLAUDE_COMM, processState, processStartedMs, processStateAsync, type ProcessState } from '../pid.ts';
import type { Presence, PresenceEndSource } from '../../shared/run-lifecycle.js';

/* ------------------------------------------------------------------ *
 * Vocabulary
 * ------------------------------------------------------------------ */

export type SessionEventName = 'SessionStart' | 'SessionEnd' | 'Stop' | 'Notification';

/**
 * What a session can be stopped waiting FOR.
 *
 * Three words, one per notification the CLI actually sends that stops a
 * session, deliberately NOT one word per `notification_type`: `permission` and
 * `elicitation` are both "answer this or nothing proceeds" and the console
 * offers the same nothing for either, while `input` is a finished turn, which
 * is what a terminal at rest looks like. Anything else is not a wait at all
 * (`NOTIFICATION_WAIT_KINDS` maps only the types that stop a session), and a
 * type in none of the maps leaves the record untouched.
 */
export type WaitingKind = 'permission' | 'elicitation' | 'input';

/**
 * The CLI's `notification_type` → what the session is waiting for.
 *
 * ⚠️ Every key here is a payload the CLI documents, and the map is
 * deliberately CLOSED: an unlisted type raises nothing, which is the safe
 * direction (a missed row costs an operator a glance at the sessions page; a
 * spurious urgent push costs the channel). `tests/unit/session-hook.bats` pins
 * the payloads against real hook input.
 *
 * The CLI's hooks reference lists twelve types (2026-09, CLI 2.1.272); every
 * one is in exactly one of `NOTIFICATION_WAIT_KINDS`, `NOTIFICATION_ANSWERS`
 * and `NOTIFICATION_IGNORED`, and `test/docs-parity.test.ts` holds the list to
 * the three maps. A URL elicitation is an elicitation; a background agent that
 * needs input is a turn waiting on its person, like an idle prompt.
 */
export const NOTIFICATION_WAIT_KINDS: Readonly<Record<string, WaitingKind>> = Object.freeze({
  permission_prompt: 'permission',
  elicitation_dialog: 'elicitation',
  elicitation_url_dialog: 'elicitation',
  idle_prompt: 'input',
  agent_needs_input: 'input',
});

/**
 * The types that ANSWER an open wait of their kind (REG-4): the CLI documents
 * an elicitation completing or being responded to, and a background agent
 * completing — the closest thing to the "answered" hook the registry was built
 * without. A type here clears a wait of the kind it names and nothing else.
 */
export const NOTIFICATION_ANSWERS: Readonly<Record<string, WaitingKind>> = Object.freeze({
  elicitation_complete: 'elicitation',
  elicitation_response: 'elicitation',
  agent_completed: 'input',
});

/**
 * The documented types that are not a wait and answer none: a sign-in that
 * succeeded, and the quota family's automatic resume (2.1.234+). Listed so the
 * console's silence about them is a decision, not a gap — a type in NONE of the
 * three maps is new, and is warned once per value (`sessions.notification-unmapped`).
 */
export const NOTIFICATION_IGNORED: readonly string[] = Object.freeze([
  'auth_success',
  'quota_auto_resume_fired',
  'quota_auto_resume_stale',
  'quota_auto_resume_disabled',
]);

/** Does this build act on a declared `notification_type` at all? */
export function actsOnNotification(type: string): boolean {
  return type in NOTIFICATION_WAIT_KINDS || type in NOTIFICATION_ANSWERS;
}

/** How a wait ended: answered (a turn ended, progress, an answer type), the session ended, or nobody answered in time. */
export type WaitOutcome = 'answered' | 'ended' | 'unanswered';

/**
 * How long a wait may stand before the episode is closed as UNANSWERED (REG-4).
 * An hour — the hook's own patience (`approvals.ts` `HOOK_TIMEOUT_SECONDS`): a
 * wait used to have no exit but three hook events, and one stood 13 hours
 * across an answer, a day's work and a clean exit. A prompt still really up
 * re-notifies, and that opens a new episode.
 */
export const WAIT_ANSWER_CAP_MS = 60 * 60_000;

/** A transcript written this much after the latest ask is evidence the session moved on — slack for two clocks. */
export const TRANSCRIPT_GRACE_MS = 2_000;

/** Loudest first, so a sharpening episode can only move one way. */
const WAITING_RANK: Readonly<Record<WaitingKind, number>> = Object.freeze({
  permission: 0, elicitation: 1, input: 2,
});

/**
 * What this Notification is waiting for, or `null` for "not a wait".
 *
 * `notification_type` is authoritative when the payload carries one. Without
 * it — a CLI predating the field — the old `/permission/i` sniff stands, and
 * only for permission: guessing that an unknown message is an idle prompt is
 * how the sniff came to call everything an ask in the first place.
 */
/** Evidence of life after an end: the end, its reason and its provenance go (a resume keeps its id). */
function revive(record: SessionRecord): void {
  delete record.endedAt;
  delete record.reason;
  delete record.endedBy;
  delete record.endedDetectedAt;
  delete record.supersededBy;
}

/**
 * How far a replaced record's last evidence of life may sit past its
 * successor's start and still be the record that start replaced: the hook
 * stamps whole seconds, so a `/clear`'s SessionEnd and the SessionStart after
 * it often share one.
 */
export const SUPERSEDE_SLACK_MS = 2_000;

/** End a wait episode, leaving the record of how it ended. */
function closeWait(record: SessionRecord, at: string, outcome: WaitOutcome): void {
  const waiting = record.waiting;
  if (!waiting) return;
  record.lastWait = {
    since: waiting.since, kind: waiting.kind, ...(waiting.note ? { note: waiting.note } : {}), clearedAt: at, outcome,
  };
  delete record.waiting;
}

function waitingKindOf(p: { notification_type?: string; message?: string }): WaitingKind | null {
  const declared = p.notification_type;
  if (declared) return NOTIFICATION_WAIT_KINDS[declared] ?? null;
  return /permission/i.test(p.message ?? '') ? 'permission' : null;
}
/** autopilot — a lane this console (or another) spawned; agent — a console pty session; foreign — a person's own `claude`. */
export type SessionKind = 'autopilot' | 'agent' | 'foreign';
export type SessionPresence = Presence;

/** What `scripts/session-hook.sh` sends (and drops into the inbox). Every field but the first three is optional. */
export type HookPayload = {
  session_id: string;
  event: SessionEventName;
  cwd: string;
  transcript_path?: string;
  source?: string;
  reason?: string;
  owner?: string;
  scope?: string;
  /**
   * The trace this session belongs to, from `PE_TRACE_ID` in its environment
   * (5.1.0). The hook fires for EVERY session — the console's own, a
   * reviewer's, a person's — and until now a session's arrival and the run
   * that spawned it could be matched only by cwd and clock. Empty string when
   * the session was not spawned inside a span, which is the normal case for a
   * person's own terminal.
   */
  trace?: string;
  span?: string;
  user?: string;
  host?: string;
  pid?: number;
  /** The controlling terminal, `ps -o tty=` of the pid — absent for a session with none. */
  tty?: string;
  root?: string;
  at?: string;
  /** Notification only: the CLI's own words for what it is waiting on. */
  message?: string;
  /**
   * Notification only: WHICH notification this is, in the CLI's own vocabulary
   * (`permission_prompt`, `elicitation_dialog`, `idle_prompt`, and whatever it
   * adds next). Read rather than sniffed: the message text was matched
   * `/permission/i` for want of anything better, which called every hook event
   * an ask and made the urgent push fire for the CLI talking to itself.
   * Absent on payloads from a CLI that predates the field — those fall back to
   * the sniff, which is the old behaviour and no worse.
   */
  notification_type?: string;
  /**
   * The console's own MCP health probe (`PHASE_CONSOLE_PROBE=1` in its
   * environment, forwarded by the hook). Kept as a record — it registers as
   * `agent` through its `console/mcp-probe` owner and ends with a real
   * SessionEnd — but flagged, so it is left out of every operator-facing list
   * and never weakly correlated with anybody's lock (SLF-2, REG-6).
   */
  probe?: boolean;
  /**
   * The config dir the session reads its Claude login from — the hook's
   * `CLAUDE_CONFIG_DIR`, or the CLI's default `~/.claude` when unset, as an
   * absolute path. What names the ACCOUNT a person's session spends, so a usage
   * decision can count who else is on the window (autopilot-token-drain H6).
   * Absent from a hook that predates the field — such a session is counted as
   * unattributed, never guessed.
   */
  config_dir?: string;
  /**
   * An environment credential (`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`,
   * …) is set in the session, so the config dir does NOT name what it spends.
   * A flag only: the credential never leaves the session.
   */
  auth_env?: boolean;
  /**
   * The session's tools cannot write (steady-console phase 8, #459): the
   * console's spawn door set `PE_READ_ONLY=1` for it — the console's own chat
   * and evaluator, any spawn whose `--tools` hold no write — and the hook
   * forwards it. Such a session is registered and listed, and holds nothing
   * (`inferSessionScope` answers `read-only`). A person's terminal never says
   * so: its tools are unknown.
   */
  read_only?: boolean;
  /**
   * The CLI's own cross-session inbox socket and this session's token for it
   * (5.1.0), both already exported when the `SessionStart` hook runs — phase 1,
   * arm S-B measured exactly that. It is the ONLY way the console learns them:
   * the socket path is `/tmp/cc-socks/<the CLI's pid>.sock`, which nothing
   * outside the process knows, and the token is minted per session.
   *
   * Two rules ride with them, both enforced here rather than trusted:
   * the token is a SECRET and is never put in a view, an SSE frame, a log line
   * or the hook's own `additionalContext`; and both are dropped on `SessionEnd`,
   * because a socket path whose session has gone is a path a later session's pid
   * can be assigned.
   */
  messaging_socket?: string;
  messaging_token?: string;
};

/**
 * What this console has already said about a session, kept beside it so a
 * restart does not say it again (steady-console phase 29, N-6). Bookkeeping,
 * never on the wire.
 */
export type SessionMarks = {
  /** The `since` of the silence `sessions.suspect` was last logged for. */
  stuckSaid?: string;
  /** The `since` of the wait episode an item of Your turn was last raised for. */
  promptRaised?: string;
  /** The `since` of the wait episode the `session-ask` push was last sent for. */
  askAnnounced?: string;
};

export type SessionRecord = {
  sessionId: string;
  kind: SessionKind;
  /** The console's own probe — see `HookPayload.probe`. Never stored since #73; a legacy record is pruned. */
  probe?: true;
  /**
   * ISO — when the kernel says `pid`'s process started, read by the registry
   * itself (`pid.ts`) while the event that named the pid was fresh. With
   * `pid` it is the process's IDENTITY (#73): an ended record whose pid now
   * belongs to another process is ended, whatever `kill(0)` says. Cleared
   * whenever the pid changes (a `--resume` in a new process).
   */
  procStartedAt?: string;
  /** The login's config dir — see `HookPayload.config_dir`. */
  configDir?: string;
  /** An env credential outranks `configDir` — see `HookPayload.auth_env`. */
  authEnv?: true;
  /** Its tools cannot write, so it holds nothing — see `HookPayload.read_only` (#459). */
  readOnly?: true;
  /**
   * How to reach this session's CLI inbox — see `HookPayload.messaging_socket`.
   *
   * `token` is a SECRET. It lives here and in the 0600 registry file and
   * nowhere else: `sessionViews` replaces this whole block with
   * `{ socket: true }`, which is the only thing any reader outside the server
   * needs to know — whether a message can be delivered at all.
   */
  messaging?: { socket: string; token: string; at: string };
  cwd: string;
  /** The project root the hook resolved for `cwd`, when it could. */
  root?: string;
  transcript?: string;
  /** `PE_OWNER` in the session's environment — `autopilot/<runId>` for a lane. */
  owner?: string;
  scope?: string;
  user?: string;
  host?: string;
  /** The `claude` process, for the liveness probe. */
  pid?: number;
  /** The controlling terminal of a person's session (`ttys003`), where the hook could read one (N-25). */
  tty?: string;
  /** ISO — the first SessionStart seen (or the first event, when it was not a start). */
  startedAt: string;
  /**
   * ISO — the newest SessionStart whose `source` was `resume`. The id survives
   * `claude --resume`, so `startedAt` cannot say that a person just came back to
   * this session; this re-opens its claim window (`claimWindowEnds`, REG-3). A
   * `compact` start is the same session carrying on and does not move it.
   */
  resumedAt?: string;
  /** ISO — the newest event seen. */
  lastSeen: string;
  /**
   * ISO — when the session ended. For a REPORTED end (`endedBy: 'hook'`) the
   * moment its SessionEnd gave; for an INFERRED one (`endedBy: 'probe'`) the
   * last evidence of life, `lastSeen` — never the moment somebody happened to
   * look, which is how a record once claimed 17.3 hours it did not live (REG-9).
   */
  endedAt?: string;
  /** Who said it ended: the session's own SessionEnd, the probe finding its process gone, or a successor's start. */
  endedBy?: PresenceEndSource;
  /**
   * Another session started in THIS session's process (control-tower phase
   * 108, #172): a `/clear` — or an in-process `/resume` — fires SessionEnd for
   * this id and SessionStart for a new one, and the process carries on as the
   * new one. One process is one session at a time, so this id is over whatever
   * the pid probe says: presence `ended`, never `unknown`. Cleared by evidence
   * of life after it (a resume back to this id). The claim a lock names it by
   * is a different question — `ServiceBase.declarerPresence` keeps that one
   * `unknown` while the process lives (PRS-1).
   */
  supersededBy?: { sessionId: string; at: string };
  /**
   * An operator's release of this session's hold on the queue (control-tower
   * phase 82, #119) — "not touching this repository" (no `until`: while it
   * lives) or "release for N hours". The peer feed skips a released session, so
   * nothing queues behind it; its own lock, if it ever claims one, still holds.
   */
  holdReleased?: { at: string; by: string; until?: string };
  /** ISO — when the probe noticed an inferred end (`endedBy: 'probe'` only). */
  endedDetectedAt?: string;
  reason?: string;
  source?: string;
  /** Stop events seen — one per finished turn; a heartbeat. */
  turns: number;
  /**
   * Hook events applied to this record (zero-touch phase 16, REG-9 ii). A
   * foreign session with many events and `turns 0` has a Stop hook that is not
   * reaching the console, so its turn count is UNKNOWN rather than zero —
   * `turnsSourceOf` says which.
   */
  events?: number;
  /**
   * The last event applied, and how late (REG-2): `at` is the session's own
   * clock, `appliedAt` the console's, `lateMs` the gap. `via` says which door
   * it came through — the hook's POST, the inbox a console drained, or the
   * `phase-console sessions ingest` verb with no console up — and `history`
   * marks one older than `INBOX_HISTORY_HORIZON_MS`, applied as a fact and
   * never as a reason to push or to decide about a lock.
   */
  lastEvent?: { event: SessionEventName; at: string; appliedAt: string; lateMs: number; via: IngestVia; history?: true };
  /**
   * Turn-ends the RUNNER's own stream observed (`{kind:'step'}`), written only
   * by `heartbeat()`.
   *
   * A second field rather than a second writer of `turns`, and that is the
   * whole point: an autopilot session has two possible turn reporters — the
   * user-scope Stop hook and this — and adding them would count every turn
   * twice on a machine where both happen to fire. They are kept apart and
   * `turnsOf` takes the larger, so the answer is right whether one reports,
   * the other does, or both do.
   */
  streamTurns?: number;
  /**
   * Set by a Notification hook event: the session is stopped waiting on a
   * person — a permission prompt, or idle waiting for input. `since` is the
   * episode's start and never moves within one episode; it is the inbox item's
   * clock, and what makes an old ack stale when a NEW episode begins. Cleared
   * by Stop (the turn the answer arrived in ends), SessionEnd, a reviving
   * SessionStart, an answering notification type (`NOTIFICATION_ANSWERS`),
   * and — since 5.0.0, needing no hook at all (REG-4) — progress past the
   * latest ask (a runner heartbeat, the transcript written), the session's
   * process being gone, and `WAIT_ANSWER_CAP_MS` passing unanswered. Each clear
   * leaves `lastWait`.
   */
  waiting?: {
    since: string;
    kind: WaitingKind;
    note?: string;
    /**
     * ISO — the LATEST ask of the episode (each mapped Notification moves it;
     * `since` never moves). Progress after it — a runner heartbeat, the
     * transcript being written — is what clears a wait no hook reported
     * answered (REG-4). Absent on a record written before 5.0.0: `since` stands in.
     */
    at?: string;
  };
  /** How the last wait ended, and when — written by every clear, so an answered wait still says it waited. */
  lastWait?: { since: string; kind: WaitingKind; note?: string; clearedAt: string; outcome: WaitOutcome };
} & SessionMarks;

/**
 * Where a view's `turns` came from (REG-9 iii): `stream` — the runner's own
 * stream counted them, because the run's `--settings` file displaces the
 * machine-global Stop hook for exactly the sessions the console pays for;
 * `hook` — the Stop hook counted them; `unknown` — a foreign session whose
 * record has moved many times and never seen a Stop, so its `0` is not a count.
 */
export type TurnsSource = 'stream' | 'hook' | 'unknown';

/**
 * A record as the API serves it: the record plus the answers readers want, and
 * MINUS the one secret it holds.
 *
 * `messaging` is narrowed rather than dropped — `{ socket: true }` answers the
 * reader's real question ("can a message reach this session at all") and the
 * type is what stops a later `...record` spread putting the token back: a
 * writer that assigned the record's own block here is a type error.
 */
export type SessionView = Omit<SessionRecord, 'messaging' | keyof SessionMarks> & {
  /** What it holds in this repository — only `GET /api/sessions/registry` says it (`registryViews`). */
  holds?: InferredScope;
  messaging?: { socket: true };
  presence: SessionPresence;
  /** See `TurnsSource`. */
  turnsSource: TurnsSource;
  /**
   * The plan and phase the session works, when a lock says so or a run record
   * does (strong), or the owner+time suggest it (weak). `runId` is set when a
   * run is what answered.
   */
  plan?: { slug: string; phase: number; strong: boolean; runId?: string };
  /** `max(turns, streamTurns)` — see `turnsOf`. Never their sum. */
  turns: number;
};

/**
 * One phase of one unresolved run, as `correlate` reads it.
 *
 * `sessionId` is the session that run recorded for the phase — the fact that
 * makes this authoritative. `active` marks a phase the run still has in
 * flight, and only orders the `autopilot/<runId>` fallback.
 */
export type RunLink = {
  runId: string;
  slug: string;
  phase: number;
  sessionId?: string;
  active?: boolean;
};

/**
 * How many turns a session has taken, from whichever writer saw them.
 *
 * The MAXIMUM of the two counters, never the sum. The hook counts `Stop`
 * events; the runner counts the `step` events its own stream carries. On an
 * autopilot session the run's `--settings` file displaces the machine-global
 * Stop hook, so the hook's count stays at 0 or 1 for hundreds of real turns
 * and the stream's is the true one; on a person's session no runner is
 * watching and the hook's is. When both report they report the same turns, so
 * the larger is the answer and adding them would be double-counting by
 * construction.
 */
export function turnsOf(record: Pick<SessionRecord, 'turns' | 'streamTurns'>): number {
  return Math.max(record.turns ?? 0, record.streamTurns ?? 0);
}

/** A foreign record this many events deep with no Stop has a turn count nobody is reporting. */
export const TURNS_UNKNOWN_AFTER_EVENTS = 5;

/** Which writer `turnsOf` is quoting — see `TurnsSource`. */
export function turnsSourceOf(record: Pick<SessionRecord, 'turns' | 'streamTurns' | 'events' | 'kind'>): TurnsSource {
  if ((record.streamTurns ?? 0) > 0 && (record.streamTurns ?? 0) >= (record.turns ?? 0)) return 'stream';
  if ((record.turns ?? 0) === 0 && record.kind === 'foreign' && (record.events ?? 0) >= TURNS_UNKNOWN_AFTER_EVENTS) {
    return 'unknown';
  }
  return 'hook';
}

export const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const EVENTS: readonly string[] = ['SessionStart', 'SessionEnd', 'Stop', 'Notification'];
// Same-timestamp inbox drains fold in this order: a start before the ask it
// raised, the ask before the turn-end that clears it, the end last.
const EVENT_RANK: Record<string, number> = { SessionStart: 0, Notification: 1, Stop: 2, SessionEnd: 3 };

/** A never-ended session unseen this long reads `unknown`, not `live` — the hook may simply be gone. */
export const LIVE_WINDOW_MS = 24 * 60 * 60_000;
/** Ended records are kept this long (the Pulse's "just finished"), silent ones this long. */
export const RETAIN_ENDED_MS = 24 * 60 * 60_000;
export const RETAIN_SILENT_MS = 7 * 24 * 60 * 60_000;
/** Weak correlation: a lock claimed this long before the session's first event may still be its own. */
const WEAK_CLAIM_SLACK_MS = 5 * 60_000;

/**
 * The floor under weak correlation (REG-6 iii): a session that lived under a
 * minute and completed no turn is not a person's session, whatever lock its
 * `<user>@<host>` happens to match. The console's own probe is exactly that
 * shape — `turns 0`, sub-minute, spawned in the operator's name — and a hand
 * lock claimed without `--session` used to weakly correlate to a dozen probe
 * corpses an hour. A record flagged `probe` is refused outright; an unflagged
 * one (an older hook) is refused by its lifetime.
 */
export const WEAK_MIN_LIFETIME_MS = 60_000;

export function weaklyCorrelatable(record: SessionRecord, nowMs: number): boolean {
  if (record.probe) return false;
  if (turnsOf(record) > 0) return true;
  const until = record.endedAt ? Date.parse(record.endedAt) : nowMs;
  return until - Date.parse(record.startedAt) >= WEAK_MIN_LIFETIME_MS;
}

/**
 * How long a session that has claimed nothing counts as a PEER of a phase it is
 * not correlated to (REG-3) — the bound on "the first minute of every hand
 * session", the window between a session starting and its claim.
 *
 * It had no bound, and that was the defect: every `claude` a person left open
 * in the root held every phase in the repository for as long as its process
 * lived, so three terminals doing unrelated work kept a whole plan queued with
 * no lock anywhere. Generous rather than a literal minute, because a phase
 * session reads its handoff and its plan before it claims; past it, the lock is
 * the contract again — a session that is going to work a phase claims it.
 */
export const PEER_CLAIM_WINDOW_MS = 10 * 60_000;

/**
 * When a session's claim window shuts (ms epoch): its NEWEST start plus
 * `PEER_CLAIM_WINDOW_MS`. The newest start is `resumedAt` when a resume came
 * after the first start — `claude --resume` keeps the id, so `startedAt` alone
 * would give a person coming back to a session no window at all. No readable
 * start is no evidence of a recent one: `-Infinity`, shut.
 */
/** Is this session's hold released at `nowMs` (#119)? A release with no `until` lasts as long as the session. */
export function holdReleasedAt(record: Pick<SessionRecord, 'holdReleased'>, nowMs: number): boolean {
  const released = record.holdReleased;
  if (!released) return false;
  if (!released.until) return true;
  const until = Date.parse(released.until);
  return Number.isFinite(until) && nowMs < until;
}

export function claimWindowEnds(record: Pick<SessionRecord, 'startedAt' | 'resumedAt'>): number {
  const starts = [record.startedAt, record.resumedAt]
    .map((iso) => (iso ? Date.parse(iso) : Number.NaN))
    .filter((ms) => Number.isFinite(ms));
  return starts.length ? Math.max(...starts) + PEER_CLAIM_WINDOW_MS : -Infinity;
}
const INBOX_DEBOUNCE_MS = 100;
export const INBOX_POLL_MS = 30_000;

/** Which door an event came through — the hook's POST, a console's inbox drain, or the verb with no console up. */
export type IngestVia = 'post' | 'inbox' | 'cli';

/**
 * An inbox event older than this is applied as HISTORY (REG-2 ii): the record
 * learns it — a session that ended thirteen hours ago did end — but nothing
 * reacts to it as if it were news: no `session-ask` push for an ask answered
 * hours ago, no lock decision taken on a record the drain just caught up.
 * Ten minutes: past a restart, well short of a stale ask.
 */
export const INBOX_HISTORY_HORIZON_MS = 10 * 60_000;

/**
 * An inbox this deep is announced (REG-2 iii) — once per crossing, re-armed
 * when it falls back under half. A queue that deep means nothing has been
 * draining it for a long time.
 */
export const INBOX_DEPTH_WATERMARK = 200;

/**
 * An inbox event older than this is REFUSED (REG-2 iii): not applied, removed,
 * and reported. A week — `RETAIN_SILENT_MS` — is past the point where the
 * record it would create is pruned on sight, so applying it would conjure a
 * session only to forget it.
 */
export const INBOX_AGE_REFUSE_MS = 7 * 24 * 60 * 60_000;

/** A drain lock whose holder is gone, or older than this, is reclaimed. */
const INBOX_LOCK_STALE_MS = 60_000;

/** How a change reached `onChange` — only an event from the inbox (or the verb) carries lateness. */
export type ChangeMeta = { via: IngestVia; lateMs: number; history: boolean };
/**
 * How often a heartbeat may reach the disk and the browser.
 *
 * The runner calls `heartbeat()` for EVERY stream event — many per second on a
 * working lane — and every one of them updates the in-memory record, because
 * that is free and it is what `presence` and `views` read. Persisting and
 * announcing are what cost: a write per token, and an SSE frame per token,
 * each of which fans out into a `sessionViews()` rebuild. So those two are
 * throttled to this, per session. The granularity that buys is 15 seconds on
 * `lastSeen`, which no reader of it can tell: presence measures it against a
 * 24-hour window and `prune` against a week.
 */
export const HEARTBEAT_PERSIST_MS = 15_000;

/* ------------------------------------------------------------------ *
 * The raw event log
 * ------------------------------------------------------------------ */

/**
 * Where the payloads go, per session.
 *
 * `.events.ndjson` rather than `.events.json` on purpose: `readRecords` filters
 * on `.json` and would otherwise parse this file as a session record, fail, and
 * warn `sessions.record-unreadable` once per boot forever.
 */
export function sessionEventsFile(dir: string, sessionId: string): string {
  // Checked rather than trusted: a route hands this whatever the caller typed.
  // `SESSION_ID_RE` admits no `/`, so this is a belt over a wall — but the wall
  // is one regex edit away from being widened by somebody who did not know a
  // path was built from it.
  if (!SESSION_ID_RE.test(sessionId)) throw new Error(`not a session id: ${sessionId}`);
  return join(dir, `${sessionId}.events.ndjson`);
}

/**
 * Past this the file stops, with one marker line.
 *
 * A session that loops writes events forever, and this file is exported in a
 * run bundle. A megabyte is thousands of hooks — far more than any real session
 * produces, and small enough that a thousand stale sessions cannot fill a disk.
 */
export const SESSION_EVENTS_CAP = 1024 * 1024;

/** A heartbeat line at most this often, per session. The runner beats per stream event. */
export const SESSION_EVENTS_BEAT_MS = 60_000;

export type SessionEventLine = {
  v: 1;
  /** The hook's own clock. */
  at: string;
  /** The console's, when it applied it. */
  appliedAt: string;
  /** How far behind the console was — the inbox drain's lateness, in ms. */
  lateMs: number;
  via: IngestVia | 'runner';
  event: string;
  payload: Record<string, unknown>;
};

/**
 * The payload, minus its credentials.
 *
 * `messaging_token` is the CLI's cross-session inbox token — a real secret, and
 * the reason `SessionView` omits `messaging` at the type level. Writing the raw
 * payload to a durable, greppable, bundle-exported file would hand it straight
 * back through a different door. The KEY is kept with a masked value, because
 * "this session had a messaging token" is exactly what a post-mortem needs and
 * is not itself a secret.
 */
function scrubPayload(payload: HookPayload): Record<string, unknown> {
  const out: Record<string, unknown> = { ...payload };
  if (out.messaging_token !== undefined) out.messaging_token = '[redacted]';
  if (out.messaging_socket !== undefined) out.messaging_socket = '[redacted]';
  return out;
}

/**
 * Read a session's events back. `limit` takes the NEWEST lines, because the end
 * of the sequence is what a post-mortem starts from.
 */
export function readSessionEvents(dir: string, sessionId: string, limit?: number): SessionEventLine[] {
  let text: string;
  try {
    text = readFileSync(sessionEventsFile(dir, sessionId), 'utf8');
  } catch {
    return [];
  }
  const lines: SessionEventLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    try {
      lines.push(JSON.parse(raw) as SessionEventLine);
    } catch {
      /* a half-written last line is the writer being killed mid-append, not a bug to report */
    }
  }
  return typeof limit === 'number' && limit > 0 && lines.length > limit ? lines.slice(-limit) : lines;
}

/* ------------------------------------------------------------------ *
 * Pure pieces
 * ------------------------------------------------------------------ */


function str(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Control characters become spaces: one line per value, nothing that can
  // break a log line or a key=value file downstream.
  const s = value.replace(/[\u0000-\u001f]/g, ' ').trim();
  return s ? s.slice(0, max) : undefined;
}

/**
 * Validate and cap a hook body. Null for anything that is not a session event
 * — the route answers 400 and the inbox file is dropped. Only id characters
 * survive in `session_id`; every string is bounded; `pid` must be a positive
 * integer; `at` must parse as a date (else the receiver's clock is used).
 */
const TTY_RE = /^(?:tty[A-Za-z0-9]{1,16}|pts\/\d{1,6}|console)$/;

export function parseHookPayload(body: unknown): HookPayload | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const sessionId = str(b.session_id, 128);
  if (!sessionId || !SESSION_ID_RE.test(sessionId)) return null;
  const event = str(b.event, 32) ?? str(b.hook_event_name, 32);
  if (!event || !EVENTS.includes(event)) return null;
  const cwd = str(b.cwd, 1024);
  if (!cwd || !cwd.startsWith('/')) return null;
  const pidRaw = typeof b.pid === 'number' ? b.pid : typeof b.pid === 'string' ? Number(b.pid) : NaN;
  const pid = Number.isInteger(pidRaw) && pidRaw > 0 && pidRaw < 2 ** 31 ? pidRaw : undefined;
  const at = str(b.at, 40);
  const out: HookPayload = { session_id: sessionId, event: event as SessionEventName, cwd };
  const transcript = str(b.transcript_path, 1024);
  if (transcript) out.transcript_path = transcript;
  const source = str(b.source, 64); if (source) out.source = source;
  const reason = str(b.reason, 64); if (reason) out.reason = reason;
  const message = str(b.message, 256); if (message) out.message = message;
  const notificationType = str(b.notification_type, 64);
  if (notificationType) out.notification_type = notificationType;
  const owner = str(b.owner, 128); if (owner) out.owner = owner;
  const scope = str(b.scope, 256); if (scope) out.scope = scope;
  const user = str(b.user, 64); if (user) out.user = user;
  const host = str(b.host, 64); if (host) out.host = host;
  if (pid) out.pid = pid;
  // `ttys003` on macOS, `pts/0` on Linux; `??` — no terminal — never matches.
  const tty = str(b.tty, 32); if (tty && TTY_RE.test(tty)) out.tty = tty;
  const root = str(b.root, 1024); if (root && root.startsWith('/')) out.root = root;
  if (at && Number.isFinite(Date.parse(at))) out.at = at;
  if (b.probe === true || b.probe === 1 || b.probe === '1') out.probe = true;
  const configDir = str(b.config_dir, 1024); if (configDir && configDir.startsWith('/')) out.config_dir = configDir;
  if (b.auth_env === true || b.auth_env === 1 || b.auth_env === '1') out.auth_env = true;
  if (b.read_only === true || b.read_only === 1 || b.read_only === '1') out.read_only = true;
  // The inbox socket and its token (5.1.0). Validated by SHAPE rather than
  // taken on trust, because the console will later `net.connect` to whatever
  // path lands here: an absolute path, ending `.sock`, with no separator
  // trickery — a hook body is a POST anything on this machine can make.
  const socket = str(b.messaging_socket, 1024);
  const msgToken = str(b.messaging_token, 256);
  if (socket && MESSAGING_SOCKET_RE.test(socket) && !socket.split('/').includes('..')
    && msgToken && MESSAGING_TOKEN_RE.test(msgToken)) {
    out.messaging_socket = socket;
    out.messaging_token = msgToken;
  }
  return out;
}

/**
 * The CLI's socket path shape: absolute, no `..` step, ending `.sock`.
 *
 * Measured as `/tmp/cc-socks/<pid>.sock` (phase 1, arm S-A), but not pinned to
 * `/tmp/cc-socks` — the CLI is free to move its own directory, and a console
 * that refused the new path would silently lose every socket delivery while
 * reporting nothing wrong. The shape is what matters: this path is handed to
 * `net.connect`.
 */
const MESSAGING_SOCKET_RE = /^\/(?:[^/\0\n]+\/)*[^/\0\n]+\.sock$/;
/** 32 lowercase hex, as measured — bounded generously in case the CLI widens it. */
const MESSAGING_TOKEN_RE = /^[A-Za-z0-9._-]{8,256}$/;

/** Live sessions no run spawned, per account (autopilot-token-drain phase 6, H6) — see `sessionsByAccount`. */
export type AccountSessions = { byAccount: Record<string, number>; unattributed: number };

/**
 * Count the LIVE sessions nobody's run spawned — a person's `claude`, a console
 * agent — by the account each one spends, for a usage decision to say who else
 * is on the window. Run deadaff9's account drained with interactive sessions
 * beside it that nothing could see.
 *
 * A session counts against an account only when its hook reported a config dir
 * that exactly one account uses (compared lexically, trailing slashes aside —
 * the repository's rule for paths, never `realpath`). Everything else live is
 * `unattributed`: a hook too old to say, a dir no registered account uses, a
 * dir two accounts share, or an environment credential that outranks the dir.
 * With `unattributed > 0` the per-account numbers are floors.
 *
 * `accountDirs` holds only the accounts whose credential IS their dir — the
 * caller leaves token accounts out, since a token's session reads `~/.claude`
 * like the machine login's does.
 */
export function sessionsByAccount(
  views: readonly Pick<SessionView, 'kind' | 'presence' | 'probe' | 'configDir' | 'authEnv'>[],
  accountDirs: readonly { accountId: string; configDir: string }[],
): AccountSessions {
  const lexical = (dir: string): string => resolvePath(dir).replace(/\/+$/, '') || '/';
  const out: AccountSessions = { byAccount: {}, unattributed: 0 };
  for (const view of views) {
    if (view.kind === 'autopilot' || view.probe || view.presence !== 'live') continue;
    const dir = view.configDir && !view.authEnv ? lexical(view.configDir) : null;
    const owners = dir ? accountDirs.filter((account) => lexical(account.configDir) === dir) : [];
    if (owners.length !== 1) { out.unattributed += 1; continue; }
    const id = owners[0]!.accountId;
    out.byAccount[id] = (out.byAccount[id] ?? 0) + 1;
  }
  return out;
}

/** The kind, from the owner the session's environment carried — the same vocabulary the locks use. */
export function kindOf(owner: string | undefined): SessionKind {
  if (!owner) return 'foreign';
  if (/^autopilot\//.test(owner)) return 'autopilot';
  if (/^console\//.test(owner)) return 'agent';
  return 'foreign';
}

/**
 * Fold one event into a record. Pure: the caller decides the clock.
 *
 * A SessionStart for an id that had ENDED revives it — `claude --resume <id>`
 * keeps the id, and its SessionEnd(reason: resume) preceded the new start. An
 * event older than the end it would undo (inbox replay out of order) updates
 * nothing about liveness.
 */
export function applyEvent(prev: SessionRecord | undefined, p: HookPayload, nowIso: string): SessionRecord {
  const at = p.at && Number.isFinite(Date.parse(p.at)) ? new Date(Date.parse(p.at)).toISOString() : nowIso;
  const base: SessionRecord = prev
    ? { ...prev }
    : { sessionId: p.session_id, kind: kindOf(p.owner), cwd: p.cwd, startedAt: at, lastSeen: at, turns: 0 };
  // Facts the payload carries replace what was known; absent ones are kept.
  base.cwd = p.cwd;
  if (p.transcript_path) base.transcript = p.transcript_path;
  if (p.owner) { base.owner = p.owner; base.kind = kindOf(p.owner); }
  if (p.probe) base.probe = true;
  if (p.config_dir) base.configDir = p.config_dir;
  if (p.auth_env) base.authEnv = true;
  // Kept once said: the spawn door decided it from the session's tools, which
  // a later event of the same session cannot widen (#459).
  if (p.read_only) base.readOnly = true;
  // The inbox socket, from the one event that carries it. Never from a Stop or
  // a Notification: those fire for a session whose socket may already be gone,
  // and the CLI does not re-export it.
  if (p.event === 'SessionStart' && p.messaging_socket && p.messaging_token) {
    base.messaging = { socket: p.messaging_socket, token: p.messaging_token, at };
  }
  if (p.scope) base.scope = p.scope;
  if (p.user) base.user = p.user;
  if (p.host) base.host = p.host;
  if (p.pid) base.pid = p.pid;
  if (p.tty) base.tty = p.tty;
  if (p.root) base.root = p.root;
  base.events = (base.events ?? 0) + 1;
  // An event from before the hand-over to a successor is history too (#172):
  // the process stopped speaking for this id the moment the successor started,
  // so only a START of this id after that moment (a resume back to it) is life.
  const handedOver = base.supersededBy
    ? (p.event === 'SessionStart'
      ? Date.parse(at) < Date.parse(base.supersededBy.at)
      : Date.parse(at) <= Date.parse(base.supersededBy.at))
    : false;
  const stale = (base.endedAt != null && Date.parse(at) < Date.parse(base.endedAt)) || handedOver;
  if (Date.parse(at) > Date.parse(base.lastSeen)) base.lastSeen = at;
  switch (p.event) {
    case 'SessionStart':
      if (!prev) base.startedAt = at;
      if (p.source) base.source = p.source;
      // A person coming back to a session may be about to claim a phase: the
      // claim window re-opens. Never from a start the end already outdated,
      // and never backwards for a resume replayed out of order.
      if (p.source === 'resume' && !stale && (!base.resumedAt || Date.parse(at) > Date.parse(base.resumedAt))) {
        base.resumedAt = at;
      }
      // A fresh start (or a resume) is not waiting on anything yet.
      if (!stale) { revive(base); closeWait(base, at, 'answered'); }
      break;
    case 'Stop':
      base.turns += 1;
      // The turn ended, so whatever it was waiting on was answered (or given
      // up on) — the finest granularity the CLI's hooks can offer.
      if (!stale) { revive(base); closeWait(base, at, 'answered'); }
      break;
    case 'SessionEnd':
      if (!base.endedAt || Date.parse(at) >= Date.parse(base.endedAt)) {
        base.endedAt = at;
        // REPORTED: the session said so, at the moment it gave (REG-9).
        base.endedBy = 'hook';
        delete base.endedDetectedAt;
        if (p.reason) base.reason = p.reason; else delete base.reason;
        closeWait(base, at, 'ended');
        // The socket goes with the session, and so does the token. The path is
        // `/tmp/cc-socks/<pid>.sock`: keeping it would leave the console ready
        // to write somebody's message into whatever process the OS assigns that
        // pid next. A resume re-registers both on its own SessionStart.
        delete base.messaging;
      }
      break;
    case 'Notification': {
      // A dead record is never resurrected by an out-of-order ask.
      if (stale) break;
      // An answering type ends a wait of its own kind — an elicitation
      // completed answers an elicitation, never a permission prompt.
      const answers = p.notification_type ? NOTIFICATION_ANSWERS[p.notification_type] : undefined;
      if (answers) {
        if (base.waiting?.kind === answers) closeWait(base, at, 'answered');
        break;
      }
      const kind = waitingKindOf(p);
      // A notification this build does not classify is NOT a wait. The hook
      // fires for more than a prompt, and treating every one of them as an ask
      // is what made the urgent channel fire for the CLI talking to itself —
      // and a channel that fires for everything is a channel that gets muted.
      // The record is left exactly as it was: not waiting, and not resurrected.
      if (!kind) break;
      // Waiting IS liveness evidence — the process is up, asking.
      revive(base);
      if (!base.waiting) {
        base.waiting = { since: at, at, kind, ...(p.message ? { note: p.message } : {}) };
      } else {
        // Same episode: what it says may sharpen (input → permission), when it
        // began may not — `since` is the ack clock. Sharpening is one-way and
        // toward the loudest word, because a session that asked for input and
        // then for permission is parked on the permission. `at` follows the
        // latest ask, so progress is measured from the last thing it asked.
        if (WAITING_RANK[kind] < WAITING_RANK[base.waiting.kind]) base.waiting.kind = kind;
        if (p.message) base.waiting.note = p.message;
        if (!base.waiting.at || Date.parse(at) > Date.parse(base.waiting.at)) base.waiting.at = at;
      }
      break;
    }
  }
  return base;
}

/**
 * A probe of a session's process. `boolean` is the old shape and still works
 * (`false` ⇒ gone); `ProcessState` is the one that can say `stopped`.
 * `startedAt` is the record's `procStartedAt` when it asks about IDENTITY: a
 * process that started at another time is a stranger, and answers `gone`.
 */
export type PresenceProbe = (pid: number, startedAt?: string) => boolean | ProcessState;

/**
 * How late an event may be ingested and still have its pid's start time read
 * for it. The hook fires FROM the session's process, so on a fresh event the
 * pid is that process; an inbox drop drained hours later may name a pid the
 * kernel has since handed to somebody else, and recording that stranger's
 * start time would vouch for it.
 */
export const IDENTITY_FRESH_MS = 10_000;

/**
 * How far a recorded start time and the kernel's may differ and still be one
 * process. Both are `ps -o lstart=` readings of the same kernel field, so they
 * agree to the second; `pid.ts`'s default slack (two minutes, for timestamps
 * taken around a spawn) would call a probe that lived three seconds and a pid
 * recycled a minute later the same process.
 */
export const IDENTITY_SLACK_MS = 2_000;

/** Three-valued, by the rules in the header. `probe` absent ⇒ the process is not consulted. */
export function presenceOf(
  record: SessionRecord, nowMs: number, probe?: PresenceProbe,
): SessionPresence {
  // `endedAt` is a CLAIM by the hook; the pid is a FACT about the process. When
  // they disagree, the fact wins — and they disagree routinely, because Claude
  // Code fires SessionEnd for `/clear` and the process it fires it for is the
  // one still sitting in front of the operator (PRS-1).
  //
  // This used to return `ended` outright, before any probe. `ended` is the one
  // answer that makes a foreign lock DEBRIS: converge releases it and boarding
  // starts a second session in the same working tree, while the first is still
  // typing. So ask, and only when nobody can vouch either way does the hook's
  // word stand: no pid, no probe, or a probe that threw. `unknown` says exactly
  // what is true — the two witnesses disagree — and unknown releases nothing.
  //
  // But the fact has to be about the SAME process (#73). A pid alone is not an
  // identity: the kernel recycles it, and an ended probe session whose pid now
  // belonged to a `ugrep` read `unknown`, then "stuck", for hours. So an ended
  // record comes back only when its recorded start time still matches — and a
  // record with no start time has nothing to match, so the end stands.
  //
  // And a record whose process has since started ANOTHER session is over,
  // whatever the probe says (#172): that is exactly the `/clear` the rule above
  // keeps alive, once the new session has arrived to say whose the process is.
  if (record.supersededBy) return 'ended';
  if (record.endedAt) {
    if (!record.pid || !probe || !record.procStartedAt) return 'ended';
    let answer: boolean | ProcessState;
    try { answer = probe(record.pid, record.procStartedAt); } catch { return 'ended'; }
    const state: ProcessState = answer === true ? 'running' : answer === false ? 'gone' : answer;
    return state === 'gone' ? 'ended' : 'unknown';
  }
  if (record.pid && probe) {
    let answer: boolean | ProcessState = true;
    try { answer = probe(record.pid); } catch { answer = true; }
    const state: ProcessState = answer === true ? 'running' : answer === false ? 'gone' : answer;
    if (state === 'gone') return 'ended';
    // A stopped or zombie process is emphatically NOT `live`, and this is the
    // line the Sessions page was missing: a SIGSTOPped orphan satisfied both
    // `kill(0)` and `ps -o comm=`, so it was painted live for three hours
    // while nothing was scheduling it and no console was coming back for it.
    //
    // `unknown` rather than `ended`, deliberately. `ended` would make the
    // session's lock debris, and releasing that lock is exactly what
    // anonymised the live session in the incident — a stopped process still
    // holds its files, its session id and its working tree. `unknown` says
    // what is true: nobody can vouch for it, so lease rules apply.
    if (state === 'stopped' || state === 'zombie') return 'unknown';
  }
  const seen = Date.parse(record.lastSeen);
  if (!Number.isFinite(seen) || nowMs - seen > LIVE_WINDOW_MS) return 'unknown';
  return 'live';
}

export type LockLike = { slug: string; phase: number; owner: string; session?: string; claimedAt?: number };

/** `autopilot/<runId>` — the owner a lane carries in `PE_OWNER`. */
const AUTOPILOT_OWNER_RE = /^autopilot\/([A-Za-z0-9._-]{1,64})$/;

/**
 * Which plan+phase a session is working, from four sources in falling order of
 * authority.
 *
 *   1. STRONG — a lock whose `session=` is this session (newest claim wins).
 *   2. STRONG — an unresolved RUN whose `phases[N].sessionId` is this session.
 *      A run naming its own session is at least as authoritative as a lock
 *      file, and it is the source that was missing: `correlate` reached a plan
 *      ONLY through locks, so releasing a lock anonymised a live session. That
 *      is precisely the incident — the row rendered `plan: null` and linked at
 *      the page it was already on, while the run record three feet away named
 *      the session, the slug and the phase.
 *   3. WEAK — a lock owned by `<user>@<host>` (phase-lock.sh's default owner
 *      for a person) claimed while the session was alive.
 *   4. WEAK — the session's own `PE_OWNER` reading `autopilot/<runId>`. It
 *      names the run but not the phase, so the run's in-flight phase answers;
 *      last because it is the only one of the four that has to guess.
 *
 * Weak answers are for display. Nothing releases a lock on one — that rule is
 * unchanged, and the two new sources sit on either side of it deliberately: a
 * run record is evidence about the session, an owner string is evidence about
 * the process that spawned it.
 */
export function correlate(
  record: SessionRecord,
  locks: readonly LockLike[],
  nowMs: number,
  runs: readonly RunLink[] = [],
): SessionView['plan'] | undefined {
  const strong = locks
    .filter((lock) => lock.session === record.sessionId)
    .sort((a, b) => (b.claimedAt ?? 0) - (a.claimedAt ?? 0))[0];
  if (strong) return { slug: strong.slug, phase: strong.phase, strong: true };

  // The run's own record of which session it gave the phase to.
  const owned = runs.filter((run) => run.sessionId === record.sessionId);
  const byRun = owned.find((run) => run.active) ?? owned[0];
  if (byRun) return { slug: byRun.slug, phase: byRun.phase, strong: true, runId: byRun.runId };

  // Weak answers need a session a person could plausibly have run (REG-6).
  if (!weaklyCorrelatable(record, nowMs)) return undefined;
  if (!record.user || !record.host) return weakByOwner(record, runs);
  const owner = `${record.user}@${record.host}`;
  const from = Date.parse(record.startedAt) - WEAK_CLAIM_SLACK_MS;
  const until = record.endedAt ? Date.parse(record.endedAt) : nowMs;
  const weak = locks
    .filter((lock) => lock.owner === owner && !lock.session)
    .filter((lock) => lock.claimedAt == null || (lock.claimedAt >= from && lock.claimedAt <= until))
    .sort((a, b) => (b.claimedAt ?? 0) - (a.claimedAt ?? 0))[0];
  if (weak) return { slug: weak.slug, phase: weak.phase, strong: false };
  return weakByOwner(record, runs);
}

/**
 * The last fallback: `PE_OWNER` reads `autopilot/<runId>` and that run is one
 * we can still see. In flight first, else the newest phase the run touched —
 * the owner names a run, and a run is not a phase.
 */
function weakByOwner(record: SessionRecord, runs: readonly RunLink[]): SessionView['plan'] | undefined {
  const runId = AUTOPILOT_OWNER_RE.exec(record.owner ?? '')?.[1];
  if (!runId) return undefined;
  const mine = runs
    .filter((run) => run.runId === runId)
    .sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)) || b.phase - a.phase)[0];
  return mine ? { slug: mine.slug, phase: mine.phase, strong: false, runId: mine.runId } : undefined;
}

/**
 * What a starting session is told about who else is in its repository
 * (REG-3 iv), in one sentence: each live peer with its pid, where it stands
 * relative to the root and what it works when that is known. `null` for
 * nobody. One copy, read by the console's hook route and by the
 * `phase-console sessions ingest --peers-of` verb a console-less hook runs.
 */
export function peersSentence(
  root: string,
  peers: readonly Pick<SessionRecord, 'sessionId' | 'pid' | 'cwd' | 'kind'>[],
  plans: ReadonlyMap<string, { slug: string; phase: number } | undefined> = new Map(),
): string | null {
  if (!peers.length) return null;
  const prefix = root.endsWith('/') ? root : `${root}/`;
  const named = peers.slice(0, 5).map((peer) => {
    const plan = plans.get(peer.sessionId);
    const where = peer.cwd === root
      ? 'at the repository root'
      : `in ${peer.cwd.startsWith(prefix) ? peer.cwd.slice(prefix.length) : peer.cwd}`;
    const facts = [
      peer.pid ? `pid ${peer.pid}` : null,
      where,
      plan ? `working ${plan.slug} phase ${plan.phase}` : null,
      peer.kind === 'autopilot' ? 'an autopilot lane' : peer.kind === 'agent' ? 'a console agent' : null,
    ].filter(Boolean);
    return `${peer.sessionId.slice(0, 8)} (${facts.join(', ')})`;
  });
  const count = peers.length === 1 ? 'one other live Claude session' : `${peers.length} other live Claude sessions`;
  return `The session registry shows ${count} in this repository: ${named.join('; ')}${peers.length > 5 ? '; and more' : ''}. `
    + 'Before claiming a phase, check scripts/phase-lock.sh <slug> conflicts <N> — one of them may be about to work it.';
}

/* ------------------------------------------------------------------ *
 * Liveness probe
 * ------------------------------------------------------------------ */

/**
 * Is this pid a live `claude` (or node, for an npm-installed CLI)?
 *
 * A thin re-export now. This used to be the second of two process probes in
 * the tree — the one that checked identity against pid reuse but, like the
 * other, never read the process STATE, so it called a SIGSTOPped child alive.
 * `server/pid.ts` is the single implementation; it keeps the identity check
 * and adds the three answers this one could not give.
 *
 * Kept boolean-shaped for callers that only ask "is anything there". The
 * registry itself uses `processState` directly, because the difference
 * between `running` and `stopped` is the whole point.
 */
export function claudePidAlive(pid: number): boolean {
  return processState(pid, { expect: CLAUDE_COMM }) !== 'gone';
}

/* ------------------------------------------------------------------ *
 * The registry
 * ------------------------------------------------------------------ */

/** What `onChange` is told happened to a record. */
export type RegistryChange = SessionEventName | 'prune' | 'heartbeat' | 'wait-cleared' | 'wait-unanswered';

/** At most this many distinct unmapped notification types are remembered for the once-per-value warning. */
const UNMAPPED_SEEN_MAX = 64;

export type RegistryOptions = {
  /** `INSTANCE_STATE_DIR/sessions` — records as `<id>.json`, the hook's drops under `inbox/`. */
  dir: string;
  now?: () => Date;
  /**
   * The liveness probe; `null` switches the process check off (tests). Asked
   * with the record's `procStartedAt` when identity matters (an ended record).
   */
  pidAlive?: ((pid: number, startedAt?: string) => boolean) | null;
  /**
   * When a live pid's process started, in epoch ms, or null when it cannot be
   * read now — `pid.ts`'s `processStartedMs` by default. Injected in tests.
   */
  procStart?: (pid: number) => number | null;
  /**
   * Every change to a record: an ingested event, a prune, a throttled
   * heartbeat, and a wait cleared by no hook — progress past the ask
   * (`wait-cleared`) or the cap passing (`wait-unanswered`).
   */
  onChange?: (record: SessionRecord, event: RegistryChange, meta?: ChangeMeta) => void;
  /** A problem worth a log line (a corrupt file, a watcher error). */
  onWarn?: (what: string, detail: Record<string, unknown>) => void;
  /** A fact worth a log line that is not a problem — a drain's summary. Falls back to nothing. */
  onInfo?: (what: string, detail: Record<string, unknown>) => void;
  /** Called at the end of every poll — the service re-applies what its construction backlog deferred. */
  onPoll?: () => void;
};

export class SessionRegistry {
  private readonly records = new Map<string, SessionRecord>();
  /** Per session: when a heartbeat last reached the disk. See `HEARTBEAT_PERSIST_MS`. */
  private readonly beatAt = new Map<string, number>();
  /** Bytes already on each session's raw event log, so the cap costs no `stat` per hook. */
  private readonly eventBytes = new Map<string, number>();
  /** When each session last wrote a heartbeat LINE — a coarser clock than `beatAt`. */
  private readonly eventBeatAt = new Map<string, number>();
  /** The unmapped `notification_type` values already warned about — once per value (REG-8). */
  private readonly unmappedSeen = new Set<string>();
  private watcher: FSWatcher | null = null;
  private debounce: NodeJS.Timeout | null = null;
  /** When the armed debounce drains the inbox (epoch ms) — the shutdown inventory's `session-inbox` clock. */
  private debounceAt: number | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  /** The depth watermark was crossed and said; re-armed below half (REG-2 iii). */
  private deepSaid = false;
  /** What the last drain did — the verb prints it. */
  private drained: { applied: number; history: number; refused: number; lateMsMax: number } = {
    applied: 0, history: 0, refused: 0, lateMsMax: 0,
  };
  private closed = false;

  private readonly opts: RegistryOptions;

  constructor(opts: RegistryOptions) { this.opts = opts; }

  get dir(): string { return this.opts.dir; }
  get inboxDir(): string { return join(this.opts.dir, 'inbox'); }

  private now(): Date { return this.opts.now?.() ?? new Date(); }

  /**
   * Read what is on disk: the records, then whatever the hook dropped while
   * the console was away. `via` is who is reading — a console booting
   * (`inbox`), or the `phase-console sessions ingest` verb (`cli`).
   *
   * Under the drain lock (see `lockInbox`): a verb draining the same inbox in
   * the instant this console boots would otherwise write records this read
   * misses. A live holder is never waited for (EI-23): the records are read
   * and the drops left to the next poll — a boot is never blocked on another
   * process, and no drop is applied twice.
   */
  load(opts: { via?: IngestVia } = {}): this {
    try { mkdirSync(this.inboxDir, { recursive: true }); } catch { /* a read-only state dir keeps an in-memory registry */ }
    const lock = this.lockInbox();
    try {
      this.readRecords();
      // Held by another drain: the records are read, and the drops are
      // left for the next pass rather than applied twice beside the holder.
      if (lock !== 'held') this.ingestInbox({ via: opts.via ?? 'inbox', locked: true });
    } finally {
      this.unlockInbox(lock);
    }
    this.settleWaits();
    this.prune();
    return this;
  }

  private readRecords(): void {
    let names: string[] = [];
    try { names = readdirSync(this.opts.dir); } catch { names = []; }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = join(this.opts.dir, name);
      try {
        if (!statSync(file).isFile()) continue;
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<SessionRecord>;
        if (typeof parsed.sessionId !== 'string' || !SESSION_ID_RE.test(parsed.sessionId)) throw new Error('not a session record');
        if (typeof parsed.startedAt !== 'string' || typeof parsed.lastSeen !== 'string' || typeof parsed.cwd !== 'string') {
          throw new Error('incomplete record');
        }
        this.records.set(parsed.sessionId, {
          ...parsed,
          sessionId: parsed.sessionId, cwd: parsed.cwd, startedAt: parsed.startedAt, lastSeen: parsed.lastSeen,
          kind: parsed.kind ?? kindOf(parsed.owner), turns: typeof parsed.turns === 'number' ? parsed.turns : 0,
          ...(typeof parsed.streamTurns === 'number' ? { streamTurns: parsed.streamTurns } : {}),
        } as SessionRecord);
      } catch (error) {
        this.opts.onWarn?.('sessions.record-unreadable', { file, error: (error as Error).message });
        try { rmSync(file, { force: true }); } catch { /* best effort */ }
      }
    }
  }

  /** Watch the inbox (the hook's fallback) and poll it slowly in case the watcher is deaf. */
  start(): this {
    if (this.closed) return this;
    this.arm();
    this.pollTimer = setInterval(() => this.poll(), INBOX_POLL_MS);
    this.pollTimer.unref?.();
    return this;
  }

  /**
   * One slow pass — what the 30 s clock runs, public so a caller (and a test)
   * can run it now: drain the inbox, settle waits, prune, then `onPoll`.
   */
  poll(): void {
    if (this.closed) return;
    this.ingestInbox();
    this.settleWaits();
    this.prune();
    try { this.opts.onPoll?.(); } catch (error) {
      this.opts.onWarn?.('sessions.poll-hook-failed', { error: (error as Error).message });
    }
  }

  /** Presence drops waiting in the inbox — the shutdown inventory's depth (REG-2 iv). */
  depth(): number {
    try { return readdirSync(this.inboxDir).filter((name) => name.endsWith('.json')).length; } catch { return 0; }
  }

  /** When the armed debounce will drain the inbox, or null when none is armed. */
  pendingDrainAt(): number | null {
    return this.debounce ? this.debounceAt : null;
  }

  private arm(): void {
    if (this.watcher || this.closed) return;
    try {
      if (!existsSync(this.inboxDir)) mkdirSync(this.inboxDir, { recursive: true });
      this.watcher = watch(this.inboxDir, () => {
        if (this.debounce) clearTimeout(this.debounce);
        this.debounceAt = Date.now() + INBOX_DEBOUNCE_MS;
        this.debounce = setTimeout(() => { this.debounce = null; this.debounceAt = null; this.ingestInbox(); }, INBOX_DEBOUNCE_MS);
        this.debounce.unref?.();
      });
      // The watcher must never be what keeps the process alive: a console
      // shutting down, or a test that built a Service and never closed it.
      this.watcher.unref?.();
      this.watcher.on('error', (error) => {
        this.opts.onWarn?.('sessions.watcher-error', { dir: this.inboxDir, error: (error as Error).message });
        try { this.watcher?.close(); } catch { /* already gone */ }
        this.watcher = null;
        // Re-armed by the poll (which also ingests), so a lost watcher degrades to 30 s latency, never to silence.
      });
    } catch (error) {
      this.opts.onWarn?.('sessions.watch-failed', { dir: this.inboxDir, error: (error as Error).message });
      this.watcher = null;
    }
  }

  close(): void {
    this.closed = true;
    if (this.debounce) { clearTimeout(this.debounce); this.debounce = null; this.debounceAt = null; }
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    try { this.watcher?.close(); } catch { /* already gone */ }
    this.watcher = null;
  }

  /**
   * Apply one event (from the route or the inbox), persist, announce.
   *
   * Every event carries its lateness onto the record (`lastEvent`) and into
   * `onChange`: the session's own `at` against this process's clock. One from
   * the inbox or the verb older than `INBOX_HISTORY_HORIZON_MS` is HISTORY —
   * the record learns it, and the meta tells the listener not to treat it as
   * news (REG-2 ii).
   */
  ingest(payload: HookPayload, via: IngestVia = 'post'): SessionRecord {
    const prev = this.records.get(payload.session_id);
    // A notification type this build does not act on changes NO record — not
    // `lastSeen`, not a resurrection, no write, no event — and a type in none
    // of the three maps is new: warned once per value, so a family the CLI
    // adds is visible without being announced (REG-8). Answered with what is
    // known, and never stored.
    if (payload.event === 'Notification' && payload.notification_type && !actsOnNotification(payload.notification_type)) {
      const type = payload.notification_type;
      if (!NOTIFICATION_IGNORED.includes(type) && !this.unmappedSeen.has(type) && this.unmappedSeen.size < UNMAPPED_SEEN_MAX) {
        this.unmappedSeen.add(type);
        this.opts.onWarn?.('sessions.notification-unmapped', { type, sessionId: payload.session_id });
      }
      return prev ?? applyEvent(undefined, { ...payload, notification_type: undefined, message: undefined }, this.now().toISOString());
    }
    // A console probe is not a session (#73): nothing is registered for it —
    // no record, no event line, no change. Its own hook drops it first
    // (`PE_SESSION_KIND=probe`); this is a hook script older than that rule,
    // which still forwards the probe flag. Answered, never stored.
    if (payload.probe) return applyEvent(undefined, payload, this.now().toISOString());
    const appliedAt = this.now();
    const at = payload.at && Number.isFinite(Date.parse(payload.at)) ? Date.parse(payload.at) : appliedAt.getTime();
    const lateMs = Math.max(0, appliedAt.getTime() - at);
    // The RAW payload, before it is folded. `applyEvent` is a projection: it
    // answers "what is true now", and every question about a presence bug is
    // about the SEQUENCE, which folding destroys. Written FIRST, so a payload
    // that makes the fold throw is still on record — that is exactly the
    // payload somebody will want to see.
    this.appendEvent({
      v: 1,
      at: new Date(at).toISOString(),
      appliedAt: appliedAt.toISOString(),
      lateMs,
      via,
      event: payload.event,
      payload: scrubPayload(payload),
    }, payload.session_id);
    const next = applyEvent(prev, payload, appliedAt.toISOString());
    // A start time belongs to ONE process: a new pid (a `--resume` in a new
    // process) takes the old one's identity away before it can vouch for it.
    if (prev?.pid && next.pid !== prev.pid) delete next.procStartedAt;
    this.stampIdentity(next, lateMs);
    const history = via !== 'post' && lateMs > INBOX_HISTORY_HORIZON_MS;
    next.lastEvent = {
      event: payload.event, at: new Date(at).toISOString(), appliedAt: appliedAt.toISOString(), lateMs, via,
      ...(history ? { history: true as const } : {}),
    };
    this.records.set(next.sessionId, next);
    this.persist(next);
    // The session this start replaced in the same process is over (#172) —
    // ended BEFORE the start is announced, so the first view anybody reads of
    // the new session already shows the old one gone.
    if (payload.event === 'SessionStart') this.supersedeInProcess(next, new Date(at).toISOString(), { via, lateMs, history }, appliedAt);
    this.opts.onChange?.(next, payload.event, { via, lateMs, history });
    return next;
  }

  /**
   * A SessionStart for a new id in a pid that other records name ends those
   * records at once (control-tower phase 108, #172). `/clear` fires SessionEnd
   * for the old id and SessionStart for the new one in the SAME process, and an
   * ended record whose process still runs reads `unknown` (PRS-1) — so before
   * this every `/clear`ed id of a live terminal kept matching its pid, and kept
   * holding the queue, for as long as the terminal was open.
   *
   * One process is one session at a time, so any OTHER record naming the pid
   * whose last evidence of life is no later than this start is the one it
   * replaced: it keeps a reported end, gains the successor's start as the
   * evidence of one it never reported (`endedBy: 'successor'`, at its last
   * evidence of life — REG-9), and its end is announced like any other, which
   * is what polls the queue. A record that showed life after this start is
   * left alone, and nothing here touches another pid.
   */
  private supersedeInProcess(successor: SessionRecord, atIso: string, meta: ChangeMeta, appliedAt: Date): void {
    if (!successor.pid || successor.endedAt) return;
    const startMs = Date.parse(atIso);
    for (const record of this.records.values()) {
      if (record.sessionId === successor.sessionId || record.pid !== successor.pid || record.probe || record.supersededBy) continue;
      const seen = Date.parse(record.lastSeen);
      if (Number.isFinite(seen) && seen > startMs + SUPERSEDE_SLACK_MS) continue;
      record.supersededBy = { sessionId: successor.sessionId, at: atIso };
      if (!record.endedAt) {
        record.endedAt = Number.isFinite(seen) ? record.lastSeen : atIso;
        record.endedBy = 'successor';
        delete record.endedDetectedAt;
      }
      closeWait(record, atIso, 'ended');
      // The socket is the PROCESS's, and the process is the successor's now.
      delete record.messaging;
      this.persist(record);
      this.appendEvent({
        v: 1, at: atIso, appliedAt: appliedAt.toISOString(), lateMs: meta.lateMs, via: meta.via,
        event: 'superseded', payload: { by: successor.sessionId, pid: successor.pid },
      }, record.sessionId);
      this.opts.onChange?.(record, 'SessionEnd', meta);
    }
  }

  /**
   * Record the session process's start time, once, while the event that named
   * its pid is fresh (#73) — the `(pid, start-time)` identity the ended-record
   * rule in `presenceOf` needs. A cold sample cache is warmed and the stamp
   * lands a moment later; the process is the hook's own parent, so it is there.
   */
  private stampIdentity(record: SessionRecord, lateMs: number): void {
    if (!record.pid || record.procStartedAt || lateMs > IDENTITY_FRESH_MS || this.opts.pidAlive === null) return;
    const read = this.opts.procStart ?? processStartedMs;
    const ms = read(record.pid);
    if (ms != null) { record.procStartedAt = new Date(ms).toISOString(); return; }
    if (this.opts.procStart) return;
    const { sessionId, pid } = record;
    void processStateAsync(pid).then(() => {
      const current = this.records.get(sessionId);
      if (this.closed || !current || current.pid !== pid || current.procStartedAt) return;
      const later = processStartedMs(pid);
      if (later == null) return;
      current.procStartedAt = new Date(later).toISOString();
      this.persist(current);
    }).catch(() => { /* no stamp is the conservative answer: an ended record stays ended */ });
  }

  /**
   * The runner's own report that a session it spawned is alive and working.
   *
   * The registry's other writer is the hook, and for an autopilot session the
   * hook is not there: the run's `--settings` file carries a `Stop` hook of its
   * own (the nudge at `/hooks/stop`), which displaces the machine-global one at
   * `/hooks/session`, so a lane that took four hundred turns was recorded as
   * having taken none. The runner already reads authoritative per-lane liveness
   * off the stream; this is that fact fed back rather than a second guess at it.
   *
   * `turnEnded` marks a `{kind:'step'}` event — one assistant turn of the
   * PHASE's own conversation, subagents excluded, which is the only event in
   * the stream that means a turn happened. Everything else merely advances
   * `lastSeen`.
   *
   * Update-only, deliberately: an id this registry has never seen is left
   * alone rather than conjured into a record. "Nothing here invents a
   * session" is the module's rule and a heartbeat carries no cwd to invent one
   * with. Returns whether a record was there to advance.
   */
  /**
   * Release a session's hold on the queue (#119): `hours` bounds it, absent is
   * for as long as the session lives. Null for a session the registry does not
   * know — the caller answers 404 rather than recording a release of nothing.
   */
  releaseHold(sessionId: string, opts: { by: string; hours?: number }): SessionRecord | null {
    const record = this.records.get(sessionId);
    if (!record) return null;
    const now = this.now();
    const hours = opts.hours != null && Number.isFinite(opts.hours) && opts.hours > 0 ? Math.min(opts.hours, 24 * 7) : null;
    record.holdReleased = {
      at: now.toISOString(), by: opts.by,
      ...(hours != null ? { until: new Date(now.getTime() + hours * 3_600_000).toISOString() } : {}),
    };
    this.persist(record);
    return record;
  }

  heartbeat(sessionId: string, opts: { turnEnded?: boolean } = {}): boolean {
    const record = this.records.get(sessionId);
    if (!record) return false;
    const now = this.now();
    const nowMs = now.getTime();
    // A heartbeat is evidence of life, so it undoes a death only the ABSENCE
    // of evidence had concluded — `process-gone`, written by the probe. A hook
    // that said SessionEnd said it on better authority than a stream event
    // that may be arriving late, and is left standing.
    if (record.endedAt && (record.endedBy === 'probe' || record.reason === 'process-gone')) {
      revive(record);
    }
    if (record.endedAt) return false;
    const iso = now.toISOString();
    if (Date.parse(iso) > Date.parse(record.lastSeen)) record.lastSeen = iso;
    if (opts.turnEnded) record.streamTurns = (record.streamTurns ?? 0) + 1;
    // One line a minute at most. The runner beats per STREAM EVENT, which is
    // thousands a run: unthrottled, a session's own heartbeats would fill its
    // event log and push out the four hook kinds the log exists for.
    const beatLine = this.eventBeatAt.get(sessionId);
    if (beatLine == null || nowMs - beatLine >= SESSION_EVENTS_BEAT_MS) {
      this.eventBeatAt.set(sessionId, nowMs);
      this.appendEvent({
        v: 1, at: iso, appliedAt: iso, lateMs: 0, via: 'runner', event: 'heartbeat',
        payload: { ...(opts.turnEnded ? { turnEnded: true } : {}), streamTurns: record.streamTurns ?? 0 },
      }, sessionId);
    }
    // The session is producing again after its latest ask, so the ask was
    // answered (REG-4) — the clearing rule that needs no hook the CLI does not
    // send. Written at once, whatever the throttle says: a wait that ended is
    // a transition, not a heartbeat.
    if (record.waiting && nowMs > Date.parse(record.waiting.at ?? record.waiting.since)) {
      closeWait(record, iso, 'answered');
      this.beatAt.set(sessionId, nowMs);
      this.persist(record);
      this.opts.onChange?.(record, 'wait-cleared');
      return true;
    }

    const last = this.beatAt.get(sessionId);
    if (last != null && nowMs - last < HEARTBEAT_PERSIST_MS) return true;
    this.beatAt.set(sessionId, nowMs);
    this.persist(record);
    this.opts.onChange?.(record, 'heartbeat');
    return true;
  }

  /**
   * Drain the inbox: every drop, oldest first (by its own `at`, then the event
   * order start < stop < end, then the name), applied and deleted. A drop that
   * is not a payload is deleted too — junk in the inbox is nobody's.
   *
   * Orphans too (REG-7): the hook writes `<name>.json.tmp.<pid>` and renames it,
   * so a hook killed between the write and the rename leaves a COMPLETE payload
   * matching no glob, deleted by no sweep, reported by no warning — two sessions
   * the console never knew existed were found that way. A tmp whose pid is gone
   * is reclaimed: parsed and applied like any drop, else deleted; either way
   * warned `sessions.inbox-orphan`. A tmp whose pid is live is a hook mid-write
   * and is left alone.
   *
   * And bounded in time and depth (REG-2): a drop older than
   * `INBOX_AGE_REFUSE_MS` is refused (removed, `sessions.inbox-refused`); an
   * inbox `INBOX_DEPTH_WATERMARK` deep is announced once (`sessions.inbox-deep`);
   * every applied event carries its lateness, and one past
   * `INBOX_HISTORY_HORIZON_MS` applies as history. One drain at a time across
   * processes — the console's and the verb's — under the drain lock; a drain
   * that finds another process holding it leaves the drops for its next pass.
   */
  ingestInbox(opts: { via?: IngestVia; locked?: boolean } = {}): number {
    const via = opts.via ?? 'inbox';
    if (via !== 'cli' && !this.watcher && !this.closed) this.arm();
    const lock = opts.locked ? 'caller' : this.lockInbox();
    if (lock === 'held') return 0;
    try {
      return this.drainInbox(via);
    } finally {
      if (lock === 'taken') this.unlockInbox(lock);
    }
  }

  private drainInbox(via: IngestVia): number {
    let names: string[] = [];
    try { names = readdirSync(this.inboxDir); } catch { return 0; }
    const drops: { file: string; payload: HookPayload; at: number; rank: number }[] = [];
    for (const orphan of names.filter((n) => /\.json\.tmp\.\d+$/.test(n))) {
      const pid = Number(/\.tmp\.(\d+)$/.exec(orphan)![1]);
      if (this.pidLive(pid)) continue;
      const file = join(this.inboxDir, orphan);
      let payload: HookPayload | null = null;
      try { payload = parseHookPayload(JSON.parse(readFileSync(file, 'utf8'))); } catch { payload = null; }
      if (payload) {
        // Its proper name, so the ordinary sorted apply below takes it and the
        // tie-break reads the same as a drop the hook finished.
        const target = file.replace(/\.tmp\.\d+$/, '');
        try { renameSync(file, target); } catch { try { rmSync(file, { force: true }); } catch { /* best effort */ } }
        this.opts.onWarn?.('sessions.inbox-orphan', { name: orphan, pid, applied: true, event: payload.event, sessionId: payload.session_id });
      } else {
        try { rmSync(file, { force: true }); } catch { /* best effort */ }
        this.opts.onWarn?.('sessions.inbox-orphan', { name: orphan, pid, applied: false });
      }
    }
    try { names = readdirSync(this.inboxDir).filter((n) => n.endsWith('.json')); } catch { return 0; }
    const nowMs = this.now().getTime();
    let refused = 0;
    let oldest: number | null = null;
    for (const name of names) {
      const file = join(this.inboxDir, name);
      let payload: HookPayload | null = null;
      try { payload = parseHookPayload(JSON.parse(readFileSync(file, 'utf8'))); } catch { payload = null; }
      if (!payload) {
        this.opts.onWarn?.('sessions.inbox-junk', { file });
        try { rmSync(file, { force: true }); } catch { /* best effort */ }
        continue;
      }
      const at = payload.at ? Date.parse(payload.at) : Number.MAX_SAFE_INTEGER;
      if (Number.isFinite(at) && at !== Number.MAX_SAFE_INTEGER) {
        if (nowMs - at > INBOX_AGE_REFUSE_MS) {
          refused++;
          this.opts.onWarn?.('sessions.inbox-refused', {
            file, sessionId: payload.session_id, event: payload.event, at: payload.at, ageMs: nowMs - at, via,
          });
          try { rmSync(file, { force: true }); } catch { /* best effort */ }
          continue;
        }
        oldest = oldest == null ? at : Math.min(oldest, at);
      }
      drops.push({ file, payload, at, rank: EVENT_RANK[payload.event] ?? 9 });
    }
    // The depth watermark, said once per crossing and re-armed under half.
    if (drops.length >= INBOX_DEPTH_WATERMARK && !this.deepSaid) {
      this.deepSaid = true;
      this.opts.onWarn?.('sessions.inbox-deep', {
        depth: drops.length, watermark: INBOX_DEPTH_WATERMARK, oldestAt: oldest != null ? new Date(oldest).toISOString() : null, via,
      });
    } else if (drops.length < INBOX_DEPTH_WATERMARK / 2) {
      this.deepSaid = false;
    }
    drops.sort((a, b) => a.at - b.at || a.rank - b.rank || a.file.localeCompare(b.file));
    let n = 0;
    let history = 0;
    let lateMsMax = 0;
    for (const drop of drops) {
      try {
        const record = this.ingest(drop.payload, via);
        n++;
        const late = record.lastEvent?.lateMs ?? 0;
        if (record.lastEvent?.history) history++;
        if (late > lateMsMax) lateMsMax = late;
      } catch (error) {
        this.opts.onWarn?.('sessions.inbox-apply-failed', { file: drop.file, error: (error as Error).message });
      }
      try { rmSync(drop.file, { force: true }); } catch { /* best effort */ }
    }
    this.drained = { applied: n, history, refused, lateMsMax };
    if (n || refused) {
      this.opts.onInfo?.('sessions.inbox-drained', { via, applied: n, history, refused, lateMsMax });
    }
    return n;
  }

  /** What the most recent drain applied, applied as history, and refused. */
  lastDrain(): { applied: number; history: number; refused: number; lateMsMax: number } {
    return { ...this.drained };
  }

  /* ---------------- the drain lock ---------------- */

  private get lockFile(): string { return join(this.opts.dir, 'inbox.lock'); }

  /**
   * Take the drain lock — `O_EXCL`, holding `<pid> <epoch ms>` — or be told a
   * live holder has it, never waiting (EI-23). `taken`: ours, release it; `held`: another
   * process is draining right now; `unavailable`: the lock cannot be made (a
   * read-only state directory), so the caller proceeds as it always did. A lock
   * whose holder is gone, or older than a minute, is reclaimed.
   */
  private lockInbox(): 'taken' | 'held' | 'unavailable' {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        mkdirSync(this.opts.dir, { recursive: true });
        const fd = openSync(this.lockFile, 'wx', 0o600);
        try { writeSync(fd, `${process.pid} ${Date.now()}\n`); } finally { closeSync(fd); }
        return 'taken';
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return 'unavailable';
      }
      if (this.lockStale()) {
        try { rmSync(this.lockFile, { force: true }); } catch { return 'unavailable'; }
        continue;
      }
      // A live holder is never waited for on the event loop (EI-23): `held` is
      // the refusal, and the caller leaves the drops to its next poll.
      return 'held';
    }
    return 'held';
  }

  private lockStale(): boolean {
    let text = '';
    let mtime = 0;
    try {
      text = readFileSync(this.lockFile, 'utf8');
      mtime = statSync(this.lockFile).mtimeMs;
    } catch { return false; }
    const [pidText, atText] = text.trim().split(/\s+/);
    const pid = Number(pidText);
    const at = Number(atText) || mtime;
    if (Date.now() - at > INBOX_LOCK_STALE_MS) return true;
    if (!Number.isInteger(pid) || pid <= 0) return Date.now() - mtime > INBOX_LOCK_STALE_MS;
    if (pid === process.pid) return false;
    if (this.opts.pidAlive) return !this.opts.pidAlive(pid);
    return processState(pid) === 'gone';
  }

  private unlockInbox(lock: 'taken' | 'held' | 'unavailable' | 'caller'): void {
    if (lock !== 'taken') return;
    try {
      const [pidText] = readFileSync(this.lockFile, 'utf8').trim().split(/\s+/);
      if (Number(pidText) === process.pid) rmSync(this.lockFile, { force: true });
    } catch { /* already gone */ }
  }

  /**
   * Is this pid a running process? The registry's one probe, else `pid.ts`'s —
   * asked for the owner of an inbox tmp, and by `declarerPresence` (#49) for
   * the process behind an ended session that may still hold its claim. No
   * identity: a caller that has a start time to match is asking a different
   * question (`presenceOf`).
   */
  pidLive(pid: number): boolean {
    if (!Number.isFinite(pid) || pid <= 0) return false;
    if (this.opts.pidAlive === null) return false;
    if (this.opts.pidAlive) return this.opts.pidAlive(pid);
    return processState(pid) !== 'gone';
  }

  /**
   * Is the PROCESS a record names still there — by its `(pid, start time)`
   * identity when the record carries one (#73), by the pid alone when it does
   * not. What a `/clear`ed record's claim is judged by (#172): its session is
   * over, its process may not be.
   */
  processLive(record: Pick<SessionRecord, 'pid' | 'procStartedAt'>): boolean {
    const pid = record.pid;
    if (!pid || !Number.isFinite(pid) || pid <= 0) return false;
    if (!record.procStartedAt) return this.pidLive(pid);
    if (this.opts.pidAlive === null) return false;
    if (this.opts.pidAlive) return this.opts.pidAlive(pid, record.procStartedAt);
    return processState(pid, { startedAt: record.procStartedAt, slackMs: IDENTITY_SLACK_MS }) !== 'gone';
  }

  /**
   * The clearing rules that need no hook (REG-4), run at load and on the poll:
   * a session whose transcript was written after its latest ask has moved on
   * (`answered`), and a wait older than `WAIT_ANSWER_CAP_MS` is closed as
   * `unanswered` — told once through `onChange('wait-unanswered')`. A prompt
   * still genuinely up re-notifies, and that is a new episode. Returns how many
   * waits it closed.
   */
  settleWaits(): number {
    const nowMs = this.now().getTime();
    const iso = new Date(nowMs).toISOString();
    let n = 0;
    for (const record of this.records.values()) {
      const waiting = record.waiting;
      if (!waiting || record.endedAt) continue;
      const askedMs = Date.parse(waiting.at ?? waiting.since);
      let written = 0;
      if (record.transcript) {
        try { written = statSync(record.transcript).mtimeMs; } catch { written = 0; }
      }
      if (written > askedMs + TRANSCRIPT_GRACE_MS) {
        closeWait(record, iso, 'answered');
        this.persist(record);
        this.opts.onChange?.(record, 'wait-cleared');
        n++;
        continue;
      }
      if (nowMs - Date.parse(waiting.since) > WAIT_ANSWER_CAP_MS) {
        closeWait(record, iso, 'unanswered');
        this.persist(record);
        this.opts.onChange?.(record, 'wait-unanswered');
        n++;
      }
    }
    return n;
  }

  /** Forget ended records past their keep, and silent ones nobody has reported for a week. */
  prune(): number {
    const nowMs = this.now().getTime();
    let n = 0;
    for (const record of [...this.records.values()]) {
      const endedAgo = record.endedAt ? nowMs - Date.parse(record.endedAt) : null;
      const silentFor = nowMs - Date.parse(record.lastSeen);
      // A probe's record is a record that should never have been (#73): the
      // ones a console before that rule wrote go at the first prune.
      if (record.probe || (endedAgo != null && endedAgo > RETAIN_ENDED_MS) || silentFor > RETAIN_SILENT_MS) {
        this.records.delete(record.sessionId);
        this.beatAt.delete(record.sessionId);
        this.eventBytes.delete(record.sessionId);
        this.eventBeatAt.delete(record.sessionId);
        try { rmSync(join(this.opts.dir, `${record.sessionId}.json`), { force: true }); } catch { /* best effort */ }
        // The raw event log goes WITH the record, never before it and never
        // after: an events file whose record is gone is an orphan nothing can
        // name, and retention's own sweep only exists to catch the ones a
        // console that died mid-prune left behind.
        try { rmSync(sessionEventsFile(this.opts.dir, record.sessionId), { force: true }); } catch { /* best effort */ }
        this.opts.onChange?.(record, 'prune');
        n++;
      }
    }
    return n;
  }

  get(sessionId: string): SessionRecord | undefined { return this.records.get(sessionId); }

  /** Keep what this console has said about a session — on the record, so it survives a restart. */
  mark(sessionId: string, marks: SessionMarks): void {
    const record = this.records.get(sessionId);
    if (!record) return;
    Object.assign(record, marks);
    this.persist(record);
  }

  /** Live first, then by most recently seen. */
  list(): SessionRecord[] {
    const nowMs = this.now().getTime();
    return [...this.records.values()].sort((a, b) => {
      const la = this.presenceOfRecord(a, nowMs) === 'live' ? 0 : 1;
      const lb = this.presenceOfRecord(b, nowMs) === 'live' ? 0 : 1;
      return la - lb || Date.parse(b.lastSeen) - Date.parse(a.lastSeen);
    });
  }

  /**
   * The sessions IN a repository right now (REG-3): records whose resolved
   * `root` is this one (or, for a record the hook could not resolve, whose cwd
   * is inside it), whose presence is `live` — or `unknown` with a process
   * behind it (a stopped one still holds its tree; a record with no pid past
   * the live window is no evidence of anybody). Probes and the named session
   * are left out. The caller decides what counts as a peer of what.
   */
  inRoot(root: string, opts: { excluding?: readonly (string | undefined)[] } = {}): Array<SessionRecord & { presence: 'live' | 'unknown' }> {
    const nowMs = this.now().getTime();
    const excluded = new Set((opts.excluding ?? []).filter(Boolean));
    const prefix = root.endsWith('/') ? root : `${root}/`;
    const out: Array<SessionRecord & { presence: 'live' | 'unknown' }> = [];
    for (const record of this.records.values()) {
      if (record.probe || excluded.has(record.sessionId)) continue;
      const inside = record.root
        ? record.root === root
        : record.cwd === root || record.cwd.startsWith(prefix);
      if (!inside) continue;
      const presence = this.presenceOfRecord(record, nowMs);
      if (presence === 'ended') continue;
      if (presence === 'unknown' && !record.pid) continue;
      out.push({ ...record, presence });
    }
    return out;
  }

  presence(sessionId: string): SessionPresence {
    const record = this.records.get(sessionId);
    return record ? this.presenceOfRecord(record, this.now().getTime()) : 'unknown';
  }

  /**
   * `presence`, with the pid it probed when the record carries one — what a
   * refused resume names, so an operator can see WHICH process held it (REG-1).
   */
  presenceDetail(sessionId: string): { presence: SessionPresence; pid?: number } {
    const record = this.records.get(sessionId);
    if (!record) return { presence: 'unknown' };
    return { presence: this.presenceOfRecord(record, this.now().getTime()), ...(record.pid ? { pid: record.pid } : {}) };
  }

  /** The scheduler's question: the presence of the session a lock names; `unknown` for a lock that names none. */
  presenceOfLock(lock: { session?: string }): SessionPresence {
    return lock.session ? this.presence(lock.session) : 'unknown';
  }

  /**
   * The API's answer: every record with its presence, the turns whichever
   * writer counted, and the plan+phase it works — from the locks AND from the
   * unresolved runs, so a session whose lock was released is still named.
   */
  views(locks: readonly LockLike[] = [], runs: readonly RunLink[] = [], opts: { probes?: boolean } = {}): SessionView[] {
    const nowMs = this.now().getTime();
    // The console's own probes are kept as records and left out of the list
    // an operator reads (SLF-2 iv): "who is working on this machine" was four
    // fifths the console talking to itself. `probes: true` shows them.
    return this.list().filter((record) => opts.probes || !record.probe).map((record) => {
      const plan = correlate(record, locks, nowMs, runs);
      // `messaging` is pulled OUT of the spread rather than overwritten after
      // it: a later field added to `SessionRecord` beside it would otherwise
      // ride along on the next refactor, and the whole point of this line is
      // that the secret cannot leave by accident.
      // The console's own marks of what it has said stay with it.
      const { messaging, stuckSaid, promptRaised, askAnnounced, ...rest } = record;
      return {
        ...rest,
        turns: turnsOf(record),
        turnsSource: turnsSourceOf(record),
        presence: this.presenceOfRecord(record, nowMs),
        ...(plan ? { plan } : {}),
        // The messaging block is REPLACED, not omitted: a reader's real
        // question is "can a message reach this session at all", and the answer
        // is worth showing. The token is not, and this is the one place every
        // API payload and every `sessions` SSE frame is built, so redacting
        // here is redacting everywhere. `messages-routes.test.ts` holds it.
        ...(messaging ? { messaging: { socket: true as const } } : {}),
      };
    });
  }

  private presenceOfRecord(record: SessionRecord, nowMs: number): SessionPresence {
    // The default probe is the four-valued one, NOT `claudePidAlive`: a
    // boolean cannot express `stopped`, and `stopped` is the answer that keeps
    // an orphan off the live list. An injected seam (tests) may still be
    // boolean — `presenceOf` accepts both.
    //
    // And NO `expect`. `pid.ts` states the rule in its own words: `expect` may
    // produce a false `gone` for a process whose `comm` is a long path
    // truncated to MAXCOMLEN (16) by a multi-column `ps`, "which is why no
    // caller deciding whether to RECLAIM something passes it". This probe is
    // exactly such a caller, by two paths: `presenceOf` maps `gone` to
    // `ended`, `ended` is the one answer that makes a foreign lock debris
    // (`lockLapsed`), and both the scheduler and boarding's belt-check then
    // shell `phase-lock.sh release --owner <holder>` and board anyway. So a
    // person running an npm-installed `claude` from a long nvm prefix — whose
    // `comm` truncates to `/home/dev/.nvm/v` and matches none of
    // /claude|node|bun/ — had their live session declared ended and their
    // phase lock force-released under them, which is precisely the
    // two-sessions-one-tree case the lock exists to prevent.
    //
    // Dropping it trades that for pid reuse: a recycled pid now reads
    // `running`, so a dead session's lock is held until its lease expires
    // rather than released early. That is the safe direction and `pid.ts`
    // says so — a recycled pid called `running` "merely leaves a run parked
    // until a person looks", where a false `gone` starts a second session
    // beside a live one. Identity belongs in a `(pid, procStartedAt)` tuple
    // the way `state.ts` carries it for children — and since #73 the registry
    // records one (`stampIdentity`, the kernel's own start time, never
    // `SessionRecord.startedAt`, which is the SESSION's clock and would repeat
    // the bug orphans-P3 fixed). It is asked only about an ENDED record, where
    // a false `gone` merely lets the hook's own word stand.
    const probe: PresenceProbe | undefined = this.opts.pidAlive === null
      ? undefined
      : (this.opts.pidAlive
        ?? ((pid: number, startedAt?: string) => processState(pid, startedAt ? { startedAt, slackMs: IDENTITY_SLACK_MS } : {})));
    const presence = presenceOf(record, nowMs, probe);
    // A death the PROBE found is a death, and it is written down.
    //
    // `presenceOf` answered `ended` for a gone process and nothing recorded it,
    // so `endedAt` stayed unset and `prune()` had no ended-time to measure:
    // the record fell through to the seven-day silence rule instead of the
    // 24-hour ended rule, and a session that finished this morning was still
    // on the page a week later. Guarded on `!record.endedAt`, so this fires at
    // most once per record — every later read short-circuits on the first line
    // of `presenceOf`.
    if (presence === 'ended' && !record.endedAt) {
      // INFERRED, and written as an inference (REG-9): the process is gone, so
      // the session ended somewhere after the last evidence of life — `endedAt`
      // is that evidence (`lastSeen`), `endedDetectedAt` the moment the probe
      // noticed, `endedBy` who concluded it. Stamping `now` claimed life the
      // session never had: 17.3 hours of it on one measured record.
      const detectedAt = new Date(nowMs).toISOString();
      record.endedAt = Number.isFinite(Date.parse(record.lastSeen)) ? record.lastSeen : detectedAt;
      record.endedDetectedAt = detectedAt;
      record.endedBy = 'probe';
      record.reason ??= 'process-gone';
      // A session whose process is gone is waiting on nobody (REG-4): the
      // episode ends with it, rather than standing as a badge on a dead record.
      closeWait(record, detectedAt, 'ended');
      this.persist(record);
      // The same event the hook would have raised had it been there to raise
      // it — because this is exactly the case where it was not.
      this.opts.onChange?.(record, 'SessionEnd');
    }
    return presence;
  }

  /**
   * One line onto the session's raw event log, until the cap.
   *
   * The cap is a STOP, not a truncation, and it writes one marker before it
   * stops. A file that simply ended would make "this session was quiet" and "we
   * stopped listening" the same picture — the distinction a post-mortem needs
   * most, destroyed by the mechanism meant to protect it. The size is tracked
   * in memory rather than `stat`ed per append: a hook arrives on a request
   * path, and a `stat` per event is a syscall per event forever.
   */
  private appendEvent(line: SessionEventLine, sessionId: string): void {
    let file: string;
    try {
      file = sessionEventsFile(this.opts.dir, sessionId);
    } catch {
      return; // not a session id — `applyEvent` will refuse it too
    }
    let size = this.eventBytes.get(sessionId);
    if (size === undefined) {
      try { size = statSync(file).size; } catch { size = 0; }
    }
    if (size >= SESSION_EVENTS_CAP) return;
    const text = `${JSON.stringify(line)}\n`;
    const capped = size + text.length >= SESSION_EVENTS_CAP;
    const body = capped
      ? `${text}${JSON.stringify({
          v: 1,
          at: line.appliedAt,
          appliedAt: line.appliedAt,
          lateMs: 0,
          via: line.via,
          event: 'sessions.events-capped',
          payload: { bytes: size + text.length, cap: SESSION_EVENTS_CAP },
        })}\n`
      : text;
    try {
      mkdirSync(this.opts.dir, { recursive: true });
      appendFileSync(file, body, { encoding: 'utf8', mode: 0o600 });
      this.eventBytes.set(sessionId, capped ? SESSION_EVENTS_CAP : size + text.length);
      if (capped) this.opts.onWarn?.('sessions.events-capped', { sessionId, cap: SESSION_EVENTS_CAP });
    } catch (error) {
      // A read-only state directory must not stop presence from working: the
      // record is the load-bearing artefact and this is the evidence beside it.
      this.opts.onWarn?.('sessions.events-failed', { file, error: (error as Error).message });
      this.eventBytes.set(sessionId, SESSION_EVENTS_CAP);
    }
  }

  private persist(record: SessionRecord): void {
    const file = join(this.opts.dir, `${record.sessionId}.json`);
    try {
      mkdirSync(this.opts.dir, { recursive: true });
      const tmp = `${file}.tmp.${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, file);
    } catch (error) {
      this.opts.onWarn?.('sessions.persist-failed', { file, error: (error as Error).message });
    }
  }
}
