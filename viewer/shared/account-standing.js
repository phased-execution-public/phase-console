/**
 * An account's STANDING (steady-console phase 27; #545, #547, N-26) — one word
 * for where a registration stands, the group Settings ▸ Accounts files it
 * under, the one door that answers it and whether a start may be put on it —
 * and the ONE rule that says when two registrations are one login.
 *
 * The words are the signed design's, word for word
 * (`docs/plans/steady-console-design/design-spec.md` §2). The launch pickers,
 * the account rows, the server's Your-turn items and the pool all read them
 * here, so a picker can no longer offer a login its row calls signed out
 * (#545), and the pool, the duplicate banner and the alias can no longer
 * disagree about which two names are one login (#547, N-26).
 *
 * Precedence — `standingOf` answers the FIRST standing that holds, in this
 * order: `not-used`, `paused`, `retired`, `signing-in`, `signed-out`,
 * `same-login`, `login-ending`, `set-aside`, `cap-reached`, `at-limit`,
 * `in-use`, `has-room`, `ready`. A login nobody could read (`loginState` and
 * `authState` absent or `unknown`) is never `signed-out`: what could not be
 * read is never an answer (Rule 1).
 *
 * Both editions. The arms that read an API key's standing or a person's pause
 * are Pro; the words stay in both trees so a free reader never meets a word it
 * cannot name.
 */

import { LOGIN_END_WARN_MS, WALL_PCT } from './ops-vocab.js';

/**
 * Every standing, in the design's order (the table's rows top to bottom).
 * @typedef {(typeof ACCOUNT_STANDINGS)[number]} AccountStandingWord
 */
export const ACCOUNT_STANDINGS = Object.freeze(
  /** @type {const} */ ([
    'in-use',
    'ready',
    'has-room',
    'at-limit',
    'cap-reached',
    'set-aside',
    'signed-out',
    'login-ending',
    'same-login',
    'signing-in',
    'retired',
    'paused',
    'not-used',
  ]),
);

/**
 * The groups Settings ▸ Accounts files a standing under, in the order the page
 * draws them. Amber lives only in `needs-you`: an account near its limit is
 * not a summons.
 * @typedef {(typeof ACCOUNT_GROUPS)[number]} AccountGroup
 */
export const ACCOUNT_GROUPS = Object.freeze(
  /** @type {const} */ (['needs-you', 'can-take-work', 'waits-on-clock', 'set-aside']),
);

/** What each group is called on the page. @type {Readonly<Record<AccountGroup, string>>} */
export const ACCOUNT_GROUP_LABELS = Object.freeze({
  'needs-you': 'Needs you',
  'can-take-work': 'Can take work',
  'waits-on-clock': 'Waits on its clock',
  'set-aside': 'Set aside',
});

/**
 * The one door each standing offers, keyed by its id. `remove` is labelled with
 * the registration it removes (`Remove <name>`) where a standing names it.
 * @typedef {keyof typeof ACCOUNT_DOORS} AccountDoor
 */
export const ACCOUNT_DOORS = Object.freeze({
  refresh: Object.freeze({ label: 'Refresh' }),
  test: Object.freeze({ label: 'Test' }),
  'raise-cap': Object.freeze({ label: 'Raise the cap' }),
  'probe-entitlement': Object.freeze({ label: 'Probe entitlement' }),
  'sign-in': Object.freeze({ label: 'Sign in again' }),
  remove: Object.freeze({ label: 'Remove' }),
  continue: Object.freeze({ label: 'Continue' }),
  resume: Object.freeze({ label: 'Resume' }),
  'use-again': Object.freeze({ label: 'Use it again' }),
});

/**
 * Each standing's status word (the paint, `shared/status-vocab.js` `UI_STATES`),
 * its group, its door, and whether a start may NOT be put on it.
 * @typedef {{ state: 'running' | 'done' | 'waiting' | 'needs-you' | 'failed' | 'skipped'; group: AccountGroup; door: AccountDoor; refusesStart: boolean }} StandingMeta
 * @type {Readonly<Record<AccountStandingWord, Readonly<StandingMeta>>>}
 */
export const STANDING_META = Object.freeze({
  'in-use': Object.freeze({ state: 'running', group: 'can-take-work', door: 'refresh', refusesStart: false }),
  ready: Object.freeze({ state: 'done', group: 'can-take-work', door: 'refresh', refusesStart: false }),
  'has-room': Object.freeze({ state: 'done', group: 'can-take-work', door: 'test', refusesStart: false }),
  'at-limit': Object.freeze({
    state: 'waiting',
    group: 'waits-on-clock',
    door: 'refresh',
    refusesStart: false,
  }),
  'cap-reached': Object.freeze({
    state: 'waiting',
    group: 'waits-on-clock',
    door: 'raise-cap',
    refusesStart: true,
  }),
  'set-aside': Object.freeze({
    state: 'waiting',
    group: 'waits-on-clock',
    door: 'probe-entitlement',
    refusesStart: true,
  }),
  'signed-out': Object.freeze({
    state: 'needs-you',
    group: 'needs-you',
    door: 'sign-in',
    refusesStart: true,
  }),
  'login-ending': Object.freeze({
    state: 'needs-you',
    group: 'needs-you',
    door: 'sign-in',
    refusesStart: false,
  }),
  'same-login': Object.freeze({
    state: 'needs-you',
    group: 'needs-you',
    door: 'remove',
    refusesStart: false,
  }),
  'signing-in': Object.freeze({ state: 'running', group: 'needs-you', door: 'continue', refusesStart: true }),
  retired: Object.freeze({
    state: 'failed',
    group: 'set-aside',
    door: 'probe-entitlement',
    refusesStart: true,
  }),
  paused: Object.freeze({ state: 'skipped', group: 'set-aside', door: 'resume', refusesStart: true }),
  'not-used': Object.freeze({ state: 'skipped', group: 'set-aside', door: 'use-again', refusesStart: true }),
});

/**
 * What `standingOf` and `sameLogin` read from an account — the wire's
 * `AccountView` satisfies it, and so does the server's.
 * @typedef {object} StandingFacts
 * @property {string} id
 * @property {string} [name]
 * @property {string} [kind]
 * @property {boolean} [builtIn]
 * @property {string} [email]
 * @property {string} [orgId]
 * @property {string} [credential]
 * @property {string} [authState]
 * @property {string} [loginState]
 * @property {string} [loginEndsAt]
 * @property {{ state?: string; until?: string; clearsAt?: string; reason?: string; quarantine?: { at?: string; strikes?: number; reason?: string } }} [entitlement]
 * @property {{ buckets?: Record<string, { utilization?: number; resetsAt?: string }> }} [usage]
 * @property {Record<string, string>} [limitedUntil]
 * @property {number} [sessions] - live sessions running as the account now
 * @property {{ sessionId?: string; since?: string } | null} [signingIn]
 * @property {{ at?: string; by?: string } | null} [notUsed] - a person marked it *Not used here* (N-26)
 * @property {{ name: string; retiredAt: string }} [tombstone]
 * @property {{ enabled?: boolean }} [settings] - Pro: the pool's settings (`enabled: false` is paused)
 * @property {{ standing: string; why?: string }} [standing] - Pro: an API key's standing with the pool
 */

/**
 * One account's standing, read now.
 * @typedef {object} AccountStandingView
 * @property {AccountStandingWord} standing
 * @property {string} words - the design's words, its clock filled in (`At its limit until 14:05Z`)
 * @property {StandingMeta['state']} state
 * @property {AccountGroup} group
 * @property {{ id: AccountDoor; label: string }} door
 * @property {boolean} refusesStart
 * @property {string | null} why - the sentence behind the word, when there is more to say than the word
 * @property {string} [until] - ISO — when a clock ends the standing (`at-limit`, `set-aside`)
 * @property {string} [sameAs] - `same-login`: the id of the earlier registration of the login
 */

/**
 * @typedef {object} StandingContext
 * @property {readonly StandingFacts[]} [accounts] - every registration, in registration order — `same-login` reads it
 * @property {number} [now] - epoch ms; `Date.now()` when absent
 * @property {(iso: string) => string} [clock] - an instant's words; `14:05Z` (UTC, marked) when absent
 * @property {(iso: string) => string} [day] - a day's words; `Dec 16` (UTC) when absent
 */

const MONTHS = Object.freeze([
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]);

/** `Dec 16` — a day as an account row says it, in UTC. @param {string} iso @returns {string} */
function dayWords(iso) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const d = new Date(at);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/**
 * `14:05Z` on the day it is read, `Dec 16 14:05Z` on any other — UTC, and
 * marked so (the status model's precedent).
 * @param {number} now @returns {(iso: string) => string}
 */
function clockFor(now) {
  return (iso) => {
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) return '';
    const d = new Date(at);
    const n = new Date(now);
    const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}Z`;
    const sameDay =
      d.getUTCFullYear() === n.getUTCFullYear() &&
      d.getUTCMonth() === n.getUTCMonth() &&
      d.getUTCDate() === n.getUTCDate();
    return sameDay ? hm : `${dayWords(iso)} ${hm}`;
  };
}

/** The name a person knows a registration by. @param {StandingFacts} account @returns {string} */
export function accountName(account) {
  return account.name || account.id;
}

/** @param {string | undefined} email @returns {string} */
function foldEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/**
 * Are two registrations ONE login (#547)? Yes when their credentials'
 * fingerprints are equal, or when their emails are equal (case folded) and
 * their organisations are equal (both absent is equal). A registration nobody
 * could read — no credential, no email — is one login with nothing but itself.
 * @param {Pick<StandingFacts, 'id' | 'credential' | 'email' | 'orgId'> | null | undefined} a
 * @param {Pick<StandingFacts, 'id' | 'credential' | 'email' | 'orgId'> | null | undefined} b
 * @returns {boolean}
 */
export function sameLogin(a, b) {
  if (!a || !b) return false;
  if (a.id && a.id === b.id) return true;
  if (a.credential && b.credential && a.credential === b.credential) return true;
  const ea = foldEmail(a.email);
  if (!ea || ea !== foldEmail(b.email)) return false;
  return (a.orgId || '') === (b.orgId || '');
}

/**
 * Every registration filed under its login (#547): `sameLogin` closed over
 * transitively, so three names of which only the first and the last share a
 * credential while the middle shares an email are still one login. Every
 * account sits in exactly one group; groups come in the order of their first
 * member, members in the order given.
 * @template {Pick<StandingFacts, 'id' | 'credential' | 'email' | 'orgId'>} T
 * @param {readonly T[]} accounts
 * @returns {T[][]}
 */
export function loginGroups(accounts) {
  const list = [...accounts];
  const parent = list.map((_, i) => i);
  /** @param {number} i @returns {number} */
  const find = (i) => {
    let at = i;
    while (parent[at] !== at) {
      parent[at] = parent[/** @type {number} */ (parent[at])] ?? at;
      at = /** @type {number} */ (parent[at]);
    }
    return at;
  };
  for (let i = 1; i < list.length; i++) {
    for (let j = 0; j < i; j++) {
      if (!sameLogin(list[i], list[j])) continue;
      const ri = find(i);
      const rj = find(j);
      if (ri !== rj) parent[Math.max(ri, rj)] = Math.min(ri, rj);
    }
  }
  /** @type {Map<number, T[]>} */
  const groups = new Map();
  list.forEach((account, i) => {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(account);
    else groups.set(root, [account]);
  });
  return [...groups.values()];
}

/**
 * The registration a login group is known by (N-26): its first NAMED
 * registration — the machine login answering as a registered profile is that
 * profile's alias, one account under two names — else its first member.
 * @template {Pick<StandingFacts, 'id' | 'builtIn' | 'tombstone'>} T
 * @param {readonly T[]} group @returns {T | null}
 */
export function primaryOf(group) {
  return group.find((a) => !a.builtIn && !a.tombstone) ?? group[0] ?? null;
}

/**
 * The earlier NAMED registration this one repeats, or null (N-26). The machine
 * login is never named here: a registration of the machine's own login is its
 * ALIAS — one account under two names — and never a summons. Two named
 * registrations of one login are the duplicate, read by the LATER of the two.
 * @param {StandingFacts} account @param {readonly StandingFacts[]} accounts
 * @returns {StandingFacts | null}
 */
export function earlierTwinOf(account, accounts) {
  if (account.builtIn || account.tombstone) return null;
  for (const other of accounts) {
    if (other.id === account.id) return null;
    if (other.builtIn || other.tombstone) continue;
    if (sameLogin(account, other)) return other;
  }
  return null;
}

/** @param {string | undefined} word @returns {boolean} */
const unread = (word) => word === undefined || word === 'unknown';

/**
 * When the account is at a wall: the LATEST end among its live windows at
 * `WALL_PCT` and its learned limits still ahead — every one must pass before
 * it takes work again. Null when nothing walls it.
 * @param {StandingFacts} account @param {number} now @returns {string | null}
 */
export function limitedUntilOf(account, now) {
  let latest = -Infinity;
  /** @type {string | null} */
  let iso = null;
  const consider = (/** @type {string | undefined} */ at) => {
    const ms = at ? Date.parse(at) : NaN;
    if (Number.isFinite(ms) && ms > now && ms > latest) {
      latest = ms;
      iso = /** @type {string} */ (at);
    }
  };
  for (const bucket of Object.values(account.usage?.buckets ?? {})) {
    if (typeof bucket?.utilization === 'number' && bucket.utilization >= WALL_PCT) consider(bucket.resetsAt);
  }
  for (const until of Object.values(account.limitedUntil ?? {})) consider(until);
  return iso;
}

/**
 * Build one view from a standing word and what it says.
 * @param {AccountStandingWord} standing @param {string} words
 * @param {{ why?: string | null; until?: string | null; sameAs?: string; doorLabel?: string }} [extra]
 * @returns {AccountStandingView}
 */
function view(standing, words, extra = {}) {
  const meta = STANDING_META[standing];
  /** @type {AccountStandingView} */
  const out = {
    standing,
    words,
    state: meta.state,
    group: meta.group,
    door: { id: meta.door, label: extra.doorLabel ?? ACCOUNT_DOORS[meta.door].label },
    refusesStart: meta.refusesStart,
    why: extra.why ?? null,
  };
  if (extra.until) out.until = extra.until;
  if (extra.sameAs) out.sameAs = extra.sameAs;
  return out;
}

/**
 * Where one account stands now — the first standing that holds, in the
 * precedence the module's head gives.
 * @param {StandingFacts} account
 * @param {StandingContext} [ctx]
 * @returns {AccountStandingView}
 */
export function standingOf(account, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const clock = ctx.clock ?? clockFor(now);
  const day = ctx.day ?? dayWords;
  const entitlement = account.entitlement ?? {};

  // A person said this console does not use it (N-26): out of every pool and every item.
  if (account.notUsed) {
    return view('not-used', 'Not used', {
      why: account.notUsed.by ? `marked not used here by ${account.notUsed.by}` : 'marked not used here',
    });
  }


  // The breaker retired the credential, or quarantined it after its refusals.
  const quarantine = entitlement.quarantine;
  if (quarantine) {
    const strikes = Number(quarantine.strikes) || 0;
    return view(
      'retired',
      `Retired — quarantined after ${strikes} credential refusal${strikes === 1 ? '' : 's'} in a day`,
      {
        why: quarantine.reason ?? null,
      },
    );
  }
  if (entitlement.state === 'retired') return view('retired', 'Retired', { why: entitlement.reason ?? null });

  if (account.signingIn) return view('signing-in', 'Signing in', { why: 'a sign-in is open for it' });

  // Signed out: the login's own word says so, or its end has passed — never on a login nobody read.
  const login = account.loginState ?? account.authState;
  const endsMs = account.loginEndsAt ? Date.parse(account.loginEndsAt) : NaN;
  if (!unread(login)) {
    if (login === 'signed-out' || login === 'expired') {
      return view('signed-out', 'Signed out', {
        why: login === 'expired' ? 'its login expired' : 'it holds no login',
      });
    }
    if (Number.isFinite(endsMs) && endsMs <= now) {
      return view('signed-out', 'Signed out', {
        why: `its login ended ${day(/** @type {string} */ (account.loginEndsAt))}`,
      });
    }
  }

  // The later of two named registrations of one login (N-26: the machine login's is an alias).
  const twin = earlierTwinOf(account, ctx.accounts ?? []);
  if (twin) {
    return view('same-login', `Same login as ${accountName(twin)}`, {
      why: `${accountName(account)} and ${accountName(twin)} are one login; their limits are one`,
      sameAs: twin.id,
      doorLabel: `Remove ${accountName(account)}`,
    });
  }

  if (!unread(login) && Number.isFinite(endsMs) && endsMs - now <= LOGIN_END_WARN_MS) {
    const ends = /** @type {string} */ (account.loginEndsAt);
    return view('login-ending', `Login ends ${day(ends)}`, {
      why: 'only a new sign-in moves its end',
      until: ends,
    });
  }

  // Set aside on a clock: a suspect retirement (clears at `clearsAt`) or a cooling credential (`until`).
  if (entitlement.state === 'suspect' || entitlement.state === 'cooling') {
    const clears = entitlement.state === 'suspect' ? entitlement.clearsAt : entitlement.until;
    return view('set-aside', clears ? `Set aside, clears ${clock(clears)}` : 'Set aside', {
      why: entitlement.reason ?? null,
      until: clears ?? null,
    });
  }


  const walledUntil = limitedUntilOf(account, now);
  if (walledUntil) {
    return view('at-limit', `At its limit until ${clock(walledUntil)}`, { until: walledUntil });
  }

  const unreadWhy = account.kind !== 'api' && unread(login) ? 'its login could not be read' : null;
  if ((account.sessions ?? 0) > 0) {
    const n = /** @type {number} */ (account.sessions);
    return view('in-use', 'In use', { why: unreadWhy ?? `${n} session${n === 1 ? '' : 's'} running as it` });
  }
  return view('ready', 'Ready', { why: unreadWhy });
}

/**
 * Does a run expected to last `spanMs` from now outlive the login it would
 * start on (#545)? The sentence the launch picker shows under its choice, or
 * null when the login outlasts the span or names no end.
 * @param {Pick<StandingFacts, 'loginEndsAt'> & Partial<StandingFacts>} account
 * @param {{ now?: number; spanMs?: number | null; day?: (iso: string) => string }} [ctx]
 * @returns {string | null}
 */
/**
 * The causes an account raises a Your turn item for (steady-console phase 27, #546), in the order
 * the page lists them: the login's three raise `sign-in` items, the breaker's two `account` items.
 */
export const ACCOUNT_ITEM_CAUSES = Object.freeze([
  'signed-out',
  'login-ended',
  'login-ending',
  'retired',
  'quarantined',
]);

/**
 * Every cause standing on `account` now — one item each (Rule 7), so a retired account whose login
 * also ended raises two. None for an account marked not used (N-26), and no login cause for a login
 * nobody read (Rule 1). `words` finish the sentence "<name> …".
 *
 * @param {StandingFacts} account
 * @param {{ now?: number, day?: (iso: string) => string }} [ctx]
 * @returns {{ cause: (typeof ACCOUNT_ITEM_CAUSES)[number], kind: 'sign-in' | 'account', words: string, until?: string }[]}
 */
export function accountCauses(account, ctx = {}) {
  if (account.notUsed) return [];
  const now = ctx.now ?? Date.now();
  const day = ctx.day ?? dayWords;
  /** @type {{ cause: (typeof ACCOUNT_ITEM_CAUSES)[number], kind: 'sign-in' | 'account', words: string, until?: string }[]} */
  const out = [];
  const login = account.loginState ?? account.authState;
  const ends = account.loginEndsAt;
  const endsMs = ends ? Date.parse(ends) : NaN;
  if (!unread(login)) {
    if (login === 'signed-out') {
      out.push({ cause: 'signed-out', kind: 'sign-in', words: 'is signed out' });
    } else if (login === 'expired' || (Number.isFinite(endsMs) && endsMs <= now)) {
      const words =
        ends && endsMs <= now ? `has a login that ended ${day(ends)}` : 'has a login that expired';
      out.push({ cause: 'login-ended', kind: 'sign-in', words });
    } else if (ends && Number.isFinite(endsMs) && endsMs - now <= LOGIN_END_WARN_MS) {
      out.push({
        cause: 'login-ending',
        kind: 'sign-in',
        words: `has a login that ends ${day(ends)}`,
        until: ends,
      });
    }
  }
  const entitlement = account.entitlement ?? {};
  if (entitlement.quarantine) {
    const strikes = Number(entitlement.quarantine.strikes) || 0;
    const words = `is quarantined after ${strikes} credential refusal${strikes === 1 ? '' : 's'} in a day`;
    out.push({ cause: 'quarantined', kind: 'account', words });
  } else if (entitlement.state === 'retired') {
    out.push({ cause: 'retired', kind: 'account', words: 'is retired' });
  }
  return out;
}

export function loginEndWarning(account, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const span = ctx.spanMs;
  if (!account.loginEndsAt || typeof span !== 'number' || !(span > 0)) return null;
  const ends = Date.parse(account.loginEndsAt);
  if (!Number.isFinite(ends) || ends <= now || now + span <= ends) return null;
  const day = ctx.day ?? dayWords;
  return `Its login ends ${day(account.loginEndsAt)}, before this work is likely to finish — sign it in again first, or pick another account.`;
}
