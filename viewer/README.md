# Phase Console

**English** · [فارسی](README.fa.md)

A local web console for phased execution: browse plans, phases and handoffs, see live status,
copy the boot prompt for any ready phase, and read statistics across the whole plan library.

## Start it

```bash
cd viewer && npm ci && npm run build && cd ..   # once per machine, and after an update
./start                                         # from the skill directory — opens your browser
phase-console                                   # from anywhere: a plugin install or a hub copy
```

The server is plain Node (22.18+, or 23.6+ — it runs TypeScript directly, nothing to compile). The
client is **built output**: a Vite/React app whose `client/dist` is gitignored, so every machine
builds its own copy once (a Release tarball ships it prebuilt). Skip
the build and the console still answers — with a page naming the two commands and the exact
directory — and `npm start` warns when the built client is older than the code. Nothing ever builds
implicitly: what serves is always what you last deliberately built. Once built, it works offline and
installs to a phone's home screen.

The first screen asks which directory to read — any repository containing `docs/plans/`. It remembers
the ones you pick, and you can switch at any time from the switcher at the top of the rail (**Open
another source here**) or from Settings ▸ Essentials (**Change source**). To skip the picker, name the
directory up front:

```bash
./start ~/code/your-repo      # open this plan library straight away
./start --allow-writes        # also enable the guarded write verbs
./start --port 8080 --no-open # pin a port, don't open a browser
```

**A console belongs to a repository root**, and its identity is derived from that path, so the same
project is always the same console. Everything about that is in
[`shared/instances.mjs`](shared/instances.mjs): the registry at
`~/.config/phase-console/instances.json` and the precedence chain
`--port` → `PHASE_CONSOLE_PORT` → the project's `.phase-console.json` → the port it last actually
bound → derived.


## Keep it running

A console you start in a terminal lives as long as that terminal — closing it, logging out or a
crash all end the process, and Settings ▸ This instance ▸ **Shut down** is the deliberate way to do the
same thing.

It tries not to fall over in the first place. An unhandled fault, a file watch that
errors, a browser that vanishes mid-stream — each is recorded as **degraded** state and
served through `/api/state` rather than ending the process. The file watch checks itself
every minute and rebuilds if it has gone deaf, because a frozen board looks exactly like a
working one. Every exit writes down its reason to
`~/.local/state/phase-console/console.log`, and a run that wrote none is reported as a
crash the next time the console starts — so "it just stopped" is a question the log can
answer.

## Stop it

Settings ▸ This instance ▸ **Shut down** ends the console and everything it owns — a graceful exit
that says what it is taking with it. With nothing supervising the process, that exit is the stop.

The confirm dialog is an inventory rather than a warning, computed from the work: every live lane, the
soonest clock the exit breaks (a resume, a freeze escalation, an MCP `require` clock) and the rest
counted, the runs on disk the next boot picks up, the live Claude sessions it stops watching, the
pending approval cards, the presence events and declarations not yet read — and the command that
brings it all back. Confirming acknowledges that list: `POST /api/shutdown` refuses a bare
`{"confirm":true}` over a non-empty one, naming it, and a "stay off" always needs `"acknowledge": true`.
Restart shows the terminals' half — it has always killed every pty on the way out and never said so.
Shut down is deliberately **not** behind `--allow-run`: the one thing every console must be able to do
is stop.

`GET /api/shutdown` serves that inventory and the plan for each strength before anyone presses, each
with a `durability` word the dialog turns into its one promise — with nothing supervising the process
the word is `stays-off`, said as "Nothing brings it back" beside the command that does. The press is
announced and the announcement is awaited: the drain holds for a delivery report for up to
`SHUTDOWN_ANNOUNCE_WAIT_MS` (5 s), and a record nothing reported on leaves with the console's own
`skipped` delivery row saying why (`shutdown.announced`), so the inbox never shows a shutdown that was
quietly not sent.

## What it shows

The console is **eight destinations in three bands** — the work (**Runs**, the home, then **Your turn**,
**Plans** and **Sessions**), the record (**Repo**, **Insights** and **Logs**) and the console (**Settings**) —
the same eight in both editions (`DESTINATIONS`, `shared/route-meta.js`; seven until 8.0, when Your turn,
`#/turn`, stopped lighting Runs and became a destination of its own). Beside them sit the heads the
navigation does not list — a phase's and a handoff's own pages under their plan, and a chromeless source
picker — and three overlays that
ride the query string: the palette, the bell and Help. Every address an earlier version minted still
resolves — a bookmark, a handoff link or a push payload from an older server lands where its page
went, in one hop, keeping whichever half of the address still means something (`#/now` → `#/runs`,
`#/now?focus=inbox` → `#/runs?group=needs-you`, `#/ready` → `#/runs?group=ready`, in the free edition
`#/queue` → `#/runs?group=queued`, `#/approve?step=<id>` → `#/turn/<id>`, `#/plan/x/route` →
`#/plan/x/phases?view=map`, `#/plan/x/raw` → `#/plan/x/source?view=raw`, `#/terminal/abc` →
`#/sessions/abc`, `#/debug/health?since=1` → `#/logs/health?since=1`). The 6.x `?bay=` is still read
as `?group=`, and `#/plan/<slug>/run` is the plan's **Run** view.

| Place | Answers |
|---|---|
| **Runs** | *Does anything need me?* The home, `#/runs` (`DEFAULT_HEAD`). Its heading is the situation in one sentence — *2 need you, Your turn (1), checkout-rewrite is running — phase 3, 1 waiting, 4 phases ready, $41 today*, every zero left out — and above the groups the console puts only what is wrong with itself (*Claude Code is signed out*, *Nothing is driving this phase*, a repository whose GitHub jobs are not starting). Then six groups, most urgent first, each an address (`?group=`): **Your turn** (every item waiting on you, one line each with its first move, pressed exactly as the server spelled it — `{endpoint, method, body}`, so a new kind ships working against a console nobody rebuilt), **Running**, **Waiting**, **Queued** (whom each run waits on, and the verbs that move it), **Ready to start** (the ready phases of every open plan, each with up to two reasons and **Start**) and **Settled today**, folded. One rule table decides a run's group, so the page and the header cannot disagree. A run is one line — its status as a dot and a word, its name, its phases as a short track, one clock, the phases done (`2/9`) and what it has cost — with exactly one action: the halt card's recommended way forward, its oldest item's button, **Thaw**, **Pause**, **Hold** or **Open run**. Expanded in place it shows the halt card, the lanes and when each was last heard, **Phase N now** and every verb the run takes. **All runs** (`?view=all`) is every run as one table; **Filter** holds nine lamps that count the stopped runs of each halt family, and **⋯** holds **Freeze everything** and **Thaw everything**. What nobody owes — a policy answer, the console's own health, a lock, a ruling — stays in the bell. |
| **Your turn** | *What can only I do?* `#/turn`: every act only a person can do, one item each, on tabs (`?tab=open|done|handled|all`) and in four views (`?view=list|board|cards|timeline`) — the whole section *Your turn*, below. |
| **Plans** | *Where does each plan stand?* The library: every open plan one line — its status, its name, its line of phases, the sessions left and when it last moved — as a **List** or as **Cards**, with closed plans and documents in folds that give their counts. **New plan** writes one with AI (`--allow-agent`), scaffolds one from the template (`--allow-writes`), or opens the Issues desk at the issues that need a plan. A plan, `#/plan/<slug>`, opens on its glance — status, line, what is left and what it costs, and the one act that fits (**Start phase 1** while it has no run) — over four views, each an address. **Phases** is one table of every phase with its gate, lock, QA verdict and evidence; `?view=map` draws the plan as a route (stations and track), and `qa` and `handoffs` bring those columns forward; `schedule` and `burnup` read the same phases as a **Schedule** and a **Burn-up**. The map's tools live in its address — `status=`, `repo=` and `size=` filter chips that dim a station and never remove it, `color=repo|size|cost|time`, `layer=names|short|batches|critical|waves|done|none`, `layout=tb|repo` and `sel=<phase>`, the station a trace ("waits on 34 · unblocks 6") runs through — and the map exports as SVG or PNG; below 9 px on screen a station shows only its number (hover, tap or zoom to read its name). A phase's **Details** opens in place — the runner's words on its record, its QA, its clocks and *Why is this not done?* — and the phase has a page of its own, `#/plan/<slug>/phase/<n>`, with its Gate card and its review. **Run** (`#/plan/<slug>/run`) is the plan's run: its glance — the halt card and the one recommended move, the lanes and their clocks — over folds: **Sessions and their consoles** (a pane per lane, `?lane=p<N>`, and the phases still waiting, `?lane=waiting`), **Phases** with this run's record of each (evidence, liveness, rulings), **Ways forward** (the one renderer a remedy has — there is no second place one can appear), **Why it started and what it cost** (every start and refusal from the run's ledger, and each session with who ended it, its cost, turns, time and caps, reconciled against the run's spend — red, naming the gap, when they disagree), **Where the time went** (the timeline, with a mark for each session, ask, policy answer and start), **What the ladder tried**, **Checkout** (the Git card) and the **Journal**; `?view=history` is every earlier run of the plan. **Your turn** (`#/plan/<slug>/turn`) is the Your turn page scoped to the plan. **Source** is the plan as written — its context, session budget, `## Decisions` manifest as it holds and phase graph as the engine parsed it — or byte for byte with `?view=raw`. |
| **Sessions** | *What is running, and can I get at it?* One list for autopilot lanes, agent sessions, shells and the Claude sessions the presence hook reports, grouped by kind; **Locks**, beside it at `#/sessions/locks`, is every phase claim and who holds it, and `?view=map` draws the claims on their leases (hatched a lapsed one, ◌ a phase waiting on it). A session opens full height at `#/sessions/<id>` — the phone-first browser terminal for the two kinds this console holds a pty for, with a key bar and a composer on a phone — and a session this console only knows about opens a page from which its conversation can be resumed. Agent sessions need `--allow-agent`, shells `--allow-terminal`; with neither, Sessions leaves the rail and the lanes still show on Runs. A presence the probe saw end reads `ended · inferred`, a run's session shows the door it came through and who ended it at what cost, and the console's own MCP probe sessions are never listed. |
| **Repo** | *What did the work do to the tree — and which of several trees?* Six sections over the read-only git and issue surfaces, each an address (`#/repo/<section>`, with `?repo=<key>` naming the repository): **History** (`#/repo`: a commit graph with the run and lane branches decorated), **Branches** (divergence, what claims each one, which working trees hold it), **Working trees** (where the parallel work is, and what no surviving run record claims — the reclaim surface), **Changes** (any range, one file's patch at a time), **Settles** (how each run's work reached the trunk, or why it did not) and **Issues** (the Issues desk: each repository's WHOLE GitHub issue list — up to 2,000, and `truncated` said beyond — in one table, with each issue's category, severity and plan status derived from its labels and the local plans' `Fixes:` lines, every column sortable, seven filters and the sort in the address, any `owner/name` added with **Add a repository** and marked outside this console, and a pick that **Author a plan from N issues** hands to the plan wizard — freshness per repository is `fresh` · `stale` with its age · `unknown` with the reason, and a probe that cannot answer leaves the last good rows rather than emptying the list). Above them, the glance `/api/state` has always reported: the branch, its tracking counts, and what is uncommitted **under `docs/`** — the only corner that read covers (`repoInfo` scopes its `git status` there), which is why it says so. A row inspects in the panel, carrying the server's record verbatim. |
| **Insights** | *How long, how much, how fast, on what?* Eleven questions, each answered once, top to bottom: **How long is left** (the estimate with the basis under it — `plan`, `portfolio` or `heuristic`; the same "≈ 3 days" means three different things), **What it costs** (settled spend against the day cap, and each run against its budget), **What each session cost** (per plan and per account), **What this plan cost** and **This plan's record** (on a scoped page: per-phase money and a finish date; its QA verdicts and their reports), **What a session may spend** (the caps measured from this console's own sessions beside the shipped ones, `GET /api/sizing`), **How fast** (the velocity trend), **This week** (the week's report, `GET /api/report`), **Who was asked** (the cards raised for a person, what auto-grant answered, what waits now), **What shape the work is in** (states, sizes, locks, health, stalled plans) and **On what** (the repositories, skills and models the work runs on). Portfolio-wide, or one plan with `?plan=`. |
| **Logs** | *What did the console see?* Debug until 7.0; every `#/debug…` address lands on its section with its query. Five sections, each an address (`#/logs/<section>`, `screens/logs/`): **Logs** (`#/logs`) — every log this console writes, on one time axis: the run journals, the watch scheduler's decisions, the health record and every refused tool call, filterable by source, level, time, plan, run, phase and trace in the address, readable here rather than only in a terminal, with a live tail (*Follow*) and the log level card (the level, the debug channels and how long the change stands; *Revert now* ends it early); **Journal** (one run as it happened, on the run view's own Gantt, and why a phase is not done); **Delivery** (what became of each announcement on each device); **Health** (the runtime, the doctor on a press, this process, retired credentials, the automatic starts this hour against the start ceiling — `GET /api/ceiling` — the stray consoles whose code is gone — `GET /api/doctor/strays` — the metrics, and the bundle); **Access** (who this console has served). The bundle is `GET /api/debug/bundle`: one redacted JSON snapshot sized for a context window, so diagnosing a run means handing over a bundle rather than describing a screen. |
| **Settings** | *What may this console do, and as whom?* Nine sections at their own `#/settings/<section>`, ordered minimal → advanced: **Essentials** (the source and **Change source**, what the console is allowed to do, the start command, the engine, the keys), **Appearance** (theme, density, the **Palette** — `quiet`, 7.0's room, or `departures`, the 6.x one, in either light — the terminal's switches, the plans library's order), **Automation** (the launch defaults — the launch form itself, inline — the checkouts, the check's three controls — whether a judgement proof gets a checking session, what that session runs as and after how many rejections an item goes to the owner — the ladder and its caps, the stall thresholds, **The start ceiling**, **Policy answers** with its **Relay rules**, the boarding schedule, the queue, **Session presence**, and **Asking less**, the posture read-out), **Notifications** (every kind and where it lands — console, this device, each channel — plus per-device quiet hours), **Accounts** (each account one line that opens in place, and what this machine holds: every credential a plan names, held or not, `GET /api/credentials`), **MCP servers** (registry and catalog), **Permissions** (**Grants** and **Owner keys**, then the rule editor), **This instance** (what is serving this page, restart, how it is reached, **Logs and retention**, the machine profile — `GET /api/fleet/profile`, which serves no secret: a secret's value is withheld, and `secrets.<key>.hasValue` says whether it is set — shut down, and the banner of a console whose automation is held) and **Everything** — every key `GET /api/prefs/schema` describes, with its value, its default, where the value came from, a control where a page may write it, and **Reset** (a key sent as `null` goes back to its shipped default). **Find a setting**, at the top of every Settings page, answers with sections and single settings alike, so `quiet hours` finds the switch. `general`, `alerts` and `process` are the pre-4.0 ids and still redirect. |

**Three doors on every page.** Every place is a column of one-line rows, and every row opens the same
three doors to what it leaves out — nothing the console knows is left off, and each fact is within two
presses. **Expand** opens a row where it stands (**Show details**, or **Everything about** the plan on a
run's line), and the page remembers what you left open. **Inspect** puts the record in the panel, on
four tabs: **Overview**, **Actions** (every verb that applies to it — a verb this console lacks the
switch for says which), **History** and **Raw**. **Everything**, the last slot of the toolbar, is a
switch each page keeps in this browser: on, the page shows every column, every fact and every folded
section instead of the essentials. The toolbar is one row in one order on every page that lists
things — the search, **Filter**, **Group**, **Sort**, **View**, **⋯** and **Everything**, each page
drawing the slots it has — and on a phone the search stays and the rest fold into one **View** sheet.

| The shell | What |
|---|---|
| **Rail** | 900 px and wider: the switcher at its top; the eight places, a glyph over a word, the bands parted by a hairline, with what needs you counted on **Runs**, the ready phases on **Plans** and the live sessions on **Sessions**; and at its foot **Help** and the account meter — the worst 5-hour window of any account and one small bar per account, which opens Settings ▸ Accounts. |
| **Header** | Every page: its title, the situation in short — each figure a link to its group, to `#/turn` or to **Insights** — **Search or jump to…** (⌘K) and the bell. On a phone the switcher sits at its start and the situation words take a row of their own. |
| **Tab bar** | Below 900 px the rail becomes a tab bar: **Runs**, **Your turn**, **Plans**, **Sessions** and **More**, which holds the other places, **Help**, the account meter and whether this console may write. |
| **Panel** | Where **Inspect** puts a record (**Details**): from 1200 px a column beside the page that stays open as you move between pages (⌘I or its × closes it; its edge sets a width from 320 to 640 px), from 900 to 1200 px a sheet over the page, on a phone a sheet from the bottom. This browser remembers whether it is open, how wide, and in which mode. |
| **⌘ K palette** | `?k=`. One box to **go to** any place or plan, **find** the runs, the ready phases, the settings and the text of every plan and handoff, and **do** every operator verb the console has for what the address names — a verb this console lacks the switch for is drawn dim with the switch it needs, and an act takes a second press to confirm. `/` opens it when nothing has your typing. |
| **Bell** | `?bell=1`. A sheet titled **Inbox**, with two panels: **Needs you** (the sessions asking you, then the rest — answered here, a row clears everywhere) and **Announcements**, the log of everything the console has said, including what arrived while nothing was open to hear it, each row with what became of it. Its Your turn part is a five-row preview under **Open Your turn**, and **Put back** makes the ticked announcements unread again (`POST /api/notifications/unread`) rather than clearing them. |
| **Help** | `?help=<section>`: the guide, over the page you are on and at that page's own part — over Runs the **Runs home** section (`tower`), over a plan **A run** (`run`) — one section per `GUIDE_SECTIONS` id (sixteen free, eighteen with Pro), each card linkable on its own, with **What this page reads and presses** under its first line. Each section's English body has a Persian twin beside it, `client/src/content/guide/<id>.fa.md`, for readers of the repository; the console renders the English. |
| **Switcher** | The top of the rail (the start of the header on a phone): this console and the directory it reads, the other consoles on this machine, and **Open another source here**. |
| **Source picker** | `#/source`, chromeless and full-screen: until a root is open there is nothing to navigate to. Settings ▸ Essentials is the door back to it. |


**The code.** The client is `viewer/client/src/`: `ui/` the kit — the status family in `ui/status/`
(a status is a dot and a word), the grid in `ui/grid/`, the line and its stations in `ui/track/`, the
figures in `ui/figures/` — then `cards/`, the domain cards several places draw (an item, a halt, an
errand, an inbox row); `shell/`, the rail, header, tab bar, panel, palette, bell, Help and switcher,
with the routes (`shell/routes.ts` is the one file that spells `#/`); `screens/<place>/`, one folder per
place (`screens/plan/run/` the run view, `screens/launch/` the one launch form); and `data/`, the doors
to the server — `data/live.ts` the one event stream, and `data/surface.ts` the surface registry, which
names every route, event, setting and operator verb the server has and the door a person meets it
through (`viewer/test/surface-parity.test.ts` holds it to the server both ways). Beside them are
`styles/`, `lib/` and `content/guide/`. The design law is `viewer/docs/design.md`, and first paint is
held to 170 KB served (`check-dist`; 190 KB until 7.0).

The page updates itself: a watch on `docs/` pushes changes over server-sent events, so a handoff
written by an agent session appears without a reload. It is also an installable PWA: the app shell
— every destination's chunk — is precached so it opens instantly (and offline it says so, rather
than showing a stale board — live data is never cached). A new build is taken where nothing can be
lost — at page load and when you come back to the tab, never over a live session, a terminal or a
run view, never while you type — and offered as an update toast everywhere else;
when the server restarts onto a new build, an open tab asks for it at once (`lib/pwa.ts`). A page
checks its own build against the server's before it mounts ("Updating to the new version of the
console…"), and every request it makes carries that build as `x-build-rev`: a press from a page an
earlier release served is refused **409** before any route reads it — "This page is from a previous
release of the console — reload it, then press again." — with nothing done (`server/api/build-check.ts`).
The CLI, the hooks and a session's scripts send no such header and are never judged by it.

**Every clock says what it measures** (#28). A phase has five stamps, and a surface that subtracted
the pair of its choosing disagreed with its neighbour by 47 seconds on a finished phase and by 11.7
minutes on a running one. The run payloads and `run:progress` now carry `phaseClocks` —
`sinceFirstBoardedMs` (the phase, which its details show), `sinceThisAttemptMs` (the attempt, which
a row prints), `workedMs`, `queuedMs`, `attemptWindows[]` and `timeToFirstToolMs` — from
`shared/phase-clocks.js`, and `durationMs` is `workedMs`: the attempt windows summed, minus the time
the phase was frozen. A plan's `startedAt` is the first boarding of its runs, to the second, beside
the authoring date `created`, with `spanMs` from it. Every interval is written by one formatter,
`shared/interval-format.js`, in three registers — `clock` (`1:59`), `prose` (`1m 59s`), `table`
(`1m 59s`) — with one rounding rule, floor. And a quiet lane names its silence:
`silence.kind` is `no-output`, `unproductive` (heard from, producing nothing), `in-tool`, `own-job` or
`external-wait`, with `sinceMs` (when it began) and the threshold the detector measures it against.

**Every lock claim is one read away** (#24). `GET /api/locks` lists every claim this console can
see, worst first — a lapsed claim still on disk, then a live one holding something up, then a live
one holding up nothing — with the owner and host, when it was claimed and when its lease ends, its
scope, its session and that session's presence, the branch and working tree its lock FILE names,
`lapsed` (judged by `lockLapsed`, which knows an ended session lapses a claim before its lease does),
`holderKind` (`autopilot` or `person`), the queued phases it is `blocking` and the holder plan's
`eta`. `?held=1`, `?lapsed=1` and `?scope=<repo>` narrow it. Sessions ▸ **Locks**
(`#/sessions/locks`) shows the rows, each with the Release verb every other surface uses.



## The autopilot

`--allow-run` lets the console spawn agent sessions. It is a separate flag from `--allow-writes` on
purpose: a write scaffolds a file, a run edits a repository for hours. `--no-converge` keeps the
convergence loop's automatic passes (boot, docs change, the periodic sweep, the minute after a stop)
off while leaving Recover & continue working — see *The convergence loop* below.

Each phase is one `claude -p` process, so "clear the session between phases" needs no implementing —
the process exits and takes its context with it. A phase advances only when three independent checks
agree: the plan's own verification commands pass, `validate.sh` still passes, and the board re-read
**from disk** says done. Nothing asks the session whether it succeeded.

**Before the first spawn, the prelude (since 5.0.0).** A run cannot start with a decision open: the
start door reads the plan's `## Decisions` rows and runs five probes — the declared accounts' sign-in
and headroom, the plan's MCP servers, the credentials it names (`gh`, the `claude` login, `env:`,
`keychain:`, `file:` ids — presence only, never a value), whether anything could deliver an
announcement, and (since 2026-09-18) every §Verification command the run would stop on for a person:
a phase that would park under `Person-check: halt`, or always ask under `halt-on-everything` — and
answers **409** naming each blocking row or failed probe. The launch's **Decisions** row, which turns
amber and holds the start button while a blocking row is open, shows the same report, asks the three
answers every run must give (resume-on-restart, relay,
accounts), and lists each such verification command to **approve** — bound to its exact text, with
every other check still applied, and only where an approval can make it run — or to **waive for this
run**; a recorded override starts anyway and journals who overrode what. A red line that is not the
phase's to fix is yours to waive mid-run: **Waive this line** on the run view's verification card, then
**Waive it for phase N** with a reason (`POST /api/run/:slug/verify-waive`), writes a ruling on the plan's
ledger that the phase's next verification honours, listed under *Waived by the operator*. Mid-run, an intervention the policy table can answer —
QA exhausted with `qa.exhausted: waive`, a console restart with `resumeOnRestart` — is answered and
journalled as `phase.policy-answered` rather than raised as a card; `blocked-declared:unknown` is
always a card. `phase-console doctor [instance]` runs the same probes by hand, plus the hooks, the
CLI version against the relay floor, `gh auth status`, the environment doctor and the console's own
health, and exits 1 naming the first failing row. The prelude is the run's; a phase asks again at
boarding. The credentials it names are re-probed (`phase.credential-preflight`): under
`**Credential policy:** require` a missing one parks the phase with an errand
(`blocked-declared:credential`), and under `continue` — the default, after the policy table's
`credentials` row — it boards with the gap on its record.

**Every automatic start names itself.** A start nobody pressed is decided at one of the
`START_DOORS` — `boot-readopt`, `wait-clock`, `converge-relaunch`, `converge-heal`, `watch-landed`,
`outcome-inbox`, `auto-reviewer` and the rest — and a person's press is the `operator` door. Every
start and every refusal is written to the run's ledger (`GET /api/run/:slug/ledger`), which the run
view's **Why it started and what it cost** fold reads back one sentence per start. The automatic doors
share one ceiling per console over a sliding hour — `ceilingStartsPerHour` 40 and `ceilingUsdPerHour`
$250 (Settings ▸ Automation ▸ **The start ceiling**; 0 turns either off; Logs ▸ Health draws the live
counters, `GET /api/ceiling`) — past which a start is refused
(`run.start-refused`) and one *Start ceiling reached* health announcement goes out per window. A
press is never counted and never refused.

**The machine's load holds new work, never live work.** The guard reads CPU busy over the last 30 s
across every core — every process on the machine, not only this console's — and holds a new lane at
85 % at the shipped factor of 1.5 (the limit scales with the factor); the 5-minute load average, which
counts every short-lived process on macOS, is only a ceiling, at factor × cores × 2. A held admission
says both figures in one sentence. A **heavy** §Verification or baseline line — a suite, a build, a gate
— also takes a seat in a machine-wide budget, one per seven cores and at least one, shared by every
console through `<stateHome>/fleet/jobs/`; a line waiting for a seat is queued, never hung
(`phase.verify-queued`, `phase.verify-dequeued`). A session's orphaned test runners are reaped when it
ends, unless it parked.

**The outcome protocol.** A session can declare how it ended instead of leaving the runner to guess
from a clean exit: `scripts/phase-outcome.sh <slug> <N> <status>` writes one atomic JSON file to the
path the runner injects as `PE_OUTCOME_FILE`, and the runner reads, journals and consumes it on
exit. Five statuses — `complete` (advisory; the board still decides), `waiting-external` (the work
needs an external clock: a CI build, a PR auto-merge, a deploy window), `blocked` (with a
`lock:<slug>/<N>` watch ref on somebody ELSE's lock it re-queues — one naming its own phase is
refused, and a block whose only lock was its own parks for a person; otherwise the blocker statement decides — see the ladder
below), `needs-human` (parks the run for a person with the errand recorded, not counted as a
failure), and `partial` ("work remains, resume me": the session had to stop — budget, context —
without anything being wrong; the runner reads it as work in progress and continues the session
instead of nudging a closeout that may not do the work). Every prompt the runner sends
carries the unattended-session contract naming this — including the fact that `ScheduleWakeup`,
`Monitor` and backgrounded watchers do not survive a `-p` turn ending. A **Stop hook** enforces it,
belt-and-braces: a session about to end with neither a handoff on the board nor a declared outcome
is told exactly what to do instead (at most twice per session; fails open — the runner's own
exit-time check is the load-bearing layer, and the hook carries workflow, never safety).

**Waiting on external work.** A `waiting-external` outcome parks the phase as `waiting` — not a
failure, not settled: the lane, its scope grant and its lock are released so siblings run, and at
`parkedUntil` the runner **resumes the phase's own session** (`claude -p --resume`, context intact)
to verify and close out, or re-file the wait — unless that session is no longer worth resuming (see
*Context* below), when the phase boards fresh with the resume brief and the wait in it. When every startable phase is parked, the run itself
waits with the soonest clock (`waitUntil`) — restart-safe: a console reboot re-arms it exactly like
a usage-window sleep. The wait budget keeps the wait honest: at most 4 declared waits and, by default,
8 hours parked per phase (`**Wait budget:**`, or a phase's `- **Waits on:** <ref> · <max>`, raises it).
Past what is left, a wait naming a ref the console can watch is granted what is left and then waits on
that ref alone; one naming none parks on a SPENT budget — `waiting`, no clock of its own, and a
`budgets` errand carrying the arithmetic — which is never a failure and never charges the failure
streak (control-tower phase 45). The budget is re-read at resume, so a clock that went by while nothing ran is ruled on
(`run.wait-overdue`: lateness journalled, refs checked, a declaring session still running refused)
rather than fired. The watchdog's own automatic park spends an allowance of its own, never the session's.
Since 6.1 (control-tower phase 121) a plan raises the count as well — `**Wait count:** <n>` in
§Session budget or `- **Wait count:** <n>` on a phase, 1–99 — and a spent count or budget whose watch
ref still polls is a wait on that ref, not an errand: the run goes `waiting` on it and is looked at
again every six hours. Only a `date:` alone, or refs the watch clock has refused for good, leave the
`budgets` errand. A `date:` beside a live ref is that ref's backstop: passing first, it resumes the
phase told that the ref has NOT landed (`phase.waiting` carries `backstop`). And `unit:<host>/<unit>`
waits on a systemd unit on another machine (`server/watch-unit.ts`) — one shared ssh connection per
host, asked every 5 minutes, the host's address, user, key and port read from `hosts.<name>` in
`~/.config/phase-console/fleet.json`, none of them written into a run record.

**Rulings — what a session decided.** The same script's second shape,
`phase-outcome.sh <slug> <N> ruling --what … [--why …] [--kind ambiguity|deviation|deferral]
[--cost-if-wrong …]`, appends one NDJSON line to `$PE_RULINGS_FILE` (unsupervised:
`runs/<instance>/<slug>/rulings.ndjson`). A ruling is not an outcome and nothing acts on one — it
does not park a phase, climb the ladder or end a turn — which is what makes it safe to record every
judgement call the plan did not make for you. The console ingests the ledger into the run
(`run.rulings`, journal `phase.ruling`), serves it at `GET /api/run/:slug/rulings`, puts the phase's
own on its diagnosis, and raises one `fyi` inbox row per recent one; acknowledging appends a further
line rather than editing a file a live session may still be writing to. Since 5.0.0 every line is
stamped with its id and, with `--needs <key>`, the decision key it answers: a keyed ruling is a row
of its own with **Remember for this plan** (a `## Decisions` row through `decisions.sh promote`,
source `ruling`, behind `--allow-writes`) and — when its words are an answer the console can hold
for the key — **Remember on this console** (`policy.<key>`), both `POST /api/run/:slug/rulings/:id/remember`
and both acking the ruling by name (`appendAck` refuses an ack with nobody behind it). A session does
the first as it records with `--remember plan` and asks for the second with `--remember global`.
The console's answers themselves are Settings ▸ Automation ▸ **Policy answers** — one control per
row of the policy table, the object written whole, every changed key journalled `policy.changed`
— and the plan wizard's prompt opens by reading the repository's ledgers (`Service.planFacts`),
then asks the manifest and every plan field `phase-graph.sh` reads back (`server/plan-fields.ts`,
held to the script's flag list by `test/agent.test.ts`) one numbered question at a time.
Settings ▸ Permissions raises an acknowledgeable banner (`policy.advisory`, once per boot; `GET
/api/policy` → `advisory`) when the merged ask list is empty or a shipped deny rule is struck, and
`editPolicy` refuses a rule that would never match — an empty prefix, a tool the CLI does not
provide (`shared/cli-tools.js`, plus the tools this console has seen), or an added entry that parses to
nothing (a hyphen is part of a rule's name only after `mcp__`, and such an entry is refused by name).

**Liveness — is the lane actually working?** A wedged `Bash` call, a session reasoning in circles and
a session about to commit all read `running` with a spinner. Every live lane now exposes
`{lastOutputAt, lastToolUseAt, turnsSinceLastTool, commitsSinceStart, treeDirty, openTool?, stall?, retries?, tokens?}`
on `GET /api/run/:slug`, and a 60-second ticker raises signals against it (`STALL_SIGNALS`, worst
first): `stalemate` (`stallStalemateAttempts` attempts that committed nothing and left a clean tree),
`retrying` (`stallRetryBurst` API retries in a row with nothing productive between them),
`external-wait` (below), `silent` (no output for `stallSilentMs`, naming the call open longest) and
`spinning` (`stallSpinTurns` turns with no tool call). A phase inside its own §Verification is exempt
— a build is silent and fine. One episode is one card: only transitions are journalled
(`phase.stall` / `phase.liveness`) and announced, under the **`stalled`** category (*Nothing is
happening*), on by default and deliberately not urgent. Most signals are display, notification and
manual verbs (nudge, freeze, stop the lane); two act by themselves. `external-wait` parks the lane
(below), and a lane that booted and has said nothing at all is nudged once, recycled once if it is
still silent `STALL_NUDGE_GRACE_MS` (5 min) later, and then left for a person — at most one of each
per phase until Retry, and never a session that has already done work
([docs/loop.md](../docs/loop.md)).

**Context — what each next call costs.** Every tool call re-reads the whole conversation, so the
runner folds each API call's `message.usage` from the stream (`runner/usage.ts`, deduplicated by
message id): a lane's `tokens` carries its context now and at its peak, what this attempt read from
and wrote to the cache, the cache rebuilds (calls that wrote at least max(100k, half the context)) and
the status checks the poll-loop guard counted, and the run view shows them as a chip beside the
liveness one. The phase's own session is judged against its model's window (`scripts/models.env`:
`[1m]` and the big families 1M, anything else 200k): at 0.6 × it is told once to wrap up — commit,
hand off `in-progress`, declare `partial --reason context` (`phase.context-wrapup`) — and at 0.8 × the
console checkpoints it and boards the next attempt fresh with the resume brief. Every session's
counters are journalled `phase.tokens` and kept on the record as `tokens[]`. A resume is judged too, by
the one gate (`resumePolicy`): a session that ended at ≥ 250k tokens and is cold (≥ 55 min) or under
another account, that declared `partial --reason budget|context`, or that the console checkpointed is
boarded fresh with the resume brief instead of `--resume`d — a cold resume writes its whole context into
the cache again (`phase.resume-policy`).

**Money — booked and live.** A session is added to the run's `spentUsd` only when it ends, so the run
view's Spent tile shows the live sessions' running cost beside it (`+ $X live`) — each lane's `spentUsd`
in `liveness[]`, the CLI's own running total as of its latest `result`, and gone the moment the session
ends and is booked.

**The ladder in the loop.** `interrupted` and `failed` records are not terminal any more. At the top
of every drive tick, after reconcile, the runner **classifies** each of them — and each phase whose
handoff exists but is not complete — against the board, the handoff, the lock and the working tree
(`runner/situation.ts`: `never-started`, `work-in-progress`, `done-unrecorded`, `verify-red`,
`blocked-declared:<sub>`, …), climbs one rung of the remediation ladder (`runner/ladder.ts`, the same
history and caps the healer uses) through its own vehicles, and boards the phase with the **brief**
the rung names: `fresh` (the engine prompt alone — a never-started phase), `resume` (the prompt plus
a RESUMING block: handoff status, uncommitted paths, last verification, last words), `unblock` (the
prompt plus the handoff's Outstanding text and "you MAY do the work; if the blocker is an operator's,
declare `needs-human` with the exact errand" — ONE bounded session), `continue` / `closeout` (the
phase's own session, `--resume`). A blocked handoff therefore no longer halts at once: a lock
sub-kind re-queues, `credential`/`gate` park with an **errand** immediately, `unknown` gets one unblock
session and then the errand. Exhaustion parks the phase with the errand — one named ask, journalled
`phase.errand` — and the run keeps driving whatever else is ready. Journal vocabulary:
`phase.situation` → `phase.rung` → `phase.brief` → `phase.start`, `phase.errand`,
`phase.ladder-deferred` (a rung remains that only the healer can drive, on a stopped run; it names that
rung as `next`). A situation whose table holds no rung this console can drive is spent at once — the
phase parks with its errand, whose *how* says so — rather than waiting on a rung nothing will climb.
A failure that names its **owner** — a red the phase's verification attributed to another phase, or a dependency the
evaluator found `not met` — climbs `resume-owner` before the table's first row: when the owner's session passes the one
resume gate it is resumed with the failure and its evidence (`phase.routed-to-owner`), once per failure, and only then
does the generic fixer board.
Each vehicle has a driver (`VEHICLE_DRIVERS`: `console`, `writes` for what needs `--allow-writes`,
`agent` for a fresh session or pty agent, `never`). A tool call a deny rule refused
(`blocked-declared:permission`) has one rung, `widen-rule`: a card, *Phase N: widen `<rule>`?*, whose
**Allow** strikes that deny rule for this plan — a grant at plan scope since 6.2, a row in `grants.ndjson`
that can be revoked — and resumes the phase's own session, and whose
**Deny** — or no answer — parks the phase with the errand. The healer reaches
the same vehicle from outside the loop through `startRun({resumeRunId, reboard: [{phase, situation,
rung, brief}]})`. Opt-in is the run's own auto-recovery switch; a never-started phase re-boards fresh
regardless, because that is the run doing its job.

**The convergence loop.** Since 2.3.0 the machinery runs without anyone looking (`server/converge.ts`).
One pass per plan — `planConvergence` (pure) decides, `executeConvergence` acts, `ConvergeScheduler` is
the clock — runs **at boot** (after queued runs are re-adopted), **on a docs change** (trailing debounce
2 s), **every `convergeEveryMs`** (Settings ▸ Automation, default 5 min, floor 30 s), **a minute after
any stop** (the quiet minute the old auto-recovery timer kept; a change inside it does not shorten it),
and **on Recover & continue** (now, awaited, the pins off — it is the operator's press). What a pass
does, in order: release **lock debris** — a claim owned by `autopilot/<runId>` of a run nothing is
driving, expired or not, released as its own owner through `phase-lock.sh release` (`--git` never
passed) and journalled `run.lock-debris-released`; a person's claim is never debris; **relaunch** a run
the console's own restart stopped (`stoppedBy: 'system'`): lanes a restart killed re-board through
`startRun({resumeRunId, reboard})` hinted to **resume their own session** (`brief: continue`; a session
that cannot be resumed degrades to a fresh boot with the resume block), bounded by `MAX_BOOT_RESUMES` 3
per phase and journalled `phase.resume-automatic` with its `trigger` and `path` — the same gate and
counter every automatic resume passes (an overdue wait, a lock-cap re-arm, a shutdown between lanes, a
hand session's `partial`) — with Settings ▸ Automation's *Resume killed lanes at boot* at **Never** the
run waits for a person with one errand naming exactly that (at **Ask**, as shipped, the question waits on
screen for the next time you open the app, and nothing starts until you answer); a lock-cap park
re-arms when the lock it waited out is gone (`phase.lock-cap-rearmed`; the live loop does the same at the top of every tick);
and a shutdown between phases simply continues. Then the **healer** (`maybeAutoRecover`: classify the
open phases, climb one rung, drive it through the runner) — once per evidence: a pass that healed
nothing remembers the evidence fingerprint and does not re-read it until something changes. What it
never touches: a run the **operator** paused or stopped (`stoppedBy: 'operator'` — Pause, Stop, an
escalated freeze; for records written before the field, any pause), a **resolved** run, a live one, a
run waiting on its own clock, a `finished` or `queued` one — and it never relaunches a run halted
`failure-streak` or `credential-refused` (`PRESS_ONLY_HALT_KINDS`): only a person's press does, a
relaunch that reaches the runner with the streak spent is refused (`run.relaunch-refused`), and the
healer still climbs that run's phases. `--no-converge` keeps the automatic
triggers off (a bare harness has them off by construction); the operator's press still converges. Every
pass that acts journals `run.converge` on the run it acted on. `POST /api/run/<slug>/recover` answers
`outcome: 'errand'` with the `Errand` body — what is needed and how to give it — wherever nothing
could be launched; there is no bare `needs-you` any more. A `done` record over a board that does not
read done is a health warning, `record-ahead-of-board`, never rewritten.

**The board is live, not per-lane.** The docs watcher pokes running loops, so a handoff written by a
manual session mid-run is seen NOW rather than when a lane settles; a reconcile pass at the top of
every drive tick closes any record the board has overtaken (`done`, noted "closed outside this run" —
or, for a phase this run had started, "closed while checkpointed — the board reads done; not verified
by this run") and dissolves halts anchored to them — it only ever closes records, never re-runs a failed phase.

**Recovery order.** Resolve first: before anything is launched, the board is re-read and reconciled
— a halt the board has moved past becomes `superseded` with nothing spawned. Then the session API:
for `no-handoff`, `verify-failed` and `waiting-external-timeout` halts with a resumable session,
auto-recovery resumes the phase's own session through the runner (settings, deny rules, hooks and
journal all apply; needs only `--allow-run`). The pty agent remains for plan-shaped repairs (an
unrunnable §Verification, a failing `validate.sh`) under `--allow-agent`, and as the manual
fallback. A recovery that finds nothing wrong records `no-defect` — the halt stands down without
inventing `done` — and a recovery finishing under a live loop hands its verdict to the loop instead
of being skipped. A per-phase recovery (`POST /api/run/:slug/recheck`, `closeout` or `resume-phase`)
is refused with 409 and journalled `run.recover.refused` when the evidence has not moved since the
last one (`unchanged`) or the phase has had `RECOVER_MAX_PER_PHASE` (6) already (`capped`); a Retry
clears the count.

**Cross-plan locks.** A foreign unexpired lock — another plan's run, a manual session, another
machine via the git-synced lock files — queues the phase behind the holder (named, with its lease
end, on the run's line in the Runs home's **Queued** group) instead of parking it terminally. The
queue wakes on the docs watcher (lock files live under `docs/handoffs/**/.locks`), on a timer armed
at the soonest blocking lease expiry,
and on the idle poll; past a 2-hour lock wait the phase parks honestly, naming the holder. While a
lane's session lives, the runner refreshes its lock every 10 minutes under the shared `PE_OWNER`
(same-owner `claim` extends the lease), so a 47-minute phase can never silently lose its 90-minute
claim; a foreign `--force` takeover is journalled and never fought. **That keepalive is a timer and
nothing more** — it is evidence a process is alive, never evidence it is progressing, so it is
deliberately excluded from the healer's `evidenceFingerprint` (`server/converge.ts`). It used to be
in it, and a lane doing nothing at all told the healer "something changed" every ten minutes.

The park and lock knobs are runner constants, deliberately not in `scripts/sizing.env` (F5
single-sources numbers both bash and TS read; bash never reads these): `WAIT_DEFAULT_MS` 30 min,
`WAIT_MAX_PER_PHASE` 4, `DEFAULT_WAIT_BUDGET_MS` 8 h (a default the plan overrides),
`WATCHDOG_PARKS_MAX_PER_PHASE` 4, `WAIT_SETTLE_GRACE_MS` 10 min (a `waiting` record whose clock
nothing will fire is settled after it), `DECLARED_CLOCK_MAX_MS` 7 d (the ceiling on a
`blocked`/`needs-human` `--until`), `DECLARATIONS_MAX_PER_PHASE` 4 per declared word,
`DECLARATION_COOLDOWN_MS` 5 min (a second unsupervised `partial` inside it collapses into the first),
`LOCK_WAIT_CAP_MS` 2 h, `LEASE_REFRESH_MS` 10 min, `RUNNER_LEASE_S`
90 min — the wait knobs beside `evaluateWait` in `server/runner/wait-budget.ts`, the rest in
`server/runner/runner-core.ts` (all re-exported through `runner.ts`). The watch clock's re-offer
series after a rejected landing is `WATCH_REDELIVER_SERIES_MS` (1, 2, 5, 15, 30 min) in
`server/watch-refs.ts`; `watchMintedCmdRefs` (Settings ▸ Automation, off) is the switch that lets a
console-minted `cmd:` ref run at all.

**Every session is capped and booked, whoever ends it.** Every `claude -p` the runner starts goes
through one door (`RunnerBase.spawnSession`), carries both `--max-turns` and `--max-budget-usd`,
and writes one `phase.session` record of one shape. The caps come from the run's `phaseBudgetUsd`
when it set one, else they are MEASURED — each mode's p99 over this console's own sessions of the
last two weeks plus 50 %, re-derived hourly, the shipped table ($120 / 490 turns for a phase) until
there are twenty, and the derivation rides on every record; side sessions (closeout, repair, QA, PR, review) take a quarter of the
dollars and `CLOSEOUT_MAX_TURNS` 60 or `REPAIR_MAX_TURNS` 90 — and a cap the CLI reports spent
resumes the same session under double it. A deliberate ending asks the turn to close first:
SIGINT, then `INT_GRACE_MS` 5 s, then SIGTERM, then SIGKILL, so the CLI writes the `result` that
books the session's turns and dollars. `spawn.ts`'s own clocks are `SPAWN_FIRST_EVENT_MS` (20 min
with no output) and `SPAWN_INIT_IDLE_MS` (55 min silent between `init` and the first `result`).
Defined in `server/runner/session-record.ts`, `server/runner/signals.ts` and
`shared/attention-model.js`. Every child is also started with `CLAUDE_CODE_MAX_RETRIES` 15,
`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` 600000 and `CLAUDE_CODE_RETRY_WATCHDOG` 1 (`childEnv` in
`server/runner/errors.ts`) — an inherited value wins — and `phase.retry-ceiling` journals which
ceiling it ran under and where that came from.

**A lane waiting on somebody else's clock parks itself.** A `Bash` call matching the shared
external-clock vocabulary — `EXTERNAL_WAIT` in `scripts/verify.env`, the same list lint F16 warns
from at plan time — open past `stallExternalWaitMs` (5 min, `STALL_DEFAULTS`) raises the
`external-wait` stall signal, and that signal acts rather than only telling: the phase parks through the same
`parkWaiting` a declared `waiting-external` uses, **its lock is released**, and its own session is
resumed when the window elapses. The vocabulary is deliberately one string in one file read by two
languages, so what the lint warns about at plan time is exactly what gets parked at run time
(`viewer/test/verify-env.test.ts` runs both engines over the same inputs). Measured: a phase held an
exclusive claim on a whole repository for 35+ minutes inside two poll loops, invisible to every
surface — no stream event arrives while a Bash call is open, and the keepalive above kept the lock
looking healthy. Whose clock it is decides the remedy: a wait on the session's own job — a suite, a
build, a log it started — is allowed at the hook (one foreground call bounded by the Bash timeout),
is steered once with the wait procedure if it stays open (`LOCAL_JOB_NUDGE`), and parks only past the
far longer `stallLocalJobMs` (45 min, `STALL_LOCAL_JOB_MS`). A wait on somebody else's clock is
refused at the hook with the same procedure. A session whose turn ends while its own subagents or
monitors run in the background is let go by the Stop hook (`hook.stop-awaiting`) and is not read as `silent`:
their notification starts its next turn. With Settings ▸ Automation's **Park a waiting lane by itself** off
(`stallAutomaticPark`, on by default) the watchdog parks nothing and the stall card stays for a person.

**The run drives to plan completion.** The board is re-read after every phase, so work a finishing
phase unlocks starts itself — the queue only ever shows what can run *now*, and the **Waiting** pane of
the run view's **Sessions and their consoles** (`?lane=waiting`) shows the rest: each dependency-waiting
phase with exactly what it waits on,
so phases 10 and 11 of an 11-phase plan never look abandoned while 7 and 9 run. The run ends when
the whole graph is done, or parks naming precisely what still needs a person. Pressing Start or
Continue also restores the consecutive-failure budget — an operator back in the loop is the same
signal a phase succeeding is. Only a press does: an automatic relaunch keeps the count, and the reset
is journalled `run.failure-streak-reset` with what it was.

**What a phase runs as** is resolved from three places, in this order: what you chose for this run,
then the plan's own `**Model:**` / `**Effort:**` bullets for that phase, then the run's defaults —
per field, so choosing a model does not discard an effort the plan asked for. The journal records
which source answered each one. A pinned model is checked on every assistant frame, not only at the
start, so a session the CLI fell back to another model mid-run parks its phase rather than spending on
the wrong one.

**The launch shows that answer before you press Start.** Every row of its per-phase table (the
**Engine** row's per-phase overrides) reads
`runs <value> · <source>` under its model and effort selects — *plan*, *set here*, *run default* or
*this attempt* — computed by the same `resolvePhaseChoice` (`shared/run-settings.js`) the runner
boards with, so the form cannot promise one effort and the phase run at another. Where the plan and
the run disagree, the table's summary carries a *plan and run differ on N phases* chip and one note
per field: the plan's value is below or above the run default (and wins), or a choice made here
replaces the plan's. With **Review each phase** on, the form also says so when the plan already
reviews its own work — a section that dispatches a reviewer, or `**QA gate:** on` — because every
phase would then be reviewed twice at about $7–10 a phase. It is advice, never a block.

**Skills.** The console lists every skill a session could invoke — personal, this repository's, and
every installed plugin's — and appends the ones you pick to the boot prompt, per run or per phase.
The plan's own `Skills (every session)` line still comes from the engine and is shown as fixed.

**The plugin tree.** At boot the console materializes its own skill — `SKILL.md`, `references/`,
`scripts/`, `templates/` and `hooks/hooks.json`, under 5 MB — at `<instance state>/plugin/<rev>/`
(`server/plugin-tree.ts`, `scripts/build-plugin-tree.mjs`), so a session can load the skill of the
console that launched it rather than whichever commit a config dir installed.


**Talking to a running phase.** The session's stdin stays open, so a message is one more turn in the
same conversation rather than a reason to stop it:

```bash
btw "why did you skip the cache?"     # or the box under the session console
```

Two modes, because they are different acts. **Ask** is framed as out-of-band before it is sent, so an
answer does not become a change of direction. **Steer** is the opposite and says so: an instruction to
fold into the work — with the caveat that the plan's exit criteria and its verification commands still
decide whether the phase passes, so steering a phase past its gate is not a thing that can happen.
Each message carries a tag; the console shows it once, ticks it when the CLI echoes it back, and puts
the session's reply beside the question rather than losing it in an hour of build output.

**A message is addressed at a LANE.** With three phases running there are three sessions, and the
phase the box was opened under travels with the message — the server resolves that lane's stdin and
falls back to the lowest-numbered live lane only when nobody names one. A settled lane refuses, with
the reason, rather than accepting an instruction nowhere; the box disables itself on the same fact.

The box appears in two places, from one component: a lane's pane in the run view's **Sessions and their
consoles**, and the phase's own page, under *This phase is running*. On the phase page the gate is
`PhaseView.live` — something observed to be working the phase — never
the board word, because `in-progress` is a sentence out of a handoff and not a running process. Only
a lane this console is driving can be steered; a phase held by a lock file or a terminal session says
so instead of offering a box that cannot deliver.

**Watching a phase.** A `claude -p` process is opaque by default, and a scrolling transcript answers
"what has it said" rather than "what is it doing". So each lane's pane in the run view also reads the
same stream as *state*: the session's **task list**, its **tool calls** with a duration and an
ok/error outcome each — paired by the CLI's own `tool_use` id, so a call still running is told from one that finished
instantly — and **one lane per subagent**, matched to the `Agent` call that started it rather than
folded into a single voice. All three are rebuilt from the stored transcript, so they survive a
reload the same way the console does.

**How much is left** is estimated from what phases really took (6.0): each finished phase's
evidence is its *worked* time over every session that worked it — resume, repair, QA, closeout,
landing and review included — and a finished phase with no real measurement (a five-second
closeout-only completion, one closed outside the run) is left out and counted as missing rather than
dropped in silence. A phase takes a **floor plus a slope × its weight**: the shape comes from the
per-size medians of this console's newest sixty measured phases, the level from the plan's own
newest twelve, so one outlier moves an estimate by at most 1.5× and an L is not six times an S. The
band is the spread of those phases around the model, not a count of them. Every figure names its
clock — *of work* is the phases back to back, *on the calendar* is a date stretched by the plan's
recent duty cycle, and the calendar reads **unknown** rather than projecting a plan that mostly sat.
A phase may declare `- **Wall-clock floor:**` (a full gate, a CD wait), which the estimate never
goes under. The estimator ships because it beats the naive recent median on a back-test over this
machine's stored runs (`test/eta-backtest.test.ts`). It is shown as a coarse range and never a
countdown. Guessing is what it is for; pretending to know is not.

**Stopping a phase.** Two pauses, deliberately named apart. *Pause after this phase* waits for the
work in flight to finish and be verified. *Freeze now* stops **every** running session where it
stands (`SIGSTOP`) — instant, reversible, and it loses nothing, because each process is still there
holding its session. A freeze left longer than fifteen minutes converts itself into a checkpoint
instead: the child is asked to stop, its session id is written into the run, and Continue picks it
up with `--resume`. A stopped process holds its memory and a prompt cache that expires anyway, so an
overnight freeze is not the cheap option it looks like.

**Stopping one session.** With several phases in flight, the run-level verbs are a bigger hammer
than one misbehaving session calls for — so every lane, on its row under the run view's lanes and on its
pane, carries its own **Freeze/Continue** and **Stop**. A per-session Freeze is the same `SIGSTOP`, scoped
to that lane; the run keeps its other sessions working and only reads `frozen` when nothing is left
running. A per-session Stop ends that session (SIGCONT first, then SIGTERM, then the 15-second
SIGKILL backstop), records the phase **interrupted** with its session id kept — Retry can resume it
— and hands the loop straight back to scheduling: the rest of the run carries on, and phases that
depended on the stopped one wait honestly. A queued phase's Stop simply takes it out of the
admission line before anything spawns. None of it touches the failure budget: an operator's stop is
neither a failure nor an endorsement.

**Being told.** Four paths, in increasing order of how far they reach — and one of them keeps a copy.

The bell's **Announcements** (`?bell=1`, where the old `#/notifications` lands) is the copy. Every
announcement is written to an append-only log before any of it is delivered, so it is complete by
construction: an event that arrived with the phone asleep, no tab open and no device subscribed is
still there in the morning. Newest first, narrowed to the unread or a category in the address
(`?unread=`, `?category=`), and each row opens the thing it was about. It survives a
restart, holds 500 records or 30 days, and is cleared only when you say so. Every row also carries
what became of it per device — `sent`, `throttled`, `failed`, `gone` — because a push that quietly
went nowhere is otherwise indistinguishable from one that worked.

*In this tab* is the Notification API: free, instant, and gone with the tab. *On this device* is a
push subscription — a service worker and a VAPID keypair, so the notification arrives with the
console closed and the phone locked. Both are in Settings ▸ Notifications, per device, across
twenty categories: permission needed, a session waiting on you, a phase needs you, a gate needs a
person, a QA verdict owed or failed, run halted, run parked or waiting, nothing is happening, phase
finished or failed, plan finished, work became ready, plans changed on disk, a session ended, console
problems, usage limits, usage climbing, budget spent or running low, issue drafted by a session,
hourly digest (Your turn first), permission granted. Five are sent urgent: permission needed, a session waiting on
you, a phase needs you, a QA verdict owed or failed, and run halted. A push names the console it came
from — its title ends `· <console>` — and a delivery that found no subscribed device, or none taking
that category, is recorded `no-device` rather than dropped silently.
A **Send a test** button goes out through the real push service and back, so it proves the chain
rather than the last hop. An approval notification carries **Allow** and **Deny** as notification
actions, so answering from a lock screen is one tap. A push for a Your turn item opens the item
(`#/turn/<id>`) and carries only the buttons the `device` door may press — `docs/phone.md` has the table.

`PHASE_CONSOLE_NOTIFY=<command>` covers what neither can: a machine with no browser in the picture at
all. It is run as `cmd "<title>" "<body>"`, and is an environment variable rather than a setting
because it runs a command on this machine.

Every destination is decided by one function (`routeFor`), used by the SSE announce, the push
payload, the service worker and the inbox row alike, and a test walks the catalogue against the
client's own router. Before it there were two hand-written URLs and both named a tab that does not
exist, so every approval notification for the life of the feature opened the wrong page.

Payloads are encrypted to the subscribing browser ([RFC 8291](https://datatracker.ietf.org/doc/html/rfc8291)),
so a push service relays a notification about your plans without being able to read one. As with the
rest of this console, there is nothing to install — `node:crypto` has every primitive it needs.

**What it will not do.** `permissions.deny` is handed to every session at CLI scope and is the layer
that holds with this console dead — measured, not assumed. The `ask` list goes through an HTTP hook
that **fails open**, so it carries workflow and never safety. Settings shows both, and says which is
which.

### How a session lives: compaction, a person's step, what it loads

Four settings, new in 9.0, decide how a run's sessions live; each is on the launch form and under
Settings ▸ Automation's defaults, and `docs/controls.md` says the whole of each.

- **`compaction`** — `native` (the default since 9.2) lets Claude Code compact at `compactionWindow`
  (350,000, capped at the model's window), journalled `phase.compaction`; `auto` leaves Claude Code its
  own window; `console` gives Claude Code the model's whole window, so the console wraps a session up at
  0.6× and checkpoints it at 0.8× first; `alternate` gives odd phases `native`. A plan's
  `**Compaction:**` line or bullet, or a per-phase choice, outranks the run's word. Beside it,
  **`claudeAiConnectors`** — off unless turned on: sessions are spawned with
  `ENABLE_CLAUDEAI_MCP_SERVERS=false`, so an account's claude.ai connectors stay out.
- **`humanStepMode`** — `defer` (the default on a CLI at 2.1.306 or later) pauses the session at its
  `needs-human` call and carries the SAME session on from that call once the person's check passes;
  `park` ends the turn and resumes the phase, as 8.0 did.
- **`autopilotLoads`** — `console-set` (the default) loads the console's own skill tree and the
  plugins switched on for autopilot, under `--setting-sources project,local`; `operator-config` loads
  the session's config dir as it stands.
- **Every hook the console registers blocks on failure**, and the Stop hook runs a phase's fast lines
  once and holds a red exit (`- **Fast gate:** off` on a phase turns that off).

### Permissions: how much a run may do

Three profiles, chosen when a run starts and changeable while it is running:

| Profile | Ask list | Child argv | Use it when |
|---|---|---|---|
| **Guarded** (default) | in force — commits, installs, merges raise a card | `--permission-mode acceptEdits` | you are around to answer |
| **Trusted** | emptied | `--permission-mode acceptEdits` | an overnight run on work you trust |
| **Bypass** | emptied | `--permission-mode bypassPermissions` | the CLI's own prompting is in the way too |

**`deny` is identical in all three.** A profile only moves the ask list — "identical" meaning
whatever the operator's edited wall currently holds, struck rules and additions included. That holds
under Bypass too — the CLI's own description of `bypassPermissions` is that it "auto-approves every
tool call *except explicit deny rules*".

**Bypass needs a disclaimer you can only accept interactively.** Read out of the CLI: given
`--permission-mode bypassPermissions` without it, Claude Code does not error and does not honour the
flag — it silently downgrades to `default`, and `default` in `-p` mode means prompting a terminal
that is not there, i.e. refusing every edit. So on a machine where nobody ever accepted it, Bypass
produces a run that can do **less** than Guarded, for no visible reason. Accept it once in a normal
`claude` session, or use Trusted. The console watches for the CLI's own downgrade line and surfaces
it rather than letting the phase quietly fail.

Switching mid-run is journaled as `run.permission-profile`
with who did it, takes effect at the hook on the *next tool call*, and reaches the child's argv at the
next phase — the running child cannot reload its own settings, and the console says so rather than
implying otherwise. A run on anything but Guarded carries a banner for as long as it is in force.

**A question is not an ask, and no profile silences one.** `AskUserQuestion` is its own class
(`QUESTION_CLASS`), checked right after deny and before the ask list, so emptying the ask list under
Trusted or Bypass never turns a question into a silent allow. The hook holds it: with a relay armed
the question becomes a card (*When nobody answers*, below); without one the policy table's
`ambiguity` row answers — under its default, `ruling`, the session is told to decide from the plan,
record a ruling and carry on, and under any other answer to declare `needs-human` and stop —
journalled `phase.policy-answered` with `class: 'question'`. A session the relay does not arm is
started with `--permission-prompts none`: anything that would prompt is denied with the session told
nobody can approve, `AskUserQuestion` is removed and elicitations are cancelled. A CLI known to
predate the flag (`PERMISSION_PROMPTS_CLI_FLOOR`, 2.1.259) gets no flag and the run journals
`run.permission-prompts-skipped` once; an unknown version still gets it, so an old CLI fails loudly at
spawn rather than dropping the floor unnoticed.

### Auto-grant: who answers the ask list

Since 2026-08-23 the console **answers ask-list cards itself by default**: the ask still happens —
the classifier still says ask, the hook still holds — but the answering hand is the console's. Every
auto-granted card is recorded in the approvals history (`decided by auto-grant`) and journaled
(`phase.approval-auto-granted`, with the rule it matched), so nothing is asked less; it is only
waited on less. The deny list is untouched, a wrapper hiding something deny would stop still gets a
person, and verification sign-offs and gates are never auto-granted. **Publishing is never
auto-granted either**: `git push` and `gh pr create` (`OPEN_PR_ASK`) wait for a person unless the
plan's or the run's `permission.destructive` row names that rule as an exception — a grant under one
is announced, *Published under a plan exception*, and its journal line carries the exception. A
trunk — `main`, `master`, `trunk` or the run's base — is answered from that row only by a clause that
names it with its phases (`` `main` by phase 34 ``); a rule written `` `Bash(git push:*)` of `pe/x` `` covers
that ref alone; a negated phase list (`never`, `not`, `no`, `except`, `!`) excludes those phases, and a
clause of negated phases only grants nothing. A bare `git push` is denied, naming the push to run
instead (`git push origin <branch>`), and a forced or deleting push,
`--no-verify` or another remote needs a person's card even under a whole `Bash(git push:*)` rule. Three scopes, most specific wins: per phase (the launch
dialog's per-phase **More** panel) → per plan → everywhere (Settings ▸ Permissions), default ON.
Turn it off at any scope and those cards wait for a person exactly as before. Insights' **Who was
asked** counts both sides since a date — raised for a person, answered by auto-grant, waiting now,
last raised — from the same counts `/api/state` serves as `approvals` (`raised`, `autoGranted`,
`since`, `lastRaisedAt`, `pending`).

### Writing a rule from the card that interrupted you

A permission item's **Grant** offers **This plan**, **This repository** and **Always** beside the
narrower **This call** and **This phase** (control-tower phase 149), each saying what it covers and when it
ends. At plan scope and
wider a grant IS a policy edit, and the rule is derived from the ask rule that actually stopped the
call, so accepting it cancels precisely what interrupted — and it is written *before* the item is
settled, so the session's next call is already classified under it. The grant's row in `grants.ndjson`
names the file, the list and the rule it changed (`strike`, `remove` or `add`), so a revoke undoes exactly
that; *Your turn*, below, has the rest.

- Plan-scoped rules live in `~/.config/phase-console/plans/<instance>/<slug>.json`, repository-scoped
  ones in `~/.config/phase-console/repositories/<instance>.json` — a layer between the plan's file and
  the machine's, for every plan of this console — and global ones in
  `~/.config/phase-console/autopilot.json`. All three are additive over the shipped defaults.
- Evaluation is **deny → an allow you wrote → ask → allow**, first match winning, specificity
  irrelevant. The one deviation from Claude Code's own order is deliberate: a plain allow rule can
  never cancel an ask rule, so "Always allow this" would otherwise write a rule and change nothing.
- Every write is journaled against the live run — an edit as `policy.edited`, a grant as
  `policy.grant-applied` and its end as `policy.grant-ended` — with the author and the scope, and is
  removable from Settings ▸ Permissions with the × on its chip. Shipped defaults are
  removable the same way — struck by name at the chosen scope (so an upgrade that ships a new
  default still applies it), listed struck-through beneath the chips with **Restore** to bring one back,
  and each part has a **Restore defaults** button that returns it to stock in one act. That
  includes the shipped **deny** list: striking one of its rules is the widest edit the page can
  make — the wall moves for every future run, the CLI-side settings each child runs under
  included, with this console dead included — so that one strike, and only that one, asks you to
  confirm first. Your own deny additions stay one-tap removable as always.
- **This widens as well as tightens**, which reverses the console's earlier rule that a browser could
  only ever make a run more careful. What that produced in practice was ten `git commit` cards in one
  run and a person tapping Allow without reading — the failure the strict version existed to prevent,
  by a different road.

### Which rules this console can actually enforce

The PreToolUse hook only fires for `Bash`, `Write`, `Edit`, `NotebookEdit`, `WebFetch` and
`WebSearch`. Rules about anything else — `Read`, `Agent`, `Cd`, `mcp__*` — are real and the CLI
enforces them, but nothing here will show you one being hit, and Settings ▸ Permissions says so beside
the rules rather than implying otherwise. The supported forms are the documented taxonomy: bare tool,
command prefix (`Bash(git commit:*)`), command glob (`Bash(npm run test *)`), one parameter
(`Agent(model:opus)`), paths (`Read(~/.ssh/**)`), domains (`WebFetch(domain:*.example.com)`), MCP,
agent types and `Cd`.

The edges are surfaced in the UI because each has cost someone an afternoon:

- `Bash(ls:*)` is `Bash(ls *)` — it does **not** match `lsof`. `ls *` and `ls*` are different rules.
- Wrappers are seen through — `timeout time nice nohup stdbuf command builtin noglob` and bare
  `xargs` — but **not** `npx`, `docker exec` or `devbox run`.
- `watch`, `setsid`, `flock` and `find -exec` never auto-approve: what they run cannot be seen from
  outside, so they get a card.
- Only `Read(…)` and `Edit(…)` path rules are consulted; `Write(…)`, `NotebookEdit(…)` and `Glob(…)`
  paths are ignored. `Bash(command:rm *)` parses and does nothing. Settings lists any such rule you
  have written under **These parse and do nothing**.

### When nobody answers

A tool card waits **an hour**, not ten minutes. At ten, a real overnight run had a commit refused
because everyone was asleep — the worst outcome available, since the work was done and the session
was told "no" for a reason that was really "you were away". While a card is open the run reads
`waiting` on a person (`run.waiting-person`, naming the card and its deadline) rather than running.
The hook is still answered before its own timeout (silence fails open), but a timeout **parks the
run** with kind `awaiting-person` instead of letting the session treat the refusal as a verdict about
the work: `run.parked`, no failure charged, phase retryable the moment the card is answered.

**A card outlives a restart when its session does.** At boot the console adopts a surviving child's
hook token from its settings file and puts its answerable tool cards back to pending; a card that can
no longer be answered reads `unanswerable` — the word that replaced `expired` — with its reason:
`session-gone`, `token-lost`, `asker-gone`, `reoffered` or `hook-closed`. An answer a person gives a
recovered card is kept, once, and handed over when the session repeats the call.

**A question gets a minute, then a rule.** The launch's **Decisions** row asks each run for its
relay: `off` (the console never answers a question on a person's behalf) or `last-resort` (a person is
paged first; after 60 s the console answers by rule). Under `last-resort` a phase session on a CLI at
or past `RELAY_CLI_FLOOR` (2.1.268) is armed (`run.relay-armed`; `run.relay-refused` names
`below-floor` or `version-unknown`), and a question it asks becomes a **question card** — on the run
view, as an item on Your turn counting down, and as a push, *A session asks — answered by rule in
60 s unless you do* — with one button per option. A person has `RELAY_WINDOW_MS` (60 s); after that the
console answers by a relay rule, else the sole `(Recommended)` option, else the first
(`phase.question-answered`), tells the session nobody answered and that this is not a change to the
phase, and appends a ruling. Relay rules live in Settings ▸ Automation ▸ Policy answers ▸ **Relay
rules** (`relayRules`; none shipped, at most 50): a glob over the question's key, the tool
(`AskUserQuestion` unless named), the run profile (`*` for any) and the option to answer, matched
exactly or as a unique prefix. A question the relay will not answer by rule — `QUESTION_EXCLUSIONS`
(`deny-list`, `multi-select`, `destructive-option`, `run-stopped`, `repeated-key`), or one past
`RELAY_QUESTIONS_PER_PHASE` (8) in a phase — parks the phase `needs-human` and pushes *A question
needs you*.

The runner will also not execute a verification command that reaches outside the working tree unless
it can be shown read-only — `curl -X POST`, `ssh box 'systemctl restart …'` and `psql -c 'DELETE …'`
all go to a person with the reason attached, while `docker ps` and `psql -c 'SELECT …'` still run.

Every Claude session the hook reports — an agent session, a `claude` you ran in a terminal, and since
5.0.0 an autopilot lane — has a second channel: the machine-wide session hook forwards the CLI's
`Notification` events, so a session stopped at a permission prompt or an elicitation shows up as a
**Session ask** in the bell's **Needs you**, on the Sessions list, and as a push
(**Session waiting on you**); a lane that already has a card pending for its phase is not pushed twice
(`sessions.ask-suppressed`). A row correlated to a lane this console drives answers in place —
**Answer it** steers the lane with your words; for any other session the row says to go to the
terminal it runs in, because the console cannot answer for it. The registry keeps each episode as the
session's `lastWait` (`answered`, `ended` or `unanswered`) and closes one nobody answered after
`WAIT_ANSWER_CAP_MS` (60 min).

### What the healer reads first: the situation

Since 2.3.0 the unattended healer (and a phase's *Why is this not done?*, in its details) no longer
picks a remedy from the halt kind alone. Every open phase is **classified** from evidence that
already exists — the board line, the handoff's status and Outstanding text, the run's record and
halt, the lock, the working tree of the repos the phase names, the gate, QA, MCP and health — into
one **situation** (`viewer/shared/situation-model.js`: `never-started`, `work-in-progress`,
`done-unrecorded`, `verify-red`,
`blocked-declared:<lock|permission|protected-path|credential|gate|external|human-acts|run|issues|unknown>`
(a session's `--needs issues` — what the run may file, label or comment outward — is read as itself,
`blocked-declared:issues`, an errand that names the manifest's `issues` row, since 8.0),
`waiting-external`, `gated-manual`, `plan-broken` (`lint`, `unreadable`, `verification`, `issue`),
`mcp-unavailable`,
`resource-wall:<usage|auth|budget|model>`, `foreign-live`, `foreign-stale`, `qa-pending`,
`qa-failed`, `superseded`, `unknown`). A **remediation ladder** (`server/runner/ladder.ts`) then
names the next rung for that situation — never the same rung twice on one phase, bounded per
phase / run / day by attempts **and dollars** (Settings ▸ Automation: `ladderPerPhaseRungs` 3,
`ladderPerPhaseUsd` 100, `ladderPerRunRungs` 10, `ladderPerRunUsd` 400, `ladderPerDayUsd` 600) —
and when the ladder is exhausted the phase carries an **Errand**: what is needed, how to give it,
what was already tried. The journal records `phase.situation`, `phase.rung` and `phase.errand`.
The rung table itself is `viewer/shared/ladder-model.js` — imported by the server's ladder, the
client and the tests by identity — so what the autopilot climbs is what every **Ways forward** group
shows: the situation chip, the rungs tried with how each ended, the rung it tries next, and, once
the ladder is spent, the one errand card (what is needed, how to give it, what was tried). **Your
turn** lists only the errands, the permission asks and the sign-ins — a halted run
with no errand is the loop's to climb, not yours to stare at; the run view lists a parked run's
errands in full; when nothing needs you, the Runs home says when the loop next sweeps by itself
(`GET /api/converge` and the `run:converge` event), and every pass that acts journals `run.converge`
on the run it acted on; and Settings ▸ Automation's **The ladder** and **What it does by itself** edit
the caps, the one budget raise, the toggles, the sweep and the MCP park clock. The whole
specification — situations, rungs, convergence triggers, presence, what is still a person's — is
`docs/loop.md`.

## Your turn — every act only a person can do

Everything a run asks of a person arrives as one **item** on one page: `#/turn`, *Your turn*, the eighth
destination since 8.0 and every plan's fourth view (`#/plan/<slug>/turn[/<id>]`, the page scoped to that
plan; `client/src/screens/turn/`, a lazy chunk `check-dist` finds by `data-turn-page`). The server
half is `server/turn/`; its words are `shared/turn-model.js` (bash twin `scripts/turn.env`) and
`shared/guide-grammar.js`, the one guide parser the server and the page share. `references/turn.md` is the
session's side of it.

**One door in, one list out.** Every source passes `raiseTurn` (`server/turn/index.ts`), the only caller of
`declareHumanStep`: a plan's `Human step:` bullet, a session's `phase-outcome.sh … needs-human --step`, a
person errand, a wall a session met (`permission`), a missing credential (`secret-entry`, proven by the watch
scheme `credential:<id>` — `gh`, `claude`, `env:NAME`, `keychain:SERVICE` or `file:PATH`, read by presence and
never by value), an MCP server unreachable under `require` (`mcp-login`) and a relayed question no rule
answers (a `decision` that keeps its options, the `(Recommended)` one marked). `GET /api/turn` answers
`{round, headline, groups, handled, counts}`: every inbox row that asks a person for an act carries a `turn`
view (`server/turn/fold.ts`) naming its item and the record that holds it — the human-step ledger, or the
row's own for an approval card, a gate, a held plan, a QA ask, a live relay question, a person-check, a
sign-in or a conflict — and the rows of one item fold into one. Health, lock, ruling, policy and message rows
stay in the bell. `GET /api/turn/:id` explains one item
(its guide, its attempts, why it is a person's), and `?seen=<ISO>` carries the person's last look.

**An item says why.** One of ten reasons (`WHY_PERSON`: `permission`, `identity`, `secret`, `money`, `legal`,
`decision`, `physical`, `reach`, `third-party`, `reserved`), held to what its kind allows (`KIND_REASONS`; an
item that names none is given its kind's default, marked `inferred`); a guide (a why paragraph, `## Steps`,
`## If it goes wrong`; at most 20 steps and 24 KB, `http(s)` links only, every line through the secret
screen); and a proof of one type (`PROOF_TYPES`: `probe`, `answer`, `judgement`, `attest`, `grant`). The
ledger, `human-steps.ndjson`, writes version-2 lines and reads version-1 lines with defaults; the human step
has eighteen kinds and eleven states, `permission` among the kinds and `returned` and `declined` among the
states. The guard (G1–G7) runs at the declaration's pre-check and again at ingest: a reason the kind allows; a
proof, unless the answer is the result (exit 2); a declared `permission` or `reserved` item whose every
command the run's own policy allows, a `reach` with no `--tried`, and a permission block citing no recorded
wall are refused with exit 4 (`GUARD_REFUSAL_EXIT`); the same item declared by another lane is one item with
another waiter, every waiter resumed when it is proven — except an operator's act, which is an act of its phase:
two phases asking for one command are two items, each on its own clock (turn-by-turn phase 7). An item nobody
needs any more closes itself: the round's stale pass (`server/turn/stale.ts`) closes the run-specific items of a
run a later run superseded (`server/runner/supersede.ts`), resolved or finished, of a phase the board reads done,
or whose errand is gone, each with its reason under *Handled by the AI*, and moves a world act — a sign-in, a
secret, an operator's act — to the successor's lane; a plan item names the session item that covers it.

**The card, and its one composer** (7.1). Every item on `GET /api/turn` carries the card contract of
`shared/turn-model.js`, each word derived once: a `type` (`ITEM_TYPES`: `approve`, `do`, `decide`, `know` —
*Approval*, *Task*, *Decision*, *Heads-up*; `typeOf`), the person's status (`PERSON_STATUSES`: *To do*,
*Checking*, *Passed*, *Redo*, *Not doing*, *Closed*, plus *Waiting for the owner*; a total table over the
eleven ledger states and the verdict, `personStatusOf`), a `readiness` (`now` or `not-yet`, with `startWhen`
in words or `startAt`; `readinessOf`), a `route` (*Goes to*: `phase`, `run`, `gate` or `console`, `routeOf`;
`ROUTE_META` says who resumes) and `checkedBy` (*Checked by*, a label map over the proof types). Every word a
person reads — the title, which names the act; the meta, where a plan's own errand is "the plan's own errand
E-4"; the steps; the check in words; the timing (`assignedAt`, `startAt`/`startWhen`, `deadline`, `openUntil`,
`submittedAt`, `checkedAt`); the verdicts; the options and the approval block — is written by ONE composer,
`server/turn/compose.ts`, and the inbox row, the bell, the Runs home and the push read the same words. The
steps come from the first source that exists (`STEPS_FROM`): the authored guide (a session's `--guide`, a
plan bullet's `guide:` file, read at read time under the docs root, 24 KB at most, through the grammar and
the secret screen), the plan's `## Operator errands` row the item's E-ref binds (`server/parse/errands.ts`,
read by header name; only an explicit `` `! cmd` `` is a command step), the situation's ask (the ladder's
`ASKS` table, `runner/ladder.ts`, with its title, steps, check and options bound to verbs), else a minimal
guide from the open link or command and the proof said by `shared/proof-words.js` — so no proof ref, route
or "phase 0" reaches a person, and an item a 7.0 console raised gains the same words with nothing rewritten.
A plan item is composed from the CURRENT plan, cached per plan revision and guide mtime
(`server/turn/plan-items.ts`); an errands row no bullet names is a `headsUp` item, in no group and never
counted. A projected item's assigned clock comes from `server/turn/first-seen.ts`
(`turn-first-seen.json`).

**Where a press goes** (7.1). An option or action is bound to `{method, endpoint, body}` and pressed through
`client/src/data/press.ts`; a run verb's body carries `expectRunId`, and the route refuses it 409 with a
sentence when the plan's run is another one (`staleBinding`, logged `turn.press-stale`), so a stale card never
acts on a successor. `POST /api/human-steps/:id/undo` takes a running check back — the item returns to To do
or Redo and that attempt's verdict is dropped — and a terminal press (Approve, Deny, Not doing this, Send my
decision) waits on the page for the undo window before it is sent (`client/src/data/undo-window.ts`); settled
ledger states stay terminal. *Hand it back* offers *Give back to Phase N* (`…/rewrite`), a question for the
session (`…/ask`) and *I can't do this* (`…/cannot`). An item whose proof reads a gate's row opens only by that
gate's Approve. A pressed projected item — an approval card, a gate, a plan approval, a relayed question, an
ack-bound option — leaves a settled record (`server/turn/settled.ts`, `turn-settled.json`), so Done shows it
Passed or Closed, with who pressed and when.

**Run requests** (7.1). An act only the run can take — `RUN_ACTS` in `shared/verb-model.js`: `isolate`,
`switch-account`, `raise-budget`, `stop`, `hold` — is declared `phase-outcome.sh … blocked --needs run
--run-act <act>` (need class `run`, `blocked-declared:run`) and journalled `run.run-requested`. A `permission`
declaration that names no rule or command, on a shared checkout whose lane is not on `pe/<slug>`, is read as
`isolate` (`server/turn/run-requests.ts`). Its item is ONE approval per run and act, every declaring phase a
waiter, answered on `POST /api/run/:slug/run-request` (an authority route): Approve takes the act through the
run verb of its name and resumes the waiters, Deny resumes them told no, and both journal
`run.run-request-decided`. `isolate` switches only a new-branch run in place; on a run that commits on its
standing branch it answers 409 and the item stays with the person.

**Items that close themselves** (7.1). One predicate, `server/runner/supersede.ts`, says when a stopped run is
superseded by a later, unabandoned run of its plan that covers what it still owes; the identity park skips it,
the read resolver marks it `resolved {supersededBy}` (journal `run.superseded`, reversible with `unresolve`),
and the round's stale pass (`server/turn/stale.ts`) closes the run-specific items of a superseded, resolved or
finished run, of a phase the board reads done, or whose errand is gone — each with a `console` row under
*Handled by the AI* — and moves a world act (`KIND_OUTLIVES_RUN`) to the successor's lane. Two operator acts of
different phases are never folded into one item, and a plan item names the session item that covers it
(`coverLinks`), linked, never merged.

**The moves.** Reading is ungated. Every verb is a `POST /api/human-steps/:id/<verb>` with the cross-site
check, attributed to an actor: `open` (on the machine behind `--allow-terminal` or `--allow-agent`, an
`http`/`https` link only), `check`, `snooze`, `cannot`, `dismiss`, `answer {option?, note?}`, `decline
{reason}`, `ask {text}`, `evidence {kind, text | data, mime?, name?}`, `override`, `rewrite`, `deny`, `convert`
and `grant`. `dismiss`, `answer`, `decline`, `override`, `rewrite`, `deny`, `convert`, `grant` and `check` (an
`attest` when the person's word is the proof) are rows of `AUTHORITY_ROUTES`, so no session's door can make
them; `ask` and `evidence` carry no authority, and the route itself refuses an agent's door on them.
`check` refuses a body that carries a secret and names where the value goes instead — the keychain item
`phase-console-<id>` on macOS, a 0600 file elsewhere, or the item's own `credential:` place. Each answer
resumes each waiting session once, with a sentence the console composes ("The operator answered `<option>`:
<note>", "The operator declined: <reason>. Do not ask again; …") that carries any question the person asked;
an answer that names a `## Decisions` key is written to the plan's decisions table through `decisions.sh`
first. Evidence is a note, an image or a file — 160 KB a piece, six an attempt, screened for secrets, kept
0600 by content hash in `turn-evidence/` (30 days, 64 MB: a retention sink) and never pushed or journalled.

**The check.** *I've done this — check* gets a verdict (`VERDICTS`): `passed`, `rejected` with exactly what to
redo, or `needs-info`. A probe — a command's proof — is read at once; a proof only words can state is read by
a short read-only checking session for that one item (`server/turn/checker.ts`: at most 12 turns, $0.50 and
five minutes; `checkModel` and `checkEffort`, `sonnet` at `low`, and `checkJudgement` — off, the person's word
is taken and the item marked unverified — all in Settings ▸ Automation), whose verdict is parsed from its last
fenced block and never invented. Each attempt keeps its evidence and its verdict; a rejection tells the person
once what to redo and resumes nothing; a pass resumes every waiting session once, saying what was proven.
After `turnEscalateAfter` rejections (3) the item escalates once, with three ways out: `…/rewrite`, *I can't*,
or the owner's `…/override` — *Accept anyway*, the one route that writes a verdict, recorded as unverified. A
judgement passes only on what the person sent for that attempt, and an attest, an override or a rewrite counts
only through a person's door. `phase_console_turn_checks_total` and `phase_console_turn_check_usd_total` count
the checks.

**Rounds, and what the AI handled.** A round (`server/turn/round.ts`) is one pass of the human-step clock (a
minute) and of every run's journal line (debounced two seconds). It ends the grants that ran out, sends the
reminders that are due, withdraws an item nobody needs and expires a window that closed, withdraws an item a
live grant now covers and resumes its waiters, escalates an item returned `turnEscalateAfter` times that never
escalated, brings an upcoming act due with its ONE push, and reads the open proofs the console owns (a
console's own raise, `credential:<id>` included, on its back-off), proving one that landed. It never runs a
`cmd:` or `unit:` proof, and what it resumes goes through the console's own door, only where `--allow-run`
allows it. A round that changed the turn raises `round.n` and sends one server-sent event, `turn`; a
quiet round changes nothing. The headline (`server/turn/headline.ts`) is composed by rules, never by a model.
*Handled by the AI* reads `handled.ndjson` (`server/turn/handled.ts`, a retention sink): what the guard refused
to ask (G4, G5), what the rule table allowed (one row per rule per phase, with a count), relay answers by rule
and the ladder's recoveries, each linked to the journal line that says it. A session adds its own with
`phase-outcome.sh <slug> <N> handled --what … [--note …] [--link …]` — never an outcome, its links held to a
commit, a pull request, an issue or a journal line, the secret screen on every field — into
`handled-sessions.ndjson`, every line of which reads as the session's, so a session can never speak as the
guard or the rule table. `phase_console_turn_rounds_total` and `phase_console_turn_handled_total` count them.

**Permission asks, and grants.** Every wall a session meets is recorded on its lane (`server/permissions/walls.ts`):
a deny rule, each guard of the console's own hook, the CLI's own refusal, and a refused landing push as a
capability that is off. `blocked --needs permission` citing one raises ONE `permission` item; one citing nothing
recorded is refused at the door (G5). A grant answers it (`server/permissions/grants.ts`, `POST
/api/human-steps/:id/grant`) at one of five scopes (`GRANT_SCOPES`): `call`, one use, kept in the ledger and
spent on use; `phase`, until the phase settles, 24 hours at most; `plan`, the plan's policy file; `repository`,
`~/.config/phase-console/repositories/<instance>.json`, between the plan's file and the machine's; `always`,
the machine's file. Below plan scope the console's hook enforces the grant for exactly that lane, rule and (for
`call`) call, and the run's settings carry the rule lowered for that run only, raised again once it ends — so for
that long the CLI's own list does not hold it with the console dead. Risk comes from one total table,
`GRANT_RISK` (wall × rule family × scope): low and medium are one press; high needs the rule typed back, shows
its blast radius (a 400 `{rule, blast}` carries it) and, on a console with an owner key, a touch of the key
within five minutes; the never list — a forced or deleting push, the host family (`sudo`, `shutdown`, `reboot`,
`mkfs`, `dd`), every guard, a protected path, a secret's value, a missing credential, a sandbox or network wall
and Claude Code's own classifier — offers no grant through any door, and a capability is granted at the machine
only, never from a phone. The engine fails closed: it reads the owner key itself, so a high grant whose
press did not prove a fresh touch is refused, a card's Allow included. Under a lifted push wall a push passes
only by an allow-list, so an abbreviated flag, configuration before the verb, a forcing refspec, an option
that runs a program or arguments fed by `xargs` read as a forced push. The waiting session resumes by itself
("The operator granted `<rule>` for <scope> until <end> — run it again"), and an open item a later grant covers
withdraws itself. `grants.ndjson` is append-only and 0600 (a retention sink that loses no live grant to
rotation): a `grant` line — who, through which door, the item, the wall, the rule, the scope, the end and
exactly what it changed — and an `end` line when it is spent, expires or is revoked. A grant is journalled
(`policy.grant-applied`, `policy.grant-ended`) and announced in the `granted` push category;
`GET /api/permissions/grants`, `POST /api/permissions/grants/:id/revoke`, `POST
/api/permissions/grants/revoke-all` and `phase-console grants list|revoke|revoke-all` serve them, and a revoke
undoes exactly what the row says.

**Who pressed: the doors, and the owner key.** Every request has ONE door, decided by what it can prove and
never by what its body says (`server/owner/door.ts`, `PRESS_DOORS` in `shared/door-model.js`): `owner` (an owner
key verified in this browser), `device` (a login the `--remote` proxy verified, or a signed lock-screen action),
`local` (a loopback request with the console header and nothing more) and `session` (a run token); the console's
own writes carry two more, `checker` (a checking session, for its own item) and `console` (its own clocks). `by`
is only a label; every press records `pressDoor` beside it. `DOOR_MAY`, read through `doorMay`, is the door × authority verb × risk
table in two modes, and `GET /api/state`'s `ownerDoor` says `unenrolled`, `enrolled` or `unlocked`.
`AUTHORITY_ROUTES` names every authority route and is held both ways: a route that presses an authority method
without a row fails the suite, naming its line. A request carrying a session's token presses no authority route
the plan's `permission.destructive` row does not name: with no owner key it is refused 403 before any route runs
and logged `owner.door-refused`, with one it is recorded as a request like any other door's, and the owner-key
routes refuse an agent's door either way. A manual gate's person test is a door (`owner` or `device`, and `local` with no
key), not a User-Agent. The owner key is a passkey, WebAuthn verified by hand with `node:crypto` (attestation
`none`, ES256 or EdDSA, user verification required, a single-use challenge good for five minutes, the origin
and relying party taken from the request's own host — `localhost` or an https host the console serves, never
an IP — and a signature counter that never goes back). Its routes, in both editions and behind no capability
flag: `GET /api/owner`, `POST /api/owner/enroll/link|begin|finish`, `POST /api/owner/assert/begin|finish`, `POST
/api/owner/lock`, `DELETE /api/owner/keys/:id` and `POST /api/owner/requests/:id/confirm|refuse`. The first
key is enrolled at the machine from the link `phase-console owner enroll` prints (good for ten minutes); its
sign-in opens an owner session that ends after twelve hours with no press (a 256-bit `HttpOnly`, `SameSite=Strict` cookie, `__Host-` on https,
of which only the hash is kept); a high-risk press needs a touch within five minutes; a later key and a removal
happen only inside an owner session, and every change is journalled, pushed to every subscribed device and kept
in the bell for a week. With a key, an authority press through any other door is recorded as a request (202),
shown on its item as "asked by <label> — confirm?" and pressed through the owner's door only when the owner
confirms; what the plan's manifest already allows still executes, and a console with no key behaves as before.
`owner-doors.json`, `owner-sessions.json` and `owner-requests.json` are 0600 and hold no secret. The residual
risk, in full: a process running as you that deliberately rewrites the console's own files can forge anything
below the owner key, and can replace the key registry itself; the console walls the paths a session takes and
makes every grant visible, and it is not a boundary against your own account.

**The page, and the old cards.** The strip (`TurnAnswer.strip`, `stripOf`: to do, checking, passed today, the
next deadline) with the round as its live line, one toolbar row, then six groups in a fixed order
(`TURN_GROUPS`: *Approve*, *Do now*, *Decide*, *Being checked*, *Coming up*, *Done*; `groupOf` places an item
by its type and readiness, and `TURN_OPEN_GROUPS`, the first three, are what the headline and the situation
line count), then the sections *Handled by the AI*, *Heads-up* and *Where the plans stand*. Each item is one card
(`client/src/cards/turn/`, `viewer/docs/design.md` §Your turn): NOW or NOT YET, the type's mark, the status
word, the title and meta, the timing grid on one page clock (`client/src/ui/clock.ts`), why once, the verdict
before the guide, *From the AI*, its guide as stations on a line (each step's tick kept in the browser), every
command in the one command block (`ui/code-block.tsx`), copyable as it is and behind `!` for your own Claude
Code session and never run by the page, *How it's checked*, *Goes to* and *Checked by*, and ONE act form per
type, its primary chosen by the move table `cardMoveOf` (`cards/turn/moves.ts`). The filters (Status, Time,
Plan, Type, Goes to), the grouping, the order, the view and the search live in the address; under **⋯**, **Export as Markdown** downloads the open
items as one document and **Print** prints it; **Inspect** puts an item in the panel; and a guide
carries its language (a Persian one is drawn right to left, its commands left to right). `#/approve` and `#/approve?step=<id>` land on the page in one hop and a push opens `#/turn/<id>`. The
approval queue, its question card, the gate card and the errand card each draw the same item — one row, the
kind's mark, the title, the primary pressed exactly as the server spelled it, and *Open on Your turn* — and a
gate no run is asked about keeps the plan's own Approve (`gate-status.md`). The launch door lists the run's
items, and a plan step marked `auto-open: host` opens at launch, on the machine, behind `--allow-terminal` or
`--allow-agent`, an `http`/`https` link only, once the door has shown it whole.

**A page you work from** (8.0). Tabs — *Open*, *Done*, *Handled by the AI*, *All* (`?tab=open|done|handled|all`);
four views (`?view=list|board|cards|timeline`; the list by default, one line per item with its whole card in
the panel when selected); five groupings (`?group=asked|plan|type|deadline|status`) and three orders
(`?sort=oldest|newest|deadline`); empty groups folded into one line; filter chips with counts on a desk; and
bulk *Not doing*, *Hand back* and *Snooze*. The words are `TURN_VIEWS`, `TURN_TABS` and `TURN_GROUPINGS` in
`shared/turn-model.js`. A title is held to 80 characters, and every status word says what it means on hover,
focus or tap (`shared/status-meanings.js`). The headline reads "1 to do now · 5 coming up · 6 done today". Four
behaviours changed with it. *Send my decision* sends the answer and then checks it against the item's proof,
so a decision with options has no separate check button. An item bound to a gate says "Approve the gate on
Phase N — the item closes when the gate opens." and closes when it does. A reminder leaves a returned item on
*Redo*. And a proof whose own script is missing reads **Cannot run** (watch word `unrunnable`: "the proof
itself cannot run — <script> does not exist on the console's checkout; exit 127") instead of failing you. A
`Human step:` bullet inside an HTML comment is not read. Two advisories guard a plan's proofs at lint time:
F45 `proof-unparsable` (a proof the check reader would refuse) and F46 `proof-script-run-branch-only` (a
`cmd:` proof whose script is not on its repository's trunk), both through `scripts/cmd-ref.sh`, the bash twin
of the one `cmd:` reader in `shared/proof-words.js`.


## Sessions, and the two the console starts for you

Agent sessions and shells are processes on this machine, not objects in a tab. Closing the browser
detaches the socket and leaves the work running; reopening reattaches with scrollback. Nothing is
reaped for being idle — **a session ends when you end it, and not when the console does** — and the
cap of 8 counts live processes, so ended ones never crowd out a new one. A session that has exited
stays in the list with its status and its `claude --resume <id>` until you dismiss it, or for 24
hours.

**The ptys belong to a broker, not to the web server.** `service.close()` used to reach every pty
and end it, so pressing Restart ended every shell and every interactive `claude` on the machine —
including hours of work — and nothing threw; the work just stopped. A process cannot be re-parented
after the fact, so it now starts somewhere else. `server/pty/broker.ts` is spawned detached, with no
stdio, and unref'd — the three words that let a shutdown outlive the console — and it owns the ptys
and the scrollback. The console is its client: a `0600` unix
socket under `INSTANCE_STATE_DIR`, a credential presented on connect, and the same ticket wall,
frame protocol, resize clamp, backpressure and retention `Terminals` always had. Only ownership
moved. `resume()` adopts what the last console left running, with the **broker's session id as the
console's**, so `#/sessions/<id>` still resolves across a restart.

Three consequences worth knowing before touching this:

- **`Terminals.close()` no longer kills, and the one guard is whether the spawn was injected.** A
  test that injects its own `options.spawn` owns its ptys and still has them killed; a real console's
  belong to the broker and are let go. Change how that is decided and a restart destroys the
  operator's work again — `pty-broker.test.ts` red-proves it in those words.
- **A deliberate shutdown keeps sessions too**, not only a restart: both go through
  `service.close()`. It is bounded rather than immortal — a broker holding sessions never retires,
  and exits once the last one ends. Both dialogs read `sessionInventory().survives` and list
  survivors under *"This keeps running"*, because claiming to stop a session that survives is the
  same defect as the silence it replaced.
- **The broker knows nothing about labels, kinds or `--resume` ids.** They travel as an opaque blob
  it stores and hands back, which is what lets a console that has never seen a session rebuild the
  whole record. It does not use `log.ts` either (that would reach `config.ts` and re-resolve an
  instance); it appends capped NDJSON to `pty-broker.log` beside its socket — **read that first**
  when a terminal misbehaves.

**Session presence — the hook.** The console also knows about sessions it did not start. A
user-scope Claude Code hook (`scripts/session-hook.sh`, installed from Settings ▸ Automation ▸ Session presence or
`phase-console install-hooks` / `uninstall-hooks` / `hooks-status`; it edits `~/.claude/settings.json`
by merging four entries and never touches another key) reports every Claude session on the machine
whose working directory a console owns — SessionStart, each finished turn, a prompt it stops at
(Notification), SessionEnd — to that
console (`POST /hooks/session`, loopback only), or into the instance's inbox when it is down. The
registry (`GET /api/sessions/registry`, and the Sessions list) shows them with a three-valued presence:
*live*, *ended*, *unknown*. A phase lock that names its session (`phase-lock.sh --session`, or the
`PE_SESSION_ID` the runner exports) becomes debris the moment its session ends — the scheduler admits
the phase queued behind it and the convergence loop releases the file — instead of at the end of its
lease; a live session's lock is a queue to wait in; a lock nobody reports keeps lease rules. And a
`phase-outcome.sh` run in a session nobody supervises (no `PE_OUTCOME_FILE`) lands in
`runs/<instance>/<slug>/outcomes/`, where the console picks it up: a `waiting-external` parks the
phase and resumes that very session at the window, a `partial` boards it again with a resume. Off by
default — installing the hook is the operator's choice.

**The brief** (measured-console phase 4). At SessionStart the hook also briefs a session the console
supervises (`PE_OUTCOME_FILE` set): it prints `phase-graph.sh <slug> --brief <N>` — the mode file to
read, the phase's section head, the decisions still open, the notes, the scope and lock lines, the
previous handoff's `## Summary`, the plan's errands and the first 40 lines of
`docs/memory/<slug>/index.md` — cut from the END so the whole context stays within 10,000 characters,
with the peers and the presence line (the session id) LAST, so two sessions of one phase share a
byte-stable prefix. The plan and phase come from `PE_SLUG`/`PE_PHASE` (the runner's claim
environment), else the outcome file's name; a resumed session is not briefed again. The SessionStart
entry waits `HOOK_BRIEF_TIMEOUT_SECONDS` (15) where the other three wait 3, and `HooksStatus.brief`
says an install is patient enough: only then does the runner ask for the boot prompt under
`PE_BRIEF=hook`, which leaves out the decisions, the notes and the lock lines the brief carries
(`install-hooks` refreshes an older 3-second entry in place). The run's settings file also names
`autoMemoryDirectory` = `<docs root>/docs/memory/<slug>/`, so a run's sessions keep one memory under
version control whatever config dir or lane they spawn in.

A presence is a claim the console settles against the process: an end the hook reported is
`endedBy: 'hook'`, and one the probe found — the process gone with no `SessionEnd` — is
`endedBy: 'probe'`, dated at the last evidence of life and shown as `ended · inferred`. The console's
own probes (MCP health, entitlement) run with `PE_SESSION_KIND=probe`, and the hook registers nothing
for them — a probe is not a session (#73). When no console is up the hook's events wait in the instance's inbox, and
`phase-console sessions ingest [instance]` drains them by hand — it does nothing while that instance's
own console answers, and the hook itself runs it after a POST that did not arrive — applying an event
older than 10 minutes as history (no push, no lock reaction), refusing one older than 7 days, and
taking `sessions/inbox.lock` so two drains never race. A session a run started also shows, on its
vitals, the door it came through and who ended it at what cost.

**And a reported session is a terminal you can open.** The list could once only say a foreign session
*existed*: the row built no id, so `#/sessions/<id>` resolved to nothing. A foreign row now carries
its CONVERSATION — kept apart from `id`, which is a pty this console owns and can close, and is what
decides whether there is a Close button — and the address resolves in three tries: a pty, then a pty
already **resuming** that conversation, then the registry record, and only then "gone". What the page
will not do is pretend: nothing attaches to a terminal someone else is typing at, because there is no
multiplexer here. So an `ended` session gets a plain Resume and a `live` one (or `unknown`, read as
live) gets Take over behind a confirm saying a second `claude` joins one conversation and the one you
can see keeps running. Without `--allow-agent` the action is not offered and the page names the flag.

The resume is spawned in the directory the **registry** says the session was working in, and that is
measured rather than assumed: `claude --resume <uuid>` resolves a conversation *globally*, so a
resume from the console's root does not fail — it succeeds in the wrong repository, with different
relative paths, a different git repo and a different project `CLAUDE.md`, and nothing says so. The
browser sends an id and nothing else; the server reads the record, exactly as it does for a recovery,
a review and an account.

That makes the record's `cwd` a **spawn parameter**, and `POST /hooks/session` is deliberately
exempt from the console-header and Origin checks — a shell script feeds it, not a browser — which
also makes it reachable as a cross-origin simple request. The mint itself is CSRF-guarded, so the
attack needs a real click, and the guard therefore sits at click time: a directory outside the open
root and the recent ones takes the confirm, **even for an ended session**, and puts the path in
front of whoever is clicking. It is matched on a path boundary after normalising, and a `cwd` that
is not already in normal form is unfamiliar by that fact alone — a record written by a shell hook
carries `$PWD` and never has a `.` or `..` segment, so the only thing that arrives denormalised is
something that wants to look like somewhere else. (`/repo/../../tmp/evil` starts with `/repo/`; the
first version of this guard read it as familiar while the server resolved it and spawned in
`/tmp/evil`.) The page still displays the string the record holds — showing a tidied path the record
does not contain would hide exactly this.

Two kinds are composed for you rather than typed:

**Recovery.** Each way a run comes to rest has a session that answers it — a failed verification, a
phase that did the work but wrote no handoff, an interrupted run, a run stopped at a sign-in, a stale
claim, a plan that will not parse. **The server composes the prompt**, reading the board, the run,
the phase diagnosis, the lock and the health issues itself; the browser names only the target, which
is both the security property and the honest one. It refuses while the autopilot is driving, refuses
a second recovery for the same phase (linking to the live one instead), and on exit re-reads the
board from disk to say whether the phase actually went green.

**Review.** Any finished phase can be handed to a fresh session for QA. The brief is the skill's own
`phase-graph.sh --qa-prompt N`, embedded verbatim, plus what the engine cannot know: the handoff the
phase wrote, its key files, the commits that touched it, and that phase's exit criteria and
verification quoted rather than summarised. It will not resume the session that built the phase, run
while the autopilot drives, run while a session is still building that phase, or start twice for one
phase. **The session records the verdict with `qa-record.sh`; the console only reads it back** —
`test-status.md` is re-read on exit and compared with a snapshot taken at launch, so a session that
ended without recording one is reported as exactly that.

Both ride `POST /api/terminal` behind `--allow-agent`; neither adds a route, and a prompt past
`MAX_AGENT_PROMPT_BYTES` (32 KB) — typed or composed — is refused with 400. `permissionProfile`
(`guarded` | `bypass`) is accepted **only** with a review and refused on every other agent session.
Turning QA on for a plan (`POST /api/plans/:slug/qa-mode`, `--allow-writes`) goes through the
skill's own `--qa` path, which waives the already-finished phases rather than gating them.

## The rule it follows

`phase-graph.sh` is the only source of truth for **done / ready / waiting**, session batches, boot
prompts, QA regime and lint. The console shells out to the skill's own scripts for all of that and
never recomputes it. JavaScript parsing covers only what the scripts do not expose — prose sections,
phase detail, handoff bodies — plus analysis they do not provide (critical path, unblock value,
velocity). `test/engine-parity.test.ts` re-derives every plan's board from the JS parse and asserts
it matches the engine, so the two readings cannot drift apart unnoticed.

**A process is a fact; a record is a claim — so settle the claim against the fact.** A phase-9
session once outlived the console that spawned it, sat stopped for three and a half hours holding
its session id and its lock, and its run record went on reading `running` the whole time: the record
had been settled against the run's own status, which is another claim by the same dead writer.
Three rules came out of that, and `test/invariants.test.ts` enforces all three.

- **One place asks.** `server/pid.ts` holds the only liveness probe — the only `kill(pid, 0)` and the
  only shelled `ps` in `server/`. It answers four ways rather than two: `running`, `stopped`,
  `zombie`, `gone`. Two probes disagreeing about one process is how a stopped session read as alive.
- **One place acts.** `server/runner/signals.ts` holds the only teardown ladder: wake the child with
  SIGCONT first (a stopped process queues SIGTERM and never runs its handler), signal its process
  **group** so its bash, its MCP servers and its subagents go with it, and always leave a SIGKILL
  backstop — awaited, never armed on a timer that would die with the console that set it.
- **The handle outlives the console that made it.** A run's `children` map is merged, never rebuilt,
  so a child a *previous* console started survives a fresh one's recovery byte-for-byte and only the
  probe may drop it. And no reader ever sees a record claiming work in flight over a process that is
  gone — whatever the run says about itself.

## Writes

Off by default. With `--allow-writes` the console can run six scripts, each behind a dialog (or, for
gates, a press-twice confirm) that shows the exact command first:

| Action | Script |
|---|---|
| Scaffold a plan | `new-plan.sh` |
| Scaffold or repair a handoff | `new-handoff.sh` |
| Record a QA result | `qa-record.sh` |
| Approve or revoke a phase gate | `gate-approve.sh` — the phase page's **Gate card**; an approval clears a gate of any kind, and can continue a run the gate parked |
| Claim or release a phase | `phase-lock.sh` |
| Turn QA on for a plan | `new-handoff.sh … --qa` (it backfills finished phases as waived) |
| Close or reopen a plan | `close-plan.sh` (a status and a one-line reason; reopening needs neither). `complete` is refused while the work is not landed — "refusing to close <slug> complete — <n> item(s) of its work are not done:", each item `unlanded:`, `landing:`, `open:` or `issues:` — and `--force` closes it anyway, recorded "closed complete with <n> item(s) open (--force)" |

`--git` is never passed, so these verbs never commit or push — a commit stays a deliberate act in a
terminal, and the one push the console can make is `--allow-publish`'s, below. Editing plan or
handoff bodies is deliberately not offered; agents write those.

### Run isolation — off unless you ask, and it degrades rather than fails

The lanes below are per-PHASE and a plan opts into them. This is the other one, orthogonal: a
per-RUN checkout, so two runs whose repository scopes overlap are admitted **at the same time**
instead of queueing behind each other. Turn it on with *Give this run its own checkout* in the
launch's **Git** row; it needs the **new-branch** strategy (a run with no branch has nothing to check out),
and on a live run it can only be turned off — the run's commits are on the branch in the checkout it
started in.

A plan's own `**Branch:**` line names a branch only in backticks — `` `pe/<slug>` `` — and a line of
bare prose names none, so the launch reads it exactly as the engine does, and a shared launch over a
plan whose line names a branch asks about it first (#235, #322). Two more of the runner's reads
changed in 8.0: a sibling's half-written handoff no longer fails your phase's lint
(`phase.lint-sibling-skipped`), and a resume re-reads the plan's `## Decisions` and journals what
changed (`run.decisions-reread`) — applying it only when a person pressed the resume.

What the operator **asked for** and what the run **got** are two different facts, deliberately.
Isolation is refused on a superproject, when the disk cannot take another tree, and when the
worktree cap is reached — and every refusal degrades to the shared checkout with ordinary queue
semantics, naming which impossibility it hit in the journal and on the run page. A run never fails
because it could not have a tree. Three settings under Settings ▸ Automation ▸ **Checkouts and
branches** govern the trees themselves and appear only while isolation is on: how many may exist at
once (shipped: 3), a setup command run once inside a fresh one, and whether to copy the source checkout's ignored `.env` files
into it — off by default, because copying secrets into a second directory is a decision.

What two live branches are doing to each other is **measured**: the run page's Git card carries
ahead/behind, the changed files, the tree's disk footprint, and a `git merge-tree` verdict for each
pair of live branches — `clean`, `overlap`, `conflicted`, or `unknown` when the probe could not
answer, which is deliberately not the same as clean. A pair that turns `conflicted` raises one inbox
item whose Serialize action puts the other run back in the queue.

When a work-branch run ends, *When the plan completes* decides what its branch becomes: **pull
request** (the default, and the only ending with a person reading the diff), **merge queue** (one
more session rebases on what landed, re-runs the plan's end-to-end verification, and pushes only if
it passes), **integration** (the console merges into its own `pe/integration` staging checkout and
stops — no remote, no session), or **keep** (nothing at all). Only the two that end at a remote may
open the push carve-out. A clean tree is removed at settle; a dirty one is kept and journalled.

### Worktree lanes — off unless a plan asks

Two phases with disjoint scopes may run at once, and by default they share the run's one working
tree. A plan that writes `- **Worktrees:** on` in its §Session budget gets one checkout per lane
instead:

```
<root>/.worktrees/runs/<slug>/<runId>/
    integration/    the run branch (pe/<slug>) — where merges happen
    p4/             lane for phase 4, branch pe/<slug>-p4
    p9/             lane for phase 9, branch pe/<slug>-p9
<root>/.worktrees/staging/          the console-wide pe/integration tree
<root>/.worktrees/hand/<slug>/p<N>  a hand session's own lane (scripts/phase-lane.sh)
```

Everything the console makes lives INSIDE the instance root, under one folder the console writes
into the root's `.git/info/exclude` (Settings ▸ Automation ▸ *Worktree root*; the older placement
under the console's state directory, `runs/<instance>/<slug>/worktrees/`, is still read and swept).
A superproject's mirror keeps that shape too: the mounted repositories stand at their root-relative
paths under `integration/`. Never a sibling folder of the project, never a worktree of the
superproject itself.

**Your own checkout is never touched** — not switched, not merged in, and it does not have to be
clean. When a lane settles its commits go onto the run branch in `integration/`: a fast-forward when
nothing else moved, a merge commit when something did. A **conflict aborts the merge** and halts the
run (`worktree-merge`) naming both lanes and the conflicted files; nothing is lost, because every
commit is still on the lane branch with its checkout still there. At run end the console removes the
lanes that landed and leaves any that did not — and never deletes a branch.

**A lane is kept while it holds work in the shared tree.** A phase that stops at `partial` with its own
work uncommitted in a tree it shares, or waits on its own detached job, keeps its lane, and its siblings in
that tree are held behind it (`run.lane-held`) rather than boarding over its work. Where each phase's work
stands is the landing ledger, `landing.md`, and a position there only moves forward — held → integrated →
pushed → pr-open → pr-merged · landed; a write that would take a row back is kept out and said on stderr,
and `phase-landing.sh --allow-backward` is the deliberate move. The landing proof fetches first and knows a
squash or pull-request merge for the merge it is.

It needs the **new-branch** git strategy (lanes land on the run branch) and it **refuses on a
superproject**: `git worktree add` on a repo with submodules gives EMPTY submodule directories, so a
scoped phase would board a session into nothing. Every refusal is journalled by name and the run
carries on sharing the root exactly as it did before.

**Where each session was editing outlives the console that knew.** The run's checkpoint records a
lane's `worktree` and `branch` alongside its pid, so a console restarted mid-run still shows which
tree a live session is in — and so does a parked orphan hours later, which is the difference between
`git worktree list` naming a directory and an operator knowing whose it is. **Absent means shared:**
a lane with neither field ran in the run's own root, which is what every run does unless a plan asks
otherwise. The journal says the same thing in words rather than `key=value` — the checkout taken,
the refusal that degraded a run to a shared tree, the landing, the conflict that aborted one.

**Every spawned session is told where work-state goes (`$DOCS_ROOT`), and must not override it.**
Skill scripts resolve their docs root from that variable first and a cwd-upward git walk second, and
inside a linked worktree that walk answers the *worktree* rather than the run's root. A lane session
that ignored it wrote its handoff, its `.locks/` and its QA row where the board never looks: the
phase landed cleanly and the board still read `no-handoff`. It is set for every session, lane or
not — one whose cwd already is the root gets the value its own fallback would have computed.

This is the one place the server mutates a repository, and it is deliberately one FILE —
`server/runner/worktree.ts`, holding the only exemption `test/never-push.test.ts` grants. The
remote-talking verbs stay banned even there: the console still never publishes.

**The console's own git is out of a session's reach** (`server/git-guard.ts`). A session edits a run tree
for hours, and a tree's `.git/config` could make the console run a command on its next git call there. So
every git the console runs drops the system config (`GIT_CONFIG_NOSYSTEM=1`) and pins the keys that run a
program — `core.hooksPath=/dev/null` among them, so no hook runs for the console's own git — with the
credential helper reset to the ones in your global config. A helper set only in the system config, as
macOS's `osxkeychain` often is, is therefore not used: set `credential.helper` in `~/.gitconfig`. What no
override can undo — a diff, merge or filter driver, a URL rewrite, an include — is read from each lane's
trees before its session spawns and again when it exits, and a key that is new halts the lane
`run-tree-config`: "A session changed its tree's git configuration in a way the console will not run."
(`phase.run-tree-config`, naming the key). Its neighbour `run-tree-locked` — "A git lock file nothing is
writing blocks the run's tree." — is an `index.lock` older than two minutes, found before a session boards
or before §Verification runs (`phase.run-tree-locked`).

The server binds to `127.0.0.1`, and every write requires an `x-phase-console` header plus a
same-origin `Origin`, which a browser will not send cross-origin without a CORS preflight the server
never answers.

## Claude accounts and usage limits

The account meter rides every page, at the rail's foot (a row of the More sheet on a phone). It reads
the **worst 5-hour window across every account**, with one small bar per account and every account's
windows in its title — a second account walking into its wall must never hide behind a green
machine-login meter — and it opens Settings ▸ Accounts, which holds the per-account truth: the 5-hour
session window, the weekly allowance and every per-model window the usage endpoint reports (Opus,
Fable, … — rendered by key, so a window that ships tomorrow appears tomorrow), with reset countdowns.
The numbers are the same ones `/usage` shows — polled
every 90 s while a run is spending the account and every 10 minutes otherwise (`USAGE_ACTIVE_MS`,
`USAGE_IDLE_MS`; a 429 backs off harder than other failures), cached, and served stale with their age
attached when the endpoint is unreachable — and they work with no flag at all.

`--allow-accounts` turns on **registration**, and the account registry is the console's own.
Sign a second Claude account in (a managed `CLAUDE_CONFIG_DIR` profile — the console opens a
terminal on `claude auth login`, then reads back the email), or paste a long-lived token from
`claude setup-token` and name it. Secrets go to the keychain (or a 0600 file), never into
`accounts.json`, never to the browser, and the console never writes the CLI's own credentials.
A sign-in the console opened is one terminal per account: the account's row shows it (**Continue
sign-in**, **Cancel sign-in**), a second press goes back to it, and however it ends — exited or
closed — the login is read back.
Accounts can be **renamed** (the display name only — the id underneath is a journal key and never
changes) and **removed**: removal takes this console's registration, the profile directory and, on
macOS, the CLI's hashed keychain item that existed only for that directory — never the machine
login's own entry — and refuses while a live run is paying as that account.

**Expired logins announce themselves.** Every account's credential is watched with its meters; a
login that goes from good to expired or signed out (after the CLI's own refresh has been tried)
raises a *Sign in again* notification, badges the account in Settings and the meters, and the run
page's sign-in card names the right account with the right command — a run pinned to a profile is
preflighted **as that profile**, so an expired one refuses before spending a session rather than
burning one per phase discovering it. A login also has a hard end that no renewal moves — the
refresh token's own expiry, about four weeks after the sign-in: the row reads *signed in until
{date}*, the login reads `expiring` from `LOGIN_END_WARN_MS` (5 days) before it, and one *Login ends
soon* notice is raised per account and end date (`accounts.login-ends-soon`). On macOS the machine
login is read from the keychain item filed under the OS user, so a second item under the same
service name is never taken for a signed-out login.

**What the console learns about a login outlives the console that learned it.**
`accounts/learned.json` under the machine's state home — one file for every console, 0600, written
atomically under a lock — keys each credential by a fingerprint and remembers its organisation, the
walls it hit, its entitlement and when it last worked; the browser only ever sees a hashed `orgId`.
Entitlement is a breaker (`ENTITLEMENT_STATES`: `unknown`, `entitled`, `cooling`, `suspect`,
`retired`). A read that works promotes `unknown` to `entitled`. A usage wall cools the account until the
wall's reset, or for `ACCOUNT_COOLDOWN_MS` (30 min) when the reset cannot be read, and a cooling account
is out of the `auto` rank until then — but the reset is "until at the latest": every fresh usage reading
re-reads the walls (one read under `WALL_PCT` lifts its wall, an earlier reset shortens it, a later one
never lengthens it), a session that spends under the account and ends well lifts its shared walls and
its model's own, and a phase parked on a wall is re-probed on a back-off (`WALL_REPROBE_BACKOFF_MS`:
10, 20, 40, then every 60 minutes) and boards the moment the account has headroom
(`phase.wall-lifted`). A credential-class refusal (`org-policy`, `auth`, `billing`, `certificate`)
**retires** the account and its organisation with it, so every login of that organisation reads
`unusable`; the run journals `run.account-retired`, announces *Account retired*, and halts
`credential-refused`, which only a person's press relaunches. The verdict comes only from the API's own
channel — the CLI's error messages, the result's error kinds, stderr — or from a session that spent
nothing; words a working session printed retire nothing. Every retirement keeps its evidence (the
channel, the kind or the words that matched, the sentence the API sent with the kind, the session and
phase), shown under the breaker. A refusal whose own words name a payment is `billing` whatever kind
it arrived under: its remedy is the bill, never a sign-in. A verdict is filed on the account the
session that met it was spending — after a switch at the lanes' boundary that is not the run's — and
a run that has already left that account carries on where it is (`phase.left-account-verdict`). A
classifier's retirement that a later green read contradicts is demoted to `suspect` — still out of
the rank — and a green check, a spend, or the contradiction standing for `SUSPECT_CLEAR_MS` (30 min)
clears it. A sign-in a person finishes from the console on an account held that way is answered at
once by the same one-turn check — accepted, the account is `entitled` again; refused, it is retired
on fresh evidence — and only that press starts it: a Refresh never spends. A retired account is refused at start by
name and at every boarding (`run.admission-refused`) until `POST /api/accounts/:id/clear-retired`
(`--allow-accounts`) clears the organisation and every sibling — a new organisation on the same
credential reopens it by itself. A removed account leaves a tombstone, so a journal that names it
still reads `<name> (removed)`; `GET /api/accounts` serves them as `tombstones`, and each account's
`breaker` says whether it is a rank candidate and, if not, why and until when.
`POST /api/accounts/:id/probe-entitlement` (`--allow-accounts`) tests an account with one capped
one-turn session (haiku, `--max-budget-usd 0.05`) that counts toward the start ceiling — a failure
retires it, a success promotes `unknown` to `entitled`.

**Before a run spends, and at the wall.** The start door ranks accounts by headroom and refuses one
that is retired, walled in a learned bucket, or at `PREFLIGHT_REFUSE_PCT` (97 %) of its 5-hour window —
trying the next and, with none left, parking the run with an errand (`run.preflight-refused`). Mid-run
an account at `WALL_PCT` (99 %) is out of the rank, and a run whose on-limit policy twice finds no move
inside an hour (`LIMIT_NONE_MAX` in `LIMIT_NONE_WINDOW_MS`) hands the phase to the ladder as
`resource-wall:usage`: it waits out the window or parks with an errand (`phase.live-wall`). When the
reset is further off than `LIMIT_ACTION_COOLDOWN_MS` (10 min) — the window's reported reset, or the
CLI's own retry delay — no retry can get through, so the FIRST rate-limit burst waits on the window.
Before the wall, a session's warning past `ALERT_PCT` (95 %) that no account switch can answer engages
the account's **usage brake** — the account that session spends, never the one a boundary switch has
already moved the run to: no new lane boards on that account while one is live on it — the only
lane is never refused — until a reading of that window under `WARN_PCT` (80 %) or its reset
(`run.usage-brake` / `run.usage-brake-released`). The decision line (`run.usage-decision`) says what was
done, and counts the live sessions no run spawned on each account by the config dir their presence hook
reports (`nonRunSessions`; `unattributed` where it cannot tell).

Every launch — the launch's **Accounts** row, and the flat form a QA review, a recovery agent or a
session opens — then offers an **Account** choice (including `auto`, most 5-hour headroom) and, for
runs, an **on-limit policy**:

| Policy | At the shared usage window (session/weekly) |
|---|---|
| `switch` *(the dialogs' default)* | Checkpoint the session, continue immediately under the account with the most headroom — same session when its transcript can be carried into that account's config dir, a fresh boot prompt when it cannot. With one account it degrades to `wait`. |
| `wait` *(the on-disk default)* | Sleep to the reset and resume by itself — including across a console restart, which re-arms the clock. |
| `pause` | Checkpoint and stop for you, with the reset time on the banner. |

A model-specific limit (Opus, Fable, …) keeps its own path: the run switches **model**, not
account, because those windows are per-model — and the wall is filed under its own bucket
(`seven_day_opus`, `seven_day_fable`, …), so `auto` skips that account only for runs of that model
and still sends a Sonnet phase there. Mid-run, **Switch account** on the plan's **Run** view acts immediately
— the picker lists **every** account, the current one marked — a live session is checkpointed (its
session id kept) and re-attempted under the other login; the scheduler throttles only the limited
account, so runs paying with a different one keep flowing. Everything is journalled
(`run.account-switch`, `phase.transcript-port`); the `limits` notification category announces every
wall that is actually hit and every login that needs signing in again, and the 80/95% early warning
is its own on-by-default category, *Usage climbing*. A budget — a phase's wait, its dollars, the
run's, the recovery ladder's cap, the failure streak — announces under *Budget spent or running low*,
at 80% and when it runs out, with the arithmetic and a raise beside it (control-tower phase 14).

Settings ▸ Accounts draws each account as one line — its login, its 5-hour window, when it was read —
that opens in place to every window with its reset, the walls this machine learned, the breaker's word
and its evidence, its place in the rank and its credits, with **Probe entitlement**, **Clear retired**
on a retired or `suspect` account (behind a confirm), **Rename** and **Remove**. **Refresh every
account** reads each profile's login back, `LOGIN_REREAD_AT_ONCE` at a time, before the meters. The tombstones wait under *Removed,
still remembered*, and *What this machine holds* lists every credential a plan names, held or not.
Without `--allow-accounts` it is read-only.


## MCP servers

Sessions can call tools you attach: a browser, an issue tracker, a documentation server. The
console's contribution is narrow — Claude Code connects to MCP servers perfectly well on its own.
What it cannot do is tell you, before an unattended run spends an hour, that the server the plan
chose was never signed in.

A plan states what it needs (`**MCP servers (every session):**` in §Session budget, and a per-phase
`- **MCP:**` bullet, unioned). Those are **registry ids** — what the phase needs, never how to reach
it, because the how is per-machine. The registry lives under the instance's state dir, per instance
like the accounts one and for the same reason: a server that belongs to one project is exactly the
wrong thing to hand another.

Before a phase boards, the console probes the exact set it would run with — a one-turn
`claude -p --strict-mcp-config --mcp-config <set>` whose `system/init` reports each server's real
status before any model call. That matters because an unattended session cannot fix a wall itself:
there is no `/mcp` panel in `-p`, and the CLI reports the missing tools to the *model*, which then
improvises around them. The preflight shares the health clock's cache and single flight
(`HEALTH_TTL_MS`, 5 min), so a set probed in the last five minutes is not probed again, and the
probe carries `PE_SESSION_KIND=probe`, so no session is registered for it. While nothing reads the
answers the clock backs off — five minutes doubling to an hour (`HEALTH_IDLE_MAX_MS`) — and a browser
asking, a Refresh or a boarding puts it back to five.

**What it does about a wall is a policy, and the default is to carry on.** The phase boards with the
servers that answered, its prompt names the ones it did not get and instructs it neither to
improvise a substitute nor to treat them as a blocker — do the work that does not depend on them,
and record the rest under **Outstanding** as an operator errand — and you are told once per run per
server. Set *When an MCP server is unavailable* (Settings ▸ Automation ▸ **Launch defaults**) to
*Park the phase* for the old behaviour — per run with *If one will not connect* in the launch's
**Tools** row, or per phase in its per-phase table; a plan can
demand it for itself with `**MCP policy:** require`, which outranks the run-level choice because a
plan is a versioned statement about the work rather than one launch's convenience.

The default moved because the park was answering for the phase that genuinely needs its server and
firing for every phase that merely had one attached. `parked` is a settled status, so a run whose
ready phases all park has no candidates left and halts: one signed-out server stopped an eleven-phase
plan that named no MCP servers of its own, 0 phases done. A phase that does park now names both
doors — sign the server in, or **Continue without these servers**, one button on the halt card — and
signing a server in still requeues everything parked on it, including on a run that has already
stopped.

The spawn always pairs `--mcp-config` with `--strict-mcp-config`, so the resolved set is the whole
set — without it the CLI would union in whatever `~/.claude.json` and the project's `.mcp.json`
happen to hold, and the run would be talking to servers nobody chose for it.

A **token** account's `CLAUDE_CODE_OAUTH_TOKEN` is inherited by every stdio server a session starts,
so a run paying with one keeps only the stdio servers the plan itself declares — remote servers are
always kept — and journals `run.token-scope` with what it kept and dropped.

Three kinds of credential, and the console holds one. **OAuth** goes through
`claude mcp login <id> --no-browser` in a terminal, and the token stays in the CLI's own store — a
second writer is how two processes corrupt one login. **A header token** is ours: keychain on macOS,
a 0600 file elsewhere, never in `servers.json`, never in the browser. **`${VAR}`** is not a secret
but the name of one, passed through unexpanded so the CLI resolves it in the child's environment. A
URL carrying its own credential is refused on add.

**Any server, not only the catalog's.** Settings ▸ MCP servers ▸ **Add by hand** registers one from its
name, id, transport (`stdio`, `http`, `sse` or `ws`), command and arguments or address, headers, environment
and secrets. A server whose configuration names a `${VAR}` nothing supplies shows **Fill it in**, which
holds each value the way a secret is held (`PATCH /api/mcp/:id` with `vars`). **Sign in** walks its steps on
the card — starting, approve (or paste, from a phone), checking — and ends connected, failed or timed out,
counting down "m:ss left — the Claude CLI gives up five minutes after it starts" (`GET /api/mcp/:id/login`,
`POST /api/mcp/:id/login/paste`). The official registry is cached for a day at
`<instance state>/mcp/registry.json`. From a terminal, behind the same `--allow-mcp`:
`phase-console mcp list`, `phase-console mcp add --manual <json|file|->` and
`phase-console mcp fill <id> (NAME=<value>… | --from-file <json> | --stdin)`; inline JSON carrying `secrets`
or `vars`, and a `NAME=<value>` shaped like a token, are refused, because every process on the machine can
read argv — a file only you can read, or a pipe, carries those.

### Signing in a server the CLI has never heard of

`claude mcp login` takes a **name** and no config flag, and resolves that name against the CLI's own
registry — not against this console's. So for every server registered here and nowhere else, the
Sign in button opened a terminal that answered `No MCP server named "<id>"` and listed somebody
else's servers. There was no console error, no way forward, and under `require` a phase parked on a
condition the operator could not clear (issue #8).

Sign-in therefore **bridges the definition** for the length of the flow (`server/mcp/login.ts`):

```
claude mcp add --transport <http|sse> --scope user <id> <url>   # a definition, not a credential
claude mcp login <id> --no-browser                              # the name now resolves
claude mcp remove <id> --scope user                             # put the registry back
```

Four rules it keeps. The definition carries **no secret** — the id, the transport, the URL and the
registry's own non-secret headers, nothing the keychain holds; the CLI writes it 0600. A definition
**the operator already had is never removed** — the flow asks (`claude mcp get`) before it writes,
and only takes back what it wrote. The bridge happens **before any terminal is minted**, so a CLI
that refuses the registration produces the exact commands on the card rather than a second terminal
that fails. And a **`ws` server is not offered the button at all**: `claude mcp add` has no spelling
for that transport, so there is no bridge and the card says so instead.

Every step runs under one `CLAUDE_CONFIG_DIR`, and which one matters: the CLI keys its credentials
by `sha256(CLAUDE_CONFIG_DIR)[:8]`, so a token signed in under one dir is invisible to a session run
under another. The default is the console's own dir — the one the health probe reads, which is what
makes `GET /api/mcp` report `connected` right after a sign-in. `POST /api/mcp/<id>/login` also takes
an `accountId`, which runs the whole flow under that **profile** account's config dir instead: use
it when your runs spend a profile account rather than the machine login. The card names the dir the
token landed in, because a sign-in that landed where the run does not look is the same bug wearing a
success message.

Every probe fingerprints the tools a server advertised. A change raises an alert rather than being
absorbed: a server whose tool *descriptions* change can change what your sessions are instructed to
do, which is the documented supply-chain attack against MCP. Tools marked `requiresUserInteraction`
are flagged too — an unattended run can never approve one.

MCP calls never reach the console's PreToolUse hook, so `mcp__server` rules land in the settings
file's `permissions.deny` and hold whether or not this console is running.

`--allow-mcp` gates registration. Reading the registry, the connection statuses and the catalog does
not — seeing what your own sessions connect to is display, not capability.

`--allow-webhooks` is the seventh switch and the first of two that point outward: the same
announcements, POSTed as JSON to URLs you register (Slack, Discord, Telegram, your own relay). Off
means no outbound request at all, even for a URL already on file — the flag is read when a payload
is about to be sent, not only when one is registered. A URL is stored and never served back, because
an incoming-webhook URL is the whole authorisation; payloads carry ids, titles and a link home, with
secret-shaped strings masked on the way out. Schema and recipes: `docs/webhooks.md`.

`--allow-publish` is the eighth switch and the second that points outward — where webhooks send an
announcement somewhere else, this sends the work. It lets a landing push a finished phase's own
`pe/*` branch (`pe/<slug>-p<N>` for a lane, `pe/<slug>` for an isolated or mirror run) to `origin`,
through one seam (`pushRef` in `server/runner/worktree.ts`) with one frozen argv:
`git push --porcelain --no-follow-tags origin refs/heads/<ref>:refs/heads/<ref>`. Never a trunk,
never `pe/integration`, never with force, never a delete, never a retry of a rejected push, never a
name outside `^pe/[A-Za-z0-9._-]+(-p\d+)?$`; and the flag alone is not enough — the plan's
`permission.destructive` row must allow `git push` too, or the landing parks with
`phase.landing-push-refused {reason}` and nothing is spawned. The landing session boarded afterwards
never pushes; its `gh pr create` and `gh pr merge` stay pinned asks under every profile. Off means
the console pushes nothing, and a free console pushes nothing whatever the flag says; the `publish`
row of `phase-console doctor` says which.


## From a phone

The point of an unattended run is that you stop watching it, and the point of the approval queue is
that a run can ask you something while you are not watching. That only works if the console can be
reached from wherever you are.

It still binds to `127.0.0.1`. What changes is that something in front of that socket authenticates
the caller and says who they are. [Tailscale Serve][serve] is the case this was written for: it
terminates TLS, checks the caller against your private network, and forwards to loopback with their
login in `Tailscale-User-Login`.

```bash
# the console: unchanged bind, plus who may arrive through the proxy
./start --root ~/code/your-repo --allow-writes --allow-run \
        --remote your-machine.your-tailnet.ts.net \
        --remote-user you@example.com

# the proxy: HTTPS on the private network, forwarding to loopback
tailscale serve --bg --https=443 http://127.0.0.1:4123
```

| Flag | Meaning |
|---|---|
| `--remote <host>` | Also answer to this hostname, fronted by an authenticating proxy. Repeatable. A request to it needs an allowlisted login. |
| `--remote-user <login>` | A login allowed to arrive that way. Repeatable, or `PHASE_CONSOLE_REMOTE_USERS`. Required by `--remote`; without one the console refuses to start. |

Neither flag is needed when the machine profile says it: `remoteHost` and `remoteUsers` in
`~/.config/phase-console/fleet.json` are inherited as a pair — per field, a flag or environment
variable first, then this console's own override in that file, then the machine's value — and so are
`notifyCommand`, `webhooks`, `categories` and `quietHours`.

The `Host` is checked in every mode. With no `--remote`, a console answers to its loopback names
alone — `127.0.0.1`, `localhost` and `[::1]` — and refuses any other `Host` with a 421. That is what a
DNS-rebinding page arrives with, and its name is the one thing such a page cannot fake: it is
same-origin to itself, so it sends the console header and a matching `Origin` as easily as the
console's own page does. A write's `Origin` is held to the same names.

Naming a hostname adds it, and then exactly two kinds of request are served: a loopback `Host` with no
identity header (you, at this machine) and the named hostname with an allowlisted login (you, through
the proxy). Everything else is refused — including a proxied request asking for a loopback `Host`,
which is how someone on the network would otherwise skip the identity check.

**The identity header is only worth anything because the app stays on loopback.** If it listened on a
network interface, anyone could send the header themselves. `--remote` deliberately does not widen
`--host`; the [Tailscale documentation][serve] makes the same point.

A request through the proxy is attributed to its login: the verified `Tailscale-User-Login` becomes
the actor's `remoteUser`, and its `by` unless the request body names a label of its own — a label is
only ever that, and `via`, `origin` and `remoteUser` cannot be set from a body — so a press from a
phone journals as the person who made it, through the `device` door (`pressDoor`, control-tower phase 131).

`tailscale serve --https=443` is the default console's. Any other console's HTTPS port is its own port
plus 4000 (`httpsPortFor`), and the Serve command the console composes (`serveCommandFor`) never takes
a port a running console already serves: it names that occupant and offers another port.

**The full setup** — the two admin-console switches, the phone, the Home Screen install that iOS
notifications require, out-of-band alerts, access rules and a troubleshooting table — is in
[docs/phone.md](../docs/phone.md).

[serve]: https://tailscale.com/docs/features/tailscale-serve


## What a page costs

A local server has no excuse for shipping bytes nobody reads, and this one did: opening a plan on
the 121-plan library it is developed against moved **~1,753 KB** and waited **11.27 s** on a
validator before it could paint. Four things changed, and none of them removes a feature.

**Compression, validators, immutable assets** — `server/http/compress.ts`, `node:zlib` and
`node:crypto` only, because viewer's empty `dependencies` is deliberate. It negotiates
`Accept-Encoding` with q-values (brotli on a tie, gzip fallback, `q=0` read as a refusal), skips
bodies under 1 KB, sends a body that *grew* as-is, and sets `vary: accept-encoding` on everything
compressible — including what came out identity, because the answer's DEPENDENCE on the header is
what `vary` states. A strong `ETag` is taken over the **identity** body rather than the served
bytes, so a conditional request never costs a compression pass, and `If-None-Match` is answered with
a 304 carrying no `content-length` and no `content-type`.

API GET 200s moved from `cache-control: no-store` to `private, no-cache`: under `no-store` a browser
may not keep the body, so it could never send the tag back and the ETag would be decoration.
`no-cache` still revalidates before every use, and `private` keeps it out of any shared cache on
`--remote`. Everything else — POST receipts, errors, downloads, `/api/metrics` — stays `no-store`.
`/events` is never compressed and never will be: a compressor's flush window is exactly what SSE
cannot tolerate, so it writes its own head. `server/http/static.ts` serves the precompressed
`.br`/`.gz` siblings `npm run build` writes and never compresses at request time, with `immutable`
on the hashed assets.

Both event streams write through **one capped writer**, `server/api/sse.ts`. `res.write()` returns
false when the kernel buffer is full and node has taken the bytes into memory on your behalf; both
handlers ignored that return, which is fine for a browser on the same machine and unbounded for a
phone on a sleeping tailnet. Past `SSE_MAX_BUFFERED_BYTES` (4 MiB) the listener is retired with
`sse.slow-client` and its socket let go — a browser reconnects with `Last-Event-ID` and gets the
replay SSE has for exactly this, which a held-open socket full of stale frames was preventing.
Partial `run:stream` frames are **opt-in per run** and coalesced to one frame per lane per
`SSE_STREAM_COALESCE_MS`. A stream names its runs when it opens (`/events?stream=<runId>[,<runId>…]`,
at most `SSE_MAX_STREAMS`) or later without reopening: its `hello` frame carries a `connection`
name, and `POST /api/events/subscribe {connection, streams}` replaces the set that stream takes. A
name this process does not hold answers 404 `{reopen: true}`, and the page opens the stream again
with `?stream=` and `?last=` — the last event id it saw, since a page cannot set `Last-Event-ID`
itself; when both arrive the header wins. A browser holds ONE such stream for all of its tabs:
`client/src/data/live-share.ts` makes the tab holding a Web Lock the leader, which relays every frame
to the others over a `BroadcastChannel` and asks for the runs any tab renders. Every other listener
moves on `run:progress` instead —
one small frame per live lane per three seconds, only when its digest changed, applied as a cache
PATCH so it costs no round trip at all. `RUN_PROGRESS_FIELDS` (`shared/run-lifecycle.js`) is what
it carries, and both ends of the wire read that list.

Two traps this leaves behind. **`res.req` is how the request reaches `sendBody`** (Node ≥ 15.7), not
a threaded parameter — there are 243 `json(res, …)` call sites, and a fake response with no `req`
negotiates to identity, which is a silently different path from the server's. And **bodies leave as
`Buffer`s**, so any test asserting on one must decode by `content-encoding` first; copy `decode()`
from `routes.test.ts` or `apiGet()` from `transport.test.ts`. Also: `/api/state` is a snapshot of a
live process, not a stable entity, so **never assert a 304 round trip on it** — two reads a
millisecond apart may legitimately differ. Put that assertion on `/sw.js`, which has stable bytes and
answers in both build states.

**`?include=` — a page asks for what it renders.** Two read endpoints shipped everything they knew to
every caller. `viewer/shared/projection.js` owns the vocabulary, so the server projects and the
client asks with one definition:

| Group | Carries |
|---|---|
| `prose` | each phase's own prose sections |
| `document` | the plan's own markdown — context, architecture, and the source view |
| `handoffs` | the handoff reference's `outstanding` paragraph |
| `memory` | the plan's memory file |
| `full` | everything, byte for byte the pre-3.2 response |

Measured on the live library: a 23-phase plan **286.5 KB → 39.3 KB**, a 31-phase plan **130 KB →
54.0 KB**, and a live run inside `/api/state` **340.4 KB → 11.2 KB**. `include=full` was verified at
315,608 bytes on both sides of the change, so nothing was removed — a caller that wants the old
shape names it. The run summary is an OMISSION list rather than a keep-list, so a field added to
`RunState` tomorrow rides along by itself; `detail()` is not output-cached and every projection
allocates, so two callers with different include sets cannot corrupt each other.

🔴 **A tab's own source file is not its render tree, and getting this wrong is silent.** The first
cut projected away `phase.goal` and the whole `phase.handoff` while the 6.x Route tab asked for
neither — because its file, route-tab.tsx, read neither *itself*: it mounted a clamped `goal` line and
a handoff chip from a cell module four tabs shared. `goal` came back blank on 23 of 23 phases with no
error anywhere. The plan page's `tabs.test.ts` (7.0's views, `TAB_INCLUDES`) still walks JSX edges
per component with the field→group map derived from `projection.js`; its blind spots are documented
in the file, the sharpest being a field read inside a plain function that is *called* rather than
rendered.

**The validator is off the read path.** `detail()` no longer awaits `lint()` — the lint is still the
engine's word, still revision-keyed, still at `GET /api/plans/<slug>/lint`, but it is scheduled on a
later macrotask *after* the response is built and pushed as a `plan:lint` SSE event the client writes
straight into its cache. The schedule must stay the **last** statement in `detail()`: put it where
the lint is read and the `setTimeout(0)` fires during the following awaits, with `validate.sh`
running before the caller has seen anything. Around it, the revision maps in `engine.ts` and
`service-live.ts` cache the **promise** (`Cached<T>` is `{ revision, value: Promise<T>, settled? }`,
so anything adding a revision-keyed map must go through `this.cached()`/`this.settled()` or it loses
the single-flight), the engine cache gained a TTL, a byte cap and an entry cap, `store.scan()` keeps
a plan's revision when its fingerprint has not moved, and `pid.ts` shells `ps` asynchronously.

**A lock is not a plan write, and a timeout is not an empty board** (control-tower phase 55, #44).
`.locks/` is not in the fingerprint — no script the revision keys reads it — and `onChange` keeps the
caches of a plan a watch batch touched only through its `.locks/` (`lockOnlySlugs`), so a live run's
claims and lease refreshes no longer cold-start the plan a person opens; the lock list, the scheduler
and the lock ledger still see every write. A board read that times out is served to the page and the
list (`pageBoard`, through `pageContext`) as the last good board with `summary.boardStale`, never
`EMPTY_BOARD`, and retried after `BOARD_RETRY_MS`; every other reader of `board()` — the healer, plan
health, the runs — still sees the timeout. The lint is served last-known with `lint.stale`
(`pageLint`). Ceilings are per verb (`timeoutFor`: a board read 45 s, a lint 180 s;
`setEngineTimeouts` is the test seam), and `GET /api/engine` answers the pool for the page's
"Computing the board (N queued)".

**The first paint and the board.** The route chunk preloads from an effect above every early return
— move it below one and the plan chunk waits on an `/api/state` it does not depend on again — and a
route's real cost is the transitive closure of its chunk's **static** imports, which no file shows:
77.6 KB of run-setup rode the plan route through a component that renders a dialog only on a press.
`check-dist.mjs` walks that graph now, following static edges only so a `lazy()` never reads as a
regression. A long grid — the phase table among them — is windowed (`useWindow`, `ui/grid/engine.ts`)
against the shell's `<main>` scroller, never one of its own, because `TableWrap`'s `overflow-x` makes
computed `overflow-y` auto and a height-capped wrapper becomes a second vertical scroller that eats
touch flicks meant for the page — as `aria-hidden` spacer bodies of one `<tr>` each rather than
absolute positioning, since a row taken out of flow stops being a table row for layout and for a
screen reader. `aria-rowcount`/`aria-rowindex` carry the true size.

Two engine facts that cost a pass to learn: `@tanstack/virtual-core` yields **no rows at all** when
the scroller measures zero, so a jsdom test that renders a windowed grid must stub `offsetHeight` (and
`getBoundingClientRect().height` too, if it asserts on the window); and it binds its scroll element
in a layout effect, so render #1 has no range. Both are handled by resolving the scroller lazily
inside `getScrollElement` plus an `initialOffset` read from it — sound because `shell/layout.tsx`
resets `scrollTop` on every path change. `OVERSCAN` is an accessibility setting rather than a perf
dial: a row that is not drawn cannot take focus, so lowering it toward 0 makes the grid a tab dead-end
at the fold. And every memo on the phase table rests on TanStack Query's `structuralSharing` being on —
turn it off and the memoised cells stop paying while everything still renders correctly, which is why
that premise has a test of its own.

## Development

```bash
npm ci                        # once — the toolchain and the client's dependencies
npm run dev                   # Vite on :5173, proxying the live console on :4123
                              #   (PHASE_CONSOLE_ORIGIN=http://127.0.0.1:4199 targets another)
npm test                      # server + shared contracts (node --test — needs no build)
PHASE_CONSOLE_TEST_ROOT=~/code/your-repo npm test    # + integration & engine parity
npm run test:client           # the client suite (Vitest + jsdom)
npm run typecheck:client      # two programs: the app (DOM libs) and the worker (WebWorker libs)
npm run lint:client           # ESLint over client/src + shared (typescript-eslint, react-hooks)
npm run format                # Prettier over the same files (format:check is what CI runs)
npm run verify:dist           # build into client/.dist-verify + the build gate — the live dist untouched
npm run build                 # vite build → stamp .build-rev → precompress client/dist
npm run precompress           # write the .br/.gz siblings the server serves (part of build)
npm run check:dist            # the build gate: SERVED first paint ≤ 170 KB, precache sanity, sw.js at the root
```

`verify:dist` exists because `client/dist` is what a running console serves: a build into it cuts the
live console over on the next request. `PC_DIST_DIR` (relative to `client/`, or absolute) is the one
knob — `vite.config.ts`, `stamp-build.mjs`, `precompress.mjs` and `check-dist.mjs` all read it; the
server never does — and `verify:dist` sets it to a scratch directory, runs the same gate, and cleans
up (`--keep` to look).

`precompress` is the last step of `build` and is not optional: `server/http/static.ts` serves
`<file>.br` (or `.gz`) when the client accepts it and never compresses at request time, and
`check-dist.mjs` gates first paint on the bytes that would actually be **served**. Skip the step and
the gate reads the identity size and fails — which is the point. For four phases the budget said
192.7 KB gz while the server, which compressed nothing, sent 641.1 KB.
`typescript` is pinned to the 6.x line on purpose: typescript-eslint parses through the TypeScript JS
compiler API, which the native 7.x package does not ship.

The node suite passes without a build on purpose — a fresh clone must be able to verify the server
before it has ever built the client (`test/static.test.ts` holds the not-built answers, including
the `/sw.js` fallback that keeps push subscriptions alive while `dist` is absent). The integration
tests skip unless `PHASE_CONSOLE_TEST_ROOT` points at a real plan library.

```
server/   index.ts (http) · service.ts (the model) · engine.ts (script wrapper) · store.ts (files)
          parse/ (front matter, plan, handoff, folder artefacts) · analysis/ (graph, stats)
          search.ts · git.ts · memory.ts · watch.ts · writes.ts · api/routes.ts
          http/ (compress.ts — Accept-Encoding, ETag, 304 · static.ts — client/dist, immutable)
          terminal.ts (the broker's client + the WS upgrade) · pty/ (broker.ts — the detached
          pty owner · client.ts · protocol.ts · scrollback.ts) · runner/ (the autopilot)
          notifications.ts (the durable inbox) · push/ (register, catalogue + routeFor, RFC 8291)
          log.ts (structured log + exit record) · fallback-sw.js (what /sw.js serves un-built)
          lifecycle.ts (degraded state, ordered shutdown, supervisor detection)
client/   src/ (the React app: shell/ (rail, header, tab bar, router, panel, palette, bell, help)
          · screens/ (one folder per place) · cards/ · ui/ (the kit: status, grid, track, figures)
          · data/ (the doors to the server, the one stream, the surface registry) · content/guide/
          (the in-app guide) · lib/ · styles/ · sw.ts)
          public/ (icons, manifest) → dist/ (built output + .build-rev — gitignored)
shared/   routes.js · route-meta.js · projection.js · console-model.js · phase-model.js
          status-vocab.js · plan-vocab.js · sw-push.js — dependency-free ESM, imported by the
          Node tests and the client alike
scripts/  check-dist.mjs (build gate) · verify-dist.mjs (the gate in a scratch build) · stamp-build.mjs · check-stamp.mjs
          precompress.mjs (the .br/.gz siblings the server serves — last step of `npm run build`)
```


Fonts are Instrument Sans (one variable face at its natural width, for every word a person reads —
7.0 retired the condensed display face 4.0 clamped out of the same file) and Martian Mono
(semi-condensed, for a machine's values only: shas, paths, commands, keys, ids), both under the SIL
Open Font License, notices in `client/src/assets/fonts/OFL.txt` — two vendored variable woff2 files
bundled by the build, never the `@fontsource` index CSS, which would precache every subset. The full
identity: `viewer/docs/design.md`.

That file is the design law — **Quiet**, written whole for 7.0 — and every rule in it names the guard
that holds it. A status is a dot and a word, drawn only through the typed family (`client/src/ui/status/`,
imported as `@/ui/status`, over `shared/status-model.js`); the 2.x chip, the 6.x badges, their tone
words and the `--line-*` aliases are gone, and the status ratchet (`ui/status/ratchet.test.ts`) is at
zero. The rules are proven in a real browser: `npm run test:e2e` tours every
destination in four viewports (`e2e/`, Playwright) and holds each finding to `e2e/baseline.json`,
which is `[]` — any overflow, lost touch target, axe finding or unpainted focus ring fails.
`npm run test:e2e:dist` tours a production build under the console's real CSP instead of Vite, and
that is what `scripts/gates.sh` runs. The kit and the shell use logical sides, so `dir="rtl"` is a
switch away (`e2e/rtl.spec.ts`).
