/**
 * Who may talk to the console.
 *
 * Two halves. The first is `classify` on its own, because the interesting
 * cases are combinations of two headers and there are more of them than a
 * round-trip test would be pleasant to write. The second boots the real server
 * and speaks HTTP to it, because the decision being correct is worth nothing if
 * it is not actually consulted — and it has to be consulted ahead of the API,
 * the event stream and the static files alike.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them — the
// console's state directory holds the operator's real push subscriptions.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';

import { VIEWER_DIR, flagsRefusal, flagsWarning, parseFlags } from '../server/config.ts';
import { AccessLedger, classify, hostnameOf, loginHash } from '../server/api/access.ts';
import { endConsoles, sandbox, spawnConsole } from './spawn-console.ts';

const HOST = 'console.example.ts.net';
const USER = 'operator@example.com';

function req(headers: Record<string, string | string[]>): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

const remote = parseFlags(['--remote', HOST, '--remote-user', USER]);
const local = parseFlags([]);

/* ------------------------------------------------------------------ *
 * hostnameOf
 * ------------------------------------------------------------------ */

test('hostnameOf strips the port without mangling IPv6', () => {
  assert.equal(hostnameOf('127.0.0.1:4123'), '127.0.0.1');
  assert.equal(hostnameOf('localhost'), 'localhost');
  assert.equal(hostnameOf('[::1]:4123'), '[::1]');
  // A bare IPv6 has colons but no port; splitting on the last one would leave
  // `::` and quietly stop matching loopback.
  assert.equal(hostnameOf('::1'), '::1');
  assert.equal(hostnameOf('Console.Example.TS.net.'), 'console.example.ts.net');
  assert.equal(hostnameOf(undefined), '');
});

/* ------------------------------------------------------------------ *
 * classify — local-only, which is the default and the common case
 *
 * DX-001 (the platform audit of 2026-12): a local-only console used to admit
 * ANY Host, and that is the whole of a DNS-rebinding attack. A page on another
 * site points its own name at 127.0.0.1; the browser then treats the console
 * as that page's own origin, so it sends the console header, and an Origin
 * equal to the Host the page chose — both checks a write had to pass. The
 * loopback bind does not help, because rebinding aims at loopback. So the
 * Host is held to an allow-list in every mode: the loopback names, and the
 * --remote hosts when there are any.
 * ------------------------------------------------------------------ */

test('DX-001: a local-only console answers to its loopback names, with the port or without', () => {
  for (const host of ['127.0.0.1:4123', 'localhost:4123', '[::1]:4123', '::1', '127.0.0.1', 'localhost', 'LocalHost:4123']) {
    const verdict = classify(req({ host }), local);
    assert.equal(verdict.ok, true, `${host} should be served`);
    assert.equal(verdict.ok && verdict.scope, 'local');
  }
});

test('DX-001: a local-only console refuses every other Host — a rebinding page, a LAN address, the wildcard, none', () => {
  const others = [
    'evil.example:4123', 'evil.example', '127.0.0.1.evil.example:4123', 'localhost.evil.example',
    '192.168.1.4:4123', '0.0.0.0:4123', '0.0.0.0', undefined,
  ];
  for (const host of others) {
    const verdict = classify(req(host === undefined ? {} : { host }), local);
    assert.equal(verdict.ok, false, `${host} must be refused`);
    assert.equal(!verdict.ok && verdict.status, 421, `${host}`);
    assert.equal(!verdict.ok && verdict.reason, 'unknown-host', `${host}`);
  }
});

test('without --remote a stray identity header changes nothing', () => {
  const verdict = classify(req({ host: '127.0.0.1:4123', 'tailscale-user-login': USER }), local);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.ok && verdict.scope, 'local');
});

/* ------------------------------------------------------------------ *
 * classify — with --remote
 * ------------------------------------------------------------------ */

test('loopback with no identity is still the local console', () => {
  for (const host of ['127.0.0.1:4123', 'localhost:4123', '[::1]:4123', '::1']) {
    const verdict = classify(req({ host }), remote);
    assert.equal(verdict.ok, true, `${host} should be local`);
    assert.equal(verdict.ok && verdict.scope, 'local');
  }
});

test('DX-001: a request with no Host header, or the wildcard address, is refused with --remote as without', () => {
  // HTTP/1.1 makes Host mandatory and Node answers 400 before this runs; what
  // is left is an HTTP/1.0 client, which is no browser. Neither the empty name
  // nor 0.0.0.0 is a name a console's page is served under, so neither is on
  // the allow-list — they stay in `LOOPBACK` only for what `isLoopbackHost`
  // says about a request that is already in.
  const cases: Record<string, string>[] = [{}, { host: '0.0.0.0:4123' }];
  for (const headers of cases) {
    const verdict = classify(req(headers), remote);
    assert.equal(verdict.ok, false, JSON.stringify(headers));
    assert.equal(!verdict.ok && verdict.reason, 'unknown-host', JSON.stringify(headers));
  }
});

test('the remote hostname with an allowed login is admitted, case-insensitively', () => {
  const verdict = classify(req({ host: 'Console.Example.TS.net', 'tailscale-user-login': 'Operator@Example.com' }), remote);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.ok && verdict.scope, 'remote');
  assert.equal(verdict.ok && verdict.login, USER);
});

test('the remote hostname without an identity is refused', () => {
  const verdict = classify(req({ host: HOST }), remote);
  assert.equal(verdict.ok, false);
  assert.equal(!verdict.ok && verdict.status, 403);
  assert.equal(!verdict.ok && verdict.reason, 'no-identity');
});

test('a login that is not on the list is refused', () => {
  const verdict = classify(req({ host: HOST, 'tailscale-user-login': 'mallory@example.com' }), remote);
  assert.equal(verdict.ok, false);
  assert.equal(!verdict.ok && verdict.status, 403);
  assert.equal(!verdict.ok && verdict.reason, 'not-allowed');
});

test('an unknown Host is refused rather than served', () => {
  // This is the DNS-rebinding case: a page on another origin resolving its own
  // name to 127.0.0.1 arrives with its own Host, and same-origin policy then
  // treats it as this app.
  const verdict = classify(req({ host: 'attacker.example:4123' }), remote);
  assert.equal(verdict.ok, false);
  assert.equal(!verdict.ok && verdict.status, 421);
  assert.equal(!verdict.ok && verdict.reason, 'unknown-host');
});

test('a proxied request asking for a loopback Host is refused', () => {
  // The one that makes the pair a pair. A caller on the tailnet can put any
  // Host they like in the request; if a loopback Host alone meant "local", it
  // would skip the identity check entirely. The proxy sets the identity header
  // on everything it forwards, so this combination cannot be honest.
  const verdict = classify(req({ host: '127.0.0.1:4123', 'tailscale-user-login': USER }), remote);
  assert.equal(verdict.ok, false);
  assert.equal(!verdict.ok && verdict.status, 421);
  assert.equal(!verdict.ok && verdict.reason, 'proxied-as-local');
});

test('a duplicated identity header is no identity', () => {
  // Node hands repeated headers over as an array. Taking the first would let a
  // caller bury the proxy's value behind one of their own.
  const verdict = classify(req({ host: HOST, 'tailscale-user-login': [USER, 'mallory@example.com'] }), remote);
  assert.equal(verdict.ok, false);
  assert.equal(!verdict.ok && verdict.reason, 'no-identity');
});

/* ------------------------------------------------------------------ *
 * The flags themselves
 * ------------------------------------------------------------------ */

test('--remote and --remote-user fold to lower case and dedupe', () => {
  const flags = parseFlags(['--remote', 'A.Example.Ts.Net.', '--remote', 'a.example.ts.net',
    '--remote-user', 'Me@X.com', '--remote-user', 'me@x.com']);
  assert.deepEqual(flags.remoteHosts, ['a.example.ts.net']);
  assert.deepEqual(flags.remoteUsers, ['me@x.com']);
});

test('a comma-separated list is the same as repeating the flag', () => {
  const flags = parseFlags(['--remote-user', 'a@x.com, b@x.com']);
  assert.deepEqual(flags.remoteUsers, ['a@x.com', 'b@x.com']);
});

test('--remote without --remote-user is a refusal to start', () => {
  const refusal = flagsRefusal(parseFlags(['--remote', HOST]));
  assert.match(String(refusal), /needs at least one --remote-user/);
});

test('--remote-user without --remote is a refusal to start', () => {
  assert.match(String(flagsRefusal(parseFlags(['--remote-user', USER]))), /does nothing without/);
});

test('a URL where a hostname belongs is a refusal to start', () => {
  assert.match(String(flagsRefusal(parseFlags(['--remote', 'https://a.example', '--remote-user', USER]))),
    /is not a hostname/);
});

test('coherent flags start', () => {
  assert.equal(flagsRefusal(remote), null);
  assert.equal(flagsRefusal(local), null);
});

/* ------------------------------------------------------------------ *
 * The bind
 *
 * "The console binds to 127.0.0.1, always" is one of this repo's stated
 * invariants, and until now nothing held it: no test in the suite read
 * `flags.host` or passed `--host`, so a merge that changed the default — or
 * that made `--remote` widen the bind "for convenience" — shipped green.
 * ------------------------------------------------------------------ */

const CAPABILITIES = [
  '--allow-run', '--allow-terminal', '--allow-agent',
  '--allow-accounts', '--allow-mcp', '--allow-writes',
];

test('the bind is loopback by default, and --remote does not widen it', () => {
  assert.equal(parseFlags([]).host, '127.0.0.1');
  // The whole point of --remote: an authenticating proxy in FRONT of a console
  // that stays on loopback. If it ever set `host` itself, the identity header
  // would stop being worth anything and this line is what says so.
  assert.equal(parseFlags(['--remote', HOST, '--remote-user', USER]).host, '127.0.0.1');
});

test('a non-loopback --host with a capability flag is a refusal naming --remote', () => {
  for (const flag of CAPABILITIES) {
    const refusal = String(flagsRefusal(parseFlags(['--host', '0.0.0.0', flag])));
    assert.match(refusal, /--host 0\.0\.0\.0/, flag);
    assert.match(refusal, /--remote/, flag);
    assert.match(refusal, new RegExp(flag.replace(/-/g, '\\-')), flag);
  }
});

test('a correctly configured --remote does not excuse a wide bind', () => {
  // --remote's security model IS the narrow bind. Getting the allowlist right
  // does not buy back what binding every interface gave away.
  const refusal = flagsRefusal(parseFlags(['--host', '0.0.0.0', '--remote', HOST, '--remote-user', USER]));
  assert.notEqual(refusal, null);
  assert.match(String(refusal), /--remote/);
});

test('loopback spellings pass, wildcards and real addresses do not', () => {
  // This is the test that catches someone "deduplicating" `isLoopbackHost`
  // against `api/access.ts`'s LOOPBACK set — that one contains '0.0.0.0' and
  // '' for correct Host-HEADER reasons, and as bind addresses both mean every
  // interface, so sharing it would disable the check in the only case it is for.
  for (const host of ['127.0.0.1', '127.0.0.53', 'localhost', '::1', '[::1]', '::ffff:127.0.0.1']) {
    assert.equal(flagsRefusal(parseFlags(['--host', host, '--allow-run'])), null, host);
    assert.equal(flagsWarning(parseFlags(['--host', host])), null, host);
  }
  for (const host of ['0.0.0.0', '::', '[::]', '192.168.1.4', 'console.local']) {
    assert.notEqual(flagsRefusal(parseFlags(['--host', host, '--allow-run'])), null, host);
  }
});

test('a wide bind with no capability flag warns rather than refusing', () => {
  // A read-only console in a container has to bind 0.0.0.0 for a published
  // port to reach it. That is legitimate and stays possible — but it is not
  // private, and the operator hears so once at start.
  assert.equal(flagsRefusal(parseFlags(['--host', '0.0.0.0'])), null);
  assert.match(String(flagsWarning(parseFlags(['--host', '0.0.0.0']))), /--remote/);
});

test('--host with an empty value means the operator did not say', () => {
  // `listen(port, '')` binds every interface, so an empty value must not be
  // stored as one — `??` would have kept it, `||` falls back to the default.
  assert.equal(parseFlags(['--host', '']).host, '127.0.0.1');
});

/* ------------------------------------------------------------------ *
 * The wiring: a real server, over HTTP
 * ------------------------------------------------------------------ */

/**
 * `fetch` cannot do this. `Host` is a forbidden header name, so undici drops it
 * without a word — which would make every Host case below silently pass as
 * loopback. The raw client is the only way to say what this test needs to say.
 */
type Reply = { status: number; type: string; body: string };

function http(
  port: number, path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; read?: boolean } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req_ = request({
      host: '127.0.0.1', port, path,
      method: opts.method ?? 'GET',
      headers: opts.headers ?? {},
    }, (res) => {
      const status = res.statusCode ?? 0;
      const type = String(res.headers['content-type'] ?? '');
      // `/events` never ends. Take the status line and hang up.
      if (!opts.read) { res.destroy(); resolve({ status, type, body: '' }); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status, type, body }));
      res.on('error', () => resolve({ status, type, body }));
    });
    req_.on('error', reject);
    req_.end(opts.body);
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

test('the gate runs ahead of the API, the event stream and the static files', async (t) => {
  const port = await freePort();
  const { child, box } = spawnConsole(VIEWER_DIR, port, ['--remote', HOST, '--remote-user', USER]);
  t.after(async () => { await endConsoles(box, [child]); });

  if (!await waitFor(port)) assert.fail('the console did not come up');

  const status = async (path: string, headers: Record<string, string> = {}) =>
    (await http(port, path, { headers })).status;

  const allowed = { Host: HOST, 'Tailscale-User-Login': USER };

  // Every surface, not just /api.
  for (const path of ['/api/state', '/events', '/']) {
    assert.equal(await status(path), 200, `${path} from loopback`);
    assert.equal(await status(path, { Host: 'attacker.example' }), 421, `${path} with an unknown Host`);
    assert.equal(await status(path, { Host: HOST }), 403, `${path} with no identity`);
    assert.equal(await status(path, { Host: '127.0.0.1', 'Tailscale-User-Login': USER }), 421,
      `${path} proxied but asking for loopback`);
    assert.equal(await status(path, allowed), 200, `${path} with an allowed identity`);
  }

  // A refusal says why in words, because the alternative is debugging a blank
  // page on a phone.
  const refused = await http(port, '/api/state', { headers: { Host: 'attacker.example' }, read: true });
  assert.match(refused.type, /text\/plain/);
  assert.match(refused.body, /does not answer to/);
});

test('POST /api/prefs and /api/root are not drivable by another page', async (t) => {
  const port = await freePort();
  const { child, box } = spawnConsole(VIEWER_DIR, port);
  t.after(async () => { await endConsoles(box, [child]); });

  if (!await waitFor(port)) assert.fail('the console did not come up');

  const post = (path: string, headers: Record<string, string> = {}) =>
    http(port, path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });

  // Neither is a capability — both have to work in a read-only console — but
  // neither may be driven from another origin either.
  for (const path of ['/api/prefs', '/api/root']) {
    assert.equal((await post(path)).status, 403, `${path} without the console header`);
    assert.equal((await post(path, { 'x-phase-console': '1', Origin: 'https://evil.example' })).status, 403,
      `${path} from another origin`);
  }
  assert.equal((await post('/api/prefs', { 'x-phase-console': '1' })).status, 200);
});

/**
 * The first line of the server's answer to a WebSocket handshake. `request()`
 * cannot read an upgrade's refusal reliably, so this writes the handshake
 * itself — with whatever Host and Origin the case needs.
 */
function upgradeStatus(port: number, path: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let answer = '';
    const done = () => { socket.destroy(); resolve(answer.split('\r\n')[0] ?? ''); };
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      const lines = Object.entries({
        Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers,
      }).map(([name, value]) => `${name}: ${value}`);
      socket.write(`GET ${path} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
    });
    socket.on('data', (chunk: string) => { answer += chunk; if (answer.includes('\r\n')) done(); });
    socket.on('end', done);
    socket.on('error', reject);
  });
}

/*
 * DX-001 (the platform audit of 2026-12), end to end. A DNS-rebinding page is
 * same-origin to the browser: its requests carry its own name as Host, its own
 * origin as Origin, and — no preflight being needed — any custom header it
 * likes. The console header and the same-origin rule were therefore no wall,
 * and the terminal ticket mint behind them was a shell.
 */
test('DX-001: a local-only console refuses a rebinding page on every door — the page, a write, the terminal ticket, the socket', async (t) => {
  const port = await freePort();
  const { child, box } = spawnConsole(VIEWER_DIR, port, ['--allow-terminal']);
  t.after(async () => { await endConsoles(box, [child]); });
  if (!await waitFor(port)) assert.fail('the console did not come up');

  const evil = `evil.example:${port}`;
  const forged = { Host: evil, Origin: `http://${evil}`, 'x-phase-console': '1', 'content-type': 'application/json' };

  for (const path of ['/api/state', '/events', '/']) {
    assert.equal((await http(port, path, { headers: { Host: evil } })).status, 421, `GET ${path} as ${evil}`);
  }
  const refused = await http(port, '/api/state', { headers: { Host: evil }, read: true });
  assert.match(refused.body, /does not answer to "evil\.example"/, 'the refusal says why, in words');
  assert.equal((await http(port, '/api/prefs', { method: 'POST', headers: forged, body: '{}' })).status, 421,
    'a POST with the console header and a matching Origin');
  assert.equal((await http(port, '/api/terminal', {
    method: 'POST', headers: forged, body: JSON.stringify({ sessionId: 'no-such-session' }),
  })).status, 421, 'the terminal ticket mint');
  assert.match(await upgradeStatus(port, '/ws/terminal?token=forged', { Host: evil, Origin: `http://${evil}` }),
    /^HTTP\/1\.1 400 /, 'the terminal socket, refused at the handshake before any token is read');

  // The console's own names still pass, with its port: the page, a write, the socket's door.
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
    assert.equal((await http(port, '/api/state', { headers: { Host: host } })).status, 200, `GET as ${host}`);
    assert.equal((await http(port, '/api/prefs', {
      method: 'POST', body: '{}',
      headers: { Host: host, Origin: `http://${host}`, 'x-phase-console': '1', 'content-type': 'application/json' },
    })).status, 200, `a write as ${host}`);
    assert.match(await upgradeStatus(port, '/ws/terminal?token=forged', { Host: host, Origin: `http://${host}` }),
      /^HTTP\/1\.1 401 /, `as ${host} the handshake reaches the token check`);
  }
});

test('DX-001: the write guard holds an Origin to the console’s own names, not to whatever Host the request carries', async () => {
  // Behind the transport gate, on its own: a route reached by any other path
  // (a test harness, a future door) must not fall back to "Origin == Host".
  const { Service } = await import('../server/service.ts');
  const { handleApi } = await import('../server/api/routes.ts');
  const press = async (flags: ReturnType<typeof parseFlags>, host: string, origin: string) => {
    const service = new Service({ ...flags, port: 0 } as never);
    try {
      const svc = service as unknown as Record<string, unknown>;
      svc.root = { ok: true, path: VIEWER_DIR };
      svc.store = { get: () => undefined, all: () => [] };
      let status = 0;
      let body = '';
      const request = {
        method: 'POST', url: '/api/prefs',
        headers: { host, origin, 'x-phase-console': '1', 'content-type': 'application/json' },
        socket: { remoteAddress: '127.0.0.1' },
        on() { return this; },
        [Symbol.asyncIterator]: async function* () { yield Buffer.from('{}', 'utf8'); },
      };
      const res = {
        req: request,
        writeHead(code: number) { status = code; return this; },
        setHeader() {},
        end(chunk?: unknown) { if (chunk !== undefined) body += String(chunk); },
        on() { return this; },
      };
      await handleApi({ service } as never, request as never, res as never, new URL('http://127.0.0.1:4123/api/prefs'));
      return { status, body };
    } finally {
      service.close();
    }
  };

  const rebound = await press(local, 'evil.example:4123', 'http://evil.example:4123');
  assert.equal(rebound.status, 403, 'a foreign Origin is refused even when the Host agrees with it');
  assert.match(rebound.body, /Cross-origin write refused/);
  assert.equal((await press(remote, 'evil.example', 'https://evil.example')).status, 403,
    'with --remote too, a name the console does not answer to is no origin of its own');
  assert.notEqual((await press(local, '127.0.0.1:4123', 'http://127.0.0.1:4123')).status, 403, 'loopback is its own origin');
  assert.notEqual((await press(remote, HOST, `https://${HOST}`)).status, 403, 'and so is the --remote host');
  assert.equal((await press(local, '127.0.0.1:4123', 'http://localhost:4123')).status, 403,
    'two of its own names are still two origins: same-origin still holds');
});

test('a real console refuses to start on a wide bind with a capability flag', async (t) => {
  // The exit criterion, end to end rather than by unit: `./start --host
  // 0.0.0.0 --allow-run` must REFUSE, and the message must name --remote.
  // `flagsRefusal` runs at module top level, before `configureLog` and before
  // anything listens, so there is no port to collide with and no flake here.
  const port = await freePort();
  const { child, box } = spawnConsole(VIEWER_DIR, port, ['--host', '0.0.0.0', '--allow-run'], { stdio: 'pipe' });
  t.after(async () => { await endConsoles(box, [child]); });

  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { stderr += chunk; });
  const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));

  assert.equal(code, 1, `the console must exit non-zero:\n${stderr}`);
  assert.match(stderr, /--host 0\.0\.0\.0/);
  assert.match(stderr, /--remote/);
  assert.match(stderr, /--allow-run/);
});

async function waitFor(port: number, tries = 1200): Promise<boolean> { // ~60 s: a console boot outran a 10 s window at load 60 (control-tower phase 116)
  for (let i = 0; i < tries; i++) {
    try { if ((await http(port, '/api/state')).status === 200) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * The served-request record (zero-touch phase 17, FLT-10 / ACC-10.10)
 * ------------------------------------------------------------------ */

test('ACC-10.10: the ledger counts what was SERVED by scope, and logs each remote identity once — hashed', () => {
  const lines: { event: string; detail: Record<string, unknown> }[] = [];
  let firstRemote: string | null = null;
  const ledger = new AccessLedger({
    log: (event, detail) => { lines.push({ event, detail }); },
    onFirstRemote: (at) => { firstRemote = at; },
  });
  const two = parseFlags(['--remote', HOST, '--remote-user', USER, '--remote-user', 'second@example.com']);

  ledger.note(classify(req({ host: '127.0.0.1:4123' }), two), '127.0.0.1:4123', 500);
  ledger.note(classify(req({ host: HOST, 'tailscale-user-login': USER }), two), HOST, 1_000);
  ledger.note(classify(req({ host: HOST, 'tailscale-user-login': USER }), two), HOST, 2_000);
  ledger.note(classify(req({ host: HOST, 'tailscale-user-login': 'second@example.com' }), two), HOST, 3_000);
  // A refusal is not a served request — `access.refused` already records it.
  ledger.note(classify(req({ host: 'attacker.example' }), two), 'attacker.example', 4_000);

  assert.deepEqual(ledger.served, { local: 1, remote: 3 });
  const remoteLines = lines.filter((line) => line.event === 'access.remote');
  assert.equal(remoteLines.length, 2, 'exactly one line per identity per process');
  assert.deepEqual(remoteLines[0]!.detail, {
    host: HOST, loginHash: loginHash(USER), first: new Date(1_000).toISOString(),
    last: new Date(1_000).toISOString(), count: 1,
  });
  assert.ok(!JSON.stringify(lines).includes(USER), 'the login is never logged in clear');
  assert.ok(!JSON.stringify(ledger.snapshot()).includes(USER), 'nor carried on state()');
  assert.equal(firstRemote, new Date(1_000).toISOString(), 'the first remote request lands on the registry at once');
  assert.equal(ledger.lastRemoteAt(), new Date(3_000).toISOString());
  assert.equal(ledger.snapshot().identities.find((i) => i.loginHash === loginHash(USER))?.count, 2);
});

test('ACC-10.10: a real console counts a remote request on state().access and logs its identity exactly once', async (t) => {
  const port = await freePort();
  const box = sandbox('access-ledger');
  const log = join(box.stateHome, 'access-ledger.log');
  const { child } = spawnConsole(VIEWER_DIR, port, ['--remote', HOST, '--remote-user', USER, '--log-file', log], { sandbox: box });
  t.after(async () => { await endConsoles(box, [child]); });
  if (!await waitFor(port)) assert.fail('the console did not come up');

  const allowed = { Host: HOST, 'Tailscale-User-Login': USER };
  assert.equal((await http(port, '/api/state', { headers: allowed })).status, 200);
  assert.equal((await http(port, '/api/state', { headers: allowed })).status, 200);

  const state = JSON.parse((await http(port, '/api/state', { read: true })).body) as {
    access?: { served: { local: number; remote: number }; lastRemoteAt: string | null };
  };
  assert.equal(state.access?.served.remote, 2, 'both proxied requests were counted as remote');
  assert.ok((state.access?.served.local ?? 0) >= 1, 'and the local read as local');
  assert.ok(state.access?.lastRemoteAt, 'lastRemoteAt is on the record');

  for (let i = 0; i < 40 && !existsSync(log); i++) await new Promise((r) => setTimeout(r, 50));
  const text = readFileSync(log, 'utf8');
  const remote = text.split('\n').filter((line) => line.includes('"access.remote"'));
  assert.equal(remote.length, 1, 'one access.remote line for one identity, however many requests');
  assert.ok(!text.includes(USER), 'no raw login anywhere in the log');
});



