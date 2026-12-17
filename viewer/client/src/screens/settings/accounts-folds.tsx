/**
 * An opened account: six fold strips (steady-console phase 28, the signed
 * design's §4) — Windows and forecast · Login · Entitlement · Its place in the
 * pool · Credits and caps · Identity. Each takes the datums the page already
 * had, whole, with their own verbs; nothing here re-derives a rule — every
 * sentence is the server's, or the words this page said before.
 */

import { Coins, Gauge, IdCard, LogIn, ShieldCheck, Waypoints } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { describeWord } from '@shared/status-model.js';
import { useAccountRefresh, useAccountsCache } from '@/data/accounts';
import { api, type AccountView } from '@/data/api';
import { duration, plural } from '@/lib/format';
import { accountName, bucketLabel } from '@/shell/limits';
import { planHref } from '@/shell/routes';
import { Button, Input, KeyValue, Mono, RelativeTime, toast } from '@/ui';
import { Accordion, AccordionItem } from '@/ui/accordion';
import { ConfirmButton } from '@/ui/confirm';
import { AccountStatus } from '@/ui/status';
import { AccountRepair, needsRepair } from './account-repair';
import { EntitlementFacts } from './accounts-entitlement';
import { Note, NotUsedButton, Until } from './accounts-frame';
import {
  LINK_CLASS,
  NEEDS_FLAG,
  accountKindWords,
  creditsSummary,
  identitySummary,
  loginEndWords,
  loginSummary,
  orderedWindows,
  planWords,
  replaceByWords,
  signOutRefusal,
  standingWords,
  windowWords,
  windowsSummary,
} from './accounts-words';
import { CreditsControl, creditWords, spendWords } from './credits';
import { failureWords } from './setting';

/** The six folds, by id, in the design's order. */
export const FOLD_IDS = ['windows', 'login', 'entitlement', 'pool', 'credits', 'identity'] as const;
export type FoldId = (typeof FOLD_IDS)[number];

/** An account opens on its windows — the fold the design draws open. */
export const DEFAULT_FOLDS: readonly string[] = ['windows'];

/* ------------------------------------------------------------------ *
 * Windows and forecast
 * ------------------------------------------------------------------ */

/** A re-read of this account alone, where the strip's one door is something else. */
function ReRead({ account }: { account: AccountView }) {
  const { refresh, busy } = useAccountRefresh(account.id);
  return (
    <Button size="sm" variant="ghost" className="self-start" disabled={busy} onClick={() => void refresh()}>
      {busy ? 'Reading…' : 'Refresh'}
    </Button>
  );
}

function WindowsFacts({ account, reread }: { account: AccountView; reread: boolean }) {
  const usage = account.usage;
  const windows = orderedWindows(account);
  const walls = Object.entries(account.limitedUntil ?? {});
  // A window credits carry past is not spent (control-tower phase 93, #146).
  const carried = account.credits?.carrying === true;
  const forecast = account.forecast;
  const burning = forecast?.burning ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-windows={account.id}>
      {usage?.unsupported ? (
        <Note>
          The usage endpoint does not serve this credential — a limit is learned when a run meets one.
        </Note>
      ) : windows.length ? (
        <KeyValue
          items={windows.map(({ key, bucket }) => [
            bucketLabel(key),
            <span key={key} data-window={key}>
              {windowWords(bucket, forecast?.buckets[key], carried)}
            </span>,
          ])}
        />
      ) : (
        <Note>No usage read yet{usage?.error ? `: ${usage.error}` : ''}.</Note>
      )}
      {walls.map(([bucket, until]) => {
        // Ahead, in the resets' own words: `RelativeTime` says only the past.
        const left = Date.parse(until) - Date.now();
        return (
          <span
            key={bucket}
            className="text-meta text-ink"
            data-testid="wall"
            title={new Date(until).toLocaleString()}
          >
            Hit its {bucketLabel(bucket)} limit; it reopens {left > 0 ? `in ${duration(left)}` : 'now'}.
          </span>
        );
      })}
      {forecast?.wallsAt && (
        <Note testId="forecast-walls">
          At this burn its {forecast.bucket ? bucketLabel(forecast.bucket) : 'first window'} walls at about{' '}
          {new Date(forecast.wallsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
        </Note>
      )}
      {burning.length ? (
        <Note testId="forecast-burning">
          Burning it:{' '}
          {burning.map((run, index) => (
            <span key={run.runId}>
              {index ? ', ' : ''}
              <a className={LINK_CLASS} href={planHref(run.slug, 'run')}>
                {run.slug}
              </a>
              {run.lanes.length ? ` (${plural(run.lanes.length, 'lane')})` : ''}
            </span>
          ))}
        </Note>
      ) : null}
      <span className="flex min-w-0 flex-wrap gap-x-3 text-meta text-ink-muted">
        <span>
          {usage?.fetchedAt ? (
            <>
              read <RelativeTime at={usage.fetchedAt} />
            </>
          ) : (
            'never read here'
          )}
        </span>
        {account.pollEveryMs ? <span>read every {duration(account.pollEveryMs)}</span> : null}
        {account.lastErrorAt ? (
          <span>
            a read failed <RelativeTime at={account.lastErrorAt} live={false} />
          </span>
        ) : null}
      </span>
      {usage?.error && !usage.unsupported && windows.length > 0 && <Note>{usage.error}</Note>}
      {reread && <ReRead account={account} />}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Login
 * ------------------------------------------------------------------ */

/** Sign a profile out (#548): the CLI's own logout — refused in words while a session pays on it. */
function SignOut({ account, allowed }: { account: AccountView; allowed: boolean }) {
  const cache = useAccountsCache();
  const login = account.loginState ?? account.authState;
  if (account.builtIn || account.kind !== 'profile' || account.signedIn === false || login === 'signed-out')
    return null;
  const name = accountName(account);
  const refusal = signOutRefusal(account);
  return (
    <>
      <ConfirmButton
        size="sm"
        variant="ghost"
        disabled={!allowed || refusal !== null}
        title={`Sign ${name} out?`}
        confirmLabel="Sign out"
        cancelLabel="Keep it signed in"
        description="Its own claude auth logout, run in its profile. The registration stays — its name, its settings, its places in every pool — and runs skip it until it is signed in again."
        onConfirm={() =>
          void api
            .accountSignOut(account.id)
            .then(
              (out) => {
                cache.put(out.account);
                toast(`Signed ${name} out.`, 'ok');
              },
              (error: unknown) => toast(failureWords(error), 'error'),
            )
            .finally(() => void cache.reread())
        }
      >
        Sign out
      </ConfirmButton>
      {(refusal ?? (allowed ? null : NEEDS_FLAG)) && (
        <span className="w-full text-meta text-ink-muted" data-testid="sign-out-held">
          {refusal ?? NEEDS_FLAG}
        </span>
      )}
    </>
  );
}

function LoginFacts({ account, allowed }: { account: AccountView; allowed: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
        <AccountStatus auth={account.authState} />
        {account.kind === 'token' && account.tokenExpiresAt && (
          <span
            className="text-meta text-ink-muted"
            title="A setup token lasts a year from when it was added"
          >
            replace it by {replaceByWords(account.tokenExpiresAt)}
          </span>
        )}
        {account.kind !== 'token' && account.loginEndsAt && loginEndWords(account.loginEndsAt) && (
          <span
            className="text-meta text-ink-muted"
            title="A login lasts about a month from the sign-in. Nothing renews it past this date: sign in again before it"
            data-testid="login-ends"
          >
            {loginEndWords(account.loginEndsAt)}
          </span>
        )}
      </span>
      {account.signingIn && (
        <span className="text-meta text-ink-muted" data-testid="sign-in-open">
          Sign-in open, started <RelativeTime at={account.signingIn.since} />
        </span>
      )}
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        {(needsRepair(account) || account.signingIn) && <AccountRepair account={account} allowed={allowed} />}
        <SignOut account={account} allowed={allowed} />
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Its place in the pool
 * ------------------------------------------------------------------ */

/** Where the server's rank puts it, as a row of the fold's table — none where no rank is read. */
function rankRows(account: AccountView): [string, ReactNode][] {
  const words = standingWords(account.breaker);
  if (words === null) return [];
  return [
    [
      'Rank',
      <span key="rank" className="flex min-w-0 flex-col gap-0.5">
        <span>{words}</span>
        {account.breaker && !account.breaker.candidate && account.breaker.until && (
          <Until at={account.breaker.until} className="text-meta text-ink-muted" />
        )}
      </span>,
    ],
  ];
}

/* ------------------------------------------------------------------ *
 * Credits and caps
 * ------------------------------------------------------------------ */


function CreditsFacts({ account, allowed }: { account: AccountView; allowed: boolean }) {
  const credits = account.credits;
  const spend = spendWords(credits);
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-credit-facts={account.id}>
      <span className="text-body text-ink">{creditWords(credits)}</span>
      {spend && <span className="text-meta text-ink-muted">{spend}</span>}
      {credits?.onCredit && <span className="text-meta text-ink">A session is running on credit now.</span>}
      <CreditsControl account={account} allowed={allowed} />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Identity
 * ------------------------------------------------------------------ */

function RenameField({ account, allowed }: { account: AccountView; allowed: boolean }) {
  const cache = useAccountsCache();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(account.name ?? '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setEditing(false);
    if ((draft.trim() || '') === (account.name ?? '')) return;
    setBusy(true);
    try {
      await api.accountRename(account.id, draft.trim());
      toast('Renamed. The id underneath never changes.', 'ok');
    } catch (error) {
      toast(failureWords(error), 'error');
    } finally {
      setBusy(false);
      void cache.reread();
    }
  };
  if (editing) {
    return (
      <form
        className="flex min-w-0 flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Input
          aria-label={`A name for ${accountName(account)}`}
          value={draft}
          placeholder={account.builtIn ? 'machine login' : account.id}
          className="w-full sm:w-56"
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setEditing(false);
          }}
        />
        <Button type="submit" size="sm" variant="ghost">
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </form>
    );
  }
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="min-w-0 break-words text-body text-ink">{account.name ?? 'No name of its own'}</span>
      <Button
        size="sm"
        variant="ghost"
        disabled={!allowed || busy}
        title={allowed ? 'The display name only — the id underneath never changes' : NEEDS_FLAG}
        onClick={() => {
          setDraft(account.name ?? '');
          setEditing(true);
        }}
      >
        Rename
      </Button>
    </span>
  );
}

function RemoveAccount({ account, allowed }: { account: AccountView; allowed: boolean }) {
  const cache = useAccountsCache();
  const name = accountName(account);
  if (account.builtIn) return null;
  const goes =
    account.kind === 'profile'
      ? ', its profile directory and that directory’s login (on macOS, its keychain entry too)'
      : account.kind === 'token'
        ? ' and the stored token'
        : '';
  return (
    <ConfirmButton
      size="sm"
      variant="ghost"
      destructive
      disabled={!allowed}
      title={`Remove ${name}?`}
      confirmLabel="Remove account"
      cancelLabel="Keep it"
      description={`What goes: this console’s registration of it${goes}. What stays: the Anthropic account itself, what this machine learned about its login, and every recorded run. A run paying as it refuses the removal — pause or switch it first.`}
      onConfirm={() =>
        void api
          .accountDelete(account.id)
          .then(
            () => toast(`Removed ${name}.`, 'ok'),
            (error: unknown) => toast(failureWords(error), 'error'),
          )
          .finally(() => void cache.reread())
      }
    >
      Remove
    </ConfirmButton>
  );
}

function IdentityFacts({ account, allowed }: { account: AccountView; allowed: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div data-testid="identity">
        <KeyValue
          items={[
            ['Kind', accountKindWords(account)],
            account.email
              ? ['Resolves to', `${account.email}${account.org ? `, ${account.org}` : ''} now.`]
              : null,
            account.plan ? ['Plan', planWords(account.plan)] : null,
            ['Id', <Mono key="id" value={account.id} />],
            account.orgId
              ? [
                  'Organisation',
                  <span key="org" title="Hashed: accounts that show one share an organisation">
                    {account.orgId}
                  </span>,
                ]
              : null,
            account.credential
              ? [
                  'Fingerprint',
                  <Mono
                    key="fingerprint"
                    value={account.credential}
                    chars={12}
                    title="The login’s fingerprint: two accounts that show one are one login"
                  />,
                ]
              : null,
            account.lastLeftAt
              ? [
                  'Last moved off',
                  <span key="left" className="flex min-w-0 flex-wrap gap-x-3">
                    <RelativeTime at={account.lastLeftAt.at} live={false} />
                    <span className="text-meta text-ink-muted">by {account.lastLeftAt.by}</span>
                    <span className="text-meta text-ink-muted">{account.lastLeftAt.reason}</span>
                  </span>,
                ]
              : null,
            ['Name', <RenameField key="name" account={account} allowed={allowed} />],
          ]}
        />
      </div>
      <div className="flex min-w-0 flex-wrap gap-2">
        <NotUsedButton account={account} allowed={allowed} />
        <RemoveAccount account={account} allowed={allowed} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * The six
 * ------------------------------------------------------------------ */

export function AccountFolds({
  account,
  allowed,
  reread,
  open,
  onOpenChange,
}: {
  account: AccountView;
  allowed: boolean;
  /** The strip's door is not *Refresh*: the Windows fold offers it. */
  reread: boolean;
  /** The open folds, by id. */
  open: string[];
  onOpenChange: (open: string[]) => void;
}) {
  // The sixth fold: where the account stands — in the rank, or in the pool where there is one.
  const place: { title: string; summary: ReactNode; body: ReactNode } = {
    title: 'Its place in the rank',
    summary: standingWords(account.breaker) ?? 'Not ranked',
    body: <KeyValue items={rankRows(account)} />,
  };
  const entitlement = account.entitlement;
  return (
    <Accordion value={open} onValueChange={onOpenChange} className="gap-1.5">
      <AccordionItem
        boxed
        value="windows"
        section="windows"
        icon={<Gauge size={14} />}
        label="Windows and forecast"
        summary={windowsSummary(account)}
      >
        <WindowsFacts account={account} reread={reread} />
      </AccordionItem>
      <AccordionItem
        boxed
        value="login"
        section="login"
        icon={<LogIn size={14} />}
        label="Login"
        summary={loginSummary(account)}
      >
        <LoginFacts account={account} allowed={allowed} />
      </AccordionItem>
      <AccordionItem
        boxed
        value="entitlement"
        section="entitlement"
        icon={<ShieldCheck size={14} />}
        label="Entitlement"
        summary={
          entitlement ? (
            <>
              {describeWord('entitlement', entitlement.state).label}
              {account.probe ? (
                <>
                  , checked <RelativeTime at={account.probe.at} live={false} />
                </>
              ) : (
                ', never checked'
              )}
            </>
          ) : (
            'Not reported'
          )
        }
      >
        <EntitlementFacts account={account} allowed={allowed} />
      </AccordionItem>
      <AccordionItem
        boxed
        value="pool"
        section="pool"
        icon={<Waypoints size={14} />}
        label={place.title}
        summary={place.summary}
      >
        {place.body}
      </AccordionItem>
      <AccordionItem
        boxed
        value="credits"
        section="credits"
        icon={<Coins size={14} />}
        label="Credits and caps"
        summary={creditsSummary(account)}
      >
        <div className="flex min-w-0 flex-col gap-2">
          <CreditsFacts account={account} allowed={allowed} />
        </div>
      </AccordionItem>
      <AccordionItem
        boxed
        value="identity"
        section="identity"
        icon={<IdCard size={14} />}
        label="Identity"
        summary={identitySummary(account)}
      >
        <IdentityFacts account={account} allowed={allowed} />
      </AccordionItem>
    </Accordion>
  );
}
