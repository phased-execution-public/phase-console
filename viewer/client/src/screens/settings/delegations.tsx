/**
 * Delegations — every grant of a plan's manual gates (steady-console phase 26,
 * #564, N-23), drawn inside Settings ▸ Permissions.
 *
 * ```
 * Delegations                                                        1 live
 * ai-session-supervisor may approve demo's manual gates               [Revoke]
 * Phases 3, 4 · covers gates, tool cards · live until 2026-12-20 18:00Z
 * Granted by mobin through the console door, 2026-12-13 10:20Z
 * [Grant a delegation]  plan · delegate · expires · phases · class · covers
 * ```
 *
 * Who may approve which plan's gates — and answer its approval cards, when the
 * grant says so — who granted it through which door, until when, and its state.
 * A live one ends with Revoke, from any door. A grant is a person's press: the
 * owner's, with the key touched inside five minutes, on a console that has a
 * key; a press from this machine or a paired phone on one that has none — and
 * the form says which this console is. A grant is never edited: wider or
 * longer is a NEW grant, and a session can make none.
 */

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DELEGATION_COVERS } from '@shared/door-model.js';
import { useConsoleState } from '@/data/console';
import { DELEGATIONS_QUERY_KEY, grantDelegation, revokeDelegation, useDelegations } from '@/data/delegations';
import type { Delegation } from '@/data/api/plans';
import type { Pressed } from '@/data/press';
import { Banner, Button, Input, Mono, Skeleton, toast } from '@/ui';
import { Checkbox } from '@/ui/checkbox';
import { ConfirmButton } from '@/ui/confirm';
import { SettingsGroup, failureWords } from './setting';

/** What each cover lets the delegate do, in words. */
const COVER_WORDS: Readonly<Record<string, string>> = Object.freeze({
  gates: 'manual gates',
  'card-tool': 'tool cards',
  'card-verify': 'check cards',
  'card-question': 'question cards',
});

/** An instant to the minute, in UTC. */
function minute(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')}Z`;
}

/** The grant's reach, in one line. */
function reachWords(grant: Delegation): string {
  const phases = grant.phases?.length ? `Phases ${grant.phases.join(', ')}` : 'Every phase';
  const cls = grant.class ? ` whose gate says “${grant.class}”` : '';
  const covers = grant.covers.map((cover) => COVER_WORDS[cover] ?? cover).join(', ');
  return `${phases}${cls} · covers ${covers}`;
}

/** The state, said with its sentence. */
function stateWords(grant: Delegation): string {
  if (grant.state === 'live') return `Live until ${minute(grant.expires)}`;
  if (grant.state === 'expired') return `Expired at ${minute(grant.expires)}`;
  if (grant.state === 'revoked') return `Revoked ${grant.revoked ?? ''}`.trim();
  return `Ignored — ${grant.why}`;
}

export function DelegationsGroup({ allowWrites }: { allowWrites: boolean }) {
  const client = useQueryClient();
  const { data, isLoading, error } = useDelegations();
  const { data: state } = useConsoleState();
  const enrolled = state?.ownerDoor !== undefined && state.ownerDoor !== 'unenrolled';
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState({ slug: '', delegate: '', expires: '7d', phases: '', class: '' });
  const [covers, setCovers] = useState<string[]>(['gates']);

  const grants = data?.grants ?? [];
  const live = grants.filter((grant) => grant.state === 'live').length;

  const settle = (pressed: Pressed<{ detail: string }>) => {
    if (pressed.state === 'asked') toast(pressed.words, 'info');
    else toast(pressed.result.detail, 'ok');
    void client.invalidateQueries({ queryKey: DELEGATIONS_QUERY_KEY });
  };

  const grant = async () => {
    setBusy('grant');
    try {
      const phases = form.phases
        .split(',')
        .map((word) => Number(word.trim()))
        .filter((phase) => Number.isInteger(phase) && phase > 0);
      settle(
        await grantDelegation(form.slug.trim(), {
          delegate: form.delegate.trim(),
          expires: form.expires.trim(),
          ...(phases.length ? { phases } : {}),
          ...(form.class.trim() ? { class: form.class.trim() } : {}),
          covers,
        }),
      );
    } catch (cause) {
      toast(failureWords(cause), 'error');
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (one: Delegation) => {
    setBusy(one.id);
    try {
      settle(await revokeDelegation(one.slug, one.id));
    } catch (cause) {
      toast(failureWords(cause), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsGroup
      id="delegations"
      title="Delegations"
      lead={
        <>
          A named delegate may approve one plan’s manual gates — and answer its approval cards, when the grant
          says so — until it expires. Every approval it makes is recorded as{' '}
          <Mono value="delegated:<grant id>" /> with the delegate’s name. A session never grants one, and a
          run’s lane never acts as a delegate.
        </>
      }
      aside={<span className="text-meta text-ink-muted">{live} live</span>}
    >
      <div data-testid="delegations" className="flex min-w-0 flex-col gap-3">
        {isLoading && <Skeleton className="h-10" />}
        {error && <Banner severity="error">{failureWords(error)}</Banner>}
        {(data?.unreadable ?? []).map((one) => (
          <Banner key={one.slug} severity="warn">
            {one.slug}’s delegations could not be read — {one.detail}. A grant that cannot be read carries
            nothing.
          </Banner>
        ))}
        {!isLoading && !grants.length && (
          <p className="text-meta text-ink-muted">No delegation has been granted.</p>
        )}
        <ul className="flex min-w-0 flex-col gap-2">
          {grants.map((one) => (
            <li
              key={`${one.slug}:${one.id}`}
              data-testid="delegation-row"
              data-state={one.state}
              className="flex min-w-0 flex-col gap-0.5 rounded-md border border-rule px-3 py-2"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-body font-medium text-ink">
                  {one.delegate} may approve {one.slug}’s gates
                </span>
                <span className="text-meta text-ink-muted">{stateWords(one)}</span>
                {one.state === 'live' && allowWrites && (
                  <Button
                    size="sm"
                    className="ms-auto"
                    disabled={busy === one.id}
                    onClick={() => void revoke(one)}
                  >
                    {busy === one.id ? 'Revoking' : 'Revoke'}
                  </Button>
                )}
              </div>
              <span className="text-meta text-ink-muted">{reachWords(one)}</span>
              <span className="text-meta text-ink-muted">
                Granted by {one.by} through the {one.door} door, {minute(one.granted)} · delegation{' '}
                <Mono value={one.id} />
              </span>
            </li>
          ))}
        </ul>
        {allowWrites && (
          <form
            data-testid="delegation-grant"
            className="flex min-w-0 flex-col gap-2"
            onSubmit={(event) => event.preventDefault()}
          >
            <div className="flex min-w-0 flex-wrap gap-2">
              <Input
                aria-label="Plan"
                placeholder="plan slug"
                value={form.slug}
                onChange={(event) => setForm({ ...form, slug: event.target.value })}
              />
              <Input
                aria-label="Delegate"
                placeholder="who may approve"
                value={form.delegate}
                onChange={(event) => setForm({ ...form, delegate: event.target.value })}
              />
              <Input
                aria-label="Expires"
                placeholder="7d, 2026-12-20 or 2026-12-20T18:00Z"
                value={form.expires}
                onChange={(event) => setForm({ ...form, expires: event.target.value })}
              />
              <Input
                aria-label="Phases"
                placeholder="phases, e.g. 3,4 (every phase if empty)"
                value={form.phases}
                onChange={(event) => setForm({ ...form, phases: event.target.value })}
              />
              <Input
                aria-label="Class"
                placeholder="a word of the gate (any gate if empty)"
                value={form.class}
                onChange={(event) => setForm({ ...form, class: event.target.value })}
              />
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              {DELEGATION_COVERS.map((cover) => (
                <label key={cover} className="inline-flex items-center gap-2 text-meta text-ink">
                  <Checkbox
                    checked={covers.includes(cover)}
                    onCheckedChange={(next) =>
                      setCovers(next === true ? [...covers, cover] : covers.filter((one) => one !== cover))
                    }
                  />
                  {COVER_WORDS[cover]}
                </label>
              ))}
            </div>
            <div>
              <ConfirmButton
                size="sm"
                variant="primary"
                busy={busy === 'grant'}
                disabled={
                  !form.slug.trim() || !form.delegate.trim() || !form.expires.trim() || !covers.length
                }
                title="Grant this delegation?"
                description={
                  enrolled
                    ? 'This console has an owner key: the grant is the owner’s press, with the key touched inside five minutes. A press from anywhere else is recorded as a request and grants nothing.'
                    : 'This console has no owner key yet: a press from this machine or a paired phone counts as a person’s. Enrol a key in Owner keys to make a grant the owner’s alone.'
                }
                confirmLabel="Grant it"
                onConfirm={() => void grant()}
              >
                {busy === 'grant' ? 'Granting' : 'Grant a delegation'}
              </ConfirmButton>
            </div>
          </form>
        )}
      </div>
    </SettingsGroup>
  );
}
