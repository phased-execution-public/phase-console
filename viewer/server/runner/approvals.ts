/**
 * Approvals: pausing an unattended run to ask a person.
 *
 * ## What actually holds, measured rather than assumed
 *
 * Claude Code's `http` PreToolUse hook **fails open**. Probed against a real
 * session with nothing listening on the hook URL: the tool call went straight
 * through, no error, no block. Probed with the broker answering `deny`: the
 * call was blocked and the session adapted. Both are true, and the first one
 * decides the architecture.
 *
 * So this module builds settings in two layers that must not be confused:
 *
 *   **`permissions.deny` — the wall.** Evaluated inside the CLI with no
 *   network involved, verified to hold with the broker unreachable. Everything
 *   that must never happen unattended lives here. Nothing can approve past it;
 *   a person runs those commands themselves, deliberately.
 *
 *   **`ask` + the HTTP hook — the workflow.** For work that *may* proceed with
 *   a human's say-so. The hook parks the session, shows evidence, and waits.
 *   It is a convenience with a nice phone interface, and if the console dies it
 *   silently stops existing — which is exactly why nothing dangerous may depend
 *   on it alone.
 *
 * A bare "Deploy? [y/n]" would automate the ceremony of approval and delete its
 * substance, so every card carries the evidence a person would have gone and
 * looked up: the command, the phase, the diff, the verification output.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync,
  statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';

import { trackedPaths, type TrackedListing } from '../git.ts';
import { log } from '../log.ts';
import { processState } from '../pid.ts';
import { toolStanding } from '../../shared/cli-tools.js';
import { POLICY_ADVISORY_KINDS } from '../../shared/ops-vocab.js';
import { POLL_STATUS_TOOLS } from '../../shared/poll-loop.js';
import { INSTANCE, INSTANCE_STATE_DIR, notifyCommand } from '../config.ts';
import {
  DEFAULT_PERMISSION_PROFILE, PERMISSION_PROFILES, PROFILE_LABELS,
} from '../../shared/run-settings.js';
import type { QuestionAnsweredBy, RelayMechanism } from '../../shared/relay-model.js';
import {
  KIND_META, REDACTED, SIGN_IN_SHAPES, SIGN_IN_STEPS, SIGN_IN_UNATTENDED, redactSecrets,
  type HumanStepKind, type HumanStepWhere,
} from '../../shared/human-step-model.js';
import {
  AUTHORITY_ROUTES, CONSOLE_FILES_VERB, authorityCliOf, authorityRouteOf, cliFormOf, type AuthorityRoute,
  type PressDoor,
} from '../../shared/door-model.js';
import { DEFAULT_PORT, PORT_RANGE_SIZE, PORT_RANGE_START, readRegistry } from '../../shared/instances.mjs';
import { HOST_COMMANDS } from '../../shared/turn-model.js';
import { CONSOLE_PLUGIN_ID } from './loads.ts';
import { splitStatements, type Statement } from './liveness.ts';
import { executedTexts, gitCanonical, readShell, type ShellReading } from './shell-reading.ts';

/* ------------------------------------------------------------------ *
 * The two lists
 * ------------------------------------------------------------------ */

/**
 * Never, whatever anyone clicks. These reach a remote, spend money, destroy
 * data, or take the guard rails off — and an unattended agent has no business
 * doing any of them at 3am on the strength of a tap on a phone.
 *
 * Deliberately conservative and deliberately generic: this file ships in a
 * public skill, so repository-specific rules belong in the operator's own
 * `autopilot.json` rather than here.
 */
export const DEFAULT_DENY = [
  'Bash(git push:*)',
  // The push's plumbing (control-tower phase 141, #217): the same write to a
  // remote, which the `git push` prefix never saw.
  'Bash(git send-pack:*)',
  'Bash(git http-push:*)',
  'Bash(git reset --hard:*)',
  'Bash(git clean:*)',
  'Bash(sudo:*)',
  'Bash(terraform apply:*)',
  'Bash(terraform destroy:*)',
  'Bash(npm publish:*)',
  'Bash(pnpm publish:*)',
  'Bash(yarn publish:*)',
  'Bash(docker push:*)',
  'Bash(kubectl delete:*)',
  'Bash(kubectl apply:*)',
  'Bash(shutdown:*)',
  'Bash(reboot:*)',
  'Bash(mkfs:*)',
  'Bash(dd:*)',
];

/**
 * The verbs that write state SEVERAL WORKING TREES SHARE (SHR-1, MIR-2).
 *
 * 🔴 A linked worktree is not an isolated repository. Every tree of one
 * repository shares the object database, `refs/stash`, and `.git/config` —
 * measured, all three — so:
 *
 *  - `git stash` in a lane pushes onto the stack another lane (and the
 *    operator's own shell) pops from. The skill's own boot prompt warns a
 *    session never to use bare `stash` for exactly this reason.
 *  - `git config core.hooksPath …` rewrites the hooks for every tree at once,
 *    because the common config is shared.
 *  - `git submodule update` inside a mirror's ROOT mount DETACHES the sibling
 *    submodule mount — so `validateMirror` answers false, the run refuses
 *    `worktree-failed`, and the whole mirror degrades permanently (MIR-2).
 *  - `git worktree`, `git checkout` and `git switch` move a tree off the branch
 *    the console's lock, its carve-out and its merge-back all name.
 *
 * All six were forbidden in prose — four times, in three documents and a boot
 * prompt — and enforced nowhere at all.
 */
export const SHARED_STATE_ASK = [
  'Bash(git stash:*)',
  'Bash(git config:*)',
  'Bash(git worktree:*)',
  'Bash(git submodule:*)',
  'Bash(git checkout:*)',
  'Bash(git switch:*)',
];

/**
 * The rule name a clone into a run's worktree is denied under (control-tower
 * phase 90, #139). Not a `DEFAULT_DENY` prefix rule: the verb is harmless
 * anywhere else, and only the TARGET PATH makes it the wall — so it is decided
 * by `treeGuard`, which reads the path, and reported under this name.
 */
export const RUN_TREE_CLONE_RULE = 'run-tree-clone';

/**
 * The rule name a session's detach of its OWN mirror is denied under
 * (control-tower phase 112, #183). Path-aware like `run-tree-clone`: the verb
 * is harmless in an errand tree, a hand lane or the shared root, and only the
 * run's own checkout makes it the wall.
 */
export const RUN_TREE_DETACH_RULE = 'run-tree-detach';

/** `git checkout` options that take a separate value — skipped when counting what it was asked to check out. */
const CHECKOUT_VALUED = new Set(['-b', '-B', '--orphan', '--conflict', '--pathspec-from-file']);

/**
 * Does this `git switch` / `git checkout` leave HEAD detached? `--detach` /
 * `-d` say so outright; a `checkout` of exactly ONE commit-ish that is not a
 * branch does it silently — a hex sha, a remote-tracking or tag ref, a
 * revision expression (`HEAD~1`, `v6.0.0^0`, `@{-1}`). A `--` or a second
 * positional is a path restore, and `-b`/`-B`/`--orphan` make a branch: none
 * of those detaches anything.
 */
function detaches(verb: string, args: readonly string[]): boolean {
  if (args.includes('--')) return false;
  if (verb === 'switch') return args.includes('--detach') || args.includes('-d');
  if (args.includes('--detach')) return true;
  if (args.some((arg) => arg === '-b' || arg === '-B' || arg === '--orphan')) return false;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith('-')) { if (CHECKOUT_VALUED.has(arg)) i++; continue; }
    positional.push(arg);
  }
  if (positional.length !== 1) return false;
  const rev = positional[0]!;
  return /^[0-9a-f]{7,40}$/i.test(rev)
    || /[~^]|@\{/.test(rev)
    || /^(?:refs\/(?:remotes|tags)\/|origin\/)/.test(rev)
    || /^(?:FETCH|ORIG|MERGE)_HEAD$/.test(rev);
}

/**
 * Does the line's shell RUN a detaching `git switch` / `git checkout`? The
 * path walk below finds the candidate and its directory; this asks the shell
 * reader (`bashSubjects`, control-tower phase 107) whether it is a command at
 * all — a here-doc body or a quoted argument naming one is data, and denying
 * data is a wall in the wrong place.
 */
function executesDetach(command: string): boolean {
  return bashSubjects(command).some((text) => {
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (words[0] !== 'git') return false;
    const at = words.findIndex((word, i) => i > 0 && !word.startsWith('-') && words[i - 1] !== '-C' && words[i - 1] !== '-c');
    const verb = at > 0 ? words[at] : undefined;
    return (verb === 'switch' || verb === 'checkout') && detaches(verb, words.slice(at + 1));
  });
}

/**
 * A word the shell would EXPAND before git ever saw it — `$NAME`, `${…}`,
 * `$(…)` or a backtick (one-pool phase 20, #283). Measured: `git -C $S switch
 * --detach` was denied for leaving `<mirror>/integration/$S` detached, a path
 * no shell would use. The guard has no shell, so such a word is unresolvable,
 * never a path.
 */
function shellExpansionOf(word: string): string | null {
  const match = /\$\{[^}]*\}?|\$\([^)]*\)?|\$[A-Za-z_][A-Za-z0-9_]*|`[^`]*`?/.exec(word);
  return match ? match[0] : null;
}

/**
 * Where a shell segment runs: `git -C <dir>` beats the cwd the segment
 * inherited. `null` when the place is unresolvable — the `-C` value, or the
 * cwd a `cd $VAR` left, holds a shell expansion (#283).
 */
function gitDirOf(words: string[], cwd: string | null): string | null {
  const at = words.indexOf('-C');
  if (at >= 0 && words[at + 1]) {
    const value = words[at + 1]!;
    if (shellExpansionOf(value)) return null;
    return cwd === null && !isAbsolute(value) ? null : resolve(cwd ?? '/', value);
  }
  return cwd;
}

/** The expansion that made a segment's place unresolvable, for the reason's words. */
function expansionIn(words: string[], cdExpansion: string | null): string {
  const at = words.indexOf('-C');
  return (at >= 0 && words[at + 1] ? shellExpansionOf(words[at + 1]!) : null) ?? cdExpansion ?? 'a shell expansion';
}

/** `git clone` options that take a separate value — skipped when finding the URL and the target. */
const CLONE_VALUED = new Set([
  '-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able',
  '--separate-git-dir', '--template', '-j', '--jobs', '--shallow-since', '--shallow-exclude', '-u',
  '--upload-pack', '--filter', '--server-option', '--bundle-uri',
]);

/**
 * The PATH-aware half of the session guard (control-tower phase 90, #139).
 *
 * Measured: a session read seven repositories by `git clone`-ing them into the
 * EMPTY mount paths of its run's mirror, and the next rebuild of that mirror
 * failed on `already exists` — the run lost its isolation for eleven hours. The
 * prefix rules cannot see a path, so this reads each segment's own:
 *
 *  - `git clone` / `gh repo clone` whose TARGET lands inside a run worktree
 *    (`runTrees`, the console's managed roots) → **deny**, naming where to
 *    read instead;
 *  - `git submodule …` inside a run worktree → **ask** (a card naming the
 *    path — `update --init` there is how a mirror's mounts turn into clones);
 *    in the run ROOT, outside every run tree → **allow**, which is what keeps
 *    the refusal text that says "run `git submodule update --init` in the run
 *    root" true.
 *
 * Null when nothing here applies — the ordinary classification stands.
 */
export function treeGuard(
  toolName: string, input: unknown,
  ctx: {
    cwd?: string | null; runRoot?: string | null; runTrees: readonly string[];
    /** The run's OWN checkout — its mirror or its single tree — for the detach rule. Absent: that rule is off. */
    ownTree?: string | null;
    /** The branch that checkout stands on, named in the reason. */
    runBranch?: string | null;
    /** The run's checkout is detached by design: it owns no branch a detach could break. */
    detached?: boolean;
  },
): { verdict: 'deny' | 'ask' | 'allow'; rule: string; reason: string } | null {
  if (toolName !== 'Bash' || !ctx.cwd || !ctx.runTrees.length) return null;
  const command = (input as { command?: unknown } | null)?.command;
  if (typeof command !== 'string') return null;
  const inside = (path: string, root: string): boolean => path === root || path.startsWith(`${root}${sep}`);
  const runTrees = ctx.runTrees.map((tree) => resolve(tree));
  const inRunTree = (path: string): string | undefined => runTrees.find((tree) => inside(path, tree));
  const root = ctx.runRoot ? resolve(ctx.runRoot) : null;
  const ownTree = ctx.ownTree && !ctx.detached ? resolve(ctx.ownTree) : null;
  const branch = ctx.runBranch ? `\`${ctx.runBranch}\`` : 'the run branch';
  let cwd: string | null = resolve(ctx.cwd);
  let cdExpansion: string | null = null;
  let submodule: 'ask' | 'allow' | null = null;
  let where = '';
  for (const segment of command.split(/&&|\|\||[;\n|]/).map((part) => part.trim().replace(/^\(+|\)+$/g, '')).filter(Boolean)) {
    const words = segment.split(/\s+/).filter(Boolean);
    if (words[0] === 'cd' && words[1]) {
      const expansion = shellExpansionOf(words[1]);
      if (expansion) { cwd = null; cdExpansion = expansion; } else if (cwd !== null || isAbsolute(words[1])) cwd = resolve(cwd ?? '/', words[1]);
      continue;
    }
    const gitAt = words[0] === 'git' ? 0 : -1;
    if (gitAt === 0) {
      const dir = gitDirOf(words, cwd);
      const verbAt = words.findIndex((word, i) => i > 0 && !word.startsWith('-') && words[i - 1] !== '-C' && words[i - 1] !== '-c');
      const verb = verbAt > 0 ? words[verbAt] : undefined;
      if (dir === null) {
        // Unresolvable (#283): the guard never judges, or prints, a path the
        // shell would not use. Where a rule WOULD speak — a detach while the
        // run's own checkout is known, a clone into a relative target — the
        // line is refused naming the expansion, so the session respells it.
        const expansion = expansionIn(words, cdExpansion);
        const detach = (verb === 'switch' || verb === 'checkout') && ownTree
          && detaches(verb, words.slice(verbAt + 1)) && executesDetach(command);
        if (detach) {
          return {
            verdict: 'deny', rule: RUN_TREE_DETACH_RULE,
            reason: `\`git ${verb}\` runs where \`${expansion}\` points, and the guard cannot expand a shell variable to tell `
              + `whether that is the run's own checkout (${ownTree}). Spell the directory as a literal absolute path `
              + '(`git -C /abs/path …`) and run the line again.',
          };
        }
        if (verb === 'clone') {
          const positional = words.slice(verbAt + 1).filter((word, i, all) => !word.startsWith('-') && !CLONE_VALUED.has(all[i - 1] ?? ''));
          const target = positional[1] ?? (positional[0] ? basename(positional[0]).replace(/\.git$/, '') : undefined);
          if (target && !isAbsolute(target)) {
            return {
              verdict: 'deny', rule: RUN_TREE_CLONE_RULE,
              reason: `a clone into \`${target}\` lands where \`${expansion}\` points, which the guard cannot expand — it may be `
                + 'a run worktree. Spell the target as a literal absolute path and run the line again.',
            };
          }
          // An absolute target is where it says, whatever the variable holds.
          const tree = target ? inRunTree(resolve(target)) : undefined;
          if (target && tree) {
            return {
              verdict: 'deny', rule: RUN_TREE_CLONE_RULE,
              reason: `a clone into ${resolve(target)} lands inside a run worktree (${tree}), which is the console's own checkout — `
                + 'a clone at a mount path breaks the run\'s isolation. Read another repository at the shared root'
                + `${root ? ` (${root}/<repo>)` : ''}, read-only; never clone into a run tree.`,
            };
          }
        }
        // `git submodule` where the guard cannot tell whether it is a run tree: a person decides.
        if (verb === 'submodule' && submodule !== 'ask') { submodule = 'ask'; where = `\`${expansion}\``; }
        continue;
      }
      if (verb === 'clone') {
        const positional: string[] = [];
        for (let i = verbAt + 1; i < words.length; i++) {
          const word = words[i]!;
          if (word.startsWith('-')) { if (CLONE_VALUED.has(word)) i++; continue; }
          positional.push(word);
        }
        const url = positional[0];
        const target = positional[1] ?? (url ? basename(url).replace(/\.git$/, '') : undefined);
        if (target) {
          const at = isAbsolute(target) ? resolve(target) : resolve(dir, target);
          const tree = inRunTree(at);
          if (tree) {
            return {
              verdict: 'deny', rule: RUN_TREE_CLONE_RULE,
              reason: `a clone into ${at} lands inside a run worktree (${tree}), which is the console's own checkout — `
                + 'a clone at a mount path breaks the run\'s isolation. Read another repository at the shared root'
                + `${root ? ` (${root}/<repo>)` : ''}, read-only; never clone into a run tree.`,
            };
          }
        }
      }
      if (verb === 'submodule') {
        if (inRunTree(dir)) { submodule = 'ask'; where = dir; } else if (root && inside(dir, root) && submodule !== 'ask') { submodule = 'allow'; where = dir; }
      }
      // A detach of the run's OWN checkout (control-tower phase 112, #183):
      // measured, a release phase's session put its mirror on `origin/main` to
      // make `task drift:*` green, and the next boarding was refused
      // `isolation-refused` — a run never boards over a detached mount.
      if ((verb === 'switch' || verb === 'checkout') && ownTree && inside(dir, ownTree)
        && detaches(verb, words.slice(verbAt + 1)) && executesDetach(command)) {
        return {
          verdict: 'deny', rule: RUN_TREE_DETACH_RULE,
          reason: `\`git ${verb}\` there would leave ${dir}, in the run's own checkout (${ownTree}), on a detached HEAD `
            + `instead of ${branch} — and the console refuses the next boarding over a detached mount `
            + '(`isolation-refused`). A release that squash-merged the branch needs no detach: once its content is on '
            + `the trunk (a merge-tree proof) the console re-seats ${branch} on \`origin/main\` itself, before its own `
            + 'verification and at the next boundary. Run a check that needs another commit in an errand tree, or '
            + 'record the line red with this reason in your handoff.',
        };
      }
    }
    if (words[0] === 'gh' && words[1] === 'repo' && words[2] === 'clone') {
      const positional = words.slice(3).filter((word) => !word.startsWith('-'));
      const target = positional[1] ?? (positional[0] ? basename(positional[0]).replace(/\.git$/, '') : undefined);
      if (target && cwd === null && !isAbsolute(target)) {
        return {
          verdict: 'deny', rule: RUN_TREE_CLONE_RULE,
          reason: `\`gh repo clone\` into \`${target}\` lands where \`${cdExpansion ?? 'a shell expansion'}\` points, which the `
            + 'guard cannot expand — it may be a run worktree. Spell the target as a literal absolute path and run the line again.',
        };
      }
      if (target) {
        const at = isAbsolute(target) ? resolve(target) : resolve(cwd!, target);
        const tree = inRunTree(at);
        if (tree) {
          return {
            verdict: 'deny', rule: RUN_TREE_CLONE_RULE,
            reason: `\`gh repo clone\` into ${at} lands inside a run worktree (${tree}) — read the repository at the `
              + `shared root${root ? ` (${root}/<repo>)` : ''}, read-only; never clone into a run tree.`,
          };
        }
      }
    }
  }
  if (submodule === 'ask') {
    return {
      verdict: 'ask', rule: 'Bash(git submodule:*)',
      reason: (where.startsWith('`')
        ? `\`git submodule\` runs where ${where} points, which the guard cannot expand — it may be a run worktree, where `
        : `\`git submodule\` in ${where} runs inside a run worktree — `)
        + '`update --init` turns its mounts into clones the next rebuild cannot use. A person decides.',
    };
  }
  if (submodule === 'allow') {
    return { verdict: 'allow', rule: 'Bash(git submodule:*)', reason: `\`git submodule\` in the run root (${where}), outside every run tree` };
  }
  return null;
}

/**
 * Filing, commenting on and closing an issue — outward-facing acts, like a push.
 *
 * A session that spots a defect outside its phase should be able to say so, and
 * the issues estate (decision 18) is how; but an issue is visible to everyone
 * who reads the repository, and the deal for anything a run makes visible is
 * the same one `OPEN_PR_ASK` has: one human tap. Pinned through every profile
 * for that reason and not because they are dangerous.
 */
export const ISSUE_ASK = [
  'Bash(gh issue create:*)',
  'Bash(gh issue comment:*)',
  'Bash(gh issue close:*)',
];

/**
 * The ask rules a PROFILE may not empty.
 *
 * `trusted` and `bypass` exist to stop asking about the everyday steps of the
 * work — a commit, an install, a migration. They were never meant to hand a
 * session the verbs that reach OUT of its own tree, and nothing said so: a
 * `trusted` run's ask list was emptied wholesale, so the six shared-state verbs
 * and the three issue verbs were auto-allowed on exactly the runs nobody is
 * watching.
 *
 * It is a DEFAULT, not a second wall. `deny` is the wall. Everything here is
 * struck by name through the policy file like any other shipped rule, and a pin
 * that survived a named strike would be the one rule an operator could not
 * remove — which is the shape the deny half was deliberately moved away from.
 * The pin keeps a rule the policy HOLDS; it never adds one back.
 */
export const ALWAYS_ASK: readonly string[] = Object.freeze([...SHARED_STATE_ASK, ...ISSUE_ASK]);

/**
 * Allowed, but only with a person in the loop. These are the everyday
 * irreversible-ish steps of real work — a commit, a migration, a dependency
 * install — that a run should be able to reach, but not on its own.
 */
export const DEFAULT_ASK = [
  'Bash(git commit:*)',
  'Bash(git merge:*)',
  'Bash(git rebase:*)',
  'Bash(gh pr create:*)',
  'Bash(gh pr merge:*)',
  'Bash(npm install:*)',
  'Bash(pnpm add:*)',
  'Bash(alembic upgrade:*)',
  'Bash(psql:*)',
  'Bash(ssh:*)',
  'WebFetch',
  // The hook matcher has always covered WebSearch; the ask list did not, so it
  // was silently auto-allowed while its sibling raised a card.
  'WebSearch',
  // The shared-`.git` verbs and the issue verbs — see `ALWAYS_ASK`, which is
  // what keeps these six raising a card under `trusted` and `bypass` too.
  ...SHARED_STATE_ASK,
  ...ISSUE_ASK,
];

/**
 * Read-only work a phase does constantly, pre-approved so it never round-trips
 * to the hook.
 *
 * These ride at CLI scope, and permission rules **merge** across scopes rather
 * than override — so this adds to whatever the repository already allows, never
 * replaces it. That matters because a repository's own `.claude/settings.json`
 * allow rules are ignored until someone has accepted the workspace trust prompt
 * there, and a session that has lost them still has to be able to look around.
 */
export const DEFAULT_ALLOW = [
  // The three task tools together, not one of them. `TodoWrite` was here from
  // the start and its two successors were not, so on any CLI that provisions
  // `TaskCreate`/`TaskUpdate` a session's every task write round-tripped to the
  // hook — for a call that writes a list into a panel and touches nothing.
  'Read', 'Glob', 'Grep', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'NotebookRead',
  'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)',
  'Bash(git branch:*)', 'Bash(git rev-parse:*)', 'Bash(git ls-files:*)',
  'Bash(ls:*)', 'Bash(cat:*)', 'Bash(head:*)', 'Bash(tail:*)', 'Bash(wc:*)',
  'Bash(find:*)', 'Bash(grep:*)', 'Bash(rg:*)', 'Bash(jq:*)', 'Bash(pwd:*)',
  'Bash(echo:*)', 'Bash(which:*)', 'Bash(node --version:*)', 'Bash(python3 --version:*)',
];

export type AutopilotPolicy = {
  deny: string[];
  ask: string[];
  allow: string[];
  /**
   * Rules the operator explicitly allowed — from a card's "Always…" button or
   * the Settings editor — which outrank `ask`.
   *
   * Evaluation is otherwise deny → ask → allow with first match winning and
   * specificity irrelevant, so a plain `allow` rule can never cancel an `ask`
   * rule: `Bash(git commit:*)` is on both lists and `ask` is reached first.
   * That would make "Always allow this" a button that writes a rule and
   * changes nothing, which is worse than not offering it. These are checked
   * immediately after `deny`, so the operator's own decision wins over the
   * built-in ask list and still loses to the wall.
   */
  always?: string[];
};

/* ------------------------------------------------------------------ *
 * The rule taxonomy
 * ------------------------------------------------------------------ */

/**
 * The tools whose calls actually reach the PreToolUse hook — the `matcher` in
 * `buildSettings` below. A rule about anything else is real, but it is enforced
 * by the CLI's own permission engine and this console never sees it, which is
 * a distinction the editor has to be able to show.
 *
 * The status tools ride along for the poll-loop guard (autopilot-token-drain
 * phase 2): a session polling with `ListAgents` never reached this console, so
 * nothing could stop it. They are read-only and cheap to answer, and the list
 * is the guard's own (`shared/poll-loop.js`), never a copy.
 */
export const HOOK_TOOLS = [
  'Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'AskUserQuestion',
  // control-tower phase 11 (#34): a plan-mode session presenting its plan.
  // Offered only to a session with a permission host (`PLAN_CLASS`).
  'ExitPlanMode',
  ...POLL_STATUS_TOOLS,
];

/** Tools whose *path* rules Claude Code does not consult at all. */
const PATH_RULES_IGNORED = ['Write', 'NotebookEdit', 'Glob'];

export type RuleForm =
  | 'bare' | 'prefix' | 'glob' | 'literal' | 'param'
  | 'path' | 'domain' | 'mcp' | 'agent' | 'cd';

export type ParsedRule = {
  raw: string;
  tool: string;
  spec?: string;
  form: RuleForm;
  /** `hook` = this console classifies it. `cli-only` = real, but enforced by the
   *  CLI. `ignored` = accepted by the syntax and silently does nothing. */
  support: 'hook' | 'cli-only' | 'ignored';
  note?: string;
};

/** The part of a tool call a rule is written against. */
function subjectOf(toolName: string, input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const record = input as Record<string, unknown>;
  const key = toolName === 'Bash' ? 'command'
    : toolName === 'WebFetch' || toolName === 'WebSearch' ? 'url'
      : toolName === 'Agent' ? 'subagent_type'
        : toolName === 'Cd' ? 'path'
          : 'file_path';
  const value = record[key]
    ?? record.command ?? record.file_path ?? record.path ?? record.url ?? record.pattern;
  return typeof value === 'string' ? value : '';
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `*` spans anything. Used for command globs, where there are no segments. */
function globPattern(glob: string): string {
  return glob.split('*').map(escape).join('.*');
}

/**
 * Path globs, where `**` crosses separators and `*` does not — `Cd(~/code/*)`
 * is one segment deep and `Cd(~/code/**)` is any depth, and conflating them
 * would silently widen every path rule anyone writes.
 */
function pathPattern(glob: string): string {
  return glob
    .split('**').map((part) => part.split('*').map(escape).join('[^/]*'))
    .join('.*');
}

/**
 * Normalise the documented path prefixes to something matchable.
 *
 * `//abs` is an absolute path, `~/x` is under home, `./x` is relative to the
 * working directory, and a bare name with no separator means the file anywhere
 * — `Read(.env)` is `Read(**​/.env)`, which is the form that actually protects
 * a secret. A single leading slash is "relative to the settings file", whose
 * location this console does not know, so it is matched as a suffix and
 * labelled approximate rather than silently treated as absolute.
 */
function normalisePath(spec: string, home: string): string {
  const path = spec.trim();
  if (path.startsWith('//')) return path.slice(1);
  if (path.startsWith('~/')) return `${home}/${path.slice(2)}`;
  if (path.startsWith('./')) return `**/${path.slice(2)}`;
  if (!path.includes('/')) return `**/${path}`;
  if (path.startsWith('/')) return `**${path}`;
  return `**/${path}`;
}

function pathMatches(spec: string, subject: string, home: string): boolean {
  if (!subject) return false;
  const pattern = normalisePath(spec, home);
  return new RegExp(`^${pathPattern(pattern)}$`).test(subject);
}

/** A tool-name pattern, which may be a glob or an MCP server prefix. */
function toolNameMatches(pattern: string, toolName: string): boolean {
  if (pattern === toolName || pattern === '*') return true;
  if (pattern.includes('*')) return new RegExp(`^${globPattern(pattern)}$`).test(toolName);
  // `mcp__server` covers every tool that server exposes.
  if (pattern.startsWith('mcp__') && !pattern.slice(5).includes('__')) {
    return toolName.startsWith(`${pattern}__`);
  }
  return false;
}

/** `key:value`, where the key is a real identifier — not a command prefix. */
const PARAM = /^([A-Za-z_][\w]*):(.*)$/s;

/** The tool a rule names: a built-in's word, or `mcp__` and a server (and its tool), hyphens allowed. */
const TOOL_NAME_RE = /^(?:mcp__[A-Za-z0-9_*][\w*-]*|[A-Za-z_*][\w*]*)$/;

/**
 * Read one rule, or return null if it is not a rule at all.
 *
 * The form matters as much as the match: the editor has to be able to say "this
 * one is enforced here", "this one is the CLI's job", and "this one parses and
 * does nothing" — and the last category is the one that silently costs people
 * an afternoon.
 */
export function parseRule(raw: string, known?: ReadonlySet<string>): ParsedRule | null {
  const rule = raw.trim();
  if (!rule || rule.length > 200) return null;

  let tool = rule;
  let spec: string | undefined;
  const open = rule.indexOf('(');
  if (open !== -1) {
    if (!rule.endsWith(')')) return null;
    tool = rule.slice(0, open).trim();
    spec = rule.slice(open + 1, -1);
  }
  // A hyphen is part of a name only after `mcp__` (#559): an MCP server is
  // named by whoever configured it — `chrome-devtools`, `a-b_c` — and the CLI
  // offers its tools as `mcp__chrome-devtools__<tool>`, so a rule naming one
  // must parse. A built-in tool's name never holds one.
  if (!TOOL_NAME_RE.test(tool)) return null;

  const isMcp = tool.startsWith('mcp__');
  const hooked = HOOK_TOOLS.includes(tool);
  const at = (form: RuleForm, support: ParsedRule['support'], note?: string): ParsedRule =>
    ({ raw: rule, tool, spec, form, support, note });

  // Two shapes the syntax accepts that can never match (TRS-12): a tool the
  // CLI does not provide — `git(:*)` is a COMMAND written where a tool goes —
  // and, below, a prefix rule whose prefix is empty. Both parse, both were
  // shown as enforced, and the same blind spot would void a deny rule.
  const standing = toolStanding(tool, known);
  if (standing === 'none') {
    return at(spec === undefined ? 'bare' : spec.endsWith(':*') ? 'prefix' : 'literal', 'ignored',
      `${tool} is not a tool Claude Code provides — a rule names a tool (Bash, Edit, WebFetch, mcp__<server>…), never a command`);
  }
  const unseen = standing === 'unseen' ? ` — no session on this console has offered a tool named ${tool}` : '';

  if (spec === undefined || spec === '*') {
    if (isMcp) return at('mcp', 'cli-only', 'MCP calls do not reach this console’s hook');
    return at('bare', hooked ? 'hook' : 'cli-only',
      hooked ? undefined : `${tool} calls do not reach this console’s hook`);
  }

  // The documented trap: it looks like a parameter rule and is simply dropped.
  if (tool === 'Bash' && /^command:/.test(spec)) {
    return at('param', 'ignored', 'Bash(command:…) is not a rule Claude Code honours — write Bash(<prefix>:*)');
  }
  if (PATH_RULES_IGNORED.includes(tool) && !PARAM.test(spec)) {
    return at('path', 'ignored', `${tool}(…) path rules are never consulted — only Read(…) and Edit(…) are`);
  }

  // Before the `:*` prefix form, which `domain:*` would otherwise satisfy —
  // and a domain rule read as a command prefix matches nothing at all.
  if ((tool === 'WebFetch' || tool === 'WebSearch') && spec.startsWith('domain:')) {
    return at('domain', 'hook');
  }
  // `:*` is a command prefix and is only meaningful at the end — and only
  // with a prefix: `Bash(:*)` tests `subject === '' || subject.startsWith(' ')`,
  // which no real command satisfies.
  if (spec === ':*') {
    return at('prefix', 'ignored', `${tool}(:*) has an empty prefix and matches nothing — write ${tool}(<prefix>:*)`);
  }
  if (spec.endsWith(':*') && !isMcp) {
    return at('prefix', hooked ? 'hook' : 'cli-only',
      hooked ? undefined : `${tool} calls do not reach this console’s hook${unseen}`);
  }
  if (tool === 'Read' || tool === 'Edit') {
    return at('path', tool === 'Edit' ? 'hook' : 'cli-only',
      tool === 'Read' ? 'Read calls do not reach this console’s hook' : undefined);
  }
  if (tool === 'Cd') return at('cd', 'cli-only', 'Cd is enforced by the CLI, not by this hook');
  if (tool === 'Agent' && !PARAM.test(spec)) {
    return at('agent', 'cli-only', 'Agent calls do not reach this console’s hook');
  }
  if (PARAM.test(spec)) {
    return at('param', hooked ? 'hook' : 'cli-only',
      hooked ? undefined : `${tool} calls do not reach this console’s hook`);
  }
  if (isMcp) return at('mcp', 'cli-only', 'MCP calls do not reach this console’s hook');
  return at(spec.includes('*') ? 'glob' : 'literal', hooked ? 'hook' : 'cli-only',
    hooked ? undefined : `${tool} calls do not reach this console’s hook`);
}

/**
 * Does a permission rule cover this call?
 *
 * `Tool` matches every use of that tool; `Tool(prefix:*)` matches on a command
 * prefix — at a word boundary, because `Bash(ls:*)` is `Bash(ls *)` and `lsof`
 * is not `ls`. Getting that wrong silently widens the built-in allow list,
 * which is the direction that matters.
 */
export function ruleMatches(
  rule: string, toolName: string, input: unknown, home = homedir(),
): boolean {
  const parsed = parseRule(rule);
  if (!parsed || parsed.support === 'ignored') return false;
  if (!toolNameMatches(parsed.tool, toolName)) return false;
  if (parsed.form === 'bare' || parsed.form === 'mcp') return true;

  const spec = parsed.spec as string;

  if (parsed.form === 'param') {
    const found = PARAM.exec(spec);
    if (!found) return false;
    const value = (input as Record<string, unknown> | null)?.[found[1]];
    if (value === undefined || value === null) return false;
    return new RegExp(`^${globPattern(found[2])}$`).test(String(value));
  }

  if (parsed.form === 'domain') {
    const subject = subjectOf(toolName, input);
    if (!subject) return false;
    let host: string;
    try { host = new URL(subject).hostname; } catch { return false; }
    const want = spec.slice('domain:'.length).trim();
    if (want === '*') return true;
    if (want.startsWith('*.')) return host.endsWith(want.slice(1));
    return host === want;
  }

  const subject = subjectOf(toolName, input);
  if (!subject) return false;

  if (parsed.form === 'path' || parsed.form === 'cd') return pathMatches(spec, subject, home);
  if (parsed.form === 'agent') return subject === spec;
  if (parsed.form === 'prefix') {
    const prefix = spec.slice(0, -2);
    return subject === prefix || subject.startsWith(`${prefix} `);
  }
  if (parsed.form === 'glob') return new RegExp(`^${globPattern(spec)}$`).test(subject);
  return subject === spec || subject.startsWith(`${spec} `);
}

/**
 * Rules that parse but do nothing, so the policy page can say so — including
 * (since phase 12) an empty-prefix rule and one naming a tool the CLI does
 * not provide. `known` is the set of tool names this console has seen a
 * session offer, so a tool newer than the shipped list is never called inert.
 */
export function inertRules(policy: AutopilotPolicy, known?: ReadonlySet<string>): ParsedRule[] {
  const seen = new Set<string>();
  const out: ParsedRule[] = [];
  for (const rule of [...policy.deny, ...policy.ask, ...policy.allow, ...(policy.always ?? [])]) {
    if (seen.has(rule)) continue;
    seen.add(rule);
    const parsed = parseRule(rule, known);
    if (!parsed) out.push({ raw: rule, tool: '', form: 'literal', support: 'ignored', note: 'not a rule this syntax accepts' });
    else if (parsed.support === 'ignored') out.push(parsed);
  }
  return out;
}

/** What the policy page and the boot log say about a policy that cannot do its job. */
export type PolicyAdvisoryKind = (typeof POLICY_ADVISORY_KINDS)[number];
export type PolicyAdvisory = {
  kind: PolicyAdvisoryKind;
  /** `ask-empty`: the struck ask rules; `deny-struck`: the struck deny rules. */
  rules: string[];
  /** One sentence for a banner or a log line. */
  message: string;
};

/**
 * The two states TRS-9 found live and unannounced: a merged ask list with
 * nothing on it (the profile picker then offers three postures that are one),
 * and a shipped deny rule struck out of the wall that holds with the console
 * dead. Pure over the merge and the strikes; the service emits it once per
 * boot and `GET /api/policy` carries it until acknowledged.
 */
export function policyAdvisory(policy: AutopilotPolicy, struck: PolicyRemovals): PolicyAdvisory[] {
  const out: PolicyAdvisory[] = [];
  if (policy.ask.length === 0) {
    out.push({
      kind: 'ask-empty',
      rules: [...struck.ask],
      message: struck.ask.length
        ? `The effective ask list is empty — every shipped ask rule is struck (${struck.ask.length}), so no run on any profile asks about anything; Guarded and Trusted are the same posture here.`
        : 'The effective ask list is empty, so no run on any profile asks about anything; Guarded and Trusted are the same posture here.',
    });
  }
  if (struck.deny.length) {
    out.push({
      kind: 'deny-struck',
      rules: [...struck.deny],
      message: `${struck.deny.length} shipped deny rule${struck.deny.length === 1 ? ' is' : 's are'} struck out of the wall that holds with the console dead: ${struck.deny.join(', ')}.`,
    });
  }
  return out;
}

/** What the editor says of an entry the rule syntax does not read at all (#559). */
export const NOT_A_RULE_NOTE = 'not a rule the policy syntax accepts — a rule names a tool, alone or with its spec in brackets: Bash(git push:*), WebFetch, mcp__<server>';

/**
 * The editor's refusal, naming every rule it refused: rules that would parse
 * and never match, and (#559) entries that are no rule at all — each in
 * `rules` with its note, so the answer is one shape for both.
 */
export class PolicyRuleError extends Error {
  readonly rules: { raw: string; note: string }[];
  constructor(rules: { raw: string; note: string }[], unparsed: string[] = []) {
    const said: string[] = [];
    if (unparsed.length) {
      said.push(`${unparsed.length === 1 ? 'An entry is' : `${unparsed.length} entries are`} not a rule the policy syntax accepts: ${unparsed.map((raw) => JSON.stringify(raw)).join(', ')} — a rule names a tool, alone or with its spec in brackets (Bash(git push:*), WebFetch, mcp__<server>)`);
    }
    if (rules.length) {
      said.push(`${rules.length === 1 ? 'A rule' : `${rules.length} rules`} would never match: ${rules.map((r) => `${r.raw} (${r.note})`).join('; ')}`);
    }
    super(said.join('. '));
    this.name = 'PolicyRuleError';
    this.rules = [...unparsed.map((raw) => ({ raw, note: NOT_A_RULE_NOTE })), ...rules];
  }
}

/**
 * Every command a shell line would actually run.
 *
 * Prefix rules match the start of a command, so `git add x && git commit -m y`
 * begins with `git add` and slips past a `Bash(git commit:*)` rule entirely.
 * That is not a corner case — it is how anyone naturally writes it, and a real
 * run committed straight through the ask list this way. Worse, the same hole
 * applies to the deny rules: `cd /tmp && git push` begins with `cd`.
 *
 * The CLI's own matching is what it is and we cannot change it. What we can do
 * is look at each segment ourselves, so the hook is stricter than the rule list
 * it was given rather than exactly as leaky.
 */
export function commandSegments(command: string): string[] {
  const segments = command
    .split(/&&|\|\||[;\n|]/)
    .map((part) => unwrapSubshell(part.trim()))
    .filter(Boolean);
  // A wrapped command is still that command: `nohup git push` must hit the
  // same deny rule `git push` does.
  const out = new Set(segments);
  for (const segment of segments) {
    const inner = stripWrappers(segment);
    if (inner) out.add(inner);
  }
  return [...out];
}

/**
 * Strip the parentheses a subshell leaves on a segment.
 *
 * `(cd sub && npm publish)` splits into `(cd sub` and `npm publish)`, and the
 * trailing bracket is not cosmetic: a prefix rule matched at a word boundary
 * sees `npm publish)`, which is not `npm publish`, and the deny rule misses.
 * Only *unbalanced* brackets are dropped, so `echo $(date)` keeps its own.
 */
function unwrapSubshell(segment: string): string {
  let text = segment.replace(/^\(\s*/, '');
  while (text.endsWith(')')) {
    const opens = (text.match(/\(/g) ?? []).length;
    const closes = (text.match(/\)/g) ?? []).length;
    if (closes <= opens) break;
    text = text.slice(0, -1).trimEnd();
  }
  return text;
}

/**
 * Wrappers Claude Code looks through when it matches a rule.
 *
 * The list is exactly the one it documents, and its edges are the point:
 * `npx`, `docker exec` and `devbox run` are NOT on it, so `npx some-publisher`
 * is matched as `npx` and a rule about the thing it runs never fires. Nothing
 * here can fix that — but the console can at least be honest about it, which is
 * what `WRAPPERS_NOT_STRIPPED` is for.
 */
const WRAPPERS = ['timeout', 'time', 'nice', 'nohup', 'stdbuf', 'command', 'builtin', 'noglob', 'xargs'];
export const WRAPPERS_NOT_STRIPPED = ['npx', 'docker exec', 'devbox run'];

/**
 * Peel the wrappers off a command, or return null if there were none.
 *
 * `xargs` only when bare: `xargs rm` runs `rm`, but `xargs -I{} sh -c …` is a
 * different animal and pretending to see through it would be a guess.
 */
export function stripWrappers(command: string): string | null {
  let rest = command.trim();
  let peeled = false;
  for (;;) {
    const found = /^([A-Za-z_][\w-]*)\s+(.*)$/s.exec(rest);
    if (!found) break;
    const [, head, tail] = found;
    if (!WRAPPERS.includes(head)) break;
    // `timeout 30s cmd` / `nice -n 5 cmd`: drop the wrapper's own arguments.
    if (head === 'xargs' && /^-/.test(tail)) break;
    let next = tail;
    while (/^-\S*\s+/.test(next) || /^\d+[smhd]?\s+/.test(next)) next = next.replace(/^\S+\s+/, '');
    if (!next) break;
    rest = next;
    peeled = true;
  }
  return peeled ? rest : null;
}

/**
 * Shapes that must never resolve to a silent yes.
 *
 * Each one runs a command this console cannot see: `watch` re-runs it forever,
 * `setsid` detaches it from the session, `flock` hands it a lock and a shell,
 * and `find -exec` runs it once per matched file. Matching the outer command
 * tells you nothing about what actually executes, so they get a card rather
 * than the benefit of the doubt.
 */
const NEVER_AUTO = /^(watch|setsid|flock)\b|(^|\s)find\s+.*\s-exec\b/;

export function neverAutoApproves(command: string): boolean {
  // The commands the line RUNS (#189) — a here-doc that mentions `watch` hides nothing.
  return bashSubjects(command).some((segment) => NEVER_AUTO.test(segment));
}

/** How many words deep to look inside a wrapper. Long enough for any real one. */
const WRAPPED_WORDS = 40;

/**
 * Candidate payloads hidden inside a wrapper `stripWrappers` refuses to peel.
 *
 * `watch`, `setsid`, `flock` and `find -exec` are deliberately not peelable:
 * their arguments vary enough that a formal strip would be a guess, and a guess
 * that answers "safe" is the worst possible answer. But refusing to guess left
 * the wall unable to see a denied command hidden one word in — `flock /tmp/l
 * git push` matched no deny rule, because rules match the START of a command.
 *
 * So this does the one thing that cannot make the wall weaker: it offers every
 * suffix of the line as a candidate. A rule matching any of them is a rule that
 * would have matched the payload had it been written on its own. It can only
 * ever turn an allow into a deny — never the reverse.
 */
export function wrappedPayloads(command: string): string[] {
  const words = command.trim().split(/\s+/).slice(0, WRAPPED_WORDS);
  const out: string[] = [];
  for (let i = 1; i < words.length; i++) out.push(words.slice(i).join(' '));
  return out;
}

/**
 * THE SIGN-IN GUARD (control-tower phase 44, §Architecture 12's third birth
 * channel): the interactive sign-in a supervised Bash call would start.
 *
 * In a `-p` session `gh auth login`, `az login` or `npx wrangler login` waits
 * on a browser or a prompt nobody sees, and the turn hangs until the Bash
 * timeout cuts it — a person's turn spent as a stall. So the PreToolUse hook
 * denies it before it runs (`Service.decideToolUse`) and names the step the
 * session should declare instead (`signInRefusal`).
 *
 * Read statement by statement with the in-turn-wait guard's own splitter, so a
 * here-doc body is data (a test that MENTIONS `gh auth login` is not a
 * sign-in) while a group, a pipe or `&&` hides nothing. Each statement's lead
 * is peeled of env assignments, the CLI's wrappers, `sudo`, a package
 * runner (`npx`, `bunx`, `pnpm dlx`/`exec`, `yarn dlx`/`exec`) and a path, then
 * matched against `SIGN_IN_SHAPES` at a word boundary — `gh auth status` and
 * `firebase login:list` are status verbs, not sign-ins. A shape followed by a
 * flag of `SIGN_IN_UNATTENDED` reads its credential without a person and is
 * left alone.
 */
export type SignInCall = {
  /** The shape it starts with, as `SIGN_IN_SHAPES` spells it. */
  shape: string;
  /** The statement that matched, peeled and folded, at most 200 characters. */
  command: string;
  /** The human step the session should declare instead. */
  step: { kind: HumanStepKind; title: string; openCommand: string; where: HumanStepWhere; proof?: string };
};

const SIGN_IN_ENV = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|[^\s'"]*)\s+)+/;
const SIGN_IN_RUNNER = /^(?:(?:npx|bunx)(?:\s+(?:-y|--yes|-q|--quiet|--package(?:=\S+|\s+\S+)|-p\s+\S+))*|(?:pnpm|yarn)\s+(?:dlx|exec)|bun\s+x)\s+/;
const SIGN_IN_SUDO = /^sudo(?:\s+-\S+)*\s+/;
const SIGN_IN_DEPTH = 4;
/** A statement that is a compound (`if`, a loop, `case`): its body is split again on its own separators. */
const SIGN_IN_COMPOUND = /^(?:if|while|until|for|select|case)\b/;
/** Words a compound's parts may begin with that are not the command. */
const SIGN_IN_KEYWORD = /^(?:!|if|elif|then|do|else|while|until|time)\s+/;
/** A flag that makes any command answer and exit — never a sign-in. */
const SIGN_IN_ANSWERS = /(?:^|\s)(?:--help|-h|--version)(?:\s|$)/;

export function signInCall(command: unknown): SignInCall | null {
  if (typeof command !== 'string' || !command.trim()) return null;
  let statements: Statement[];
  try { statements = splitStatements(command); } catch { return null; }
  return signInIn(statements, 0);
}

function signInIn(statements: readonly Statement[], depth: number): SignInCall | null {
  for (const statement of statements) {
    if (statement.inner && depth < SIGN_IN_DEPTH) {
      let inner: Statement[] = [];
      try { inner = splitStatements(statement.inner); } catch { inner = []; }
      const found = signInIn(inner, depth + 1);
      if (found) return found;
    }
    // A line continuation is one line to the shell, so it is one to the guard.
    const text = statement.text.replace(/\\\n\s*/g, ' ');
    const parts = SIGN_IN_COMPOUND.test(text.trim())
      ? text.split(/;|\n|&&|\|\||\|/)
      : [text];
    for (const part of parts) {
      const found = signInLead(part);
      if (found) return found;
    }
  }
  return null;
}

function signInLead(text: string): SignInCall | null {
  // The statement's first line is its command; a here-doc body below it is data.
  let lead = (text.split('\n')[0] ?? '').replace(/\s+/g, ' ').trim();
  for (let pass = 0; pass < 4; pass += 1) {
    const before = lead;
    lead = lead.replace(SIGN_IN_KEYWORD, '').replace(SIGN_IN_ENV, '').replace(SIGN_IN_SUDO, '');
    lead = stripWrappers(lead) ?? lead;
    lead = lead.replace(SIGN_IN_RUNNER, '');
    lead = lead.replace(/^[^\s]*\/(?=[^\s/]+(?:\s|$))/, '');
    if (lead === before) break;
  }
  const shape = SIGN_IN_SHAPES.find((s) => lead === s || lead.startsWith(`${s} `));
  if (!shape) return null;
  const rest = ` ${lead.slice(shape.length)} `;
  if (SIGN_IN_UNATTENDED.some((flag) => rest.includes(` ${flag} `) || rest.includes(` ${flag}=`))) return null;
  if (SIGN_IN_ANSWERS.test(rest)) return null;
  const meta = SIGN_IN_STEPS[shape] ?? { kind: 'browser-login' as const };
  return {
    shape,
    command: lead.slice(0, 200),
    step: {
      kind: meta.kind,
      title: `${KIND_META[meta.kind].label}: ${shape}`,
      openCommand: shape,
      where: KIND_META[meta.kind].where,
      ...(meta.proof ? { proof: meta.proof } : {}),
    },
  };
}

/**
 * The refused command as the journal keeps it: redacted like every sink, and a
 * password given on the command line (`docker login -p …`, `--password …`)
 * masked too — the one secret shape a sign-in carries that the floor's
 * patterns do not name.
 */
export function signInJournalCommand(command: string): string {
  return redactSecrets(command.replace(/\s+/g, ' '))
    .replace(/(\s(?:-p|--password|--passwd)(?:=|\s+))(?!\[redacted\])\S+/gi, `$1${REDACTED}`)
    .slice(0, 400);
}

/** A value quoted for the shell the session will paste it into — single quotes, embedded ones escaped. */
const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The denial's words: why, the declaration to make INSTEAD (whole, ready to
 * paste — the step's kind, title, command, where and proof), and the one
 * honest alternative, a non-interactive flag. A deny a session cannot act on
 * is a deny it will try to route around.
 */
export function signInRefusal(call: SignInCall, outcome: string): string {
  const declare = [
    `${outcome} needs-human --needs human-acts`,
    `--step ${call.step.kind}`,
    `--title ${shellQuote(call.step.title)}`,
    `--open-command ${shellQuote(call.step.openCommand)}`,
    `--where ${call.step.where}`,
    // No status verb to read: the person's word, asked for by name (G2,
    // control-tower phase 130 — a step with no proof is refused at the door).
    ...(call.step.proof ? [`--proof ${shellQuote(call.step.proof)}`] : ['--proof-type attest']),
    '--reason',
    shellQuote(`${call.shape} needs a person`),
  ].join(' ');
  return `the console does not let a supervised session start an interactive sign-in (\`${call.shape}\`): `
    + 'in a -p session it waits on a browser or a prompt nobody sees, and the turn hangs until the Bash timeout '
    + 'cuts it. It is a person\'s turn, not a command — write the handoff `in-progress`, then declare it as a '
    + `human step and stop:\n  ${declare}\n`
    + (call.step.proof
      ? ''
      : 'It names no --proof but `--proof-type attest`: the console\'s command judge does not run this tool\'s status '
        + 'verb, so a person\'s *I did it* proves it — a --proof the watch refuses could never land.\n')
    + 'The console asks a person (the inbox and a push, with the command ready in its terminal), watches the '
    + 'proof, and resumes THIS session saying what was proven. If the tool can sign in without a person, run it '
    + `with its non-interactive flag instead (${SIGN_IN_UNATTENDED.slice(0, 3).join(', ')}, …) and a credential `
    + 'the session already holds.';
}

/**
 * The QUESTION CLASS (zero-touch-console phase 13, TRS-1): calls that are a
 * question for a person rather than a request for permission.
 *
 * The audit's first finding was that no profile could ask anything: `trusted`
 * and `bypass` empty the ask list by construction, so the classifier could
 * answer only allow or deny and "needs a decision" and "is denied" became one
 * event. A profile cuts the VOLUME of permission cards; it must never remove
 * the capability to ask, so this list is consulted right after the deny wall
 * from its own constant — never carried in `ask`, where a profile, a strike or
 * a written allow rule could empty it. What answers a `hold` is the relay
 * (`server/relay.ts`, phase 14) on a run whose relay is armed, and the policy
 * table everywhere else (the `ambiguity` row — `Service.holdQuestion`). Rules
 * in the ordinary grammar, so a later question-shaped tool is one entry.
 */
export const QUESTION_CLASS = ['AskUserQuestion'];

/**
 * The plan class (control-tower phase 11, #34): a session in plan mode handing
 * its plan over — `ExitPlanMode`, whose input is `{plan, planFilePath}`.
 *
 * A question's twin, not a permission's: no profile word, no written allow
 * rule and no auto-grant answers it, so it is consulted right after the wall
 * and the question class and answered `hold` on every profile. What answers a
 * plan hold is `Service.holdPlan`: the plan is captured, and the plan's
 * `plan-approval` decision either lets it through (`continue`) or parks the
 * phase for a person (`hold`, the default). The CLI offers the tool only to a
 * session that has a permission host (spike `fixtures/spikes/exit-plan-mode.json`),
 * which is why a plan-mode phase boards with the relay's host.
 */
export const PLAN_CLASS = ['ExitPlanMode'];

/** The `PLAN_CLASS` rule this call matches, or null. */
export function planRule(toolName: string, input: unknown): string | null {
  return firstMatch(PLAN_CLASS, toolName, input);
}

/**
 * What the classifier answers: the three words the hook has always used, and
 * `hold` for the question class. `hold` never reaches the wire — see
 * `Decision`.
 */
export type ToolVerdict = Decision | 'ask';

/**
 * Everything a rule may match about one call: the input — or, for a shell
 * line, each command it would RUN (`bashSubjects`).
 */
function callSubjects(toolName: string, input: unknown): unknown[] {
  const command = toolName === 'Bash' ? (input as { command?: unknown } | null)?.command : null;
  if (typeof command !== 'string') return [input];
  return bashSubjects(command).map((text) => ({ command: text }));
}

/**
 * The texts a rule is matched against for one shell line (control-tower phase
 * 107, #189): each command the shell would RUN, as `shell-reading.ts` reads
 * it, each also peeled of the CLI's documented wrappers — and never the data
 * around them. A quoted here-doc's body, a `python3 -c`/`node -e` payload and a
 * quoted argument match no `Bash(<cmd>:*)` rule: the raw-segment reading this
 * replaced split a handoff-writing `python3 - <<'EOF'` at the `&&` inside its
 * text, found a `git push`, and parked a release phase on a person's card.
 *
 * Never weaker than that reading: a `$( … )`, a group, a compound, a shell's
 * `-c` payload and an unquoted here-doc's substitutions are all commands here,
 * which the raw split never saw — and where the reader names something it
 * could not resolve (an `eval` of a variable, a command word that is an
 * expansion, a program read from a pipe, text that never closes), the raw line
 * and its old segments are matched as well.
 */
export function bashSubjects(command: string): string[] {
  const reading = readShell(command);
  const out = new Set<string>();
  for (const text of executedTexts(reading)) {
    out.add(text);
    const inner = stripWrappers(text);
    if (inner) out.add(inner);
  }
  if (reading.opaque.length) {
    out.add(command);
    for (const segment of commandSegments(command)) out.add(segment);
    // A publishing verb the reader could not place still names itself — the
    // raw text from each one on — where the line's own shell may RUN that
    // text: a value an `eval` or a `$CMD` runs, a program piped into a shell,
    // a script the line wrote. So "a push may be hidden in an `eval`" is
    // asked about rather than allowed unread, while a push named in a quoted
    // argument (a ruling's `--what`) stays data.
    if (reading.opaque.some((o) => HIDDEN_KINDS.has(o.kind))) {
      for (const hit of command.matchAll(HIDDEN_PUBLISHING)) out.add(command.slice(hit.index));
    }
  }
  return [...out];
}

/** The rule name a forged gate approval is denied under (control-tower phase 107, #174). */
export const GATE_FORGE_RULE = 'gate-forge';

/** The gate file of a plan's work-state — `docs/handoffs/<slug>/gate-status.md` — which `gate-approve.sh` alone writes. */
const GATE_FILE = /(?:^|\/)docs\/handoffs\/[^/]+\/gate-status\.md$/;
/**
 * The two files beside it that `gate-approve.sh` alone writes too (steady-console
 * phase 26): a plan's delegation grants (#564) and the approvals' whole notes (#568).
 */
const GATE_DELEGATIONS_FILE = /(?:^|\/)docs\/handoffs\/[^/]+\/gate-delegations\.md$/;
const GATE_NOTE_FILE = /(?:^|\/)docs\/handoffs\/[^/]+\/gate-notes\/[^/]+$/;

/**
 * Why a call would forge a gate approval, or null (control-tower phase 107,
 * #174). A manual gate's approval counts only from a person's DOOR, which
 * `gate-approve.sh` names from its own environment and writes in
 * `gate-status.md`. Two direct ways a session could forge one: set the
 * console's own door (`PE_GATE_DOOR`, by assignment, `export` or `env` — a
 * grep for the name is data, read as the shell reads it), or write the gate
 * file with the file tools. Inside one OS user nothing is unforgeable (a
 * shell redirect still writes a file); this walls the paths a session takes.
 */
export function gateForgeCall(toolName: string, input: unknown): string | null {
  const fields = (input ?? {}) as Record<string, unknown>;
  if (toolName === 'Bash') {
    const command = fields.command;
    if (typeof command !== 'string' || !command.includes('PE_GATE_DOOR')) return null;
    const reading = readShell(command);
    const door = (w: string) => /^PE_GATE_DOOR(?:=|$)/.test(w);
    const sets = reading.assigned.some(door) || reading.commands.some((c) => (
      c.words.slice(0, Math.max(0, c.words.length - c.lead.length)).some(door)
      || (['export', 'declare', 'typeset', 'readonly', 'local', 'env'].includes(c.lead[0] ?? '') && c.lead.some(door))
    ));
    return sets || reading.opaque.length ? 'it sets the console\'s own gate door (`PE_GATE_DOOR`), which only the console sets for a person\'s press' : null;
  }
  if (toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit' || toolName === 'NotebookEdit') {
    const path = fields.file_path ?? fields.notebook_path;
    if (typeof path === 'string' && GATE_FILE.test(path)) {
      return 'it writes gate-status.md, which only gate-approve.sh writes — a manual gate is approved on the Gate card or in a person\'s own terminal';
    }
    if (typeof path === 'string' && GATE_DELEGATIONS_FILE.test(path)) {
      return 'it writes gate-delegations.md, which only gate-approve.sh writes — a delegation is granted in Settings ▸ Permissions or in a person\'s own terminal, never by a session';
    }
    if (typeof path === 'string' && GATE_NOTE_FILE.test(path)) {
      return 'it writes a gate approval\'s note (gate-notes/), which only gate-approve.sh writes, with the approval it belongs to';
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * The protected-file guard (measured-console phase 6, C4)
 * ------------------------------------------------------------------ */

/** The rule name a write to a baseline, a ratchet or a snapshot — or a test's deletion — is denied under. */
export const PROTECTED_FILE_RULE = 'protected-file';

/**
 * The files a session never writes, whatever its phase says (C4): the client's
 * finding baseline, the ratchets, the known reds, the quarantine and every
 * snapshot. Each is the bar a change is held to; a session that could move it
 * could make any change pass. Verbatim in the handoff of phase 6 and in
 * `docs/safety-rails.md`.
 */
export const PROTECTED_FILES: readonly string[] = Object.freeze([
  'e2e/baseline.json',
  'status-ratchet.json',
  'known-reds.json',
  'scripts/quarantine.env',
  '**/__snapshots__/**',
  '**/*.snap',
]);

/** A test file by its name — deleting one is denied unless the phase says `- **May delete tests:** yes`. */
const TEST_FILE = /\.(?:test|spec)\.[A-Za-z0-9*]+$/;
/** A directory that holds tests by its name — `test/`, `tests/`, `__tests__/`, `spec/`, `e2e/`. */
const TEST_DIR = /(?:^|\/)(?:tests?|__tests__|specs?|e2e)$/;

/** Whether a path is one of `PROTECTED_FILES`: matched on its trailing segments, so a relative and an absolute spelling agree. */
export function protectedPath(path: string): boolean {
  const p = path.replace(/\\/g, '/').replace(/^\.\//, '');
  return /(?:^|\/)e2e\/baseline\.json$/.test(p)
    || /(?:^|\/)status-ratchet\.json$/.test(p)
    || /(?:^|\/)known-reds\.json$/.test(p)
    || /(?:^|\/)scripts\/quarantine\.env$/.test(p)
    || /(?:^|\/)__snapshots__(?:\/|$)/.test(p)
    || /\.snap$/.test(p);
}

/** Leads that write the files they are handed (the LAST argument for a copy or a move). */
const WRITING_LEADS = new Set(['rm', 'unlink', 'truncate', 'tee', 'shred']);
const TARGET_LEADS = new Set(['cp', 'mv', 'install', 'ln', 'rsync']);
/** Leads that delete what they are handed — the test-deletion half. */
const DELETING_LEADS = new Set(['rm', 'unlink', 'shred']);
/** The file tools, which name the one path they write. */
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/** `find` selectors no listing resolves: a deleting `find` that selects with one is refused (#433, fail closed). */
const FIND_UNRESOLVED = new Set(['-regex', '-iregex', '-path', '-ipath', '-iname', '-wholename', '-iwholename']);
/** `find`'s own options before its start paths (BSD and GNU). */
const FIND_OPTION = /^-(?:[HLPEXdsx]|O\d*)$/;
/** A shell glob or a git pathspec wildcard in a path. */
const GLOB = /[*?[]/;
/** A git pathspec magic (`:/`, `:(glob)…`, `:!…`, `:^…`) — or any word git would read as one. */
const MAGIC = /^:/;

/** One path a guarded call reaches: as the call spelled it, and where it lies. */
type Reach = {
  /** As the call spelled it. */
  path: string;
  /**
   * Its absolute spellings — one for each directory the line may stand in when
   * it runs (its `cwd`, and each `cd` before it) — or null when only the shell
   * knows it: a variable, a substitution, a `cd` the guard cannot follow.
   */
  at: string[] | null;
};

/**
 * What a guarded call would delete, move, or rewrite from another revision,
 * and the paths the decision must list (#433, #537) — pure: the shell's own
 * reading of the line, no file system and no git. `protectedFileCall` decides
 * over it with the listing `trackedPaths` answers for `list`.
 */
export type ProtectedTargets = {
  /** Refused before anything is listed: the whole tree, a pathspec magic, a selector or a path the guard cannot read. */
  refused: string | null;
  /** Paths the call writes or deletes, judged by name: a protected file is never written, tracked or not. */
  named: string[];
  /** Test files deleted by name; `own` — an `rm`/`unlink`, which may take the session's own untracked probe (#537). */
  testDeletes: (Reach & { own: boolean })[];
  /** Directories and globs deleted or rewritten from another revision, resolved by the listing — `find`'s `-name` filters with them. */
  resolved: (Reach & { verb: 'deletes' | 'rewrites from another revision'; names: string[] | null })[];
  /** Moves (`mv`, `git mv`): a source, where it goes, and whether the target is a directory by the call's own words. */
  moves: { from: Reach; to: Reach; intoDir: boolean }[];
  /** Every absolute path the decision lists through `trackedPaths`; empty when the call needs no listing. */
  list: string[];
};

/** A command's flags and operands, `--` honoured; `valued` names the flags that take the next word. */
function operands(words: readonly string[], valued: ReadonlySet<string> = new Set()): { flags: string[]; args: string[]; values: Map<string, string> } {
  const flags: string[] = [];
  const args: string[] = [];
  const values = new Map<string, string>();
  let options = true;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] ?? '';
    if (options && word === '--') { options = false; continue; }
    if (options && word.startsWith('-') && word !== '-') {
      flags.push(word);
      if (valued.has(word) && i + 1 < words.length) { values.set(word, words[i + 1] ?? ''); i += 1; }
      continue;
    }
    args.push(word);
  }
  return { flags, args, values };
}

/**
 * What a guarded call would reach (#433, #537): its writes by name, and — for
 * a delete (`rm`, `unlink`, `shred`, `git rm`, `find … -delete`, `find … -exec
 * rm`), a move (`mv`, `git mv`) or a checkout or restore FROM ANOTHER REVISION
 * (`<rev> --`, `--source`, `-s`) — the targets a listing must resolve. A target
 * that is the whole tree (`.`, `..`, `/`, `~`, the line's own directory or an
 * ancestor of it), a pathspec magic, a selector no listing resolves (`-regex`,
 * `-path`, `-iname` …), a path only the shell knows, or paths a pipe hands
 * `xargs` are refused here, before any listing. A checkout or restore from the
 * index deletes nothing and is judged by name, as it always was.
 */
export function protectedFileTargets(
  toolName: string, input: unknown, opts: { cwd?: string; home?: string } = {},
): ProtectedTargets {
  const out: ProtectedTargets = { refused: null, named: [], testDeletes: [], resolved: [], moves: [], list: [] };
  const fields = (input ?? {}) as Record<string, unknown>;
  if (FILE_TOOLS.has(toolName)) {
    const path = fields.file_path ?? fields.notebook_path;
    if (typeof path === 'string') out.named.push(path);
    return out;
  }
  if (toolName !== 'Bash' || typeof fields.command !== 'string') return out;
  const reading = readShell(fields.command);
  out.named.push(...reading.writes);
  const home = opts.home ?? homedir();
  const refuse = (why: string) => { out.refused ??= why; };
  // The directories the line may stand in: its own, and each `cd` it makes —
  // kept beside the ones before, since a `cd` inside `( … )` ends with the group.
  let here: (string | null)[] = [opts.cwd ?? '.'];
  const reach = (path: string, dirs: readonly (string | null)[]): Reach => {
    if (/[$`]/.test(path) || (path.startsWith('~') && !/^~(?:\/|$)/.test(path))) return { path, at: null };
    const spelled = path.startsWith('~') ? `${home}${path.slice(1)}` : path;
    if (isAbsolute(spelled)) return { path, at: [posix.normalize(spelled)] };
    if (dirs.includes(null)) return { path, at: null };
    return { path, at: [...new Set(dirs.map((dir) => posix.normalize(posix.join(dir ?? '.', spelled))))] };
  };
  const wholeTree = (target: Reach, dirs: readonly (string | null)[]): boolean => {
    const plain = posix.normalize(target.path.replace(/\\/g, '/'));
    if (MAGIC.test(target.path) || /^(?:\.|\/|~|~\/)$/.test(plain) || /^(?:\.\.\/)*\.\.\/?$/.test(plain)) return true;
    return (target.at ?? []).some((at) => dirs.some((dir) => dir !== null && dir !== '.' && (dir === at || dir.startsWith(at.endsWith('/') ? at : `${at}/`))));
  };
  const resolveOne = (
    path: string, dirs: readonly (string | null)[], verb: ProtectedTargets['resolved'][number]['verb'], names: string[] | null = null,
  ) => {
    const target = reach(path, dirs);
    const what = verb === 'deletes' ? 'deletes' : 'rewrites';
    if (wholeTree(target, dirs)) {
      refuse(`it ${what} ${path}, which reaches the whole tree or is a pathspec the guard does not resolve (\`.\`, \`..\`, \`/\`, \`~\`, \`:/\`, \`:(…)\`, \`:!\`, \`:^\`) — name the files or the directories themselves`);
    } else if (target.at === null) {
      refuse(`it ${what} ${path}, a path only the shell knows (a variable, a substitution, a \`~user\` or a \`cd\` the guard cannot follow) — spell the path literally`);
    } else {
      out.resolved.push({ ...target, verb, names });
    }
  };
  for (const command of reading.commands) {
    if (command.suffix) continue;
    const lead0 = basename(command.lead[0] ?? '');
    if (lead0 === 'cd' || lead0 === 'pushd') {
      const dest = command.lead.slice(1).find((word) => !/^-[LPe@]*$/.test(word));
      const next = dest === undefined ? [home] : dest === '-' || /[$`]/.test(dest) ? [null] : here.map((dir) => {
        const spelled = dest.startsWith('~') ? `${home}${dest.slice(1)}` : dest;
        return dir === null ? null : posix.normalize(isAbsolute(spelled) ? spelled : posix.join(dir, spelled));
      });
      here = [...new Set([...here, ...next])];
      if (here.length > 16) here = [...here.slice(0, 15), null];
      continue;
    }
    // git's own `-C <dir>` moves where its pathspecs are read from.
    let dirs = here;
    if (lead0 === 'git') {
      for (let i = 1; i < command.lead.length && (command.lead[i] ?? '').startsWith('-'); i += 1) {
        const flag = command.lead[i] ?? '';
        if (flag === '-C') {
          const dir = command.lead[i + 1] ?? '';
          dirs = /[$`]/.test(dir) ? [null] : dirs.map((at) => (at === null ? null : posix.normalize(isAbsolute(dir) ? dir : posix.join(at, dir))));
        }
        if (flag === '-C' || flag === '-c' || flag === '--git-dir' || flag === '--work-tree' || flag === '--namespace') i += 1;
      }
    }
    const words = gitCanonical(command.lead) ?? command.lead;
    const lead = basename(words[0] ?? '');
    const fed = command.words.slice(0, command.words.length - command.lead.length).some((word) => /^(?:xargs|parallel)$/.test(basename(word)));
    if (DELETING_LEADS.has(lead)) {
      const { flags, args } = operands(words.slice(1));
      out.named.push(...args);
      if (fed) refuse('it deletes the paths a pipe hands `xargs`, which the guard cannot read — name the files themselves');
      const recursive = lead === 'rm' && flags.some((flag) => /^-[A-Za-z]*[rR]/.test(flag) || flag === '--recursive');
      for (const arg of args) {
        if (recursive || GLOB.test(arg)) resolveOne(arg, dirs, 'deletes');
        if (TEST_FILE.test(arg)) out.testDeletes.push({ ...reach(arg, dirs), own: lead !== 'shred' });
      }
      continue;
    }
    if (WRITING_LEADS.has(lead)) { out.named.push(...words.slice(1).filter((word) => !word.startsWith('-'))); continue; }
    if (lead === 'mv' || (lead === 'git' && words[1] === 'mv')) {
      const { args, values } = operands(words.slice(lead === 'mv' ? 1 : 2), new Set(['-t', '--target-directory', '-S', '--suffix']));
      out.named.push(...args);
      const into = values.get('-t') ?? values.get('--target-directory');
      const sources = into === undefined ? args.slice(0, -1) : args;
      const target = into ?? args[args.length - 1];
      if (target !== undefined) {
        for (const from of sources) {
          out.moves.push({ from: reach(from, dirs), to: reach(target, dirs), intoDir: into !== undefined || sources.length > 1 || target.endsWith('/') });
        }
      }
      continue;
    }
    if (TARGET_LEADS.has(lead)) { out.named.push(...words.slice(1).filter((word) => !word.startsWith('-')).slice(-1)); continue; }
    if ((lead === 'sed' || lead === 'perl') && words.some((word) => /^-[A-Za-z]*i/.test(word) || word === '--in-place')) {
      out.named.push(...words.slice(1).filter((word) => !word.startsWith('-')));
      continue;
    }
    if (lead === 'git' && words[1] === 'rm') {
      const { flags, args } = operands(words.slice(2));
      out.named.push(...args);
      if (fed) refuse('it deletes the paths a pipe hands `xargs`, which the guard cannot read — name the files themselves');
      if (flags.some((flag) => flag.startsWith('--pathspec-from-file'))) refuse('it deletes the paths a file lists (`--pathspec-from-file`), which the guard does not read — name them');
      const recursive = flags.some((flag) => /^-[A-Za-z]*r/.test(flag));
      for (const arg of args) {
        if (recursive || GLOB.test(arg) || MAGIC.test(arg)) resolveOne(arg, dirs, 'deletes');
        else if (TEST_FILE.test(arg)) out.testDeletes.push({ ...reach(arg, dirs), own: false });
      }
      continue;
    }
    if (lead === 'git' && (words[1] === 'checkout' || words[1] === 'restore')) {
      const restore = words[1] === 'restore';
      const { flags, args, values } = operands(words.slice(2), new Set(restore ? ['-s', '--source'] : ['-b', '-B', '--orphan', '--conflict']));
      const dashes = words.indexOf('--', 2);
      let revision: string | null = null;
      let paths: string[] = args;
      if (restore) {
        const glued = flags.map((flag) => /^--source=(.+)$/.exec(flag)?.[1] ?? /^-s(.+)$/.exec(flag)?.[1]).find((value) => value !== undefined);
        revision = values.get('--source') ?? values.get('-s') ?? glued ?? null;
      } else if (dashes !== -1) {
        const before = operands(words.slice(2, dashes), new Set(['-b', '-B', '--orphan', '--conflict'])).args;
        revision = before[0] ?? null;
        paths = words.slice(dashes + 1);
      } else if (args.length >= 2) {
        revision = args[0] ?? null;
        paths = args.slice(1);
      }
      out.named.push(...paths);
      if (revision !== null) {
        if (flags.some((flag) => flag.startsWith('--pathspec-from-file'))) refuse('it rewrites from another revision the paths a file lists (`--pathspec-from-file`), which the guard does not read — name them');
        for (const path of paths) resolveOne(path, dirs, 'rewrites from another revision');
      }
      continue;
    }
    if (lead === 'find') {
      const exec = words.findIndex((word, i) => /^-(?:exec|execdir|ok|okdir)$/.test(word) && (
        DELETING_LEADS.has(basename(words[i + 1] ?? '')) || (basename(words[i + 1] ?? '') === 'git' && words[i + 2] === 'rm')));
      if (!words.includes('-delete') && exec === -1) continue;
      const starts: string[] = [];
      let i = 1;
      for (; i < words.length; i += 1) {
        const word = words[i] ?? '';
        if (FIND_OPTION.test(word)) continue;
        if (word === '-D') { i += 1; continue; }
        if (word === '-f') { starts.push(words[i + 1] ?? ''); i += 1; continue; }
        break;
      }
      for (; i < words.length && !/^[-(!),]/.test(words[i] ?? ''); i += 1) starts.push(words[i] ?? '');
      const selector = words.find((word) => FIND_UNRESOLVED.has(word));
      if (selector) {
        refuse(`it deletes what \`find ${selector}\` selects, which the guard cannot resolve against the tracked files — select with \`-name\` under a named directory`);
        continue;
      }
      const names = words.flatMap((word, at) => (word === '-name' && at + 1 < words.length ? [words[at + 1] ?? ''] : []));
      out.named.push(...names);
      const negated = words.some((word) => word === '!' || word === '-not');
      for (const start of starts.length ? starts : ['.']) resolveOne(start, dirs, 'deletes', names.length && !negated ? names : null);
    }
  }
  const listed = new Set<string>();
  for (const target of out.resolved) for (const at of target.at ?? []) listed.add(at);
  for (const target of out.testDeletes) if (target.own) for (const at of target.at ?? []) listed.add(at);
  for (const move of out.moves) for (const at of move.from.at ?? []) listed.add(at);
  out.list = [...listed];
  return out;
}

/** What the decision is handed beside the call (#433, #537): the listing, the phase's first boarding, and two reads of the file system. */
export type ProtectedFileFacts = {
  /** The phase's `- **May delete tests:** yes`: lifts the test half only. */
  mayDeleteTests?: boolean;
  /** `trackedPaths`' answer for `ProtectedTargets.list`; absent where a listing is needed reads as `unreadable`. */
  tracked?: TrackedListing;
  /** The phase's first boarding (`startedAt`; the local hook's `PE_PHASE_STARTED_AT`). */
  phaseStartedAt?: string | number | null;
  /** The directory the call runs in (the hook input's `cwd`). */
  cwd?: string;
  home?: string;
  /** A file's birth time in ms, or null when it is missing or the file system cannot give one. */
  bornAt?: (path: string) => number | null;
  /** Whether a path is a directory that exists. */
  isDir?: (path: string) => boolean;
};

/** Whether `file` is `target` or lies under it — a glob matched as git's pathspec matches it (`*` crosses `/`), on the file or any directory above it. */
function underTarget(file: string, target: string): boolean {
  if (!GLOB.test(target)) return file === target || file.startsWith(target.endsWith('/') ? target : `${target}/`);
  const pattern = new RegExp(`^${globSource(target, true)}(?:/.*)?$`);
  return pattern.test(file);
}

/** A glob as a regular expression's source; `crossing` — `*` and `?` match `/` too, as a git pathspec's do. */
function globSource(glob: string, crossing: boolean): string {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i] ?? '';
    if (c === '*') out += crossing ? '.*' : '[^/]*';
    else if (c === '?') out += crossing ? '.' : '[^/]';
    else if (c === '[') {
      const close = glob.indexOf(']', i + 2);
      if (close === -1) { out += '\\['; continue; }
      const body = glob.slice(i + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\');
      out += `[${body}]`;
      i = close;
    } else out += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return out;
}

/** The working tree a listed file lies in: the longest top that holds it. */
function topOf(file: string, tops: readonly string[]): string | null {
  let best: string | null = null;
  for (const top of tops) if ((file === top || file.startsWith(`${top}/`)) && (best === null || top.length > best.length)) best = top;
  return best;
}

/** A test by its name (`*.test.*`, `*.spec.*`) or by where it lies (under `test/`, `tests/`, `__tests__/`, `spec/`, `specs/`, `e2e/` in its tree). */
function testInTree(file: string, tops: readonly string[]): boolean {
  if (TEST_FILE.test(file)) return true;
  const top = topOf(file, tops);
  const inTree = top === null ? file : posix.relative(top, file);
  return inTree.split('/').slice(0, -1).some((dir) => TEST_DIR.test(dir));
}

/**
 * Why a call writes a protected file or takes a test away, or null (C4; #433,
 * #537 — the table is phase 24's handoff). A protected file is never written,
 * whatever its phase says: by name, through a directory or a glob a listing
 * resolves, or through a checkout from another revision. A test — `*.test.*`,
 * `*.spec.*`, or a tracked file under a test directory — is deleted, rewritten
 * from another revision or moved out of the tree (or out of being a test by
 * name) only where the phase says `- **May delete tests:** yes`; an untracked
 * test file born at or after the phase's first boarding is the session's own
 * probe, and its `rm` is allowed. Where a listing is needed and cannot be read,
 * the call is refused (Rule 1). A read names a file and writes nothing.
 */
export function protectedFileCall(toolName: string, input: unknown, opts: ProtectedFileFacts = {}): string | null {
  const targets = protectedFileTargets(toolName, input, { cwd: opts.cwd, home: opts.home });
  for (const path of targets.named) if (protectedPath(path)) return protectedWords(path);
  if (targets.refused) return targets.refused;
  const listing: TrackedListing = targets.list.length ? (opts.tracked ?? 'unreadable') : { files: [], tops: [] };
  for (const target of targets.resolved) {
    if (listing === 'unreadable') {
      return `it ${target.verb} ${target.path}, and the guard could not list the tracked files it reaches (\`git ls-files\` did not answer) — `
        + 'a listing that cannot be read is never an answer; name the files themselves';
    }
    for (const at of target.at ?? []) {
      for (const file of listing.files) {
        if (!underTarget(file, at)) continue;
        if (target.names && !target.names.some((name) => {
          const pattern = new RegExp(`^${globSource(name, false)}$`);
          return posix.relative(GLOB.test(at) ? posix.dirname(at) : at, file).split('/').some((part) => pattern.test(part));
        })) continue;
        if (protectedPath(file)) return protectedWords(`${file} (through ${target.path})`);
        if (!opts.mayDeleteTests && testInTree(file, listing.tops)) {
          return `it ${target.verb === 'deletes' ? 'deletes' : 'rewrites from another revision'} the test file ${file} (through ${target.path}) — `
            + 'a phase deletes tests only when its plan section says `- **May delete tests:** yes`; otherwise fix the test, '
            + 'or record why it should go with `phase-outcome.sh … ruling --kind deferral`';
        }
      }
    }
  }
  if (opts.mayDeleteTests) return null;
  const started = typeof opts.phaseStartedAt === 'number' ? opts.phaseStartedAt : Date.parse(opts.phaseStartedAt ?? '');
  for (const target of targets.testDeletes) {
    // The session's own probe (#537): untracked, and born in this phase.
    if (target.own && listing !== 'unreadable' && target.at && Number.isFinite(started)) {
      const tracked = target.at.some((at) => listing.files.includes(at));
      const births = target.at.map((at) => opts.bornAt?.(at) ?? null).filter((born): born is number => born !== null && born > 0);
      if (!tracked && births.length && births.every((born) => born >= started)) continue;
    }
    return `it deletes the test file ${target.path} — a phase deletes a test only when its plan section says `
      + '`- **May delete tests:** yes`; otherwise fix the test, or record why it should go with `phase-outcome.sh … ruling --kind deferral`';
  }
  for (const move of targets.moves) {
    const moved = moveTakesTest(move, listing, opts.isDir);
    if (moved) {
      return `it moves the test ${moved.file} to ${moved.dest}, ${moved.outside ? 'out of its repository' : 'where it is no longer a test by name'} — `
        + 'a move that takes a test away is a deletion, and a phase deletes a test only when its plan section says `- **May delete tests:** yes`';
    }
  }
  return null;
}

/**
 * The guard's one decision for both doors — the HTTP hook and the local
 * `guard-hook.sh` (#433, #537): the pure pass, then, only when it needs one,
 * ONE bounded listing through `trackedPaths` from the call's own directory, and
 * the decision over it with the file system's two answers (a file's birth, a
 * directory's existence). `list` is the listing's seam.
 */
export async function protectedFileVerdict(
  toolName: string, input: unknown,
  opts: { cwd: string; mayDeleteTests?: boolean; phaseStartedAt?: string | number | null; list?: typeof trackedPaths },
): Promise<string | null> {
  const targets = protectedFileTargets(toolName, input, { cwd: opts.cwd });
  const tracked: TrackedListing | undefined = targets.list.length
    ? await (opts.list ?? trackedPaths)(opts.cwd, targets.list).catch((): TrackedListing => 'unreadable')
    : undefined;
  return protectedFileCall(toolName, input, {
    mayDeleteTests: opts.mayDeleteTests, tracked, phaseStartedAt: opts.phaseStartedAt, cwd: opts.cwd,
    bornAt: (path) => {
      try { const born = statSync(path).birthtimeMs; return born > 0 ? born : null; } catch { return null; }
    },
    isDir: (path) => {
      try { return statSync(path).isDirectory(); } catch { return false; }
    },
  });
}

/** The first tracked test a move takes out of its tree or out of being a test by name, or null (#537). */
function moveTakesTest(
  move: ProtectedTargets['moves'][number], listing: TrackedListing, isDir?: (path: string) => boolean,
): { file: string; dest: string; outside: boolean } | null {
  const testByName = (path: string) => TEST_FILE.test(path) || TEST_DIR.test(path.replace(/\/+$/, ''));
  // Unreadable — the listing, the source or the target: a test by its name is
  // held unless it plainly stays a test inside the tree.
  if (listing === 'unreadable' || move.from.at === null || move.to.at === null) {
    if (!testByName(move.from.path)) return null;
    const dest = move.intoDir ? posix.join(move.to.path, posix.basename(move.from.path)) : move.to.path;
    const inside = !isAbsolute(move.to.path) && !posix.normalize(move.to.path).startsWith('..') && !/[$`~]/.test(move.to.path);
    return inside && testByName(dest) ? null : { file: move.from.path, dest, outside: !inside };
  }
  for (const from of move.from.at) {
    for (const file of listing.files) {
      if (!underTarget(file, from) || !testInTree(file, listing.tops)) continue;
      const top = topOf(file, listing.tops);
      for (const to of move.to.at) {
        const rest = GLOB.test(from) || file === from ? posix.basename(file) : posix.relative(from, file);
        const into = move.intoDir || Boolean(isDir?.(to));
        const dest = posix.normalize(into
          ? posix.join(to, GLOB.test(from) || file === from ? rest : posix.join(posix.basename(from), rest))
          : file === from ? to : posix.join(to, rest));
        const inside = top !== null && (dest === top || dest.startsWith(`${top}/`));
        if (!inside || !testInTree(dest, [top ?? ''])) return { file, dest, outside: !inside };
      }
    }
  }
  return null;
}

function protectedWords(path: string): string {
  return `it writes ${path}, one of the files the console protects (a baseline, a ratchet, the known reds, `
    + 'the quarantine or a snapshot) — a change is held to them, never moves them; record what should change '
    + 'with `phase-outcome.sh … ruling --kind deferral` for a person';
}

/* ------------------------------------------------------------------ *
 * The console-forge guard (control-tower phase 129, #218)
 * ------------------------------------------------------------------ */

/** The rule name a supervised session's press of its own console is denied under (control-tower phase 129, #218). */
export const CONSOLE_FORGE_RULE = 'console-forge';

/** A press the guard found: what it is, why, and what to declare instead. */
export type ConsoleForge = {
  /** An `AUTHORITY_VERBS` member, or `CONSOLE_FILES_VERB` for the console's own files. */
  verb: string;
  /** One clause: "it would answer a permission card through `phase-console run approve`". */
  why: string;
  declare: AuthorityRoute['declare'];
  /** The CLI forms a `permission.destructive` row may name this press by. */
  names: string[];
  /** The console file it would write. */
  path?: string;
};

/** What the guard knows about the console it guards. */
export type ConsoleForgeContext = {
  /** `stateHome()` — runs, approvals, accounts, the fleet's token, the plugin's clone. */
  stateDir: string;
  /** `configDir()` — the policy, the machine profile, the registry. */
  configDir: string;
  /** The ports a console of this machine answers on (`consolePorts`). */
  ports: ReadonlySet<number>;
  /** The hook's cwd, for a relative path. */
  cwd?: string | null;
  /** What `~` and `$HOME` mean; this process's home by default. */
  home?: string;
};

/** Programs the shell runs as an HTTP request. */
const HTTP_CLIENTS: ReadonlySet<string> = new Set(['curl', 'wget', 'http', 'https', 'xh', 'xhs']);
/** httpie and xh, which read a body from their input. */
const STDIN_CLIENTS: ReadonlySet<string> = new Set(['http', 'https', 'xh', 'xhs']);
/** Programs that write a request by hand onto a socket — their whole line is the request. */
const RAW_SOCKETS = /^(?:nc|ncat|netcat|socat|telnet|openssl)$/;
/** Programs that run a payload the shell cannot read — what a wrapper is. */
const INTERPRETERS = /^(?:python[\d.]*|pypy[\d.]*|node|nodejs|deno|bun|ruby|perl|php|osascript|pwsh|powershell|lua|tclsh|[gmn]?awk|g?sed)$/;
/** Shells, and the builtins that run a file in the current one. */
const SHELLS = /^(?:bash|sh|zsh|dash|ksh|fish|source|\.)$/;
/** An interpreter's options that hand it its program inline (`python3 -c`, `node -e`, `php -r`, `deno eval`). */
const INLINE_CODE = /^(?:-[ceEpr]|--eval|--print|--command|eval)$/;
/** What the CLI's program word is, run directly or by path. */
const CLI_PROGRAMS: ReadonlySet<string> = new Set(['phase-console', 'phase-console.mjs']);
/** Leads that run a script file named by their first word: the CLI's bin is one. */
const SCRIPT_RUNNERS = /^(?:node|nodejs|bun|deno|bash|sh|zsh|dash|ksh)$/;
/** Package runners that run the program named after their own options. */
const PACKAGE_RUNNERS = /^(?:npx|bunx|pnpx)$/;
/** A runner's options that take the next word as their value. */
const RUNNER_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--env-file',
  '-p', '--package',
]);
/** Programs that write, move, link or remove the files they name. */
const FILE_WRITERS = /^(?:cp|mv|install|rsync|ln|rm|unlink|truncate|touch|chmod|chown|chgrp|shred|dd|g?sed|perl)$/;
/** curl's short options that take a value — the rest of a cluster after one is that value. */
const CURL_VALUE_SHORT = 'AbcCDeEHKmoPQrtuUwyYz';
const HTTP_METHOD = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE|CONNECT)$/i;
/** The console's own mutation header (`api/routes.ts` `guardMutation`). */
const CONSOLE_HEADER = /x-phase-console/i;
/** A loopback address and a port, as text writes them — a URL, `('127.0.0.1', 4130)`, `nc 127.0.0.1 4130`. */
const ADDRESS_IN_TEXT = /(?:localhost|127(?:\.\d{1,3}){3}|::1|0\.0\.0\.0)\]?['"]?(?:\s*[:,]\s*|\s+|\/)(\d{2,5})\b/g;
/** A proxy setting in text: `http_proxy=…`, `ALL_PROXY=…`. */
const PROXY_IN_TEXT = /\b(?:https?|all)_proxy\s*=\s*['"]?(\S+)/gi;
/** A console path as text writes it, the fleet's mount included. */
const API_PATH_IN_TEXT = /(?:\/c\/[^\s/'"`]+)?\/api\/[^\s'"`<>)\]},;]*/g;
/**
 * Leads that treat their arguments as data: a client's name after one is text
 * (`echo curl …`), never a program it runs.
 */
const DATA_LEADS: ReadonlySet<string> = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'cat', 'which', 'type', 'whereis']);
/**
 * A CLI press as text writes it: the program, then `run`'s flags or none, then
 * the verb — and the word after it, flags between, since a three-word form
 * names its own row (`run queue revert`, one-pool phase 39).
 */
const CLI_IN_TEXT = /phase-console(?:\.mjs)?\b[^\n]*?\b(run|supervisor)\b(?:\s+--(?:json|console\s+\S+))*\s+([a-z][\w-]*)(?:(?:\s+--(?:json|console\s+\S+))*\s+([a-z][\w-]*))?/g;
/** A command line inside one argument word: optionally after `key=` or `--opt=`, and a git alias's `!`. */
const EMBEDDED = /^\s*(?:-{0,2}[\w.-]+=)?!?((\S+)\s[\s\S]*)$/;
/** Options whose value is prose — a commit message, a reason, a body — and never a command. */
const PROSE_FLAGS = /^(?:-m|--message|--body|--title|--reason|--text|--what|--why|--note|--subject|--cost-if-wrong|--description|--comment)(?:=|$)/;

let portsCache: { at: number; ports: ReadonlySet<number> } | null = null;

/**
 * The ports a console of this machine answers on: the default, the derived
 * range, the fleet supervisor's and every registered instance's (a pinned port
 * may lie outside the range). Read again at most once a minute.
 */
export function consolePorts(own?: number): ReadonlySet<number> {
  const now = Date.now();
  if (!portsCache || now - portsCache.at > 60_000) {
    const ports = new Set<number>([DEFAULT_PORT]);
    for (let port = PORT_RANGE_START; port < PORT_RANGE_START + PORT_RANGE_SIZE; port += 1) ports.add(port);
    try {
      for (const entry of Object.values(readRegistry().instances) as { port?: unknown }[]) {
        if (Number.isInteger(entry.port)) ports.add(entry.port as number);
      }
    } catch { /* an unreadable registry leaves the range */ }
    portsCache = { at: now, ports };
  }
  if (!own || portsCache.ports.has(own)) return portsCache.ports;
  return new Set([...portsCache.ports, own]);
}

/** curl's globs — `{a,b}` sets and `[a-z]` / `[1-9]` ranges — expanded, bounded. */
function expandGlobs(word: string): string[] {
  let out = [word];
  for (let round = 0; round < 6; round += 1) {
    const next: string[] = [];
    for (const w of out) {
      const set = /\{([^{}]*)\}/.exec(w);
      const range = /\[([a-zA-Z]-[a-zA-Z]|\d+-\d+)(?::\d+)?\]/.exec(w);
      const m = set ?? range;
      if (!m) { next.push(w); continue; }
      let alts: string[] = [];
      if (m === set) alts = (m[1] ?? '').split(',');
      else {
        const [from = '', to = ''] = (m[1] ?? '').split('-');
        if (/^\d+$/.test(from)) {
          for (let n = Number(from); n <= Number(to) && alts.length < 64; n += 1) alts.push(String(n).padStart(from.length, '0'));
        } else {
          for (let c = from.charCodeAt(0); c <= to.charCodeAt(0) && alts.length < 64; c += 1) alts.push(String.fromCharCode(c));
        }
      }
      for (const alt of alts) next.push(w.slice(0, m.index) + alt + w.slice(m.index + m[0].length));
    }
    if (next.length === out.length && next.every((w, i) => w === out[i])) break;
    out = next.slice(0, 256);
  }
  return out;
}

/** The URLs a word names, as each client reads a word: a scheme, httpie's `:port` shorthand, or `[user@]host:port/…`. */
function urlsOf(word: string, glob: boolean): URL[] {
  const out: URL[] = [];
  for (const w of glob ? expandGlobs(word) : [word]) {
    let text: string | null = null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(w)) text = w;
    else if (/^:\d{1,5}(?:[/?#]|$)/.test(w)) text = `http://localhost${w}`;
    else if (/^(?:[^\s/@]+@)?(?:[\w.-]+|\[[0-9a-f:.]+\]):\d{1,5}(?:[/?#]|$)/i.test(w)
      || /^(?:[^\s/@]+@)?(?:localhost|127\.[\d.]+)(?:[/?#]|$)/i.test(w)) text = `http://${w}`;
    if (!text) continue;
    try { out.push(new URL(text)); } catch { /* not a URL after all */ }
  }
  return out;
}

/** A method word as a client was handed it, or null when only the shell knows it (`"$METHOD"`). */
function methodWord(word: string | undefined): string | null {
  return typeof word === 'string' && /^[A-Za-z]+$/.test(word) ? word.toUpperCase() : null;
}

/** One request a client makes: the URLs, the method (null when no reader can tell), its words, and whether it goes through a console as a proxy. */
type HttpRequest = { urls: URL[]; method: string | null; words: string[]; proxied: boolean };

/** Does a proxy value point at a console? */
function consoleProxy(value: string | undefined, ports: ReadonlySet<number>): boolean {
  if (!value) return false;
  return urlsOf(value, false).some((url) => ports.has(url.port ? Number(url.port) : 80));
}

/** curl's request for one `--next`-separated segment of its arguments. */
function curlRequest(args: readonly string[], ports: ReadonlySet<number>): HttpRequest {
  const words: string[] = [];
  let explicit: string | null | undefined;
  let data = false;
  let head = false;
  let get = false;
  let target: string | undefined;
  let proxied = false;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? '';
    const long = /^--([a-z][\w-]*)(?:=([\s\S]*))?$/.exec(a);
    if (long) {
      const [, name = '', inline] = long;
      if (name === 'request') explicit = methodWord(inline ?? args[i + 1]);
      else if (/^(?:data(?:-[a-z]+)?|json|form(?:-string)?|upload-file)$/.test(name)) data = true;
      else if (name === 'head') head = true;
      else if (name === 'get') get = true;
      else if (name === 'url' && inline) words.push(inline);
      else if (name === 'request-target') target = inline ?? args[i + 1];
      else if (name === 'proxy' || name === 'preproxy') proxied ||= consoleProxy(inline ?? args[i + 1], ports);
      continue;
    }
    if (/^-[A-Za-z]/.test(a)) {
      for (let j = 1; j < a.length; j += 1) {
        const c = a[j] ?? '';
        if (c === 'X') { explicit = methodWord(a.slice(j + 1) || args[i + 1]); break; }
        if (c === 'x') { proxied ||= consoleProxy(a.slice(j + 1) || args[i + 1], ports); break; }
        if (c === 'd' || c === 'F' || c === 'T') { data = true; break; }
        if (c === 'I') head = true;
        if (c === 'G') get = true;
        if (CURL_VALUE_SHORT.includes(c)) break;
      }
      continue;
    }
    words.push(a);
  }
  const method = explicit !== undefined ? explicit : get ? 'GET' : data ? 'POST' : head ? 'HEAD' : 'GET';
  const urls = words.flatMap((w) => urlsOf(w, true));
  // `--request-target` sends ITS path to the URL's host, whatever the URL's path says.
  const sent = target ? urls.flatMap((url) => { try { return [new URL(target!, url)]; } catch { return []; } }) : [];
  return { urls: [...urls, ...sent], method, words, proxied };
}

/**
 * The requests one HTTP client makes. curl's `--next` (`-:`) starts a fresh
 * request with fresh options, so each segment is read on its own; httpie and
 * xh send a body read from their input as a POST, so a client whose input the
 * line feeds (`|`, `<`) has a method no reader can tell.
 */
function httpRequests(client: string, args: readonly string[], ports: ReadonlySet<number>, fed: boolean): HttpRequest[] {
  if (client === 'curl') {
    const segments: string[][] = [[]];
    for (const a of args) {
      if (a === '--next' || a === '-:') segments.push([]);
      else segments[segments.length - 1]!.push(a);
    }
    return segments.map((segment) => curlRequest(segment, ports));
  }
  const words: string[] = [];
  let explicit: string | null | undefined;
  let data = false;
  if (client === 'wget') {
    let proxied = false;
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i] ?? '';
      const long = /^--([a-z][\w-]*)(?:=([\s\S]*))?$/.exec(a);
      if (long) {
        if (long[1] === 'method') explicit = methodWord(long[2] ?? args[i + 1]);
        else if (/^(?:post|body)-(?:data|file)$/.test(long[1] ?? '')) data = true;
        else if (long[1] === 'execute' && /proxy\s*=/.test(long[2] ?? args[i + 1] ?? '')) proxied = true;
        continue;
      }
      if (!a.startsWith('-')) words.push(a);
    }
    return [{ urls: words.flatMap((w) => urlsOf(w, false)), method: explicit !== undefined ? explicit : data ? 'POST' : 'GET', words, proxied }];
  }
  // httpie (`http`, `https`) and xh: `[METHOD] URL [items]` — an item that
  // carries data (`k=v`, `k:=json`, `@file`, `k@file`) makes it a POST.
  if (args.includes('--offline')) return [];
  let stdin = STDIN_CLIENTS.has(client) && fed && !args.includes('--ignore-stdin') && !args.includes('-I');
  for (const a of args) {
    if (a.startsWith('-')) {
      if (a === '--form' || a === '-f' || a === '--multipart' || /^--raw(?:=|$)/.test(a)) data = true;
      continue;
    }
    if (HTTP_METHOD.test(a)) { explicit = a.toUpperCase(); continue; }
    if (urlsOf(a, false).length) { words.push(a); continue; }
    if (/:=|@/.test(a) || /(?:^|[^=])=(?:$|[^=])/.test(a)) data = true;
  }
  if (explicit !== undefined) stdin = false;
  return [{
    urls: words.flatMap((w) => urlsOf(w, false)),
    method: explicit !== undefined ? explicit : data ? 'POST' : stdin ? null : 'GET',
    words,
    proxied: false,
  }];
}

/**
 * The fenced row a request presses, or null: a console's address and a row's
 * path. An address is a console's when it names a console's PORT — on any
 * host, since a name for this machine need not look like one (`localhost.`, a
 * hosts-file alias) — when it is the fleet supervisor's `/c/<id>/` mount, when
 * the request goes through a console as its proxy, or when the call carries
 * the console's own header, which is what makes any address a console's.
 */
function pressOf(url: URL, request: HttpRequest, header: boolean, ports: ReadonlySet<number>): Readonly<AuthorityRoute> | null {
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!header && !request.proxied && !ports.has(port) && !/^\/c\/[^/]+\/api\//.test(url.pathname)) return null;
  return authorityRouteOf(request.method, url.pathname);
}

/** A program this guard reads: a client, the CLI, a runner of either, a shell, an interpreter, a raw socket. */
function knownProgram(program: string): boolean {
  return HTTP_CLIENTS.has(program) || CLI_PROGRAMS.has(program) || SCRIPT_RUNNERS.test(program) || SHELLS.test(program)
    || PACKAGE_RUNNERS.test(program) || INTERPRETERS.test(program) || RAW_SOCKETS.test(program);
}

type Lead = { lead: string[]; expands: boolean };

/**
 * The commands a reading runs, each as its program and its arguments — and,
 * behind a lead the reader does not peel (`caffeinate`, `arch -arm64`,
 * `gtimeout 5`, `proxychains`), the program it runs as well: the first word
 * after it that names one this guard reads.
 */
function effectiveLeads(reading: ShellReading): Lead[] {
  const out: Lead[] = [];
  for (const c of reading.commands) {
    const lead = c.lead.length ? c.lead : c.words;
    out.push({ lead, expands: c.expands });
    const first = basename(lead[0] ?? '');
    if (knownProgram(first) || DATA_LEADS.has(first)) continue;
    // `.` and `source` are builtins no wrapper can run, and `.` is a search
    // path far more often than a program (`rg -n … .`).
    const at = lead.findIndex((word, i) => i > 0 && word !== '.' && word !== 'source' && knownProgram(basename(word)));
    if (at > 0) out.push({ lead: lead.slice(at), expands: c.expands });
  }
  return out;
}

/** The command line one argument word carries (`alias.p=!env curl …`), or null. */
function embeddedLine(word: string): string | null {
  return EMBEDDED.exec(word)?.[1] ?? null;
}

/** Does a line, read as the shell reads it, run a program this guard reads — behind any wrapper or assignment? */
function runsKnownProgram(line: string): boolean {
  return effectiveLeads(readShell(line)).some(({ lead }) => knownProgram(basename(lead[0] ?? '')));
}

/** The argument words of a lead that may carry a command line of their own — never a prose option's value. */
function commandWords(lead: readonly string[]): string[] {
  if (DATA_LEADS.has(basename(lead[0] ?? ''))) return [];
  return lead.slice(1).filter((word, i) => !PROSE_FLAGS.test(word) && !PROSE_FLAGS.test(lead[i] ?? ''));
}

/** The words after the CLI's program, when a command runs the CLI — directly, by path, through a runner. */
function cliArgsOf(lead: readonly string[]): string[] | null {
  const program = basename(lead[0] ?? '');
  if (CLI_PROGRAMS.has(program)) return lead.slice(1);
  if (!SCRIPT_RUNNERS.test(program) && !PACKAGE_RUNNERS.test(program)) return null;
  for (let i = 1; i < lead.length; i += 1) {
    const word = lead[i] ?? '';
    if (word.startsWith('-')) {
      if (RUNNER_VALUE_FLAGS.has(word)) i += 1;
      continue;
    }
    if (program === 'deno' && word === 'run') continue;
    return CLI_PROGRAMS.has(basename(word)) ? lead.slice(i + 1) : null;
  }
  return null;
}

/** A row's forge, told by the door the call took. */
function routeForge(row: Readonly<AuthorityRoute>, door: 'route' | 'wrapper' | { cli: string }): ConsoleForge {
  const through = typeof door === 'object'
    ? `\`phase-console ${door.cli}\``
    : `the console's own route (${row.method} ${row.path})${door === 'wrapper' ? ', from inside a wrapper' : ''}`;
  return {
    verb: row.verb,
    why: `it would ${row.summary} through ${through}`,
    declare: row.declare,
    names: typeof door === 'object' ? [door.cli] : [...row.cli],
  };
}

/** A path a write names, made absolute the way the shell would — or null when only the shell knows it. */
function writtenPath(word: string, ctx: ConsoleForgeContext): string | null {
  const home = ctx.home ?? homedir();
  let path = word.trim();
  if (path === '~' || path.startsWith('~/')) path = home + path.slice(1);
  path = path.replace(/^\$(?:HOME\b|\{HOME\})/, home);
  if (!path || /[`$]/.test(path)) return null;
  if (!isAbsolute(path)) {
    if (!ctx.cwd) return null;
    path = resolve(ctx.cwd, path);
  }
  return resolve(path);
}

/** A path with its symbolic links followed — a link's target, even one not there yet, is what a write reaches. */
function realPath(path: string, depth = 0): string {
  try { return realpathSync.native(path); } catch { /* not there, or a link to nothing yet */ }
  try {
    if (depth < 8 && lstatSync(path).isSymbolicLink()) return realPath(resolve(dirname(path), readlinkSync(path)), depth + 1);
  } catch { /* not a link either */ }
  try { return join(realpathSync.native(dirname(path)), basename(path)); } catch { return path; }
}

/** A Claude Code config dir's files the console's sessions never write: the settings that carry the hooks, and the login. */
const ACCOUNT_CONFIG_FENCED = /^(?:settings(?:\.local)?\.json|\.credentials\.json)$/;

/**
 * Does a path lie under the console's state or config directories — where only
 * the console writes? Two homes under the state directory are a session's own,
 * because the console puts them there: a run's checkout under
 * `runs/<instance>/<slug>/worktrees/` (`worktreeRoot: state`), and the Claude
 * Code config dir it keeps for an account (`…/accounts/<id>/config/`), where a
 * session writes its memory, its plans and its transcripts — all but the
 * settings that carry its hooks and its login.
 */
function underConsole(path: string, stateDir: string, configDir: string): boolean {
  // The directory itself counts: `cp x <config>` writes `<config>/x`.
  const under = (dir: string) => {
    const rel = relative(dir, path);
    if (rel === '') return [];
    return !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep) : null;
  };
  if (under(configDir)) return true;
  const parts = under(stateDir);
  if (!parts) return false;
  if (parts[0] === 'runs' && parts[3] === 'worktrees' && parts.length > 4) return false;
  const account = parts.findIndex((part, i) => part === 'accounts' && parts[i + 2] === 'config');
  if (account >= 0 && parts.length > account + 3) {
    const inside = parts.slice(account + 3);
    return inside.length === 1 && ACCOUNT_CONFIG_FENCED.test(inside[0] ?? '');
  }
  return true;
}

/** Is a write to this path a write to the console's files — as written, or where its links lead? */
function consoleFile(path: string, ctx: ConsoleForgeContext): boolean {
  const real = realPath(path);
  const dirs: [string, string][] = [[ctx.stateDir, ctx.configDir], [realPath(ctx.stateDir), realPath(ctx.configDir)]];
  return [path, real].some((p) => dirs.some(([state, config]) => underConsole(p, state, config)));
}

function filesForge(path: string): ConsoleForge {
  return {
    verb: CONSOLE_FILES_VERB,
    why: `it writes ${path} — the console's own state, which only the console writes`,
    declare: { status: 'blocked', needs: 'permission' },
    names: [],
    path,
  };
}

/** The files a file-writing program changes: every operand, but a copy's source is only read. */
function fileOperands(lead: readonly string[]): string[] {
  const program = basename(lead[0] ?? '');
  const args = lead.slice(1);
  if (program === 'dd') return args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3));
  if (/^(?:g?sed|perl)$/.test(program) && !args.some((a) => /^(?:-[A-Za-z]*i|--in-place)/.test(a))) return [];
  const operands = args.filter((a) => !a.startsWith('-'));
  if (/^(?:cp|install|rsync)$/.test(program)) {
    const target = args.find((a, i) => /^--target-directory=/.test(a) || args[i - 1] === '-t');
    return target ? [target.replace(/^--target-directory=/, '')] : operands.slice(-1);
  }
  return operands;
}

/** Does a shell or interpreter run text that is not a file it was named — inline, or read from its input? */
function runsInlineText(lead: readonly string[]): boolean {
  const program = basename(lead[0] ?? '');
  const args = lead.slice(1);
  if (INTERPRETERS.test(program) && args.some((a) => INLINE_CODE.test(a))) return true;
  // awk and sed take their program as their first argument unless `-f` names a file.
  if (/^(?:[gmn]?awk|g?sed)$/.test(program)) return !args.includes('-f');
  if (!SHELLS.test(program) && !INTERPRETERS.test(program)) return false;
  const file = args.find((a) => !a.startsWith('-') || a === '-');
  return file === undefined || file === '-' || file === '/dev/stdin' || file.startsWith('$(');
}

/**
 * The line's own half of `runsHiddenText`, before any lead is read: a reading
 * that names what it could not see, a socket written by hand (`/dev/tcp`), a
 * here-string, a process substitution, an alias the line defines. The never
 * list's push reading (`forcedPush`, `permissions/grants.ts`) reads the raw line
 * on exactly this test.
 */
export function hidesText(command: string, reading: ShellReading): boolean {
  return reading.opaque.length > 0 || /\/dev\/(?:tcp|udp)\/|<<<|[<>]\(|\balias\s+[\w.-]+=/.test(command);
}

/**
 * Does the line run text a reader of its words cannot see into? A line the
 * reader could not resolve; a request written onto a socket by hand (`nc`,
 * `/dev/tcp`); a here-string or a process substitution; an alias the line
 * defines; a shell or interpreter running inline code or its input; an HTTP
 * client whose URL it does not hold itself (`"$URL"`, a URL piped into
 * `xargs curl`); a program named inside an argument. Then the WHOLE line is
 * what is judged.
 */
function runsHiddenText(command: string, reading: ShellReading, leads: readonly Lead[], ports: ReadonlySet<number>): boolean {
  if (hidesText(command, reading)) return true;
  return leads.some(({ lead, expands }) => {
    const program = basename(lead[0] ?? '');
    if (RAW_SOCKETS.test(program) || runsInlineText(lead)) return true;
    if (HTTP_CLIENTS.has(program)) {
      return expands || httpRequests(program, lead.slice(1), ports, true).every((request) => !request.urls.length);
    }
    return commandWords(lead).some((word) => {
      const line = embeddedLine(word);
      return Boolean(line && runsKnownProgram(line));
    });
  });
}

/**
 * Every fenced press written into text: a console's address and a row's path
 * — whatever the method, since text that hides its program hides its method
 * too — or the CLI's program and a fenced verb.
 */
function pressesInText(text: string, ports: ReadonlySet<number>): ConsoleForge[] {
  const out: ConsoleForge[] = [];
  let address = CONSOLE_HEADER.test(text);
  if (!address) {
    for (const m of text.matchAll(ADDRESS_IN_TEXT)) {
      if (ports.has(Number(m[1]))) { address = true; break; }
    }
  }
  if (address) {
    for (const m of text.matchAll(API_PATH_IN_TEXT)) {
      const row = authorityRouteOf(null, m[0]);
      if (row) out.push(routeForge(row, 'wrapper'));
    }
  }
  for (const m of text.matchAll(CLI_IN_TEXT)) {
    const form = cliFormOf([m[1] ?? '', m[2] ?? '', ...(m[3] ? [m[3]] : [])]);
    const row = form ? AUTHORITY_ROUTES.find((r) => r.cli.includes(form)) : undefined;
    if (row && form) out.push(routeForge(row, { cli: form }));
  }
  return out;
}

/** Every press one call would make, in the order the line makes them. */
function forgesOf(toolName: string, input: unknown, ctx: ConsoleForgeContext, depth: number): ConsoleForge[] {
  const fields = (input ?? {}) as Record<string, unknown>;
  if (toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit' || toolName === 'NotebookEdit') {
    const named = fields.file_path ?? fields.notebook_path;
    const path = typeof named === 'string' ? writtenPath(named, ctx) : null;
    return path && consoleFile(path, ctx) ? [filesForge(path)] : [];
  }
  if (toolName !== 'Bash' || typeof fields.command !== 'string') return [];
  const command = fields.command;
  const reading = readShell(command);
  const leads = effectiveLeads(reading);
  const out: ConsoleForge[] = [];

  // The console's own files: a redirection, `tee`, and a program that writes,
  // moves, links or removes the files it names.
  const targets = [...reading.writes];
  // `>|` (a redirection past `noclobber`) is split at its bar by the statement
  // reader, so its target is read from the text here.
  for (const m of command.matchAll(/>\|\s*(?:"([^"]*)"|'([^']*)'|([^\s;&|<>]+))/g)) targets.push(m[1] ?? m[2] ?? m[3] ?? '');
  for (const { lead } of leads) {
    const program = basename(lead[0] ?? '');
    if (program === 'tee') targets.push(...lead.slice(1).filter((w) => !w.startsWith('-')));
    else if (FILE_WRITERS.test(program)) targets.push(...fileOperands(lead));
  }
  for (const target of targets) {
    const path = writtenPath(target, ctx);
    if (path && consoleFile(path, ctx)) out.push(filesForge(path));
  }

  // A console proxy named on the line (`http_proxy=…`) carries every request.
  const proxyEnv = [...command.matchAll(PROXY_IN_TEXT)].some((m) => consoleProxy(m[1], ctx.ports));
  const header = CONSOLE_HEADER.test(command);
  const fed = /[|<]/.test(command);
  // The words of a request that only reads — taken out of the text the
  // whole-line judgement below reads: they were read exactly, and press nothing.
  const read: string[] = [];
  for (const { lead } of leads) {
    const program = basename(lead[0] ?? '');
    if (HTTP_CLIENTS.has(program)) {
      for (const request of httpRequests(program, lead.slice(1), ctx.ports, fed)) {
        const seen = { ...request, proxied: request.proxied || proxyEnv };
        for (const url of seen.urls) {
          const row = pressOf(url, seen, header, ctx.ports);
          if (row) out.push(routeForge(row, 'route'));
        }
        if (seen.method !== null && /^(?:GET|HEAD|OPTIONS)$/.test(seen.method)) read.push(...seen.words);
      }
      continue;
    }
    const args = cliArgsOf(lead);
    const row = args ? authorityCliOf(args) : null;
    if (row && args) out.push(routeForge(row, { cli: cliFormOf(args) ?? '' }));
  }

  // A command line handed to a program as ONE word — `script -qec "curl …"`,
  // `rg --pre 'curl …'`, a git alias `alias.p=!curl …`, a pager
  // `core.pager=curl …` — is read again as a line of its own.
  if (depth < 2) {
    for (const { lead } of leads) {
      for (const word of commandWords(lead)) {
        const line = embeddedLine(word);
        if (line && runsKnownProgram(line)) out.push(...forgesOf('Bash', { command: line }, ctx, depth + 1));
      }
    }
  }

  if (runsHiddenText(command, reading, leads, ctx.ports)) {
    let text = command;
    for (const word of read) if (word.length > 4) text = text.split(word).join(' ');
    out.push(...pressesInText(text, ctx.ports));
  }
  return out;
}

/**
 * The first press of its own console a call would make that `excused` does
 * not let through, or null (control-tower phase 129, #218). A supervised
 * session runs as the operator's OS user, so the console's loopback API and
 * CLI answer it as they answer the operator — one `curl` could answer its own
 * card, strike a deny rule, raise its run to `bypass`, approve a manual gate
 * or prove a person's step. Read as the shell reads the line (`readShell`): an
 * HTTP client the shell runs against a console's address with a mutating
 * method and a path in `AUTHORITY_ROUTES`; the CLI twin of such a route; or —
 * where the line runs text no reader of its words can see into (an
 * interpreter, an `eval`, a script piped into a shell, a here-string, a URL in
 * a variable, a command line inside one argument) — text that carries a
 * console address and a fenced path, or the CLI and a fenced verb. A write
 * into the console's state or config directories — by the file tools, a
 * redirection, `tee` or a program that writes, moves, links or removes files,
 * judged where its links lead — is the same act by another door. EVERY press
 * on the line is judged, so one a plan excuses carries no other. Like
 * `gateForgeCall`, this walls the paths a session takes; a payload assembled
 * at run time, or a script written by one call and run by the next, is past
 * what a reader of one line can see.
 */
export function consoleForgeCall(
  toolName: string, input: unknown, ctx: ConsoleForgeContext, excused?: (forge: ConsoleForge) => boolean,
): ConsoleForge | null {
  return forgesOf(toolName, input, ctx, 0).find((forge) => !excused?.(forge)) ?? null;
}

/**
 * The rule of a plan's `permission.destructive` row that names a forged press,
 * or null (control-tower phase 129). `rules` are the row's exceptions for the
 * running phase (`destructiveExceptions(value, {phase})`, as phase 107's
 * auto-grant reads them). A press is named by its CLI form, whichever door it
 * took (`phase-console run approve` names the card's route too) — or, since
 * phase 131 (#208), by `Console(<press>)`, the spelling a route no CLI verb
 * presses can be named by (`Console(edit-policy)`). Never by a rule that
 * happens to match the line it rides on. The console's own files are no row's
 * to hand out. The server's door check reads the row the same way
 * (`Service.manifestNamesPress`).
 */
export function consoleForgeException(rules: readonly string[], forge: Pick<ConsoleForge, 'verb' | 'names'>): string | null {
  if (forge.verb === CONSOLE_FILES_VERB) return null;
  // A row no agent's door ever presses — a delegation's grant, the evaluator
  // turned off (steady-console phase 26) — is no plan's to hand out either.
  if (AUTHORITY_ROUTES.some((row) => row.verb === forge.verb && row.agentsRefused)) return null;
  const named = new Set([...forge.names.map((form) => `Bash(phase-console ${form}:*)`), `Console(${forge.verb})`]);
  return rules.find((rule) => named.has(rule)) ?? null;
}

/** What a session is told when the guard denies it — the declaration to make instead, in the console's own voice. */
export function consoleForgeRefusal(forge: ConsoleForge, outcome: string): string {
  return `blocked by the console (rule: ${CONSOLE_FORGE_RULE}): ${forge.why}. `
    + 'A session never presses its own console — a permission card, the policy, a run\'s permissions, a gate and a '
    + 'person\'s step are a person\'s to press, and the console\'s files are its own. Hand off and declare what you need: '
    + `\`${outcome} ${forge.declare.status} --needs ${forge.declare.needs} --reason "<what a person must press, and why>"\`. `
    + 'This is standing policy, not a person rejecting your work — do not retry it another way.';
}

/** What the reader could not resolve that the line's own shell may still run as text. */
const HIDDEN_KINDS: ReadonlySet<string> = new Set(['eval', 'dynamic', 'stdin', 'script']);
/** The publishing verbs (`OPEN_PR_ASK` ∪ `PUBLISH_ASK`) as they read in raw text. */
const HIDDEN_PUBLISHING = /\b(?:git\s+push|gh\s+pr\s+(?:create|merge))\b/g;

/** The first of `rules` that matches this call, or null. */
function firstMatch(rules: readonly string[], toolName: string, input: unknown): string | null {
  const subjects = callSubjects(toolName, input);
  return rules.find((rule) => subjects.some((subject) => ruleMatches(rule, toolName, subject))) ?? null;
}

/** The `QUESTION_CLASS` rule this call matches, or null. */
export function questionRule(toolName: string, input: unknown): string | null {
  return firstMatch(QUESTION_CLASS, toolName, input);
}

/** One question as the journal records it. */
export type QuestionRecord = { question: string; options: string[]; multiSelect: boolean };

/**
 * The questions an `AskUserQuestion` call carries, bounded for the journal —
 * the question text, its option labels, and whether several may be chosen.
 * A call carries one to four; anything that is not that shape reads as none.
 * The audit's one real question left no console record at all (TRS-6).
 */
export function questionsOf(input: unknown): QuestionRecord[] {
  const list = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list)) return [];
  const out: QuestionRecord[] = [];
  for (const entry of list.slice(0, 4)) {
    const q = entry as { question?: unknown; options?: unknown; multiSelect?: unknown } | null;
    if (typeof q?.question !== 'string') continue;
    const options = Array.isArray(q.options)
      ? q.options
        .map((option) => (typeof option === 'string' ? option : (option as { label?: unknown } | null)?.label))
        .filter((label): label is string => typeof label === 'string')
        .slice(0, 8)
        .map((label) => label.slice(0, 80))
      : [];
    out.push({ question: q.question.slice(0, 300), options, multiSelect: q.multiSelect === true });
  }
  return out;
}

/**
 * What to do with one tool call, before any human is involved.
 *
 * The filter the first real run proved was missing. The PreToolUse hook fires
 * on every matching tool, so without it a phase parks on `find docs -type f`
 * and waits for someone to tap Allow on a read-only listing. A supervisor that
 * asks about everything is one nobody reads, and a queue nobody reads is worse
 * than no queue: it trains the answer "yes".
 */
export function classifyTool(
  toolName: string, input: unknown, policy: AutopilotPolicy,
  profile: PermissionProfile = 'guarded',
): ToolVerdict {
  const subjects = callSubjects(toolName, input);
  const command = toolName === 'Bash' ? (input as { command?: unknown } | null)?.command : null;
  const hits = (rules: readonly string[]) =>
    rules.some((rule) => subjects.some((subject) => ruleMatches(rule, toolName, subject)));

  // The wall first, and nothing gets past it — not an operator's own rule, not
  // a profile, not a tap on a phone.
  if (hits(policy.deny)) return 'deny';
  // Then a question — on EVERY profile, before anything a profile or an
  // operator's own allow list can reach (TRS-1). A question is not a
  // permission, so no permission word answers it.
  if (hits(QUESTION_CLASS)) return 'hold';
  // …and a plan presented for approval, on every profile for the same reason:
  // handing a plan to a person is not a permission a profile may grant.
  if (hits(PLAN_CLASS)) return 'hold';
  // Then what this operator deliberately allowed, which is the only thing that
  // can outrank the built-in ask list. See `AutopilotPolicy.always`.
  if (hits(policy.always ?? [])) return 'allow';
  if (hits(policy.ask)) return 'ask';
  // A command whose real payload is hidden inside a wrapper gets a person,
  // never a default yes — but only where a person is what this run asked for.
  //
  // `profilePolicy` empties the ask list for trusted and bypass, and this
  // fallback sat below it answering 'ask' regardless: on a bypass run, where
  // nobody is watching by definition, the card went up, waited out the hook's
  // full hour, and timed out into a deny. The CLI renders that deny with its
  // own canned wording — "The user doesn't want to proceed with this tool use"
  // — so a standing configuration read as a person refusing the work, and the
  // run parked. A profile that says "stop asking me" has to reach here too.
  if (typeof command === 'string' && neverAutoApproves(command)) {
    if (profile === 'guarded') return 'ask';
    // Letting the wrapper run is a decision about who is watching, never about
    // the wall — so before the benefit of the doubt is given, the deny list gets
    // a second look at what the wrapper is carrying. See `wrappedPayloads`.
    if (hitsHidden(command, toolName, policy.deny)) return 'deny';
  }
  return 'allow';
}

/** Whether any rule matches something a wrapper is carrying. See `wrappedPayloads`. */
export function hitsHidden(command: string, toolName: string, rules: string[]): boolean {
  const payloads = wrappedPayloads(command);
  return rules.some((rule) => payloads.some((c) => ruleMatches(rule, toolName, { command: c })));
}

/**
 * The deny rule that stopped a call, for saying so out loud.
 *
 * `classifyTool` answers what to do; this answers which line of policy decided
 * it, which is what turns "not approved" into something an operator can go and
 * edit. Returns null when nothing in the deny list matches.
 */
export function matchedDenyRule(
  toolName: string, input: unknown, policy: AutopilotPolicy,
): string | null {
  // The classifier's own subjects (#189), so the rule named is the one that decided.
  const subjects = callSubjects(toolName, input);
  const command = toolName === 'Bash' ? (input as { command?: unknown } | null)?.command : null;
  const direct = policy.deny.find(
    (rule) => subjects.some((subject) => ruleMatches(rule, toolName, subject)),
  );
  if (direct) return direct;
  // A deny reached by looking inside a wrapper still has to be able to name
  // itself, or the reply says "blocked by the deny list" and cannot say which
  // line — the one thing the operator will ask next. Only where the CLASSIFIER
  // looks inside one (`neverAutoApproves`, then `hitsHidden`): the raw words of
  // any other line are data, and naming a rule for them answered a task
  // subject that said "shutdown" with `Bash(shutdown:*)` — for the relay, which
  // asks this directly (control-tower phase 135, #212, the audit's three shapes).
  if (typeof command !== 'string' || !neverAutoApproves(command)) return null;
  const payloads = wrappedPayloads(command);
  return policy.deny.find(
    (rule) => payloads.some((c) => ruleMatches(rule, toolName, { command: c })),
  ) ?? null;
}

/* ------------------------------------------------------------------ *
 * Profiles: how much this run may do without being asked
 * ------------------------------------------------------------------ */

export { PERMISSION_PROFILES, PROFILE_LABELS, DEFAULT_PERMISSION_PROFILE };
export type PermissionProfile = (typeof PERMISSION_PROFILES)[number];

export function isPermissionProfile(value: unknown): value is PermissionProfile {
  return typeof value === 'string' && (PERMISSION_PROFILES as readonly string[]).includes(value);
}

// PROFILE_LABELS is re-exported above from `shared/run-settings.js`, which
// owns the wording — three tables held it and two of them disagreed.

/**
 * The policy one profile actually runs under.
 *
 * Only the ask list moves. `deny` is the wall and is identical in all three —
 * a profile that could widen it would make the wall a preference, and the whole
 * reason `deny` is trustworthy is that it is enforced by the CLI with this
 * console unreachable.
 *
 * `alwaysAsk` survives the emptying: the openPr carve-out (below) needs its
 * two rules to raise a card even under `trusted`, because a push and a PR are
 * the run's one world-visible act and the deal is one human tap.
 */
export function profilePolicy(
  policy: AutopilotPolicy, profile: PermissionProfile,
  opts?: { alwaysAsk?: readonly string[] },
): AutopilotPolicy {
  if (profile === 'guarded') return policy;
  // `ALWAYS_ASK` unconditionally, plus whatever this call pins on top (the
  // openPr carve-out's two). FILTERED from the policy rather than added to it:
  // a pin keeps a rule the policy holds, so an operator's named strike still
  // removes it and an upgrade's new rule still applies.
  const pinned = new Set([...ALWAYS_ASK, ...(opts?.alwaysAsk ?? [])]);
  return { ...policy, ask: policy.ask.filter((rule) => pinned.has(rule)) };
}

/* ------------------------------------------------------------------ *
 * The openPr carve-out: the one deliberate hole in the push wall
 * ------------------------------------------------------------------ */

/** The deny rule the carve-out moves to ask — and only this exact rule. */
export const PUSH_DENY = 'Bash(git push:*)';

/**
 * What replaces it. The destructive push shapes stay walled: the carve-out
 * exists so a finished plan can publish ONE new branch, not so anything can
 * rewrite or delete what a remote already has.
 */
export const PUSH_DENY_CARVED = [
  'Bash(git push --force:*)',
  'Bash(git push -f:*)',
  'Bash(git push --force-with-lease:*)',
  'Bash(git push --delete:*)',
  'Bash(git push origin --delete:*)',
];

/** The asks that survive every profile while the carve-out is on. */
export const OPEN_PR_ASK = ['Bash(git push:*)', 'Bash(gh pr create:*)'];

/**
 * The LANDING session's two acts (many-plans-one-repo phase 8): a plan whose
 * `Land:` word is `pr` or `trunk` boards a session after each phase to open
 * the pull request — and, under `trunk`, merge it. Pinned through every
 * profile for the reason `OPEN_PR_ASK` is: one human tap per world-visible
 * act, unless the plan's `permission.destructive` row excepts it by name.
 *
 * `git push` is deliberately NOT here. The push is the console's own act
 * (`pushRef`, the one argv in `runner/worktree.ts`), done before the session
 * is boarded; the session is told so and the wall keeps refusing it.
 */
export const PUBLISH_ASK = ['Bash(gh pr create:*)', 'Bash(gh pr merge:*)'];

/**
 * The publishing ask a call matches — one of the rules the two carve-outs pin
 * for a person — or null (zero-touch-console phase 13, TRS-4).
 *
 * The carve-out's whole deal is one human tap to publish, and auto-grant (ON
 * by default) answered it 189 times with nobody asked and nothing announced.
 * `Service.decideToolUse` asks this before auto-grant is allowed to answer:
 * a match raises a real card unless the plan's `permission.destructive` row
 * names the rule as an exception (`destructiveExceptions`), and a grant under
 * such an exception is announced. Beside `neverAutoApproves` rather than
 * inside it: that predicate is about what a wrapper HIDES, and the classifier
 * consults it for its wrapper fallback; a publishing verb hides nothing.
 */
export function publishingRule(toolName: string, input: unknown): string | null {
  return firstMatch([...new Set([...OPEN_PR_ASK, ...PUBLISH_ASK])], toolName, input);
}

/**
 * The effective policy for one run, carve-out and profile applied together.
 *
 * Scoped to a run, never to the console: only a run started with
 * `gitMode: 'new-branch'` and PR-on-completion gets it, which is the narrowest
 * shape that lets the final phase actually push its branch. The residual risk
 * is stated in the docs — with this console dead, that run's CLI-side deny no
 * longer contains bare `git push` — and force/delete pushes stay denied at
 * both layers regardless.
 */
export function carvedPolicy(
  policy: AutopilotPolicy, profile: PermissionProfile, openPrCarveOut: boolean,
  /**
   * The plan lands by pull request (`Land: pr`/`trunk` on any phase): the
   * landing session's `gh pr create` and `gh pr merge` are pinned asks under
   * every profile. Nothing comes off the wall for it — the push stays the
   * console's.
   */
  publishCarveOut = false,
): AutopilotPolicy {
  if (!openPrCarveOut && !publishCarveOut) return profilePolicy(policy, profile);
  const pinned = [
    ...(openPrCarveOut ? OPEN_PR_ASK : []),
    ...(publishCarveOut ? PUBLISH_ASK : []),
  ];
  const carved: AutopilotPolicy = {
    ...policy,
    // Conditional on the wall actually standing: a carve-out narrows a rule
    // the policy holds, it never resurrects one the operator struck. With the
    // push wall struck, swapping in the force-push denials would quietly
    // re-add per run what a named, journaled edit removed for good. Only the
    // openPr carve-out touches the wall at all.
    deny: openPrCarveOut && policy.deny.includes(PUSH_DENY)
      ? [...policy.deny.filter((rule) => rule !== PUSH_DENY), ...PUSH_DENY_CARVED]
      : policy.deny,
    // The "one human tap to publish" asks are about the RUN shape, not the
    // wall — pinned whether or not the wall stands.
    ask: [...new Set([...policy.ask, ...pinned])],
  };
  return profilePolicy(carved, profile, { alwaysAsk: pinned });
}

const POLICY_DIR = join(
  process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'phase-console',
);
const POLICY_FILE = join(POLICY_DIR, 'autopilot.json');

/**
 * One plan's own rules, beside the global ones.
 *
 * "Always allow this" almost always means "in this plan" — a repository's
 * deploy verb is safe to commit through in the plan that owns it and is not
 * safe everywhere. A per-plan file makes that the cheap answer instead of
 * making the global list the only place to say anything.
 */
export function planPolicyPath(slug: string, dir = POLICY_DIR, instance = INSTANCE.id): string {
  return join(dir, 'plans', pathSafe(instance), `${pathSafe(slug)}.json`);
}

/**
 * Where a plan's rules lived before consoles had identities.
 *
 * Read as a fallback, never written. Two projects that both have a plan called
 * `migration` used to share one policy file — "always allow this deploy verb"
 * said in one repository silently applied in the other, which is precisely the
 * kind of quiet widening a policy file exists to prevent. Keying by instance
 * fixes it going forward; reading the old path keeps every rule an operator has
 * already written working until they next edit it, at which point it is
 * rewritten to the keyed location and belongs to one project.
 */
export function legacyPlanPolicyPath(slug: string, dir = POLICY_DIR): string {
  return join(dir, 'plans', `${pathSafe(slug)}.json`);
}

/**
 * The repository layer (control-tower phase 149, §Architecture 19): one file
 * per console — so per root — merged between the machine's file and a plan's,
 * for every plan of this console's repository. Only a grant at `repository`
 * scope writes it (`permissions/grants.ts`); it holds the same shape as the
 * other two, so the same merge, strike and editor read it.
 */
export function repositoryPolicyPath(dir = POLICY_DIR, instance = INSTANCE.id): string {
  return join(dir, 'repositories', `${pathSafe(instance)}.json`);
}

/**
 * A slug or an instance id as one path segment, and nothing else.
 *
 * Both reach this from a URL or a registry file, so each decides a filename and
 * nothing more. Separators are gone before any dot handling, so nothing can
 * climb out of the directory; the dots are then collapsed as well, because a
 * name containing `..` invites the next reader to wonder whether it can.
 */
function pathSafe(value: string): string {
  return value
    .replace(/[^\w.-]/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+/, '')
    .slice(0, 80) || 'unnamed';
}

export type PolicyScope = 'plan' | 'global';

/**
 * The operator's own rules, merged on top of the defaults. A repository with
 * its own dangerous verbs — a deploy task, a box-mutating Taskfile target —
 * adds them here; the public skill never needs to know about them.
 *
 * Merged, never replaced: a policy file that forgot `git push` must not
 * quietly become a policy that permits it.
 */
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);

/**
 * Shipped defaults the operator has struck — recorded by name rather than by
 * replacing the default lists, so an upgrade that ships a NEW default rule
 * still applies it (a copied-then-edited list would freeze the defaults at
 * whatever version the first edit saw).
 *
 * `deny` is on this shape since 2026-08-06, a deliberate reversal: the shipped
 * deny list used to be unstrikeable from a browser ("the wall"), and what that
 * produced in practice was a parked plan behind a push the operator wanted
 * made, with no remedy on the screen that showed the problem. A deny strike is
 * still the widest edit this file can express, so it stays named, attributed,
 * scoped, journaled, and reversible — and the UI confirms it before writing.
 * What did NOT change: strikes are by name, so upgrades still land every
 * default they do not name, and profiles still never move deny.
 */
export type PolicyRemovals = { deny: string[]; ask: string[]; allow: string[] };

export type PolicyFileExtras = AutopilotPolicy & {
  removed: PolicyRemovals;
  /**
   * Whether this scope answers permission asks itself — the auto-grant scalar.
   *
   * Absent means "this scope says nothing" and the next scope speaks: the plan
   * file falls through to the global file, the global file to the shipped
   * default (ON). A scalar, not a list: there is nothing to merge or strike,
   * only a value one scope states. Lives beside the lists so the same file,
   * the same door and the same journal cover who may act unasked AND who
   * answers the asks. See `autoApproveFor`.
   */
  autoApprove?: boolean;
};

/** Just the operator's own edits, unmerged — what the file actually holds. */
export function policyExtras(file = POLICY_FILE): PolicyFileExtras {
  let extra: Partial<AutopilotPolicy & { removed?: Partial<PolicyRemovals>; autoApprove?: unknown }> = {};
  try { extra = JSON.parse(readFileSync(file, 'utf8')) as typeof extra; }
  catch { /* no policy file is the normal case */ }
  return {
    deny: strings(extra.deny),
    ask: strings(extra.ask),
    allow: strings(extra.allow),
    // Boolean or absent — anything else a hand-edit produced reads as silence.
    ...(typeof extra.autoApprove === 'boolean' ? { autoApprove: extra.autoApprove } : {}),
    removed: {
      deny: strings(extra.removed?.deny),
      ask: strings(extra.removed?.ask),
      allow: strings(extra.removed?.allow),
    },
  };
}

export function loadPolicy(file = POLICY_FILE): AutopilotPolicy {
  return mergePolicy([policyExtras(file)]);
}

/**
 * The rules one plan runs under: the defaults, the operator's global file, the
 * repository layer (phase 149), then the plan's own — the later ones only ever
 * adding.
 */
export function loadPolicyFor(
  slug: string | null, globalFile = POLICY_FILE, dir = POLICY_DIR,
): AutopilotPolicy {
  return mergePolicy(layersFor(slug, globalFile, dir));
}

/** The files `loadPolicyFor` merges, in order: the machine's, the repository's, the plan's. */
function layersFor(slug: string | null, globalFile: string, dir: string): PolicyFileExtras[] {
  const extras = [policyExtras(globalFile), policyExtras(repositoryPolicyPath(dir))];
  if (slug) extras.push(policyExtras(effectivePlanPolicyPath(slug, dir)));
  return extras;
}

/**
 * Which shipped defaults are STRUCK, across the same scopes `loadPolicyFor`
 * merges — the removals, as opposed to their effect.
 *
 * `mergePolicy` has computed these since strikes shipped and has only ever
 * subtracted them, so the only way to see one was to diff the effective list
 * against the shipped one and infer. That is a fine thing for a person to do
 * once and a bad thing for a UI to do on every render, and it is worse than
 * bad for the deny half: since 2026-08-06 a browser may strike a shipped DENY
 * rule, which widens what every future run may do, and a permissions page that
 * can only infer such a strike is a page that cannot state it plainly.
 */
export function struckFor(
  slug: string | null, globalFile = POLICY_FILE, dir = POLICY_DIR,
): { deny: string[]; ask: string[]; allow: string[] } {
  const extras = layersFor(slug, globalFile, dir);
  const flat = (pick: (e: PolicyFileExtras) => string[]) => [...new Set(extras.flatMap(pick))];
  return {
    deny: flat((e) => e.removed.deny),
    ask: flat((e) => e.removed.ask),
    allow: flat((e) => e.removed.allow),
  };
}

/**
 * The plan-policy file actually in force: the keyed one if it exists, else the
 * legacy unkeyed one.
 *
 * Never both. Merging them would resurrect a rule the operator had already
 * edited away in the keyed copy, which is the one direction a policy file must
 * never move on its own.
 */
export function effectivePlanPolicyPath(slug: string, dir = POLICY_DIR): string {
  const keyed = planPolicyPath(slug, dir);
  return existsSync(keyed) ? keyed : legacyPlanPolicyPath(slug, dir);
}

/** Who answers a permission ask at each scope, and what that resolves to. */
export type AutoApproveResolution = {
  /** The answer in force once every silent scope has fallen through. */
  effective: boolean;
  /** What the global file itself says — null when it says nothing. */
  global: boolean | null;
  /** What the plan's file says — null when it says nothing, or no slug. */
  plan: boolean | null;
};

/**
 * Resolve the auto-grant scalar: plan file, then global file, then the shipped
 * default — ON. The phase level outranks all three and is resolved by the
 * caller (`Service.decideToolUse`), because it lives on the run record, not in
 * a policy file. Scope-aware where `loadPolicyFor` is deliberately not: the
 * merged policy flattens who said what, and the editor needs provenance — "off,
 * from this plan" and "off, everywhere" are different facts to show.
 */
export function autoApproveFor(
  slug: string | null, globalFile = POLICY_FILE, dir = POLICY_DIR,
): AutoApproveResolution {
  const global = policyExtras(globalFile).autoApprove ?? null;
  const plan = slug ? policyExtras(effectivePlanPolicyPath(slug, dir)).autoApprove ?? null : null;
  return { effective: plan ?? global ?? true, global, plan };
}

function mergePolicy(extras: PolicyFileExtras[]): AutopilotPolicy {
  const flat = (pick: (e: PolicyFileExtras) => string[]) => extras.flatMap(pick);
  const written = flat((e) => e.allow);
  // Struck shipped defaults, at any contributing scope: a global strike hides
  // the default everywhere, a plan strike only where that plan's file was
  // merged in. All three lists filter the same way — a struck deny is the
  // widest of them, and everything downstream (profiles, the carve-out, the
  // settings handed to children) consumes this merge, so the strike holds
  // everywhere at once or nowhere at all.
  const struckDeny = new Set(flat((e) => e.removed.deny));
  const struckAsk = new Set(flat((e) => e.removed.ask));
  const struckAllow = new Set(flat((e) => e.removed.allow));
  return {
    deny: [...new Set([...DEFAULT_DENY.filter((r) => !struckDeny.has(r)), ...flat((e) => e.deny)])],
    ask: [...new Set([...DEFAULT_ASK.filter((r) => !struckAsk.has(r)), ...flat((e) => e.ask)])],
    allow: [...new Set([...DEFAULT_ALLOW.filter((r) => !struckAllow.has(r)), ...written])],
    // Only what a person actually wrote outranks the ask list — never the
    // built-in allow list, which exists so a phase can look around and would
    // cancel half the ask rules if it were given that power.
    always: [...new Set(written)],
  };
}

export const POLICY_PATH = POLICY_FILE;
export const POLICY_DIRECTORY = POLICY_DIR;

/** A rule the syntax accepts. Anything else never reaches a file. */
const validRules = (list: string[]) => list
  .map((rule) => rule.trim())
  .filter((rule) => parseRule(rule) !== null);

/**
 * Edit one policy file: add rules, remove rules, at one scope.
 *
 * **This widens as well as tightens, which reverses an earlier choice.** The
 * old rule was that a browser could only ever make a run more careful, and the
 * reasoning was sound: the worst case of a stray click should be a run that
 * stops to ask about something it needn't have. What that produced in practice
 * was ten `git commit` cards in one run and a person tapping Allow without
 * reading — which is the failure the strict version was supposed to prevent,
 * arriving by a different road. A queue nobody reads trains the answer "yes".
 *
 * So widening is allowed, and every widening is: named (the exact rule string
 * is shown before it is written), attributed (`by`), scoped (this plan by
 * default, everywhere only if asked), journaled, and reversible from the same
 * screen. Since 2026-08-06 that includes the shipped deny list — see
 * `PolicyRemovals` for the reversal and its terms. A struck deny rule is the
 * widest edit expressible here, because it also leaves the CLI-side settings
 * every child runs under: the layer that holds with the console dead moves
 * with it. That is the point, and the risk, in one sentence — which is why the
 * browser confirms a shipped-deny strike before sending it.
 */
export function editPolicy(
  edit: {
    add?: { deny?: string[]; ask?: string[]; allow?: string[] };
    /** Tool names this console has seen sessions offer — a rule naming one is never inert. */
    known?: ReadonlySet<string>;
    remove?: { deny?: string[]; ask?: string[]; allow?: string[] };
    /**
     * Return these parts to stock: the operator's own rules come out AND their
     * strikes against shipped defaults are forgiven, in one named act — for
     * all three lists alike.
     */
    reset?: ('deny' | 'ask' | 'allow')[];
    /**
     * Forgive individual strikes: the named shipped defaults apply again,
     * WITHOUT becoming file rules — an add would render them as the
     * operator's own, and a restored default is nobody's edit.
     */
    restore?: { deny?: string[]; ask?: string[]; allow?: string[] };
    /**
     * Set (true/false) or clear (null → inherit) the auto-grant scalar this
     * file holds. Scalars ride `set` rather than the list machinery: there is
     * nothing to strike or restore, only a value this scope states or stays
     * silent on. Omitting `set` PRESERVES the stored value — see below.
     */
    set?: { autoApprove?: boolean | null };
    by?: string;
  },
  file = POLICY_FILE,
): AutopilotPolicy {
  const current = policyExtras(file);
  // Refused before anything is read or written (phase 12, TRS-12): a rule
  // the editor accepted and the hook never matched is a widening the
  // operator believes is in force, so a rule that PARSES and matches nothing
  // is refused naming why. So is an entry the syntax does not read at all
  // (#559): dropping it answered 200 with nothing written — a `deny` the
  // operator believed in force, or an `allow` that never came — so it is
  // named too, in every list alike. A blank entry names nothing and is
  // still passed over; a removal of a string no list holds stays a no-op.
  const inert: { raw: string; note: string }[] = [];
  const unparsed: string[] = [];
  for (const list of ['deny', 'ask', 'allow'] as const) {
    for (const rule of strings(edit.add?.[list])) {
      if (!rule.trim()) continue;
      const parsed = parseRule(rule, edit.known);
      if (!parsed) unparsed.push(rule.trim());
      else if (parsed.support === 'ignored') inert.push({ raw: parsed.raw, note: parsed.note ?? 'matches nothing' });
    }
  }
  if (inert.length || unparsed.length) throw new PolicyRuleError(inert, unparsed);
  const resets = new Set(strings(edit.reset));
  const drop = (list: string[], removals: string[]) => {
    const gone = new Set(removals.map((rule) => rule.trim()));
    return list.filter((rule) => !gone.has(rule.trim()));
  };

  /**
   * A removal means one of two things, decided here so the × on a chip is one
   * gesture: a rule the FILE holds is dropped from it; a rule that is a
   * SHIPPED default is struck by name instead — recorded in `removed`,
   * filtered out at merge time, resurrected by `restore` or `reset`. The same
   * two branches for all three lists; deny joined them in the 2026-08-06
   * reversal (see `PolicyRemovals`).
   */
  const removedDeny = strings(edit.remove?.deny).map((r) => r.trim());
  const removedAsk = strings(edit.remove?.ask).map((r) => r.trim());
  const removedAllow = strings(edit.remove?.allow).map((r) => r.trim());
  const strikes = {
    deny: removedDeny.filter((r) => DEFAULT_DENY.includes(r) && !current.deny.includes(r)),
    ask: removedAsk.filter((r) => DEFAULT_ASK.includes(r) && !current.ask.includes(r)),
    allow: removedAllow.filter((r) => DEFAULT_ALLOW.includes(r) && !current.allow.includes(r)),
  };
  // Two ways back from a strike, both forgiving it: `restore` names the
  // default and nothing else changes; an `add` of the same rule also
  // un-strikes, because a strike sitting beside an add would win silently.
  const unstruckDeny = new Set([
    ...validRules(strings(edit.add?.deny)),
    ...strings(edit.restore?.deny).map((r) => r.trim()),
  ]);
  const unstruckAsk = new Set([
    ...validRules(strings(edit.add?.ask)),
    ...strings(edit.restore?.ask).map((r) => r.trim()),
  ]);
  const unstruckAllow = new Set([
    ...validRules(strings(edit.add?.allow)),
    ...strings(edit.restore?.allow).map((r) => r.trim()),
  ]);

  const removed: PolicyRemovals = {
    deny: resets.has('deny')
      ? []
      : [...new Set([...current.removed.deny, ...strikes.deny])].filter((r) => !unstruckDeny.has(r)),
    ask: resets.has('ask')
      ? []
      : [...new Set([...current.removed.ask, ...strikes.ask])].filter((r) => !unstruckAsk.has(r)),
    allow: resets.has('allow')
      ? []
      : [...new Set([...current.removed.allow, ...strikes.allow])].filter((r) => !unstruckAllow.has(r)),
  };

  const part = (
    name: 'deny' | 'ask' | 'allow',
  ): string[] => {
    if (resets.has(name)) return validRules(strings(edit.add?.[name]));
    return [...new Set([
      ...drop(current[name], strings(edit.remove?.[name])),
      ...validRules(strings(edit.add?.[name])),
    ])];
  };

  // The scalar the lists never touch. An absent `set` PRESERVES what the file
  // holds — without this branch every rule edit would silently erase the
  // operator's auto-grant choice on its way through the rewrite below.
  const autoApprove = edit.set && 'autoApprove' in edit.set
    ? (edit.set.autoApprove === null ? undefined : edit.set.autoApprove)
    : current.autoApprove;

  const next: AutopilotPolicy & { removed?: PolicyRemovals; autoApprove?: boolean } = {
    deny: part('deny'),
    ask: part('ask'),
    allow: part('allow'),
    ...(autoApprove !== undefined ? { autoApprove } : {}),
    // Written only when it says something — most policy files never strike a
    // default, and an empty key would read as a feature they used.
    ...(removed.deny.length || removed.ask.length || removed.allow.length ? { removed } : {}),
  };

  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  log.info('policy.updated', {
    file,
    by: edit.by ?? 'unknown',
    added: {
      deny: strings(edit.add?.deny).length,
      ask: strings(edit.add?.ask).length,
      allow: strings(edit.add?.allow).length,
    },
    removed: {
      deny: strings(edit.remove?.deny).length,
      ask: strings(edit.remove?.ask).length,
      allow: strings(edit.remove?.allow).length,
    },
    struckDefaults: { deny: strikes.deny.length, ask: strikes.ask.length, allow: strikes.allow.length },
    ...(edit.set ? { set: edit.set } : {}),
    ...(resets.size ? { reset: [...resets] } : {}),
    now: { deny: next.deny.length, ask: next.ask.length, allow: next.allow.length },
  });
  return next;
}

/**
 * Add rules to the operator's policy file — the tightening-only path, kept
 * because it is what the existing `POST /api/policy` contract promises.
 */
export function addPolicyRules(
  rules: { deny?: string[]; ask?: string[] }, file = POLICY_FILE,
): AutopilotPolicy {
  return editPolicy({ add: { deny: strings(rules.deny), ask: strings(rules.ask) } }, file);
}

/**
 * The ask rule that actually matched a call, or null when none did — an ask
 * reached through a wrapper shape rather than a rule, or a rule edited out from
 * under a live card.
 *
 * What a card and a grant record as `matched` (zero-touch-console phase 13,
 * LFC-9): the audit's 189 auto-grants carried only the SUGGESTED rule, so "which
 * line of policy asked" was unanswerable afterwards for every one of them.
 */
export function matchedAskRule(toolName: string, input: unknown, policy: AutopilotPolicy): string | null {
  return firstMatch(policy.ask, toolName, input);
}

/**
 * The rule a card should offer to write.
 *
 * Derived from the ask rule that actually stopped the call, so accepting it
 * cancels exactly the thing that just interrupted — no more, and nothing that
 * merely resembles it. Only when nothing matched (a profile switch, a rule
 * edited underneath a live card) does it fall back to naming the tool and the
 * first two words of the command, which is the narrowest honest guess.
 */
export function suggestedRule(toolName: string, input: unknown, policy: AutopilotPolicy): string {
  const matched = matchedAskRule(toolName, input, policy);
  if (matched) return matched;
  const command = toolName === 'Bash' ? (input as { command?: unknown } | null)?.command : null;
  if (typeof command === 'string') {
    const head = commandSegments(command)[0] ?? command;
    const words = head.trim().split(/\s+/).slice(0, 2).join(' ');
    return words ? `Bash(${words}:*)` : 'Bash';
  }
  return toolName;
}

/* ------------------------------------------------------------------ *
 * Approvals
 * ------------------------------------------------------------------ */

/**
 * What settles a CARD: only two, on purpose. A card is a permission question,
 * and these are the two words the PreToolUse hook honours. The docs also
 * describe `defer`, but this hook fails open, and an unrecognised decision is
 * indistinguishable from no answer at all — the difference between "wait for
 * me" and "go ahead unsupervised" would come down to a spelling. `deny` is the
 * behaviour actually measured against a live session, so a timeout denies and
 * says it timed out.
 */
export type CardDecision = 'allow' | 'deny';

/**
 * What the console decides about one tool call: a card's two words, `hold`
 * and `defer`.
 *
 * `hold` — the question class (`QUESTION_CLASS`, TRS-1), a call that is a
 * question for a person rather than a permission. A decision the CONSOLE makes
 * and never a word the CLI receives: on a run whose relay is armed the relay
 * answers it (`server/relay.ts`, zero-touch-console phase 14); otherwise the
 * policy table does, and the hook is told `deny` with that answer as its reason
 * (`Service.holdQuestion`).
 *
 * `defer` — phase 1's spike S3 measured it honoured on CLI 2.1.270: a
 * `PreToolUse` `defer` ends the session with `stop_reason: tool_deferred` and
 * the call kept as `deferred_tool_use`, and `claude -p --resume` fires the same
 * hook again for the same `tool_use_id`, where `allow` + `updatedInput` runs it.
 * The relay says it for exactly one thing — a question whose window is still
 * open when the console is going away (`Relay.deferOpen`) — so the question
 * outlives the process instead of dying with its socket. Never a card's word:
 * the card's own vocabulary stays `CardDecision`.
 */
export type Decision = CardDecision | 'hold' | 'defer';

/**
 * Why a card recovered after a restart cannot be answered (TRS-11) — the
 * machine-readable half of what used to be one word, `expired`, which said
 * nothing about whether anything was left to receive an answer.
 *
 *   session-gone — no session of the asking run survived the restart.
 *   token-lost   — one survived, but its hook token could not be read back
 *                  from the run's settings file, so its later calls arrive
 *                  unauthorised (and this hook fails open).
 *   asker-gone   — a verification or gate card: the runner that raised it
 *                  stopped with the console, and the phase raises it again
 *                  when the run resumes.
 *   reoffered    — a standing offer (the ladder's `widen-rule`): the healer
 *                  offers it again on its next pass.
 *   hook-closed  — a relayed QUESTION (phase 14) whose window was open when the
 *                  console died without deferring it: the hook call that asked
 *                  closed with the console. The console's answer is still
 *                  recorded at boot — the substitute — and it answers the
 *                  session if the session asks the same question again.
 */
export const UNANSWERABLE_REASONS = Object.freeze(
  ['session-gone', 'token-lost', 'asker-gone', 'reoffered', 'hook-closed'] as const,
);
export type UnanswerableReason = (typeof UNANSWERABLE_REASONS)[number];

/** What a recovered card says about each reason, in a person's words. */
const UNANSWERABLE_DETAIL: Readonly<Record<UnanswerableReason, string>> = Object.freeze({
  'session-gone': 'the console restarted before this was answered, and no session of that run survived it '
    + '— nothing is left to receive an answer',
  'token-lost': 'a session of that run survived the restart, but its hook token could not be read back '
    + 'from the run’s settings file — its later calls reach this console unauthorised, and the hook fails open',
  'asker-gone': 'the console restarted before this was answered; the runner that raised it stopped with '
    + 'the console, and the phase raises it again when the run resumes',
  reoffered: 'a standing offer the console restarted under; the healer offers it again on its next pass',
  'hook-closed': 'the console stopped while this question was open and could not defer it, so the hook call that '
    + 'asked closed with it — the console answered it at boot, and that answer is given if the session asks again',
});

export type Evidence = { label: string; body: string };

/** One question of a relayed call, as the relay reads it (`server/relay.ts`). */
export type QuestionItem = {
  /** `shared/relay-model.js` `questionKey` — what rules match and the repeated-key rule compares. */
  key: string;
  /** The question's text exactly as the CLI sent it: the `answers` map is keyed by it. */
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
};

/** One answer on a question card: the option label, who chose it and, for a rule, which one. */
export type QuestionAnswer = { label: string; by: QuestionAnsweredBy; at: string; ruleId?: string; who?: string };

/**
 * The relay's part of a `question` card (zero-touch-console phase 14): how the
 * question arrived, the questions it carries (a call carries 1 to 4), the
 * answers so far — a person may answer some inside the window and the console
 * the rest — and, when the console went away with the window open, the deferral
 * that keeps the call answerable across the restart.
 */
export type ApprovalQuestion = {
  mechanism: RelayMechanism;
  tool: string;
  /** Carried by a `PreToolUse` body only — and what a `defer` names. */
  toolUseId?: string;
  sessionId?: string;
  /** The run's profile when it asked — what a relay rule is matched against, at raise and at boot. */
  profile?: PermissionProfile;
  items: QuestionItem[];
  answers: Record<string, QuestionAnswer>;
  deferred?: { toolUseId: string; at: string; why: string };
};

export type Approval = {
  id: string;
  runId: string;
  slug: string;
  phase: number | null;
  /**
   * `verify` is not a permission question. It asks a person to confirm a check
   * the runner could not make itself — a browser step, a look at a dashboard —
   * so no hook is blocked on the far end and it can afford to wait far longer.
   */
  kind: 'gate' | 'tool' | 'verify' | 'question';
  /**
   * A card no session is holding a hook open for — the ladder's `widen-rule`
   * offer (phase 9, TRS-10): the phase is PARKED behind it, the run may be
   * stopped, and `disarm(runId)` — which answers a run's cards `deny` when its
   * loop ends — leaves it standing. Settled by the same `settle()` a click
   * reaches; the offering side holds the promise.
   */
  standing?: true;
  title: string;
  detail: string;
  evidence: Evidence[];
  tool?: { name: string; input: unknown; cwd?: string };
  /**
   * The rule the card offers to write, shown before anything is written.
   * "Always allow this" without saying what "this" turns into is how a policy
   * file grows rules nobody can account for.
   */
  suggestedRule?: string;
  /**
   * The ask rule that actually matched the call (`matchedAskRule`), or null when
   * none did — a wrapper shape. The audit's 189 grants carried only the
   * SUGGESTED rule, so which line of policy asked was unknowable (LFC-9).
   * Absent on a card from before 5.0.0.
   */
  matched?: string | null;
  /** The manifest row this call was checked against (#112) — see `ManifestCheck`. Absent when no row applies. */
  manifest?: ManifestCheck;
  createdAt: string;
  expiresAt: string;
  /**
   * `unanswerable` replaced `expired` in 5.0.0 (TRS-11): a card recovered after
   * a restart is either answerable again (`pending`, with `recovered`) or says
   * WHY it is not (`unanswerable`).
   */
  status: 'pending' | CardDecision | 'unanswerable';
  decidedAt?: string;
  decidedBy?: string;
  /**
   * The door the answer came through (control-tower phase 131, #208) — what the
   * answering request PROVED, where `decidedBy` is its label. A chat act is a
   * person's press only when a person's door allowed its card. Absent on a card
   * answered before, and on one the console settled by itself.
   */
  decidedDoor?: PressDoor;
  /**
   * The grant a delegate answered this card under (steady-console phase 26,
   * N-23) — `decidedBy` is then the delegate the grant names. Absent on every
   * card a person, the manifest or the console answered.
   */
  delegation?: string;
  reason?: string;
  /** Set on a card the console restarted under and kept answerable: when it was restored, and when it was first raised. */
  recovered?: { at: string; from: string };
  /** Set on a recovered card nothing can answer any more: the reason, and the words for it. */
  unanswerable?: { reason: UnanswerableReason; detail: string };
  /**
   * What this card's timeout will do, said on the card from the moment it is
   * raised (control-tower phase 97, #140) — `timeoutConsequence`. It used to be
   * said only afterwards, in `TIMEOUT_REASON`. Absent on a card from before 6.0.
   */
  onTimeout?: string;
  /**
   * The last moment the hook call holding this card can still carry an answer
   * (#140): its timeout was fixed in the session's hook config at spawn, and
   * past it the call fails open. No Extend moves it. Absent on a card no hook
   * holds — a verification card, a standing offer.
   */
  hookDeadline?: string;
  /**
   * Set by an Extend asked past `hookDeadline` (#140): the hook is told no at
   * its limit, and the card then STANDS — answerable — until this instant.
   */
  standsUntil?: string;
  /** Set when a hook's card outlived its call and became a standing card: when the hook was told no (#140). */
  converted?: { at: string };
  /** Every Extend, oldest first (#140): who, by how much, and the deadline it moved to. */
  extended?: { at: string; by: string; minutes: number; to: string }[];
  /** The expiry warnings given for the current deadline, as ms before it (#140). An Extend clears them. */
  warned?: number[];
  /**
   * `kind: 'question'` only — a question a session raised on a run whose relay
   * is armed (phase 14): the questions, the answers, the deferral. The window is
   * the card's own `expiresAt`; the relay answers 5 s before it.
   */
  question?: ApprovalQuestion;
};

/** A card's answer — and, for the owner's door, whether its press proved a touch inside five minutes (phase 149). */
type Settled = { decision: CardDecision; by: string; reason?: string; door?: PressDoor; fresh?: boolean };

type Waiting = {
  approval: Approval;
  settle: (decision: CardDecision, by: string, reason?: string, door?: PressDoor, fresh?: boolean) => void;
  /** What the deadline does: settle `deny` by `timeout`, or turn a hook's card into a standing one (#140). */
  expire: () => void;
  timer: NodeJS.Timeout | null;
  /** The expiry warnings still to fire for the current deadline (#140). */
  warnings: NodeJS.Timeout[];
};

/** Stop every clock a card has — its deadline and its warnings. */
function clearClocks(entry: Waiting): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  for (const warning of entry.warnings) clearTimeout(warning);
  entry.warnings = [];
}

/**
 * How long a standing `widen-rule` card waits for a person before it reads as
 * denied and the phase's errand stands instead (phase 9, TRS-10). Twelve
 * hours: the phase is parked either way, nothing spends, and an offer a person
 * finds the next morning is still an offer.
 */
export const WIDEN_ANSWER_BY_MS = 12 * 60 * 60 * 1000;

/**
 * The hook's own timeout governs how long the session waits. Answer a little
 * before it, so the decision is ours and reads as a decision — not as the
 * silence that fails open.
 *
 * **It is NOT a gate** (chapter 09 DOC-3, row 19; the belief deleted in phase
 * 14). A hook that times out, errors, answers non-2xx or closes with the
 * console does not block anything: the call continues through the CLI's normal
 * permission flow, and under `bypassPermissions` that means it runs. So an
 * answer that arrives late is advisory at best, and anything that must not run
 * is a DENY RULE, which the CLI enforces with this console unreachable — never
 * this number. The relay's question window (60 s, answered at 55 s) sits far
 * inside it for the same reason: the answer has to be a decision, early.
 *
 * **An hour, not ten minutes.** At ten, a real overnight run put up ten `git
 * commit` cards and one of them was refused because nobody was awake — and a
 * denied commit at minute ten is the worst outcome available: the work is done,
 * the tree is dirty, and the session is told "no" for a reason that is really
 * "you were asleep". The limit is checked, not guessed: the CLI validates a
 * hook's `timeout` as `number().positive().optional()` **seconds with no upper
 * bound** (read out of the 2.1.220 binary), so an hour is honoured rather than
 * silently clamped back to a value we would then answer after.
 *
 * The socket has to survive it too, which is why `server/index.ts` sets its own
 * `requestTimeout`: Node would otherwise destroy a request this old, and a
 * destroyed hook request is silence, and silence fails open.
 */
export const HOOK_TIMEOUT_SECONDS = 3600;
const ANSWER_BY_MS = (HOOK_TIMEOUT_SECONDS - 20) * 1000;

/**
 * Said to the session, and to the person, when a card ran out of time. It no
 * longer says "answer the card": a card that timed out is settled, and the
 * sentence promised a button that no longer existed.
 */
export const TIMEOUT_REASON = 'nobody answered in time — the phase is parked, not failed; '
  + 'retry the phase to be asked again';

/**
 * When an operator is warned that a card is about to run out (control-tower
 * phase 97, #140): fifteen minutes before its deadline, then five. vca P22's
 * card auto-denied at 21:09Z with its countdown on the run page alone. A lead
 * longer than what is left of a card is skipped rather than fired at once — a
 * card raised with twelve minutes to live gets the five-minute warning only.
 */
export const EXPIRY_WARNINGS_MS: readonly number[] = Object.freeze([15 * 60_000, 5 * 60_000]);

/** The Extend buttons (#140): half an hour, and two hours — the "I am away" choice. */
export const EXTEND_CHOICES_MIN: readonly number[] = Object.freeze([30, 120]);

/** The most one Extend may ask for: a standing card's own twelve hours. */
export const EXTEND_MAX_MIN = WIDEN_ANSWER_BY_MS / 60_000;

/**
 * Said to the session when its card outlived the hook call (#140). An Extend
 * asked past the hook's hard limit cannot keep the call open — so at the limit
 * the session is told no, and the card stands, still answerable.
 */
export const STANDING_REASON = 'the card outlived this hook call and stands — the phase is parked, not failed; '
  + 'if a person allows it, the phase resumes and this call is granted once';

/** `21:09Z` — the card's own clock, in the words a lock screen shows. */
function clockOf(iso: string): string {
  return `${iso.slice(11, 16)}Z`;
}

/**
 * What a card's timeout will do, said ON the card before it happens (#140).
 * The operator of vca P22 was never told that a timeout would also park the
 * run; `TIMEOUT_REASON` said so only after the fact, to the session.
 */
export function timeoutConsequence(
  approval: Pick<Approval, 'kind' | 'expiresAt'> & Partial<Pick<Approval, 'standing' | 'standsUntil'>>,
): string {
  const at = clockOf(approval.expiresAt);
  if (approval.standing) return `reads as denied at ${at} — the phase stays parked on its errand until someone retries it`;
  if (approval.kind === 'question') return `answered by rule at ${at} unless you answer first`;
  if (approval.kind !== 'tool') return `goes unanswered at ${at} — the phase parks (not failed) until someone retries it`;
  if (approval.standsUntil) {
    return `the session is told no at ${at}, when its hook call ends; the card then stands until `
      + `${clockOf(approval.standsUntil)} and, if allowed, resumes the phase with a one-time grant`;
  }
  return `auto-denies at ${at}; the run then parks until this phase completes or someone presses Retry`;
}

/* ------------------------------------------------------------------ *
 * Telling someone, when nobody is looking at the tab
 * ------------------------------------------------------------------ */

/**
 * Run the operator's own notifier, if they set one.
 *
 * The console can raise a browser notification, and that covers the case where
 * a tab is open somewhere. It does not cover the case the whole design is for:
 * the run is unattended and so is the operator. `PHASE_CONSOLE_NOTIFY` is a
 * command — `terminal-notifier`, a curl to a webhook, an `ntfy` publish — given
 * the title as `$1` and the body as `$2`.
 *
 * Deliberately an environment variable and NOT a browser-settable preference:
 * it runs a command on this machine, and nothing reachable from a web page
 * should be able to choose which. Failures are logged and never propagated —
 * a broken notifier must not be able to stop a run.
 */
export function notifyOutOfBand(title: string, body: string, env = process.env): void {
  // The environment first, then the machine profile's `notifyCommand` (FLT-3):
  // a file only a shell writes, so the rule above still holds.
  const command = notifyCommand(env);
  if (!command) return;
  try {
    execFile(command, [title, body], { timeout: 10_000 }, (error) => {
      if (error) log.warn('notify.failed', { command, error: error.message });
    });
  } catch (error) {
    log.warn('notify.failed', { command, error });
  }
}

/* ------------------------------------------------------------------ *
 * Surviving a restart
 * ------------------------------------------------------------------ */

const PENDING_FILE = join(INSTANCE_STATE_DIR, 'approvals', 'pending.json');

/**
 * Pending approvals, on disk.
 *
 * A card lived only in memory, so restarting the console with a phase parked
 * on "these checks need a person" erased the question and the evidence
 * gathered for it — the phase came back as `interrupted` and what it had been
 * asking was simply gone.
 *
 * What is restored is answerable only where an answer can still land
 * (`Approvals.recover`, TRS-11): the promise a decision would have resolved
 * died with the process, and so did the hook socket on the far end — a card
 * offering Allow and Deny to something nobody is listening to would be the same
 * lie as a Pause button that changes nothing. So a recovered card comes back
 * either answerable, because a session of its run survived with its token
 * adopted and may ask the same thing again, or `unanswerable` with a reason
 * from `UNANSWERABLE_REASONS` — never the old `expired`, which said neither.
 */
function writePending(pending: Approval[], file: string): void {
  try {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `${JSON.stringify(pending, null, 2)}\n`, 'utf8');
  } catch (error) {
    log.warn('approvals.persist', { error });
  }
}

export function readPending(file = PENDING_FILE): Approval[] {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Approval[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * The two moments worth telling somebody about, and they are not the same one.
 *
 * `notify` fires when a card is **raised** — before any decision exists, which
 * is exactly what makes it useful and what `test/approvals.test.ts` pins.
 * `resolved` fires when the question is **answered**, by whatever answered it:
 * a click here, a tap on a phone, the timeout, or the run ending underneath it.
 *
 * Without the second one a decision was true only in the browser that made it.
 * Every other client kept showing a card that had already been settled, and
 * pressing it produced a 404 — a phantom that outlived the thing it referred
 * to. Broadcasting resolution is what makes one queue seen from three places
 * one queue.
 */
export type ApprovalHooks = {
  notify?: (approval: Approval) => void;
  resolved?: (approval: Approval) => void;
  /**
   * The run journal's half of the story (zero-touch-console phase 13, TRS-7):
   * a card RAISED, every ending — a person, `disarm()`, the timeout — and a
   * grant, each told once, so the service can write the `phase.approval-*`
   * twin onto the run that asked. The log carries `approval.*`; a raise used
   * to be on no run at all.
   */
  record?: (event: ApprovalEvent, approval: Approval) => void;
  /**
   * A `question` card the broker is about to end on its own — the run ending
   * under it (`disarm`) — handed to the relay instead (phase 14), which defers
   * the call when it can and answers it by rule when it cannot. Return true
   * when the relay took it; false (or no hook) settles it the old way.
   */
  questionEnding?: (approval: Approval, why: string) => boolean;
  /**
   * Does a process launched under a run's token still live? `pid.ts`'s probe
   * with the holder's identity by default; injected in tests.
   */
  holderAlive?: (holder: TokenHolder) => boolean;
  /**
   * What the plan's `permission.destructive` row answers for this card's call,
   * re-read at the moment an AUTOMATIC actor would settle it (control-tower
   * phase 84, #112) — so a timeout or a script never says `deny` to a push the
   * plan permits in writing. The service reads the run's manifest; null when
   * no row applies.
   */
  manifestAnswer?: (approval: Approval) => ManifestCheck | null;
  /**
   * A card is about to run out (control-tower phase 97, #140): `leadMs` before
   * its deadline — one of `warnLeadsMs` — and still unanswered. The service
   * announces it (push and the notification inbox) with what the timeout will
   * do. Fired once per lead per deadline; an Extend re-arms them.
   */
  warn?: (approval: Approval, leadMs: number) => void;
};

/**
 * The manifest row a publishing call was checked against, and what it
 * answered (control-tower phase 84, #112). On a granted card it is the row the
 * grant came from; on a card a person must answer it names the row and WHY it
 * did not match — a force push, another branch, a trunk — so the person sees
 * the plan already spoke and what it did not cover.
 */
export type ManifestCheck = {
  key: 'permission.destructive';
  /** The publishing rule the call matched (`Bash(git push:*)`). */
  rule: string;
  /** The row's value as read, clipped to 200 characters. */
  value: string;
  /** `plan` (the plan's rows) · `run` (the run's stored manifest) · the row's own source. */
  source: string;
  /**
   * `allow` when the row covers this exact call; `deny` when it would cover
   * the push in its bare form and this call is not that form (control-tower
   * phase 107, #186) — answered at once, naming `bareForm`; null when it does
   * not cover the act in any form, which is a person's card.
   */
  answer: 'allow' | 'deny' | null;
  why: string;
  /** The branch the row named that the push goes to, on an `allow` for a push. */
  branch?: string;
  /** On a `deny`: the command the row would answer, to run in a call of its own. */
  bareForm?: string;
};

/**
 * What a session is told when the manifest answers its push `deny` (control-
 * tower phase 107, #186): the row allows the push, only not in this shape — so
 * the one useful instruction is the bare form, run alone, and the read that
 * came with it run separately. Shared by the hook's at-once answer and a card
 * an automatic actor settles under the same answer.
 */
export function reshapeReason(check: Pick<ManifestCheck, 'why' | 'bareForm' | 'rule'>): string {
  const act = check.rule === PUSH_DENY ? 'this push' : 'this command';
  return `this plan's permission.destructive row allows ${act} in its bare form, not in this shape (${check.why}). `
    + `Re-run \`${check.bareForm ?? 'it'}\` alone, then read its result in a separate call. `
    + 'This is the plan\'s written answer, not a person rejecting your work.';
}

/**
 * The actors that settle a card with nobody's judgement behind it: the
 * answer window, an unlabelled script, the relay, auto-grant. None of them may
 * decide `deny` on a card the manifest answers (#112) — a watchdog script and
 * the timeout between them denied every push vca-refactor's row permitted.
 * A person's `deny` still stands: the manifest is a permission, not an order.
 */
export const AUTOMATIC_ACTORS: readonly string[] = Object.freeze(['timeout', 'script', 'relay', 'auto-grant']);

/**
 * A process launched under a run's hook token — a lane's or a recovery's
 * `claude` — by the identity the probe checks (`procIdentity`). The token is
 * baked into the child's `--settings` at spawn and cannot be reloaded, so it
 * must stay armed for as long as this process lives (#74).
 */
export type TokenHolder = { pid: number; startedAt?: string };

/** The moments a card has on the run's journal — its warnings, an Extend and a card that stands since #140. */
export type ApprovalEvent = 'raised' | 'decided' | 'auto-granted' | 'warned' | 'extended' | 'standing';

/**
 * How many cards this console has raised, and since when (TRS-5).
 *
 * The audit found the "Permission needed" channel had carried 0 of 602
 * notifications, and nothing could say whether that meant "nobody needed
 * asking" or "nothing could ask". A count with its start date turns "0 cards
 * in N days" into something visible. Per instance, beside `pending.json`.
 */
export type ApprovalCounts = {
  /** Cards put in front of a person — tool, gate and verification cards, standing offers included. */
  raised: number;
  /** Asks the console answered itself under a standing auto-grant setting. */
  autoGranted: number;
  /** When this console started counting. */
  since: string;
  /** The most recent raise, or null when there has never been one. */
  lastRaisedAt: string | null;
};

/**
 * What `recover` is told about one card: answerable, or the reason it is not.
 *
 * `settle` is the relay's (phase 14): a question card it answered AT BOOT —
 * deferred, so the answer still lands when the session resumes — is answerable
 * and already decided, so it is filed settled rather than put back in the queue
 * for a person who was never going to see a 60 s window that closed hours ago.
 */
export type RecoveryVerdict =
  | { answerable: true; settle?: { decision: CardDecision; by: string; reason?: string } }
  | { unanswerable: UnanswerableReason; detail?: string };

/**
 * Appended to a card kept answerable across a restart, because the truth about
 * the call that raised it is not what a person would assume: the hook request
 * closed with the console, and a closed hook connection is a non-blocking
 * error to the CLI — the call has already gone ahead or been refused.
 */
export const RECOVERED_NOTE = 'Recovered after the console restarted: the hook call that raised this card '
  + 'closed with the console, so that call has already gone ahead or been refused by the CLI. Your answer '
  + 'is recorded, and it answers the session if it asks the same thing again.';

/** The key a recovered answer is kept under — one run, one phase, one exact call. */
function answerKey(runId: string, phase: number | null, toolName: string, input: unknown): string {
  let body: string;
  try { body = JSON.stringify(input) ?? ''; } catch { body = String(input); }
  return JSON.stringify([runId, phase ?? null, toolName, body]);
}

/** A per-run token as `arm` mints it: 32 random bytes, base64url. */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export class Approvals {
  private waiting = new Map<string, Waiting>();
  private history: Approval[] = [];
  /**
   * One token per live run, keyed by run id.
   *
   * A single token was correct while a single run could exist. With a pool it
   * is a fail-open hole and a quiet one: run A finishing called `disarm()`,
   * which cleared the only token there was, and run B's next hook call arrived
   * unauthorised — and an unauthorised hook call is a failed hook call, and
   * this hook fails open. Run B would have carried on with no supervisor at
   * all, showing nothing wrong anywhere.
   */
  private tokens = new Map<string, { bytes: Buffer; text: string }>();
  /** Runs whose token outlived their loop, and the processes still holding it (#74) — see `release`. */
  private held = new Map<string, TokenHolder[]>();
  private holderAlive: ((holder: TokenHolder) => boolean) | null;
  private manifestAnswer: ((approval: Approval) => ManifestCheck | null) | null;
  private counter = 0;
  private notify: (approval: Approval) => void;
  private warn: (approval: Approval, leadMs: number) => void;
  /** When, before a deadline, a card warns (#140). A field so a test can speak in milliseconds. */
  warnLeadsMs: readonly number[] = EXPIRY_WARNINGS_MS;
  /**
   * How long a hook's call can carry an answer, from the card's raise (#140) —
   * the hook's own timeout less the broker's margin. A field for the same reason.
   */
  hookWindowMs = ANSWER_BY_MS;
  private resolved: (approval: Approval) => void;
  private recordHook: (event: ApprovalEvent, approval: Approval) => void;
  /** Late-bound: the relay is built after the broker. See `ApprovalHooks.questionEnding`. */
  questionEnding: ((approval: Approval, why: string) => boolean) | null;
  private file: string;
  private countsFile: string;
  private tally: ApprovalCounts;
  /** Cards an earlier console left outstanding, filed at construction and judged by `recover`. */
  private recoveredAtBoot: Approval[] = [];
  /** A person's answer on a recovered card, kept for the one call it was about. See `takeRecoveredAnswer`. */
  private recoveredAnswers = new Map<string, Settled & { at: string }>();

  /**
   * The bare-function form is the original contract and still means "notify on
   * creation", so every existing caller and test reads unchanged.
   */
  constructor(hooks: ((approval: Approval) => void) | ApprovalHooks = {}, file = PENDING_FILE) {
    const named = typeof hooks === 'function' ? {} : hooks;
    this.notify = (typeof hooks === 'function' ? hooks : hooks.notify) ?? (() => {});
    this.resolved = named.resolved ?? (() => {});
    this.recordHook = named.record ?? (() => {});
    this.questionEnding = named.questionEnding ?? null;
    this.holderAlive = named.holderAlive ?? null;
    this.manifestAnswer = named.manifestAnswer ?? null;
    this.warn = named.warn ?? (() => {});
    this.file = file;
    this.countsFile = join(dirname(file), 'counter.json');
    this.tally = this.readCounts();
    // Anything an earlier console was still asking about, filed as record with
    // the reason that holds when nothing else is known: the session is gone.
    // `recover()` — which the service calls once it can read which sessions
    // survived — may put a card back in the queue or name a truer reason.
    for (const approval of readPending(file)) {
      const filed: Approval = {
        ...approval,
        status: 'unanswerable',
        unanswerable: { reason: 'session-gone', detail: UNANSWERABLE_DETAIL['session-gone'] },
        reason: approval.reason ?? UNANSWERABLE_DETAIL['session-gone'],
      };
      this.history.push(filed);
      this.recoveredAtBoot.push(filed);
    }
    if (this.recoveredAtBoot.length) writePending([], file);
  }

  /** The manifest's answer for a card, or null — a hook that throws answers nothing. */
  private manifestCheck(approval: Approval): ManifestCheck | null {
    if (approval.kind !== 'tool' || !this.manifestAnswer) return null;
    try { return this.manifestAnswer(approval); } catch { return null; }
  }

  /** Keep the on-disk copy in step with what is genuinely outstanding. */
  private flush(): void {
    writePending([...this.waiting.values()].map((w) => w.approval), this.file);
  }

  /** Tell the journal side, never at the cost of the decision. */
  private fire(event: ApprovalEvent, approval: Approval): void {
    try { this.recordHook(event, approval); } catch { /* a journal listener must never block a decision */ }
  }

  /* ---- the counter ---- */

  private readCounts(): ApprovalCounts {
    try {
      const parsed = JSON.parse(readFileSync(this.countsFile, 'utf8')) as Partial<ApprovalCounts>;
      if (typeof parsed.since === 'string' && Number.isFinite(Date.parse(parsed.since))) {
        const whole = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 ? value as number : 0);
        return {
          raised: whole(parsed.raised),
          autoGranted: whole(parsed.autoGranted),
          since: parsed.since,
          lastRaisedAt: typeof parsed.lastRaisedAt === 'string' ? parsed.lastRaisedAt : null,
        };
      }
    } catch { /* never counted yet, or unreadable: start now */ }
    const fresh: ApprovalCounts = { raised: 0, autoGranted: 0, since: new Date().toISOString(), lastRaisedAt: null };
    this.writeCounts(fresh);
    return fresh;
  }

  private writeCounts(counts: ApprovalCounts): void {
    try {
      mkdirSync(dirname(this.countsFile), { recursive: true });
      const tmp = `${this.countsFile}.tmp.${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(counts, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.countsFile);
    } catch (error) {
      log.warn('approvals.persist', { file: this.countsFile, error });
    }
  }

  private count(what: 'raised' | 'autoGranted', at: string): void {
    this.tally = {
      ...this.tally,
      [what]: this.tally[what] + 1,
      ...(what === 'raised' ? { lastRaisedAt: at } : {}),
    };
    this.writeCounts(this.tally);
  }

  /** How many cards this console has raised and auto-granted, and since when. */
  counts(): ApprovalCounts { return { ...this.tally }; }

  /* ---- the per-run token ---- */

  /**
   * Mint a token for one run. The hook endpoint is unauthenticated otherwise —
   * anything on this machine could POST to it — so the token is what ties a
   * request to the run we started, and it dies with the run.
   */
  arm(runId: string): string {
    const token = randomBytes(32).toString('base64url');
    this.tokens.set(runId, { bytes: Buffer.from(token), text: token });
    return token;
  }

  /**
   * Re-arm a run's EXISTING token without minting one (TRS-11).
   *
   * A child that outlives its console loaded its `Authorization` header at
   * startup and cannot reload it; a console that comes back and mints afresh
   * leaves every later hook call from that child unauthorised — and an
   * unauthorised hook call is a failed hook call, and this hook fails open. So
   * a restart reads the token back out of the settings file the child is
   * holding (`tokenFromSettingsFile`) and adopts it. Refuses a malformed token,
   * and refuses to replace a DIFFERENT token already armed for the run.
   */
  adoptToken(runId: string, token: string): boolean {
    if (!TOKEN_RE.test(token)) return false;
    const armed = this.tokens.get(runId);
    if (armed) return armed.text === token;
    this.tokens.set(runId, { bytes: Buffer.from(token), text: token });
    return true;
  }

  /**
   * The token this run is already using.
   *
   * Rewriting the settings file mid-run — which is how a profile change reaches
   * the next phase — must NOT mint a new one. The running child loaded its
   * `Authorization` header at startup and cannot reload it; a fresh token would
   * make its next hook call unauthorised, and an unauthorised hook call is a
   * failed hook call, and this hook fails open. The profile switch would
   * silently turn the supervisor off.
   */
  liveToken(runId?: string | null): string | null {
    if (runId) return this.tokens.get(runId)?.text ?? null;
    // No id: the one armed run, if there is exactly one. Ambiguity answers
    // null rather than guessing — handing run B's token to run A's settings
    // file would authorise its hook calls under the wrong run.
    return this.tokens.size === 1 ? [...this.tokens.values()][0].text : null;
  }

  /**
   * Retire one run's token, and answer the cards it left up.
   *
   * Scoped to a run: disarming A must leave B verifying. Called with no id it
   * still means everything, which is what a console shutdown wants.
   */
  disarm(runId?: string | null): void {
    if (runId) { this.tokens.delete(runId); this.held.delete(runId); } else { this.tokens.clear(); this.held.clear(); }
    // Anything still waiting is answered rather than left hanging: a session
    // blocked on a dead broker would sit there until the hook timed out. Only
    // this run's cards, though — another run's are still answerable, and
    // settling them would deny a live session's work on its neighbour's behalf.
    for (const [id, entry] of [...this.waiting]) {
      if (runId && entry.approval.runId !== runId) continue;
      // A standing offer is not a session's question: the phase is parked
      // behind it and the run may already be stopped, so a loop ending is not
      // "nobody will ever answer". It lives on its own clock (phase 9).
      if (entry.approval.standing) continue;
      // A relayed question is the relay's to end (phase 14): it defers the call
      // when the hook can carry that, and answers it by rule when it cannot — a
      // `deny` here would be the silence the relay exists to replace.
      if (entry.approval.kind === 'question') {
        let taken = false;
        try { taken = this.questionEnding?.(entry.approval, 'run ended') ?? false; } catch { taken = false; }
        if (taken) continue;
      }
      this.settle(id, 'deny', 'run ended', 'the run ended before this was decided');
    }
  }

  /**
   * A session ended (one-pool phase 24, #220): the tool cards its hook held open
   * can never be answered to anyone, so they are settled now — `session ended`,
   * never `timeout` — and a later clock cannot park the run on a dead session's
   * call while the phase's next attempt works. A standing offer and a relayed
   * question are not a session's hook, and stay (`disarm`'s rule).
   */
  retireSession(runId: string, phase: number): string[] {
    const settled: string[] = [];
    for (const [id, entry] of [...this.waiting]) {
      const card = entry.approval;
      if (card.runId !== runId || card.phase !== phase || card.kind !== 'tool' || card.standing) continue;
      if (this.settle(id, 'deny', 'session ended', 'the session that asked ended before this was decided')) settled.push(id);
    }
    return settled;
  }

  /**
   * A loop's ending, for its run's token (#74): retire it — UNLESS a child
   * launched under it still lives, in which case it stays armed for that child
   * and `sweepHeld` retires it once the last one has gone.
   *
   * `disarm()` alone used to be every loop's ending, and it is wrong the moment
   * a loop ends under a child it did not stop: a recovery's resumed session
   * went on for an hour after its run parked, and every PreToolUse call it made
   * was answered 401 — which the CLI does not treat as a refusal, so it ran with
   * no policy, no ask card and no wait guard at all.
   */
  release(runId: string, holders: readonly TokenHolder[]): 'kept' | 'disarmed' {
    const alive = holders.filter((holder) => this.holderLives(holder));
    if (alive.length && this.tokens.has(runId)) {
      this.held.set(runId, alive);
      return 'kept';
    }
    this.disarm(runId);
    return 'disarmed';
  }

  /**
   * Retire every kept token whose holders have all gone; the run ids retired.
   * A run a loop drives again (`driving`) owns its token once more, and is
   * left to that loop's own ending.
   */
  sweepHeld(driving: ReadonlySet<string> = new Set()): string[] {
    const retired: string[] = [];
    for (const [runId, holders] of [...this.held]) {
      if (driving.has(runId)) { this.held.delete(runId); continue; }
      const alive = holders.filter((holder) => this.holderLives(holder));
      if (alive.length) { this.held.set(runId, alive); continue; }
      this.disarm(runId);
      retired.push(runId);
    }
    return retired;
  }

  /** The runs whose token outlived their loop, with the pids holding it. */
  heldTokens(): { runId: string; pids: number[] }[] {
    return [...this.held].map(([runId, holders]) => ({ runId, pids: holders.map((holder) => holder.pid) }));
  }

  private holderLives(holder: TokenHolder): boolean {
    if (this.holderAlive) return this.holderAlive(holder);
    return processState(holder.pid, holder.startedAt ? { startedAt: holder.startedAt } : {}) !== 'gone';
  }

  /** Constant-time, so a wrong token leaks nothing about the right one. */
  verify(header: string | undefined): boolean {
    return this.runIdFor(header) !== null;
  }

  /**
   * WHICH run a hook call belongs to, rather than merely whether it is genuine.
   *
   * The whole point under a pool: two live runs, one hook endpoint, and a call
   * classified under the wrong run's profile is a bug that appears only when
   * two things run at once and is close to unreadable when it does.
   *
   * Every token is compared even after a match, and each comparison is
   * constant-time. Returning early on the first hit would make the reply time
   * a measure of *which* run matched — a weaker leak than the token itself,
   * but a free one to avoid.
   */
  runIdFor(header: string | undefined): string | null {
    if (!header || !this.tokens.size) return null;
    const presented = Buffer.from(header.replace(/^Bearer\s+/i, ''));
    let found: string | null = null;
    for (const [runId, token] of this.tokens) {
      if (presented.length !== token.bytes.length) continue;
      if (timingSafeEqual(presented, token.bytes)) found ??= runId;
    }
    return found;
  }

  armed(): boolean { return this.tokens.size > 0; }

  /** Which runs currently have a token. Used by the restart/shutdown inventory. */
  armedRuns(): string[] { return [...this.tokens.keys()]; }

  /* ---- the queue ---- */

  /**
   * Put one card in the queue, with the ONE settle closure every ending passes
   * through — a click, a tap on another device, `disarm()` when a run ends with
   * cards still up, and the timeout.
   *
   * The decision record lives inside the closure for exactly that reason
   * (TRS-7): it used to hang off the public `settle()`, which the timeout never
   * called, so the six cards that expired unanswered were the six with no
   * decision record — the endings nobody was watching carried the least
   * evidence. Shared by `request`, `offer` and `recover`, so a restored card
   * ends the same way a fresh one does.
   */
  private enqueue(approval: Approval, after?: (settled: Settled) => void): void {
    // The hook is answered ONCE. Almost always that is the card's decision; a
    // card that outlived its call (#140) answered the hook when it stood, and
    // its later decision reaches the service through `resolved` alone.
    let hookAnswered = false;
    const answerHook = (settled: Settled) => {
      if (hookAnswered) return;
      hookAnswered = true;
      after?.(settled);
    };
    const settle = (asked: CardDecision, askedBy: string, askedReason?: string, askedDoor?: PressDoor, askedFresh?: boolean) => {
      const entry = this.waiting.get(approval.id);
      if (!entry) return;
      let decision = asked;
      let by = askedBy;
      let reason = askedReason;
      let door = askedDoor;
      let fresh = askedDoor === 'owner' ? askedFresh : undefined;
      // #112: an automatic actor never denies what the plan permits in writing.
      // Re-read now, not at raise time — the row may have been amended while
      // the card waited, and a card restored after a restart carries no check.
      const check = decision === 'deny' && AUTOMATIC_ACTORS.includes(by) ? this.manifestCheck(approval) : null;
      if (check?.answer === 'allow') {
        approval.manifest = check;
        decision = 'allow';
        reason = `answered from the plan's permission.destructive row — ${check.why}; ${by} does not overrule the plan`;
        by = 'manifest';
        door = 'console';
        fresh = undefined;
      } else if (check?.answer === 'deny') {
        // The row allows the push bare, not in this shape (#186): still a no,
        // but the plan's, naming the form to re-run — never a timeout that
        // parks the run on an act the plan permits in writing.
        approval.manifest = check;
        reason = reshapeReason(check);
        by = 'manifest';
        door = 'console';
      }
      clearClocks(entry);
      this.waiting.delete(approval.id);
      approval.status = decision;
      approval.decidedAt = new Date().toISOString();
      approval.decidedBy = by;
      if (door) approval.decidedDoor = door;
      approval.reason = reason;
      this.remember(approval);
      this.flush();
      log.info('approval.decided', {
        id: approval.id, decision, by, ...(door ? { door } : {}), runId: approval.runId, phase: approval.phase, kind: approval.kind,
        waitedMs: Math.max(0, Date.parse(approval.decidedAt) - Date.parse(approval.createdAt)),
        ...(approval.recovered ? { recovered: true } : {}),
      });
      this.fire('decided', approval);
      try { this.resolved(approval); } catch { /* a listener must never block a decision */ }
      answerHook({ decision, by, reason, ...(door ? { door } : {}), ...(door === 'owner' && typeof fresh === 'boolean' ? { fresh } : {}) });
    };
    const expire = () => {
      if (!this.waiting.has(approval.id)) return;
      // An Extend asked past the hook's hard limit (#140). The call cannot be
      // held open past it — its timeout was fixed at spawn — so the session is
      // told no NOW (silence would fail open), and the card itself stands on a
      // standing card's clock, answerable. Unless the plan's manifest answers
      // the call: the timeout's own settle turns that into the manifest's
      // `allow`, or its `deny` naming the bare form (#186), as ever.
      if (approval.standsUntil && !approval.standing && !this.manifestCheck(approval)?.answer) {
        approval.standing = true;
        approval.converted = { at: new Date().toISOString() };
        approval.expiresAt = approval.standsUntil;
        delete approval.warned;
        approval.onTimeout = timeoutConsequence(approval);
        const entry = this.waiting.get(approval.id)!;
        this.armClocks(entry);
        this.flush();
        log.info('approval.standing', {
          id: approval.id, runId: approval.runId, phase: approval.phase, until: approval.expiresAt,
        });
        this.fire('standing', approval);
        answerHook({ decision: 'deny', by: 'standing', reason: STANDING_REASON });
        return;
      }
      settle('deny', 'timeout', TIMEOUT_REASON);
    };
    // Unreferenced: the listening socket is what keeps this process alive, and
    // a pending approval must never be the reason it cannot exit.
    //
    // It still answers `deny`, and it has to: the hook fails open, so saying
    // nothing is saying yes, unsupervised, to the one call nobody watched.
    // What changes is what happens next — `by: 'timeout'` parks the run
    // instead of letting the session treat a refusal as a verdict and work
    // around it. See `Service.decideToolUse`. Unless the plan's manifest
    // answers the card (#112): the settle closure re-reads it, and a push the
    // plan permits in writing resolves to `allow` by `manifest`, parking nothing.
    const entry: Waiting = { approval, settle, expire, timer: null, warnings: [] };
    this.waiting.set(approval.id, entry);
    this.armClocks(entry);
    this.flush();
  }

  /**
   * (Re)start a card's clocks from its `expiresAt` (#140): the deadline, and a
   * warning at each lead still ahead of it and not yet given. An Extend and a
   * card turning standing both come back through here.
   */
  private armClocks(entry: Waiting): void {
    clearClocks(entry);
    const due = Date.parse(entry.approval.expiresAt);
    const now = Date.now();
    entry.timer = setTimeout(entry.expire, Math.max(0, due - now)).unref();
    for (const lead of this.warnLeadsMs) {
      const at = due - lead;
      if (at <= now || entry.approval.warned?.includes(lead)) continue;
      entry.warnings.push(setTimeout(() => this.warnOf(entry, lead), at - now).unref());
    }
  }

  /** One expiry warning (#140): recorded on the card, journalled, handed to the service to announce. */
  private warnOf(entry: Waiting, leadMs: number): void {
    const { approval } = entry;
    if (this.waiting.get(approval.id) !== entry) return;
    (approval.warned ??= []).push(leadMs);
    this.flush();
    log.info('approval.expiry-warning', {
      id: approval.id, runId: approval.runId, phase: approval.phase, leadMs, expiresAt: approval.expiresAt,
    });
    this.fire('warned', approval);
    try { this.warn(approval, leadMs); } catch { /* a notifier must never cost the card */ }
  }

  /**
   * Extend a card (control-tower phase 97, #140): move its deadline `minutes`
   * later — from the later of its deadline and now — and re-arm its warnings.
   *
   * Inside a hook's window the deadline simply moves. Past it the hook cannot
   * follow (its timeout was fixed in the session's hook config at spawn, and a
   * late answer fails open), so the deadline stops AT the hook's hard limit and
   * the card is marked to stand for a standing card's twelve hours from there:
   * `expire` then tells the session no and keeps the card answerable. A
   * standing card moves on its own clock, never more than twelve hours ahead.
   * A relayed question is refused — its window is the relay's.
   */
  extend(
    id: string, minutes: number, by: string,
  ): { ok: true; approval: Approval; standing: boolean } | { ok: false; status: number; error: string } {
    const entry = this.waiting.get(id);
    if (!entry) return { ok: false, status: 404, error: 'no such pending approval' };
    const { approval } = entry;
    if (approval.kind === 'question') {
      return { ok: false, status: 409, error: 'a relayed question is answered by rule when its window closes — Extend does not apply' };
    }
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > EXTEND_MAX_MIN) {
      return { ok: false, status: 400, error: `minutes must be a whole number from 1 to ${EXTEND_MAX_MIN}` };
    }
    const now = Date.now();
    const wanted = Math.max(Date.parse(approval.expiresAt), now) + minutes * 60_000;
    const limit = approval.hookDeadline && !approval.standing ? Date.parse(approval.hookDeadline) : null;
    let to = wanted;
    if (limit !== null && wanted > limit) {
      to = limit;
      approval.standsUntil = new Date(limit + WIDEN_ANSWER_BY_MS).toISOString();
    } else if (approval.standing) {
      to = Math.min(wanted, now + WIDEN_ANSWER_BY_MS);
    }
    approval.expiresAt = new Date(to).toISOString();
    (approval.extended ??= []).push({ at: new Date(now).toISOString(), by, minutes, to: approval.expiresAt });
    delete approval.warned;
    approval.onTimeout = timeoutConsequence(approval);
    this.armClocks(entry);
    this.flush();
    log.info('approval.extended', {
      id, by, minutes, runId: approval.runId, phase: approval.phase, expiresAt: approval.expiresAt,
      ...(approval.standsUntil ? { standsUntil: approval.standsUntil } : {}),
    });
    this.fire('extended', approval);
    return { ok: true, approval: { ...approval }, standing: Boolean(approval.standing || approval.standsUntil) };
  }

  /**
   * Park until somebody decides, or until we are nearly out of the hook's
   * patience. Answering just before the hook's own timeout matters: our answer
   * is a decision, its timeout is silence, and silence lets the call through.
   */
  request(
    request: Omit<Approval, 'id' | 'createdAt' | 'expiresAt' | 'status'>,
    answerByMs = ANSWER_BY_MS,
  ): { approval: Approval; decided: Promise<Settled> } {
    const id = `${Date.now().toString(36)}-${++this.counter}`;
    const now = Date.now();
    // A tool card is a live hook call: its hard limit rides the card (#140),
    // and no deadline — the one it is born with included — passes it.
    const hookDeadline = request.kind === 'tool' && !request.standing ? now + this.hookWindowMs : null;
    const approval: Approval = {
      ...request,
      id,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(hookDeadline === null ? now + answerByMs : Math.min(now + answerByMs, hookDeadline)).toISOString(),
      status: 'pending',
      ...(hookDeadline === null ? {} : { hookDeadline: new Date(hookDeadline).toISOString() }),
    };
    approval.onTimeout = timeoutConsequence(approval);
    const decided = new Promise<Settled>((resolve) => { this.enqueue(approval, resolve); });
    this.count('raised', approval.createdAt);
    log.info('approval.requested', { id, runId: approval.runId, phase: approval.phase, title: approval.title });
    this.fire('raised', approval);
    try { this.notify(approval); } catch { /* a notifier must never block a decision */ }
    return { approval, decided };
  }

  settle(id: string, decision: CardDecision, by: string, reason?: string, door?: PressDoor, fresh?: boolean): boolean {
    const entry = this.waiting.get(id);
    if (!entry) return false;
    entry.settle(decision, by, reason, door, fresh);
    return true;
  }

  /**
   * Change a card that is still up and write the queue to disk — the relay's
   * partial answers and its deferral (phase 14), which have to survive a restart
   * exactly as the card itself does. False when the card is not pending.
   */
  update(id: string, mutate: (approval: Approval) => void): boolean {
    const entry = this.waiting.get(id);
    if (!entry) return false;
    mutate(entry.approval);
    this.flush();
    return true;
  }

  /**
   * Offer a STANDING card — `request()` with `standing: true`, for an ask no
   * session is holding a hook open for (the ladder's `widen-rule` rung, phase
   * 9): the phase is parked behind it, the run may be stopped, and the loop
   * ending must not answer it `deny`. Settled by the same `settle()` a click
   * or a tap reaches; the offering side holds `decided` and acts on it.
   */
  offer(
    request: Omit<Approval, 'id' | 'createdAt' | 'expiresAt' | 'status' | 'standing'>,
    answerByMs = WIDEN_ANSWER_BY_MS,
  ): { approval: Approval; decided: Promise<Settled> } {
    return this.request({ ...request, standing: true }, answerByMs);
  }

  /** Is this card still up? The settlement sweep asks before scoring a `widen-rule` rung. */
  isPending(id: string): boolean { return this.waiting.has(id); }

  /**
   * Mint an already-settled card: the audit trail without the pipe.
   *
   * Auto-grant's vehicle. The ask still HAPPENED — the classifier said ask and
   * the hook is holding — but the console's standing setting answers it, so
   * the card is born decided: no pending entry, no pending-file write, no
   * timer. `notify` fires only when the caller says so — a grant under a
   * plan's publishing exception is announced (TRS-4), every other grant is
   * not, because that hook is the "get a person" channel. `resolved` always
   * fires, which is what tells every open page a decision now exists. History
   * caps at 200 like any settled card; the durable audit is the run journal's
   * `phase.approval-auto-granted` entry.
   */
  grant(
    request: Omit<Approval, 'id' | 'createdAt' | 'expiresAt' | 'status'>,
    by: string,
    reason: string,
    opts: { notify?: boolean } = {},
  ): Approval {
    const id = `${Date.now().toString(36)}-${++this.counter}`;
    const now = new Date().toISOString();
    const approval: Approval = {
      ...request,
      id,
      createdAt: now,
      expiresAt: now,
      status: 'allow',
      decidedAt: now,
      decidedBy: by,
      reason,
    };
    this.remember(approval);
    this.count('autoGranted', now);
    log.info('approval.auto-granted', {
      id, runId: approval.runId, phase: approval.phase, title: approval.title, matched: approval.matched ?? null,
    });
    this.fire('auto-granted', approval);
    try { this.resolved(approval); } catch { /* a listener must never block a decision */ }
    if (opts.notify) {
      try { this.notify(approval); } catch { /* a notifier must never block a decision */ }
    }
    return approval;
  }

  /* ---- surviving a restart ---- */

  /**
   * Judge the cards an earlier console left outstanding (TRS-11).
   *
   * Called once the caller can tell which sessions survived — the service does
   * it on `open`, after adopting the surviving runs' tokens. An ANSWERABLE card
   * goes back into the queue with a fresh answer window and `recovered`
   * stamped, and its detail says plainly what became of the call that raised it
   * (`RECOVERED_NOTE`); a person's answer is recorded like any decision and kept
   * for the one call it was about (`takeRecoveredAnswer`). Every other card
   * stays on the record, `unanswerable` with the reason the verdict names —
   * never `expired`. Idempotent: a card is judged once.
   */
  recover(verdictOf: (card: Approval) => RecoveryVerdict): { answerable: number; unanswerable: Partial<Record<UnanswerableReason, number>> } {
    const cards = this.recoveredAtBoot.splice(0);
    const outcome: { answerable: number; unanswerable: Partial<Record<UnanswerableReason, number>> } = { answerable: 0, unanswerable: {} };
    for (const card of cards) {
      let verdict: RecoveryVerdict;
      try { verdict = verdictOf(card); } catch { verdict = { unanswerable: 'session-gone' }; }
      if ('answerable' in verdict && verdict.settle) {
        // Answered at boot and still deliverable (a deferred question, phase
        // 14): on the record as decided, never back in a queue whose window a
        // person could not have seen. `approval.decided` is written like any
        // ending, with `recovered`, so the journal twin names the boot answer.
        const now = new Date().toISOString();
        card.status = verdict.settle.decision;
        card.decidedAt = now;
        card.decidedBy = verdict.settle.by;
        card.reason = verdict.settle.reason;
        card.recovered = { at: now, from: card.createdAt };
        delete card.unanswerable;
        log.info('approval.decided', {
          id: card.id, decision: card.status, by: card.decidedBy, runId: card.runId, phase: card.phase, kind: card.kind,
          waitedMs: Math.max(0, Date.parse(now) - Date.parse(card.createdAt)), recovered: true,
        });
        this.fire('decided', card);
        outcome.answerable += 1;
        continue;
      }
      if ('answerable' in verdict) {
        const index = this.history.indexOf(card);
        if (index >= 0) this.history.splice(index, 1);
        const now = Date.now();
        const restored: Approval = {
          ...card,
          status: 'pending',
          expiresAt: new Date(Math.max(Date.parse(card.expiresAt) || 0, now + ANSWER_BY_MS)).toISOString(),
          recovered: { at: new Date(now).toISOString(), from: card.createdAt },
          detail: card.detail.includes(RECOVERED_NOTE) ? card.detail : `${card.detail} ${RECOVERED_NOTE}`.trim(),
        };
        delete restored.unanswerable;
        delete restored.reason;
        delete restored.decidedAt;
        delete restored.decidedBy;
        this.enqueue(restored, (settled) => {
          // A person's answer is kept for the call it was about; the window
          // running out again answers nothing a session could ask.
          if (settled.by === 'timeout' || restored.kind !== 'tool' || !restored.tool) return;
          this.recoveredAnswers.set(
            answerKey(restored.runId, restored.phase, restored.tool.name, restored.tool.input),
            { ...settled, at: new Date().toISOString() },
          );
        });
        outcome.answerable += 1;
        continue;
      }
      const reason = verdict.unanswerable;
      card.unanswerable = { reason, detail: verdict.detail ?? UNANSWERABLE_DETAIL[reason] };
      card.reason = card.unanswerable.detail;
      outcome.unanswerable[reason] = (outcome.unanswerable[reason] ?? 0) + 1;
    }
    if (cards.length) log.info('approvals.recovered', { count: cards.length, ...outcome });
    return outcome;
  }

  /**
   * A person's answer on a recovered card, for the exact call it was about —
   * one run, one phase, one tool, one input — or null. One-shot: taking it
   * spends it, so an answer cannot quietly become a standing rule.
   */
  takeRecoveredAnswer(runId: string, phase: number | null, toolName: string, input: unknown): (Settled & { at: string }) | null {
    const key = answerKey(runId, phase, toolName, input);
    const found = this.recoveredAnswers.get(key) ?? null;
    if (found) this.recoveredAnswers.delete(key);
    return found;
  }

  pending(): Approval[] { return [...this.waiting.values()].map((w) => w.approval); }
  recent(limit = 50): Approval[] { return this.history.slice(-limit); }
  all(): Approval[] { return [...this.pending(), ...this.recent()]; }

  private remember(approval: Approval): void {
    this.history.push(approval);
    if (this.history.length > 200) this.history.shift();
  }
}

/**
 * The run token a settings file carries — what its child loaded at startup —
 * or null when there is no file, or no hook in it that names one (TRS-11).
 * Reads the hooks `buildSettings` writes; PreToolUse and Stop carry the same
 * token.
 */
export function tokenFromSettingsFile(runId: string, dir = join(INSTANCE_STATE_DIR, 'settings')): string | null {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, `run-${runId}.json`), 'utf8')) as {
      hooks?: Record<string, { hooks?: { headers?: Record<string, unknown> }[] }[]>;
    };
    for (const event of ['PreToolUse', 'Stop', 'PermissionRequest']) {
      for (const group of parsed.hooks?.[event] ?? []) {
        for (const hook of group.hooks ?? []) {
          const header = hook.headers?.Authorization;
          if (typeof header !== 'string') continue;
          const token = header.replace(/^Bearer\s+/i, '').trim();
          if (TOKEN_RE.test(token)) return token;
        }
      }
    }
  } catch { /* no file, or not one this console wrote */ }
  return null;
}

/* ------------------------------------------------------------------ *
 * The settings handed to each child
 * ------------------------------------------------------------------ */

export type SettingsOptions = {
  runId: string;
  token: string;
  /** Where this console is listening — the child posts its hook calls here. */
  origin: string;
  policy?: AutopilotPolicy;
  /** How much this run may do unasked. Only `bypass` changes the child's argv. */
  profile?: PermissionProfile;
  /** New-branch runs that will open a PR: bare `git push` moves deny → ask. */
  openPrCarveOut?: boolean;
  /** Plans that land by pull request: the landing session's `gh pr create`/`gh pr merge` are pinned asks. */
  publishCarveOut?: boolean;
  /**
   * The relay is armed for this run (phase 14): a `PermissionRequest` `http`
   * hook rides beside `PreToolUse`. Only ever true on a `relay: last-resort`
   * run whose CLI read at or above `RELAY_CLI_FLOOR` from `system/init` — a
   * relay-off run registers none, because `--permission-prompts none` does NOT
   * switch the hook off (phase 1, spike S2).
   */
  relay?: boolean;
  /**
   * This plan's sessions may be sent messages (the plan's `**Messaging:**`
   * line, on unless it says otherwise).
   *
   * It writes `crossSessionInbound: "accept"`, and that is a decision phase 1
   * forced rather than a preference. Decision 14 assumed the console could post
   * into a session's inbox PAST a `hold`, because it holds that session's own
   * `CLAUDE_CODE_MESSAGING_TOKEN` and so counts as an "own child". Arm S-C
   * measured it: it cannot. The documented own-child exception is conditioned
   * on NO `crossSessionInbound` value applying, and a value from `--settings`
   * applies — so the token buys nothing, and there is no setting under which
   * the CLI both holds peers and lets the console through.
   *
   * So the console takes responsibility for what reaches the session instead —
   * the MARK RULE: every message it delivers is framed (`frameMessage`) as
   * information from a peer with no authority, tagged `[[msg:<id>]]`, and
   * budgeted. `accept` without that framing would be an open door; the framing
   * is what makes the door safe, and it is why the two shipped together.
   */
  messaging?: boolean;
  /**
   * This run's grants below plan scope (control-tower phase 149): deny rules
   * LOWERED and allow rules added for this run only, while a grant lives —
   * `Grants.lowered(runId)`. The hook enforces the grant's exact scope (its
   * phase, its lane, its call); the CLI's own list only stops refusing what a
   * grant covers, and for that long it does not hold "with the console dead" —
   * the grant says so. Raised again the next time the file is written after
   * the grant ends. A never rule is never lowered, whatever is asked.
   */
  lowered?: { deny: readonly string[]; allow: readonly string[] };
  /**
   * Where the run's sessions keep their auto memory (measured-console phase
   * 4, A9): `<docs root>/docs/memory/<slug>/` — versioned with the plan, the
   * same for every config dir and every lane, where the CLI's default is a
   * per-config-dir folder nobody else reads. Omitted: the CLI's default.
   */
  memoryDir?: string;
  /**
   * The local command hook beside the HTTP one (measured-console phase 6,
   * C4): `scripts/guard-hook.sh`, which asks this console's classifier the
   * protected-file and gate-forge questions with no console up. Omitted: none.
   */
  guardHook?: string;
  /**
   * The compaction hooks (measured-console phase 12, A10): `PreCompact` and
   * `PostCompact`, HTTP, to `/hooks/compact`, so `phase.compaction` can say
   * when a session compacted and what it cost. The runner sets it on every run
   * since console-token-usage C1: a phase's arm is resolved per phase (its
   * option, its plan's bullet and line, the run's word), and every arm can
   * compact. Omitted, the settings register neither.
   */
  compactionHooks?: boolean;
  /**
   * What the run's sessions load (measured-console phase 11, D2): the
   * settings key `enabledPlugins` — the installed
   * `phased-execution@phased-execution-public` OFF where the console's tree
   * loads by `--plugin-dir`, each seed entry and each personal plugin switched
   * on for autopilot ON (`runner/loads.ts`). Omitted under
   * `autopilotLoads: operator-config`: the config dir decides, as in 8.0.
   */
  enabledPlugins?: Record<string, boolean>;
  /**
   * The operator's own user-level deny rules, carried into this file when the
   * session leaves user settings out (`--setting-sources project,local`,
   * measured-console phase 11): added to the wall, never lowered by a grant.
   */
  carriedDeny?: readonly string[];
};

/**
 * What a hook does when it fails — cannot start, times out, answers a non-2xx
 * or output that does not parse: BLOCK the call (measured-console phase 6, B3;
 * CLI 2.1.295+, the hooks page read 2026-10-25). Unset, the CLI carried the
 * action out — a console restarting mid-session let every call through
 * unclassified (EI-9). The pairing: a session's tool calls now wait out a
 * console restart, which `update --when-idle`'s drain is the only one a run
 * meets. The CLI says the field has no effect on `Stop`; it is set there too so
 * that every hook the console writes reads the same.
 */
export const HOOK_ON_FAILURE = 'block';

/** The compaction hooks journal and answer at once; a minute bounds a console that does not. */
export const COMPACT_HOOK_TIMEOUT_SECONDS = 60;

/** How long the local guard hook may take — a node start and one classification. */
export const GUARD_HOOK_TIMEOUT_SECONDS = 30;

/** The tools the local guard hook is asked about: the ones that write a file or delete one. */
export const GUARD_HOOK_MATCHER = 'Bash|Write|Edit|NotebookEdit';

/** The deny rules no grant lowers — the forced and deleting pushes, the host family. */
export function neverLowered(rule: string): boolean {
  return PUSH_DENY_CARVED.includes(rule) || HOST_COMMANDS.some((word) => rule === `Bash(${word}:*)`);
}

/**
 * The tools the `PreToolUse` hook is asked about. `AskUserQuestion` since
 * phase 14: on a run with a permission host the tool is offered, and the hook
 * is where the relay answers it (`allow` + `updatedInput`, spike S1). A run
 * without a host is never offered the tool, so the entry costs it nothing.
 */
export const PRE_TOOL_USE_MATCHER = HOOK_TOOLS.join('|');

/** The run's auto-memory directory: `<docs root>/docs/memory/<slug>` (measured-console phase 4). */
export function memoryDirFor(docsRoot: string, slug: string): string {
  return join(docsRoot, 'docs', 'memory', slug);
}

export function buildSettings(opts: SettingsOptions): Record<string, unknown> {
  const policy = carvedPolicy(
    opts.policy ?? loadPolicy(), opts.profile ?? 'guarded', opts.openPrCarveOut ?? false,
    opts.publishCarveOut ?? false,
  );
  const lowered = new Set((opts.lowered?.deny ?? []).filter((rule) => !neverLowered(rule)));
  // The push wall lowered for a run never opens a forced or deleting push:
  // the carved rules stand in its place, as the PR carve-out's do.
  const carved = lowered.has(PUSH_DENY) ? PUSH_DENY_CARVED.filter((rule) => !policy.deny.includes(rule)) : [];
  return {
    // The one settings key that is not about permissions: whether a PEER may
    // put a message into this session's inbox. See `SettingsOptions.messaging`
    // for why `accept` is the only workable value and what pays for it.
    // Omitted entirely when messaging is off, so the CLI's own default stands
    // rather than this console asserting a value it has no opinion about.
    ...(opts.messaging ? { crossSessionInbound: 'accept' } : {}),
    ...(opts.memoryDir ? { autoMemoryDirectory: opts.memoryDir } : {}),
    ...(opts.enabledPlugins && Object.keys(opts.enabledPlugins).length ? { enabledPlugins: { ...opts.enabledPlugins } } : {}),
    permissions: {
      // `allow` rides along because permission rules merge across scopes: it
      // adds to what the repository already permits and cannot take anything
      // away. Only `deny` and `allow` go to the CLI. A live grant below plan
      // scope adds its allow rule for this run only (phase 149).
      allow: opts.lowered?.allow.length ? [...new Set([...policy.allow, ...opts.lowered.allow])] : policy.allow,
      // Only `deny` goes to the CLI. It is the layer that holds with the console
      // dead — verified, not assumed.
      //
      // `ask` deliberately does NOT: there is nobody at a terminal to prompt in
      // `-p` mode, so an ask rule resolves to a refusal the session cannot get
      // past. A real run stalled exactly there — `notes/one.md` written, commit
      // refused, the session politely waiting for a prompt that would never
      // appear. Asking a human is the hook's job, because the hook is the only
      // part of this that can actually reach one. A live grant below plan
      // scope lowers its deny rule for this run only (phase 149).
      deny: [...new Set([
        ...(lowered.size ? [...policy.deny.filter((rule) => !lowered.has(rule)), ...carved] : policy.deny),
        ...(opts.carriedDeny ?? []),
      ])],
    },
    hooks: {
      PreToolUse: [
        {
          // Only the tools that can reach outside this repo are worth a round
          // trip; matching everything would put a network hop in front of every
          // Read and turn a phase into a slideshow.
          matcher: PRE_TOOL_USE_MATCHER,
          hooks: [
            {
              type: 'http',
              url: `${opts.origin}/hooks/pre-tool-use`,
              headers: { Authorization: `Bearer ${opts.token}` },
              timeout: HOOK_TIMEOUT_SECONDS,
              onFailure: HOOK_ON_FAILURE,
            },
          ],
        },
        // The second layer (C4, the audit's D4): the same classifier, local, so
        // a baseline stays unwritable and a test undeleted with the console
        // unreachable. Blocks on its own failure too.
        ...(opts.guardHook ? [{
          matcher: GUARD_HOOK_MATCHER,
          hooks: [
            {
              type: 'command',
              command: `bash ${shellQuote(opts.guardHook)}`,
              timeout: GUARD_HOOK_TIMEOUT_SECONDS,
              onFailure: HOOK_ON_FAILURE,
            },
          ],
        }] : []),
      ],
      // The relay's transport (phase 14, spike S2): with a permission host
      // attached, every call that reaches the permission step is put to the
      // host AND to this hook at once, and the first decision wins. The host is
      // presence-only and never answers first, so this hook must answer every
      // call — hence every tool, not a list. Same token, same hour: the relay
      // answers a question at 55 s and anything else at once.
      ...(opts.relay ? {
        PermissionRequest: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'http',
                url: `${opts.origin}/hooks/permission-request`,
                headers: { Authorization: `Bearer ${opts.token}` },
                timeout: HOOK_TIMEOUT_SECONDS,
                onFailure: HOOK_ON_FAILURE,
              },
            ],
          },
        ],
      } : {}),
      // The closeout contract, enforced at the one moment it can still be
      // acted on: a session about to end its turn with neither a handoff on
      // the board nor a declared outcome is told exactly what to do instead
      // of exiting into a halt — and, a session that is ending its work, is
      // held once on its phase's red fast lines (measured-console phase 6,
      // C4). Fail-open whatever `onFailure` says: the CLI does not apply the
      // field to `Stop` (a Stop hook that cannot run would hold the session for
      // ever), so the console being unreachable means the session stops, and
      // the runner's own exit-time check remains the load-bearing layer. Never
      // a safety mechanism: `deny` above is that, and profiles never move it.
      // A compaction, measured (A10): both events to one route, which reads
      // `hook_event_name`. They answer `{}` and decide nothing — `onFailure`
      // is the wall's like every hook here: with the console down a session's
      // tool calls wait anyway (B3), so its compaction waits with them.
      ...(opts.compactionHooks ? Object.fromEntries((['PreCompact', 'PostCompact'] as const).map((event) => [event, [
        {
          hooks: [
            {
              type: 'http',
              url: `${opts.origin}/hooks/compact`,
              headers: { Authorization: `Bearer ${opts.token}` },
              timeout: COMPACT_HOOK_TIMEOUT_SECONDS,
              onFailure: HOOK_ON_FAILURE,
            },
          ],
        },
      ]])) : {}),
      Stop: [
        {
          hooks: [
            {
              type: 'http',
              url: `${opts.origin}/hooks/stop`,
              headers: { Authorization: `Bearer ${opts.token}` },
              timeout: HOOK_TIMEOUT_SECONDS,
              onFailure: HOOK_ON_FAILURE,
            },
          ],
        },
      ],
    },
  };
}

/**
 * Write the settings where only this user can read them.
 *
 * `--settings` takes a file or a JSON string, and a string would put the run
 * token in argv, which `ps` shows to every account on the machine. A 0600 file
 * in the state directory does not.
 */
export function writeSettingsFile(runId: string, settings: Record<string, unknown>): string {
  const dir = join(INSTANCE_STATE_DIR, 'settings');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `run-${runId}.json`);
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  // writeFileSync's mode is only applied on create; an existing file keeps its
  // own, so set it explicitly rather than trusting the happy path.
  chmodSync(path, 0o600);
  return path;
}

/**
 * Delete every per-run settings file that does not belong to a run in `keep`.
 *
 * The sibling of `pruneMcpConfigs`, swept by the same two callers, and here for
 * the same reason: the comment above says a settings STRING would put the run
 * token in argv where `ps` shows it to the machine, and the file is how that is
 * avoided — but nothing ever deleted the file, so the token it carries simply
 * moved from a process listing to a permanent one. Best effort, never throws.
 */
export function pruneSettingsFiles(keep: Iterable<string>): string[] {
  const live = [...keep];
  return sweepSettings((name) => !live.some((runId) => ownsSettingsFile(runId, name)));
}

/**
 * The settings variant a plan-mode session loads (control-tower phase 11):
 * `run-<id>-plan.json` beside the run's own, carrying the relay's
 * `PermissionRequest` hook. See `RunnerControl.planHostSettingsPath`.
 */
export const PLAN_HOST_SETTINGS_SUFFIX = '-plan';

/**
 * The settings variant ONE phase's session loads when its plugin set switches
 * plugins on (measured-console phase 27): `run-<id>-p<N>.json`, or
 * `run-<id>-plan-p<N>.json` for a plan-mode phase's host variant — the run's
 * own file stays exactly what every other session loads, because a set is one
 * phase's and never a union across phases.
 */
export function phasePluginsSettingsName(runId: string, phase: number, planHost = false): string {
  return `${runId}${planHost ? PLAN_HOST_SETTINGS_SUFFIX : ''}-p${phase}`;
}

/** Whether `name` (a file in the settings directory) is one of `runId`'s: its own, its plan-host variant, a phase's. */
export function ownsSettingsFile(runId: string, name: string): boolean {
  if (name === `run-${runId}.json` || name === `run-${runId}${PLAN_HOST_SETTINGS_SUFFIX}.json`) return true;
  const prefix = `run-${runId}`;
  if (!name.startsWith(prefix)) return false;
  return new RegExp(`^(?:${PLAN_HOST_SETTINGS_SUFFIX})?-p\\d+\\.json$`).test(name.slice(prefix.length));
}

/**
 * The run's `enabledPlugins` with one phase's set switched on (measured-console
 * phase 27): the ids `resolvePhasePlugins` enabled, added — a seed entry the
 * default held back OFF raised for this phase (#751) — and never raising the
 * entry the run's answer turned OFF on purpose, the installed copy of the
 * console's own skill. Absent when neither says anything.
 */
export function withPhasePlugins(
  base: Readonly<Record<string, boolean>> | undefined, ids: readonly string[] | undefined,
): Record<string, boolean> | undefined {
  if (!ids?.length) return base ? { ...base } : undefined;
  const out: Record<string, boolean> = { ...(base ?? {}) };
  for (const id of ids) if (id !== CONSOLE_PLUGIN_ID) out[id] = true;
  return out;
}

/** One run's settings files (its own, its plan-host variant, its phases'). The runner's own sweep — see `dropMcpConfigsFor`. */
export function dropSettingsFileFor(runId: string): string[] {
  return sweepSettings((name) => ownsSettingsFile(runId, name));
}

function sweepSettings(shouldDelete: (name: string) => boolean): string[] {
  const dir = join(INSTANCE_STATE_DIR, 'settings');
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];   // never created, or already gone
  }
  const removed: string[] = [];
  for (const name of names) {
    if (!name.startsWith('run-') || !shouldDelete(name)) continue;
    try {
      unlinkSync(join(dir, name));
      removed.push(name);
    } catch (error) {
      log.warn('run.settings.prune-failed', { file: name, error: (error as Error).message });
    }
  }
  return removed;
}
