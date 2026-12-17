/**
 * The inbox prefix's request rate (steady-console phase 7, #652): an event marks
 * the queries stale at once and refetches the active ones once per window, one
 * in flight, never aborted, with a back-off for slow answers.
 *
 * Phase 43 (#652 items 5 and 6):
 *   RF-1  fifty ticks naming the revision the page already holds make zero
 *         requests and mark nothing; a tick with a new revision makes exactly one;
 *   RF-2  every read carries the page's name, an answer's revision reaches the
 *         gate, a refetch sends the held ETag and a 304 hands back the held body;
 *   RF-3  a 429 is waited out — the read asks again after its Retry-After, and
 *         the gate starts no refetch before it.
 */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEffect, __resetStreamForTests } from './live';
import { gateClock, markAndSchedule, noteAnswerRev, noteRetryAfter } from './refetch-gate';
import { __resetHttpForTests, request, setPageClient } from './http';
import { keys } from './keys';

let client: QueryClient;
let calls: number;
let live = 0;
let overlap: number;
/** How long the next answer takes, in fake milliseconds. */
let answerMs = 10;

async function mount(): Promise<void> {
  const { QueryObserver } = await import('@tanstack/react-query');
  const o = new QueryObserver(client, {
    queryKey: keys.inbox(false),
    queryFn: async () => {
      calls += 1;
      live += 1;
      overlap = Math.max(overlap, live);
      await new Promise((r) => setTimeout(r, answerMs));
      live -= 1;
      return { n: calls };
    },
    staleTime: Infinity,
  });
  o.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(answerMs + 1);
  calls = 0;
  overlap = 0;
}

beforeEach(async () => {
  vi.useFakeTimers();
  __resetStreamForTests();
  gateClock.random = () => 0.5; // jitter of zero
  client = new QueryClient();
  calls = 0;
  live = 0;
  overlap = 0;
  answerMs = 10;
  await mount();
});

afterEach(() => {
  client.clear();
  vi.useRealTimers();
});

describe('inbox refetch gate', () => {
  it('50 inbox events over 10 s cost at most one fetch per 2 s window, never two at once', async () => {
    for (let i = 0; i < 50; i++) {
      applyEffect(client, 'inbox', {});
      await vi.advanceTimersByTimeAsync(200);
    }
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(6);
    expect(overlap).toBe(1);
  });

  it('marks stale at once without refetching', () => {
    applyEffect(client, 'turn', {});
    expect(client.getQueryState(keys.inbox(false))?.isInvalidated).toBe(true);
    expect(calls).toBe(0);
  });

  it('an event during an in-flight fetch starts no second and yields exactly one trailing fetch', async () => {
    answerMs = 1000;
    applyEffect(client, 'inbox', {});
    await vi.advanceTimersByTimeAsync(2100);
    expect(calls).toBe(1); // in flight
    for (let i = 0; i < 5; i++) applyEffect(client, 'human-step', {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(2);
    expect(overlap).toBe(1);
    await vi.advanceTimersByTimeAsync(20000);
    expect(calls).toBe(2);
  });

  it('a 6 s answer widens the next window to at least 5 s, and fast answers bring it back to 2 s', async () => {
    answerMs = 6000;
    applyEffect(client, 'inbox', {});
    await vi.advanceTimersByTimeAsync(2000 + 6000 + 10);
    expect(calls).toBe(1);
    answerMs = 10;
    applyEffect(client, 'inbox', {});
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls).toBe(1); // window is 5 s ± 20%: not yet
    await vi.advanceTimersByTimeAsync(2100);
    expect(calls).toBe(2);
    // That answer was fast: the next window is back to 2 s.
    applyEffect(client, 'inbox', {});
    await vi.advanceTimersByTimeAsync(2100);
    expect(calls).toBe(3);
  });
});

describe('inbox refetch gate on a hidden tab', () => {
  afterEach(() => {
    delete (document as unknown as { hidden?: boolean }).hidden;
  });

  it('makes no request while hidden and exactly one on becoming visible', async () => {
    vi.resetModules();
    const liveMod = await import('./live');
    const share = await import('./live-share');
    share.share(liveMod.port);
    let hidden = true;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    for (let i = 0; i < 10; i++) liveMod.applyEffect(client, 'inbox', {});
    await vi.advanceTimersByTimeAsync(10000);
    expect(calls).toBe(0);

    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(1);
  });
});

describe('revision-first (phase 43, #652 item 5)', () => {
  it('RF-1 fifty ticks at the revision the page holds make no request; a new revision makes exactly one', async () => {
    noteAnswerRev('inbox', 'rev-A');
    for (let i = 0; i < 50; i++) {
      applyEffect(client, 'inbox', { at: 'x', rev: { inbox: 'rev-A', turn: 'turn-A' } });
      await vi.advanceTimersByTimeAsync(200);
    }
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls, 'a tick at the held revision costs nothing').toBe(0);
    expect(client.getQueryState(keys.inbox(false))?.isInvalidated, 'and marks nothing stale').toBe(false);

    applyEffect(client, 'inbox', { at: 'y', rev: { inbox: 'rev-B', turn: 'turn-B' } });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls, 'a new revision: one read').toBe(1);
  });

  it('RF-1b a tick with no revision, or an answer that named none, still reads — never fewer than before', async () => {
    noteAnswerRev('inbox', null);
    applyEffect(client, 'inbox', { at: 'x', rev: { inbox: 'rev-A' } });
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBe(1);
    noteAnswerRev('inbox', 'rev-A');
    applyEffect(client, 'human-step', {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBe(2);
  });
});

describe('the read path (phase 43, #652 items 4–6)', () => {
  const fetchMock = vi.fn();
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(status === 304 ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });

  beforeEach(() => {
    __resetHttpForTests();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('RF-2 the page name rides every read; a refetch sends the held ETag and a 304 is the body already held', async () => {
    setPageClient('c-42');
    fetchMock.mockResolvedValueOnce(
      answer(200, { items: [1] }, { etag: '"e1"', 'x-phase-console-rev': 'rev-1' }),
    );
    expect(await request('/api/inbox')).toEqual({ items: [1] });
    const first = fetchMock.mock.calls[0]![1] as RequestInit;
    expect((first.headers as Record<string, string>)['x-phase-console-client']).toBe('c-42');
    expect((first.headers as Record<string, string>)['if-none-match']).toBeUndefined();

    fetchMock.mockResolvedValueOnce(answer(304, null, { etag: '"e1"', 'x-phase-console-rev': 'rev-1' }));
    expect(await request('/api/inbox')).toEqual({ items: [1] });
    const second = fetchMock.mock.calls[1]![1] as RequestInit;
    expect((second.headers as Record<string, string>)['if-none-match']).toBe('"e1"');

    // The answer's revision reached the gate: a tick at it reads nothing.
    applyEffect(client, 'inbox', { rev: { inbox: 'rev-1' } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(0);
  });

  it('RF-3 a 429 is waited out: the read asks again after Retry-After, and the gate starts nothing sooner', async () => {
    fetchMock
      .mockResolvedValueOnce(answer(429, { error: 'slow down' }, { 'retry-after': '7' }))
      .mockResolvedValueOnce(answer(200, { ok: true }, { etag: '"e2"' }));
    let settled = false;
    const read = request('/api/plans').then((body) => {
      settled = true;
      return body;
    });
    await vi.advanceTimersByTimeAsync(6900);
    expect(settled, 'still waiting out Retry-After').toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(await read).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The gate: a Retry-After of 7 s holds its next refetch that long.
    noteRetryAfter(7000);
    markAndSchedule(client, keys.inbox(), () => false);
    await vi.advanceTimersByTimeAsync(6500);
    expect(calls, 'not before Retry-After').toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(1);
  });
});
