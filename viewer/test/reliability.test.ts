/**
 * Reliability: the console has to outlive its own faults.
 *
 * These cover the paths that used to end the process — a watcher error with no
 * listener, a watch that silently stops delivering — plus the exit record that
 * tells you which one happened. They use a real temporary directory and real
 * `fs.watch`, because the bugs being guarded against live in the interaction
 * with the platform, not in our own logic.
 */

// The heartbeat interval is read at module load, so it has to be shortened
// before `watch.ts` is imported. That forces the dynamic import below.
process.env.PHASE_CONSOLE_HEARTBEAT_MS = '250';

import '../e2e/fixture/steady-load.mjs';
import './signed-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Sandbox BOTH homes before anything under ../server resolves them — the
// belt in shared/instances.mjs throws on a test reaching the real dirs.
process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), 'pc-sbx-'));
process.env.XDG_CONFIG_HOME = join(process.env.XDG_STATE_HOME, 'config');

const { DocsWatcher, isWatchNoise } = await import('../server/watch.ts');
const { configureLog, log, recent, consoleDetached } = await import('../server/log.ts');
const { degradedState, clearDegraded, markDegraded, hasShutdownWork, onShutdown, runShutdownHandlers } = await import('../server/lifecycle.ts');

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait for a condition rather than a fixed sleep — filesystem timing varies. */
async function until(predicate: () => boolean, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await wait(25);
  }
  return predicate();
}

function scratch(): { root: string; plans: string; handoffs: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'pc-reliability-'));
  const plans = join(root, 'docs', 'plans');
  const handoffs = join(root, 'docs', 'handoffs');
  mkdirSync(plans, { recursive: true });
  mkdirSync(handoffs, { recursive: true });
  return { root, plans, handoffs, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}const { handleApi } = await import('../server/api/routes.ts');



test('a file change reaches the handler', async () => {
  const dir = scratch();
  const seen: string[][] = [];
  const watcher = new DocsWatcher((paths) => seen.push(paths));
  watcher.start([dir.plans, dir.handoffs]);

  try {
    assert.equal(watcher.healthy(), true, 'watchers should be armed after start');
    writeFileSync(join(dir.plans, 'demo.md'), '# demo\n');
    // What the platform actually promises is that the change is reported, not
    // that it is reported by filename: on a coalesced FSEvents batch macOS
    // gives no filename and the watcher reports the directory instead. Asserting
    // on "demo.md" asserted a guarantee that does not exist, and failed roughly
    // one run in three. The service only needs to know which tree moved.
    // 20s, not the 5s default, for the same reason as the re-arm delivery check
    // below: this waits on the OS, and under a full parallel suite FSEvents has
    // been measured well past five seconds. The comment above records one flake
    // already fixed in this assertion; the budget was the other half of it.
    const arrived = await until(() => seen.flat().some((p) => p.startsWith(dir.plans)), 20_000);
    assert.ok(arrived, `the handler should report the plans tree; got ${JSON.stringify(seen.flat())}`);
  } finally {
    watcher.stop();
    dir.cleanup();
  }
});

test('a watcher error is survived and re-armed, not thrown', async () => {
  const dir = scratch();
  clearDegraded('watcher');
  const seen: string[] = [];
  const watcher = new DocsWatcher((paths) => seen.push(...paths));
  watcher.start([dir.plans]);

  try {
    // An 'error' on an FSWatcher with no listener is an uncaught exception —
    // the exact path that used to take the process down.
    const inner = (watcher as unknown as { watchers: { watcher: { emit: (e: string, x: unknown) => void } }[] }).watchers;
    assert.equal(inner.length, 1);
    inner[0].watcher.emit('error', new Error('simulated FSEvents failure'));

    assert.equal(degradedState().healthy, false, 'the fault should be recorded as degraded');
    assert.ok(watcher.status().failures >= 1);
    // The failed watch must be dropped, or health reports a lie and the test
    // below would pass without any re-arm having happened.
    assert.equal(watcher.healthy(), false, 'a failed watch must not still count as healthy');
    assert.equal(watcher.status().watching, 0);

    // Backoff starts at 1s; the watcher should come back on its own.
    assert.ok(await until(() => watcher.healthy() && watcher.status().watching === 1, 8_000),
      're-arm should restore the watch without intervention');
    assert.equal(degradedState().healthy, true, 'recovery should clear the degraded badge');

    // And the rebuilt watch must actually deliver, not merely exist.
    //
    // Given a budget of its own rather than the 5s default: this waits on the
    // OPERATING SYSTEM to deliver a filesystem event, and under a full parallel
    // suite — dozens of temp directories, several spawned consoles — FSEvents
    // has been measured well past five seconds. That produced the whole test
    // failing at ~6s (1s of re-arm plus the 5s default), on this assertion,
    // intermittently and only under load. The re-arm assertion above already
    // takes 8s explicitly for the same reason; this one silently did not.
    //
    // Not a product weakness being papered over: the watcher's answer to a
    // watch that has stopped delivering is the deaf-heartbeat rebuild, and that
    // is what the very next test covers.
    //
    // 🔴 The stimulus REPEATS, and that is the fix — not a bigger number. This
    // wrote the file ONCE and then waited, so it was not measuring how long the
    // event takes: `fs.watch` on macOS has a window after it returns in which
    // events are simply LOST, and no ceiling recovers one. Raising 5s to 20s
    // moved the failure to 21s; raising it to 60s moved it to 61s, which is how
    // the mechanism gave itself away. The claim was always "the re-armed watch
    // DELIVERS EVENTS", never "it delivered the one event I wrote at exactly
    // this instant" — so the write is retried until one lands. A watch that
    // never delivers still fails, now in 20s and for the right reason.
    seen.length = 0;
    const target = join(dir.plans, 'after-rearm.md');
    let delivered = false;
    const deadline = Date.now() + 20_000;
    while (!delivered && Date.now() < deadline) {
      writeFileSync(target, `# ${Date.now()}\n`);
      delivered = await until(() => seen.some((p) => p.includes('after-rearm.md')), 500);
    }
    assert.ok(delivered, 'the re-armed watch should deliver events');
  } finally {
    watcher.stop();
    clearDegraded('watcher');
    dir.cleanup();
  }
});

test('a watch that goes deaf is detected by the heartbeat and rebuilt', async () => {
  const dir = scratch();
  clearDegraded('watcher');
  let handlerCalls = 0;
  const watcher = new DocsWatcher(() => { handlerCalls++; });
  watcher.start([dir.handoffs]);

  try {
    // Simulate the macOS failure mode: the watch stops delivering, but nothing
    // errors and the object still looks alive. Closing behind its back is the
    // closest faithful reproduction.
    const inner = (watcher as unknown as { watchers: { watcher: { close: () => void } }[] }).watchers;
    assert.ok(inner.length > 0, 'precondition: something is being watched');
    for (const entry of inner) entry.watcher.close();

    const before = handlerCalls;
    mkdirSync(join(dir.handoffs, 'some-plan'), { recursive: true });
    writeFileSync(join(dir.handoffs, 'some-plan', 'phase-01-x.md'), '---\nstatus: complete\n---\n');

    // The heartbeat (250ms here) should notice the tree moved with no event.
    assert.ok(await until(() => handlerCalls > before, 5_000),
      'the heartbeat should force a re-read after a deaf watch');
    assert.ok(await until(() => watcher.healthy(), 5_000), 'the watch should be rebuilt');
  } finally {
    watcher.stop();
    clearDegraded('watcher');
    dir.cleanup();
  }
});

test('a folder missing at start is pending — healthy, not expected — and armed the beat it appears (steady-console phase 7, #556)', async () => {
  const dir = scratch();
  rmSync(dir.handoffs, { recursive: true, force: true });
  clearDegraded('watcher');
  const seen: string[][] = [];
  const watcher = new DocsWatcher((paths) => seen.push(paths));
  watcher.start([dir.plans, dir.handoffs]);
  try {
    assert.deepEqual(
      { ...watcher.status(), failures: 0 },
      { healthy: true, watching: 1, expected: 1, failures: 0, pending: 1 },
      'the missing folder waits; it is neither degraded nor counted',
    );
    assert.equal(degradedState().recent.some((entry) => entry.kind === 'watcher'), false, 'nothing is degraded');

    mkdirSync(join(dir.handoffs, 'demo'), { recursive: true });
    writeFileSync(join(dir.handoffs, 'demo', 'phase-01-x.md'), '---\nstatus: complete\n---\n');
    assert.ok(await until(() => watcher.status().pending === 0, 5_000), 'the heartbeat arms it');
    assert.deepEqual({ ...watcher.status(), failures: 0 }, { healthy: true, watching: 2, expected: 2, failures: 0, pending: 0 });
    assert.ok(seen.some((paths) => paths.includes(dir.handoffs)), 'and reads the tree again, the new folder with it');
    assert.ok(recent(100).some((entry) => entry.event === 'watcher.armed' && entry.data?.dir === dir.handoffs), 'watcher.armed names it');

    // Armed means delivering: a later write is an event like any other.
    const before = seen.length;
    writeFileSync(join(dir.handoffs, 'demo', 'phase-02-y.md'), '---\nstatus: in-progress\n---\n');
    assert.ok(await until(() => seen.length > before, 5_000), 'a write into the armed folder reaches the handler');
  } finally {
    watcher.stop();
    clearDegraded('watcher');
    dir.cleanup();
  }
});

test('stopping is idempotent and leaves nothing armed', () => {
  const dir = scratch();
  const watcher = new DocsWatcher(() => {});
  watcher.start([dir.plans]);
  watcher.stop();
  watcher.stop();
  assert.equal(watcher.healthy(), false);
  assert.equal(watcher.status().watching, 0);
  dir.cleanup();
});

/*
 * TF-1/TF-2 (2026-10-05, engine queue 588) — a save's scratch name is noise.
 *
 * Every writer of the docs tree saves through a scratch name and a rename, and
 * the rule dropped only a name ENDING in `.tmp`. A plans-directory scratch name
 * maps to no slug, so each save rescanned every plan and forgot all their
 * cached answers: 588 engine reads queued on the live console.
 */
test('TF-1: an atomic-write scratch name is watch noise; the real name it becomes is not', () => {
  // Relative to the watched directory, exactly as `fs.watch` reports them.
  for (const name of [
    'ai-builder-v8.md.tmp.2831.842a2de19a90', // Claude Code: <file>.tmp.<pid>.<hex>
    'demo.md.tmp.123.abc',
    'demo/x.md.draft.9', // new-handoff.sh: <file>.draft.$$
    'demo/test-status.md.tmp.4242', // qa-record.sh: <file>.tmp.$$
    'demo/.locks/phase-26.lock.tmp.4242', // phase-lock.sh, inside .locks/
    'demo.md.tmp', '.DS_Store', 'demo/.x.md.swp', 'demo.md~', // the rules that were already there
  ]) {
    assert.equal(isWatchNoise(name), true, `${name} is a scratch name — it must never reach the store`);
  }
  for (const name of [
    'ai-builder-v8.md', 'demo/phase-07-ship.md', 'demo/test-status.md',
    'demo/.locks/phase-26.lock', 'demo/.locks', 'demo',
    'release.draft.md', // a plan may be called `release.draft`: a name ending `.md` is a document's own
  ]) {
    assert.equal(isWatchNoise(name), false, `${name} is a real change — dropping it would freeze the board`);
  }
});

test('TF-2: a save through a scratch name reaches the handler as the real name, never the scratch one', async () => {
  const dir = scratch();
  const seen: string[] = [];
  const watcher = new DocsWatcher((paths) => seen.push(...paths));
  watcher.start([dir.plans, dir.handoffs]);
  try {
    mkdirSync(join(dir.handoffs, 'demo'), { recursive: true });
    const plan = join(dir.plans, 'demo.md');
    const handoff = join(dir.handoffs, 'demo', 'phase-01-x.md');
    // The stimulus repeats, as in the re-arm test: `fs.watch` on macOS can lose
    // an event in the window after it returns, and no wait recovers one.
    let delivered = false;
    const deadline = Date.now() + 20_000;
    for (let n = 1; !delivered && Date.now() < deadline; n++) {
      writeFileSync(`${plan}.tmp.${n}.842a2de19a90`, `# demo ${n}\n`);
      renameSync(`${plan}.tmp.${n}.842a2de19a90`, plan);
      writeFileSync(`${handoff}.draft.${n}`, `---\nstatus: complete\n---\n${n}\n`);
      renameSync(`${handoff}.draft.${n}`, handoff);
      delivered = await until(() => seen.includes(plan) && seen.includes(handoff), 500);
    }
    assert.ok(delivered, `the renames must still reach the handler; got ${JSON.stringify(seen)}`);
    // Past the debounce, so anything else those writes produced has arrived too.
    await wait(400);
    assert.deepEqual(seen.filter((p) => /\.(?:tmp|draft)\.[^/]+$/.test(p)), [],
      'a scratch name reached the handler — each one is a full rescan that forgets every plan');
  } finally {
    watcher.stop();
    dir.cleanup();
  }
});

test('the log records structured entries and unwraps errors', () => {
  const dir = scratch();
  const file = join(dir.root, 'console.log');
  configureLog(file);

  log.info('unit.test', { a: 1 });
  log.error('unit.failure', { error: new Error('boom') });

  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].event, 'unit.test');
  assert.equal(lines[0].data.a, 1);
  assert.equal(lines[1].level, 'error');
  // An Error survives JSON.stringify as `{}` unless it is unwrapped first.
  assert.equal(lines[1].data.error.message, 'boom');
  assert.ok(lines[1].data.error.stack.includes('Error'));

  assert.ok(recent(10).some((e) => e.event === 'unit.failure'));

  configureLog(null);
  dir.cleanup();
});

test('shutdown handlers all run, and one that hangs cannot block the rest', async () => {
  const order: string[] = [];
  onShutdown('fast', () => { order.push('fast'); });
  onShutdown('async', async () => { await wait(10); order.push('async'); });
  onShutdown('hung', () => new Promise<void>(() => { /* never resolves */ }));

  const started = Date.now();
  await runShutdownHandlers(200);
  const elapsed = Date.now() - started;

  assert.ok(order.includes('fast') && order.includes('async'), 'well-behaved handlers must complete');
  assert.ok(elapsed < 2_000, `a hung handler must not extend shutdown (took ${elapsed}ms)`);

  // The registry is drained, so a second shutdown is a no-op rather than a repeat.
  await runShutdownHandlers(50);
  assert.equal(order.filter((o) => o === 'fast').length, 1);
});

test('a flush-only shutdown handler still runs, but does not make the console busy (9.3.0)', async () => {
  // The OpenTelemetry receiver is made at boot since 9.3.0 (#749) and flushes its held rows on the
  // way out. Counted as busy work, it read as "a run is checkpointing" and refused every Restart.
  const order: string[] = [];
  onShutdown('flush-only', () => { order.push('flush-only'); }, { busy: false });
  assert.equal(hasShutdownWork(), false, 'a flush-only handler is not work a restart must wait for');
  onShutdown('busy', () => { order.push('busy'); });
  assert.equal(hasShutdownWork(), true, 'a driving runner\'s checkpoint still is');
  await runShutdownHandlers(200);
  assert.deepEqual(order.sort(), ['busy', 'flush-only'], 'the drain runs both');
  assert.equal(hasShutdownWork(), false);
  // Re-registered as busy under the same name, it counts again: the flag is the latest call's.
  onShutdown('flush-only', () => {}, { busy: false });
  onShutdown('flush-only', () => {});
  assert.equal(hasShutdownWork(), true);
  await runShutdownHandlers(50);
});

/* ------------------------------------------------------------------ *
 * SSE — the client that is already gone
 * ------------------------------------------------------------------ */



/**
 * A browser can vanish between the response header and the first write — a
 * closed laptop, a killed tab, a reload landing mid-handshake. The stream then
 * retires itself on that very first write, which used to reach the interval
 * timer and the listener handle before either existed. That is a ReferenceError
 * thrown from the one handler whose entire job is surviving dead clients.
 */
test('an SSE client that dies before the first write does not throw', async () => {
  let unsubscribed = false;
  const service = {
    generation: 1,
    eventCursor: 7,
    eventsSince: () => [{ id: 8, event: 'changed', data: {} }],
    onEvent: () => () => { unsubscribed = true; },
  };

  const res = {
    // Already finished: every send() call takes the retire-immediately path.
    writableEnded: true,
    destroyed: false,
    writeHead() { return this; },
    write() { throw new Error('write after end'); },
    end() {},
    on() { return this; },
  };
  const req = { headers: { 'last-event-id': '7' }, on() { return this; } };

  const handled = await handleApi(
    { service } as never,
    req as never,
    res as never,
    new URL('http://127.0.0.1/events'),
  );

  assert.equal(handled, true, 'the route still owns the request');
  assert.equal(unsubscribed, true, 'the listener must be released, not leaked');
});

/* ------------------------------------------------------------------ *
 * The terminal that went away
 * ------------------------------------------------------------------ */

test('a fault that repeats is recorded once, not forever', async () => {
  // The shape that took a live console down: the terminal owning the process
  // was closed, macOS revoked the tty, every stderr write then failed
  // asynchronously — past the try/catch around it — and the crash handler
  // reported that by writing to stderr. Six identical degradations in one
  // second, a server still answering /api/state but hanging on every static
  // file, and a blank page with nothing anywhere to explain it.
  clearDegraded('storm');
  const boom = new Error('write EIO');
  for (let i = 0; i < 50; i++) markDegraded('storm', boom);

  const recorded = degradedState().recent.filter((d) => d.kind === 'storm');
  assert.equal(recorded.length, 1, `50 identical faults must collapse to one, got ${recorded.length}`);

  // A genuinely new fault still gets through.
  markDegraded('storm', new Error('something else'));
  assert.equal(degradedState().recent.filter((d) => d.kind === 'storm').length, 2);
  clearDegraded('storm');
});

test('logging survives a stderr that has stopped accepting writes', () => {
  // Not a hypothetical: this is what a revoked tty does. The write throws on
  // the stream rather than from the call, so a try/catch at the call site never
  // sees it and the process dies of its own logging.
  assert.equal(typeof consoleDetached(), 'boolean');
  assert.doesNotThrow(() => {
    process.stderr.emit('error', Object.assign(new Error('write EIO'), { code: 'EIO' }));
  });
  assert.equal(consoleDetached(), true, 'the stream error must be noticed, not just survived');
  assert.doesNotThrow(() => log.error('after-detach', { note: 'must not throw' }));
});
