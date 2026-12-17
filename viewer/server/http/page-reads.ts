/**
 * What an open page may ask of this console, and how much (steady-console
 * phase 43, #652 items 4 and 6).
 *
 * On 2026-12-11 one visible page on the hub (7 live lanes, load 50–79) made
 * 13–17 requests a minute, answered at p50 4.5 s and p90 40 s, while the
 * sessions' hooks and every other client waited behind them. Three rules here
 * make a page cheap whatever it does:
 *
 *   1. **A limit per client and per route.** A page names itself with
 *      `x-phase-console-client` (its stream connection's name). Each client has
 *      a token bucket per route — a burst of `PAGE_READ_BURST`, then one read
 *      every `PAGE_READ_REFILL_MS` — and a read past it is answered `429` with
 *      `Retry-After`, never a stale body that does not say so. A browser read
 *      with no name shares ONE anonymous bucket. The limit is never global: a
 *      person's second tab is a second client. Only browser GETs under
 *      `/api/` are page reads: the hooks, every POST, the stream, the CLI,
 *      scripts and the runner's own calls never meet a bucket.
 *   2. **One page build at a time per kind** (`PageMemos`): turn, inbox,
 *      plans, runs. A second reader of the same revision joins the build in
 *      flight; a reader of a newer one waits for it and builds once. A hook
 *      never waits behind any of it — nothing on the hook path reads a memo.
 *   3. **A minute's account per client**, at debug: one `http.page-reads`
 *      line `{client, n200, n304, n429, p50Ms, p90Ms}` — what `log-census.mjs`
 *      counts as `page_reads_per_min` and `page_read_ms`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { agentClassOf } from '../api/actor.ts';
import { log } from '../log.ts';
import type { Encoding } from './compress.ts';

/** The header a page names itself with: its stream connection's name. */
export const PAGE_CLIENT_HEADER = 'x-phase-console-client';
/** The revision a page read was built at — what the stream's `inbox` and `turn` frames carry. */
export const PAGE_REV_HEADER = 'x-phase-console-rev';
/** A route's burst: six reads at once (a plan page opens four). */
export const PAGE_READ_BURST = 6;
/** …then one read of that route every two seconds — the refetch gate's own base window. */
export const PAGE_READ_REFILL_MS = 2_000;
/** The bucket every unnamed browser read shares. */
export const ANONYMOUS_CLIENT = 'anonymous';
/** How often each client's account is written. */
export const PAGE_READ_LOG_MS = 60_000;

/** Bounds: clients kept (oldest dropped first), routes kept per client, latencies sampled per minute. */
const MAX_CLIENTS = 256;
const MAX_ROUTES = 128;
const MAX_SAMPLES = 2_000;

type Bucket = { tokens: number; at: number };
type Account = { n200: number; n304: number; n429: number; ms: number[] };
type Client = { buckets: Map<string, Bucket>; account: Account; seen: number };

const clients = new Map<string, Client>();
let flushTimer: NodeJS.Timeout | null = null;

/** Injectable so the tests are deterministic. */
export const pageReadClock = { now: (): number => Date.now() };

/** A page read: a browser's GET of the read API — or any GET that names its page. */
export function isPageRead(req: IncomingMessage, path: string): boolean {
  if (req.method !== 'GET' || !path.startsWith('/api/')) return false;
  if (typeof req.headers[PAGE_CLIENT_HEADER] === 'string') return true;
  return agentClassOf(req.headers['user-agent']) === 'browser';
}

/** The client a page read belongs to: its own name, bounded, or the anonymous bucket. */
export function clientOf(req: IncomingMessage): string {
  const named = req.headers[PAGE_CLIENT_HEADER];
  const id = typeof named === 'string' ? named.trim().slice(0, 64) : '';
  return /^[\w.:-]+$/.test(id) ? id : ANONYMOUS_CLIENT;
}

function clientFor(id: string): Client {
  let client = clients.get(id);
  if (client) {
    clients.delete(id);
  } else {
    client = { buckets: new Map(), account: { n200: 0, n304: 0, n429: 0, ms: [] }, seen: 0 };
    if (clients.size >= MAX_CLIENTS) {
      const oldest = clients.keys().next().value;
      if (oldest !== undefined) clients.delete(oldest);
    }
  }
  clients.set(id, client);
  return client;
}

/**
 * Take one read of `route` from `client`'s bucket: `0` when it may go, else
 * how many milliseconds until it may.
 */
export function takeRead(client: string, route: string): number {
  const now = pageReadClock.now();
  const holder = clientFor(client);
  holder.seen = now;
  let bucket = holder.buckets.get(route);
  if (!bucket) {
    if (holder.buckets.size >= MAX_ROUTES) {
      const oldest = holder.buckets.keys().next().value;
      if (oldest !== undefined) holder.buckets.delete(oldest);
    }
    bucket = { tokens: PAGE_READ_BURST, at: now };
    holder.buckets.set(route, bucket);
  }
  bucket.tokens = Math.min(PAGE_READ_BURST, bucket.tokens + (now - bucket.at) / PAGE_READ_REFILL_MS);
  bucket.at = now;
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return 0;
  }
  return Math.ceil((1 - bucket.tokens) * PAGE_READ_REFILL_MS);
}

/** Count one answered page read: its status and how long it took. */
export function notePageRead(client: string, status: number, ms: number): void {
  const account = clientFor(client).account;
  if (status === 304) account.n304 += 1;
  else if (status === 429) account.n429 += 1;
  else account.n200 += 1;
  if (status !== 429 && account.ms.length < MAX_SAMPLES) account.ms.push(ms);
  if (!flushTimer) {
    flushTimer = setInterval(flushPageReads, PAGE_READ_LOG_MS);
    flushTimer.unref?.();
  }
}

function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

/** One minute's account per client that read anything — written at debug, then reset. */
export function flushPageReads(): Array<{ client: string; n200: number; n304: number; n429: number; p50Ms: number; p90Ms: number }> {
  const out: Array<{ client: string; n200: number; n304: number; n429: number; p50Ms: number; p90Ms: number }> = [];
  for (const [client, holder] of clients) {
    const { n200, n304, n429, ms } = holder.account;
    if (!n200 && !n304 && !n429) continue;
    const sorted = [...ms].sort((a, b) => a - b);
    const line = { client, n200, n304, n429, p50Ms: Math.round(percentile(sorted, 50)), p90Ms: Math.round(percentile(sorted, 90)) };
    log.debug('http.page-reads', line);
    out.push(line);
    holder.account = { n200: 0, n304: 0, n429: 0, ms: [] };
  }
  if (!out.length && flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  return out;
}

/**
 * The door every page read passes, before anything is built. True: go on —
 * and the answer is counted when it is written. False: it was answered `429`
 * with `Retry-After` (whole seconds, at least one) and nothing else is owed.
 */
export function admitPageRead(req: IncomingMessage, res: ServerResponse, path: string): boolean {
  if (!isPageRead(req, path)) return true;
  const client = clientOf(req);
  const started = performance.now();
  const wait = takeRead(client, path);
  if (wait > 0) {
    const seconds = Math.max(1, Math.ceil(wait / 1000));
    notePageRead(client, 429, 0);
    res.writeHead(429, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'retry-after': String(seconds),
    });
    res.end(JSON.stringify({
      error: `This page asked for ${path} more often than one read every ${PAGE_READ_REFILL_MS / 1000} s — ask again in ${seconds} s.`,
      retryAfterMs: seconds * 1000,
    }));
    return false;
  }
  res.once('finish', () => notePageRead(client, res.statusCode, performance.now() - started));
  return true;
}

/** Test seam: forget every client, bucket and account. */
export function __resetPageReadsForTests(): void {
  clients.clear();
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = null;
  pageReadClock.now = () => Date.now();
}

/* ------------------------------------------------------------------ *
 * One page build at a time per kind
 * ------------------------------------------------------------------ */

/** A built page answer: its body, its strong validator and its codings, made once. */
export type PageEntity = { etag: string; body: Buffer; packed: Partial<Record<Encoding, Promise<Buffer>>> };

/** One build of one shape of a kind, at the input revision (`key`) it was built from. */
export type PageMemo<T> = { key: string; rev: string; at: number; value: T; entity: PageEntity };

/** The page answers a console builds: each kind single-flight, each shape memoised by its inputs. */
export type PageKind = 'turn' | 'plans' | 'runs';

/**
 * The memo of one kind's shapes (`id`: the shape — `?hidden=1`, a `seen`, a
 * view). A shape's memo answers while its inputs (`keyOf()`) have not moved
 * and it is younger than `maxAgeMs`; otherwise ONE build of the kind runs at a
 * time, and a reader of the same shape and inputs joins it.
 */
export class PageMemos<T> {
  private memos = new Map<string, PageMemo<T>>();
  private flight: { id: string; key: string; promise: Promise<PageMemo<T>> } | null = null;
  /** Builds started — what `page-read-cost.test.ts` holds at zero across a hundred conditional reads. */
  builds = 0;

  readonly kind: PageKind;
  private readonly maxAgeMs: number;
  private readonly entityOf: (value: T, previous: PageMemo<T> | undefined) => PageEntity;
  private readonly maxShapes: number;

  constructor(
    kind: PageKind,
    maxAgeMs: number,
    entityOf: (value: T, previous: PageMemo<T> | undefined) => PageEntity,
    maxShapes = 16,
  ) {
    this.kind = kind;
    this.maxAgeMs = maxAgeMs;
    this.entityOf = entityOf;
    this.maxShapes = maxShapes;
  }

  /** The memo of `id` if it answers for `key` now — never a reason to build one. */
  current(id: string, key: string): PageMemo<T> | undefined {
    const memo = this.memos.get(id);
    return memo && memo.key === key && pageReadClock.now() - memo.at < this.maxAgeMs ? memo : undefined;
  }

  /** The last build of `id`, whatever its inputs — what a page is already showing. */
  held(id: string): PageMemo<T> | undefined {
    return this.memos.get(id);
  }

  /**
   * The build of `id` for the inputs as they stand — joined when one is in
   * flight for them. A build that stood on OLDER inputs than it was asked for
   * (Your turn on the inbox's last build, #681) says so with `from`, and is
   * kept at those, so the next read at the newer inputs builds again.
   */
  async get(
    id: string, keyOf: () => string, revOf: () => string,
    build: () => Promise<{ value: T; from?: { key: string; rev: string } }>,
  ): Promise<PageMemo<T>> {
    for (;;) {
      const asked = keyOf();
      const memo = this.current(id, asked);
      if (memo) return memo;
      const flight = this.flight;
      if (flight && flight.id === id && flight.key === asked) return flight.promise;
      if (flight) {
        await flight.promise.catch(() => undefined);
        continue;
      }
      const askedRev = revOf();
      this.builds += 1;
      const promise = build().then(({ value, from }) => {
        const key = from?.key ?? asked;
        const rev = from?.rev ?? askedRev;
        const built: PageMemo<T> = { key, rev, at: pageReadClock.now(), value, entity: this.entityOf(value, this.memos.get(id)) };
        this.memos.delete(id);
        if (this.memos.size >= this.maxShapes) {
          const oldest = this.memos.keys().next().value;
          if (oldest !== undefined) this.memos.delete(oldest);
        }
        this.memos.set(id, built);
        return built;
      }).finally(() => {
        if (this.flight?.promise === promise) this.flight = null;
      });
      this.flight = { id, key: asked, promise };
      return promise;
    }
  }

  /** A build in flight right now, if any — for a test that holds one. */
  get building(): boolean {
    return this.flight !== null;
  }

  /** Forget every shape (another root was opened). */
  clear(): void {
    this.memos.clear();
  }
}
