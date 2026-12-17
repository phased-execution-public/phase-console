/**
 * A conflict card answers many at once (steady-console phase 46, #659): the
 * choices the server mints on a radar conflict card — *Leave all N for this
 * run (<slug>)* and *Leave all N for this pair (<a × b>)* — are drawn as the
 * card's own options beside Leave, and pressing one sends the one bulk ack the
 * server bound: `POST /api/inbox/ack {run | pairClass, answer: 'leave'}`.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { inbox, run } = vi.hoisted(() => ({ inbox: vi.fn(), run: vi.fn() }));

vi.mock('@/data/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/data/api')>();
  return { ...actual, api: { ...actual.api, inbox, run } };
});

import type { TurnItem, TurnOption } from '@/data/api';
import { inboxApi } from '@/data/api/inbox';
import { queryClientConfig } from '@/data/keys';
import { pressOption } from '@/data/turn';
import { TurnItemCard as ItemCard } from '@/screens/turn/parts';
import { TooltipProvider } from '@/ui/tooltip';

const AT = '2026-12-14T10:00:00.000Z';
const ROW = 'conflict:beta:::pe/alpha × pe/beta';

const LEAVE: TurnOption = {
  id: 'leave',
  label: 'Leave them, and resolve the conflict when the branches meet',
  consequence: 'Nothing moves now. This marks it seen.',
  verb: { method: 'POST', endpoint: '/api/inbox/ack', body: { id: ROW, answer: 'leave' } },
};
const LEAVE_RUN: TurnOption = {
  id: 'leave-run',
  label: 'Leave all 93 for this run (alpha)',
  consequence:
    'Nothing moves now; every open conflict card of alpha is marked seen and resolved when its branches meet.',
  verb: { method: 'POST', endpoint: '/api/inbox/ack', body: { run: 'alpha', answer: 'leave' } },
};
const LEAVE_PAIR: TurnOption = {
  id: 'leave-pair',
  label: 'Leave all 2 for this pair (pe/alpha × pe/beta)',
  consequence: 'Nothing moves now; this pair of branches is left in every repository it conflicts in.',
  verb: {
    method: 'POST',
    endpoint: '/api/inbox/ack',
    body: { pairClass: 'pe/alpha × pe/beta', answer: 'leave' },
  },
};

function conflictCard(options: TurnOption[]): TurnItem {
  return {
    item: ROW,
    record: 'projected',
    source: 'conflict',
    kind: 'decision',
    why: 'decision',
    proofType: 'answer',
    group: 'decide',
    rows: [ROW],
    title: 'pe/alpha × pe/beta — these branches would not merge',
    need: 'A real merge conflict is already sitting between them, in ledger.py.',
    how: 'Leave them and resolve the conflict once, when the branches meet.',
    severity: 'needs-you',
    slug: 'beta',
    since: AT,
    href: '/plan/beta/run',
    actions: [],
    options,
  } as unknown as TurnItem;
}

function mount(ui: ReactNode) {
  inbox.mockResolvedValue({ items: [], generatedAt: AT });
  return render(
    <QueryClientProvider client={new QueryClient(queryClientConfig)}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  run.mockResolvedValue({ run: null });
});

describe('a conflict card answers many at once (#659)', () => {
  it('draws Leave all for this run and for this pair beside Leave', async () => {
    mount(<ItemCard item={conflictCard([LEAVE, LEAVE_RUN, LEAVE_PAIR])} perform={vi.fn()} />);
    expect(await screen.findByText('Leave all 93 for this run (alpha)')).toBeInTheDocument();
    expect(screen.getByText('Leave all 2 for this pair (pe/alpha × pe/beta)')).toBeInTheDocument();
    expect(
      screen.getByText('Leave them, and resolve the conflict when the branches meet'),
    ).toBeInTheDocument();
  });

  it('a card alone in its run and its pair offers neither', async () => {
    mount(<ItemCard item={conflictCard([LEAVE])} perform={vi.fn()} />);
    expect(
      await screen.findByText('Leave them, and resolve the conflict when the branches meet'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Leave all/)).toBeNull();
  });

  it('pressing one sends the one bulk ack the server bound — the run, or the pair class', async () => {
    const act = vi
      .spyOn(inboxApi, 'inboxAct')
      .mockResolvedValue({ results: [], acked: 93, settled: 93 } as never);
    await pressOption(LEAVE_RUN);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act.mock.calls[0]![0]).toMatchObject({
      endpoint: '/api/inbox/ack',
      method: 'POST',
      body: { run: 'alpha', answer: 'leave' },
    });
    await pressOption(LEAVE_PAIR);
    expect(act.mock.calls[1]![0]).toMatchObject({
      endpoint: '/api/inbox/ack',
      body: { pairClass: 'pe/alpha × pe/beta', answer: 'leave' },
    });
  });
});
