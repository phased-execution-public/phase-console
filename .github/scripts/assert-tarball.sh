#!/usr/bin/env bash
# Assert the npm tarball's contents: everything the console needs at runtime is
# present, and nothing that must never ship is inside. The `files` allowlist in
# package.json is the intent; THIS is the proof — npm-packlist behavior has
# shifted across npm versions, so never trust the allowlist alone.
#
#   assert-tarball.sh <path-to-tgz>
set -uo pipefail

tgz="${1:?assert-tarball.sh needs the tarball path}"
[ -f "$tgz" ] || { echo "no such tarball: $tgz" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

list="$(mktemp)"
trap 'rm -f "$list"' EXIT
tar -tzf "$tgz" > "$list"

fail=0

# Runtime file set — see the packaging plan. server/index.js is the
# pre-stripped entry for installs that land under node_modules.
for p in \
  "viewer/client/dist/index.html" \
  "viewer/client/dist/sw.js" \
  "viewer/client/dist/.build-rev" \
  "viewer/server/index.ts" \
  "viewer/server/index.js" \
  "viewer/server/platform.ts" \
  "viewer/server/vetted-bash.ts" \
  "viewer/server/connectivity-probe.ts" \
  "viewer/server/registry-file.ts" \
  "viewer/server/watch-refs.ts" \
  "viewer/server/watch-scheduler.ts" \
  "viewer/server/watch-unit.ts" \
  "viewer/server/declared-probe.ts" \
  "viewer/server/load-reading.ts" \
  "viewer/server/jobs-cli.ts" \
  "viewer/server/health-series.ts" \
  "viewer/server/read-meter.ts" \
  "viewer/server/runner/run-index.ts" \
  "viewer/server/http/page-reads.ts" \
  "viewer/server/api/wire-frames.ts" \
  "viewer/server/runner/reap.ts" \
  "viewer/server/runner/suite-ledger.mjs" \
  "viewer/server/turn/guard.ts" \
  "viewer/server/permissions/walls.ts" \
  "viewer/server/turn/fold.ts" \
  "viewer/server/turn/index.ts" \
  "viewer/server/turn/evidence.ts" \
  "viewer/server/turn/verdict.ts" \
  "viewer/server/turn/checker.ts" \
  "viewer/server/turn/handled.ts" \
  "viewer/server/turn/headline.ts" \
  "viewer/server/turn/round.ts" \
  "viewer/server/turn/plan-items.ts" \
  "viewer/server/turn/guide-file.ts" \
  "viewer/server/turn/compose.ts" \
  "viewer/server/turn/packs.ts" \
  "viewer/server/turn/first-seen.ts" \
  "viewer/server/turn/settled.ts" \
  "viewer/server/turn/run-requests.ts" \
  "viewer/server/turn/stale.ts" \
  "viewer/server/turn/terminal-question.ts" \
  "viewer/server/turn/session-prompt.ts" \
  "viewer/server/sessions/turn-state.ts" \
  "viewer/server/parse/errands.ts" \
  "viewer/server/owner/door.ts" \
  "viewer/server/owner/passkey.ts" \
  "viewer/server/owner/registry.ts" \
  "viewer/server/owner/session.ts" \
  "viewer/server/owner/requests.ts" \
  "viewer/server/owner/presses.ts" \
  "viewer/server/permissions/grants.ts" \
  "viewer/server/verify-watch.ts" \
  "viewer/server/debug/index.ts" \
  "viewer/server/debug/sources.ts" \
  "viewer/server/debug/deps.ts" \
  "viewer/server/platform.js" \
  "viewer/server/vetted-bash.js" \
  "viewer/server/fallback-sw.js" \
  "viewer/server/accounts/index.ts" \
  "viewer/server/accounts/workspace.ts" \
  "viewer/server/mcp/index.ts" \
  "viewer/server/mcp/store.ts" \
  "viewer/server/mcp/credentials.ts" \
  "viewer/server/mcp/health.ts" \
  "viewer/server/mcp/catalog.ts" \
  "viewer/server/mcp/config.ts" \
  "viewer/server/issues/index.ts" \
  "viewer/server/issues/inventory.ts" \
  "viewer/server/issues/fetch.ts" \
  "viewer/server/issues/prompt.ts" \
  "viewer/server/issues/fixes.ts" \
  "viewer/server/mcp/login.ts" \
  "viewer/server/accounts/index.js" \
  "viewer/server/accounts/usage.ts" \
  "viewer/server/accounts/transcripts.ts" \
  "viewer/server/accounts/learned.ts" \
  "viewer/server/accounts/entitlement-probe.ts" \
  "viewer/server/accounts/keep-alive.ts" \
  "viewer/server/launcher.ts" \
  "viewer/server/launcher.js" \
  "viewer/server/host-open.ts" \
  "viewer/server/host-open.js" \
  "viewer/server/hooks-install.ts" \
  "viewer/server/hooks-install.js" \
  "viewer/server/pty/broker.ts" \
  "viewer/server/pty/broker.js" \
  "viewer/server/pty/client.ts" \
  "viewer/server/pty/client.js" \
  "viewer/server/pty/protocol.ts" \
  "viewer/server/pty/scrollback.ts" \
  "viewer/server/pty/spawn-helper.ts" \
  "viewer/shared/scope.js" \
  "viewer/shared/price-book.js" \
  "viewer/shared/money-model.js" \
  "viewer/shared/landing-model.js" \
  "viewer/shared/issues-model.js" \
  "viewer/shared/issue-modes.js" \
  "viewer/shared/launch-presets.js" \
  "viewer/shared/human-step-model.js" \
  "viewer/shared/turn-model.js" \
  "viewer/shared/guide-grammar.js" \
  "viewer/shared/proof-words.js" \
  "viewer/shared/instances.mjs" \
  "viewer/shared/installed-plugins.js" \
  "viewer/shared/plugin-sets.js" \
  "viewer/shared/recovery-model.js" \
  "viewer/shared/halt-categories.js" \
  "viewer/shared/situation-model.js" \
  "viewer/shared/decisions-model.js" \
  "viewer/shared/cli-tools.js" \
  "viewer/shared/ladder-model.js" \
  "viewer/shared/attention-model.js" \
  "viewer/shared/run-lifecycle.js" \
  "viewer/shared/outcome-schema.js" \
  "viewer/shared/quarantine-model.js" \
  "viewer/shared/verb-model.js" \
  "viewer/shared/door-model.js" \
  "viewer/shared/supervisor-model.js" \
  "viewer/shared/ci-refusal.js" \
  "viewer/shared/fact-map.js" \
  "viewer/shared/evidence-model.js" \
  "viewer/shared/routes.js" \
  "viewer/shared/wire/accounts.js" \
  "viewer/shared/wire/common.js" \
  "viewer/shared/wire/debug.js" \
  "viewer/shared/wire/fleet.js" \
  "viewer/shared/wire/issues.js" \
  "viewer/shared/wire/mcp.js" \
  "viewer/shared/wire/notifications.js" \
  "viewer/shared/wire/plans.js" \
  "viewer/shared/wire/policy.js" \
  "viewer/shared/wire/queue.js" \
  "viewer/shared/wire/repo.js" \
  "viewer/shared/wire/runs.js" \
  "viewer/shared/wire/sessions.js" \
  "viewer/shared/wire/state.js" \
  "viewer/shared/wire/system.js" \
  "viewer/shared/wire/turn.js" \
  "viewer/shared/diff.js" \
  "viewer/shared/run-settings.js" \
  "viewer/shared/status-vocab.js" \
  "viewer/shared/status-model.js" \
  "viewer/shared/bays.js" \
  "viewer/shared/budget-model.js" \
  "viewer/shared/status-notes.js" \
  "viewer/shared/status-meanings.js" \
  "viewer/shared/plan-vocab.js" \
  "viewer/shared/ops-vocab.js" \
  "viewer/shared/account-standing.js" \
  "viewer/shared/task-model.js" \
  "viewer/shared/schedule-policy.js" \
  "viewer/shared/projection.js" \
  "viewer/shared/worktree-model.js" \
  "viewer/shared/automation-model.js" \
  "viewer/shared/heavy-words.js" \
  "viewer/shared/orchestration-model.js" \
  "viewer/shared/queue-model.js" \
  "viewer/shared/capability-model.js" \
  "viewer/shared/prefs-model.js" \
  "viewer/server/inbox.ts" \
  "viewer/server/gate-delegations.ts" \
  "viewer/server/analysis/spend.ts" \
  "viewer/server/analysis/week-report.ts" \
  "viewer/server/analysis/phase-report.ts" \
  "viewer/server/runner/models.ts" \
  "viewer/server/runner/liveness.ts" \
  "viewer/server/runner/shell-reading.ts" \
  "viewer/server/runner/classify-cli.ts" \
  "viewer/server/runner/unpushed.ts" \
  "viewer/server/runner/defer-step.ts" \
  "viewer/server/runner/manifest-verdict.ts" \
  "viewer/server/runner/session-record.ts" \
  "viewer/server/runner/wait-budget.ts" \
  "viewer/server/runner/queue-episodes.ts" \
  "viewer/server/runner/boarding-order.ts" \
  "viewer/server/runner/run-paths.ts" \
  "viewer/server/runner/supersede.ts" \
  "viewer/server/runner/tree-state.ts" \
  "viewer/server/runner/scope-drift.ts" \
  "viewer/server/actor.ts" \
  "viewer/server/api/actor.ts" \
  "viewer/server/api/build-check.ts" \
  "viewer/server/api/loopback.ts" \
  "viewer/server/start-ceiling.ts" \
  "viewer/server/runner/rulings.ts" \
  "viewer/server/runner/proofs.ts" \
  "viewer/server/runner/artefacts.ts" \
  "viewer/server/runner/verify-ledger.ts" \
  "viewer/server/runner/verify-select.ts" \
  "viewer/server/runner/ports.ts" \
  "viewer/server/runner/port-bound.ts" \
  "viewer/server/runner/ultrareview.ts" \
  "viewer/shared/policy-model.js" \
  "viewer/server/runner/policy.ts" \
  "viewer/server/runner/loads.ts" \
  "viewer/server/runner/graph-refresh.ts" \
  "viewer/server/prelude.ts" \
  "viewer/server/credentials-probe.ts" \
  "viewer/server/trace.ts" \
  "viewer/server/shell.ts" \
  "viewer/server/git-trace.ts" \
  "viewer/server/git-guard.ts" \
  "viewer/server/counters.ts" \
  "viewer/shared/message-model.js" \
  "viewer/server/doctor.ts" \
  "viewer/server/skill-copy.ts" \
  "viewer/server/skill-copy.js" \
  "viewer/server/plugin-tree.ts" \
  "viewer/server/plugin-tree.js" \
  "viewer/server/seed.ts" \
  "viewer/server/seed.js" \
  "viewer/server/hookify.ts" \
  "viewer/shared/relay-model.js" \
  "viewer/server/relay.ts" \
  "viewer/server/relay-host.ts" \
  "viewer/server/relay-host.js" \
  "viewer/server/cli-init.ts" \
  "viewer/server/shutdown.ts" \
  "viewer/shared/fleet-model.js" \
  "viewer/server/fleet.ts" \
  "viewer/shared/poll-loop.js" \
  "viewer/shared/phase-clocks.js" \
  "viewer/shared/lock-model.js" \
  "viewer/server/locks.ts" \
  "viewer/server/runner/usage.ts" \
  "viewer/server/runner/verify-review.ts" \
  "bin/doctor-verb.mjs" \
  "bin/sessions-verb.mjs" \
  "bin/diagnostics-verb.mjs" \
  "bin/report-verb.mjs" \
  "bin/run-verb.mjs" \
  "bin/owner-verb.mjs" \
  "bin/grants-verb.mjs" \
  "bin/mcp-verb.mjs" \
  "bin/stray-consoles.mjs" \
  "viewer/server/retention.ts" \
  "viewer/server/retention-policy.ts" \
  "viewer/server/debug/bundle.ts" \
  "viewer/server/debug/tar.ts" \
  "scripts/models.env" \
  "viewer/scripts/check-stamp.mjs" \
  "viewer/run" \
  "viewer/package.json" \
  "scripts/phase-graph.sh" \
  "scripts/validate.sh" \
  "scripts/next-phase-prompt.sh" \
  "scripts/phase-lock.sh" \
  "scripts/phase-lane.sh" \
  "scripts/guard-hook.sh" \
  "scripts/new-plan.sh" \
  "scripts/new-handoff.sh" \
  "scripts/qa-record.sh" \
  "scripts/qa-mode.sh" \
  "scripts/wait-budget.sh" \
  "scripts/decisions.sh" \
  "scripts/phase-outcome.sh" \
  "scripts/phase-tasks.sh" \
  "scripts/repair-artefacts.sh" \
  "scripts/gate-approve.sh" \
  "scripts/close-plan.sh" \
  "scripts/amend-plan.sh" \
  "scripts/handoff-status.sh" \
  "scripts/phase-landing.sh" \
  "scripts/scope.sh" \
  "scripts/cmd-ref.sh" \
  "scripts/instance.sh" \
  "scripts/session-hook.sh" \
  "scripts/sizing.env" \
  "scripts/mcp.env" \
  "scripts/plugin-sets.env" \
  "scripts/gates.env" \
  "scripts/verify.env" \
  "scripts/lints.env" \
  "scripts/decisions.env" \
  "scripts/landing.env" \
  "scripts/messages.env" \
  "scripts/issues.env" \
  "scripts/human-steps.env" \
  "scripts/turn.env" \
  "scripts/permission.env" \
  "scripts/skill-api.env" \
  "scripts/build-plugin-tree.mjs" \
  "hooks/hooks.json" \
  "templates/plan.md" \
  "templates/handoff.md" \
  "templates/INDEX.md" \
  "references/qa-method.md" \
  "references/mode-plan.md" \
  "references/mode-phase-start.md" \
  "references/mode-phase-finish.md" \
  "references/scripts.md" \
  "assets/report-template.md" \
  "bin/phase-console" \
  "bin/phase-console.mjs" \
  "bin/btw" \
  "start" \
  "SKILL.md" \
  "LICENSE" \
  "README.md" \
  "package.json"; do
  grep -q "^package/$p\$" "$list" || { echo "MISSING from tarball: $p" >&2; fail=1; }
done


# One deliberate carve-out from the never-ship set below. `viewer/client/src/`
# is forbidden because it is unbuilt SOURCE; a font licence is not source, and
# the SIL OFL requires it to travel with the .woff2 files the client bundles
# into `client/dist/`. Named exactly and to the file, so the rule still catches
# the next .tsx that wanders into the allowlist.
scan="$(mktemp)"
trap 'rm -f "$list" "$scan"' EXIT
grep -vxF "package/viewer/client/src/assets/fonts/OFL.txt" "$list" > "$scan"

# Never-ship set. CLAUDE.md guards local repo guidance; the middle entries guard
# the shared/ modules NOTHING under server/ imports from creeping in.
# `status-vocab` left this list in Phase 6: server/inbox.ts imports its
# `isLiveStatus` rather than keeping a private copy, so it must ship.
# `launch-presets` left it in control-tower phase 123: the plan author
# (`server/pro/issues/author.ts`, phase 120) builds a plan's `## Decisions` from
# the launch form's preset table, so it ships — in the free tarball too, which
# this list also gates.
# `status-model` and `status-notes` left it in control-tower phase 88: the
# "is waiting" push says `waitSentence`, the sentence every run surface prints.
# `assets/console.gif` is 34 MB of demo screencast: every npm install and every
# Homebrew bottle paid for it to sit unread on disk, so the README links a
# hosted copy and the allowlist names `assets/report-template.md` instead of
# the whole directory.
for a in \
  "viewer/test/" \
  "viewer/e2e/" \
  "viewer/playwright.config.ts" \
  "viewer/client/src/" \
  "assets/console.gif" \
  "viewer/client/public/" \
  "viewer/vite.config.ts" \
  "viewer/tsconfig.json" \
  "viewer/scripts/stamp-build.mjs" \
  "viewer/scripts/build-rev.mjs" \
  "viewer/scripts/check-dist.mjs" \
  "viewer/scripts/verify-dist.mjs" \
  "viewer/scripts/precompress.mjs" \
  "viewer/scripts/replay-poll-guard.mjs" \
  "docs/" \
  "tests/" \
  "evals/" \
  ".github/" \
  ".claude-plugin/" \
  "package-lock.json" \
  "CLAUDE.md" \
  "viewer/shared/setup-prompts" \
  "viewer/shared/console-model" \
  "viewer/shared/phase-model" \
  "viewer/shared/route-meta" \
  "viewer/shared/interval-format" \
  "viewer/shared/sw-push"; do
  if grep -q "package/$a" "$scan"; then
    echo "MUST NOT ship, but is in tarball: $a" >&2
    fail=1
  fi
done

# ---- the client is HEAD's (measured-console phase 7, the audit's C3) ----------
# `npm pack` packs whatever viewer/client/dist holds, and dist is gitignored, so
# only its stamp says which commit the client was built from — the v7.1.0 Pro
# Release shipped the 7.0.0 client that way (#358). The packed `.build-rev` must
# name HEAD of the tree this gate belongs to; PC_EXPECT_BUILD_REV names it when
# the pack ran in a stage with no .git of its own (pack-and-assert.sh --dist).
expect="${PC_EXPECT_BUILD_REV:-$(git -C "$ROOT" rev-parse HEAD 2>/dev/null)}"
packed="$(tar -xzOf "$tgz" package/viewer/client/dist/.build-rev 2>/dev/null | tr -d '[:space:]')"
if [ -z "$expect" ]; then
  echo "tarball: no git checkout here names HEAD, so the packed .build-rev (${packed:-missing}) is not compared" >&2
elif [ "$packed" != "$expect" ]; then
  echo "STALE CLIENT in tarball: viewer/client/dist/.build-rev is ${packed:-missing}, not HEAD $expect" >&2
  fail=1
fi

if [ "$fail" -eq 0 ]; then
  echo "tarball assertions PASS ($(wc -l < "$list" | tr -d ' ') files)"
fi
exit "$fail"
