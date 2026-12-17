/**
 * The Stop hook's fast gate holds only on a red that is the session's
 * (steady-console phase 17, amendment 2 — #686).
 *
 * The gate ran the phase's fast §Verification lines as the session left and
 * held it on every red — a red its own baseline had recorded included — and
 * told it to "declare it (`phase-outcome.sh … partial --reason other`)": a
 * session that had finished its work rewrote its handoff `in-progress` and
 * declared itself unfinished over a red that was never its own.
 *
 * FG-1  a line red in the recorded baseline, with the same red now, is skipped:
 *       no hold, journalled `phase.fast-gate` with it `inherited`
 * FG-2  a line the baseline has not recorded yet still holds, and the refusal
 *       says "if this red was already on the base tree, record a `ruling --kind
 *       deviation` naming it and declare `complete` again" — never "partial"
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import { fastGateRefusal } from '../server/runner/runner-core.ts';
import { foldCommand, type VerifyOptions } from '../server/runner/verify.ts';
import { appendLedger, verificationsFile, type LedgerRow } from '../server/runner/verify-ledger.ts';
import { newRun, phaseRecord, type RunState, type VerifySummary } from '../server/runner/state.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

const LINT = 'npm run lint';
const UNIT = 'npm run test:unit';
const A = 'src/cart.test.ts > cart > adds two items';

/** A runner over a stored run, its fast lines measured fast in the ledger, its gate answering `now`. */
function gate(now: VerifySummary, baseline?: (state: RunState) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-fg-')));
  TRASH.push(root);
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  appendLedger(verificationsFile(root, 'demo'), [LINT, UNIT].map((command): LedgerRow => ({
    type: 'verification', slug: 'demo', phase: 1, run: 'earlier', at: '2026-12-12T08:00:00.000Z', kind: 'verify',
    command: foldCommand(command), code: 0, ms: 4_000, ok: true,
  })));
  const state = newRun({ slug: 'demo', root });
  phaseRecord(state, 1).status = 'running';
  baseline?.(state);
  const journalled: Record<string, unknown>[] = [];
  const runner = new Runner({
    scriptsDir: join(root, 'scripts'),
    // What the runner journals, as the console hears it.
    onEvent: (name: string, payload: { event?: string; data?: Record<string, unknown> }) => {
      if (name === 'run:journal' && payload.event === 'phase.fast-gate') journalled.push(payload.data ?? {});
    },
    verify: async (_text: string, _opts: VerifyOptions) => now,
    verificationText: () => `- \`${LINT}\`\n- \`${UNIT}\``,
  } as never);
  (runner as unknown as { state: RunState }).state = state;
  return { runner, root, state, journalled };
}

const red = (command: string, failures: string[], output = failures.map((id) => ` FAIL  ${id}`).join('\n')) => ({
  command, ok: false, code: 1, ms: 3_000, output, failures,
});

test('FG-1: a red the recorded baseline already had is skipped — the gate holds nothing over it, and says so', async () => {
  const { runner, journalled } = gate(
    { ok: false, reason: 'red', notRun: [], ran: [red(UNIT, [A]), { command: LINT, ok: true, code: 0, ms: 2_000, output: '' }] },
    (stored) => {
      phaseRecord(stored, 1).baseline = {
        at: '2026-12-12T08:30:00.000Z', tree: 'a'.repeat(40), head: 'b'.repeat(40),
        commands: [
          { command: foldCommand(UNIT), ok: false, code: 1, failures: [A], from: 'measured', once: true },
          { command: foldCommand(LINT), ok: true, code: 0, from: 'measured' },
        ],
      };
    },
  );
  const held = await runner.stopGate(1);
  assert.deepEqual(held, [], 'nothing to hold the session on');
  const [line] = journalled;
  assert.equal(line?.ok, true);
  assert.deepEqual(line?.inherited, [foldCommand(UNIT)]);
});

test('FG-1: a NEW failure on a baselined red line still holds — only the base tree\'s own failures are skipped', async () => {
  const B = 'src/cart.test.ts > cart > discounts > applies a coupon';
  const { runner } = gate(
    { ok: false, reason: 'red', notRun: [], ran: [red(UNIT, [A, B])] },
    (stored) => {
      phaseRecord(stored, 1).baseline = {
        at: '2026-12-12T08:30:00.000Z', tree: 'a'.repeat(40), head: 'b'.repeat(40),
        commands: [{ command: foldCommand(UNIT), ok: false, code: 1, failures: [A], from: 'measured', once: true }],
      };
    },
  );
  const held = await runner.stopGate(1);
  assert.deepEqual(held?.map((line) => [line.command, line.unrecorded ?? false]), [[foldCommand(UNIT), false]]);
});

test('FG-2: a red the baseline has not recorded yet holds — and the refusal answers it with a ruling, never "partial"', async () => {
  const { runner } = gate({ ok: false, reason: 'red', notRun: [], ran: [red(LINT, [])] });
  const held = await runner.stopGate(1);
  assert.deepEqual(held?.map((line) => [line.command, line.unrecorded]), [[foldCommand(LINT), true]]);
  const words = fastGateRefusal(1, 'demo', held!);
  assert.match(words, /if this red was already on the base tree, record a `ruling --kind deviation` naming it/);
  assert.match(words, /and declare `complete` again/);
  assert.doesNotMatch(words, /partial/, 'never "declare partial"');
  assert.doesNotMatch(fastGateRefusal(1, 'demo', [{ command: LINT, failures: ['x'] }]), /partial/);
});
