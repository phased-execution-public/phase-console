/**
 * The frame of one account's strip (steady-console phase 28, the signed design's
 * §3) — the standing's edge, the kind's plate, who it is, the lead badge and its
 * facts, what it is doing, the one door, its meters, and, opened, its folds.
 * A Claude login (`accounts-strip.tsx`) and an API key
 * (`accounts-key-strip.tsx`) are drawn in the same one. The two helpers every
 * fold shares — a note and "until" a moment — are here too.
 *
 * It folds by the LIST's width (`@container/accounts`), not the screen's: two
 * lines where there is room, then who and door · standing · meters · activity,
 * and under 38 rem the meters stack and the door takes the last line whole.
 */

import { ChevronDown, type LucideIcon } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import type { UiState } from '@shared/status-vocab.js';
import { useAccountsCache } from '@/data/accounts';
import { api, type AccountView } from '@/data/api';
import { cn } from '@/lib/cn';
import { duration } from '@/lib/format';
import { accountName } from '@/shell/limits';
import { Button, RelativeTime, toast } from '@/ui';
import { LoadMeter } from '@/ui/track/meter';
import { NEEDS_FLAG, wallClockWords } from './accounts-words';
import { failureWords } from './setting';

/** What a person has opened on one strip: the strip itself, and which of its folds. */
export interface StripState {
  open: boolean;
  folds: string[];
}

/** One strip's kept state, and the way to change it. */
export interface StripKeep {
  kept: Partial<StripState>;
  keep: (patch: Partial<StripState>) => void;
}

/**
 * What a person has opened, kept by the page and not by the strip: a strip
 * moves to another group when its standing changes (a check retires it, a
 * sign-in brings it back), React makes it anew there, and what was open stays
 * open.
 */
export function useStripKeeps(): (accountId: string) => StripKeep {
  const [states, setStates] = useState<Readonly<Record<string, Partial<StripState>>>>({});
  return (accountId) => ({
    kept: states[accountId] ?? {},
    keep: (patch) => setStates((was) => ({ ...was, [accountId]: { ...was[accountId], ...patch } })),
  });
}

/** A fact beside the lead badge: outlined, muted — a fact asks nobody for anything. */
export function FactPill({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span
      data-fact-pill=""
      className="inline-flex items-center whitespace-nowrap rounded-full border border-rule-strong px-2 text-meta text-ink-muted"
      {...(title ? { title } : {})}
    >
      {children}
    </span>
  );
}

/** One meter on the row: its short name, the share, the figure, and when it comes back. */
export function MeterLine({
  meterKey,
  label,
  name,
  value,
  max,
  paint,
  reading,
  note,
  mark,
}: {
  meterKey: string;
  /** The short name on the row — "5-hour". */
  label: string;
  /** The meter's accessible name — "work: 5-hour window". */
  name: string;
  value: number;
  max: number;
  paint: UiState;
  reading: string;
  note?: ReactNode;
  mark?: { at: number; label: string } | undefined;
}) {
  return (
    <div
      data-meter={meterKey}
      className="grid min-w-0 grid-cols-[3.25rem_minmax(2.5rem,1fr)_auto_auto] items-center gap-x-2 text-meta text-ink-muted @max-[38rem]/accounts:grid-cols-[3.25rem_minmax(0,1fr)_auto]"
    >
      <span className="truncate" title={label}>
        {label}
      </span>
      <LoadMeter
        value={value}
        max={max}
        label={name}
        valueText={reading}
        paint={paint}
        quarters={false}
        mark={mark}
      />
      <span className="min-w-[2.75rem] whitespace-nowrap text-end text-ink tabular-nums">{reading}</span>
      <span className="whitespace-nowrap tabular-nums @max-[38rem]/accounts:col-start-2 @max-[38rem]/accounts:col-end-[-1]">
        {note}
      </span>
    </div>
  );
}

/** Where the meters stand: side by side, one under the other on a phone. */
export function Meters({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-2 gap-x-7 gap-y-1.5 @max-[38rem]/accounts:grid-cols-1">
      {children}
    </div>
  );
}

/** Nothing to meter: ONE sentence, in the server's words. */
export function MeterSentence({ children }: { children: ReactNode }) {
  return <p className="col-span-full max-w-[80ch] break-words text-meta text-ink-muted">{children}</p>;
}

/** *Not used here* (N-26): out of every pool and every Your turn item; the login and registration stay. */
export function NotUsedButton({ account, allowed }: { account: AccountView; allowed: boolean }) {
  const cache = useAccountsCache();
  const [busy, setBusy] = useState(false);
  const marked = Boolean(account.notUsed);
  const press = async () => {
    setBusy(true);
    try {
      const out = await api.accountNotUsed(account.id, !marked);
      cache.put(out.account);
      toast(
        marked
          ? `${accountName(out.account)} is used here again.`
          : `${accountName(out.account)} is not used here.`,
        'ok',
      );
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
      variant="ghost"
      disabled={!allowed || busy}
      title={
        !allowed
          ? NEEDS_FLAG
          : marked
            ? 'The pools may walk it again'
            : 'Leaves every pool and raises nothing in Your turn; the login and the registration stay'
      }
      onClick={() => void press()}
    >
      {marked ? 'Use it again' : 'Not used here'}
    </Button>
  );
}

const GRID = cn(
  'grid min-w-0 items-center gap-x-4 gap-y-2 py-3 ps-[1.125rem] pe-3.5',
  "grid-cols-[2.125rem_minmax(0,1fr)_auto] [grid-template-areas:'plate_who_door'_'standing_standing_standing'_'meters_meters_meters'_'activity_activity_activity']",
  "@min-[52rem]/accounts:grid-cols-[2.125rem_minmax(0,1.4fr)_minmax(0,1.1fr)_minmax(0,1fr)_auto] @min-[52rem]/accounts:[grid-template-areas:'plate_who_standing_activity_door'_'plate_meters_meters_meters_meters']",
  "@max-[38rem]/accounts:grid-cols-[2.125rem_minmax(0,1fr)] @max-[38rem]/accounts:[grid-template-areas:'plate_who'_'standing_standing'_'meters_meters'_'activity_activity'_'door_door']",
);

export function StripFrame({
  accountId,
  kind,
  standing,
  paint,
  icon: Icon,
  name,
  chip,
  identity,
  badges,
  meters,
  activity,
  clock,
  door,
  open,
  onToggle,
  testId,
  children,
}: {
  accountId: string;
  /** `data-kind` — `profile`, `token`, `default` or `api`. */
  kind: string;
  standing: string;
  paint: UiState;
  icon: LucideIcon;
  name: string;
  chip?: ReactNode;
  identity: string;
  badges: ReactNode;
  meters: ReactNode;
  activity: ReactNode;
  clock?: ReactNode;
  door: ReactNode;
  open: boolean;
  onToggle: () => void;
  testId?: string | undefined;
  /** The opened account; unmounted while folded. */
  children: ReactNode;
}) {
  const region = useId();
  return (
    <div
      data-account={accountId}
      data-kind={kind}
      data-standing={standing}
      data-paint={paint}
      data-strip=""
      data-expanded={open ? '' : undefined}
      {...(testId ? { 'data-testid': testId } : {})}
      className={cn(
        'relative min-w-0 rounded-lg border border-rule bg-surface',
        `state-${paint}`,
        open && 'bg-state-tint/45',
      )}
    >
      <span
        aria-hidden
        data-strip-edge=""
        className="absolute inset-y-0 start-0 w-1 rounded-s-lg bg-state-vivid"
      />
      <div className={GRID}>
        <span
          aria-hidden
          data-plate=""
          className="grid size-[2.125rem] place-items-center self-start rounded bg-ground-deep text-ink-muted [grid-area:plate]"
        >
          <Icon size={18} />
        </span>
        <div className="min-w-0 [grid-area:who]">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words text-body font-semibold text-ink">{name}</span>
            {chip}
          </div>
          <div className="truncate text-meta text-ink-muted" title={identity}>
            {identity}
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 [grid-area:standing]">{badges}</div>
        <div className="min-w-0 [grid-area:meters]">{meters}</div>
        <div className="min-w-0 text-meta text-ink-muted [grid-area:activity]">
          <span className="@min-[52rem]/accounts:block">{activity}</span>
          {clock != null && (
            <span className="ms-2.5 whitespace-nowrap text-ink-faint tabular-nums @min-[52rem]/accounts:ms-0 @min-[52rem]/accounts:block">
              {clock}
            </span>
          )}
        </div>
        {/* Stacked, the door sits under the activity line, whose links reach 44px tall on touch: keep them apart. */}
        <div className="flex items-center justify-end gap-1 self-start [grid-area:door] @max-[38rem]/accounts:justify-between @max-[38rem]/accounts:[@media(hover:none)]:pt-2">
          <span data-door="" className="flex min-w-0 flex-wrap items-center gap-1">
            {door}
          </span>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? region : undefined}
            aria-label={`${open ? 'Hide' : 'Show'} details of ${name}`}
            onClick={onToggle}
            className="inline-grid size-7 shrink-0 place-items-center rounded text-ink-faint hover:bg-surface-raised hover:text-ink [@media(hover:none)]:size-(--tap-min)"
          >
            <ChevronDown
              size={14}
              aria-hidden
              className={cn('transition-transform duration-fast ease-transit', open && 'rotate-180')}
            />
          </button>
        </div>
      </div>
      {open && (
        <div className="expand-region">
          <div id={region} className="pe-3.5 pb-3 ps-[1.125rem]">
            {children}
          </div>
        </div>
      )}
    </div>
  );
}

/** A sentence under a datum, in the meta size. */
export const Note = ({
  children,
  testId,
  title,
}: {
  children: ReactNode;
  testId?: string;
  title?: string;
}) => (
  <span
    className="max-w-(--measure) break-words text-meta text-ink-muted"
    {...(testId ? { 'data-testid': testId } : {})}
    {...(title ? { title } : {})}
  >
    {children}
  </span>
);

/** "until" a moment: ahead, its clock and how far off; behind, how long ago. */
export function Until({ at, className }: { at: string; className?: string }) {
  const left = Date.parse(at) - Date.now();
  if (!(left > 0))
    return (
      <span className={className}>
        until <RelativeTime at={at} live={false} />
      </span>
    );
  return (
    <span className={className} title={new Date(at).toLocaleString()}>
      until {wallClockWords(at)}, in {duration(left)}
    </span>
  );
}
