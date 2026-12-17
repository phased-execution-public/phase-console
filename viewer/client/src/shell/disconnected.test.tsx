/**
 * The disconnected screen comes back by itself (steady-console phase 43, #650).
 *
 * On 2026-12-07 a tab that met one failed `/api/state` while the hub was
 * stalled read "The console is not answering" for hours after the console had
 * recovered: the screen asked again only on an offline-to-online transition or
 * a press. Now it asks at 15 s, 30 s, then every 60 s, one request in flight,
 * says when it last tried, and the app leaves it once the console answers.
 *
 *   DC-1  retries at 15 s, then 30 s later, then every 60 s
 *   DC-2  a retry still in flight is waited out, never doubled
 *   DC-3  says when it last tried; *Try again* still asks at once
 *   DC-4  leaves when the console answers
 *   DC-5  offline: no retry by itself (the app's `online` transition asks)
 */
import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Disconnected, RETRY_DELAYS_MS, retryDelay } from './disconnected';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe('Disconnected retries by itself (#650)', () => {
  it('DC-1 retries at 15 s, then 30 s later, then every 60 s', async () => {
    expect(RETRY_DELAYS_MS).toEqual([15_000, 30_000, 60_000]);
    expect([0, 1, 2, 3, 9].map(retryDelay)).toEqual([15_000, 30_000, 60_000, 60_000, 60_000]);
    const onRetry = vi.fn();
    render(<Disconnected online onRetry={onRetry} />);
    await advance(14_999);
    expect(onRetry).toHaveBeenCalledTimes(0);
    await advance(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    await advance(29_999);
    expect(onRetry).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(onRetry).toHaveBeenCalledTimes(2);
    await advance(60_000);
    expect(onRetry).toHaveBeenCalledTimes(3);
    await advance(60_000);
    expect(onRetry).toHaveBeenCalledTimes(4);
  });

  it('DC-2 a retry still in flight is waited out, never doubled', async () => {
    const onRetry = vi.fn();
    const { rerender } = render(<Disconnected online onRetry={onRetry} retrying />);
    await advance(15_000);
    expect(onRetry, 'the tick finds a request in flight and sends none').toHaveBeenCalledTimes(0);
    rerender(<Disconnected online onRetry={onRetry} retrying={false} />);
    await advance(30_000);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('DC-3 says when it last tried, and Try again still asks at once', async () => {
    const onRetry = vi.fn();
    render(<Disconnected online onRetry={onRetry} />);
    expect(screen.getByTestId('disconnected-tries').textContent).toMatch(
      /Not tried again yet\. It tries again by itself at /,
    );
    await advance(15_000);
    expect(screen.getByTestId('disconnected-tries').textContent).toMatch(
      /^Last tried at .+\. It tries again by itself at .+\.$/,
    );
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('DC-4 leaves when the console answers', async () => {
    let answer: () => void = () => undefined;
    function App() {
      const [down, setDown] = useState(true);
      answer = () => setDown(false);
      return down ? <Disconnected online onRetry={() => answer()} /> : <p>the board</p>;
    }
    render(<App />);
    expect(screen.getByText('The console is not answering')).toBeTruthy();
    await advance(15_000);
    expect(screen.queryByText('The console is not answering')).toBeNull();
    expect(screen.getByText('the board')).toBeTruthy();
  });

  it('DC-5 offline: nothing is asked by itself', async () => {
    const onRetry = vi.fn();
    render(<Disconnected online={false} onRetry={onRetry} />);
    await advance(180_000);
    expect(onRetry).toHaveBeenCalledTimes(0);
    expect(screen.getByTestId('disconnected-tries').textContent).toBe('Not tried again yet.');
  });
});
