/**
 * Settings ▸ Accounts — the words the page draws, pure, so a test reads the same
 * ones (quiet-console phase 22; steady-console phase 28 moved them out of
 * `accounts.tsx` when the page became tower strips).
 */

import { SPILL_LAND_MAX_PCT, burnPhrase, trendPhrase } from '@shared/ops-vocab.js';
import { loginGroups } from '@shared/account-standing.js';
import { describeWord } from '@shared/status-model.js';
import type { AccountProbe, AccountStanding, AccountView, BucketForecast, UsageBucket } from '@/data/api';
import { duration, plural } from '@/lib/format';
import { accountName, bucketLabel } from '@/shell/limits';

/** Why a press that changes what a run may spend cannot be made here. */
export const NEEDS_FLAG = 'Start the console with --allow-accounts to change an account.';

/** A server's short reason as a sentence of its own: capitalised, and ended. */
export function sentenceOf(words: string): string {
  const said = `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  return /[.!?]$/.test(said) ? said : `${said}.`;
}

/** A link in a sentence. */
export const LINK_CLASS =
  'tap-line text-ink underline decoration-ink-faint underline-offset-2 hover:decoration-ink';

/** What kind of login an account is, in words. */
export function accountKindWords(account: Pick<AccountView, 'kind' | 'builtIn'>): string {
  if (account.builtIn || account.kind === 'default') return 'This machine’s own claude login';
  return account.kind === 'token' ? 'A long-lived setup token' : 'A profile signed in from this console';
}

/**
 * An account's windows in a stable order: the session window first (it moves
 * fastest and stops a run mid-phase), then the all-model week, then each
 * per-model week by name. Bucket names are data, not schema — whatever ships
 * next is drawn by its key.
 */
export function orderedWindows(account: AccountView): { key: string; bucket: UsageBucket }[] {
  const rank = (key: string): number =>
    key === 'five_hour' ? 0 : key === 'seven_day' ? 1 : key.startsWith('seven_day') ? 2 : 3;
  return Object.entries(account.usage?.buckets ?? {})
    .map(([key, bucket]) => ({ key, bucket }))
    .sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
}

/** A window's name on the row, short — the meter's accessible name keeps the whole one. */
export function shortWindowLabel(key: string): string {
  if (key === 'five_hour') return '5-hour';
  if (key === 'seven_day') return 'Weekly';
  // A model's own week is named by the model; its meter's accessible name keeps the whole words.
  const model = /^seven_day_(.+)$/.exec(key)?.[1];
  if (model) return `${model.charAt(0).toUpperCase()}${model.slice(1).replace(/_/g, ' ')}`;
  return bucketLabel(key);
}

/** A time of day, in the reader's own clock. */
const timeOfDay = (at: number | string): string =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/**
 * When a window opens again, as the row says it: a countdown inside a day
 * (`resets in 2h 14m`), the weekday and time past it (`resets Mon 02:00`).
 */
export function resetWords(resetsAt: string, now = Date.now()): string {
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at) || at <= now) return 'reset due';
  const left = at - now;
  if (left < 24 * 60 * 60_000) return `resets in ${duration(left)}`;
  const day = new Date(at).toLocaleDateString(undefined, { weekday: 'short' });
  return `resets ${day} ${timeOfDay(at)}`;
}

/** A plan as the badge says it: `max_20x` → `Max 20×`, `pro` → `Pro`. */
export function planWords(plan: string): string {
  const words = plan.replace(/_/g, ' ').replace(/(\d+)x\b/g, '$1×');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * A window's forecast in words (control-tower phase 92, #33): "and climbing,
 * +4 %/h, walls at about 10:50", "and flat", or nothing while its burn is not
 * measured. The rail's bar and this list say it the same way.
 */
export function forecastWords(forecast: BucketForecast | undefined): string {
  const trend = trendPhrase(forecast);
  if (!forecast || !trend) return '';
  if (forecast.trend !== 'climbing') return trend;
  const burn = burnPhrase(forecast.burnPctPerHour);
  const walls = forecast.wallsAt ? `walls at about ${timeOfDay(forecast.wallsAt)}` : '';
  return [trend, burn, walls].filter(Boolean).join(', ');
}

/** Why a reading is stale: its window has reset since, or the read is simply old (#109). */
export function staleWords(resetsAt: string, now = Date.now()): string {
  const resets = Date.parse(resetsAt);
  return Number.isFinite(resets) && resets <= now ? 'reset since this read' : 'stale';
}

/** The rank's verdict on an account, in words: its place, or why it is out. */
export function standingWords(standing: AccountStanding | undefined): string | null {
  if (!standing) return null;
  if (standing.candidate)
    return standing.rank
      ? `Number ${standing.rank} in the rank an automatic pick walks`
      : 'A candidate for an automatic pick';
  return `Out of the rank: ${standing.why}`;
}

/** What a one-turn check found, as a person reads it: its verdict, the server's reason, and the breaker's move. */
export function probeSentence(
  name: string,
  probe: Pick<AccountProbe, 'status' | 'reason'>,
  moved?: { from: string; to: string },
): string {
  const verdict =
    probe.status === 'ok'
      ? 'it may run work'
      : probe.status === 'fail'
        ? 'it was refused'
        : 'it could not be asked';
  const reason = probe.reason.trim();
  return [
    `Checked ${name}: ${verdict}.`,
    reason && (/[.!?]$/.test(reason) ? reason : `${reason}.`),
    moved && `The breaker moved from ${moved.from} to ${moved.to}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** A moment ahead as a clock: today's time, or the date and time when it is further off. */
export function wallClockWords(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const time = timeOfDay(iso);
  return at.toDateString() === new Date(now).toDateString()
    ? time
    : `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`;
}

/** A day as the row's standing says it — `Login ends 12 Jan` — in the reader's calendar. */
export function dayWords(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? iso
    : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** When a setup token stops working, in the reader's own calendar. */
export function replaceByWords(iso: string): string {
  const when = new Date(iso);
  return Number.isNaN(when.getTime())
    ? iso
    : when.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * When a suspect clears by itself (#541): ahead, the clock and how far off;
 * due, the next good reading. Either way a check the API takes clears it at
 * once — the remedy the row offers beside it.
 */
export function suspectClearsWords(iso: string | undefined, now = Date.now()): string {
  const sooner = '— or at once on a check the API takes.';
  const at = iso ? Date.parse(iso) : NaN;
  if (!iso || !Number.isFinite(at)) return `Clears by itself after half an hour of good readings ${sooner}`;
  const left = at - now;
  return left > 0
    ? `Clears by itself at the first good reading after ${wallClockWords(iso, now)}, in ${duration(left)} ${sooner}`
    : `Clears by itself at the next good reading ${sooner}`;
}

/**
 * When a login itself ends, in words: "signed in until 1 Jan 2027", or "ended
 * 1 Dec 2026" once it has. The end is about a month after the sign-in and no
 * renewal moves it, so the date is the one thing a person plans around.
 */
export function loginEndWords(iso: string, now = Date.now()): string {
  const ends = Date.parse(iso);
  if (!Number.isFinite(ends)) return '';
  return `${ends <= now ? 'ended' : 'signed in until'} ${replaceByWords(iso)}`;
}

/**
 * Registered accounts that are really ONE Claude login: their windows are the same windows, so a
 * switch at a wall moves a run onto the wall it just hit. The one rule is `sameLogin`
 * (`shared/account-standing.js`, steady-console phase 27, #547): the same credential, or the same
 * e-mail in the same organisation. Only two or more NAMED registrations are a duplicate — the
 * machine login signed in as a registered profile is one account with two names, never a warning.
 */
export function duplicateIdentities(accounts: readonly AccountView[]): { email: string; ids: string[] }[] {
  return loginGroups(accounts)
    .map((group) => group.filter((account) => !account.builtIn))
    .filter((named) => named.length > 1)
    .map((named) => ({
      email:
        named
          .find((account) => account.email)
          ?.email?.trim()
          .toLowerCase() ?? named[0]!.id,
      ids: named.map((account) => account.id),
    }));
}

/** What two registrations of one login cost, said on the later one's strip. */
export function duplicateSentence({ email, ids }: { email: string; ids: readonly string[] }): string {
  return `${ids.join(' and ')} are the same Claude account (${email}). They share one set of windows, so switching between them buys no headroom — a run set to switch at a limit moves onto the wall it just hit. For real failover, register an account with a different login.`;
}

/** The section's lead: how many accounts, and the window closest to its wall. */
export function accountsSituation(accounts: readonly AccountView[]): string {
  if (!accounts.length) return 'No account answered yet.';
  let worst: { account: AccountView; pct: number } | null = null;
  for (const account of accounts) {
    const five = account.usage?.buckets.five_hour?.utilization;
    if (typeof five === 'number' && (!worst || five > worst.pct)) worst = { account, pct: five };
  }
  const count = `${plural(accounts.length, 'account')}.`;
  if (!worst) return `${count} No 5-hour window has been read yet.`;
  // A window credits carry past is not spent (control-tower phase 93, #146): said, as the opened row says it.
  const carried = worst.account.credits?.carrying === true && worst.pct >= 99 ? ', and credits carry it' : '';
  return `${count} The fullest 5-hour window is ${accountName(worst.account)}’s, at ${Math.round(worst.pct)} %${carried}.`;
}

/** The kinds the list's Show narrows to, in the toolbar's words. */
export const ACCOUNT_FILTERS = [
  ['all', 'Every account'],
  ['login', 'Logins'],
  ['token', 'Setup tokens'],
] as const;
export type AccountFilter = (typeof ACCOUNT_FILTERS)[number][0];

/** Does an account belong under a filter word? A login is the machine's own or a signed-in profile. */
export function accountMatchesFilter(account: AccountView, filter: AccountFilter): boolean {
  if (filter === 'all') return true;
  const kind = account.kind as string;
  if (filter === 'login') return account.builtIn || kind === 'default' || kind === 'profile';
  return kind === filter;
}

/** Does an account answer to the search: its name, its email, its id — and, for a key, its provider? */
export function accountMatchesSearch(account: AccountView, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const said = [accountName(account), account.email ?? '', account.id, account.plan ?? ''];
  return said.some((text) => text.toLowerCase().includes(needle));
}

/** The meter's paint: warn at 80, alert at 95 — the thresholds the server announces at. */
export const windowPaint = (pct: number, carried: boolean) =>
  carried
    ? ('running' as const)
    : pct >= 95
      ? ('failed' as const)
      : pct >= 80
        ? ('needs-you' as const)
        : ('done' as const);

/** The line a spill never lands above (`SPILL_LAND_MAX_PCT`): the floor every meter marks. */
export const POOL_FLOOR_PCT = SPILL_LAND_MAX_PCT;

/** A window as its fold says it: its share, when it opens, its burn, and whether the read is stale. */
export function windowWords(
  bucket: UsageBucket,
  forecast: BucketForecast | undefined,
  carried: boolean,
  now = Date.now(),
): string {
  return [
    carried && bucket.utilization >= 99 ? 'on credit' : `${Math.round(bucket.utilization)} % used`,
    resetWords(bucket.resetsAt, now),
    forecastWords(forecast),
    bucket.stale ? staleWords(bucket.resetsAt, now) : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** The Windows fold's head: how many windows, and the one that walls first at this pace. */
export function windowsSummary(account: AccountView): string {
  if (account.usage?.unsupported) return 'Not served for this credential';
  const windows = orderedWindows(account);
  if (!windows.length) return 'No usage read yet';
  const count = plural(windows.length, 'window');
  const forecast = account.forecast;
  if (!forecast?.wallsAt || !forecast.bucket) return count;
  const name = shortWindowLabel(forecast.bucket).toLowerCase();
  return `${count}, the ${name} one walls at about ${timeOfDay(forecast.wallsAt)} at this pace`;
}

/** The Login fold's head: how long the login lasts, or what stands in its way. */
export function loginSummary(account: AccountView): string {
  if (account.signingIn) return 'Sign-in open';
  if (account.kind === 'token' && account.tokenExpiresAt)
    return `Replace it by ${replaceByWords(account.tokenExpiresAt)}`;
  const login = account.loginState ?? account.authState;
  const ends = account.loginEndsAt && login !== 'signed-out' ? loginEndWords(account.loginEndsAt) : '';
  if (ends) return `${ends.charAt(0).toUpperCase()}${ends.slice(1)}`;
  return describeWord('auth', account.authState).label;
}

/** The Identity fold's head: what the account is, its plan and its organisation. */
export function identitySummary(account: AccountView): string {
  const kind =
    account.builtIn || account.kind === 'default'
      ? 'This machine’s login'
      : account.kind === 'token'
        ? 'Setup token'
        : 'Subscription';
  return [kind, account.plan ? planWords(account.plan) : '', account.org ?? ''].filter(Boolean).join(', ');
}

/** The Credits and caps fold's head. */
export function creditsSummary(account: AccountView): string {
  const credits = account.credits;
  const words = !credits
    ? 'Credit state unknown'
    : credits.carrying
      ? 'Using credits'
      : credits.allowed
        ? 'Credits allowed'
        : 'Credits off';
  return words;
}

/** Why a profile cannot be signed out now — the server's own refusal (#548), or nothing. */
export function signOutRefusal(account: AccountView): string | null {
  const paying = account.paying ?? [];
  const sessions = account.sessions ?? 0;
  if (!paying.length && !sessions) return null;
  const named = paying.length ? paying.map((run) => run.slug).join(', ') : plural(sessions, 'live session');
  return `${accountName(account)} pays for ${named} right now — stop it or move it to another account, then sign out.`;
}
