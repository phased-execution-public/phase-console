/**
 * A sign-in the console opened is ONE terminal per account, shown on its row,
 * and read back however it ends (#543).
 *
 * Three things were wrong at once. Every press of Sign in minted a new
 * terminal, so two presses were two `claude auth login` processes for one
 * profile. Nothing on the account said a sign-in was open, so a person who came
 * back to the page saw a row that looked untouched. And the login was read back
 * only when the terminal EXITED: one closed with its ✕ ends as `killed`, so a
 * sign-in that had already finished in the browser stayed unread until somebody
 * pressed Refresh.
 *
 * Every terminal here is a fake pty in this process — never a real `claude`.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.PHASE_CONSOLE_LOG = '';

const { consoleWithFakeTerminals, signIn, sleep, viewOf } = await import('./signin-harness.ts');

test('#543: a second press goes back to the sign-in already open — one terminal per account', async () => {
  const { svc, ptys, cleanup } = consoleWithFakeTerminals();
  try {
    const first = await svc.beginAccountLogin({ name: 'night' });
    assert.equal(first.mode, 'embedded');
    assert.ok(first.terminal?.sessionId);
    assert.equal(first.reused, undefined, 'the first press opens it');
    assert.equal(ptys.length, 1);

    const again = await svc.beginAccountLogin({ accountId: first.accountId });
    assert.equal(again.mode, 'embedded');
    assert.equal(again.terminal?.sessionId, first.terminal?.sessionId, 'the same terminal');
    assert.equal(again.reused, true, 'and the answer says nothing new was started');
    assert.notEqual(again.terminal?.token, first.terminal?.token, 'with a ticket of its own to attach by');
    assert.equal(ptys.length, 1, 'no second `claude auth login`');

    // Another account's sign-in is its own.
    const other = await svc.beginAccountLogin({ name: 'day' });
    assert.notEqual(other.terminal?.sessionId, first.terminal?.sessionId);
    assert.equal(ptys.length, 2);

    // Once the first has ended, a press opens a new one.
    ptys[0]!.exit(0);
    await sleep(20);
    const fresh = await svc.beginAccountLogin({ accountId: first.accountId });
    assert.notEqual(fresh.terminal?.sessionId, first.terminal?.sessionId);
    assert.equal(fresh.reused, undefined);
    assert.equal(ptys.length, 3);
  } finally { cleanup(); }
});

test('#543: two presses at once are one terminal too — the second waits for the first and is handed it', async () => {
  // A terminal is listed only once its process exists, which takes a moment.
  // Two presses inside that moment each found no sign-in open, and each
  // started a `claude auth login` for the same profile.
  const { svc, ptys, cleanup } = consoleWithFakeTerminals();
  try {
    const { id } = svc.accounts.beginProfile('night');
    const [one, two] = await Promise.all([
      svc.beginAccountLogin({ accountId: id }),
      svc.beginAccountLogin({ accountId: id }),
    ]);
    assert.equal(ptys.length, 1, 'one `claude auth login`, whichever press arrived first');
    assert.equal(one.terminal?.sessionId, two.terminal?.sessionId, 'both are handed the same terminal');
    assert.deepEqual([one.reused, two.reused], [undefined, true], 'and the second is told nothing new was started');

    // A press that is refused does not hold the door for the next one.
    await assert.rejects(svc.beginAccountLogin({ accountId: 'no-such-account' }), /No such account/);
    await assert.rejects(svc.beginAccountLogin({ accountId: 'no-such-account' }), /No such account/);
    ptys[0]!.exit(0);
    await sleep(20);
    const next = await svc.beginAccountLogin({ accountId: id });
    assert.equal(next.reused, undefined, 'once it has ended, a press opens a new one');
    assert.equal(ptys.length, 2);
  } finally { cleanup(); }
});

test('#543: the account says a sign-in is open, and stops saying so when it ends', async () => {
  const { svc, ptys, cleanup } = consoleWithFakeTerminals();
  try {
    const started = await svc.beginAccountLogin({ name: 'night' });
    const id = started.accountId;
    const open = await viewOf(svc, id);
    assert.equal(open?.signingIn?.sessionId, started.terminal?.sessionId);
    assert.ok(Number.isFinite(Date.parse(open?.signingIn?.since ?? '')), 'with when it was opened');
    assert.equal((await viewOf(svc, 'default'))?.signingIn, undefined, 'and only that account');

    ptys[0]!.exit(1);
    await sleep(20);
    assert.equal((await viewOf(svc, id))?.signingIn, undefined);
  } finally { cleanup(); }
});

test('#543: a sign-in closed with its ✕ is read back all the same, and quietly', async () => {
  const { svc, inner, said, cleanup } = consoleWithFakeTerminals();
  try {
    const started = await svc.beginAccountLogin({ name: 'night' });
    const id = started.accountId;
    assert.equal((await viewOf(svc, id))?.signedIn, false, 'nobody has signed in yet — and that answer is cached');

    // The browser step finishes, and the person closes the terminal instead of letting it exit.
    signIn(id);
    assert.equal(inner.terminals.kill(started.terminal!.sessionId), true);
    await sleep(40);

    const view = await viewOf(svc, id);
    assert.equal(view?.signedIn, true, 'the login is read back without a Refresh');
    assert.equal(view?.email, 'night@example.com');
    assert.equal(view?.signingIn, undefined);
    assert.deepEqual(said, [], 'a terminal a person closed is not announced');
  } finally { cleanup(); }
});

test('#543: a sign-in that exits is still read back and announced, as before', async () => {
  const { svc, ptys, said, cleanup } = consoleWithFakeTerminals();
  try {
    const started = await svc.beginAccountLogin({ name: 'night' });
    signIn(started.accountId);
    ptys[0]!.exit(0);
    await sleep(40);
    assert.equal((await viewOf(svc, started.accountId))?.signedIn, true);
    assert.deepEqual(said.map((notice) => notice.title), ['Account signed in']);
    assert.match(said[0]!.body, /^night@example\.com is now available to runs on this console\.$/);
  } finally { cleanup(); }
});

test('#543: a sign-in terminal starting and ending pushes the accounts list to the page', async () => {
  const { svc, ptys, pushed, cleanup } = consoleWithFakeTerminals();
  const pushes = () => pushed.filter((event) => event === 'accounts').length;
  try {
    // The profile exists first, and the page has heard of it: what follows is the terminal's doing.
    const { id } = svc.accounts.beginProfile('night');
    await sleep(500);
    const before = pushes();
    const started = await svc.beginAccountLogin({ accountId: id });
    await sleep(400);
    const opened = pushes();
    assert.ok(opened > before, 'the row learns a sign-in is open');

    // A terminal that exits with nobody signed in changes nothing but "a sign-in is open".
    ptys[0]!.exit(1);
    await sleep(400);
    assert.ok(pushes() > opened, 'and learns it ended');
    assert.equal((await viewOf(svc, id))?.signingIn, undefined);
    assert.ok(started.terminal?.sessionId);
  } finally { cleanup(); }
});
