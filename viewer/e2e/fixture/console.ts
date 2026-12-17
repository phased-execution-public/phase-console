/**
 * The console the browser tours: sandboxed, seeded, live, and gone when the run is.
 *
 * Playwright's `webServer` runs this as a plain Node script
 * (`node e2e/fixture/console.ts --port 4961`). It never boots `server/index.ts`
 * itself — `spawnConsole()` from `test/spawn-console.ts` is the only door, the
 * one `test/state-isolation.test.ts` holds every spawner to — so the console
 * gets temporary XDG homes and a throwaway plan library, and nothing it does
 * can reach the operator's own preferences, push devices or run history.
 *
 * In order: seed the library and the run history (`seed.ts`), put the stub
 * `claude` first on PATH (`stub-claude.mjs`), boot with `--allow-run` and
 * `--no-converge` (the live lane needs the first; the second keeps the healer
 * off the seeded halts, which are there to be LOOKED at), start one real run on
 * the toured plan, and when its lane is live write `e2e-fixture.json` into the
 * library root with `ready: true`. The specs read that file (`lib/shots.ts`
 * `fixture()`) — for the anchor their clock is fixed to, and to know the lane
 * is up before they look for it.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { environmentReport } from '../../server/env-doctor.ts';
import { endConsoles, sandbox, spawnConsole } from '../../test/spawn-console.ts';
import { reap } from './reap.ts';
import { TERMINAL_SESSION, seed } from './seed.ts';

const VIEWER = fileURLToPath(new URL('../..', import.meta.url));
const at = process.argv.indexOf('--port');
const port = Number(at >= 0 ? process.argv[at + 1] : 4961);

const box = sandbox('e2e');
// A tour run from inside a supervised session (the autopilot re-runs
// §Verification) must not hand that session's identity to the console it
// boots: its outcome file, its lock owner, its trace. The sandbox is a console
// of its own, answerable to nobody's run.
for (const key of Object.keys(box.env)) {
  if (/^PE_|^TRACEPARENT$|^CLAUDE_CODE_SESSION_ID$/.test(key)) delete box.env[key];
}
// The run-start prelude refuses a console with no way to announce anything
// (`probeDelivery`); the in-browser channel is enough, and it delivers nowhere.
box.env.PHASE_CONSOLE_NOTIFY = 'true';

const anchor = Math.floor(Date.now() / 60_000) * 60_000;
const info = seed(box, anchor);
const handshake = join(box.root, 'e2e-fixture.json');
const write = (extra: Record<string, unknown>): void =>
  writeFileSync(
    handshake,
    `${JSON.stringify({ ...info, stateDir: join(box.stateHome, 'phase-console'), ...extra }, null, 2)}\n`,
  );
write({ ready: false });

const bin = join(dirname(box.root), 'bin');
mkdirSync(bin, { recursive: true });
const stub = (name: string, file: string): string => {
  copyFileSync(fileURLToPath(new URL(file, import.meta.url)), join(bin, name));
  chmodSync(join(bin, name), 0o755);
  return join(bin, name);
};
stub('claude', './stub-claude.mjs');

// The machine, stubbed (#297, #329). The sandbox redirects the console's XDG
// homes, but three of its reads go round them: the machine login's keychain
// item and the live usage endpoint it unlocks (a tour on a machine past 97 % of
// its five-hour window had Launch disabled, and every picture carried the
// operator's email and live meter), the launch unit under `~/Library`, and the
// `tailscale` CLI (real paths, the real tailnet's login and devices). So the
// console gets a scratch HOME — a `.claude.json` naming a fixture login, a git
// identity, no launch unit — a `security` that answers only the login's
// lookup with a token that means nothing, a usage endpoint of the fixture's
// own answering a seeded reading with headroom, and a `tailscale` that
// answers an example tailnet. `PHASE_CONSOLE_E2E_REAL_MACHINE=1` tours the
// machine as it is instead, and says so.
const realMachine = process.env.PHASE_CONSOLE_E2E_REAL_MACHINE === '1';
if (realMachine) {
  process.stderr.write(
    "e2e fixture: PHASE_CONSOLE_E2E_REAL_MACHINE=1 — touring this machine's own login, meter, unit and tailnet\n",
  );
} else {
  const home = join(dirname(box.root), 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, '.claude.json'),
    `${JSON.stringify({
      oauthAccount: {
        emailAddress: 'operator@example.com',
        organizationName: 'Example Org',
        organizationUuid: '00000000-0000-4000-8000-00000000e2e0',
      },
    })}\n`,
  );
  writeFileSync(
    join(home, '.gitconfig'),
    '[user]\n\tname = Phase Console e2e\n\temail = e2e@example.com\n[init]\n\tdefaultBranch = main\n',
  );
  box.env.HOME = home;
  stub('security', './stub-security.mjs');
  // The seeded profiles' logins, which the stub answers beside the machine's (`seed.ts`).
  box.env.PHASE_CONSOLE_E2E_KEYCHAIN = join(box.stateHome, 'e2e-keychain.json');
  box.env.PHASE_CONSOLE_TAILSCALE_BIN = stub('tailscale', './stub-tailscale.mjs');
  box.env.PHASE_CONSOLE_USAGE_BASE = await usageEndpoint(anchor);
}

/**
 * The usage endpoint the console's poller asks (`/api/oauth/usage`), answered
 * from the anchor so every relative time it implies reads the same on every
 * run: a five-hour window a fifth spent, a week a third spent, and an Opus
 * week barely touched. Anything else — the connectivity probe's HEAD of the
 * base — is a plain 200.
 */
function usageEndpoint(at: number): Promise<string> {
  const iso = (ms: number): string => new Date(at + ms).toISOString();
  const reading = {
    five_hour: { utilization: 21, resets_at: iso(3 * 3_600_000) },
    seven_day: { utilization: 34, resets_at: iso(4 * 86_400_000) },
    seven_day_opus: { utilization: 6, resets_at: iso(4 * 86_400_000) },
  };
  // One seeded login's window is full (`seed.ts` `seedAccounts`), so a strip reads *At its limit*; the
  // two the breaker set aside are never read — a good read would contradict them and lift them.
  const walled = { ...reading, five_hour: { utilization: 100, resets_at: iso(2 * 3_600_000) } };
  const server = createServer((req, res) => {
    const usage = (req.url ?? '').split('?')[0] === '/api/oauth/usage';
    const full = req.headers.authorization === 'Bearer e2e-walled';
    if (usage && req.headers.authorization === 'Bearer e2e-unread') {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(usage ? JSON.stringify(full ? walled : reading) : '{}');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.unref();
      resolve(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`);
    });
  });
}

// The console reads one quiet machine load, whatever the machine is doing
// (`steady-load.mjs`): the register must measure the same pages at load 8 and 80.
const steadyLoad = `--import=${new URL('./steady-load.mjs', import.meta.url).href}`;
// And one clean PATH, however the tour was started (control-tower phase 30).
// The console's doctor reads its own PATH (`server/env-doctor.ts`), and
// `npm run test:e2e` prepends every ancestor directory's `node_modules/.bin` —
// most of them missing, and the one beside the home directories themselves
// shaped like another account's home. Those two rows stood two more "needs
// you" cards on the Tower, so the register measured one Runs page under
// `npm run` and another under `node e2e/run.ts`, the way the baseline is
// banked. The console gets every entry the doctor has nothing to say about,
// which is the PATH a shell that never went through npm hands it.
const steadyPath = (process.env.PATH ?? '')
  .split(':')
  .filter((dir) => dir && environmentReport({ PATH: dir }).length === 0)
  .join(':');
const { child } = spawnConsole(VIEWER, port, ['--allow-run', '--no-converge'], {
  sandbox: box,
  withRoot: true,
  env: {
    PATH: `${bin}:${steadyPath}`,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, steadyLoad].filter(Boolean).join(' '),
  },
});

// The sandbox's temp directory — every process the console starts names it.
// `npm run test:e2e` (`e2e/run.ts`) is told where it is, so it can fail the run
// on anything still naming it once the tour is over (#90).
const sandboxDir = dirname(box.root);
if (process.env.PHASE_CONSOLE_E2E_ROOTS)
  appendFileSync(process.env.PHASE_CONSOLE_E2E_ROOTS, `${sandboxDir}\n`);

// A person's own terminal: a process that only stays, reported by the hook as
// a session that edited `aws` — the Sessions row design §5 draws beside the lane.
const terminal = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)', sandboxDir], {
  stdio: 'ignore',
});

let ending = false;
function end(code: number): void {
  if (ending) return;
  ending = true;
  terminal.kill('SIGKILL');
  // The console first, so its own shutdown ladders its lanes; then whatever
  // it left — a lane is detached, and survives a console that died before its
  // ladder ran — reaped by process group BEFORE the directory goes (#90).
  const done = (): void => {
    void reap(sandboxDir).finally(async () => {
      await endConsoles(box, [child]);
      process.exit(code);
    });
  };
  if (child.exitCode != null || child.signalCode != null) return done();
  child.once('exit', done);
  child.kill('SIGTERM');
  setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
    done();
  }, 8_000).unref();
}
child.once('exit', (code) => {
  if (ending) return;
  process.stderr.write(`e2e fixture: the console exited on its own (code ${code})\n`);
  end(1);
});
process.on('SIGTERM', () => end(0));
process.on('SIGINT', () => end(0));

type Reply = { status: number; json: Record<string, unknown> };
function call(path: string, method = 'GET', body?: unknown): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        timeout: 10_000,
        headers: { 'x-phase-console': '1', ...(payload ? { 'content-type': 'application/json' } : {}) },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => {
          let json: Record<string, unknown>;
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            json = { raw: text };
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (payload) req.write(payload);
    req.end();
  });
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The presence hook's word for that terminal: started four minutes ago on ttys003, one edit since. */
async function reportTerminal(): Promise<void> {
  const transcript = join(sandboxDir, 'terminal.jsonl');
  const edit = {
    timestamp: new Date(anchor - 4 * 60_000).toISOString(),
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', name: 'Edit', input: { file_path: join(box.root, 'aws', 'main.tf') } }],
    },
  };
  writeFileSync(transcript, `${JSON.stringify(edit)}\n`);
  const reported = await call('/hooks/session', 'POST', {
    session_id: TERMINAL_SESSION,
    event: 'SessionStart',
    cwd: box.root,
    source: 'startup',
    at: new Date(anchor - 4 * 60_000).toISOString(),
    pid: terminal.pid,
    tty: 'ttys003',
    transcript_path: transcript,
  });
  if (reported.status !== 200) throw new Error(`the terminal's SessionStart answered ${reported.status}`);
}

async function goLive(): Promise<void> {
  for (let i = 0; i < 300; i++) {
    try {
      if ((await call('/api/state')).status === 200) break;
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  await reportTerminal();
  // The prelude's three required answers, as a person gives them at the door.
  const started = await call(`/api/run/${info.tourPlan}/start`, 'POST', {
    resumeOnRestart: true,
    relay: 'off',
    accounts: [{ id: 'default', minHeadroomPct: 0 }],
  });
  if (started.status !== 200) {
    write({
      ready: true,
      live: false,
      why: `start answered ${started.status}: ${JSON.stringify(started.json).slice(0, 400)}`,
    });
    return;
  }
  for (let i = 0; i < 300; i++) {
    const run = (await call(`/api/run/${info.tourPlan}`)).json as {
      run?: { status?: string; children?: unknown; child?: unknown };
    };
    const live =
      run.run?.status === 'running' &&
      JSON.stringify(run.run.children ?? run.run.child ?? null).includes('pid');
    if (live) return write({ ready: true, live: true });
    await sleep(100);
  }
  write({ ready: true, live: false, why: 'the run never showed a live lane' });
}
goLive().catch((err: unknown) => write({ ready: true, live: false, why: String(err) }));
