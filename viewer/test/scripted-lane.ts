/**
 * One lane whose `claude` the test speaks for (steady-console phase 9): a real
 * Service, a real Runner over a stub engine with one ready phase, and the
 * session core (`spawnVia`) reading the frames the test writes — the stream
 * reader, the runner's stream arm and the console's own doors are the code
 * under test; only the CLI is scripted. `mcp-auto-denial`, `permission-walls`
 * (N-33) and `hook-transport` drive their lanes through it.
 */
import './state-sandbox.ts';

import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { SKILL_DIR } from '../server/config.ts';
import { Service } from '../server/service.ts';
import { Runner } from '../server/runner/runner.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import { journalFile } from '../server/runner/state.ts';
import { spawnVia, type SessionChild, type SpawnFn, type SpawnRequest } from '../server/runner/spawn.ts';
import { FREE_LOCK_SH, stubRepo } from './fixtures/repo.ts';

export type Events = { event: string; data: Record<string, unknown> }[];

/** The payloads of every journal line with this name, as the runner announced them. */
export const journalled = (events: Events, name: string): Record<string, unknown>[] => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => ({ ...((e.data.data ?? {}) as Record<string, unknown>), phase: e.data.phase }));

export function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** A condition the run reaches by itself, waited on with a bound and a sentence. */
export async function until(what: string, ready: () => boolean, ms = 20_000): Promise<void> {
  const at = Date.now();
  while (!ready()) {
    if (Date.now() - at > ms) throw new Error(`${what} (waited ${ms} ms)`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export async function within<T>(what: string, promise: Promise<T>, ms = 20_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} (waited ${ms} ms)`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

/**
 * A `claude` the test speaks for: the frames a session's stdout carries, one
 * NDJSON line each, read by the real session core. No process — the core
 * accepts a child with no pid, and ends it with `kill`.
 */
export class ScriptedChild extends EventEmitter {
  readonly pid = undefined;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  private ended = false;

  constructor() {
    super();
    this.stdin.resume();
  }

  say(frame: unknown): void { this.stdout.write(`${JSON.stringify(frame)}\n`); }

  end(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    if (this.ended) return;
    this.ended = true;
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit('close', code, signal));
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean { this.end(null, signal); return true; }
}

/** The frames of one tool call: the assistant's `tool_use`, and the user's `tool_result`. */
export const frames = {
  call: (sessionId: string, id: string, name: string, input: Record<string, unknown> = {}) => ({
    type: 'assistant', session_id: sessionId, parent_tool_use_id: null,
    message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  }),
  result: (sessionId: string, id: string, text: string, isError = true) => ({
    type: 'user', session_id: sessionId, parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }] },
  }),
  turnEnd: (sessionId: string, extra: Record<string, unknown> = {}) => ({
    type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.01, session_id: sessionId,
    result: 'done', ...extra,
  }),
};

export type ScriptedLane = {
  svc: InstanceType<typeof Service>;
  runner: InstanceType<typeof Runner>;
  child: ScriptedChild;
  request: SpawnRequest;
  sessionId: string;
  runId: string;
  root: string;
  events: Events;
  /** The stream events the runner has read, by kind. */
  read(kind: string): Record<string, unknown>[];
  /** The run journal's lines on disk — each with its own `time` and `data`. */
  journal(name: string): { time: string; data: Record<string, unknown> }[];
  close(): void;
};

/** One phase, ready: the lane the test speaks for. */
function onePhase() {
  return stubRepo({
    prefix: 'pc-scripted-lane-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
set -u
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo S ;;
  *) echo "unsupported stub mode: $mode" >&2; exit 2 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': '#!/usr/bin/env bash\necho "VALIDATE OK: demo"\n',
    }),
  });
}

/** Start plan `demo`'s phase 1 and hand back its lane once its session is open and has said `init`. */
export async function scriptedLane(): Promise<ScriptedLane> {
  const r = onePhase();
  const events: Events = [];
  const opened = deferred<{ child: ScriptedChild; request: SpawnRequest }>();
  const scheduler = new Scheduler({ max: 1, locks: () => [] });
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  let runner: InstanceType<typeof Runner> | null = null;
  const close = (): void => {
    try { runner?.close(); } catch { /* already closed */ }
    scheduler.close();
    svc.close();
    r.cleanup();
  };
  try {
    if (!svc.open(r.root).ok) throw new Error('the scratch root did not open');
    const spawn: SpawnFn = (request) => spawnVia(request, (req) => {
      const child = new ScriptedChild();
      opened.resolve({ child, request: req });
      return child as unknown as SessionChild;
    });
    runner = new Runner({
      scriptsDir: r.scripts, spawn, scheduler, maxParallel: 1,
      approvals: svc.approvals, origin: 'http://127.0.0.1:9',
      verificationText: () => '`true`',
      onEvent: (event: string, data: Record<string, unknown>) => { events.push({ event, data }); },
    } as never);
    (svc as unknown as { runners: Map<string, unknown> }).runners.set('demo', runner);
    await runner.start({ slug: 'demo', root: r.root, autonomy: 'keep-going' } as never);
    const { child, request } = await within('phase 1 never started its session', opened.promise);
    const runId = runner.current()!.id;
    const sessionId = request.sessionId ?? 'sess-scripted';
    child.say({ type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-opus-5-5', tools: [] });
    const live = runner;
    return {
      svc, runner: live, child, request, sessionId, runId, root: r.root, events,
      read: (kind) => events
        .filter((e) => e.event === 'run:stream' && e.data.kind === kind)
        .map((e) => e.data),
      journal: (name) => readFileSync(journalFile(r.root, 'demo', runId), 'utf8').split('\n').filter(Boolean)
        .map((line) => JSON.parse(line) as { event: string; time: string; data?: Record<string, unknown> })
        .filter((line) => line.event === name)
        .map((line) => ({ time: line.time, data: line.data ?? {} })),
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
