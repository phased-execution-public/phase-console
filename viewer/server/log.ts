/**
 * Structured logging and the exit record.
 *
 * The console has to survive an unattended multi-hour run, and a supervisor
 * that dies silently is worse than no supervisor at all — so every exit writes
 * down why. Lines are NDJSON in `~/.local/state/phase-console/console.log`
 * (never inside a repo, the same rule preferences follow), rotated at 8 MB so
 * a long-lived process cannot fill a disk.
 *
 * Writes are synchronous on purpose: the records that matter most are the ones
 * emitted microseconds before the process dies, and an async write loses
 * exactly those. Every call is wrapped — logging must never be the thing that
 * takes the server down.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { gzip, gzipSync } from 'node:zlib';
import { promisify } from 'node:util';

import { STATE_DIR, defaultLogFile } from './config.ts';
import { count } from './counters.ts';
import { current } from './trace.ts';

/** Worst last, so a numeric rank is just the index. */
export const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type Level = (typeof LEVELS)[number];

const RANK: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/**
 * One line of the console log.
 *
 * `v: 2` is the envelope version and is on EVERY line, traced or not — a reader
 * must be able to tell "this file predates the ids" from "this line was written
 * outside a span", and a version that only appeared on traced lines could not
 * say either. v1 lines have no `v` at all and are read by `withDerivedIds()`
 * in the journal's twin of this shape.
 */
export type Entry = {
  v?: 2;
  time: string;
  level: Level;
  event: string;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  phase?: number;
  attempt?: number;
  sessionId?: string;
  actor?: string;
  data?: Record<string, unknown>;
};

/**
 * Env-tunable so a test can rotate with kilobytes instead of megabytes.
 *
 * 16 MB, doubled from 8 in 5.1.0: a console that logs every git command, every
 * engine call and every HTTP request writes several times what one that logged
 * none of them did, and the pair (live + `.1`) is still bounded at ~32 MB.
 */
export const LOG_MAX_BYTES = Number(process.env.PHASE_CONSOLE_LOG_MAX_BYTES) || 16 * 1024 * 1024;
/**
 * How many rotated generations stand behind the live file (steady-console phase 7, N-60).
 *
 * `.1` stays PLAIN because two readers open it as text (the debug bundle's slice and retention's
 * console-log sink); `.2` … `.5` are gzipped, so five generations cost little more disk than two
 * plain ones did and a day-old line is still on the machine when somebody asks (#638: the
 * evidence of an OOM was gone in 1.5 days).
 */
export const LOG_GENERATIONS = 5;
/** Enough recent history for the UI to explain a degraded state, not a second log. */
const RING_SIZE = 200;

let file: string | null = null;
let ready = false;
/**
 * Bytes in the live file, counted in the write path. Rotation used to happen
 * only at `open()` — once per process — so a long-lived console grew the live
 * file without bound between restarts, and the rename at the NEXT boot turned
 * all of it into a `.1` as big as the process was long (522 MB seen in the
 * wild). Counting here keeps the pair bounded at ~2 × MAX_BYTES total.
 */
let bytes = 0;
const ring: Entry[] = [];

/**
 * Set once the terminal that owned this process has gone.
 *
 * The console deliberately survives its terminal closing, so a run in progress
 * is not killed by someone tidying up windows. What it did not survive was the
 * consequence: macOS revokes the tty, every write to stderr then fails
 * *asynchronously* — past any try/catch around the call — and that surfaces as
 * an uncaughtException, which the crash handler dutifully reports by writing to
 * stderr. A process that logs its own logging failure forever.
 *
 * Seen in the wild: six identical `write EIO` degradations in the same second,
 * a server still answering /api/state but hanging on every static file, and a
 * blank page with no explanation anywhere.
 */
let consoleGone = false;

// The throw arrives on the stream, not from the write call, so it has to be
// caught here rather than at the call site.
for (const stream of [process.stderr, process.stdout]) {
  try {
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EIO' || error.code === 'EPIPE' || error.code === 'EBADF') consoleGone = true;
    });
  } catch { /* a stream that cannot even take a listener is already gone */ }
}

/** Has the owning terminal gone away? Exposed so `/api/state` can say so. */
export function consoleDetached(): boolean {
  return consoleGone;
}

/** Point the log at a file. Called once at startup; `null` disables file output. */
export function configureLog(target?: string | null): string | null {
  file = target === null ? null : (target ?? defaultLogFile());
  ready = false;
  if (file) open();
  return file;
}

function open(): void {
  if (!file || ready) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    rotateIfLarge();
    finishLeftoverGeneration();
    try { bytes = statSync(file).size; } catch { bytes = 0; }
    ready = true;
    announceRotation();
    removeOversizedRelic();
  } catch {
    // An unwritable state directory costs us the file log, not the server.
    file = null;
  }
}

function rotateIfLarge(): void {
  if (!file) return;
  try {
    if (statSync(file).size > LOG_MAX_BYTES) rotate();
  } catch {
    /* no file yet, or a rotation race — either way, keep going */
  }
}

const gzipAsync = promisify(gzip);

/**
 * Bumped whenever a rotation has to compress a plain `.2` itself, so that an async job still
 * holding the same generation notices it was overtaken and discards its work instead of
 * overwriting `.2.gz` with a copy of a file that has since moved on.
 */
let epoch = 0;
let compression: Promise<void> = Promise.resolve();

/** Resolves once every compression the log has started has finished — for tests, and for nobody else. */
export function logCompressionSettled(): Promise<void> {
  return compression;
}

/**
 * Compress `<base>.2` into `<base>.2.gz`: gzip into a temp name, rename it into place, and only
 * then remove the plain file, so a crash at any point leaves either the plain `.2` (compressed at
 * the next `open()`) or both (the `.gz` is whole, because a rename is atomic).
 */
function compressSecond(base: string): void {
  const mine = epoch;
  compression = compression.then(async () => {
    try {
      const plain2 = `${base}.2`;
      const gz = `${base}.2.gz`;
      const packed = await gzipAsync(await readFile(plain2));
      if (mine !== epoch) return;
      await writeFile(`${gz}.tmp`, packed);
      // The swap is checked and synchronous: a rotation runs on this thread,
      // so nothing can move `.1` onto `.2` between the check and the unlink —
      // an asynchronous unlink could land on the NEXT generation's `.2`.
      if (mine !== epoch) { rmSync(`${gz}.tmp`, { force: true }); return; }
      renameSync(`${gz}.tmp`, gz);
      rmSync(plain2, { force: true });
    } catch {
      /* a vanished `.2` or a full disk costs one generation's compression, never the server */
    }
  });
}

/** A `.2` a crash left plain: compress it now (or, when its `.gz` is already whole, just drop it). */
function finishLeftoverGeneration(): void {
  if (!file) return;
  try {
    if (!existsSync(`${file}.2`)) return;
    if (existsSync(`${file}.2.gz`)) rmSync(`${file}.2`, { force: true });
    else compressSecond(file);
  } catch { /* nothing to finish */ }
}

/**
 * Shift the generations and start a fresh live file whose first line says so.
 *
 * Every rename happens here, in the write path, so the order is never racy: `.4.gz` → `.5.gz`
 * (the old `.5.gz` is the one dropped) … `.2.gz` → `.3.gz`, then `.1` → `.2`. Only the gzip of
 * `.2` is off the path. A plain `.2` still standing means the previous compression has not
 * finished (rotations in quick succession): that one is compressed synchronously first, because
 * renaming `.1` over it would lose a generation, and the async job is told it was overtaken.
 */
function rotate(): void {
  if (!file) return;
  const base = file;
  for (let n = LOG_GENERATIONS - 1; n >= 2; n -= 1) {
    try { renameSync(`${base}.${n}.gz`, `${base}.${n + 1}.gz`); } catch { /* that generation does not exist yet */ }
  }
  try {
    if (existsSync(`${base}.2`)) {
      epoch += 1;
      // Straight into `.3.gz`: that is where the shift above has just moved the generation `.2` is.
      writeFileSync(`${base}.3.gz.tmp`, gzipSync(readFileSync(`${base}.2`)));
      renameSync(`${base}.3.gz.tmp`, `${base}.3.gz`);
      rmSync(`${base}.2`, { force: true });
    }
  } catch { /* a generation that cannot be compressed is replaced below, as before */ }
  try { renameSync(`${base}.1`, `${base}.2`); } catch { /* no `.1` yet */ }
  try { renameSync(base, `${base}.1`); } catch { /* a rotation race loses nothing */ }
  bytes = 0;
  let compressed = 0;
  for (let n = 2; n <= LOG_GENERATIONS; n += 1) if (existsSync(`${base}.${n}.gz`)) compressed += 1;
  if (existsSync(`${base}.2`)) compressSecond(base);
  rotated = { compressed };
}

/** What the next write announces: set by a rotation, taken by `announceRotation`. */
let rotated: { compressed: number } | null = null;

/**
 * The new live file's first line (steady-console phase 7, N-60). Said through `log.info` so it is
 * counted, ringed and found by the docs parity like any other line; a rotation only RECORDS that
 * it happened because `open()` rotates before the file is ready, when a write would re-enter it.
 */
function announceRotation(): void {
  const note = rotated;
  if (!note) return;
  rotated = null;
  log.info('log.rotated', { generations: LOG_GENERATIONS, compressed: note.compressed });
}

/**
 * A `.1` more than twice the cap cannot be a product of this code — rotation
 * replaces it wholesale with a live file the write path keeps under the cap.
 * It can only be the older bug's leftovers (rotation ran once per process, so
 * the live file grew for as long as the console did). Remove it once, and say
 * so, instead of letting half a gigabyte sit under a file nobody reads.
 */
function removeOversizedRelic(): void {
  if (!file) return;
  try {
    const relic = `${file}.1`;
    const size = statSync(relic).size;
    if (size > 2 * LOG_MAX_BYTES) {
      rmSync(relic);
      write('info', 'log.relic-removed', { bytes: size });
    }
  } catch {
    /* no relic — the usual case */
  }
}

/** Errors do not survive JSON.stringify; unwrap them into something readable. */
function plain(value: unknown): unknown {
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      code: (value as { code?: unknown }).code,
      stack: value.stack?.split('\n').slice(0, 8).join('\n'),
    };
  }
  return value;
}

/* ------------------------------------------------------------------ *
 * Volume — the level floor, the per-channel opt-in, and the override
 * ------------------------------------------------------------------ */

/** How long a runtime override lasts when the caller does not say. */
const DEFAULT_OVERRIDE_MS = 30 * 60_000;
/** And the longest it may last at all — an override that never reverts is a setting. */
const MAX_OVERRIDE_MS = 24 * 60 * 60_000;

export type LevelState = {
  level: Level;
  /** The raw `PHASE_CONSOLE_DEBUG` spec in force: a csv of channels, or `*`. */
  debug: string;
  source: 'env' | 'override';
  /** When an override lapses. Absent when the env is answering. */
  until?: number;
};

let override: { level?: Level; debug?: string; until: number } | null = null;

function envLevel(): Level {
  const raw = (process.env.PHASE_CONSOLE_LOG_LEVEL ?? '').trim().toLowerCase();
  return (LEVELS as readonly string[]).includes(raw) ? (raw as Level) : 'info';
}

function envDebug(): string {
  return process.env.PHASE_CONSOLE_DEBUG ?? '';
}

/**
 * What the log is admitting right now.
 *
 * The deadline is compared against a clock rather than armed on a `setTimeout`:
 * a timer would hold the event loop open, would die with the process that set
 * it, and could not be tested without really sleeping.
 */
export function levelState(now: number = Date.now()): LevelState {
  if (override && now <= override.until) {
    return {
      level: override.level ?? envLevel(),
      debug: override.debug ?? envDebug(),
      source: 'override',
      until: override.until,
    };
  }
  return { level: envLevel(), debug: envDebug(), source: 'env' };
}

/**
 * Turn the level (or a debug channel) up for a while.
 *
 * Behind `POST /api/debug/level`, which is why it reverts by itself: the point
 * is to catch one misbehaving run, not to leave a console writing debug lines
 * until somebody remembers.
 */
export function setLevel(
  opts: { level?: Level; debug?: string; ttlMs?: number },
  now: number = Date.now(),
): LevelState {
  if (opts.level !== undefined && !(LEVELS as readonly string[]).includes(opts.level)) {
    throw new Error(`unknown log level ${JSON.stringify(opts.level)} — one of ${LEVELS.join(', ')}`);
  }
  const ttl = Math.min(Math.max(opts.ttlMs ?? DEFAULT_OVERRIDE_MS, 0), MAX_OVERRIDE_MS);
  override = { level: opts.level, debug: opts.debug, until: now + ttl };
  return levelState(now);
}

/** Drop the override; the environment answers again. */
export function revertLevel(): void {
  override = null;
}

/** `git.command` → `git`. The channel is the event name's first segment. */
function channelOf(event: string): string {
  const dot = event.indexOf('.');
  return dot === -1 ? event : event.slice(0, dot);
}

function channelOn(channel: string, spec: string): boolean {
  if (!spec) return false;
  for (const token of spec.split(/[\s,]+/)) {
    if (token === '*' || token === channel) return true;
  }
  return false;
}

/**
 * Would a `debug` line on this channel be written?
 *
 * Asked BEFORE building an expensive payload — a command's output tail, a
 * diff's byte count — so the cost of the detail is only paid when somebody
 * asked for it.
 */
function enabled(channel: string, state: LevelState = levelState()): boolean {
  return RANK.debug >= RANK[state.level] || channelOn(channel, state.debug);
}

/**
 * The level floor, with one deliberate exception.
 *
 * A named debug channel OUTRANKS the floor. "Show me every git command" that
 * also required lowering the global level would flood the log with everything
 * else at the same moment — which is the log you are trying to read.
 */
function admits(level: Level, event: string, state: LevelState): boolean {
  if (RANK[level] >= RANK[state.level]) return true;
  return level === 'debug' && channelOn(channelOf(event), state.debug);
}

function write(level: Level, event: string, data?: Record<string, unknown>): void {
  if (!admits(level, event, levelState())) return;

  const span = current();
  const entry: Entry = {
    v: 2,
    time: new Date().toISOString(),
    level,
    event,
    // Read from the ambient span at WRITE time: the call sites are hundreds of
    // lines over thirty files, and a parameter every one had to remember is a
    // parameter most would forget.
    ...(span
      ? {
          traceId: span.traceId,
          spanId: span.spanId,
          ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
          ...(span.phase === undefined ? {} : { phase: span.phase }),
          ...(span.attempt === undefined ? {} : { attempt: span.attempt }),
          ...(span.sessionId === undefined ? {} : { sessionId: span.sessionId }),
          ...(span.actor === undefined ? {} : { actor: span.actor }),
        }
      : {}),
  };
  if (data && Object.keys(data).length) {
    entry.data = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, plain(v)])) as Record<string, unknown>;
  }

  // Counted where it is ADMITTED, not where it is called: a line the level
  // dropped is not a line this console wrote, and counting it would make the
  // meter answer a question nobody asked (how loud would it be at debug).
  count('log_lines_total', [level]);

  ring.push(entry);
  if (ring.length > RING_SIZE) ring.shift();

  // launchd captures stderr, so a problem is visible even without the file.
  // `debug` stays out of it: its whole reason to exist is volume nobody wants
  // on a terminal.
  //
  // The line OPENS with the entry's own instant (control-tower phase 89, #71's
  // CON-6). The supervisor's stderr file has no clock of its own: the only
  // record of two OOMs was an undated trace there, placed in time from V8's
  // uptime stamp and a pid. `entry.time`, never a second `new Date()`, so the
  // mirror and the file log name the same moment — and first, because that is
  // where the Debug index's supervisor reader looks for a stamp.
  if ((level === 'warn' || level === 'error') && !consoleGone) {
    try {
      process.stderr.write(`${entry.time} [phase-console] ${level} ${event}${entry.data ? ` ${JSON.stringify(entry.data)}` : ''}\n`);
    } catch { consoleGone = true; }
  }

  if (!file) return;
  open();
  if (!file) return;
  try {
    if (bytes > LOG_MAX_BYTES) { rotate(); announceRotation(); }
    const line = `${JSON.stringify(entry)}\n`;
    appendFileSync(file, line, 'utf8');
    bytes += Buffer.byteLength(line);
  } catch {
    /* disk full, permissions, a deleted directory — never propagate */
  }
}

export const log = {
  /**
   * High-volume detail — every git command, every engine call, every request.
   *
   * Dropped at the default level and admitted either by lowering the floor or,
   * far more usefully, by naming its channel in `PHASE_CONSOLE_DEBUG`.
   */
  debug: (event: string, data?: Record<string, unknown>) => write('debug', event, data),
  /** Is this debug channel on? Ask before building a payload you would throw away. */
  enabled: (channel: string) => enabled(channel),
  info: (event: string, data?: Record<string, unknown>) => write('info', event, data),
  warn: (event: string, data?: Record<string, unknown>) => write('warn', event, data),
  error: (event: string, data?: Record<string, unknown>) => write('error', event, data),
};

const DISCONNECT_CODES = new Set(['ECONNRESET', 'EPIPE', 'ECANCELED', 'ERR_STREAM_PREMATURE_CLOSE']);

/**
 * Closing a tab, navigating away, or sleeping a laptop all abort an in-flight
 * response. These have to be *handled* — unhandled they end the process — but
 * they are not worth recording: a browser reload used to produce a dozen stack
 * traces, and a log that noisy is a log nobody reads.
 */
export function isClientDisconnect(error: unknown): boolean {
  if (!error) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && DISCONNECT_CODES.has(code)) return true;
  const message = error instanceof Error ? error.message : String(error);
  return message === 'aborted' || message.includes('premature close');
}

/** The last few hundred entries, newest last — for `/api/state` and the UI. */
export function recent(limit = 50): Entry[] {
  return ring.slice(-Math.max(1, limit));
}

export function logFilePath(): string | null {
  return file;
}

/** The boot's verdict on the console before it. See `previousRunEndedCleanly`. */
let previousRun: boolean | null = null;

/** The entry point's to call, once, with what `settleBootMarkers` found. */
export function notePreviousRun(endedCleanly: boolean | null): void {
  previousRun = endedCleanly;
}

/**
 * Did the console before this one end cleanly? `false` is a hard ending, `true`
 * a clean one, `null` nothing to conclude.
 *
 * Settled once at boot from the boot marker that console left
 * (`crash-ledger.ts`), and remembered here, where every reader already asks.
 * It used to be a read of this log — the whole file, walked back 400 lines for
 * a `start` with no `exit` after it — so the answer depended on how much had
 * been logged since, and every caller paid for the read.
 */
export function previousRunEndedCleanly(): boolean | null {
  return previousRun;
}

export function stateDir(): string {
  return STATE_DIR;
}

/* ------------------------------------------------------------------ *
 * The exit record
 * ------------------------------------------------------------------ */

let exitReason: { reason: string; detail?: Record<string, unknown> } | null = null;
let exitInstalled = false;

/**
 * Declare why the process is about to end, so the exit record says something
 * better than "code 0". A deliberate shutdown calls this; anything that does
 * not is reported as `unknown`, which is precisely the case worth chasing.
 */
export function noteExit(reason: string, detail?: Record<string, unknown>): void {
  exitReason = { reason, detail };
}

/**
 * Record how this process ended.
 *
 * An exit with no declared reason is logged at `error` even when the code is 0,
 * because a silent clean exit is exactly the failure we are hunting: the
 * console "just stopped" and nothing said why. Disposition — which signals
 * actually end the process — belongs to `index.ts`; this only writes it down.
 */
export function installExitLogging(): void {
  if (exitInstalled) return;
  exitInstalled = true;

  const started = Date.now();

  process.on('exit', (code) => {
    write(exitReason ? 'info' : 'error', 'exit', {
      code,
      reason: exitReason?.reason ?? 'unknown — no shutdown path ran',
      uptimeSeconds: Math.round((Date.now() - started) / 1000),
      ...(exitReason?.detail ?? {}),
    });
  });
}
