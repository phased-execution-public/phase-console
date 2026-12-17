/**
 * Where a decision's answer is written (2026-10-20) — every `^<key>:` grep a
 * plan's proof spells, read through the proof's own pattern.
 *
 *   AT-1  the value shape (`grep -Eq '^k: *[a-z]'`, how a plan with an answers
 *         file asks each owner decision) takes `k: <option id>`: the plan's own
 *         convention, which its gate tool reads WHOLE, so the note never rides
 *         the line.
 *   AT-2  #368's `answered` shape still takes `k: answered — <label>[: <note>]`.
 *   AT-3  flags and dialects: -i, -E/egrep, a BRE's operators, POSIX classes,
 *         -x, -w, -F, -e and -qe.
 *   AT-4  a pattern no answer of the decision can say writes nothing; an
 *         inverted, counted or pattern-file grep, a second file, a relative
 *         path or a pipe names no place at all.
 *   AT-5  the translator refuses what it does not know, and the key reader
 *         finds no key where a pattern names none.
 *   AT-6  #660: a folder the answer file needs that does not exist yet is
 *         made when it lies inside the plan's handoffs folder; outside it —
 *         missing, through a link, or another plan's — nothing is made and
 *         the refusal stands.
 *   AT-7  #660, the hub's shape: a decision whose proof is `test -s
 *         <handoffs>/<slug>/errands/E-10.md`, with no `errands/` folder, is
 *         saved on ONE press (200) — the folder and the file exist and the
 *         proof passes; a refusal says the press was NOT saved and which file.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { answerLineFor, answerTargetOf, grepMatcher, keyOf, writeAnswer } from '../server/turn/answer-target.ts';
import { SLUG, call, harness } from './turn-harness.ts';
import type { HumanStep } from './turn-harness.ts';

/** Never written by these tests: the readers are pure. */
const FILE = '/nowhere/docs/handoffs/alpha/owner-answers.md';

const target = (command: string) => answerTargetOf(`cmd:"${command}"`);

test('AT-1 — the value shape takes `<key>: <option id>`, and the note never rides the line', () => {
  const at = target(`grep -Eq '^deprecations: *[a-z]' ${FILE}`);
  assert.ok(at && at.mode === 'append-line', JSON.stringify(at));
  assert.equal(at.key, 'deprecations');
  assert.equal(answerLineFor(at, { option: 'deprecate', label: 'Deprecate with migrations', note: 'go' }), 'deprecations: deprecate');
  assert.equal(answerLineFor(at, { option: 'keep-and-wire', label: 'Keep and wire' }), 'deprecations: keep-and-wire');
  // An answer in words alone is #368's line, which the value shape accepts too.
  assert.equal(answerLineFor(at, { note: 'decide it' }), 'deprecations: answered — decide it');
});

test('AT-2 — the `answered` shape keeps #368\'s line', () => {
  const at = target(`grep -qi '^store: answered' ${FILE}`)!;
  assert.equal(answerLineFor(at, { option: 'prune', label: 'Prune once', note: 'go ahead' }), 'store: answered — Prune once: go ahead');
  assert.equal(answerLineFor(at, { label: 'Prune once' }), 'store: answered — Prune once');
});

test('AT-3 — flags and dialects', () => {
  const line = (command: string, answer: { option?: string; label?: string; note?: string }) =>
    answerLineFor(target(command)!, answer);
  assert.equal(line(`grep -E -q '^k:[[:space:]]*[a-z]' ${FILE}`, { option: 'yes' }), 'k: yes');
  assert.equal(line(`grep -q '^k: \\(yes\\|no\\)$' ${FILE}`, { option: 'no' }), 'k: no', "a BRE's \\( \\| \\) are operators");
  assert.equal(line(`grep -q '^k: (a)' ${FILE}`, { option: 'a' }), null, "a BRE's bare ( ) are characters");
  assert.equal(line(`egrep -q '^k: (a|b)$' ${FILE}`, { option: 'b' }), 'k: b');
  assert.equal(line(`grep -qx 'k: yes' ${FILE}`, { option: 'yes' }), 'k: yes');
  assert.equal(line(`grep -qx 'k: yes' ${FILE}`, { option: 'yes-please' }), null, '-x matches the whole line');
  assert.equal(line(`grep -qw 'k: yes' ${FILE}`, { option: 'yes' }), 'k: yes');
  assert.equal(line(`grep -qF 'k: yes' ${FILE}`, { option: 'yes' }), 'k: yes');
  assert.equal(line(`grep -q -e '^k: [a-z]' ${FILE}`, { option: 'go' }), 'k: go');
  assert.equal(line(`grep -qe '^k: [a-z]' ${FILE}`, { option: 'go' }), 'k: go');
  assert.equal(line(`grep -qi '^K: [A-Z]' ${FILE}`, { option: 'go' }), 'K: go', '-i folds case; the key is written as the plan spells it');
  assert.equal(line(`grep -q '^k: [[:lower:]][[:lower:]]*' ${FILE}`, { option: 'go' }), 'k: go');
});

test('AT-4 — what no answer can say writes nothing, and some greps name no place', () => {
  const alternation = target(`grep -Eq '^k: *(yes|no)' ${FILE}`)!;
  assert.equal(answerLineFor(alternation, { option: 'ship', label: 'Ship it' }), null);
  // An option id that is no lower-case word is never written as a value.
  assert.equal(answerLineFor(target(`grep -Eq '^k: *[A-Za-z]' ${FILE}`)!, { option: 'Ship It', label: 'Ship it' }), 'k: answered — Ship it');
  for (const command of [
    `grep -vq '^k:' ${FILE}`,
    `grep -cq '^k:' ${FILE}`,
    `grep -q -f patterns.txt ${FILE}`,
    `grep -Pq '^k: \\d' ${FILE}`,
    `grep -q '^k: x' ${FILE} ${FILE}`,
    "grep -q '^k: x' docs/handoffs/alpha/owner-answers.md",
    `grep -q '^k: x' ${FILE} | head`,
    `grep -q 'me/profile 200' ${FILE}`,
    `grep -Eq '^[|] *16 *[|]' ${FILE}`,
  ]) {
    assert.equal(target(command), null, command);
  }
});

test('AT-5 — the translator refuses what it does not know', () => {
  assert.equal(grepMatcher('\\<k'), null, 'GNU word edges are not read here');
  assert.equal(grepMatcher('[[:punct:]]'), null);
  assert.equal(grepMatcher('[[=a=]]'), null);
  assert.equal(grepMatcher('[abc'), null, 'an unclosed bracket');
  assert.ok(grepMatcher('^k: [a-z]', { ere: true }) instanceof RegExp);
  assert.equal(grepMatcher('a.b', { fixed: true })!.test('axb'), false, '-F reads a dot as a dot');
  assert.equal(grepMatcher('[]x]')!.test(']'), true, 'a leading ] is a member');
  assert.equal(keyOf('^[|] *16 *[|]'), null);
  assert.equal(keyOf('^  login:'), 'login');
  assert.equal(keyOf('^clock-migration: *[a-z]'), 'clock-migration');
});

test('AT-6 — a missing folder inside the plan\'s handoffs folder is made; outside it nothing is', () => {
  const h = harness();
  try {
    const own = join(h.root, 'docs', 'handoffs', SLUG);
    mkdirSync(own, { recursive: true });
    const answer = { option: 'agent', label: 'Agent decides' };
    // Two levels that do not exist yet, inside the plan's own folder: made, then written.
    const file = join(own, 'errands', 'deep', 'E-10.md');
    const wrote = writeAnswer(answerTargetOf(`cmd:"test -s ${file}"`)!, own, h.root, answer);
    assert.equal(wrote.ok, true, JSON.stringify(wrote));
    assert.equal(wrote.ok && wrote.file, `docs/handoffs/${SLUG}/errands/deep/E-10.md`);
    assert.equal(wrote.ok && wrote.madeFolder, `docs/handoffs/${SLUG}/errands/deep`);
    assert.match(readFileSync(file, 'utf8'), /^answered — Agent decides\n$/);
    // A folder that exists already is not "made".
    const again = writeAnswer(answerTargetOf(`cmd:"grep -q '^k: answered' ${join(own, 'errands', 'more.md')}"`)!, own, h.root, answer);
    assert.equal(again.ok && 'madeFolder' in again, false, JSON.stringify(again));
    // Outside the plan's folder the refusal stands, whether the folder exists or not.
    const elsewhere = [
      join(h.root, 'docs', 'handoffs', 'other', 'errands', 'E-1.md'),
      join(h.root, 'outside', 'errands', 'E-1.md'),
      `/nowhere-${process.pid}/errands/E-1.md`,
    ];
    for (const at of elsewhere) {
      const refused = writeAnswer(answerTargetOf(`cmd:"test -s ${at}"`)!, own, h.root, answer);
      assert.equal(refused.ok, false, at);
      assert.match(refused.ok ? '' : refused.why, /is not in the plan's own handoffs folder/, at);
    }
    assert.equal(existsSync(join(h.root, 'docs', 'handoffs', 'other')), false, 'no folder made for another plan');
    assert.equal(existsSync(join(h.root, 'outside')), false, 'no folder made outside the handoffs tree');
    // A link inside the plan's folder that leads out of it is never made through.
    symlinkSync(join(h.root, 'docs', 'plans'), join(own, 'linked'));
    const linked = writeAnswer(answerTargetOf(`cmd:"test -s ${join(own, 'linked', 'errands', 'E-1.md')}"`)!, own, h.root, answer);
    assert.equal(linked.ok, false);
    assert.equal(existsSync(join(h.root, 'docs', 'plans', 'errands')), false, 'nothing made beyond the link');
  } finally { h.cleanup(); }
});

test('AT-7 — #660: a decision whose errands/ folder does not exist yet is saved on one press, and its proof passes', async () => {
  const h = harness();
  try {
    const own = join(h.root, 'docs', 'handoffs', SLUG);
    mkdirSync(own, { recursive: true });
    const errand = join(own, 'errands', 'E-10.md');
    const decide = (proof: string): HumanStep => {
      const step = h.svc.recordHumanStep({
        slug: SLUG, phase: 3, birth: 'plan',
        step: {
          kind: 'decision', title: 'Decide the three open prices (E-10)', where: 'any', proof, why: 'decision',
          options: [{ id: 'keep', label: 'Keep the prices' }, { id: 'raise', label: 'Raise them' }], recommended: 'keep',
        },
      });
      assert.ok(step && !('refused' in step), JSON.stringify(step));
      return step as HumanStep;
    };
    const step = decide(`cmd:"test -s ${errand}"`);
    assert.equal(existsSync(join(own, 'errands')), false, 'the plan has no errands/ folder yet');
    const pressed = await call(h.svc, 'POST', `/api/human-steps/${step.id}/answer`, { option: 'raise' });
    assert.equal(pressed.status, 200, JSON.stringify(pressed.body));
    assert.equal(existsSync(errand), true, 'the folder and the file exist');
    assert.match(readFileSync(errand, 'utf8'), /Raise them/);
    assert.equal((pressed.body.check as { state?: string } | undefined)?.state, 'passed', JSON.stringify(pressed.body));
    assert.equal(h.svc.humanStepsNow().get(step.id)!.state, 'proven', 'the proof passed');
    // A target outside the plan's handoffs tree is still refused — and says it was not saved, and which file.
    const outside = join(h.root, 'elsewhere', 'errands', 'E-11.md');
    const other = decide(`cmd:"test -s ${outside}"`);
    const refused = await call(h.svc, 'POST', `/api/human-steps/${other.id}/answer`, { option: 'keep' });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(String(refused.body.error), /not saved/);
    assert.match(String(refused.body.error), /E-11\.md/);
    assert.equal(existsSync(join(h.root, 'elsewhere')), false, 'nothing made outside the handoffs tree');
    assert.notEqual(h.svc.humanStepsNow().get(other.id)!.state, 'proven');
  } finally { h.cleanup(); }
});
