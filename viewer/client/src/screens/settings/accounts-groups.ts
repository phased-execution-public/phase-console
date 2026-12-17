/**
 * Settings ▸ Accounts — each account's standing, the group the page files it
 * under, and the counts its head says (steady-console phase 28).
 *
 * Every word, state, group and door is phase 27's `standingOf`
 * (`shared/account-standing.js`, the signed design's §2 table): nothing here
 * re-spells one or re-derives a standing. What is here is the page's own order —
 * the groups as the design draws them, an empty one not drawn — and the counts.
 */

import {
  ACCOUNT_GROUPS,
  ACCOUNT_GROUP_LABELS,
  ACCOUNT_STANDINGS,
  standingOf,
  type AccountGroup,
  type AccountStandingView,
} from '@shared/account-standing.js';
import type { AccountView } from '@/data/api';
import { accountName } from '@/shell/limits';
import { dayWords, orderedWindows, wallClockWords } from './accounts-words';

export interface AccountRow {
  account: AccountView;
  view: AccountStandingView;
}

export interface AccountGroupRows {
  group: AccountGroup;
  label: string;
  rows: AccountRow[];
}

/** The orders the toolbar offers, in its words. */
export const ACCOUNT_SORTS = [
  ['attention', 'Needs you first'],
  ['name', 'Name'],
  ['fullest', 'Fullest window first'],
] as const;
export type AccountSort = (typeof ACCOUNT_SORTS)[number][0];

/**
 * Every account with where it stands now — the whole list is the context, so a
 * later registration of one login reads as the earlier one's twin — its clocks
 * in the reader's own time.
 */
export function standingRows(accounts: readonly AccountView[], now = Date.now()): AccountRow[] {
  const clock = (iso: string) => wallClockWords(iso, now);
  return accounts.map((account) => ({
    account,
    view: standingOf(account, { accounts, now, clock, day: dayWords }),
  }));
}

const fullest = (account: AccountView): number =>
  orderedWindows(account).reduce((most, { bucket }) => Math.max(most, bucket.utilization), -1);

/**
 * The order inside a group. By attention: the standing table's own order (a
 * session spending it, then ready, then a key with room; signed out before a
 * login ending before a twin), then the order the accounts were registered in.
 */
function sorted(rows: AccountRow[], sort: AccountSort): AccountRow[] {
  const at = new Map(rows.map((row, i) => [row, i]));
  const registered = (a: AccountRow, b: AccountRow) => at.get(a)! - at.get(b)!;
  const rank = (row: AccountRow) => ACCOUNT_STANDINGS.indexOf(row.view.standing);
  const by: Record<AccountSort, (a: AccountRow, b: AccountRow) => number> = {
    attention: (a, b) => rank(a) - rank(b) || registered(a, b),
    name: (a, b) => accountName(a.account).localeCompare(accountName(b.account)) || registered(a, b),
    fullest: (a, b) => fullest(b.account) - fullest(a.account) || registered(a, b),
  };
  return [...rows].sort(by[sort]);
}

/** The rows in the design's groups, in the design's order, an empty group left out. */
export function groupAccounts(
  rows: readonly AccountRow[],
  sort: AccountSort = 'attention',
): AccountGroupRows[] {
  return ACCOUNT_GROUPS.map((group) => ({
    group,
    label: ACCOUNT_GROUP_LABELS[group],
    rows: sorted(
      rows.filter((row) => row.view.group === group),
      sort,
    ),
  })).filter((entry) => entry.rows.length > 0);
}

/**
 * The head's counts, as words drawn apart. Who can take work and who needs a
 * person are always said; a clock, a pause and a running session only when one
 * stands. A session is counted on the account it runs as.
 */
export function countItems(rows: readonly AccountRow[]): { id: string; count: number; words: string }[] {
  const inGroup = (group: AccountGroup) => rows.filter((row) => row.view.group === group).length;
  const canTake = inGroup('can-take-work');
  const needYou = inGroup('needs-you');
  const waiting = inGroup('waits-on-clock');
  const paused = rows.filter((row) => row.view.standing === 'paused').length;
  const sessions = rows.reduce((sum, row) => sum + (row.account.sessions ?? 0), 0);
  return [
    { id: 'can-take-work', count: canTake, words: 'can take work' },
    { id: 'need-you', count: needYou, words: needYou === 1 ? 'needs you' : 'need you' },
    { id: 'waits-on-clock', count: waiting, words: waiting === 1 ? 'waits on its clock' : 'wait on a clock' },
    { id: 'paused', count: paused, words: 'paused' },
    { id: 'sessions', count: sessions, words: sessions === 1 ? 'session running' : 'sessions running' },
  ].filter((item) => item.count > 0 || item.id === 'can-take-work' || item.id === 'need-you');
}
