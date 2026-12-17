/**
 * Your turn and the inbox never wait on the engine, and a page's read never
 * waits on a slow rebuild (#681).
 *
 * `GET /api/turn` took 74.7 s on the hub one hundred seconds after a restart,
 * with the event loop free: the inbox build awaited `board()` and `qaMode()`
 * — a `phase-graph.sh` run each — for every one of its 213 plans before it
 * answered. Every later build waited again whenever a session wrote a handoff
 * (one plan's revision moved, one engine read, 2–10 s on a busy machine), and
 * on whichever other source was slow that minute.
 *
 *   IS-1  the first Your turn after a restart is built on the boards the last
 *         process left on disk: it answers in well under 2 s while every
 *         engine read is still running, shows the items the warm console
 *         showed, and one `inbox` tick follows when the reads land;
 *   IS-2  a warm console whose plan just moved: Your turn answers in well
 *         under 2 s with a 3 s engine, the page is told when the board lands,
 *         and the read after that is built on this revision's board;
 *   IS-3  a page's read is answered from the LAST build when a rebuild is slow
 *         for any reason (here: the accounts list), and is told when it lands;
 *         a press reads the real build, and waits for it;
 *   IS-4  a stored run is never resolved against a board that has not landed;
 *   IS-5  what the console last knew, it knew about the root it had open: a
 *         console that opens ANOTHER root answers a page from that root's own
 *         build, never from the last one, and forgets the boards it held —
 *         while opening the same root again keeps them.
 */
import './state-sandbox.ts';

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { engineQueue, invalidate } from '../server/engine.ts';
import { INBOX_SOON_MS, INBOX_SOURCE_WAIT_MS, Service } from '../server/service.ts';
import { buildEstate } from './fixtures/estate.ts';
import { buildsLanded, holdBoot, quietInbox } from './fixtures/quiet-inbox.ts';

process.env.PHASE_CONSOLE_LOG = '';

/** "Well under 2 s" — the supervisor's bound for `GET /api/turn`, with room for a loaded machine. */
const ANSWER_BUDGET_MS = 1_500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: () => boolean, ms: number, label: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!what()) {
    if (Date.now() > deadline) assert.fail(`${label} — not within ${ms} ms`);
    await sleep(25);
  }
}

/** A small estate whose stub engine sleeps for as many seconds as `<scripts>/slow` says. */
function estateWithSlowEngine(opts: { openSteps?: number } = {}) {
  const estate = buildEstate({
    plans: 14, closed: 6, phases: [4, 8],
    runs: { finished: 6, stopped: 2, waiting: 1 }, runBytes: [4_000, 20_000],
    issueLedgers: 4, rulingLedgers: 2, mailboxes: 2, humanStepsBytes: 20_000, openSteps: opts.openSteps ?? 3, handledRows: 12,
  });
  const script = join(estate.scriptsDir, 'phase-graph.sh');
  const text = readFileSync(script, 'utf8');
  const marker = 'slug="$1"; shift';
  assert.ok(text.includes(marker), 'the stub engine has the line the sleep goes before');
  writeFileSync(script, text.replace(marker, `if [ -f "$here/slow" ]; then sleep "$(cat "$here/slow")"; fi\n${marker}`), { mode: 0o755 });
  const slowFile = join(estate.scriptsDir, 'slow');
  return {
    ...estate,
    /** Every engine read takes this many seconds from now on; `null` is instant again. */
    slow: (seconds: number | null) => {
      if (seconds === null) rmSync(slowFile, { force: true });
      else writeFileSync(slowFile, `${seconds}\n`);
    },
  };
}

/**
 * Remove a test's estate only once nothing reads it. After-hooks run in the
 * order they were registered, and each test here registered its estate's
 * removal before its service's close — so the estate was removed under a live
 * service, a read a late build started wrote its `calls.log` into the walk,
 * and the removal failed ENOTEMPTY (IS-4, 2 of 60 copies under the stress
 * runner, steady-console phase 44). This is the one hook, and it runs in
 * order: every service the test hands to `own` closed, the engine's queue
 * drained, then the estate.
 */
function lastly(t: TestContext, cleanup: () => void): (svc: Service) => Service {
  const owned: Service[] = [];
  t.after(async () => {
    for (const svc of owned) svc.close();
    const giveUp = Date.now() + 30_000;
    for (;;) {
      const queue = engineQueue();
      if ((queue.active === 0 && queue.queued === 0) || Date.now() > giveUp) break;
      await sleep(20);
    }
    cleanup();
  });
  return (svc) => { owned.push(svc); return svc; };
}

function boot(estate: { root: string; scriptsDir: string }, before?: (svc: Service) => void): Service {
  invalidate();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, converge: false,
    scriptsDir: estate.scriptsDir, logFile: null,
  } as never);
  svc.push.announce = () => null;
  before?.(svc);
  assert.equal(svc.open(estate.root).ok, true);
  return svc;
}

/**
 * Every item Your turn shows, by id, sorted — what "the same list" means.
 * Whichever group it stands in: the estate's steps carry a check the console
 * runs by itself, so one may move from *Do now* to *Done* while a test reads.
 */
function itemsOf(turn: Awaited<ReturnType<Service['turnAnswer']>>): string[] {
  return Object.values(turn.groups).flat().map((item) => item.item).sort();
}

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await work();
  return { value, ms: performance.now() - started };
}

/** The `inbox` ticks a service has sent. */
function inboxTicks(svc: Service): { count: () => number } {
  let seen = 0;
  svc.onEvent((event) => { if (event === 'inbox') seen += 1; });
  return { count: () => seen };
}

test('IS-1 (#681): the first Your turn after a restart answers from the boards the last process left — under 2 s, with every engine read still running', async (t) => {
  const estate = estateWithSlowEngine();
  const own = lastly(t, () => estate.cleanup());

  // The console as it was: every board read, and left on disk.
  const before = boot(estate);
  const warm = await before.turnAnswer();
  await before.attention(true);
  const shown = itemsOf(warm);
  assert.ok(shown.length > 0, 'the estate raises something for a person');
  before.close();

  // The restart, on a machine where every engine read takes four seconds.
  estate.slow(4);
  estate.resetEngineCalls();
  const svc = boot(estate);
  own(svc);
  const ticks = inboxTicks(svc);

  const first = await timed(() => svc.turnAnswer({ soon: true }));
  console.log(`# IS-1 the first Your turn after the restart: ${first.ms.toFixed(0)} ms (engine reads take 4,000 ms each)`);
  assert.ok(first.ms < ANSWER_BUDGET_MS, `Your turn answered in ${first.ms.toFixed(0)} ms — it waited on the engine`);
  assert.deepEqual(itemsOf(first.value), shown, 'and it shows what the console showed before the restart');

  // The inbox itself, the page's other read, is the same build.
  const inbox = await timed(() => svc.attentionEntity(true, { soon: true }));
  assert.ok(inbox.ms < ANSWER_BUDGET_MS, `the inbox answered in ${inbox.ms.toFixed(0)} ms`);

  // The reads finish behind the build, and the page is told.
  const told = ticks.count();
  await until(() => ticks.count() > told, 60_000, 'an inbox tick when the engine reads land');
  estate.slow(null);
  const after = await svc.turnAnswer({ soon: true });
  assert.deepEqual(itemsOf(after), shown, 'the list built on the landed boards is the list that was shown');
});

test('IS-2 (#681): a plan moves under a warm console — Your turn answers in under 2 s with a 3 s engine, and the page is told when the board lands', async (t) => {
  const estate = estateWithSlowEngine();
  const own = lastly(t, () => estate.cleanup());
  const svc = boot(estate);
  own(svc);
  const warm = await svc.turnAnswer();
  await svc.attention(true);
  const shown = itemsOf(warm);
  const ticks = inboxTicks(svc);

  // A session writes to an open plan: its revision moves, its board must be read again.
  estate.slow(3);
  const slug = estate.open[0]!;
  appendFileSync(join(estate.root, 'docs', 'plans', `${slug}.md`), '\n<!-- a session wrote here -->\n');
  (svc as unknown as { reread(slug: string): void }).reread(slug);
  estate.resetEngineCalls();

  const page = await timed(() => svc.turnAnswer({ soon: true }));
  console.log(`# IS-2 Your turn after one plan moved: ${page.ms.toFixed(0)} ms (the engine read takes 3,000 ms)`);
  assert.ok(page.ms < ANSWER_BUDGET_MS, `Your turn answered in ${page.ms.toFixed(0)} ms — it waited on the engine`);
  assert.deepEqual(itemsOf(page.value), shown, 'the plan\'s rows are the ones its last board gave, not gone');
  // Behind the answer, so it is waited for: under load the read's subprocess
  // writes the stub's record a moment after the page was answered (#691).
  await until(() => estate.engineCalls().some((call) => call.includes(slug) && call.includes('--memory-block')),
    30_000, 'and the board IS being read, behind the answer');

  // A press reads the same build: the build no longer waits on the engine at all.
  const press = await timed(() => svc.turnAnswer());
  assert.ok(press.ms < ANSWER_BUDGET_MS, `a press's read answered in ${press.ms.toFixed(0)} ms`);

  const told = ticks.count();
  await until(() => ticks.count() > told, 30_000, 'an inbox tick when the board lands');
  estate.slow(null);
  const settled = await timed(() => svc.turnAnswer({ soon: true }));
  assert.ok(settled.ms < ANSWER_BUDGET_MS);
  assert.deepEqual(itemsOf(settled.value), shown);
});

test('IS-3 (#681, #652): a page is answered from the last build while a rebuild is slow, and told when it lands; a press waits for the real one', async (t) => {
  // No open steps: nothing but this test moves this inbox.
  const estate = estateWithSlowEngine({ openSteps: 0 });
  const own = lastly(t, () => estate.cleanup());
  // …nor anything the boot left running (#691): its decisions are awaited, its
  // clocks and the account registry's refresh stopped, and every tick it owed
  // has fired, read from the service's state rather than slept past. Under load
  // one of them moved the revision after the rebuild below had landed, and the
  // read that should have been served the landed build waited for another.
  let booting: ReturnType<typeof holdBoot> = { decisions: [] };
  const svc = boot(estate, (opening) => { booting = holdBoot(opening); });
  own(svc);
  svc.authStatus = async () => ({ loggedIn: true, checkedAt: '2026-12-10T00:00:00.000Z' });
  await quietInbox(svc, booting);
  await svc.attention(true);
  // …and every board read the first build started has landed, with the move it
  // owed made: a late board moves the inbox when it lands (#681).
  await buildsLanded(svc, 'the first build');
  const held = await svc.attention(true);
  await buildsLanded(svc, 'the held build');
  // Every inbox build, counted at its one builder.
  let built = 0;
  const builder = svc as unknown as { buildAttention(all: boolean): Promise<unknown> };
  const build = builder.buildAttention.bind(svc);
  builder.buildAttention = (all) => { built += 1; return build(all); };
  // The tick a landed rebuild sends its waiting pages — counted at its one
  // sender, since other sources tick this stream too.
  let tells = 0;
  const teller = svc as unknown as { tellInbox(): void };
  const tell = teller.tellInbox.bind(svc);
  teller.tellInbox = () => { tells += 1; tell(); };

  // Any source can be the slow one. Here the accounts list takes 2.5 s, once.
  const SLOW_MS = 2_500;
  let slow = true;
  let slowReads = 0;
  const accounts = svc.listAccounts.bind(svc);
  svc.listAccounts = async () => {
    if (slow) { await sleep(SLOW_MS); slowReads += 1; }
    return accounts();
  };
  const move = (): void => { (svc as unknown as { inboxRevision: number }).inboxRevision += 1; };

  move();
  const page = await timed(() => svc.attention(true, { soon: true }));
  console.log(`# IS-3 a page's read during a ${SLOW_MS} ms rebuild: ${page.ms.toFixed(0)} ms (waits ${INBOX_SOON_MS} ms, sources ${INBOX_SOURCE_WAIT_MS} ms)`);
  assert.ok(page.ms < ANSWER_BUDGET_MS, `the page was answered in ${page.ms.toFixed(0)} ms`);
  assert.equal(page.value, held, 'with the build it was already showing');

  // A second page read while the same rebuild runs joins it — no second build, the same answer.
  const again = await timed(() => svc.attention(true, { soon: true }));
  assert.ok(again.ms < ANSWER_BUDGET_MS);
  assert.equal(again.value, held);
  assert.equal(tells, 0, 'nothing is said while the rebuild runs');

  // The rebuild lands: ONE tick, which moves no revision — the next read is the rebuild itself, at once.
  await until(() => slowReads > 0 && tells > 0, 15_000, 'an inbox tick when the rebuild lands');
  assert.equal(slowReads, 1, 'two page reads cost one rebuild');
  assert.equal(tells, 1, 'and the two pages were told once');
  slow = false;
  // Served as it stands: the read starts no build and so waits for none — by
  // the build counter, not by a wall clock a loaded machine stretches.
  const builtBefore = built;
  const fresh = await timed(() => svc.attention(true, { soon: true }));
  console.log(`# IS-3 the read after the rebuild landed: ${fresh.ms.toFixed(0)} ms, ${built - builtBefore} builds`);
  assert.equal(built - builtBefore, 0, 'the landed build is served as it stands — no build started for it');
  assert.notEqual(fresh.value, held, 'and it is the new build');

  // A press never takes the last build: it waits for the one it would act on.
  slow = true;
  move();
  const press = await timed(() => svc.attention(true));
  assert.ok(press.ms >= SLOW_MS - 100, `a press waited for the real build (${press.ms.toFixed(0)} ms)`);
  slow = false;
});

test('IS-4 (#681): a stored run is never resolved against a board that has not landed', async (t) => {
  const estate = estateWithSlowEngine();
  const own = lastly(t, () => estate.cleanup());
  const before = boot(estate);
  await before.attention(true);
  before.close();

  estate.slow(3);
  const svc = boot(estate);
  own(svc);
  let resolvedWith: (string | null)[] = [];
  const service = svc as unknown as {
    resolveAgainstBoard(runs: unknown[], boardOf?: (slug: string) => Promise<unknown>): Promise<unknown[]>;
  };
  const resolve = service.resolveAgainstBoard.bind(svc);
  service.resolveAgainstBoard = async (runs, boardOf) => resolve(runs, boardOf && (async (slug: string) => {
    const board = await boardOf(slug);
    resolvedWith.push(board === null ? null : slug);
    return board;
  }));

  const cold = await timed(() => svc.attention(true, { soon: true }));
  assert.ok(cold.ms < ANSWER_BUDGET_MS, `the build answered in ${cold.ms.toFixed(0)} ms`);
  assert.ok(resolvedWith.length > 0, 'the build asked for boards to resolve its stored runs against');
  assert.deepEqual(resolvedWith.filter((slug) => slug !== null), [],
    'and resolved against none: every board was still being read, and a board from before the restart closes nothing');

  // Once a board has landed, a build resolves against it.
  estate.slow(null);
  const deadline = Date.now() + 60_000;
  for (;;) {
    resolvedWith = [];
    await svc.attention(true);
    if (resolvedWith.some((slug) => slug !== null)) break;
    if (Date.now() > deadline) assert.fail(`no landed board resolved a run within 60 s: ${JSON.stringify(resolvedWith)}`);
    await sleep(250);
    (svc as unknown as { inboxRevision: number }).inboxRevision += 1;
  }
});

test('IS-5 (#681): a console that opens another root answers from that root\'s own build, never the last root\'s', async (t) => {
  const first = estateWithSlowEngine({ openSteps: 0 });
  const second = estateWithSlowEngine({ openSteps: 0 });
  const own = lastly(t, () => { first.cleanup(); second.cleanup(); });
  const svc = boot(first);
  own(svc);
  svc.authStatus = async () => ({ loggedIn: true, checkedAt: '2026-12-10T00:00:00.000Z' });
  const known = svc as unknown as { goodBoards: Map<string, unknown> };
  await svc.attention(true);
  const held = await svc.attention(true);
  assert.ok(known.goodBoards.size > 0, 'the first root\'s boards are known');

  // The same root opened again: what was known about it still is.
  assert.equal(svc.open(first.root).ok, true);
  assert.ok(known.goodBoards.size > 0, 'opening the same root again forgets nothing');
  const again = await svc.attention(true);

  // Another root — whose plans share every slug with the first — and a rebuild slow enough to tempt.
  const SLOW_MS = 1_500;
  let slow = true;
  const accounts = svc.listAccounts.bind(svc);
  svc.listAccounts = async () => { if (slow) await sleep(SLOW_MS); return accounts(); };
  assert.equal(svc.open(second.root).ok, true);
  assert.equal(known.goodBoards.size, 0, 'the other root\'s boards are not known about this one');
  const page = await timed(() => svc.attention(true, { soon: true }));
  slow = false;
  assert.ok(page.ms >= SLOW_MS - 100, `the page waited for this root's own build (${page.ms.toFixed(0)} ms)`);
  assert.notEqual(page.value, held, 'and was never handed the last root\'s build');
  assert.notEqual(page.value, again);
});
