/**
 * Settings ▸ Accounts — every standing of the signed design's table, on its
 * strip (steady-console phase 28, exit criterion 2): the lead badge's word, the
 * state that paints the strip's edge, the group it is drawn under and its one
 * door. The words and the groups are `shared/account-standing.js`'s; this holds
 * the page to them, one case per row.
 */

import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountView, AccountsState } from '@/data/api';
import { renderWithClient, schemaAnswer, type FixtureServer } from './test-kit';

const server = vi.hoisted((): FixtureServer => ({ reads: {}, calls: [] }));
vi.mock('@/data/http', async (importOriginal) =>
  (await import('./test-kit')).fixtureHttp(await importOriginal(), server),
);

import { AccountsSection } from './accounts';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (offset: number): string => new Date(NOW + offset).toISOString();

/** A profile signed in and idle: the base every case bends by one fact. */
function login(id: string, over: Partial<AccountView> = {}): AccountView {
  return {
    id,
    kind: 'profile',
    builtIn: false,
    name: id,
    email: `${id}@example.com`,
    signedIn: true,
    authState: 'ok',
    meter: 'ok',
    usage: {
      buckets: { five_hour: { utilization: 20, resetsAt: at(HOUR), polledAt: at(-HOUR), stale: false } },
      fetchedAt: at(-HOUR),
    },
    entitlement: { state: 'entitled', via: 'credential' },
    ...over,
  };
}

interface Row {
  /** The spec's row, in its words. */
  row: string;
  accounts: AccountView[];
  /** The account whose strip the row is about. */
  id: string;
  standing: string;
  badge: string | RegExp;
  state: string;
  group: string;
  door: string;
}

const ROWS: Row[] = [
  {
    row: 'a session is spending it now',
    accounts: [login('busy', { sessions: 1 })],
    id: 'busy',
    standing: 'in-use',
    badge: 'In use',
    state: 'running',
    group: 'can-take-work',
    door: 'Refresh',
  },
  {
    row: 'signed in, has room',
    accounts: [login('idle')],
    id: 'idle',
    standing: 'ready',
    badge: 'Ready',
    state: 'done',
    group: 'can-take-work',
    door: 'Refresh',
  },
  {
    row: 'a window is at its limit',
    accounts: [
      login('walled', {
        usage: {
          buckets: { five_hour: { utilization: 100, resetsAt: at(HOUR), polledAt: at(-HOUR), stale: false } },
          fetchedAt: at(-HOUR),
        },
      }),
    ],
    id: 'walled',
    standing: 'at-limit',
    badge: /^At its limit until /,
    state: 'waiting',
    group: 'waits-on-clock',
    door: 'Refresh',
  },
  {
    row: 'suspect or cooling (the breaker)',
    accounts: [
      login('aside', {
        entitlement: { state: 'cooling', via: 'credential', until: at(HOUR), reason: 'usage limit hit' },
      }),
    ],
    id: 'aside',
    standing: 'set-aside',
    badge: /^Set aside, clears /,
    state: 'waiting',
    group: 'waits-on-clock',
    door: 'Probe entitlement',
  },
  {
    row: 'signed out, or its login ended',
    accounts: [login('out', { signedIn: false, authState: 'signed-out', meter: 'none' })],
    id: 'out',
    standing: 'signed-out',
    badge: 'Signed out',
    state: 'needs-you',
    group: 'needs-you',
    door: 'Sign in again',
  },
  {
    row: 'its login ends within the warning window',
    accounts: [login('late', { loginState: 'expiring', loginEndsAt: at(DAY) })],
    id: 'late',
    standing: 'login-ending',
    badge: /^Login ends /,
    state: 'needs-you',
    group: 'needs-you',
    door: 'Sign in again',
  },
  {
    row: 'two registrations, one login',
    accounts: [login('first', { email: 'twin@example.com' }), login('second', { email: 'twin@example.com' })],
    id: 'second',
    standing: 'same-login',
    badge: 'Same login as first',
    state: 'needs-you',
    group: 'needs-you',
    door: 'Remove second',
  },
  {
    row: 'a sign-in is open',
    accounts: [
      login('entering', {
        signedIn: false,
        authState: 'signed-out',
        meter: 'none',
        signingIn: { sessionId: 'pty-3', since: at(-HOUR) },
      }),
    ],
    id: 'entering',
    standing: 'signing-in',
    badge: 'Signing in',
    state: 'running',
    group: 'needs-you',
    door: 'Continue',
  },
  {
    row: 'retired',
    accounts: [
      login('gone', { entitlement: { state: 'retired', via: 'credential', reason: 'organisation policy' } }),
    ],
    id: 'gone',
    standing: 'retired',
    badge: 'Retired',
    state: 'failed',
    group: 'set-aside',
    door: 'Probe entitlement',
  },
  {
    row: 'marked "not used"',
    accounts: [login('shelved', { notUsed: { at: at(-DAY), by: 'operator' } })],
    id: 'shelved',
    standing: 'not-used',
    badge: 'Not used',
    state: 'skipped',
    group: 'set-aside',
    door: 'Use it again',
  },
];


function serve(state: AccountsState) {
  server.calls = [];
  server.reads = {
    '/api/accounts': state,
    '/api/state': { prefs: {}, allowAccounts: true },
    '/api/prefs/schema': schemaAnswer(),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  window.location.hash = '';
});
afterEach(() => {
  vi.useRealTimers();
});

describe('one strip per row of the signed standing table', () => {
  for (const row of ROWS) {
    it(`${row.row}: ${row.standing}`, async () => {
      serve({ allowAccounts: true, accounts: row.accounts });
      renderWithClient(<AccountsSection />);
      const strip = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-account="${row.id}"]`);
        expect(found).not.toBeNull();
        return found!;
      });
      expect(strip).toHaveAttribute('data-standing', row.standing);
      expect(strip).toHaveAttribute('data-paint', row.state);
      expect(strip.closest('[data-account-group]')).toHaveAttribute('data-account-group', row.group);

      const badge = strip.querySelector<HTMLElement>('[data-vocab="account-standing"]')!;
      expect(badge).toHaveAttribute('data-status', row.standing);
      expect(badge).toHaveAttribute('data-paint', row.state);
      expect(badge).toHaveTextContent(row.badge);
      // Amber is a summons: only what is drawn under Needs you wears it.
      expect(badge.getAttribute('data-attention') === 'needs-you').toBe(row.group === 'needs-you');

      const door = strip.querySelector<HTMLElement>('[data-door]')!;
      expect([...door.querySelectorAll('button, a')].map((one) => one.textContent)).toEqual([row.door]);
    });
  }

  it('draws the groups in the spec’s order, an empty one not at all', async () => {
    serve({
      allowAccounts: true,
      accounts: [
        login('gone', { entitlement: { state: 'retired', via: 'credential' } }),
        login('idle'),
        login('out', { signedIn: false, authState: 'signed-out', meter: 'none' }),
      ],
    });
    renderWithClient(<AccountsSection />);
    await screen.findByRole('heading', { name: /^Needs you/ });
    expect(
      [...document.querySelectorAll('[data-account-group]')].map((el) =>
        el.getAttribute('data-account-group'),
      ),
    ).toEqual(['needs-you', 'can-take-work', 'set-aside']);
    expect(screen.queryByRole('heading', { name: /^Waits on its clock/ })).toBeNull();
  });
});
