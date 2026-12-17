/**
 * The Entitlement fold (steady-console phase 28): may this account run work, how
 * the console knows, and the two verbs — the one-turn check, shared with the
 * strip's door, and a person's clearing of a retirement.
 */

import { CREDENTIAL_CLASS_MEANINGS } from '@shared/ops-vocab.js';
import { RetirementEvidence } from '@/cards/retirement-evidence';
import { clearRetired, useAccountsCache, useProbeCheck } from '@/data/accounts';
import type { AccountView } from '@/data/api';
import { plural } from '@/lib/format';
import { accountName } from '@/shell/limits';
import { Button, RelativeTime, toast } from '@/ui';
import { ConfirmButton } from '@/ui/confirm';
import { formatUsd } from '@/ui/money';
import { AccountStatus, OpsStatus } from '@/ui/status';
import { Note, Until } from './accounts-frame';
import { NEEDS_FLAG, probeSentence, suspectClearsWords } from './accounts-words';
import { failureWords } from './setting';

/**
 * The one-turn check, wherever it is pressed — the strip's door and the
 * Entitlement fold are two buttons on one act, and what comes back is said once.
 */
export function useProbe(account: AccountView) {
  const check = useProbeCheck(account.id, {
    onChecked: (out) =>
      toast(
        probeSentence(accountName(out.account), out.probe, out.moved),
        out.probe.status === 'fail' ? 'error' : out.probe.status === 'ok' ? 'ok' : 'info',
      ),
    onFail: (error) => toast(failureWords(error), 'error'),
  });
  // A check this page did not start — a finished sign-in's — holds the buttons like its own.
  return { probe: check.probe, checking: check.checking || account.checking === true };
}

export function EntitlementFacts({ account, allowed }: { account: AccountView; allowed: boolean }) {
  const cache = useAccountsCache();
  const { probe: onProbe, checking } = useProbe(account);
  const entitlement = account.entitlement;
  const probe = account.probe;
  // Set aside either way: a suspect is cleared by the same verb the server takes for a retirement (#541).
  const setAside = entitlement?.state === 'retired' || entitlement?.state === 'suspect';
  const name = accountName(account);

  const onClear = async () => {
    try {
      const out = await clearRetired(account.id);
      cache.put(out.account);
      toast(`${accountName(out.account)} is ${out.account.entitlement?.state ?? 'cleared'} again.`, 'ok');
    } catch (error) {
      toast(failureWords(error), 'error');
    } finally {
      void cache.reread();
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-entitlement={account.id}>
      {entitlement ? (
        <>
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
            <AccountStatus entitlement={entitlement.state} />
            {entitlement.via === 'org' && (
              <span className="text-meta text-ink-muted">through its organisation</span>
            )}
            {entitlement.class && <span className="text-meta text-ink-muted">{entitlement.class}</span>}
          </span>
          {entitlement.reason && <Note>{entitlement.reason}</Note>}
          {setAside && entitlement.class && (
            <Note testId="class-meaning">{CREDENTIAL_CLASS_MEANINGS[entitlement.class]}</Note>
          )}
          <RetirementEvidence entitlement={entitlement} />
          {entitlement.state === 'suspect' && (
            <Note
              testId="suspect-clears"
              {...(entitlement.clearsAt ? { title: new Date(entitlement.clearsAt).toLocaleString() } : {})}
            >
              {suspectClearsWords(entitlement.clearsAt)}
            </Note>
          )}
          {(entitlement.at || entitlement.by) && (
            <span className="flex min-w-0 flex-wrap gap-x-3 text-meta text-ink-muted">
              {entitlement.at && (
                <span>
                  since <RelativeTime at={entitlement.at} live={false} />
                </span>
              )}
              {entitlement.by && <span>by {entitlement.by}</span>}
              {entitlement.until && <Until at={entitlement.until} />}
            </span>
          )}
        </>
      ) : (
        <span className="text-meta text-ink-muted">This server does not report the breaker.</span>
      )}
      {probe ? (
        <span className="flex min-w-0 flex-col gap-0.5" data-testid="last-check">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
            <span className="text-meta text-ink-muted">Last check</span>
            <OpsStatus vocab="probe" word={probe.status} />
            <span className="text-meta text-ink-muted">
              <RelativeTime at={probe.at} live={false} />
            </span>
            <span className="text-meta text-ink-muted">by {probe.by}</span>
            <span className="text-meta text-ink-muted">{plural(probe.count, 'check')} in all</span>
            {typeof probe.costUsd === 'number' && (
              <span className="text-meta tabular-nums text-ink-muted">
                {formatUsd(probe.costUsd, 'precise')}
              </span>
            )}
          </span>
          <Note>{probe.reason}</Note>
        </span>
      ) : (
        <span className="text-meta text-ink-muted">Never checked.</span>
      )}
      {account.checking && (
        <span className="text-meta text-ink-muted" data-testid="check-running">
          A check is asking the API now. Its answer lands here in a few seconds.
        </span>
      )}
      <span className="flex min-w-0 flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={!allowed || checking}
          title={
            allowed
              ? 'Runs one declared one-turn session under this account and records whether the API took its work'
              : NEEDS_FLAG
          }
          onClick={() => void onProbe()}
        >
          {checking ? 'Probing…' : 'Probe entitlement'}
        </Button>
        {setAside && (
          <ConfirmButton
            size="sm"
            variant="ghost"
            disabled={!allowed || checking}
            title={`Clear the retirement of ${name}?`}
            confirmLabel="Clear retired"
            cancelLabel="Keep it retired"
            description={`The breaker opens to unknown for this login${
              entitlement?.via === 'org' || account.orgId ? ' and every account in its organisation' : ''
            }. The next good read or spend proves it again, and a run may board on it from now.`}
            onConfirm={() => void onClear()}
          >
            Clear retired
          </ConfirmButton>
        )}
      </span>
    </div>
  );
}
