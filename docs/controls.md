# What you control

This is the part most people miss. The plan is a plain markdown file, and a handful of lines in it are
**read by the engine**. Change a line, change the behaviour. You can ask Claude for any of these in
plain language at plan time, or edit the file yourself afterwards.

## The control surface at a glance

| You want to… | Put this in the plan | Where |
|---|---|---|
| Choose the executing model | `**Target model:** claude-opus-5` | `## Session budget` |
| Change how much work fits a session | `**Budget:** ~200K weight/session` | `## Session budget` |
| Use a different model for one phase | `- **Model:** haiku` | that `### Phase N` block |
| Say how big a phase is | `- **Size:** S` \| `M` \| `L` | that `### Phase N` block |
| Turn QA on | `**QA gate:** on` | `## Session budget` |
| Turn QA off explicitly | `**QA gate:** off` | `## Session budget` |
| Commit to a specific branch | `**Branch:** feature/checkout` | `## Session budget` |
| Force skills into every session | ``**Skills (every session):** `design-system` `` | `## Session budget` |
| Name the MCP servers every session needs | ``**MCP servers (every session):** `context7` `` | `## Session budget` |
| Add a server only one phase needs (UNIONED with the plan's) | ``- **MCP:** `github` `` | that `### Phase N` block |
| Park rather than continue when a server will not connect | `**MCP policy:** require` | `## Session budget` |
| Carve one phase out of a plan-wide `require` | `- **MCP policy:** continue` | that `### Phase N` block |
| Turn QA off (or on) for ONE phase | `- **QA:** off` \| `on` — the phase's word beats the plan's | that `### Phase N` block |
| Say which repos a phase touches (its **scope** — what decides concurrency) | the `Repos` column; empty means `all`, which makes the phase run alone | `## Phase graph` table |
| Say a phase depends on others | the `Depends on` column | `## Phase graph` table |
| Block a phase behind something external | `*(GATED)*` + `- **Gates (must clear first):** …` (numbered steps for human gates) | that `### Phase N` heading |
| Say who can clear that gate | `- **Gate-check:** ai <check>` (a session — prefer) \| `manual <who>` (a person) \| `date 2026-09-01` (itself) | that `### Phase N` block |
| Clear / approve a gate (any kind) | the phase page's **Gate card**, or `gate-approve.sh <slug> <N> --by <who>` | the console · `docs/handoffs/<slug>/gate-status.md` |
| Retire a plan nobody will finish | `status: abandoned` + a reason — set it with `close-plan.sh` | the plan's frontmatter |
| Bring a retired plan back | `close-plan.sh <slug> --reopen` | the plan's frontmatter |
| Put a console run on one work branch | Settings ▸ Automation ▸ Branch (or the launch form) | the console |
| Give a run its own checkout, so two plans in one repo drive at once | the launch form ▸ *Give this run its own checkout* (needs the work branch) | the console |
| Say what a finished branch becomes | the launch form ▸ *When the plan completes* — PR · merge queue · integration · keep | the console |
| Cut this run's branch from a chosen base, cap the runs beside it, say what becomes of its checkouts | the launch form ▸ *Branch and checkout* ▸ **Base branch** · **Runs beside it in the repository** · **When the run settles, its checkouts** — each speaks only where the plan's `**Base branch:**` / `**Repo capacity:**` / `**Worktree retention:**` line is silent, and each opens on the Settings ▸ Automation default; the base is refused (`409`) once the branch exists, the cap is clamped to the console's own | the console · the plan |
| Read where every lane was cut from | a plan's Phases table and its Run view's git fold ▸ the branch's title — *Cut from `<ref>` at `<sha>` (which git arm; who declared it)*, from the run record's `base` | the console |
| See that a lane's tree is locked | the Run view's git fold ▸ **locked by the console** (or **locked by hand**), its title the `git worktree lock` reason, on git's word (`ChildRef.locked`); absent means no lock | the console |
| Bring a stack up before a phase can be proved | `- **Setup:**` in that `### Phase N` block (or one `**Setup (every phase):**` line in §Session budget) | the plan |
| How long a session may sit on its OWN background job before the console parks it — measured on the wait CHAIN (calls of one probe, each within `WAIT_CHAIN_GAP_MS`, 3 min, of the last), so the wait procedure's 10-minute slices add up; silent until then, one push when it passes | Settings ▸ Automation ▸ `stallLocalJobMs` (45 min shipped) | the console |
| Bound the console's own checkouts (cap, setup command, `.env` copy, branch reclaim) | Settings ▸ Automation (shown only while isolation is on) | the console |
| Delete a run's `pe/*` branches once their PR has merged | Settings ▸ Automation | the console |
| Open a PR when the plan completes | Settings ▸ Automation ▸ Open a PR (needs the work branch) | the console |
| Queue runs whose repos overlap | Settings ▸ Automation ▸ Repository guard | the console |
| Let the console heal a stopped run by itself | Settings ▸ Automation ▸ Auto-recover halted runs (and the ladder card's toggles) | the console |
| Bound what it may spend by itself | Settings ▸ Automation · the ladder ▸ Caps (rungs and dollars per phase / run / day) | the console |
| See who is in the repository, and queue behind them | Settings ▸ Automation ▸ Session presence ▸ Install (or `phase-console install-hooks`) | the console · `~/.claude/settings.json` |
| Answer every decision a run could ask BEFORE it starts | the launch form's **Decisions** stage: the manifest with each row's state, the five pre-spawn probes (accounts · MCP · credentials · delivery · verification commands — approve an exact command or waive a check, once, before anything spawns), the four required answers (`resumeOnRestart`, `relay`, the accounts with their minimum headroom, the acknowledged waivers) and the one recorded override (`run.manifest-override`); the start door answers 409 on an open blocking row (`GET /api/run/<slug>/prelude` is the same computation) | the console · the plan's `## Decisions` |
| Check a console and its machine by hand | `phase-console doctor [instance] [--json]` — the prelude's probes with no plan in front of them, then the machine, one row each: `accounts`, `mcp`, `credentials` (the machine `claude` login), `delivery`, `hooks`, `cli` (the Claude CLI version against the relay floor), `gh` (`gh auth status`), `environment` and `console`. It asks the console answering on the instance's port (`GET /api/doctor`, which is what `--json` prints); with none it reads the state directory and the machine (`mode: offline`), and a row only a running console can answer says `skip`, never `ok`. PATH advisories print as `↳` warnings under their row, not failures. Exit 1 names the first failing row that blocks — `accounts`, `credentials`, `hooks`, `environment`, or `console` when the console answers and reports itself degraded | the console · the machine |
| Answer a decision class for every plan on this console | Settings ▸ Automation ▸ Policy answers — the policy table's rows (one control each, the closed words or one line of text), with a plan picker that shows that plan's own row and the answer in force with its source; every change is `policy.changed {key, from, to, by}` | the console (`policy.<key>`) |
| Keep what a session decided | a keyed ruling (`phase-outcome.sh … ruling --needs <key>`) is an inbox row with **Remember for this plan** (a `## Decisions` row, source `ruling`, through `decisions.sh promote`) and — when its words are an answer the console can hold — **Remember on this console** (`policy.<key>`); the session itself can do the first with `--remember plan` and ask for the second with `--remember global` (`POST /api/run/<slug>/rulings/<id>/remember {scope: plan\|global}`) | the inbox · the plan's twin · the console |
| Answer a relayed question the same way on every run | Settings ▸ Automation ▸ Policy answers ▸ **Relay rules** (`relayRules`), or **Remember as a relay rule** on an answered question's inbox row (`{scope: rule}` on the same route) — see [Relayed questions and relay rules](#relayed-questions-and-relay-rules) | the console · the inbox |
| Answer a lane's session that stopped to ask you | the inbox's session-ask row on an autopilot lane ▸ **Answer it** — your words reach that lane's session as an instruction (`POST /api/run/<slug>/steer {phase, instruction}`, `--allow-run`) | the inbox |
| See how often a person was asked, and how often auto-grant answered instead | Insights ▸ **Who was asked** — the instance's `approvals/counter.json` (`raised`, `autoGranted`, `since`, `lastRaisedAt`), carried by `GET /api/state` as `approvals` with the `pending` count beside it | the console |
| Know when the policy in force cannot ask, or the deny wall is struck | Settings ▸ Permissions shows an acknowledgeable banner per advisory (`ask-empty` · `deny-struck`), logged once per boot as `policy.advisory`, carried by `GET /api/policy` as `advisory`, acknowledged with `POST /api/policy/advisory/acknowledge {kind}` against the rules it named | the console |
| See every act only you can do, in one place | **Your turn**: `#/turn` (`#/approve` and a push land on it) — six sections, each item with why only you, its guide as steps, how it will be checked and one primary action; see [Your turn](#your-turn-what-only-a-person-can-do) | the console |
| Answer a decision, decline an item, ask about it, attach evidence | the item's card — `POST /api/human-steps/<id>/answer`, `…/decline`, `…/ask`, `…/evidence`; an answer resumes each waiting session once | the console |
| Have a person's act checked | the item's *I've done this — check* (`POST /api/human-steps/<id>/check`); Settings ▸ Automation ▸ *Check what a command cannot*, *Checking model and effort* and *Send to the owner after* | the console |
| Answer a permission the AI lacks | the permission item's **Grant** — *This call* · *This phase* · *This plan* · *This repository* · *Always* — or *I'll do it myself* or *Deny* (`POST /api/human-steps/<id>/grant`, `…/convert`, `…/deny`); the never list offers no grant | the console · `grants.ndjson` |
| See what was granted, and take it back | Settings ▸ Permissions ▸ **Grants**, or `phase-console grants list`, `grants revoke <id>`, `grants revoke-all` (`GET /api/permissions/grants`, `POST /api/permissions/grants/<id>/revoke`, `POST /api/permissions/grants/revoke-all`) | the console |
| Prove a press is yours | an owner key: `phase-console owner enroll`, then Settings ▸ Permissions ▸ **Owner keys**; `owner status` reads the door and `owner lock` ends every owner session | the console · `owner-doors.json` |
| Stop the console, as hard as you mean it | Settings ▸ This instance ▸ **Shut down** (`mode: exit`) or **Stay off…** (`mode: unload`) — each opens a dialog listing what the console is holding; see [Shutting the console down](#shutting-the-console-down) | the console |
| Send every announcement to a chat channel | Settings ▸ Notifications ▸ Channels (needs `--allow-webhooks`) | the console · `docs/webhooks.md` |
| Let the console push a finished phase's branch | start it with `--allow-publish` AND let the plan's `permission.destructive` row allow `git push` — both, or the landing parks with `phase.landing-push-refused`; `phase-console doctor` has a `publish` row saying whether a push is possible at all | the start command · the plan's `## Decisions` |





Four more settings decide how a run's sessions live — the first three the run's own, on the launch form
and its settings sheet, the last a console preference:

- **Who compacts a long session** (`compaction`, console-token-usage C1): `native` — the default — lets
  Claude Code compact a session at `compactionWindow` (350,000 tokens, which the CLI, keeping about 33K
  in reserve, reaches near 317K — the bottom of the measured cost curve; 100,000 is the CLI's floor),
  capped at the model's own window, with the 0.6× notice judged against that window;
  `auto` leaves the CLI its own tuned window (since CLI 2.1.334, 400K on a 1M model — what every run got
  before); `console` tells the CLI the model's whole window, so the console wraps a session up at 0.6× of
  it and checkpoints it at 0.8× before the CLI can compact; `alternate` gives odd phases `native`, so one
  run measures both. An operator's per-phase choice, then a phase's `- **Compaction:**` bullet, then a
  plan's `**Compaction:**` line outrank the run's word (`references/plan-format.md`); each phase spawn
  journals what it got (`phase.compaction-arm`), and a compaction is journalled `phase.compaction` with
  the tokens before and after.
- **claude.ai connectors** (`claudeAiConnectors`, console-token-usage C2): off — the default — spawns
  every session of the run with `ENABLE_CLAUDEAI_MCP_SERVERS=false`, so the account's claude.ai
  connectors and their instructions stay out of a session that names no servers of its own; on leaves
  the variable to the machine. A phase may turn them on or off for itself under *Per phase*.
- **What a person's step does to the session** (`humanStepMode`): `defer` — the default on a CLI at
  2.1.306 or later — pauses the session at its `needs-human` call, and when your check passes the
  same session carries on from that call (`phase.deferred`, `phase.deferred-resumed`); `park` ends the
  turn and resumes the phase afterwards, as 8.0 did.
- **What an unattended session loads** (`autopilotLoads`, a console preference): `console-set` — the
  default — loads the console's own skill tree and the plugins you switched on for autopilot, never
  your personal ones; `operator-config` loads whatever the session's config dir loads.

The plan says the rest, each line optional: `**Subagent model:**` (the model of a session's
subagents), `**Verification tier:** impact` (a heavy §Verification line runs the form its diff
selects), and on a phase `- **Fast gate:** off` (the Stop hook does not run its fast lines) and `- **May
delete tests:** yes` (the guard lets its session delete a test file). Their grammar is
`references/plan-format.md`.

### Changing a run's settings mid-run

`POST /api/run/<slug>/settings` patches a run in flight or a stored one, and each field lands when
`SETTING_EFFECTS` (`viewer/shared/run-settings.js`) says — not all of them at the next phase. *Takes
effect now* is the loop's next decision: an admission (`maxParallel`, `maxConcurrentPerRepo`,
`onlyPhases`, `priority`, `runBudgetUsd`), a failure count, a wall (`onLimit`, `accounts`), a rung,
or the permission hook's next call (`permissionProfile`). *From the next phase to board* is a
session's spawn — its model, effort, skills, servers, mode, budget cap — so the session running now
keeps what it started with. *At the next phase-finish* is the reviewers, QA's dispatch and the
landing; *when the run settles* is `settle` and `openPr`; `resumeOnRestart` waits for the console's
next boot. The sheet prints each field's word beside it.

The plan's QA gate is patchable too (`qa`): on needs the body's `confirm: "creates-test-status"` and
`--allow-writes`, creates `test-status.md` with every phase that finished before it recorded `waived`,
and writes the plan's `**QA gate:** on`; off writes the line `off`. The sheet opens while a lane is
still working. What a patch cannot carry is refused BY NAME in one `409` — `refused: [{field, why,
verb?}]` beside the run as it now is — and everything else in it is applied: `gitMode` and
`isolation` while a lane is in flight (re-asserting the value the run already has is never refused),
`qa` without its confirmation, and `accountId`, which moves through its own verb, `switch-account`.
Every patch, live or stored, journals `run.reconfigured {patch, before}` with who asked.

### Who a press is recorded as

Every verb that reaches the console over HTTP — a button, `curl`, the CLI — is recorded under an actor
derived from the request itself (`actorOfRequest`), never from a name the client volunteers alone:

- **`via`** — `cli` when the User-Agent begins `phase-console` or `btw`, otherwise `api`.
- **`origin`** — `local` for a loopback Host, otherwise that hostname.
- **`remoteUser`** — the `tailscale-user-login` header, read only under `--remote` and only for a
  request that did not arrive on loopback; without `--remote` nothing has vouched for it.
- **`by`** — the body's `by` label when it offers one (trimmed, at most 64 characters), else the proxy's
  login, else `operator` for a browser or the CLI, else `script` for anything else. It is only a label.
- **`pressDoor`** (control-tower phase 131) — the door the request came through, decided by what it can
  prove and never by what its body says: `owner`, `device`, `local` or `session`; the console's own writes
  carry `checker` or `console` (the doors are [below](#the-owner-door-and-the-owner-key)). A script that says
  `by: operator` is recorded `local`, with its label.

The app sends no `by` of its own, so a press in the browser reads as `operator` locally and as the
signed-in login through the proxy. Shut down, Stay off, Release, the ruling routes, the account
clearance and the account check all carry this actor into their log lines and journal rows.

### What a press answers

Every verb answers with the act it caused, or refuses with the reason — never `200` and nothing
(control-tower phase 53, #54–#56):

- **Retry, Finish in its own session, Resume with an instruction and Delegate** answer
  `{run, launched}`: the run, the phase, the session it resumed — `null` when it boarded a FRESH one —
  the brief, and `why` the phase's own session was not resumed. A refusal is a `409` with the sentence,
  and the session holding the phase when a live recovery is the reason.
- **A resume the policy will not resume** (a session too large and cold, checkpointed, or declared
  `partial --reason budget|context`) boards a fresh session with the resume brief, your instruction and
  the policy's reason. It used to answer `200` and launch nothing.
- **A person's press sits in the person slot.** Retry — and a resume or closeout boarded fresh — is
  accounted OUTSIDE the automatic ladder: journalled `phase.rung {slot: 'person', by: operator}`, it
  never reads a rung cap and never counts toward one, so the ladder cannot re-park the phase it just
  boarded. Its dollars still count.
- **Delegate to the session** is the lead action for a phase parked `needs-human --needs human-acts` —
  acts the plan keeps for a person. It resumes the phase's session (or boards it fresh) with an
  instruction that the acts are the session's now, and writes a `deviation` ruling under `human-acts`
  naming you (`phase.delegated`). It does not move the permission wall: an act the policy refuses comes
  back as `blocked --needs permission`, and the widen card answers that. Free tier.
- **Pause, Resume (a pause taken back), Hold, Release and Skip** answer `409` when there is no run to
  act on, instead of `200 {run: null}`.
- **Switch account** refuses a target the quota door refuses — retired, a learned wall, a spent
  window — with a `409` before anything is checkpointed. On a live run the switch is journalled, added
  to the run's account pool and saved at once, so it survives the loop's next write.
- **`POST /api/prefs` with a `null` value** returns that key to its shipped default — the one way to take
  an override back. A key with no shipped default is still dropped.
- **A person's moves on an item** answer the item as it now reads, or refuse with the sentence and a
  status: `409` when the item is not open or the verb does not fit its kind, `403` where no grant is offered
  or the door may not make the press, `400` for a body the verb cannot use — a grant at a scope the item does
  not offer, a high grant whose rule was not typed back (`{rule, blast}` carries the server's own blast
  radius), a body that carries a secret.
- **A press an owner key reserves** answers by door (control-tower phase 148). On a console with an owner
  key, a press through a door that may not make it is neither applied nor dropped: it answers `202
  {requested: true, request, error}` and waits on its item as "asked by … — confirm?" for the owner. A
  high-risk press through the owner's door without a touch of the key inside five minutes answers `401` with
  `reassert: true`. With no key, an agent's door — a session's token — answers `403 {error, door, press,
  authority}` before any route runs, logged `owner.door-refused`, unless the plan's manifest names the press;
  with a key, a session's token is recorded as a request like any other door's, and the owner-key routes
  refuse an agent's door either way. A console with no key behaves exactly as before.

## Console automation defaults

The console keeps its automation preferences in Settings ▸ Automation (stored per instance under
`~/.config/phase-console/`). **Ten of them are the opening values a launch surface starts from** —
`attachDefaultSkills`, `qaByDefault`, `gitMode`, `openPrOnComplete`, `isolation`, `settle`,
`reviewEachPhaseByDefault`, `reviewerPolicy`, `autoRecoverByDefault`, `mcpPolicy` (the keys of
`buildPrefs()` in `screens/launch/model/modes.ts`). Each launch can override them for itself, and how many
a given surface even shows depends on its mode — a recovery ticket offers five fields in all, of which
`attachDefaultSkills` is the only one of these ten. The preferences are where "for all plans" is said
once. The others in this table — the repository guard, the run-branch and merged-branch policies, and
the ladder card — are console-wide policy rather than launch values, and say
what the autopilot may do **by itself** once a phase stops short, and how much of it
([The loop](loop.md) is the specification). Every one round-trips through `POST /api/prefs`.

| Preference | Default | What it does |
|---|---|---|
| Attach default skills | off | Seed the machine's `--default-skills` list into new runs, and pre-tick it in launch dialogs. |
| QA by default | off | Launch surfaces open with the QA gate ticked, so starting a run activates QA for the plan (needs `--allow-writes`; earlier finished phases are backfilled `waived`). |
| Branch | current branch | `Work branch per run` puts every console-minted session of a run on one plan-wide branch, `pe/<slug>` — created from the default branch if missing, reused by later phases. |
| Open a PR at completion | on | Work-branch runs only: the plan's **last** phase is told to push `pe/<slug>` and open a PR per scoped repo. For that run — and only that run — bare `git push` moves from the deny wall to an approval card, and `gh pr create` stays a card even under the `trusted` profile; force-pushes and `--delete` stay denied outright. Auto-grant never answers those two cards: each raises a real card for a person unless the plan's `permission.destructive` row names the rule as an exception, and a grant under that exception is announced. |
| Repository guard | on | The scheduler queues runs whose repository scopes overlap. Off: overlapping runs may start together, and a work-branch run sharing a repo with a live one is told to work in a linked `git worktree` instead of switching the shared checkout. |
| Take the run branch back from a clean checkout | Clean only | Isolated runs only: a checkout sitting on `pe/<slug>` with nothing uncommitted in it is switched to the default branch so the run can have its own tree. A checkout holding work — including a file nothing ever added — is never touched, and the run refuses `branch-in-use` naming those files. No branch is deleted and no ref moves. `Never` turns it off. |
| Isolated runs per repository | 3 | How many of this console's runs may hold a checkout in ONE repository at a time (`maxConcurrentPerRepo`). The machine-wide cap beside it bounds disk; this one bounds how much is happening in a repository a person may have to read, and the narrower of the two answers first. A fourth run waits on a `repo cap` holder — named on the queue, never a park — while a run in another repository starts at once. |
| Serialise conflicted branches | off | When the repository's conflict radar measures two LIVE branches as `conflicted`, the phase the landing order puts second waits behind a `radar` holder until the first has landed, and the wait is journalled `phase.radar-hold` with the pair and both orders (`radarSerialize`, many-plans-one-repo phase 9). The landing order is the landscape's — topological over `Depends on`, ties broken clash-zone first, then radar overlap, then FIFO — so the queue and the map agree. Off (shipped): the radar stays advisory, exactly as before; the pair is shown on the git card and the landscape and nothing waits. An `overlap` never serialises under either setting. A free console has no radar, so the switch does nothing there. |
| What becomes of a run's worktree | Keep on failure | `keep-on-failure` keeps a red run's checkout, because it holds the only copy of what went wrong, and removes a green one's, which holds nothing its branch does not. `prune` always removes, `keep` never does, and `ttl:<h>` removes a clean, landed, unlocked tree after that many hours. **A dirty tree is never removed under any word** — uncommitted work outranks every retention setting there is. |
| Base branch of `pe/<slug>` | `origin/HEAD` | What a new run branch is cut from. `origin/HEAD` is the remote's own default branch, falling back to the local trunk; `head` is whatever the checkout has out (the behaviour before this setting existed); anything else is a ref, verified — and a ref that does not resolve forks nothing new and says so, rather than silently using the trunk. A plan's own `**Base branch:**` outranks this. The resolution is pinned to a COMMIT, so a trunk that moves between the decision and the checkout cannot move the run's starting point. |
| Delete merged run branches | on | After a `pr` settle, a run's `pe/<slug>` and `pe/<slug>-p<N>` are deleted once the trunk contains them. Always `git branch -d` — git's own refusal for an unmerged branch is the safety, and `-D` exists nowhere in this codebase — so a squash-merge the local trunk has not fetched keeps its branch until the next drive. |
| When an MCP server is unavailable | Continue and warn | The phase boards without the servers that would not answer, its prompt names them and tells it to record the gap under **Outstanding** as an errand, and you are told once per run per server. `Park the phase` is the older behaviour — use it when the work genuinely cannot proceed, remembering that a run whose ready phases have all parked has nothing left to start. Settable per run in the launch dialog and per phase in the run's phase matrix; a plan's own `**MCP policy:** require` outranks both the run choice and this preference. |
| Auto-recover halted runs | on | New runs opt into the ladder (`autoRecoverByDefault`): a stopped phase is classified and climbed by itself, within the caps below; off, every stop is yours. |
| Continue runs a recovery fixed | on | When a recovery leaves the board reading fixed, the run resumes by itself (`autoContinueRecovery`). |
| Rungs per phase · Spend per phase | 3 · $100 | The ladder's per-phase caps (`ladderPerPhaseRungs`, `ladderPerPhaseUsd`) — how many rungs one phase may climb and what they may cost before its errand is written. A rung the ENVIRONMENT ended — the API refused the run's credential, the network was down, a transient stop came before the session's first turn — is recorded with `cause: environment` and spends neither the rung count nor the same-rung-once rule (it comes back when the machine does, at most five times on one phase); its dollars still count. |
| Rungs per run · Spend per run | 10 · $400 | The per-run caps (`ladderPerRunRungs`, `ladderPerRunUsd`); the one automatic budget raise stays inside the USD cap. The rung cap counts only the phases the board does NOT read done — a rung spent on a phase that has since closed stops being charged to the ones still open — while the dollar cap counts every rung the run paid for. A run can carry its own `ladderPerRunRungs` and `ladderPerPhaseRungs` (*Recovery rungs per run* and *per phase* in the launch dialog's Stops — on a start, a Continue, or the run's settings mid-run), which beat these; `0` is a cap under which nothing climbs, and emptying the box on a run that exists hands it back to these. A spent cap's errand names the setting, the arithmetic and how much of it sat on done phases. |
| Spend per day | $600 | Across every run this console drives in a day (`ladderPerDayUsd`). |
| Sweep every | 5 min | How often the convergence loop re-reads every open plan even when nothing happened (`convergeEveryMs`; 0 turns the timer off — boot, a docs change and the minute after a stop always run a pass). |
| Park on a required MCP server for | 30 min | A phase parked by the `require` policy continues without the server after this long, an errand recorded (`mcpRequireTimeoutMs`; 0 waits for it to heal, however long). |
| Raise a spent run budget once by | 25 % | The resource ladder's one budget raise, within the per-run cap (`budgetAutoRaisePct`; 0 never raises). |
| Unblock attempts | on | A handoff marked blocked for a reason no machine category fits gets ONE bounded session allowed to do the unblocking work — then an errand (`unblockAttempts`). |
| Take over stale claims | on | An expired foreign lock over unfinished work is taken over and the work continued; a live session's claim is never touched (`staleClaimTakeover`). |
| Resume killed lanes at boot | **ask** | What this console does about work its own restart stopped — a killed lane, a run a shutdown stopped, a wait whose clock went by while nothing ran (`resumeAtBoot`: `ask` · `auto` · `off`). A run's own answer comes first: the launch form's `resumeOnRestart` continues (`true`) or writes the errand (`false`), and only a run carrying neither falls through to this preference. **Ask** — the shipped default — starts nothing and puts the question in front of whoever opens the app next, naming the runs and phases, and a `continue` there outranks a stored `false`; **Always** resumes without asking; **Never** writes the errand straight away. A resume a live console makes on its own clock is the session's own declaration and is not asked about. Every automatic resume of a phase, restart-caused or not, is counted on one per-phase counter (`bootResumes`, read by `automaticResumeGate`), and at 3 (`MAX_BOOT_RESUMES`) the next one is an errand whatever woke it. The question is asked once per console start, and answering it is not stored — a restart is the event that makes it new again. |
| Switch accounts at a wall | on | A signed-out run account, or a usage window too far out to sleep on, switches to a registered account that can pay (`autoAccountSwitch`); off, the wall halts with an errand. |
| Let a session clear an overdue gate | **on** | A gate whose deadline has passed (`OVERDUE`) is briefed to the phase's own session to VERIFY its conditions against citable evidence and clear it, instead of stopping the run for a person (`delegateHumanGates`, this console's word for `gates: delegated`). **A gate the plan marks `manual` is a person's whatever this says** (control-tower phase 107, #174): never delegated, and approved only from the Gate card or the person's own terminal — "the owner approves the visual result" is not a thing a session can judge. What makes delegation safe is not trust: the brief requires cited evidence per condition and STOPS with the condition named when it has none. |
| Policy answers | none | This console's answers to the decision manifest's rows, keyed by decision key (`policy`, an object; `shared/policy-model.js` `DECISION_ANSWERS`, one line of text for the free-text keys). Read below a plan's own `## Decisions` row and above the shipped defaults — `gates: delegated` · `qa.exhausted: waive` · `resume.on-restart: continue` · `ambiguity: ruling`. Edited row by row on the **Policy answers** card (Settings ▸ Automation), written whole through `POST /api/prefs`, every changed key journalled as `policy.changed {key, from, to, by}`; a ruling remembered on this console lands here too. |
| Board a phase that states no verification | **off** | A phase whose plan omits the §Verification bullet boards anyway and passes on its handoff alone (`allowUnverifiedPhases`), instead of parking at boarding with "add a §Verification command, then Retry". The record says `phase.verify-waived`, so nobody reads "0 commands green" as proof, and a bullet the runner cannot read still parks — that is a formatting fault the author should hear about. |
| One more rung while the work is moving | **off** | When a phase has spent its rungs but the newest settled rung landed commits, the ladder is granted ONE extra rung for that phase (`ladderExtendOnProgress`, journalled `phase.ladder-extended`). Once per phase; the dollar caps stand. |
| Run `cmd:` watch refs | on | A session's `--watch cmd:"…"` is run on the console's own timer to see whether what it waits for has landed — under the read-only policy a plan's §Verification gets, 60 s, never a shell (`watchCmdRefs`). Off: such a ref is never run and nothing resumes on it. |
| Run `cmd:` refs the console minted | **off** | When the watchdog parks a lane that was polling inside its turn, it files the command it was polling with as a watch ref of its own (`watchMintedCmdRefs`). Off: that ref is recorded and never run — the console's own inference does not execute a command against a repository nobody is watching — and the park still resumes on its clock. On: minted refs run exactly as declared ones do. |
| Park a waiting lane by itself | on | A lane waiting inside its turn — an open poll loop, or a wait the console refused — is checkpointed and parked in the console's own name, on its own allowance and never the session's declared waits (`stallAutomaticPark`). Off: the stall card still stands and the local-job nudge still goes, but nothing is parked. |
| Automatic starts per hour · Session spend per hour | 40 · $250 | The ladder card's **Start ceiling** (`ceilingStartsPerHour`, `ceilingUsdPerHour`). Every `claude` this console starts by itself — a boot re-adoption, a wait clock, a converge relaunch, the MCP probe, the reviewer — is counted over a sliding hour, and so is what the sessions that ended in that hour reported costing; past either, the next automatic start is refused by name (`run.start-refused {door, ceiling, limit, count, until}`) and announced once per window. Your own Start, Retry and Continue are never counted and never refused. 0 turns a limit off. |
| Relay rules | none | This console's standing answers to relayed questions (`relayRules`) — see [Relayed questions and relay rules](#relayed-questions-and-relay-rules). |
| Boarding schedule | **off** | When this console is willing to START phases (`boardingSchedule`). See below. |

The three checkout defaults above — the base branch, the runs beside it, the checkouts' retention —
are rendered by the same launch form the run opens on (`<RunSetup mode="defaults">`, many-plans-one-repo
phase 15), so the words an operator reads when setting a default are the words they read when
starting a run; each launch may override them for itself, and a plan's own line outranks both.


### The boarding schedule

Every other clock on this page is the machine's — the session cap, the account's usage window, the
scopes. This one is yours: *is now a time I want sessions starting at all.* Nothing could infer it,
and a laptop is perfectly capable of boarding an eleven-phase plan at 03:40.

Three rules, composed in this order and no other:

| Rule | Kind | What it means |
|---|---|---|
| **Boarding windows** | allow | `from`–`to` local time, optionally restricted to certain days. With none set, every hour is allowed. A window whose `to` is not after its `from` runs past midnight and belongs to the day it STARTED on — 22:00→06:00 on Friday is Friday night, and covers Saturday 02:00. |
| **Cron openings** | allow | Five-field expressions in local time; each match opens boarding for `cronMinutes` (60 by default). The same allow-list, said in the vocabulary a crontab already uses — including Vixie's day-of-month/day-of-week union, so `0 0 1 * 1` means the 1st **and** every Monday. |
| **Quiet hours** | deny | Nothing boards inside these, whatever the windows say. Quiet hours win; that is what makes them worth setting. (A *device's* quiet hours — when a phone stays silent — are a different, per-device setting: `docs/phone.md`, Step 6.) |

Outside the schedule a ready phase **queues** rather than failing: the queue names the boarding
window as what it waits on and says when that opens, and the phase boards on the very next scan
after it does. The console wakes at the opening rather than polling for it.

Two deliberate exemptions:

- **A recovery you ask for is never held.** The schedule governs what the AUTOPILOT starts. Re-check,
  Finish in its own session, Resume with an instruction, Retry and Fix with a new agent all run
  immediately, because pressing a button at 02:00 is asking for it. Never held is not never refused,
  though: a recovery press over exactly the evidence the last recovery of that phase ran under (the
  board, the handoff, the locks, the gate) is refused as `unchanged`, and one past six recoveries of a
  phase in a run as `capped` (`RECOVER_MAX_PER_PHASE`) — both journalled `run.recover.refused`, the
  sentence naming the recovery it repeats. Retry starts the phase over and clears the count — and
  **replenishes the phase's ladder**: the interruptions and environment-caused rungs it counted are
  forgiven (`phase.ladder-replenished`), so a remedy the console's own restarts or an outage burned
  is climbable again. A rung that ran and failed on its merits stays tried, and no dollar is given
  back.
- **A live phase is never interrupted.** The schedule decides whether a session may START; a session
  already running when quiet hours begin runs to its own end. Stopping work mid-edit to keep a
  timetable would leave a working tree nobody owns.

An unreadable window or a malformed cron expression is **dropped**, never defaulted — a schedule
nobody can parse must never silently become "board at any hour". The card refuses a bad expression
out loud rather than swallowing it.

Beside the preferences, every launch surface offers two per-run choices when accounts are
registered (`--allow-accounts`): **Account** — which Claude login the run's sessions spend,
including `auto` (most 5-hour headroom) — and **On usage limit** — `switch` (checkpoint and
continue at once under the account with headroom; the dialogs' default), `wait` (sleep to the
reset and resume by itself, restart-safe), or `pause` (checkpoint and stop for a person). A
model-specific limit keeps switching models, not accounts — and files its wall under the model's
own bucket, so `auto` skips that account only for runs of that model. `Switch account` on a live
run acts immediately and lists every account with the current one marked; the scheduler throttles
only the limited account. Accounts rename (display name only) and remove from Settings; an expired
login raises a *Sign in again* alert and a run pinned to it is refused at preflight instead of
burning sessions.

Each credential also carries where it stands with the organisation that pays for it —
`unknown` · `entitled` · `cooling` · `retired` (`ENTITLEMENT_STATES`), learned machine-wide and keyed by
organisation as well as by account. A usage wall leaves an account `cooling` until the wall's own reset
(30 minutes when none parsed, `ACCOUNT_COOLDOWN_MS`); a credential-class refusal — an organisation
policy, a billing hold, a revoked key — leaves it `retired`, and every account sharing its organisation
with it, until a person clears it. Two routes, both behind `--allow-accounts` and both attributed to the
request that asked:

- `POST /api/accounts/<id>/clear-retired` — the one door out of `retired`: the credential and its
  organisation go back to `unknown`, and the next successful meter read or spend proves them again.
- `POST /api/accounts/<id>/probe-entitlement` — asks the API directly, with one declared one-turn session
  under that account, and waits for the answer. A credential-class refusal retires it exactly as a
  phase's refusal would; any answer — a usage limit included, since the API took the credential and then
  counted — promotes `unknown` to `entitled`; a session that could not answer moves nothing. 409 while a
  check is already running for it.

An account whose login broke is repaired where it was diagnosed, whatever its kind — also behind
`--allow-accounts`:

- `POST /api/accounts/login {accountId}` — signs a profile in again in the embedded terminal, and the
  machine login with the CLI's own `claude auth login` and no `CLAUDE_CONFIG_DIR` (the command comes
  back to copy when there is no terminal). While a live run pays as the machine login it answers
  `mode: "warn"` with the runs and the identity they are bound to, and runs nothing until the body
  carries `confirm: "ends-live-sessions"`. For a token it answers `mode: "replace-token"`.
- `PUT /api/accounts/<id>/credential {token}` — replaces a token account's credential and keeps its id
  and name; what the machine learned about the old token goes with it. Adding a token under a name an
  account already has is a `409` whose `existing` names that account.

Every account's view carries `meter` (`ok` · `broken` · `unsupported` · `none`) and `paying` — the
live runs set to pay as it.


### Relayed questions and relay rules

A run's relay is one of `RELAY_MODES` — `off` · `last-resort` — answered on the launch form's
Decisions stage. Under `last-resort`, a question a session raises through `AskUserQuestion` reaches
you as a card held open for its window; unanswered, the console answers it by its relay rules when the
window closes ([The loop](loop.md) has the window and the order the console answers in). Under `off`
the console answers nothing on the session's behalf, and the run carries `--permission-prompts none`. Answering from anywhere but
the card is `POST /api/run/<slug>/answer {approvalId, answers: [{key|question, label}]}` — at most four
picks, behind `--allow-run` like the permission card beside it, and 409 once the window has closed.

`relayRules` is a list of `{id, tool, key, profile, answer}`:

- **`key`** — a glob (`*` spans anything), matched case-insensitively against the question's key
  (`questionKey`): its header slugged to 24 characters, a colon, its text slugged to 60.
- **`tool`** — the asking tool, `AskUserQuestion` when omitted; **`profile`** — the run's permission
  profile, `*` (any) when omitted; **`id`** — derived from the other three when not given.
- **`answer`** — an option label, matched exactly or as the unique prefix of one, case-insensitive
  (`Blue` answers `Blue (Recommended)`). A rule whose answer names no option of the question does not
  apply, and the answer falls through to the recommendation.

A malformed rule is dropped rather than repaired — a repaired rule answers a question its author never
wrote it for — and at most 50 are kept (`MAX_RELAY_RULES`). The table is edited on Settings ▸ Automation
▸ Policy answers ▸ **Relay rules**; an answered question's inbox row offers **Remember as a relay rule**,
which is `POST /api/run/<slug>/rulings/<id>/remember {scope: rule}` — it writes this preference rather
than a `## Decisions` row, so it carries the mutation guard alone, like `global` — and the rule it writes
matches that question on any profile.

## What it does by itself, and what it asks you

Since 2.3.0 a stopped phase is not a dead end. The console **classifies** it — never started, work
in progress, done but unrecorded, verification red, declared blocked (lock · credential · gate ·
external · unknown), a resource wall (usage · auth · budget · model), an unreachable MCP server, a
broken plan, a stale or a live foreign claim, a manual gate, a QA verdict — and **climbs that
situation's ladder**: its own session first (`--resume`), a fresh briefed session next, an account or
model switch at a wall, one bounded unblock session on a declared blocker, a takeover of a stale
claim. The **convergence loop** runs it at boot, on a docs change, every sweep, a minute after any
stop, and on **Recover & continue**. When every rung is spent — or the situation was yours from the
start — it leaves **one errand**: what is needed, how to give it, what was already tried. You see
the ladder on every **Ways forward** group (the situation chip, the rungs tried, the next rung, or the
errand card), the errand among the items on [Your turn](#your-turn-what-only-a-person-can-do), each plan's last
pass on the Pulse's **Converge** line, and the caps and toggles above. Sessions see each other
through the **session-presence hook** (Settings ▸ Automation ▸ Session presence, `phase-console install-hooks`):
a hand-run `claude` in the repository shows on the Pulse, its lock is a queue to wait in while it
lives and debris the moment it ends, and its `phase-outcome.sh` declarations drive the same machinery
as a lane's. What stays yours: a sign-in, a manual gate, a credential, a blocker no category fits, a
QA verdict the ladder tried for and could not produce, anything destructive or published.
[The loop](loop.md) has every word of it.

### A session that boots and then says nothing

The ladder above is for a phase that **stopped**. A session that is still running and has simply
gone quiet is a different animal, and the console used to be able to do nothing but put a card up
about it: one lane in a measured incident sat silent for seventy minutes and the whole cost of that
was one notification an hour earlier.

Now the console does what the operator did, on a clock. At ten minutes of total silence it
**writes to the session itself** (journal: `phase.auto-nudged`) — the same thing a Steer does, and
the only thing that has ever recovered one of these by hand. Five minutes later, if the lane is
still silent, it **recycles** the session (`phase.auto-recycled`): the child is ended, the phase
goes back to `pending` with its session id kept, and the ordinary drive loop re-boards it as a
resume — same conversation, same lock, same lease. **One nudge and one recycle per phase, ever**:
if it wedges again with both spent, the console stops trying and **parks the phase with one
errand** (`phase.stall-parked`) naming what was already tried, while the run keeps driving its
other lanes. Pressing **Retry** clears the ledger and lets it try once more. A session that
*answers* the nudge and then wedges again still gets its recycle — the bound counts what was
actually done, not how many times the lane went quiet.

It only ever fires **before a session's first turn** — no tool call has ever opened, no turn has
ended, nothing has been spent on this attempt, no task list published, nothing committed and the
tree clean. That is the one class where ending a process provably loses nothing, and every one of
those facts is about **this attempt**, not the phase's history: a phase that committed last time
round is still helped this time. A silent session with any work in it is left alone and stays a
card for you. It never touches a **frozen** or **pausing** lane either — every lane of a console frozen
whole included: those are silent because the console made them so.

Underneath it, and independent of all of the above, every session now carries a **first-event
bound** — a session that produces no output at all for twenty minutes is ended through the normal
teardown, even with no console driving it. Twenty and not fifteen so that it lands strictly after
the recycle rather than level with it: the two clocks must never race over whether the session is
kept. Output that cannot be parsed is logged and counted rather than dropped, so "it said nothing"
stays a claim you can trust.

## Your turn: what only a person can do

Everything a run asks of a person is one **item** on one page: `#/turn`, *Your turn* — a destination of its
own since 8.0 (one-pool phase 14, #366), second on the rail and on the phone's tab bar. `#/approve` and `#/approve?step=<id>` land on it in one hop, a push opens `#/turn/<id>`
(`docs/phone.md` has the buttons a push carries), and the approval queue, a question, a gate and an errand each
draw the same item with *Open on Your turn*. The Runs home's Your turn group keeps runs and one line linking here,
and *Your turn (n)* in the situation line counts items. The guide's **Your turn** card is the person's account
of the page; this is the reference, and `references/turn.md` is the session's.

### The page, and what an item says

Six groups in a fixed order (`TURN_GROUPS`, `shared/turn-model.js`, derived from each item's type and
readiness, never stored): *Approve*, *Do now*, *Decide*, *Being checked*, *Coming up* and *Done*; *Handled by
the AI* is a section of the page beside them, never a group, and the tabs *Open*, *Done*, *Handled by the AI*
and *All* (`?tab=`) choose which you see. Each item is one card: **why only you** (one of ten reasons — `permission`, `identity`,
`secret`, `money`, `legal`, `decision`, `physical`, `reach`, `third-party`, `reserved` — held to what its kind
allows; an item that names none is given its kind's default, marked inferred), the plan, phase and run it belongs
to, what it unblocks, the effort, its **guide** as steps (a why paragraph, `## Steps`, `## If it goes wrong`; at
most 20 steps and 24 KB; every command copyable as written or behind `!` for your own Claude Code session, and
never run by the page), **how it will be checked** (a proof of one type: `probe`, `answer`, `judgement`,
`attest` or `grant`) and ONE primary action chosen by its kind and state. Filters (plan, run, kind, reason,
risk) and the search live in the address; *Export* downloads the open items as one Markdown document and
*Print* prints it. A guide carries its language: a Persian one is drawn right to left, its commands left to
right.

Every source passes ONE door, `raiseTurn` (`server/turn/index.ts`): a plan's `Human step:` bullet, a session's
`phase-outcome.sh … needs-human --step`, a person errand (the same item — its *Done — continue* checks it), a
wall a session met (`permission`), a missing credential found at boarding (`secret-entry`, proven by the watch
scheme `credential:<id>` — `gh`, `claude`, `env:NAME`, `keychain:SERVICE` or `file:PATH`, read by presence and
never by value), an MCP server unreachable under `require` (`mcp-login`) and a relayed question no rule answers
(a `decision` that keeps its options). Health, lock, ruling, policy and message rows stay in the bell. A plan
step marked `auto-open: host` opens at launch, on the
machine, behind `--allow-terminal` or `--allow-agent` — an `http` or `https` link only, once the launch door has
shown it whole.

| Route | What |
|---|---|
| `GET /api/turn[?seen=<ISO>]` | `{round, headline, groups, handled, counts, seen}`: the round that read it (`round.n` rises only when a round changed something), the one-sentence headline, the items in the six groups `TURN_GROUPS` names (`approve` · `now` · `decide` · `checking` · `upcoming` · `done` — *Done* holds what settled in the last day), the *Handled by the AI* rows, newest first, and the counts, with how many were handled since `seen` (the person's last look, echoed) or, with none, in the last day. |
| `GET /api/turn/:id` | One item explained: what it asks, its guide, its attempts and why it is a person's. |
| `GET /api/human-steps[?open=1]` | The human-step ledger itself. |

### The moves

Every verb is `POST /api/human-steps/<id>/<verb>`, with the console header and a same-origin check, recorded
under the press's actor. The authority presses are rows of `AUTHORITY_ROUTES`, so no session's door can make
them; `ask` and `evidence` carry no authority, and the route refuses an agent's door on them instead (a session
raises an item; it never asks or attaches in a person's name).

| Verb | Body | What it does |
|---|---|---|
| `open` | `{where?, what?, confirm?}` | Opens the item's link or command. On the machine it needs `--allow-terminal` or `--allow-agent` and answers the full URL for confirmation first. |
| `check` | `{note?}` | *I've done this — check*: asks for a verdict (below). A body that carries a secret is refused, naming where the value goes instead. |
| `snooze` · `cannot` · `dismiss` | `{minutes?}` · `{reason}` · `{note?}` | Hold the next reminder back; *I can't* (the item becomes an errand carrying the reason); withdraw the step. |
| `answer` | `{option?, note?}` | Answer a decision — one of its options, a note, or both (*Send my answer*). |
| `decline` | `{reason}` | *Not doing this*, where the item allows it; ends `declined` (`withdrawn` stays the console's own word). |
| `ask` · `evidence` | `{text}` · `{kind, text \| data, mime?, name?}` | A question about the item, and evidence: a note, an image or a file — 160 KB a piece, six an attempt, screened for secrets, kept 0600 by content hash in `turn-evidence/` (swept at 30 days or 64 MB), never pushed or journalled. |
| `override` · `rewrite` | `{note?}` | *Accept anyway* — the owner's verdict, recorded as unverified — and a rewrite: an escalated item is withdrawn and its raiser resumed to send a new version. |
| `grant` · `deny` · `convert` | `{scope, rule?, reason?}` · … | A permission item's *Grant*, *Deny* and *I'll do it myself* (below). |

Each answer goes back to every waiting session ONCE, in a sentence the console composes — "The operator
answered `<option>`: <note>", "The operator declined: <reason>. Do not ask again; …" — carrying any question the
person asked; an answer that names a `## Decisions` key is written to the plan's decisions table through
`decisions.sh` first. The console never takes a secret: a `secret-entry` item says where the value goes — the
keychain item `phase-console-<id>` on macOS, a 0600 file elsewhere, or the item's own `credential:` place — and
the check finds it there.

### The check

*I've done this — check* gets a verdict: `passed`, `rejected` (with exactly what to redo) or `needs-info`. A
command's proof is read at once and a miss says what it read. A proof only words can state is read by a short
read-only checking session for that one item — at most 12 turns, $0.50 and five minutes, `sonnet` at `low` by
default — whose verdict is parsed from its last fenced block and never invented. Settings ▸ Automation holds its
three controls: *Check what a command cannot* (off, such an item is accepted on the person's word and marked
unverified), *Checking model and effort* and *Send to the owner after* (`turnEscalateAfter`, three rejections by
default).

Each attempt keeps its evidence and its verdict. A rejection tells the person once what to redo (*Back to you*,
the attempt and the miss) and resumes nothing; a pass resumes every waiting session once, saying what was
proven and what the check read. After the last allowed rejection the item escalates once and asks how it ends:
rewrite the guide (`…/rewrite`), *I can't*, or the owner's *Accept anyway* (`…/override`), the one route that
writes a verdict. No session and no agent marks its own item passed: a judgement passes only on what the
person sent for that attempt, and an attest, an override or a rewrite counts only through a person's door. A
judgement check asked for on a frozen console starts no session: the item says the check could not run
(`turn.check-frozen`).
`phase_console_turn_checks_total` and `phase_console_turn_check_usd_total` count the checks (`docs/metrics.md`).

### Permission items, grants and the never list

Every wall a session meets is recorded on its lane — a deny rule, each guard of the console's own hook, and the
CLI's own refusal (a tool outside the allow list, an MCP tool not granted, the CLI's copy of a deny rule) — and
a refused landing push is a capability that is off. `blocked --needs permission` citing one raises ONE
`permission` item, "raised because the AI lacks permission …", with the command, the phase, why it was needed,
the wall and its risk tier; one citing nothing recorded is refused at the door (exit 4, "nothing refused this —
run it"). The approval broker's ask and the widen rung's card are this same item. Besides *Grant* it offers
*I'll do it myself* (it becomes your own act, and *I've done this* resumes the session) and *Deny* (the session
is told not to retry and to find another way).

A grant is ONE press at one of five scopes (`GRANT_SCOPES`):

| Scope | Reaches | Ends |
|---|---|---|
| `call` — *This call* | this one call | spent on use — or, unspent, when its phase settles, at most 24 hours after it was given |
| `phase` — *This phase* | the lane's rule, in this phase | when the phase settles; at most 24 hours |
| `plan` — *This plan* | the plan's policy file, `~/.config/phase-console/plans/<instance>/<slug>.json` | when revoked |
| `repository` — *This repository* | every plan of this console, `~/.config/phase-console/repositories/<instance>.json` — a layer between the plan's file and the machine's | when revoked |
| `always` — *Always* | every plan on this machine, `~/.config/phase-console/autopilot.json` | when revoked |

Risk comes from `GRANT_RISK`, one table total over wall × rule family × scope. **Low** (a call or a phase on an
ask, an allow list or an MCP wall) and **medium** (a plan or a repository on those) are one press. **High** — a
profile raise, a capability, any other deny-wall rule, and every `always` — shows what it reaches (a `400`
`{rule, blast}` replaces the card's preview with the server's own blast radius), asks for the rule typed back,
and on a console with an owner key needs the key touched inside the last five minutes; with no key the card
says so and the typed rule alone grants it. A capability is granted at the machine only — the unit verb, then a
restart when idle — never from a phone. **The never list** offers no grant through any door at any
scope: a forced or deleting push, the host family (`sudo`, `shutdown`, `reboot`, `mkfs`, `dd`), a protected
path, a secret's value, the console's own guard, a missing credential, a sandbox or network wall, and Claude
Code's own classifier. The item says why and gives the manual path as a guide; for the classifier it names the
rule you could add to your own settings, which the console never writes.

The server applies a grant (`server/permissions/grants.ts`). Below plan scope its hook lets exactly that lane,
rule and (for a call) call through — never a sibling lane, never after the phase settled, never a neighbouring
rule — and the run's settings carry the rule lowered for that run only, raised again once it ends: for that
long the CLI's own list does not hold it with the console dead. At plan scope and wider the grant is a policy
edit, and its row names the file, the list and the rule it changed. The waiting session resumes by itself — "The
operator granted `<rule>` for <scope> until <end> — run it again" — a held hook call is answered at no cost,
and an open item a later grant covers withdraws itself. The approval card's *Allow* with *remember*, the widen
card's *Allow* and a standing card's one-time allow are grants now: nothing else writes a rule on a person's
behalf. Under a lifted push wall a push passes only by an allow-list: an abbreviated flag (`--force-w`),
configuration before the verb (`-c`), a forcing refspec, an option that runs a program (`--receive-pack`),
arguments fed by `xargs`, and a command, verb or option the shell has yet to expand all read as a forced push.

Every grant is a row of `grants.ndjson` (0600, append-only, a retention sink): who granted it through which
door, the item, the wall, the rule, the scope, the end and exactly what it changed, then an `end` line when it
is spent, expires or is revoked. It is journalled (`policy.grant-applied`, `policy.grant-ended`) and announced
in the push category *Permission granted* (`granted`).

| Route | What |
|---|---|
| `GET /api/permissions/grants` | Every grant this console holds, with the number live. |
| `POST /api/permissions/grants/:id/revoke` | End one live grant (`{reason?}`): exactly what its row says it changed is undone. |
| `POST /api/permissions/grants/revoke-all` | End every live grant. |

A revoke takes authority away, so no owner key is needed: the door table lets `local`, `device` and the owner
decline. Settings ▸ Permissions ▸ **Grants** lists every grant with *Revoke* and *Revoke all*, and `phase-console
grants` does the same from a terminal.

### The owner door, and the owner key

Every request has ONE door, decided by what it can prove and never by what its body says (`PRESS_DOORS` in
`viewer/shared/door-model.js`, read by `server/owner/door.ts`):

| Door | Proved by |
|---|---|
| `owner` | an owner key verified in this browser — an owner session |
| `device` | a login the `--remote` proxy verified, or a signed lock-screen action |
| `local` | a loopback request with the console header and nothing more — a script, the CLI, a browser with no key, any process |
| `session` | a run token |

Two more doors mark the console's own in-process writes and are no request's: `checker`, a checking session
writing the verdict of its own item, and `console`, its own clocks — probes, withdrawals, timers.

`DOOR_MAY` says which door may press which authority verb (`grant`, `answer`, `decline`, `attest`, `override`,
`policy-widen`, `profile-raise`, `gate-approve`, `plan-approve`, `capability`, `owner-key`, `trust`) at which
risk, in two modes. With **no owner key** — every console until a key is enrolled, `ownerDoor: 'unenrolled'` in
`GET /api/state` — `local` and `device` press what they could before, and an agent's door presses only what the
plan's manifest already allows. With **a key**, `owner` may press everything grantable; `device` makes low and
medium grants, answers, gate and plan approvals and declines; `local` declines; a session makes none; and a press through a door that may
not make it is a request the owner confirms. `AUTHORITY_ROUTES` names every authority route and is held both
ways: a route that presses an authority method without a row fails the suite, naming its line. A manual gate's
person test is a door — `owner` or `device`, and `local` on a console with no key — not a User-Agent.

The owner key is a passkey, WebAuthn verified by hand with `node:crypto`, no new dependency: attestation `none`,
ES256 or EdDSA, user verification required, a single-use challenge good for five minutes, the origin and
relying party taken from the request's own host (`localhost`, or an https host the console serves; an IP
address is refused with the hint to open `localhost`), and a signature counter that never goes back. Its routes
are in both editions and behind no capability flag:

| Route | What |
|---|---|
| `GET /api/owner` | The door's state (`unenrolled` · `enrolled` · `unlocked`), the keys with no key material, this browser's session, the requests waiting and the relying party this host names. |
| `POST /api/owner/enroll/link` · `…/enroll/begin` · `…/enroll/finish` | The registration ceremony. The first key only at the machine, from the one-time link `phase-console owner enroll` prints (good for ten minutes; it opens Settings ▸ Permissions at `?enrol=<token>`); a later key only inside an owner session with the key touched inside five minutes, or through a link the owner minted for another device. |
| `POST /api/owner/assert/begin` · `…/assert/finish` | Sign in with a key: an owner session (twelve idle hours; a 256-bit `HttpOnly`, `SameSite=Strict` cookie, `__Host-` on https, of which only the hash is kept) or a fresh touch for a high-risk press (valid five minutes). |
| `POST /api/owner/lock` | End this browser's owner session — or, from the machine, every one. |
| `DELETE /api/owner/keys/:id` | Remove a key, inside a fresh owner session; it ends that key's sessions. |
| `POST /api/owner/requests/:id/confirm` · `…/refuse` | The owner's one press on a request another door asked for. A confirmed request is pressed again, through the owner's door, with the confirmer's own touch if it is high risk. |

Every key change is journalled, pushed to every subscribed device and kept in the bell for a week. What the
plan's manifest already allows still executes with a key present. The keys (`owner-doors.json`), the sessions
(`owner-sessions.json`) and the requests (`owner-requests.json`) are 0600 and hold no secret. The residual risk,
in full: a process running as you that deliberately rewrites the console's own files can forge anything below the
owner key, and can replace the key registry itself; the console walls the paths a session takes and makes every
grant visible, and it is not a boundary against your own account.

### Rounds, and what the AI handled

Your turn is kept up to date by the console itself. A **round** — one pass of the human-step clock (a minute)
and of every run's journal line (debounced two seconds) — ends the grants that ran out, sends the reminders that
are due, withdraws an item nobody needs and expires a window that closed, withdraws an item a live grant now
covers and resumes its waiters, escalates an item returned `turnEscalateAfter` times that never escalated,
brings an upcoming act due with its ONE push, and reads the open proofs the console owns (`credential:<id>`
included, on its back-off), proving one that landed. Its proof pass never runs a `cmd:` or `unit:` proof, and
what it resumes goes through the console's own door, never a person's, and only where `--allow-run` allows
it. A round that changed the turn raises `round.n` and sends ONE server-sent event, `turn`; a quiet
round changes nothing. The headline is composed by rules — how many need you now and for how long the oldest
has waited, how many are being checked, how many are coming up, how many were handled since you last looked —
never by a model.

*Handled by the AI* reads `handled.ndjson` (a retention sink): what the guard refused to ask, what the rule table
allowed (ONE row per rule per phase, with a count), relay answers by rule and the ladder's recoveries, each
linked to the journal line that says it. A session adds its own with `phase-outcome.sh <slug> <N> handled --what
… [--note …] [--link …]`; those rows land in `handled-sessions.ndjson` beside the ledger, and every line of it
reads as the session's whatever it claims, so a session can never speak as the guard or the rule table.
`phase_console_turn_rounds_total` and `phase_console_turn_handled_total` count them.


## Stopping things, at three sizes

Three surfaces carry the same verbs, scoped differently. The **run controls** act on the whole run:
*Pause after this phase* (boundary), *Freeze now* (SIGSTOP every session, reversible), *Stop now*
(SIGINT to each session first, so its turn closes and writes its result, then SIGTERM to its process
group after a 5 s grace, with an awaited SIGKILL behind that — `viewer/server/runner/signals.ts`;
each phase's **status** records `interrupted` — its lifecycle **state** folds
that to `failed`, as it folds every stop, so the two words are two axes and never a red
verification). Each **session tab** — on the
autopilot page, the Runs page's lanes, and the session console's own toolbar — carries **Freeze/
Continue** and **Stop** for that one session: the rest of the run keeps scheduling, a stopped
phase keeps its session id for Retry, and a queued phase's Stop takes it out of the admission line
before anything spawns. The **run cards** on the Runs board carry the run-level Freeze/Continue and
Stop, so a live run is never a card you can only link away from. None of these touch the
consecutive-failure budget. Only a person's press resets it — Start, Continue or Retry; every
automatic door (the convergence loop, a watch landing, a boot re-adoption, the healer's rungs) carries
the streak forward, and a run that stopped on a spent streak is refused the loop's own relaunch
(`run.relaunch-refused`) until somebody presses. The fourth and largest size is the whole console at
once — the next section.

**The budget, and what may spend it.** The counter means *this plan keeps failing* — it is the run's
one "stop, something is wrong with the work" bound, which is why `failure-streak` is a halt only a
person's press relaunches. So since 5.2.0 exactly one function raises it (`chargeFailure`), and two
things never do: a **refused credential** and a **connectivity** stop. Neither is a claim about the
plan — the run is being refused entry, or the machine cannot reach the API at all — and letting them
spend the budget both destroyed the signal and converted a transient fault into a second, independent
press-only halt. (Measured: one network event charged three failures in 39 seconds and left a run at
**3 of a maximum 2**.) The counter can also no longer exceed its maximum, and a second lane meeting a
wall the run has already halted on charges nothing and raises no second errand. What it refused to
count is journalled (`run.failure-streak-held`), because a number that quietly stopped moving is how
"3 of 2" went unexplained for a day.

**What the streak counts: failed PHASES, not endings** (control-tower phase 45). The streak is the
ordered set of *distinct* phases whose ending was a **merit** failure since the last phase that settled
done — `MERIT_FAILURE_CAUSES` in `shared/run-lifecycle.js`: a §Verification whose final attempt is red
(`verify-red`), the plan left failing its lint (`plan-lint`), a person marking the manual checks failed
(`checks-failed`), a session that ended with no handoff and **nothing on disk** (`no-handoff`), a phase
declared blocked (`declared-blocked`), and a session whose every attempt failed (`crash`). The number
on the card is that set's size, and the halt names it in order — "2 phases failed in a row: phase 3,
then phase 5". Each charge is journalled `run.failure-charged` with the set. Never charged:

- **a command rescued by its retry** — a command's verdict is its last attempt, and one function
  (`verificationVerdict`) decides both the verification's `ok` and the halt, so a verification that
  reads green can no longer halt its phase `verify-failed` (every verify-failed halt of one measured
  week was that contradiction);
- **a second ending of a phase already in the set** — the same phase blocked twice is one failure;
- **a spent wait budget** — a budget event, not a failure: the phase waits on its refs with a
  `budgets` errand (see [session-budget.md](session-budget.md)), and neither fails nor spends a rung;
- **an ending the board contradicts** — a red verdict over a handoff the board already reads complete
  settles done with the red on the record, and a phase the board later closes leaves the set;
- **no handoff with work on disk** (`no-handoff-worked`) and **the network** (`connectivity`) — the
  first is unfinished paperwork the ladder's work-in-progress rungs answer, the second the weather;
- **a declared block the watch clock can end** (`declared-wait`) — a `blocked` declaration naming a
  ref the console polls is a wait: the runner parks the phase `waiting` on it (its `poll-park`, on the
  wait budget and window a `waiting-external` gets), and its landing resumes the phase's own session;
- **a second charge on one root cause** — a charge names what it is blamed on (the blamed commit,
  else the refs a block watched), and a sibling stopped by the same cause is held, not counted: the
  halt says each counted phase's cause, "phase 5 (on commit 1c8164e9)".

**Recover & continue over a superseded stop.** A run halted on a phase the board now shows done —
the commonest `failure-streak` shape, since its anchor is a phase this run adjudicated and reconcile
rightly leaves such a record alone — is cleared and continued by the one press
(`run.plan-recover {step: 'superseded'}`), rather than answered "nothing to launch" over a halted run
with ready phases.

**Clearing it.** `POST /api/run/<slug>/clear-streak` zeroes the count and nothing else — its own verb,
because when an outage spends the budget there is no phase to retry and Retry was the only thing that
cleared it. The stopped run's "Why this is stopped" card draws the streak as *n of max* beside the
control, and says so when **every** registered account is unusable (`halt.accounts`), so "switch to
another account" is never advice you cannot take. Answers `409` on a finished run: a settled run's
record is not editable. Journalled `run.failure-streak-reset {was, by, via}`.

**Raising a budget** (control-tower phase 14, #40). Every budget that can stop work — a phase's wait,
a phase's or the run's dollars, the recovery ladder's cap, the failure streak — announces under the
`budget` notification category at 80% (`phase.budget-approaching`, once per budget per attempt) and
when it is spent, and the card's first line says **budget** with the arithmetic (`60m wait budget ·
39.7m accrued · 20.3m left · asked for 90m`) rather than the sentence of whatever it stopped.
`POST /api/run/<slug>/raise-budget {budget, phase?, add? | to?, scope?}` raises it in one press:
`wait` writes the plan where the budget was declared — the phase's `Waits on:` max, or with
`scope: "plan"` the plan's `Wait budget:` — through `scripts/wait-budget.sh`, so it needs
`--allow-writes` (403 otherwise); `phase-usd`, `run-usd` and `ladder` patch the run's own setting
(`phaseBudgetUsd`, `runBudgetUsd`, `ladderPerRunRungs` — or the cap errand's `ladderPerPhaseRungs`).
Either way it journals `run.budget-raised {budget, was, now, by, via: raise-budget}`, answers the
hold the budget left (the spent-wait stamp, which re-arms the watch; the budget errand; a budget
halt) and retries — the phase it held, or the run it halted. The streak is never raised: this verb
answers `400` naming `clear-streak`. The card offers +30m, +60m and any amount for a wait, a dollar
step for a cost cap and rungs for a cap, beside Clear the streak.

## Freezing the whole console

The fourth size, and the one to reach for when you are stepping away or something is going wrong
faster than you can read it. **Freeze all** (Settings ▸ Automation, and the orchestration
board's header on `#/runs`) stops every running session where it stands and starts nothing new — no queued
phase, no elapsed wait, no recovery, no convergence pass. **Thaw all** puts the whole console back
exactly where it was.

Four things are worth knowing, because each is the opposite of what a stop button usually does:

- **Nothing is lost, and nothing becomes a checkpoint.** A frozen session is `SIGSTOP`ped, so it
  thaws mid-token in the same process. Unlike a per-lane *Freeze now*, a whole-console freeze carries **no
  fifteen-minute conversion**: it is a standing freeze, so a console left frozen over a weekend is
  still exactly frozen on Monday.
- **No clock is moved.** Every timer keeps running and simply finds the console frozen when its
  moment comes. A wait whose window passed during the freeze fires **once**, at the thaw; a queued
  entry stays queued, names the freeze as what it waits on, and never ages into a reservation.
- **One case needs a press.** A run whose phase happened to be *between* its session ending and
  its closeout when you froze settles `paused` and attributed to you — and a run a person paused
  is deliberately one the console will not resume by itself. Thaw-all wakes everything and unholds
  the queue; that run wants **Continue**. Nothing is lost (its phase is `pending` and keeps the
  session id, so Continue resumes rather than re-runs), but it is the one place "exactly where it
  was" means "plus one press".
- **It survives a restart.** The freeze is a marker file in the console's instance state, so a
  console that dies — or a laptop that closes — does not quietly hand its work back. A console that
  boots under one re-adopts nothing and spawns nothing.
- **Your own hands still work.** Freeze/Thaw and Stop on a single run, and *Recover & continue*, are
  operator acts rather than auto-starts, so they go through. What stops is the console acting by
  itself.

The gate is one predicate, consulted by every mechanism that could begin work, and the list of those
mechanisms is pinned in `viewer/test/fleet-freeze.test.ts`: a new one cannot be added without
declaring where its freeze gate lives.

`POST /api/fleet/freeze` and `/api/fleet/thaw` (both `--allow-run`) are the endpoints — each answers
409 with a reason when there is nothing to do, so pressing Freeze twice never re-stamps the moment
you froze it. `GET /api/fleet` (`{fleet, allowRun}`) and `/api/state`'s `fleet` field carry the
state, which is what the app-wide banner renders on every page. The freeze itself is `freeze.json`
(`{at, by}`) in the instance's state directory.

**The wire says `fleet`; the words say console.** `FLEET_TIERS` in `viewer/shared/fleet-model.js` names
three tiers, narrowest first: `run` (one plan's autopilot), `console` (one process, one repository,
every run it drives) and `fleet` (every console of one person on one machine). This section is the
console tier. Its routes and state field keep their older spelling so a client in the field keeps
working — `state.fleet`, `/api/fleet/freeze`, `/api/fleet/thaw` (`LEGACY_CONSOLE_TIER_NAMES`) — and
`state.fleet` is `{frozen, at, by}`, where `frozen` is this console's own freeze and nothing else.


**Freeze, then stop** is two presses, not one verb: **Freeze all**, then **Shut down** (next section).
The freeze marker is instance state, so the console that comes back is still frozen and starts nothing.

## Shutting the console down

Settings ▸ This instance carries the off switch in two strengths (`SHUTDOWN_MODES`):

| Press | `mode` | What it does |
|---|---|---|
| **Shut down** | `exit` (the default) | The process drains and exits. Under a supervisor that keeps the job alive (launchd `KeepAlive`, systemd `Restart=`) it comes straight back, so this stops the work — every run checkpoints and resumes — rather than the console. |
| **Stay off…** | `unload` | The unit is unloaded **and disabled**, and a stop marker is written before either step, so neither the next login nor a hand-started process picks the automation back up until somebody clears it. It needs a unit this process can name; with none there is nothing to unload, and `exit` already stops it. |

What a press achieves is one of four words (`SHUTDOWN_DURABILITIES`), said by the dialog before the
press and on the `shutdown.requested` log line after it: `returns` — a supervisor brings it straight
back; `until-login` — nothing brings it back now, and the next login starts the unit again;
`stays-off` — nothing supervises it, so nothing starts it again; `disabled` — `unload`'s word, the unit
disabled and the stop marker holding the boot.

**The dialog is an inventory.** Before it opens, the app reads `GET /api/shutdown`: both plans
(`modes.exit`, `modes.unload`), the command that undoes each (`restartHint`, `unloadHint`), any
`bootHold`, and the `inventory` — what the exit would stop, computed from work rather than from counted
terminals:

- `lanes` — every lane a live runner holds, with its pid and session;
- `clocks` — every in-process clock the exit discards, each with its moment and its source
  (`SHUTDOWN_CLOCK_SOURCES`: `wait-resume` · `freeze-escalation` · `mcp-require` · `outcome-inbox` ·
  `session-inbox` · `converge`), every one re-armed from disk by the next boot;
- `runs` — the runs the next boot picks back up, each with its wait clock;
- `liveSessions` — the sessions the presence registry shows live;
- `pendingApprovals` — the cards still waiting on a person;
- `inboxDepth` — `{sessions, outcomes}`: presence drops and unsupervised declarations not yet read.

`empty` says the whole inventory is empty, and `soonestClock` names the work clock that matters first.
Confirming in the dialog acknowledges the list it showed.

**The route refuses a press that has not said what it means.** `POST /api/shutdown` carries the
cross-site guard and nothing else — not `--allow-run`, because a read-only console must still be able to
stop — and takes `{confirm: true, mode?: "exit" or "unload", acknowledge?: true}`. A refusal answers
with the inventory it is about:

| Status | `needs` | When |
|---|---|---|
| 400 | — | no `confirm: true`, so a stray POST cannot end the console |
| 400 | `mode` | a `mode` that is neither `exit` nor `unload` |
| 409 | `unload` | `unload` with no unit to unload, or a stop marker that could not be written — a "stay off" that would not hold is not carried out weaker than it was named |
| 409 | `acknowledge` | `unload` without `acknowledge: true`, always, the reason naming the command that undoes it |
| 409 | `acknowledge` | any press without `acknowledge: true` over a non-empty inventory — the reason is the inventory, soonest work clock first — or over an inventory that could not be read |

**Going down is announced, and the announcement is waited for.** A press that goes through logs
`shutdown.requested` with the request's actor, the mode, the durability and the inventory's digest,
then sends a `health` announcement — *Phase Console is shutting down*, who pressed it and what it was
holding — and the drain holds for its delivery for up to 5 s (`SHUTDOWN_ANNOUNCE_WAIT_MS`). When nothing
reports a delivery, the record gets a `skipped` delivery row saying why, never an empty list.

**Every abandoned run is told why.** Why the process went away is one of `SHUTDOWN_INTENTS`:
`shutdown` (a Shut down press), `restart` (a Restart press) or `signal` (a SIGTERM or SIGINT no request
explains — a logout, a `kill`, launchd stopping the job). The `shutdown.begin` and `exit` log lines carry
it, and so do `run.shutdown-child` and `run.console-shutdown`: a run a live runner drives writes its own
from its checkpoint, and every other run the inventory lists — queued, waiting, paused or parked on a
clock — gets one on its own journal naming the clock the exit discards.

### The stop marker, and who clears it

A `mode: unload` press writes `stopped-by-console.json` in the instance's state directory before
anything is unloaded (`{at, by, via, origin, remoteUser, mode, durability, label, resurrect}`). A
console that boots under it holds its automation — `BOOT_HOLD_KINDS` `stopped`: nothing is re-adopted,
nothing converges, no sweep and no watch clock run, and `boot.hold` says so once. Your own presses are
never held. The other hold, `autostart-off`, is the machine profile saying this console does not start
its work unattended ([below](#whether-a-login-starts-it)).

The hold is `GET /api/automation/hold` (`{bootHold}`); `/api/state` and `GET /api/shutdown` carry the
same `bootHold`. Settings ▸ This instance shows it as a banner with one press — **Clear the stop and
resume** for `stopped`, **Release it for this boot** for `autostart-off` — which is
`POST /api/automation/hold/release` (`--allow-run`, because releasing starts work; 409 when nothing
holds): the marker is removed and the boot pass the hold skipped runs now, the re-adoption and then the
convergence loop. The profile is not edited, so an `autostart: false` still holds the next boot. A
marker removed from outside, under a console that is holding for it, counts the same: that console runs
its held boot pass itself (`boot.hold-released`, `how: marker-removed`).


### Whether a login starts it

The machine profile's `instances.<id>.autostart` — `true`, `false` or `once` — is the start policy a
login and a boot read ([The machine profile](#the-machine-profile)). `false` holds this console's
automation at every boot (the `autostart-off` hold) until it is released for that boot. `once` is spent
by the boot it grants: the entry becomes `false` and the console's own unit is disabled, so the next
login does not start it again (`boot.autostart-once`).


## Two plans in one repository, at the same time

The scheduler's rule has always been *never two live sessions whose scopes intersect*, and the only
way it could keep that promise was to make the second run wait. **Isolation** is the other way to
keep it: give the run a checkout of its own, and the two are no longer in one working tree.

Turn it on for a run with *Give this run its own checkout* on the launch form. It rides the
**work-branch** git strategy — a run with no branch of its own has nothing to check out — and on a
live run the switch only turns **off**: a run's commits are on the branch in the checkout it
started in, and there is no honest moment to move them.

**Asked-for and got are two different facts, and the console keeps them apart.** A run that asks to
isolate can be refused — the scope names no repository or an uninitialized submodule
(`scope-unmapped`), the disk cannot take another tree, the cap is reached. A superproject itself is
**not** one of those any more: since 2026-08-28 the run takes a **mirror** — one linked worktree per
scoped sub-repository, one mirror per RUN rather than per lane, so per-LANE worktrees under a
superproject share the run's mirror, serialized per scope; and since 2026-09-05 the mirror mounts the
superproject's own ROOT as well, as its first tree with the initialized submodules under it, so a scope
meaning the root no longer takes the whole run's isolation with it (the `root-scoped` refusal that did
is no longer produced, and is kept only so stored journal lines still render). Only the plain
non-mirror worktree of a repo with submodules still refuses, as `has-submodules`, because
`git worktree add` there gives EMPTY submodule directories. The console still never moves a
superproject's recorded gitlink shas: the one-tree settle (`merge-queue`) refuses a multi-repo run
by name (`run.settle-unsupported`); `integration` settles every mount into its own staging tree,
deepest first, and raises an errand for the pointer bump when a submodule's staging took a merge
commit; and `pr` opens one pull request per mounted repository that has commits. Every refusal **degrades to the shared checkout with queue semantics** — exactly the
behaviour that existed before the feature — and says which impossibility it hit, in the run journal
(`run.isolation`, `run.isolation-kept`) and on the run page. Nothing fails.

Four settings under Settings ▸ Automation govern the console's own trees, and they are shown only
while isolation is on: **Worktrees at once** (a cap, shipped at 3 — each is a full checkout on
disk), a **setup command** run once inside a fresh tree (`npm ci`, a symlink, nothing), whether
to **copy the source checkout's ignored `.env` files** into it — off by default, because copying
secrets into a second directory is a decision, not a discovery — and whether the console may
**take the run branch back from a clean checkout**.

**The console may switch your clean checkout off `pe/<slug>`** (Settings ▸ Automation ▸ *Take the run
branch back from a clean checkout*, shipped ON). The wedge it ends is one the console itself creates:
the work-branch strategy tells every session to check `pe/<slug>` out, so your own checkout ends up
holding it — and git allows a branch exactly one working tree, so from then on every run of that plan
meets `branch-in-use` and silently shares that tree. With the setting on, a checkout sitting on the
run branch **with nothing uncommitted in it** is switched to the default branch and the run takes its
own; the journal says which tree moved and where to (`run.isolation-reclaimed`), and the isolation
preflight says *"will reclaim &lt;path&gt;"* before you launch. A checkout holding **anything** — a
tracked edit or a file nothing ever added — is never touched: the run refuses `branch-in-use` and
names the files that stopped it. No branch is deleted and no ref moves; the branch is exactly where it
was, with one fewer working tree on it. The reclaim also consults the **lock table** (read off the
lock files themselves, so a claim made a second ago counts): a checkout a live lock names in its
`worktree=` line — any plan's, unexpired, its session not ended — is never moved, and a live lock
that names **no** tree (the ordinary hand claim, `claim N --scope … --git` with no `--here`) holds
**every** checkout of the repository its scope touches, because a claim that never said where its
work rides may be riding this one. Either way the refusal names the holder. (Until
console-parallel-repaint P1 only dirtiness protected a live session's tree, which held most of the
time.) `Never` turns it off.

**Post-merge phases board a detached mirror.** A run whose pull request has merged and whose
`pe/<slug>` has been deleted still has phases to drive — and re-creating that branch would re-open
work the merge just closed. Such a run boards a checkout **detached** at the default branch's head
instead: it owns no ref, so any number of them may stand beside each other and beside whoever holds
the branch. Its lock is qualified `branch=detached@<sha12>`, which contends with nobody holding a
real ref, and with another detached claim only when the two name the *same* working tree — two runs
detached at the same commit in two console-managed trees run side by side (they were serialised
before console-parallel-repaint P1). A plan can ask for it deliberately with `- **Checkout:** main`
on a phase (`main`, `master` or the word `default`; anything else is documentation the console does
not act on). The journal line is `run.isolation-detached`.

**Merged `pe/*` branches are deleted after a `pr` settle** (Settings ▸ Automation ▸ *Delete merged
run branches*, shipped ON). Once the trunk contains a run's commits the branch is a name for
something that already happened, and a console that drives thirty runs otherwise leaves thirty of
them behind. Evidence, not assumption: the deletion is always `git branch -d`, git's own refusal to
delete a branch whose commits are reachable from nothing else, so a squash-merge the local trunk has
not fetched simply reads as unmerged and the branch survives until the next drive. `-D` does not
exist anywhere in this codebase. A branch still checked out somewhere is kept and named
(`run.branches-pruned` reports what went).

**A worktree this console did not make is reported, never removed.** Every boot and every drive
sweeps the repository's registrations: one whose directory is gone is pruned (it was holding a branch
for nothing), and a live hand-made checkout on a `pe/*` branch is named in the journal
(`run.worktrees-unmanaged`) and left exactly as it is — it may hold work, and every sweep here keeps a
checkout that does. A checkout on your own feature branch is none of the console's business and is
not mentioned.

**Lock leases default to 2 h; the runner claims 90 min.** A lapsed lease is takeable by anyone — that
is the cooperative design — so the number has to outlast the work it protects, and 30 minutes was
shorter than a phase. The console's own sessions never noticed, because the runner refreshes on a
timer, which is exactly why the wrong default survived: it only ever hurt a session driven by hand,
which has nothing refreshing anything. The runner still states its own (`--lease 5400` —
`RUNNER_LEASE_S`, a literal in seconds: 90 minutes, nine times its 10-minute refresh cadence, so
eight ticks may be missed before a claim it is actively holding can lapse).

**What two live branches are doing to each other is measured, not guessed.** The run page's Git card
carries ahead/behind against the base, the files the branch has changed, the tree's disk footprint,
and a **radar** verdict for every pair of live branches — `clean` (no common file), `overlap`
(common files, still merges), `conflicted` (a real merge conflict is already sitting there) and
`unknown` (the probe could not answer, which is deliberately *not* `clean`). The verdicts come from
`git merge-tree`; the whole view arrives on one `run:git` event, and `phase_console_branch_conflicted_files`
([metrics](metrics.md)) is the same number for a scraper. A pair that turns `conflicted` mints one
**inbox item** whose Serialize action patches the other run back to `queue` — one press, and the
overlap is gone.

**A branch has to end up somewhere, and you choose where** — *When the plan completes*, on the same
form, for any work-branch run whether or not it isolated:

| Strategy | What happens when the run finishes |
|---|---|
| **Pull request** (default) | Push the branch and open a PR — the only ending with a person reading the diff |
| **Merge queue** | One more session rebases on whatever landed while the run drove, re-runs the plan's §End-to-end verification, and pushes **only if that passes** |
| **Integration** | The console merges the branch into its own staging checkout (`pe/integration`, one per console) and stops — no remote touched, no session spent |
| **Keep** | Nothing. The branch and its checkout stay exactly where they are |

Only the two that end at a remote may open the push carve-out; `integration` merges locally and
`keep` does nothing, so neither gets it. A clean tree is removed when the run settles — unless the
retention setting says otherwise — and a **dirty** one is kept and journalled, because uncommitted
work is never the console's to throw away.

**A live tree says so, and that is enforced by git and not by us.** Every checkout the console holds
carries a `git worktree lock` while it is live, with a reason naming the run —
`phase-console lane <slug> p<N> <runId> <ISO>`. That is not decoration: `git worktree prune` skips a
locked registration and `git worktree remove` refuses a locked tree, so the belt holds against this
console's sweeps, a second console's, and a hand typed in the wrong terminal. Two consequences worth
knowing before you meet them:

- **To remove a console tree by hand, unlock it first** — `git worktree unlock <path>`, then remove.
  git refuses otherwise (it wants `--force` twice), and the refusal is the feature working. Every
  path the console takes unlocks first by itself, so a run that needs its tree back still gets it.
- **A lock the console did not write is never taken.** Your own
  `git worktree lock --reason "resolving this by hand"` is a sentence addressed to the sweeps, and
  they obey it: the tree is kept and named once (`run.worktree-locked-foreign`). The same holds for
  the staging tree — a settle that finds `pe/integration` locked by a person merges nothing and says
  so, rather than merging into a tree somebody is standing in.


**The console pushes only under `--allow-publish`, and only a branch of its own.** The eighth
capability flag, off by default, lets a landing push a finished phase's `pe/*` branch —
`pe/<slug>-p<N>` for a lane, `pe/<slug>` for an isolated or mirror run — to `origin`, through the one
seam that may ever reach a remote (`pushRef` in `runner/worktree.ts`) with one frozen argv:
`git push --porcelain --no-follow-tags origin refs/heads/<ref>:refs/heads/<ref>`. It never pushes a
trunk, never `pe/integration` (a tree several plans meet on; 5.1 leaves publishing it to a person on
purpose), never with force, never a delete, never a retry of a rejected non-fast-forward push, and
never a name outside `^pe/[A-Za-z0-9._-]+(-p\d+)?$`. Two conditions must both hold — the flag is on
AND the plan's `permission.destructive` row names `git push` as an allowed exception — and without
either the landing journals `phase.landing-push-refused {reason}` and parks: nothing is spawned and
nothing reaches the origin. `phase-console doctor` carries a non-blocking `publish` row saying whether
a push is possible at all. A free console parses the flag and pushes nothing.

**A phase may take a checkout of its own, or decline one** — `- **Isolation:** worktree` or
`shared` in its `### Phase N` section, which outranks the plan-wide `**Worktrees:**` line in both
directions. A phase doing isolated work carves itself in; one that must see its siblings' work as it
lands carves itself out. Silence inherits.

**A checkout the console mints is missing whatever git ignores**, which for a lot of repositories is
what a build needs. `.worktreeinclude` at the repository root fixes that: one path per line, `#`
comments, files or directories, copied into a tree this console just created. It rides the same
switch as the `.env` copy (Settings ▸ Automation), because it is the same decision. Three refusals,
each named in the journal rather than silently dropped: a path that resolves outside the repository,
a path that is not there, and anything past the 200-file / 50 MB cap.

**Two branches can both be editing something that merges cleanly and is wrong afterwards** — a
lockfile, two migrations, `.gitmodules`, a generated file. Those are **clash zones**, and the
repository's conflict radar warns about them while serializing the two is still cheap: an `fyi` row
in the inbox, a `clash zone` badge beside the pair on the run's Branch & checkout card, and
`run.clash-zone` in each involved run's journal. Never a refusal — nothing is broken yet, which is
the whole point of saying it now. The defaults cover the four families above; a repository adds its
own in `.phase-console/clash-zones` (one glob per line, `**` crossing directories), and a plan adds
work-specific ones on a `**Clash zones:**` line. All three are unioned — a plan naming one glob
never turns the lockfile rule off.

## The board

`#/runs` answers *what is happening* with a **board** (`runsView`). Four columns —
**running · queued · waiting · frozen** — a card per live run carrying its plan, its phase strip,
its spend, its branch chip and the facts about what it is waiting on; and every verb inline on the
card it acts on: freeze, continue, pause, resume, hold, release, stop, priority, bump, and the
repair actions. **Freeze all** and **Thaw all** are in the header. Alongside the queued column it
shows the same **ordering advice** `GET /api/queue` carries — remaining weight and an ETA per
queued plan — as a suggested order, computed when you ask and never acted on.


Nothing on it is a new control: the columns, the lane rows, the holder facts, the branch chip, the
meters and every lifecycle door are the same primitives the Run view and the Runs home use, which is why a
verb cannot behave one way here and another way there.

## Steering which plan goes first

Four controls, and none of them is a heuristic — the scheduler still runs the same deterministic
first-fit scan it always has, and these are inputs to it.

**Queue priority** (`high` · `normal` · `low`, on the launch dialog and on a live run's settings)
decides which class an admission is scanned in. First come, first served still decides *within* a
class, and the starvation bound is untouched: an entry that has been bypassed enough times, or has
simply waited ten minutes, reserves its tokens against everything behind it **including a higher
class**. A `low` plan that starves outranks a `high` one that just arrived. A class is a preference;
starvation is a bug.

**Hold** and **Release** (beside Pause/Resume on the run controls) stop a run boarding anything new
while its running phases finish and write their handoffs. That is the whole difference from Pause:
a pause waits for the next phase boundary and then *settles* the run, so bringing it back is a
Start; a hold refuses the next admission and nothing else, so a Release puts it straight back in
the queue. Held entries name who held them on their line, and never age into a reservation —
standing aside must not turn a plan into an obstacle.

**Bump** moves one phase to the front of its class. It never crosses a class boundary (the
priority control is what says that out loud). Since control-tower phase 99 (#135) it is DURABLE:
the mark lives on the phase's own record, not on the queue entry, so a pause, a retry, a wrap-up, a
relaunch or a restart re-creates the entry already bumped, and the run's own boarding order puts
the phase first among its siblings; it is spent when the phase boards. Two bumps order by when they
were given, the most recent first.

**The queue.** The Runs home's **Queued** group holds every run waiting for a scope or a lane; in the
free edition `#/queue` opens that group, as it has since 7.0 (with Pro it is the Queue page, below). A
queued run's line says whom it waits on, and opening it says why it sits there — a dependency, an
aged-out reservation, its class, a bump, or first come first served — and moves it: **Bump**, **Board
P<N> first**, **Hold**. One phase's own place in line is in its **Actions**, in the panel: **Hold in
the queue** keeps it queued with its age, never admitted, until **Release**; **Defer until…** is a hold
that ends by itself at a time; **Withdraw** takes it out — its run boards its other phases and names it
until you **Requeue at the front**. Settings ▸ Automation ▸ **The queue** decides how the line is ordered.
Every one is `POST /api/queue/<verb>` — `bump`, `hold`, `release`, `defer {until}`, `withdraw`,
`requeue {position?: 'front'}`, `reorder {slug, phases}` (the listed phases first, in that order) —
naming an entry by `entryId` or a phase by `{slug, phase}`, each journalled on its run with the
actor and the reason.

**Start after `<slug>`** (launch only) chains a run behind another plan: it boards nothing until
that plan's latest run *ends* — finished, paused, parked, halted or stopped, whichever comes — and
the chain survives a console restart because it lives on the run's checkpoint. Its line in the Queued
group says *Chained behind `<slug>`*. The slug is not validated: one that names no plan settles
at once, rather than refusing to start a run whose predecessor you are about to create.

`GET /api/queue` carries everything the Queued group and a phase's queue Actions draw — the widened entries, `lanes`, `hinted`,
`withdrawn` and `audit` — and **ordering advice** alongside them: remaining plan weight and an ETA
per queued plan, computed when you ask and never stored. Nothing on the server reads the advice
back: it is the figure to look at before deciding to use one of the controls above.


**Run-level beats plan prose for console-minted sessions.** When a run uses the work branch and the
plan's own `**Branch:**` line names a different branch, the session is told to use the run's branch
and to record the discrepancy in its handoff — the console never silently rewrites the plan.
Hand-driven sessions (copy-paste boot prompts) keep following the plan's line.

# Command reference

Run these from the repository that owns `docs/`, or set `DOCS_ROOT`.

## The engine

```bash
scripts/phase-graph.sh <slug>                    # the board (default)
scripts/phase-graph.sh --help                    # every mode, one line — the engine's own catalogue
scripts/phase-graph.sh --explain <F-code>        # one lint's paragraph (no plan needed)
scripts/phase-graph.sh <slug> --section N        # N's plan section, its graph row and the §Session budget lines that bind it
scripts/phase-graph.sh <slug> --brief N          # what a supervised session starts from (≤ 10,000 characters)
scripts/phase-graph.sh <slug> --subagent-model [N]     # the subagents' model for the plan (or phase N)
scripts/phase-graph.sh <slug> --verification-tier [N]  # impact | full
scripts/phase-graph.sh <slug> --fast-gate N      # on | off
scripts/phase-graph.sh <slug> --may-delete-tests N     # yes | no
scripts/phase-graph.sh <slug> --skills [N]       # the skills the plan (or phase N) names
scripts/phase-graph.sh <slug> --plugins [N]      # the plugin kinds the plan (or phase N) loads
scripts/phase-graph.sh <slug> --evaluator [N]    # advisory | hold | off
scripts/phase-graph.sh <slug> --canary           # on | off
scripts/phase-graph.sh <slug> --out-of-scope N   # phase N's `- **Out of scope:**` lines
scripts/phase-graph.sh <slug> --not-yet-specified       # the plan's `## Not yet specified` lines
scripts/phase-graph.sh <slug> --lint             # structural validation; non-zero on a problem
scripts/phase-graph.sh <slug> --ready            # ready phase numbers
scripts/phase-graph.sh <slug> --ready-after N    # the ready set assuming N just completed
scripts/phase-graph.sh <slug> --deps N           # N's prerequisites
scripts/phase-graph.sh <slug> --dependents N     # phases N blocks
scripts/phase-graph.sh <slug> --size N           # S | M | L
scripts/phase-graph.sh <slug> --repos N          # N's SCOPE as a csv — the input to every lock check
scripts/phase-graph.sh <slug> --mcp [N]          # the MCP servers the plan (or phase N) needs
scripts/phase-graph.sh <slug> --mcp-policy [N]   # continue | require
scripts/phase-graph.sh <slug> --credentials [N]  # the credential ids the plan (or phase N) needs
scripts/phase-graph.sh <slug> --credential-policy [N]   # require | continue | "" (the phase overrides)
scripts/phase-graph.sh <slug> --accounts         # the **Accounts:** line as id<TAB>minHeadroom per line
scripts/phase-graph.sh <slug> --qa-exhausted     # waive | halt | <owner> | "" (the **QA exhausted:** line)
scripts/phase-graph.sh <slug> --person-check N   # allow | halt | <owner> | "" (phase N's Person-check bullet)
scripts/phase-graph.sh <slug> --decisions [N]    # the decision manifest as it holds: key<TAB>state<TAB>owner<TAB>blocking<TAB>source<TAB>value
scripts/phase-graph.sh <slug> --wait-budget [N]  # minutes<TAB>phase|plan — how long a phase may stay parked on its declared waits; nothing when the plan is silent
scripts/phase-graph.sh <slug> --waits-on N       # the refs phase N's `- **Waits on:**` bullet names, one per line
scripts/phase-graph.sh <slug> --gated N          # yes | no
scripts/phase-graph.sh <slug> --gate-kind N      # human | ai | auto | none
scripts/phase-graph.sh <slug> --gate-status N    # evaluate the gate (approval clears any kind)
scripts/gate-approve.sh <slug> N --by <who>      # record a clearance (--revoke restores the gate)
scripts/phase-graph.sh <slug> --notes N          # what earlier phases LEFT for phase N: source<TAB>kind<TAB>id<TAB>at<TAB>text
scripts/phase-graph.sh <slug> --boot-prompt N    # the copy-paste prompt for phase N (notes block included)
scripts/phase-graph.sh <slug> --boot-fanout "N M" # a fan-out's shared boot once + each phase's own block (#115)
scripts/phase-graph.sh <slug> --session-plan opus   # proposed session grouping
scripts/phase-graph.sh <slug> --qa-mode          # off | on <reason> | waived <reason>
scripts/phase-graph.sh <slug> --qa-result N      # the recorded verdict
scripts/phase-graph.sh <slug> --qa-prompt N      # the QA subagent's brief
scripts/phase-graph.sh <slug> --plan-status      # active | complete | abandoned | superseded
scripts/phase-graph.sh <slug> --closed           # exit 0 if the plan is closed, 1 if open
scripts/phase-graph.sh <slug> --memory-block     # done/ready/waiting, for the memory entry
```

A **closed** plan answers differently on purpose: `--ready` and `--ready-after` come back empty,
`--session-plan` returns a notice instead of groups, `--lint` still lints but exits `0`, and the board
prints a `🔒 CLOSED` banner in place of the ready/waiting/batching lines. `validate.sh` skips it and
`next-phase-prompt.sh` offers no boot prompts. See [the artifacts](artifacts.md#a-plan-can-be-closed).

## The helpers

| Script | What it does |
|---|---|
| `new-plan.sh <slug>` | Scaffold `docs/plans/<slug>.md` from the template. |
| `new-handoff.sh <slug> <N> <title> [status] [--qa] [--force]` | Scaffold the phase handoff, update `INDEX.md`, auto-fill dependencies and write the next phase's boot prompt — for a fan-out, the shared boot once and a block per unblocked phase. |
| `handoff-status.sh <slug>` | The INDEX, per-file status, and the live board. |
| `next-phase-prompt.sh <slug> <N\|none> [--phase M]` | End-of-phase banner, board, batching advice, and the boot for every newly ready phase (a fan-out's shared boot once); `--phase M` composes phase M's full prompt. |
| `phase-lock.sh <slug> claim\|release\|status\|list\|conflicts <N> [--owner <id>] [--scope <csv>] [--session <id>] [--force] [--git]` | Claim, release or inspect a phase lock; `conflicts` asks across every plan whether a live session shares your scope. `--session` (default `$PE_SESSION_ID`, else `$CLAUDE_CODE_SESSION_ID`) names the session in the lock, so the console can release it the moment that session ends. |
| `phase-lane.sh <slug> create\|merge\|remove <N> [--qa <round>] [--detach] [--repo <token>] [--owner <id>] [--force]` · `phase-lane.sh list [<slug>]` | A hand session's own checkout, made where the console keeps its own: a locked worktree of the phase's repository under `<root>/.worktrees/hand/<slug>/p<N>[-qa<r>]` on `pe/<slug>-p<N>[-qa<r>]` (or detached), folded back with ff-then-`--no-ff`, removed with `worktree remove` + `branch -d` — never a sibling folder of the project. |
| `phase-outcome.sh <slug> <N> complete\|waiting-external\|blocked\|needs-human\|partial\|no-defect [--reason …] [--needs KEY] [--rule …] [--command …] [--wait-minutes M \| --until ISO] [--watch ref]` | Declare how a session ended, machine-readably — the runner's channel (`PE_OUTCOME_FILE`); unsupervised, it lands in the console's inbox and is picked up the same way. `--needs <key>` is REQUIRED on `blocked` and `needs-human` (a decision key of the plan's manifest, or `credential` / `permission` / `gate` / `external` / `lock`) and is what the classifier reads before the prose. `--wait-minutes`/`--until` are accepted only with the three that PARK (`waiting-external`, `blocked`, `needs-human`). `no-defect` is "I looked, and there was nothing to fix". `--watch` is repeatable (at most 8: `gh:<repo>#run/<id>` · `gh:<repo>#pr/<n>` · `date:<ISO>` · `lock:<slug>/<phase>` · `cmd:"<command>"`); a ref of no shape the console polls is warned about on stderr ("will never be checked") and journalled `phase.watch-unpollable`. What the console does with the words: a `waiting-external` window is judged against the phase's wait budget (`--wait-budget` above: its `Waits on:` bullet, else the plan's `Wait budget:`, else the console's 8 h) — granted inside it, and a declared window past it refused with the arithmetic unless the plan countersigned a `date:` reaching that far; a `blocked` or `needs-human` clock is capped at 7 days (`DECLARED_CLOCK_MAX_MS`) and the cap journalled. Each word is acted on at most 4 times per phase (`DECLARATIONS_MAX_PER_PHASE`; past it `phase.declaration-refused`, and Retry clears the count), `waiting-external` being bounded by its own park count instead; unsupervised, a second `partial` inside 5 minutes collapses into the first (`DECLARATION_COOLDOWN_MS`). |
| `phase-outcome.sh <slug> <N> ruling --what "…" [--why "…"] [--kind ambiguity\|deviation\|deferral] [--cost-if-wrong "…"] [--for <M\|next\|all>] [--needs <key>] [--remember plan\|global] [--by WHO]` | The same script's **second shape**: what a session *decided*, as opposed to how it ended. Appends one NDJSON line to the plan's ruling ledger (`PE_RULINGS_FILE`, else `runs/<instance>/<slug>/rulings.ndjson`), stamped with its id and — with `--needs` — the decision key it answers (a manifest key, never a blocker short form). A ruling is never an outcome — nothing acts on it, and declaring one does not declare the other. `--remember plan` promotes it at once (a `## Decisions` row through `decisions.sh promote`, source `ruling`, then an attributed ack); `--remember global` asks the owning console to hold the words as its `policy.<key>` answer and exits 1 naming Settings ▸ Automation ▸ Policy answers when no console answers. |
| `phase-outcome.sh <slug> <N> needs-human --needs <key> --step <kind> --title "…" --why <reason> --guide <file> [--lang <tag>] [--proof <ref> \| --proof-words "…" \| --proof-type probe\|answer\|judgement\|attest] [--effort <min>] [--due <ISO> \| --due-when <ref>] [--unblocks <phases>] [--window <duration>] [--option <id>=<label>…] [--tried "…"]` | The same script's **step form**: an act only a person can do, raised as an item on Your turn (`--act` is `--step operator-act`). `--why` names one of the ten reasons (absent, the kind's default, marked inferred) and `--guide` the full guide; a step with no proof is refused. Exits: 0 recorded · 2 malformed, or refused by a rule of the door (no proof, a secret in a value, a guide over its limits) · 3 the proof already holds, nothing raised · 4 the guard refused — the AI could do it itself, or nothing refused it. `references/turn.md` has every flag. |
| `phase-outcome.sh <slug> <N> handled --what "…" [--note "…"] [--link …]` | The script's **third shape**: what a session settled without asking a person, for *Handled by the AI*. It is never an outcome; a link is held to a commit, a pull request, an issue or a journal line, and every field goes through the secret screen. The row lands in `handled-sessions.ndjson`, read as the session's and never as the guard's. |
| `session-hook.sh` | The user-scope Claude Code hook — four entries, SessionStart · SessionEnd · Stop · Notification — that reports a session to the console owning its directory; installed by `phase-console install-hooks` or Settings ▸ Automation ▸ Session presence. Notification carries the ask's own `message` and its `notification_type`. The owner is resolved through the registry (`viewer/shared/instances.mjs owner`, from `$DOCS_ROOT` when it is an absolute existing directory, else the session's cwd) with no only-console fallback; a directory no registered console claims is recorded `unowned` in the machine's sink, `<state home>/fleet/sessions/inbox/`, rather than dropped or filed against the wrong console. The record is POSTed with a 2 s timeout; when no console answers it lands in the instance's `sessions/inbox/`, and when the console refused the connection and there is a `node`, the hook drains that inbox itself with `phase-console sessions ingest` — in the background, except at SessionStart, where it waits for the peers line it puts in the new session's context. `PHASE_CONSOLE_HOOK_INGEST=0` leaves the inbox for the console; `PHASE_CONSOLE_HOOK_OFF=1` silences the hook. Always exits 0. |
| `decisions.sh <slug> [--phase N] answer <key> --value … \| waive <key> --reason … \| promote --from-ruling <id> --key <key> \| list` | Write the decision manifest's twin (`docs/handoffs/<slug>/decisions.md`), which `--decisions` merges over the plan's own `## Decisions` rows — never edit it by hand. `answer` records a value, `waive` that the decision does not apply, `promote` turns a ruling into a standing answer (found by the id `phase-outcome.sh` stamps on the RULING line, never its ack; `--key` is optional for a ruling that carries its own `decisionKey`); `--phase N` scopes the row to one phase. |
| `qa-record.sh <slug> <N> <pass\|fail\|waived\|pending> [--report <path>] [--round N] [--reason TEXT]` | Record a QA verdict. `--round` defaults to previous + 1 and is what writes the `## QA rounds` ledger (refused with `pending`); `--reason` is `waived`-only and lands in `## QA waivers`. Read the history back with `phase-graph.sh <slug> --qa-history N`. |
| `close-plan.sh <slug> [--status abandoned\|superseded\|complete] [--reason "…"] [--reopen] [--force]` | Close a plan that will never finish, or `--reopen` one. Sets `status:`, `closed:` and `closed_reason:`, and releases the plan's own phase locks. `complete` is refused while the run branch `pe/<slug>` is off its origin trunk, a landing row is `conflict`/`failed`, or a `plan:<slug>` issue is open — `--force` closes over them and records it (#320). Idempotent; reads git, never writes it. |
| `validate.sh <slug>` | Full validation — plan structure *and* handoff consistency. |

## The console's own commands

| Command | What it does |
|---|---|
| `phase-console install-hooks \| uninstall-hooks \| hooks-status [--settings <file>]` | Add, remove or report the four session-presence entries in `~/.claude/settings.json` (or the file `--settings` names) — merged, never clobbered, idempotent. `hooks-status` exits 0 when they are installed and 1 when not. |
| `phase-console doctor [instance] [--json]` | The report described in [the control surface](#the-control-surface-at-a-glance): the prelude's probes and the machine rows, from the console on the instance's port or, with none, from disk (`mode: offline`). Exit 1 names the first failing row that blocks; `--json` prints the report as `GET /api/doctor` serves it. |
| `phase-console report [instance] --since <iso> [--until <iso>] [--replay] [--json]` | The week in numbers, read from the instance's state directory with no console needed: how much of each run's working life it sat stopped and who ended each stop, the stops today's rules would not make, failure-streak and verify-failed halts, phantom spend, the queue, the holder and phase ETAs, stall cards on finished lanes, resumes cut by the closeout cap, phases closed with an unrun verification, the model each phase ran on, and what re-reading the context cost (cache-read volume, the mean context a call re-read, the boot prefix's share) — then the plan-acceptance targets judged on them. `--replay` re-derives the streak, spend, ETA and holder numbers with today's models over the same journals. It never writes, and ships in both editions. |
| `phase-console sessions ingest [instance] [--root DIR] [--json] [--quiet] [--peers-of <session>]` | Drain an instance's session-presence inbox through the registry's own code with no console up: every event applied with its lateness, one older than the history horizon applied as history, one older than a week refused. It never drains under a console — when the instance's own console answers on its port, or the port answers too slowly to tell, it says so and does nothing, because a running console drains its own inbox. Prints `drained <name>: N applied (N as history), N refused, N left`; `--peers-of` adds one `peers=<sentence>` line, the live sessions in the root without that one. One drain at a time across processes. |
| `phase-console owner enroll \| status \| lock [--console <name\|port>] [--json]` | The owner key from a terminal, in both editions, over the console's loopback. `enroll` prints the first key's one-time link (good for ten minutes) to open in a browser **on this machine** — a console that already has a key refuses, and a later key is enrolled from a browser signed in as the owner; `status` says whether the door is `unenrolled` or `enrolled`, with the keys and the requests waiting (`unlocked` is what a browser inside an owner session reads in `/api/state`); `lock` ends every owner session. A supervised session's `enroll` and `lock` are denied at its hook (`console-forge`). |
| `phase-console grants list \| revoke <id> \| revoke-all [--console <name\|port>] [--reason <words>] [--json]` | The scoped grants from a terminal: `list` shows each grant's rule, scope, who gave it through which door, until when and what it changed; `revoke` ends one live grant and `revoke-all` every one, undoing exactly what each row says. Taking authority away needs no owner key; a supervised session's revokes are denied at its hook. |


## The machine profile

`~/.config/phase-console/fleet.json` holds what is true of the machine rather than of one project. Every
console on the machine reads it; it is written from a shell, never from a browser:

| Field | What it is |
|---|---|
| `remoteHost` · `remoteUsers[]` | The `--remote` hostname and the logins allowed through it — inherited as a pair, so a half-written pair leaves a console local-only rather than refusing to boot |
| `notifyCommand` | The out-of-band notifier, used when `PHASE_CONSOLE_NOTIFY` is unset |
| `webhooks[]` | `{url, name?, categories?}` |
| `categories` | `{<id>: bool}` |
| `quietHours` | `{start, end, allowUrgent}` |
| `maxSessions` | The machine's lane ceiling — every console's live lanes summed |
| `hookScript` | An absolute path; a relative one is ignored |
| `instances.<id>` | `{autostart, overrides}` — one console's start policy (`true`, `false` or `once`, [above](#whether-a-login-starts-it)) and its own values for the overridable fields |

Each field resolves in one order: a flag or environment variable wins (`--remote`, `PHASE_CONSOLE_NOTIFY`),
then this console's `overrides`, then the machine-wide value. Six fields can be overridden per console
(`OVERRIDABLE_PROFILE_KEYS`: `remoteHost`, `remoteUsers`, `notifyCommand`, `webhooks`, `categories`,
`quietHours`); `maxSessions` and `hookScript` are the machine's alone. `GET /api/fleet/profile` shows what
this console takes from the file with each field's source named, so an override is visible rather than a
surprise.





---
