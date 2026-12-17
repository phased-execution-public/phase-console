/**
 * A hand-off of a decision whose proof reads a file writes the line the proof
 * expects, or tells the plan's next session and names whom it told — it never
 * comes back as Redo (steady-console phase 46, #692).
 *
 * The hub, 2026-12-11: plan `ai-builder-full-test-fixes-r3`, decisions E-12
 * and E-13, proven by `grep -qE '^- decision: E-12 (agent|owner|none) '
 * …/protocol.md`. The supervisor handed both to the AI; the reply read
 * `told: {note: null, chat: null}`, nothing wrote the line — its pattern leads
 * with no `<key>:`, so the console found no place for the answer — and an hour
 * later both read Redo, asking a person to answer the card again.
 *
 *   HD-1  the line: E-12's own proof over a file inside the plan's handoffs
 *         folder — the hand-off writes `- decision: E-12 agent <moment> —
 *         <label>`, the check passes, the card settles, and the reply names
 *         the file.
 *   HD-2  the next session: the same proof over a file OUTSIDE the handoffs
 *         folder (the hub's protocol.md) — nothing is written there; a pinned
 *         note on Phase 4, the phase E-12 unblocks, names the choice and the
 *         check; the card reads "waiting for the next session of Phase 4",
 *         never Redo; the reply names that session; and once the session
 *         writes the line, the due pass proves the card.
 *   HD-3  nobody: the same with the run flag off — nobody can be told, so the
 *         hand-off answers an error, never `ok`.
 *   HD-4  a person's answer to a proof that is no line in a file (`jq` over a
 *         JSON file) goes to the next session the same way.
 *   HD-5  the fill: a BRE group, spaces, a line-ending `$`, `-x` — and a value
 *         nobody chose, or an answer with no choice, names no line.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SLUG, call, harness, type Harness } from './turn-harness.ts';
import { answerLineFor, answerTargetOf } from '../server/turn/answer-target.ts';

type HumanStep = import('../server/human-steps.ts').HumanStep;
type RunNote = { id: string; text: string; pinned: boolean; phase?: number };

const OPTIONS = [
  { id: 'agent', label: 'The agent runs the protocol' },
  { id: 'owner', label: 'The owner runs it by hand' },
  { id: 'none', label: 'Nobody runs it this round' },
];

/** E-12 as the hub's plan raised it: options, a recommendation, and the phases it unblocks. */
function e12(h: Harness, file: string): HumanStep {
  const step = h.svc.recordHumanStep({
    slug: SLUG, phase: 3, birth: 'plan',
    step: {
      kind: 'decision', title: 'Who runs the full-test protocol (E-12)', where: 'any', why: 'decision',
      proof: `cmd:"grep -qE '^- decision: E-12 (agent|owner|none) ' ${file}"`,
      options: OPTIONS, recommended: 'agent', unblocks: [4],
    },
  });
  assert.ok(step && !('refused' in step), JSON.stringify(step));
  return step as HumanStep;
}

/** A run of the plan, so a note has somewhere to be pinned. */
async function aRun(h: Harness): Promise<string> {
  const { newRun, saveRun } = await import('../server/runner/state.ts');
  const run = newRun({ slug: SLUG, root: h.root, onlyPhases: [3, 4] } as never);
  saveRun(run);
  return run.id;
}

/** The run's notes as the run view reads them (folded — never the raw file). */
async function notesOf(h: Harness): Promise<RunNote[]> {
  const view = await call(h.svc, 'GET', `/api/run/${SLUG}`);
  const run = (view.body.run ?? view.body) as { notes?: RunNote[] };
  return run.notes ?? [];
}

/** The card's words on Your turn. */
async function cardOf(h: Harness, id: string): Promise<{ startWhen?: string; group?: string; personStatus?: string } | undefined> {
  const turn = await h.svc.turnAnswer();
  const all = Object.values(turn.groups as Record<string, { item: string }[]>).flat();
  return all.find((one) => one.item === id) as never;
}

test('HD-1 — E-12\'s proof over a file in the handoffs folder: the hand-off writes the line, the card settles, the reply names the file', async () => {
  const h = harness();
  try {
    const dir = join(h.root, 'docs', 'handoffs', SLUG);
    mkdirSync(dir, { recursive: true });
    const protocol = join(dir, 'protocol.md');
    writeFileSync(protocol, '# Protocol\n\n- decision: E-3 admin 2026-12-03T17:46:00Z — written by a phase session\n');
    const step = e12(h, protocol);
    const handed = await call(h.svc, 'POST', `/api/turn/${encodeURIComponent(step.id)}/hand-off`, {});
    assert.equal(handed.status, 200, JSON.stringify(handed.body));
    assert.equal(handed.body.how, 'recommended');
    const lines = readFileSync(protocol, 'utf8').split('\n');
    const line = lines.find((one) => one.startsWith('- decision: E-12 '));
    assert.match(line ?? '', /^- decision: E-12 agent \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ — The agent runs the protocol$/);
    assert.equal(h.svc.humanStepsNow().get(step.id)!.state, 'proven', 'the card settles');
    const told = handed.body.told as { to: string[]; wrote?: string };
    assert.match(told.wrote ?? '', /docs\/handoffs\/alpha\/protocol\.md$/);
    assert.ok(told.to.length > 0, 'the reply names whom it reached');
    assert.match(told.to.join(' | '), /protocol\.md, the line its proof reads/);
  } finally { h.cleanup(); }
});

test('HD-2 — a file outside the handoffs folder: the next session is told by a pinned note, and the card waits for it — never Redo', async () => {
  const h = harness();
  try {
    await aRun(h);
    const audits = join(h.root, 'docs', 'audits', 'nov', 'full-test');
    mkdirSync(audits, { recursive: true });
    const protocol = join(audits, 'protocol.md');
    writeFileSync(protocol, '# Protocol\n');
    const step = e12(h, protocol);
    const handed = await call(h.svc, 'POST', `/api/turn/${encodeURIComponent(step.id)}/hand-off`, {});
    assert.equal(handed.status, 200, JSON.stringify(handed.body));
    // Nothing is written outside the plan's own folder.
    assert.equal(readFileSync(protocol, 'utf8'), '# Protocol\n');
    // Whom: the next session of the phase E-12 unblocks.
    const told = handed.body.told as { note: string | null; notes: string[]; to: string[] };
    assert.deepEqual(told.to, ['the next session of Phase 4']);
    assert.equal(told.notes.length, 1);
    const note = (await notesOf(h)).find((one) => one.id === told.notes[0]);
    assert.ok(note, 'the note is on the run');
    assert.equal(note!.pinned, true);
    assert.equal(note!.phase, 4);
    assert.match(note!.text, /The agent runs the protocol/);
    assert.match(note!.text, /grep -qE '\^- decision: E-12 \(agent\|owner\|none\) '/);
    // The card waits for that session: Not yet, never Redo.
    const now = h.svc.humanStepsNow().get(step.id)!;
    assert.notEqual(now.state, 'returned');
    assert.equal(now.heldFor, 'the next session of Phase 4');
    assert.equal(now.heldUntil, `phase:${SLUG}/4`);
    assert.equal(now.answer?.option, 'agent', 'the choice is kept on the card');
    const card = await cardOf(h, step.id);
    assert.equal(card?.startWhen, 'waiting for the next session of Phase 4', JSON.stringify(card));
    assert.notEqual(card?.personStatus, 'redo');
    // The session records it — the due pass proves the card, never releasing it to the person first.
    writeFileSync(protocol, '# Protocol\n- decision: E-12 agent 2026-12-14T17:00:00Z — recorded by phase 4\n');
    const pass = await h.svc.humanStepDuePass();
    assert.deepEqual(pass.proven, [step.id]);
    assert.deepEqual(pass.released, []);
    assert.equal(h.svc.humanStepsNow().get(step.id)!.state, 'proven');
  } finally { h.cleanup(); }
});

test('HD-3 — nobody can be told: the hand-off answers an error, never ok', async () => {
  const h = harness({ allowRun: false });
  try {
    await aRun(h);
    const outside = join(h.root, 'docs', 'audits', 'protocol.md');
    mkdirSync(join(h.root, 'docs', 'audits'), { recursive: true });
    writeFileSync(outside, '# Protocol\n');
    const step = e12(h, outside);
    const handed = await call(h.svc, 'POST', `/api/turn/${encodeURIComponent(step.id)}/hand-off`, {});
    assert.equal(handed.status, 409, JSON.stringify(handed.body));
    assert.notEqual(handed.body.ok, true);
    assert.match(String(handed.body.error), /reached nobody/);
    assert.equal(handed.body.told, undefined);
  } finally { h.cleanup(); }
});

test('HD-4 — a person\'s answer to a proof that is no line in a file goes to the next session the same way', async () => {
  const h = harness();
  try {
    await aRun(h);
    const state = join(h.root, 'docs', 'handoffs', SLUG, 'state.json');
    mkdirSync(join(h.root, 'docs', 'handoffs', SLUG), { recursive: true });
    writeFileSync(state, '{}\n');
    const step = h.svc.recordHumanStep({
      slug: SLUG, phase: 3, birth: 'plan',
      step: {
        kind: 'decision', title: 'Which store (E-14)', where: 'any', why: 'decision',
        proof: `cmd:"jq -e '.store' ${state}"`, options: [{ id: 'pg', label: 'Postgres' }, { id: 'lite', label: 'SQLite' }],
        recommended: 'pg', unblocks: [4],
      },
    }) as HumanStep;
    const answered = await call(h.svc, 'POST', `/api/human-steps/${step.id}/answer`, { option: 'lite' });
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.deepEqual((answered.body.told as { to: string[] }).to, ['the next session of Phase 4']);
    assert.equal(existsSync(state) && readFileSync(state, 'utf8'), '{}\n', 'the console writes no JSON');
    const now = h.svc.humanStepsNow().get(step.id)!;
    assert.equal(now.state, 'notified');
    assert.equal(now.heldFor, 'the next session of Phase 4');
    assert.equal((await cardOf(h, step.id))?.startWhen, 'waiting for the next session of Phase 4');
  } finally { h.cleanup(); }
});

test('HD-5 — the fill puts a CHOICE into the pattern, and nothing else', () => {
  const line = (proof: string, words: Record<string, string>) => {
    const target = answerTargetOf(proof);
    return target ? answerLineFor(target, { at: '2026-12-14T16:40:01.123Z', ...words }) : null;
  };
  // The hub's E-13, as a BRE.
  assert.equal(line(`cmd:"grep -q '^- decision: E-13 \\(run\\|skip\\) ' /x/protocol.md"`, { option: 'run', label: 'Run it' }),
    '- decision: E-13 run 2026-12-14T16:40:01Z — Run it');
  // Spaces by class, and a line that must end.
  assert.equal(line(`cmd:"grep -qE '^- decision:[[:space:]]+E-12[[:space:]]+(agent|owner)$' /x/p.md"`, { option: 'owner', label: 'Owner' }),
    '- decision: E-12 owner');
  // A whole-line proof takes the bare line.
  assert.equal(line(`cmd:"grep -qxE 'E-12 (agent|owner)' /x/p.md"`, { option: 'agent' }), 'E-12 agent');
  // The label chooses where the id does not.
  assert.equal(line(`cmd:"grep -qiE '^E-12: (yes|no)$' /x/p.md"`, { option: 'approve', label: 'Yes' }), 'E-12: yes');
  // A value nobody chose is never written…
  assert.equal(line(`cmd:"grep -q '^- decision: E-3 admin' /x/p.md"`, { option: 'viewer', label: 'Viewer only' }), null);
  assert.equal(line(`cmd:"grep -qE '^- decision: E-12 (agent|owner) ' /x/p.md"`, { option: 'none', label: 'Nobody' }), null);
  // …nor an answer with no choice in it.
  assert.equal(line(`cmd:"grep -qE '^- decision: E-12 (agent|owner) ' /x/p.md"`, { note: 'decide it yourself' }), null);
  // A construct the fill does not read names no line.
  assert.equal(line(`cmd:"grep -qE '^- decision: E-12 (agent|owner) [0-9]{4}' /x/p.md"`, { option: 'agent' }), null);
});
