/**
 * One Claude account's strip (steady-console phase 28, the signed design's §2
 * and §3): its standing as `standingOf` answers it — the edge, the lead badge,
 * the ONE door — its windows as meters on the row, what it pays for, and,
 * opened, its six folds (`accounts-folds.tsx`).
 */

import { Copy, LogIn, SquareTerminal, UserRound, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { LOGIN_END_WARN_MS } from '@shared/ops-vocab.js';
import type { AccountStandingView } from '@shared/account-standing.js';
import { useAccountRefresh, useAccountsCache } from '@/data/accounts';
import { api, type AccountView } from '@/data/api';
import { plural } from '@/lib/format';
import { accountName, bucketLabel, meterWords } from '@/shell/limits';
import { navigate, planHref, sessionsHref } from '@/shell/routes';
import { Button, RelativeTime, toast } from '@/ui';
import { ConfirmButton } from '@/ui/confirm';
import { AccountStatus } from '@/ui/status';
import { useSignIn } from './account-repair';
import { useProbe } from './accounts-entitlement';
import { AccountFolds, DEFAULT_FOLDS, FOLD_IDS } from './accounts-folds';
import { FactPill, MeterLine, MeterSentence, Meters, StripFrame, type StripKeep } from './accounts-frame';
import type { AccountRow } from './accounts-groups';
import {
  LINK_CLASS,
  NEEDS_FLAG,
  accountKindWords,
  duplicateIdentities,
  duplicateSentence,
  orderedWindows,
  planWords,
  resetWords,
  sentenceOf,
  shortWindowLabel,
  windowPaint,
} from './accounts-words';
import { failureWords } from './setting';

/** The standings whose windows say nothing about taking work: one sentence instead of meters. */
const UNMETERED = new Set(['signed-out', 'signing-in', 'retired', 'paused', 'not-used']);

/** The tick on every window's meter: the floor a spill never lands above, where there is a pool. */
const FLOOR: { mark?: { at: number; label: string } } = {};

/** A meter that cannot read says so beside the standing's reason: two causes, one sentence. */
const meterTrouble = (account: AccountView): string =>
  account.meter === 'broken' || account.meter === 'unsupported' || account.usage?.unsupported
    ? `; ${meterWords(account)}`
    : '';

/** The kind's plate: a person's profile, the machine's terminal, or a second copy of a login. */
export function plateOf(account: AccountView, view: AccountStandingView): LucideIcon {
  if (view.standing === 'same-login') return Copy;
  return account.builtIn || account.kind === 'default' ? SquareTerminal : UserRound;
}

/** The windows on the row — or, with nothing to meter, the one sentence that says why. */
function RowMeters({
  account,
  view,
  accounts,
}: {
  account: AccountView;
  view: AccountStandingView;
  accounts: readonly AccountView[];
}) {
  if (view.standing === 'same-login') {
    const pair = duplicateIdentities(accounts).find(({ ids }) => ids.includes(account.id));
    return (
      <MeterSentence>{pair ? duplicateSentence(pair) : sentenceOf(view.why ?? view.words)}</MeterSentence>
    );
  }
  if (UNMETERED.has(view.standing))
    return <MeterSentence>{sentenceOf(`${view.why ?? view.words}${meterTrouble(account)}`)}</MeterSentence>;
  const windows = orderedWindows(account);
  if (!windows.length) return <MeterSentence>No meters: {meterWords(account)}.</MeterSentence>;
  const carried = account.credits?.carrying === true;
  return (
    <Meters>
      {windows.map(({ key, bucket }) => (
        <MeterLine
          key={key}
          meterKey={key}
          label={shortWindowLabel(key)}
          name={`${accountName(account)}: ${bucketLabel(key)}`}
          value={bucket.utilization}
          max={100}
          paint={windowPaint(bucket.utilization, carried)}
          reading={carried && bucket.utilization >= 99 ? 'on credit' : `${Math.round(bucket.utilization)} %`}
          note={resetWords(bucket.resetsAt)}
          mark={FLOOR.mark}
        />
      ))}
    </Meters>
  );
}

/**
 * What the account is doing now, in a line: the runs it pays for, or why nothing
 * runs on it. `inWalk` is the pool's verdict — unknown where there is no pool.
 */
function Activity({
  account,
  view,
  inWalk,
}: {
  account: AccountView;
  view: AccountStandingView;
  inWalk: boolean | undefined;
}) {
  const paying = account.paying ?? [];
  if (paying.length) {
    return (
      <>
        pays for{' '}
        {paying.map((run, index) => {
          const lanes = account.forecast?.burning.find((one) => one.runId === run.runId)?.lanes ?? [];
          return (
            <span key={run.runId}>
              {index ? ', ' : ''}
              <a className={LINK_CLASS} href={planHref(run.slug, 'run')}>
                {run.slug}
              </a>
              {lanes.length ? ` phase ${lanes.join(', ')}` : ''}
            </span>
          );
        })}
      </>
    );
  }
  const sessions = account.sessions ?? 0;
  if (sessions > 0) return <>{plural(sessions, 'session')} running</>;
  if (view.group === 'waits-on-clock') return <>skipped until its clock</>;
  if (inWalk === false) return <>in no pool</>;
  // With no pool to ask, an account set aside or waiting on a person says nothing rather than “idle”.
  return inWalk === undefined && view.group !== 'can-take-work' ? null : <>idle</>;
}

/** When the numbers were last read — or, for a retired account, when the API was last asked. */
function Clock({ account, view }: { account: AccountView; view: AccountStandingView }) {
  if (view.standing === 'retired' && account.probe) {
    return (
      <>
        last probe <RelativeTime at={account.probe.at} />
      </>
    );
  }
  if (!account.usage?.fetchedAt) return null;
  return (
    <>
      read <RelativeTime at={account.usage.fetchedAt} />
    </>
  );
}

/** *Login ends in N days*: said early, before the standing itself turns (two warning spans out). */
export function loginSoonWords(
  account: AccountView,
  view: AccountStandingView,
  now = Date.now(),
): string | null {
  if (view.standing === 'login-ending' || view.standing === 'signed-out' || !account.loginEndsAt) return null;
  const left = Date.parse(account.loginEndsAt) - now;
  if (!(left > 0) || left > 2 * LOGIN_END_WARN_MS) return null;
  return `Login ends in ${plural(Math.max(1, Math.round(left / 86_400_000)), 'day')}`;
}

/* ------------------------------------------------------------------ *
 * The one door
 * ------------------------------------------------------------------ */

function RefreshDoor({ account }: { account: AccountView }) {
  const { refresh, busy } = useAccountRefresh(account.id);
  return (
    <Button size="sm" disabled={busy} onClick={() => void refresh()}>
      {busy ? 'Reading…' : 'Refresh'}
    </Button>
  );
}

function SignInDoor({
  account,
  view,
  allowed,
  onOpenLogin,
}: {
  account: AccountView;
  view: AccountStandingView;
  allowed: boolean;
  onOpenLogin: () => void;
}) {
  const login = useSignIn(account, onOpenLogin);
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        disabled={!allowed || login.busy}
        title={allowed ? undefined : NEEDS_FLAG}
        // A setup token is replaced, not signed in: its form stands in the Login fold.
        onClick={() => (account.kind === 'token' ? onOpenLogin() : void login.signIn())}
      >
        <LogIn size={14} aria-hidden />
        {login.busy ? 'Opening…' : view.door.label}
      </Button>
      {login.dialog}
    </>
  );
}

function RemoveTwinDoor({
  account,
  view,
  allowed,
}: {
  account: AccountView;
  view: AccountStandingView;
  allowed: boolean;
}) {
  const cache = useAccountsCache();
  const name = accountName(account);
  return (
    <ConfirmButton
      size="sm"
      destructive
      disabled={!allowed}
      title={`Remove ${name}?`}
      description="It is the same Claude login as the other entry, so no run loses headroom. What this machine has learned about the login stays."
      onConfirm={() =>
        void api.accountDelete(account.id).then(
          () => void cache.reread(),
          (error: unknown) => toast(failureWords(error), 'error'),
        )
      }
    >
      {view.door.label}
    </ConfirmButton>
  );
}

function ProbeDoor({
  account,
  view,
  allowed,
}: {
  account: AccountView;
  view: AccountStandingView;
  allowed: boolean;
}) {
  const { probe, checking } = useProbe(account);
  return (
    <Button
      size="sm"
      disabled={!allowed || checking}
      title={allowed ? undefined : NEEDS_FLAG}
      onClick={() => void probe()}
    >
      {checking ? 'Probing…' : view.door.label}
    </Button>
  );
}

function UseAgainDoor({
  account,
  view,
  allowed,
}: {
  account: AccountView;
  view: AccountStandingView;
  allowed: boolean;
}) {
  const cache = useAccountsCache();
  const [busy, setBusy] = useState(false);
  const use = async () => {
    setBusy(true);
    try {
      const out = await api.accountNotUsed(account.id, false);
      cache.put(out.account);
      toast(`${accountName(out.account)} is used here again.`, 'ok');
    } catch (error) {
      toast(failureWords(error), 'error');
    } finally {
      setBusy(false);
      void cache.reread();
    }
  };
  return (
    <Button
      size="sm"
      disabled={!allowed || busy}
      title={allowed ? undefined : NEEDS_FLAG}
      onClick={() => void use()}
    >
      {view.door.label}
    </Button>
  );
}


/** The one door the standing offers (`standingOf`'s), drawn and pressed. */
function StripDoor({
  account,
  view,
  allowed,
  onOpenLogin,
}: {
  account: AccountView;
  view: AccountStandingView;
  allowed: boolean;
  onOpenLogin: () => void;
}): ReactNode {
  let door: ReactNode = null;
  switch (view.door.id) {
    case 'refresh':
      door = <RefreshDoor account={account} />;
      break;
    case 'sign-in':
      door = <SignInDoor account={account} view={view} allowed={allowed} onOpenLogin={onOpenLogin} />;
      break;
    case 'continue':
      door = (
        <Button
          size="sm"
          onClick={() => account.signingIn && navigate(sessionsHref(account.signingIn.sessionId))}
        >
          {view.door.label}
        </Button>
      );
      break;
    case 'remove':
      door = <RemoveTwinDoor account={account} view={view} allowed={allowed} />;
      break;
    case 'probe-entitlement':
      door = <ProbeDoor account={account} view={view} allowed={allowed} />;
      break;
    case 'use-again':
      door = <UseAgainDoor account={account} view={view} allowed={allowed} />;
      break;
  }
  return door;
}

/* ------------------------------------------------------------------ *
 * The strip
 * ------------------------------------------------------------------ */

/**
 * Whether the pool's walk holds an account, asked one account at a time. Unknown where there is no
 * pool, which is every free console: its build keeps the last line alone.
 */
function useWalk(): (account: AccountView) => boolean | undefined {
  return () => undefined;
}

export function AccountStrip({
  row,
  accounts,
  allowed,
  expanded,
  defaultExpanded,
  held,
}: {
  row: AccountRow;
  /** Every account: a twin reads its pair from them. */
  accounts: readonly AccountView[];
  allowed: boolean;
  /** Everything is on: the strip and every fold stand open. */
  expanded?: boolean | undefined;
  defaultExpanded?: boolean | undefined;
  /** What a person opened here, kept by the page — the strip moves group and keeps its place. */
  held: StripKeep;
}) {
  const { account, view } = row;
  const open = held.kept.open ?? defaultExpanded ?? false;
  const folds = held.kept.folds ?? [...DEFAULT_FOLDS];
  const name = accountName(account);
  const soon = loginSoonWords(account, view);
  const inWalk = useWalk()(account);
  const notInWalk = inWalk === false && view.group === 'can-take-work';
  const identity = [account.email && account.email !== name ? account.email : null, account.org]
    .filter(Boolean)
    .join(', ');
  const openLogin = () =>
    held.keep({ open: true, folds: folds.includes('login') ? folds : [...folds, 'login'] });
  return (
    <StripFrame
      accountId={account.id}
      kind={account.kind}
      standing={view.standing}
      paint={view.state}
      icon={plateOf(account, view)}
      name={name}
      chip={account.builtIn ? <FactPill>Machine login</FactPill> : null}
      identity={identity || accountKindWords(account)}
      badges={
        <>
          <AccountStatus standing={view} chrome="tint" />
          {account.plan && <FactPill title="The plan its login holds">{planWords(account.plan)}</FactPill>}
          {soon && <FactPill>{soon}</FactPill>}
          {notInWalk && <FactPill title="No automatic pick walks it">Not in the walk</FactPill>}
        </>
      }
      meters={<RowMeters account={account} view={view} accounts={accounts} />}
      activity={<Activity account={account} view={view} inWalk={inWalk} />}
      clock={
        account.usage?.fetchedAt || (view.standing === 'retired' && account.probe) ? (
          <Clock account={account} view={view} />
        ) : null
      }
      door={<StripDoor account={account} view={view} allowed={allowed} onOpenLogin={openLogin} />}
      open={expanded || open}
      onToggle={() => held.keep({ open: !open })}
      testId={view.standing === 'same-login' ? 'duplicate-identity' : undefined}
    >
      <AccountFolds
        account={account}
        allowed={allowed}
        reread={view.door.id !== 'refresh'}
        open={expanded ? [...FOLD_IDS] : folds}
        onOpenChange={(next) => held.keep({ folds: next })}
      />
    </StripFrame>
  );
}
