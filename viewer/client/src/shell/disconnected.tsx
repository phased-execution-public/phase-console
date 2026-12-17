import { useEffect, useRef, useState } from 'react';
import { CloudOff, RefreshCw, WifiOff } from 'lucide-react';
import { Button } from '@/ui';
import { RouteGlyph, Wordmark } from './brand';

/**
 * When the screen asks again by itself (steady-console phase 43, #650): 15 s
 * after it appears, 30 s after that, then once a minute — so a page left open
 * comes back when the console does, without piling onto one that is still
 * overloaded.
 */
export const RETRY_DELAYS_MS = [15_000, 30_000, 60_000] as const;

/** The wait before the `n`th retry by itself (0-based). */
export function retryDelay(n: number): number {
  return RETRY_DELAYS_MS[Math.min(n, RETRY_DELAYS_MS.length - 1)]!;
}

const clock = (ms: number): string =>
  new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * What the app is when it cannot reach the console.
 *
 * This screen only exists because the shell is precached, and it is the reason
 * precaching the shell is safe. Opening offline is the app, immediately, saying
 * exactly one true thing: it cannot see the board. It deliberately shows no
 * board: every status in this console is a claim about a repository being
 * edited right now, and a cached one would be indistinguishable from live and
 * wrong within a minute.
 *
 * It asks again by itself (`RETRY_DELAYS_MS`) while the device is online, one
 * request at a time: a tick that finds a retry still in flight waits for the
 * next. It says when it last tried and when it tries next; *Try again* asks
 * at once. The app leaves this screen when the console answers.
 */
export function Disconnected({
  online,
  detail,
  onRetry,
  retrying = false,
}: {
  online: boolean;
  detail?: string;
  onRetry: () => void;
  retrying?: boolean;
}) {
  const Icon = online ? CloudOff : WifiOff;
  const [tries, setTries] = useState(0);
  const [lastTried, setLastTried] = useState<number | null>(null);
  const [nextAt, setNextAt] = useState<number | null>(null);
  // Read inside the timer: the latest press and the latest in-flight flag, never a stale render's.
  const live = useRef({ onRetry, retrying });
  live.current = { onRetry, retrying };

  useEffect(() => {
    if (!online) {
      setNextAt(null);
      return;
    }
    const wait = retryDelay(tries);
    setNextAt(Date.now() + wait);
    const timer = setTimeout(() => {
      // One request in flight: a retry still running is waited out, never doubled.
      if (!live.current.retrying) {
        setLastTried(Date.now());
        live.current.onRetry();
      }
      setTries((n) => n + 1);
    }, wait);
    return () => clearTimeout(timer);
  }, [tries, online]);

  const tryNow = (): void => {
    setLastTried(Date.now());
    onRetry();
  };

  return (
    <div className="grid min-h-(--app-height) place-items-center bg-ground p-6">
      <div className="flex w-full max-w-md flex-col items-center gap-4 text-center">
        <div className="flex items-center gap-2">
          <RouteGlyph size={22} />
          <Wordmark />
        </div>

        <Icon size={28} className="text-ink-faint" aria-hidden />

        <h1 className="text-title font-semibold text-ink">
          {online ? 'The console is not answering' : "You're offline"}
        </h1>

        <p className="text-body text-ink-muted">
          {online
            ? 'The app loaded from this device, but the server behind it did not respond.'
            : 'The app loaded from this device. Reaching the console needs a network.'}{' '}
          The board is not shown because it would be out of date, and an out-of-date board looks exactly like
          a current one.
        </p>

        <Button variant="primary" onClick={tryNow} disabled={retrying}>
          <RefreshCw size={15} className={retrying ? 'animate-spin' : undefined} aria-hidden />
          {retrying ? 'Trying…' : 'Try again'}
        </Button>

        <p className="text-meta text-ink-faint" data-testid="disconnected-tries" aria-live="polite">
          {lastTried != null ? `Last tried at ${clock(lastTried)}.` : 'Not tried again yet.'}
          {nextAt != null ? ` It tries again by itself at ${clock(nextAt)}.` : ''}
        </p>

        {detail && (
          <p className="max-w-full truncate font-mono text-meta text-ink-faint" title={detail}>
            {detail}
          </p>
        )}
      </div>
    </div>
  );
}
