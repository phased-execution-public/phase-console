/**
 * Settings ▸ Accounts — which Claude account a session runs as, how much of
 * each window is left, and why the console will or will not spend each one
 * (7.0, quiet-console phase 22; redrawn by steady-console phase 28 as the
 * design the owner signed, `docs/plans/steady-console-design/`).
 *
 * ```
 * 3 accounts. The fullest 5-hour window is work’s, at 82 %.   [Refresh every account]
 * 1 can take work   1 need you   1 waits on its clock
 * The pool walks subscriptions first.  ●───○───◌                  (Pro)
 * [ Accounts 3 ]  The pool  Keys and prices  Removed  Machine credentials
 * search · Show · Sort · ⋯ · [Add an account] · Everything
 * Needs you 1
 * ▌ ⚇ work      work@example.com            ✋ Signed out   [Sign in again] ▾
 * Can take work 1
 * ▌ ⌨ machine   me@example.com              ✓ Ready         [Refresh] ▾
 *     5-hour ▬▬▬▬──  42 % resets in 2h   Weekly ▬▬▬▬▬▬  71 % resets Mon 02:00
 * ```
 *
 * Each account is a tower strip: `standingOf`'s word as the lead badge, the
 * edge and the ONE door, its windows as meters on the row (`accounts-strip.tsx`),
 * and, opened, six folds that hold every datum and verb the page had
 * (`accounts-folds.tsx`). Strips stand under *Needs you · Can take work ·
 * Waits on its clock · Set aside*, the groups `standingOf` files them in
 * (`accounts-groups.ts`); only *Needs you* wears amber. Five bays hold the
 * rest, each an address (`?bay=`). Adding an account is one sheet with its
 * ways in it.
 *
 * Registering, signing in, probing, clearing a retirement, switching credits
 * on, renaming and removing each change what a future run may spend, so each
 * needs `--allow-accounts`; READING never does — a console without the flag
 * still meters the machine login and says what the flag adds. Every sentence
 * is the server's; nothing here re-derives a rule.
 *
 * Pro makes the page the pool desk (one-pool phase 9): an API key is one more
 * strip (`accounts-inspect.tsx` `ApiAccountItem`), every account inspects in
 * the panel, the pool is drawn as a line (`accounts-pool-line.tsx`), and two
 * bays more say how it walks (`accounts-pool-card.tsx`,
 * `accounts-dashboard.tsx`) and what a key's models cost.
 */

import { type ReactNode, useId, useMemo, useState } from 'react';
import { ACCOUNT_BAYS } from '@shared/route-meta.js';
import { useAccountRefresh, useAccounts, useAccountsCache } from '@/data/accounts';
import { api, type AccountView } from '@/data/api';
import { useConsoleState } from '@/data/console';
import { plural } from '@/lib/format';
import { useRoute } from '@/shell/router';
import { accountsHref, navigate, settingsHref } from '@/shell/routes';
import { Button, Empty, Input, Skeleton, toast } from '@/ui';
import { Dialog, DialogContent } from '@/ui/dialog';
import { useEverything } from '@/ui/everything';
import { NativeSelect } from '@/ui/native-select';
import { SectionHeading } from '@/ui/section-heading';
import { Sheet, SheetContent } from '@/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/ui/tabs';
import { Toolbar, type ToolbarVerb } from '@/ui/toolbar';
import { loginStarted } from './account-repair';
import { useStripKeeps, type StripKeep } from './accounts-frame';
import {
  ACCOUNT_SORTS,
  countItems,
  groupAccounts,
  standingRows,
  type AccountRow,
  type AccountSort,
} from './accounts-groups';
import { AccountStrip } from './accounts-strip';
import {
  ACCOUNT_FILTERS,
  LINK_CLASS,
  NEEDS_FLAG,
  accountMatchesFilter,
  accountMatchesSearch,
  accountsSituation,
  type AccountFilter,
} from './accounts-words';
import { CredentialsGroup } from './credentials';
import { SettingRow, SettingsGroup, failureWords, useSetting } from './setting';
import { TombstonesGroup } from './tombstones';

/** A bay's name on its tab. */
const BAY_LABELS: Readonly<Record<string, string>> = {
  accounts: 'Accounts',
  pool: 'The pool',
  keys: 'Keys and prices',
  removed: 'Removed',
  credentials: 'Machine credentials',
};

function AddTokenDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const cache = useAccountsCache();
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      await api.accountAdd(name.trim(), token.trim());
      onOpenChange(false);
      setName('');
      setToken('');
      toast('Account added. Its meters appear once the endpoint answers.', 'ok');
    } catch (error) {
      toast(failureWords(error), 'error');
    } finally {
      setBusy(false);
      void cache.reread();
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Add a token account"
        description="Run claude setup-token in any terminal signed in to the account, and paste the token it prints. The name is required: a token carries no email to show."
      >
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && token.trim()) void add();
          }}
        >
          <label className="flex min-w-0 flex-col gap-1 text-meta text-ink-muted">
            Name
            <Input
              value={name}
              placeholder="spare max account"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-meta text-ink-muted">
            Token
            <Input
              value={token}
              type="password"
              autoComplete="off"
              className="font-mono"
              placeholder="sk-ant-oat01-…"
              onChange={(event) => setToken(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!name.trim() || !token.trim() || busy}>
              {busy ? 'Adding…' : 'Add account'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The ways to add an account: sign another in, paste a setup token, or (Pro) add an API key. */
function AddAccountGroup({ accounts, allowed }: { accounts: readonly AccountView[]; allowed: boolean }) {
  const cache = useAccountsCache();
  const [loginName, setLoginName] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  // The unattended path, offered (control-tower phase 91, #147): a login's
  // access token lapses every few hours and is renewed while the console runs;
  // a long-lived token never needs renewing. The sentence is the server's.
  const offer = accounts.find((account) => account.unattended)?.unattended;
  const offered = offer && !accounts.some((account) => account.kind === 'token');

  const signIn = async () => {
    setBusy(true);
    try {
      const started = await api.accountLogin(loginName.trim() ? { name: loginName.trim() } : {});
      setLoginName('');
      void cache.reread();
      loginStarted(started);
    } catch (error) {
      toast(failureWords(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsGroup id="add-account" title="Choose a way">
      <SettingRow
        label="Sign another account in"
        hint="A profile this console keeps: a terminal opens for its claude login, and the console reads it from then on."
      >
        {({ id, describedBy }) => (
          <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void signIn();
            }}
          >
            <Input
              id={id}
              aria-describedby={describedBy}
              value={loginName}
              disabled={!allowed}
              placeholder="a name for it"
              className="w-full sm:w-44"
              onChange={(event) => setLoginName(event.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              disabled={!allowed || busy}
              title={allowed ? undefined : NEEDS_FLAG}
            >
              {busy ? 'Opening…' : 'Sign in'}
            </Button>
          </form>
        )}
      </SettingRow>
      <SettingRow
        label="Paste a setup token"
        hint="A long-lived token from claude setup-token, for an account this machine is not signed in to. It lasts a year and never needs renewing between sessions."
      >
        <Button
          size="sm"
          disabled={!allowed}
          title={allowed ? undefined : NEEDS_FLAG}
          onClick={() => setAdding(true)}
        >
          Paste a token
        </Button>
      </SettingRow>
      {offered && (
        <p className="max-w-(--measure) text-meta text-ink-muted" data-testid="unattended-offer">
          {offer}
        </p>
      )}
      <AddTokenDialog open={adding} onOpenChange={setAdding} />
    </SettingsGroup>
  );
}

/** Usage alerts are a kind of announcement: said here, switched in Notifications — one control for one fact. */
function UsageAlertsLine() {
  const setting = useSetting<boolean>('notify.limits');
  const on = setting.value !== false;
  return (
    <p className="max-w-(--measure) text-meta text-ink-muted" data-testid="usage-alerts">
      {on
        ? 'The console announces a window that was hit, a run parked waiting for one to reopen, and an account that could not sign in.'
        : 'Usage alerts are off: runs still wait, switch or pause as asked, and say nothing about it.'}{' '}
      <a href={settingsHref('notifications')} className={LINK_CLASS}>
        {on ? 'Turn usage alerts off in Notifications' : 'Turn usage alerts on in Notifications'}
      </a>
      .
    </p>
  );
}

/** The head's counts, drawn apart: who can take work, who needs a person, who waits. */
function Counts({ rows }: { rows: readonly AccountRow[] }) {
  return (
    <ul
      className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 text-meta text-ink-muted"
      data-testid="account-counts"
    >
      {countItems(rows).map((item) => (
        <li key={item.id} data-count={item.id} className="inline-flex items-baseline gap-1.5">
          <b className="font-semibold text-ink tabular-nums">{item.count}</b>
          {item.words}
        </li>
      ))}
    </ul>
  );
}

/** A picker on the desk's bar with its word before it, as the design draws it; the select keeps the name. */
function Worded({ word, children }: { word: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 items-center gap-1.5 text-body text-ink-muted">
      <span aria-hidden>{word}</span>
      {children}
    </label>
  );
}

/** A bay's tab, with what it holds counted where that is a fact. */
function BayTab({ bay, count }: { bay: string; count?: number | undefined }) {
  return (
    <TabsTrigger value={bay}>
      {BAY_LABELS[bay]}
      {count ? <span className="text-meta font-normal text-ink-faint tabular-nums">{count}</span> : null}
    </TabsTrigger>
  );
}

/** The accounts bay: the toolbar, the strips in their groups, and what the page reads and announces. */
function AccountsBay({
  rows,
  allowed,
  pending,
  onAdd,
  verbs,
  keepOf,
}: {
  rows: AccountRow[];
  allowed: boolean;
  pending: boolean;
  onAdd: () => void;
  verbs: ToolbarVerb[];
  keepOf: (accountId: string) => StripKeep;
}) {
  const everything = useEverything('settings-accounts');
  const headingId = useId();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AccountFilter>('all');
  const [sort, setSort] = useState<AccountSort>('attention');
  const accounts = rows.map((row) => row.account);
  const shown = rows.filter(
    (row) => accountMatchesFilter(row.account, filter) && accountMatchesSearch(row.account, query),
  );
  const filterPicker = (
    <NativeSelect
      aria-label="Show"
      className="w-full md:w-auto"
      value={filter}
      onChange={(event) => setFilter(event.target.value as AccountFilter)}
    >
      {ACCOUNT_FILTERS.map(([id, words]) => (
        <option key={id} value={id}>
          {words}
        </option>
      ))}
    </NativeSelect>
  );
  const sortPicker = (
    <NativeSelect
      aria-label="Sort"
      className="w-full md:w-auto"
      value={sort}
      onChange={(event) => setSort(event.target.value as AccountSort)}
    >
      {ACCOUNT_SORTS.map(([id, words]) => (
        <option key={id} value={id}>
          {words}
        </option>
      ))}
    </NativeSelect>
  );
  const strip = (row: AccountRow): ReactNode => {
    return (
      <AccountStrip
        key={row.account.id}
        row={row}
        accounts={accounts}
        allowed={allowed}
        defaultExpanded={accounts.length === 1}
        expanded={everything.on}
        held={keepOf(row.account.id)}
      />
    );
  };

  return (
    <section
      data-settings-group="accounts"
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-3"
    >
      {/* The page's own title says Accounts; this names the list for a reader of headings. */}
      <h2 id={headingId} className="sr-only">
        Every account
      </h2>
      {!allowed && (
        <p className="max-w-(--measure) text-body text-ink-muted" data-testid="accounts-flag">
          Start the console with <code className="font-mono">--allow-accounts</code> to sign more Claude
          accounts in, paste setup tokens, and pick an account per run. Reading the meters works without it.
        </p>
      )}
      <Toolbar
        label="Accounts"
        search={{
          value: query,
          onChange: setQuery,
          placeholder: 'Search accounts',
          label: 'Search the accounts by name, email or id',
        }}
        filter={{
          label: 'Show',
          value: ACCOUNT_FILTERS.find(([id]) => id === filter)![1],
          active: filter === 'all' ? 0 : 1,
          panel: filterPicker,
          inline: <Worded word="Show">{filterPicker}</Worded>,
        }}
        sort={{
          value: ACCOUNT_SORTS.find(([id]) => id === sort)![1],
          active: sort === 'attention' ? 0 : 1,
          panel: sortPicker,
          inline: <Worded word="Sort">{sortPicker}</Worded>,
        }}
        {...(verbs.length ? { more: verbs } : {})}
        action={
          <Button size="sm" variant="primary" onClick={onAdd}>
            Add an account
          </Button>
        }
        everything={everything}
        {...(shown.length !== rows.length
          ? { note: <span>{`${shown.length} of ${plural(rows.length, 'account')} shown`}</span> }
          : {})}
      />
      {pending ? (
        <Skeleton className="h-24" aria-busy="true" aria-label="Reading the accounts" />
      ) : rows.length === 0 ? (
        <p className="text-body text-ink-muted">
          Not even the machine login answered — is the server current?
        </p>
      ) : shown.length === 0 ? (
        <Empty
          title="No account matches."
          action={
            <Button
              size="sm"
              onClick={() => {
                setQuery('');
                setFilter('all');
              }}
            >
              Show every account
            </Button>
          }
        />
      ) : (
        <div className="flex min-w-0 flex-col gap-4" data-testid="account-list">
          {groupAccounts(shown, sort).map((group) => (
            <div key={group.group} data-account-group={group.group} className="flex min-w-0 flex-col gap-1.5">
              <SectionHeading as="h3" count={group.rows.length}>
                {group.label}
              </SectionHeading>
              {group.rows.map(strip)}
            </div>
          ))}
        </div>
      )}
      <p className="max-w-(--measure) text-meta text-ink-muted">
        Each is read on a budget: about every 90 seconds while a session runs on it, every ten minutes when
        idle.
      </p>
      <UsageAlertsLine />
    </section>
  );
}

export function AccountsSection() {
  const { data, isPending } = useAccounts();
  const { data: state } = useConsoleState();
  const { refresh, busy } = useAccountRefresh();
  // What a person opened in the list, kept across bays and across a strip's change of group.
  const keepOf = useStripKeeps();
  const route = useRoute();
  const allowed = data?.allowAccounts ?? state?.allowAccounts ?? false;
  const accounts = useMemo(() => data?.accounts ?? [], [data]);
  const rows = standingRows(accounts);
  const tombstones = data?.tombstones ?? [];
  const bay = ACCOUNT_BAYS.includes(route.query.bay ?? '') ? route.query.bay! : ACCOUNT_BAYS[0]!;
  const [adding, setAdding] = useState(false);
  const verbs: ToolbarVerb[] = [];
  // What a pool brings, where there is one: its line, two bays and a third way to add.
  const pooled: { line?: ReactNode; pool?: ReactNode; keys?: ReactNode; ways: string } = {
    ways: 'Sign another login in, or paste a setup token.',
  };

  const go = (next: string) => navigate(accountsHref(next), { replace: true });

  return (
    <div className="@container/accounts flex min-w-0 flex-col gap-4" data-testid="settings-accounts">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 max-w-(--measure) text-body text-ink" data-testid="accounts-situation">
          {isPending && !data ? 'Reading the accounts.' : accountsSituation(accounts)}
        </p>
        <Button size="sm" disabled={busy} onClick={() => void refresh()}>
          {busy ? 'Reading…' : 'Refresh every account'}
        </Button>
      </div>
      {accounts.length > 0 && <Counts rows={rows} />}
      {pooled.line}
      <Tabs value={bay} onValueChange={(next) => go(String(next))} className="flex min-w-0 flex-col">
        <TabsList aria-label="Accounts, by bay">
          {ACCOUNT_BAYS.map((id) => (
            <BayTab
              key={id}
              bay={id}
              count={id === 'accounts' ? accounts.length : id === 'removed' ? tombstones.length : undefined}
            />
          ))}
        </TabsList>
        <TabsContent value="accounts">
          <AccountsBay
            rows={rows}
            allowed={allowed}
            pending={isPending && !data}
            onAdd={() => setAdding(true)}
            verbs={verbs}
            keepOf={keepOf}
          />
        </TabsContent>
        {pooled.pool && <TabsContent value="pool">{pooled.pool}</TabsContent>}
        {pooled.keys && <TabsContent value="keys">{pooled.keys}</TabsContent>}
        <TabsContent value="removed">
          {tombstones.length ? (
            <TombstonesGroup rows={tombstones} />
          ) : (
            <p className="text-body text-ink-muted">Nothing has been removed from this console.</p>
          )}
        </TabsContent>
        <TabsContent value="credentials">
          <CredentialsGroup />
        </TabsContent>
      </Tabs>
      <Sheet open={adding} onOpenChange={setAdding}>
        <SheetContent side="auto" title="Add an account" showTitle description={pooled.ways}>
          {/* The page says it above the list; over the page, the sheet's held buttons need it here too. */}
          {!allowed && <p className="text-body text-ink-muted">{NEEDS_FLAG}</p>}
          <AddAccountGroup accounts={accounts} allowed={allowed} />
        </SheetContent>
      </Sheet>
    </div>
  );
}
