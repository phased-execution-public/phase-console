# For maintainers of this repository

The release gate, the publishing scripts and the rehearsals. They belong to whoever maintains this
tree; a session working a plan meets them only in `references/scripts.md` §For maintainers, which points
here. The release contract is `docs/releasing.md`.

- `scripts/gates.sh
  [--quick] [--list] [--ci] [--build] [--drain[=scope]] [--drain-owner SLUG:PHASE] [--keep-going] [--verbose] [--install-hook] [--help]` — the
  release gate, on this machine, every suite once: the one client build per commit,
  bash engine, engine parity, the server and client suites, both typechecks, lint, format, the
  real-browser tour (`viewer/e2e`), the scrub and the tarball assertions, in that order;
  `--quick` is the cheap subset, `--list` prints the plan; the full matrix refuses a dirty tree, and a
  green run on a HEAD that did not move records the sha and a JSON of what it ran in the common gitdir
  (`scripts/gates-marker.sh`, sourced, is where and the one reader the hook and the release script share);
  `--drain` holds every console's new lanes and heavy seats and waits up to 60 minutes for live lanes to settle,
  releasing on every exit — the hold names its owner (`--drain-owner <slug>:<phase>`, else `PE_SLUG`/`PE_PHASE`: that
  phase, short read-only sessions and a judgement answer are never held), ends its quiet part after
  `GATES_HOLD_MAX_S` seconds (default 18000) and is `--drain=scope` from the start: it then binds only plans
  that reach this repository (`docs/releasing.md` §How a change becomes an update); each stage prints at most three lines — green
  its name and seconds, red its failing ids and its log's path — and `--verbose` adds a red stage's last
  40 log lines; `tests/run-tests.sh` likewise prints counts and failing names, its full TAP in a log
  under `$TMPDIR`; `--install-hook` points the clone's
  `core.hooksPath` at `scripts/git-hooks/` so a push to `main` or a tag runs the full matrix and any
  other ref the quick one (`PHASE_CONSOLE_SKIP_GATES=1` skips, and says so).
- `node viewer/scripts/stress-files.mjs [--copies K] [--rounds R] [--load N] [--minutes M]
  [--commit SHA [--trees DIR] | --tree DIR] [--json FILE] <file>…` — the load tester a red proof
  cites: `--copies 12` concurrent copies each running `node --test` on the named files, `--rounds 5`,
  `--load` cores of busy-loop processes beside them, `--minutes 10` per-file bound (a cut copy counts
  as cut, not green), `--commit SHA` on a `git archive` export kept under `--trees` (outside OS temp,
  so a heartbeat-reading base writes its `lastSeenAt`), `--tree DIR` for another checkout, `--json`
  writes the rows. Red = non-zero exit, a signal, or a ledger row with fewer tests finished than
  enqueued; each copy and load gets its own process group. The suite's `test` script and the gate's
  `NODE_TEST_BOUND` preload `./test/flush-stdout.mjs`, which makes a test child's stdout and
  stderr blocking on macOS, so a child's last results are not dropped at `--test-force-exit`.
  `docs/releasing.md` is the contract.
