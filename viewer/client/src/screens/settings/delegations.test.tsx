/**
 * Settings ▸ Permissions ▸ Delegations (steady-console phase 26, #564): every
 * grant — delegate, plan, phases or class, covers, who granted it through
 * which door, expiry, state — with Revoke on a live one, a plan whose grants
 * cannot be read said as such, and the grant form whose question says which
 * door a grant needs on this console.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Delegation } from '@/data/api';
import { renderWithClient, sent, type FixtureServer } from './test-kit';

const server = vi.hoisted((): FixtureServer => ({ reads: {}, calls: [] }));
vi.mock('@/data/http', async (importOriginal) =>
  (await import('./test-kit')).fixtureHttp(await importOriginal(), server),
);
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/ui', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/ui')>()), toast }));

import { DelegationsGroup } from './delegations';

const LIVE: Delegation = {
  id: 'abcdef012345',
  slug: 'demo',
  delegate: 'ai-session-supervisor',
  phases: [3, 4],
  class: null,
  covers: ['gates', 'card-tool'],
  expires: '2026-12-20T18:00:00Z',
  by: 'mobin',
  granted: '2026-12-13T09:00:00Z',
  door: 'console',
  revoked: null,
  state: 'live',
  why: 'until 2026-12-20T18:00:00Z',
};
const REVOKED: Delegation = {
  ...LIVE,
  id: '0123456789ab',
  delegate: 'pat',
  phases: null,
  class: 'copy',
  state: 'revoked',
  revoked: '2026-12-14T10:00:00Z',
  why: 'revoked',
};

beforeEach(() => {
  server.reads = {};
  server.calls = [];
  toast.mockReset();
  server.reads['/api/state'] = { allowWrites: true, ownerDoor: 'unenrolled' };
});

describe('the list', () => {
  it('names each grant — who, what it reaches, who granted it through which door, its state — and offers Revoke on a live one', async () => {
    server.reads['/api/delegations'] = { grants: [LIVE, REVOKED], unreadable: [] };
    server.reads['POST /api/plans/demo/delegations/abcdef012345/revoke'] = {
      ok: true,
      status: 200,
      detail: 'revoked',
    };
    renderWithClient(<DelegationsGroup allowWrites />);
    const rows = await screen.findAllByTestId('delegation-row');
    expect(rows.map((row) => row.getAttribute('data-state'))).toEqual(['live', 'revoked']);
    expect(rows[0]).toHaveTextContent('ai-session-supervisor may approve demo’s gates');
    expect(rows[0]).toHaveTextContent('Phases 3, 4 · covers');
    expect(rows[0]).toHaveTextContent('Live until 2026-12-20 18:00Z');
    expect(rows[0]).toHaveTextContent('Granted by mobin through the console door');
    expect(rows[1]).toHaveTextContent('Every phase whose gate says “copy”');
    expect(within(rows[1]!).queryByRole('button', { name: 'Revoke' })).toBeNull();
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Revoke' }));
    await waitFor(() =>
      expect(sent(server, 'POST', '/api/plans/demo/delegations/abcdef012345/revoke')).toHaveLength(1),
    );
    await waitFor(() => expect(toast).toHaveBeenCalledWith('revoked', 'ok'));
  });

  it('says a plan whose grants cannot be read — never as a delegation', async () => {
    server.reads['/api/delegations'] = {
      grants: [],
      unreadable: [{ slug: 'other', detail: 'the engine exited 2' }],
    };
    renderWithClient(<DelegationsGroup allowWrites={false} />);
    expect(
      await screen.findByText(/other’s delegations could not be read — the engine exited 2/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('delegation-grant')).toBeNull();
  });
});

describe('the grant', () => {
  it('asks first, says this console has no owner key, and posts the grant as filled in', async () => {
    server.reads['/api/delegations'] = { grants: [], unreadable: [] };
    server.reads['POST /api/plans/demo/delegations'] = { ok: true, status: 200, detail: 'granted' };
    renderWithClient(<DelegationsGroup allowWrites />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Plan' }), { target: { value: 'demo' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Delegate' }), { target: { value: 'pat' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Phases' }), { target: { value: '3, 4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Grant a delegation' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(/no owner key yet/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Grant it' }));
    await waitFor(() =>
      expect(sent(server, 'POST', '/api/plans/demo/delegations')).toEqual([
        { delegate: 'pat', expires: '7d', phases: [3, 4], covers: ['gates'] },
      ]),
    );
  });

  it('on a console with an owner key, the question says the grant is the owner’s press', async () => {
    server.reads['/api/state'] = { allowWrites: true, ownerDoor: 'enrolled' };
    server.reads['/api/delegations'] = { grants: [], unreadable: [] };
    renderWithClient(<DelegationsGroup allowWrites />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Plan' }), { target: { value: 'demo' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Delegate' }), { target: { value: 'pat' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Grant a delegation' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Grant a delegation' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(
      /has an owner key: the grant is the owner’s press/,
    );
  });
});
