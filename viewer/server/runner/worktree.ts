/**
 * Worktree-per-phase — the one module in `viewer/server` allowed to mutate a
 * repository.
 *
 * ## Why this file is special, and why it is only this file
 *
 * The console's standing invariant is that it never publishes and never
 * rewrites a repository: `test/never-push.test.ts` scans every argument list
 * under `viewer/server` and fails on `push`, `merge`, `checkout`, `reset` and
 * their relatives. That gate deliberately left `worktree` off its ban list with
 * a note pointing here — a linked checkout is not a publication — but `merge`
 * was on it, and merge-back is half of what this feature is.
 *
 * So the exemption is a FILE, not a widened list. Everything below runs from
 * `worktree.ts` and nowhere else; the gate now asserts both halves (only this
 * file may use the mutating verbs, and this file may use only these verbs).
 * The remote-talking verbs — `push`, `fetch`, `pull`, `remote`, `clone` — stay
 * banned here exactly as they are banned everywhere else. The console still
 * does not publish; it only builds and folds together trees that it created
 * itself, under its own worktree root (`worktreeHome` below).
 *
 * ## The layout
 *
 *     <home>/<runId>/            `home` is `worktreeHome()`: by default
 *                                `<root>/.worktrees/runs/<slug>` INSIDE the
 *                                instance root, or the older
 *                                `<stateDir>/worktrees` (`worktreeRoot: state`)
 *         integration/     the run branch itself (`pe/<slug>`)
 *         p7/              lane for phase 7, branch `pe/<slug>-p7`
 *         p11/             lane for phase 11, branch `pe/<slug>-p11`
 *
 * The hyphen in a lane branch is not a typo for a slash and it is not
 * cosmetic — `LaneNames.laneBranch` below explains why `pe/<slug>/p7` is a name
 * git cannot hold while `pe/<slug>` exists. This header said the impossible
 * thing for as long as the code did the possible one (D11).
 *
 * Two properties matter and both are deliberate:
 *
 *  - **The operator's own checkout is never touched.** The run branch is
 *    checked out a second time, in `integration/`, and every merge happens
 *    there. A console that merged in the operator's tree would swap files under
 *    whatever they were doing, and would fail outright if that tree were dirty —
 *    which, on the machine that runs this, it usually is.
 *  - **A lane's commits survive every failure.** They live on `pe/<slug>/pN`,
 *    a real branch in the shared object database. A merge conflict aborts and
 *    halts; nothing is deleted, and the branch is still there to be merged by
 *    hand or by the next attempt.
 *
 * ## Why it refuses on a superproject
 *
 * `git worktree add` on a repository with submodules produces a tree whose
 * submodule directories are EMPTY. A phase whose scope names a submodule
 * would then board a session into a directory with nothing in it and work
 * confidently on nothing. There is no cheap honest fix (each submodule would
 * need its own linked worktree and a rewritten `.git` file), so this refuses,
 * says why, and the run carries on sharing the root checkout exactly as it did
 * before the feature existed. Default OFF plus a refusal that names its reason
 * is the whole safety story.
 *
 * ### The refusal was REOPENED, and this is how each finding was answered
 * ### (superseding the phase-14 deferral of 2026-08-27; implemented 2026-08-28)
 *
 * The extension weighed and deferred then — mount the SUB-REPOSITORIES the
 * scope names, rather than the (refused) superproject root — is now the
 * MIRROR (§The mirror, below). The four findings that decided the deferral,
 * and their answers:
 *
 *  1. 🔴 **"A branch name is not a claim until you say which repository it is
 *     in."** Answered by the TREE dimension rather than by repo-qualifying
 *     every branch: `claimsDisjoint` carves only when the branches AND the
 *     working trees both differ, so physical disjointness is proven by paths
 *     — two mirrors are two directories, a mirror and the shared root are two
 *     directories — and equal branch names in unrelated object databases stop
 *     mattering, because equal branch names never carve at all. The radar's
 *     pair keys are repo-qualified besides (`qualifiedRef`), so N repos'
 *     `pe/<slug>`s render as N facts.
 *  2. **"Per-submodule isolation would be invisible to the scheduler."**
 *     Isolation stayed per-RUN: one mirror per run, decided in the drive
 *     preamble, admission presents the run's branch and the mirror's path —
 *     one claim, visible at the moment the scheduler decides.
 *  3. **"The settle cannot finish."** The console still never moves a
 *     superproject's recorded gitlink shas. The one-tree settles
 *     (`integration`, `merge-queue`) refuse a multi-repo run BY NAME
 *     (`run.settle-unsupported`) and the run keeps its branches; `pr` opens
 *     one pull request per mounted repository that has commits.
 *  4. **"The submodules ARE the production repos."** Merges stay human: the
 *     only settle that leaves the machine is `pr`, which pushes a branch and
 *     opens a request for a person — the same one-human-tap deal every push
 *     already has.
 *
 * What still refuses, by name: a scope naming no repository or an
 * uninitialized submodule (`scope-unmapped`, with the
 * `git submodule update --init` hint), and per-LANE worktrees under a
 * superproject — phases share the run's mirror, serialized per scope, exactly
 * as a single-repo run's lanes would share its checkout when lanes are off.
 *
 * ### The ROOT mount (2026-09-05) — why `root-scoped` stopped firing
 *
 * The mirror mounted every repository the scope named EXCEPT the one the run
 * is rooted in, and refused the whole run when a scope token meant that tree
 * (`all`, the root's basename, a plain directory of it). The stated reason was
 * the empty-submodule-directories problem — but the recursive expansion in
 * `resolveMounts` had already been solving exactly that for every non-root
 * superproject a scope names. One rule, two answers.
 *
 * The cost was not theoretical: a monorepo-of-submodules plan whose phases say
 * the root's own name beside a submodule path — the ordinary shape — could not
 * take an isolated checkout at all, and one such token in one phase of twenty-six was
 * enough, because the resolution is plan-wide. So the root mounts, as
 * `rel: ''`, first (`byMountDepth`), with its initialized submodules under it.
 * `root-scoped` is kept as a vocabulary member — journals and run records
 * written before this still name it — and is no longer produced.
 */

import { createHash } from 'node:crypto';
import { fileHolders, type FileHolders } from '../pid.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, cp, lstat, mkdir, mkdtemp as mkdtempAsync, readdir, readFile, rename, rm, rmdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { DEFAULT_BASE_BRANCH, PROOF_FETCH_ARGV, PUSH_ARGV } from '../../shared/landing-model.js';
import { normalizeToken, SHARED_CHECKOUT_TOKEN } from '../../shared/scope.js';
import {
  pairKey, qualifiedRef,
  ourWorktreeLock, parseWorktreeLockReason, worktreeLockReason,
  DEFAULT_RETENTION, retentionOf, retentionTtlHours,
  type RadarState, type IsolationReclaim, type WorktreeRoot,
} from '../../shared/worktree-model.js';
import { BOOTED_AT, INSTANCE_STATE_DIR } from '../config.ts';
import { log } from '../log.ts';
import { shell, type ShellOptions, type ShellRun } from '../shell.ts';

/** How long any one git invocation may take. A wedged merge must end. */
const GIT_TIMEOUT_MS = 120_000;

/**
 * The verbs this module may run are `worktree`, `merge`, `merge-tree`,
 * `rev-parse`, `rev-list`, `diff` and `status` — and that list lives in
 * `test/never-push.test.ts` (`WORKTREE_VERBS`), not here, because a gate whose
 * rules live in the file it is policing is not a gate. Adding an eighth means
 * editing the gate, which is a decision somebody reviews.
 *
 * `merge-tree` is the seventh and it arrived with the monitoring probe at the
 * bottom of this file. It is here rather than in the console-wide read list for
 * one reason: it is the only way to answer *"would these two branches
 * conflict"* without a checkout and a merge somebody then has to abort. With
 * `--write-tree` it merges two commits in memory, writes loose objects only,
 * moves no ref, touches no working tree, and exits 1 with the conflicted paths.
 * Nothing it does is visible to any branch — but it shares a prefix with a verb
 * that very much is, and a gate that let it through on a `startsWith` would be
 * a gate that lets `merge` through. Hence: named in full, in the list.
 *
 * `status` was the sixth, added with `sweepStale`. A sweep decides whether to
 * DELETE a checkout, and the one thing it must never delete is work: `diff`
 * answers for tracked edits and says nothing at all about a file the session
 * created and never added, which is precisely the shape a killed session
 * leaves behind. `status --porcelain` is a read — it is in the console-wide
 * `ALLOWED` list of `never-push.test.ts` already — and it is the only verb
 * that can answer the question the sweep has to ask.
 */
export type GitRun = { ok: boolean; stdout: string; stderr: string };

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv, timeout = GIT_TIMEOUT_MS): Promise<GitRun> {
  const run = await shell('git', args, {
    channel: 'git',
    intent: 'worktree',
    cwd,
    timeout,
    // Nothing below parses git's prose, and pinning the locale keeps it that
    // way — the same reasoning as `server/git.ts`.
    //
    // `env` overrides the inherited set entirely, for a caller that must not
    // inherit one: `GIT_DIR` in the console's own environment makes every
    // read below answer about a DIFFERENT repository, and a read a browser
    // can cause (`git-browse.ts`) must not be steerable that way. Absent, the
    // behaviour is exactly what it was.
    env: env ?? { ...process.env, LC_ALL: 'C', NO_COLOR: '1', TERM: 'dumb', GIT_TERMINAL_PROMPT: '0' },
    // `head`, not `ends`: several readers below parse this output.
    capture: { keep: 8 * 1024 * 1024, mode: 'head' },
    // `ok:false` is this helper's ANSWER — most of what this module asks is
    // "does this branch exist", "is this registration stale", "can this tree be
    // taken". Every caller reads `ok`, and every DECISION taken on one is
    // journalled in its own right (`run.isolation-adopted`, `run.mirror-drifted`,
    // `phase.worktree-landing`). `PHASE_CONSOLE_DEBUG=git` shows them all.
    expectFailure: true,
  });
  return { ok: run.ok, stdout: run.stdout, stderr: run.stderr };
}

/**
 * `git`, with its questions on standard input — for the one verb here that
 * answers many in a single process (`merge-tree --stdin`, #681). The same
 * seam, environment, ceiling and capture as `git`; `code` rides along because
 * a caller has to tell "this git has no such option" (129) from a merge that
 * died.
 */
async function gitFed(cwd: string, args: string[], input: string): Promise<GitRun & { code: number | null }> {
  const run = await shell('git', args, {
    channel: 'git',
    intent: 'worktree',
    cwd,
    timeout: GIT_TIMEOUT_MS,
    env: { ...process.env, LC_ALL: 'C', NO_COLOR: '1', TERM: 'dumb', GIT_TERMINAL_PROMPT: '0' },
    capture: { keep: 8 * 1024 * 1024, mode: 'head' },
    expectFailure: true,
    input,
  });
  return { ok: run.ok, stdout: run.stdout, stderr: run.stderr, code: run.code };
}

/**
 * Why worktree mode is not available. `null` means it is.
 *
 * ONE list for two features, on purpose. The per-PHASE lanes
 * (`**Worktrees:** on`) and the per-RUN checkout (`isolation: worktree`) both
 * make the same kind of thing out of the same repository, so an impossibility
 * that stops one stops the other, and a second vocabulary would mean two
 * spellings of *"this repository has submodules"* that could drift. The first
 * four are what `checkAvailable` answers; the last four are decided by the
 * runner's drive preamble, which is the only place that knows about caps, plan
 * scopes, a branch someone else holds, and a setup command that failed.
 */
export type WorktreeRefusal =
  | 'not-a-repo'
  | 'has-submodules'
  | 'no-run-branch'
  | 'not-opted-in'
  | 'scope-outside-root'
  | 'root-scoped'
  | 'scope-unmapped'
  | 'branch-in-use'
  | 'cap-reached'
  | 'setup-failed'
  | 'worktree-failed'
  | 'mount-occupied';

export const REFUSAL_REASON: Readonly<Record<WorktreeRefusal, string>> = Object.freeze({
  'not-a-repo': 'the run root is not a git working tree, so there is nothing to make a worktree of',
  'has-submodules': 'the run root has submodules, and a linked worktree of a superproject has EMPTY '
    + 'submodule directories — a scoped phase would board a session into an empty tree',
  'no-run-branch': 'worktree lanes land on the run branch, so the run must use the new-branch git '
    + 'strategy (Settings > Git strategy)',
  'not-opted-in': "the plan's §Session budget does not say `- **Worktrees:** on`",
  'scope-outside-root': 'a phase of this plan declares a scope that is not inside the run root, so a '
    + 'checkout of the root would not contain the work — the session would edit the shared tree from '
    + 'a worktree that told it otherwise',
  // 🔴 LEGACY, never produced since the root mount (2026-09-05). Kept because
  // journals and run records written before it name this refusal, and a reader
  // that cannot spell a stored word renders a blank where a reason was.
  'root-scoped': 'a phase of this plan declares a scope that means the superproject\'s own tree '
    + '(the root, `all`, or a plain directory of it) — a linked worktree of a superproject has '
    + 'EMPTY submodule directories, so the run keeps the shared checkout',
  'scope-unmapped': 'no scope token of this plan resolves to a git repository under the run '
    + 'root, so there is no sub-repository to mount an isolated checkout of; the detail on the '
    + 'run\'s isolation entry names the token that decided it',
  'branch-in-use': 'the run branch is already checked out in another working tree, and git allows a '
    + 'branch only one — switch that checkout to another branch and the run can have it',
  'cap-reached': 'the console already holds as many managed worktrees as `worktreeMaxConcurrent` '
    + 'allows (Settings > Automation); each one is a full checkout on disk',
  'setup-failed': 'the worktree setup command failed in the fresh tree, so the tree was removed '
    + 'rather than left half-prepared',
  // 🔴 Distinct from `setup-failed`, which used to be its catch-all. git can
  // decline `worktree add` for reasons that have nothing to do with a setup
  // command — a full disk, a permission, a lock — and on a console where no
  // setup command is configured, telling the operator "the setup command
  // failed" names something that does not exist and sends them to a setting
  // they never set. The refusal carries git's own words as its `detail`.
  'worktree-failed': 'git declined to create the worktree; its own message is on the run\'s '
    + 'isolation entry',
  // A mount path holds something that is not the mirror's own worktree — a
  // clone, another checkout, files — that is dirty or unpushed, so it is not
  // moved without a person's word (control-tower phase 90, #139).
  'mount-occupied': 'a mount path of the mirror holds content the console did not make and will not '
    + 'move by itself (uncommitted or unpushed work); Repair checkout moves it to stale-mounts/, '
    + 'never deletes it, and rebuilds the mount',
});

/**
 * The refusals that PARK a run which asked for its own checkout
 * (control-tower phase 90, #123 #139): the ones a person can FIX — a checkout
 * holding the branch, git declining, content at a mount, a setup command, the
 * cap. The rest are structural facts about the plan and the root (no
 * repository, a scope outside it or mapping to nothing, no run branch): no
 * repair will ever give that run a checkout, and because a new-branch run is
 * isolated by DEFAULT (decision 13), parking on them would stop every such run
 * at every start. Those keep the visible shared fallback — journalled, an
 * inbox row, the card — and never silently.
 */
export const ISOLATION_PARKS: ReadonlySet<WorktreeRefusal> = new Set<WorktreeRefusal>([
  'branch-in-use', 'worktree-failed', 'mount-occupied', 'setup-failed', 'cap-reached',
]);

/**
 * The FIX for each refusal, as the parked run's errand says it (control-tower
 * phase 90, #139): `REFUSAL_REASON` says why the checkout could not be had,
 * and an errand that stops there leaves the operator to work out the remedy —
 * the gap that made "Drop isolation" the only action anyone was offered.
 */
export const REFUSAL_FIX: Readonly<Record<WorktreeRefusal, string>> = Object.freeze({
  'not-a-repo': 'The run root is not a repository: Drop isolation, or start the run from a git checkout.',
  'has-submodules': 'Start the run again; a superproject takes a mirror of its scoped submodules.',
  'no-run-branch': 'Switch the run to the new-branch git strategy, then Retry.',
  'not-opted-in': 'Nothing to fix: this run did not ask for its own checkout.',
  'scope-outside-root': "Every Repos cell of this plan is outside the run root: Drop isolation, or start the run from the repository the plan works in.",
  'root-scoped': 'Start the run again; the root now mounts in the mirror.',
  'scope-unmapped': 'Initialize the submodule the detail names (`git submodule update --init <path>` in the run root), then Retry.',
  'branch-in-use': 'Switch the checkout the detail names off the run branch, or end the session holding it, then Retry.',
  'cap-reached': 'Raise the worktree cap (Settings > Automation) or let another isolated run finish, then Retry.',
  'setup-failed': 'Fix the worktree setup command (Settings > Automation), then Retry.',
  'worktree-failed': "Fix what git's own words on the run's isolation entry name, then Retry — or press Repair checkout when a mount path holds content the console did not make.",
  'mount-occupied': 'Press Repair checkout: the content moves to stale-mounts/ (never deleted), the mounts are rebuilt and the run continues.',
});

/**
 * The refusals that say the TREE is unusable, as opposed to the ones that say a
 * run may not TAKE one.
 *
 * 🔴 The distinction decides whether a run already standing on its checkout may
 * keep it. `cap-reached` and `scope-outside-root` are policy about taking a
 * slot, and a run that has already taken one is not asking that question — it
 * keeps its tree and the refusal binds the next run. `has-submodules` and
 * `not-a-repo` are about the checkout itself: a linked worktree of a
 * superproject has EMPTY submodule directories, so keeping a run in one to
 * avoid a degrade would hand its sessions a tree with the work missing.
 * `no-run-branch` is the same class — there is no branch for the tree to stand
 * on. Those degrade, and a degrade releases.
 */
export const UNUSABLE_TREE: ReadonlySet<WorktreeRefusal> = new Set<WorktreeRefusal>([
  'not-a-repo', 'has-submodules', 'no-run-branch',
]);

/** Is this plan opted in? Written as a function so the default is stated once. */
export function optedIn(directive?: 'on' | 'off'): boolean {
  return directive === 'on';
}

/**
 * Can this run use worktree lanes? Every refusal is a named reason, never a
 * silent `false` — the runner journals it and the run continues shared.
 */
export async function checkAvailable(opts: {
  root: string;
  gitMode?: string;
  directive?: 'on' | 'off';
}): Promise<WorktreeRefusal | null> {
  if (!optedIn(opts.directive)) return 'not-opted-in';
  if (opts.gitMode !== 'new-branch') return 'no-run-branch';

  const root = resolve(opts.root);
  const inside = await git(root, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') return 'not-a-repo';

  // `.gitmodules` at the top level is the cheap, honest question. A repository
  // that once had submodules and no longer declares them is not a superproject,
  // whatever `.git/modules` still holds.
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).stdout.trim() || root;
  if (existsSync(join(top, '.gitmodules'))) return 'has-submodules';

  return null;
}

/**
 * Is every scope this plan declares actually INSIDE the run root?
 *
 * The question a per-run checkout has to ask and a per-phase lane never did.
 * A lane is taken because two phases of one plan would otherwise fight over one
 * tree; the run checkout exists so a session works somewhere the console
 * controls. Both promises are void the moment a phase's work lives somewhere
 * else: give a run of `hub` its own worktree, and a phase whose Repos cell says
 * `phased-execution` still edits `~/.claude/skills/phased-execution` — the
 * shared tree, from a session whose cwd swore it was isolated. The run would
 * then be admitted alongside another run of the same repository (phase 8's
 * carve-out reads `checkout`), and the two would write the same files.
 *
 * Three tokens are inside, and nothing else is:
 *
 *  - `all` — the fail-safe cell, which means "this repository, all of it". It
 *    cannot name a tree outside the root because it names no tree at all.
 *  - the root's own basename, normalized the way a Repos cell is normalized.
 *    `phased-execution`, `checkout-service`, `monorepo` — the ordinary way a
 *    plan says "the repo I am in".
 *  - an existing path under the root: `packages/cart-api`, `docs`. Existing,
 *    because a token that names nothing on disk is a token this cannot vouch
 *    for, and the safe direction is to refuse.
 *
 * A superproject's submodule paths would pass the third rule — and are refused
 * one step earlier by `has-submodules`, for the harder reason that a linked
 * worktree of a superproject has EMPTY submodule directories.
 */
export function scopeConfined(root: string, scopes: Iterable<string>): boolean {
  const top = realish(resolve(root));
  const own = normalizeToken(basename(top));
  for (const raw of scopes) {
    const token = normalizeToken(raw);
    // An unusable token (punctuation, a stray number) is not a claim about a
    // tree, so it cannot be a claim about a tree outside this one. Neither is
    // an INTERNAL token: `.shared-checkout` is how a shared-root new-branch run
    // says it needs the whole checkout (S11-c) and names no repository at all,
    // so reading it as one would make every such run's claim unqualified —
    // which is a silent loss of both carve dimensions, not a refusal.
    if (!token || token === 'all' || token === normalizeToken(SHARED_CHECKOUT_TOKEN)) continue;
    if (own && token === own) continue;
    // `resolve` collapses `..`; `realish` then follows symlinks, and it has to,
    // because a symlink is the one way a token can name a path that LOOKS
    // inside the root and is not. `docs/vendor -> ~/other-repo` passes both a
    // string prefix test and an existence test while being another repository
    // entirely, which is the exact thing this function exists to catch.
    // Symlinks resolved on BOTH sides, since on macOS the root itself is
    // usually reached through one (`/tmp` → `/private/tmp`).
    const path = realish(resolve(top, token));
    // The trailing separator is what makes the prefix test segment-wise, so
    // `/repo-other` is never read as inside `/repo`.
    if (path !== top && !path.startsWith(top + sep)) return false;
    if (!existsSync(path)) return false;
  }
  return true;
}

/**
 * A scope split by `scopeConfined`'s rule, token by token (control-tower
 * phase 82, #94): `inside` names a tree under the root (the root's own name
 * included), `outside` names one it does not contain. `all` and the internal
 * shared-checkout token are neither — they say nothing about WHERE.
 *
 * 🔴 The run's isolation was decided on the union of every Repos cell, so ONE
 * phase naming a repository outside the root (control-tower's phase 74 and
 * `homebrew-tap`) refused a checkout for all 75. The split is what lets the
 * run take its checkout on the cells it contains and refuse only the phase
 * whose own cell it does not.
 */
export function partitionScope(root: string, scopes: Iterable<string>): { inside: string[]; outside: string[] } {
  const inside: string[] = [];
  const outside: string[] = [];
  for (const raw of scopes) {
    const token = normalizeToken(raw);
    if (!token || token === 'all' || token === normalizeToken(SHARED_CHECKOUT_TOKEN)) continue;
    const side = scopeConfined(root, [token]) ? inside : outside;
    if (!side.includes(token)) side.push(token);
  }
  return { inside, outside };
}

/** How long the operator's setup command may take before it is killed. */
export const SETUP_TIMEOUT_MS = 10 * 60_000;

/**
 * Run the operator's `worktreeSetup` command once in a freshly created tree.
 *
 * `sh -c`, because the setting is a command line an operator typed
 * (`npm ci && ln -s …`), not an argv. It runs in the NEW tree and nowhere else,
 * and the caller removes that tree when this fails — a half-prepared checkout
 * is worse than none, because the session boarded into it would fail somewhere
 * far from the cause.
 *
 * Never throws: a setup that cannot even be spawned is a setup that failed, and
 * the caller's answer to both is the same.
 */
export async function runSetup(
  dir: string, command: string, timeoutMs = SETUP_TIMEOUT_MS,
): Promise<{ ok: boolean; output: string }> {
  const run = await shell('sh', ['-c', command], {
    channel: 'shell',
    intent: 'worktree-setup',
    cwd: dir,
    timeout: timeoutMs,
    capture: { keep: 8 * 1024 * 1024 },
    env: { ...process.env, LC_ALL: 'C', NO_COLOR: '1', TERM: 'dumb', GIT_TERMINAL_PROMPT: '0' },
  });
  const output = `${run.stdout}${run.stderr}`.trim();
  return {
    ok: run.ok,
    // Bounded: this goes in a journal entry an operator reads in a browser,
    // and `npm ci` alone is thousands of lines.
    output: output.length > 4000 ? `${output.slice(0, 4000)}\n…(truncated)` : output,
  };
}

/**
 * Copy the source checkout's top-level `.env*` files into a new tree.
 *
 * TOP LEVEL only, and only files: a recursive copy of everything matching
 * `.env*` would walk `node_modules`, and the setting exists for the handful of
 * ignored files at a repo root that a build needs. OFF by default in
 * `WORKTREE_DEFAULTS` for the reason the default matters — copying secrets into
 * a second directory is a decision an operator makes, never one they discover.
 *
 * Best effort per file: one unreadable `.env` must not fail a checkout that is
 * otherwise fine, and the count is journalled so the operator can see what
 * happened rather than infer it.
 */
export async function copyEnvFiles(from: string, to: string): Promise<string[]> {
  let names: string[];
  try {
    names = (await readdir(from, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.startsWith('.env'))
      .map((entry) => entry.name);
  } catch { return []; }

  const copied: string[] = [];
  for (const name of names) {
    try {
      await copyFile(join(from, name), join(to, name));
      copied.push(name);
    } catch { /* one file's permissions must not fail the checkout */ }
  }
  return copied;
}

/** Where a repository lists the ignored files a fresh checkout still needs. */
export const WORKTREE_INCLUDE = '.worktreeinclude';

/** The caps a `.worktreeinclude` copy is bounded by, unless the caller says otherwise. */
export const INCLUDE_MAX_FILES = 200;

export const INCLUDE_MAX_BYTES = 50 * 1024 * 1024;

/** Is `entry` a path this repository is allowed to name? */
function safeInclude(from: string, entry: string): string | null {
  // Absolute paths and `~` are refused outright rather than resolved: a
  // `.worktreeinclude` is a statement about THIS repository, and a line that
  // reaches outside it is either a mistake or an attempt to make the console
  // copy something for somebody.
  if (!entry || isAbsolute(entry) || entry.startsWith('~')) return null;
  const target = resolve(from, entry);
  const base = resolve(from);
  // `..` is caught here rather than by scanning the string, so a line that
  // climbs out and back in (`nested/../../escape.txt`) is judged by where it
  // ENDS UP — which is the only question that matters.
  if (target !== base && !target.startsWith(`${base}${sep}`)) return null;
  return target;
}

/** Every file under `dir`, with its size, deepest-last. Used only for the caps. */
async function weigh(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) { await walk(path); continue; }
      if (!entry.isFile()) continue;
      files += 1;
      try { bytes += (await stat(path)).size; } catch { /* a file that went away weighs nothing */ }
    }
  };
  await walk(dir);
  return { files, bytes };
}

/**
 * Copy the ignored files a build needs into a freshly minted tree.
 *
 * `copyEnvFiles` beside it answers the common case — the handful of `.env*`
 * files at a repository root — and could not answer the rest: a service
 * account JSON, a `config/` directory, a generated certificate. Those are
 * gitignored by design and a linked worktree has none of them, so a tree the
 * console mints builds on the operator's machine and not in its own checkout.
 *
 * Four rules, and each one is a refusal rather than a coercion:
 *
 *  - **inside the repository, always.** A line that resolves outside `from` is
 *    refused and NAMED (`safeInclude`). An operator's `../secrets.env` is
 *    either a mistake or somebody asking the console to copy a file for them.
 *  - **capped, at files AND bytes.** A `.worktreeinclude` naming `node_modules/`
 *    is a plausible typo, and a checkout that silently copies a gigabyte is a
 *    disk an operator loses without ever being told why.
 *  - **named when refused.** A file that was not copied because of a cap or a
 *    rule reads, to the build that needed it, exactly like a bug in the
 *    checkout. The caller journals this list.
 *  - **only for a tree this call minted**, and only behind `worktreeCopyEnv` —
 *    the caller's obligation, exactly as for `copyEnvFiles`: copying an
 *    operator's ignored files into a second directory is a decision they make,
 *    never one they discover.
 */
export async function copyIncluded(
  from: string, to: string,
  opts: { maxFiles?: number; maxBytes?: number } = {},
): Promise<{ copied: string[]; refused: string[] }> {
  const maxFiles = opts.maxFiles ?? INCLUDE_MAX_FILES;
  const maxBytes = opts.maxBytes ?? INCLUDE_MAX_BYTES;
  let body: string;
  try {
    body = await readFile(join(from, WORKTREE_INCLUDE), 'utf8');
  } catch {
    // No file at all — every repository, which is why this is not an error.
    return { copied: [], refused: [] };
  }

  const entries = body.split('\n').map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  const copied: string[] = [];
  const refused: string[] = [];
  let files = 0;
  let bytes = 0;
  let capped = false;

  for (const entry of entries) {
    const target = safeInclude(from, entry);
    if (!target || !existsSync(target)) { refused.push(entry); continue; }
    let weight: { files: number; bytes: number };
    try {
      const info = await stat(target);
      weight = info.isDirectory() ? await weigh(target) : { files: 1, bytes: info.size };
    } catch { refused.push(entry); continue; }
    // 🔴 Weighed BEFORE it is copied, so a cap never leaves half a directory
    // in the tree: a partially-copied `config/` is worse than an absent one,
    // because the build fails somewhere far from the cause.
    if (capped || files + weight.files > maxFiles || bytes + weight.bytes > maxBytes) {
      // 🔴 A STOP, not a skip: once the cap is reached every remaining entry
      // is refused, including small ones that would still fit. A cap that let
      // later entries through would copy an arbitrary subset decided by file
      // order, which is the one outcome nobody can reason about from the
      // `.worktreeinclude` they wrote.
      capped = true;
      refused.push(entry);
      continue;
    }
    try {
      const dest = resolve(to, entry);
      await mkdir(dirname(dest), { recursive: true });
      await cp(target, dest, { recursive: true, errorOnExist: false, force: true });
      files += weight.files;
      bytes += weight.bytes;
      copied.push(entry);
    } catch {
      refused.push(entry);
    }
  }
  return { copied, refused };
}

/**
 * Give a run's own integration tree back, if it holds nothing that is not a commit.
 *
 * `status --porcelain` decides, because commits live on the branch and only
 * UNCOMMITTED work is unrecoverable. A dirty tree is kept and named; the branch
 * is never deleted either way.
 *
 * 🔴 It used to be `pruneRun(…, { phases: [] })`, and that was a catastrophe
 * hiding behind an elegant line. With no phases the lane loop that fills `kept`
 * never runs, so `kept` came back empty however much lane work was on disk —
 * and `pruneRun` then reaches its terminal `rm -rf <stateDir>/worktrees/<runId>`,
 * which deletes every LANE checkout of the run, including one the settle had
 * deliberately kept because it was dirty. Asking a lane-pruning function to
 * prune no lanes does not mean "ignore lanes"; it means "no lane can object".
 *
 * So this asks its own question, and asks about lanes explicitly: a lane merges
 * INTO the integration tree, so removing it while one survives would leave that
 * lane nothing to land on. Nothing here removes a directory that is not the
 * integration tree.
 */
export async function pruneRunTree(
  root: string, opts: LaneHome & { runId: string; slug: string },
): Promise<{ removed: string[]; kept: string[] }> {
  const names = laneNames({ ...opts, phase: 0 });
  const removed: string[] = [];
  const kept: string[] = [];

  const mirror = await mirrorShape(root, names.integration);
  if (mirror) return pruneMirror({ integration: names.integration, mounts: mirror });

  if (!(await isRegistered(root, names.integration))) {
    await pruneRegistrations(root, names.integration);
    return { removed, kept };
  }
  const lanes = await registeredLanes(root, opts, names.integration);
  if (lanes.length || await isDirty(names.integration)) {
    kept.push(names.integration);
    return { removed, kept };
  }
  const out = await removeTree(root, names.integration);
  if (out.ok) {
    removed.push(names.integration);
    await git(root, ['worktree', 'prune']);
  } else {
    kept.push(names.integration);
  }
  return { removed, kept };
}

/**
 * Every registered worktree of this run that is not its integration tree.
 *
 * `integration` may be omitted, and then the answer is every registered tree
 * under the run's directory — the question a recursive DELETE has to ask
 * (`pruneRun`, WT-1), as opposed to the question a single tree's removal asks.
 *
 * 🔴 A read that FAILED answers "something is registered here", not "nothing
 * is". Both callers treat an empty list as permission to remove a directory,
 * and a git that would not run is the one answer that cannot give it.
 */
async function registeredLanes(
  root: string, opts: LaneHome & { runId: string }, integration?: string,
): Promise<string[]> {
  const base = `${realish(join(laneHome(opts), opts.runId))}/`;
  const out = await git(root, ['worktree', 'list', '--porcelain']);
  if (!out.ok) return [base];
  const skip = integration ? realish(integration) : '';
  return out.stdout.split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => realish(line.slice('worktree '.length).trim()))
    .filter((dir) => dir.startsWith(base) && dir !== skip);
}

export type LaneNames = {
  /** `pe/<slug>` — the branch every lane lands on. */
  runBranch: string;
  /**
   * `pe/<slug>-p<N>` — the branch this lane commits to.
   *
   * 🔴 A SIBLING of the run branch, not a child, and the hyphen is load-bearing.
   * `pe/<slug>/p4` is impossible in git while `pe/<slug>` exists: refs are
   * files in a directory tree, so `refs/heads/pe/demo` being a file means
   * `refs/heads/pe/demo/p4` cannot be created — *"cannot lock ref …:
   * 'refs/heads/pe/demo' exists"*. The obvious name is the one name this
   * scheme can never use.
   */
  laneBranch: string;
  /** Absolute path of the lane's checkout. */
  dir: string;
  /** Absolute path of the run branch's own checkout, where merges happen. */
  integration: string;
};

/**
 * Where a run's worktrees live and what its branches are called.
 *
 * A pure function of (home, runId, slug, phase) so tests can assert the
 * layout without creating anything, and so two callers cannot disagree about a
 * path by constructing it twice. The home is `worktreeHome()`'s answer (or the
 * older `stateDir` spelling, folded by `laneHome`).
 */
export function laneNames(opts: LaneHome & { runId: string; slug: string; phase: number }): LaneNames {
  const base = join(laneHome(opts), opts.runId);
  return {
    runBranch: `pe/${opts.slug}`,
    laneBranch: `pe/${opts.slug}-p${opts.phase}`,
    dir: join(base, `p${opts.phase}`),
    integration: join(base, 'integration'),
  };
}

/** The folder under an instance root that holds every tree the console makes there. */
export const WORKTREES_DIR = '.worktrees';

/** `<root>/.worktrees` — one folder, inside the project, for every console-made tree. */
export function worktreesRoot(root: string): string {
  return join(root, WORKTREES_DIR);
}

/**
 * Where a plan's run trees live — the `home` every `laneNames` call takes,
 * holding one `<runId>/` per run.
 *
 * `project` (the default) is `<root>/.worktrees/runs/<slug>`: inside the
 * instance root, beside the work, where a person finds it and where the
 * docs-root walk of every skill script still resolves. `state` is the older
 * `<stateDir>/worktrees` under the console's XDG state directory. Both are
 * derived HERE so a sweep, a prune and a boarding cannot disagree about a
 * path; `RunnerBase.worktreeHomes` asks for both and creates in whichever a
 * run's tree already stands in.
 */
export function worktreeHome(opts: {
  mode: WorktreeRoot; root: string; slug: string; stateDir: string;
}): string {
  return opts.mode === 'state'
    ? join(opts.stateDir, 'worktrees')
    : join(worktreesRoot(opts.root), 'runs', opts.slug);
}

/**
 * Where the console-wide staging checkout (`pe/integration`) lives: under
 * `<root>/.worktrees` for `project`, under the console's runs directory for
 * `state`. `stagingNames()` adds the `staging/` leaf.
 */
export function stagingHome(opts: { mode: WorktreeRoot; root: string; consoleDir: string }): string {
  return opts.mode === 'state' ? opts.consoleDir : worktreesRoot(opts.root);
}

/**
 * Every directory a console-MADE tree may stand under, whichever root is
 * configured — what `checkouts()` decides `managed` against and what the
 * unmanaged sweep leaves alone. `hand/` is deliberately absent: a hand
 * session's lane (`scripts/phase-lane.sh`) lives in the same `.worktrees/`
 * folder but is that session's to remove, so the console reports it once as
 * unmanaged and never touches it.
 */
export function managedRoots(opts: { root: string; consoleDir: string }): string[] {
  return [
    opts.consoleDir,
    join(worktreesRoot(opts.root), 'runs'),
    join(worktreesRoot(opts.root), 'staging'),
  ];
}

/**
 * The two spellings of a home. `home` is any directory holding `<runId>/…`;
 * `stateDir` is the older spelling — the console's per-plan state directory,
 * whose `worktrees/` child is the home. Folded to ONE path here, so every
 * reader of a state-directory tree keeps reading it and no caller builds the
 * path a second way.
 */
export type LaneHome = { home: string } | { stateDir: string };

export function laneHome(opts: LaneHome): string {
  return 'home' in opts ? opts.home : join(opts.stateDir, 'worktrees');
}

export type WorktreeStep = { ok: boolean; detail?: string };

/** Does this ref resolve to a commit here? */
async function refExists(root: string, ref: string): Promise<boolean> {
  const out = await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return out.ok && Boolean(out.stdout.trim());
}

/**
 * A path as git would print it: symlinks resolved where they resolve.
 *
 * 🔴 `resolve()` is not enough, and the difference is not academic. On macOS
 * `/tmp` and `/var/folders` — where the state directory and every test fixture
 * live — are symlinks into `/private`, and `git worktree list` prints the
 * REAL path. Comparing `resolve('/tmp/…')` with git's `/private/tmp/…` says
 * "not registered" about a worktree that plainly is, so every call re-ran
 * `worktree add` and got *"already exists"* — an idempotent function that was
 * idempotent nowhere it actually runs.
 *
 * 🔴 A path that does NOT exist gets the same treatment, resolved through its
 * nearest existing ancestor, and the plain `resolve` fallback this used to have
 * was wrong in exactly the case that matters most. `git worktree list` keeps
 * printing a checkout whose directory has been deleted — it marks it
 * `prunable` — and prints it as `/private/var/…`, while `resolve()` of the
 * vanished path yields `/var/…`. They compare unequal, so `isRegistered` said
 * NO about a registration that is very much still there: `pruneRun` and
 * `sweepStale` both `continue` past such a tree, leaving the stale registration
 * (and its hold on `pe/<slug>`) on the machine for ever, and the next
 * `worktree add` fails on a branch git says is already in use. Walking up to
 * something that exists costs one `realpathSync` on the parent and makes the
 * answer true on both platforms.
 */
/**
 * One directory, or one inside the other — the ground a session's edits land
 * on. Segment-wise, exactly like `claimsDisjoint`'s tree test, so `/w/a-b` is
 * not inside `/w/a`. Both sides must already be `realish`.
 */
function sameGround(a: string, b: string): boolean {
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
}

/**
 * A path canonicalised the way `worktree list` prints one — symlinks resolved,
 * and a path that does not exist yet resolved as far up as it does.
 *
 * 🔴 EXPORTED because it is the contract for comparing two directories, not a
 * convenience. `checkouts()` reports what git prints, which is real; a run
 * RECORD stores the path the console constructed, which may not be. On macOS
 * `$TMPDIR` alone is enough to make those two spellings of one directory
 * differ, and a join done with `resolve()` then silently attributes nothing —
 * every lane of every run reads as debris. Both sides of any directory
 * comparison go through this. (`git-browse.ts` §`treeClaims` is the second
 * caller; console-parallel-repaint P8.)
 */
export function realish(path: string): string {
  const full = resolve(path);
  try { return realpathSync(full); } catch { /* not there — walk up */ }
  let head = dirname(full);
  const tail: string[] = [basename(full)];
  // A bounded walk: `dirname('/')` is `/`, which ends it either way.
  while (head !== dirname(head)) {
    try { return join(realpathSync(head), ...tail.reverse()); } catch { /* keep going */ }
    tail.push(basename(head));
    head = dirname(head);
  }
  return full;
}

/**
 * The commit `ref` resolves to in `repo`, or an empty string when it does not.
 *
 * Exported so callers outside this module never grow a git runner of their
 * own: `never-push.test.ts` polices the argument lists under `server/`, and one
 * more file that shells git is one more surface for that gate to have to
 * reason about. `refExists` stays private because it is this module's own
 * question; this is the answer other modules actually need — an existence
 * check AND the sha, from one read.
 */
export async function commitOf(repo: string, ref: string): Promise<string> {
  const out = await git(repo, ['rev-parse', '--verify', '--quiet', ref]);
  return out.ok ? out.stdout.trim() : '';
}

/**
 * The WORKING tree of the repository holding `dir`, as a git tree object — the
 * tree a session's `phase-outcome.sh … verified` names as the one its command
 * ran against (control-tower phase 62, #68), computed in the same three steps:
 * the index copied to a private file (so only what changed is re-hashed), every
 * change added into THAT copy, the result written as a tree object. Committed
 * or not, tracked or not — ignored files aside — it is what a suite reads.
 *
 * 🔴 `add` and `write-tree` are exempted in this file for this one function,
 * and the private index is why they are reads in every sense that matters:
 * `GIT_INDEX_FILE` points git at a scratch copy, so the repository's own index,
 * the session's staged work, every ref and the working tree are untouched. What
 * they write is unreferenced objects — the same thing `merge-tree
 * --write-tree` writes. Null when git could not name the tree.
 */
export async function workingTreeOf(
  dir: string,
): Promise<{ top: string; tree: string; head: string | null } | null> {
  const top = await git(dir, ['rev-parse', '--show-toplevel']);
  const root = top.ok ? top.stdout.trim() : '';
  if (!root) return null;
  // A linked worktree's index lives under the main repository's git dir, which
  // `--git-path` knows; it answers relative to where it was asked.
  const asked = await git(root, ['rev-parse', '--git-path', 'index']);
  const named = asked.ok ? asked.stdout.trim() : '';
  const real = named && !isAbsolute(named) ? join(root, named) : named;
  const scratchDir = await mkdtempAsync(join(tmpdir(), 'pc-proof-index-'));
  const scratch = join(scratchDir, 'index');
  try {
    if (real && existsSync(real)) {
      await copyFile(real, scratch);
      // The index file's mtime travels with the copy, as `cp -p` keeps it in
      // the script: git re-reads the content of any entry not older than the
      // index file (its racy-clean check), and a fresh mtime would make a file
      // rewritten at the same size in the same second it was staged look
      // unchanged — the tree would name what was staged, not what ran.
      const was = await stat(real);
      await utimes(scratch, was.atime, was.mtime);
    }
    const env = {
      ...process.env, LC_ALL: 'C', NO_COLOR: '1', TERM: 'dumb', GIT_TERMINAL_PROMPT: '0',
      GIT_INDEX_FILE: scratch,
    };
    if (!(await git(root, ['add', '-A'], env)).ok) return null;
    const written = await git(root, ['write-tree'], env);
    const tree = written.ok ? written.stdout.trim() : '';
    if (!/^[0-9a-f]{40,64}$/.test(tree)) return null;
    const head = await commitOf(root, 'HEAD');
    return { top: root, tree, head: head || null };
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/**
 * The commits in `from..to`, newest first, each with its committer time — the
 * range a red first seen on `to` was introduced in (control-tower phase 83,
 * #103). Null when git cannot answer (an unknown commit, not a repository).
 */
export async function commitsBetween(
  dir: string, from: string, to: string,
): Promise<{ sha: string; at: string }[] | null> {
  const log = await git(dir, ['log', '--format=%H%x09%cI', `${from}..${to}`]);
  if (!log.ok) return null;
  return log.stdout.split('\n')
    .map((line) => line.trim().split('\t'))
    .filter((cells) => /^[0-9a-f]{40,64}$/.test(cells[0] ?? '') && cells[1])
    .map(([sha, at]) => ({ sha, at }));
}

/**
 * The paths whose content differs between two TREE objects, or null when
 * either is not an object of this repository — a proof recorded in another
 * clone, or one whose objects were collected. `--no-renames` lists both ends of
 * a move, so a file moved into a paperwork path is still named where it left.
 */
export async function treeChanges(dir: string, from: string, to: string): Promise<string[] | null> {
  if (from === to) return [];
  const out = await git(dir, ['diff', '--name-only', '--no-renames', '-z', from, to]);
  if (!out.ok) return null;
  return out.stdout.split('\0').filter(Boolean);
}

/**
 * The UNCOMMITTED paths of the repository holding `dir`, each with the time it
 * was last written — whose work-in-progress a red came from (control-tower
 * phase 83, #103: P61's red was P62's 17 uncommitted files). Every untracked
 * file by name, both ends of a rename; a deleted path has no write time. Null
 * when git cannot answer. `untracked` marks a path git has never seen (`??`) —
 * what a `Setup:` line, a test run's cache or an installer leaves, as opposed to
 * a change to the work (control-tower phase 106, #191).
 */
export async function uncommittedPaths(
  dir: string,
): Promise<{ top: string; paths: { path: string; mtimeMs: number | null; untracked?: true }[] } | null> {
  const top = await git(dir, ['rev-parse', '--show-toplevel']);
  const root = top.ok ? top.stdout.trim() : '';
  if (!root) return null;
  const out = await git(root, ['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=all']);
  if (!out.ok) return null;
  const tokens = out.stdout.split('\0');
  const names = new Map<string, boolean>();
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (entry.length < 4) continue;
    const path = entry.slice(3);
    names.set(path, (names.get(path) ?? true) && entry.startsWith('??'));
    // `R  new\0old` — a rename's (or copy's) source follows as its own token.
    if (/[RC]/.test(entry.slice(0, 2)) && tokens[i + 1]) names.set(tokens[++i], false);
  }
  const paths = await Promise.all([...names].map(async ([path, untracked]) => ({
    path, mtimeMs: await lstat(join(root, path)).then((info) => info.mtimeMs, () => null),
    ...(untracked ? { untracked: true as const } : {}),
  })));
  return { top: root, paths };
}

/** Is `dir` already registered as a worktree of this repository? */
export async function isRegistered(root: string, dir: string): Promise<boolean> {
  const out = await git(root, ['worktree', 'list', '--porcelain']);
  if (!out.ok) return false;
  const target = realish(dir);
  return out.stdout.split('\n')
    .filter((line) => line.startsWith('worktree '))
    .some((line) => realish(line.slice('worktree '.length).trim()) === target);
}

/**
 * Which branch is the worktree registered at `dir` standing on?
 *
 * `undefined` for a directory that is not a registered worktree, and for one on
 * a detached HEAD — which is not a branch, and saying so is the point.
 */
export async function branchAt(root: string, dir: string): Promise<string | undefined> {
  const out = await git(root, ['worktree', 'list', '--porcelain']);
  if (!out.ok) return undefined;
  const target = realish(dir);
  let here = false;
  for (const raw of out.stdout.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('worktree ')) {
      if (here) return undefined; // the entry ended without a `branch` line
      here = realish(line.slice('worktree '.length).trim()) === target;
    } else if (here && line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
    }
  }
  return undefined;
}

/**
 * Is `dir` registered as a worktree of this repository AND standing on `branch`?
 *
 * 🔴 Registration alone is not the question a caller adopting a tree has.
 * `isRegistered` answers *"is there a checkout here"*, and a tree an operator
 * switched to another branch answers YES to that — so a run that adopted on
 * registration alone kept `checkout: 'worktree'` and handed its sessions
 * `PE_BRANCH=pe/<slug>`, the carve-out phase 8 admits on, for a tree standing
 * somewhere else entirely.
 */
export async function holdsBranch(root: string, dir: string, branch: string): Promise<boolean> {
  return (await branchAt(root, dir)) === branch;
}

/**
 * The run branch, checked out a second time under the state directory.
 *
 * Idempotent: called once per lane, and the second call finds the directory
 * already registered and returns. The branch is created from the CURRENT HEAD
 * when it does not exist, which is the same rule the boot prompt gives a
 * session ("check it out, otherwise create it from the default branch") — with
 * the difference that here it is created without ever moving the operator's own
 * HEAD.
 */
export async function ensureIntegration(
  root: string, names: LaneNames, opts?: CheckoutOpts,
): Promise<WorktreeStep & { created?: boolean; base?: string; baseSha?: string }> {
  return ensureCheckout(root, { dir: names.integration, branch: names.runBranch }, opts);
}

/**
 * The same tree, DETACHED at a commit instead of standing on a branch.
 *
 * For a run whose `pe/<slug>` has been merged and deleted and which still has
 * phases to drive: the code is right, the ref is gone, and re-creating the
 * branch would re-open work the merge closed. It owns no ref, so GIT lets it
 * stand beside whoever holds the branch and beside any number of other
 * detached trees. The LOCK story is on `CheckoutAt` below: the claim is
 * `detached@<sha12>` plus the tree's own path, so it contends with nobody
 * holding a real ref and with another detached claim only on the SAME tree —
 * and the next run of the same plan is refused by `sameUnitOfWork` before any
 * carve is asked.
 */
export async function ensureDetachedIntegration(
  root: string, dir: string, sha: string,
): Promise<WorktreeStep & { created?: boolean; base?: string; baseSha?: string }> {
  return ensureCheckout(root, { dir, detachAt: sha });
}

/**
 * The body of `ensureIntegration`, parameterised by (directory, branch).
 *
 * Extracted in P12 rather than copied, because the settle strategies need a
 * SECOND managed checkout — the console-wide staging tree on `pe/integration`
 * — and every red-flagged lesson below was learned the expensive way exactly
 * once. A second copy of this function is a second place for a prunable
 * registration, an adopted tree standing on the wrong branch, or a throw that
 * escapes the refusal story to come back.
 */
export type CheckoutAt =
  /** A checkout that OWNS a branch — git allows it exactly one working tree. */
  | { dir: string; branch: string }
  /**
   * A checkout DETACHED at a commit, owning no branch at all.
   *
     * The third shape, and it exists for one situation the first two cannot
   * describe: a run whose `pe/<slug>` has been merged and deleted still has
   * phases to drive. There is no branch left to stand on, and minting one
   * would re-open work the merge just closed. A detached tree at the default
   * branch's head is a real checkout of the right code that claims no ref, so
   * GIT lets any number of them exist beside each other and beside whoever
   * holds the branch — which is exactly what "two plans on one repository"
   * needs.
   *
   * ⚠️ **The LOCK is a narrower story, and the two must not be confused.** A
   * detached claim is qualified `detached@<sha12>` (`worktree-model.js`
   * §`detachedRef`) beside the tree's own path. It contends with nobody holding
   * a real ref, and two detached claims contend only when they name the SAME
   * working tree (or one inside the other): the branch string names no ref, so
   * two trees detached at one commit — the common case, since both resolve the
   * same trunk — have nowhere for their commits to collide, and the tree
   * dimension alone decides them (`claimsDisjoint`; P6 serialised this pair as
   * an accepted tradeoff, console-parallel-repaint P1 re-priced it). What
   * still serialises two detached runs is one tree, or two runs of ONE plan
   * (`sameUnitOfWork`).
   *
   * Its adoption test is the mirror image of the branch shape's: a detached
   * HEAD is the EXPECTED state here, and the question is whether it sits at
   * the commit asked for.
   */
  | { dir: string; detachAt: string };

/** What a caller may tell `ensureCheckout` beyond the tree's own identity. */
export type CheckoutOpts = {
  /**
   * The base a NEW run branch is cut from, already resolved to a commit.
   *
   * Absent means "decide it the way this function always did" — the local
   * trunk, else HEAD — so every caller that has no opinion keeps its behaviour
   * byte for byte. Ignored entirely when the branch already exists: a base is a
   * statement about creation, and re-basing an existing branch is a merge, not
   * a checkout.
   */
  base?: BaseResolution;
};

/**
 * Keep a console-made tree under `<root>/.worktrees` out of the root's own
 * `git status`.
 *
 * `.git/info/exclude`, never a tracked `.gitignore`: it is the ONE file git
 * gives a tool for ignore rules it did not commit, it is per clone (exactly the
 * scope of a linked worktree), and the console never commits. The repository
 * asked is the one whose working tree the folder sits in — for a mirror that
 * is the SUPERPROJECT, whose submodules' trees are what the folder holds.
 * Best effort and silent: a root that is not a repository, or an unwritable
 * git directory, costs a dirty `git status` and nothing else — the tree
 * itself is unaffected, and a line already present is never written twice.
 */
const excludedRoots = new Set<string>();

async function ensureExcluded(docsRoot: string): Promise<void> {
  // Once per root per process: every resume and every mirror mount comes
  // through here, and the answer does not change under a running console.
  if (excludedRoots.has(docsRoot)) return;
  try {
    const out = await git(docsRoot, ['rev-parse', '--git-path', 'info/exclude']);
    const spelled = out.ok ? out.stdout.trim() : '';
    if (!spelled) return;
    const file = isAbsolute(spelled) ? spelled : join(docsRoot, spelled);
    const line = `/${WORKTREES_DIR}/`;
    let body = '';
    try { body = await readFile(file, 'utf8'); } catch { body = ''; }
    if (body.split('\n').some((entry) => entry.trim() === line)) { excludedRoots.add(docsRoot); return; }
    await mkdir(dirname(file), { recursive: true });
    const glue = body && !body.endsWith('\n') ? '\n' : '';
    await writeFile(file, `${body}${glue}${line}\n`);
    excludedRoots.add(docsRoot);
  } catch {
    // Best effort, by design (see above).
  }
}

async function ensureCheckout(
  root: string, at: CheckoutAt, opts?: CheckoutOpts,
): Promise<WorktreeStep & { created?: boolean; base?: string; baseSha?: string; reseated?: Reseat }> {
  // Both halves read ONCE, here, from the discriminant — rather than asking
  // `'branch' in at` at each site. Exactly one of them is defined, and every
  // branch below is written against that pair, so the two shapes cannot drift
  // apart in the middle of a function this long.
  const wanted = 'branch' in at ? at.branch : undefined;
  const detachAt = 'branch' in at ? undefined : at.detachAt;
  const names = { integration: at.dir, runBranch: wanted ?? '' };
  // A tree placed INSIDE an instance root must not turn that root's own
  // `git status` red: the root is the prefix before `/.worktrees/`, and its
  // exclude file gets the folder once. Every shape — single tree, lane,
  // mirror mount, staging — comes through here, so this is the one site.
  // The NEAREST `.worktrees` above the tree names the root — an instance root
  // may itself stand inside somebody's `.worktrees/` (a hand lane, a mirror
  // mount), and the console never nests a second one below a root's own.
  const marker = `${sep}${WORKTREES_DIR}${sep}`;
  const cut = at.dir.lastIndexOf(marker);
  if (cut > 0) await ensureExcluded(at.dir.slice(0, cut));
  // `created` distinguishes "I made this tree just now" from "it was already
  // here", and both callers need the difference. A run-level preamble runs
  // again on every resume, and it must run its setup command — and, on a
  // failure, FORCE-REMOVE the tree — only for a tree it minted itself. Doing
  // either to an adopted tree would re-run `npm ci` over somebody's work, or
  // delete it.
  //
  // 🔴 REGISTERED IS NOT ENOUGH — the directory has to be there. `git worktree
  // list` keeps printing a registration whose directory an operator deleted
  // (git calls it *prunable*), so `isRegistered` alone said "adopt this" about
  // nothing at all: the caller then set `workRoot` to a path that does not
  // exist and spawned its sessions into it. Same failure shape as a refusal
  // that forgets to clear `workRoot`, reached from the other side. `prune`
  // drops exactly these stale registrations, and then the code below builds the
  // tree properly and reports `created: true` — so the setup command runs for
  // it, which is right, because it IS a new tree.
  if (await isRegistered(root, names.integration)) {
    if (existsSync(names.integration)) {
      // 🔴 …and standing on the RIGHT branch. Adopting on registration alone
      // handed a session `PE_BRANCH=pe/<slug>` — the carve-out phase 8 admits
      // on — for a tree an operator had switched to something else. The
      // console will not switch it back: that was a deliberate act by a person
      // and the tree may hold their uncommitted work. It says which branch it
      // found instead, which is the one fact that makes the situation fixable.
      const on = await branchAt(root, names.integration);
      if (!wanted) {
        // The DETACHED shape. `branchAt` returning undefined is what this one
        // wants — the refusal above is inverted here, and deliberately: a tree
        // standing on a BRANCH is the wrong state for a checkout that must own
        // none. The commit is then asked for directly, because a detached tree
        // left at last week's head is a session compiling last week's code.
        if (on) {
          return {
            ok: false,
            detail: `the console's own worktree at ${names.integration} is standing on `
              + `\`${on}\`, and this run needs it detached — switch it off that branch `
              + 'or remove it, and the run can have its checkout',
          };
        }
        const head = await git(names.integration, ['rev-parse', '--verify', '--quiet', 'HEAD']);
        const at = head.stdout.trim();
        if (at === detachAt) return { ok: true, created: false };
        // 🔴 At the wrong commit, and this is where the first cut DESTROYED
        // WORK. It read "the tree is ours, a rebuild is cheap" and ran
        // `worktree remove --force`, which deletes a dirty tree without
        // asking — and this branch is reached on every drive whose trunk has
        // simply MOVED, so a session's uncommitted edits, its untracked files
        // and even its commits went with it. Twice reproduced. The branch
        // shape above refuses in the identical situation, and this one must
        // hold the same line: NOTHING here removes a tree.
        //
        // A detached tree is moved, not rebuilt. `switch --detach` costs one
        // ref update and keeps the directory — but only when moving it loses
        // nothing, which is two questions, asked in the order that a "no"
        // costs least:
        const status = await git(names.integration, ['status', '--porcelain', '--untracked-files=normal']);
        const dirty = status.stdout.split('\n').map((line) => line.slice(3).trim()).filter(Boolean);
        if (!status.ok || dirty.length) {
          return {
            ok: false,
            detail: `the console's own worktree at ${names.integration} holds uncommitted work `
              + `(${dirty.slice(0, DIRTY_PATH_CAP).join(', ') || 'git could not read its status'}) `
              + `and stands at ${at.slice(0, 12) || 'an unknown commit'}, not `
              + `${detachAt!.slice(0, 12)} — commit or clear it and the run can have its checkout`,
          };
        }
        // …and the commit it stands at must be reachable from somewhere else,
        // or moving away leaves it in the reflog and nowhere a person looks.
        // `for-each-ref --contains` is the read that answers it without the
        // `branch` verb, whose exemption here is the DELETE form alone.
        // `refs/remotes/` too since a detached mirror mount is placed at the
        // FETCHED trunk (measured-console phase 13, #383): the commit it stood
        // at is origin's, which no local branch need ever have reached, and
        // reachable from origin's trunk is not "reachable from nothing".
        const held = await git(root, ['for-each-ref', '--contains', at, '--format=%(refname:short)', 'refs/heads/', 'refs/remotes/']);
        if (at && !held.stdout.trim()) {
          return {
            ok: false,
            detail: `the console's own worktree at ${names.integration} stands at ${at.slice(0, 12)}, `
              + 'which is on no branch — moving it would leave those commits reachable from nothing. '
              + 'Give them a branch, or remove the tree, and the run can have its checkout',
          };
        }
        const moved = await git(names.integration, ['switch', '--detach', detachAt!]);
        if (!moved.ok) {
          return { ok: false, detail: firstLine(moved.stderr) || 'git could not move the detached checkout' };
        }
        // Adopted, not created: the tree is the same directory it was, so the
        // setup command must NOT run again over a checkout already prepared.
        return { ok: true, created: false };
      } else {
        if (on === names.runBranch) return { ok: true, created: false };
        // A detached HEAD on the trunk over a branch the trunk holds by a
        // squash is #183's shape (control-tower phase 112): a clean one is
        // re-seated on what landed — adopted, not refused — and a dirty one's
        // refusal names that remedy, because "switch it back" alone sends a
        // person to the one move that re-reddens every checkout-relative gate.
        if (!on) {
          const again = await reseatLandedBranch({ source: root, dir: names.integration, mount: '', runBranch: names.runBranch });
          if (again.reseated) return { ok: true, created: false, reseated: again.reseated };
        }
        const remedy = on ? '' : await landedRemedy(root, names.integration, names.runBranch);
        return {
          ok: false,
          detail: `the console's own worktree at ${names.integration} is standing on `
            + `${on ? `\`${on}\`` : 'a detached HEAD'}, not \`${names.runBranch}\`${remedy || ' —'} switch it back `
            + 'or remove it, and the run can have its checkout',
        };
      }
    } else {
      // The directory is gone and the registration may still be LOCKED — a
      // console killed between the lock and the removal, or an operator's own
      // `rm -rf`. `prune` skips a locked registration, so the unlock has to
      // come first or the rebuild below meets "already exists" for ever.
      await pruneRegistrations(root, names.integration);
    }
  }

  // 🔴 The run branch may already be checked out — most likely in the
  // operator's OWN tree, because the console's new-branch strategy tells
  // sessions to check it out there. git refuses a second checkout of one
  // branch, and it is right to: two trees on one branch is how a commit made
  // in the wrong window disappears. Say so in words an operator can act on
  // rather than passing git's `is already used by worktree at …` up as-is,
  // which reads like a bug in the console.
  // Asked only of the shape that OWNS a branch. A detached checkout takes no
  // ref at all, which is the whole reason it exists: any number of them may
  // stand beside each other and beside whoever holds the branch.
  const held = wanted ? await checkedOutIn(root, names.runBranch) : undefined;
  if (held && realish(held) !== realish(names.integration)) {
    return {
      ok: false,
      detail: `${names.runBranch} is already checked out at ${held}, and git allows a branch only `
        + 'one working tree. Switch that checkout to another branch (or turn Worktrees off for this '
        + 'plan) and the lanes can have it.',
    };
  }

  // After the guard, not before: a refusal must leave nothing behind at all.
  //
  // 🔴 And it THROWS, which is the one thing this function may not do. An
  // unwritable state directory — a permission, a full disk, a read-only mount —
  // raised straight out through `ensureRunCheckout`, past every refusal in it,
  // so the whole "every impossibility degrades to the shared checkout with a
  // named reason" story ended in a rejected promise instead. A caller that
  // handles eight refusals by name and then dies on the ninth has handled none.
  try {
    await mkdir(dirname(names.integration), { recursive: true });
  } catch (error) {
    return {
      ok: false,
      detail: (error as Error)?.message ?? 'could not create the worktree directory',
    };
  }

  const exists = wanted ? await refExists(root, names.runBranch) : false;
  // 🔴 A NEW run branch forks from the TRUNK, not from `HEAD` (BASE-1). `HEAD`
  // is whatever the operator's own checkout happens to be standing on, and on
  // the machine that runs this that is routinely another plan's `pe/<slug>`, a
  // detached sha, or a trunk three weeks stale — so one plan's unfinished work
  // silently became the next plan's base, and the shared-run prompt claimed
  // "the default branch" the whole time (CV-5). `defaultBranchOf` asks the
  // repository rather than guessing, and answers `undefined` for one whose
  // trunk it cannot name — where `HEAD` is the honest fallback and the only
  // one there is. Fetching is not done HERE: a mirror fetches before it calls
  // in (`ensureMirror` → `freshTrunk`, measured-console phase 13, #383) and
  // the Runner before a single-repository fork (`resolveRootBase`, N-7), each
  // handing the fetched trunk over as `opts.base`; this fallback is
  // `resolveBase`'s — origin's copy as the last fetch left it, else the local
  // trunk for a repository with no remote copy.
  //
  // 🔴 …and it is resolved ONCE, to a COMMIT, before the fork. The caller's
  // `base` is already pinned (`resolveBase`); the fallback is pinned here for
  // the same reason. Forking at the ref NAME let the trunk move between the
  // decision and the `worktree add` — a second console landing a merge, an
  // operator pulling — so the run started from a commit nobody chose while the
  // journal reported the one that had been read a moment earlier.
  const resolved = !wanted || exists
    ? undefined
    : opts?.base ?? await resolveBase(root, DEFAULT_BASE_BRANCH);
  const base = resolved?.ref;
  const baseSha = resolved?.sha ?? '';
  const forkAt = baseSha || 'HEAD';
  const args = !wanted
    ? ['worktree', 'add', '--detach', names.integration, detachAt!]
    : exists
      ? ['worktree', 'add', names.integration, names.runBranch]
      : ['worktree', 'add', '-b', names.runBranch, names.integration, forkAt];
  const out = await git(root, args);
  if (out.ok) {
    return {
      ok: true, created: true,
      // Named only when it IS a name — the journal's `run.isolation {base}`
      // must not invent one for the fallback, since "we forked from HEAD" and
      // "we forked from main" are the two facts this exists to tell apart.
      ...(base && baseSha ? { base, baseSha } : {}),
    };
  }
  return { ok: false, detail: firstLine(out.stderr) || 'git worktree add failed' };
}

/**
 * Is `dir` this repository's registered worktree, standing on NO branch?
 *
 * The detached shape's answer to `holdsBranch`, and the run preamble needs it
 * for the same reason the mirror needed `validateMirror`: `holdsBranch` can
 * never be true of a detached tree, so a preamble asking only that question
 * concluded on EVERY drive that the run held nothing and fell through to the
 * build. That is how a moving trunk came to delete a session's work.
 */
export async function holdsDetached(root: string, dir: string): Promise<boolean> {
  if (!(await isRegistered(root, dir))) return false;
  return (await branchAt(root, dir)) === undefined;
}

/**
 * Delete a tree this process created moments ago, whatever is in it.
 *
 * The ONE place `--force` is used without asking whether the tree holds work,
 * and the caller's obligation is the whole justification: it may be called only
 * for a tree `ensureIntegration` reported `created: true` for, in the same
 * breath, before any session has been anywhere near it.
 *
 * `pruneRunTree` is the wrong tool here and the difference cost a wedge. It
 * refuses a DIRTY tree — rightly, since uncommitted work is unrecoverable — and
 * a setup command that fails is precisely what leaves files behind (`npm ci`
 * dying halfway is a `node_modules` and a lockfile). So the refusal fired every
 * time, the half-prepared tree stayed registered holding `pe/<slug>`, nothing
 * pointed at it, `sweepStale` kept it forever because it was dirty, and every
 * later run of that plan refused `branch-in-use`. The branch is never deleted.
 */
export async function discardFreshTree(
  root: string, names: LaneNames,
): Promise<{ removed: boolean; detail?: string }> {
  return discardFreshDir(root, names.integration);
}

/** The body, by directory — the mirror discards per-mount fresh trees the same way. */
async function discardFreshDir(
  root: string, dir: string,
): Promise<{ removed: boolean; detail?: string }> {
  if (!(await isRegistered(root, dir))) return { removed: true };
  const out = await removeTree(root, dir);
  if (!out.ok) return { removed: false, detail: firstLine(out.stderr) || 'git worktree remove failed' };
  await git(root, ['worktree', 'prune']);
  return { removed: true };
}

/**
 * Where `branch` is checked out, when that is NOT this root's own checkout.
 *
 * 🔴 ASKED, never remembered. The first attempt at this recorded the holder on
 * `RunState` when a release could not remove a tree — and a fact about the
 * filesystem stored on a run goes stale in both directions. It went stale the
 * moment the operator did what the prompt asked and removed the tree (every
 * later phase was still told the branch was held, and told to commit
 * somewhere else); and it was never set at all for the case that matters most,
 * a NEW run of the same plan meeting the previous run's kept tree, because that
 * run never held anything. One git question at the moment the prompt is written
 * has neither failure, and `git worktree list` is cheap.
 */
export async function heldElsewhere(root: string, branch: string): Promise<string | undefined> {
  const at = await checkedOutIn(root, branch);
  return at && realish(at) !== realish(root) ? at : undefined;
}

/** The answer `GET /api/plans/<slug>/isolation-preflight` renders. */
export type IsolationPreview = {
  available: boolean;
  kind?: 'checkout' | 'mirror';
  refusal?: string;
  detail?: string;
  mounts?: string[];
  skipped?: string[];
  multiRepo: boolean;
  /**
   * Checkouts the launch would SWITCH off the run branch to free it.
   *
   * The one thing this preflight promises that is not merely a read: an
   * operator ticking the box deserves to know that their own terminal's
   * checkout is about to move. Asked through `reclaimBranch`'s own
   * preconditions with `dryRun`, so the preview and the decide cannot drift.
   */
  reclaims?: string[];
};

/**
 * What "Give this run its own checkout" would DO at `root` for `slug`,
 * without doing any of it — the same reads the real decide makes, in the same
 * order, `branch-in-use` included. The live incident that forced the branch
 * probe: this answer said "mirror, three mounts" while every actual decide
 * refused `branch-in-use`, because the shared checkouts sat on the run
 * branch — the exact tickable-but-guaranteed-refused dishonesty the preflight
 * exists to end. Moment-in-time, like any preflight: a branch freed or taken
 * between this answer and the launch is the decide's call.
 */
export async function previewIsolation(
  root: string, slug: string, scopes: Set<string>,
  /** `never` turns the reclaim off, exactly as the pref does at launch. */
  reclaim: IsolationReclaim = 'clean-only',
  /**
   * The live claims (`reclaimBranch` precondition 4) — the SAME list the decide
   * will be handed, for this plan's scope, so the preview cannot promise a
   * reclaim the launch would refuse.
   */
  occupied: Iterable<OccupiedTree> = [],
): Promise<IsolationPreview> {
  const multiRepo = existsSync(join(root, '.gitmodules'));
  const refusal = await checkAvailable({ root, gitMode: 'new-branch', directive: 'on' });
  if (refusal && refusal !== 'has-submodules') {
    return { available: false, refusal, detail: REFUSAL_REASON[refusal], multiRepo };
  }
  if (!scopeConfined(root, scopes)) {
    return {
      available: false, refusal: 'scope-outside-root',
      detail: REFUSAL_REASON['scope-outside-root'], multiRepo,
    };
  }
  const runBranch = `pe/${slug}`;
  if (!refusal) {
    const held = await checkedOutIn(root, runBranch);
    if (held) {
      const would = reclaim === 'never' ? null : await reclaimBranch({
        root, held, branch: runBranch, allowed: [root], occupied, dryRun: true,
      });
      if (would?.kind === 'reclaimed') {
        return { available: true, kind: 'checkout', multiRepo, reclaims: [would.tree] };
      }
      return {
        available: false, kind: 'checkout', refusal: 'branch-in-use',
        detail: `${runBranch} is already checked out at ${held}`
          + `${would?.kind === 'dirty' ? ` and it holds uncommitted work (${would.paths.join(', ')})` : ''}`
          + `${would?.kind === 'held' ? ` and a live session holds it (${would.by})` : ''}`
          + ', and git allows a branch only one '
          + 'working tree. Switch that checkout to another branch and the run can have its own.',
        multiRepo,
      };
    }
    return { available: true, kind: 'checkout', multiRepo };
  }
  const resolved = await resolveMounts(root, scopes);
  if (!resolved.ok) {
    return { available: false, refusal: resolved.refusal, detail: resolved.detail, multiRepo };
  }
  const conflicts: string[] = [];
  const reclaims: string[] = [];
  for (const mount of resolved.mounts) {
    const held = await checkedOutIn(mount.source, runBranch);
    if (!held) continue;
    const would = reclaim === 'never' ? null : await reclaimBranch({
      root: mount.source, held, branch: runBranch, allowed: [mount.source], occupied, dryRun: true,
    });
    if (would?.kind === 'reclaimed') { reclaims.push(would.tree); continue; }
    conflicts.push(`${mount.rel}: ${runBranch} is already checked out at ${held}`
      + (would?.kind === 'dirty' ? ` and it holds uncommitted work (${would.paths.join(', ')})` : '')
      + (would?.kind === 'held' ? ` and a live session holds it (${would.by})` : ''));
  }
  const shape = {
    multiRepo,
    mounts: resolved.mounts.map((mount) => mount.rel),
    ...(resolved.skipped.length ? { skipped: resolved.skipped } : {}),
    ...(reclaims.length ? { reclaims } : {}),
  };
  if (conflicts.length) {
    return {
      available: false, kind: 'mirror', refusal: 'branch-in-use',
      detail: `${conflicts.join('; ')} — git allows a branch only one working tree; switch `
        + `${conflicts.length === 1 ? 'that checkout' : 'those checkouts'} to another branch and `
        + `the mirror can mount ${conflicts.length === 1 ? 'it' : 'them'}.`,
      ...shape,
    };
  }
  return { available: true, kind: 'mirror', ...shape };
}

/** Which working tree has `branch` checked out, if any — this root's own included. */
export async function checkedOutIn(root: string, branch: string): Promise<string | undefined> {
  const out = await git(root, ['worktree', 'list', '--porcelain']);
  if (!out.ok) return undefined;
  let dir: string | undefined;
  for (const line of out.stdout.split('\n')) {
    if (line.startsWith('worktree ')) dir = line.slice('worktree '.length).trim();
    else if (line.trim() === `branch refs/heads/${branch}`) return dir;
  }
  return undefined;
}

/**
 * The branch this repository considers its trunk.
 *
 * `refs/remotes/origin/HEAD` first, because it is what the repository itself
 * says rather than what this file guesses — a fork whose trunk is `develop`,
 * or a repo renamed years ago, answers correctly and no list of names could.
 * It is a symbolic ref, so reading it moves nothing; the verb is in
 * `WORKTREE_VERBS` for the read alone.
 *
 * 🔴 The fallbacks are asked as REFS, not assumed. `main` then `master`, each
 * checked with `rev-parse --verify`, and `undefined` when neither exists —
 * because every caller of this function is about to move a working tree onto
 * the answer, and a name that resolves to nothing would turn a reclaim into a
 * `git switch` failure at the worst possible moment (a run's preamble, with
 * the tree half-considered). A repository with no trunk this can name simply
 * does not get reclaimed, which is the honest ending.
 *
 * `origin/HEAD` is itself often absent — it is set by `clone` and by
 * `remote set-head`, and a repository built any other way never has one. That
 * is not an error and is not journalled: it is the ordinary case the fallbacks
 * exist for.
 */
export async function defaultBranchOf(repo: string): Promise<string | undefined> {
  const head = await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (head.ok) {
    const name = head.stdout.trim().replace(/^origin\//, '');
    if (name && await refExists(repo, name)) return name;
  }
  for (const name of ['main', 'master']) {
    if (await refExists(repo, name)) return name;
  }
  return undefined;
}

/**
 * Which arm of `resolveBase` answered — the fact that makes the record honest.
 *
 * "We forked from `main`" is four different statements depending on how `main`
 * was arrived at, and only one of them is what the operator asked for. A run
 * whose plan says `origin/HEAD` and whose repository has no remote forks from
 * the local trunk, which is the right answer and is NOT the answer requested;
 * `run.base-branch` carries the difference so nobody has to infer it later.
 */
export type BaseSource =
  /**
   * The remote's copy of the trunk, `refs/remotes/origin/<trunk>` — spelled
   * `origin/<trunk>` in `ref`, and never the same-named local branch
   * (steady-console phase 22, N-7).
   */
  | 'origin-head'
  /** The local trunk, because there is no remote copy of it. */
  | 'trunk'
  /** The word `head`: whatever this checkout has out, today's behaviour named. */
  | 'head'
  /** A ref the caller spelled out, verified to exist. */
  | 'ref';

/** The base a run branch is cut from, pinned at the moment it was chosen. */
export type BaseResolution = {
  /** The ref as a person would write it — `main`, `HEAD`, `release/5.1`. */
  ref: string;
  /**
   * Its commit AT RESOLUTION TIME, and the thing the branch is actually minted
   * at. A base is a point in time or it is not a base: between the resolve and
   * the `worktree add` a second console can land a merge, and forking at the
   * NAME would silently move the run's starting point under it.
   */
  sha: string;
  source: BaseSource;
  /**
   * How many commits the LOCAL trunk holds that this base does not (N-7):
   * left out of a root repository's run branch, which forks at origin's copy
   * whatever the local trunk carries. Absent when the local trunk holds none.
   */
  localAhead?: number;
  /** How origin's copy was read, when this base came from a fetch (`resolveRootBase`). */
  fetched?: TrunkFetch;
  /** Why the fetch failed, when it did. */
  detail?: string;
};

export { DEFAULT_BASE_BRANCH, ourWorktreeLock, worktreeLockReason };

/**
 * Tell git this tree is in use, with a reason a person and a sweep can read.
 *
 * `git worktree lock` is the one mechanism git itself offers for "do not
 * remove this", and the console's sweeps are not the only thing it protects
 * against: `git worktree prune` skips a locked tree, and `worktree remove`
 * refuses one. That is the point — the tree a live session is writing in
 * should be hard to delete from any direction, including a person's own
 * `git worktree remove` typed in the wrong terminal.
 *
 * Best effort and silent on failure. A tree that could not be locked is the
 * state every tree was in before this existed: the sweeps' own landed/dirty
 * rules still stand between it and deletion, and failing a checkout because a
 * belt could not be fastened would be the worse trade.
 */
export async function lockTree(root: string, dir: string, reason: string): Promise<boolean> {
  const out = await git(root, ['worktree', 'lock', '--reason', reason, dir]);
  return out.ok;
}

/**
 * Remove a console tree, unlocking it first.
 *
 * 🔴 `git worktree remove` REFUSES a locked tree and `git worktree prune`
 * SKIPS a locked registration — which is exactly what a lock is for, and
 * exactly what turns every one of this module's own removals into a silent
 * no-op the moment locking ships. Measured, not predicted: four
 * `git-strategy.test.ts` cases went red the hour the run tree started locking
 * itself, among them "a registration whose directory an operator deleted is
 * rebuilt", because `prune` would not drop a locked registration for a
 * directory that no longer existed and `worktree add` then refused the path.
 *
 * So the unlock is HERE, inside the one function that removes, rather than at
 * each call site — the `serialised()` rule applied to a second hazard. Whether
 * the tree MAY be removed is a separate question with a separate answer
 * (`lockPermits`), and every caller that has to respect a person's lock asks
 * it first; by the time a path reaches this function the decision is made.
 */
async function removeTree(root: string, dir: string): Promise<GitRun> {
  await unlockTree(root, dir);
  return git(root, ['worktree', 'remove', '--force', dir]);
}

/**
 * Drop registrations whose directory is gone, unlocking a named one first.
 *
 * `prune` skips a locked registration, so the one shape that needs saying is
 * "this directory has gone and its registration is still locked" — a console
 * killed between the lock and the removal. Called with no `dir` it is exactly
 * `git worktree prune`.
 */
async function pruneRegistrations(root: string, dir?: string): Promise<void> {
  if (dir) await unlockTree(root, dir);
  await git(root, ['worktree', 'prune']);
}

/**
 * Give the lock back. Safe on a tree that holds none — git says so and
 * nothing else happens, which is the answer a caller wants when it is
 * unlocking defensively before a remove.
 */
export async function unlockTree(root: string, dir: string): Promise<boolean> {
  const out = await git(root, ['worktree', 'unlock', dir]);
  return out.ok;
}

/**
 * Turn a base-branch WORD into a commit, or into nothing at all.
 *
 * The option table's three shapes, in the order a reader meets them:
 *
 *  - **`origin/HEAD`** (the default) — the remote's copy of the trunk,
 *    `refs/remotes/origin/<trunk>` as the caller's last fetch left it (spelled
 *    `origin/<trunk>`, with `localAhead` when the local trunk holds commits it
 *    lacks), then the local trunk for a repository with no remote copy. This
 *    reads no network: `resolveRootBase` is the caller that fetches first.
 *  - **`head`** — this checkout's HEAD, which is exactly what `ensureCheckout`
 *    did before any of this existed. Kept as a WORD so an operator who wants
 *    the old behaviour can ask for it rather than discovering it.
 *  - **anything else** — a ref, verified. `release/5.1`, a tag, a sha.
 *
 * 🔴 An unresolvable ref answers `undefined`, and the caller must NOT quietly
 * fall back to the trunk. Forking from `main` because the operator's
 * `release/9.9` does not exist puts the run's work on a base nobody chose, and
 * the journal would then report `main` as though that had been the plan — a
 * record that is worse than no record. Silence here is what lets the caller
 * refuse out loud.
 */
export async function resolveBase(
  repo: string, word?: string,
): Promise<BaseResolution | undefined> {
  const asked = String(word ?? '').trim() || DEFAULT_BASE_BRANCH;
  const at = async (ref: string, source: BaseSource): Promise<BaseResolution | undefined> => {
    const sha = await commitOf(repo, ref);
    return sha ? { ref, sha, source } : undefined;
  };

  if (asked.toLowerCase() === 'head') return at('HEAD', 'head');

  if (asked.toLowerCase() === DEFAULT_BASE_BRANCH.toLowerCase()) {
    // 🔴 THE REMOTE'S COPY, never the same-named LOCAL branch (steady-console
    // phase 22, N-7). This arm read `refs/remotes/origin/HEAD` for the trunk's
    // NAME and then answered the local `main` — so the hub's
    // `pe/fleet-zero-2026-12` was cut from a local `main` 310 commits ahead of
    // `origin/main`, two of them private, and could never be pushed.
    const trunk = await defaultBranchOf(repo);
    if (!trunk) return undefined;
    const remote = await commitOf(repo, `refs/remotes/origin/${trunk}`);
    if (remote) {
      const ahead = await localAheadOf(repo, trunk, remote);
      return { ref: `origin/${trunk}`, sha: remote, source: 'origin-head', ...(ahead ? { localAhead: ahead } : {}) };
    }
    return at(trunk, 'trunk');
  }

  return at(asked, 'ref');
}

/**
 * How many commits the local `<trunk>` holds that `sha` lacks — 0 when there
 * is no local trunk, or git cannot count (N-7's `localAhead`).
 */
async function localAheadOf(repo: string, trunk: string, sha: string): Promise<number> {
  const out = await git(repo, ['rev-list', '--count', `${sha}..refs/heads/${trunk}`]);
  const n = out.ok ? Number(out.stdout.trim()) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * The base a NEW run branch in a run's ROOT repository is cut from — the
 * word resolved, FETCHED first for the default (steady-console phase 22, N-7).
 *
 * The rule, exactly: under `origin/HEAD` (the default) the branch forks at
 * `origin/<trunk>` as fetched — or as the last fetch left it when the fetch
 * fails — whatever the local trunk holds, and `localAhead` names how many
 * local-only commits that left out; only a repository with no remote copy of
 * its trunk forks at the local trunk. Under `head` it forks at the checkout's
 * `HEAD` exactly (a person asked for it, local commits and all). A named ref
 * forks at that ref, verified, or resolves to nothing as `resolveBase` does.
 *
 * The root is where the console's own docs commits land (locks, gate
 * approvals, the landing ledger — N-52), so a root branch cut from the local
 * trunk carried them, and any private commit beside them, into a branch meant
 * to be pushed. A submodule mount keeps #383's rule (`freshTrunk` without
 * `root`).
 */
export async function resolveRootBase(repo: string, word?: string): Promise<BaseResolution | undefined> {
  const asked = String(word ?? '').trim() || DEFAULT_BASE_BRANCH;
  if (asked.toLowerCase() !== DEFAULT_BASE_BRANCH.toLowerCase()) return resolveBase(repo, asked);
  const fresh = await freshTrunk(repo, { root: true }).catch(() => null);
  return fresh ? baseOfFresh(fresh) : resolveBase(repo, asked);
}

/** `freshTrunk`'s answer as the base a branch is cut from. */
function baseOfFresh(fresh: FreshTrunk): BaseResolution {
  return {
    ref: fresh.from, sha: fresh.sha, source: fresh.from === fresh.trunk ? 'trunk' : 'origin-head',
    fetched: fresh.fetched,
    ...(fresh.detail ? { detail: fresh.detail } : {}),
    ...(fresh.localAhead ? { localAhead: fresh.localAhead } : {}),
  };
}

/**
 * A LIVE claim the reclaim must not move under — an unexpired lock whose
 * session has not ended, from any plan — with who holds it, for the sentence.
 * The reclaim's fourth precondition (see `reclaimBranch`). Built by the Service
 * from the same lock table the scheduler admits against
 * (`RunnerDeps.occupiedTrees`); this module reads no lock file itself.
 *
 * `tree` is the lock's `worktree=` line when it wrote one — a named place,
 * compared by path. 🔴 ABSENT means the claim never said where its work rides,
 * and the answer is the same one `claimsDisjoint` gives an unqualified claim:
 * it may be riding ANY tree of the repository its scope names, so it holds
 * every tree the caller may move. The designed hand flow writes exactly such
 * a lock (the boot prompt's `claim … --scope … --git` derives no `--here`),
 * and reading it as "occupies nothing" moved that session's clean root — QA
 * round 1's F1 on console-parallel-repaint P1. The Service includes a
 * tree-less lock only when its scope intersects the asking run's, so a claim
 * on an unrelated repository blocks nothing.
 *
 * `owner` lets a runner drop its OWN claims (`autopilot/<runId>`): a run's own
 * lock is never a reason to refuse that run its checkout.
 */
export type OccupiedTree = { tree?: string; by: string; owner?: string };

/** What a reclaim did, or why it did nothing. */
export type Reclaim =
  /** The tree was switched off the run branch, which is now free. */
  | { kind: 'reclaimed'; tree: string; from: string; to: string }
  /** It holds work. NOT touched — the caller refuses `branch-in-use` with these paths. */
  | { kind: 'dirty'; tree: string; paths: string[] }
  /** Not a tree this console may move: somebody else's checkout, or a managed lane. */
  | { kind: 'foreign'; tree: string }
  /**
   * A LIVE lock names this tree: a session is working in it right now, however
   * clean it happens to read at this instant. NOT touched — the caller refuses
   * `branch-in-use` naming the holder.
   */
  | { kind: 'held'; tree: string; by: string }
  /** Nothing to do, or nothing safe to do. The reason is for the journal, not the operator. */
  | { kind: 'skipped'; reason: string };

/** How many dirty paths are worth naming before the list stops being a list. */
const DIRTY_PATH_CAP = 10;

/**
 * How many changed paths the ignored-file probe will ask about.
 *
 * A bound, not a rule: the probe asks git which of the paths a switch would
 * touch are IGNORED here, and a branch pair with ten thousand changed files
 * would otherwise build an argv git refuses. Past the cap the reclaim proceeds
 * — a run branch that far from the trunk is not the shape this protects.
 */
const IGNORED_PROBE_CAP = 200;

/**
 * Take the run branch back from a CLEAN checkout that is sitting on it.
 *
 * The wedge this ends: the console's new-branch strategy tells sessions to
 * check `pe/<slug>` out, so the operator's own root ends up standing on it —
 * and then every later run of that plan meets `branch-in-use` and silently
 * degrades to sharing that same checkout, forever, until a person switches it
 * back by hand. Nobody ever did, because nothing said so. A tree with nothing
 * in it to lose can simply be moved aside, and that is what this does.
 *
 * FOUR preconditions, and every one of them is about not destroying work:
 *
 *  1. **`allowed` names the tree.** The caller passes the trees this console is
 *     entitled to move — the run's own root and, for a mirror, each mount
 *     source. A checkout that is not on that list is somebody else's: another
 *     console's managed lane, a second clone, a person's scratch tree. Moving
 *     one would be the console reaching outside the run it is driving, and the
 *     `foreign` answer exists so the caller can say so rather than guess.
 *     Compared through `realish`, like every other path question here, because
 *     `/tmp` is `/private/tmp` to git and to nobody else.
 *  2. **`status --porcelain` is EMPTY.** Not `diff` — `diff` cannot see the
 *     file a session created and never added, which is exactly what a killed
 *     session leaves behind. Untracked counts as work.
 *  3. **HEAD is the branch's own tip.** A clean tree can still be detached at
 *     a commit that is not on any ref, and switching away from that loses it
 *     with nothing but the reflog to say so. `branchAt` says which branch the
 *     tree stands on; this asks the second half — that standing on it means
 *     HEAD and `refs/heads/<branch>` are the same commit — so `git switch`
 *     genuinely leaves nothing behind.
 *
 *  4. **No LIVE LOCK names the tree.** `occupied` is every unexpired claim's
 *     `worktree=` line whose session has not ended, across every plan — the
 *     same table the scheduler admits against, handed in by the caller
 *     (`RunnerDeps.occupiedTrees`) the way `sweepStale` is handed its pid
 *     probe, so this module reads no lock file and the preflight
 *     (`previewIsolation`) and the decide answer from ONE list. A tree a live
 *     claim names is a tree a session is working in RIGHT NOW, however clean
 *     it reads at this instant — it just committed, it is between two edits —
 *     and moving it puts that session's next commit on the operator's trunk.
 *     Until console-parallel-repaint P1 (QA round 1's F9) dirtiness was the
 *     only guard, which protected a live session's tree most of the time.
 *     Compared through `realish` and segment-wise (`sameGround`), so a claim
 *     naming a mount inside the tree, or the tree by its symlinked spelling,
 *     still holds it.
 *
 * (A fifth read, not a precondition: a file this checkout IGNORES that the
 * target branch TRACKS would be overwritten by the switch without a word, so
 * the paths the switch would touch are probed and such a file refuses as
 * `dirty` — see the end of the function.)
 *
 * Then, and only then, `git switch <default>`. The branch is never deleted and
 * never moved: it is exactly where it was, with one fewer working tree on it,
 * which is the whole point.
 *
 * The CALLER journals the result as `run.isolation-reclaimed {tree, from, to}`
 * — this module holds no journal, by the same rule that keeps `pid.ts`'s probe
 * out of `sweepStale`. Named here anyway so the event and the code that causes
 * it can be found from each other: `docs/journal-events.md` has the row, and
 * `runner-loop.ts` §`reclaimRunBranch` writes it.
 */
export async function reclaimBranch(opts: {
  root: string;
  held: string;
  branch: string;
  /** Trees this console may move — the run root, and every mirror mount source. */
  allowed: Iterable<string>;
  /** Trees live locks name, with their holders. Absent means none are known. */
  occupied?: Iterable<OccupiedTree>;
  /** The trunk to switch to. Resolved from `held` when absent. */
  defaultBranch?: string;
  /**
   * Ask every question and move nothing.
   *
   * The preflight (`previewIsolation`) and the real decide must not have two
   * implementations of "would this be reclaimed" — the whole reason the
   * preflight exists is that it once said *mirror, three mounts* while every
   * actual decide refused `branch-in-use`. One function, one set of
   * preconditions, one flag deciding whether the last line runs.
   */
  dryRun?: boolean;
}): Promise<Reclaim> {
  const tree = realish(opts.held);
  const permitted = new Set([...opts.allowed].map((path) => realish(path)));
  if (!permitted.has(tree)) return { kind: 'foreign', tree };

  // Precondition 4, asked BEFORE the tree is touched by any git read: a live
  // claim on this ground ends the question, whatever `status` would say. A
  // claim that named no tree holds every tree (see `OccupiedTree`).
  const holder = [...(opts.occupied ?? [])]
    .find((claim) => !claim.tree || sameGround(realish(claim.tree), tree));
  if (holder) return { kind: 'held', tree, by: holder.by };

  // It has to still be ON the branch. Between the caller's `checkedOutIn` and
  // this call an operator may have switched it themselves, and switching a
  // tree that is already somewhere else is a change nobody asked for.
  const on = await branchAt(opts.root, tree);
  if (on !== opts.branch) return { kind: 'skipped', reason: `the tree stands on ${on ?? 'a detached HEAD'}` };

  // 🔴 `--untracked-files=normal` is STATED, not left to the default. A repo
  // (or a person's global config) that sets `status.showUntrackedFiles=no`
  // makes the porcelain output silent about exactly the class this check
  // exists for — the file a killed session created and never added — so the
  // tree reads clean and gets moved. Stating the flag costs nothing and takes
  // the answer out of the caller's configuration. NOT `-c …` before the verb:
  // that would put a flag at argv[0] and make the whole call invisible to
  // `never-push.test.ts`, which keys on the verb being first.
  const status = await git(tree, ['status', '--porcelain', '--untracked-files=normal']);
  if (!status.ok) return { kind: 'skipped', reason: 'git could not read the tree status' };
  const paths = status.stdout.split('\n').map((line) => line.slice(3).trim()).filter(Boolean);
  if (paths.length) {
    return { kind: 'dirty', tree, paths: paths.slice(0, DIRTY_PATH_CAP) };
  }

  // Clean, and standing on the branch — but is the branch where HEAD is? See
  // precondition 3.
  const [head, ref] = await Promise.all([
    git(tree, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    git(opts.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${opts.branch}`]),
  ]);
  const at = head.stdout.trim();
  const tip = ref.stdout.trim();
  if (!at || !tip || at !== tip) {
    return { kind: 'skipped', reason: 'HEAD is not the branch tip — there would be commits to lose' };
  }

  const to = opts.defaultBranch ?? await defaultBranchOf(tree);
  if (!to) return { kind: 'skipped', reason: 'the repository names no default branch to switch to' };
  if (to === opts.branch) return { kind: 'skipped', reason: 'the run branch IS the default branch' };

  // 🔴 One more thing a clean tree can lose, and git will not stop it: a file
  // this checkout IGNORES which the target branch TRACKS. `git switch`
  // refuses to clobber an untracked file, and silently overwrites an ignored
  // one — so a `.env` that is gitignored here and committed on the trunk is
  // gone with no message at all. Asked only of the paths the switch would
  // actually touch, so the cost is the size of the diff and not of the tree.
  const changed = await git(tree, ['diff', '--name-only', `HEAD..${to}`]);
  const candidates = changed.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
    .filter((rel) => existsSync(join(tree, rel)))
    .slice(0, IGNORED_PROBE_CAP);
  if (candidates.length) {
    const ignored = await git(tree, ['status', '--porcelain', '--ignored', '--', ...candidates]);
    const clobbered = ignored.stdout.split('\n')
      .filter((line) => line.startsWith('!! '))
      .map((line) => line.slice(3).trim())
      .filter(Boolean);
    if (clobbered.length) {
      return { kind: 'dirty', tree, paths: clobbered.slice(0, DIRTY_PATH_CAP) };
    }
  }

  if (opts.dryRun) return { kind: 'reclaimed', tree, from: opts.branch, to };
  const out = await git(tree, ['switch', to]);
  if (!out.ok) return { kind: 'skipped', reason: firstLine(out.stderr) || 'git switch declined' };
  return { kind: 'reclaimed', tree, from: opts.branch, to };
}

/**
 * Free the run branch from a HAND checkout of this plan (control-tower phase
 * 90, #123 RB-2): a session that met a missing mirror made its own checkout
 * (`.worktrees/hand/<slug>/…`) on the run branch, and the rebuild then refused
 * `branch-in-use` for the run's OWN branch. It is detached where it stands —
 * `git switch --detach` keeps HEAD, the index and every uncommitted file, so
 * nothing in it moves and every commit it made is already on the branch —
 * unless a live claim names it, when a session is in it right now.
 */
export async function detachHandTree(opts: {
  tree: string; branch: string; occupied?: Iterable<OccupiedTree>;
}): Promise<{ kind: 'detached'; tree: string } | { kind: 'held'; tree: string; by: string } | { kind: 'skipped'; reason: string }> {
  const tree = realish(opts.tree);
  const holder = [...(opts.occupied ?? [])]
    .find((claim) => !claim.tree || sameGround(realish(claim.tree), tree));
  if (holder) return { kind: 'held', tree, by: holder.by };
  const on = await git(tree, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (on.stdout.trim() !== opts.branch) return { kind: 'skipped', reason: `the tree stands on ${on.stdout.trim() || 'nothing'}` };
  const out = await git(tree, ['switch', '--detach']);
  return out.ok ? { kind: 'detached', tree } : { kind: 'skipped', reason: firstLine(out.stderr) || 'git switch declined' };
}

/** What a lane reuse did to catch the lane up with the run branch. */
export type LaneResync =
  /** The run branch had `behind` commits this lane lacked; they are in it now. */
  | { kind: 'merged'; behind: number }
  /** git declined, and named the files. The merge was aborted; nothing is lost. */
  | { kind: 'conflict'; behind: number; files: string[]; detail: string }
  /**
   * git declined for a reason that is not a content clash — most often a lane
   * left dirty by a session that was killed mid-edit. NOT a halt: the lane is
   * usable exactly as it stands, it is simply older than the run branch, and
   * refusing to board a phase over an uncommitted file would be a worse answer
   * than boarding it with a stale base and saying so.
   */
  | { kind: 'skipped'; behind: number; detail: string };

/**
 * Catch a REUSED lane up with the run branch before its session boards.
 *
 * Two things go wrong without this, and the first one is the expensive one:
 *
 *  - **A hand-resolved conflict is thrown away.** When a lane's merge conflicts
 *    the run halts and tells the operator to resolve it in `integration/`. They
 *    do, they commit, they press Retry — and Retry reuses the lane at its
 *    pre-resolution fork point, so the phase runs again from before the fix and
 *    conflicts on the same files a second time (or, worse, duplicates the
 *    resolved work). Merging the run branch FORWARD into the lane is what makes
 *    their resolution the lane's own history.
 *  - **A retried lane cannot see its siblings.** Every other lane that landed
 *    while this phase was failing is on the run branch and nowhere else, so a
 *    retry re-ran against a base that had moved on without it.
 *
 * Forward only. This never touches the run branch — `landLane` is the only
 * function that moves it — so a resync cannot lose a sibling's commit, and a
 * conflict here aborts exactly as a landing conflict does.
 */
async function resyncLane(root: string, names: LaneNames): Promise<LaneResync | null> {
  const out = await git(root, ['rev-list', '--count', `${names.laneBranch}..${names.runBranch}`]);
  const behind = Number(out.stdout.trim()) || 0;
  if (!behind) return null;

  const merge = await git(names.dir, ['merge', '--no-edit', names.runBranch]);
  if (merge.ok) return { kind: 'merged', behind };

  const files = await conflictedFiles(names.dir);
  // Safe with no merge in progress: it fails harmlessly and changes nothing.
  await git(names.dir, ['merge', '--abort']);
  const detail = firstLine(merge.stderr) || firstLine(merge.stdout) || 'git merge failed';
  if (!files.length) return { kind: 'skipped', behind, detail };
  return { kind: 'conflict', behind, files, detail };
}

/**
 * A lane's own checkout, branched from the run branch.
 *
 * A lane directory that already exists is REUSED rather than recreated: a
 * retried phase must not lose the commits its first attempt made, and the whole
 * point of keeping the branch is that they are still there. Reuse is also where
 * the lane is caught up with the run branch — see `resyncLane`.
 */
export function acquireLane(
  root: string, names: LaneNames,
  opts?: CheckoutOpts & {
    /**
     * The `git worktree lock` reason to fasten on the lane while it lives —
     * `worktreeLockReason({ kind: 'lane', … })`. Absent leaves the tree
     * unlocked, which is every caller's behaviour before locks existed.
     */
    lock?: string;
  },
): Promise<WorktreeStep & { dir?: string; resync?: LaneResync; locked?: boolean }> {
  // 🔴 Serialised on the INTEGRATION tree, the `landLane` rule applied to the
  // acquisition (many-plans-one-repo phase 8). Two lanes admitted in the same
  // instant — disjoint scopes, `maxParallel: 2` — both reached
  // `ensureIntegration` before either had minted `pe/<slug>`, and the loser's
  // `worktree add -b pe/<slug>` failed with "cannot lock ref: reference
  // already exists". That read as `phase.worktree-failed`, the lane silently
  // shared the root, its session committed on the trunk, and it never landed
  // at all. The same key as the landing's, so a lane is never forked from a
  // run branch mid-merge either.
  return serialised(names.integration, () => acquireLaneBody(root, names, opts));
}

async function acquireLaneBody(
  root: string, names: LaneNames,
  opts?: CheckoutOpts & { lock?: string },
): Promise<WorktreeStep & { dir?: string; resync?: LaneResync; locked?: boolean }> {
  const integration = await ensureIntegration(root, names, opts);
  if (!integration.ok) return integration;
  // Re-fastened on a REUSED lane too, not only a fresh one: a retry adopts the
  // tree its first attempt made, and a lock that only ever went on at creation
  // would leave every retried lane bare — which is exactly the lane most worth
  // protecting, because it is the one that already has commits in it.
  //
  // And SAID, not only done (phase 15): `locked` is whether git accepted the
  // reason, because the runner writes it onto the lane's durable child record
  // on that word alone — a row reading "locked" over a lock git refused would
  // be a string we hoped for, not a fact. Absent when no lock was asked for.
  const lock = async (): Promise<{ locked?: boolean }> => {
    if (!opts?.lock) return {};
    return { locked: await lockTree(root, names.dir, opts.lock) };
  };

  // 🔴 REGISTERED IS NOT ENOUGH — the directory has to be there (WT-3), the
  // same lesson `ensureCheckout` already learned one level up. `git worktree
  // list` keeps printing a registration whose directory an operator deleted
  // (git calls it *prunable*), so registration alone said "adopt this" about
  // nothing at all: `resyncLane`'s `git merge` then failed with ENOENT, which
  // reads as `skipped` — "the lane is usable exactly as it stands" — and the
  // phase boarded a session into a cwd that does not exist.
  if (await isRegistered(root, names.dir)) {
    if (existsSync(names.dir)) {
      const resync = await resyncLane(root, names);
      return { ok: true, dir: names.dir, ...(resync ? { resync } : {}), ...(await lock()) };
    }
    await pruneRegistrations(root, names.dir);
  }
  await mkdir(dirname(names.dir), { recursive: true });

  const exists = await refExists(root, names.laneBranch);
  const args = exists
    ? ['worktree', 'add', names.dir, names.laneBranch]
    : ['worktree', 'add', '-b', names.laneBranch, names.dir, names.runBranch];
  const out = await git(root, args);
  if (!out.ok) return { ok: false, detail: firstLine(out.stderr) || 'git worktree add failed' };
  return { ok: true, dir: names.dir, ...(await lock()) };
}

/**
 * A conflict that is not two edits to the same lines — the kinds no rebase
 * session is asked to settle (many-plans-one-repo decision 17): both sides
 * ADDED a path, one side DELETED what the other edited, or both sides moved
 * a SUBMODULE pointer. Content conflicts are a judgement about text; these
 * are a judgement about intent, and the console halts on them at once.
 */
export type StructuralConflict = { file: string; kind: 'add/add' | 'modify/delete' | 'submodule' };

export type LandResult =
  /** Nothing to land — the lane made no commits. Not a failure. */
  | { kind: 'empty' }
  /** The run branch now contains the lane's commits. */
  | { kind: 'merged'; fastForward: boolean; commits: number }
  /**
   * git could not merge them. The merge was aborted; every commit survives.
   * `structural` names the conflicted paths that are NOT content clashes —
   * present (possibly empty) whenever the tree could be read before the abort.
   */
  | { kind: 'conflict'; files: string[]; detail: string; structural?: StructuralConflict[] }
  /**
   * Somebody else is holding the target tree, and said why.
   *
   * Only the STAGING tree can answer this, and only to a lock this console did
   * not write: an operator resolving a conflict by hand in `pe/integration` is
   * doing the one thing a settle must not interrupt. Not a failure — the run
   * branch is untouched and every commit is on it, so the landing parks
   * (`staging-locked`, phase 8's park kind) and tries again later.
   */
  | { kind: 'locked'; by: string }
  /** Something else went wrong (a missing branch, a wedged git). */
  | { kind: 'failed'; detail: string };

/**
 * How old an `index.lock` must be before nothing could be holding it (one-pool
 * phase 20, #328). A git command holds the lock for the seconds it writes the
 * index; two minutes is a hundred times that, and still far short of the five
 * hours one sat in a run's mirror while nothing said so.
 */
export const INDEX_LOCK_ORPHAN_MS = 2 * 60_000;

/** An `index.lock` no git command is writing: the tree it blocks, its path and its age. */
export type OrphanIndexLock = {
  tree: string; path: string; mtime: string; ageMs: number;
  /**
   * A person may move it aside (steady-console phase 45, #682): nothing holds
   * it and it is older than this console's boot — `movableIndexLock`.
   */
  movable?: boolean;
};

/**
 * The git directory a working tree's index lives in — `.git` itself, or the
 * linked worktree's `gitdir:` — read from disk, never shelled. Null when the
 * directory is not a git working tree.
 */
export function indexDirOf(tree: string): string | null {
  const dotGit = join(tree, '.git');
  try {
    if (statSync(dotGit).isDirectory()) return dotGit;
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    return pointer ? resolve(tree, pointer) : null;
  } catch { return null; }
}

/**
 * Every `index.lock` in `trees` older than `olderThanMs` (#328). Measured: a
 * 0-byte lock in a run's integration mirror, no process holding it, blocked
 * every index write there for ~5 h, and the merge that met it came back
 * `failed` — a kind nothing halts on. A lock this old outlived the command
 * that took it; the caller names it and halts the lane rather than wedge.
 * Never removed here: whether a person's git is mid-write is theirs to say.
 */
export function orphanIndexLocks(
  trees: readonly string[], opts: { now?: number; olderThanMs?: number } = {},
): OrphanIndexLock[] {
  const now = opts.now ?? Date.now();
  const floor = opts.olderThanMs ?? INDEX_LOCK_ORPHAN_MS;
  const out: OrphanIndexLock[] = [];
  const seen = new Set<string>();
  for (const tree of trees) {
    const dir = indexDirOf(tree);
    if (!dir) continue;
    const path = join(dir, 'index.lock');
    if (seen.has(path)) continue;
    seen.add(path);
    let mtimeMs: number;
    try { mtimeMs = statSync(path).mtimeMs; } catch { continue; }
    const ageMs = Math.max(0, now - mtimeMs);
    if (ageMs < floor) continue;
    out.push({ tree, path, mtime: new Date(mtimeMs).toISOString(), ageMs });
  }
  return out;
}

/**
 * May the console remove this orphan `index.lock` itself (N-29)? Only when ALL
 * hold: it blocks one of the run's OWN trees — under `ownRoots`, the mirror
 * (`workRoot`) and its mounts or a lane worktree the console made, never the
 * person's shared checkout — it is 0 bytes, it is older than
 * `INDEX_LOCK_ORPHAN_MS`, and `fileHolders` answers that nothing holds it
 * open. A non-empty lock, a held one, one whose holder read failed (Rule 1)
 * and one outside the run's trees still halt `run-tree-locked`.
 */
export async function removableIndexLock(
  lock: OrphanIndexLock, ownRoots: readonly string[],
  deps: { holders?: (path: string) => FileHolders | Promise<FileHolders> } = {},
): Promise<boolean> {
  const own = ownRoots.some((root) => Boolean(root) && (lock.tree === root || lock.tree.startsWith(root.endsWith('/') ? root : `${root}/`)));
  if (!own || lock.ageMs < INDEX_LOCK_ORPHAN_MS) return false;
  let size: number;
  try { size = statSync(lock.path).size; } catch { return false; }
  if (size !== 0) return false;
  const holders = await (deps.holders ?? fileHolders)(lock.path);
  return Array.isArray(holders) && holders.length === 0;
}

/**
 * May a PERSON be offered "move aside" for this orphan `index.lock`
 * (steady-console phase 45, #682)? Only when nothing holds it open —
 * `fileHolders` answers an empty list; a read that failed is no answer — AND
 * it is older than this console's boot: a lock no live process holds that
 * outlived the process the console was before is debris by both measures,
 * where one taken minutes ago may belong to a person's git between writes.
 * The press re-asks this before it moves anything.
 */
export async function movableIndexLock(
  lock: Pick<OrphanIndexLock, 'path' | 'mtime'>,
  deps: { holders?: (path: string) => FileHolders | Promise<FileHolders>; bootedAt?: number } = {},
): Promise<boolean> {
  const mtime = Date.parse(lock.mtime);
  if (!Number.isFinite(mtime) || mtime >= (deps.bootedAt ?? BOOTED_AT)) return false;
  const holders = await (deps.holders ?? fileHolders)(lock.path);
  return Array.isArray(holders) && holders.length === 0;
}

/**
 * Move an `index.lock` aside — renamed beside itself, never deleted, so the
 * bytes stay for whoever asks what it was (#682). Answers where it went.
 */
export function moveIndexLockAside(path: string, at: number = Date.now()): string {
  const to = `${path}.moved-${new Date(at).toISOString().replace(/[:.]/g, '-')}`;
  renameSync(path, to);
  return to;
}

/**
 * Fold a settled lane's commits into the run branch.
 *
 * Fast-forward first, because the common case — one lane at a time, or two
 * lanes whose second started after the first landed — really is one. Only when
 * that is refused does it make a merge commit, which is the honest record of
 * two branches that diverged.
 *
 * On conflict it ABORTS. A half-merged integration worktree with conflict
 * markers in it is the one state nothing downstream could interpret: the next
 * lane's merge would fail for a reason that has nothing to do with the next
 * lane, and an operator opening the directory would find a mess with no note
 * saying who made it.
 */
/**
 * One merge at a time per TARGET TREE — the mutex both landings needed.
 *
 * 🔴 A working tree has ONE index and ONE `MERGE_HEAD`, and two merges into it
 * at once is not a race that sometimes loses a commit: it is two processes
 * sharing one half-finished merge. Measured (WT-2, SET-1): a conflict blamed on
 * the wrong lane, `merge --abort` taking the OTHER lane's merge with it, and
 * `index.lock` failures returned as `failed` — a kind nothing halts on, so the
 * run carried on with a lane silently unlanded.
 *
 * Keyed by the target directory rather than held on a Runner, because the two
 * callers have different scopes and the tree is what is actually shared: two
 * lanes of one run meet in one `integration/`, and two PLANS' settles meet in
 * the console's single `pe/integration` staging tree. A per-Runner chain would
 * have fixed the first and left the second, which is how the audit found them
 * as two findings. One chain per path fixes both, and a caller cannot forget to
 * take it because it is inside the function that does the merging.
 *
 * The chain never rejects: each link swallows its predecessor's outcome, so one
 * landing that throws cannot wedge every landing after it.
 */
const landing = new Map<string, Promise<unknown>>();

function serialised<T>(dir: string, body: () => Promise<T>): Promise<T> {
  const key = realish(dir);
  const previous = landing.get(key) ?? Promise.resolve();
  const next = previous.then(body, body);
  // Held until it settles, then dropped when nothing newer has taken the key —
  // an unbounded map keyed by path would grow for the life of the console.
  landing.set(key, next.catch(() => undefined));
  void next.catch(() => undefined).then(() => {
    if (landing.get(key) === next) landing.delete(key);
  });
  return next;
}

export function landLane(root: string, names: LaneNames): Promise<LandResult> {
  return serialised(names.integration, () => landLaneBody(root, names));
}

async function landLaneBody(
  root: string, names: LaneNames,
): Promise<LandResult> {
  if (!(await refExists(root, names.laneBranch))) {
    return { kind: 'failed', detail: `the lane branch ${names.laneBranch} does not exist` };
  }
  if (!(await isRegistered(root, names.integration))) {
    const ensured = await ensureIntegration(root, names);
    if (!ensured.ok) return { kind: 'failed', detail: ensured.detail ?? 'no integration worktree' };
  }

  const ahead = await git(root, ['rev-list', '--count', `${names.runBranch}..${names.laneBranch}`]);
  const commits = Number(ahead.stdout.trim()) || 0;
  if (!commits) return { kind: 'empty' };

  const ff = await git(names.integration, ['merge', '--ff-only', names.laneBranch]);
  if (ff.ok) return { kind: 'merged', fastForward: true, commits };

  const merge = await git(names.integration, [
    'merge', '--no-ff', '--no-edit', '-m',
    `Merge ${names.laneBranch} into ${names.runBranch}`, names.laneBranch,
  ]);
  if (merge.ok) return { kind: 'merged', fastForward: false, commits };

  // Conflicted, or refused for another reason. `--abort` is safe either way:
  // with no merge in progress it fails harmlessly and changes nothing. The
  // structural read happens BEFORE the abort, which is the only moment the
  // index still says how each path conflicted.
  const files = await conflictedFiles(names.integration);
  const structural = files.length ? await structuralConflicts(names.integration) : [];
  await git(names.integration, ['merge', '--abort']);
  const detail = firstLine(merge.stderr) || firstLine(merge.stdout) || 'git merge failed';
  if (!files.length) return { kind: 'failed', detail };
  return { kind: 'conflict', files, detail, structural };
}

/**
 * Which conflicted paths are structural, read from the index mid-merge.
 *
 * `status --porcelain`'s two status columns spell the unmerged states: `AA`
 * both added, `DU`/`UD` deleted by one side and modified by the other, `AU`/`UA`
 * added by one side only (a rename or an add against a delete), `DD` both
 * deleted, `UU` both modified. A `UU` whose path is a gitlink (`diff --raw`
 * mode `160000`) is a submodule pointer both sides moved — which git reports
 * as a plain modify/modify and is the one shape no text merge can touch.
 */
async function structuralConflicts(cwd: string): Promise<StructuralConflict[]> {
  const out: StructuralConflict[] = [];
  const status = await git(cwd, ['status', '--porcelain', '--untracked-files=no']);
  if (!status.ok) return out;
  const both: string[] = [];
  for (const line of status.stdout.split('\n')) {
    if (line.length < 4) continue;
    const xy = line.slice(0, 2);
    const file = line.slice(3).trim();
    if (xy === 'AA') out.push({ file, kind: 'add/add' });
    else if (xy === 'DU' || xy === 'UD' || xy === 'AU' || xy === 'UA' || xy === 'DD') out.push({ file, kind: 'modify/delete' });
    else if (xy === 'UU') both.push(file);
  }
  if (both.length) {
    // The unmerged entries as `diff --raw` prints them: `:<mode1> <mode2> …`
    // per path; a gitlink is mode 160000 on the side that holds it.
    const raw = await git(cwd, ['diff', '--raw', '--diff-filter=U', '--', ...both]);
    if (raw.ok) {
      for (const line of raw.stdout.split('\n')) {
        const m = /^:(\d{6}) (\d{6}) .*\t(.+)$/.exec(line);
        if (m && (m[1] === '160000' || m[2] === '160000')) out.push({ file: m[3]!.trim(), kind: 'submodule' });
      }
    }
  }
  return out;
}

/**
 * The console's own staging branch — one per machine, shared by every plan.
 *
 * ONE name, deliberately, and not `pe/<slug>-integration`: the whole value of a
 * staging branch is that several plans' finished work meets on it before
 * anything is pushed, which is what makes an integration settle different from
 * a pull request. A per-plan staging branch would be a second copy of the run
 * branch with nothing to compare it against.
 */
export const STAGING_BRANCH = 'pe/integration';

export type StagingNames = {
  /** `pe/integration` — where finished run branches are folded together. */
  branch: string;
  /** Absolute path of the staging checkout. */
  dir: string;
};

/**
 * Where the staging checkout lives: ONE per console checkout, never per run.
 *
 * git allows a branch exactly one working tree, so a per-run (or per-plan)
 * staging directory would mean the second plan to settle finding
 * `pe/integration` already checked out and refusing — an honest failure, and a
 * useless one, since the whole point is that the branches meet. `consoleDir` is
 * the per-repository state directory (`runs/<instanceId>`), which is the exact
 * scope the branch has: two consoles on two repositories never collide, and two
 * plans in one repository share the tree they are supposed to share.
 */
export function stagingNames(consoleDir: string, repoKey?: string): StagingNames {
  // 🔴 The ROOT keeps `staging/` exactly, with no leaf — byte for byte the
  // path every console that predates this wrote, so a staging tree that
  // already exists is still found and still adopted rather than abandoned
  // beside a new empty one holding the same branch.
  const key = (repoKey ?? '').trim();
  return {
    branch: STAGING_BRANCH,
    dir: key ? join(consoleDir, 'staging', key) : join(consoleDir, 'staging'),
  };
}

/**
 * Fold a finished run's branch into the console's staging tree.
 *
 * `landLane` one level up: same fast-forward-then-merge-then-abort discipline,
 * same guarantee that a conflict destroys nothing — the merge is aborted and
 * every commit is still on `pe/<slug>`, which this never deletes. What differs
 * is only which branch goes into which, and that the target is console-wide.
 *
 * It talks to no remote. That is the strategy's entire safety story: an
 * `integration` settle is the one that ends with the work merged and NOTHING
 * published, so it runs inside the console (`worktree.ts`, merge verbs only)
 * rather than as a session with a push carve-out.
 */
export function landIntegration(
  root: string, opts: { branch: string; staging: StagingNames },
): Promise<LandResult> {
  // Console-wide, because the staging tree is (SET-1): `pe/integration` is ONE
  // branch with ONE checkout shared by every plan of this console, and two
  // settles arriving together met `worktree add` refusing, a conflict blamed on
  // the wrong plan, and `ahead` counts read mid-merge.
  return serialised(opts.staging.dir, () => landIntegrationBody(root, opts));
}

/**
 * The staging checkout, made if it is not there yet — `landIntegration` does
 * this itself, but a MIRROR needs it done in MOUNT order first (phase 8): a
 * submodule's staging tree stands INSIDE the root's (`staging/sub` under
 * `staging/`, the mirror's own shape), and landing deepest-first would create
 * the submodule's before the root's — after which `git worktree add staging`
 * refuses the non-empty directory it finds. Make the trees shallowest-first,
 * then merge deepest-first.
 */
export function ensureStaging(root: string, staging: StagingNames): Promise<WorktreeStep> {
  return serialised(staging.dir, () => ensureCheckout(root, { dir: staging.dir, branch: staging.branch }));
}

async function landIntegrationBody(
  root: string, opts: { branch: string; staging: StagingNames },
): Promise<LandResult> {
  const { branch, staging } = opts;
  if (!(await refExists(root, branch))) {
    return { kind: 'failed', detail: `the run branch ${branch} does not exist` };
  }
  const ensured = await ensureCheckout(root, { dir: staging.dir, branch: staging.branch });
  if (!ensured.ok) {
    return { kind: 'failed', detail: ensured.detail ?? 'no staging worktree' };
  }

  // 🔴 Whose tree is this, right now? The in-process chain above serialises
  // THIS console's settles; it says nothing about a person who has opened the
  // staging tree to resolve a conflict by hand, or about a second console on
  // the same repository. `git worktree lock` is the cross-process answer,
  // because it is the one git itself enforces — and a lock this console did
  // not write is a `locked` result rather than a merge, which is the whole
  // difference between "wait your turn" and "somebody's work destroyed".
  const held = (await checkouts(root)).find((entry) => realish(entry.dir) === realish(staging.dir));
  if (held?.locked !== undefined && !ourWorktreeLock(held.locked)) {
    return { kind: 'locked', by: held.locked || 'no reason given' };
  }

  // Counted against the STAGING branch, not against a merge base: the question
  // is "does this branch hold anything staging does not", and a run whose work
  // is already in there (a re-settle, a resumed run that settled once) must
  // report `empty` rather than making an empty merge commit.
  const ahead = await git(root, ['rev-list', '--count', `${staging.branch}..${branch}`]);
  const commits = Number(ahead.stdout.trim()) || 0;
  if (!commits) return { kind: 'empty' };

  // 🔴 ASK BEFORE TOUCHING THE TREE. `merge --abort` does undo a conflicted
  // merge, and this module has leaned on that since P12 — but an abort is a
  // repair, and a repair can fail: a killed console between the merge and the
  // abort leaves the staging tree holding conflict markers, and the NEXT
  // plan's settle then fails for a reason that has nothing to do with it.
  // `merge-tree --write-tree` merges in MEMORY and says so by exit status, so
  // the tree the other plans share is never entered at all on the one path
  // that would have dirtied it. `radarPair` reads the same command; the output
  // shape is documented there.
  const trial = await git(root, ['merge-tree', '--write-tree', '--name-only', staging.branch, branch]);
  if (!trial.ok) {
    const lines = trial.stdout.split('\n');
    const files: string[] = [];
    for (const raw of lines.slice(1)) {
      const line = raw.trim();
      if (!line) break;
      files.push(line);
    }
    // A `merge-tree` that failed with NO paths is a probe that could not run —
    // an ancient git, an unrelated history — not a verdict. Fall through and
    // let the real merge answer, exactly as this did before the pre-check.
    if (files.length) {
      return {
        kind: 'conflict', files,
        detail: `${branch} and ${staging.branch} would conflict in ${files.join(', ')}`,
      };
    }
  }

  // Ours while the merge runs, so a person opening the staging tree mid-settle
  // finds git refusing rather than a half-finished index.
  await lockTree(root, staging.dir, worktreeLockReason({
    kind: 'staging', slug: branch.replace(/^pe\//, ''), runId: 'settle',
  }));
  try {
    const ff = await git(staging.dir, ['merge', '--ff-only', branch]);
    if (ff.ok) return { kind: 'merged', fastForward: true, commits };

    const merge = await git(staging.dir, [
      'merge', '--no-ff', '--no-edit', '-m', `Merge ${branch} into ${staging.branch}`, branch,
    ]);
    if (merge.ok) return { kind: 'merged', fastForward: false, commits };

    // Aborted, exactly as `landLane` aborts, and for the same reason: a staging
    // tree left holding conflict markers would break the NEXT plan's settle for a
    // reason that has nothing to do with it.
    const files = await conflictedFiles(staging.dir);
    await git(staging.dir, ['merge', '--abort']);
    const detail = firstLine(merge.stderr) || firstLine(merge.stdout) || 'git merge failed';
    if (!files.length) return { kind: 'failed', detail };
    return { kind: 'conflict', files, detail };
  } finally {
    // Always: a settle that threw must not leave the tree locked against the
    // next one, and our own lock is not a protection once nothing is merging.
    await unlockTree(root, staging.dir);
  }
}


/* ================================================================== *
 * The mirror: a run's own checkout of a SUPERPROJECT's repositories.
 *
 * `git worktree add` of a superproject leaves its submodule directories
 * EMPTY, so a run under one cannot hold a single tree of the root. What
 * it CAN hold is one linked worktree per sub-repository its plan
 * actually scopes, laid out at their root-relative paths under the
 * run's `integration/` directory — which is then a plain directory, not
 * a repository. The superproject's own tree, and its recorded gitlink
 * shas, are never touched.
 * ================================================================== */

/** One mounted repository of a mirror. */
export type MirrorMount = {
  /** Root-relative path of the repository — `web-admin`, `app/core`. */
  rel: string;
  /** Absolute path of the shared checkout this mount is a worktree of. */
  source: string;
};

/**
 * The manifest naming what a mirror holds — written LAST, so its presence
 * means the mirror was complete once. A crash mid-build leaves nested
 * checkouts and no manifest, and `detectMirror` reads that shape by walk.
 * `integration/` is not a repository, so the file is invisible to git.
 */
export const MIRROR_MANIFEST = '.pe-mirror.json';

export type MirrorManifest = {
  version: 1;
  runId: string;
  slug: string;
  branch: string;
  mounts: MirrorMount[];
  /**
   * This mirror's mounts are DETACHED — they own no branch at all.
   *
   * Optional, and absent on every manifest written before the detached shape
   * existed, which reads as the branch mirror it was. `branch` still carries
   * the run branch's NAME on a detached manifest, because it is what the run
   * is called and what a person reads on the page; the flag is what decides
   * how the mounts are validated.
   */
  detached?: true;
  /**
   * Where each mount's run branch was forked — or a detached mount was put —
   * and where a boundary refresh last moved an out-of-scope one
   * (measured-console phase 13, #383 #403). The sha a phase reads to tell a
   * stale mount from a current one without asking git, and the fetch's
   * outcome beside it. Optional: absent on every manifest written before it
   * existed, and on an adopted mount nobody forked.
   */
  forks?: MirrorFork[];
  /**
   * The LINKS the console made in a mirror whose root is not mounted
   * (steady-console phase 19, #516) — mirror-relative paths, each a symbolic
   * link to the same path in the shared root: the docs root's `docs/`, a
   * sibling repository the mirror does not mount, a root file
   * (`linkMirrorLayout`). Recorded BEFORE they are made, so a crash between
   * the two leaves a record of a link, never a link nobody recorded; taken
   * away link by link before anything removes the mirror recursively
   * (`unlinkMirrorLayout`). Absent on a mirror whose root is mounted.
   */
  layout?: string[];
};

/**
 * One mount's starting point, as the mirror read it (#383 #403).
 *
 * `from` says WHICH trunk answered: `origin/<trunk>` when the fetch moved the
 * remote copy and the local trunk held nothing it lacked, `<trunk>` otherwise —
 * no remote copy at all (`fetched: 'no-remote'`), a fetch that failed
 * (`'failed'`, with `detail`), or a local trunk carrying commits origin has
 * never seen (`'fetched'`, and `from` the local name).
 */
export type MirrorFork = {
  /** Root-relative mount; `''` is the root. */
  mount: string;
  /** The commit. */
  at: string;
  from: string;
  /**
   * How the trunk was read. Absent only for a ROOT mount cut where the plan's
   * `Base branch:` named (`head`, a ref — N-7), where no trunk was read.
   */
  fetched?: TrunkFetch;
  detail?: string;
  /**
   * Commits the local trunk holds that origin's copy lacks (N-7): left out of
   * the root mount's fork (`from` = `origin/<trunk>`), kept in a submodule
   * mount's (`from` = the local trunk, #383).
   */
  localAhead?: number;
  /** `fork` — a new run branch cut; `detach` — a detached mount placed; `refresh` — moved at a boundary. */
  by: 'fork' | 'detach' | 'refresh';
  /** ISO-8601 instant. */
  when: string;
};

/** Parents before children, so a superproject mounts before what it contains. */
function byMountDepth(a: MirrorMount, b: MirrorMount): number {
  return a.rel.split(sep).length - b.rel.split(sep).length || a.rel.localeCompare(b.rel);
}

/**
 * The `path =` lines of a `.gitmodules`, read with fs — a superproject
 * declares its submodules in an INI whose one key this needs is `path`,
 * and asking git would mean a verb the gate does not list.
 */
export function parseGitmodulesPaths(repoTop: string): string[] {
  try {
    const text = readFileSync(join(repoTop, '.gitmodules'), 'utf8');
    const paths: string[] = [];
    for (const line of text.split('\n')) {
      const m = /^\s*path\s*=\s*(.+?)\s*$/.exec(line);
      if (m && m[1]) paths.push(m[1]);
    }
    return paths;
  } catch {
    return [];
  }
}

/**
 * Is `rel` under `top` reached through a symbolic link — any of its steps one
 * (steady-console phase 19, #516)? A mirror's layout links are, and a walker
 * that followed one would be reading the shared checkout as the run's own.
 */
export async function throughLink(top: string, rel: string): Promise<boolean> {
  let at = top;
  for (const step of rel.split(sep).filter(Boolean)) {
    at = join(at, step);
    if (await lstat(at).then((stats) => stats.isSymbolicLink(), () => false)) return true;
  }
  return false;
}

/** A declared-but-uninitialized submodule that `rel` is (or is under), if any. */
function uninitializedUnder(repoTop: string, rel: string): string | undefined {
  for (const declared of parseGitmodulesPaths(repoTop)) {
    if (rel !== declared && !rel.startsWith(declared + '/')) continue;
    if (!existsSync(join(repoTop, declared, '.git'))) return declared;
  }
  return undefined;
}

export type MountResolution =
  | {
    ok: true; mounts: MirrorMount[]; skipped: string[];
    /**
     * The mounts a scope token NAMES — the repository a token resolves to, the
     * root for a root-meaning token, every mount for `all` (measured-console
     * phase 13, #403). A mount absent from it came in only by the expansion of
     * a mounted superproject: no phase scopes it, the run mounts it to be READ
     * (a sibling's tests read `../<repo>`), and `refreshMirrorMounts` keeps it
     * at the fetched trunk. The rule `unscopedHeads` already judges drift by.
     */
    named: string[];
  }
  | { ok: false; refusal: 'scope-unmapped'; detail: string };

/** How deep a nest of superprojects the expansion will follow. */
const MOUNT_DEPTH_CAP = 5;

/**
 * Which repositories a plan's scope actually lives in.
 *
 * A token mounts the toplevel of the repository CONTAINING its path, so
 * `app/core/src` mounts `app/core`. A token that resolves to the
 * superproject's own tree — `all`, the root's basename, a plain directory —
 * mounts the ROOT, as `rel: ''`. A token that maps to nothing refuses
 * `scope-unmapped`, and a DECLARED submodule that is simply not initialized
 * says so by name, with the command that fixes it.
 *
 * A mounted superproject's scope covers its submodules, so its INITIALIZED
 * ones mount too — recursively, depth-capped — and every one it skips
 * because it is not initialized is named in `skipped` rather than silently
 * left an empty directory.
 *
 * 🔴 The root mount is that same rule applied to the one repository it used to
 * exclude, and it is why `root-scoped` no longer fires. The refusal existed
 * because a linked worktree of a superproject has EMPTY submodule directories
 * — but that is precisely what the recursive expansion above fixes, and it has
 * been fixing it for every NON-root superproject (`app`, holding `app/core`)
 * since the mirror shipped. Refusing the root while mounting `app` was one rule
 * with two answers. A plan whose phases name the root at all — the root's own
 * name beside a submodule path, the ordinary shape of a monorepo-of-submodules
 * plan — could not have an isolated checkout because of it, which is the whole
 * class the mirror was reopened for.
 */
export async function resolveMounts(
  root: string, scopes: Iterable<string>,
): Promise<MountResolution> {
  const top = realish(resolve(root));
  const own = normalizeToken(basename(top));
  const byRel = new Map<string, MirrorMount>();
  let all = false;

  for (const raw of scopes) {
    const token = normalizeToken(raw);
    if (!token) continue;
    if (token === 'all') all = true;
    if (token === 'all' || (own && token === own)) {
      if (!byRel.has('')) byRel.set('', { rel: '', source: top });
      continue;
    }
    const path = realish(resolve(top, token));
    if (path !== top && !path.startsWith(top + sep)) {
      return {
        ok: false, refusal: 'scope-unmapped',
        detail: `the scope token \`${token}\` resolves outside the run root`,
      };
    }
    if (!existsSync(path)) {
      return {
        ok: false, refusal: 'scope-unmapped',
        detail: `the scope token \`${token}\` names nothing on disk under the run root`,
      };
    }
    const at = (await stat(path)).isDirectory() ? path : dirname(path);
    const found = await git(at, ['rev-parse', '--show-toplevel']);
    const repoTop = found.ok ? realish(found.stdout.trim()) : '';
    if (!repoTop) {
      return {
        ok: false, refusal: 'scope-unmapped',
        detail: `the scope token \`${token}\` is not inside a git repository`,
      };
    }
    if (repoTop === top) {
      const declared = uninitializedUnder(top, token);
      if (declared) {
        return {
          ok: false, refusal: 'scope-unmapped',
          detail: `the scope token \`${token}\` names the declared submodule \`${declared}\`, `
            + `which is not initialized — run \`git submodule update --init ${declared}\` `
            + 'in the run root and start the run again',
        };
      }
      // A plain directory of the root — `docs`, `scripts` — is the root's own
      // tree, so it mounts the root. Checked AFTER `uninitializedUnder`, which
      // is the one shape that resolves here and is not the root at all: a
      // deinit'd submodule is an empty directory whose `--show-toplevel`
      // answers the superproject.
      if (!byRel.has('')) byRel.set('', { rel: '', source: top });
      continue;
    }
    // Inside a MOUNTED repository, the same uninitialized question one level
    // down: `app/core` with `app` initialized and `core` not resolves into
    // `app`, and mounting `app` would board the phase into an empty `core/`.
    const inner = path === repoTop ? '' : path.slice(repoTop.length + 1);
    if (inner) {
      const declared = uninitializedUnder(repoTop, inner);
      if (declared) {
        const fix = `${repoTop.slice(top.length + 1)}/${declared}`;
        return {
          ok: false, refusal: 'scope-unmapped',
          detail: `the scope token \`${token}\` reaches through the declared submodule `
            + `\`${fix}\`, which is not initialized — run \`git submodule update --init ${fix}\` `
            + 'in the run root and start the run again',
        };
      }
    }
    const rel = repoTop.slice(top.length + 1);
    if (!byRel.has(rel)) byRel.set(rel, { rel, source: repoTop });
  }

  if (!byRel.size) {
    return {
      ok: false, refusal: 'scope-unmapped',
      detail: 'no scope token of this plan resolves to a repository under the run root',
    };
  }

  // Read BEFORE the expansion below adds the children nobody named.
  const named = [...byRel.keys()];
  const skipped: string[] = [];
  const queue = [...byRel.values()];
  const seen = new Set(queue.map((mount) => mount.source));
  while (queue.length) {
    const mount = queue.shift()!;
    if (mount.rel.split(sep).length >= MOUNT_DEPTH_CAP) continue;
    for (const sub of parseGitmodulesPaths(mount.source)) {
      const childDir = join(mount.source, sub);
      const childRel = join(mount.rel, sub);
      // A mirror's layout LINK is the shared checkout's repository, never one
      // of the run's (steady-console phase 19, #516): not descended into.
      if (await throughLink(mount.source, sub)) continue;
      if (!existsSync(join(childDir, '.git'))) {
        skipped.push(childRel);
        continue;
      }
      const childTop = realish(childDir);
      if (seen.has(childTop)) continue;
      seen.add(childTop);
      if (byRel.has(childRel)) continue;
      const child: MirrorMount = { rel: childRel, source: childTop };
      byRel.set(childRel, child);
      queue.push(child);
    }
  }

  const mounts = [...byRel.values()].sort(byMountDepth);
  return {
    ok: true, mounts, skipped: skipped.sort(),
    named: all ? mounts.map((mount) => mount.rel) : mounts.map((mount) => mount.rel).filter((rel) => named.includes(rel)),
  };
}

/**
 * Something at a mount path that is not this mirror's own worktree
 * (control-tower phase 90, #139): a standalone clone a session made to read a
 * repository (`kind: 'clone'`, a `.git` DIRECTORY), a checkout of something
 * else (`'checkout'`, a `.git` FILE — a stray linked worktree, a submodule
 * `update --init` left), or plain files (`'files'`, no `.git` at all).
 *
 * `clean` is the one question the quarantine asks before moving it by itself:
 * a repository with no uncommitted path and no commit that is on no remote.
 * Plain files are never clean — nothing says whether they are somebody's work.
 */
export type ForeignMount = {
  rel: string;
  dir: string;
  kind: 'clone' | 'checkout' | 'files';
  /** The branch it stands on; absent on a detached HEAD or when git cannot say. */
  branch?: string;
  /** Uncommitted paths (untracked included), capped at `DIRTY_PATH_CAP`. */
  dirty: string[];
  /** Commits on no remote-tracking ref; `null` when git could not count them. */
  unpushed: number | null;
  clean: boolean;
};

/** A foreign mount moved aside, and where to. Never deleted. */
export type Quarantined = ForeignMount & {
  /** `<run>/stale-mounts/<ts>/<mount>` — see `staleMountsDir`. */
  to: string;
  /** A person's press moved it (it was dirty or unpushed); `false` when clean content moved by itself. */
  confirmed: boolean;
};

/**
 * What stands at one mount path, when it is NOT this mirror's worktree.
 *
 * `null` for the three shapes a build may simply use: nothing there, an empty
 * directory (`git worktree add` takes one), and a registered worktree of the
 * mount's own repository (drift is `reattachMirror`'s question, not this one).
 * The ROOT mount is judged only when it is a repository of its own: a plain
 * `integration/` holding other mounts is the mirror itself, and moving it would
 * carry every registered child with it.
 */
export async function inspectMount(source: string, dir: string, rel: string): Promise<ForeignMount | null> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return null;
  }
  if (!entries.length) return null;
  if (await isRegistered(source, dir)) return null;
  let kind: ForeignMount['kind'] = 'files';
  try {
    const dotGit = await lstat(join(dir, '.git'));
    kind = dotGit.isDirectory() ? 'clone' : 'checkout';
  } catch { /* no `.git`: plain files */ }
  if (!rel && kind === 'files') return null;
  if (kind === 'files') {
    return { rel, dir, kind, dirty: entries.slice(0, DIRTY_PATH_CAP), unpushed: null, clean: false };
  }
  // `-C dir` finds the directory's OWN `.git` first, so nothing here reads the
  // superproject around it. A pointer git cannot follow answers `ok: false` —
  // unknown, and unknown is never clean.
  const [head, status, ahead] = await Promise.all([
    git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(dir, ['status', '--porcelain', '--untracked-files=normal']),
    git(dir, ['rev-list', '--count', 'HEAD', '--branches', '--not', '--remotes']),
  ]);
  const branch = head.ok && head.stdout.trim() !== 'HEAD' ? head.stdout.trim() : undefined;
  const dirty = status.ok
    ? status.stdout.split('\n').map((line) => line.slice(3).trim()).filter(Boolean).slice(0, DIRTY_PATH_CAP)
    : ['(git could not read this checkout\'s status)'];
  const count = ahead.ok ? Number.parseInt(ahead.stdout.trim(), 10) : Number.NaN;
  const unpushed = Number.isFinite(count) ? count : null;
  return {
    rel, dir, kind, ...(branch ? { branch } : {}), dirty, unpushed,
    clean: status.ok && dirty.length === 0 && unpushed === 0,
  };
}

/** One line per occupied mount — what a refusal and its errand say. */
export function occupiedSentence(occupied: readonly ForeignMount[]): string {
  const one = (mount: ForeignMount): string => {
    const what = mount.kind === 'clone' ? 'a standalone clone'
      : mount.kind === 'checkout' ? 'a checkout of another repository' : 'files that are not a checkout';
    const state = [
      mount.branch ? `on ${mount.branch}` : '',
      mount.dirty.length ? `uncommitted: ${mount.dirty.join(', ')}` : '',
      mount.unpushed ? `${mount.unpushed} unpushed commit${mount.unpushed === 1 ? '' : 's'}` : '',
      mount.unpushed === null && mount.kind !== 'files' ? 'unpushed commits unknown' : '',
    ].filter(Boolean).join('; ');
    return `${mount.rel || '.'} holds ${what}${state ? ` (${state})` : ''}`;
  };
  return `${occupied.map(one).join(' · ')} — the console moves such content to stale-mounts/ only on a `
    + "person's word (Repair checkout), never deletes it";
}

/**
 * Move a foreign mount aside, into `<run>/stale-mounts/<stamp>/<mount>`.
 *
 * `rename`, never a copy and never a delete: the content keeps every byte and
 * its git directory. A `.git` FILE whose pointer is relative (a submodule's
 * `gitdir: ../.git/modules/x`) would stop resolving after the move, so it is
 * pinned absolute first; a linked worktree is then re-linked from where it now
 * stands (`git worktree repair`, best effort — the files are safe either way).
 */
async function quarantineMount(
  integration: string, mount: ForeignMount, stamp: string, confirmed: boolean,
): Promise<Quarantined> {
  const to = join(staleMountsDir(integration), stamp, mount.rel || '_root');
  await mkdir(dirname(to), { recursive: true });
  if (mount.kind === 'checkout') {
    try {
      const file = join(mount.dir, '.git');
      const pointer = /^gitdir:\s*(.+)$/m.exec(await readFile(file, 'utf8'))?.[1]?.trim();
      if (pointer && !isAbsolute(pointer)) await writeFile(file, `gitdir: ${resolve(mount.dir, pointer)}\n`);
    } catch { /* an unreadable pointer moves as it is */ }
  }
  await rename(mount.dir, to);
  if (mount.kind === 'checkout') await git(to, ['worktree', 'repair']);
  return { ...mount, dir: mount.dir, to, confirmed };
}

/** Where a phase's ERRAND TREE stands: `<root>/.worktrees/hand/<slug>/p<N>-errand`. */
export function errandTreeDir(root: string, slug: string, phase: number): string {
  return join(worktreesRoot(root), 'hand', slug, `p${phase}-errand`);
}

/**
 * A run's mounts from its recorded `mountedRepos`, each a path of the root —
 * the errand tree's answer when no manifest can be read. A pruned run takes its
 * manifest with it, and that is exactly when a person needs the tree: without
 * this it shrank to a bare worktree of the superproject, submodules empty.
 */
export function mountsFromRepos(root: string, rels: readonly string[]): MirrorMount[] {
  return rels.map((rel) => ({ rel, source: realish(rel ? join(root, rel) : root) }));
}

/** One repository of an errand tree, and the commit it stands at. */
export type ErrandMount = {
  rel: string;
  sha: string;
  /** The ref the sha was read from: the PUSHED run branch when there is one. */
  ref: string;
  /** False when the run branch has no remote copy and the local tip was used. */
  pushed: boolean;
};

/**
 * A STABLE tree for a person's errand (control-tower phase 90, #123).
 *
 * Measured: a parked phase's handoff gave the operator `!` lines that `cd` into
 * the run's mirror, and the console pruned that mirror at the end of the very
 * session that wrote them — the production apply lines pointed at a deleted
 * directory. A person's commands need a directory on the PERSON's schedule, not
 * the console's: this makes one under `.worktrees/hand/` — the folder no sweep
 * of this console touches — DETACHED at the pushed tip of the run branch in
 * every repository the run mounts (so it holds no branch and never blocks the
 * run), and locked with a reason that is not the console's own (so no prune
 * takes it). It stays until a person removes it. Pressed again, it is adopted
 * as it stands.
 */
export async function ensureErrandTree(opts: {
  root: string; slug: string; phase: number;
  /** The run's mounts, parents first; absent or empty for a single-repository run. */
  mounts?: readonly MirrorMount[];
}): Promise<{ ok: boolean; dir: string; mounts: ErrandMount[]; adopted: boolean; detail?: string }> {
  const dir = errandTreeDir(opts.root, opts.slug, opts.phase);
  const mounts = opts.mounts?.length
    ? [...opts.mounts].sort(byMountDepth)
    : [{ rel: '', source: realish(opts.root) }];
  const runBranch = `pe/${opts.slug}`;
  const out: ErrandMount[] = [];
  let adopted = true;
  for (const mount of mounts) {
    const at = join(dir, mount.rel);
    const remote = `refs/remotes/origin/${runBranch}`;
    const pushed = await refExists(mount.source, remote);
    const ref = pushed ? remote
      : await refExists(mount.source, `refs/heads/${runBranch}`) ? `refs/heads/${runBranch}`
        : (await defaultBranchOf(mount.source)) ?? 'HEAD';
    const sha = await commitOf(mount.source, ref);
    if (!sha) return { ok: false, dir, mounts: out, adopted: false, detail: `${mount.rel || '.'}: ${ref} names no commit` };
    if (await isRegistered(mount.source, at)) {
      const head = await git(at, ['rev-parse', 'HEAD']);
      out.push({ rel: mount.rel, sha: head.stdout.trim() || sha, ref, pushed });
      continue;
    }
    adopted = false;
    await mkdir(dirname(at), { recursive: true });
    const made = await git(mount.source, ['worktree', 'add', '--detach', at, sha]);
    if (!made.ok) {
      return { ok: false, dir, mounts: out, adopted: false, detail: `${mount.rel || '.'}: ${firstLine(made.stderr) || 'git worktree add failed'}` };
    }
    await lockTree(mount.source, at,
      `errand tree of ${opts.slug} phase ${opts.phase} — a person's checkout; the console never removes it`);
    out.push({ rel: mount.rel, sha, ref, pushed });
  }
  return { ok: true, dir, mounts: out, adopted };
}

/** A filesystem-safe instant for a quarantine directory: `2026-09-26T10-11-23-000Z`. */
function quarantineStamp(now = new Date()): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

/**
 * Build (or adopt) the mirror: one `ensureCheckout` per mount, parents first,
 * every hard-won behavior of the single-repo path inherited per repository —
 * prunable registrations, adopted-tree branch checks, `branch-in-use` by name.
 *
 * All-or-nothing: the first failure tears down every mount THIS call created,
 * deepest first, touches nothing it adopted, and the manifest is written only
 * after the last mount succeeded — so a manifest's presence means the mirror
 * was complete once, and a crash mid-build is a recognisable shape.
 *
 * 🔴 Foreign content at a mount is QUARANTINED before anything is built
 * (control-tower phase 90, #139): a session's clone in an empty mount path made
 * `worktree add` answer `already exists`, and the run lost its isolation for
 * eleven hours. Every mount is inspected first, so a refusal leaves nothing on
 * disk: content that is clean and pushed moves to `stale-mounts/` by itself;
 * anything dirty or unpushed refuses `mount-occupied`, naming each mount and its
 * state, until the caller passes `quarantine: 'confirmed'` — a person's press.
 * Nothing is ever deleted.
 */
export async function ensureMirror(opts: {
  names: LaneNames; runId: string; slug: string; mounts: MirrorMount[];
  /**
   * A person confirmed that dirty or unpushed content at a mount may be moved
   * to `stale-mounts/` (the Repair checkout press). Absent: only clean, pushed
   * content moves, and anything else refuses `mount-occupied`.
   */
  quarantine?: 'confirmed';
  /**
   * Detach every mount instead of standing it on the run branch.
   *
   * Per MOUNT, because a mirror's repositories are unrelated object databases
   * that merely share a ref name: each one detaches at its OWN default
   * branch's head, resolved here. A repository that names no default branch
   * cannot be detached and refuses `worktree-failed` by name — the same
   * all-or-nothing discipline every other step of this function keeps.
   */
  detach?: boolean;
  /**
   * The base the run's own word resolved to for the ROOT mount (`''`) — the
   * Runner's `baseFor`, i.e. `resolveRootBase` (N-7). Used only to cut a NEW
   * run branch there; absent, the root asks `freshTrunk` with `root: true`.
   */
  rootBase?: BaseResolution;
}): Promise<{
  ok: boolean;
  created: string[];
  adopted: string[];
  refusal?: 'branch-in-use' | 'worktree-failed' | 'mount-occupied';
  detail?: string;
  /** Foreign mount content moved to `stale-mounts/` by this call. */
  quarantined: Quarantined[];
  /** On `mount-occupied`: what stands at each mount, untouched, awaiting a person's word. */
  occupied?: ForeignMount[];
  /** Mounts adopted by re-seating a squash-landed branch on what landed (control-tower phase 112, #183). */
  reseated?: Reseat[];
  /** Where THIS call forked or placed each mount, and how the trunk was read (#383) — also in the manifest. */
  forks?: MirrorFork[];
}> {
  const { names, mounts } = opts;
  const created: MirrorMount[] = [];
  const adopted: string[] = [];
  const quarantined: Quarantined[] = [];
  const reseated: Reseat[] = [];

  // 🔴 THE ADOPTION MARKER (#139). The directory is this call's to remove
  // wholesale only when this call MADE it. The failure path used to `rm -rf`
  // `integration/` whenever no mount had been adopted — and "no mount adopted"
  // is exactly the shape of a mirror whose mounts were lost and whose paths a
  // session then filled with clones: the teardown deleted work it never made.
  // A directory that already stood is adopted, and an adopted directory keeps
  // everything this call did not create.
  const madeDir = !existsSync(names.integration);

  const fail = async (refusal: 'branch-in-use' | 'worktree-failed', detail: string) => {
    for (const mount of [...created].sort(byMountDepth).reverse()) {
      await discardFreshDir(mount.source, join(names.integration, mount.rel));
    }
    if (!adopted.length && madeDir) {
      await unlinkMirrorLayout(names.integration);
      await rm(names.integration, { recursive: true, force: true });
      await rm(mirrorManifestPath(names.integration), { force: true });
    }
    // 🔴 …and then PRUNE EACH SOURCE (MIR-1). `discardFreshDir`'s failure was
    // swallowed above and the `rm -rf` runs regardless, so a mount git declined
    // to remove — a dirty tree, a submodule parent, a transient lock — left its
    // registration behind pointing at a directory this teardown has just
    // deleted. That ghost goes on HOLDING `pe/<slug>` in its submodule, and
    // every later run of the plan refuses `branch-in-use` for a checkout nobody
    // can find. Prune is a pure repair — it drops registrations whose directory
    // is gone and touches nothing that exists — so it is unconditional, and it
    // is asked of each MOUNT's own repository because that is where its
    // registration lives.
    for (const source of new Set(mounts.map((mount) => mount.source))) {
      await git(source, ['worktree', 'prune']);
    }
    return { ok: false, created: [], adopted, refusal, detail, quarantined };
  };

  // Every mount path is read BEFORE anything is created or moved, so a refusal
  // leaves the disk exactly as it was found. Parents first: a foreign parent
  // carries its children with it when it moves, and they are not asked twice.
  const foreign: ForeignMount[] = [];
  for (const mount of [...mounts].sort(byMountDepth)) {
    const dir = join(names.integration, mount.rel);
    if (foreign.some((f) => dir.startsWith(`${f.dir}${sep}`))) continue;
    const found = await inspectMount(mount.source, dir, mount.rel);
    if (found) foreign.push(found);
  }
  const confirmed = opts.quarantine === 'confirmed';
  const occupied = foreign.filter((mount) => !mount.clean && !confirmed);
  if (occupied.length) {
    return {
      ok: false, created: [], adopted, refusal: 'mount-occupied', quarantined, occupied,
      detail: occupiedSentence(occupied),
    };
  }

  try {
    await mkdir(names.integration, { recursive: true });
  } catch (error) {
    return {
      ok: false, created: [], adopted, refusal: 'worktree-failed', quarantined,
      detail: (error as Error)?.message ?? 'could not create the mirror directory',
    };
  }

  if (foreign.length) {
    const stamp = quarantineStamp();
    for (const mount of foreign) {
      try {
        quarantined.push(await quarantineMount(names.integration, mount, stamp, !mount.clean));
      } catch (error) {
        return fail('worktree-failed',
          `${mount.rel || '.'}: could not move foreign content to stale-mounts/: ${(error as Error)?.message ?? error}`);
      }
    }
  }

  // 🔴 FETCHED, then forked (measured-console phase 13, #383). Every mount
  // forked from the shared checkout's LOCAL trunk with no fetch, so a run
  // started from whatever the operator last pulled — five days stale, measured
  // — and the fork could never be corrected, since an existing run branch is
  // never moved. Now a mount that needs a NEW run branch (or a detached mount)
  // asks `freshTrunk`: origin's trunk, fetched, unless the local trunk holds
  // commits origin lacks; the local trunk, as before, when there is no remote
  // copy or the fetch fails. Once per repository per build (`trunkMemo`), and
  // never for a mount whose run branch already exists — a resumed run's branch
  // is its work, and fetching for it would be a round trip spent on nothing.
  // Where each one forked is written to the manifest (`forks`).
  //
  // 🔴 THE ROOT (`''`) forks at origin's copy of its trunk whatever the local
  // trunk holds (steady-console phase 22, N-7) — `freshTrunk` with `root`, or
  // the base the run's word named (`opts.rootBase`); a submodule mount keeps
  // #383's rule, the local trunk when it holds commits origin lacks.
  const trunkOf = trunkMemo();
  const forks: MirrorFork[] = [];
  for (const mount of mounts) {
    const dir = join(names.integration, mount.rel);
    const root = mount.rel === '';
    let at: CheckoutAt = { dir, branch: names.runBranch };
    let base: BaseResolution | undefined;
    let fresh: FreshTrunk | null = null;
    if (opts.detach) {
      fresh = await trunkOf(mount.source, { root });
      if (!fresh) {
        return fail('worktree-failed',
          `${mount.rel}: the repository names no default branch to detach at`);
      }
      at = { dir, detachAt: fresh.sha };
    } else if (!(await refExists(mount.source, `refs/heads/${names.runBranch}`))) {
      if (root && opts.rootBase) {
        base = opts.rootBase;
      } else {
        fresh = await trunkOf(mount.source, { root });
        // No trunk at all: `ensureCheckout`'s own fallback (`resolveBase`, then
        // HEAD) decides, exactly as it did before the fetch existed.
        if (fresh) base = baseOfFresh(fresh);
      }
    }
    const made = await ensureCheckout(mount.source, at, base ? { base } : undefined);
    if (made.ok) {
      if (made.created) created.push(mount); else adopted.push(mount.rel);
      if (made.reseated) reseated.push({ ...made.reseated, mount: mount.rel });
      if (fresh && (made.created || opts.detach)) forks.push(forkOf(mount.rel, fresh, opts.detach ? 'detach' : 'fork'));
      else if (!fresh && base && made.created) forks.push(forkAtBase(mount.rel, base));
      continue;
    }
    const detail = `${mount.rel}: ${made.detail ?? 'git worktree add failed'}`;
    const refusal = /already checked out at/.test(made.detail ?? '') ? 'branch-in-use' : 'worktree-failed';
    return fail(refusal, detail);
  }

  // A rebuild keeps what the earlier builds recorded for the mounts it adopted.
  const recorded = mergeForks((await readMirror(names.integration))?.forks ?? [], forks, mounts);
  const manifest: MirrorManifest = {
    version: 1, runId: opts.runId, slug: opts.slug, branch: names.runBranch, mounts,
    ...(opts.detach ? { detached: true as const } : {}),
    ...(recorded.length ? { forks: recorded } : {}),
  };
  try {
    await writeFile(mirrorManifestPath(names.integration), JSON.stringify(manifest, null, 2));
  } catch (error) {
    return fail('worktree-failed',
      (error as Error)?.message ?? 'could not write the mirror manifest');
  }

  return {
    ok: true, created: created.map((mount) => mount.rel), adopted, quarantined,
    ...(reseated.length ? { reseated } : {}),
    ...(forks.length ? { forks } : {}),
  };
}

/**
 * Where the manifest lives: BESIDE the mirror, in the run's own directory,
 * never inside it.
 *
 * 🔴 It used to live at `integration/.pe-mirror.json`, which was harmless
 * while `integration/` was a plain directory the console owned. With the ROOT
 * mount that directory IS a git checkout, and an untracked file in it makes
 * the mount permanently `isDirty` — so `pruneMirror` would keep the root
 * forever, `integration/` would never be removed, and the run's own branch
 * would stay held. A console artifact does not belong inside a repository it
 * is only borrowing. Reads still fall back to the old path so a mirror built
 * by an earlier console still validates instead of being rebuilt.
 */
/**
 * Put back the mounts a mirror has LOST — the repair `mount-missing` makes
 * reachable (control-tower phase 82, #94).
 *
 * The manifest beside the mirror names every mount the run was built with, so
 * the repair is `ensureMirror` over that list again: a mount still standing is
 * adopted as it is, and a lost one is added back on the run branch. Stale
 * registrations are pruned first, because a mount whose directory was deleted
 * without `git worktree prune` still holds the branch, and `worktree add` would
 * refuse `already checked out` for a checkout nobody can find. Never touches a
 * mount that is standing: dirty work in one is exactly what the rest of the
 * mirror was kept for.
 */
export async function repairMirror(
  names: LaneNames, opts: { runId: string; slug: string; quarantine?: 'confirmed' },
): Promise<{
  ok: boolean; created: string[]; detail?: string;
  refusal?: 'branch-in-use' | 'worktree-failed' | 'mount-occupied';
  quarantined?: Quarantined[]; occupied?: ForeignMount[];
}> {
  const manifest = await readMirror(names.integration);
  if (!manifest?.mounts.length) {
    return { ok: false, created: [], detail: 'the mirror has no manifest to rebuild its mounts from' };
  }
  for (const source of new Set(manifest.mounts.map((mount) => mount.source))) {
    await git(source, ['worktree', 'prune']);
  }
  const made = await ensureMirror({
    names, runId: opts.runId, slug: opts.slug, mounts: manifest.mounts,
    ...(manifest.detached ? { detach: true } : {}),
    ...(opts.quarantine ? { quarantine: opts.quarantine } : {}),
  });
  return {
    ok: made.ok, created: made.created,
    ...(made.detail ? { detail: made.detail } : {}),
    ...(made.refusal ? { refusal: made.refusal } : {}),
    ...(made.quarantined.length ? { quarantined: made.quarantined } : {}),
    ...(made.occupied?.length ? { occupied: made.occupied } : {}),
  };
}

export function mirrorManifestPath(integration: string): string {
  return join(dirname(integration), MIRROR_MANIFEST);
}

/**
 * Where a run's quarantined mount content goes: `<run>/stale-mounts/`, BESIDE
 * the mirror like its manifest (control-tower phase 90, #139). Inside the run's
 * own directory so a person finds it next to the tree it came out of, and never
 * inside `integration/`, which the next rebuild owns.
 */
export const STALE_MOUNTS_DIR = 'stale-mounts';

export function staleMountsDir(integration: string): string {
  return join(dirname(integration), STALE_MOUNTS_DIR);
}

/** The manifest for `integration`, when there is one this code once wrote. */
export async function readMirror(integration: string): Promise<MirrorManifest | null> {
  try {
    const text = await readFile(mirrorManifestPath(integration), 'utf8')
      .catch(() => readFile(join(integration, MIRROR_MANIFEST), 'utf8'));
    const parsed = JSON.parse(text) as MirrorManifest;
    if (parsed?.version !== 1 || !Array.isArray(parsed.mounts)) return null;
    if (!parsed.mounts.every((m) => m && typeof m.rel === 'string' && typeof m.source === 'string')) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * The LAYOUT around a mirror's mounts (steady-console phase 19, #516).
 *
 * A mirror whose root is not mounted is a plain directory holding the mounts
 * at their root-relative paths — and nothing else. A line written for the
 * shared checkout climbs out of its repository as the plan's author saw it
 * climb there: `Verify in: apps/backend` and `test -s
 * ../../docs/handoffs/<plan>/x.md`, a parity check reading `../frontend`,
 * a `task` reading the root's `Taskfile.yml`. In the mirror each of those
 * resolved to nothing (#516: nine `../../docs` lines and `CI_REQUIRE_SIBLING`
 * read red in ai-studio-acceptance-fixes phase 5, and the session linked them
 * by hand) — and the boot words already send a session to the shared root for
 * exactly what the mirror does not mount.
 *
 * So the console links them, from `root` (`state.root`): along each mount's
 * path, every entry of the shared root the mirror lacks is linked at the same
 * place in the mirror. Never `.git`, never `.claude` (a session that boards
 * here reads the console's settings, never the shared checkout's local ones —
 * an allow rule there would answer what the run's profile asks), never the
 * manifest, never an entry the mirror itself lives under (`.worktrees/`,
 * whose link would be a cycle),
 * never a step of any mount's path (a repair would `worktree add` through the
 * link into the shared checkout), and never over anything — a mount, a
 * session's file, an earlier link. Idempotent: a boundary calls it again and
 * links only what is new. A mirror whose root IS mounted holds the root's own
 * tree on the run branch and gets nothing (`docs/…` readers go to the docs
 * root by `verifyDirOf` instead, #515).
 *
 * Every link is recorded in the manifest's `layout` before it is made, and
 * `unlinkMirrorLayout` takes each one away before any recursive removal. No
 * walker of a mirror descends a link: `detectMirror`, `foreignReposUnder` and
 * `dependencyDirs` read `Dirent.isDirectory()` (false for a link), the
 * expansion in `resolveMounts` and `configTreesOf` (`git-guard.ts`) skip a
 * path reached through one, and the scope-drift read asks the shared root.
 */
export async function linkMirrorLayout(
  integration: string, root: string, mounts: readonly string[],
): Promise<{ linked: string[]; layout: string[] }> {
  const manifest = await readMirror(integration);
  // No manifest is no mirror this code made; the root mounted is the root's own tree.
  if (!manifest || !mounts.length || mounts.some((rel) => !rel || rel === '.')) {
    return { linked: [], layout: manifest?.layout ?? [] };
  }
  const steps = new Set<string>();
  const mounted = new Set(mounts.map((rel) => rel.split(sep).filter(Boolean).join(sep)));
  for (const rel of mounts) {
    const parts = rel.split(sep).filter(Boolean);
    for (let at = 1; at <= parts.length; at += 1) steps.add(parts.slice(0, at).join(sep));
  }
  const home = realish(integration);
  const holdsMirror = (path: string): boolean => {
    const real = realish(path);
    return real === home || home.startsWith(`${real}${sep}`);
  };
  const planned: { rel: string; source: string; link: string }[] = [];
  for (const rel of [...mounts].sort()) {
    let from = root;
    let to = integration;
    let prefix = '';
    for (const step of rel.split(sep).filter(Boolean)) {
      // A level that is itself a mount is that repository's own checkout:
      // nothing is linked into it (nested mounts, `apps` and `apps/backend`).
      if (prefix && mounted.has(prefix)) break;
      let entries: string[];
      try { entries = await readdir(from); } catch { break; }
      for (const entry of entries) {
        const at = prefix ? join(prefix, entry) : entry;
        if (entry === '.git' || entry === '.claude' || entry === MIRROR_MANIFEST || steps.has(at)) continue;
        if (planned.some((one) => one.rel === at)) continue;
        const source = join(from, entry);
        if (holdsMirror(source)) continue;
        const link = join(to, entry);
        if (await lstat(link).then(() => true, () => false)) continue;
        planned.push({ rel: at, source, link });
      }
      prefix = prefix ? join(prefix, step) : step;
      from = join(from, step);
      to = join(to, step);
      if (!existsSync(to)) break;
    }
  }
  const recorded = manifest.layout ?? [];
  if (!planned.length) return { linked: [], layout: recorded };
  // Recorded first: a crash after this write leaves a record of a link that may
  // not exist (`unlinkMirrorLayout` tolerates that), never an unrecorded link.
  const intent = [...new Set([...recorded, ...planned.map((one) => one.rel)])].sort();
  await writeFile(mirrorManifestPath(integration), JSON.stringify({ ...manifest, layout: intent }, null, 2));
  const linked: string[] = [];
  for (const one of planned) {
    try {
      await symlink(one.source, one.link);
      linked.push(one.rel);
    } catch { /* taken meanwhile, or not linkable: the mirror reads without it */ }
  }
  const layout: string[] = [];
  for (const rel of intent) {
    if (await lstat(join(integration, rel)).then((stats) => stats.isSymbolicLink(), () => false)) layout.push(rel);
  }
  await writeFile(mirrorManifestPath(integration), JSON.stringify({ ...manifest, layout }, null, 2));
  return { linked, layout };
}

/**
 * Take a mirror's layout links away — each one alone, and only while it is
 * still a symbolic link (a session's own file at that path is never touched)
 * — and clear the manifest's record. Before ANY recursive removal of a
 * mirror (#516): nothing may walk from a run's tree into the shared checkout.
 */
export async function unlinkMirrorLayout(integration: string): Promise<string[]> {
  const manifest = await readMirror(integration);
  const recorded = manifest?.layout ?? [];
  const removed: string[] = [];
  for (const rel of [...recorded].sort().reverse()) {
    const link = join(integration, rel);
    if (!(await lstat(link).then((stats) => stats.isSymbolicLink(), () => false))) continue;
    try {
      await rm(link, { force: true });
      removed.push(rel);
    } catch { /* gone meanwhile */ }
  }
  if (manifest && recorded.length) {
    const { layout: _gone, ...rest } = manifest;
    await writeFile(mirrorManifestPath(integration), JSON.stringify(rest, null, 2)).catch(() => {});
  }
  return removed;
}

/**
 * The crash shape: nested checkouts under `integration/` and no manifest.
 * A bounded walk for directories holding a `.git` FILE (a linked worktree's
 * signature); each one's source repository is the MAIN entry of its own
 * `worktree list`, which is how the sweep knows where to return it.
 */
export async function detectMirror(integration: string): Promise<MirrorMount[]> {
  const found: MirrorMount[] = [];
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (depth > MOUNT_DEPTH_CAP + 1) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (rel && entries.some((entry) => entry.name === '.git' && entry.isFile())) {
      const list = await git(dir, ['worktree', 'list', '--porcelain']);
      const main = list.ok
        ? list.stdout.split('\n').find((line) => line.startsWith('worktree '))
        : undefined;
      const source = main ? realish(main.slice('worktree '.length).trim()) : '';
      if (source && source !== realish(dir)) found.push({ rel, source });
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      await walk(join(dir, entry.name), rel ? join(rel, entry.name) : entry.name, depth + 1);
    }
  };
  await walk(integration, '', 0);
  return found.sort(byMountDepth);
}

/**
 * Is this mirror standing, complete, and on the run branch — per MOUNT?
 * The `holding` question `holdsBranch` answers for a single-repo checkout,
 * asked of every repository the manifest names.
 */
export async function validateMirror(integration: string, runBranch: string): Promise<boolean>;
export async function validateMirror(
  integration: string, runBranch: string, opts: { explain: true },
): Promise<MirrorVerdict>;
export async function validateMirror(
  integration: string, runBranch: string, opts?: { explain?: boolean },
): Promise<boolean | MirrorVerdict> {
  const verdict = await mirrorVerdict(integration, runBranch);
  return opts?.explain ? verdict : verdict.ok;
}

/**
 * Why a mirror did not validate — the fact the boolean threw away (MIR-2).
 *
 * 🔴 `false` was all three of "there is no mirror here", "a mount is missing"
 * and "a mount is standing somewhere else", and the caller could only act on
 * the union: rebuild, which refuses `branch-in-use` on the mount still holding
 * the ref, which degrades the whole run to the shared checkout PERMANENTLY.
 * The third case is the one that actually happens — `git submodule update`
 * inside a root mount detaches the sibling submodule mount, measured — and it
 * is the one that is cheap to repair, because a mount that drifted still exists
 * and `git switch` moves it back. Naming it is what makes the repair possible.
 */
export type MirrorVerdict = {
  ok: boolean;
  refusal?: 'no-mirror' | 'mount-missing' | 'mirror-drifted';
  /** Root-relative mounts standing on the wrong branch — the recoverable shape. */
  drifted?: string[];
  /** Root-relative mounts whose directory or registration is gone. */
  missing?: string[];
};

async function mirrorVerdict(integration: string, runBranch: string): Promise<MirrorVerdict> {
  const manifest = await readMirror(integration);
  if (!manifest || !manifest.mounts.length) return { ok: false, refusal: 'no-mirror' };
  const drifted: string[] = [];
  const missing: string[] = [];
  for (const mount of manifest.mounts) {
    const dir = join(integration, mount.rel);
    if (!existsSync(dir) || !(await isRegistered(mount.source, dir))) {
      missing.push(mount.rel);
      continue;
    }
    // A DETACHED mirror's mounts own no branch, so `holdsBranch` would fail
    // every one of them and the run would rebuild a perfectly good mirror on
    // every drive. The question for this shape is the one it can answer:
    // is the mount still a registered worktree standing on no branch at all?
    const on = await branchAt(mount.source, dir);
    if (manifest.detached ? on !== undefined : on !== runBranch) drifted.push(mount.rel);
  }
  if (missing.length) {
    return {
      ok: false, refusal: 'mount-missing', missing,
      ...(drifted.length ? { drifted } : {}),
    };
  }
  if (drifted.length) return { ok: false, refusal: 'mirror-drifted', drifted };
  return { ok: true };
}

/**
 * Put a drifted mount back on the run branch — the repair `mirror-drifted`
 * exists to make reachable.
 *
 * `switch` and not `worktree add`: the tree is there, it is registered, it is
 * this run's, and the only thing wrong with it is the ref it stands on. It
 * refuses a mount holding uncommitted work for the reason every refusal in this
 * module refuses — a `switch` that would carry somebody's edits onto another
 * branch is a change to their work, and a named refusal costs a degrade while a
 * silent one costs the work.
 */
export async function reattachMirror(integration: string, runBranch: string): Promise<{
  ok: boolean; moved: string[]; detail?: string;
  /** Mounts put on what LANDED rather than back on the old tip (control-tower phase 112, #183). */
  reseated: Reseat[];
}> {
  const reseated: Reseat[] = [];
  const manifest = await readMirror(integration);
  if (!manifest) return { ok: false, moved: [], reseated, detail: 'no mirror manifest' };
  const verdict = await mirrorVerdict(integration, runBranch);
  if (verdict.ok) return { ok: true, moved: [], reseated };
  if (verdict.refusal !== 'mirror-drifted') {
    return { ok: false, moved: [], reseated, detail: verdict.refusal ?? 'the mirror is not standing' };
  }
  const moved: string[] = [];
  for (const rel of verdict.drifted ?? []) {
    const mount = manifest.mounts.find((m) => m.rel === rel);
    if (!mount) return { ok: false, moved, reseated, detail: `${rel}: not in the manifest` };
    const dir = join(integration, rel);
    if (await isDirty(dir)) {
      return { ok: false, moved, reseated, detail: `${rel}: the mount holds uncommitted work` };
    }
    // A mount detached ON the trunk over a branch the trunk holds by a squash
    // is #183's shape: switching it back to the pre-squash tip re-reddens every
    // gate that compares the box with the checkout, so the branch is moved to
    // what landed instead (`reseatLandedBranch`, which asks every fence again).
    if (!manifest.detached && (await branchAt(mount.source, dir)) === undefined) {
      const again = await reseatLandedBranch({ source: mount.source, dir, mount: rel, runBranch });
      if (again.reseated) {
        reseated.push(again.reseated);
        moved.push(rel);
        continue;
      }
    }
    // A branch mount whose run branch is GONE was settled before a final
    // phase's §Verification (`settleIdleMirrorBranches`, control-tower phase
    // 62): it was detached at the very commit its branch named, so re-creating
    // the branch where the mount stands puts back exactly what was there — a
    // squash-merged branch's own commits included (phase 89).
    const args = manifest.detached
      ? ['switch', '--detach', 'HEAD']
      : await refExists(dir, `refs/heads/${runBranch}`)
        ? ['switch', runBranch]
        : ['switch', '-c', runBranch];
    const out = await git(dir, args);
    if (!out.ok) {
      return { ok: false, moved, reseated, detail: `${rel}: ${firstLine(out.stderr) || 'git switch failed'}` };
    }
    moved.push(rel);
  }
  return { ok: true, moved, reseated };
}

/**
 * How a settled branch was shown to hold nothing its trunk lacks — one per
 * settled mount, so a deleted branch can always be named and re-created.
 */
export type MergedProof = {
  /** Root-relative mount; `''` is the root. */
  mount: string;
  /**
   * `ancestry` — the tip is reachable from the trunk, 0 commits ahead (the one
   * proof phase 62 knew). `content` — merging the branch into the trunk would
   * change nothing: every change in it is already there, under commits that
   * are not the branch's own (a squash merge, a rebase, a cherry-pick).
   */
  by: 'ancestry' | 'content';
  /** Where it is held: the trunk (`main`), or only its remote copy (`origin/main`). */
  into: string;
  /** The commit the branch named when it was proved — where the mount stands, and what it is re-created at. */
  tip: string;
};

/** What settling a mirror's idle branches did, per mount. */
export type IdleSettle = {
  /** Root-relative mounts now detached, whose `pe/<slug>` was deleted. */
  settled: string[];
  /** Mounts that qualified by their branch and were left standing, with why. */
  kept: { mount: string; reason: string }[];
  /** Why each settled branch could go, in `settled` order. */
  proofs: MergedProof[];
};

/**
 * Does the trunk already HOLD every change `tip` makes (control-tower phase 89,
 * #47)? The settle's whole safety argument, asked of the trunk by name.
 *
 * Two proofs, cheapest first. Ancestry — `rev-list --count <trunk>..<tip>` is
 * 0 — is the fast-forward and the true merge. Content — `merge-tree
 * --write-tree <trunk> <tip>` merges cleanly AND writes the trunk's own tree —
 * is every other way a change reaches a trunk: a SQUASH-merged pull request's
 * commits are on no trunk by identity, so `for-each-ref --merged` never lists
 * one, yet merging it back changes not one path. A trunk that has moved on
 * since still merges back to itself; one that REVERTED a change, or a branch
 * with one more commit, does not. A merge that would conflict is never read as
 * merged: the rule may keep a branch it could have taken, never the reverse.
 * `merge-tree` writes loose objects only and moves nothing (see its entry at
 * the top of this file).
 *
 * Asked of the local trunk, then of `origin/<trunk>`: a pull request merges on
 * the remote, and the local trunk learns of it only on a pull — which is also
 * the ref the fleet's own hygiene judges a branch against.
 */
async function heldByTrunk(
  repo: string, tip: string, trunk: string,
): Promise<Pick<MergedProof, 'by' | 'into'> | null> {
  const trunks = [{ ref: `refs/heads/${trunk}`, into: trunk }];
  if (await refExists(repo, `refs/remotes/origin/${trunk}`)) {
    trunks.push({ ref: `refs/remotes/origin/${trunk}`, into: `origin/${trunk}` });
  }
  for (const { ref, into } of trunks) {
    const ahead = await git(repo, ['rev-list', '--count', `${ref}..${tip}`]);
    if (ahead.ok && ahead.stdout.trim() === '0') return { by: 'ancestry', into };
  }
  for (const { ref, into } of trunks) {
    const [merged, own] = await Promise.all([
      git(repo, ['merge-tree', '--write-tree', ref, tip]),
      git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`]),
    ]);
    const tree = merged.ok ? (merged.stdout.split('\n')[0] ?? '').trim() : '';
    if (tree && own.ok && tree === own.stdout.trim()) return { by: 'content', into };
  }
  return null;
}

/**
 * Delete the run's own branch from every mount where it holds NOTHING the
 * trunk lacks — before a final phase's §Verification (control-tower phase 62,
 * #47; the root and squash merges since phase 89).
 *
 * The mirror mints `pe/<slug>` in every repository it mounts, and in most of
 * them no phase ever commits: the branch sits 0 commits ahead of the trunk,
 * checked out by the mirror, where nothing but the console could delete it. A
 * ship phase whose §Verification judged the checkout's hygiene could therefore
 * never pass while its own run was live — every one of those branches reads as
 * "fully merged; delete it". So the final phase's verification is handed a
 * checkout where they are gone: each such mount is DETACHED at the commit it
 * stands on (a clean tree, so not one file changes) and its branch deleted.
 *
 * 🔴 A branch is a candidate only when its trunk already holds every change in
 * it (`heldByTrunk`): reachable from the trunk, or merging into it without
 * changing a path, which is how a squash-merged pull request is seen at all.
 * Anything else — one change the trunk lacks, a merge that would conflict — is
 * this run's work and never a candidate. A mount holding uncommitted work is
 * kept. The ROOT mount is settled like the others since phase 89: phase 62
 * skipped it because landings commit there, and a root carrying a landing the
 * trunk lacks is refused by that same rule — while a MERGED root branch was the
 * one run-owned ref nobody could clear, because the run's own integration
 * worktree held it. Detaching the root moves no nested mount: a switch to the
 * commit it already stands on touches no gitlink.
 *
 * The delete is always `-d` — never `-D`, which `never-push.test.ts` keeps out
 * of the server — asked where git's own check can mean something. A branch the
 * LOCAL trunk reaches is deleted in the SOURCE repository, whose HEAD makes
 * `-d` a second opinion: if the two ever disagree, git wins, the mount is
 * switched back, and the branch stays. A branch proved by content, or held only
 * by `origin/<trunk>`, is one git's source-side check can never agree to (a
 * squash's commits are reachable from no trunk), so it is asked from the MOUNT,
 * detached at the proved tip: there `-d` deletes only a branch that still names
 * that commit — one that moved after the proof is refused and kept — and the
 * mount's own HEAD keeps the commit reachable for as long as the mirror stands.
 *
 * Undone by `restoreSettledMirror` before any session is spawned into the
 * mirror again, and by `reattachMirror`'s re-mint on the next drive.
 */
export async function settleIdleMirrorBranches(integration: string, runBranch: string): Promise<IdleSettle> {
  const settled: string[] = [];
  const kept: IdleSettle['kept'] = [];
  const proofs: MergedProof[] = [];
  const manifest = await readMirror(integration);
  // A detached mirror owns no branch anywhere, so there is nothing to settle.
  if (!manifest || manifest.detached) return { settled, kept, proofs };
  for (const mount of manifest.mounts) {
    const dir = join(integration, mount.rel);
    if ((await branchAt(mount.source, dir)) !== runBranch) continue;
    const trunk = await defaultBranchOf(mount.source);
    if (!trunk) {
      kept.push({ mount: mount.rel, reason: 'the repository names no trunk to be merged into' });
      continue;
    }
    // Held by the trunk, by ancestry or by content. Anything else is work.
    const tip = await commitOf(mount.source, `refs/heads/${runBranch}`);
    const proof = tip ? await heldByTrunk(mount.source, tip, trunk) : null;
    if (!proof) continue;
    if (await isDirty(dir)) {
      kept.push({ mount: mount.rel, reason: 'the mount holds uncommitted work' });
      continue;
    }
    const detach = await git(dir, ['switch', '--detach']);
    if (!detach.ok) {
      kept.push({ mount: mount.rel, reason: firstLine(detach.stderr) || 'git switch --detach failed' });
      continue;
    }
    const askedIn = proof.by === 'ancestry' && proof.into === trunk ? mount.source : dir;
    const deleted = await git(askedIn, ['branch', '-d', runBranch]);
    if (!deleted.ok) {
      await git(dir, ['switch', runBranch]);
      kept.push({ mount: mount.rel, reason: firstLine(deleted.stderr) || 'git declined the delete' });
      continue;
    }
    settled.push(mount.rel);
    proofs.push({ mount: mount.rel, ...proof, tip });
  }
  return { settled, kept, proofs };
}

/**
 * Put back what `settleIdleMirrorBranches` settled: in each named mount,
 * `pe/<slug>` re-created at the commit the mount stands on, and the mount on
 * it. A settled mount was detached at the very commit its branch named — the
 * root's too, and a squash-merged branch's own tip (phase 89) — so that IS the
 * state before the settle. A mount already back on the branch counts as
 * restored; one on ANOTHER branch, or whose re-created branch points
 * elsewhere, is reported and left alone — a switch that moves a tree is a
 * change to somebody's work.
 */
export async function restoreSettledMirror(
  integration: string, runBranch: string, mounts: readonly string[],
): Promise<{ restored: string[]; failed: { mount: string; reason: string }[] }> {
  const restored: string[] = [];
  const failed: { mount: string; reason: string }[] = [];
  const manifest = await readMirror(integration);
  for (const rel of mounts) {
    const mount = manifest?.mounts.find((m) => m.rel === rel);
    const dir = join(integration, rel);
    if (!mount || !existsSync(dir)) {
      failed.push({ mount: rel, reason: 'the mount is no longer in the mirror' });
      continue;
    }
    const on = await branchAt(mount.source, dir);
    if (on === runBranch) { restored.push(rel); continue; }
    if (on !== undefined) { failed.push({ mount: rel, reason: `the mount stands on ${on}` }); continue; }
    let args = ['switch', '-c', runBranch];
    if (await refExists(dir, `refs/heads/${runBranch}`)) {
      const [tip, head] = await Promise.all([commitOf(dir, `refs/heads/${runBranch}`), commitOf(dir, 'HEAD')]);
      if (!tip || tip !== head) {
        failed.push({ mount: rel, reason: `${runBranch} was re-created at another commit` });
        continue;
      }
      args = ['switch', runBranch];
    }
    const out = await git(dir, args);
    if (out.ok) restored.push(rel);
    else failed.push({ mount: rel, reason: firstLine(out.stderr) || 'git switch failed' });
  }
  return { restored, failed };
}

/* ------------------------------------------------------------------ *
 * Settled means landed (control-tower phase 112, #184 #183)
 * ------------------------------------------------------------------ */

/**
 * Where one repository's run branch stands against the trunk it lands on — the
 * question a run's `finished` answers (control-tower phase 112, #184).
 *
 * A hub run settled `keep` and reported `run.finished {outstanding: []}` while
 * its ROOT repository's `pe/<slug>` held the last two phases' docs, conflicting
 * with `main` in six files and never pushed: "settled" meant the console had
 * stopped, not that the work had landed. This is the proof that makes the word
 * mean the second thing.
 */
export type LandingProof = {
  /** Root-relative mount; `''` is the root (or the one repository of a run without a mirror). */
  mount: string;
  branch: string;
  /** The commit proved: the branch's tip, or where a mount settled before the final verification stands. */
  tip: string;
  /** What it was proved against: `origin/<trunk>`, or `<trunk>` for a repository with no remote copy of it. */
  into: string;
  /**
   * `contained` — the target already holds every change; `ahead` — landing it
   * would change `files`; `conflicted` — merging it would conflict in `files`;
   * `unknown` — git could not answer (`detail`). Only `contained` is landed.
   */
  state: 'contained' | 'ahead' | 'conflicted' | 'unknown';
  /**
   * How a `contained` branch is held: reachable from the target, merging into
   * it changes nothing, or merging into one of the target's own commits
   * changed nothing there — a squash the trunk has moved past (`at`).
   */
  by?: 'ancestry' | 'content' | 'merge-commit';
  /** The trunk commit a `merge-commit` proof found holding the branch — its squash, or its pull request's merge. */
  at?: string;
  /** Whether `origin/<trunk>` was fetched before the proof (#370); absent for a repository with no remote copy. */
  fetched?: 'fetched' | 'failed';
  /**
   * Which copy of the branch `tip` is (steady-console phase 10, N-9): its
   * pushed tip when the local ref is behind it, else the local one
   * (`remoteLandingOf`). Absent on a proof made before it existed.
   */
  from?: LandingFrom;
  /** The paths behind an `ahead` or `conflicted` verdict, capped at `LANDING_FILE_CAP`. */
  files: string[];
  /** The tree `merge-tree --write-tree` wrote, when the merge was clean. */
  tree?: string;
  detail?: string;
};

/** Where the tip a landing proof judged came from — `remoteLandingOf`'s freshest-tip rule. */
export type LandingFrom = 'local' | 'origin';

/** How many paths a landing proof names — a card that lists 400 files lists none. */
const LANDING_FILE_CAP = 20;

/**
 * The ref a landing is proved against: the trunk's REMOTE copy, because a
 * branch merged into a local `main` nobody pushed has landed nowhere anyone
 * else can see — and the fleet's own hygiene judges a branch by
 * `origin/<trunk>` too. The local trunk only for a repository that has no
 * remote copy of it at all.
 *
 * FETCHED first (one-pool phase 21, #370): a run mirror nobody had fetched
 * since its start held `origin/main` two days old, and called a branch the
 * supervisor had squash-merged that morning unlanded. `fetchTrunk` moves the
 * remote-tracking ref of the trunk — and, given one, of the branch being
 * proved (steady-console phase 10, N-9) — and nothing else; a fetch that fails
 * (offline, a remote that refuses) leaves the proof as fresh as the last fetch
 * and says so (`fetched`).
 */
async function landingTarget(repo: string, opts: { fetch?: boolean; branch?: string } = {}): Promise<{
  ref: string; into: string; fetched?: 'fetched' | 'failed'; fetchDetail?: string;
} | null> {
  const trunk = await defaultBranchOf(repo);
  if (!trunk) return null;
  if (!(await refExists(repo, `refs/remotes/origin/${trunk}`))) return { ref: `refs/heads/${trunk}`, into: trunk };
  const target = { ref: `refs/remotes/origin/${trunk}`, into: `origin/${trunk}` };
  if (opts.fetch === false) return target;
  const fetched = await fetchTrunk(repo, trunk, opts.branch);
  return { ...target, fetched: fetched.ok ? 'fetched' : 'failed', ...(fetched.ok ? {} : { fetchDetail: fetched.detail }) };
}

/** How long the landing proof's fetch may take before the proof goes on with what it has. */
const FETCH_TIMEOUT_MS = 30_000;

/** A branch name the one fetch will spell into a refspec: no option, no range, no glob. */
function fetchableBranch(name: string): boolean {
  return /^[A-Za-z0-9._/-]+$/.test(name) && !name.startsWith('-') && !name.includes('..');
}

/**
 * The ONE fetch this console runs (one-pool phase 21, #370): `origin`'s
 * `refs/heads/<trunk>` into `refs/remotes/origin/<trunk>` — plus, at most, the
 * one branch being judged, `refs/heads/<branch>` into
 * `refs/remotes/origin/<branch>` (steady-console phase 10, N-9: a local ref
 * behind its own pushed tip was judged stale) — and nothing else: no tags, no
 * FETCH_HEAD, no submodules, no other ref, a remote-tracking ref and never a
 * local branch. The literal opens with `PROOF_FETCH_ARGV`, and
 * `never-push.test.ts` holds it to that shape, the branch refspec's template
 * and this file.
 *
 * A branch never pushed has no remote ref, and git refuses the WHOLE call for
 * one refspec it cannot find; the trunk is then fetched alone, once — the same
 * argv, one refspec shorter.
 */
async function fetchTrunk(repo: string, trunk: string, branch?: string): Promise<{ ok: boolean; detail?: string }> {
  if (!fetchableBranch(trunk)) {
    return { ok: false, detail: `${JSON.stringify(trunk)} is not a branch name the proof fetches` };
  }
  const refspec = `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`;
  const argv = ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', 'origin', refspec];
  // Written out rather than spread, for `pushRef`'s reason: the scanner sees a literal.
  if (argv.slice(0, PROOF_FETCH_ARGV.length).join('\u0000') !== PROOF_FETCH_ARGV.join('\u0000')) {
    throw new Error('fetchTrunk: the fetch argv drifted from PROOF_FETCH_ARGV (shared/landing-model.js)');
  }
  const branchRefspec = branch && branch !== trunk && fetchableBranch(branch)
    ? `+refs/heads/${branch}:refs/remotes/origin/${branch}`
    : '';
  if (branchRefspec) argv.push(branchRefspec);
  let run = await git(repo, argv, undefined, FETCH_TIMEOUT_MS);
  if (!run.ok && branchRefspec && /couldn't find remote ref/i.test(run.stderr)) {
    argv.pop();
    run = await git(repo, argv, undefined, FETCH_TIMEOUT_MS);
  }
  return run.ok ? { ok: true } : { ok: false, detail: firstLine(run.stderr) || 'git fetch failed' };
}

/** How the trunk a mirror stands on was read: fetched, a fetch that failed, or no remote copy to fetch. */
export type TrunkFetch = 'fetched' | 'failed' | 'no-remote';

/** The trunk a mirror mount forks from or is refreshed to — `freshTrunk`'s answer. */
export type FreshTrunk = {
  /** The branch name — `main`. */
  trunk: string;
  /** What answered — `origin/main` or `main` (see `MirrorFork.from`). */
  from: string;
  sha: string;
  fetched: TrunkFetch;
  detail?: string;
  /**
   * How many commits the local trunk holds that origin's copy lacks (N-7):
   * left OUT of the answer for the root repository (`root: true`), kept IN it
   * for any other — said either way, so the record shows what the fork chose.
   */
  localAhead?: number;
};

/**
 * The trunk a mirror mount should stand on, FETCHED first (measured-console
 * phase 13, #383).
 *
 * Measured: a run forked aws's run branch from the shared checkout's local
 * `main`, last pulled five days before, while `origin/main` was three commits
 * on — and nothing the run did could ever move it. So the trunk is fetched
 * (`fetchTrunk`, the one shaped fetch: `origin`'s trunk into its remote-tracking
 * ref and nothing else, bounded by `FETCH_TIMEOUT_MS`) and the answer is
 * whichever of the two trunks CONTAINS the other:
 *  - `origin/<trunk>` when the local trunk is behind it or equal — the case
 *    the issue measured;
 *  - the local `<trunk>` when it holds commits origin lacks (ahead, or
 *    diverged) — forking at origin would silently drop an operator's unpushed
 *    work, which is a worse base than a stale one;
 *  - the local `<trunk>`, exactly as before this existed, when the repository
 *    has no remote copy of its trunk (no fetch is tried) or the fetch FAILED —
 *    offline, a remote that refuses, a timeout. Never fatal: the failure rides
 *    the answer (`fetched: 'failed'`, `detail`) for the caller to say.
 * `null` only for a repository that names no trunk at all.
 *
 * 🔴 `root: true` — the run's ROOT repository (steady-console phase 22, N-7)
 * — answers `origin/<trunk>` whenever a remote copy exists: fetched, or as the
 * last fetch left it when the fetch fails, and never the local trunk because
 * it is ahead. The hub's root `main` was 310 commits ahead of `origin/main`,
 * two of them private and the rest the console's own docs commits, and a run
 * branch cut from it could never be pushed. What it left out is `localAhead`.
 *
 * The local trunk itself is never moved: the shared checkout is the
 * operator's, and `fetchTrunk` writes the remote-tracking ref alone.
 */
async function freshTrunk(repo: string, opts: { root?: boolean } = {}): Promise<FreshTrunk | null> {
  const trunk = await defaultBranchOf(repo);
  if (!trunk) return null;
  const local = await commitOf(repo, `refs/heads/${trunk}`);
  const remoteRef = `refs/remotes/origin/${trunk}`;
  if (!(await refExists(repo, remoteRef))) {
    return local ? { trunk, from: trunk, sha: local, fetched: 'no-remote' } : null;
  }
  const run = await fetchTrunk(repo, trunk);
  const remote = await commitOf(repo, remoteRef);
  const ahead = async (): Promise<{ localAhead?: number }> => {
    const n = remote && local ? await localAheadOf(repo, trunk, remote) : 0;
    return n ? { localAhead: n } : {};
  };
  if (!run.ok || !remote) {
    const detail = run.detail ?? 'origin names no trunk after the fetch';
    if (opts.root && remote) {
      return { trunk, from: `origin/${trunk}`, sha: remote, fetched: 'failed', detail, ...(await ahead()) };
    }
    if (local) return { trunk, from: trunk, sha: local, fetched: 'failed', detail };
    return remote ? { trunk, from: `origin/${trunk}`, sha: remote, fetched: 'failed', detail } : null;
  }
  if (!local || local === remote) return { trunk, from: `origin/${trunk}`, sha: remote, fetched: 'fetched' };
  const counted = await git(repo, ['rev-list', '--count', `${remote}..${local}`]);
  const n = counted.ok ? Number(counted.stdout.trim()) : NaN;
  const localOnly = Number.isFinite(n) && n > 0 ? { localAhead: n } : {};
  if (opts.root || n === 0) return { trunk, from: `origin/${trunk}`, sha: remote, fetched: 'fetched', ...localOnly };
  // Ahead, diverged, or a count git could not make: the local trunk, as #383
  // rules for a submodule — forking at origin would drop unpushed work.
  return { trunk, from: trunk, sha: local, fetched: 'fetched', ...localOnly };
}

/**
 * `freshTrunk` once per repository per pass — one mirror build, one boundary
 * refresh. A mirror's mounts are distinct repositories, but a repository
 * reached twice (two tokens, a resumed build) must not pay two fetches.
 */
function trunkMemo(): (repo: string, opts?: { root?: boolean }) => Promise<FreshTrunk | null> {
  const seen = new Map<string, Promise<FreshTrunk | null>>();
  return (repo, opts = {}) => {
    const key = `${opts.root ? 'root:' : ''}${realish(repo)}`;
    let answer = seen.get(key);
    if (!answer) {
      answer = freshTrunk(repo, opts).catch(() => null);
      seen.set(key, answer);
    }
    return answer;
  };
}

/** A fork record for the manifest, from the trunk that answered. */
function forkOf(mount: string, fresh: FreshTrunk, by: MirrorFork['by'], at = fresh.sha): MirrorFork {
  return {
    mount, at, from: fresh.from, fetched: fresh.fetched,
    ...(fresh.detail ? { detail: fresh.detail } : {}),
    ...(fresh.localAhead ? { localAhead: fresh.localAhead } : {}),
    by, when: new Date().toISOString(),
  };
}

/** A fork record for the ROOT mount cut at the base the run's word named (`head`, a ref — N-7). */
function forkAtBase(mount: string, base: BaseResolution): MirrorFork {
  return {
    mount, at: base.sha, from: base.ref,
    ...(base.fetched ? { fetched: base.fetched } : {}),
    ...(base.detail ? { detail: base.detail } : {}),
    ...(base.localAhead ? { localAhead: base.localAhead } : {}),
    by: 'fork', when: new Date().toISOString(),
  };
}

/** `prior` with every mount `next` names replaced, kept to the mounts the mirror still has. */
function mergeForks(prior: readonly MirrorFork[], next: readonly MirrorFork[], mounts: readonly MirrorMount[]): MirrorFork[] {
  const live = new Set(mounts.map((mount) => mount.rel));
  const fresh = new Set(next.map((fork) => fork.mount));
  return [...prior.filter((fork) => !fresh.has(fork.mount)), ...next].filter((fork) => live.has(fork.mount));
}

/** What one boundary refresh of a mirror's out-of-scope mounts did (#403). */
export type MirrorRefresh = {
  /** Mounts fast-forwarded to the fetched trunk: from, to, and which trunk answered. */
  moved: { mount: string; from: string; to: string; ref: string }[];
  /** Mounts the refresh should have moved and could not — dirty, a failed fetch, a refused merge. */
  warnings: { mount: string; reason: string }[];
  /** Mounts left alone by design — commits of their own, a mount standing elsewhere. */
  kept: { mount: string; reason: string }[];
};

/**
 * Keep a mirror's OUT-OF-SCOPE mounts at the fetched trunk — called at a phase
 * boundary, with no lane of the run live (measured-console phase 13, #403).
 *
 * Measured: a run mounted MQL52026 — which no phase scoped; the root's
 * expansion brought it in for its siblings to read — at the commit the run
 * started on, and nothing ever moved it while origin went eight commits on. tb's
 * vendored-copy test compared against it and read red for a day. A scoped mount
 * is the run's own work and is never moved here (its branch forked at the
 * fetched trunk, `ensureMirror`); an out-of-scope one — absent from
 * `resolveMounts`'s `named` for the plan's scope, so `all` leaves none — is
 * fast-forwarded to `freshTrunk`'s answer when ALL of these hold:
 *  - it stands where the mirror put it (the run branch, or detached in a
 *    detached mirror) — a mount a person switched is theirs (`kept`);
 *  - the trunk moved past it — a mount at the trunk is left without a word;
 *  - it carries no commit the trunk lacks — such a mount holds work, and is
 *    never moved (`kept`, not a warning: it is the expected shape of a run that
 *    wrote there);
 *  - it is clean — a dirty mount is left alone and WARNED, since a stale tree
 *    is exactly what this exists to end;
 *  - the fetch succeeded — offline, the mount stays as it stands and the
 *    failure is a warning, never a throw.
 * The move is `merge --ff-only`, which moves the branch and the tree together
 * and refuses anything that is not a fast-forward. Every move is written to the
 * manifest's `forks` (`by: 'refresh'`), so the sha a mount stands on is
 * readable without git. A scope that cannot be resolved moves nothing.
 */
export async function refreshMirrorMounts(opts: {
  integration: string; runBranch: string; root: string; scope: Iterable<string>;
}): Promise<MirrorRefresh> {
  const out: MirrorRefresh = { moved: [], warnings: [], kept: [] };
  const manifest = await readMirror(opts.integration);
  if (!manifest?.mounts.length) return out;
  const scope = [...opts.scope];
  if (scope.some((token) => normalizeToken(token) === 'all')) return out;
  const split = partitionScope(opts.root, scope);
  if (!split.inside.length) return out;
  const resolved = await resolveMounts(opts.root, split.inside).catch(() => null);
  if (!resolved?.ok) return out;
  const named = new Set(resolved.named);
  const candidates: MirrorMount[] = [];
  for (const mount of manifest.mounts) {
    if (named.has(mount.rel)) continue;
    const dir = join(opts.integration, mount.rel);
    // A mount that is gone is `mirrorVerdict`'s question, not this one's.
    if (!existsSync(dir) || !(await isRegistered(mount.source, dir))) continue;
    const on = await branchAt(mount.source, dir);
    if (manifest.detached ? on !== undefined : on !== opts.runBranch) {
      out.kept.push({ mount: mount.rel, reason: on ? `stands on ${on}` : 'stands detached' });
      continue;
    }
    candidates.push(mount);
  }
  if (!candidates.length) return out;
  // Every candidate's fetch at once: a hub mounts a dozen repositories nobody
  // scopes, and a boundary that waited on them one by one would wait minutes.
  const trunkOf = trunkMemo();
  // The root mount follows origin's copy alone (N-7): a fast-forward to a local
  // trunk ahead of it would carry local-only commits onto the run branch.
  const trunks = await Promise.all(candidates.map((mount) => trunkOf(mount.source, { root: mount.rel === '' })));
  const refreshed: MirrorFork[] = [];
  for (const [i, mount] of candidates.entries()) {
    const fresh = trunks[i];
    const dir = join(opts.integration, mount.rel);
    if (!fresh) {
      out.kept.push({ mount: mount.rel, reason: 'the repository names no trunk' });
      continue;
    }
    if (fresh.fetched === 'failed') {
      out.warnings.push({
        mount: mount.rel,
        reason: `the trunk could not be fetched (${fresh.detail ?? 'git fetch failed'}); the mount stays as it stands`,
      });
      continue;
    }
    const head = await commitOf(dir, 'HEAD');
    if (!head || head === fresh.sha) continue;
    const own = await git(dir, ['rev-list', '--count', `${fresh.sha}..${head}`]);
    if (!own.ok || own.stdout.trim() !== '0') {
      out.kept.push({ mount: mount.rel, reason: `carries commits ${fresh.from} lacks` });
      continue;
    }
    if (await isDirty(dir)) {
      out.warnings.push({
        mount: mount.rel,
        reason: `holds uncommitted work, so it was not moved to ${fresh.from} at ${fresh.sha.slice(0, 12)}`,
      });
      continue;
    }
    const ff = await git(dir, ['merge', '--ff-only', '--quiet', fresh.sha]);
    if (!ff.ok) {
      out.warnings.push({ mount: mount.rel, reason: firstLine(ff.stderr) || 'git merge --ff-only failed' });
      continue;
    }
    out.moved.push({ mount: mount.rel, from: head, to: fresh.sha, ref: fresh.from });
    refreshed.push(forkOf(mount.rel, fresh, 'refresh'));
  }
  if (refreshed.length) {
    // Best effort: the mounts moved whether or not the record can be written.
    const next: MirrorManifest = { ...manifest, forks: mergeForks(manifest.forks ?? [], refreshed, manifest.mounts) };
    await writeFile(mirrorManifestPath(opts.integration), JSON.stringify(next, null, 2)).catch(() => undefined);
  }
  return out;
}

/** How many of the trunk's own commits the merge-commit proof reads back, newest first. */
const MERGE_COMMIT_SCAN = 100;

/**
 * Prove one commit against a landing target — TREE containment, never `git
 * cherry` (whose patch-id matching misses a squash that also resolved a
 * conflict, and calls a reverted change landed). Cheapest first:
 *  - ancestry: `rev-list --count <target>..<tip>` is 0 — a fast-forward or a
 *    true merge;
 *  - content: `merge-tree --write-tree <target> <tip>` merges cleanly AND
 *    writes `<target>^{tree}` — every change is already there under other
 *    commits (a squash, a rebase, a cherry-pick).
 * A clean merge that writes any other tree is `ahead`, naming the paths it
 * would change (`diff --name-only` of the two trees); exit 1 with paths is
 * `conflicted`, naming them. `merge-tree` writes loose objects only and moves
 * no ref (its entry at the top of this file).
 */
async function proveLanding(
  repo: string, tip: string, target: { ref: string; into: string; fetched?: 'fetched' | 'failed'; fetchDetail?: string },
): Promise<Omit<LandingProof, 'mount' | 'branch'>> {
  const base = {
    tip, into: target.into, files: [] as string[],
    ...(target.fetched ? { fetched: target.fetched } : {}),
    ...(target.fetchDetail ? { detail: `the fetch failed (${target.fetchDetail}); proved against the last fetch` } : {}),
  };
  const verdict = await proveContent(repo, tip, target, base);
  if (verdict.state !== 'ahead' && verdict.state !== 'conflicted') return verdict;
  // A squash the trunk has moved past (one-pool phase 21, #336): the squash
  // commit held every change of the branch the moment it landed, and later
  // commits on the trunk — another merge, an edit to the same file — make
  // merging the branch into the trunk's HEAD change something again.
  const held = await mergeCommitHolding(repo, tip, target.ref);
  return held ? { ...base, state: 'contained', by: 'merge-commit', at: held.at, tree: held.tree } : verdict;
}

/**
 * The newest of the trunk's own first-parent commits since the branch forked
 * (at most `MERGE_COMMIT_SCAN`) into which merging the branch changes nothing
 * — the squash, or the pull request's merge commit — or null. The same
 * `merge-tree` equality as the content proof, asked of a commit the trunk
 * holds rather than of its head.
 */
async function mergeCommitHolding(repo: string, tip: string, ref: string): Promise<{ at: string; tree: string } | null> {
  // The trunk's commits the branch does not reach — everything since the fork —
  // each with its own tree, from ONE process (#681: a `rev-parse <commit>^{tree}`
  // per commit was a hundred spawns here, and the merges a hundred more).
  const listed = await git(repo, ['rev-list', '--first-parent', `--max-count=${MERGE_COMMIT_SCAN}`, '--format=%H %T', ref, `^${tip}`]);
  if (!listed.ok) return null;
  const commits: { commit: string; tree: string }[] = [];
  for (const raw of listed.stdout.split('\n')) {
    const line = raw.trim();
    // `rev-list --format` heads each entry with a `commit <oid>` line.
    if (!line || line.startsWith('commit ')) continue;
    const [commit, tree] = line.split(' ');
    if (commit && tree) commits.push({ commit, tree });
  }
  if (!commits.length) return null;

  if (mergeTreeBatch !== false && commits.length > 1) {
    // Every merge of the scan in one process, in the trunk's own order.
    const batch = await gitFed(
      repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '--stdin'],
      commits.map((entry) => `${entry.commit} ${tip}\n`).join(''),
    );
    const merges = batch.ok ? readMergeBatch(batch.stdout) : null;
    if (merges && merges.length === commits.length) {
      mergeTreeBatch = true;
      for (let i = 0; i < commits.length; i += 1) {
        if (merges[i]!.clean && merges[i]!.tree === commits[i]!.tree) return { at: commits[i]!.commit, tree: commits[i]!.tree };
      }
      return null;
    }
    // Not an answer for every commit: a git before 2.40 has no `--stdin`
    // (a usage error, exit 129 — remembered, so it is asked once), or one
    // merge died and took the rest with it. One at a time, then, as before.
    if (mergeTreeBatch === undefined && batch.code === 129) mergeTreeBatch = false;
  }
  for (const entry of commits) {
    const merged = await git(repo, ['merge-tree', '--write-tree', '--name-only', entry.commit, tip]);
    const tree = (merged.stdout.split('\n')[0] ?? '').trim();
    if (merged.ok && tree && tree === entry.tree) return { at: entry.commit, tree };
  }
  return null;
}

/** `false` once this machine's git refused `merge-tree --stdin`; `true` once it answered a whole batch. */
let mergeTreeBatch: boolean | undefined;

/** Test seam: forget what was learned about `merge-tree --stdin`, or pin it (`false` is a git before 2.40). */
export function setMergeTreeBatch(value: boolean | undefined): boolean | undefined {
  const previous = mergeTreeBatch;
  mergeTreeBatch = value;
  return previous;
}

/**
 * `git merge-tree --write-tree --name-only --no-messages --stdin`, read: per
 * merge, NUL-separated, `1` (clean) or `0` (conflicted), the tree it wrote,
 * the conflicted paths if any, and an empty field that closes the record.
 * Null when the stream is anything else — a caller then asks one merge a
 * process, which is the answer it trusts.
 */
export function readMergeBatch(stdout: string): { clean: boolean; tree: string }[] | null {
  const fields = stdout.split('\u0000');
  const out: { clean: boolean; tree: string }[] = [];
  let i = 0;
  while (i < fields.length) {
    const status = fields[i];
    if (status === '' && i === fields.length - 1) break;
    if (status !== '0' && status !== '1') return null;
    const tree = fields[i + 1] ?? '';
    if (!/^[0-9a-f]{40,64}$/.test(tree)) return null;
    i += 2;
    while (i < fields.length && fields[i] !== '') i += 1;
    if (i >= fields.length) return null;
    i += 1;
    out.push({ clean: status === '1', tree });
  }
  return out;
}

/** The ancestry and content halves of `proveLanding`, against the target's head. */
async function proveContent(
  repo: string, tip: string, target: { ref: string; into: string },
  base: { tip: string; into: string; files: string[]; fetched?: 'fetched' | 'failed'; detail?: string },
): Promise<Omit<LandingProof, 'mount' | 'branch'>> {
  const ahead = await git(repo, ['rev-list', '--count', `${target.ref}..${tip}`]);
  if (ahead.ok && ahead.stdout.trim() === '0') return { ...base, state: 'contained', by: 'ancestry' };
  const [merged, own] = await Promise.all([
    git(repo, ['merge-tree', '--write-tree', '--name-only', target.ref, tip]),
    git(repo, ['rev-parse', '--verify', '--quiet', `${target.ref}^{tree}`]),
  ]);
  const lines = merged.stdout.split('\n');
  const tree = (lines[0] ?? '').trim();
  const trunkTree = own.stdout.trim();
  if (merged.ok && tree && own.ok) {
    if (tree === trunkTree) return { ...base, state: 'contained', by: 'content', tree };
    const changed = await git(repo, ['diff', '--name-only', trunkTree, tree]);
    const files = changed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
    return { ...base, state: 'ahead', tree, files: files.slice(0, LANDING_FILE_CAP) };
  }
  // Exit 1 IS the conflict answer: `<tree>`, the conflicted paths, a blank
  // line, then git's prose — only the middle section is data (`radarPair`).
  if (!merged.ok && lines.length > 1) {
    const files: string[] = [];
    for (const raw of lines.slice(1)) {
      const line = raw.trim();
      if (!line) break;
      files.push(line);
    }
    if (files.length) return { ...base, state: 'conflicted', files: files.slice(0, LANDING_FILE_CAP) };
  }
  return {
    ...base, state: 'unknown',
    detail: firstLine(merged.stderr) || firstLine(ahead.stderr) || base.detail || 'git could not merge the two trees in memory',
  };
}

/**
 * Is this branch landed — judged on the REMOTE's word (steady-console phase 10,
 * N-9)? The ONE comparison a landing makes, and the one phase 22 re-proves an
 * unlanded run with:
 *  1. fetch first — the trunk and this branch's own remote ref, in one call of
 *     the one fetch shape (`fetchTrunk`); a fetch that fails compares the refs
 *     as they stand and says `fetched: 'failed'`, never a clean word from a ref
 *     it could not refresh;
 *  2. the FRESHEST tip — `origin/<branch>` when the local tip is its ancestor
 *     (a branch finished and pushed from another clone, the local ref left
 *     behind), else the local tip (`from`);
 *  3. judged against `origin/<trunk>` — never a local trunk while the remote
 *     copy exists — by ancestry, content and the merge-commit scan
 *     (`proveLanding`), so a squash reads as landed.
 * `tip` proves a given commit as the local copy (a mount settled detached).
 * Null when there is nothing to prove: no tip, local or pushed.
 */
export async function remoteLandingOf(repo: string, branch: string, opts: {
  /** `false` compares the refs as they stand, fetching nothing. */
  fetch?: boolean;
  /** The local copy's commit, when it is not `refs/heads/<branch>`. */
  tip?: string;
} = {}): Promise<(Omit<LandingProof, 'mount'> & { from: LandingFrom }) | null> {
  const target = await landingTarget(repo, { fetch: opts.fetch !== false, branch });
  const local = opts.tip ?? await commitOf(repo, `refs/heads/${branch}`);
  const pushed = target?.ref.startsWith('refs/remotes/') && fetchableBranch(branch)
    ? await commitOf(repo, `refs/remotes/origin/${branch}`)
    : null;
  // The local tip is behind (or at) the pushed one when it has nothing the
  // pushed tip lacks; a local tip with work of its own is the fresher copy.
  const behind = Boolean(pushed && local && pushed !== local)
    && (await git(repo, ['rev-list', '--count', `${pushed}..${local}`])).stdout.trim() === '0';
  const from: LandingFrom = pushed && (!local || behind) ? 'origin' : 'local';
  const tip = from === 'origin' ? pushed : local;
  if (!tip) return null;
  if (!target) {
    return { branch, tip, into: '', state: 'unknown', files: [], detail: 'the repository names no trunk to land on', from };
  }
  return { branch, ...(await proveLanding(repo, tip, target)), from };
}

/**
 * The landing proof for every repository a run owns a branch in: each mount
 * of its mirror, the root's included, or the run's one repository — each one
 * proved by `remoteLandingOf`.
 *
 * A repository where the branch does not exist holds nothing of the run's and
 * is skipped — except a mount `settleIdleMirrorBranches` settled before the
 * final phase's §Verification: its branch was deleted on a proof against the
 * LOCAL trunk too, which is not a landing, so the commit the mount stands
 * detached at is proved again here.
 */
export async function landingProofs(opts: {
  root: string; runBranch: string;
  /** Root-relative mounts; absent or empty for a run with one repository. */
  mounts?: readonly string[];
  /** The mirror, to read a settled mount's commit from. */
  integration?: string;
  /** Mounts the idle settle detached (`RunState.mirrorSettled.mounts`). */
  settled?: readonly string[];
  /** `false` proves against the remote-tracking ref as it stands, fetching nothing (#370's fetch is the default). */
  fetch?: boolean;
}): Promise<LandingProof[]> {
  const out: LandingProof[] = [];
  for (const rel of opts.mounts?.length ? opts.mounts : ['']) {
    const source = rel ? join(opts.root, rel) : opts.root;
    let tip = await commitOf(source, `refs/heads/${opts.runBranch}`);
    if (!tip && opts.integration && opts.settled?.includes(rel)) {
      const dir = rel ? join(opts.integration, rel) : opts.integration;
      if (existsSync(dir)) tip = await commitOf(dir, 'HEAD');
    }
    if (!tip) continue;
    const proof = await remoteLandingOf(source, opts.runBranch, { fetch: opts.fetch !== false, tip });
    if (proof) out.push({ mount: rel, ...proof });
  }
  return out;
}

/**
 * What `landingProofs` is asked about one RUN (steady-console phase 22, #519):
 * its run branch in each repository it mounts (or its one repository), the
 * mirror a settled mount's commit is read from, and the mounts the idle settle
 * detached. The park that writes `unlanded` (`parkUnlanded`) and Recover's
 * re-proof (`recoverPlan`) both build their question here, so the fetch-first,
 * squash-aware comparison answers the same for the press as for the park.
 */
export function landingProofInputs(
  state: { root: string; mountedRepos?: readonly string[]; workRoot?: string; mirrorSettled?: { mounts: readonly string[] } },
  names: { runBranch: string },
): Parameters<typeof landingProofs>[0] {
  const mounts = state.mountedRepos?.length ? state.mountedRepos : undefined;
  return {
    root: state.root, runBranch: names.runBranch,
    ...(mounts ? { mounts } : {}),
    ...(mounts && state.workRoot ? { integration: state.workRoot } : {}),
    ...(state.mirrorSettled?.mounts.length ? { settled: state.mirrorSettled.mounts } : {}),
  };
}

/**
 * Unset ONE git configuration entry — `key` at exactly `value` — in the file
 * that holds it (steady-console phase 22, #460): the console's one config
 * WRITE, for a person's *Remove it and retry* on configuration a session
 * planted in its run tree, and so here, in the module every repository write
 * of the console lives in (`never-push.test.ts` names this one form beside the
 * `--list` read). `--fixed-value` matches the value as written, never as a
 * pattern; `--file` touches that file and no other scope. The caller reads the
 * file back for its verdict (`git-guard.ts` `unsetPlanted`).
 */
export async function unsetConfigEntry(tree: string, file: string, key: string, value: string): Promise<GitRun> {
  return git(tree, ['config', '--file', file, '--fixed-value', '--unset-all', key, value]);
}

/** What re-seating one repository's run branch on what landed did. */
export type Reseat = {
  mount: string;
  branch: string;
  /** The tip the branch named before — the pre-squash commit, kept in the reflog and on this line. */
  from: string;
  /** The commit it names now: the landing target's. */
  to: string;
  into: string;
  /** Always `content`: only a branch the trunk holds under OTHER commits is re-seated. */
  by: 'content';
  /** The tree the proof wrote — `<into>^{tree}`. */
  tree?: string;
};

/**
 * Is this run branch landed by a SQUASH — its own commits on no trunk, every
 * change of theirs held by the trunk's tree? The one shape a re-seat repairs:
 * a branch the trunk reaches by ancestry is merged with its own commits, and
 * stays usable as it is.
 */
async function squashLanded(repo: string, runBranch: string): Promise<{
  tip: string; target: { ref: string; into: string }; landed: string; tree?: string;
} | null> {
  const tip = await commitOf(repo, `refs/heads/${runBranch}`);
  // No fetch: a re-seat runs at every boundary, and reads the last fetch the proof made.
  const target = tip ? await landingTarget(repo, { fetch: false }) : null;
  if (!tip || !target) return null;
  // The content proof alone: a re-seat repairs only a `content` squash, so the
  // merge-commit scan (`proveLanding`'s third half) would be spent for nothing.
  const proof = await proveContent(repo, tip, target, { tip, into: target.into, files: [] });
  if (proof.state !== 'contained' || proof.by !== 'content') return null;
  const landed = await commitOf(repo, target.ref);
  return landed && landed !== tip ? { tip, target, landed, ...(proof.tree ? { tree: proof.tree } : {}) } : null;
}

/** Does `target` reach the commit `dir` stands at? */
async function reachedBy(dir: string, ref: string): Promise<string | null> {
  const head = await commitOf(dir, 'HEAD');
  if (!head) return null;
  const beyond = await git(dir, ['rev-list', '--count', `${ref}..${head}`]);
  return beyond.ok && beyond.stdout.trim() === '0' ? head : null;
}

/**
 * Re-seat a SQUASH-landed run branch on what landed (control-tower phase 112,
 * #183).
 *
 * A release phase squash-merged `pe/<slug>`, CD deployed `main`, and the run's
 * own mirror stayed on the pre-squash branch — so every gate that compares the
 * box with the CHECKOUT (`task drift:*`) was structurally red in the run's own
 * tree, and the session's only way out (detaching its mirror at `origin/main`)
 * got the next boarding refused. Once the trunk holds every change of the
 * branch by content, `git switch --no-track -C <branch> <target>` puts the
 * branch where its work now lives. Four fences, each a reason to leave it:
 *  - the proof: `squashLanded` — the branch holds commits the target does not,
 *    and merging them into it changes nothing;
 *  - the mount stands on the branch, or DETACHED at a commit the target reaches
 *    (what #183's session did) — never on another branch;
 *  - the mount holds no uncommitted work (`isDirty`): a switch that carries
 *    somebody's edits onto another commit is a change to their work;
 *  - git's own refusal, when the branch is checked out somewhere else.
 * Nothing is lost: the old tip is named on the caller's journal line and stays
 * in the reflog, and every change in it is on the target by the proof.
 */
export async function reseatLandedBranch(opts: {
  source: string; dir: string; mount: string; runBranch: string;
}): Promise<{ reseated?: Reseat; skipped?: string }> {
  const landed = await squashLanded(opts.source, opts.runBranch);
  if (!landed) return { skipped: 'not landed by a squash' };
  const on = await branchAt(opts.source, opts.dir);
  if (on !== undefined && on !== opts.runBranch) return { skipped: `the checkout stands on ${on}` };
  if (on === undefined && !(await reachedBy(opts.dir, landed.target.ref))) {
    return { skipped: `the checkout is detached at a commit ${landed.target.into} does not reach` };
  }
  if (await isDirty(opts.dir)) return { skipped: 'the checkout holds uncommitted work' };
  const moved = await git(opts.dir, ['switch', '--no-track', '-C', opts.runBranch, landed.target.ref]);
  if (!moved.ok) return { skipped: firstLine(moved.stderr) || 'git switch failed' };
  return {
    reseated: {
      mount: opts.mount, branch: opts.runBranch, from: landed.tip, to: landed.landed,
      into: landed.target.into, by: 'content', ...(landed.tree ? { tree: landed.tree } : {}),
    },
  };
}

/** `reseatLandedBranch` over every mount of a mirror; a detached-by-design mirror owns no branch to move. */
export async function reseatLandedMounts(integration: string, runBranch: string): Promise<Reseat[]> {
  const manifest = await readMirror(integration);
  if (!manifest || manifest.detached) return [];
  const out: Reseat[] = [];
  for (const mount of manifest.mounts) {
    const dir = join(integration, mount.rel);
    if (!existsSync(dir)) continue;
    const { reseated } = await reseatLandedBranch({ source: mount.source, dir, mount: mount.rel, runBranch });
    if (reseated) out.push(reseated);
  }
  return out;
}

/**
 * The way out a DETACHED checkout has when its branch is already landed by a
 * squash and the commit it stands at is on the trunk — the sentence #183's
 * refusal lacked. Empty when that is not the case: "switch it back or remove
 * it" is then the whole truth.
 */
async function landedRemedy(repo: string, dir: string, runBranch: string): Promise<string> {
  const landed = await squashLanded(repo, runBranch);
  const head = landed ? await reachedBy(dir, landed.target.ref) : null;
  if (!landed || !head) return '';
  return `; it stands at ${head.slice(0, 12)}, which is on ${landed.target.into}, and \`${runBranch}\` is fully `
    + `landed on ${landed.target.into} (a merge-tree proof) — so the console re-seats \`${runBranch}\` on `
    + `${landed.target.into} by itself once this checkout is clean: commit or discard what it holds, then Continue. `
    + 'Otherwise';
}

/**
 * Discard mounts THIS process created moments ago — the mirror's spelling of
 * `discardFreshTree`, with the same one justification: only for trees minted
 * in the same breath, before any session has been near them. Deepest first,
 * and the integration directory itself goes only when the caller says nothing
 * adopted remains in it.
 */
export async function discardFreshMounts(
  names: LaneNames, mounts: MirrorMount[], opts?: { integration?: boolean },
): Promise<{ removed: boolean; detail?: string }> {
  let ok = true;
  let detail: string | undefined;
  for (const mount of [...mounts].sort(byMountDepth).reverse()) {
    const out = await discardFreshDir(mount.source, join(names.integration, mount.rel));
    if (!out.removed) {
      ok = false;
      detail = `${mount.rel}: ${out.detail ?? 'git worktree remove failed'}`;
    }
  }
  if (ok && opts?.integration) {
    await unlinkMirrorLayout(names.integration);
    await rm(names.integration, { recursive: true, force: true });
    await rm(mirrorManifestPath(names.integration), { force: true });
  }
  return { removed: ok, ...(detail ? { detail } : {}) };
}

/** The mounts of a mirror at `integration`, or null when it is not one. */
async function mirrorShape(root: string, integration: string): Promise<MirrorMount[] | null> {
  const manifest = await readMirror(integration);
  if (manifest) return manifest.mounts;
  if (!existsSync(integration)) return null;
  const detected = await detectMirror(integration);
  // A registered directory used to be proof of the single-repo integration
  // worktree. Since the ROOT mount it is also what a mirror's `rel: ''` looks
  // like, and the two are told apart by what is NESTED under it: a single-repo
  // checkout has no linked worktrees inside it, a rooted mirror has one per
  // submodule. Getting this wrong in the manifest-less crash shape would hand
  // `pruneRunTree` a `worktree remove` git refuses ("contains submodules") and
  // leave the whole mirror standing with nothing owning it.
  if (await isRegistered(root, integration)) {
    return detected.length ? [{ rel: '', source: realish(root) }, ...detected] : null;
  }
  return detected.length ? detected : null;
}

/** Every working tree these repositories have registered, as physical paths. */
async function registeredTrees(sources: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const source of new Set(sources)) {
    const list = await git(source, ['worktree', 'list', '--porcelain']);
    if (!list.ok) continue;
    for (const line of list.stdout.split('\n')) {
      if (line.startsWith('worktree ')) out.add(realish(line.slice('worktree '.length).trim()));
    }
  }
  return out;
}

/**
 * The repositories under `dir` that are NOT one of `ours` — a bounded walk for
 * a `.git` entry (a directory: a clone; a file: somebody else's checkout).
 * `node_modules` and dot-directories are not descended into; the depth is the
 * mirror's own nesting cap plus the mount itself.
 */
async function foreignReposUnder(dir: string, ours: ReadonlySet<string>): Promise<string[]> {
  const found: string[] = [];
  const walk = async (at: string, depth: number): Promise<void> => {
    if (depth > MOUNT_DEPTH_CAP + 1) return;
    let entries;
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((entry) => entry.name === '.git') && !ours.has(realish(at))) found.push(at);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      await walk(join(at, entry.name), depth + 1);
    }
  };
  await walk(dir, 0);
  return found;
}

/**
 * Does a run's directory hold quarantined content? Then no prune or sweep may
 * remove it wholesale: `stale-mounts/` is what the console moved aside INSTEAD
 * of deleting (control-tower phase 90), and it outlives the run it came from
 * until a person clears it.
 */
export function holdsQuarantine(runDir: string): boolean {
  try {
    return readdirSync(join(runDir, STALE_MOUNTS_DIR)).length > 0;
  } catch {
    return false;
  }
}

/**
 * Remove a mirror's mounts, deepest first, under the one rule every prune
 * here obeys: a tree holding work is KEPT and named. A superproject mount
 * git refuses to remove ("contains submodules") after its children are gone
 * and its own tree is clean gets the operator-deleted-tree treatment —
 * delete the directory, then `worktree prune` the stale registration.
 */
export async function pruneMirror(opts: {
  integration: string; mounts: MirrorMount[];
  /** When this prune ran, for the `stale-mounts/` folder it preserves untracked files in. Injected by tests. */
  now?: number;
}): Promise<{ removed: string[]; kept: string[]; preserved: PreservedUntracked[]; held: HeldMount[] }> {
  const removed: string[] = [];
  const kept: string[] = [];
  const preserved: PreservedUntracked[] = [];
  const held: HeldMount[] = [];
  const stamp = new Date(opts.now ?? Date.now()).toISOString().replace(/[:.]/g, '-');
  // 🔴 Every worktree the mounts' repositories own, read once: the question
  // below is "is anything in here a repository the console did NOT make" — a
  // session's clone in a mount path, or in the empty directory of a submodule
  // the mirror never mounted (#139) — and both `rm -rf`s in this function
  // would otherwise take it. A tree holding such content is KEPT and named,
  // the rule every prune here already keeps for a dirty tree.
  const ours = await registeredTrees(opts.mounts.map((mount) => mount.source));
  const foreignIn = (dir: string): Promise<string[]> => foreignReposUnder(dir, ours);
  for (const mount of [...opts.mounts].sort(byMountDepth).reverse()) {
    const dir = join(opts.integration, mount.rel);
    if (!(await isRegistered(mount.source, dir))) {
      if ((await foreignIn(dir)).length) kept.push(dir);
      continue;
    }
    // 🔴 BEFORE any removal attempt: `worktree remove --force` deletes a tree
    // that contains submodules, so removing a superproject mount while a kept
    // child still lives inside it would delete the exact work the child was
    // kept FOR. A surviving child keeps its parents, full stop.
    if (kept.some((path) => path.startsWith(dir + sep))) {
      kept.push(dir);
      continue;
    }
    // 🔴 Untracked files alone never pin a mount (control-tower phase 112,
    // #184): a verification run's caches, an empty data directory and a 4 KB
    // report kept a hub run's mount — and with it the run branches `task
    // hygiene` flags — until a hand check found them. They are MOVED under the
    // run's own `stale-mounts/` (kept, never deleted, cleared by a person like
    // any quarantined content), and the mount goes. A tracked edit is work:
    // that mount is kept, and the paths are handed back for the errand.
    const dirt = await dirtOf(dir);
    if (!dirt || dirt.tracked.length) {
      kept.push(dir);
      held.push({ mount: mount.rel, dir, paths: dirt?.tracked.slice(0, DIRTY_PATH_CAP) ?? [] });
      continue;
    }
    if (dirt.untracked.length) {
      const moved = await preserveUntracked(opts.integration, mount.rel, dir, dirt.untracked, stamp);
      if (!moved) {
        kept.push(dir);
        held.push({ mount: mount.rel, dir, paths: dirt.untracked.slice(0, DIRTY_PATH_CAP) });
        continue;
      }
      preserved.push(moved);
    }
    const out = await removeTree(mount.source, dir);
    if (out.ok) {
      removed.push(dir);
      await git(mount.source, ['worktree', 'prune']);
      continue;
    }
    // A clean, child-free tree git still refuses (an older git refuses any
    // submodule-containing worktree outright) gets the operator-deleted-tree
    // treatment: delete the directory, then prune the stale registration —
    // unless it holds a repository the console did not make (#139).
    if ((await foreignIn(dir)).length) {
      kept.push(dir);
      continue;
    }
    await rm(dir, { recursive: true, force: true });
    await git(mount.source, ['worktree', 'prune']);
    removed.push(dir);
  }
  if (!kept.length && (await foreignIn(opts.integration)).length) kept.push(opts.integration);
  if (!kept.length) {
    // The layout's links first, one by one (#516): never a recursive walk into the shared root.
    await unlinkMirrorLayout(opts.integration);
    await rm(opts.integration, { recursive: true, force: true });
    // The manifest sits BESIDE the mirror (`mirrorManifestPath`), so removing
    // the directory no longer takes it with it — and a manifest outlasting its
    // mounts is what would make the next `mirrorShape` claim a mirror that is
    // not there. The legacy in-tree copy went with the directory above.
    await rm(mirrorManifestPath(opts.integration), { force: true });
  }
  return { removed, kept, preserved, held };
}

/** Untracked files moved out of a mount before it went (control-tower phase 112, #184). */
export type PreservedUntracked = {
  /** Root-relative mount; `''` is the root. */
  mount: string;
  /** Where they are now: `<run>/stale-mounts/<stamp>/<mount>`. */
  to: string;
  /** What moved, as `git status` named it (a directory once, with its trailing slash dropped). */
  paths: string[];
};

/** A mount the prune kept because it holds work — and the paths that are the work. */
export type HeldMount = { mount: string; dir: string; paths: string[] };

/**
 * What a checkout holds outside its commits, split: tracked edits (work) and
 * untracked paths (`??`). `null` when git cannot read it — which keeps the
 * tree, for `isDirty`'s asymmetry. `-z`, so a path with a space or a quote is
 * one path; a rename's second entry is its source and is skipped.
 */
async function dirtOf(dir: string): Promise<{ tracked: string[]; untracked: string[] } | null> {
  if (!existsSync(dir)) return { tracked: [], untracked: [] };
  const out = await git(dir, ['status', '--porcelain', '-z', '--ignore-submodules=all']);
  if (!out.ok) return null;
  const tracked: string[] = [];
  const untracked: string[] = [];
  const entries = out.stdout.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (code === '??') untracked.push(path.replace(/\/$/, ''));
    else tracked.push(path);
    if (code[0] === 'R' || code[0] === 'C') i++;
  }
  return { tracked, untracked };
}

/** Move a mount's untracked paths under `<run>/stale-mounts/<stamp>/<mount>`; `null` if any move failed. */
async function preserveUntracked(
  integration: string, rel: string, dir: string, paths: readonly string[], stamp: string,
): Promise<PreservedUntracked | null> {
  const to = join(staleMountsDir(integration), stamp, rel || '_root');
  try {
    for (const path of paths) {
      const into = join(to, path);
      await mkdir(dirname(into), { recursive: true });
      await rename(join(dir, path), into);
    }
  } catch {
    return null;
  }
  return { mount: rel, to, paths: [...paths] };
}

/**
 * Does this checkout hold anything that is not in a commit?
 *
 * `status --porcelain` rather than `diff`, and the difference is the whole
 * point: `diff` answers for tracked edits and is silent about a file the
 * session created and never `git add`ed — which is exactly what a session
 * killed mid-phase leaves behind. Both callers below use this to decide
 * whether a directory may be DELETED, so a false "clean" is unrecoverable and
 * a false "dirty" costs nothing but a directory left on disk.
 *
 * A tree git cannot read at all reads DIRTY, for the same asymmetry.
 */
async function isDirty(dir: string): Promise<boolean> {
  // 🔴 A directory that is NOT THERE holds no work, and is the one case the
  // fail-safe below gets backwards. `git status` cannot run in a path that does
  // not exist, so a checkout an operator deleted by hand read DIRTY — and every
  // caller therefore KEPT it: `pruneRun` and `sweepStale` both refuse to remove
  // a dirty tree, so the stale registration and its hold on `pe/<slug>` would
  // have survived every cleanup this module has, permanently, and the next
  // `worktree add` fails on a branch git says is already in use. Absent is not
  // unreadable: there is nothing here to lose.
  if (!existsSync(dir)) return false;
  // `--ignore-submodules=all`, because a mounted superproject would otherwise read
  // permanently dirty the moment a nested mount's checkout advanced a gitlink the
  // console never moves — the same false witness `situation.ts` silences the same way.
  const out = await git(dir, ['status', '--porcelain', '--ignore-submodules=all']);
  if (!out.ok) return true;
  return out.stdout.trim().length > 0;
}

/** The paths git marked as conflicted, capped so a halt message stays readable. */
async function conflictedFiles(cwd: string, cap = 20): Promise<string[]> {
  const out = await git(cwd, ['diff', '--name-only', '--diff-filter=U']);
  if (!out.ok) return [];
  return out.stdout.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, cap);
}

/**
 * Remove a run's worktrees.
 *
 * Two rules, both about never destroying work:
 *
 *  - a lane whose branch still has commits the run branch does not have is
 *    LEFT ALONE, and named in the return value. That is the state after a
 *    conflict halt, and removing it would take the only checkout of the work
 *    with it. (The branch would survive — but "your commits are on a branch
 *    somewhere" is a worse answer than a directory that is still there.)
 *  - a lane with UNCOMMITTED work in it is left alone for the same reason and
 *    with less room for argument: `worktree remove --force` deletes a dirty
 *    tree without asking, and there is no branch holding that work at all.
 *  - branches are never deleted here at all. `pe/<slug>-pN` is cheap, and it is
 *    the audit trail of which lane produced which commits.
 */
export async function pruneRun(
  root: string, opts: LaneHome & {
    runId: string; slug: string; phases: number[];
    /**
     * `shared/worktree-model.js` §`WORKTREE_RETENTION`, plus `ttl:<h>`. Absent
     * is the shipped default, so a caller that has no opinion gets
     * `keep-on-failure` rather than today's unconditional removal.
     */
    retention?: string;
    /** Did this run end badly? The one question `keep-on-failure` asks. */
    failed?: boolean;
    /** Injected clock, for `ttl:<h>`. */
    now?: number;
  },
): Promise<{
  removed: string[]; kept: string[]; lockedForeign: ForeignLock[];
  /** A mirror's untracked files moved aside before their mounts went, and the mounts kept for work. */
  preserved: PreservedUntracked[]; held: HeldMount[];
}> {
  const removed: string[] = [];
  const kept: string[] = [];
  const lockedForeign: ForeignLock[] = [];
  const preserved: PreservedUntracked[] = [];
  const held: HeldMount[] = [];
  const locks = await lockIndex(root);
  const policy = opts.retention ?? DEFAULT_RETENTION;
  const failed = opts.failed ?? false;
  const now = opts.now ?? Date.now();
  // Policy first, then the lock — in that order, because asking the other way
  // round takes a lock OFF a tree it then decides to keep, leaving a live
  // tree unprotected as a side effect of a question about a preference.
  const mayRemove = async (dir: string): Promise<boolean> =>
    (await retentionAllows({ policy, dir, failed, now }))
    && lockPermits({ root, dir, locks, live: new Set(), foreign: lockedForeign });

  // 🔴 ASK THE DISK, never only the caller's list (WT-1). `phases` comes from
  // `Runner.worktreePhases`, which is in-memory and never persisted — so a
  // drive that boarded no laned phase (a resume, a second console, a run picked
  // up after a crash) passed `[]`. The loop below then did nothing, `kept` was
  // empty, and the guarded `rm -rf` at the bottom took the whole run directory
  // with two lanes' uncommitted work in it: the exact catastrophe this file's
  // header documents, reached from the one direction the guard did not cover.
  // `sweepStale` has read the directory names all along; this now does too, and
  // the union is the honest set — the caller may know about a lane whose
  // directory is already gone, and the disk knows about lanes it does not.
  const phases = [...new Set([...opts.phases, ...await lanePhasesOnDisk(opts)])];

  for (const phase of phases) {
    const names = laneNames({ ...opts, phase });
    if (!(await isRegistered(root, names.dir))) continue;
    if (!(await landed(root, names))) { kept.push(names.dir); continue; }
    if (!(await mayRemove(names.dir))) { kept.push(names.dir); continue; }
    const out = await removeTree(root, names.dir);
    if (out.ok) removed.push(names.dir); else kept.push(names.dir);
  }

  // The integration worktree goes last and only when every lane has gone: it is
  // the checkout the merges happened in, and removing it while a lane survives
  // would leave that lane nothing to be merged into.
  if (!kept.length) {
    const names = laneNames({ ...opts, phase: 0 });
    const mirror = await mirrorShape(root, names.integration);
    if (mirror) {
      const pruned = await pruneMirror({ integration: names.integration, mounts: mirror, now });
      removed.push(...pruned.removed);
      kept.push(...pruned.kept);
      preserved.push(...pruned.preserved);
      held.push(...pruned.held);
    } else if (await isRegistered(root, names.integration)) {
      if (await isDirty(names.integration) || !(await mayRemove(names.integration))) {
        kept.push(names.integration);
      } else {
        const out = await removeTree(root, names.integration);
        if (out.ok) removed.push(names.integration); else kept.push(names.integration);
      }
    }
    // 🔴 `worktree prune` UNCONDITIONALLY (CRASH-1). It was gated on
    // `!kept.length`, which is exactly backwards: a kept lane is the state in
    // which a SIBLING's registration is most likely stale — a conflict halt
    // that an operator resolved by deleting one tree by hand — and leaving that
    // registration standing keeps its branch held, so the next run of the plan
    // refuses `branch-in-use` for a directory nobody can see. Prune is a pure
    // repair: it drops registrations whose directory is already gone and
    // touches nothing that exists.
    await git(root, ['worktree', 'prune']);
    // …but the `rm -rf` still is not. The extra question is the disk's, not the
    // caller's: `kept` names only trees this call LOOKED at, and a lane the
    // caller never named (WT-1's empty list, a lane from an earlier attempt)
    // would be deleted wholesale by a recursive remove of the run directory.
    // …and never over a quarantine: `stale-mounts/` is content the console
    // moved aside instead of deleting (control-tower phase 90), so it is kept
    // and named like any tree that holds work.
    const runHome = join(laneHome(opts), opts.runId);
    if (holdsQuarantine(runHome)) kept.push(join(runHome, STALE_MOUNTS_DIR));
    else if (!kept.length && !(await registeredLanes(root, opts)).length) {
      await unlinkMirrorLayout(names.integration);
      await rm(runHome, { recursive: true, force: true });
    }
  }

  return { removed, kept, lockedForeign, preserved, held };
}

/**
 * The lane phase numbers with a DIRECTORY under this run's home.
 *
 * `sweepStale` has always read them this way (`p<N>`, the only shape
 * `laneNames` writes); `pruneRun` trusted its caller instead, which is WT-1.
 */
async function lanePhasesOnDisk(opts: LaneHome & { runId: string }): Promise<number[]> {
  try {
    return (await readdir(join(laneHome(opts), opts.runId), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => /^p(\d+)$/.exec(entry.name))
      .filter((match): match is RegExpExecArray => Boolean(match))
      .map((match) => Number(match[1]));
  } catch {
    // No run directory at all — the case for every run that never opted in.
    return [];
  }
}


/**
 * Is everything in this lane's checkout safely somewhere else?
 *
 * Both halves, because either alone deletes work: the branch must hold no
 * commit the run branch is missing, AND the tree must hold nothing that is not
 * in a commit at all. The first is the conflict-halt case, the second is the
 * killed-session case, and the sweep meets far more of the second than the
 * live prune ever does.
 */
async function landed(root: string, names: LaneNames): Promise<boolean> {
  const ahead = await git(root, ['rev-list', '--count', `${names.runBranch}..${names.laneBranch}`]);
  // 🔴 A read that FAILED is not a zero. `rev-list` fails when the run branch
  // is gone — deleted after its pull request merged while this lane's tree
  // survived (a checked-out branch cannot be deleted, so the lane's is still
  // there) — and `Number('') || 0` read that as "nothing to land", so the
  // sweep force-removed a lane whose commits had landed NOWHERE. The commits
  // survived on `pe/<slug>-pN`, but the rule this function exists for is
  // that such a tree is KEPT and named, and a failed question is the one
  // answer that cannot say it was.
  if (!ahead.ok) return false;
  if ((Number(ahead.stdout.trim()) || 0) > 0) return false;
  return !(await isDirty(names.dir));
}

/** A tree somebody else locked, and what they said. Reported, never touched. */
export type ForeignLock = { dir: string; reason: string };

/**
 * Does the retention policy allow removing this tree NOW?
 *
 * Asked AFTER the safety questions and before the lock, because the three
 * answer different things and only this one is a preference. `landed()` has
 * already refused to remove work that exists nowhere else; this decides what
 * becomes of a tree that holds nothing but a checkout.
 *
 * `keep-on-failure` is the default and the only word that needs the caller's
 * help: a green run's tree holds nothing its branch does not, and a red one
 * holds the only copy of what went wrong — the state an operator opens to find
 * out why. `failed` is the run's own verdict, passed in rather than inferred,
 * because this module knows nothing about run records and should not learn.
 */
async function retentionAllows(opts: {
  policy: string; dir: string; failed: boolean; now: number;
}): Promise<boolean> {
  const policy = retentionOf(opts.policy);
  if (policy === 'keep') return false;
  if (policy === 'keep-on-failure' && opts.failed) return false;
  const hours = retentionTtlHours(policy);
  // `prune`, and `keep-on-failure` on a run that ended well: no clock involved.
  if (hours === undefined) return true;
  let age = Infinity;
  try {
    age = opts.now - (await stat(opts.dir)).mtimeMs;
  } catch {
    // The directory is not there to age. Nothing is being kept by saying yes.
  }
  return age >= hours * 3_600_000;
}

/**
 * Every locked tree of this repository, by resolved path.
 *
 * ONE `worktree list` for a whole sweep rather than a `git` per tree: a sweep
 * runs at every boot and every drive, and the registry is a single read that
 * already answers the question for every directory it will visit.
 */
async function lockIndex(root: string): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  for (const entry of await checkouts(root)) {
    if (entry.locked !== undefined) index.set(realish(entry.dir), entry.locked);
  }
  return index;
}

/**
 * The one place a sweep decides what a lock means — and the one place it is
 * allowed to take one off.
 *
 * Three answers, and the middle one is the whole point:
 *
 *  - **not locked** → the ordinary rules decide;
 *  - **locked by somebody else** → KEPT, and reported once so the journal can
 *    name the reason. An operator's `git worktree lock --reason "I am
 *    bisecting"` is a sentence addressed to exactly this code, and a sweep
 *    that removed the tree anyway would make the mechanism worthless;
 *  - **locked by us, for a run that is over** → unlocked, then removed. Our
 *    own lock protects a live tree; leaving it on a dead one would wedge the
 *    next run of the plan for ever, which is the failure `sweepStale` exists
 *    to end.
 *
 * `live` is how a lock of ours belonging to a run that is still going is told
 * from one whose console died. A sweep visits only dead runs, but the tree it
 * is visiting may be locked by a DIFFERENT, live run — a lane directory reused
 * across runs of one plan — and taking that lock off would unprotect a tree
 * somebody is writing in.
 */
async function lockPermits(opts: {
  root: string; dir: string; locks: Map<string, string>;
  live: ReadonlySet<string>; foreign: ForeignLock[];
}): Promise<boolean> {
  const reason = opts.locks.get(realish(opts.dir));
  if (reason === undefined) return true;
  if (!ourWorktreeLock(reason)) {
    if (!opts.foreign.some((entry) => realish(entry.dir) === realish(opts.dir))) {
      opts.foreign.push({ dir: opts.dir, reason });
    }
    return false;
  }
  const mine = parseWorktreeLockReason(reason);
  if (mine && opts.live.has(mine.runId)) return false;
  await unlockTree(opts.root, opts.dir);
  return true;
}

/** What a sweep did, in paths, so the caller can journal it in words. */
export type SweepResult = {
  /** Checkouts removed. */
  removed: string[];
  /** Checkouts deliberately left standing, because they hold work. */
  kept: string[];
  /** The run ids whose directory is now gone entirely. */
  runs: string[];
  /** Trees a person (or another tool) locked. Reported once each, never taken. */
  lockedForeign: ForeignLock[];
  /**
   * Run ids passed over because the run is RESUMABLE — paused, halted, waiting,
   * interrupted with `resumeOnRestart` (`runResumable`, control-tower phase 82,
   * #94). Every tree of theirs is left standing, clean mounts included.
   */
  spared: string[];
};

/**
 * Clear away the worktrees of runs that are over — the one thing nothing did.
 *
 * A console that is killed (a crash, a SIGKILL, a machine that lost power)
 * leaves its `integration/` registered and CHECKED OUT on `pe/<slug>` forever.
 * `git worktree prune` will not touch it — prune drops registrations whose
 * DIRECTORY is gone, and this one is intact — so every later run of that plan
 * meets `ensureIntegration`'s "already checked out at …" refusal and silently
 * degrades to sharing the root checkout, until a person runs
 * `git worktree remove --force` by hand. Nobody ever did, because nothing said
 * so. Lane directories wedge the same way: `pe/<slug>-pN` is per-plan-per-phase
 * and NOT per-run, so a stale `p7` blocks the next run's phase 7 too.
 *
 * Two questions decide that a run is over, and both must say yes:
 *
 *  - it is not in `liveRunIds` — the runs this console is driving right now;
 *  - none of the pids it recorded still holds work. That is the previous
 *    console's children, and it is why this is not merely a directory scan: a
 *    session can outlive the console that spawned it, and its lane is the tree
 *    it is still writing.
 *
 * Then the ordinary rule applies per tree, unchanged and for the same reason:
 * a checkout holding commits the run branch lacks, or holding anything not yet
 * committed at all, is KEPT and named. A sweep exists to unwedge the next run,
 * never to tidy up after a session.
 *
 * `probe` and `children` are injected rather than imported so this module keeps
 * no opinion about process liveness — `pid.ts` is the machine's one probe, and
 * every caller here passes it through (`test/invariants.test.ts` holds that
 * line). Both default to "nothing recorded", which is the honest answer for a
 * caller that has no run records to offer.
 */
export async function sweepStale(root: string, opts: ({ homes: readonly string[] } | { stateDir: string }) & {
  slug: string;
  liveRunIds: Iterable<string>;
  /** The pids a run recorded for its children — `childrenOf(loadRun(...))`, injected. */
  children?: (runId: string) => readonly (number | null | undefined)[];
  /** Does this pid still hold work? `pid.ts`'s `pidHoldsWork`, injected. */
  probe?: (pid: number) => boolean;
  /**
   * The retention policy — `pruneRun`'s, and for the same reasons — or, since
   * phase 15, a function of the run id: each dead run is asked for ITS word
   * (`RunState.worktreeRetention`, the launch form's) and the caller answers
   * the console's where the run said nothing. A word alone applies to every
   * run the sweep meets, as it always did.
   */
  retention?: string | ((runId: string) => string | undefined);
  /** Did this run end badly? `keep-on-failure`'s one question, per run. */
  failed?: (runId: string) => boolean;
  /**
   * Will anything drive this run again? `runResumable(loadRun(...))`, injected.
   * 🔴 "Not live" is not "over" (#94): the boot sweep runs before any runner
   * re-registers, so `liveRunIds` is empty there by construction, and a paused
   * run's clean mirror mounts were taken on every console restart. A resumable
   * run is passed over whole, like a live one. Absent — a caller with no run
   * records to offer — answers no, as before.
   */
  resumable?: (runId: string) => boolean;
  /** Injected clock, for `ttl:<h>`. */
  now?: number;
  /**
   * Sweep ONLY these runs and pass over every other (steady-console phase 7, N-61). The retention
   * word cannot do this alone: a superproject mirror's mounts are taken whatever the word says.
   */
  only?: Iterable<string>;
}): Promise<SweepResult> {
  // BOTH homes, whatever the setting says today: a tree made under the other
  // one is still this console's to sweep.
  const homes = 'homes' in opts ? [...new Set(opts.homes)] : [join(opts.stateDir, 'worktrees')];
  const live = new Set(opts.liveRunIds);
  const only = opts.only ? new Set(opts.only) : null;
  const childrenOfRun = opts.children ?? (() => []);
  const probe = opts.probe ?? (() => false);
  const removed: string[] = [];
  const kept: string[] = [];
  const runs: string[] = [];
  const lockedForeign: ForeignLock[] = [];
  const spared: string[] = [];
  const resumable = opts.resumable ?? (() => false);
  const locks = await lockIndex(root);
  const policyFor = (runId: string): string =>
    (typeof opts.retention === 'function' ? opts.retention(runId) : opts.retention) ?? DEFAULT_RETENTION;
  const failedRun = opts.failed ?? (() => false);
  const now = opts.now ?? Date.now();
  // Policy, then the lock — `pruneRun`'s order and its reason. `live` is the
  // run ids this console is driving: a lock of OURS naming one of them is a
  // live tree, even though the directory sits under a run this sweep has
  // already decided is over.
  const mayRemove = async (dir: string, runId: string): Promise<boolean> =>
    (await retentionAllows({ policy: policyFor(runId), dir, failed: failedRun(runId), now }))
    && lockPermits({ root, dir, locks, live, foreign: lockedForeign });

  for (const base of homes) {
    let entries: string[];
    try {
      entries = (await readdir(base, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      // No worktrees directory at all under this home — the overwhelmingly
      // common case, and the reason this is cheap enough to run at every boot
      // and every drive.
      continue;
    }

    for (const runId of entries) {
      if (live.has(runId)) continue;
      if (only && !only.has(runId)) continue;
      if (resumable(runId)) { spared.push(runId); continue; }
      const pids = childrenOfRun(runId).filter((pid): pid is number => typeof pid === 'number' && pid > 0);
      if (pids.some((pid) => probe(pid))) continue;

      const dir = join(base, runId);
      let trees: string[];
      try {
        trees = (await readdir(dir, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
      } catch { continue; }

      const keptHere: string[] = [];
      for (const tree of trees) {
        const phase = /^p(\d+)$/.exec(tree);
        if (!phase) continue; // the integration tree goes last — see below
        const names = laneNames({
          home: base, runId, slug: opts.slug, phase: Number(phase[1]),
        });
        if (!(await isRegistered(root, names.dir))) continue;
        if (!(await landed(root, names))) { keptHere.push(names.dir); continue; }
        if (!(await mayRemove(names.dir, runId))) { keptHere.push(names.dir); continue; }
        const out = await removeTree(root, names.dir);
        if (out.ok) removed.push(names.dir); else keptHere.push(names.dir);
      }

      // The integration worktree goes last and only when every lane has gone —
      // the same rule, and the same reason, as `pruneRun`: it is the checkout the
      // merges happen in, and removing it while a lane survives leaves that lane
      // nothing to be merged into. It is also the one tree whose dirtiness is
      // somebody's HAND-RESOLUTION in progress, which is the single most
      // expensive thing this function could delete.
      if (!keptHere.length) {
        const names = laneNames({ home: base, runId, slug: opts.slug, phase: 0 });
        const mirror = await mirrorShape(root, names.integration);
        if (mirror) {
          const pruned = await pruneMirror({ integration: names.integration, mounts: mirror });
          removed.push(...pruned.removed);
          keptHere.push(...pruned.kept);
        } else if (await isRegistered(root, names.integration)) {
          if (await isDirty(names.integration) || !(await mayRemove(names.integration, runId))) {
            keptHere.push(names.integration);
          } else {
            const out = await removeTree(root, names.integration);
            if (out.ok) removed.push(names.integration); else keptHere.push(names.integration);
          }
        }
      }

      // A quarantine outlives its run (control-tower phase 90): kept and named.
      if (holdsQuarantine(dir)) keptHere.push(join(dir, STALE_MOUNTS_DIR));
      kept.push(...keptHere);
      if (!keptHere.length) {
        await unlinkMirrorLayout(laneNames({ home: base, runId, slug: opts.slug, phase: 0 }).integration);
        await rm(dir, { recursive: true, force: true });
        runs.push(runId);
      }
    }
  }

  // Once, at the end: registrations whose directories are gone — the ones this
  // sweep just removed by hand, and any an operator deleted themselves.
  if (removed.length || runs.length) await git(root, ['worktree', 'prune']);
  return { removed, kept, runs, lockedForeign, spared };
}

/**
 * Prune the kept trees the inbox lists (steady-console phase 7, N-61, #639).
 *
 * `sweepStale` with the retention word for removal, restricted (`only`) to the LISTED runs so one
 * press never reaches past its list. It never forces: a tree
 * holding uncommitted work or commits its run branch lacks is held exactly as the sweep always
 * holds it, and is named here with the reason.
 */
export async function pruneKeptRuns(
  root: string,
  opts: Parameters<typeof sweepStale>[1] & { runIds: readonly string[] },
): Promise<{ removed: string[]; held: { dir: string; slug: string; runId: string; why: string }[] }> {
  const listed = new Set(opts.runIds);
  const out = await sweepStale(root, { ...opts, retention: REMOVE_WORD, only: listed });
  const ofListed = (dir: string): string | undefined => [...listed].find((id) => dir.split(sep).includes(id));
  const held = out.kept.flatMap((dir) => {
    const runId = ofListed(dir);
    if (!runId) return [];
    const lock = out.lockedForeign.find((one) => one.dir === dir);
    const why = lock
      ? `locked by someone else: ${lock.reason}`
      : 'holds uncommitted work, or commits its run branch lacks, or a quarantine — a sweep never forces it';
    return [{ dir, slug: opts.slug, runId, why }];
  });
  return { removed: out.removed.filter((dir) => ofListed(dir) !== undefined), held };
}
/** The retention word that removes every clean tree; a constant so no array literal carries it. */
const REMOVE_WORD = 'prune';

/** What a registration sweep found: what it dropped, and what it will not touch. */
export type UnmanagedSweep = {
  /** Registrations whose directory is gone. Dropped by `git worktree prune`. */
  pruned: string[];
  /** Live checkouts on a `pe/*` branch that this console did not make. Reported only. */
  unmanaged: { dir: string; branch: string }[];
};

/**
 * The registrations `sweepStale` cannot see, because they were never ours.
 *
 * `sweepStale` walks the console's own `worktrees/<runId>/` directories, so it
 * is blind to two shapes that wedge a repository just as effectively:
 *
 *  - a **prunable** registration — `git worktree list` keeps printing a
 *    checkout whose directory somebody deleted, and it goes on HOLDING that
 *    checkout's branch. `pe/<slug>` stays taken, every later run of the plan
 *    refuses `branch-in-use`, and the only thing that clears it is a
 *    `git worktree prune` nothing was running. That is a pure repair with
 *    nothing to lose — the directory is already gone — so it is done, not
 *    reported.
 *  - a **hand-made** worktree on a `pe/*` branch — an operator who ran
 *    `git worktree add ../scratch pe/demo` to look at a run's work. It is
 *    real, it may hold real work, and it is holding the branch. That is a
 *    fact somebody needs told and NOT a thing to delete: the whole discipline
 *    of the sweeps is that a checkout holding work is kept and named.
 *
 * Only `pe/*` is reported, because only `pe/*` is this console's naming. A
 * developer's own feature branch checked out in their own second tree is none
 * of its business and saying so would be noise.
 */
export async function sweepUnmanaged(root: string, opts?: {
  /** Directories the console manages — the state root(s); anything under them is ours. */
  managed?: Iterable<string>;
  /**
   * The OTHER repositories to sweep — a mirror's mounts (MIR-1).
   *
   * 🔴 A registration lives in the repository it is a worktree OF. A mirror's
   * mounts are worktrees of the SUBMODULES, so their registrations sit in
   * `.git/modules/<sub>/worktrees/*` and this sweep — which only ever asked the
   * root — was blind to every one of them. A mount whose directory a failed
   * build removed therefore kept holding `pe/<slug>` in that submodule
   * FOREVER, and every later run of the plan refused `branch-in-use` for a
   * checkout nobody could find. The root is always swept; these are swept too.
   */
  repos?: Iterable<string>;
}): Promise<UnmanagedSweep> {
  const repos = [...new Set([realish(root), ...[...(opts?.repos ?? [])].map((dir) => realish(dir))])];
  if (repos.length > 1) {
    const all: UnmanagedSweep = { pruned: [], unmanaged: [] };
    for (const repo of repos) {
      const one = await sweepOneRepo(repo, opts?.managed);
      all.pruned.push(...one.pruned);
      all.unmanaged.push(...one.unmanaged);
    }
    return all;
  }
  return sweepOneRepo(repos[0]!, opts?.managed);
}

async function sweepOneRepo(
  root: string, managedDirs?: Iterable<string>,
): Promise<UnmanagedSweep> {
  const out = await git(root, ['worktree', 'list', '--porcelain']);
  if (!out.ok) return { pruned: [], unmanaged: [] };

  const managed = [...(managedDirs ?? [])].map((dir) => realish(dir));
  const ours = (dir: string): boolean => managed.some(
    (base) => dir === base || `${dir}/`.startsWith(`${base}/`),
  );

  const pruned: string[] = [];
  const unmanaged: { dir: string; branch: string }[] = [];
  let dir = '';
  let branch = '';
  let prunable = false;
  const flush = (): void => {
    if (!dir) return;
    if (prunable) pruned.push(dir);
    else if (/^pe\//.test(branch) && !ours(dir) && realish(dir) !== realish(root)) {
      unmanaged.push({ dir, branch });
    }
    dir = ''; branch = ''; prunable = false;
  };
  for (const raw of out.stdout.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('worktree ')) {
      flush();
      dir = realish(line.slice('worktree '.length).trim());
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      prunable = true;
    }
  }
  flush();

  // One prune for the lot: it drops every registration whose directory is
  // gone, which is exactly the set collected above.
  if (pruned.length) await git(root, ['worktree', 'prune']);
  return { pruned, unmanaged };
}

/**
 * Every branch this console minted for `slug`, in one repository.
 *
 * `pe/<slug>` and its lane siblings `pe/<slug>-p<N>` — the hyphen is what makes
 * them siblings rather than children, because `pe/<slug>/p4` is impossible in
 * git while `pe/<slug>` exists. `for-each-ref` rather than `git branch`: the
 * read is on the console-wide allow-list already, so the `branch` exemption
 * covers the DELETE and nothing else.
 */
export async function runBranches(repo: string, slug: string, opts?: {
  /**
   * Every OTHER plan this console knows about.
   *
   * 🔴 The lane form `-p<N>` is not a private namespace: a plan may be slugged
   * `demo-p9`, and then `pe/demo-p9` is ITS run branch while `runBranches('demo')`
   * reads it as `demo`'s phase-9 lane — and this list feeds `deleteMergedBranches`
   * (SWP-1). `new-plan.sh` now refuses such a slug at birth, which closes the
   * door for new plans; this closes it for the ones that already exist, where
   * the only thing that can tell the two apart is knowing the other plan is
   * there. Absent, the old reading stands, which is correct for a caller that
   * has no plan list to offer.
   */
  otherSlugs?: Iterable<string>;
}): Promise<string[]> {
  const out = await git(repo, [
    'for-each-ref', '--format=%(refname:short)', `refs/heads/pe/${slug}`, `refs/heads/pe/${slug}-*`,
  ]);
  if (!out.ok) return [];
  const foreign = new Set(
    [...(opts?.otherSlugs ?? [])].filter((other) => other && other !== slug).map((other) => `pe/${other}`),
  );
  // 🔴 …and then filtered EXACTLY, because the glob is not the rule. Slugs
  // share prefixes: `pe/state-path-*` matches `pe/state-path-hardening`, a
  // different plan's branch, and this list feeds a DELETE. The lane form is
  // `-p<N>` and nothing else, so say so — a glob that is one character wider
  // than its intent is a glob that eventually deletes somebody's work.
  const lane = new RegExp(`^pe/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(-p\\d+)?$`);
  return out.stdout.split('\n').map((line) => line.trim())
    .filter((name) => lane.test(name) && !foreign.has(name));
}

/** What a merged-branch deletion did, per repository. */
export type BranchSweep = {
  /** Branches deleted, `<repo-rel> · <branch>` for a mirror, bare for one repo. */
  deleted: string[];
  /** Branches left standing, with why — unmerged, checked out, or git declined. */
  kept: { branch: string; reason: string }[];
};

/**
 * Delete the run's own branches once their work has landed.
 *
 * The hygiene half of "two plans on one repository": a console that drives
 * thirty runs leaves thirty `pe/<slug>` refs and every lane branch beside
 * them, for ever, and `git branch` becomes unreadable. Once the pull request
 * is MERGED the commits are on the target and the branch is a name for
 * something that already happened.
 *
 * 🔴 `-d`, NEVER `-D`, and that is the whole safety argument rather than a
 * style preference. `-d` is git's own refusal to delete a branch whose commits
 * are not reachable from somewhere else; `-D` is the same command with the
 * refusal removed. The merge check below is belt, `-d` is braces, and the one
 * thing this function may never do is destroy a commit that exists nowhere
 * else — so if the two ever disagree, git wins and the branch stays.
 *
 * The read is `for-each-ref --merged`, not `git branch --merged`: it answers
 * the identical question with a verb that is already on the console-wide
 * allow-list, so the exemption `branch` needs is for the DELETE alone.
 */
export async function deleteMergedBranches(opts: {
  /** Where to run: one repository, or every mount of a mirror. */
  repos: { rel: string; source: string }[];
  /** The branches to retire, in order. */
  branches: string[];
  /** What they must be merged into — the PR's base, or the default branch. */
  target: string;
}): Promise<BranchSweep> {
  const deleted: string[] = [];
  const kept: { branch: string; reason: string }[] = [];

  for (const repo of opts.repos) {
    // Which of the candidates are merged into the target HERE. A mirror's
    // repositories are unrelated object databases, so this is asked per mount
    // and never once for the lot.
    const listed = await git(repo.source, [
      'for-each-ref', '--merged', opts.target, '--format=%(refname:short)', 'refs/heads/',
    ]);
    if (!listed.ok) continue;
    const merged = new Set(listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean));

    for (const branch of opts.branches) {
      const label = qualifiedRef(repo.rel, branch);
      if (!merged.has(branch)) continue; // not here, or not merged — either way, not ours to delete
      // A branch that is still CHECKED OUT somewhere cannot be deleted and
      // git would say so; asking first turns a `fatal:` into a sentence.
      const held = await checkedOutIn(repo.source, branch);
      if (held) { kept.push({ branch: label, reason: `checked out at ${held}` }); continue; }
      const out = await git(repo.source, ['branch', '-d', branch]);
      if (out.ok) deleted.push(label);
      else kept.push({ branch: label, reason: firstLine(out.stderr) || 'git declined' });
    }
  }

  return { deleted, kept };
}

/**
 * The line worth reporting from a failed git invocation.
 *
 * NOT simply the first one. `git worktree add` opens with a progress line —
 * *"Preparing worktree (new branch 'pe/demo-p4')"* — and prints the reason it
 * failed underneath, so taking line one reported a cheerful sentence about
 * something that did not happen and hid the `fatal:` entirely. The error lines
 * win; the first line is the fallback for the verbs that lead with theirs.
 */
function firstLine(text: string): string {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /^(fatal|error|warning):/i.test(l)) ?? lines[0] ?? '';
}

/* ================================================================== *
 * The monitoring probe.
 *
 * Everything above BUILDS trees; everything below only LOOKS at them.
 * It lives in this file for one reason and it is the gate: `never-push`
 * lets exactly one file run a repository verb, so a probe anywhere else
 * would have to widen the ban list for all sixty-odd server files to ask
 * a read-only question. The verbs it adds — `merge-tree`, and nothing
 * else — are named in `test/never-push.test.ts`'s `WORKTREE_VERBS`,
 * which is the reviewable act.
 *
 * `merge-tree --write-tree` is the whole reason a radar is affordable.
 * It merges two commits in memory, writes only loose objects, touches no
 * ref, needs no checkout, and exits 1 when the result would conflict —
 * so "would these two branches collide" costs one process instead of a
 * throwaway worktree and a merge somebody then has to abort. It is not a
 * mutating verb in the sense the ban list means: nothing it does is
 * visible to any branch, any index, or any working tree.
 *
 * ## Every probe answers `unknown`, never an error
 *
 * A probe is a supervision aid. A repository that has moved under us, a
 * branch an operator deleted, a `du` that is not on this machine — none
 * of those is news about the RUN, and a monitoring layer that can turn a
 * healthy run's page red is worse than one that occasionally says it
 * does not know. So each function below has exactly one failure mode:
 * `undefined` for a number, `'unknown'` for a verdict, `[]` for a list.
 * ================================================================== */

/** How far a branch has moved from the base, both ways. `undefined` = unknown. */
export type Divergence = { ahead: number; behind: number };

/** A registered checkout of this repository, as `worktree list` sees it. */
export type CheckoutEntry = {
  /** Absolute path, as git prints it (symlinks resolved). */
  dir: string;
  /** The branch it stands on, absent for a detached HEAD or a bare entry. */
  branch?: string;
  /** Is this the repository's own root checkout — the operator's tree? */
  root: boolean;
  /** Does it live under the console's state directory, i.e. did we make it? */
  managed: boolean;
  /** `worktree list` still prints a checkout whose directory is gone. */
  prunable: boolean;
  /**
   * The `git worktree lock` reason, when the tree is locked.
   *
   * An EMPTY STRING is a real answer and a different one from absent: git
   * allows a lock with no reason at all, and a sweep meeting one must treat it
   * as somebody's (`ourWorktreeLock('')` is false) rather than as unlocked.
   * Absent means the tree is not locked.
   */
  locked?: string;
  /** Bytes on disk, when `du` could answer. Managed trees only. */
  disk?: number;
  /**
   * Which mounted repository this entry belongs to (root-relative), present
   * only on a MIRROR probe's entries — a mirror's registry spans N
   * repositories, and a path alone does not say which one answered.
   */
  repo?: string;
};

/**
 * What two branches would do to each other if they met.
 *
 * The words are `shared/worktree-model.js`'s (`RADAR_STATES`), declared
 * there in phase 5 ahead of the probe that measures them and re-exported
 * here so a server-side reader has one import rather than two.
 * `overlap` is the one that justifies the feature: it is the state
 * BEFORE the textual conflict — two lanes editing the same file merge
 * cleanly right up until the edits touch the same lines, and the useful
 * moment to tell an operator is while serializing them is still cheap.
 */
export type { RadarState };

export type RadarPair = {
  a: string;
  b: string;
  state: RadarState;
  /** The files the verdict is about: the overlap, or the conflicted subset. */
  files: string[];
  /**
   * On a `conflicted` pair: which of `files` each side changed itself since it
   * left the radar's base (steady-console phase 10, #574). A side that changed
   * none of them INHERITED the conflict from the trunk — it goes away when the
   * other side lands — so serializing it would move a run for nothing. Absent
   * when the probe had no base to measure from.
   */
  own?: { a: string[]; b: string[] };
  /** The ref `own` was measured from — the radar's base (`origin/<trunk>` while it exists). */
  base?: string;
};

/** One run's git situation, as the console can observe it from outside. */
export type RunGitView = {
  /** When this was probed — the whole point of a cached view. */
  at: string;
  /**
   * The ref everything here is measured against: the root checkout's own
   * branch — its REMOTE copy, `origin/<branch>`, whenever that exists
   * (steady-console phase 10, N-9: a local trunk 164 commits ahead of origin
   * made every run branch conflict with work nobody had pushed).
   */
  base?: string;
  /** The run branch, when the run has one. */
  branch?: string;
  /** The run's isolated checkout, when it has one. */
  workRoot?: string;
  /** Ahead/behind of `branch` vs `base`. Absent = could not ask. */
  divergence?: Divergence;
  /** Files `branch` changed since it left `base`, capped. */
  files: string[];
  /** Were there more than the cap? A list that silently stops is a lie. */
  filesTruncated: boolean;
  /** Bytes the run's own checkout occupies. */
  disk?: number;
  /** Every checkout of this repository, root included. */
  checkouts: CheckoutEntry[];
  /** Pairwise verdicts over the live branches, worst first. */
  radar: RadarPair[];
};

/** Files listed on the run's own card. Enough to read, small enough to send. */
const FILE_CAP = 200;

/** Files named by a radar verdict. A pair's story, not a file listing. */
const RADAR_FILE_CAP = 20;

/**
 * The branch the operator's own checkout is standing on.
 *
 * This is the "default branch" every measurement below is relative to, and
 * it is deliberately OBSERVED rather than configured: the console never
 * touches the root checkout, so whatever is standing there is what the
 * operator considers home, whether that is `main`, a release branch, or a
 * plan branch from last week. A detached root yields `undefined` and every
 * comparison downgrades to `unknown` rather than guessing at `main`.
 */
export async function baseBranch(root: string): Promise<string | undefined> {
  const out = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const name = out.ok ? out.stdout.trim() : '';
  return name && name !== 'HEAD' ? name : undefined;
}

/**
 * Return a SHARED repository a settled run held to the branch it was found on
 * (control-tower phase 40, #41) — this module's, because it is the only one
 * allowed to move a checkout (`never-push.test.ts`).
 *
 * Moves nothing unless all of it holds: the tree still stands on `from` (the
 * run's branch — anyone who moved it since owns that decision), it carries no
 * uncommitted change to a tracked file (a switch must never carry somebody's
 * edits onto another branch, nor refuse halfway), and `to` still exists. The
 * refusal says which, in words the journal line carries as `kept`.
 */
export async function returnTree(
  dir: string, from: string, to: string,
): Promise<{ kind: 'returned' } | { kind: 'kept'; reason: string }> {
  const on = await baseBranch(dir);
  if (on !== from) return { kind: 'kept', reason: on ? `it stands on ${on} now` : 'its HEAD is detached now' };
  const status = await git(dir, ['status', '--porcelain', '--untracked-files=no']);
  if (!status.ok) return { kind: 'kept', reason: 'its status could not be read' };
  if (status.stdout.trim()) return { kind: 'kept', reason: 'it has uncommitted changes' };
  if (!await commitOf(dir, `refs/heads/${to}`)) return { kind: 'kept', reason: `${to} no longer exists` };
  const moved = await git(dir, ['switch', '--quiet', to]);
  if (moved.ok) return { kind: 'returned' };
  return { kind: 'kept', reason: moved.stderr.trim().split('\n')[0] || 'git switch refused' };
}

/**
 * How far `branch` has moved from `base`, both ways, in one process.
 *
 * `rev-list --count --left-right base...branch` answers both halves at
 * once — `behind<TAB>ahead` — where two separate `--count` runs would be
 * two forks and, worse, two moments: a commit landing between them makes
 * the pair describe a repository that never existed.
 */
export async function divergence(
  root: string, branch: string, base: string,
): Promise<Divergence | undefined> {
  const out = await git(root, ['rev-list', '--left-right', '--count', `${base}...${branch}`]);
  if (!out.ok) return undefined;
  const [behind, ahead] = out.stdout.trim().split(/\s+/).map(Number);
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) return undefined;
  return { ahead, behind };
}

/**
 * How many of `branch`'s commits past `trunk` sit on NO `covered` branch —
 * the `pr` settle's question once phases land by pull request of their own
 * (many-plans-one-repo phase 8): with every lane that opened a PR excluded,
 * what is left on `pe/<slug>` is exactly what a run-branch pull request would
 * still be for. Merge commits are the console's own bookkeeping (`landLane`'s
 * `--no-ff`) and never count as work. `undefined` when git could not answer —
 * a missing branch is not zero.
 */
export async function uncoveredCommits(
  root: string, opts: { branch: string; trunk: string; covered: readonly string[] },
): Promise<number | undefined> {
  const out = await git(root, [
    'rev-list', '--count', '--no-merges', `${opts.trunk}..${opts.branch}`,
    ...opts.covered.map((ref) => `^${ref}`),
  ]);
  if (!out.ok) return undefined;
  const n = Number(out.stdout.trim());
  return Number.isFinite(n) ? n : undefined;
}

/**
 * The files `b` changed since it and `a` last agreed.
 *
 * Three dots, not two, and the difference is the whole reason a radar can
 * treat the base as just another participant. `a..b` is "everything b has
 * that a lacks", which after the base moves on includes commits that have
 * nothing to do with b's work; `a...b` is measured from the merge base, so
 * it is exactly what THIS branch did. Both sides of a pair are asked the
 * same way, which makes the intersection below symmetric.
 */
async function changedFiles(root: string, a: string, b: string, cap: number): Promise<string[]> {
  return (await changedFilesRead(root, a, b, cap)) ?? [];
}

/** `changedFiles`, with a diff git could not run told apart from one that found nothing (null) — a memo keeps only answers. */
async function changedFilesRead(root: string, a: string, b: string, cap: number): Promise<string[] | null> {
  const out = await git(root, ['diff', '--name-only', `${a}...${b}`]);
  if (!out.ok) return null;
  return out.stdout.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, cap);
}

/**
 * The commits `base..HEAD` added, subject-first and capped — the evidence
 * `phase.scope-drift` carries (S6).
 *
 * Deliberately here rather than in the caller: `never-push.test.ts` polices the
 * argument lists under `server/`, and one more file that shells git is one more
 * surface for that gate to reason about. `log` joins `WORKTREE_VERBS` as its
 * twelfth member for the reason `status` and `for-each-ref` are on it — a pure
 * read is still invisible to a gate that asks what THIS file runs.
 */
export async function commitsSince(
  repo: string, base: string, cap = 20,
): Promise<{ sha: string; subject: string }[]> {
  const out = await git(repo, [
    'log', `--max-count=${cap}`, '--format=%h%x00%s', `${base}..HEAD`,
  ]);
  if (!out.ok) return [];
  return out.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
    .map((line) => {
      const [sha, ...rest] = line.split('\0');
      return { sha: sha ?? '', subject: rest.join('\0') };
    })
    .filter((row) => row.sha);
}

/**
 * `commitsSince`, with the paths each commit touched — what the scope-drift
 * credit (control-tower phase 63, #88) needs to tell a phase's own declared
 * write (`docs/handoffs/<slug>/…`) and another plan's from a commit that left
 * the scope. ONE `log` for all of them rather than one call per commit, and
 * still the same verb, so `never-push.test.ts` has nothing new to reason
 * about. A merge lists no paths (`log` diffs a merge against nothing without
 * `-m`), which the credit reads as "paths unknown", never as "touched nothing".
 */
export async function commitsWithPaths(
  repo: string, base: string, cap = 20,
): Promise<{ sha: string; subject: string; paths: string[] }[]> {
  const out = await git(repo, [
    'log', `--max-count=${cap}`, '--name-only', '--format=%x01%h%x00%s', `${base}..HEAD`,
  ]);
  if (!out.ok) return [];
  const rows: { sha: string; subject: string; paths: string[] }[] = [];
  for (const chunk of out.stdout.split('\x01')) {
    const [head = '', ...rest] = chunk.split('\n');
    const [sha = '', ...subject] = head.split('\0');
    if (!sha.trim()) continue;
    rows.push({
      sha: sha.trim(),
      subject: subject.join('\0'),
      paths: rest.map((line) => line.trim()).filter(Boolean),
    });
  }
  return rows;
}

/** The same, plus whether the cap swallowed anything. */
export async function changedSince(
  root: string, base: string, branch: string, cap = FILE_CAP,
): Promise<{ files: string[]; truncated: boolean }> {
  const files = await changedFiles(root, base, branch, cap + 1);
  return { files: files.slice(0, cap), truncated: files.length > cap };
}

/**
 * Every checkout of this repository.
 *
 * One `worktree list --porcelain` for two questions the operator asks
 * separately — "what else is checked out" and "who is holding my branch" —
 * because they are one fact and two calls could disagree about it.
 *
 * `managed` is decided by PATH, not by branch name: the console's trees
 * live under its own state directory and an operator's hand-made
 * `../repo-pe-<slug>` does not, even though both stand on a `pe/…` branch.
 * The distinction matters exactly once, for `disk` — we may report on what
 * we made, and measuring someone else's checkout is not our business.
 */
/**
 * Undo git's C-style quoting of a porcelain value.
 *
 * 🔴 `worktree list --porcelain` does NOT always print a path or a lock reason
 * verbatim: anything holding a non-ASCII byte, a quote, a backslash or a
 * control character comes back wrapped in double quotes with those bytes
 * escaped — `"mine \342\200\224 do not touch"` for a reason with an em dash in
 * it. Measured, not assumed: a test wrote exactly that reason and read it back
 * mangled. It matters in both directions. A reason rendered with its escapes
 * intact is a journal line an operator cannot match against what they typed;
 * and a PATH quoted this way would be compared against a real directory and
 * never equal it, so a tree with an accented character in its path would read
 * as a different tree from itself.
 *
 * The octal escapes are BYTES, not code points — that is what `\342\200\224`
 * is — so they are collected and decoded as UTF-8 at the end rather than
 * turned into characters one at a time.
 */
export function unquoteGitValue(value: string): string {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
  const body = value.slice(1, -1);
  const bytes: number[] = [];
  const simple: Record<string, number> = {
    a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92,
  };
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== '\\') {
      // Everything that was not escaped is already a character; its own UTF-8
      // bytes go in, so a mixed value decodes as one string at the end.
      for (const byte of new TextEncoder().encode(body[i])) bytes.push(byte);
      continue;
    }
    const next = body[i + 1] ?? '';
    if (next in simple) { bytes.push(simple[next]); i += 1; continue; }
    const octal = /^[0-7]{1,3}/.exec(body.slice(i + 1));
    if (octal) { bytes.push(parseInt(octal[0], 8) & 0xff); i += octal[0].length; continue; }
    // A backslash git did not write as an escape. Keep it: inventing a rule
    // for it would corrupt a value that was fine.
    bytes.push(92);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export async function checkouts(
  root: string, stateRoot?: string | readonly string[], env?: NodeJS.ProcessEnv,
): Promise<CheckoutEntry[]> {
  const out = await git(root, ['worktree', 'list', '--porcelain'], env);
  if (!out.ok) return [];
  const home = realish(root);
  // Every home a console-made tree may stand in — the configured root AND the
  // older one, so a tree made before the setting flipped still reads as ours.
  const managedBases = (typeof stateRoot === 'string' ? [stateRoot] : [...(stateRoot ?? [])])
    .map((dir) => realish(dir));
  // A base names either a PARENT of our trees (`runs/`, the state directory)
  // or one tree itself (the staging checkout), so equality counts too — the
  // same two arms `sweepUnmanaged` uses, or the two would disagree about the
  // one tree `pe/integration` lives in.
  const ours = (dir: string): boolean => managedBases.some((base) => dir === base || dir.startsWith(`${base}${sep}`));
  const entries: CheckoutEntry[] = [];
  let current: CheckoutEntry | null = null;

  for (const raw of out.stdout.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('worktree ')) {
      const dir = realish(unquoteGitValue(line.slice('worktree '.length).trim()));
      current = {
        dir,
        root: dir === home,
        managed: ours(dir),
        prunable: false,
      };
      entries.push(current);
    } else if (!current) {
      continue;
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      current.prunable = true;
    } else if (line === 'locked' || line.startsWith('locked ')) {
      // Two shapes, and the bare one is not a missing value: git lets a tree
      // be locked with no reason, and `''` is what says so. `ourWorktreeLock`
      // reads it as somebody else's, which is the safe answer for a lock that
      // declines to say who wrote it.
      current.locked = line === 'locked'
        ? ''
        : unquoteGitValue(line.slice('locked '.length).trim());
    }
  }

  // git's own quirk, corrected here so every reader sees a tree: inside a
  // repository whose git directory lives elsewhere — a submodule's
  // `.git/modules/<name>` under its superproject — `worktree list` prints THAT
  // directory as the main working tree rather than the tree itself. The
  // repository's working directory is the one we were asked about, and it is
  // the row a person is looking for.
  if (!entries.some((entry) => entry.dir === home)) {
    const common = await git(root, ['rev-parse', '--git-common-dir'], env);
    const spelled = common.ok ? common.stdout.trim() : '';
    const commonDir = spelled ? realish(isAbsolute(spelled) ? spelled : join(root, spelled)) : '';
    for (const entry of entries) {
      if (commonDir && entry.dir === commonDir) {
        entry.dir = home;
        entry.root = true;
        entry.managed = ours(home);
      }
    }
  }
  return entries;
}

/**
 * Bytes a directory occupies, or `undefined`.
 *
 * `du -sk` rather than a recursive walk in node: a checkout of this
 * repository is tens of thousands of files, and a probe that costs a
 * hundred thousand `stat` calls every five minutes is a monitoring layer
 * that becomes the thing worth monitoring. A machine without `du`, or a
 * directory that has gone, answers `undefined` like every other probe.
 *
 * 🔴 And it is a number nobody acts on, so it never competes with the work
 * (control-tower phase 112, #171). Measured on a hub console: three `du -sk`
 * of one LIVE mirror's repositories ran at once at load 279 on 14 cores, one
 * 42 s past its 30 s ceiling, and every read API timed out in that window; on
 * a 14-repository mirror 1,419 of 1,419 scans hit the ceiling and answered
 * nothing. So, in the order a "no" costs least:
 *  - a `live` tree — a run is writing into it — is never handed to `du`;
 *  - at most ONE `du` runs console-wide: a second caller answers `undefined`
 *    at once rather than queueing a scan behind a scan;
 *  - nothing is measured while the one-minute load exceeds twice the cores;
 *  - a tree whose scan hit the ceiling is too large to measure in 30 s, and is
 *    not asked again for `TREE_DISK_RETRY_MS` — retrying it on every poll was
 *    the whole of the second measurement above;
 *  - the ceiling walks the signals ladder (SIGCONT, SIGTERM to the group, then
 *    SIGKILL) and the slot is held until it has, so a scan in uninterruptible disk
 *    sleep is not joined by the next one.
 * `exec` and `load` are seams for the tests; nothing else passes them.
 */
export async function treeDisk(dir: string, opts: {
  live?: boolean;
  exec?: (file: string, argv: readonly string[], options: ShellOptions) => Promise<ShellRun>;
  load?: () => { one: number; cpus: number };
  now?: () => number;
} = {}): Promise<number | undefined> {
  if (opts.live || !existsSync(dir)) return undefined;
  if (treeDiskBusy) return undefined;
  const now = (opts.now ?? Date.now)();
  loadTreeDiskMemory();
  const failedAt = treeDiskTooLarge.get(dir);
  if (failedAt !== undefined && now - failedAt < TREE_DISK_RETRY_MS) return undefined;
  const { one, cpus } = (opts.load ?? machineLoad)();
  if (one > TREE_DISK_LOAD_FACTOR * Math.max(1, cpus)) return undefined;
  treeDiskBusy = true;
  try {
    const out = await (opts.exec ?? shell)('du', ['-sk', dir], {
      channel: 'shell',
      intent: 'tree-disk',
      timeout: TREE_DISK_TIMEOUT_MS,
      ceiling: 'ladder',
      capture: { keep: 1024 * 1024, mode: 'head' },
      env: { ...process.env, LC_ALL: 'C', BLOCKSIZE: '1024' },
      // `du` warns and exits non-zero on any directory it cannot read, which is
      // routine under a tree the operator owns differently.
      expectFailure: true,
    });
    if (out.timedOut) {
      treeDiskTooLarge.set(dir, now);
      saveTreeDiskMemory();
      return undefined;
    }
    if (treeDiskTooLarge.delete(dir)) saveTreeDiskMemory();
    if (!out.ok) return undefined;
    const kb = Number(out.stdout.trim().split(/\s+/)[0]);
    return Number.isFinite(kb) ? kb * 1024 : undefined;
  } finally {
    treeDiskBusy = false;
  }
}

/** How long one `du` may run before the ladder ends it. */
export const TREE_DISK_TIMEOUT_MS = 30_000;
/** How long a tree that was too large to measure in time is left alone. */
export const TREE_DISK_RETRY_MS = 6 * 60 * 60_000;
/** Measurement waits while the one-minute load exceeds this many times the cores. */
export const TREE_DISK_LOAD_FACTOR = 2;
/** The one `du` the console may have in flight. */
let treeDiskBusy = false;
/** Trees whose last scan hit the ceiling, and when. */
const treeDiskTooLarge = new Map<string, number>();

/**
 * The back-off survives a restart (steady-console phase 7, N-61, #639).
 *
 * The map was process memory, so every restart paid the 30 s ceiling again for each tree it had
 * already learned was too large — on a console that restarts for updates that is most of the
 * point of having a back-off. It is written to `<instance state>/tree-disk.json` on every change
 * and read at the first use; an unreadable file is an empty memory, never an error.
 */
const TREE_DISK_FILE = (): string => join(INSTANCE_STATE_DIR, 'tree-disk.json');
let treeDiskLoaded = false;

function loadTreeDiskMemory(): void {
  if (treeDiskLoaded) return;
  treeDiskLoaded = true;
  try {
    const rows = JSON.parse(readFileSync(TREE_DISK_FILE(), 'utf8')) as { tooLarge?: Record<string, unknown> };
    for (const [dir, at] of Object.entries(rows.tooLarge ?? {})) {
      if (typeof at === 'number' && Number.isFinite(at) && !treeDiskTooLarge.has(dir)) treeDiskTooLarge.set(dir, at);
    }
  } catch {
    // No file yet, or one nobody can read: nothing is remembered, which is the old behaviour.
  }
}

function saveTreeDiskMemory(): void {
  try {
    mkdirSync(INSTANCE_STATE_DIR, { recursive: true });
    const file = TREE_DISK_FILE();
    writeFileSync(`${file}.tmp`, JSON.stringify({ tooLarge: Object.fromEntries(treeDiskTooLarge) }));
    renameSync(`${file}.tmp`, file);
  } catch {
    // The back-off is an optimisation; a disk that refuses it costs one more scan, not a failure.
  }
}

/** Whether this tree's last scan hit the ceiling and is being left alone. */
export function treeDiskIsTooLarge(dir: string, now: number = Date.now()): boolean {
  loadTreeDiskMemory();
  const at = treeDiskTooLarge.get(dir);
  return at !== undefined && now - at < TREE_DISK_RETRY_MS;
}

/** What a restart does to the memory: drop it, so the file is all that is left. For the tests. */
export function forgetTreeDiskMemory(): void {
  treeDiskTooLarge.clear();
  treeDiskLoaded = false;
}

function machineLoad(): { one: number; cpus: number } {
  return { one: loadavg()[0] ?? 0, cpus: availableParallelism() };
}

/**
 * Would these two branches collide?
 *
 * Two rungs, cheapest first, because the expensive one is only ever
 * interesting when the cheap one already said yes:
 *
 *  1. **Do they touch the same files at all?** The intersection of what
 *     each changed since their merge base. Empty means `clean`, and that
 *     is the overwhelmingly common answer for two phases of one plan —
 *     one `diff --name-only` each and we are done.
 *  2. **Would the merge itself conflict?** Only then, `merge-tree
 *     --write-tree`, which merges in memory and exits 1 with the
 *     conflicted paths.
 *
 * So `overlap` is the honest middle: the same files, no textual conflict
 * YET. That is the state where serializing the two lanes is still cheap,
 * which is the only reason a radar is worth having — a `conflicted`
 * verdict arrives when the damage is already done.
 */
export async function radarPair(root: string, a: string, b: string, context?: RadarContext): Promise<RadarPair> {
  const ctx = context ?? await radarContextOf(root);
  // Each side is measured on its FRESHEST tip (N-9), and named as asked: a
  // pair is traced back to a run by the branch name, never by a remote ref.
  const [refA, refB] = await Promise.all([radarRef(root, a, ctx), radarRef(root, b, ctx)]);
  const [tipA, tipB] = await Promise.all([radarTip(root, refA, ctx), radarTip(root, refB, ctx)]);
  // A branch that answered nothing at all is not the same as a branch that
  // changed nothing, and only one of the two is safe to call `clean`.
  if (!tipA || !tipB) return { a, b, state: 'unknown', files: [] };
  const hasBase = Boolean(ctx.base);
  const baseTip = ctx.base ? await radarTip(root, ctx.base, ctx) : '';
  const { verdict } = await pairVerdict(root, {
    tipA, tipB, baseTip, hasBase, aIsBase: hasBase && refA === ctx.base, bIsBase: hasBase && refB === ctx.base,
  });
  // The verdict is the commits'; the names are this ask's. Copied, because a
  // kept verdict is every later reader's too.
  return {
    a, b, state: verdict.state, files: [...verdict.files],
    ...(verdict.own ? { own: { a: [...verdict.own.a], b: [...verdict.own.b] }, ...(ctx.base ? { base: ctx.base } : {}) } : {}),
  };
}

/**
 * What a pair was measured ON: the two commits, the base's commit, and whether
 * either side IS the base (the base is never "held by the base", whatever
 * other branch happens to point at the same commit).
 */
type PairSides = { tipA: string; tipB: string; baseTip: string; hasBase: boolean; aIsBase: boolean; bIsBase: boolean };

/** A pair's verdict without its names — what the memo keeps. */
type PairVerdict = { state: RadarState; files: string[]; own?: { a: string[]; b: string[] } };

/** A verdict, and whether every git answer under it was an answer — only those are kept. */
type PairMeasured = { verdict: PairVerdict; sure: boolean };

/**
 * The radar's memos (#681).
 *
 * A pair's verdict is a fact about three COMMITS — the two tips and the base —
 * and commits do not change. It was measured again on every probe all the
 * same: by each run every five minutes, and by the repository radar on every
 * `run:git`, every pair, though one branch moving can change at most the pairs
 * it is in. Sixteen branches are a hundred and twenty pairs; the hub's console
 * spent 69 % of its one thread starting git, and every session's hook waited
 * on it. So the verdict is kept by what it was measured on, for the life of
 * the process, shared by every run's probe and the repository radar: a pair
 * whose commits did not move starts no process at all.
 *
 * Promises, so two probes asking at once share one measurement. Bounded,
 * oldest out first. A measurement git could not finish is never kept.
 *
 * Keyed by the commits ALONE, never by the directory they were asked in: an
 * object id names the same content in every checkout, so a run's own tree,
 * its repository's root and a mirror's mount of it — three paths to one
 * object database — hold one verdict, not three.
 */
const RADAR_MEMO_CAP = 4096;
const radarMerges = new Map<string, Promise<PairMerge>>();
const radarVerdicts = new Map<string, Promise<PairMeasured>>();
const radarHeld = new Map<string, Promise<{ held: boolean; sure: boolean }>>();
const radarAncestry = new Map<string, Promise<boolean | null>>();
const radarOddTips = new Map<string, Promise<string>>();
const radarMemoCounts = { hits: 0, misses: 0 };

function memoGet<T>(memo: Map<string, T>, key: string): T | undefined {
  const hit = memo.get(key);
  if (hit === undefined) return undefined;
  // Read is use: the entry moves to the young end.
  memo.delete(key);
  memo.set(key, hit);
  return hit;
}

function memoSet<T>(memo: Map<string, T>, key: string, value: T): void {
  memo.delete(key);
  memo.set(key, value);
  while (memo.size > RADAR_MEMO_CAP) {
    const oldest = memo.keys().next().value;
    if (oldest === undefined) break;
    memo.delete(oldest);
  }
}

/** Keep `asked` under `key` — and drop it again if it turns out not to be an answer. */
function memoKeep<T>(memo: Map<string, Promise<T>>, key: string, asked: Promise<T>, answered: (value: T) => boolean): Promise<T> {
  memoSet(memo, key, asked);
  const drop = (): void => { if (memo.get(key) === asked) memo.delete(key); };
  void asked.then((value) => { if (!answered(value)) drop(); }, drop);
  return asked;
}

/** How many verdicts the radar holds and how often one was reused — the health series' and the tests' reading. */
export function radarMemoStats(): { verdicts: number; conflicts: number; held: number; hits: number; misses: number } {
  return {
    verdicts: radarMerges.size, conflicts: radarVerdicts.size, held: radarHeld.size,
    hits: radarMemoCounts.hits, misses: radarMemoCounts.misses,
  };
}

/** What a restart does to the radar's memos: drop them. For the tests. */
export function forgetRadarMemo(): void {
  radarMerges.clear();
  radarVerdicts.clear();
  radarHeld.clear();
  radarAncestry.clear();
  radarOddTips.clear();
  radarMemoCounts.hits = 0;
  radarMemoCounts.misses = 0;
}

/**
 * A pair's verdict, from memory where the commits did not move.
 *
 * Two memos, because a verdict has two halves and only one of them reads the
 * base. Whether two tips touch the same files, and whether their merge
 * conflicts, is a fact about the TWO commits; what a conflict means — is one
 * side already the trunk's, which side changed the files itself — also reads
 * the base. So a trunk that moves re-asks only the conflicted pairs, and the
 * hundred clean ones beside them stay answered.
 */
async function pairVerdict(root: string, sides: PairSides): Promise<PairMeasured> {
  const mergeKey = `${sides.tipA}\u0000${sides.tipB}`;
  let merging = memoGet(radarMerges, mergeKey);
  if (merging) radarMemoCounts.hits += 1;
  else {
    radarMemoCounts.misses += 1;
    merging = memoKeep(radarMerges, mergeKey, measureMerge(root, sides.tipA, sides.tipB), (measured) => measured.sure);
  }
  const merged = await merging;
  if (!merged.conflicted) return { verdict: merged.verdict, sure: merged.sure };

  const key = [
    mergeKey, sides.hasBase ? sides.baseTip || '?' : '-', sides.aIsBase ? 'a' : '', sides.bIsBase ? 'b' : '',
  ].join('\u0000');
  const kept = memoGet(radarVerdicts, key);
  if (kept) return kept;
  return memoKeep(radarVerdicts, key, (async () => {
    const conflicted = await conflictedVerdict(root, sides, merged.conflicted!);
    return { verdict: conflicted.verdict, sure: merged.sure && conflicted.sure };
  })(), (measured) => measured.sure);
}

/** The two-commit half of a pair: `clean`, `overlap`, `unknown` — or the files its merge conflicts in. */
type PairMerge = { verdict: PairVerdict; conflicted?: string[]; sure: boolean };

/** The measurement itself, on two commits — `radarPair`'s two rungs. */
async function measureMerge(root: string, tipA: string, tipB: string): Promise<PairMerge> {
  const [fromA, fromB] = await Promise.all([
    changedFilesRead(root, tipB, tipA, FILE_CAP),
    changedFilesRead(root, tipA, tipB, FILE_CAP),
  ]);
  const sure = fromA !== null && fromB !== null;
  const inB = new Set(fromB ?? []);
  const overlap = (fromA ?? []).filter((file) => inB.has(file));
  if (!overlap.length) return { verdict: { state: 'clean', files: [] }, sure };

  const merged = await git(root, ['merge-tree', '--write-tree', '--name-only', tipA, tipB]);
  // Exit 1 IS the conflict answer, so a non-ok run is not a failed probe —
  // it is the interesting result. A probe that could not run at all prints
  // nothing on stdout, and that is the case that stays `unknown`.
  const lines = merged.stdout.split('\n');
  if (!merged.ok && lines.length > 1) {
    // `<tree oid>` then the conflicted paths, then a blank line and git's
    // prose. Only the middle section is data.
    const files: string[] = [];
    for (const raw of lines.slice(1)) {
      const line = raw.trim();
      if (!line) break;
      files.push(line);
    }
    if (files.length) {
      const named = files.slice(0, RADAR_FILE_CAP);
      return { verdict: { state: 'conflicted', files: named }, conflicted: named, sure };
    }
  }
  if (!merged.ok) return { verdict: { state: 'unknown', files: overlap.slice(0, RADAR_FILE_CAP) }, sure: false };
  return { verdict: { state: 'overlap', files: overlap.slice(0, RADAR_FILE_CAP) }, sure };
}

/**
 * What one probe knows about a repository's radar, asked once and shared by
 * every pair (steady-console phase 10, N-9): the base the pairs are measured
 * from, every branch's tip, and each participant's freshest ref. The memos are
 * promises, so two pairs asking at once share one git call.
 */
export type RadarContext = {
  /** The root checkout's branch, by its local name. */
  baseName?: string;
  /** The ref measured as the base: `origin/<baseName>` while it exists, else `baseName`. */
  base?: string;
  /**
   * Every local and remote-tracking branch's commit as ONE `for-each-ref`
   * listed them (#681), by full ref name. Absent when git could not list
   * them; each tip is then asked for by name, as it used to be.
   */
  tips?: Map<string, string>;
  /** That listing's digest: what a ref the listing cannot hold was resolved against. */
  digest?: string;
  refs: Map<string, Promise<string>>;
  /** Tips asked of git by name within this probe — the refs no listing holds. */
  asked?: Map<string, Promise<string>>;
};

/** How often the radar may fetch one repository's trunk and one run branch (Rule 3): ten minutes. */
export const RADAR_FETCH_MS = 10 * 60_000;

/** When the radar last fetched each (repository, branch) — the cadence `radarFetch` keeps. */
const radarFetchedAt = new Map<string, number>();

/**
 * The radar's fetch (N-9): the base and the probing run's branch, through the
 * one fetch shape, at most once per `RADAR_FETCH_MS` per repository and branch
 * — keyed by the branch too, or two runs of one repository would take turns
 * starving each other's branch of its fetch. Only a repository that already
 * has the base's remote copy is fetched, `landingTarget`'s rule. A failed
 * fetch leaves the refs as they stand; the next window tries again.
 *
 * The cadence is read FIRST (#681): inside its window nothing is asked of git
 * at all — the remote-copy check was one process per repository per probe.
 */
async function radarFetch(root: string, baseName: string | undefined, branch: string | undefined, fetch: boolean | undefined): Promise<void> {
  if (fetch === false || !baseName) return;
  const key = `${root}\u0000${branch ?? ''}`;
  const now = Date.now();
  const last = radarFetchedAt.get(key);
  if (last !== undefined && now - last < RADAR_FETCH_MS) return;
  if (!(await refExists(root, `refs/remotes/origin/${baseName}`))) return;
  radarFetchedAt.set(key, now);
  await fetchTrunk(root, baseName, branch);
}

/**
 * The base a repository's radar measures from, every branch's tip, and fresh
 * memos for one probe — from ONE process (#681). `%(HEAD)` marks the branch
 * the root checkout stands on, so the listing answers `baseBranch` too, and
 * every "does this ref exist" and "which commit is it" a pair used to ask one
 * process each is a lookup in it.
 */
export async function radarContextOf(root: string): Promise<RadarContext> {
  const listed = await git(root, ['for-each-ref', '--format=%(HEAD)%00%(refname)%00%(objectname)', 'refs/heads', 'refs/remotes']);
  if (!listed.ok) {
    // A git that could not list: the base as it was always read, and every
    // tip asked for by name.
    const named = await baseBranch(root);
    const remoteOf = named && fetchableBranch(named) && await refExists(root, `refs/remotes/origin/${named}`)
      ? `origin/${named}` : undefined;
    const measured = remoteOf ?? named;
    return { ...(named ? { baseName: named } : {}), ...(measured ? { base: measured } : {}), refs: new Map(), asked: new Map() };
  }
  const tips = new Map<string, string>();
  let baseName: string | undefined;
  for (const line of listed.stdout.split('\n')) {
    const [head, ref, oid] = line.split('\u0000');
    if (!ref || !oid) continue;
    tips.set(ref, oid);
    if (head === '*' && ref.startsWith('refs/heads/')) baseName = ref.slice('refs/heads/'.length);
  }
  const remote = baseName && fetchableBranch(baseName) && tips.has(`refs/remotes/origin/${baseName}`)
    ? `origin/${baseName}` : undefined;
  const base = remote ?? baseName;
  return {
    ...(baseName ? { baseName } : {}), ...(base ? { base } : {}),
    tips, digest: createHash('sha1').update(listed.stdout).digest('hex'),
    refs: new Map(), asked: new Map(),
  };
}

/**
 * A ref spelled as something a listing of branches cannot hold — a full ref
 * name, `HEAD`, a commit id, a revision expression. Only these are still asked
 * of git by name; a plain branch name the listing does not hold is a branch
 * that is not there.
 */
const ODD_REF = /^refs\/|^HEAD$|^[0-9a-f]{7,64}$|[\^~@{:]/;

/**
 * The commit a ref names, or `''`. From the probe's one listing — a local
 * branch first, then a remote-tracking one, git's own order for a short name.
 * A ref the listing cannot hold is asked of git once per listing: its answer
 * can only have moved if some ref did, and then the listing's digest moved.
 */
function radarTip(root: string, ref: string, ctx: RadarContext): Promise<string> {
  if (ctx.tips) {
    const listed = ctx.tips.get(`refs/heads/${ref}`) ?? ctx.tips.get(`refs/remotes/${ref}`);
    if (listed) return Promise.resolve(listed);
    if (!ODD_REF.test(ref)) return Promise.resolve('');
  }
  const asked = (ctx.asked ??= new Map());
  let memo = asked.get(ref);
  if (!memo) {
    const key = `${root}\u0000${ctx.digest ?? ''}\u0000${ref}`;
    memo = ctx.digest ? memoGet(radarOddTips, key) : undefined;
    if (!memo) {
      memo = commitOf(root, `${ref}^{commit}`);
      if (ctx.digest) memoSet(radarOddTips, key, memo);
    }
    asked.set(ref, memo);
  }
  return memo;
}

/**
 * Is `local` wholly inside `pushed` — the branch's pushed tip already holds
 * its local one? A fact about two commits, so it is asked once (#681).
 */
async function pushedHolds(root: string, pushed: string, local: string): Promise<boolean> {
  if (pushed === local) return true;
  const key = `${pushed}\u0000${local}`;
  const kept = memoGet(radarAncestry, key);
  if (kept) return (await kept) === true;
  const asked = memoKeep(radarAncestry, key, (async () => {
    const ahead = await git(root, ['rev-list', '--count', `${pushed}..${local}`]);
    return ahead.ok ? ahead.stdout.trim() === '0' : null;
  })(), (value) => value !== null);
  return (await asked) === true;
}

/**
 * The ref a participant is measured on: the base's local name is the base
 * (a local trunk is never measured while its remote copy exists — N-9), and a
 * branch whose local tip is behind its pushed one is measured on the pushed
 * one, `remoteLandingOf`'s freshest-tip rule. Anything else is itself.
 */
function radarRef(root: string, name: string, ctx: RadarContext): Promise<string> {
  let memo = ctx.refs.get(name);
  if (!memo) {
    memo = (async () => {
      if (ctx.base && name === ctx.baseName) return ctx.base;
      if (name === ctx.base || name.startsWith('origin/') || !fetchableBranch(name)) return name;
      const pushed = ctx.tips ? ctx.tips.get(`refs/remotes/origin/${name}`) ?? '' : await commitOf(root, `refs/remotes/origin/${name}`);
      if (!pushed) return name;
      const local = ctx.tips ? ctx.tips.get(`refs/heads/${name}`) ?? '' : await commitOf(root, `refs/heads/${name}`);
      if (!local) return `origin/${name}`;
      return await pushedHolds(root, pushed, local) ? `origin/${name}` : name;
    })();
    ctx.refs.set(name, memo);
  }
  return memo;
}

/**
 * Does the base's commit already hold this tip's every change — ancestry,
 * content or its squash (`proveLanding`)? A fact about two commits: asked once
 * and kept (#681), where it used to be asked per probe, per run, and — by the
 * repository radar — per conflicted pair, each ask a scan of up to a hundred
 * of the trunk's commits.
 */
function heldByBase(root: string, tip: string, baseTip: string): Promise<{ held: boolean; sure: boolean }> {
  const key = `${tip}\u0000${baseTip}`;
  const kept = memoGet(radarHeld, key);
  if (kept) return kept;
  return memoKeep(radarHeld, key, (async () => {
    const proof = await proveLanding(root, tip, { ref: baseTip, into: baseTip });
    return { held: proof.state === 'contained', sure: proof.state !== 'unknown' };
  })(), (answer) => answer.sure);
}

/** The base is never held by itself. */
const NOT_HELD = Object.freeze({ held: false, sure: true });

/**
 * A pair whose merge conflicts — unless the base already holds one side
 * (N-9): that branch's work is the trunk's now, its pair is no conflict of its
 * own (the trunk's pair with the other side says whatever remains), so it
 * reads `clean`. Otherwise `own` records which conflicting files each side
 * changed since it left the base (#574).
 */
async function conflictedVerdict(root: string, sides: PairSides, files: string[]): Promise<PairMeasured> {
  const { tipA, tipB, baseTip } = sides;
  if (!sides.hasBase) return { verdict: { state: 'conflicted', files }, sure: true };
  // A base git could not name measures nothing: the conflict stands without
  // its record, and is asked again.
  if (!baseTip) return { verdict: { state: 'conflicted', files }, sure: false };
  const heldA = sides.aIsBase ? NOT_HELD : await heldByBase(root, tipA, baseTip);
  if (heldA.held) return { verdict: { state: 'clean', files: [] }, sure: true };
  const heldB = sides.bIsBase ? NOT_HELD : await heldByBase(root, tipB, baseTip);
  if (heldB.held) return { verdict: { state: 'clean', files: [] }, sure: true };
  const [ownA, ownB] = await Promise.all([
    changedAmong(root, baseTip, tipA, files),
    changedAmong(root, baseTip, tipB, files),
  ]);
  // A side git could not answer for leaves the record out: "unknown" and
  // "changed none" lead to different recommendations.
  if (!ownA || !ownB) return { verdict: { state: 'conflicted', files }, sure: false };
  return { verdict: { state: 'conflicted', files, own: { a: ownA, b: ownB } }, sure: heldA.sure && heldB.sure };
}

/**
 * Which of `files` `ref` changed since it left `base` — the three-dot diff,
 * asked of those paths alone (each a literal pathspec), so a branch that
 * changed thousands of files is not cut off by a cap before the one asked
 * about. Null when git could not answer.
 */
async function changedAmong(root: string, base: string, ref: string, files: readonly string[]): Promise<string[] | null> {
  if (!files.length) return [];
  const out = await git(root, ['diff', '--name-only', `${base}...${ref}`, '--', ...files.map((file) => `:(literal)${file}`)]);
  if (!out.ok) return null;
  const changed = new Set(out.stdout.split('\n').map((line) => line.trim()).filter(Boolean));
  return files.filter((file) => changed.has(file));
}

/**
 * Do two probes say the same thing about the repository?
 *
 * Compared through an ALLOWLIST of the facts an operator reads off the card,
 * never by stripping the fields known to move. Two move on their own: `at`, the
 * probe's own clock, and `disk` — `du` of a tree a session is writing into,
 * which changes on every tick for as long as the session lives. The first cut
 * stripped `at` alone, so every five-minute probe of a run with a live lane was
 * "news" and the `run:git` stream fired on a timer — the firehose the
 * transition rule exists to prevent (console-parallel-repaint P1, W4). And a
 * strip-list is the wrong shape for that: the next timestamp-ish field would
 * have re-opened the firehose silently. The allowlist is typed TOTAL over
 * `RunGitView` minus the two clocks, so adding a field to the view is a type
 * error here until somebody decides whether it is a fact or a clock.
 *
 * What survives is everything a person can act on: a commit (`divergence`,
 * `files`), a new or vanished checkout, a branch moving, a radar verdict.
 */
export function sameGitFacts(a: RunGitView | null, b: RunGitView | null): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify(gitFacts(a)) === JSON.stringify(gitFacts(b));
}

/** The facts of a view — total over the type minus its two clocks, by construction. */
function gitFacts(view: RunGitView): Record<Exclude<keyof RunGitView, 'at' | 'disk'>, unknown> {
  return {
    base: view.base,
    branch: view.branch,
    workRoot: view.workRoot,
    divergence: view.divergence,
    files: view.files,
    filesTruncated: view.filesTruncated,
    // Per-checkout `disk` is the same clock, one level down.
    checkouts: view.checkouts.map(({ disk: _disk, ...entry }) => entry),
    radar: view.radar,
  };
}

/**
 * Worst first, so a truncated render still shows the thing that matters.
 *
 * `unknown` sorts ABOVE `clean` on purpose and that is the ordering
 * `RADAR_STATES`'s own doc argues for: a pair the probe could not measure
 * is not a safe pair, and burying it under the ones that were measured
 * and found fine is how it would come to read as one.
 *
 * A `Record<RadarState, …>` and not an ordered array of the words: the
 * compiler holds the keys total against the vocabulary's owner, so a
 * fifth verdict is a type error here rather than a rank of `undefined`
 * that sorts silently — and `test/vocab-owners.test.ts` permits exactly
 * this shape for exactly that reason, while a re-typed array or union of
 * the same four words is the second source of truth it forbids.
 */
const RADAR_RANK: Record<RadarState, number> = { conflicted: 0, overlap: 1, unknown: 2, clean: 3 };

/**
 * A pair's identity, order-independent — `a×b` and `b×a` are one question.
 *
 * Re-exported, not defined: `shared/worktree-model.js` owns it so that
 * `server/inbox.ts` can recognise a key without importing this module (the
 * `RadarState` arrangement, for the same reason). Every server-side caller
 * keeps its one import from here.
 */
export { pairKey };

/**
 * Everything a run's Git card needs, in one pass.
 *
 * Deliberately ONE function rather than a surface per fact: the numbers
 * only mean anything together (ahead of WHAT, overlapping with WHOM), and
 * a caller assembling them from four awaits would be describing four
 * different moments of a repository that other sessions are committing to.
 *
 * The radar's participants are every branch with a live checkout —
 * console-managed or not — plus the base. Not "the branches this console
 * started", because a conflict does not care who created the tree: the
 * operator's own hand-made worktree on `pe/<other-plan>` collides exactly
 * as hard, and it is the one the console would otherwise never mention.
 */
export async function probeRunGit(opts: {
  root: string;
  branch?: string;
  workRoot?: string;
  /** The console's managed directories (every worktree home), to tell our trees from an operator's. */
  stateRoot?: string | readonly string[];
  /** The run is being driven: its trees keep no fresh `du` (#171) — `disk` is then unknown. */
  live?: boolean;
  /** `false` measures the remote-tracking refs as they stand; else `radarFetch`'s cadence (N-9). */
  fetch?: boolean;
}): Promise<RunGitView> {
  const { root, branch, workRoot } = opts;
  const runLive = opts.live ?? false;
  const at = new Date().toISOString();
  // The remote's word first (steady-console phase 10, N-9): the base and this
  // run's branch, fetched at most once per `RADAR_FETCH_MS`, then the base is
  // the remote copy of the root's branch whenever it exists.
  await radarFetch(root, await baseBranch(root), branch, opts.fetch);
  const ctx = await radarContextOf(root);
  const base = ctx.base;
  const registry = await checkouts(root, opts.stateRoot);

  for (const entry of registry) {
    if (entry.managed && !entry.prunable) entry.disk = await treeDisk(entry.dir, { live: runLive });
  }

  const view: RunGitView = {
    at,
    ...(base ? { base } : {}),
    ...(branch ? { branch } : {}),
    ...(workRoot ? { workRoot } : {}),
    files: [],
    filesTruncated: false,
    checkouts: registry,
    radar: [],
  };

  if (branch && base && await refExists(root, branch)) {
    const measured = await radarRef(root, branch, ctx);
    view.divergence = await divergence(root, measured, base);
    const changed = await changedSince(root, base, measured);
    view.files = changed.files;
    view.filesTruncated = changed.truncated;
  }
  if (workRoot) {
    const here = registry.find((entry) => entry.dir === realish(workRoot));
    view.disk = here?.disk ?? await treeDisk(workRoot, { live: runLive });
  }

  // The participants: every branch that has a checkout right now, plus the
  // base. A `Set` because the base usually IS the root checkout's branch,
  // and asking a branch about itself is not a question — which is also why
  // the root's branch is spelled as the base: its local copy is never a
  // participant while the remote one is the base (N-9).
  const live = new Set<string>();
  for (const entry of registry) {
    if (entry.branch && !entry.prunable) live.add(entry.branch === ctx.baseName && base ? base : entry.branch);
  }
  if (base) live.add(base);
  const participants = [...live].sort();

  for (let i = 0; i < participants.length; i += 1) {
    for (let j = i + 1; j < participants.length; j += 1) {
      view.radar.push(await radarPair(root, participants[i], participants[j], ctx));
    }
  }
  view.radar.sort((x, y) => RADAR_RANK[x.state] - RADAR_RANK[y.state]
    || pairKey(x.a, x.b).localeCompare(pairKey(y.a, y.b)));

  return view;
}

/**
 * `probeRunGit` for a MIRROR: each mounted repository is probed on its own —
 * base, divergence, files, checkouts, radar — and the answers aggregate into
 * ONE view whose checkout entries say which repository they belong to and
 * whose radar keys are repo-qualified (`qualifiedRef`), because `pe/<slug>`
 * in two mounted repositories is two unrelated refs that happen to share a
 * name. No top-level `base` or `divergence`: there is no honest single
 * number over N repositories, and `unknown` beats a made-up one.
 */
export async function probeMirrorGit(opts: {
  root: string;
  branch: string;
  workRoot: string;
  /** Root-relative paths of the mounted repositories. */
  mounts: readonly string[];
  stateRoot?: string | readonly string[];
  /** See `probeRunGit`. */
  live?: boolean;
  /** See `probeRunGit`. */
  fetch?: boolean;
}): Promise<RunGitView> {
  const runLive = opts.live ?? false;
  const view: RunGitView = {
    at: new Date().toISOString(),
    branch: opts.branch,
    workRoot: opts.workRoot,
    files: [],
    filesTruncated: false,
    checkouts: [],
    radar: [],
  };
  view.disk = await treeDisk(opts.workRoot, { live: runLive });

  for (const rel of opts.mounts) {
    const source = join(opts.root, rel);
    // Per repository, the remote's word first (N-9) — `probeRunGit`'s rule.
    await radarFetch(source, await baseBranch(source), opts.branch, opts.fetch);
    const ctx = await radarContextOf(source);
    const base = ctx.base;
    const registry = await checkouts(source, opts.stateRoot);
    for (const entry of registry) {
      if (entry.managed && !entry.prunable) entry.disk = await treeDisk(entry.dir, { live: runLive });
      view.checkouts.push({ ...entry, repo: rel });
    }
    if (base && await refExists(source, opts.branch)) {
      const changed = await changedSince(source, base, await radarRef(source, opts.branch, ctx));
      view.files.push(...changed.files.map((file) => join(rel, file)));
      if (changed.truncated) view.filesTruncated = true;
    }
    // The radar, per repository: every branch with a live checkout HERE, plus
    // this repository's own base. Cross-repository pairs are never asked —
    // two refs in unrelated object databases have no merge-base to measure.
    const live = new Set<string>();
    for (const entry of registry) {
      if (entry.branch && !entry.prunable) live.add(entry.branch === ctx.baseName && base ? base : entry.branch);
    }
    if (base) live.add(base);
    const participants = [...live].sort();
    for (let i = 0; i < participants.length; i += 1) {
      for (let j = i + 1; j < participants.length; j += 1) {
        const pair = await radarPair(source, participants[i], participants[j], ctx);
        view.radar.push({
          ...pair,
          a: qualifiedRef(rel, pair.a),
          b: qualifiedRef(rel, pair.b),
          files: pair.files.map((file) => join(rel, file)),
          ...(pair.own ? { own: { a: pair.own.a.map((file) => join(rel, file)), b: pair.own.b.map((file) => join(rel, file)) } } : {}),
          ...(pair.base ? { base: qualifiedRef(rel, pair.base) } : {}),
        });
      }
    }
  }

  if (view.files.length > FILE_CAP) {
    view.files = view.files.slice(0, FILE_CAP);
    view.filesTruncated = true;
  }
  view.radar.sort((x, y) => RADAR_RANK[x.state] - RADAR_RANK[y.state]
    || pairKey(x.a, x.b).localeCompare(pairKey(y.a, y.b)));
  return view;
}

/* ------------------------------------------------------------------ *
 * Landing — the ONE seam that may ever reach a remote
 * ------------------------------------------------------------------ */

/**
 * The branches this console may ever push: a run branch `pe/<slug>` or a lane
 * branch `pe/<slug>-p<N>` — the two shapes `laneNames` mints, and nothing a
 * person would name a trunk. A ref outside this shape is refused BEFORE git is
 * spawned, whatever the caller was allowed.
 *
 * The hyphen before `p<N>` is the same load-bearing hyphen `laneNames`
 * explains: `pe/<slug>/p4` cannot exist while `pe/<slug>` does.
 */
export const PUSH_REF = /^pe\/[A-Za-z0-9._-]+(-p\d+)?$/;

/** Why a push did not happen — every word is a refusal the journal names. */
export type PushRefusal =
  /** The ref is not a `pe/…` branch (`PUSH_REF`). Refused before spawning. */
  | 'ref-not-pe'
  /** The remote is not a NAME — empty, a URL, an option — or the repository has no remote by that name. */
  | 'no-remote'
  /** The caller was not allowed to push (the flag, the plan's row). Refused before spawning, before anything is read. */
  | 'not-allowed'
  /** The caller passed a refspec (`a:b`, `+a`, a glob) rather than a branch name. Refused before spawning. */
  | 'refspec'
  /** git refused the push — a non-fast-forward. The remote is unchanged; nothing retries. */
  | 'rejected'
  /** Anything else: a branch that does not exist locally, a wedged git. */
  | 'failed';

/** What the porcelain reply's first column said about the ref. */
export type PushFlag = 'new' | 'fast-forward' | 'up-to-date';

export type PushResult =
  | { ok: true; flag: PushFlag; sha: string; ref: string; remote: string; summary: string }
  | { ok: false; reason: PushRefusal; detail: string };

/**
 * `git push --porcelain`'s status flag, first character of each status line.
 * Phase 1's arm G-4 measured them: `*` new, `=` up to date, ` ` (a SPACE)
 * fast-forward, `!` rejected, `-` deleted, `+` forced — so the line is read by
 * its first byte and split on tabs, never trimmed.
 */
const PUSH_FLAGS: Readonly<Record<string, PushFlag | 'rejected' | 'deleted' | 'forced'>> = Object.freeze({
  '*': 'new', '=': 'up-to-date', ' ': 'fast-forward', '!': 'rejected', '-': 'deleted', '+': 'forced',
});

/**
 * Push one branch to one remote — the one publication this console makes.
 *
 * Decision 7 of many-plans-one-repo: the console may push `pe/*` refs (never a
 * trunk, never with force) so a phase's landing does not depend on a session
 * being resumable to run `git push`; opening the pull request and merging it
 * stay a session's act. The contract `never-push.test.ts` holds this to:
 * exactly one `push` argv in `viewer/server`, in THIS file, opening with
 * `PUSH_ARGV`, carrying one remote and exactly one fully-qualified refspec,
 * and no force, delete, mirror, tags, prune or all flag — ever.
 *
 * Every refusal is a WORD (`PushRefusal`), and the four that need no git are
 * decided before git is spawned: `not-allowed` first, so a caller that was
 * not allowed learns nothing about the repository; then the shape of the ref
 * and of the remote. It never retries: a rejected push is git saying the
 * remote has moved, and the only way past that is a rebase, which is a
 * session's act under its own name.
 *
 * Postcondition on `ok`: the remote-tracking ref `refs/remotes/<remote>/<ref>`
 * equals `refs/heads/<ref>` — git moves it on a successful push, and the
 * landing engine's restart path (`resumeLanding`) reads exactly that equality
 * to know a push happened without asking the network.
 */
export async function pushRef(
  repo: string, ref: string, opts: { remote: string; allowed: boolean; timeoutMs?: number },
): Promise<PushResult> {
  if (!opts.allowed) {
    return {
      ok: false, reason: 'not-allowed',
      detail: 'this console may not push — --allow-publish is off, or the plan\'s permission.destructive row does not allow `git push`',
    };
  }
  // A refspec is a MAPPING; the caller names a branch and this seam builds the
  // one mapping it will ever make, `refs/heads/<ref>:refs/heads/<ref>`.
  if (/[:+*?^~\\[\s]/.test(ref) || ref.startsWith('-')) {
    return { ok: false, reason: 'refspec', detail: `${JSON.stringify(ref)} is a refspec, not a branch name — name the branch alone` };
  }
  if (!PUSH_REF.test(ref)) {
    return { ok: false, reason: 'ref-not-pe', detail: `${ref} is not a pe/<slug> or pe/<slug>-p<N> branch — the console pushes nothing else` };
  }
  const remote = opts.remote.trim();
  // A remote NAME: `origin`, `upstream`. A URL here would be a push to a place
  // no repository config names, and an option would be an argument to git.
  if (!remote || remote.startsWith('-') || /[\s:/@]/.test(remote)) {
    return { ok: false, reason: 'no-remote', detail: `${JSON.stringify(opts.remote)} is not a remote name` };
  }
  const local = await commitOf(repo, `refs/heads/${ref}`);
  if (!local) return { ok: false, reason: 'failed', detail: `refs/heads/${ref} does not exist in ${repo}` };

  const refspec = `refs/heads/${ref}:refs/heads/${ref}`;
  const argv = ['push', '--porcelain', '--no-follow-tags', remote, refspec];
  // The literal above IS the vocabulary's `PUSH_ARGV`, and it is written out
  // rather than spread so `never-push.test.ts`'s scanner can see it — a spread
  // carries no `'push'` string and would sail past every shape assertion.
  // Held to the vocabulary at the call, so the two cannot drift apart.
  if (argv.slice(0, PUSH_ARGV.length).join('\u0000') !== PUSH_ARGV.join('\u0000')) {
    throw new Error('pushRef: the push argv drifted from PUSH_ARGV (shared/landing-model.js)');
  }
  const out = await git(repo, argv, undefined, opts.timeoutMs ?? GIT_TIMEOUT_MS);

  // The status lines are `<flag>\t<from>:<to>\t<summary>`; the LAST one is
  // ours (there is exactly one refspec). Parsed on success AND failure: a
  // rejected push exits 1 and still prints its `!` line, and the line is the
  // honest answer where stderr would be prose.
  const status = out.stdout.split('\n')
    .filter((line) => line.includes('\t') && !line.startsWith('To ') && line !== 'Done')
    .map((line) => ({ flag: PUSH_FLAGS[line.charAt(0)], summary: line.split('\t')[2] ?? '' }))
    .pop();
  if (!out.ok) {
    const stderr = firstLine(out.stderr);
    if (status?.flag === 'rejected') {
      return { ok: false, reason: 'rejected', detail: status.summary || stderr || 'the remote refused the push' };
    }
    if (/does not appear to be a git repository|Could not read from remote|not a git repository/i.test(out.stderr)
      || /^fatal: '.*' does not appear to be/i.test(stderr)) {
      return { ok: false, reason: 'no-remote', detail: stderr || `no remote ${remote}` };
    }
    return { ok: false, reason: 'failed', detail: stderr || 'git push failed' };
  }
  if (!status || status.flag === 'deleted' || status.flag === 'forced' || status.flag === 'rejected') {
    // A flag this seam never asked for is a defect, not an outcome — say so
    // loudly rather than record a landing the argv could not have produced.
    return { ok: false, reason: 'failed', detail: `unexpected push status ${JSON.stringify(status?.flag ?? 'none')}: ${firstLine(out.stdout)}` };
  }
  // The postcondition, read from git rather than assumed from exit 0.
  const tracking = await commitOf(repo, `refs/remotes/${remote}/${ref}`);
  if (tracking !== local) {
    return { ok: false, reason: 'failed', detail: `pushed, but refs/remotes/${remote}/${ref} reads ${tracking.slice(0, 12) || 'nothing'} where ${local.slice(0, 12)} was expected` };
  }
  return { ok: true, flag: status.flag, sha: local, ref, remote, summary: status.summary };
}

/* ------------------------------------------------------------------ *
 * The wrap-up's push (measured-console phase 12, #397; phase 14)
 * ------------------------------------------------------------------ */

/**
 * Where `git push origin` sends a tree's commits, and every config entry that
 * could steer a push: the single push URL and every config entry git reads for
 * the tree (`config --list --includes --show-origin --show-scope -z`), byte for
 * byte and in git's order. Read BEFORE a session runs; `pushFastForward`
 * pushes only when both read the same after it — so a re-pointed URL, a second
 * push URL, an `insteadOf` rewrite, a proxy or a TLS switch, anything a session
 * could write, stops the push rather than steering it.
 *
 * Here, not in `unpushed.ts`, because this is the one file `never-push.test.ts`
 * lets push, and the push this pin guards is `pushRef`'s. The URL is read from
 * the same listing rather than with `remote get-url` — `remote` is banned in
 * every server file, this one included.
 */
export type OriginPin = { url: string; config: string };

/**
 * `origin`'s one push target in a `config --list -z --show-origin --show-scope`
 * listing — its `pushurl`s, else its `url`s, as git picks them — or null for
 * none or several: an `origin` that pushes to two places, or nowhere, is never
 * pushed to.
 */
export function originPushUrlOf(listing: string): string | null {
  const parts = listing.split('\0');
  const values = (key: string): string[] => {
    const out: string[] = [];
    // Each entry is three NUL-ended fields: scope, origin, `key\nvalue`.
    for (let i = 2; i < parts.length; i += 3) {
      const entry = parts[i] ?? '';
      const nl = entry.indexOf('\n');
      if (nl > 0 && entry.slice(0, nl) === key) out.push(entry.slice(nl + 1));
    }
    return out;
  };
  const push = values('remote.origin.pushurl');
  const targets = push.length ? push : values('remote.origin.url');
  return targets.length === 1 && targets[0] ? targets[0] : null;
}

export async function originPin(tree: string): Promise<OriginPin | null> {
  if (!existsSync(join(tree, '.git'))) return null;
  // The WHOLE configuration git reads for the tree, includes followed — not a
  // list of keys someone judged push-relevant (a proxy, a TLS switch, a
  // credential or `push.*` setting all steer a push too). In git's own order,
  // each entry with its file and scope: the last value of a key is the one git
  // uses, so order is part of the pin.
  const config = await git(tree, ['config', '--list', '--includes', '--show-origin', '--show-scope', '-z']);
  if (!config.ok) return null;
  const url = originPushUrlOf(config.stdout);
  return url ? { url, config: config.stdout } : null;
}

/**
 * Push one tree's run or lane branch to `origin` as a fast-forward, through
 * `pushRef` — never forced, `pe/…` only — and only when the tree's `originPin`
 * is still `pin`, the one read before the session ran. With the configuration
 * unchanged, the name `origin` resolves to the pinned URL. Resolves with git's
 * verdict; never throws.
 */
export async function pushFastForward(
  tree: string, branch: string, pin: OriginPin | null | undefined, timeoutMs = 600_000,
): Promise<{ ok: boolean; detail: string }> {
  if (!PUSH_REF.test(branch)) return { ok: false, detail: `not a run or lane branch: ${branch}` };
  const now = await originPin(tree).catch(() => null);
  if (!pin || !now || now.url !== pin.url || now.config !== pin.config) {
    return { ok: false, detail: 'origin’s push URL or remote configuration is not what it was before the session ran — not pushed' };
  }
  const pushed = await pushRef(tree, branch, { remote: 'origin', allowed: true, timeoutMs }).catch((error: unknown) => (
    { ok: false as const, reason: 'failed' as const, detail: String((error as Error)?.message ?? error) }
  ));
  if (!pushed.ok) return { ok: false, detail: `${pushed.reason}: ${pushed.detail}`.slice(0, 300) };
  return { ok: true, detail: `${pushed.flag} ${pushed.sha.slice(0, 12)} ${pushed.summary}`.trim().slice(0, 300) };
}

/* ------------------------------------------------------------------ *
 * A clean checkout for a verification (control-tower phase 89)
 * ------------------------------------------------------------------ */

/**
 * The dependency directories a clean checkout borrows from the working tree,
 * by name — and, since control-tower phase 106 (#191), the names an
 * uncommitted path inside of which is never another phase's work.
 */
export const BORROWED_DEPS: ReadonlySet<string> = new Set(['node_modules', '.venv', 'venv']);
/** How deep, and how many directories, the search for them may go. */
const BORROW_DEPTH = 3;
const BORROW_DIRS = 2_000;

/** A clean checkout — see `exportCheckout`. */
export type ExportCheckout = {
  /** The checkout's root: the repository's files at `head`, nothing else. */
  dir: string;
  head: string;
  /** The dependency directories borrowed from the working tree, repository-relative. */
  borrowed: string[];
  /**
   * The `node_modules` directories CLONED into the checkout rather than linked
   * per entry (steady-console phase 19, #491) — each one whose repository's
   * `package.json` declares a package of `REAL_DEPS_FOR`. Also in `borrowed`.
   */
  cloned?: string[];
  /**
   * Every repository the export checked out, and the commit each stands at
   * (steady-console phase 19, #524) — keyed by its path relative to the
   * exported repository: `''` the repository itself, `<rel>` a submodule a
   * superproject export entered. Given for a SUPERPROJECT export only (one
   * made with `opts.superproject`), its submodules entered or none. What
   * `VerifyBaseline.heads` records.
   */
  heads?: Record<string, string>;
  /** The submodules a superproject export LINKED to their working trees instead of checking out (#524). */
  linked?: string[];
  /** Take it away again — the linked worktree's registration and the directory. */
  remove: () => Promise<void>;
};

/** A repository a superproject's export checks out inside it (steady-console phase 19, #524). */
export type ExportMount = {
  /** Its path in the superproject. */
  rel: string;
  /**
   * A working tree of it — the mirror's mount, or the shared checkout's
   * submodule: where `worktree add` runs, and whose dependencies are borrowed.
   */
  source: string;
  /** The commit it is checked out at: the MOUNT's head, what a line reads in place — never the superproject's recorded gitlink. */
  head: string;
};

/** Where an export stands and what it holds (steady-console phase 19) — see `exportCheckout`. */
export type ExportOptions = {
  /**
   * The repository is a MIRROR's mount (#516): `outer` the mirror's root,
   * `rel` the mount's path. Replaces `superprojectLayout`, which asks git — and
   * `--show-superproject-working-tree` answers nothing for a mirror's worktree.
   */
  layout?: { outer: string; rel: string };
  /**
   * The repository is a SUPERPROJECT (#524), and these are the mounts the
   * phase's lines enter (`linesEnter`): each is checked out inside the export
   * at its own head; every other initialized submodule of the working tree is
   * linked to its working tree. Absent, a superproject is refused as before.
   */
  superproject?: { mounts: readonly ExportMount[] };
};

/**
 * The packages that make a repository's `node_modules` REAL in an export
 * (steady-console phase 19, #491): a repository whose `package.json` declares
 * one has its `node_modules` cloned into the export, copy-on-write where the
 * filesystem can, instead of linked per entry. Next's Turbopack resolves
 * `next/package.json` from its filesystem root and refuses a link that leaves
 * it — `Could not find the Next.js package` in every export run of
 * a frontend's `next build` and `next dev`. A clone costs every export
 * seconds, and links serve every other bundler today, so this is the list to
 * extend when another bundler is measured refusing them.
 */
export const REAL_DEPS_FOR: ReadonlySet<string> = new Set(['next']);

/** The most one `node_modules` clone may take before the export falls back to links (#491). */
export const EXPORT_DEPS_CLONE_MS = 300_000;

/**
 * The `cp` that clones a directory (#491): `cp -cR` on darwin (clonefile, APFS
 * copy-on-write), `cp -R --reflink=auto` on linux (a reflink where the
 * filesystem has them, else a copy), `cp -R` elsewhere. Symbolic links inside
 * are copied as links, so a pnpm tree's relative links stay inside the clone.
 */
export function cloneArgv(from: string, to: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'darwin') return ['-cR', from, to];
  if (platform === 'linux') return ['-R', '--reflink=auto', from, to];
  return ['-R', from, to];
}

/**
 * A clean checkout of the repository holding `repo`, at `head`, in a temporary
 * directory — what a §Verification runs on when the working tree carries
 * changes that are not the phase's own (control-tower phase 89, #103's
 * 2026-09-25 comments, #41's). P61's verdict went red on P62's 17 uncommitted
 * files, and was 132/132 on a `git archive` of P61's own commit.
 *
 * A DETACHED linked worktree rather than an archive: its files are exactly
 * the archive's — the commit's tree, nothing untracked, nothing another
 * session left — and it is still a git checkout, so a line that asks git (a
 * scrub over `git ls-files`, a hygiene check) answers about the commit instead
 * of refusing to run in a directory that is not a repository. Hooks are off
 * for the checkout.
 *
 * Dependencies are installed, never committed, so the working tree's are
 * BORROWED: a `node_modules` becomes a directory holding one link per entry of
 * the working tree's — never a link to the directory itself, because `npm ci`
 * empties the directory it is handed, and through a link that would be the
 * working tree's — and a virtualenv is linked whole. The phase's own
 * `- **Setup:**` still runs in the checkout. Since steady-console phase 19
 * (#491) the `node_modules` of a repository whose `package.json` declares a
 * package of `REAL_DEPS_FOR` (Next) is CLONED instead (`cloneArgv`, through the
 * console's bounded `shell`, at most `EXPORT_DEPS_CLONE_MS`): Turbopack refuses
 * a link that leaves its root. A clone that fails falls back to the links,
 * logged `verify.export-deps`. Never hardlinks — a build writing in place
 * would change the working tree's files — and never a network install.
 *
 * A SUPERPROJECT (`.gitmodules`) is refused unless the caller says which of
 * its submodules the lines enter (`opts.superproject`, steady-console phase
 * 19, #524): a linked worktree of one has EMPTY submodule directories, so a
 * verification there would read less than the commit. With them, each entered
 * mount is checked out — a detached worktree at its own head — in its empty
 * directory, every other initialized submodule of the working tree is linked
 * to it, and each checked-out repository borrows its own dependencies.
 *
 * A repository that is itself a SUBMODULE — every repository a superproject
 * mirror mounts — is exported where it stands in its superproject's layout
 * (control-tower phase 106, #191): at `<base>/<its path>`, with every other
 * entry of the superproject's working tree along that path LINKED around it —
 * the sibling repositories, the root's own files — and never its `.git`. For
 * a mirror's mount the layout is the MIRROR's (`opts.layout`, #516), so the
 * export reads what the line reads in place, the mirror's own layout links
 * included. The links are links, never copies, and the export alone is the
 * commit. `remove` takes the links away one by one, then each submodule's
 * worktree, then the repository's own, BEFORE anything is removed
 * recursively, so nothing ever walks into a linked repository and no
 * registration outlives the export.
 */
export async function exportCheckout(
  repo: string, head: string, opts: ExportOptions = {},
): Promise<ExportCheckout | { refused: string }> {
  const top = await git(repo, ['rev-parse', '--show-toplevel']);
  const root = top.ok ? top.stdout.trim() : '';
  if (!root) return { refused: 'not a git repository' };
  if (existsSync(join(root, '.gitmodules')) && !opts.superproject) {
    return { refused: 'the repository has submodules, and a clean checkout of it would hold none of their files' };
  }
  const layout = opts.layout ?? await superprojectLayout(root);
  const base = await mkdtempAsync(join(tmpdir(), 'pc-verify-export-'));
  const dir = layout ? join(base, layout.rel) : join(base, 'tree');
  const env = {
    ...process.env, LC_ALL: 'C', NO_COLOR: '1', TERM: 'dumb', GIT_TERMINAL_PROMPT: '0',
    // No hook of the repository's runs for a checkout the console makes to read.
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null',
  };
  const links: string[] = [];
  /** Each submodule checked out inside the export, in the order it was placed. */
  const inner: { source: string; dir: string }[] = [];
  const remove = async (): Promise<void> => {
    // The links first, each on its own and never recursively: a link to a
    // sibling repository is removed, never what it points at.
    for (const link of links.splice(0).reverse()) await rm(link, { force: true }).catch(() => {});
    // Each submodule's worktree, deepest first, BEFORE the superproject's: its
    // `worktree remove --force` would delete them as plain files and leave
    // their registrations standing in their repositories.
    for (const one of inner.splice(0).reverse()) {
      const gone = await git(one.source, ['worktree', 'remove', '--force', one.dir]);
      if (!gone.ok) {
        await rm(one.dir, { recursive: true, force: true }).catch(() => {});
        await git(one.source, ['worktree', 'prune']);
      }
    }
    const gone = await git(root, ['worktree', 'remove', '--force', dir]);
    await rm(base, { recursive: true, force: true });
    if (!gone.ok) await git(root, ['worktree', 'prune']);
  };
  if (layout) {
    // A layout that cannot be linked leaves the export standing alone; a line
    // that then names a sibling it lacks is `environment` (`verify.ts`).
    await overlaySiblings(layout.outer, layout.rel, base, links).catch(() => {});
  }
  const made = await git(root, ['worktree', 'add', '--detach', dir, head], env);
  if (!made.ok) {
    await remove();
    return { refused: firstLine(made.stderr) || `git could not check out ${head.slice(0, 12)}` };
  }
  const heads: Record<string, string> = { '': head };
  const linked: string[] = [];
  /** Every submodule path of the export: each repository borrows its own dependencies, never another's. */
  let nested: string[] = [];
  if (opts.superproject) {
    const placed = await placeSubmodules({ root, dir, mounts: opts.superproject.mounts, env, inner, links, heads, linked });
    if ('refused' in placed) {
      await remove();
      return placed;
    }
    nested = placed.paths;
  }
  const borrowed: string[] = [];
  const cloned: string[] = [];
  const under = (rel: string): Set<string> => new Set(nested
    .filter((path) => !rel || path.startsWith(`${rel}${sep}`))
    .map((path) => (rel ? path.slice(rel.length + 1) : path)));
  await borrowDependencies({ from: root, to: dir, prefix: '', skip: under(''), borrowed, cloned });
  for (const mount of opts.superproject?.mounts ?? []) {
    if (!heads[mount.rel]) continue;
    await borrowDependencies({ from: mount.source, to: join(dir, mount.rel), prefix: mount.rel, skip: under(mount.rel), borrowed, cloned });
  }
  return {
    dir, head, borrowed, remove, ...(opts.superproject ? { heads } : {}),
    ...(cloned.length ? { cloned } : {}), ...(linked.length ? { linked } : {}),
  };
}

/**
 * The initialized submodules of a working tree, root-relative, parents first —
 * `.gitmodules` read recursively the way `resolveMounts` expands a mounted
 * superproject, never through a link (#516) and never past `MOUNT_DEPTH_CAP`.
 */
export async function initializedSubmodules(root: string): Promise<string[]> {
  const out: string[] = [];
  const queue = [''];
  while (queue.length) {
    const rel = queue.shift()!;
    if (rel && rel.split(sep).length >= MOUNT_DEPTH_CAP) continue;
    for (const sub of parseGitmodulesPaths(rel ? join(root, rel) : root)) {
      const child = rel ? join(rel, sub) : sub;
      if (await throughLink(root, child)) continue;
      if (!existsSync(join(root, child, '.git'))) continue;
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

/** Is `path` an empty directory, or nothing at all? */
async function emptyOrAbsent(path: string): Promise<boolean> {
  const stats = await lstat(path).catch(() => null);
  if (!stats) return true;
  return stats.isDirectory() && (await readdir(path)).length === 0;
}

/**
 * Put a superproject export's submodules in place (#524): parents first, each
 * entered mount checked out — a detached worktree at its own head — in the
 * empty directory git left for it; every other initialized submodule linked to
 * its working tree, and nothing under a linked one placed again (the link
 * carries it). Never over anything. Refused, by name, when an entered mount
 * cannot be checked out.
 */
async function placeSubmodules(args: {
  root: string; dir: string; mounts: readonly ExportMount[]; env: NodeJS.ProcessEnv;
  inner: { source: string; dir: string }[]; links: string[];
  heads: Record<string, string>; linked: string[];
}): Promise<{ paths: string[] } | { refused: string }> {
  const { root, dir, mounts, env, inner, links, heads, linked } = args;
  const entered = new Map(mounts.map((mount) => [mount.rel, mount]));
  const paths = [...new Set([...await initializedSubmodules(root), ...entered.keys()])]
    .sort((a, b) => a.split(sep).length - b.split(sep).length || a.localeCompare(b));
  const linkedRels: string[] = [];
  for (const rel of paths) {
    if (linkedRels.some((one) => rel.startsWith(`${one}${sep}`))) continue;
    const at = join(dir, rel);
    const mount = entered.get(rel);
    if (mount) {
      if (!(await emptyOrAbsent(at))) {
        return { refused: `\`${rel}\`: the superproject's checkout holds files where the submodule goes` };
      }
      await mkdir(dirname(at), { recursive: true });
      const made = await git(mount.source, ['worktree', 'add', '--detach', at, mount.head], env);
      if (!made.ok) {
        return { refused: `\`${rel}\`: ${firstLine(made.stderr) || `git could not check out ${mount.head.slice(0, 12)}`}` };
      }
      inner.push({ source: mount.source, dir: at });
      heads[rel] = mount.head;
      continue;
    }
    // Not entered: what a line that does not enter it reads in place.
    if (!(await emptyOrAbsent(at))) continue;
    try {
      if (existsSync(at)) await rmdir(at);
      await mkdir(dirname(at), { recursive: true });
      await symlink(join(root, rel), at);
      links.push(at);
      linkedRels.push(rel);
      linked.push(rel);
    } catch { /* left empty: a line that reads it is red in the export, as it is unprovided */ }
  }
  return { paths };
}

/**
 * Where a repository stands in its OUTERMOST superproject — the root's working
 * tree and the repository's path in it — or null for a repository that is
 * nobody's submodule (control-tower phase 106, #191). Walked outward the way
 * the scripts' `pe_docs_root` walks, one `--show-superproject-working-tree` per
 * level, so a nested submodule stands in the whole layout, not the middle one.
 * A mirror's mount answers nothing here — its layout is given (`opts.layout`).
 */
async function superprojectLayout(root: string): Promise<{ outer: string; rel: string } | null> {
  let outer = '';
  let at = root;
  for (let depth = 0; depth < 8; depth += 1) {
    const up = await git(at, ['rev-parse', '--show-superproject-working-tree']);
    const next = up.ok ? up.stdout.trim() : '';
    if (!next || next === at) break;
    outer = next;
    at = next;
  }
  if (!outer) return null;
  const rel = relative(realish(outer), realish(root));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return { outer, rel };
}

/**
 * Link the superproject's layout around a repository's export: at each level of
 * `rel`, every entry of the superproject's working tree except the next step of
 * the path — the sibling repositories, the root's own files — is linked into
 * `base` at the same place. Never the superproject's `.git`, never a mirror's
 * manifest. Every link made is pushed onto `links` as it is made, so `remove`
 * can take each away before it removes anything recursively — even after a
 * failure halfway.
 */
async function overlaySiblings(outer: string, rel: string, base: string, links: string[]): Promise<void> {
  let from = outer;
  let to = base;
  for (const step of rel.split(sep).filter(Boolean)) {
    await mkdir(to, { recursive: true });
    for (const entry of await readdir(from)) {
      if (entry === step || entry === '.git' || entry === MIRROR_MANIFEST) continue;
      const link = join(to, entry);
      await symlink(join(from, entry), link);
      links.push(link);
    }
    from = join(from, step);
    to = join(to, step);
  }
}

/** Does the `package.json` in `dir` declare a package of `REAL_DEPS_FOR`? Its name, or null. */
function realDepsOf(dir: string): string | null {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const map = manifest[key];
      if (!map || typeof map !== 'object') continue;
      for (const name of REAL_DEPS_FOR) if (Object.hasOwn(map, name)) return name;
    }
  } catch { /* none here, or unreadable */ }
  return null;
}

/**
 * Borrow one repository's dependency directories into its checkout: a
 * `node_modules` as a directory of per-entry links — cloned instead for a
 * repository that declares a package of `REAL_DEPS_FOR` (#491), and back to the
 * links when the clone fails — a virtualenv linked whole. Never over anything,
 * never into another repository's path (`skip`).
 */
async function borrowDependencies(args: {
  from: string; to: string; prefix: string; skip: ReadonlySet<string>; borrowed: string[]; cloned: string[];
}): Promise<void> {
  const { from, to, prefix, skip, borrowed, cloned } = args;
  try {
    for (const rel of await dependencyDirs(from, skip)) {
      const source = join(from, rel);
      const target = join(to, rel);
      if (existsSync(target)) continue;
      await mkdir(dirname(target), { recursive: true });
      const shown = prefix ? join(prefix, rel) : rel;
      if (basename(rel) === 'node_modules') {
        const needs = realDepsOf(dirname(source));
        if (needs) {
          const copy = await shell('cp', cloneArgv(source, target), {
            channel: 'shell', intent: 'export-deps', timeout: EXPORT_DEPS_CLONE_MS, expectFailure: true,
          });
          if (copy.ok) {
            borrowed.push(shown);
            cloned.push(shown);
            continue;
          }
          log.warn('verify.export-deps', {
            dir: shown, from: source, needs, platform: process.platform, code: copy.code, timedOut: copy.timedOut,
            detail: (copy.stderr.trim() || copy.error?.message || '').slice(0, 300),
            fallback: 'links',
          });
          await rm(target, { recursive: true, force: true }).catch(() => {});
        }
        await mkdir(target);
        for (const entry of await readdir(source)) await symlink(join(source, entry), join(target, entry));
      } else {
        await symlink(source, target);
      }
      borrowed.push(shown);
    }
  } catch {
    // A dependency that could not be borrowed is installed by the phase's
    // Setup, or its line says what it lacked; the checkout still stands.
  }
}

/** The working tree's dependency directories, repository-relative — never one inside another, never under `skip`. */
async function dependencyDirs(root: string, skip: ReadonlySet<string> = new Set()): Promise<string[]> {
  const out: string[] = [];
  let seen = 0;
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > BORROW_DEPTH || seen >= BORROW_DIRS) return;
    let entries: import('node:fs').Dirent[];
    try { entries = await readdir(join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === '.git') continue;
      seen += 1;
      const path = rel ? join(rel, entry.name) : entry.name;
      if (skip.has(path)) continue;
      if (BORROWED_DEPS.has(entry.name)) { out.push(path); continue; }
      if (entry.name.startsWith('.')) continue;
      await walk(path, depth + 1);
    }
  };
  await walk('', 1);
  return out;
}

/**
 * The paths the commits reachable from `head` and made since `since` touched —
 * what a phase's work-in-progress changed while it was on the board
 * (control-tower phase 89, `WipRed.files`). Bounded; null when git cannot say.
 */
export async function filesCommittedSince(repo: string, since: string, head: string, limit = 50): Promise<string[] | null> {
  const out = await git(repo, ['log', `--since=${since}`, '--name-only', '--format=', head]);
  if (!out.ok) return null;
  return [...new Set(out.stdout.split('\n').map((line) => line.trim()).filter(Boolean))].sort().slice(0, limit);
}

/**
 * The files the commits after `base` up to `head` changed, sorted and bounded —
 * null when git cannot say (a `base` this repository does not have). Exact where
 * `filesCommittedSince` is a clock: git dates are whole seconds, so a commit made
 * in the second a window opened reads as inside it (control-tower phase 89).
 */
export async function filesCommittedBetween(repo: string, base: string, head: string, limit = 50): Promise<string[] | null> {
  const out = await git(repo, ['log', '--name-only', '--format=', `${base}..${head}`]);
  if (!out.ok) return null;
  return [...new Set(out.stdout.split('\n').map((line) => line.trim()).filter(Boolean))].sort().slice(0, limit);
}

/** Is `sha` in `head`'s history (or `head` itself)? False when git cannot say. */
export async function inHistory(repo: string, sha: string, head: string): Promise<boolean> {
  const out = await git(repo, ['rev-list', '--count', `${head}..${sha}`]);
  return out.ok && out.stdout.trim() === '0';
}

