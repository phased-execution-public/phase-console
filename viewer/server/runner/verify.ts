/**
 * Independent verification: the runner's answer to "did that phase actually
 * work?" that does not consult the session which claims it did.
 *
 * A plan's `**Verification:**` bullet is supposed to hold "the runnable
 * command/test that proves each exit criterion". In practice it is prose with
 * commands embedded in it, and the prose matters:
 *
 *   - **Verification:** `docker compose run … pytest tests/unit -q` (new tests)
 *     + full safe set `… -m "not slow and not soak" -q` + `task audit:schema`.
 *   - **Verification:** targeted pytest + safe set; `task contracts` byte-stable.
 *
 * The second span there is a continuation fragment — running it executes `…`.
 * The second bullet names two suites in English and no command at all. A
 * verifier that quietly ran what it could parse and reported success would be
 * worse than none: it would launder "I understood one of three things" into
 * "verified", which is the exact failure the runner exists to prevent.
 *
 * So: extract conservatively, run only what is recognisably a command and
 * demonstrably read-only, and **report every fragment left behind**. The runner
 * decides what an incomplete verification means — under the default autonomy it
 * parks for a human rather than advancing.
 *
 * ## Reading a command well enough to judge it
 *
 * The opposite failure is just as bad, and it is the one that actually bit. A
 * plan wrote this, which is two ordinary read-only commands:
 *
 *   cd …/viewer && PHASE_CONSOLE_TEST_ROOT=~/repo node --test "test/*.test.ts"
 *   cd … && git ls-files \
 *     | grep -v '^viewer/web/vendor' \
 *     | xargs grep -nliE 'secret|private-host' ; echo "scrub exit: $?"
 *
 * The old reader split the fence on newlines, so the backslash continuations
 * became three separate "commands" — two of them beginning with `|`. Then the
 * classifier looked at the first whitespace token of each and refused all four,
 * `cd` included. A person was asked to hand-confirm four checks that were two
 * commands this could have run in eleven seconds, and confirming them recorded
 * `ran: 0` as verified. Asking a human to do the machine's job is not caution;
 * it spends the one resource that does not scale and teaches them to click yes.
 *
 * So the reader now joins continuations, and the classifier splits a command
 * into the segments a shell would run — respecting quotes — and requires **every
 * segment** to pass. That is strictly safer than judging the first token, which
 * let `node --test x && curl -X POST …` through on the strength of `node`, and
 * `FOO=1 ./deploy.sh` through because the head token was an assignment. It is
 * also what the CLI's own Bash matcher does.
 *
 * Structure this cannot fully parse — an unbalanced quote, a substitution whose
 * inner command is unknowable — is refused rather than guessed at, and becomes a
 * card for a person. That direction is deliberate: an unparsed command must
 * never fall through to "looks fine".
 *
 * ## Reading the markdown well enough to find the command
 *
 * Two more ways a real plan defeated all of the above, both measured on run
 * `dc3d6d25`, where phases 1 and 2 each advanced on a person clicking "verified"
 * with `ran: 0`:
 *
 *   - **Verification:** `cd …/viewer && npm test && npm run test:client &&
 *     npm run typecheck:client && npm run build`. Manual: enable `changed`, …
 *
 * That is ONE command. It is wrapped because the file is wrapped at 100 columns
 * — markdown joins the lines back, and so does every reader of the rendered
 * page. The extractor did not, and refused its own best command as "spans
 * multiple lines". The same bullet then raised a second card for `changed`, a
 * notification category being named in a sentence.
 *
 * So: a span's line breaks are wrapping, not statement separators (a newline
 * separates statements in a *block*, and blocks are fenced — that path is
 * unchanged), and **a backticked name is a citation, not an unmet check**.
 * `test/terminal*.test.ts`, `changed` and `POST /api/prefs` name things the
 * prose is talking about; asking a person to hand-confirm them, beside commands
 * that did run, is exactly the "teaches them to click yes" failure again. Names
 * are dropped only when something runnable was found — a bullet whose entire
 * content is a name still says so, because then nothing was proven.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync, constants as fsConstants, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, statSync, unlinkSync, type Dirent,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { homedir, constants as osConstants, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { VIEWER_DIR } from '../config.ts';
import { log } from '../log.ts';
import { shell } from '../shell.ts';
import { vettedBash, withVettedShell } from '../vetted-bash.ts';
import { groupMembers, listeners, processTable, type ProcessRow } from '../pid.ts';
import { descendantsOf } from './reap.ts';
import { holderOf, noteSurvivor, portHeldWords, portsInUse, type PortHolder } from './ports.ts';
// `signals.ts` and not a local kill: verification children are the one
// child-spawning path in `server/` the ladder did not cover, and the ladder is
// the ONLY place that signals a process (test/invariants.test.ts greps for it).
// No `killAfterMs` — the ladder's own 15s default is the same grace the runner
// uses, and importing the constant from `runner-core.ts` would be a cycle
// (it imports this file).
import { killLadder, type LadderEnding } from './signals.ts';
import type { VerifyNotRun, VerifyRun, VerifySkip, VerifySummary, VerifySurvivor } from './state.ts';
import { PHASE_TIER_ENV, type VerifySelection, type VerifyUnselected } from './verify-select.ts';

/**
 * Kept in step with `GATE_CMD_DENY` in scripts/phase-graph.sh — same intent,
 * and `verify-extract.test.ts` diffs the two token by token, so keep prose OUT
 * of the expression itself.
 *
 * The package-manager RELEASE verbs joined the list when the `cmd:` watch
 * scheme opened a second door to it (console-unattended-autopilot P2).
 * `MUTATING_SCRIPT` already refused a script CALLED `publish.sh` on its name
 * alone, while `npm publish` sailed straight past — a rule that stops the
 * wrapper and runs the command it wraps is a spelling test, not a rule. It
 * matters twice over here: this repo IS an npm package, and a `cmd:` ref is a
 * command a SESSION wrote, run on a timer with nobody watching. `version` is on
 * the list with them because it writes to the repository and can push a tag.
 *
 * `gh` is deliberately NOT here: its own inverted allowlist below already
 * refuses `gh release create` ("read-only gh subcommands") and `gh api -X POST`
 * ("non-GET GitHub API request") while still permitting `gh release view` and
 * `gh api … -q …` — which is exactly what a watch ref wants. A blanket
 * `gh (release|api)` line here would have broken the reads without adding a
 * single refusal.
 *
 * The git clause's verb must END where it ends, and may follow global options
 * (2026-09-18). With no boundary, `git merge-base --is-ancestor` read as a
 * merge — the second stop run f0da619a held at its phase 18 — while
 * `git -C ../other push` and `git --no-pager commit` walked past the verb the
 * clause expected right after `git`. The boundary is "not a word character and
 * not a hyphen", never whitespace alone: a whole gate-check line can carry
 * `git push;true`. The hyphenated verbs that WRITE the tree (`merge-file`,
 * `merge-index`, `merge-one-file`, `checkout-index`) stay refused;
 * `merge-base`, `merge-tree` and `commit-graph` read.
 */
const MUTATION_DENY = new RegExp(
  '(^|[;&|\\s])(rm|mv|dd|mkfs|shutdown|reboot|kill|pkill|chown|chmod|sudo)(\\s|$)'
  + '|terraform\\s+(apply|destroy)'
  + '|git(\\s+(-[Cc]\\s+\\S+|--?[\\w-]+(=\\S+)?))*\\s+(push|reset|clean|checkout|commit|rebase|merge)(-(file|index|one-file))?([^-\\w]|$)'
  + '|docker\\s+(rm|rmi|kill|stop|system\\s+prune)'
  + '|task\\s+[a-z:]*(deploy|ship|update|apply|destroy)'
  + '|(npm|pnpm|yarn|cargo|gem|twine|poetry|uv)\\s+(publish|version|deprecate|unpublish|dist-tag|owner|access)'
  + '|\\s(delete|put|create|set|modify|terminate|reboot)-'
  + '|>\\s*/|>>\\s*/',
  'i',
);

/**
 * A redirect into `/dev/null` discards output; it writes nothing. The deny
 * rule's `>\s*\/` is there for a write to an absolute path, and it read
 * `grep -q x f 2>/dev/null` as one — "mutates", the class no answer may carve.
 * It is removed before the rule is asked, and `>& file` (a write plus `2>&1`)
 * is folded to `> file` so the write is still seen. The bash twin is
 * `_deny_view` in scripts/phase-graph.sh.
 */
const DEV_NULL_REDIRECT = /[0-9&]?>>?&?\s*\/dev\/null(?=$|[\s;&|)])/g;

/** Does this segment look like it changes something? The one reading of `MUTATION_DENY`. */
function mutates(segment: string): boolean {
  return MUTATION_DENY.test(segment.replace(DEV_NULL_REDIRECT, ' ').replace(/>&(?=\s*[^\s0-9-])/g, '>'));
}

/**
 * Only these lead a command the runner will execute. An allowlist rather than a
 * pattern because the input is human prose: `docs/plans/x.md` and `main.py` are
 * both plausible-looking "commands" to a regex and neither is one.
 *
 * Case-sensitive on purpose. `NPM test` fails in bash too, and a classifier that
 * forgave the typo would be promising something the shell will not deliver.
 */
const VERBS = new Set([
  'task', 'make', 'just',
  'npm', 'npx', 'pnpm', 'yarn', 'node', 'tsc', 'jest', 'vitest', 'eslint', 'prettier',
  'python', 'python3', 'pytest', 'uv', 'poetry', 'ruff', 'mypy', 'black', 'tox', 'alembic',
  'go', 'cargo', 'rustc',
  'bash', 'sh', 'zsh', 'shellcheck',
  // A test runner like jest or pytest — and this repository's own. Its absence
  // halted a run (f0da619a, 2026-09-18): `Person-check: halt` parks a phase on
  // any fragment read as prose, and eight phases verified with `bats`.
  'bats',
  'docker', 'docker-compose', 'kubectl', 'gh',
  'git', 'terraform',
  'curl', 'dig', 'ssh', 'psql', 'redis-cli', 'jq',
  'grep', 'rg', 'diff', 'test', 'ls', 'cat', 'head', 'tail', 'wc', 'find', 'awk', 'sed',
  'echo', 'printf', 'true', 'false', 'pwd', 'env', 'which',
  // `… && exit 1 || exit 0` is how a proof inverts a check (#350): an exit
  // status, never work — like `true` and `false`.
  'exit',
  // Read-only filters that appear mid-pipeline in real verification blocks.
  // `xargs` is here because the command it runs is judged separately, below.
  'xargs', 'sort', 'uniq', 'cut', 'tr', 'basename', 'dirname', 'realpath', 'stat', 'nl',
  // Pacing, not work. "start services, sleep 8, then test" is the standard
  // preamble of a containerised plan's §Verification, and refusing the pause
  // put a card in front of a person asking them to vouch for `sleep 8` — on
  // every phase of a real plan. Bounded like everything else by the
  // per-command timeout.
  'sleep',
  // The macOS keychain, for one read: a credential step is proved by
  // `security find-generic-password -s <service>`, which prints the item's
  // attributes and never its secret (#201). Gated by subcommand below, like
  // docker — a lead alone would let `dump-keychain` through.
  'security',
]);

/**
 * Every lead the table above recognises, sorted — what a plan's author is told
 * a §Verification line may start with (one-pool phase 27, #310), read from the
 * table itself so the prompt and the runner cannot drift apart. A lead here is
 * recognised, not unconditional: `ssh`, `curl`, `docker` and the rest are still
 * judged by what they do (`REACHES_OUT`, `MUTATION_DENY`).
 */
export const VERIFY_LEADS: readonly string[] = Object.freeze([...VERBS].sort());

/**
 * The checking session's Bash (control-tower phase 134, #211): the leads of the
 * table above that only READ, each a whole command prefix its `--settings`
 * allows as `Bash(<lead>:*)` — nothing else runs, and the session's permission
 * mode (`dontAsk`) refuses the rest without asking anybody. A deliberately
 * narrow subset: no `cat`/`head`/`tail`/`diff`/`jq` (Read reads files, under the
 * deny rules that keep it out of `~/.ssh` and the like), no `find`/`sed`/`awk`/`xargs`
 * (each can write or run something), no `env` (it prints secrets), no `curl`
 * (a GET is a `cmd:` probe's job), and only the subcommands of `git`, `gh` and
 * `docker` that read — not `git log`/`git show` (`--output=<file>` writes) and
 * not `gh auth status` (`--show-token` prints one). Every lead passes this file's own policy
 * (`judgeCommand`) — `turn-checker.test.ts` holds it to that.
 */
export const READ_ONLY_LEADS: readonly string[] = Object.freeze([
  'ls', 'wc', 'stat', 'pwd', 'which', 'test',
  'git status', 'git rev-parse', 'git ls-files',
  'gh issue view', 'gh pr view', 'gh run view', 'gh release view',
  'docker inspect', 'docker ps', 'docker images', 'docker version',
]);

/**
 * Leads a `- **Setup:**` command may use that a §Verification command may not.
 *
 * Setup is bring-up: it exists to CHANGE something — start a stack, install
 * dependencies, run a migration — which is exactly what the list above and the
 * `REACHES_OUT` gates below are built to refuse. So the setup lane widens two
 * things and only two: these leads join `VERBS`, and the read-only subcommand
 * gates are not applied (`docker compose up -d` is the whole point, and
 * `DOCKER_READ_ONLY` would refuse it).
 *
 * **`MUTATION_DENY` and `MUTATING_SCRIPT` still hold, absolutely.** A Setup
 * bullet cannot `rm`, `git push`, `terraform apply`, `npm publish` or run a
 * script named `deploy.sh` — the widening is "may start things", never "may do
 * anything". Every entry here is a lead from `SETUP_LEADS` in
 * `scripts/verify.env` plus the two file-makers a bring-up needs.
 */
const SETUP_VERBS = new Set([
  'minikube', 'kind', 'vagrant', 'createdb', 'mkdir', 'bundle', 'pip', 'pip3',
]);

/**
 * And what each of them may actually do.
 *
 * `SETUP_VERBS` says a lead is RECOGNISED; without this it also said the lead
 * was unconditional, and QA found H1's class one door over: restoring
 * `REACHES_OUT` changed nothing for these four because that table has no entry
 * for them, so `vagrant destroy -f`, `minikube delete --all --purge` and
 * `kind delete cluster` all ran. `scripts/verify.env`'s `SETUP_LEADS` had
 * always specified the widening per SUBCOMMAND (`minikube start`,
 * `kind create cluster`, `vagrant up`); this file implemented it per LEAD, and
 * a docstring claiming parity with that file is what hid the gap.
 *
 * A lead mapped to `null` takes no subcommand — `createdb <name>` and
 * `mkdir -p <dir>` create and cannot destroy.
 */
const SETUP_SUBCOMMANDS: Record<string, ReadonlySet<string> | null> = {
  minikube: new Set(['start']),
  kind: new Set(['create']),
  vagrant: new Set(['up', 'provision']),
  bundle: new Set(['install', 'config', 'check']),
  pip: new Set(['install']),
  pip3: new Set(['install']),
  createdb: null,
  mkdir: null,
};

/*
 * The three bounds `dockerSetupGate` applies before it reads a subcommand.
 *
 * The first cut of each was written against the spelling QA happened to use,
 * and QA's next round used a different one. Every pattern here therefore
 * accepts BOTH `--flag value` and `--flag=value`, and the path bound refuses a
 * relative path that climbs out (`../../etc/prod/compose.yml`) as well as an
 * absolute one — measured bypasses, all five of them.
 */

/**
 * `-H`, `--host`, `--context`, or an env prefix that aims the client elsewhere
 * — `DOCKER_HOST=`, `DOCKER_CONTEXT=`, a `DOCKER_CONFIG=` holding another
 * context, or a `COMPOSE_PROJECT_NAME=` that attaches to somebody else's
 * stack (QA round 4's spelling).
 */
const DOCKER_REMOTE =
  /(^|\s)(DOCKER_HOST=|DOCKER_CONTEXT=|DOCKER_CONFIG=|COMPOSE_PROJECT_NAME=|(-H|--host|--context)(=|\s))/;

/**
 * A compose/env file or project directory that is absolute, or climbs out —
 * as `--flag value`, `--flag=value`, the pflag shorthand with no separator
 * (`-f/etc/prod/compose.yml`), or compose's own `COMPOSE_FILE=` env prefix
 * (a `:`-separated list, any entry of which may be foreign).
 */
const DOCKER_FOREIGN_PATH =
  /(^|\s)(?:(-f|--file|--env-file|--project-directory)(=|\s+)?|COMPOSE_FILE=)(\/|~|[^\s]*(\.\.|:\/|:~))/;

/**
 * A host that is not this machine, for the setup verbs that create ON a host:
 * `createdb -h prod-db.internal` creates a database on another machine, and
 * `minikube start --driver=ssh` brings a cluster up on one.
 */
const SETUP_REMOTE_HOST =
  /(^|\s)(PGHOST=|PGHOSTADDR=|--driver=ssh|--ssh-ip-address|(-h|--host)(=|\s+|)(?!(localhost|127\.0\.0\.1|::1)(\s|$))\S)/;

/** A compose project NAME attaches to whatever stack already carries it. */
const DOCKER_PROJECT_FLAG = /(^|\s)(docker\s+compose|docker-compose)\s+([^;&|]*\s+)?(-p|--project-name)(=|\s)/;

/**
 * `--renew-anon-volumes` (also `-V`, which a short-flag CLUSTER can hide in —
 * `up -dV` dodged a pattern that expected the flag alone) and
 * `--remove-orphans`.
 */
const DOCKER_DESTRUCTIVE =
  /(^|\s)(--renew-anon-volumes|--remove-orphans|-[a-z]*V[a-zA-Z]*)(\s|=|$)/;

/** The gate that enforces it — same shape as `dockerSetupGate`. */
function setupVerbGate(segment: string): string | null {
  const tokens = headOf(tokenize(segment));
  const lead = (tokens[0] ?? '').replace(/^.*\//, '');
  const allowed = SETUP_SUBCOMMANDS[lead];
  if (allowed === undefined) return null;
  if ((lead === 'createdb' || lead === 'minikube') && SETUP_REMOTE_HOST.test(segment.replace(/["']/g, ''))) {
    return 'names another host, so it creates on somebody else\'s machine';
  }
  if (allowed === null) return null;
  const sub = skipFlags(tokens.slice(1))[0];
  if (sub && allowed.has(sub)) return null;
  return `is not one of the bring-up ${lead} subcommands (${[...allowed].join(', ')})`;
}

/** `./run.sh`, `scripts/x.sh`, `./scripts/x.py`, `/abs/path/x.ts`. */
const SCRIPT_PATH = /^\.{0,2}\/?[\w.@-]+(\/[\w.@-]+)*\.(sh|bash|zsh|py|js|ts|mjs|cjs)$/;

/**
 * A script path is trusted on its name alone — there is no way to know what
 * `./run.sh` does short of running it. So the name has to carry the signal, the
 * same way `task deploy:x` does in `MUTATION_DENY`: a name that reads as a verb
 * of consequence goes to a person. `FOO=1 ./deploy.sh` used to run here.
 */
const MUTATING_SCRIPT =
  /(^|[_.-])(deploy|ship|publish|release|provision|migrate|destroy|install|bootstrap|reset|seed|sync|apply|update|upgrade|push|prune)([_.-]|\.[a-z]+$)/i;

/** Docker subcommands that only look. */
const DOCKER_READ_ONLY = new Set([
  'ps', 'logs', 'inspect', 'images', 'version', 'info', 'top', 'stats', 'port', 'diff', 'config',
]);

/** The two spellings the `docker` gate answers for. */
const DOCKER_VERBS = new Set(['docker', 'docker-compose']);

/**
 * The keychain subcommands that only look (control-tower phase 111, #201).
 * Without `-w` or `-g` each prints an item's attributes and exits 0 when it
 * exists — exactly what a credential step's proof asks. Everything else
 * `security` does (`add-*`, `delete-*`, `dump-keychain`, `export`,
 * `unlock-keychain`, interactive `-i`) writes, unlocks or prints secrets.
 */
const KEYCHAIN_LOOKUPS = new Set(['find-generic-password', 'find-internet-password']);

/**
 * `-w` prints the password alone and `-g` prints it beside the attributes.
 * Read per token, so a short-flag cluster cannot hide either (`-gs x`, `-aw`).
 */
const KEYCHAIN_PRINTS_SECRET = /^-[A-Za-z]*[gw]/;

/**
 * Docker subcommands a `- **Setup:**` bullet may run that §Verification may not.
 *
 * The bring-up half, and nothing else. `down` is absent deliberately —
 * `docker compose down -v` destroys named volumes, which on a plan whose
 * database lives in one is the difference between a preamble and a data-loss
 * incident, and it is not bring-up in any case. `rm`/`rmi`/`kill`/`stop` are
 * already refused by `MUTATION_DENY` and stay refused.
 *
 * `pull` is absent for a different reason, and it is not that it is dangerous:
 * `never-push.test.ts` scans every argument list under `viewer/server` for a
 * git verb that reaches a remote, and cannot tell a docker subcommand set from
 * an argv — a bare `'pull'` in a literal here reads to it exactly like
 * `git pull`. That gate deliberately has no exemption, and dodging it by
 * spelling the set differently would be weakening it. Nothing is lost: `up`
 * pulls a missing image by itself, so a separate `pull` is a pre-warm rather
 * than a step bring-up needs. Do not "restore" it.
 */
const DOCKER_SETUP_OK = new Set(['up', 'start', 'build', 'create']);

/**
 * Verbs that reach OUTSIDE this working tree, and are therefore only allowed in
 * a shape that is demonstrably read-only.
 *
 * `MUTATION_DENY` above is a denylist, and a denylist is the wrong instrument
 * for these: `curl -X POST https://…`, `ssh box 'systemctl restart api'` and
 * `psql -c 'DELETE FROM orders'` all sail past it, and every one of them is a
 * verification bullet somebody could plausibly write. The runner then executes
 * it, unattended, at 3am, because a markdown file said so.
 *
 * So for this handful the question is inverted: not "does it look dangerous?"
 * but "can I show it is safe?". Anything that cannot be shown safe goes to the
 * person who wrote the plan, with the reason — which is a card in the console,
 * not a dead end.
 *
 * These now run against a single SEGMENT rather than the whole line, which is
 * what closes the hole where a leading local verb hid a trailing remote write.
 */
const REACHES_OUT: Record<string, (segment: string) => string | null> = {
  // Anything that is not a plain GET, or that carries a body, is a write.
  curl: (c) => (/\s-(X|-request)\s+(?!GET\b)/i.test(c) ? 'sends a non-GET request'
    : /\s-(d|F|T)\b|--data|--form|--upload-file/.test(c) ? 'sends a request body'
      : null),
  // The command run on the far end is the thing to judge, and we cannot judge
  // it: it is quoted prose on another machine. Only a bare connection check and
  // an explicitly read-only remote command pass.
  ssh: (c) => {
    const remote = /^ssh\s+(?:-\S+\s+|-\S+\s+\S+\s+)*\S+\s+(.+)$/.exec(c)?.[1]?.trim();
    if (!remote) return null; // `ssh host` alone connects and does nothing
    const bare = remote.replace(/^['"]|['"]$/g, '').trim();
    return /^(cat|ls|head|tail|grep|wc|stat|df|du|uptime|whoami|hostname|date|docker\s+(ps|logs|inspect)|systemctl\s+(status|is-active)|journalctl)\b/.test(bare)
      ? null
      : 'runs a command on another machine that cannot be shown to be read-only';
  },
  psql: (c) => (/-c\s*(['"])\s*(select|show|explain|\\d|\\l)/i.test(c) || !/-c\b|-f\b/.test(c)
    ? null
    : 'runs SQL that is not demonstrably a read'),
  // `run` and `exec` are judged by the command they carry (see `innerCommand`),
  // not by their own name: `docker compose run --rm api pytest -q` is a test
  // suite, and refusing it sends every containerised plan's verification to a
  // human. The hyphenated and spaced spellings are the same thing. Token-walked
  // rather than regexed: `docker compose -f infra/compose.yml config` used to
  // backtrack the optional `compose\s+` group and judge the subcommand as
  // `compose` — refusing a pure read ~5 times on one real plan.
  docker: (c) => {
    let rest = headOf(tokenize(c)).slice(1);
    if (rest[0] === 'compose') rest = rest.slice(1);
    rest = skipFlags(rest);
    const sub = rest[0];
    if (!sub) return null; // bare `docker` prints usage
    if (DOCKER_READ_ONLY.has(sub) || sub === 'run' || sub === 'exec') return null;
    return 'is not one of the read-only docker subcommands';
  },
  // GitHub's CLI: most of it writes, so the question is inverted like kubectl —
  // only demonstrably read-only subcommand pairs pass. `--watch` shapes wait on
  // an external clock (F16 warns at plan time; here they would hold a session
  // for the full CI duration). `gh api` passes only as a plain GET.
  gh: (c) => {
    if (/\s--watch\b/.test(c) || /^gh\s+run\s+watch\b/.test(c)) {
      return 'waits on an external clock the runner cannot bound';
    }
    const m = /^gh\s+([a-z-]+)(?:\s+([a-z-]+))?/.exec(c);
    if (!m) return 'is not a gh invocation the runner can judge';
    if (m[1] === 'api') {
      return /\s(-X|--method)\s+(?!GET\b)\S+/i.test(c) || /(^|\s)(-f|-F|--field|--raw-field|--input)\b/.test(c)
        ? 'sends a non-GET GitHub API request'
        : null;
    }
    const pair = `${m[1]} ${m[2] ?? ''}`.trim();
    const READ = /^(run (list|view|download)|pr (list|view|checks|status|diff)|issue (list|view)|release (list|view)|repo view|workflow (list|view)|search (repos|issues|prs|code)|status|auth status)$/;
    return READ.test(pair) ? null : 'is not one of the read-only gh subcommands';
  },
  kubectl: (c) => (/^kubectl\s+(get|describe|logs|top|explain|version|api-resources)\b/.test(c)
    ? null
    : 'is not one of the read-only kubectl subcommands'),
  'redis-cli': (c) => (/\b(get|keys|scan|info|ping|ttl|type|llen|exists|dbsize)\b/i.test(c)
    ? null
    : 'runs a Redis command that is not demonstrably a read'),
  // The keychain: the two lookups, never a form that prints the secret. The
  // subcommand must lead — a global flag before it (`-i`, `-q`) is refused
  // rather than walked past, since `-i` is the interactive shell.
  security: (c) => {
    const rest = headOf(tokenize(c)).slice(1);
    const sub = rest[0];
    if (!sub || !KEYCHAIN_LOOKUPS.has(sub)) {
      return `is not one of the read-only keychain lookups (${[...KEYCHAIN_LOOKUPS].join(', ')})`;
    }
    // A `$` or a backtick expands at run time — `$'-w'` and `$FLAG` reach
    // `security` as `-w` — so what it would be passed is the shell's to say,
    // not this judge's. Quotes and escapes are already read through.
    const expands = rest.slice(1).find((token) => /[$`]/.test(token));
    if (expands) {
      return `passes an expansion the judge cannot read (\`${expands.slice(0, 12)}\`); a keychain proof names its flags and its item literally`;
    }
    const prints = rest.slice(1).find((token) => KEYCHAIN_PRINTS_SECRET.test(token));
    return prints
      ? `prints the secret (\`${prints.slice(0, 8)}\`); a proof needs only the item's attributes`
      : null;
  },
};
REACHES_OUT['docker-compose'] = REACHES_OUT.docker;

/**
 * The `docker` gate as the SETUP lane sees it: the read-only set, plus
 * bring-up. Everything else — including `down` — answers exactly as it does in
 * the verify lane, in that lane's words.
 */
function dockerSetupGate(segment: string): string | null {
  // Bounded in host and in path before the subcommand is even read. The
  // widening is "bring up THIS repo's stack": a compose file outside the tree,
  // a project directory pointing at the root, or a `DOCKER_HOST` aimed at
  // another machine are all "bring up somebody else's", and the last one turns
  // every allowance below into a remote one. The bounds read the segment with
  // its quote marks removed — round 5 measured `-f "/etc/x"` sailing past a
  // pattern that expected the `/` right after the space.
  const flat = segment.replace(/["']/g, '');
  if (DOCKER_REMOTE.test(flat)) {
    return 'aims at another docker host, so it brings up a stack on another machine';
  }
  if (DOCKER_PROJECT_FLAG.test(flat)) {
    return 'names a compose project, so it attaches to whatever stack carries that name';
  }
  if (DOCKER_FOREIGN_PATH.test(flat)) {
    return 'names a compose path outside this tree, so it brings up somebody else\'s stack';
  }
  // Flags that DESTROY while bringing up — the same harm `down` is excluded
  // for, spelled as an option instead of a subcommand.
  if (DOCKER_DESTRUCTIVE.test(flat)) {
    return 'carries a flag that removes volumes or containers while starting';
  }
  let rest = headOf(tokenize(segment)).slice(1);
  if (rest[0] === 'compose') rest = rest.slice(1);
  rest = skipFlags(rest);
  const sub = rest[0];
  if (!sub) return null;
  if (DOCKER_SETUP_OK.has(sub)) return null;
  return REACHES_OUT.docker(segment);
}

export type Extraction = {
  commands: string[];
  notRun: VerifyNotRun[];
  /** Fragments the run's own answers set aside: not run, not asked about, still on the record. */
  waived: VerifyNotRun[];
};

/**
 * Which wall refused a fragment. Only `unknown-lead` can ever be approved —
 * and only when approving would actually make it run (`approvable`).
 */
export type RefusalCode =
  | 'unknown-lead' | 'mutates' | 'reaches-out' | 'unreadable' | 'background'
  | 'prose' | 'names-file' | 'fragment' | 'other';

type Refusal = { code: RefusalCode; reason: string; lead?: string };

const refusal = (code: RefusalCode, reason: string, lead?: string): Refusal =>
  (lead ? { code, reason, lead } : { code, reason });

/**
 * The operator's answers for one phase, keyed by `commandFingerprint`.
 *
 * `approve` relaxes exactly ONE judgement for that exact text — "is this a
 * command I recognise?" — and nothing else: the deny wall, the named-script
 * wall, the off-machine gates and the wrapper recursion all still run, so an
 * approved `frobnicate && rm -rf x` is still refused. `waive` sets a refused
 * fragment aside for this phase. Neither ever reaches `runSingleCommand` (the
 * `cmd:` watch door), which runs strings a SESSION wrote.
 */
export type VerifyApprovals = {
  approve?: ReadonlySet<string>;
  waive?: ReadonlySet<string>;
};

/**
 * The sha256 of a command's WHOLE text, whitespace folded — so markdown
 * wrapping is not a different command, and one more flag is. What an approval
 * is bound to (the practice Claude Code's exact-command rules and OWASP's
 * "bind approval to the exact action" both describe); `condense` truncates for
 * display and must never key anything.
 */
export function commandFingerprint(text: string): string {
  return createHash('sha256').update(foldCommand(text)).digest('hex');
}

/**
 * A command's text with its whitespace folded — what `commandFingerprint`
 * hashes, and the key a session's recorded proof is matched on (`proofs.ts`,
 * control-tower phase 62). `phase-outcome.sh … verified` folds the same way
 * before it writes, so the two ends compare equal strings.
 */
export function foldCommand(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Pull candidate commands out of a Verification bullet.
 *
 * Fenced blocks are read with their line continuations joined; inline spans are
 * taken whole. Anything that is not recognisably a command, or that would mutate
 * something, comes back in `notRun` with the reason — never dropped.
 */
export function extractCommands(
  text: string | undefined, lane: Lane = 'verify', approvals?: VerifyApprovals,
): Extraction {
  const out: Extraction = { commands: [], notRun: [], waived: [] };
  if (!text || !text.trim()) return out;

  const candidates: string[] = [];

  // ONE ordered pass, fence-alternative first so a fence's own backticks can
  // never be re-read as inline spans. It used to be two passes — every fenced
  // block, then every inline span — which meant the commands came back in
  // EXTRACTION order rather than SOURCE order.
  //
  // That is not cosmetic and the setup lane is where it bit: a phase whose
  // `- **Setup:**` is a fenced block, under a plan-wide `**Setup (every
  // phase):**` line of inline spans, ran its own block BEFORE the shared stack
  // the block depends on — the exact opposite of the "plan first, bring-up is
  // ordered" contract the format documents. Found by `engine-parity`, which
  // compares this against the bash engine's answer and saw the two orders
  // disagree. §Verification had the same latent bug for any bullet mixing the
  // two shapes; it is fixed here for both, because one extractor with two
  // orders is the thing this function exists to avoid.
  const FENCE = /(?:```|~~~)[^\n]*\r?\n([\s\S]*?)(?:```|~~~)/g;
  const INLINE = /`([^`]+)`/g;
  const found: { at: number; commands: string[] }[] = [];

  // Fenced blocks are located AND MASKED first — replaced by spaces of the same
  // length, so every offset still indexes the original text. Masking rather
  // than deleting is what keeps the inline scanner's pairing identical to what
  // it has always been: a stray unbalanced backtick before a fence used to
  // pair against the text after it, and a scanner that walked both shapes in
  // one alternation paired it against the fence's own backticks instead —
  // producing `npm test then` as a command, which would RUN and redden the
  // phase. Same pairing as before, source order as intended.
  let masked = text;
  for (const match of text.matchAll(FENCE)) {
    found.push({ at: match.index ?? 0, commands: fencedCommands(String(match[1])) });
    masked = masked.slice(0, match.index ?? 0)
      + ' '.repeat(match[0].length)
      + masked.slice((match.index ?? 0) + match[0].length);
  }
  for (const match of masked.matchAll(INLINE)) {
    // An inline span is one line however the source file wrapped it. Joining
    // is what the renderer does; not joining refused whole commands for the
    // crime of being longer than a hundred columns.
    found.push({
      at: match.index ?? 0,
      commands: [match[1].replace(/\s*\r?\n\s*/g, ' ').trim().replace(/^\$\s+/, '')],
    });
  }
  found.sort((a, b) => a.at - b.at);
  for (const entry of found) candidates.push(...entry.commands);

  // Prose with no code spans at all still states a requirement — say so rather
  // than reporting a phase with zero commands as cleanly verified.
  if (!candidates.length) {
    const prose = masked.replace(INLINE, ' ');
    const item: VerifyNotRun = {
      text: condense(prose),
      reason: 'no command in the plan text — verify by hand',
      code: 'prose',
      fp: commandFingerprint(prose),
      approvable: false,
    };
    (approvals?.waive?.has(item.fp!) ? out.waived : out.notRun).push(item);
    return out;
  }

  const refused: (VerifyNotRun & { cited: boolean })[] = [];
  for (const candidate of candidates) {
    const fp = commandFingerprint(candidate);
    const approved = approvals?.approve?.has(fp) ?? false;
    const verdict = refuse(candidate, lane, approved);
    // Dropped from both lists — see `PREAMBLE`. Not run, and not reported.
    if (verdict === PREAMBLE) continue;
    if (!verdict) {
      // An operator's mid-run waiver of a line the console WOULD run (one-pool
      // phase 21, #267): set aside, named, never run — the start door's own
      // `waive` answers only fragments refused below, so it never lands here.
      if (approvals?.waive?.has(fp)) {
        out.waived.push({ text: condense(candidate), reason: 'waived by the operator mid-run', code: 'waived', fp, approvable: false });
        continue;
      }
      out.commands.push(candidate);
      continue;
    }
    const item: VerifyNotRun = {
      text: condense(candidate),
      reason: verdict.reason,
      code: verdict.code,
      ...(verdict.lead ? { lead: verdict.lead } : {}),
      fp,
      // Approvable means an approval would make it RUN — asked of the same
      // judgement with the one relaxation, never inferred from the code.
      approvable: verdict.code === 'unknown-lead' && refuse(candidate, lane, true) === null,
    };
    if (approvals?.waive?.has(fp)) { out.waived.push(item); continue; }
    refused.push({ ...item, cited: namesAThing(candidate) });
  }

  // A name in backticks beside commands that ran is the prose talking about
  // something, not a check somebody owes. With nothing runnable in the bullet it
  // is reported like any other fragment — that phase really was not verified.
  for (const { cited, ...item } of refused) {
    if (cited && out.commands.length) continue;
    out.notRun.push(item);
  }

  return out;
}

/** `GET /api/state` — a route being named, and never a command. */
const HTTP_CALL = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/\S*$/;

/**
 * Source files that need an interpreter, cited by name: `server/terminal.ts`,
 * `test/agent.test.ts`. Written `./x.py` the author means "run this"; written
 * bare with a slash in it they mean "that file". `.sh` is excluded on purpose —
 * `scripts/check.sh` is a command in every plan that has one.
 */
const CITED_SOURCE = /^[\w.@-]+(\/[\w.@-]+)+\.(ts|tsx|js|jsx|mjs|cjs|py)$/;

/**
 * Does this span name a thing rather than state an action?
 *
 * One word is the test that carries it: an instruction has a verb and an object.
 * `changed`, `test/terminal*.test.ts` and `SessionInfo` are things a sentence is
 * about. Anything with a space in it is treated as an attempted command and
 * still goes to a person — including `./deploy.sh`, which is one word but is
 * unmistakably an instruction, and whose whole point is that a human runs it.
 */
function namesAThing(candidate: string): boolean {
  const text = candidate.trim();
  if (HTTP_CALL.test(text)) return true;
  // `1`, `128 112 3 12 124` — an exit-code table's cells, backticked. Pure
  // numbers are the prose naming values; handing them to bash produced real
  // "a person will be asked: 1 …" cards. Before the whitespace test, since
  // the multi-number shape contains spaces.
  if (/^\d[\d\s.,]*$/.test(text)) return true;
  if (/\s/.test(text)) return false;
  if (CITED_SOURCE.test(text)) return true;
  if (SCRIPT_PATH.test(text)) return false;
  return !VERBS.has(text.replace(/^.*\//, ''));
}

/**
 * Read a fenced block into whole commands.
 *
 * A command wrapped across lines is one command. Splitting the fence on `\n`
 * turned `git ls-files \` / `| grep …` into two, the second of which begins with
 * a pipe and is not a command at all — which is how a plan holding two runnable
 * commands produced four "checks only you can make".
 */
function fencedCommands(body: string): string[] {
  const out: string[] = [];
  let buffer = '';

  for (const raw of body.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    // A blank line or a comment ends nothing mid-command; it is only skipped
    // when we are not part-way through one.
    if (!buffer && (!line.trim() || line.trim().startsWith('#'))) continue;

    // An ODD number of trailing backslashes is a continuation; an even number is
    // an escaped backslash that happens to end the line.
    const continues = /(^|[^\\])(\\\\)*\\$/.test(line);
    const piece = (continues ? line.slice(0, -1) : line).trim().replace(/^\$\s+/, '');
    buffer = buffer ? `${buffer} ${piece}` : piece;

    // `foo |` and `foo &&` continue onto the next line too, with no backslash.
    if (continues || /(\||\|\||&&)$/.test(buffer)) continue;

    if (buffer) out.push(buffer);
    buffer = '';
  }
  if (buffer) out.push(buffer);
  return out;
}

/**
 * Not a refusal — a candidate that is neither a check nor a chore.
 *
 * Distinct from `null` (run it) and from a reason string (tell a person about
 * it), because a plan's environment preamble belongs in NEITHER list: running
 * `export PATH=…` in its own subprocess accomplishes nothing, and reporting it
 * as "a check only you can make" is a false alarm about a line that is not a
 * check at all.
 *
 * It stays out of `commands` too, which is what keeps F14 honest: a
 * §Verification holding nothing but a preamble still has nothing runnable in
 * it, and must still warn.
 */
const PREAMBLE = '\u0000preamble';

/**
 * Which lane a command is being judged for.
 *
 * `verify` is the read-only judgement everything has always had. `setup` is
 * the same judgement with the two documented widenings (`SETUP_VERBS`, no
 * `REACHES_OUT` gate) — see that constant for what stays.
 */
type Lane = 'verify' | 'setup';

/**
 * Why this candidate will not be run, or null when it will be.
 *
 * `approved` is the operator's exact-text approval of THIS candidate: it
 * relaxes "is this a command I recognise?" for its segments and nothing else.
 */
function refuse(candidate: string, lane: Lane = 'verify', approved = false): Refusal | typeof PREAMBLE | null {
  if (!candidate) return refusal('fragment', 'empty');
  // A continuation of the command above it: running `…` is nonsense, and
  // guessing what it continues would be worse.
  if (/^(…|\.\.\.)/.test(candidate)) return refusal('fragment', 'a continuation fragment, not a whole command');
  if (candidate.length > 2_000) return refusal('fragment', 'implausibly long for a command');
  if (/\n/.test(candidate)) return refusal('fragment', 'spans multiple lines');
  return refuseCommand(candidate, 0, lane, approved);
}

const MAX_NESTING = 3;

/** What `segments` answers when the structure would be a guess. */
const UNREADABLE_STRUCTURE = refusal('unreadable',
  'could not be read with confidence — unbalanced quoting, or a substitution '
  + 'whose inner command the runner cannot judge');

/** What `segments` answers for a lone `&`. */
const BACKGROUNDED = refusal('background',
  'backgrounds a command with `&` — bash returns at once and never reads its exit code, '
  + 'so it could prove nothing');

/**
 * Every segment a shell would run must pass, or the whole command is refused —
 * and so must every command a double-quoted `$(…)` runs.
 */
function refuseCommand(
  command: string, depth: number, lane: Lane = 'verify', approved = false,
): Refusal | typeof PREAMBLE | null {
  if (depth > MAX_NESTING) return refusal('unreadable', 'nests commands more deeply than the runner will judge');

  const split = segments(unwrap(command));
  if ('refusal' in split) return split.refusal;
  if (!split.parts.length) return refusal('fragment', 'empty');

  // A preamble segment is skipped rather than returned, so that
  // `export PATH=… && npm test` stays the runnable command it obviously is —
  // returning on the first segment would have dropped the suite along with the
  // export. Only a command that is preamble the whole way down is one.
  let preambleOnly = true;
  for (const segment of split.parts) {
    const reason = refuseSegment(segment, depth, lane, approved);
    if (reason === PREAMBLE) continue;
    if (reason) return reason;
    preambleOnly = false;
  }
  // `test "$(ls a | wc -l)" -ge 8` is how this plan format writes a check, and
  // `echo "$(rm -rf x)"` used to run because nothing looked inside the quotes.
  // What a substitution runs is judged like any other command.
  for (const sub of split.inner) {
    const reason = refuseCommand(sub, depth + 1, lane, approved);
    if (reason && reason !== PREAMBLE) return reason;
  }
  return preambleOnly ? PREAMBLE : null;
}

/**
 * Shell keywords that head a command without replacing it — `! grep …`,
 * `if grep …`, `then echo ok`, `do grep x "$f"`. Walked past, and the command
 * after them judged under its own name: otherwise an approved loop would carry
 * `do ssh host '…'` past the ssh gate as a command called `do`.
 */
const KEYWORD_PREFIX = /^(!|if|elif|then|else|do|while|until)\s+/;

/**
 * Words that are shell grammar rather than a program. They run nothing by
 * themselves, so a loop or conditional is an exact-text approval away — with
 * every command inside it still judged.
 */
const SHELL_GRAMMAR = new Set(['for', 'in', 'done', 'fi', 'esac', 'case', '{', '}']);

/** Which wall an unrecognised lead hits: a click (`unknown-lead`), or prose and file names that never are. */
function unknownCode(text: string, raw: string, tokens: readonly string[]): RefusalCode {
  if (SHELL_GRAMMAR.has(raw)) return 'unknown-lead';
  if (HTTP_CALL.test(text.trim())) return 'prose';
  if (tokens.length === 1) return raw.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(raw) ? 'names-file' : 'prose';
  if (!/^[A-Za-z_][A-Za-z0-9_.+-]*$/.test(raw.replace(/^.*\//, ''))) return 'prose';
  return 'unknown-lead';
}

function refuseSegment(
  input: string, depth: number, lane: Lane = 'verify', approved = false,
): Refusal | typeof PREAMBLE | null {
  let segment = input.trim();
  for (let keyword = KEYWORD_PREFIX.exec(segment); keyword; keyword = KEYWORD_PREFIX.exec(segment)) {
    segment = segment.slice(keyword[0].length);
  }
  const tokens = headOf(tokenize(segment));
  if (!tokens.length) return refusal('other', `\`${condense(segment)}\` sets a variable but runs nothing`);

  const raw = tokens[0];
  const verb = raw.replace(/^.*\//, ''); // /usr/bin/node → node

  // `cd` is navigation, not a verb: it is how a plan says "the tests live in
  // that other directory", and refusing it refuses the whole line. Substitution
  // is already rejected above, so the argument here is always a literal path.
  // Deliberately not confined to the working tree — a plan legitimately points
  // at a sibling repo.
  if (verb === 'cd') {
    if (tokens.length > 2) return refusal('other', '`cd` with more than one argument is not a path this can check');
    return null;
  }

  // `export PATH="$HOME/.nvm/versions/node/v24.13.1/bin:$PATH"` is not a check
  // and not a chore for a person: it is the line a plan puts above its commands
  // so they can find their toolchain. `headOf` already walks past a bare
  // `FOO=bar cmd`, but an `export` on its own line kept its verb and fell all
  // the way to "is not a recognised command" — so every phase of a plan that
  // prefixed its §Verification this way reported a check only a human could
  // make, three phases at a time, about a line that runs nothing.
  //
  // `set -euo pipefail` is here for the same reason. `source`/`.` deliberately
  // is not: it executes a file whose contents this cannot see.
  if (verb === 'export' || verb === 'set') {
    // `export FOO=$(…)` never reaches here — substitution is refused upstream —
    // so an argument list that is all assignments (or all `set` flags) really
    // does change nothing but the environment. Anything else is a shape this
    // did not understand, and unrecognised is the safe answer.
    const rest = tokens.slice(1);
    const inert = verb === 'set'
      ? rest.every((t) => /^[-+][A-Za-z]+$/.test(t) || /^[-+]o$/.test(t) || /^[a-z]+$/.test(t))
      // Bare names beside the assignments are inert too: `export A=1 npm` marks
      // `npm` for export as a VARIABLE NAME and runs nothing — bash semantics,
      // not a command with a prefix.
      : rest.length > 0 && rest.every((t) => /^[A-Za-z_][A-Za-z0-9_]*(=|$)/.test(t));
    if (inert) return PREAMBLE;
  }

  // `test/agent.test.ts` alone is a file the prose is naming. Handing it to bash
  // gets exit 126 and a phase halted for a plan that was only being descriptive;
  // `./x.ts` and `node test/x.ts` are unaffected, being an instruction and a
  // command respectively.
  if (tokens.length === 1 && CITED_SOURCE.test(raw)) {
    return refusal('names-file', `\`${verb.slice(0, 32)}\` names a file rather than a command`);
  }

  // The deny wall BEFORE the recognition test, so `rm -rf build` reads as what
  // it is ("mutates", which no answer can carve) rather than as a program the
  // runner merely does not know — the one class an approval may relax.
  if (mutates(segment)) {
    return refusal('mutates', `\`${condense(segment)}\` looks like it mutates something — a human should run this`);
  }

  const isScript = SCRIPT_PATH.test(raw);
  const recognised = VERBS.has(raw) || VERBS.has(verb) || isScript
    || (lane === 'setup' && (SETUP_VERBS.has(raw) || SETUP_VERBS.has(verb)));
  const code = recognised ? null : unknownCode(segment, raw, tokens);
  // An approval relaxes recognition for a real program the runner does not
  // know, and for nothing else: prose, a named file and a single word stay
  // refused even under an approved fingerprint (defense in depth — the
  // service admits only approvable fingerprints, and this must not rely on it).
  if (!recognised && !(approved && code === 'unknown-lead')) {
    return refusal(code!, `\`${verb.slice(0, 32)}\` is not a recognised command`, verb.slice(0, 64));
  }
  if (isScript && MUTATING_SCRIPT.test(verb)) {
    return refusal('mutates', `\`${verb.slice(0, 32)}\` is named for something that changes state — a human should run this`);
  }

  // The setup lane keeps EVERY one of these gates and overrides exactly one.
  //
  // The first cut deleted them all, on the reasoning that they ask "is this
  // demonstrably a READ" and bring-up is not one. That reasoning is right about
  // `docker` and wrong about everything else, and QA measured the difference:
  // fifteen commands the verify lane refuses became runnable, among them
  // `ssh <host> 'systemctl restart api'`, `psql -c 'DROP TABLE users'`,
  // `kubectl delete pod`, `gh release create`, `redis-cli FLUSHALL` and
  // `docker compose down -v` — every one of them unattended, before every
  // verification attempt, and by design unable to colour the phase red, so
  // nothing would ever have surfaced it. `MUTATION_DENY` does not catch them:
  // its own docstring says `gh` is absent from it BECAUSE the inverted
  // allowlist here already refuses `gh release create`, and deleting the
  // allowlist deleted that argument.
  //
  // Only `docker` genuinely needed the widening, because `DOCKER_READ_ONLY` is
  // what refuses `docker compose up -d` — the one command the Setup bullet
  // exists for.
  const gate = lane === 'setup'
    ? (DOCKER_VERBS.has(verb) || DOCKER_VERBS.has(raw)
      ? dockerSetupGate
      : (SETUP_SUBCOMMANDS[verb] !== undefined || SETUP_SUBCOMMANDS[raw] !== undefined
        ? setupVerbGate
        : (REACHES_OUT[verb] ?? REACHES_OUT[raw])))
    : (REACHES_OUT[verb] ?? REACHES_OUT[raw]);
  if (gate) {
    const objection = gate(segment.trim());
    if (objection) {
      return refusal('reaches-out',
        `\`${condense(segment)}\` ${objection} — a person should run this, not an unattended runner`);
    }
  }

  // `xargs grep …`, `docker compose run … pytest`, `bash -c '…'` all run a
  // command of their own. Judging the wrapper and not the payload is how a
  // denylist gets walked straight past.
  const inner = innerCommand(verb, tokens);
  if (inner === UNREADABLE) {
    return refusal('unreadable', `\`${condense(segment)}\` runs another command the runner could not read`);
  }
  if (inner) return refuseCommand(inner, depth + 1, lane, approved);

  return null;
}

/* ------------------------------------------------------------------ *
 * Reading shell syntax, without a dependency
 * ------------------------------------------------------------------ */

/**
 * Split on the control operators, respecting quotes.
 *
 * Refuses when the result would be a guess: an unbalanced quote, or an
 * UNQUOTED substitution — `$(…)`, a backtick, `<(…)` — whose output is
 * word-split into the command itself. Refusing sends it to a person, which is
 * the safe direction; the alternative is executing structure this did not
 * understand.
 *
 * A `$(…)` INSIDE double quotes is one word whatever it prints, so its command
 * comes back in `inner`, to be judged like any other. It used to be read past
 * entirely — `echo "$(rm -rf x)"` ran (2026-09-18). A backtick inside double
 * quotes is still refused.
 *
 * `2>&1`, `>&2`, `1>&-` duplicate a descriptor and `&>` / `>&` send output to a
 * file: redirections, not separators (`2>&1` was split, and `1` judged as a
 * command). `|&` is a pipe. A LONE `&` backgrounds what precedes it: bash
 * returns at once and never reads its exit code, so a red suite read green —
 * refused.
 */
/**
 * The quote state of an ANSI-C `$'…'` word (#392): a backslash escapes the next
 * character — `\'` included — and an unescaped `'` ends it. `$"…"` (the locale
 * form) reads exactly as `"…"`. Every reader of a command's quoting knows both,
 * so the reader and bash agree on where a quoted word ends.
 */
const ANSI_C = "$'";

/**
 * The escapes inside `$'…'` the reader decodes exactly as bash does. Any other
 * — `\xHH`, `\NNN`, `\uHHHH`, `\cX`, … — encodes a character the reader would
 * have to compute to judge the word, so `segments()` refuses it (fails closed)
 * rather than read it differently from the shell.
 */
const ANSI_C_ESCAPES: ReadonlySet<string> = new Set(['\\', "'", '"', '?', 'n', 't', 'r', 'a', 'b', 'e', 'E', 'f', 'v']);

export function segments(command: string): { parts: string[]; inner: string[] } | { refusal: Refusal } {
  const out: string[] = [];
  const inner: string[] = [];
  let buffer = '';
  let quote: string | null = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];

    if (quote) {
      // Inside single quotes a backslash is literal; inside double quotes it escapes,
      // and inside ANSI-C `$'…'` it escapes too — `\'` there is a quote, not the end (#392).
      if (quote === ANSI_C && ch === '\\' && next !== undefined && !ANSI_C_ESCAPES.has(next)) return { refusal: UNREADABLE_STRUCTURE };
      if ((quote === '"' || quote === ANSI_C) && ch === '\\' && next !== undefined) { buffer += ch + next; i++; continue; }
      if (quote === ANSI_C && ch === "'") { quote = null; buffer += ch; continue; }
      if (quote === '"' && ch === '`') return { refusal: UNREADABLE_STRUCTURE };
      if (quote === '"' && ch === '$' && next === '(') {
        const close = closingParen(command, i + 1);
        if (close < 0) return { refusal: UNREADABLE_STRUCTURE };
        inner.push(command.slice(i + 2, close));
        buffer += command.slice(i, close + 1);
        i = close;
        continue;
      }
      if (ch === quote) quote = null;
      buffer += ch;
      continue;
    }

    if (ch === '\\' && next !== undefined) { buffer += ch + next; i++; continue; }
    if (ch === '$' && next === '$') { buffer += '$$'; i++; continue; }
    if (ch === '$' && (next === "'" || next === '"')) { quote = next === "'" ? ANSI_C : '"'; buffer += ch + next; i++; continue; }
    if (ch === '"' || ch === "'") { quote = ch; buffer += ch; continue; }
    if (ch === '`') return { refusal: UNREADABLE_STRUCTURE };
    if (ch === '$' && next === '(') return { refusal: UNREADABLE_STRUCTURE };
    if ((ch === '<' || ch === '>') && next === '(') return { refusal: UNREADABLE_STRUCTURE };
    // A subshell anywhere but wrapping the whole command (already unwrapped) is
    // structure this will not take apart.
    if (ch === '(' || ch === ')') return { refusal: UNREADABLE_STRUCTURE };

    if (ch === '&') {
      if (next === '&') { out.push(buffer); buffer = ''; i++; continue; }
      if (/[<>]$/.test(buffer) || next === '>') { buffer += ch; continue; }
      return { refusal: BACKGROUNDED };
    }
    if (ch === '|' && (next === '|' || next === '&')) { out.push(buffer); buffer = ''; i++; continue; }
    if (ch === '|' || ch === ';') { out.push(buffer); buffer = ''; continue; }

    buffer += ch;
  }

  if (quote) return { refusal: UNREADABLE_STRUCTURE };
  out.push(buffer);
  return { parts: out.map((s) => s.trim()).filter(Boolean), inner };
}

/** The index of the `)` closing the `(` at `open`, quotes respected — or -1. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if ((quote === '"' || quote === ANSI_C) && ch === '\\') { i++; continue; }
      if (ch === quote || (quote === ANSI_C && ch === "'")) quote = null;
      continue;
    }
    if (ch === '\\') { i++; continue; }
    if (ch === '$' && text[i + 1] === '$') { i++; continue; }
    if (ch === '$' && (text[i + 1] === "'" || text[i + 1] === '"')) { quote = text[i + 1] === "'" ? ANSI_C : '"'; i++; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}

/** A chain member that only sets up the ones after it — carried into each, never a check of its own. */
const CHAIN_SETUP_LEADS: ReadonlySet<string> = new Set(['cd', 'pushd', 'export', 'source', '.', 'set', 'unset', 'umask', 'ulimit']);

/**
 * The members of a top-level `&&` chain, each runnable ALONE — what #103's
 * chained-gate comment asks attribution to do (control-tower phase 83, the
 * fifth amendment). A chain stops at its first red member, so `vitest run &&
 * node ratchet.mjs` red on vitest never said whether the ratchet was red too:
 * one owner was reported where there were two. Only `&&` separates members
 * (outside quotes and parentheses); a member keeps its own `||`, `|` and `;`.
 * A member that only sets up the rest — `cd`, `export`, … — is carried as a
 * prefix into every member after it, because `npm test` alone would run in
 * the wrong directory. Null when there are not two checks to tell apart, or
 * the quoting cannot be read.
 */
export function chainMembers(command: string): string[] | null {
  const parts: string[] = [];
  let buffer = '';
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (quote) {
      if ((quote === '"' || quote === ANSI_C) && ch === '\\' && next !== undefined) { buffer += ch + next; i++; continue; }
      if (ch === quote || (quote === ANSI_C && ch === "'")) quote = null;
      buffer += ch;
      continue;
    }
    if (ch === '\\' && next !== undefined) { buffer += ch + next; i++; continue; }
    if (ch === '$' && next === '$') { buffer += '$$'; i++; continue; }
    if (ch === '$' && (next === "'" || next === '"')) { quote = next === "'" ? ANSI_C : '"'; buffer += ch + next; i++; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === '&' && next === '&' && depth === 0) { parts.push(buffer.trim()); buffer = ''; i++; continue; }
    buffer += ch;
  }
  if (quote || depth !== 0) return null;
  parts.push(buffer.trim());
  if (parts.some((part) => !part)) return null;
  const prefix: string[] = [];
  const members: string[] = [];
  for (const part of parts) {
    if (CHAIN_SETUP_LEADS.has(part.split(/\s+/)[0])) { prefix.push(part); continue; }
    members.push([...prefix, part].join(' && '));
  }
  return members.length >= 2 ? members : null;
}

/** `(cd api && pytest -q)` is one command wearing parentheses. */
function unwrap(command: string): string {
  let text = command.trim();
  for (;;) {
    if (!(text.startsWith('(') && text.endsWith(')'))) return text;
    // Only when the opening paren is the one the final paren closes.
    let depth = 0;
    let wraps = true;
    let quote: string | null = null;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if ((quote === '"' || quote === ANSI_C) && ch === '\\') { i++; continue; }
        if (ch === quote || (quote === ANSI_C && ch === "'")) quote = null;
        continue;
      }
      if (ch === '$' && text[i + 1] === '$') { i++; continue; }
      if (ch === '$' && (text[i + 1] === "'" || text[i + 1] === '"')) { quote = text[i + 1] === "'" ? ANSI_C : '"'; i++; continue; }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0 && i !== text.length - 1) { wraps = false; break; }
      }
    }
    if (!wraps || depth !== 0) return text;
    text = text.slice(1, -1).trim();
  }
}

/** The character an ANSI-C escape `\<ch>` stands for — the common ones; any other is itself. */
function ansiEscape(ch: string): string {
  return ({ n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' } as Record<string, string>)[ch] ?? ch;
}

/** Split a segment into words, respecting quotes (`$'…'` and `$"…"` too) and dropping the quote marks. */
export function tokenize(segment: string): string[] {
  const out: string[] = [];
  let current = '';
  let started = false;
  let quote: string | null = null;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (quote === ANSI_C && ch === '\\' && i + 1 < segment.length) { current += ansiEscape(segment[++i]); continue; }
      if (quote === ANSI_C && ch === "'") { quote = null; continue; }
      if (quote === '"' && ch === '\\' && i + 1 < segment.length) { current += segment[++i]; continue; }
      if (ch === quote) { quote = null; continue; }
      current += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < segment.length) { current += segment[++i]; started = true; continue; }
    if (ch === '$' && segment[i + 1] === '$') { current += '$$'; i++; started = true; continue; }
    if (ch === '$' && (segment[i + 1] === "'" || segment[i + 1] === '"')) { quote = segment[++i] === "'" ? ANSI_C : '"'; started = true; continue; }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) {
      if (started || current) { out.push(current); current = ''; started = false; }
      continue;
    }
    current += ch;
    started = true;
  }
  if (started || current) out.push(current);
  return out;
}

const BARE_WRAPPERS = new Set(['time', 'nohup', 'command', 'builtin']);
const DURATION = /^\d+(\.\d+)?[smhd]?$/;

/**
 * Drop what a shell allows in front of the actual command, and return the
 * tokens from the verb onward.
 *
 * The env-assignment case is the one that mattered: the old classifier saw
 * `FOO=1 ./deploy.sh`, matched the assignment, declared the command "known", and
 * then looked up its gate under the name `FOO=1` — so nothing gated it and it
 * ran.
 */
function headOf(tokens: string[]): string[] {
  let rest = tokens;
  for (;;) {
    const head = rest[0];
    if (head === undefined) return [];

    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) { rest = rest.slice(1); continue; }
    if (BARE_WRAPPERS.has(head)) { rest = rest.slice(1); continue; }
    if (head === 'env') {
      rest = rest.slice(1);
      while (rest[0]?.startsWith('-')) rest = rest.slice(1);
      continue;
    }
    if (head === 'nice') {
      rest = rest.slice(1);
      if (rest[0] === '-n') rest = rest.slice(2);
      else if (/^-\d+$/.test(rest[0] ?? '')) rest = rest.slice(1);
      continue;
    }
    if (head === 'timeout') {
      rest = rest.slice(1);
      while (rest.length && (rest[0].startsWith('-') || DURATION.test(rest[0]))) rest = rest.slice(1);
      continue;
    }
    return rest;
  }
}

/** A wrapper whose payload could not be located — refuse rather than assume. */
const UNREADABLE = Symbol('unreadable inner command');

/** Flags that swallow the following token, for the wrappers below. */
const VALUE_FLAGS = new Set([
  '-I', '-n', '-P', '-d', '-a', '-s', '-L', '-E', // xargs
  '-e', '--env', '-v', '--volume', '-w', '--workdir', '-u', '--user', '-p', '--publish',
  '--name', '--entrypoint', '-l', '--label', '--network', '--platform', '--env-file',
  // compose-level flags that sit before the subcommand. `--ansi never` and
  // `--parallel 1` read as the subcommand until their values were listed —
  // and a bring-up refused in the setup lane vanishes without a card.
  '-f', '--file', '--project-directory', '--project-name', '--profile',
  '--ansi', '--parallel', '--progress', '-H', '--host', '--context', '--log-level',
]);

/**
 * The command a wrapper will itself run, or null when there is none.
 *
 * `xargs` with no command defaults to `echo`, which is why an empty tail is null
 * rather than unreadable.
 */
function innerCommand(verb: string, tokens: string[]): string | typeof UNREADABLE | null {
  if (verb === 'xargs') {
    const tail = skipFlags(tokens.slice(1));
    return tail.length ? quoteJoin(tail) : null;
  }

  if (verb === 'bash' || verb === 'sh' || verb === 'zsh') {
    const at = tokens.indexOf('-c');
    if (at === -1) return null;
    const script = tokens[at + 1];
    return script ? script : UNREADABLE;
  }

  if (verb === 'docker' || verb === 'docker-compose') {
    let rest = tokens.slice(1);
    if (rest[0] === 'compose') rest = rest.slice(1);
    // Compose-level flags (`-f infra/compose.yml`, `-p name`) sit BEFORE the
    // subcommand — the same walk the gate does, or `run`'s payload goes unjudged.
    rest = skipFlags(rest);
    const sub = rest[0];
    if (sub !== 'run' && sub !== 'exec') return null;
    const tail = skipFlags(rest.slice(1));
    // The first survivor is the service/container; the rest is its command.
    const inner = tail.slice(1);
    return inner.length ? quoteJoin(inner) : UNREADABLE;
  }

  return null;
}

function skipFlags(tokens: string[]): string[] {
  let rest = tokens;
  while (rest.length && rest[0].startsWith('-')) {
    const flag = rest[0];
    rest = rest.slice(1);
    // `--flag=value` carries its own value; a bare flag we know takes the next.
    if (!flag.includes('=') && VALUE_FLAGS.has(flag)) rest = rest.slice(1);
  }
  return rest;
}

/** Re-quote tokens that need it, so the rebuilt inner command re-parses. */
function quoteJoin(tokens: string[]): string {
  return tokens
    .map((t) => (/[\s'"|;&()$`\\]/.test(t) ? `'${t.replace(/'/g, `'\\''`)}'` : t))
    .join(' ');
}

export function condense(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 240);
}

/* ------------------------------------------------------------------ *
 * The clock, and what a red names
 * ------------------------------------------------------------------ */

/**
 * Per §Verification command, when nothing more specific says (control-tower
 * phase 83, #95: a plan's `Verify timeout:`, else the line's measured history
 * — `verify-ledger.ts` `resolveVerifyLimit`). Half an hour, because the number
 * is a statement about what a phase's verification IS: a full suite, often a
 * build, sometimes a container. At the old 15-minute default a slow-but-green
 * check came back red and halted a phase that had done nothing wrong.
 * `runner-core.ts` re-exports it under the same name.
 */
export const VERIFY_TIMEOUT_MS = 30 * 60_000;

/**
 * No command's limit exceeds this, however long its history or its retry: a
 * wedged command must still end, and four hours is past any suite measured.
 */
export const VERIFY_TIMEOUT_CEILING_MS = 4 * 60 * 60_000;

/**
 * A cut command's one retry runs at this multiple of its limit (#95). A cut
 * proves only "longer than the limit"; the measured case was a suite at 34 min
 * against 30 under the autopilot's own load, and the same limit again would
 * have cut it again.
 */
export const TIMEOUT_RETRY_FACTOR = 2;

/** How many failing tests one command's record names at most. */
export const FAILURE_CAP = 200;

/**
 * The failing tests a test runner's output names, each once, in order
 * (control-tower phase 83, #103) — what a verification baseline is compared by.
 *
 * The shapes the runners print (steady-console phase 17, #566 — pytest, vitest,
 * jest and Playwright joined node and bats, each recorded from a real run under
 * `test/fixtures/verify-outputs/`):
 *  - node's `spec` reporter: `✖ name (1.2ms)` — node 24 prints it even into a
 *    pipe, and repeats every failure under `✖ failing tests:`;
 *  - TAP from `node --test --test-reporter=tap` (`not ok 3 - name`, indented
 *    when nested) and from bats (`not ok 3 name`); a `# TODO` is no failure;
 *  - pytest's short summary: `FAILED tests/x.py::test_y - AssertionError…` and
 *    `ERROR tests/x.py::test_z - …` — the id is the node id, the text before
 *    the first ` - ` outside its parameter brackets (`test_y[eu-west - 1]`);
 *  - vitest's failure headers: `FAIL  cart.test.ts > cart > adds two items`,
 *    and a file that failed to load, `FAIL  broken.test.ts [ broken.test.ts ]`;
 *  - jest's `● invoice › rounds the tax`, one per failing test — and a suite
 *    that failed to run is named by the `FAIL ./broken.test.js` line before it;
 *  - Playwright's summary, the entries under `N failed` (and `N interrupted`):
 *    `[chromium] › tests/x.spec.ts:2:5 › shows the total ───`, named without
 *    its `:line:col` (an edit above the test moves it), never a `flaky` one.
 * Every id is read with its colour codes stripped and carries no duration, so
 * two runs of one failure give one id. Output that names no test — a crash, a
 * compiler error — answers nothing, and the caller compares the whole red.
 */
export function failureIds(output: string): string[] {
  const scanner = new FailureScanner();
  scanner.push(output);
  return scanner.end();
}

/** A terminal colour or cursor sequence — what a runner prints into a pipe when `FORCE_COLOR` is set. */
const ANSI_SEQUENCE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** Text with its terminal colour and cursor codes removed. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_SEQUENCE, '');
}

/** The longest id a failure is recorded under — a parameter list can be long. */
const FAILURE_ID_MAX = 300;

const SPEC_FAILURE = /^\s*✖ (.+?) \(\d+(?:\.\d+)?m?s\)\s*$/;
const TAP_FAILURE = /^\s*not ok \d+(?: -)? (.+?)\s*$/;
const PYTEST_SUMMARY = /^(?:FAILED|ERROR) (\S.*)$/;
/** A pytest node id: a test file, or one of its items. */
const PYTEST_NODE = /\.py(?:$|::)|::/;
const VITEST_FAIL = /^\s*FAIL\s+(\S.*?\s>\s.+?)\s*$/;
const VITEST_FILE_FAIL = /^\s*FAIL\s+(\S+)\s+\[\s*\S+\s*\]\s*$/;
const JEST_FILE = /^\s*FAIL\s+(\S+?)(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?\s*$/;
const JEST_FAILURE = /^\s*● (.+?)\s*$/;
const JEST_SUITE_FAILED = 'Test suite failed to run';
const PLAYWRIGHT_COUNT = /^\s*\d+ (failed|flaky|passed|skipped|did not run|interrupted)\b/;
const PLAYWRIGHT_ENTRY = /^\s*((?:\[[^\]]+\] › )?\S+?:\d+:\d+ › .+?)\s*─*\s*$/;

/** pytest's node id: the summary line's text before its first ` - ` outside brackets. */
function pytestNodeId(rest: string): string {
  let depth = 0;
  for (let i = 0; i < rest.length; i += 1) {
    const char = rest[i];
    if (char === '[') depth += 1;
    else if (char === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && rest.startsWith(' - ', i)) return rest.slice(0, i);
  }
  return rest;
}

/** `failureIds` over a stream — one command's output arrives in chunks that split lines anywhere. */
export class FailureScanner {
  private partial = '';
  private readonly seen = new Set<string>();
  /** Inside Playwright's summary: under `N failed` (`fail`), or under a count that is not a failure. */
  private playwright: 'fail' | 'other' | null = null;
  /** The file jest's last `FAIL` line named — what a suite that failed to run is called by. */
  private jestFile: string | null = null;

  push(chunk: string): void {
    const text = this.partial + chunk;
    const lines = text.split('\n');
    this.partial = lines.pop() ?? '';
    for (const line of lines) this.line(line);
  }

  end(): string[] {
    if (this.partial) this.line(this.partial);
    this.partial = '';
    return [...this.seen];
  }

  private add(id: string): void {
    const clean = id.replace(/\s+/g, ' ').trim().slice(0, FAILURE_ID_MAX);
    if (clean) this.seen.add(clean);
  }

  private line(raw: string): void {
    if (this.seen.size >= FAILURE_CAP) return;
    const line = stripAnsi(raw.replace(/\r$/, ''));
    const spec = SPEC_FAILURE.exec(line);
    if (spec) { this.add(spec[1]); return; }
    const tap = TAP_FAILURE.exec(line);
    if (tap) {
      if (!/\s#\s*(?:TODO|SKIP)\b/i.test(tap[1])) this.add(tap[1].replace(/\s+#\s.*$/, ''));
      return;
    }
    const pytest = PYTEST_SUMMARY.exec(line);
    if (pytest) {
      const id = pytestNodeId(pytest[1]).trim();
      if (PYTEST_NODE.test(id)) this.add(id);
      return;
    }
    const vitest = VITEST_FAIL.exec(line) ?? VITEST_FILE_FAIL.exec(line);
    if (vitest) { this.add(vitest[1]); return; }
    const jestFile = JEST_FILE.exec(line);
    if (jestFile) { this.jestFile = jestFile[1].replace(/^\.\//, ''); return; }
    const jest = JEST_FAILURE.exec(line);
    if (jest) {
      const name = jest[1];
      if (name === JEST_SUITE_FAILED) { this.add(this.jestFile ? `${this.jestFile} › ${name}` : name); return; }
      if (name !== 'Console' && !name.endsWith(':')) this.add(name);
      return;
    }
    const count = PLAYWRIGHT_COUNT.exec(line);
    if (count) {
      this.playwright = count[1] === 'failed' || count[1] === 'interrupted' ? 'fail' : 'other';
      return;
    }
    if (this.playwright) {
      const entry = PLAYWRIGHT_ENTRY.exec(line);
      if (!entry) { if (line.trim()) this.playwright = null; return; }
      if (this.playwright === 'fail') this.add(entry[1].replace(/:\d+:\d+ › /, ' › '));
    }
  }
}

/** A verification's rows, judged — see `verificationVerdict`. */
export type VerificationVerdict = {
  /** No command's FINAL attempt is red, and none was cut by the clock. */
  ok: boolean;
  /** The rows that ARE a command's verdict and are red: the halt's list. */
  broke: VerifyRun[];
  /**
   * The rows that ARE a command's verdict and failed on the MACHINE — an exit
   * 127, a named `PRECONDITION`, a refused connection to the session's own
   * port (control-tower phase 89, `environmentOf`). Not green and not red:
   * `unproven`, never charged, never a re-open.
   */
  unproven: VerifyRun[];
  /** Red (or cut) first attempts a green retry of the same command answered. */
  rescued: VerifyRun[];
  /**
   * The rows that ARE a command's verdict and were cut by the verification's
   * clock (control-tower phase 83, #95): `verify-timeout`, which is not a red.
   */
  timedOut: VerifyRun[];
};

/**
 * Is `row` a retry its clock cut after a red (#688)? A cut proves only
 * "longer than the limit": it neither confirms nor clears the red before it,
 * so that red stays the command's verdict and the cut stays on the record.
 */
function cutAfterRed(row: VerifyRun, before: VerifyRun | undefined): boolean {
  return Boolean(row.retry && row.timedOut && before && !before.retry && before.command === row.command
    && !before.ok && !before.timedOut && !before.environment);
}

/**
 * Each command's VERDICT row, in the order the commands ran: its last
 * attempt — or, when that is a retry its clock cut after a red, the red
 * (#688). What the ledger files and the gates judge, so they agree with
 * `verificationVerdict`.
 */
export function verdictRows(ran: readonly VerifyRun[]): VerifyRun[] {
  const last = new Map<string, VerifyRun>();
  ran.forEach((row, index) => {
    if (cutAfterRed(row, ran[index - 1])) return;
    last.set(row.command, row);
  });
  return [...last.values()];
}

/**
 * The ONE verdict over a verification's rows (control-tower phase 45, #45).
 *
 * A red command is retried once and BOTH attempts stay on the record, the
 * second marked `retry` — so the rows are attempts, and a command's verdict is
 * its last attempt. A red row that a green retry of the same command follows is
 * therefore `rescued`, never `broke`. The runner used to read
 * `ran.filter(!ok)` for its halt while `verify` read the last attempt for its
 * `ok`, and the two disagreed in the same second: measured over one week, all
 * 6 verify-failed halts were commands the verdict itself called green.
 * `verify` and the runner now both read this, so they cannot.
 *
 * A row the verification's CLOCK cut (`timedOut`) is its own verdict since
 * control-tower phase 83 (#95): `timedOut`, never `broke`. Killed at 2043 s, a
 * suite that ran green in 850 s on the same head was a red — a streak charge
 * and a re-opened phase for a machine that was merely busy.
 *
 * …but a RETRY the clock cut after a red is no verdict at all (#688): a cut
 * proves only "longer than the limit", so it neither confirms nor clears the
 * red before it, and the red stands — `broke`, never `timedOut`. A red whose
 * retry was cut used to read "timed out, twice — not a red" and park.
 */
export function verificationVerdict(ran: readonly VerifyRun[]): VerificationVerdict {
  const broke: VerifyRun[] = [];
  const rescued: VerifyRun[] = [];
  const timedOut: VerifyRun[] = [];
  const unproven: VerifyRun[] = [];
  ran.forEach((row, index) => {
    const next = ran[index + 1];
    // A retry its clock cut after a red: the red before it is the verdict (#688).
    if (cutAfterRed(row, ran[index - 1])) return;
    // Superseded by its own retry: the retry is the command's verdict.
    if (!row.retry && next?.retry && next.command === row.command && !cutAfterRed(next, row)) {
      if (!row.ok && next.ok) rescued.push(row);
      return;
    }
    if (row.ok) return;
    if (row.timedOut) timedOut.push(row);
    else if (row.environment) unproven.push(row);
    else broke.push(row);
  });
  return { ok: broke.length === 0 && timedOut.length === 0 && unproven.length === 0, broke, unproven, rescued, timedOut };
}

/* ------------------------------------------------------------------ *
 * The machine, not the work (control-tower phase 89, #41)
 * ------------------------------------------------------------------ */

/** A line of output that names a precondition — `PRECONDITION FAILED: Metro already serving on :8081 …`. */
const PRECONDITION_LINE = /^.*\bPRECONDITION\b.*$/m;
/** A refused connection, as node, curl, a browser and python spell it. */
const REFUSED = /ECONNREFUSED|ERR_CONNECTION_REFUSED|[Cc]onnection refused/;
/** The loopback ports a refusal names: `127.0.0.1:8151`, `localhost:8151`, `port 8151`. */
const REFUSED_PORT = /(?:(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):|\bport )(\d{2,5})\b/g;

/**
 * Why a failed command failed on the MACHINE rather than on the work, or null
 * — the `environment` outcome (control-tower phase 89, #41's 2026-09-25
 * 06:11Z comment: 26 such records across four plans, every one a permanent
 * red on a phase whose work was complete).
 *
 * Three shapes, each a fact about the machine the verification ran on:
 *  - a runtime exit 127: the shell could not find what it was told to run
 *    (a lead missing from the PATH is skipped before this; this is a script
 *    or a binary a line calls further in);
 *  - a line naming a `PRECONDITION` — a check the suite makes of its world
 *    before it tests anything (vca's `PRECONDITION FAILED: Metro already
 *    serving on :8081 but METRO_LOG … empty`, whose default pointed at
 *    another plan's log);
 *  - a refused connection to a loopback port the phase's OWN session served
 *    on (`ownPorts`, `LaneSignals.ownPorts`): the server ended with the
 *    session, before the console's verification ran (vca P13/P14 on :8151).
 * A command its clock cut is never one — that is `verify-timeout`'s.
 *
 * And since control-tower phase 106 (#185) a fourth, asked first: a line that
 * names a package that is not installed (or a binary from one), in a tree
 * where that package — or the `.venv` it runs from — really is absent
 * (`missingDependency`; `cwd` is where the line ran). A superproject mirror
 * mounts every repository fresh, with nothing installed, and ai-builder-v7
 * P15's `cd hetzner && npm run verify:local` read red in 1.7 s as an ordinary
 * pre-existing red. Since steady-console phase 17 (#560) it is judged by the
 * error and the tree alone, never by how fast the line failed: the hub's gate
 * that needed `hetzner/node_modules` ran its other checks first and was read
 * as the work's red because it took longer than five seconds.
 *
 * And a fifth (steady-console phase 17, #479): the Docker engine down — the
 * client's own words (`DOCKER_DOWN_ERRORS`), in a red that names no failing
 * test, is `DOCKER_DOWN`, even when the clock cut the line.
 */
export function environmentOf(
  row: Pick<VerifyRun, 'ok' | 'code' | 'output' | 'timedOut'> & Partial<Pick<VerifyRun, 'command' | 'ms' | 'failures'>>,
  ownPorts: readonly number[] = [],
  cwd?: string,
  /** The holder of a port the output names as in use, read by `holderOf` before this is asked (N-33). */
  held?: PortHolder | null,
  /** `missingIgnored`'s sentence, read before this is asked: a gitignored file the shared checkout holds (#515). */
  ignored?: string | null,
): string | null {
  if (row.ok) return null;
  if (dockerDownError(row)) return DOCKER_DOWN;
  if (row.timedOut) return null;
  if (cwd && row.command) {
    const absent = missingDependency(row.command, row.output ?? '', cwd);
    if (absent) {
      return `the dependencies are not installed here — ${absent}: `
        + 'install the dependencies (a `- **Setup:**` line such as `npm ci` or `python3 -m venv .venv`) — the machine, not the work';
    }
  }
  if (ignored) return ignored;
  if (row.code === 127) return 'exit 127: the shell could not find a command it was given — a fact about this machine, not the work';
  const precondition = PRECONDITION_LINE.exec(row.output ?? '');
  if (precondition) return `a precondition failed: ${precondition[0].trim().slice(0, 200)}`;
  // A port somebody else holds (steady-console phase 18, N-33): the output
  // says a port was in use, nothing it names as failing, and a live listener
  // on that port started before the line did — never one the line started.
  if (held && !row.failures?.length && portsInUse(row.output ?? '').includes(held.port)) return portHeldWords(held);
  if (ownPorts.length && REFUSED.test(row.output ?? '')) {
    for (const match of (row.output ?? '').matchAll(REFUSED_PORT)) {
      const port = Number(match[1]);
      if (ownPorts.includes(port)) {
        return `connection refused on :${port}, a port the phase's own session served on — it stopped with the session`;
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * The Docker engine (steady-console phase 17, #479 #470)
 * ------------------------------------------------------------------ */

/**
 * The ONE sentence a line carries (`environment`) when it could not run because
 * the Docker engine does not answer — found by the client's own words in its
 * output (`environmentOf`), by the probe before it starts (`dockerPing`), or by
 * a docker client sitting below it while the probe fails (`runOne`). The ledger
 * is read by it too: a line once recorded with it is Docker-backed for every
 * later pass (`isDockerDown`).
 */
export const DOCKER_DOWN = 'the Docker engine does not answer — start it and run the line again; the machine, not the work';

/** Is this `environment` sentence `DOCKER_DOWN` — today's, or an earlier wording of its first clause? */
export function isDockerDown(environment: string | undefined | null): boolean {
  return typeof environment === 'string' && environment.startsWith('the Docker engine does not answer');
}

/**
 * What a Docker or Podman client prints when its engine is down — the classic
 * `Cannot connect to the Docker daemon at unix://…/docker.sock. Is the docker
 * daemon running?`, the newer CLI's `failed to connect to the docker API at …`,
 * `error during connect`, a refused or missing `docker.sock`, and the two
 * libraries a suite reaches the engine through (testcontainers, docker-py).
 * Recorded from this machine's CLI and #479's thread
 * (`test/fixtures/verify-outputs/docker-down-*.txt`).
 */
const DOCKER_DOWN_ERRORS: readonly RegExp[] = [
  /Cannot connect to the Docker daemon\b/i,
  /failed to connect to the docker API at\b/i,
  /\berror during connect\b[^\n]*(?:docker|daemon)/i,
  /docker\.sock\b[^\n]*(?:connection refused|no such file or directory)/i,
  /Cannot connect to Podman\b/,
  /Could not find a valid Docker environment\b/,
  /DockerException: Error while fetching server API version\b/,
];

/** A red whose output says the engine is down, and that names no failing test — a suite that ran its tests is reporting on the work. */
function dockerDownError(row: Pick<VerifyRun, 'output'> & Partial<Pick<VerifyRun, 'failures'>>): boolean {
  if (row.failures?.length) return false;
  const output = stripAnsi(row.output ?? '');
  return DOCKER_DOWN_ERRORS.some((pattern) => pattern.test(output));
}

/** The clients whose process makes a line Docker-backed: as a statement's lead, or alive below a running line. */
const DOCKER_CLIENTS: ReadonlySet<string> = new Set(['docker', 'docker-compose', 'podman']);

/**
 * Does a §Verification line or a `Setup:` command lead one of its statements
 * with a Docker client (#470) — `docker compose up -d`, `cd tb && docker …`,
 * `podman run …`? What is probed for before it runs. A line that hides its
 * call (`task verify:local`) is found while it runs instead (`runOne`), and the
 * ledger remembers it (`VerifyOptions.dockerBacked`).
 */
export function dockerLed(command: string): boolean {
  return command.split(/&&|\|\||[;|\n]/).some((statement) => {
    const lead = resolveLead(statement.replace(/^[\s(]+/, ''));
    return lead !== null && DOCKER_CLIENTS.has(lead);
  });
}

/** What the probe answered (`dockerPing`): `ok` when the engine said `OK` to `GET /_ping`. */
export type DockerProbe = { ok: boolean; ms: number; socket: string | null; detail?: string };

/** How long the probe waits for the engine to answer. */
export const DOCKER_PING_MS = 5_000;

/** How often `runOne` looks for a docker client below a running line. */
export const DOCKER_SAMPLE_MS = 30_000;

/**
 * The engine's socket, as the client would find it: `DOCKER_HOST` when it is a
 * unix socket; the current context's socket (`DOCKER_CONTEXT`, else the
 * config's `currentContext` — colima's and Rancher's live there); else
 * `/var/run/docker.sock` when it exists; else the user's
 * `.docker/run/docker.sock` (Docker Desktop's), present or not. `remote` when
 * the engine is not a local socket at all (a `tcp://` or `ssh://` host): the
 * probe cannot ask it, and says so rather than calling it down.
 */
export function dockerSocket(env: NodeJS.ProcessEnv = process.env): string | 'remote' {
  const unix = (host: string): string | 'remote' => (host.startsWith('unix://') ? host.slice('unix://'.length) : 'remote');
  const host = env.DOCKER_HOST?.trim();
  if (host) return unix(host);
  const home = env.HOME || homedir();
  try {
    const config = JSON.parse(readFileSync(join(home, '.docker', 'config.json'), 'utf8')) as { currentContext?: unknown };
    const name = env.DOCKER_CONTEXT?.trim() || (typeof config.currentContext === 'string' ? config.currentContext : '');
    if (name && name !== 'default') {
      const id = createHash('sha256').update(name).digest('hex');
      const meta = JSON.parse(readFileSync(join(home, '.docker', 'contexts', 'meta', id, 'meta.json'), 'utf8')) as {
        Endpoints?: { docker?: { Host?: unknown } };
      };
      const endpoint = meta.Endpoints?.docker?.Host;
      if (typeof endpoint === 'string' && endpoint) return unix(endpoint);
    }
  } catch { /* no config, or no such context: the defaults below */ }
  if (existsSync('/var/run/docker.sock')) return '/var/run/docker.sock';
  return join(home, '.docker', 'run', 'docker.sock');
}

/**
 * Ask the Docker engine `GET /_ping` on its socket (#470): node's own HTTP over
 * the unix socket, no shell, `DOCKER_PING_MS` at most. A socket that is missing,
 * refuses, or does not answer `OK` in time is an engine that does not answer.
 * One probe answers a whole pass: `verifyPhase` asks it once.
 */
export function dockerPing(opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<DockerProbe> {
  const started = Date.now();
  const socket = dockerSocket(opts.env ?? process.env);
  if (socket === 'remote') return Promise.resolve({ ok: true, ms: 0, socket: null, detail: 'the engine is not a local socket — not probed' });
  const limit = opts.timeoutMs ?? DOCKER_PING_MS;
  return new Promise((resolveProbe) => {
    let done = false;
    const answer = (ok: boolean, detail?: string): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolveProbe({ ok, ms: Date.now() - started, socket, ...(detail ? { detail } : {}) });
    };
    const request = httpRequest({ socketPath: socket, path: '/_ping', method: 'GET', headers: { host: 'docker' } }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { body += chunk.slice(0, 64); });
      response.on('end', () => answer(response.statusCode === 200 && body.trim() === 'OK', response.statusCode === 200 ? undefined : `answered ${response.statusCode}`));
      response.on('error', (error) => answer(false, error.message));
    });
    const timer = setTimeout(() => { request.destroy(); answer(false, `no answer in ${limitWords(limit)}`); }, limit);
    timer.unref?.();
    request.on('error', (error) => answer(false, error.message));
    request.end();
  });
}

/* ------------------------------------------------------------------ *
 * A dependency that is not installed (control-tower phase 106, #185;
 * steady-console phase 17, #560 — by the error and the tree, no clock)
 * ------------------------------------------------------------------ */

/**
 * What a package that is not installed prints: node's CommonJS and ESM
 * spellings of a BARE specifier — never a relative or absolute one, which is
 * the work's own broken import whatever is installed — anywhere in the output
 * (`ERR_MODULE_NOT_FOUND` says `Cannot find package 'x' imported from …`); and
 * a shell's missing binary (a package script's `vitest` with no
 * `node_modules/.bin`).
 */
const BARE_MODULE = /Cannot find (?:module|package) '([^'./][^']*)'/;
/** Where the failing import was: ESM's `imported from <path>`, CommonJS's first `Require stack:` entry. */
const IMPORTED_FROM = /Cannot find (?:module|package) '[^']*'(?: imported from (\S+)|[^\n]*\nRequire stack:\n- (\S+))/;
const NOT_FOUND = /(?:command not found|: not found)\s*$/m;
/** python's spelling: `ModuleNotFoundError: No module named 'yaml'`. */
const PY_MODULE = /No module named '([^'.][^']*)'/;
/** What tells a python project: the files its dependencies are declared in. */
const PY_PROJECT = ['pyproject.toml', 'setup.py', 'setup.cfg', 'Pipfile', 'requirements.txt', 'uv.lock', 'poetry.lock'];
/**
 * node's package resolver, failing before it could say what it could not find
 * — the hub gate printed only `node:internal/modules/package_json_reader:301`
 * (#560's thread, `test/fixtures/verify-outputs/node-package-json-reader.txt`).
 */
const PACKAGE_JSON_READER = /node:internal\/modules\/package_json_reader\b/;
/** A virtualenv binary a line runs: `.venv/bin/pytest`, `tb/.venv/bin/python`. */
const VENV_BIN = /(?:^|[\s;&|(])((?:[^\s;&|()'"`]*\/)?\.venv)\/bin\/\S/;

/**
 * The directory a line's dependencies would have to be installed in: its cwd,
 * moved by a leading `cd <dir> &&` and then by a package manager's own
 * directory flag (`npm --prefix`, `-C`, `--dir`, `--cwd`). Exported for the
 * `verify:` watch (steady-console phase 18, #492): the repository a red line
 * runs in is the one whose head keys it.
 */
export function lineDir(command: string, cwd: string): { dir: string; rest: string } {
  let dir = cwd;
  let rest = command.trim();
  const cd = /^cd\s+(?:'([^']+)'|"([^"]+)"|(\S+))\s*(?:&&|;)\s*/.exec(rest);
  if (cd) {
    dir = resolve(dir, cd[1] ?? cd[2] ?? cd[3]!);
    rest = rest.slice(cd[0].length);
  }
  const flag = /(?:^|\s)(?:--prefix|-C|--dir|--cwd)(?:=|\s+)(?:'([^']+)'|"([^"]+)"|([^\s;&|]+))/.exec(rest);
  if (flag && /^(?:npm|pnpm|yarn|npx)\b/.test(rest)) dir = resolve(dir, flag[1] ?? flag[2] ?? flag[3]!);
  return { dir, rest };
}

/* ------------------------------------------------------------------ *
 * What a line READS (one-pool phase 20, #357 #311)
 * ------------------------------------------------------------------ */

/** The commands whose operands are files the line reads — what "the target is missing" can be asked of. */
const FILE_READERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'wc', 'ls', 'diff', 'cmp', 'stat', 'test', '[', 'jq']);
/** The grep family, whose first positional operand is the pattern. */
const GREPS = new Set(['grep', 'egrep', 'fgrep', 'rg']);
/**
 * Per reader, the options that take the NEXT word as their value — one table
 * per tool, because a letter means different things to each (`-n` is a count
 * to `head` and a switch to `grep`; `-E` is a switch to `grep` and an encoding
 * to `rg`). An option with two values (`jq --arg k v`) is listed in `VALUED_TWICE`.
 */
const VALUED: Record<string, ReadonlySet<string>> = {
  grep: new Set(['-e', '-f', '-m', '-A', '-B', '-C', '-d', '-D', '--regexp', '--file', '--max-count', '--context',
    '--after-context', '--before-context', '--include', '--exclude', '--exclude-dir', '--exclude-from',
    '--directories', '--devices', '--label', '--binary-files', '--color', '--colour']),
  rg: new Set(['-e', '-f', '-m', '-A', '-B', '-C', '-g', '-t', '-T', '-E', '-j', '-M', '--regexp', '--file',
    '--max-count', '--context', '--after-context', '--before-context', '--glob', '--iglob', '--type', '--type-not',
    '--encoding', '--threads', '--max-columns', '--max-depth', '--sort', '--sortr', '--color', '--colors']),
  head: new Set(['-n', '-c', '--lines', '--bytes']),
  tail: new Set(['-n', '-c', '--lines', '--bytes']),
  jq: new Set(['-f', '--from-file', '--indent', '-L']),
  diff: new Set(['-U', '-C', '-x', '-X', '--label', '--exclude', '--exclude-from']),
};
VALUED.egrep = VALUED.grep!;
VALUED.fgrep = VALUED.grep!;
const VALUED_TWICE = new Set(['--arg', '--argjson', '--slurpfile', '--rawfile']);
/** `test` / `[` operators that take a FILE operand. */
const FILE_TESTS = new Set(['-e', '-f', '-d', '-s', '-r', '-w', '-x', '-L', '-h', '-p', '-S', '-b', '-c', '-g', '-u', '-k', '-O', '-G', '-N']);

/** A word that is a path the shell would pass as written — no flag, URL, expansion or glob. */
function plainPath(word: string): boolean {
  return Boolean(word) && !word.startsWith('-') && !/^[a-z][a-z0-9+.-]*:\/\//i.test(word)
    && !/[$`*?[\]{}<>|;&()=~]/.test(word) && word !== '!' && word !== ']';
}

/**
 * The parts of a line, each a lead and its arguments, whether it was negated
 * with `!`, and the directory it runs in relative to the line's start — a `cd`
 * part moves the parts after it. `at` is null after a `cd` the reader cannot
 * follow (an expansion, an absolute or home path): nothing after it is judged.
 * Null when the shell structure is not readable.
 */
function readParts(command: string): { negated: boolean; lead: string; args: string[]; at: string | null }[] | null {
  const split = segments(unwrap(command));
  if ('refusal' in split) return null;
  const out: { negated: boolean; lead: string; args: string[]; at: string | null }[] = [];
  let at: string | null = '.';
  for (const part of split.parts) {
    let tokens = tokenize(part);
    const negated = tokens[0] === '!';
    if (negated) tokens = tokens.slice(1);
    tokens = headOf(tokens);
    const lead = tokens[0] ?? '';
    if (!lead) continue;
    if (lead === 'cd') {
      const to = tokens[1];
      at = at !== null && to && plainPath(to) && !to.startsWith('/') ? join(at, to) : null;
      continue;
    }
    out.push({ negated, lead, args: tokens.slice(1), at });
  }
  return out;
}

/** The FILE operands of one reader's arguments. */
function readerOperands(lead: string, args: readonly string[]): string[] {
  if (lead === 'test' || lead === '[') {
    const out: string[] = [];
    for (let i = 0; i < args.length - 1; i++) if (FILE_TESTS.has(args[i]!)) out.push(args[i + 1]!);
    return out.filter(plainPath);
  }
  const valued = VALUED[lead] ?? new Set<string>();
  const positional: string[] = [];
  let patternGiven = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    if (word === '--') { positional.push(...args.slice(i + 1)); break; }
    if (word.startsWith('-') && word !== '-') {
      if (GREPS.has(lead) && (word === '-e' || word === '-f' || word === '--regexp' || word === '--file'
        || /^--(?:regexp|file)=/.test(word) || /^-[^-]*[ef]/.test(word))) patternGiven = true;
      if (VALUED_TWICE.has(word)) i += 2;
      else if (valued.has(word)) i += 1;
      continue;
    }
    positional.push(word);
  }
  const files = (GREPS.has(lead) && !patternGiven) || lead === 'jq' ? positional.slice(1) : positional;
  return files.filter(plainPath);
}

/**
 * The files a line's readers name — `grep PAT <file>`, `test -f <file>`,
 * `cat <file>` — each with the part's directory (relative to where the line
 * starts; null past a `cd` nothing can follow) and whether it was negated.
 * What "the target is missing" is asked of, and nothing else: a word another
 * command takes (a repository slug, a test name) is never read as a path.
 */
export function namedFiles(command: string): { path: string; negated: boolean; lead: string; at: string | null }[] {
  const parts = readParts(command);
  if (!parts) return [];
  return parts.flatMap((part) => FILE_READERS.has(part.lead)
    ? readerOperands(part.lead, part.args).map((path) => ({ path, negated: part.negated, lead: part.lead, at: part.at }))
    : []);
}

/**
 * The files of each reader part that read NOTHING — every operand of that part
 * absent where it runs (a part with one present operand still read something,
 * and a misread pattern word is never all a part names). What a red line never
 * reached; `negatedOnly` keeps the negated greps alone.
 */
function partsReadingNothing(command: string, cwd: string, negatedOnly: boolean): string[] {
  const parts = readParts(command);
  if (!parts) return [];
  const out: string[] = [];
  for (const part of parts) {
    if (!FILE_READERS.has(part.lead) || part.at === null) continue;
    if (negatedOnly && !(part.negated && GREPS.has(part.lead))) continue;
    const files = readerOperands(part.lead, part.args);
    if (!files.length) continue;
    const dir = resolve(cwd, part.at);
    if (files.every((file) => !existsSync(resolve(dir, file)))) out.push(...files.map((file) => (part.at === '.' ? file : join(part.at!, file))));
  }
  return [...new Set(out)];
}

/** The files a red line never reached: every operand of one of its reader parts missing where that part ran. */
export function missingFiles(command: string, cwd: string): string[] {
  return partsReadingNothing(command, cwd, false);
}

/**
 * The paths a NEGATED grep names when none of them is there — `! grep -rn
 * <name> apps/next` over a tree with no `apps/next` exits 2, the `!` turns that
 * into 0, and the line passes having read nothing (#311: the phase's main
 * proof, green on the UNFIXED tree, at a mirror root that held no `apps/`).
 * Such a line is red, by name, before it runs.
 */
export function vacuousNegations(command: string, cwd: string): string[] {
  return partsReadingNothing(command, cwd, true);
}

/**
 * A line of read-only readers (`grep`, `test`, `cat`, …) whose every path is
 * the docs root's own — `grep -q "Refs #334" docs/handoffs/<plan>/pr-body.md`
 * — and that does not `cd` (#357). In
 * a mirror it runs with cwd = DOCS_ROOT: a mirror holds no `docs/`, or only
 * the run branch's copy, while the handoffs, the plans and the PR bodies a
 * session writes live in the docs root.
 *
 * `at` is the line's own directory relative to the mirror's root (steady-console
 * phase 19, #515 #516): each operand is resolved from there, so a climbing
 * `../../docs/…` from a mounted `Verify in:` that lands under the ROOT's
 * `docs/` qualifies, and a mount's own `docs/…` (`phased-execution/docs/…`,
 * the run branch's code) does not. A path that leaves the root never does.
 */
export function docsOnlyLine(command: string, at = '.'): boolean {
  // The line moves from the run's isolated tree to the docs root, which is the
  // operator's SHARED checkout, so only a line that can do nothing but read
  // rides the move: no `$` or backtick anywhere, no redirection, and
  // every part led — as written, before any env prefix or wrapper is peeled —
  // by a reader that runs no program (`rg --pre` does, so `rg` stays).
  // Fail closed on `$` of any kind — a substitution, an expansion, and the
  // ANSI-C `$'…'` quoting whose escapes no reader here models.
  if (/[`$]|[<>]\(/.test(command) || redirects(command)) return false;
  const split = segments(unwrap(command));
  if ('refusal' in split || split.inner.length) return false;
  for (const part of split.parts) {
    const tokens = tokenize(part);
    const first = tokens[0] === '!' ? tokens[1] : tokens[0];
    if (!first || !DOCS_READERS.has(first)) return false;
  }
  const parts = readParts(command);
  if (!parts?.length || parts.some((part) => part.at !== '.')) return false;
  const paths = parts.flatMap((part) => readerOperands(part.lead, part.args));
  return paths.length > 0 && paths.every((path) => !isAbsolute(path) && join(at, path).startsWith(`docs${sep}`));
}

/**
 * Where a docs-only line runs (#357; steady-console phase 19, #515 #516): the
 * docs root's counterpart of the directory the line stands in —
 * `join(docsRoot, relative(mirrorRoot, <in place>))` — when the verification
 * runs in a mirror whose root is not the docs root, that directory exists
 * there, and the line is a docs-only one from where it stands. Null: the line
 * runs where the verification does.
 */
export function docsLineDir(command: string, opts: Pick<VerifyOptions, 'cwd' | 'docsRoot' | 'mirrorRoot' | 'inPlace'>): string | null {
  if (!opts.docsRoot) return null;
  const from = resolve(opts.inPlace ?? opts.cwd);
  const rel = relative(resolve(opts.mirrorRoot ?? from), from);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  if (!docsOnlyLine(command, rel || '.')) return null;
  const dir = join(opts.docsRoot, rel);
  if (resolve(dir) === resolve(opts.cwd) || !existsSync(dir)) return null;
  return dir;
}

/**
 * The paths a red's output names as missing (steady-console phase 19, #515):
 * `missing <path>`, `<path>: No such file or directory`, `No such file or
 * directory: '<path>'`, `ENOENT … '<path>'` and `FileNotFoundError … '<path>'`.
 */
const MISSING_NAMED: readonly RegExp[] = [
  /\bmissing:?\s+['"`]?([^\s'"`,;]+)/gi,
  /([^\s'"`:]+):\s*No such file or directory/g,
  /No such file or directory[:,]?\s*['"`]([^'"`\n]+)['"`]/g,
  /ENOENT[^'"`\n]*['"`]([^'"`\n]+)['"`]/g,
  /FileNotFoundError[^'"`\n]*['"`]([^'"`\n]+)['"`]/g,
];

/**
 * The distinct paths `MISSING_NAMED` finds in an output, at most eight — each
 * shaped like a path (a `/` or a file extension), so `missing dependency` in
 * prose names nothing.
 */
export function missingNamed(output: string): string[] {
  const out = new Set<string>();
  for (const pattern of MISSING_NAMED) {
    for (const match of output.matchAll(pattern)) {
      const path = match[1]!.replace(/[.:)]+$/, '');
      if (!path || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) continue;
      if (path.includes('/') || /\.[A-Za-z0-9]{1,10}$/.test(path)) out.add(path);
      if (out.size >= 8) return [...out];
    }
  }
  return [...out];
}

/**
 * A red that names a file the run's checkout LACKS because it is gitignored
 * there, while the shared checkout holds it at the same place (steady-console
 * phase 19, #515: `task drift:trade` reads `deploy/credentials.yaml`, which no
 * mirror holds, by rule) — `environment`, named with the shared copy and the
 * two remedies, never a red of the work. Each named path is resolved from
 * where the line ran (an export's path mapped to its place in the mirror,
 * `inPlace`); it must be absent there, ignored by its repository (`git
 * check-ignore`), and present at `join(docsRoot, relative(mirrorRoot, …))`.
 */
export async function missingIgnored(output: string, where: {
  ranIn: string; docsRoot: string; mirrorRoot: string; inPlace?: string;
}): Promise<string | null> {
  for (const named of missingNamed(output)) {
    const path = resolve(where.ranIn, named);
    if (existsSync(path)) continue;
    const placed = where.inPlace ? resolve(where.inPlace, relative(where.ranIn, path)) : path;
    const rel = relative(resolve(where.mirrorRoot), placed);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
    // A build's output is the WORK's to produce: a stale copy in the shared
    // checkout must never turn the work's missing `dist/app.js` into the machine's.
    if (rel.split(sep).some((step) => BUILD_OUTPUTS.has(step))) continue;
    const shared = join(where.docsRoot, rel);
    if (!existsSync(shared)) continue;
    let dir = dirname(path);
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    const top = await shell('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      channel: 'git', intent: 'verify-ignored', timeout: 10_000, expectFailure: true,
    });
    const root = top.ok ? top.stdout.trim() : '';
    if (!root) continue;
    const ignored = await shell('git', ['-C', root, 'check-ignore', '-q', '--', relative(root, realish(path))], {
      channel: 'git', intent: 'verify-ignored', timeout: 10_000, expectFailure: true,
    });
    if (ignored.code !== 0) continue;
    return `\`${named}\` is gitignored in its repository, so the run's checkout does not hold it — the shared checkout does, `
      + `at ${shared}: list it in that repository's \`.worktreeinclude\` with the console's \`worktreeCopyEnv\` on, or read `
      + 'the shared copy by its absolute path and mark the line `# shared-root` — the machine, not the work';
  }
  return null;
}

/**
 * Directories a build, a test run or an install WRITES (steady-console phase
 * 19, #515): a gitignored file under one is an output the work owes, never a
 * file the run's checkout lacks by rule, so `missingIgnored` never names it.
 */
const BUILD_OUTPUTS = new Set([
  'dist', 'build', 'out', 'coverage', 'target', 'tmp', '.tmp', '.next', '.nuxt', '.output', '.svelte-kit',
  '.turbo', '.cache', '.parcel-cache', '__pycache__', '.pytest_cache', '.mypy_cache', '.tox', 'node_modules',
  '.venv', 'venv', 'reports',
]);

/** A path with its symlinks resolved as far as it exists — the rest kept as written. */
function realish(path: string): string {
  let head = path;
  const tail: string[] = [];
  while (!existsSync(head) && dirname(head) !== head) {
    tail.unshift(head.slice(head.lastIndexOf(sep) + 1));
    head = dirname(head);
  }
  try { return join(realpathSync(head), ...tail); } catch { return path; }
}

/** The readers a docs-only line may be made of — `FILE_READERS` less `rg`, whose `--pre` runs a program. */
const DOCS_READERS = new Set([...FILE_READERS].filter((lead) => lead !== 'rg'));

/** Leads that read nothing but their own operands: the readers, and the shell's words that read nothing at all. */
const OPERAND_ONLY = new Set([...FILE_READERS, 'true', 'false', 'echo', 'printf', ':', 'exit']);
/** The flags that move where a program runs — `git -C`, `npm --prefix`, `pnpm --dir`, `yarn --cwd`. */
const DIR_FLAG = /^(?:-C|--prefix|--dir|--cwd)(?:=(.*))?$/;

/** Is `path` `dir` itself, or under it? Lexical, like every path here. */
function holds(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The mounts a phase's lines ENTER (steady-console phase 19, #524) — of
 * `mounts`, the absolute paths of a superproject's checked-out submodules, the
 * ones its lines reach from `cwd`: by `cd`, by a directory flag (`-C`,
 * `--prefix`, `--dir`, `--cwd`), by a path operand that lands in a mount or
 * holds one (`grep -rn x .` at the root holds them all), or by running from
 * inside one at all. A line that runs a PROGRAM where no mount holds it and
 * names no mount may read any of them, so it enters every one; so does a line
 * whose structure, or whose `cd`, cannot be followed (`cd "$X"`). A reader
 * (`grep`, `test`, `cat` …) reads only its operands. Each entered mount brings
 * every mount between it and the root: a nested superproject's own checkout
 * holds it. The setup preamble's lines count with the verification's — they run
 * in the same export. Answered in `mounts`' own order.
 *
 * What a clean export of a superproject checks out beside its own files: an
 * entered mount at its boarding head, every other one linked to the working
 * tree it was exported from (`exportCheckout`'s `superproject` option).
 */
export function linesEnter(text: string, cwd: string, mounts: readonly string[], setupText?: string): string[] {
  const all = mounts.map((mount) => resolve(mount));
  if (!all.length) return [];
  const commands = new Set([
    ...extractCommands(text, 'verify').commands,
    ...extractCommands(text, 'setup').commands,
    ...(setupText ? extractCommands(setupText, 'setup').commands : []),
  ]);
  // The deepest mount holding a path — and, for an operand, every mount it holds.
  const reached = (path: string, operand: boolean): string[] => {
    let deepest: string | null = null;
    const out: string[] = [];
    for (const mount of all) {
      if (holds(mount, path)) { if (!deepest || mount.length > deepest.length) deepest = mount; }
      else if (operand && holds(path, mount)) out.push(mount);
    }
    return deepest ? [deepest, ...out] : out;
  };
  const entered = new Set<string>();
  let every = false;
  const walk = (command: string, start: string): void => {
    if (every) return;
    const split = segments(unwrap(command));
    if ('refusal' in split) { every = true; return; }
    for (const inner of split.inner) walk(inner, start);
    let at = start;
    for (const part of split.parts) {
      if (every) return;
      let tokens = tokenize(part);
      if (tokens[0] === '!') tokens = tokens.slice(1);
      tokens = headOf(tokens);
      const lead = tokens[0];
      if (!lead) continue;
      const words = tokens.slice(1);
      if (lead === 'cd') {
        const to = words[0];
        if (!to || !plainPath(to)) { every = true; return; }
        at = resolve(at, to);
        continue;
      }
      let dir = at;
      const named: string[] = [];
      if (FILE_READERS.has(lead)) {
        for (const operand of readerOperands(lead, words)) named.push(...reached(resolve(dir, operand), true));
      } else {
        if (lead.includes('/') && plainPath(lead)) named.push(...reached(resolve(dir, lead), true));
        for (let i = 0; i < words.length; i++) {
          const word = words[i]!;
          const flag = DIR_FLAG.exec(word);
          if (flag) {
            const value = flag[1] ?? words[++i];
            if (!value || !plainPath(value)) { every = true; return; }
            dir = resolve(dir, value);
            named.push(...reached(dir, true));
            continue;
          }
          const value = /^--[\w-]+=(.+)$/.exec(word)?.[1] ?? word;
          if (plainPath(value)) named.push(...reached(resolve(dir, value), true));
        }
      }
      const runsIn = reached(dir, false);
      for (const mount of [...named, ...runsIn]) entered.add(mount);
      if (!runsIn.length && !named.length && !OPERAND_ONLY.has(lead)) every = true;
    }
  };
  for (const command of commands) walk(command, resolve(cwd));
  if (every) return [...mounts];
  for (const mount of [...entered]) for (const outer of all) if (outer !== mount && holds(outer, mount)) entered.add(outer);
  return mounts.filter((_, i) => entered.has(all[i]!));
}

/** Does the line redirect anything — a `<` or `>` outside quotes? */
function redirects(command: string): boolean {
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (quote === '"' && ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') { i++; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '<' || ch === '>') return true;
  }
  return false;
}

/** Is there a `node_modules` where node would look for one — here or in any directory above? */
function nodeModulesAbove(dir: string): boolean {
  let at = resolve(dir);
  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(join(at, 'node_modules'))) return true;
    const up = dirname(at);
    if (up === at) return false;
    at = up;
  }
  return false;
}

/** A path as a person reads it beside the line: relative to where the line ran. */
function shownFrom(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path;
}

/** The directory a bare specifier is installed under: `@scope/name` for a scoped one, else its first segment. */
function packageDirOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') && parts.length > 1 ? `${parts[0]}/${parts[1]}` : parts[0]!;
}

/** The directories from `dir` up to `top`, inclusive — `dir` alone when `top` is not above it. */
function dirsUpTo(dir: string, top: string): string[] {
  const out: string[] = [];
  let at = resolve(dir);
  const stop = resolve(top);
  for (let depth = 0; depth < 64; depth += 1) {
    out.push(at);
    if (at === stop) break;
    const up = dirname(at);
    if (up === at || !`${at}${sep}`.startsWith(`${stop}${sep}`)) break;
    at = up;
  }
  return out;
}

/** Does a `package.json` in one of `dirs` declare `name` — in any of its four dependency maps? */
function declaresPackage(dirs: readonly string[], name: string): boolean {
  for (const dir of dirs) {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
      for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const map = manifest[key];
        if (map && typeof map === 'object' && Object.hasOwn(map, name)) return true;
      }
    } catch { /* none here, or unreadable */ }
  }
  return false;
}

/** Does a `package.json` declare any dependency at all — what an install would put in `node_modules`? */
function declaresDependencies(dir: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
    return ['dependencies', 'devDependencies'].some((key) => {
      const map = manifest[key];
      return Boolean(map && typeof map === 'object' && Object.keys(map).length);
    });
  } catch { return false; }
}

/** How deep, and how wide, `nestedUninstalled` looks for repositories under a line's directory. */
const NESTED_REPO_DEPTH = 3;
const NESTED_REPO_DIRS = 4_000;

/**
 * The repositories nested under `dir` — a directory with its own `.git`, a
 * submodule — whose `package.json` declares dependencies and that have no
 * `node_modules` (#560: the hub mirror's `hetzner/`). Breadth first, at most
 * `NESTED_REPO_DEPTH` below `dir`, never into a dependency or dot directory.
 */
function nestedUninstalled(dir: string): string[] {
  const found: string[] = [];
  const hoisted = existsSync(join(dir, 'node_modules'));
  let level = [resolve(dir)];
  let seen = 0;
  for (let depth = 0; depth < NESTED_REPO_DEPTH && level.length; depth += 1) {
    const next: string[] = [];
    for (const at of level) {
      let entries: Dirent[];
      try { entries = readdirSync(at, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || BORROWABLE_DEPS.has(entry.name)) continue;
        if ((seen += 1) > NESTED_REPO_DIRS) return found;
        const child = join(at, entry.name);
        // A nested repository (its own `.git`), or any package when the top
        // has no `node_modules` either — a hoisting workspace's packages have none.
        if ((existsSync(join(child, '.git')) || !hoisted) && existsSync(join(child, 'package.json'))
          && !existsSync(join(child, 'node_modules')) && declaresDependencies(child)) found.push(child);
        next.push(child);
      }
    }
    level = next;
  }
  return found;
}

/** The dependency directories nothing under them is ever a repository of the work's. */
const BORROWABLE_DEPS: ReadonlySet<string> = new Set(['node_modules', '.venv', 'venv', '__pycache__']);

/**
 * Why a red is a dependency that is not installed, or null — by the error and
 * the tree, never by the clock (steady-console phase 17, #560):
 *  - the line runs a `.venv` binary and that `.venv` is not there;
 *  - its output names a BARE package anywhere (`Cannot find module|package
 *    'x'`, `ERR_MODULE_NOT_FOUND`) and `node_modules/x` is absent from every
 *    directory node looks in from the importing file (`imported from`, the
 *    `Require stack:`) — else from the line's directory — while that
 *    repository either has no `node_modules` at all or declares `x`: nothing
 *    was installed. An undeclared import beside an installed tree is the
 *    work's red, and so is a relative or absolute specifier;
 *  - a package script's binary is missing (`command not found`) in a node
 *    project with no `node_modules` anywhere node would look;
 *  - python's `No module named 'x'` in a python project (a `pyproject.toml`,
 *    `requirements.txt`, …) with no `.venv` or `venv` of its own;
 *  - node's package resolver failed before it could say what it could not
 *    find (`node:internal/modules/package_json_reader`) and a repository
 *    nested in the line's tree declares dependencies and has no
 *    `node_modules` (#560's `hetzner/`).
 */
function missingDependency(command: string, output: string, cwd: string): string | null {
  const { dir, rest } = lineDir(command, cwd);
  const venv = VENV_BIN.exec(rest);
  if (venv) {
    const at = resolve(dir, venv[1]!);
    if (!existsSync(at)) return `\`${shownFrom(cwd, at)}\` is absent`;
  }
  const text = stripAnsi(output);
  const bare = BARE_MODULE.exec(text);
  if (bare) {
    const from = IMPORTED_FROM.exec(text);
    const importer = (from?.[1] ?? from?.[2])?.replace(/^file:\/\//, '');
    const start = importer && isAbsolute(importer) && existsSync(dirname(importer)) ? dirname(importer) : dir;
    const top = repoTopOf(start);
    const name = packageDirOf(bare[1]!);
    let installed = false;
    for (let at = resolve(start), depth = 0; depth < 64; depth += 1) {
      if (existsSync(join(at, 'node_modules', name))) { installed = true; break; }
      const up = dirname(at);
      if (up === at) break;
      at = up;
    }
    if (!installed) {
      const dirs = dirsUpTo(start, top);
      const anyInstall = dirs.some((at) => existsSync(join(at, 'node_modules')));
      if (!anyInstall || declaresPackage(dirs, name)) {
        const root = dirs.find((at) => existsSync(join(at, 'package.json'))) ?? start;
        const absent = anyInstall ? join(root, 'node_modules', name) : join(root, 'node_modules');
        return `\`${shownFrom(cwd, absent)}\` is absent (${bare[0]})`;
      }
    }
    return null;
  }
  if (NOT_FOUND.test(text) && existsSync(join(dir, 'package.json')) && !nodeModulesAbove(dir)) {
    return `\`${shownFrom(cwd, join(dir, 'node_modules'))}\` is absent`;
  }
  const module = PY_MODULE.exec(text);
  if (module) {
    const dirs = [...new Set([dir, repoTopOf(dir)])];
    const project = dirs.some((at) => PY_PROJECT.some((file) => existsSync(join(at, file))));
    const env = dirs.some((at) => existsSync(join(at, '.venv')) || existsSync(join(at, 'venv')));
    if (project && !env) return `\`${shownFrom(cwd, join(dir, '.venv'))}\` is absent (${module[0]})`;
  }
  if (PACKAGE_JSON_READER.test(text)) {
    const nested = nestedUninstalled(dir);
    if (nested.length) {
      return nested.slice(0, 3).map((at) => `\`${shownFrom(cwd, join(at, 'node_modules'))}\``).join(', ')
        + ` ${nested.length === 1 ? 'is' : 'are'} absent (node's package resolver stopped: ${PACKAGE_JSON_READER.exec(text)![0]})`;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * A clean export, and what it cannot hold (control-tower phase 106, #191)
 * ------------------------------------------------------------------ */

/** `../sibling/…` — a relative path that climbs out of where it is read from. */
const CLIMB = /(?:^|[\s'"=(:,])((?:\.\.\/)+[^\s'"`;&|()<>,]+)/g;

/** The repository root holding `dir`: the nearest ancestor with a `.git` entry (a linked worktree's is a file). */
function repoTopOf(dir: string): string {
  let at = resolve(dir);
  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(join(at, '.git'))) return at;
    const up = dirname(at);
    if (up === at) break;
    at = up;
  }
  return resolve(dir);
}

/** An empty directory — what an unmounted submodule leaves behind. */
function isEmptyDir(path: string): boolean {
  try { return statSync(path).isDirectory() && readdirSync(path).length === 0; } catch { return false; }
}

/**
 * The siblings `text` names that the working tree has and a clean export of it
 * does not (control-tower phase 106, #191): each `../x` that climbs out of the
 * repository the line runs in, cut to its first component past the climb, that
 * resolves from `inPlace` and not from `cwd`. A path neither tree has is not
 * the export's doing — the line is red in place too — so it is never named.
 */
export function unprovidedSiblings(text: string, cwd: string, inPlace: string): string[] {
  const top = repoTopOf(cwd);
  const out = new Set<string>();
  for (const match of text.matchAll(CLIMB)) {
    const parts = match[1]!.replace(/[)\].,:;]+$/, '').split('/');
    let up = 0;
    while (parts[up] === '..') up += 1;
    if (!parts[up]) continue;
    const sibling = [...parts.slice(0, up), parts[up]].join('/');
    const there = resolve(cwd, sibling);
    if (there === top || there.startsWith(`${top}${sep}`)) continue;
    const here = resolve(inPlace, sibling);
    if ((!existsSync(there) || isEmptyDir(there)) && existsSync(here) && !isEmptyDir(here)) out.add(sibling);
  }
  return [...out];
}

/** The `environment` sentence for siblings an export could not provide. */
function siblingWords(siblings: readonly string[], ran: boolean): string {
  const named = siblings.map((sibling) => `\`${sibling}\``).join(', ');
  return `the clean export cannot provide ${named} — the working tree has it beside the repository and a checkout of the `
    + `commit does not (${ran ? 'its output names it' : 'not run'}); the machine, not the work`;
}

/* ------------------------------------------------------------------ *
 * Running them
 * ------------------------------------------------------------------ */

export type VerifyOptions = {
  cwd: string;
  /**
   * The docs root — where a line whose every path is `docs/…` runs when `cwd`
   * is a run's MIRROR (one-pool phase 20, #357). Absent: every line runs in
   * `cwd`, as before.
   */
  docsRoot?: string;
  /**
   * The run mirror's root, beside `docsRoot` (steady-console phase 19, #515
   * #516): a docs-only line runs at the docs root's counterpart of its own
   * directory — `join(docsRoot, relative(mirrorRoot, <where it stands>))` — so
   * `../../docs/…` from a mounted `Verify in:` reads the docs root's file; and
   * a red naming a gitignored file the run's checkout lacks is `environment`
   * when the shared checkout has it at the same place. Absent: `cwd` stands in.
   */
  mirrorRoot?: string;
  /** Per-command ceiling. A full suite is slow; a wedged one must still end. */
  timeoutMs?: number;
  /**
   * Each command's own ceiling, when the caller resolved one per line
   * (control-tower phase 83, #95 — the plan's `Verify timeout:`, else the
   * line's measured history). Wins over `timeoutMs`; the Setup preamble keeps
   * its own shorter clock.
   */
  timeoutFor?: (command: string) => number;
  /**
   * Run only these commands (folded text, `foldCommand`) — a verification
   * BASELINE measures the lines it could not reuse (#103). The rest are not
   * run and not reported. Absent: every command runs.
   */
  only?: ReadonlySet<string>;
  /**
   * `false` runs every command whatever the one before it did — a baseline
   * wants each line's own answer, and a red first line would otherwise hide
   * the rest. Default: stop at the first command that is not green.
   */
  cascade?: boolean;
  /**
   * Who asked: the phase's verdict (`verify`, the default), its baseline at
   * boarding, or the attribution of a red `&&` chain — its members, each run
   * alone (`chainMembers`, #103).
   */
  purpose?: 'verify' | 'baseline' | 'attribution' | 'wip-gate' | 'fast-gate';
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /**
   * Run every command at this lower priority (`nice -n`, control-tower phase
   * 105): a baseline measured BESIDE a working session must not take the
   * machine from it. Absent: the console's own priority, as before.
   */
  nice?: number;
  /**
   * Awaited before each command runs, once `onStart` has named it — the
   * baseline's seat under the machine-load guard (control-tower phase 105,
   * phase 100's guard): new work waits while the machine is loaded.
   */
  gate?: (command: string, cut?: AbortSignal) => Promise<void>;
  /**
   * CI's verdict for a line the plan marks `# ci: <check>` (steady-console
   * phase 47, #699) — absent, or null for a line, and the line runs as before.
   * `read` answers the row CI's concluded run stands for (`VerifyRun.ci`), or
   * null while there is none. The pass reads it before the line waits for its
   * seat, every `everyMs` while it waits — a verdict that lands ends the wait
   * (`gate`'s `cut`) and the line never runs — and once more when the seat is
   * taken. A CI row is never retried: it is CI's run, not one here.
   */
  ci?: (command: string) => { read: () => Promise<VerifyRun | null>; everyMs: number } | null;
  /**
   * Asked once `gate` has let a command through, before it runs
   * (verify-slowness item 9): a reason it need not run — a baseline line a
   * run of the same key answered while it waited — or null to run it. A
   * skipped command is never a row of `ran`, so nothing can read it as a run:
   * it is a `notRun` entry carrying that reason.
   */
  skip?: (command: string) => Promise<string | null>;
  /**
   * A command's process is up — `stage: 'setup'` for a `Setup:` command.
   * What lets the run record the process its lane is waiting on, so a reader
   * that does not know the run is live still has a fact to read (#173).
   */
  onChild?: (pid: number, command: string, stage: 'setup' | 'verify') => void;
  /**
   * When a line's listening ports are sampled (steady-console phase 20, #428):
   * first once it is up (`firstMs`), then every `everyMs` — `listeners()` ∩
   * the line's process tree, recorded as `VerifyRun.ports`. `false`: never.
   * Absent: `PORT_SAMPLE_FIRST_MS`, then every `PORT_SAMPLE_EVERY_MS`.
   */
  portSample?: false | { firstMs?: number; everyMs?: number };
  /** A `Setup:` command is about to run — the bring-up half of `onStart`. */
  onSetupStart?: (command: string, index: number, total: number) => void;
  onStart?: (command: string, index: number, total: number) => void;
  /**
   * Asked after a line's first red — not a cut, not the machine's: may it run
   * again (#657)? Absent, or anything but `false`: yes, its one recorded retry,
   * as always. The verdict answers `false` for a red its baseline already had
   * the same way — a second red would be inherited and a second green passes,
   * so the retry could not change the verdict, only hold a heavy seat for
   * another full run (68 of 76 retries in a week gave the same red, 41.9 h).
   * A line the clock cut is never asked: it is retried at twice its limit.
   */
  retryRed?: (first: VerifyRun) => boolean;
  /** A line's retry is about to run: its attempt (2) and the limit it runs under. */
  onRetry?: (command: string, attempt: number, limitMs: number) => void;
  /**
   * One command SETTLED — the half that was missing.
   *
   * `onStart` alone meant a command's outcome could only be inferred when the
   * next one started, and the last command's outcome never reached the live
   * stream at all: a forty-minute suite was one line followed by silence, with
   * no exit code, no elapsed time and no `[2/2]`. The result carries what the
   * record carries — code, ms, and a tail of output when it is red, since a
   * green command's log is not what anyone is watching for.
   *
   * The result is the one the VERDICT is judged on, so a command rescued on
   * retry reports green once, with `retry` set.
   */
  onDone?: (result: VerifyRun, index: number, total: number) => void;
  /**
   * The commands this machine cannot run, announced when that is decided —
   * before any of the others start.
   *
   * F17 skips a command whose lead is missing from the PATH, and a phase whose
   * every check is skipped PARKS. Until now that unfolded entirely off screen
   * and the operator met it only as a parked phase.
   */
  onSkip?: (skipped: readonly VerifySkip[]) => void;
  /** Leads never worth a resolution check (builtins, keywords). */
  preflightSkip?: ReadonlySet<string>;
  /** Test seam: overrides the on-disk executability probe. Production never sets it. */
  canExecute?: (lead: string) => boolean;
  /**
   * The phase's `- **Setup:**` bullet, raw — bring-up that runs BEFORE the
   * verification commands and is never part of the verdict.
   *
   * `check: false` in the plan's own words: these commands are how the phase
   * becomes provable (`docker compose up -d`, `npm ci`, the `sleep 8` after
   * them), and a plan had nowhere to put them but §Verification, where each
   * one is a line that can turn a phase red for a reason unrelated to its
   * work and a question the boarding preflight asks a person to vouch for.
   * Same extractor and the same wall, with ONE gate widened
   * (`DOCKER_SETUP_OK`) and a shorter clock — see `runSetup`.
   */
  setupText?: string;
  /** This phase's start-door answers (`approvalsForPhase`) — for both the Setup and the verification lanes. */
  approvals?: VerifyApprovals;
  /**
   * Commands the phase's session already proved green at an equivalent tree,
   * keyed by folded text (`proofs.ts` `judgeProofs`, control-tower phase 62,
   * #68). Such a command is not run again: its row is the proof's, green, with
   * `proven` naming it. Everything else runs exactly as before.
   */
  proven?: ReadonlyMap<string, NonNullable<VerifyRun['proven']>>;
  /**
   * The loopback ports the phase's session served on (`LaneSignals.ownPorts`):
   * a refused connection to one of them is `environment`, never red
   * (control-tower phase 89, `environmentOf`).
   */
  ownPorts?: readonly number[];
  /**
   * `cwd` is a clean EXPORT standing in for this directory of the working tree
   * (control-tower phase 106, #191): a line naming a sibling (`../x`) the
   * working tree has and the export does not is `environment` — not run when
   * the line itself names it, and so classified when its red output does.
   */
  inPlace?: string;
  /**
   * The phase tier (measured-console phase 15, `runner/verify-select.ts`):
   * what each command runs AS. A selection runs its `form` under
   * `PE_VERIFY_TIER=phase` and the row keeps the ORIGINAL command as its
   * identity, with `tier`, `selected`, `sample` and `covered`; an unselected
   * answer (or none) runs the command as written. Absent: every line as written.
   */
  select?: (command: string) => VerifySelection | VerifyUnselected | undefined;
  /**
   * Asked at a line that is not green — a red, or a line the machine could not
   * run — before the pass stops on it (steady-console phase 17, #422). `true`
   * runs every line after it too, so no line goes unrun behind a red that is
   * not the phase's own; absent or `false`, the pass stops there and the lines
   * after it are `CASCADE_SKIP_REASON`, as before. The verdict answers `true`
   * for a line the machine could not run and for a red its baseline already
   * had (or cannot tell apart), never for a cut.
   */
  continuePast?: (row: VerifyRun) => boolean;
  /**
   * Lines the console's ledgers recorded `DOCKER_DOWN` (folded text): Docker-
   * backed whatever their statements lead with (#470) — probed for before they
   * run, like a `docker …` line.
   */
  dockerBacked?: ReadonlySet<string>;
  /** Test seam: the engine probe (`dockerPing`). Production never sets it. */
  dockerProbe?: () => Promise<DockerProbe>;
  /** Test seam: how often a running line is searched for a docker client (`DOCKER_SAMPLE_MS`). Production never sets it. */
  dockerSampleMs?: number;
  /** The engine was probed — what the runner journals `phase.verify-probe`. `during` names the line a client sat under. */
  onProbe?: (probe: DockerProbe & { service: 'docker'; during?: string }) => void;
};

/** What `runOne` watches a running line for (#470): a docker client below it while the engine does not answer. */
type DockerWatch = { everyMs: number; probe: () => Promise<DockerProbe> };

/**
 * How many bring-up commands one phase may declare.
 *
 * Bounded because these run before every verification attempt of every phase
 * and are outside the verdict: a plan cannot be allowed to spend an unbounded
 * amount of the run's time on work nothing will ever mark red. Eight is more
 * than any measured preamble (the largest in the sample was three).
 */
const MAX_SETUP_COMMANDS = 8;

/** And a clock to go with the count — see `runSetup`. */
const SETUP_TIMEOUT_MS = 10 * 60_000;

/** Fallback when the caller passes no skip set (mirrors scripts/verify.env;
 * the drift test pins it against the file). */
export const DEFAULT_PREFLIGHT_SKIP: ReadonlySet<string> = new Set([
  'cd', 'true', 'false', 'exit', 'echo', 'printf', 'test', 'pwd', 'env', 'which',
  'bash', 'sh', 'command', 'export', 'set', 'time',
  'if', 'then', 'fi', 'elif', 'else', 'for', 'while', 'until', 'do', 'done', 'case', 'esac',
]);

/** The program a command starts with, past `FOO=1` prefixes — or null for
 * paths (judged elsewhere) and empty candidates. One extractor, three
 * consumers: the boarding preflight, the verify-time skip below, and (via
 * the same rules re-implemented in bash) lint F17. */
export function resolveLead(command: string): string | null {
  let rest = command.trim();
  for (;;) {
    // `! grep …` negates `grep`: its lead is `grep`. Read as `!`, the missing-
    // binary check called it absent and SKIPPED the line (2026-09-18).
    // A value may be quoted: `VERIFY_ONLY="a b" task …` names `task` — the
    // pre-#735 `=\S*` stopped at the space INSIDE the quotes and read the
    // first quoted word as the lead, so the verify-time skip dropped the line
    // the engine's lint read fine (#735).
    const prefix = /^[A-Za-z_][A-Za-z0-9_]*=(?:[^\s"']+|"[^"]*"|'[^']*')\s+/.exec(rest) ?? /^!\s+/.exec(rest);
    if (!prefix) break;
    rest = rest.slice(prefix[0].length);
  }
  const token = rest.split(/\s+/)[0] ?? '';
  if (!token || token.includes('/')) return null;
  return token;
}

/**
 * Which leads resolve to no executable on the (hardened) verification PATH —
 * `lead → reason`. The predicate the boarding preflight and verify-time skip
 * share, so "predicted missing" and "skipped" can never disagree.
 */
export function unresolvableLeads(
  commands: readonly string[],
  envPath: string | undefined,
  skip: ReadonlySet<string> = DEFAULT_PREFLIGHT_SKIP,
  canExecute?: (lead: string) => boolean,
): Map<string, string> {
  const missing = new Map<string, string>();
  const dirs = hardenedPath(envPath).path.split(':').filter(Boolean);
  const executable = canExecute ?? ((lead: string) => dirs.some((dir) => {
    try { accessSync(join(dir, lead), fsConstants.X_OK); return true; } catch { return false; }
  }));
  const seen = new Set<string>();
  for (const command of commands) {
    const lead = resolveLead(command);
    if (!lead || seen.has(lead) || skip.has(lead)) continue;
    seen.add(lead);
    if (!executable(lead)) missing.set(lead, `\`${lead}\` is not installed on the verification PATH here`);
  }
  return missing;
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;
/**
 * Enough tail to see which assertion failed, not a whole suite log — and the
 * bound on what a session is ever shown of one line's output (measured-console
 * phase 6, the audit's A4): a red line's `output` is at most this many
 * characters, the log's path included, and the WHOLE output is in that log.
 */
export const KEEP_OUTPUT = 8_000;
/**
 * Where a red line's whole output is kept (`openVerifyLog`): the machine's
 * temporary directory — never the repository the line ran in, and not the
 * console's state, because a suite log is evidence for the next session and
 * not a record anyone keeps.
 */
export function verifyLogDir(): string {
  return join(tmpdir(), 'phase-console-verify');
}
/** A kept log older than this is swept when the next one opens. */
const VERIFY_LOG_KEEP_MS = 7 * 24 * 60 * 60_000;
/** How often one process sweeps the log directory, at most. */
const VERIFY_LOG_SWEEP_MS = 60 * 60_000;
/** A log stops growing here: its tail is in the record, its head in the file. */
const VERIFY_LOG_MAX = 64 * 1024 * 1024;
/** What `execFile`'s `maxBuffer` used to be — now a cap on accumulation, not a kill. */
const MAX_OUTPUT = 16 * 1024 * 1024;
/**
 * How long a timed-out verification's GROUP gets between SIGTERM and SIGKILL.
 *
 * Shorter than the runner's 15s session grace on purpose: that grace exists so
 * a `claude` session can flush its transcript and run its SessionEnd hooks,
 * and a test runner has nothing of the sort to save. This is paid on every
 * timeout, so it is the difference between a wedged command costing five
 * seconds to clean up and fifteen.
 */
const KILL_GRACE_MS = 5_000;

/**
 * How long a command's streams get to drain after its LEADER exits before
 * whatever still holds them is a straggler — named, stopped through the
 * ladder, and the line settled on the leader's own code (control-tower phase
 * 106, #168). tamagui P4's sweep started Metro as `( … nohup yarn start … & )`;
 * the redirect covered `yarn` alone, the backgrounded subshell kept the
 * command's stdout, and `close` — which needs the streams' EOF — waited 50+
 * minutes on a sweep that had passed. Draining a pipe takes milliseconds.
 */
export const LEADER_DRAIN_GRACE_MS = 2_000;

/**
 * After the ladder, how long the streams get to reach EOF before they are let
 * go regardless: what still holds them left the group, and no signal of ours
 * reaches it.
 */
const STREAM_RELEASE_MS = 1_000;

/**
 * The two `notRun` reasons the MACHINE writes about its own behaviour — a
 * command skipped because an earlier one exited red, and a command the abort
 * signal cut off. Exported so `confirm()` can tell them apart from the reasons
 * that mark a genuine question for a person (prose fragments, refused verbs):
 * the human card exists for questions, and a consequence of a red — or of the
 * console stopping — is not one. One definition; the strings are load-bearing
 * (`runner.test.ts` pins the cascade literal).
 */
export const CASCADE_SKIP_REASON = 'skipped after an earlier command failed';
export const STOPPED_SKIP_REASON = 'the run was stopped before this command';

/** A limit as a person reads it: `30 min`, `1h 30m`, `0.4 s`. */
export function limitWords(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 100) / 10} s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ''}`;
}

/** Why a command's final attempt is not green, in the words a halt or a park carries. */
function endingWords(row: VerifyRun, retriedCut: boolean): string {
  if (row.environment) return `\`${condense(row.command)}\` could not be judged here — ${row.environment} (unproven, not a red)`;
  if (!row.timedOut) return `\`${condense(row.command)}\` exited ${row.code}`;
  const at = row.limitMs ? ` after ${limitWords(row.limitMs)}` : '';
  const left = row.survivors?.length
    ? `; it left ${row.survivors.map(survivorWords).join('; ')} alive, so it was not run again` : '';
  return `\`${condense(row.command)}\` timed out${at}${retriedCut ? ', twice' : ''} — its clock cut it, not a red${left}`;
}

export async function verifyPhase(
  verificationText: string | undefined, opts: VerifyOptions,
): Promise<VerifySummary> {
  const extracted = extractCommands(verificationText, 'verify', opts.approvals);
  const { notRun, waived } = extracted;
  // A baseline measures only the lines it could not reuse (#103).
  const commands = opts.only
    ? extracted.commands.filter((command) => opts.only!.has(foldCommand(command)))
    : extracted.commands;
  // The Docker engine, asked at most ONCE a pass before a line or a `Setup:`
  // command that leads with a Docker client (#470) — never per line: one probe
  // is seconds, and a line run into a dead socket was up to six and a half
  // hours. `probeNow` asks again, unremembered: for a client found waiting
  // below a running line, and to confirm a line whose own words say the engine
  // is down (a failed answer is journalled; a good one under a line is not).
  const ask = opts.dockerProbe ?? (() => dockerPing({ env: opts.env }));
  const told = (probe: DockerProbe, during?: string): DockerProbe => {
    try { opts.onProbe?.({ service: 'docker', ...probe, ...(during ? { during: condense(during) } : {}) }); } catch { /* a listener never stops the pass */ }
    return probe;
  };
  const asked = (): Promise<DockerProbe> => ask().catch((error: unknown): DockerProbe => ({ ok: false, ms: 0, socket: null, detail: String(error) }));
  let probed: Promise<DockerProbe> | null = null;
  const probeOnce = (): Promise<DockerProbe> => (probed ??= asked().then((probe) => told(probe)));
  const probeNow = (during: string): Promise<DockerProbe> => asked().then((probe) => (probe.ok ? probe : told(probe, during)));
  // Bring-up first, and its result kept OUT of everything below. It runs even
  // when §Verification turns out to be unrunnable here — the whole point is
  // that the two are separate questions, and "the stack came up but nothing
  // could be proved" is a more useful record than either half alone.
  const setup = await runSetup(opts, probeOnce);

  if (!verificationText || !verificationText.trim()) {
    return {
      ok: false, reason: 'the plan states no verification for this phase', ran: [], notRun: [],
      ...(setup ? { setup } : {}),
    };
  }
  if (!commands.length) {
    return {
      ok: false,
      reason: `nothing runnable in this phase's verification (${notRun.length} fragment${notRun.length === 1 ? '' : 's'} left for a human)`,
      ran: [],
      notRun,
      ...(waived.length ? { waived } : {}),
      ...(setup ? { setup } : {}),
    };
  }

  // A lead the PATH cannot resolve would exit 127 — a fact about this MACHINE,
  // not about the work. 15 of 16 observed verify-failed halts were this shape
  // (`rg` a shell function elsewhere, `python` meaning python3), every one
  // predicted at boarding and run anyway. Skipped-with-reason, never failed;
  // PHASE_CONSOLE_VERIFY_NO_SKIP=1 restores the old behaviour for one release.
  const skipped: VerifySkip[] = [];
  let runnable: string[] = commands;
  if (process.env.PHASE_CONSOLE_VERIFY_NO_SKIP !== '1') {
    const missing = unresolvableLeads(
      commands, (opts.env ?? process.env).PATH,
      opts.preflightSkip ?? DEFAULT_PREFLIGHT_SKIP, opts.canExecute);
    if (missing.size) {
      runnable = [];
      for (const command of commands) {
        const lead = resolveLead(command);
        // A command the session proved is not run here at all, so a lead this
        // machine lacks says nothing about it.
        if (lead && missing.has(lead) && !opts.proven?.has(foldCommand(command))) {
          skipped.push({
            command: condense(command),
            lead,
            reason: `\`${lead}\` is not installed on the verification PATH — confirm this check by hand, or fix the PATH`,
          });
        } else runnable.push(command);
      }
    }
  }

  // Announced before anything runs, so the checklist opens with the skips
  // already on it rather than growing them at the end.
  if (skipped.length) opts.onSkip?.(skipped);

  if (!runnable.length && skipped.length) {
    // Everything the plan wrote is unrunnable HERE. Not a verdict — an
    // unanswered question: the skips ride `notRun` so the runner's existing
    // person-park (askHuman) owns it, never a verify-failed halt.
    const leads = [...new Set(skipped.map((s) => s.lead))].join(', ');
    return {
      ok: false,
      reason: `all ${commands.length} command(s) are unrunnable here — leads not on the verification PATH: ${leads}`,
      ran: [],
      notRun: [...notRun, ...skipped.map((s) => ({ text: s.command, reason: s.reason }))],
      ...(waived.length ? { waived } : {}),
      skipped,
      ...(setup ? { setup } : {}),
    };
  }

  const ran: VerifyRun[] = [];
  let failedRun: VerifyRun | null = null;
  // The lines the pass went on past (#422), and every line that produced a row.
  const continuedAt: number[] = [];
  const reached = new Set<number>();
  // The phase tier: a heavy line runs as its selected form, and its row is
  // still the line's own (measured-console phase 15).
  const choices = new Map<string, VerifySelection | VerifyUnselected | undefined>();
  const choiceOf = (command: string) => {
    if (!choices.has(command)) choices.set(command, opts.select?.(command));
    return choices.get(command);
  };
  const runAs = async (command: string, lineOpts: VerifyOptions): Promise<VerifyRun> => {
    // A docker client below the line while the engine does not answer ends it (#470).
    const watch: DockerWatch = { everyMs: opts.dockerSampleMs ?? DOCKER_SAMPLE_MS, probe: () => probeNow(command) };
    const choice = choiceOf(command);
    if (choice?.tier !== 'phase') return runOne(command, lineOpts, 'verify', true, watch);
    const row = await runOne(choice.form, { ...lineOpts, env: { ...(lineOpts.env ?? process.env), ...PHASE_TIER_ENV } }, 'verify', true, watch);
    return {
      ...row, command, tier: 'phase', ranAs: choice.form,
      selected: choice.selected, sample: choice.sample, covered: choice.covered,
    };
  };
  /**
   * A red's place in the pass: true to go on past it; false, and every later
   * line is a cascade skip. A baseline (`cascade: false`) wants every line's
   * own answer instead — and a verdict goes on past a line its caller does not
   * call the phase's own (#422).
   */
  const redGoesOn = (result: VerifyRun, index: number): boolean => {
    failedRun ??= result;
    if (opts.cascade === false) return true;
    let goOn = false;
    try { goOn = opts.continuePast?.(result) === true; } catch { goOn = false; }
    if (goOn) { continuedAt.push(index); return true; }
    for (const rest of runnable.slice(index + 1)) {
      notRun.push({ text: condense(rest), reason: CASCADE_SKIP_REASON });
    }
    return false;
  };
  for (const [index, command] of runnable.entries()) {
    if (opts.signal?.aborted) {
      notRun.push({ text: condense(command), reason: STOPPED_SKIP_REASON });
      continue;
    }
    opts.onStart?.(command, index, runnable.length);
    // Proven by the session at an equivalent tree (control-tower phase 62,
    // #68): the proof is the row, and the command is not paid for twice.
    const proof = opts.proven?.get(foldCommand(command));
    if (proof) {
      const row: VerifyRun = { command, ok: true, code: 0, ms: 0, output: '', proven: proof };
      ran.push(row);
      reached.add(index);
      opts.onDone?.(row, index, runnable.length);
      continue;
    }
    // CI's verdict (steady-console phase 47, #699): a marked line whose check
    // concluded on the phase's head takes it, and never runs here — read now,
    // watched while the line waits for its seat, and read once the seat is in.
    const ci = opts.ci?.(command) ?? null;
    let ciRow = ci ? await ciRead(ci) : null;
    if (!ciRow && opts.gate) {
      if (ci) {
        const cut = new AbortController();
        const watching = watchCi(ci, cut, opts.signal);
        try {
          await opts.gate(command, cut.signal);
        } finally {
          watching.stop();
        }
        ciRow = await watching.landed;
      } else {
        await opts.gate(command);
      }
      if (opts.signal?.aborted) {
        notRun.push({ text: condense(command), reason: STOPPED_SKIP_REASON });
        continue;
      }
    }
    if (!ciRow && ci) ciRow = await ciRead(ci);
    if (ciRow) {
      ran.push(ciRow);
      reached.add(index);
      opts.onDone?.(ciRow, index, runnable.length);
      if (!ciRow.ok && !redGoesOn(ciRow, index)) break;
      continue;
    }
    // Answered while it waited (verify-slowness item 9): not run, and never a
    // row of `ran` — a `notRun` entry with the caller's reason.
    if (opts.skip) {
      const why = await opts.skip(command);
      if (opts.signal?.aborted) {
        notRun.push({ text: condense(command), reason: STOPPED_SKIP_REASON });
        continue;
      }
      if (why) {
        notRun.push({ text: condense(command), reason: why });
        continue;
      }
    }
    const limit = opts.timeoutFor?.(command) ?? opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    // An export that cannot hold what the line names is checked BEFORE the line
    // runs (control-tower phase 106, #191): a sibling the working tree has and
    // a clean checkout does not would make it red by construction.
    // Where THIS line runs (#357, #515): for a docs-only line in a mirror, the
    // docs root's counterpart of its directory; else the verification's cwd.
    // A line that moves never runs in the export, so nothing it lacks counts.
    const at = docsLineDir(command, opts) ?? opts.cwd;
    const lacking = at === opts.cwd && opts.inPlace && opts.inPlace !== opts.cwd
      ? unprovidedSiblings(command, opts.cwd, opts.inPlace) : [];
    const lineOpts: VerifyOptions = at === opts.cwd ? opts : { ...opts, cwd: at, inPlace: at };
    // A negated grep over a path that is not there reads nothing (#311): red,
    // by name, never run.
    const vacuous = lacking.length ? [] : vacuousNegations(command, at);
    // A Docker-backed line — a statement led by a Docker client, or a line the
    // ledgers once found waiting on a dead engine — is probed for, once a pass,
    // and NOT started while the engine does not answer (#470): `DOCKER_DOWN`,
    // in seconds, where it used to run into its clock and then its retry's.
    const backed = !lacking.length && !vacuous.length && (dockerLed(command) || Boolean(opts.dockerBacked?.has(foldCommand(command))));
    const engine = backed ? await probeOnce() : null;
    let result: VerifyRun = engine && !engine.ok
      ? {
        command, ok: false, code: 1, ms: 0, environment: DOCKER_DOWN,
        output: `not run: the Docker engine did not answer its probe${engine.detail ? ` (${engine.detail})` : ''}`,
      }
      : lacking.length
        ? { command, ok: false, code: 1, ms: 0, output: '', environment: siblingWords(lacking, false) }
        : vacuous.length
          ? {
            command, ok: false, code: 2, ms: 0, unreached: vacuous,
            output: `not run: \`!\` over a grep of ${vacuous.join(', ')}, which ${vacuous.length === 1 ? 'does' : 'do'} not exist `
              + `in ${at} — a negated search of nothing passes having read nothing`,
          }
          : await runAs(command, { ...lineOpts, timeoutMs: limit });
    if (at !== opts.cwd) result = { ...result, ranIn: at };
    // A red that never reached a file it names checked nothing (#357): marked,
    // so the verdict never reads it as inherited from the base tree.
    if (!result.ok && !result.unreached) {
      const missing = missingFiles(command, at);
      if (missing.length) result = { ...result, unreached: missing };
    }
    // The machine, not the work (control-tower phase 89): said on the row, and
    // never retried — an unchanged precondition fails the same way twice, and
    // vca's verifier retried exactly that twice without changing anything.
    if (!result.environment) {
      const shown = !result.ok && !result.timedOut && opts.inPlace && opts.inPlace !== opts.cwd
        ? unprovidedSiblings(result.output, opts.cwd, opts.inPlace) : [];
      // A port the output says was in use, and who holds it (N-33) — asked
      // only of a red the clock did not cut and that names no failing test.
      let held: PortHolder | null = null;
      if (!result.ok && !result.timedOut && !result.failures?.length) {
        const since = Date.now() - (result.ms ?? 0);
        for (const port of portsInUse(result.output ?? '')) {
          held = await holderOf(port, since).catch(() => null);
          if (held) break;
        }
      }
      // A gitignored file the run's checkout lacks and the shared checkout
      // holds (steady-console phase 19, #515) — asked only of a red that ran
      // where the verification stands, in a mirror.
      const ignored = !result.ok && !result.timedOut && at === opts.cwd && opts.docsRoot && opts.mirrorRoot
        ? await missingIgnored(result.output ?? '', {
          ranIn: at, docsRoot: opts.docsRoot, mirrorRoot: opts.mirrorRoot,
          ...(opts.inPlace && opts.inPlace !== opts.cwd ? { inPlace: opts.inPlace } : {}),
        }).catch(() => null)
        : null;
      let environment = environmentOf(result, opts.ownPorts, opts.cwd, held, ignored)
        ?? (shown.length ? siblingWords(shown, true) : null);
      // The client's words say the engine is down: believed only while the
      // engine really does not answer (#479) — a suite that prints the words
      // beside a live engine is reporting on the work.
      if (environment === DOCKER_DOWN && (await probeNow(command)).ok) environment = null;
      // A line the clock cut while its client said the engine is down was
      // waiting on the engine: `DOCKER_DOWN`, never `verify-timeout`.
      if (environment) {
        result = { ...result, environment };
        if (environment === DOCKER_DOWN) delete result.timedOut;
      }
    }
    ran.push(result);
    reached.add(index);
    // One recorded retry for a command that ran and exited red. Measured:
    // three spurious full-suite reds in one night, each judged green later —
    // one of them cost a 3h52m park. A 127 is not retried (the missing binary
    // will not appear between attempts), and neither is anything after the
    // abort signal. Both attempts stay on the record; the verdict is the last
    // one's.
    //
    // A command the CLOCK cut is retried too since control-tower phase 83
    // (#95), at twice its limit: a cut proves only "longer than the limit",
    // and the measured cut was a suite at 34 min under the autopilot's own
    // load against a 30-minute clock. It is retried by the console, never by a
    // session, and a second cut is `verify-timeout` — which is not a red.
    // A command that EXITS 124 by itself is a red like any other: the clock's
    // cut is `timedOut`, and the abort signal's is excluded here by name.
    //
    // Never for a BASELINE (control-tower phase 105, #190 ask 1): the retry
    // rescues a flaky VERDICT, whose red re-opens a phase. A baseline's red
    // decides nothing — it names what was red before the phase touched the
    // tree — and its retry was a second full suite (ai-builder-v7 P3's red
    // `task verify:local`, 702 s, run again before its session could board).
    // Its row stands as measured: red once, not retried.
    // A vacuous negation is not retried either: the path will not appear between attempts.
    // Nor a red the caller says the retry cannot change (`retryRed`, #657): the
    // verdict's, for a red its baseline already had.
    // Nor a cut whose survivor still holds a port (steady-console phase 18,
    // #480): the retry would meet `EADDRINUSE` on its own leftover, and a red
    // that only says so is worse than the cut, which names the survivor.
    const portHeld = Boolean(result.timedOut && result.survivors?.some((one) => one.ports.length));
    if (!result.ok && !result.environment && !vacuous.length && !opts.signal?.aborted && opts.purpose !== 'baseline' && !portHeld
      && (result.timedOut || opts.retryRed?.(result) !== false)) {
      // Never past the ceiling — unless the plan's own word already was, and
      // then never below it.
      const again = result.timedOut
        ? Math.min(limit * TIMEOUT_RETRY_FACTOR, Math.max(VERIFY_TIMEOUT_CEILING_MS, limit))
        : limit;
      opts.onRetry?.(command, 2, again);
      const second = await runAs(command, { ...lineOpts, timeoutMs: again });
      const missing = second.ok ? [] : missingFiles(command, at);
      const retried = { ...second, ...(at !== opts.cwd ? { ranIn: at } : {}), ...(missing.length ? { unreached: missing } : {}) };
      ran.push({ ...retried, retry: true });
      // The verdict is the last attempt's — unless the clock cut the retry of
      // a red: the red stands, and the cut stays on the record (#688).
      if (!cutAfterRed({ ...retried, retry: true }, result)) result = retried;
    }
    // After the retry, so the stream reports the outcome the VERDICT is judged
    // on rather than a red that was about to be rescued a second later.
    opts.onDone?.(result, index, runnable.length);
    // Stop at the first red: later commands usually depend on earlier ones, and
    // a wall of cascading failures buries the one that actually matters. A
    // baseline (`cascade: false`) wants every line's own answer instead — and
    // a verdict goes on past a line its caller does not call the phase's own
    // (#422): a red the baseline already had, a line the machine could not
    // run. Stopping there once left `task verify:local` unrun behind an
    // inherited pytest red, and the phase settled done over it.
    if (!result.ok && !redGoesOn(result, index)) break;
  }
  const continued = continuedAt.map((at) => ({ after: condense(runnable[at]!), lines: [...reached].filter((other) => other > at).length }));

  const failed = failedRun;
  // The ONE verdict (control-tower phase 45): `ok` below and the runner's halt
  // are both read off it, so they cannot disagree about a rescued command.
  const verdict = verificationVerdict(ran);
  // Two cut rows of the command — never its retry's own copy counted twice (#688).
  const cutTwice = (row: VerifyRun): boolean => ran.filter((other) => other.command === row.command && other.timedOut).length >= 2;
  // A red whose retry the clock cut says so: the cut could not clear it (#688).
  const cutRetry = (row: VerifyRun): string => {
    const cut = ran.find((other, at) => other.command === row.command && cutAfterRed(other, ran[at - 1]));
    return cut ? `; its retry was cut after ${limitWords(cut.limitMs ?? 0)} — a cut neither confirms nor clears a red, so the red stands` : '';
  };
  // Commands, not attempts: a rescued flake is one green command with two rows.
  const greens = ran.filter((r) => !r.retry).length;
  const provenCount = ran.filter((r) => r.proven).length;
  const provenNote = provenCount ? ` (${provenCount} proven by the session at an equivalent tree)` : '';
  // A verification the abort signal cut off proved nothing about whatever it
  // never ran. `ok: !failed` alone once answered `true, "0 commands green"`
  // over three commands a console shutdown skipped — and the phase settled
  // done on it. A red that DID run keeps its own reason; the stop only ever
  // makes the verdict more honest, never green.
  const stopped = opts.signal?.aborted === true;
  const skipNote = skipped.length
    ? `; ${skipped.length} skipped — unrunnable here (${[...new Set(skipped.map((s) => s.lead))].join(', ')})`
    : '';
  const wentOn = continued.length
    ? `; the pass went on past it — ${continued[0]!.lines} more line${continued[0]!.lines === 1 ? '' : 's'} ran` : '';
  return {
    ok: verdict.ok && !failed && !stopped,
    reason: failed
      ? endingWords(failed, cutTwice(failed)) + cutRetry(failed) + wentOn
      : stopped
        ? `the run was stopped mid-verification — ${ran.length} of ${runnable.length} command(s) ran`
        : `${greens} command${greens === 1 ? '' : 's'} green${provenNote}${skipNote}`
          + verdict.rescued.map((r) => `; \`${condense(r.command)}\` green on retry (first ${
            r.timedOut ? `timed out after ${limitWords(r.limitMs ?? 0)}` : `exited ${r.code}`})`).join(''),
    ran,
    notRun,
    ...(skipped.length ? { skipped } : {}),
    ...(waived.length ? { waived } : {}),
    ...(setup ? { setup } : {}),
    ...(verdict.timedOut.length ? { timedOut: verdict.timedOut.map((row) => row.command) } : {}),
    ...(verdict.unproven.length ? { unproven: verdict.unproven.map((row) => ({ command: row.command, why: row.environment! })) } : {}),
    ...(continued.length ? { continued } : {}),
  };
}

/**
 * Run the phase's `- **Setup:**` preamble, and report ONLY a failure.
 *
 * Returns the first command that did not exit 0, or undefined — which covers
 * both "no Setup declared" and "all of it worked", because neither is
 * something a reader needs told. No retry (the verification's one recorded
 * retry exists to absorb a flaky suite; re-running `docker compose up -d`
 * absorbs nothing), no cascade bookkeeping, and no `notRun` — a fragment of
 * prose in a Setup bullet is simply not run, silently, since nothing here can
 * make the phase red and an unanswerable question about bring-up is not a
 * question worth parking a person on.
 */
async function runSetup(
  opts: VerifyOptions, probeOnce: () => Promise<DockerProbe>,
): Promise<NonNullable<VerifySummary['setup']> | undefined> {
  if (!opts.setupText?.trim()) return undefined;
  const { commands } = extractCommands(opts.setupText, 'setup', opts.approvals);
  // A count is not a clock: eight commands at the verification timeout is four
  // hours of preamble nothing will ever mark red. Bring-up that has not
  // returned in ten minutes is not going to.
  const bounded = { ...opts, timeoutMs: Math.min(opts.timeoutMs ?? SETUP_TIMEOUT_MS, SETUP_TIMEOUT_MS) };
  const listed = commands.slice(0, MAX_SETUP_COMMANDS);
  for (const [index, command] of listed.entries()) {
    if (opts.signal?.aborted) return undefined;
    opts.onSetupStart?.(command, index, listed.length);
    // `docker compose up -d` with the engine down hung to this clock, ten
    // minutes a boarding (#470): probed for, once a pass, and not started.
    if (dockerLed(command)) {
      const engine = await probeOnce();
      if (!engine.ok) {
        return { ok: false, command: condense(command), output: `not run: the Docker engine did not answer its probe${engine.detail ? ` (${engine.detail})` : ''}`, environment: DOCKER_DOWN };
      }
    }
    const result = await runOne(command, bounded, 'setup');
    if (!result.ok) {
      return { ok: false, command: condense(command), output: result.output, ...(dockerDownError(result) ? { environment: DOCKER_DOWN } : {}) };
    }
  }
  return undefined;
}

/**
 * Directories a verification's PATH must be able to see.
 *
 * Under launchd the plist bakes the PATH of whatever shell ran the installer,
 * and a thin one turns a green suite into `"python": executable file not found`
 * at 3 a.m. — a halt that blames the code when only the environment failed
 * (that exact halt stopped a real run). APPENDED, never prepended: the existing
 * PATH keeps deciding which toolchain wins, and only otherwise-invisible
 * binaries are rescued — a line's own `bash` included, because a repository's
 * scripts may need bash 4 or later. The one exception is the shell the console
 * itself wraps each line in (`bash -c`, `runOne`): that is the vetted bash by
 * absolute path (`vetted-bash.ts`, steady-console phase 2, #509), because a
 * libintl-linked bash found first on a unit's PATH died in its locale restore,
 * and the wrapper is the console's choice, not the line's. The amendment is
 * logged once per process so the plist defect stays visible instead of papered
 * over — the durable fix is starting the console from a shell with a full PATH.
 */
const STANDARD_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
let pathAmendWarned = false;

export function hardenedPath(path: string | undefined): { path: string; added: string[] } {
  const current = (path ?? '').split(':').filter(Boolean);
  const have = new Set(current);
  const added = STANDARD_DIRS.filter((dir) => !have.has(dir) && existsSync(dir));
  return { path: [...current, ...added].join(':'), added };
}

/** One command's whole output, written as it arrives (`runOne`). */
type VerifyLog = {
  path: string;
  write: (chunk: string) => void;
  /** Flush and close; resolves whether or not the file could be written. */
  close: () => Promise<void>;
  /** The file could not be written — it names nothing. */
  broken: () => boolean;
  /** Delete it — a green line's log, or one with nothing in it. */
  discard: () => void;
};

let verifyLogSeq = 0;
let verifyLogSweptAt = 0;

/** Sweep the logs older than `VERIFY_LOG_KEEP_MS`, at most once an hour per process. */
function sweepVerifyLogs(dir: string): void {
  const now = Date.now();
  if (now - verifyLogSweptAt < VERIFY_LOG_SWEEP_MS) return;
  verifyLogSweptAt = now;
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!name.endsWith('.log')) continue;
    const path = join(dir, name);
    try { if (now - statSync(path).mtimeMs > VERIFY_LOG_KEEP_MS) unlinkSync(path); } catch { /* raced, or not ours */ }
  }
}

/**
 * The file one command's whole output streams into, or null when the
 * directory cannot be made. Mode 0600 under a 0700 directory: a suite's
 * output can carry whatever the suite printed.
 */
function openVerifyLog(): VerifyLog | null {
  const dir = verifyLogDir();
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { return null; }
  // On a shared temp directory another user could have made the name first,
  // or made it a link: the directory must be a real one, this user's, closed
  // to everyone else — else no log is kept (the tail alone reaches the session).
  try {
    const held = lstatSync(dir);
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    if (!held.isDirectory() || held.isSymbolicLink() || (uid !== null && held.uid !== uid) || (held.mode & 0o077) !== 0) return null;
  } catch { return null; }
  sweepVerifyLogs(dir);
  verifyLogSeq += 1;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const path = join(dir, `${stamp}-${process.pid}-${verifyLogSeq}.log`);
  let broken = false;
  let written = 0;
  // `wx`: created here or not at all — never a file (or a link) somebody left at the name.
  const stream = createWriteStream(path, { mode: 0o600, flags: 'wx' });
  stream.on('error', () => { broken = true; });
  return {
    path,
    write: (chunk) => {
      if (broken || written > VERIFY_LOG_MAX) return;
      written += chunk.length;
      stream.write(written > VERIFY_LOG_MAX ? `${chunk}\n[the log stops here — past ${VERIFY_LOG_MAX} characters]\n` : chunk);
    },
    close: () => new Promise((done) => {
      if (stream.closed || stream.destroyed) { done(); return; }
      stream.end(() => done());
      stream.once('error', () => done());
    }),
    broken: () => broken,
    discard: () => { try { unlinkSync(path); } catch { /* never written */ } },
  };
}

/**
 * A red line's output as a session is shown it: the end of it, then the line
 * that names the whole log — `KEEP_OUTPUT` characters at most, the note
 * included. Without a log it is the tail alone, as before.
 */
export function boundedOutput(text: string, logPath?: string | null, total?: number): string {
  if (!logPath) return text.slice(-KEEP_OUTPUT);
  const note = `[the whole output${total != null ? ` (${total} characters)` : ''}: ${logPath}]`;
  const room = Math.max(0, KEEP_OUTPUT - note.length - 1);
  const tail = room > 0 ? text.slice(-room) : '';
  return (tail ? `${tail}\n${note}` : note).slice(-KEEP_OUTPUT);
}

/** Where `nice` lives on every machine this console runs on (macOS and Linux alike). */
const NICE_BIN = '/usr/bin/nice';

/**
 * The environment every §Verification and `Setup:` command runs under — built
 * in ONE place, because the baseline's reuse key digests exactly this
 * (`verifyEnvDigest`), and a digest of a different environment from the one
 * the commands get would vouch for runs it never saw.
 *
 * The SESSION's environment, made non-interactive by the specific switches —
 * `NO_COLOR`, `TERM=dumb`, and a stdin that is closed (`runOne`'s `'ignore'`):
 * nothing can wait on a prompt, and nothing is told it is somewhere else. It
 * used to add `CI=1` as well (control-tower phase 106, #195), and suites read
 * `CI` as "this is the CI infrastructure": app-backend's preview-store tests
 * skip on a laptop whose Redis wants a password and ERROR under `CI`, so a line
 * green in the session's shell was red every time the console ran it. A `CI`
 * the console itself inherited still passes through untouched — whoever
 * started it with one meant it.
 */
function commandEnv(env: NodeJS.ProcessEnv | undefined): { env: NodeJS.ProcessEnv; added: string[] } {
  // `LANG=C` when the session's environment names no locale (#509), its PATH
  // untouched here — `hardenedPath` below only ever appends.
  const base = withVettedShell({ ...(env ?? process.env) });
  const hardened = hardenedPath(base.PATH);
  return { env: { ...base, PATH: hardened.path, NO_COLOR: '1', TERM: 'dumb' }, added: hardened.added };
}

/**
 * The suite ledger (measured-console phase 7, the audit's C6): every
 * §Verification line that runs `node --test` is run with the ledger reporter in
 * its `NODE_OPTIONS`, so a test file that stops part way — `node --test` reads
 * that as green — turns the line red, naming the file (`suite gap: …`). Through
 * the environment, never by rewriting the line: the line a plan wrote is the
 * line that runs, and the proof ledger keys on its text. A line that names its
 * own `--test-reporter` chose its reporters and is left alone (`npm test`
 * carries the ledger in its own script); so is a console whose copy has no
 * reporter file.
 */
export const SUITE_LEDGER_REPORTER = join(VIEWER_DIR, 'server', 'runner', 'suite-ledger.mjs');
const NODE_TEST_LINE = /(?:^|[\s;&|(])node\s(?:[^;&|]*\s)?--test(?=\s|$)/;

/**
 * Where the ledger a node test line writes goes: a directory `mkdtemp` made for
 * this console process (mode 0700, a name nobody could predict), made on first
 * use. The file is diagnostics — the reporter's verdict is the line's exit code.
 */
let ledgerDir: string | null = null;
function ledgerFile(): string {
  ledgerDir ??= mkdtempSync(join(tmpdir(), 'phase-console-verify-ledger-'));
  return join(ledgerDir, 'ledger.tsv');
}

/** Whether a command runs `node --test` without reporters of its own. */
export function ledgerApplies(command: string): boolean {
  return NODE_TEST_LINE.test(command) && !/--test-reporter/.test(command);
}

/**
 * The `NODE_OPTIONS` a node test line runs under: the session's own, then the
 * spec reporter on stdout (naming any reporter replaces the default) and the
 * ledger into `destination`.
 */
export function ledgerNodeOptions(existing: string | undefined, destination: string, reporter = SUITE_LEDGER_REPORTER): string {
  const quote = (value: string): string => `"${value.replace(/(["\\])/g, '\\$1')}"`;
  return [
    existing?.trim() ?? '',
    '--test-reporter=spec', '--test-reporter-destination=stdout',
    `--test-reporter=${quote(reporter)}`, `--test-reporter-destination=${quote(destination)}`,
  ].filter(Boolean).join(' ');
}

/**
 * The variables of that environment a measurement depends on — what moves the
 * digest. Not the whole environment: a console's own variables (`PE_*`, a
 * session id, a trace parent) change with every start and no command reads
 * them, and a digest over them would never match twice.
 */
export const ENV_DIGEST_KEYS: readonly string[] = [
  'PATH', 'CI', 'TERM', 'NO_COLOR', 'NODE_OPTIONS', 'NODE_ENV', 'LANG', 'LC_ALL', 'TZ', 'SHELL', 'HOME',
];

/**
 * A `Setup:` command that starts a service a §Verification line may reach
 * (steady-console phase 20, #697): a container (`docker compose up`, `docker
 * run`), a system service (`brew services start`, `systemctl start`), a
 * server by name (`redis-server`, `postgres`, `pg_ctl … start`), a task
 * runner's `up`/`start`/`serve`/`services` target, or anything sent to the
 * background (`nohup`, a trailing `&`). An install, a build or a `sleep` is not
 * one — what it changes, the tree and the lock file already say.
 */
const SERVICE_STARTS: readonly RegExp[] = [
  /\b(?:docker|podman)(?:-compose|\s+compose)?\s+(?:[^;&|]*\s)?(?:up|run|start|restart)\b/,
  /\b(?:brew\s+services|systemctl|launchctl|service\s+\S+)\s+(?:start|restart|load|bootstrap|kickstart)\b/,
  /\bpg_ctl(?:cluster)?\b[^;&|]*\bstart\b/,
  /\b(?:redis-server|mongod|mysqld|postgres|nginx|caddy|supervisord|minio|localstack|memcached|rabbitmq-server)\b/,
  /\b(?:task|make|just)\s+(?:[^;&|\s]*[:._-])?(?:up|start|serve|services|infra)\b/,
  /(?:^|[;&|]\s*|\s)nohup\s/,
  /(?:^|[^&])&\s*$/,
];

export function startsService(command: string): boolean {
  const folded = foldCommand(command);
  return SERVICE_STARTS.some((pattern) => pattern.test(folded));
}

/**
 * The environment half of a baseline's reuse key (control-tower phase 105,
 * #190 ask 3): a measurement stands in for another only when both ran under
 * the same environment — the machine (platform, architecture, the console's
 * Node), the variables in `ENV_DIGEST_KEYS` as the commands receive them, and
 * the `Setup:` preamble that brought the stack up. Sixteen hex characters.
 */
export function verifyEnvDigest(opts: {
  env?: NodeJS.ProcessEnv; setupText?: string;
  /**
   * Which of the `Setup:` commands are part of the key (steady-console phase
   * 20, #697): `all` (the default), `services` — only those that start a
   * service a line may reach (`startsService`), or `none` — for a full-suite
   * verb that brings up its own services (`selfServicedSuite`). A phase's
   * install line says nothing about what a suite measures, and two phases
   * whose Setup differed only there measured one tree twice.
   */
  setup?: 'all' | 'services' | 'none';
}): string {
  const { env } = commandEnv(opts.env);
  const which = opts.setup ?? 'all';
  const named = which !== 'none' && opts.setupText?.trim() ? extractCommands(opts.setupText, 'setup').commands : [];
  const setup = (which === 'services' ? named.filter(startsService) : named).map(foldCommand);
  const facts = {
    platform: process.platform, arch: process.arch, node: process.version,
    env: Object.fromEntries(ENV_DIGEST_KEYS.map((key) => [key, env[key] ?? null])),
    setup,
  };
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex').slice(0, 16);
}

/**
 * One §Verification command, in a process group of its own.
 *
 * `execFile`'s own `timeout` sends SIGTERM to the `bash` it spawned and to
 * nothing else. Every command this codebase expects in a §Verification —
 * `npm test`, `docker compose run … pytest`, a `task` target — does its actual
 * work in CHILDREN of that bash, so a timeout killed the shell and left the
 * test runner, the containers and their sockets behind: the run recorded a
 * clean 124 and the machine kept the work. This was the one child-spawning
 * path in `server/` that `signals.ts` did not cover.
 *
 * So: `detached: true` makes the child a process-group leader, and the timeout
 * goes through `killLadder`, which wakes the group (a stopped process queues
 * SIGTERM and never runs its handler), addresses `-pid` so everything the
 * command started goes with it, and keeps a SIGKILL backstop. `how` records
 * which rung it took, because a 124 that does not say whether the children
 * were reaped is a 124 nobody can act on.
 */
/**
 * A cut line's process tree, read ONCE before the first signal (steady-console
 * phase 18, #480): its descendants by parent pid. Measured: a cut §Verification
 * line's Playwright `webServer` had called `setsid`, so it sat in a process
 * group of its own; the ladder signalled the line's group, the server kept its
 * port, and the retry met `EADDRINUSE` on it. Now every process group among the
 * descendants is handed to the ladder (`also`), and whatever is left after it
 * is NAMED, with the ports it still holds.
 *
 * The one read before the signal is the process table and nothing else: a
 * stop is a person's, and every millisecond before its first signal is a
 * millisecond the command outlives it (measured: an `lsof` there, slow under
 * load, let a stopped phase's baseline outlive its stop by seconds). The
 * listeners are asked after the ladder, and only when something survived it.
 */
type CutTree = { leader: number; rows: ProcessRow[] };

/** A zombie has exited and holds nothing; `ps` prints it `<defunct>`. */
const DEFUNCT = /<defunct>/;

async function cutTreeOf(leader: number): Promise<CutTree | null> {
  const table = await processTable().catch(() => null);
  if (!table) return null;
  return { leader, rows: descendantsOf(table, leader).filter((row) => !DEFUNCT.test(row.command)) };
}

/** Every process group among a tree's descendants but the leader's own — the ladder's `also`. */
function groupsOf(tree: CutTree): number[] {
  return [...new Set(tree.rows.map((row) => row.pgid))].filter((pgid) => pgid > 1 && pgid !== tree.leader);
}

/**
 * When a running line's listening ports are first sampled, and how often after
 * (steady-console phase 20, #428): once it is up — a process a moment old
 * listens on nothing yet — then every 30 s.
 */
export const PORT_SAMPLE_FIRST_MS = 1_000;
export const PORT_SAMPLE_EVERY_MS = 30_000;

/**
 * The lowest port a kernel hands out for `listen(0)` on Linux (32768–60999)
 * and macOS (49152–65535). A port at or above it is a test server's own pick,
 * which no other run will ask for, so a line's sample keeps only the ports
 * below it: the fixed ones a session's run of the same line binds too (#428).
 */
export const EPHEMERAL_PORT_FLOOR = 32_768;

/** How long the survivors' read gives a SIGKILL to land, and how often it looks. */
const SURVIVOR_SETTLE_MS = 1_000;
const SURVIVOR_POLL_MS = 250;

/**
 * What a cut tree left alive after the ladder (#480): a recorded descendant
 * still there — the same pid AND the same start time, so a recycled pid is
 * nobody's survivor — with its pid, its command line and the ports it still
 * listens on (asked only once something survived).
 */
async function survivorsOf(tree: CutTree, line: string): Promise<VerifySurvivor[]> {
  for (let waited = 0; ; waited += SURVIVOR_POLL_MS) {
    const table = await processTable().catch(() => null);
    if (!table) return [];
    const alive = tree.rows.flatMap((row) => {
      const still = table.find((other) => other.pid === row.pid && other.startedMs === row.startedMs && !DEFUNCT.test(other.command));
      return still ? [{ pid: row.pid, command: still.command }] : [];
    });
    if (!alive.length) return [];
    if (waited >= SURVIVOR_SETTLE_MS) {
      const after = (await listeners().catch(() => null)) ?? [];
      const found = alive.map((one) => ({
        ...one,
        ports: [...new Set(after.filter((entry) => entry.pid === one.pid).map((entry) => entry.port))].sort((a, b) => a - b),
      }));
      // Remembered, so a later line red on a survivor's port names who left it (N-33).
      for (const one of found) noteSurvivor(one.pid, table.find((row) => row.pid === one.pid)?.startedMs ?? null, condense(line));
      return found;
    }
    await new Promise<void>((done) => { setTimeout(done, SURVIVOR_POLL_MS); });
  }
}

/** A survivor as a sentence's clause: `4242 node dev-server.js on port 3101`. */
export function survivorWords(survivor: VerifySurvivor): string {
  const ports = survivor.ports.length ? ` on port${survivor.ports.length === 1 ? '' : 's'} ${survivor.ports.join(', ')}` : '';
  return `${survivor.pid} ${condense(survivor.command).slice(0, 120)}${ports}`;
}

function runOne(
  command: string, opts: VerifyOptions, stage: 'setup' | 'verify' = 'verify', keepLog = true, watch?: DockerWatch,
): Promise<VerifyRun> {
  const started = Date.now();
  const { env, added } = commandEnv(opts.env);
  if (ledgerApplies(command) && existsSync(SUITE_LEDGER_REPORTER)) {
    env.NODE_OPTIONS = ledgerNodeOptions(env.NODE_OPTIONS, ledgerFile());
  }
  if (added.length && !pathAmendWarned) {
    pathAmendWarned = true;
    log.warn('verify.path-amended', { added });
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let bytes = 0;
    // `docker`: a docker client sat below the line while the engine did not answer (#470).
    let cut: 'timeout' | 'abort' | 'docker' | null = null;
    let how: LadderEnding | undefined;
    let settled = false;
    // What the output names as failing, read off the WHOLE stream — the tail
    // kept below is 8 KB, and a suite prints its first failure long before its
    // last line (#103). One scanner per stream, so a line split across chunks
    // is never spliced to the other stream's.
    const failingOut = new FailureScanner();
    const failingErr = new FailureScanner();
    // And the whole stream, to a file (measured-console phase 6): what a
    // session is shown is a bounded tail, so the rest must be somewhere it can
    // read. Kept only for a red line; a green line's log is deleted.
    const sink = keepLog ? openVerifyLog() : null;

    // A niced command (a baseline beside a working session, control-tower
    // phase 105) starts under `nice` itself, which execs the shell in place:
    // the same pid, and every process the command forks inherits the priority
    // from its first instruction — no window in which it ran at full speed.
    const niced = opts.nice && existsSync(NICE_BIN) ? [NICE_BIN, '-n', String(opts.nice)] : [];
    // The wrapper is the vetted bash by path (#509, N-53); what the line itself
    // names is found through its own PATH, as the session would find it.
    const argv = [...niced, vettedBash(), '-c', command];
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: opts.cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    if (child.pid) {
      try { opts.onChild?.(child.pid, command, stage); } catch { /* a listener never stops the command */ }
    }

    // The ports the line's tree listens on (steady-console phase 20, #428):
    // sampled once it is up and every 30 s — `listeners()` ∩ the leader's
    // descendants, below `EPHEMERAL_PORT_FLOOR`. Beside the line, never on a cut's path: nothing waits for a
    // sample, and none starts once the line is cut or settled.
    const ports = new Set<number>();
    const portSample = stage === 'verify' && opts.portSample !== false && child.pid != null
      ? { firstMs: opts.portSample?.firstMs ?? PORT_SAMPLE_FIRST_MS, everyMs: opts.portSample?.everyMs ?? PORT_SAMPLE_EVERY_MS }
      : null;
    let portSampling = false;
    let portTimer: NodeJS.Timeout | null = null;
    const samplePorts = async (): Promise<void> => {
      if (settled || cut || ending || portSampling || child.pid == null) return;
      portSampling = true;
      try {
        const table = await processTable().catch(() => null);
        if (!table || settled || cut) return;
        const tree = new Set([child.pid, ...descendantsOf(table, child.pid).map((row) => row.pid)]);
        const heard = await listeners().catch(() => null);
        for (const entry of heard ?? []) if (tree.has(entry.pid) && entry.port < EPHEMERAL_PORT_FLOOR) ports.add(entry.port);
      } finally {
        portSampling = false;
      }
    };
    if (portSample) {
      const tick = (): void => {
        void samplePorts();
        portTimer = setTimeout(tick, portSample.everyMs);
        portTimer.unref?.();
      };
      portTimer = setTimeout(tick, portSample.firstMs);
      portTimer.unref?.();
    }

    // `execFile`'s maxBuffer, kept by hand: stop ACCUMULATING past the cap
    // rather than killing the command over it. Only the tail is ever reported,
    // so a chatty suite that would have blown the buffer now simply has its
    // middle dropped instead of being reported as a failure it was not.
    const take = (chunk: string, into: 'out' | 'err'): void => {
      (into === 'out' ? failingOut : failingErr).push(chunk);
      sink?.write(chunk);
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT) {
        const keep = chunk.slice(-KEEP_OUTPUT);
        if (into === 'out') out = (out + keep).slice(-KEEP_OUTPUT);
        else err = (err + keep).slice(-KEEP_OUTPUT);
        return;
      }
      if (into === 'out') out += chunk; else err += chunk;
    };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => take(chunk, 'out'));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => take(chunk, 'err'));

    // Held so `finish` can WAIT for it. The bash exits the moment it takes
    // SIGTERM, so `close` fires long before the ladder has finished with the
    // rest of the group — resolving then would report a result whose `how` was
    // still undefined and, worse, would claim the command was cleaned up while
    // its grandchildren were still being chased.
    let ending: Promise<void> | null = null;
    // The group, not the pid — and the GROUP is what the ladder now asks about
    // too (control-tower phase 106, #168), so a group whose leader is gone is
    // still reached. No interrupt first: a `bash -c` has no turn to close, so
    // SIGINT would buy the command nothing but a delay.
    const ladder = (): Promise<void> => {
      if (ending || child.pid == null) return ending ?? Promise.resolve();
      ending = killLadder(child.pid, { killAfterMs: KILL_GRACE_MS, interrupt: false }).then((verdict) => {
        how = verdict;
      }, () => { /* the process vanished mid-ladder; `how` stays unset */ });
      return ending;
    };
    // A CUT — the clock, the abort, the engine — reads the tree once before
    // its first signal (#480), hands the ladder every process group among the
    // leader's descendants, and names what is left after it.
    let survivors: VerifySurvivor[] = [];
    const cutTree = (): Promise<void> => {
      if (ending || child.pid == null) return ending ?? Promise.resolve();
      const leader = child.pid;
      ending = (async () => {
        const tree = await cutTreeOf(leader);
        const also = tree ? groupsOf(tree) : [];
        try {
          how = await killLadder(leader, { killAfterMs: KILL_GRACE_MS, interrupt: false, ...(also.length ? { also } : {}) });
        } catch { /* the process vanished mid-ladder; `how` stays unset */ }
        if (tree?.rows.length) survivors = await survivorsOf(tree, command).catch(() => []);
      })();
      return ending;
    };

    // The leader's own exit, from `exit` — the code the line is judged on even
    // when something it left behind keeps its streams open (#168).
    let leaderCode: number | null = null;
    let stragglers: { pid: number; comm?: string }[] = [];
    let heldOutside = false;
    // After the ladder the streams get a moment to reach EOF; past it they are
    // let go, because what still holds them LEFT the group (a detached child,
    // a `setsid`) and no signal of ours reaches it. No line outlives its clock
    // plus the ladder plus this.
    const letGo = (): void => {
      const release = setTimeout(() => {
        if (settled) return;
        heldOutside = true;
        child.stdout?.destroy();
        child.stderr?.destroy();
        void finish(leaderCode ?? 1);
      }, STREAM_RELEASE_MS);
      release.unref?.();
    };
    // The leader exited and the streams are still open: name what is left in
    // its group, stop it, and settle on the leader's code.
    let reaping: Promise<void> | null = null;
    const reap = (): Promise<void> => {
      reaping ??= (async () => {
        if (settled || child.pid == null) return;
        const left = await groupMembers(child.pid).catch(() => []);
        // The streams closed while the group was being listed: the line ended
        // by itself, and nothing of it is a straggler.
        if (settled) return;
        stragglers = left;
        await ladder();
        if (!settled) letGo();
      })();
      return reaping;
    };

    const end = (reason: 'timeout' | 'abort' | 'docker'): void => {
      if (settled || cut) return;
      // The leader exited BEFORE the clock: its code stands and what is left is
      // a straggler's, never a cut — tamagui P4's sweep had passed (#168).
      if (reason !== 'abort' && leaderCode !== null) { void reap(); return; }
      cut = reason;
      if (child.pid == null) return;
      void cutTree().then(() => { if (!settled) letGo(); });
    };

    const timer = setTimeout(() => { end('timeout'); }, timeoutMs);
    timer.unref?.();
    // A line that hides its Docker call (`task verify:local`) is judged by fact
    // while it runs (#470): its process group is listed every `everyMs`, and a
    // docker client alive in two samples running, while the engine does not
    // answer a probe, ends the line as `DOCKER_DOWN` — in about a minute, not
    // at its clock, and never retried. Never by the engine's state alone: a
    // hung line with no client below it is still cut at its limit.
    let clients = new Set<number>();
    let sampling = false;
    const sampler = watch && child.pid ? setInterval(() => {
      if (settled || cut || sampling || child.pid == null) return;
      sampling = true;
      void (async () => {
        try {
          const members = await groupMembers(child.pid!).catch(() => []);
          const now = new Set(members.filter((member) => DOCKER_CLIENTS.has(member.comm ?? '')).map((member) => member.pid));
          const stayed = [...now].some((pid) => clients.has(pid));
          clients = now;
          if (stayed && !settled && !cut && !(await watch.probe()).ok) end('docker');
        } finally {
          sampling = false;
        }
      })();
    }, watch.everyMs) : null;
    sampler?.unref?.();
    const onAbort = (): void => { end('abort'); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    let drain: NodeJS.Timeout | null = null;
    child.on('exit', (code, signal) => {
      leaderCode = typeof code === 'number' ? code : signal ? 128 + (osConstants.signals[signal] ?? 0) : 1;
      if (settled || cut) return;
      drain = setTimeout(() => { void reap(); }, LEADER_DRAIN_GRACE_MS);
      drain.unref?.();
    });

    const finish = async (code: number): Promise<void> => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (sampler) clearInterval(sampler);
      if (portTimer) clearTimeout(portTimer);
      if (drain) clearTimeout(drain);
      if (ending) await ending;
      opts.signal?.removeEventListener('abort', onAbort);
      const killed = cut !== null || Boolean(opts.signal?.aborted);
      const notes = [
        ...(stragglers.length ? [`[left ${stragglers.length} process${stragglers.length === 1 ? '' : 'es'} in its group after it exited `
          + `(${stragglers.map((entry) => `${entry.pid}${entry.comm ? ` ${entry.comm}` : ''}`).join(', ')}) — stopped]`] : []),
        ...(heldOutside ? ['[a process outside its group still held its output when it ended — let go, not waited on]'] : []),
        ...(survivors.length ? [`[left ${survivors.length} process${survivors.length === 1 ? '' : 'es'} alive after its cut: `
          + `${survivors.map(survivorWords).join('; ')}]`] : []),
      ];
      const output = [`${out}${err}`.trim(), ...notes].filter(Boolean).join('\n');
      const failures = [...new Set([...failingOut.end(), ...failingErr.end()])].slice(0, FAILURE_CAP);
      if (stragglers.length) log.warn('verify.stragglers', { command: condense(command), pids: stragglers.map((entry) => entry.pid) });
      if (survivors.length) {
        log.warn('verify.survivors', {
          command: condense(command),
          survivors: survivors.map((one) => ({ pid: one.pid, command: one.command.slice(0, 200), ports: one.ports })),
        });
      }
      const ok = !killed && code === 0;
      // The log stays only where it says something a session needs: a red
      // line with output. Everything else is deleted before the result exists.
      let logPath: string | null = null;
      if (sink) {
        await sink.close();
        if (!ok && output && bytes > 0 && !sink.broken()) logPath = sink.path;
        else sink.discard();
      }
      resolve({
        command,
        // A killed command proves nothing — report it red, but say why.
        ok,
        code: killed ? 124 : code,
        ms: Date.now() - started,
        output: boundedOutput(killed
          ? `${cut === 'docker' ? '[ended: a docker client waited on an engine that does not answer]' : '[timed out or cancelled]'}\n${output}`
          : output, logPath, bytes),
        ...(how && killed ? { how } : {}),
        // The CLOCK cut it — not the abort signal, and not an exit 124 of its
        // own (control-tower phase 83, #95). Only this is `verify-timeout`.
        ...(cut === 'timeout' && !opts.signal?.aborted ? { timedOut: true } : {}),
        ...(cut === 'docker' && !opts.signal?.aborted ? { environment: DOCKER_DOWN } : {}),
        limitMs: timeoutMs,
        ...(failures.length ? { failures } : {}),
        ...(stragglers.length ? { stragglers } : {}),
        ...(survivors.length ? { survivors } : {}),
        ...(ports.size ? { ports: [...ports].sort((a, b) => a - b) } : {}),
      });
    };

    // `close`, not `exit`, for the OUTPUT: the streams must be drained before
    // it is read, or a fast-failing command reports an empty log. The CODE is
    // the leader's, from `exit`, whenever it came first.
    child.on('close', (code) => { void finish(leaderCode ?? (typeof code === 'number' ? code : 1)); });
    child.on('error', () => { void finish(1); });
  });
}

/**
 * Run ONE command under the same read-only policy a phase's §Verification gets,
 * or say why it will not be run — the single-command door for callers that hold
 * a command but no plan.
 *
 * Its whole reason for existing is that `refuse()` and `runOne()` are both
 * module-private and must STAY paired: an exported runner without the policy
 * would be a second way to execute a string this file exists to judge, and the
 * one caller outside it (`watch-refs.ts`'s `cmd:` scheme) is running a string a
 * SESSION wrote, on a timer, unattended. So the two are one function and there
 * is no way to reach the second without the first.
 *
 * `refused` is a verdict and not a failure: the policy has judged this command
 * and will judge it identically for ever, which is why the watch scheduler
 * retires a refused ref rather than re-asking it every five minutes.
 */
export async function runSingleCommand(
  command: string, opts: VerifyOptions,
): Promise<{ refused?: string; ok: boolean; code?: number; detail?: string; ms?: number; timedOut?: true; limitMs?: number }> {
  const refused = judgeCommand(command);
  if (refused) return { ok: false, refused };
  // No log: a watch ref re-runs on a timer, and its detail is 400 characters.
  const run = await runOne(command, opts, 'verify', false);
  return {
    ok: run.ok,
    code: run.code,
    ms: run.ms,
    // Its clock cut it — not a red (steady-console phase 18, #442) — and the
    // limit it ran under, so the caller can say which.
    ...(run.timedOut ? { timedOut: true as const } : {}),
    limitMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    // The tail, condensed: this rides a journal line and a resume brief, not a
    // log pane. A whole suite's output in an errand is an errand nobody reads.
    detail: `exit ${run.code}${run.output ? ` — ${condense(run.output.slice(-400))}` : ''}`,
  };
}

/** One read of CI's verdict for a line — a failed read is no verdict, never a red. */
async function ciRead(ci: { read: () => Promise<VerifyRun | null> }): Promise<VerifyRun | null> {
  try { return await ci.read(); } catch { return null; }
}

/**
 * Watch CI's verdict while a line waits for its seat (steady-console phase 47,
 * #699): every `everyMs`, until a verdict lands — then `cut` aborts the seat
 * wait — or `stop()` (the seat came first) or the pass's signal ends it.
 * `landed` answers the verdict, or null.
 */
function watchCi(
  ci: { read: () => Promise<VerifyRun | null>; everyMs: number }, cut: AbortController, signal?: AbortSignal,
): { landed: Promise<VerifyRun | null>; stop: () => void } {
  let stopped = false;
  let wake: (() => void) | null = null;
  // Settled by the verdict, or by `stop()` at once — never left waiting on a
  // read still in flight when the seat came first.
  let settle!: (row: VerifyRun | null) => void;
  const landed = new Promise<VerifyRun | null>((resolve) => { settle = resolve; });
  const stop = (): void => { stopped = true; wake?.(); settle(null); };
  void (async (): Promise<void> => {
    while (!stopped && !signal?.aborted) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(10, ci.everyMs));
        wake = () => { clearTimeout(timer); resolve(); };
      });
      if (stopped || signal?.aborted) break;
      const row = await ciRead(ci);
      if (row && !stopped) {
        settle(row);
        cut.abort();
        return;
      }
    }
    settle(null);
  })();
  return { landed, stop };
}

/**
 * The policy's verdict on ONE command without running it — why it would be
 * refused, or null. `runSingleCommand` runs only what this passes, and the
 * ingest probe asks it at declaration (control-tower phase 88, #125), so a
 * `cmd:` ref the console would never run is refused while the session that
 * wrote it can still fix it, whether or not `watchCmdRefs` is on.
 */
export function judgeCommand(command: string): string | null {
  const verdict = refuse(command);
  // `PREAMBLE` is a SENTINEL, not a sentence — a NUL-prefixed marker the plan
  // path (`:277`) consumes by skipping the line entirely. This caller has
  // nowhere to skip to: a watch ref that is pure preamble (`cmd:"export FOO=1"`
  // — note `cd /tmp` is NOT one, it is an allowed command that exits 0 and so
  // lands instantly) can never exit 0 in a way that means anything, so it
  // is a refusal — but it must be a refusal in words, or `\u0000preamble`
  // reaches a journal line and an operator errand verbatim.
  if (verdict === PREAMBLE) return 'sets something up and then runs nothing — there is no result to wait for';
  return verdict ? verdict.reason : null;
}
