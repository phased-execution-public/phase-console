/**
 * Server access — the transport every `data/api/*` domain module speaks through.
 *
 * There is no request cache here, unlike `web/api.js`. TanStack Query is the
 * cache now, and two caches that invalidate on different signals is how a board
 * ends up showing yesterday's state confidently. This module only knows how to
 * make a request; the query hooks beside it in `data/`, on the defaults in
 * `keys.ts`, decide when it is stale.
 *
 * `request`, `post` and `q` were private to the one-file `lib/api.ts`. They are
 * exported here so the domain modules (`./api/state`, `./api/plans`,
 * `./api/runs`, …) share one fetch path, one CSRF header and one error shape;
 * views import `api` from `@/data/api` and never call these directly.
 */

import { consolePath } from '@/lib/base';
import { OUTDATED_EVENT, buildRevHeader, isOutdatedBody } from '@/lib/build';
import { noteAnswerRev, noteRetryAfter, type PageRevKind } from './refetch-gate';

/** Every request carries this; non-GETs additionally need a same-origin Origin,
 *  which the dev proxy rewrites (see vite.config.ts). */
const CSRF = { 'x-phase-console': '1' } as const;

/**
 * The name this page reads under (steady-console phase 43, #652 item 6): its
 * stream connection's, once the stream's hello has said it (`live.ts`), and a
 * name of the tab's own until then. The console keeps one read budget per
 * name and route, so a person's second tab is a second client.
 */
let pageClient = `tab-${Math.random().toString(36).slice(2, 10)}`;

/** The stream named this page (`hello`): its reads go under that name. */
export function setPageClient(name: string | undefined): void {
  if (name && /^[\w.:-]{1,64}$/.test(name)) pageClient = name;
}

/** The console header, this page's build (#373) and this page's name — what every request carries. */
const sent = (): Record<string, string> => ({
  ...CSRF,
  ...buildRevHeader(),
  'x-phase-console-client': pageClient,
});

/**
 * The reads answered at a page revision (phase 43, #652 items 4 and 5): the
 * answer last held for each address, by its `ETag`. A refetch sends it as
 * `If-None-Match` and a `304` hands back the body already held — the server
 * decided that from its inputs, before building anything. With nothing held,
 * the browser's own revalidation (`private, no-cache`) does the same.
 */
const REVISION_READS: ReadonlyArray<readonly [prefix: string, kind: PageRevKind | null]> = [
  ['/api/turn', 'turn'],
  ['/api/inbox', 'inbox'],
  ['/api/plans', null],
  ['/api/runs', null],
];
type HeldRead = { etag: string; body: unknown };
const heldReads = new Map<string, HeldRead>();
/** Addresses held at once — a page reads a handful; a hundred is a bound, not a budget. */
const HELD_READS_MAX = 100;

function revisionRead(path: string): readonly [string, PageRevKind | null] | null {
  const bare = path.split('?')[0];
  return REVISION_READS.find(([prefix]) => bare === prefix) ?? null;
}

/** Test seam: forget every held read and this page's name. */
export function __resetHttpForTests(): void {
  heldReads.clear();
  pageClient = `tab-${Math.random().toString(36).slice(2, 10)}`;
}

/** The longest a read waits on one `Retry-After` before it asks again; twice at most. */
const RETRY_AFTER_MAX_MS = 30_000;
const RETRIES_429 = 2;

function retryAfterMs(res: Response): number {
  const seconds = Number(res.headers.get('retry-after'));
  return Math.min(RETRY_AFTER_MAX_MS, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 2000);
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly path: string,
    /**
     * The parsed error body, when there was one.
     *
     * A refusal often carries more than a sentence — the recovery mint's 409
     * names the session already working on that phase, so the caller can offer
     * it instead of only saying no. Optional and untyped: every existing
     * handler reads `message` and is unaffected.
     */
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const read = (options.method ?? 'GET') === 'GET' ? revisionRead(path) : null;
  let res: Response;
  for (let attempt = 0; ; attempt += 1) {
    const kept = read ? heldReads.get(path) : undefined;
    res = await fetch(consolePath(path), {
      ...options,
      headers: { ...sent(), ...(kept ? { 'if-none-match': kept.etag } : {}), ...(options.headers ?? {}) },
    });
    // The page limiter (#652 item 6): wait what it said, then ask again —
    // a refetch gate on screen waits it out too (`noteRetryAfter`).
    if (res.status === 429 && (options.method ?? 'GET') === 'GET' && attempt < RETRIES_429) {
      const wait = retryAfterMs(res);
      noteRetryAfter(wait);
      await new Promise((resolve) => setTimeout(resolve, wait));
      continue;
    }
    break;
  }
  if (read) {
    const [, kind] = read;
    if (kind) noteAnswerRev(kind, res.headers.get('x-phase-console-rev') || null);
    const kept = heldReads.get(path);
    // Unchanged since the answer held: the server built nothing to say so.
    if (res.status === 304 && kept) return kept.body as T;
  }
  const type = res.headers.get('content-type') ?? '';
  const body: unknown = type.includes('application/json') ? await res.json() : await res.text();
  if (read && res.ok) {
    const etag = res.headers.get('etag');
    heldReads.delete(path);
    if (etag) {
      if (heldReads.size >= HELD_READS_MAX) heldReads.delete(heldReads.keys().next().value!);
      heldReads.set(path, { etag, body });
    }
  }
  if (!res.ok) {
    // A write from a page an earlier release served (#373): nothing was done,
    // and the shell offers the reload (`useServiceWorker`). The refusal still
    // throws below, so the press that met it says the server's sentence.
    if (isOutdatedBody(res.status, body) && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(OUTDATED_EVENT, { detail: body }));
    }
    const message =
      typeof body === 'string' && body
        ? body
        : ((body as { error?: string } | null)?.error ?? `Request failed (${res.status})`);
    throw new ApiError(message, res.status, path, body);
  }
  return body as T;
}

/**
 * A press sent as the page goes away (one-pool phase 13, #368): a held press
 * the person did not take back is still theirs when the tab closes or
 * reloads. A `keepalive` fetch outlives the page and, unlike `sendBeacon`, can
 * carry the console header the server's request guard asks of every call — a
 * beacon would be refused at the door. Never awaited: nobody is left to read
 * the answer. True when it was handed to the browser.
 */
export function sendOnLeave(path: string, body?: unknown, method: string = 'POST'): boolean {
  try {
    void fetch(consolePath(path), {
      method,
      keepalive: true,
      headers: { ...sent(), 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
    }).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

export const post = <T>(path: string, body?: unknown): Promise<T> =>
  request<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });

export const q = encodeURIComponent;
