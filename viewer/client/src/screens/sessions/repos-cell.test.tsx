/**
 * The Repos column, what a row holds opened, and the key to its marks (design
 * §5, steady-console phase 29). How a row's repositories are joined is
 * `model.test.ts`'s; what is pinned here is how each is SAID: its mark in words
 * beside its token, the first two and a count, "holds nothing" and "—", and per
 * claim the phase, the branch, the time left (or how long ago it lapsed) and
 * who is queued behind — another console's phase named with its console.
 */

import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { LockRow } from '@/data/api';
import type { SessionRow } from './model';
import { Holdings, ReposCell, ReposLegend, holdingTitle } from './repos-cell';

const MIN = 60_000;
const NOW = Date.now();

const lock = (over: Partial<LockRow>): LockRow =>
  ({
    slug: 'alpha',
    phase: 3,
    phaseTitle: 'Server',
    owner: 'autopilot/run-1',
    holderKind: 'autopilot',
    runId: 'run-1',
    scope: ['app'],
    branch: 'pe/alpha',
    presence: 'live',
    lapsed: false,
    leaseUntil: NOW + 58 * MIN,
    blocking: [],
    ...over,
  }) as LockRow;

const row = (over: Partial<SessionRow>): SessionRow =>
  ({ key: 'lane:run-1#3', kind: 'lane', label: 'Alpha P3', live: true, ...over }) as SessionRow;

const tokens = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="repos-cell"] [data-repo]')].map(
    (el) => `${el.dataset.repo}:${el.dataset.mark}`,
  );

describe('the Repos cell', () => {
  it('draws the first two repositories with their mark said in words, and counts the rest', () => {
    render(
      <ReposCell
        row={row({
          repos: [
            { token: 'app', mark: 'held' },
            { token: 'lib', mark: 'lapsed' },
            { token: 'docs', mark: 'edited' },
          ],
        })}
      />,
    );
    expect(tokens()).toEqual(['app:held', 'lib:lapsed']);
    const cell = screen.getByTestId('repos-cell');
    expect(cell).toHaveTextContent('app, locked');
    expect(cell).toHaveTextContent('lib, lease lapsed');
    expect(cell).toHaveTextContent('1 more');
    // The lapsed one is told apart by more than its hue: a dashed edge.
    expect(cell.querySelector('[data-mark="lapsed"]')!.className).toContain('border-dashed');
  });

  it('says each claim in its title: phase, branch, time left, and who waits', () => {
    const title = holdingTitle(
      row({
        repos: [
          { token: 'app', mark: 'held' },
          { token: 'lib', mark: 'lapsed' },
          { token: 'docs', mark: 'edited' },
        ],
        locks: [
          lock({}),
          lock({
            slug: 'beta',
            phase: 2,
            scope: ['lib'],
            branch: undefined,
            lapsed: true,
            leaseUntil: NOW - 12 * MIN,
          }),
        ],
        behind: [{ holder: 'alpha#3', slug: 'gamma', phase: 7, console: 'hub' }],
      }),
    );
    expect(title.split('\n')).toEqual([
      'alpha phase 3: app, branch pe/alpha, 58m left; queued behind: gamma phase 7 on the hub console',
      'beta phase 2: lib, lapsed 12 minutes ago; nothing queued behind it',
      'docs: edited, not locked',
    ]);
  });

  it('says a read-only session holds nothing, and draws a dash for a session in no repository', () => {
    const { rerender } = render(<ReposCell row={row({ holdsNothing: true })} />);
    expect(document.body).toHaveTextContent('holds nothing');
    rerender(<ReposCell row={row({})} />);
    expect(document.body.textContent).toBe('—');
  });
});

describe('what a row holds, opened', () => {
  const holding = row({
    repos: [
      { token: 'app', mark: 'held' },
      { token: 'docs', mark: 'edited' },
    ],
    locks: [lock({})],
    behind: [
      { holder: 'alpha#3', slug: 'beta', phase: 2 },
      { holder: 'alpha#3', slug: 'gamma', phase: 14, console: 'hub' },
    ],
  });

  it('lists each repository with how it is held, the phase lock, its branch and its lease', () => {
    render(<Holdings row={holding} />);
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(
      rows.map((one) =>
        within(one)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      ),
    ).toEqual([
      ['app', 'locked', 'alpha phase 3', 'pe/alpha', '58m left'],
      ['docs', 'edited, not locked', 'no lock', '—', 'no lease'],
    ]);
    expect(within(rows[0]!).getByRole('link', { name: 'alpha phase 3' })).toHaveAttribute(
      'href',
      '#/plan/alpha/phase/3',
    );
  });

  it('names who is queued behind each claim, another console’s phase with its console', () => {
    render(<Holdings row={holding} />);
    expect(screen.getByTestId('repos-behind')).toHaveTextContent(
      'Queued behind alpha phase 3: beta phase 2, gamma phase 14 on the hub console.',
    );
  });

  it('says so when nothing is queued', () => {
    render(<Holdings row={row({ repos: [{ token: 'app', mark: 'held' }], locks: [lock({})] })} />);
    expect(document.body).toHaveTextContent('Nothing is queued behind its locks.');
  });
});

describe('the key to the marks', () => {
  it('is drawn once a row names a repository, and not before', () => {
    const { rerender } = render(<ReposLegend rows={[row({})]} />);
    expect(screen.queryByTestId('repos-legend')).toBeNull();
    rerender(<ReposLegend rows={[row({ repos: [{ token: 'app', mark: 'held' }] })]} />);
    const legend = screen.getByTestId('repos-legend');
    expect(legend).toHaveTextContent('holds a phase lock');
    expect(legend).toHaveTextContent('edited in this session, no lock');
    expect(legend).toHaveTextContent('its lease lapsed');
  });
});

