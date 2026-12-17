/**
 * The start door offers the unattended path (control-tower phase 91, #147):
 * under the paying account's meters, a login-backed account carries the
 * server's own offer of a long-lived token; a token account says when it must
 * be replaced instead.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { accountOption, Headroom } from './sections';
import { machineRefusal, seedFor } from './model/seed';
import { automationPrefs, type AccountView } from '@/data/api';

const OFFER =
  'For runs left alone for days, add a long-lived token for this login: run `claude setup-token`, sign in as the same person, and paste the token under Settings ▸ Accounts ▸ Add an account ▸ Paste a setup token.';

describe("the start door's account panel", () => {
  it('offers the long-lived token under a login that lapses', () => {
    render(
      <Headroom
        account={{
          id: 'default',
          kind: 'default',
          builtIn: true,
          email: 'me@example.com',
          unattended: OFFER,
        }}
        auto={false}
      />,
    );
    expect(screen.getByText(/For runs left alone for days/)).toBeTruthy();
  });

  it('says when a token must be replaced, and offers nothing more', () => {
    render(
      <Headroom
        account={{
          id: 'tok',
          kind: 'token',
          builtIn: false,
          name: 'tok',
          tokenExpiresAt: '2027-09-26T00:00:00.000Z',
        }}
        auto={false}
      />,
    );
    expect(screen.getByText(/A long-lived token — it needs no renewing; replace it by/)).toBeTruthy();
    expect(screen.queryByText(/For runs left alone for days/)).toBeNull();
  });
});

describe('the launch form’s account choice (steady-console phase 27, #545)', () => {
  const machine: AccountView = { id: 'default', kind: 'default', builtIn: true, email: 'me@example.com' };
  const work: AccountView = {
    id: 'acct-work',
    kind: 'profile',
    builtIn: false,
    name: 'work',
    email: 'w@example.com',
  };

  it('says an account’s standing in its option when it cannot simply take work, in the shared words', () => {
    expect(accountOption(work, [machine, work])).toBe('work — w@example.com');
    expect(accountOption({ ...work, loginState: 'signed-out' }, [machine, work])).toBe(
      'work — w@example.com — Signed out',
    );
    expect(
      accountOption({ ...work, notUsed: { at: '2026-12-14T10:00:00Z', by: 'operator' } }, [machine, work]),
    ).toBe('work — w@example.com — Not used');
  });

  it('opens a new run on auto when the machine login refuses a start, and says why', () => {
    expect(machineRefusal([machine, work])).toBeNull();
    const out: AccountView = { ...machine, loginState: 'signed-out' };
    expect(machineRefusal([out, work])).toBe('Signed out');
    const input = {
      run: null,
      prefs: automationPrefs({}),
      context: { slug: 'alpha', run: null },
      defaultSkills: [],
    };
    expect(seedFor('start', { ...input, machineRefusal: 'Signed out' } as never)[0].accountId).toBe('auto');
    expect(seedFor('start', input as never)[0].accountId).toBe('default');
  });
});
