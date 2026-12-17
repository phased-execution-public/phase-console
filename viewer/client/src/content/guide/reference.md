## Console flags

All eight capability switches are off unless named. Flags are read once, at startup.

| Flag | Meaning |
|---|---|
| `--root <dir>` / `-r` | Open this repository immediately, skipping the picker. |
| `--allow-writes` | Scaffold plans and handoffs, record QA, take locks, close and reopen plans. Never commits, never pushes. |
| `--allow-run` | Enable the autopilot. Separate from writes on purpose. |
| `--no-converge` | Keep the convergence loop's automatic passes off — boot, a docs change, the sweep, the minute after a stop. *Recover & continue* still runs one pass when you press it. |
| `--allow-terminal` | Open a shell in the browser. No deny list, no approval hook: whoever is at the keyboard is the policy. |
| `--allow-agent` | Interactive `claude` sessions — including recovery and QA reviews — and the *New plan with AI* wizard. |
| `--allow-accounts` | Register Claude accounts and choose one per run. The usage meters need no flag. |
| `--allow-mcp` | Register MCP servers, hold their credentials, and attach them to plans and phases. *Reading* the registry, the statuses and the catalog needs no flag. |
| `--allow-webhooks` | POST every announcement this console makes to URLs you register — Slack, Discord, Telegram, your own relay. Off means no outbound request is made at all, whatever is registered. *Reading* the destination list needs no flag. The payload schema and the Slack/Discord/Telegram recipes are in [docs/webhooks.md](https://github.com/phased-execution-public/phase-console/blob/main/docs/webhooks.md) — a link rather than a path, because a packaged copy ships no `docs/` directory. |
| `--allow-publish` | Push `pe/*` branches (never a trunk, never with force), where a plan's `permission.destructive` row allows it. Off means no push, ever; a `Land: pr` landing parks with the reason. |
| `--port <n>` / `-p` | Pin a port instead of deriving one from the repository path. Never probed past. |
| `--host <addr>` | The bind address. Defaults to `127.0.0.1` and there is no good reason to change it — see **Mobile setup**. |
| `--no-open` | Do not open a browser on start. `PHASE_CONSOLE_NO_OPEN=1` does the same. |
| `--remote <host>` | Also answer to this hostname, behind a proxy that authenticates callers. A request to it needs an allowlisted login. |
| `--remote-user <login>` | A login allowed to arrive that way. **Required** by `--remote`. |
| `--max-sessions <n>` | Global ceiling on concurrent sessions. Default 3; a run may ask for fewer, never more. |
| `--default-skills <csv>` | Skills seeded into every new run. Repeatable and additive — unticking one in the console is still a real off. |
| `--scripts <dir>` | Use a different phased-execution checkout. |
| `--log-file <path>` / `--no-log-file` | Structured log destination. Defaults under `~/.local/state/phase-console/`. |

## Environment variables

| Variable | Does |
|---|---|
| `PHASE_CONSOLE_NOTIFY` | A command run as `cmd "<title>" "<body>"` for every announcement. Environment-only on purpose. |
| `PHASE_CONSOLE_URL` | Which console `btw` talks to. |
| `PHASE_CONSOLE_HOME` | Where the console's own install lives, for the CLI. |
| `PHASE_CONSOLE_REMOTE_USERS` | Comma-separated logins, the same as repeating `--remote-user`. |
| `PHASE_CONSOLE_MAX_SESSIONS` | The default for `--max-sessions`. |
| `PHASE_CONSOLE_DEFAULT_SKILLS` | The default for `--default-skills`. |
| `PHASE_CONSOLE_NO_OPEN` | `1` suppresses the browser launch. |
| `PHASE_CONSOLE_LOG` | The default log path; empty disables the file. |
| `PHASE_EXEC_GATES` | `1` lets `cmd` gate checks actually run a command. |

## Console verbs

| Verb | Does |
|---|---|
| `phase-console <repo>` | Run the console for that repository. A bare first argument is a **root**, not a verb. |
| `phase-console install-skill` | Put the skill files where Claude Code reads them. For a packaged copy — a plugin or a clone never needs it. `uninstall-skill` takes them out again. |
| `phase-console install-hooks` | Add the session-presence hook to `~/.claude/settings.json`, so the console knows which sessions are live. `uninstall-hooks` removes it; `hooks-status` says whether it is there. |
| `phase-console doctor [instance] [--json]` | Whether this machine is ready to run: the checks a run's start makes, with no plan — accounts, MCP servers, the `claude` login, a delivery channel, the presence hooks, the CLI version against the relay floor, `gh auth status`. Exit 1 names the first blocking row that fails. |
| `phase-console sessions ingest [instance]` | Apply the presence hook's queued drops while no console is running — the hook runs it itself when its POST finds nobody. It does nothing while the console answers, because that console drains its own inbox. |
| `phase-console owner status \| enroll \| lock` | The owner key from a terminal. `status` says whether the console is `unenrolled`, `enrolled` or `unlocked` (a key is enrolled and this request is the owner's), and lists the keys and the requests waiting. `enroll` prints the first key's one-time link, good for ten minutes and for one use: open it in a browser on this machine, and it opens `#/settings/permissions?enrol=<token>` to enrol a passkey. A console that already has a key refuses; a later key is enrolled from a browser signed in as the owner. `lock` ends every owner session now, so the next high-risk press asks for the key again. `--console <name\|port>` picks which console to ask, `--json` prints the raw answer. A supervised session cannot run `enroll` or `lock`. |
| `phase-console grants list \| revoke <id> \| revoke-all` | The scoped grants from a terminal. `list` shows every grant, newest first: its rule and scope, who gave it and through which door, until when, and what it changed. `revoke <id>` ends one live grant and undoes exactly what it changed; `revoke-all` ends every live grant. Revoking takes authority away, so no owner key is needed. `--reason <words>`, `--console <name\|port>` and `--json` are its flags. A supervised session cannot revoke. |

`./start` is the clone's equivalent, and it takes a **repository, not a verb**: its first bare
argument becomes `--root`.

## Gate checks

Add `- **Gate-check:** <type> …` to a phase to say what holds it up — and **who can clear it**. An
`ai` gate is cleared by the booted session itself; a `manual` gate waits for a person; the rest clear
themselves.

| Syntax | Category | Clears when |
|---|---|---|
| `ai <check>` | ai | A booted session verifies the plan's Gates conditions, does the work to make them true, and records the clearance — or you approve it. Prefer this. |
| `manual <who>` | human | Never by itself. A person does the Gates bullet's numbered steps, then approves on the phase page's Gate card. |
| `phase 8` | auto | Phase 8 of this plan is done. |
| `phases 6,7,9` | auto | All of them are done. |
| `plan other-slug:6,8` | auto | Those phases in a different plan are done. |
| `date 2026-12-01` | auto | On or after that date. Range-checked, so a nonsense date fails closed. |
| `deadline 2026-12-01` (or `by …`) | auto | Only before that date — after it the gate reads OVERDUE. |
| `cmd <command>` | auto | The command exits 0. **The autopilot evaluates it (`PHASE_EXEC_GATES=1`); page views never execute it** — running a command written in a document is worth an explicit opt-in. |

**Approving** — the phase page's Gate card, or `scripts/gate-approve.sh <slug> <N> --by <who>` —
clears a gate of **any** kind: the row lands in `docs/handoffs/<slug>/gate-status.md`, and revoking
it restores the gate. When the gate is a person's ask today, the card draws it as an item of **Your turn**
and links there, where Approve takes its evidence; any other gate keeps the plan's own **Approve** and
**Revoke**. A `*(GATED)*` heading with no Gate-check at all reads as an **ai** gate (the
default since 5.0.0) — and fails the plan's lint until the author says which it is.

## Review holds

A `requested-changes` verdict on a phase (**Plan → a phase → Read the diff**) stops this console
from boarding every phase that DIRECTLY depends on it. It behaves like an unapproved gate — the
phase record reads `gated`, the journal line is `phase.review-held` — and it is released by
approving or withdrawing the verdict.

| Where it lives | `runs/<instance>/<slug>/review/phase-NN.json` (never `docs/`) |
| --- | --- |
| Who honours it | this console only — `phase-graph.sh` cannot see it |
| Verdicts | `approved` · `requested-changes` · `commented` |
| Flag to record one | `--allow-writes` (reading the diff needs none) |
| Endpoint | `GET`/`POST /api/plans/<slug>/review/<phase>` |

## Review comments and Send back

Comments are anchored to `path` + `side` + `line` and stored alongside the verdict in the same
file (schema v2). **Send back** re-boards the phase with every unresolved comment quoted; the
prompt is composed on the server, never taken from the request body.

| Flag to comment | `--allow-writes` |
| --- | --- |
| Flag to send back | `--allow-run` — it starts a session that edits the repository |
| Endpoints | `POST /api/plans/<slug>/review-comment/<phase>` · `POST /api/plans/<slug>/review-send-back/<phase>` |
| Journal line | `phase.review-follow-up` |
| Boarding | rung `reboard-review-follow-up`, situation `review:follow-up` — the one hint that boards a phase the board reads `done` |

## Auto reviewer

Off by default. With **Review each phase** on, a fresh session reads each finished phase's diff
and records its findings as comments. It never resumes the phase's own session. When the plan
already reviews its own work — a section that dispatches a reviewer, or `**QA gate:** on` — the
launch form says every phase would be reviewed twice; keep one of the two. Beside each phase's
model and effort the same form reads `runs <value> · <source>`, the value the phase will board with.

| Setting | `reviewEachPhase` (run) · `reviewEachPhaseByDefault` (preference) |
| --- | --- |
| What it may record | `reviewerPolicy`: `comment-only` (default — nothing is held) or `may-hold` |
| Tools it is given | `Read`, `Grep`, `Glob` — no `Bash`, no `Edit`, no `Write` |
| Cost | ¼ of the phase budget, charged to the phase and the run |
| Journal lines | `phase.review-session` · `phase.review-session-done` · `phase.review-session-skipped` · `phase.review-session-failed` |

## The ultra tiers

Two opt-ins the CLI can do and the console does not turn on for you. Both are off on every run, in
every profile, and neither is a stored preference: they spend, and a thing that spends is chosen in
front of somebody.

**Ultracode** is a word, not a flag. With it on, every prompt this run composes — the boot prompt
and all five briefs — carries a standing line saying the session may use the Workflow tool where
the work fans out. A workflow runs dozens of agents at once, so it is a token bill rather than a
speed setting. The bounded sessions beside a phase never get it: the auto reviewer, the QA verdict,
the closeout, the PR and merge-queue sessions are each asked for one artefact and given the budget
for one.

| Setting | `ultracode` — on the run, on one phase (`phaseOptions`), or on an agent ticket |
| --- | --- |
| Resolution | the phase's answer beats the run's, in both directions; silence at both is off |
| Where it lands | the phase prompt only — `ULTRACODE_LINE` in `server/skills.ts` |
| Cost | tokens, unbounded by anything this console meters |

**Cloud review** runs `claude ultrareview` — a multi-agent review in Anthropic's cloud, billed to
the account the run spends. Findings ride the same channel the auto reviewer's do: same file, same
banner, same `reviewerPolicy`. The runner spawns it, never a phase session, because it blocks for
up to half an hour.

| Setting | `ultraReview`: `off` (default) · `each-phase` · `at-settle` |
| --- | --- |
| Where it reads | the phase's own lane worktree, or the run's checkout before the branch settles |
| One click | `POST /api/run/<slug>/ultrareview` — the at-settle shape, on demand, at any time |
| If the CLI cannot do it | the run says so and carries on: `unknown` with a reason, never a verdict and never a park |
| Journal lines | `run.ultrareview` · `run.ultrareview-done` · `run.ultrareview-skipped` |

## Run timeline

The run's fold **Where the time went** opens on **When each phase held the lane**: the run on one
absolute axis, a row per phase, every bar held to a journal line. It answers a different question from
**How each phase's clock was split**, under it — that one splits each phase's own clock, this one says
*when* each phase held the lane. Logs ▸ **Journal** draws it for any run, a finished one too.

| Bar | What the lane was doing |
| --- | --- |
| `working` | a session was running — measured from its `phase.session` line: it ended there, and began that line's `ms` earlier |
| `verifying` | §Verification was running — the automatic proof measured back from `phase.verify`'s own command times, and the person-check path bracketed by `phase.awaiting-verification` → `phase.verify` |
| `queued` | waiting for a scope somebody else held — a queue episode, `phase.queued` → `phase.queue-closed` |
| `waiting` | parked on something outside the phase — a wait, an MCP preflight |
| `down` | the RUN was down (the legend says *run down*) with this phase in flight — halted, parked, paused, stopped or shut down — until the next start; the bar's tooltip names the cause (`halted: plan-lint`, `stopped by operator`) |
| `frozen` | stopped by the operator (a SIGSTOP: no spend, real wall-clock) |

Working means a session and nothing else, so a stretch no line claims is left as a gap: the phase
was in nobody's hands. A phase settled by reconcile ends its lane there, and a run that goes down
ends the work of every lane it held (control-tower phase 61 — until then all of it was drawn as
`working`).

A **hatched** bar is still open. Ticks along a lane mark `board`, `verify`, `rung`, `park`,
`wall`, `outcome`, `session` (a session ended — its mode, how it ended, what it cost), `ask` (a
question or a card was raised or answered) and `policy` (the console answered something by itself);
`start` ticks sit on the axis itself, one per start of the run, naming its door. A `note` tick is a
person's note on the run — on its phase's lane when it names a phase that ran, else on the axis — and
reads `pinned` while it is a standing decision. Ticks that would cover each other are drawn as one counted
mark: `✎×4` when they are one kind, `●+3` when they are mixed, and its hover lists each. **Zoom** narrows
the axis with **−** and **+**, or with ⌃ or ⌘ and the wheel, and the quick ranges *Last hour*, *6 h*, *24 h*
and *All* jump to the last stretch of the run or back to the whole of it. The zoom is in the address
(`?zoom=`), so a reload keeps it. The **critical path** highlighted here is the longest dependency chain
weighted by each phase's MEASURED session and verification time, never by a bar still open — not
the plan page's estimate, which answers what is left rather than what happened.

A phase boarded twice offers **attempt comparison** — press its `×2` for *Phase N's attempts*: what
changed between two boardings —
outcome, model, duration, spend, ladder rung, and every §Verification command whose result moved.
An attempt is one BOARDING, and its spend is summed from its own `phase.session` lines, so it is
never the phase's cumulative total. A figure that was never recorded reads *not recorded*, never
`$0.00`.

| Where it comes from | the run journal — nothing is read from the checkpoint |
| --- | --- |
| Endpoint | `GET /api/run/<slug>/timeline` · `GET /api/run/<slug>/attempts/<phase>` |
| Flag to see it | none — reading is always allowed |
| If the journal was truncated | *Journal truncated* beside the heading, and a lane it cut reads *starts mid-flight* |

## Landing packet

The console never pushes, so a finished plan hands you its work as files: the **Landing packet**,
folded at the foot of the plan's **Phases**, or the API below.

| Thing | Value |
|---|---|
| Where it is written | `~/.local/state/phase-console/runs/<instance>/<slug>/landing/` |
| The manifest | `landing.json` — branch, range, commits, file list, apply commands |
| The history | `<slug>.bundle` — `git bundle`, fetchable |
| The readable copy | `patches/NNNN-….patch` — `git format-patch`, appliable with `git am` |
| The range | parent of the plan's oldest commit … `HEAD` |
| Reading it | `GET /api/plans/<slug>/landing` — no flag |
| Composing it | `POST /api/plans/<slug>/landing` — `--allow-writes` |
| Downloading one | `GET /api/plans/<slug>/landing/<name>` — only a name the manifest lists |

Composing replaces the previous packet. It carries commits, so anything uncommitted is not in it and
the card says how much.

## Where things live

| Path | What is in it |
|---|---|
| `docs/plans/` | The plans. Yours, in git. |
| `docs/handoffs/` | Per-phase handoffs and locks. Yours, in git. |
| `~/.local/state/phase-console/` | Run checkpoints, journals, the log. Never inside your repository, so `git status` stays clean. |
| `~/.config/phase-console/` | Preferences — notification categories, push devices — and your autopilot policy, plus `instances.json`, which records this console's root, port and name. |
| `~/.config/phase-console/fleet.json` | The machine profile a console inherits and may override: the remote host and logins, the notify command, webhooks, categories, quiet hours, the machine's lane ceiling. |
| `~/.local/state/phase-console/accounts/learned.json` | What the machine has learned about each Claude credential — its walls, the entitlement breaker, when its meters were last read, its organisation (hashed), and the tombstone of a removed registration. Every console on the machine reads the same file; the registrations themselves stay per console. |
| `~/.local/state/phase-console/cli-init.json` | The newest Claude CLI version a session on this console reported — what the relay's floor is judged against. |
| `~/.local/state/phase-console/relay/state.json` | The relay's memory across a restart: the questions each run has asked, and the answers kept for a session that resumes. |
| This browser's `phase-console.ui` | What this browser remembers about how you look at things: the theme and density, the panel's width and mode, each page's **Everything**, the rows and folds you left open, a table's columns, the map's lock and the terminal's font size. Nothing in it is a setting of the console. |
| `.phase-console.json` | Optional, committed at a repository root: `{"name": …, "port": …}` names that project's console for everyone who clones it. |

## The engine, if you would rather drive it yourself

Everything the console shows comes from these scripts. It never recomputes status in the browser, so
what you see here and what you get in a terminal cannot disagree.

```bash
scripts/phase-graph.sh <slug>              # the board
scripts/validate.sh <slug>                 # lint the plan
scripts/phase-lock.sh <slug> status N      # who is working this phase
scripts/qa-record.sh <slug> N pass --report …   # record a QA result
```

The full set — boot prompts, session batching, gate status, handoff scaffolding — is in
`docs/controls.md`.

## Your turn: the script and the routes

A session that needs a person declares it with `phase-outcome.sh`. The console raises one item on
**Your turn**, announces it once, checks it, and answers back to the session. The session's own
reference is `references/turn.md`; these are the words a person meets.

```bash
scripts/phase-outcome.sh <slug> <N> needs-human --needs <key> --step <kind> --title "…" --why <reason> --guide <file>
scripts/phase-outcome.sh <slug> <N> handled --what "…" [--note "…"] [--link <ref>]…
```

| Flag of `needs-human --step KIND` | Says |
|---|---|
| `--why REASON` | Why only a person fits it: one of ten reasons, held to what the kind allows. |
| `--guide FILE` · `--lang TAG` | The full guide a person follows, and its language. A Persian one is drawn right to left. |
| `--effort MIN` · `--due ISO` · `--unblocks PHASES` | How long it takes, when it falls due, and the phases it unblocks. |
| `--proof-type TYPE` · `--proof-words TEXT` | How it is proven: `probe`, `answer`, `judgement` or `attest`, and the words a checking session reads when no command can. |
| `--option ID=LABEL[::CONSEQUENCE]` · `--recommended ID` · `--allow-decline` | A decision's choices, the one recommended, and whether *Not doing this* is offered. |
| `--window DURATION` | How long it may wait, at most seven days. |
| `--tried TEXT` | What the session ran and how it failed — the answer to a refusal. |

The exit says what became of it. `0`: written. `2`: refused for its shape — a reason the kind does not
allow, no proof, a secret in any value. `3`: the proof already holds, so nothing is raised and the
session carries on. `4`: the guard refused it, because the AI could do the act itself — every command
its guide asks for is one the run's own policy allows — or because a permission block cites no wall
the console recorded (*nothing refused this — run it*). A refusal is a row under *Handled by the AI*.

`handled` is not an outcome. It records what the session did instead of asking a person, as a row under
*Handled by the AI*: `--what` says what, `--note` adds a line, and up to eight `--link` refs point at a
commit (`commit:<sha>`), a pull request (`pr:[owner/name]#<n>`), an issue (`issue:[owner/name]#<n>` or
`#<n>`), a journal line (`journal:<slug>/<runId>#<line>`) or the URL of a GitHub commit, pull request or
issue. A value shaped like a secret is refused.

| Endpoint | Does |
|---|---|
| `GET /api/turn` | Your turn's one read: the round that read it, the headline, the groups with their counts, and what was handled. `?seen=<ISO>` counts the handled rows since then. |
| `GET /api/turn/:id` | One item explained: what it asks, its guide, its attempts, and why it is a person's. |
| `POST /api/human-steps/:id/<verb>` | A press on one item: `check`, `snooze`, `cannot`, `ask`, `evidence`, `answer`, `decline`, `grant`, `deny`, `convert`, `rewrite` or `override`. |
| `GET /api/permissions/grants` | Every grant, newest first. |
| `POST /api/permissions/grants/:id/revoke` · `POST /api/permissions/grants/revoke-all` | End one live grant, or every one. |

`answer`, `decline`, `deny`, `convert`, `grant`, `rewrite`, `override` and the two revokes are authority
presses, a person's to make. The Permissions guide covers grants and the owner key.

## Keyboard

A handful of chords, and the palette names the rest. The 2.x list was seven single-letter jumps you had
to memorise from a card you had to remember to visit; the palette replaced them with one chord that shows
you its own contents — every page, every plan, the ready phases, every verb — and prints the chord on
itself, in the header, on a desk.

| Key | Does |
|---|---|
| `⌘ K` | Opens and closes the palette — go to, find, or do — even while you type (Ctrl+K elsewhere) |
| `/` | Opens the palette when nothing has your typing |
| `⌘ I` | Opens and closes the panel's **Details** on a desk (Ctrl+I elsewhere) |
| `Esc` | Closes a dialog, a sheet, the palette, the bell or this guide |
| `←` `→` | On the panel's focused edge, widen or narrow it, 16 px a press (×4 with Shift) |

A Ctrl chord does nothing inside a terminal, where Ctrl+K and Ctrl+I belong to the shell; a ⌘ chord still
works there. Everything the old letters reached is in the palette by name: type `ready` for the phases
that are next up, `insights` for the numbers, `help` or `guide` for this sheet.

## The route map

A plan's **Phases** has a **Map** view beside **Table** and **Handoffs & QA**, and it draws the plan as
a route: a station per phase, a line per dependency. It opens locked, as a picture the page scrolls past;
press **Pan and zoom** (the lock) to drag and pinch it, and this browser remembers which you chose. The
zoom readout, **−**, **+** and **Fit** work either way, and double-clicking the map fits it too. A plan too
big to show whole never draws its stations smaller than they can be read. Instead:

- **Fit rows** fits every row of the plan across the frame, then you pan along its waves.
- The **minimap** under the frame shows the whole plan and where you are — *Waves 3–5 of 9* — press it
  to go there, or drag along it.
- **Find a station** (on a plan of twenty stations or more) searches by number or title: Enter jumps to
  the next match, Shift+Enter to the one before, Esc clears it.
- The stations are one tab stop: focus the map, then the **arrow keys** walk from station to station, and
  Enter opens the phase. On a touch screen the first tap shows the station's facts with **Open phase**.

A station's name is drawn only while it is at least 9 px tall on screen. Smaller, the map shows the phase
numbers alone, and you hover, tap or zoom to read a name. The station a pointer, a finger or the keyboard
is on keeps its name, and so do its neighbours and the one a search or the page selected. The track line runs behind the labels, never through them.

The tools above the map change what it shows, and each is a part of the address
(`#/plan/<slug>/phases?view=map`), so a reload keeps the picture and a link opens the same one:

- **Filter** chips by state (`status=`), repository (`repo=`) and size (`size=`). A station that fails a
  filter is dimmed, never removed, so the map keeps its shape.
- **Trace** (`sel=`) lights the chains through one station and says *waits on 34 · unblocks 6*.
- **Colour by** (`color=`) — **State** (the default), **Repository**, **Size**, **Cost spent** or **Time
  taken**.
- **Layers** (`layer=`) — **Names** or **Short names**, **Batches**, **Critical path**, **Wave headings** and
  **Done waves**; turned off, the finished waves fold into one column (*Waves 1–8 done*). `layer=none` draws
  numbers only.
- **Layout** (`layout=`) — **Left to right** (the default), **Top to bottom**, or **One lane per
  repository**.
- **Export** the picture as **SVG** or **PNG**, and **Clear the tools** puts every tool back.

On a desk, a station's hover card gives its state, size, estimate, cost, attempts, claim and gate, with
**Open phase**, **Inspect** and **Trace**.

**Handoffs & QA** (`?view=handoffs`) is each phase's record in plan order: what its session handed off and
what its review found, side by side, and a row opens onto the two as cards — the handoff and its word, the
QA regime, verdict, rounds and report. An old `?view=qa` address opens it too.

Two more readings sit beside **Table**, **Map** and **Handoffs & QA**. **Schedule** (`?view=schedule`) draws when each phase
still to run is expected to start and end, *if nothing waits for a seat*: each starts once everything it
waits on is expected to end, and takes its estimate. **Burn-up** (`?view=burnup`) draws the phases done, and
their weight done, over time against the plan's whole, with the forecast's band from now to its earliest
and latest finish.

A station's paint is its status (the eight states below). A **Stuck** phase is drawn in the waiting
paint with an alert glyph; only a summons — something a person must do — wears the amber ring.

## The eight states

Every badge in the console is one of eight **UI states**, each with its own colour, icon and plain
word — and colour is never the only carrier: the word and the icon are always there. Amber is one
state's alone: **Needs you** — and since 6.0 it is never read off a status word by itself. It comes
from an open item in your inbox, or from a word that only a person can move: a sign-off, a sign-in,
an outstanding decision, a landing conflict. Everything else paints what it is, and settled things go
quiet. The underlying vocabularies (a run's status, a phase record, the board, a situation) each map
onto these eight; the tables further down list every word under the state it reads as.

| State | Badge | What it means | Underlying words |
|---|---|---|---|
| `needs-you` | **Needs you** | Stopped until a person does something — an approval, a gate, a sign-in, a decision, an errand. The only amber. | phase `awaiting-verification` (**Awaiting sign-off**) · an MCP server or account to sign in · an outstanding decision · a landing conflict · anything with an open inbox item |
| `failed` | **Failed** | The attempt failed — a red verification, or a session that produced nothing the board accepts. | phase `failed` · QA `fail` |
| `running` | **Running** | A session is working right now, or the run is on its way to a stop. The only state that may pulse. | run `running` `halting` `pausing` `stopping` · phase `running` · board `in-progress` (**In progress**) · a machine's situation |
| `verifying` | **Verifying** | The session finished; the console is running the plan's §Verification itself. Running's family, drawn dashed on a map or a track. | phase `verifying` |
| `waiting` | **Waiting** | Asleep on something that settles by itself or by a press — a dependency, a usage window, an external clock, a pause you asked for, a halt whose errand waits in the inbox. | run `waiting` `paused` `frozen` `halted` `parked` `interrupted` · phase `waiting` `gated` `parked` `interrupted` · board `waiting` `gated` `blocked` `stuck` (**Stuck**, with an alert glyph) · a situation that waits on time or someone else |
| `queued` | **Queued** | In line — next up, or behind something holding the same repos. A board phase that is `ready` reads **Next up**. | run `queued` · phase `queued` `pending` · board `ready` · QA `pending` |
| `skipped` | **Skipped** | Taken off this run's list by the operator. Not finished, not failed. Also how a word the console does not know reads: **Unknown**, never a borrowed colour. | phase `skipped` · QA `waived` · an unknown word |
| `done` | **Done** | Finished and recorded on the board. | run `finished` (**Finished**) · phase `done` · board `done` · QA `pass` · a situation the board already settled |

A thing several vocabularies describe at once reads as the **worst** of them, in the order above —
except that the board saying `done` wins over everything: a run record the board has overtaken is
history, not a state.

## The vocabularies underneath

They coexist on purpose, and they nest. A **plan** has a status (is anyone still pursuing this at
all). A **run** has a status (what the autopilot is doing with it right now). Each **phase in that
run** has a record (what happened to it here). The **board** states what is true of a phase on disk.
And a **claim** says whether somebody is already working it.

Every badge in the app says this on hover; the tables below are the same text in one place, and the
badge each word wears is its UI state's.

## Plan status

The only one that is *stored* rather than computed — "does anyone still care?" cannot be read off the
files. The last three are **terminal**, which is what the app calls **closed**.

| Word | What it means | What to do |
|---|---|---|
| `active` | Live work. The plan asks for attention: ready phases, boot prompts, warnings, notifications. | Whatever the board says is boarding. |
| `approved` | Signed off, not started. | Start it when a lane frees. |
| `proposal` | Drafted, not signed off. | Get a decision on it. |
| `backlog` | Parked deliberately, with intent to return. | Nothing yet — it is waiting on purpose. |
| `complete` | Every phase landed and the work is finished. | Nothing — it has stopped asking. |
| `abandoned` | Dropped. It will not be finished, and that is a decision, not a failure. | Nothing. Reopen if it comes back. |
| `superseded` | Replaced by a different plan. The reason names the replacement. | Follow the plan that replaced it. |

A closed plan **goes quiet without going away**: no ready phases, no boot prompts, no notifications,
and it leaves every portfolio total. Its board still renders, search still finds it, and real
structural damage is still reported. Close or reopen from **⋯ ▸ Close plan** — reopening is always
available, so closing is a cheap, reversible call.

## Run status

| Word | Reads as | What it means | What to do |
|---|---|---|---|
| `running` | Running | The autopilot is driving: sessions spawn, verify and hand off by themselves. | Nothing — watch its lanes. Pause, Freeze and Stop all apply. |
| `pausing` | Running | A pause is armed: whatever is running finishes, and nothing new boards. | Wait for the boundary, or Cancel pause to keep going. |
| `paused` | Waiting | Stopped between phases at your request; nothing is running. | Press Continue when ready — it picks up exactly where it left off. |
| `waiting` | Waiting | Asleep on a clock: an account's usage window reopening, an external wait a session declared, or — while a verification or permission card stands — a person, with the run's clock at the soonest card's expiry. A card that runs out its clock unanswered parks its phase as `awaiting-person`. | Nothing, unless it is waiting on you: then answer the card. |
| `frozen` | Waiting | Every session is stopped where it stands (mid-token), warm and losing nothing. A freeze on ONE session of several is recorded on that session's tab instead, and the run stays `running`. | Continue the frozen session to resume instantly, or Stop it. |
| `parked` | Waiting | The run stopped driving at a point it can name, and nothing new boards; its reason says why — often a gate, an approval or a decision a phase waits on. | Read its reason and **Ways forward** on its page, answer any item it has in Your turn, then press Continue. |
| `queued` | Queued | In line behind another plan holding the same repos; starts itself when the scope frees. | Nothing — its line on Runs names the holder. |
| `halting` | Running | A halt was recorded; live sessions are finishing before the run fully stops. | Read the halt card. The run reads halted once the last session settles. |
| `halted` | Waiting | Stopped on something that must not be automated past — usually a red verification. | 'Finish in its own session' or 'Fix with a new agent' on the halt card, or fix the cause yourself and Retry the phase. |
| `stopping` | Running | A stop was requested; sessions are being wound down. | Wait a moment. |
| `finished` | Done | Nothing left to run on this plan. | Nothing. |
| `interrupted` | Waiting | Nothing is driving it and nothing recorded why — a console or session died mid-flight. | **Pick up with a new agent**, or press Continue — work already on disk is kept. |

**Reads as** is the word's own paint, and no run word is amber by itself. A stopped run — halted,
parked, interrupted, or paused by the console — reads **Needs you** while an item for it stands open
in Your turn or the bell (red when that item is urgent), and goes quiet once nobody has touched it
for a week. Hover, focus or tap any status in the console for what it means and what comes next.

## Phase record

The "This run" column: what happened to a phase *in this run*, as opposed to what is true of it on
disk.

| Word | Reads as | What it means | What to do |
|---|---|---|---|
| `pending` | Queued | This run has not started the phase yet. | Nothing — the loop reaches it when its dependencies are done. |
| `gated` | Waiting | Held at the plan's gate — a human or automatic condition the run cannot clear itself (ai gates never park: their session is booted to clear them). | Do the gate's steps and press **Approve the gate** on the phase page's Gate card (it can continue the run in the same action), or Retry to re-check. |
| `running` | Running | A session is working this phase right now. | Watch its pane; **Ask** reaches the session mid-flight. |
| `verifying` | Verifying | The session finished; the console runs the plan's verification commands itself. | Nothing — green marks it done, red halts with the evidence. |
| `awaiting-verification` | Needs you | The machine checks passed; steps only a person can confirm remain. | Answer the verification card — it lists exactly what needs your eyes. |
| `done` | Done | Finished and independently verified in this run. | Nothing. |
| `failed` | Failed | The attempt failed — a red verification, or a session that produced nothing. | **Why is this not done?** shows the evidence; **Fix with a new agent** repairs it, or **Retry from scratch** restarts it. |
| `interrupted` | Waiting | The session or console died mid-phase — or the operator stopped this one session from its pane; the working tree is wherever it stopped. | **Pick up with a new agent** or **Retry from scratch** — the session id is kept, and uncommitted work is preserved, never redone blindly. |
| `skipped` | Skipped | Taken off this run's list by the operator. | Retry it later if it should still happen. |
| `parked` | Waiting | Set aside by the run, and the note says exactly why — a gate, a foreign lock, a decision, a spent ladder; a park behind another lane's scope or an MCP server asks nobody anything. | Read the note (gate, foreign lock, decision), act on it, then Retry. |
| `waiting` | Waiting | Parked on an external clock the session declared — a CI build, a PR auto-merge, a deploy window. | Nothing — the runner resumes the phase's own session when the window elapses. |
| `queued` | Queued | Waiting for repos another phase or plan is holding; starts itself when they free. | Nothing — its line names what it waits on. |

As with a run, **Reads as** is the word's own paint: only `awaiting-verification` is amber by itself.
A gated, parked or interrupted phase reads **Needs you** while an item for it stands open in Your
turn or the bell.

A `failed` record under a phase the **board** calls done means: this run's attempt stopped, and the
work was finished and verified outside it. The row says "nothing to fix — done elsewhere".

## Why a phase or a run stopped

A halt carries a **kind**, and the kind says what it is about. A phase-level kind settles that one
phase, and the phases already queued or in flight keep their places. A run-level kind stops the run.

| Kind | Level | What happened |
|---|---|---|
| `verify-failed` | phase | §Verification ran and came back red. |
| `no-handoff` | phase | The session ended without writing its handoff. |
| `phase-blocked` | phase | The session declared itself blocked. |
| `waiting-external-timeout` | phase | A declared external wait was not resumed. |
| `needs-human` | phase | An errand only a person can settle. |
| `plan-approval` | phase | A plan-mode session presented its plan, and the plan waits for you to approve or reject it. |
| `awaiting-person` | phase | A person was asked — a verification or permission card — and its clock ran out unanswered. |
| `phase-crashed` | phase | The phase failed inside the runner. |
| `verification-preflight` | phase | The phase's §Verification gave the runner nothing it could run. |
| `verify-timeout` | phase | A §Verification command ran past its time limit twice — the second time at double the limit. It is not a failure: raise the phase's `Verify timeout:` or look for a hang, then Re-check. |
| `mcp-preflight` | phase | An MCP server the phase requires would not connect. |
| `recovery-failed` | phase | A recovery crashed, or said why it could not finish. |
| `orphaned-session` | phase | A live session from an earlier console was found still working. |
| `worktree-merge` | phase | A lane's commits would not merge into the run branch; every commit survives on its lane branch. |
| `landing-conflict` | phase | The same collision, parked by the plan's `Conflicts: park` (or after a rebase session conflicted again): the phase is done, the run drove on, and the errand names both lanes and the files. |
| `run-tree-locked` | phase | A git `index.lock` older than two minutes, which no git command is writing, blocks every index write in the phase's tree. The halt names the path and its age; check that no git of yours runs there, remove it, then Retry. |
| `run-tree-config` | phase | A session planted git configuration the console will not run in its tree — a hook path, an fsmonitor, a driver, a credential helper. The halt names the key; remove it, or confirm it is yours, then Retry. |
| `budget` | run | The run's budget is spent. |
| `plan-unreadable` · `plan-lint` | run | The plan could not be read, or stopped linting. |
| `failure-streak` | run | Too many phases failed in a row. Only a person's press relaunches it. |
| `models-exhausted` | run | Every model is exhausted or at capacity. |
| `run-preflight` | run | The start was refused: the auth or configuration preflight failed. |
| `runner-crashed` | run | The drive loop itself threw. |
| `plan-deadlocked` | run | A QA verdict holds every phase that is left; nothing is ready and nothing is in flight. |
| `nothing-ready` | run | Phases remain, each behind a gate, an errand, a Retry or another plan's lock. |
| `interrupted-by-restart` | run | The run was found in flight with no live session after the console driving it went away. |
| `operator-stop` | run | Stop was pressed on a run this console was not driving. |
| `credential-refused` | run | The run's Claude account was refused. The account is retired for its organisation, and the errand names the sign-in. |
| `identity-changed` | run | The run's account now signs in as somebody else. The errand offers both ways on — continue on the new login, or move to a profile of the identity the run started on — and only your press resumes it. |
| `isolation-refused` | run | The run asked for a checkout of its own and could not have one. Dropping isolation is your act; the halt names the refusal and its fix. |
| `unlanded` | run | Every phase is done and the run's branch is not on its trunk. One errand: a merge errand tree, then a landing — never *finished* over unlanded work. |
| `credential-refused` | run | The API refused the credential the run spends, and the account is retired for its organisation. Only a person's press relaunches it. |

## Board state

The "Status" column — what is true of a phase on disk, as `phase-graph.sh` computes it. The badge
wears the word's own label (`ready` reads **Next up**) in its UI state's paint.

| State | Reads as | What it means | What to do |
|---|---|---|---|
| `done` | Done | The handoff is complete; the work is finished and verified. | Nothing. |
| `ready` | Next up | Every dependency is met; this phase can start now. | Start it (or the autopilot will), or copy its boot prompt from the phase page. |
| `in-progress` | In progress | A session is on this phase right now. | Watch its lane. The board catches up when the handoff lands. |
| `waiting` | Waiting | An earlier phase it depends on is not done yet. | Nothing here; finish what it waits on. |
| `stuck` / `blocked` | Stuck · Blocked | Its handoff is marked blocked — the Outstanding section says exactly why. Drawn in the waiting paint with an alert glyph; it turns amber only when an errand asks you for something. | Read the excerpt on the phase page, or use Ways forward on the run page. |
| `gated` | Gated | The plan gates this phase — on a person (`manual`), a session's own check (`ai`), or an automatic condition. | The phase page's Gate card shows the steps and **Approve the gate**; ai gates clear themselves when their session boots. |

## The claim

A claim is one session saying "I am working this phase". It lives in a file —
`docs/handoffs/<slug>/.locks/phase-NN.lock` — written by `phase-lock.sh claim`, and carries a
**lease** (2 hours by default; a console-driven session claims 90 minutes) that the holder renews while it works. Every phase table shows it,
because it is the one fact that decides whether the buttons beside it do anything.

| State | Chip | What it means | What to do |
|---|---|---|---|
| `live` | **held by …** | Another session claimed this phase and its lease has not run out. Starting a second session here is refused — by this console and by the server. | Let it finish. If that session is gone, use **Release the claim** on the phase's row and confirm. |
| `stale` | **stale claim** | The lease lapsed: whoever took it stopped renewing, so nothing is working this phase. | Nothing, unless you want a tidy board — it does **not** block a run. **Release it** clears the file. |

A lapsed claim blocking work is the failure this distinction exists to prevent: a session that dies
without releasing would otherwise hold its phase for the full lease and then keep holding it, because
nothing renews a dead claim.
