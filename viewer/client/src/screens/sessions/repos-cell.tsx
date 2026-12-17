/**
 * The Repos column, what a row holds opened, and the key to its marks (design
 * §5, steady-console phase 29). A token names a repository and says how the
 * session is on it: a closed lock for a phase claim it holds, a pencil for work
 * with no claim, a dashed lock in the failed hue for a lease that lapsed, a
 * dotted token for another console's claim. The tooltip and the opened row say,
 * per claim, the phase, the branch, the time left and who is queued behind.
 */

import { Lock, Pencil } from 'lucide-react';
import { cn } from '@/lib/cn';
import { usePhone } from '@/lib/media';
import { phaseHref } from '@/shell/routes';
import { Mono } from '@/ui';
import { useTableFit } from '@/ui/grid/layout';
import { TBody, TD, TH, THead, TR, Table, TableWrap } from '@/ui/table';
import type { SessionRow } from './model';
import {
  claimKey,
  claimTokens,
  claimsOn,
  leaseWords,
  waiterWords,
  type RepoMark,
  type RowRepo,
} from './repos';

/** How many tokens the cell draws before the rest become a count; the title names them all. */
const SHOWN = 2;

const MARKS: Readonly<Record<RepoMark, { words: string; legend: string; edge: string }>> = {
  held: { words: 'locked', legend: 'holds a phase lock', edge: 'border-rule-strong text-ink' },
  edited: {
    words: 'edited, not locked',
    legend: 'edited in this session, no lock',
    edge: 'border-rule text-ink',
  },
  lapsed: {
    words: 'lease lapsed',
    legend: 'its lease lapsed',
    edge: 'border-dashed border-rule-strong text-ink',
  },
  elsewhere: {
    words: 'claimed by another console',
    legend: 'claimed by another console',
    edge: 'border-dotted border-rule-strong text-ink-muted',
  },
};

/** The legend's marks, in the order the column ranks them. */
const LEGEND: readonly RepoMark[] = [
  'held',
  'edited',
  'lapsed',
];

function MarkIcon({ mark }: { mark: RepoMark }) {
  if (mark === 'edited') return <Pencil aria-hidden size={12} className="shrink-0 text-ink-muted" />;
  if (mark === 'elsewhere') return null;
  return <Lock aria-hidden size={12} className={cn('shrink-0', mark === 'lapsed' && 'text-failed')} />;
}

/** One repository, with its mark said in words for a reader that draws no icon. */
export function RepoToken({ token, mark }: RowRepo) {
  return (
    <span
      data-repo={token}
      data-mark={mark}
      className={cn(
        'inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm border px-1.5',
        MARKS[mark].edge,
      )}
    >
      <MarkIcon mark={mark} />
      <span className="min-w-0 font-mono text-meta wrap-anywhere">{token}</span>
      <span className="sr-only">, {MARKS[mark].words}</span>
    </span>
  );
}

/** What the tooltip says: each claim in full, then what is only worked in. */
export function holdingTitle(row: Pick<SessionRow, 'repos' | 'locks' | 'behind'>): string {
  const locks = row.locks ?? [];
  const lines = locks.map((lock) => {
    const waiting = (row.behind ?? []).filter((one) => one.holder === claimKey(lock));
    const claim = [
      `${lock.slug} phase ${lock.phase}: ${claimTokens(lock.scope).join(', ')}`,
      lock.branch ? `branch ${lock.branch}` : '',
      leaseWords(lock),
    ]
      .filter(Boolean)
      .join(', ');
    return `${claim}; ${waiting.length ? `queued behind: ${waiting.map(waiterWords).join(', ')}` : 'nothing queued behind it'}`;
  });
  for (const repo of row.repos ?? [])
    if (!claimsOn(repo.token, locks).length) lines.push(`${repo.token}: ${MARKS[repo.mark].words}`);
  return lines.join('\n');
}

/** The column: the first two repositories and a count, "holds nothing", or a dash. */
export function ReposCell({ row }: { row: SessionRow }) {
  if (row.holdsNothing) return <span className="text-ink-faint">holds nothing</span>;
  const repos = row.repos;
  if (!repos?.length) return <span className="text-ink-faint">—</span>;
  const hidden = repos.length - SHOWN;
  return (
    <span
      className="flex min-w-0 flex-wrap items-center gap-1"
      title={holdingTitle(row)}
      data-testid="repos-cell"
    >
      {repos.slice(0, SHOWN).map((repo) => (
        <RepoToken key={repo.token} {...repo} />
      ))}
      {hidden > 0 && <span className="text-meta text-ink-muted tabular-nums">{hidden} more</span>}
    </span>
  );
}

/** One line of the opened row's table: a claim on a repository, or work with none. */
interface HeldLine {
  key: string;
  token: string;
  mark: RepoMark;
  claim?: { slug: string; phase: number };
  branch?: string;
  lease: string;
}

function heldLines(row: Pick<SessionRow, 'repos' | 'locks'>): HeldLine[] {
  const locks = row.locks ?? [];
  return (row.repos ?? []).flatMap((repo): HeldLine[] => {
    const claims = claimsOn(repo.token, locks);
    if (!claims.length) return [{ key: repo.token, token: repo.token, mark: repo.mark, lease: 'no lease' }];
    return claims.map((lock) => ({
      key: `${repo.token}:${claimKey(lock)}`,
      token: repo.token,
      mark: lock.lapsed ? 'lapsed' : 'held',
      claim: { slug: lock.slug, phase: lock.phase },
      ...(lock.branch ? { branch: lock.branch } : {}),
      lease: leaseWords(lock),
    }));
  });
}

const PhaseLink = ({ claim }: { claim: { slug: string; phase: number } }) => (
  <a className="text-ink underline-offset-2 hover:underline" href={phaseHref(claim.slug, claim.phase)}>
    {claim.slug} phase {claim.phase}
  </a>
);

const Held = ({ mark }: { mark: RepoMark }) => (
  <span className="inline-flex items-center gap-1">
    <MarkIcon mark={mark} />
    {MARKS[mark].words}
  </span>
);

/** Who waits, per claim — said outright when nobody does. */
function Behind({ row }: { row: Pick<SessionRow, 'locks' | 'behind'> }) {
  const locks = row.locks ?? [];
  if (!locks.length) return null;
  const waiting = locks
    .map((lock) => ({ lock, behind: (row.behind ?? []).filter((one) => one.holder === claimKey(lock)) }))
    .filter((one) => one.behind.length);
  if (!waiting.length) return <p className="text-meta text-ink-muted">Nothing is queued behind its locks.</p>;
  return (
    <ul className="flex min-w-0 flex-col gap-0.5 text-meta text-ink-muted" data-testid="repos-behind">
      {waiting.map(({ lock, behind }) => (
        <li key={claimKey(lock)} className="min-w-0 break-words">
          Queued behind {lock.slug} phase {lock.phase}: {behind.map(waiterWords).join(', ')}.
        </li>
      ))}
    </ul>
  );
}

/**
 * What a session holds, per repository: how it is on it, under which phase lock,
 * on which branch and for how much longer — a table at a desk, a list on a phone.
 */
export function Holdings({ row }: { row: SessionRow }) {
  const phone = usePhone();
  const { wrapRef, tableRef, overflows, measured } = useTableFit();
  const lines = heldLines(row);
  if (!lines.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="repos-holdings">
      {phone ? (
        <ul className="flex min-w-0 flex-col gap-2">
          {lines.map((line) => (
            <li key={line.key} className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <Mono value={line.token} className="min-w-0 wrap-anywhere" />
                <Held mark={line.mark} />
              </span>
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-meta text-ink-muted">
                {line.claim ? <PhaseLink claim={line.claim} /> : 'no lock'}
                {line.branch ? <Mono value={line.branch} className="min-w-0 wrap-anywhere" /> : null}
                <span>{line.lease}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        // Scrolls only when measured wider than its box, and is then a stop a keyboard can reach.
        <TableWrap
          ref={wrapRef}
          scrolls={overflows || !measured}
          {...(overflows ? { tabIndex: 0, role: 'group', 'aria-label': 'What this session holds' } : {})}
        >
          {/* hand-rolled because: a five-column fact sheet inside one row's detail — nothing to sort, fold or
              rail, and a grid inside a grid's row would bring a second toolbar with it. */}
          <Table ref={tableRef}>
            <THead>
              <TR>
                <TH>Repo</TH>
                <TH>Held as</TH>
                <TH>Phase lock</TH>
                <TH>Branch</TH>
                <TH>Lease</TH>
              </TR>
            </THead>
            <TBody>
              {lines.map((line) => (
                <TR key={line.key}>
                  <TD>
                    <Mono value={line.token} className="wrap-anywhere" />
                  </TD>
                  <TD>
                    <Held mark={line.mark} />
                  </TD>
                  <TD>
                    {line.claim ? (
                      <PhaseLink claim={line.claim} />
                    ) : (
                      <span className="text-ink-muted">no lock</span>
                    )}
                  </TD>
                  <TD>
                    {line.branch ? (
                      <Mono value={line.branch} className="wrap-anywhere" />
                    ) : (
                      <span className="text-ink-faint">—</span>
                    )}
                  </TD>
                  <TD className="tabular-nums">{line.lease}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      )}
      <Behind row={row} />
    </div>
  );
}

/** The key to the marks, under the list — drawn once a row names a repository. */
export function ReposLegend({ rows }: { rows: readonly SessionRow[] }) {
  if (!rows.some((row) => row.repos?.length)) return null;
  return (
    <ul
      className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-meta text-ink-muted"
      aria-label="What the repository marks say"
      data-testid="repos-legend"
    >
      {LEGEND.map((mark) => (
        <li key={mark} className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden>
            <RepoToken token="repo" mark={mark} />
          </span>
          {MARKS[mark].legend}
        </li>
      ))}
    </ul>
  );
}
