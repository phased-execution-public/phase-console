/**
 * Settings ▸ Accounts — the grouping and the head's counts (steady-console
 * phase 28). The standing itself is `shared/account-standing.js`'s and held
 * there; here: the groups in the design's order with an empty one left out, the
 * three orders the toolbar offers, and which counts are always said.
 */

import { describe, expect, it } from 'vitest';
import type { AccountView } from '@/data/api';
import { countItems, groupAccounts, standingRows } from './accounts-groups';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const HOUR = 3_600_000;
const at = (offset: number): string => new Date(NOW + offset).toISOString();

function login(id: string, over: Partial<AccountView> = {}): AccountView {
  return {
    id,
    kind: 'profile',
    builtIn: false,
    name: id,
    signedIn: true,
    authState: 'ok',
    meter: 'ok',
    entitlement: { state: 'entitled', via: 'credential' },
    ...over,
  };
}

const window = (utilization: number): Partial<AccountView> => ({
  usage: {
    buckets: { five_hour: { utilization, resetsAt: at(HOUR), polledAt: at(-HOUR), stale: false } },
    fetchedAt: at(-HOUR),
  },
});

const ACCOUNTS = [
  login('gone', { entitlement: { state: 'retired', via: 'credential' } }),
  login('zed', window(10)),
  login('amy', window(70)),
  login('busy', { sessions: 2, ...window(30) }),
  login('out', { signedIn: false, authState: 'signed-out', meter: 'none' }),
];

const ids = (rows: { account: AccountView }[]) => rows.map((row) => row.account.id);

describe('groupAccounts', () => {
  it('files the rows under the design’s groups, in its order, and leaves an empty group out', () => {
    const groups = groupAccounts(standingRows(ACCOUNTS, NOW));
    expect(groups.map((group) => [group.group, group.label])).toEqual([
      ['needs-you', 'Needs you'],
      ['can-take-work', 'Can take work'],
      ['set-aside', 'Set aside'],
    ]);
    // By attention: a session spending it, then ready ones in the order they were registered.
    expect(ids(groups[1]!.rows)).toEqual(['busy', 'zed', 'amy']);
  });

  it('orders a group by name, or by the fullest window', () => {
    const rows = standingRows(ACCOUNTS, NOW);
    expect(ids(groupAccounts(rows, 'name')[1]!.rows)).toEqual(['amy', 'busy', 'zed']);
    expect(ids(groupAccounts(rows, 'fullest')[1]!.rows)).toEqual(['amy', 'busy', 'zed']);
  });
});

describe('countItems', () => {
  it('always says who can take work and who needs a person, and the rest only when they stand', () => {
    expect(countItems(standingRows(ACCOUNTS, NOW)).map((item) => `${item.count} ${item.words}`)).toEqual([
      '3 can take work',
      '1 needs you',
      '2 sessions running',
    ]);
    expect(countItems(standingRows([], NOW)).map((item) => `${item.count} ${item.words}`)).toEqual([
      '0 can take work',
      '0 need you',
    ]);
  });
});
