/**
 * An inbox only the test moves (steady-console phase 44, #691 #700).
 *
 * A booted console moves its own inbox for a while after `open()`, on clocks a
 * test does not hold: the session-inbox sweep decides every plan's mail and
 * drafts asynchronously and a decision can emit `inbox`; its ten-second clock
 * and its watcher re-visit ledgers; the account registry's refresh emits an
 * `accounts` frame — an inbox move — whenever its own reads answer; the turn
 * round, which any journal line wakes two seconds later, moves a person's due
 * steps and each move emits `human-step`; and a page read served the held build
 * owes one `inbox` tick when its rebuild lands. On a quiet machine all of it is
 * over within the fixed sleep the tests used to take ("past any tick the boot
 * scheduled"); under load any of it landed inside the window a test measured,
 * and its move was charged to what the test did.
 *
 * So a test that asserts what moves the inbox holds those clocks instead:
 * `holdBoot` before `open()`, `quietInbox` after it — the boot's decisions are
 * awaited, the clocks stopped, and every tick already owed has fired, each read
 * from the service's own state rather than slept past.
 */
import assert from 'node:assert/strict';

import { engineQueue } from '../../server/engine.ts';

/** The service's inbox clocks, as these helpers stop and read them. */
export type InboxClocks = {
  emitAccounts(): void;
  accountsEmitTimer: ReturnType<typeof setTimeout> | null;
  outcomeWatcher: { close(): void } | null;
  outcomeSweep: ReturnType<typeof setInterval> | null;
  outcomeTimers: Map<string, ReturnType<typeof setTimeout>>;
  inboxTimer: ReturnType<typeof setTimeout> | null;
  inboxLateTimer: ReturnType<typeof setTimeout> | null;
  inboxServedLast: boolean;
  inboxRevision: number;
  turnRound: { stop(): void; poke(event: string): void; running: Promise<unknown> | null } | null;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Before `open()`: every mail and draft decision the boot pass starts is kept,
 * to be awaited, and the account registry's refresh never emits.
 */
export function holdBoot(svc: object): { decisions: Promise<unknown>[] } {
  const clocks = svc as unknown as InboxClocks;
  const decisions: Promise<unknown>[] = [];
  if (clocks.accountsEmitTimer) clearTimeout(clocks.accountsEmitTimer);
  clocks.accountsEmitTimer = null;
  clocks.emitAccounts = () => {};
  return { decisions };
}

/**
 * Until every inbox tick already owed has fired — the debounced tick, the move
 * a source read a build did not wait for owes once it has landed
 * (`inboxAfter`), and the tick a page read that was served the held build owes
 * when its rebuild lands — read from the service's own state, never slept past.
 */
export async function ticksFired(svc: object, what: string): Promise<void> {
  const clocks = svc as unknown as InboxClocks;
  const giveUp = Date.now() + 10_000;
  while (clocks.inboxTimer !== null || clocks.inboxLateTimer !== null || clocks.inboxServedLast) {
    assert.ok(Date.now() < giveUp, `${what}: an owed inbox tick never fired`);
    await sleep(20);
  }
}

/**
 * After `open()`: the sweep's clock and watcher stop, the turn round's clock
 * stops and no journal line wakes it, the boot pass's decisions and any round
 * already running settle, and every tick they owed has fired. From here only
 * the test moves the inbox.
 */
export async function quietInbox(svc: object, held: { decisions: Promise<unknown>[] }): Promise<void> {
  const clocks = svc as unknown as InboxClocks;
  clocks.outcomeWatcher?.close();
  clocks.outcomeWatcher = null;
  if (clocks.outcomeSweep) clearInterval(clocks.outcomeSweep);
  clocks.outcomeSweep = null;
  for (const timer of clocks.outcomeTimers.values()) clearTimeout(timer);
  clocks.outcomeTimers.clear();
  const round = clocks.turnRound;
  if (round) {
    round.stop();
    round.poke = () => {};
  }
  await Promise.allSettled([...held.decisions, round?.running ?? null]);
  await ticksFired(svc, 'the boot');
}

/**
 * Until every engine read the builds so far started has landed — a board a
 * build did not wait for moves the inbox when it lands (#681), and under load
 * the engine is slower than the build's source wait — and the moves and ticks
 * those landings owed have fired.
 */
export async function buildsLanded(svc: object, what: string): Promise<void> {
  const giveUp = Date.now() + 30_000;
  for (;;) {
    const pool = engineQueue();
    if (pool.active === 0 && pool.queued === 0) break;
    assert.ok(Date.now() < giveUp, `${what}: engine reads still in flight`);
    await sleep(20);
  }
  // The landings' own reactions run before any timer does.
  await sleep(20);
  await ticksFired(svc, what);
}
