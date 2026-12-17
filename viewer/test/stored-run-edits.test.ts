/**
 * Edits to a run nobody is driving, and the account seam underneath them (#22).
 *
 * On 2026-09-21 the operator re-registered a profile and moved two running
 * autopilot runs onto it. One move went through a live runner and was
 * journalled; the other took the stored-run branch, which set `accountId` and
 * returned — no journal line, no `accounts` manifest update, no `by`/`via`. The
 * record that came out of it names one account in one field and another in the
 * next, and nothing in its history can explain either.
 *
 * Two neighbours in the same path were as bad: removing an account deleted the
 * profile's config directory with no check that a live session's
 * `CLAUDE_CONFIG_DIR` pointed at it, and re-creating one re-minted the same
 * readable id — so a run record saying `accountId: "account"` named a path,
 * not a credential.
 *
 * SE-1..SE-3, one per ask.
 *
 * SE-6..SE-8 (steady-console phase 16, #466): an operator's edit to a run
 * WAITING on a clock — its `Runner` idle in memory, holding the run's state —
 * went to the file while the runner kept its own older copy, and that copy's
 * next save put the old pool, the old account and the lost queue mark back
 * with no journal line. The edit now lands on the copy the runner holds
 * (SE-6, SE-7), and a save from a copy behind the stored record changes no
 * operator-editable field, saying per field what it kept and dropped (SE-8).
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';
import { readStoredRun } from '../server/runner/state.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { Runner } = await import('../server/runner/runner.ts');
const { loadRun, newRun, phaseRecord, saveRun, OPERATOR_EDIT_FIELDS } = await import('../server/runner/state.ts');
const { RUN_SETTING_KEYS } = await import('../server/runner/runner-core.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
const { unattributedActor } = await import('../server/actor.ts');
const { AccountStore, profileConfigDir } = await import('../server/accounts/store.ts');
type RunState = import('../server/runner/state.ts').RunState;
type SessionView = import('../server/sessions/registry.ts').SessionView;

const PLAN = `---
slug: alpha
created: 2026-09-22
status: active
phases: 2
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | schema | — | — | app | it works |
| 2 | cart api | 1 | — | app | it still works |

## Phases

### Phase 1 — schema
- **Size:** S

### Phase 2 — cart api
- **Size:** S
`;

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'pc-stored-edit-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
  return root;
}

function service(root: string) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true,
    allowAccounts: true, scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => {}) as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  return svc;
}

/** A parked run with no loop behind it — the branch #22 is about. */
function storedRun(root: string, over: Partial<RunState> = {}): RunState {
  const state = newRun({ slug: 'alpha', root });
  state.status = 'parked';
  state.activePhase = 2;
  state.accounts = [{ id: 'default', minHeadroomPct: 15 }];
  phaseRecord(state, 2).status = 'parked';
  Object.assign(state, over);
  saveRun(state);
  return state;
}

const PRESS = {
  by: 'operator', via: 'api', origin: '127.0.0.1', remoteUser: null,
} as const;

test('SE-1: a stored-run account switch is journalled, and the active id joins the manifest', () => {
  const root = scratch();
  const svc = service(root);
  try {
    const run = storedRun(root);
    const outcome = svc.switchAccountRun('alpha', 'acct-b', PRESS as never);
    assert.equal(outcome.ok, true, outcome.reason);

    const after = readStoredRun(root, 'alpha', run.id)!;
    assert.equal(after.accountId, 'acct-b');
    assert.ok(
      after.accounts?.some((row) => row.id === 'acct-b'),
      'the record names an account its own manifest does not list — the two fields disagree',
    );

    const journal = readFileSync(journalFile(root, 'alpha', run.id), 'utf8')
      .split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; data?: Record<string, unknown> });
    const switched = journal.find((line) => line.event === 'run.account-switch');
    assert.ok(switched, 'the move left no line in the run\'s own history');
    assert.equal(switched!.data?.from, 'default');
    assert.equal(switched!.data?.to, 'acct-b');
    assert.equal(switched!.data?.checkpointed, null, 'no lane held a pid: `null`, not a count of zero');
    assert.equal(switched!.data?.by, 'operator');
    assert.equal(switched!.data?.via, 'api');
    assert.equal(switched!.data?.origin, '127.0.0.1');
  } finally {
    svc.close();
  }
});

test('SE-1: moving a stored run back to the machine login is journalled too', () => {
  const root = scratch();
  const svc = service(root);
  try {
    const run = storedRun(root, { accountId: 'acct-b', accounts: [{ id: 'acct-b', minHeadroomPct: 20 }] });
    assert.equal(svc.switchAccountRun('alpha', 'default', PRESS as never).ok, true);
    const journal = readFileSync(journalFile(root, 'alpha', run.id), 'utf8')
      .split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; data?: Record<string, unknown> });
    const switched = journal.find((line) => line.event === 'run.account-switch');
    assert.ok(switched, 'a move BACK to the default is still a move');
    assert.equal(switched!.data?.from, 'acct-b');
    assert.equal(switched!.data?.to, 'default');
  } finally {
    svc.close();
  }
});

test('SE-2: an account a live session is signed into cannot be removed under it', async () => {
  const root = scratch();
  const svc = service(root);
  try {
    const accounts = (svc as unknown as {
      accounts: { dir: string; store: InstanceType<typeof AccountStore> };
    }).accounts;
    const id = 'account';
    // A registered profile, and a live session whose CLAUDE_CONFIG_DIR is its
    // config directory — the exact shape that lost a session's transcripts.
    accounts.store.add({ id, kind: 'profile', name: 'account', createdAt: new Date().toISOString() });
    const dir = profileConfigDir(id, accounts.dir);
    (svc as unknown as { sessionViews(): SessionView[] }).sessionViews =
      () => ([{ sessionId: 'sess-live', kind: 'agent', presence: 'live', configDir: dir } as unknown as SessionView]);

    await assert.rejects(
      () => svc.removeAccount(id),
      (error: Error) => {
        assert.match(error.message, /sess-live|1 live session|signed in/i,
          'the refusal does not name what is holding the account');
        assert.equal((error as { status?: number }).status, 409);
        return true;
      },
      'the profile\'s config directory was deleted under a session that is using it',
    );
  } finally {
    svc.close();
  }
});

test('SE-3: a re-created profile never reuses a removed one\'s id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-account-ids-'));
  const store = new AccountStore(dir);
  const first = store.newId('account');
  store.add({ id: first, kind: 'profile', name: 'account', createdAt: new Date().toISOString() });
  store.remove(first);

  const second = store.newId('account');
  assert.notEqual(
    second, first,
    'the new profile took the removed one\'s id — and its directory path — so a run record '
    + 'naming it cannot tell the two credentials apart',
  );

  // Across a restart, too: the refusal has to be on disk, not in memory.
  const reopened = new AccountStore(dir);
  assert.notEqual(reopened.newId('account'), first);
});

test('SE-4: a settings patch on a stored run is journalled on that run, with who asked (control-tower phase 77, #101)', () => {
  const root = scratch();
  const svc = service(root);
  try {
    const run = storedRun(root, { resumeOnRestart: false, relay: 'off' });
    const edited = svc.configureRun('alpha', { resumeOnRestart: true, relay: 'last-resort' }, 'operator');
    assert.equal(edited?.resumeOnRestart, true);
    const after = readStoredRun(root, 'alpha', run.id)!;
    assert.equal(after.resumeOnRestart, true, 'the answer the next restart reads');
    assert.equal(after.relay, 'last-resort');
    const journal = readFileSync(journalFile(root, 'alpha', run.id), 'utf8')
      .split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; data?: Record<string, unknown> });
    const line = journal.find((entry) => entry.event === 'run.reconfigured');
    assert.ok(line, 'the edit left no line in the run\'s own history');
    assert.equal((line!.data?.patch as Record<string, unknown>)?.resumeOnRestart, true);
    assert.equal(line!.data?.stored, true);
    assert.equal(line!.data?.by, 'operator');
  } finally {
    svc.close();
  }
});

test('SE-5: journalStoredEdit inherits the reason the request gave (control-tower phase 96, #142)', () => {
  const root = scratch();
  const svc = service(root);
  try {
    const run = storedRun(root);
    const why = 'moving the run onto the profile whose credit covers the weekly limit';
    assert.equal(svc.switchAccountRun('alpha', 'acct-b', { ...PRESS, reason: why } as never).ok, true);
    const journal = readFileSync(journalFile(root, 'alpha', run.id), 'utf8')
      .split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; data?: Record<string, unknown> });
    assert.equal(journal.find((line) => line.event === 'run.account-switch')?.data?.reason, why);
    // …and an edit given no reason writes no key.
    svc.switchAccountRun('alpha', 'default', PRESS as never);
    const back = readFileSync(journalFile(root, 'alpha', run.id), 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; data?: Record<string, unknown> })
      .filter((line) => line.event === 'run.account-switch').at(-1);
    assert.equal('reason' in (back?.data ?? {}), false);
  } finally {
    svc.close();
  }
});

/* ------------------------------------------------------------------ *
 * #466 — an edit to a run waiting on a clock, its Runner idle in memory
 * ------------------------------------------------------------------ */

type JournalLine = { event: string; phase?: number; data?: Record<string, unknown> };
const journalOf466 = (root: string, runId: string): JournalLine[] => (existsSync(journalFile(root, 'alpha', runId))
  ? readFileSync(journalFile(root, 'alpha', runId), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as JournalLine)
  : []);

/** Register an account profile once per process: the sandbox's store outlives each test. */
function ensureAccount(svc: ReturnType<typeof service>, id: string): void {
  const { store } = (svc as unknown as { accounts: { store: InstanceType<typeof AccountStore> } }).accounts;
  try { store.add({ id, kind: 'profile', name: id, createdAt: new Date().toISOString() }); } catch { /* already registered */ }
}

/** One HTTP call against the real route table, read the way a client reads it. */
async function call(svc: unknown, method: 'GET' | 'POST', path: string, body: Record<string, unknown> = {}) {
  const { handleApi } = await import('../server/api/routes.ts');
  const out: { status: number; body: Record<string, unknown> } = { status: 0, body: {} };
  const req = {
    method,
    headers: { 'x-phase-console': '1', host: '127.0.0.1:4123', 'user-agent': 'Mozilla/5.0 (stored-edit test)' },
    on() { return this; },
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); },
  };
  const res = {
    req,
    writeHead(status: number) { out.status = status; return this; },
    setHeader() { return this; },
    end(chunk: unknown) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
      try { out.body = JSON.parse(text) as Record<string, unknown>; } catch { out.body = { text }; }
    },
    on() { return this; },
  };
  await handleApi({ service: svc } as never, req as never, res as never, new URL(`http://127.0.0.1${path}`));
  return out;
}

/** Engine stubs: a board with nothing left to board, so a resumed loop reads it and finishes. */
function doneScripts(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pc-stored-edit-scripts-'));
  const write = (name: string, body: string) => {
    writeFileSync(join(dir, name), body, 'utf8');
    chmodSync(join(dir, name), 0o755);
  };
  write('phase-graph.sh', `#!/usr/bin/env bash
set -u
case "\${2:-}" in
  --memory-block) echo "done: 1,2"; echo "in-progress: "; echo "stuck: "; echo "ready: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase \${3:-} of $1" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`);
  write('phase-lock.sh', '#!/usr/bin/env bash\nexit 0\n');
  write('validate.sh', '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  return dir;
}

/**
 * A run WAITING on a clock — phase 2 parked on a declared wait, the run's wait
 * clock an hour out — whose `Runner` is in the service's map, idle, holding the
 * run's state: the shape `deal-stage-v2` and `fleet-open-issues-2026-10` were in.
 */
function waitingRun(svc: ReturnType<typeof service>, root: string) {
  for (const id of ['acct-a', 'acct-b', 'acct-c']) ensureAccount(svc, id);
  const state = newRun({ slug: 'alpha', root, accountId: 'acct-a', accounts: [{ id: 'acct-a', minHeadroomPct: 3 }, { id: 'acct-c', minHeadroomPct: 3 }] });
  state.status = 'waiting';
  state.activePhase = 2;
  state.waitUntil = new Date(Date.now() + 3_600_000).toISOString();
  phaseRecord(state, 1).status = 'done';
  phaseRecord(state, 2).status = 'waiting';
  saveRun(state);
  const runner = new Runner({
    scriptsDir: doneScripts(),
    spawn: async () => { throw new Error('nothing should board: every phase is done'); },
    verificationText: () => '`true`',
    checkAuth: async () => ({ loggedIn: true, checkedAt: '' }),
    onEvent: () => {},
  } as never);
  (runner as unknown as { state: RunState }).state = state;
  (svc as unknown as { runners: Map<string, unknown> }).runners.set('alpha', runner);
  assert.equal(runner.busy(), false, 'the runner holds the run and is NOT driving it — #466\'s idle runner');
  return { state, runner };
}

const POOL = [{ id: 'acct-a', minHeadroomPct: 15 }, { id: 'acct-b', minHeadroomPct: 15 }];

/** The three operator edits of #466, through the real doors: the pool, the account, a queue mark. */
async function threeEdits(svc: ReturnType<typeof service>) {
  const settings = await call(svc, 'POST', '/api/run/alpha/settings', { accounts: POOL });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));
  const switched = await call(svc, 'POST', '/api/run/alpha/switch-account', { accountId: 'acct-b', when: 'boundary' });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  const withdrawn = await call(svc, 'POST', '/api/queue/withdraw', { slug: 'alpha', phase: 2 });
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
}

/** The four fields #466 lost, as a record reads them. */
const edited = (run: RunState | null) => ({
  accounts: run?.accounts?.map((row) => `${row.id}:${row.minHeadroomPct}`).sort(),
  accountId: run?.accountId,
  choice: run?.accountChoice?.accountId,
  withdrawn: Boolean(run?.phases?.['2']?.queueControl?.withdrawn),
});

const EDITED = { accounts: ['acct-a:15', 'acct-b:15'], accountId: 'acct-b', choice: 'acct-b', withdrawn: true };

/**
 * Criterion 3's audit: every change of the four fields between two reads of
 * the record is accounted for by a journal line written between them.
 */
const EXPLAINS: Record<string, readonly string[]> = {
  accounts: ['run.reconfigured', 'run.account-switch', 'run.resume-settings', 'run.persist-stale'],
  accountId: ['run.account-switch', 'run.account-switch-reverted', 'run.resume-settings', 'run.persist-stale'],
  choice: ['run.account-switch', 'run.account-switch-reverted', 'run.persist-stale'],
  withdrawn: ['phase.queue-withdrawn', 'phase.queue-requeued', 'phase.queue-restored', 'phase.queue-cleared', 'run.persist-stale', 'phase.declaration-consumed'],
};
function audit(root: string, runId: string, reads: { record: ReturnType<typeof edited>; seen: number }[]): void {
  const journal = journalOf466(root, runId);
  for (let i = 1; i < reads.length; i += 1) {
    const [before, after] = [reads[i - 1], reads[i]];
    const between = journal.slice(before.seen, after.seen).map((line) => line.event);
    for (const field of Object.keys(EXPLAINS) as (keyof typeof EXPLAINS)[]) {
      const moved = JSON.stringify(before.record[field as keyof ReturnType<typeof edited>]) !== JSON.stringify(after.record[field as keyof ReturnType<typeof edited>]);
      if (!moved) continue;
      assert.ok(
        between.some((event) => EXPLAINS[field].includes(event)),
        `${field} moved between read ${i - 1} and read ${i} (${JSON.stringify(before.record[field as keyof ReturnType<typeof edited>])} → `
        + `${JSON.stringify(after.record[field as keyof ReturnType<typeof edited>])}) and no journal line says so: ${between.join(', ') || 'none'}`,
      );
    }
  }
}

test('SE-6: an edit to a waiting run lands on the state its idle Runner holds, and survives that Runner\'s next save (#466)', async () => {
  const root = scratch();
  const svc = service(root);
  try {
    const { state, runner } = waitingRun(svc, root);
    const reads = [{ record: edited(readStoredRun(root, 'alpha', state.id)), seen: journalOf466(root, state.id).length }];
    await threeEdits(svc);
    // The runner's own copy IS the record now — the edit did not go round it.
    assert.deepEqual(edited(runner.current()), EDITED, 'the idle runner still holds the old pool, account or queue mark');
    reads.push({ record: edited(readStoredRun(root, 'alpha', state.id)), seen: journalOf466(root, state.id).length });
    // …and the runner's next save writes what it holds.
    (runner as unknown as { persistNow(): void }).persistNow();
    const disk = readStoredRun(root, 'alpha', state.id);
    assert.deepEqual(edited(disk), EDITED, 'the idle runner\'s next save put the old values back');
    reads.push({ record: edited(disk), seen: journalOf466(root, state.id).length });
    audit(root, state.id, reads);
  } finally {
    svc.close();
  }
});

test('SE-6: an idle Runner whose copy is behind the record takes the record before the edit lands on it (#466)', async () => {
  const root = scratch();
  const svc = service(root);
  try {
    const { state, runner } = waitingRun(svc, root);
    // Another writer moves the file past the runner's copy.
    const other = loadRun(root, 'alpha', state.id, null)!;
    other.reopenedAt = '2026-12-11T00:00:00.000Z';
    saveRun(other);
    const settings = await call(svc, 'POST', '/api/run/alpha/settings', { accounts: POOL });
    assert.equal(settings.status, 200, JSON.stringify(settings.body));
    const disk = readStoredRun(root, 'alpha', state.id)!;
    assert.equal(disk.reopenedAt, '2026-12-11T00:00:00.000Z', 'the edit carried the runner\'s older copy over a newer record');
    assert.deepEqual(edited(disk).accounts, EDITED.accounts);
    assert.equal(runner.current()?.reopenedAt, '2026-12-11T00:00:00.000Z', 'the runner still holds the copy the record moved past');
    assert.equal(runner.current(), state, 'the runner holds the same object, brought up to the record in place');
  } finally {
    svc.close();
  }
});

test('SE-7: the edit is still in force after the clock fires and the run resumes, and after an operator\'s Retry (#466)', async () => {
  for (const door of ['clock', 'retry'] as const) {
    const root = scratch();
    const svc = service(root);
    try {
      const { state, runner } = waitingRun(svc, root);
      const reads = [{ record: edited(readStoredRun(root, 'alpha', state.id)), seen: journalOf466(root, state.id).length }];
      await threeEdits(svc);
      reads.push({ record: edited(readStoredRun(root, 'alpha', state.id)), seen: journalOf466(root, state.id).length });
      // The idle runner saves once more while it waits — a watch tick, a lane mark.
      (runner as unknown as { persistNow(): void }).persistNow();
      reads.push({ record: edited(readStoredRun(root, 'alpha', state.id)), seen: journalOf466(root, state.id).length });
      if (door === 'clock') {
        await runner.start({ slug: 'alpha', root, resumeRunId: state.id, actor: unattributedActor('armLimitResume:runtime') } as never);
      } else {
        // An operator's Retry of the parked phase: the service's own door, its relaunch handed to this runner.
        (svc as unknown as { startRun: (slug: string, options: Record<string, unknown>) => Promise<RunState> }).startRun =
          (slug, options) => runner.start({ slug, root, ...options } as never);
        // Phase 22 (#483): a press on a withdrawn phase is refused by name and changes nothing — only
        // the requeue verb lifts a withdrawal — so the operator re-queues the phase, then retries it.
        const refused = await call(svc, 'POST', '/api/run/alpha/retry', { phase: 2 });
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.match(String((refused.body as { error?: string }).error), /withdrawn from the queue[\s\S]*Re-queue it first/);
        reads.push({ record: edited(readStoredRun(root, 'alpha', state.id)), seen: journalOf466(root, state.id).length });
        assert.deepEqual(reads.at(-1)!.record, reads.at(-2)!.record, 'the refused Retry moved an edit');
        const requeued = await call(svc, 'POST', '/api/queue/requeue', { slug: 'alpha', phase: 2 });
        assert.equal(requeued.status, 200, JSON.stringify(requeued.body));
        reads.push({ record: edited(readStoredRun(root, 'alpha', state.id)), seen: journalOf466(root, state.id).length });
        const retried = await call(svc, 'POST', '/api/run/alpha/retry', { phase: 2 });
        assert.equal(retried.status, 200, JSON.stringify(retried.body));
      }
      await runner.wait();
      const disk = readStoredRun(root, 'alpha', state.id)!;
      reads.push({ record: edited(disk), seen: journalOf466(root, state.id).length });
      const resumed = journalOf466(root, state.id).filter((line) => line.event === 'run.start' && line.data?.resumed === true).at(-1);
      assert.ok(resumed, `${door}: the run never resumed`);
      assert.equal(resumed!.data?.account, 'acct-b', `${door}: the resumed run.start reads the account from before the switch`);
      assert.deepEqual(edited(disk).accounts, EDITED.accounts, `${door}: the record reads the launch pool again`);
      assert.equal(disk.accountId, 'acct-b', `${door}: the record reads the account from before the switch`);
      assert.equal(disk.accountChoice?.accountId, 'acct-b', `${door}: the person's choice was replaced by an older one`);
      if (door === 'clock') assert.ok(disk.phases['2']?.queueControl?.withdrawn, 'the clock\'s resume dropped the queue mark');
      audit(root, state.id, reads);
    } finally {
      svc.close();
    }
  }
});

test('SE-8: a save from a copy behind the stored record changes no operator-editable field, and journals what it kept and dropped (#466)', async () => {
  const root = scratch();
  const svc = service(root);
  try {
    ensureAccount(svc, 'acct-b');
    const run = storedRun(root, { accountId: 'acct-a', accounts: [{ id: 'acct-a', minHeadroomPct: 3 }] });
    // A copy taken now — the generation the record is at — and kept, the way a runner keeps its state.
    const stale = loadRun(root, 'alpha', run.id, null)!;
    // The operator's edits reach the record through the stored doors (no runner holds this run).
    assert.ok(svc.configureRun('alpha', { accounts: POOL }, 'operator'));
    assert.equal(svc.switchAccountRun('alpha', 'acct-b', PRESS as never).ok, true);
    assert.equal(svc.queueControl('withdraw', { slug: 'alpha', phase: 2 }, PRESS as never).ok, true);
    const before = readStoredRun(root, 'alpha', run.id)!;
    // The old copy moves on with work of its own, and saves.
    stale.model = 'claude-sonnet-5-5';
    phaseRecord(stale, 2).costUsd = 1.25;
    saveRun(stale);
    const after = readStoredRun(root, 'alpha', run.id)!;
    assert.deepEqual(after.accounts, before.accounts, 'the stale copy put the launch pool back');
    assert.equal(after.accountId, before.accountId, 'the stale copy put the old account back');
    assert.deepEqual(after.accountChoice, before.accountChoice, 'the stale copy put the old choice back');
    assert.deepEqual(after.phases['2']?.queueControl, before.phases['2']?.queueControl, 'the stale copy dropped the queue mark');
    // What the copy did that nobody else touched is its own, newer work, and stands.
    assert.equal(after.model, 'claude-sonnet-5-5');
    assert.equal(after.phases['2']?.costUsd, 1.25);
    // …and the copy itself now holds the record's values: its next save is no longer stale.
    assert.equal(stale.accountId, 'acct-b');
    const stales = journalOf466(root, run.id).filter((line) => line.event === 'run.persist-stale');
    assert.deepEqual(stales.map((line) => line.data?.field).sort(), ['accountChoice', 'accountId', 'accounts', 'queueControl'],
      'one run.persist-stale per field that differed');
    const account = stales.find((line) => line.data?.field === 'accountId')!;
    assert.equal(account.data?.kept, 'acct-b');
    assert.equal(account.data?.dropped, 'acct-a');
    assert.equal(stales.find((line) => line.data?.field === 'queueControl')?.phase, 2, 'a phase field names its phase');
    // A save from a CURRENT copy journals nothing.
    saveRun(stale);
    assert.equal(journalOf466(root, run.id).filter((line) => line.event === 'run.persist-stale').length, 4);
  } finally {
    svc.close();
  }
});

test('SE-8: OPERATOR_EDIT_FIELDS covers every field a settings patch, a switch, a queue verb, a note and a waiver write', () => {
  for (const key of [...RUN_SETTING_KEYS, 'autoRecover', 'qaFixStrategy', 'qaRoundBudgetUsd', 'accountChoice', 'notes', 'verifyWaivers']) {
    assert.ok((OPERATOR_EDIT_FIELDS.run as readonly string[]).includes(key), `${key} is written by an operator's edit and is not guarded`);
  }
  assert.deepEqual([...OPERATOR_EDIT_FIELDS.phase], ['queueControl']);
});
