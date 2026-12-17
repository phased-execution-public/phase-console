/**
 * The build gate, driven against synthetic builds.
 *
 * `check-dist.mjs` is the only thing standing between a green `npm run build`
 * and a shipped regression in the one artifact nobody reads: `client/dist`. Its
 * header says every assertion in it is something that actually went wrong once
 * — a worker that stopped handling push and silently unsubscribed two devices,
 * 89 KB of terminal emulator folded into a precached destination chunk, a first
 * paint that drifted 211 → 220 KB while a printed line went unread.
 *
 * But the gate itself has never been tested. It has only ever been run against
 * the real build, where it passes — so an assertion that quietly stopped
 * asserting (a regex that no longer matches anything, a check that reads an
 * empty list as success) would look exactly like a healthy gate.
 *
 * So: build a minimal dist that PASSES, then break one thing at a time and
 * assert the gate fails, and fails naming that thing. Each case below is a
 * failure mode from the header.
 */

// First, before any test reports: every one of this file's tests reaches the
// runner under `--test-force-exit`, run by the suite or by a line of its own (#666).
import './flush-stdout.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VIEWER = fileURLToPath(new URL('..', import.meta.url));
const GATE = join(VIEWER, 'scripts', 'check-dist.mjs');

type Dist = {
  /** Chunk basename → contents, written under `assets/`. */
  assets: Record<string, string | Buffer>;
  html: { preload: string[]; entry: string; extraHead: string };
  sw: { precache: string[]; push: boolean } | null;
  buildRev: boolean;
  manifest: boolean;
};

/** A build that satisfies every check — the baseline each case mutates. */
function baseline(): Dist {
  return withRepoChunk({
    assets: {
      // The entry reaches the command palette (cmdk, quiet-console phase 3) by
      // a DYNAMIC import only — the shape `App.tsx`'s `lazy()` builds.
      'index-aaaa.js':
        'navigator.serviceWorker.register("/sw.js");\nexport const palette = () => import("./palette-yyyy.js");\n',
      // The palette's own chunk, found by the attribute cmdk renders on its root.
      'palette-yyyy.js': 'export const Root = { "cmdk-root": "" };\n',
      // The owner key's ceremony (control-tower phase 148, `data/owner.ts`): a
      // chunk of its own, found by the one route only the ceremony asks.
      'owner-oooo.js': 'export const begin = () => fetch("/api/owner/assert/begin");\n',
      'sessions-bbbb.js': 'export const Sessions = 1;\n',
      'settings-cccc.js': 'export const Settings = 1;\n',
      'insights-dddd.js': 'export const Insights = 1;\n',
      // Your turn (control-tower phase 137): the page's own lazy chunk, found by
      // the attribute only it writes.
      'turn-zzzz.js': 'export const Turn = { "data-turn-page": "" };\n',
      // Settings ▸ Accounts (one-pool phase 9): the section body the Settings
      // chunk reaches through `lazy()`, found by the id only it writes — a chunk
      // of its own, never `settings-*`, never the entry.
      'accounts-iiii.js': 'export const AccountsSection = { everything: "settings-accounts" };\n',
      // Phase 4's two. A destination chunk missing from the precache is a page
      // absent from the offline shell, so the gate names each one — which means
      // the baseline has to carry each one too.
      // Logs (quiet-console phase 20): the place names its section nav, and its
      // hooks (`data/logs.ts`) are a second `logs-*` the gate must not mistake for it.
      'logs-nnnn.js': 'export const Logs = { nav: "Logs sections" };\n',
      'logs-aaaa.js': 'export const useDebugIndex = 1;\n',
      // The two destinations whose names first paint shares (`data/runs.ts`, `data/plans.ts`).
      'runs-bbbb.js': 'export const Runs = 1;\n',
      'plans-cccc.js': 'export const Plans = 1;\n',
      'mcp-eeee.js': 'export const Mcp = 1;\n',
      'permissions-ffff.js': 'export const Permissions = 1;\n',
      // The emulator, in the chunk the worker's globIgnores exclude by name.
      'pane-gggg.js': 'import { Terminal } from "xterm";\nexport { Terminal };\n',
      // The plan route, and one chunk it legitimately imports. The check walks
      // this graph looking for `run-setup-*`; a baseline with no `plan-*` at
      // all could not tell a clean graph from a missing one.
      'plan-jjjj.js': 'import { x } from "./phase-groups-kkkk.js";\nexport const Plan = x;\n',
      'phase-groups-kkkk.js': 'export const x = 1;\n',
      // The route map, its own chunk: the Phases view's map reading loads it with `lazy()`.
      'map-view-mmmm.js': 'export const MapView = 1;\n',
      // A chunk that shares the plan route's prefix and is not it (`shared/plan-vocab.js`).
      'plan-vocab-aaaa.js': 'export const PLAN_WORDS = 1;\n',
      // The table engine (control-tower phase 18): TanStack Table's row model,
      // reached from the grid's chunk by a DYNAMIC import only, marked by an
      // option name only the library spells.
      'data-table-tttt.js': 'export const load = () => import("./engine-uuuu.js");\n',
      'engine-uuuu.js': 'export const options = { maxLeafRowFilterDepth: 100 };\n',
      // The figures (control-tower phase 29): visx drawings behind
      // `ui/figures/lazy.tsx`, found by the attribute they spell.
      'lazy-ffff.js': 'export const load = () => [import("./bars-gggg.js"), import("./run-chart-hhhh.js")];\n',
      'bars-gggg.js': 'export const Bars = { "data-figure": "Bars" };\n',
      'run-chart-hhhh.js': 'export const RunCost = { "data-figure": "RunCost" };\n',
      // The status model's word tables (control-tower phase 16), in a page's
      // chunk — never the entry, never a preload.
      'status-vvvv.js': 'export const Rows = { cooling: ["Cooling", "thermometer-snowflake"] };\n',
    },
    html: { preload: [], entry: 'index-aaaa.js', extraHead: '' },
    sw: {
      precache: [
        'index.html',
        'sessions-bbbb.js',
        'settings-cccc.js',
        'insights-dddd.js',
        'repo-mmmm.js',
        'logs-nnnn.js',
        'runs-bbbb.js',
        'plans-cccc.js',
      ],
      push: true,
    },
    buildRev: true,
    manifest: true,
  });
}

// The free tree strips the Pro lines above, and with them the repo chunk that
// carried the dynamic import — so a free baseline puts a plain repo chunk back.
// In the Pro tree the key already exists and this is a no-op.
function withRepoChunk(dist: Dist): Dist {
  dist.assets['repo-mmmm.js'] ??= 'export const Repo = { nav: "Repo sections" };\n';
  return dist;
}

function render(dist: Dist, dir: string): void {
  mkdirSync(join(dir, 'assets'), { recursive: true });
  for (const [name, body] of Object.entries(dist.assets)) {
    writeFileSync(join(dir, 'assets', name), body);
  }
  const head = [
    '<link rel="manifest" href="/manifest.webmanifest">',
    ...dist.html.preload.map((n) => `<link rel="modulepreload" href="/assets/${n}">`),
    dist.html.extraHead,
  ].filter(Boolean).join('\n    ');
  writeFileSync(join(dir, 'index.html'),
    `<!doctype html>\n<html lang="en">\n  <head>\n    ${head}\n`
    + `    <script type="module" crossorigin src="/assets/${dist.html.entry}"></script>\n`
    + '  </head>\n  <body><div id="root"></div></body>\n</html>\n');
  if (dist.manifest) writeFileSync(join(dir, 'manifest.webmanifest'), '{"name":"Phase Console"}\n');
  if (dist.sw) {
    const listener = dist.sw.push ? 'self.addEventListener("push", (e) => e.waitUntil(0));\n' : '';
    writeFileSync(join(dir, 'sw.js'),
      `${listener}const precache = ${JSON.stringify(dist.sw.precache)};\n`);
  }
  if (dist.buildRev) writeFileSync(join(dir, '.build-rev'), 'abc1234\n');
}

/** Run the gate against a synthetic dist; never throws on a non-zero exit. */
function runGate(dist: Dist): { ok: boolean; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'check-dist-'));
  try {
    render(dist, dir);
    try {
      const out = execFileSync(process.execPath, [GATE], {
        cwd: VIEWER, encoding: 'utf8', env: { ...process.env, PC_DIST_DIR: dir },
      });
      return { ok: true, out };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string };
      return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The failing check lines, so a case asserts on its own failure not any failure. */
function failures(out: string): string[] {
  return out.split('\n').filter((line) => line.startsWith('✗'));
}

test('the baseline synthetic build passes every check', () => {
  // If this ever fails, the fixture is behind the gate — fix the fixture, not
  // the gate. It exists so the cases below mean "this ONE thing broke it".
  const { ok, out } = runGate(baseline());
  assert.ok(ok, `the baseline must pass, or no case below proves anything:\n${out}`);
  assert.match(out, /all \d+ checks passed/);
});

test('a missing service worker fails — subscriptions are bound to /sw.js', () => {
  const dist = baseline();
  dist.sw = null;
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('sw.js is at the ROOT')), out);
});

test('a worker that stopped handling push fails — the silent-unsubscribe shape', () => {
  const dist = baseline();
  dist.sw!.push = false;
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('still handles push')), out);
});

test('a RENAMED emulator chunk in the precache still fails — the rename-proof check', () => {
  // The regression that motivated it: adding one shared module renamed
  // `pane-*` → `ended-*`, matched no globIgnores entry, and put 346 KB of
  // xterm in the precache. Every name-pinned check would pass here.
  const dist = baseline();
  dist.assets['ended-hhhh.js'] = 'import { Terminal } from "xterm";\n';
  dist.sw!.precache.push('ended-hhhh.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('the precache excludes the emulator')), out);
});

/*
 * The plan route's chunk GRAPH, not its chunk.
 *
 * What went in was never visible from any one file: `groupRows` — ten lines —
 * was exported from the 888-line run table, and `LaunchDialog` (the whole
 * 77.6 KB run-setup surface) was a static import in two components the plan
 * page mounts, both of which render it only on a press. Nobody reading
 * `detail.tsx` would have seen either.
 */
test('run-setup reached from the plan chunk by a STATIC import fails', () => {
  const dist = baseline();
  dist.assets['run-setup-llll.js'] = 'export const Setup = 1;\n';
  dist.assets['plan-jjjj.js'] =
    'import { x } from "./phase-groups-kkkk.js";\nimport { Setup } from "./run-setup-llll.js";\nexport const Plan = x + Setup;\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('never statically pulls run-setup')), out);
  assert.match(out, /screens\/launch\/door/, 'the detail names the door to reach it through instead');
});

test('the route map reached from the plan chunk by a static import fails, and so does no map chunk at all', () => {
  const dist = baseline();
  dist.assets['plan-jjjj.js'] =
    'import { x } from "./phase-groups-kkkk.js";\nimport { MapView } from "./map-view-mmmm.js";\nexport const Plan = [x, MapView];\n';
  const pulled = runGate(dist);
  assert.equal(pulled.ok, false);
  assert.ok(failures(pulled.out).some((l) => l.includes('leaves the route map to its own chunk')), pulled.out);

  const folded = baseline();
  delete folded.assets['map-view-mmmm.js'];
  const missing = runGate(folded);
  assert.equal(missing.ok, false);
  assert.ok(failures(missing.out).some((l) => l.includes('the route map is its own chunk')), missing.out);
});

test('run-setup reached from the plan chunk INDIRECTLY fails too', () => {
  // The real shape: `detail` → `route-tab` → `health-panel` → `recovery-actions`
  // → `launch-dialog`. A one-hop check would have called that clean.
  const dist = baseline();
  dist.assets['run-setup-llll.js'] = 'export const Setup = 1;\n';
  dist.assets['phase-groups-kkkk.js'] = 'import "./run-setup-llll.js";\nexport const x = 1;\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('never statically pulls run-setup')), out);
});

/*
 * The same rule for the Repo destination's one heavy section.
 *
 * React Flow and d3-dag (~97 KiB gzipped, `test/fixtures/spikes/react-flow-bundle.md`)
 * ride behind the Landscape section, which `screens/repo/index.tsx` reaches
 * through `lazy()`. Three ways that stops being true, each
 * named: a static import folds the library into the precached repo chunk;
 * the landscape chunk itself gets precached (the worker's globIgnores name it);
 * the document preloads it. All three are rename-proof — they find whichever
 * chunk carries React Flow — because the pane check taught that a name is
 * exactly what a bundler is free to change.
 */
test('React Flow reached from the repo chunk by a STATIC import fails', () => {
  const dist = baseline();
  dist.assets['map-rrrr.js'] = 'export const Map = "react-flow__pane";\n';
  dist.assets['repo-mmmm.js'] =
    'import { Map } from "./map-rrrr.js";\nexport const Repo = { nav: "Repo sections", Map };\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('carries no React Flow')), out);
  assert.match(out, /screens\/repo\/index\.tsx/, 'the detail names where the lazy door is');
});

/*
 * Two chunks are named `repo-*` since 7.0 (quiet-console phase 17): the place
 * and its data hooks. The gate walks the one that names its section nav, so a
 * hooks chunk that happens to sort first cannot stand in for the route and
 * call it clean.
 */
test('the repo route is found by what it names, not by which `repo-*` chunk sorts first', () => {
  const dist = withRepoChunk(baseline());
  dist.assets['repo-aaaa.js'] = 'export const useRepoGraph = 1;\n';
  dist.assets['run-setup-llll.js'] = 'export const Setup = 1;\n';
  dist.assets['repo-mmmm.js'] =
    'import { Setup } from "./run-setup-llll.js";\nexport const Repo = { nav: "Repo sections", Setup };\n';
  const pulled = runGate(dist);
  assert.equal(pulled.ok, false);
  assert.ok(
    failures(pulled.out).some((l) => l.includes('repo route never statically pulls run-setup')),
    pulled.out,
  );

  // And a build whose only `repo-*` chunk is the hooks has no route chunk at all.
  const hooksOnly = withRepoChunk(baseline());
  delete hooksOnly.assets['repo-mmmm.js'];
  hooksOnly.assets['repo-aaaa.js'] = 'export const useRepoGraph = 1;\n';
  const missing = runGate(hooksOnly);
  assert.equal(missing.ok, false);
  assert.ok(failures(missing.out).some((l) => l.includes('the repo route is its own chunk')), missing.out);
});

/*
 * The plan route's half of the same rule (control-tower phase 30).
 *
 * The route map stayed hand-rolled — the phase's spike measured React Flow
 * taking the page's scroll on a phone — so no map library may reach the plan
 * chunk's static graph, in either tree. A statically imported map chunk
 * carrying React Flow is the one shape that would put it there.
 */
test('a map library reached from the plan chunk by a STATIC import fails, in either tree', () => {
  const dist = baseline();
  dist.assets['map-rrrr.js'] = 'export const Map = "react-flow__pane";\n';
  dist.assets['plan-jjjj.js'] =
    'import { x } from "./phase-groups-kkkk.js";\nimport { Map } from "./map-rrrr.js";\nexport const Plan = [x, Map];\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(
    failures(out).some((l) => l.includes("the plan route's static graph carries no map library")),
    out,
  );
  assert.match(out, /screens\/plan\/map\/dag\.tsx/, 'the detail names the map the plan route draws');
});

test('a map library behind a dynamic import from the plan chunk passes', () => {
  const dist = baseline();
  dist.assets['map-rrrr.js'] = 'export const Map = "react-flow__pane";\n';
  dist.assets['plan-jjjj.js'] =
    'import { x } from "./phase-groups-kkkk.js";\nexport const Plan = x;\nexport const map = () => import("./map-rrrr.js");\n';
  const { out } = runGate(dist);
  assert.ok(failures(out).every((l) => !l.includes('carries no map library')), out);
});

test('a React Flow chunk in the precache fails, whatever it is called', () => {
  const dist = baseline();
  dist.assets['map-rrrr.js'] = 'export const Map = "react-flow__pane";\n';
  dist.sw!.precache.push('map-rrrr.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('the precache excludes React Flow')), out);
});

test('modulepreloading a React Flow chunk fails — fetched on first paint by everyone', () => {
  const dist = baseline();
  dist.assets['map-rrrr.js'] = 'export const Map = "react-flow__pane";\n';
  dist.html.preload.push('map-rrrr.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('never modulepreloads React Flow')), out);
});



test('run-setup reached by a DYNAMIC import is exactly what is wanted', () => {
  // The whole fix is a `lazy()`. A check that counted this edge would report
  // every correct answer as a regression.
  const dist = baseline();
  dist.assets['run-setup-llll.js'] = 'export const Setup = 1;\n';
  dist.assets['plan-jjjj.js'] =
    'import { x } from "./phase-groups-kkkk.js";\nexport const open = () => import("./run-setup-llll.js");\nexport const Plan = x;\n';
  const { ok, out } = runGate(dist);
  assert.ok(ok, out);
});

test('the plan route having no chunk of its own fails — nothing to walk is not clean', () => {
  const dist = baseline();
  delete dist.assets['plan-jjjj.js'];
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('the plan route is its own chunk')), out);
});

test('modulepreloading the emulator fails — the second way a lazy chunk stops being lazy', () => {
  const dist = baseline();
  dist.html.preload.push('pane-gggg.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('never modulepreloads the emulator')), out);
});

test('a SECOND chunk carrying the emulator fails — every terminal shares the one lazy door', () => {
  // control-tower phase 42: a human step's terminal sheet reaches the pane
  // through the same `import('@/screens/sessions/pane')` the sessions page
  // uses. A static import anywhere would put xterm in a second chunk.
  const dist = baseline();
  dist.assets['step-terminal-iiii.js'] = 'import { Terminal } from "xterm";\nexport const Sheet = 1;\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('the terminal emulator is in exactly one lazy chunk')), out);
});

test('an emulator folded into the Sessions destination chunk fails, and names the edit', () => {
  const dist = baseline();
  dist.assets['sessions-bbbb.js'] = 'import { Terminal } from "xterm";\nexport const Sessions = 1;\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('Sessions destination chunk carries no emulator')), out);
  assert.match(out, /lazy\(\(\) => import\('\.\/pane'\)\)/, 'the detail names the edit that did it');
});

test('an inline <script> fails — the served CSP has no hash and no nonce', () => {
  const dist = baseline();
  dist.html.extraHead = '<script>window.__BOOT__ = 1;</script>';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('no inline <script>')), out);
});

test('first paint over budget fails even when the ENTRY is comfortably under it', () => {
  // Exactly the shape the gate exists for: a chunk migrating out of the entry
  // into a preload costs a visitor the same and makes the entry check greener.
  // Random bytes so gzip cannot rescue it.
  const dist = baseline();
  dist.assets['big-iiii.js'] = randomBytes(260 * 1024);
  dist.html.preload.push('big-iiii.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  const failed = failures(out);
  assert.ok(failed.some((l) => l.includes('first paint is')), out);
  assert.ok(!failed.some((l) => l.includes('is under the budget')),
    'the ENTRY budget still passes — that is the whole point of the first-paint gate');
});

/*
 * The table engine (control-tower phase 18): TanStack Table behind the grid's
 * filters, groups and picks, ~17 KB gz that a page with a plain table never
 * needs. `ui/grid/grid.tsx` reaches it through `import()`;
 * found by CONTENT (an option name only the library spells), never by name.
 */
test('the table engine reached by a STATIC import fails, from any chunk', () => {
  const dist = baseline();
  dist.assets['plan-jjjj.js'] =
    'import { x } from "./phase-groups-kkkk.js";\nimport { options } from "./engine-uuuu.js";\nexport const Plan = [x, options];\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('no chunk imports the table engine statically')), out);
});

test('modulepreloading the table engine fails — first paint would carry it', () => {
  const dist = baseline();
  dist.html.preload.push('engine-uuuu.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('never modulepreloads the table engine')), out);
});

test('the table engine folded into the grid chunk fails — it must be a lazy chunk of its own', () => {
  const dist = baseline();
  delete dist.assets['engine-uuuu.js'];
  dist.assets['data-table-tttt.js'] = 'export const options = { maxLeafRowFilterDepth: 100 };\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('the table engine is its own lazy chunk')), out);
});

test('first paint over 170 KB fails, though under the 6.x 190 KB gate', () => {
  // 7.0 set the gate at 170 KB: the old client's preloaded kit barrel is gone,
  // and the room it freed is kept rather than spent. 180 KB would have passed
  // the 6.x gate and must not pass this one.
  const dist = baseline();
  dist.assets['big-iiii.js'] = randomBytes(180 * 1024);
  dist.html.preload.push('big-iiii.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('first paint is') && l.includes('of 170 KB')), out);
});

test('a dist with no .build-rev fails — the staleness warning reads it', () => {
  const dist = baseline();
  dist.buildRev = false;
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('.build-rev exists')), out);
});

test('an empty dist is refused before any check, with the command to fix it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-dist-empty-'));
  try {
    let out = '';
    let ok = true;
    try {
      execFileSync(process.execPath, [GATE], {
        cwd: VIEWER, encoding: 'utf8', env: { ...process.env, PC_DIST_DIR: dir },
      });
    } catch (error) {
      ok = false;
      const e = error as { stdout?: string; stderr?: string };
      out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    }
    assert.equal(ok, false);
    assert.match(out, /run `npm run build` first/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/*
 * The figures (control-tower phase 29): the four figures' drawings and the
 * run's cost strip, visx behind `ui/figures/lazy.tsx`, by the table
 * engine's three rules.
 */
test('a figure drawing reached by a STATIC import fails, from any chunk', () => {
  const dist = baseline();
  dist.assets['lazy-ffff.js'] = 'import { Bars } from "./bars-gggg.js";\nexport const load = () => Bars;\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('no chunk imports a figure drawing statically')), out);
});

test('modulepreloading a figure drawing fails — first paint would carry visx', () => {
  const dist = baseline();
  dist.html.preload.push('bars-gggg.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('never modulepreloads a figure drawing')), out);
});

test('a figure drawing folded into its importer fails — it must be a lazy chunk of its own', () => {
  const dist = baseline();
  delete dist.assets['bars-gggg.js'];
  dist.assets['lazy-ffff.js'] = 'export const Bars = { "data-figure": "Bars" };\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('the figures are lazy chunks of their own')), out);
});

/*
 * The status model (control-tower phase 16): the word tables and the 98-icon
 * map belong to the pages that draw the badge family. First paint draws four
 * note severities and takes them from modules of their own — found by the
 * cooling entitlement's icon name, which only the tables spell.
 */
test('the status word tables in a preloaded chunk fail — first paint would carry every vocabulary', () => {
  const dist = baseline();
  dist.assets['ui-wwww.js'] = 'export const Rows = { cooling: ["Cooling", "thermometer-snowflake"] };\n';
  dist.html.preload.push('ui-wwww.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('first paint carries none of the status word tables')), out);
});

test('the status word tables in the entry fail too', () => {
  const dist = baseline();
  dist.assets['index-aaaa.js'] += 'export const icons = ["thermometer-snowflake"];\n';
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('first paint carries none of the status word tables')), out);
});

test('no chunk spelling the tables fails — the guard would find nothing to guard', () => {
  const dist = baseline();
  delete dist.assets['status-vvvv.js'];
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('the status word tables are built')), out);
});

/*
 * The hover card (control-tower phase 19): the 6.2 strip's peek wrapped it
 * OUTSIDE the preloaded barrel, and the peek went with the strip in
 * quiet-console phase 11. Brought back through a first-paint file, it would be
 * in every visitor's first load. Found by the trigger's display name.
 */
test('the hover card in a preloaded chunk fails — first paint would carry the peek', () => {
  const dist = baseline();
  dist.assets['ui-wwww.js'] = 'export const Trigger = { displayName: "HoverCardTrigger" };\n';
  dist.html.preload.push('ui-wwww.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('first paint carries no hover card')), out);
});


/* ---- Settings ▸ Accounts (one-pool phase 9) ---- */

test('the accounts desk in a chunk of its own is exactly what is wanted', () => {
  const { ok, out } = runGate(baseline());
  assert.ok(ok, out);
  assert.match(out, /✓ the accounts desk is in a chunk of its own \(accounts-iiii\.js\)/);
});

test('the accounts desk folded into the Settings chunk or the entry fails, and so does no desk at all', () => {
  for (const into of ['settings-cccc.js', 'index-aaaa.js']) {
    const dist = baseline();
    dist.assets[into] += 'export const AccountsSection = { everything: "settings-accounts" };\n';
    delete dist.assets['accounts-iiii.js'];
    const { ok, out } = runGate(dist);
    assert.equal(ok, false, `the desk folded into ${into} passed`);
    assert.ok(failures(out).some((l) => l.includes('the accounts desk is in a chunk of its own')), out);
  }
  const none = baseline();
  delete none.assets['accounts-iiii.js'];
  const missing = runGate(none);
  assert.equal(missing.ok, false);
  assert.ok(failures(missing.out).some((l) => l.includes('the accounts desk is in a chunk of its own (none)')), missing.out);
});

test('Your turn is a lazy chunk of its own — found by data-turn-page, never first paint', () => {
  const { ok, out } = runGate(baseline());
  assert.ok(ok, out);
  assert.match(out, /✓ Your turn is in a chunk of its own \(turn-zzzz\.js\)/);
  assert.match(out, /✓ first paint's static graph carries no Your turn/);
  assert.match(out, /✓ the document never modulepreloads Your turn/);
});

test('Your turn folded into the entry fails, and so does no chunk carrying it at all', () => {
  const folded = baseline();
  folded.assets['index-aaaa.js'] += 'export const Turn = { "data-turn-page": "" };\n';
  const one = runGate(folded);
  assert.equal(one.ok, false);
  assert.ok(failures(one.out).some((l) => l.includes('Your turn is in a chunk of its own')), one.out);

  const gone = baseline();
  delete gone.assets['turn-zzzz.js'];
  const two = runGate(gone);
  assert.equal(two.ok, false);
  assert.ok(failures(two.out).some((l) => l.includes('Your turn is in a chunk of its own (none)')), two.out);
});

test('modulepreloading Your turn fails — every visitor would fetch it', () => {
  const dist = baseline();
  dist.html.preload.push('turn-zzzz.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('never modulepreloads Your turn')), out);
});

/*
 * The owner key's ceremony (control-tower phase 148): `data/owner.ts`, reached
 * by a dynamic import from the press that asks for it again. Found by the one
 * route only the ceremony asks.
 */
test('the owner key ceremony in a chunk of its own, unpreloaded, is exactly what is wanted', () => {
  const { ok, out } = runGate(baseline());
  assert.ok(ok, out);
  assert.match(out, /✓ the owner key's ceremony is built \(owner-oooo\.js\)/);
  assert.match(out, /✓ first paint's static graph carries no owner key ceremony/);
  assert.match(out, /✓ the document never modulepreloads the owner key ceremony/);
});

test('the owner key ceremony folded into the entry, or preloaded, fails', () => {
  const folded = baseline();
  folded.assets['index-aaaa.js'] += 'export const begin = () => fetch("/api/owner/assert/begin");\n';
  delete folded.assets['owner-oooo.js'];
  const one = runGate(folded);
  assert.equal(one.ok, false);
  assert.ok(failures(one.out).some((l) => l.includes("the owner key's ceremony is built")), one.out);

  const preloaded = baseline();
  preloaded.html.preload.push('owner-oooo.js');
  const two = runGate(preloaded);
  assert.equal(two.ok, false);
  assert.ok(failures(two.out).some((l) => l.includes('never modulepreloads the owner key ceremony')), two.out);
});

/*
 * First paint carries no command palette (quiet-console phase 3). The palette
 * is `shell/palette/palette.tsx` on cmdk, behind `App.tsx`'s `lazy()`; until
 * 7.0 the library rode in the preloaded `@/components/ui` barrel chunk. Found
 * by CONTENT — `cmdk-root`, the attribute cmdk renders — never by name.
 */
test('the palette behind a dynamic import, unpreloaded, is exactly what is wanted', () => {
  const { ok, out } = runGate(baseline());
  assert.ok(ok, out);
  assert.match(out, /✓ the command palette is built \(palette-yyyy\.js\)/);
  assert.match(out, /✓ first paint carries no command palette/);
  assert.match(out, /✓ the document never modulepreloads the command palette/);
});

test('the palette folded into the entry fails — first paint would carry cmdk', () => {
  const dist = baseline();
  dist.assets['index-aaaa.js'] = 'navigator.serviceWorker.register("/sw.js");\nexport const Root = { "cmdk-root": "" };\n';
  delete dist.assets['palette-yyyy.js'];
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  const failed = failures(out);
  assert.ok(failed.some((l) => l.includes('the command palette is built')), out);
  assert.ok(failed.some((l) => l.includes('first paint carries no command palette')), out);
});

test('the palette reached from the entry by a STATIC import fails, directly or through another chunk', () => {
  const direct = baseline();
  direct.assets['index-aaaa.js'] += 'import { Root } from "./palette-yyyy.js";\nexport { Root };\n';
  const one = runGate(direct);
  assert.equal(one.ok, false);
  assert.ok(failures(one.out).some((l) => l.includes('first paint carries no command palette')), one.out);
  assert.match(one.out, /shell\/palette\/palette/, 'the detail names the lazy door');

  // The 6.x shape: a barrel first paint imports, which imports the command list.
  const barrel = baseline();
  barrel.assets['ui-wwww.js'] = 'import { Root } from "./palette-yyyy.js";\nexport const Button = Root;\n';
  barrel.assets['index-aaaa.js'] += 'import { Button } from "./ui-wwww.js";\nexport { Button };\n';
  const two = runGate(barrel);
  assert.equal(two.ok, false);
  assert.ok(failures(two.out).some((l) => l.includes('first paint carries no command palette')), two.out);
});

test('modulepreloading the palette fails — every visitor would fetch cmdk', () => {
  const dist = baseline();
  dist.html.preload.push('palette-yyyy.js');
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('never modulepreloads the command palette')), out);
});

test('no chunk spelling cmdk-root fails — the guard would find nothing to guard', () => {
  const dist = baseline();
  delete dist.assets['palette-yyyy.js'];
  const { ok, out } = runGate(dist);
  assert.equal(ok, false);
  assert.ok(failures(out).some((l) => l.includes('the command palette is built (no chunk spells it)')), out);
});

/*
 * Debug became Logs in 7.0, and since phase 20 the place is `screens/logs/`: its
 * chunk is `logs-*`, and the 6.x `debug-*` no longer passes. Two chunks share
 * the name (the place and `data/logs.ts`), so the place is found by the nav it
 * names — and it is the PLACE the offline shell must carry.
 */
test('the Logs place is precached by name and by what it names; a debug-* chunk no longer passes', () => {
  const clean = runGate(baseline());
  assert.ok(clean.ok, clean.out);

  const old = baseline();
  delete old.assets['logs-nnnn.js'];
  old.assets['debug-nnnn.js'] = 'export const Debug = { nav: "Logs sections" };\n';
  old.sw!.precache = old.sw!.precache.map((name) => (name === 'logs-nnnn.js' ? 'debug-nnnn.js' : name));
  const one = runGate(old);
  assert.equal(one.ok, false);
  assert.ok(failures(one.out).some((l) => l.includes('the logs route is its own chunk')), one.out);

  // The hooks' chunk precached and the place's not: the name check passes, the place check fails.
  const hooksOnly = baseline();
  hooksOnly.sw!.precache = [...hooksOnly.sw!.precache.filter((name) => name !== 'logs-nnnn.js'), 'logs-aaaa.js'];
  const two = runGate(hooksOnly);
  assert.equal(two.ok, false);
  assert.ok(failures(two.out).some((l) => l.includes("the precache includes the Logs place's own chunk")), two.out);

  const missing = baseline();
  missing.sw!.precache = missing.sw!.precache.filter((name) => name !== 'logs-nnnn.js');
  const three = runGate(missing);
  assert.equal(three.ok, false);
  assert.ok(failures(three.out).some((l) => l.includes('the Logs destination chunk')), three.out);
});

test('the seven destinations are all in the offline shell: Runs and Plans too', () => {
  for (const name of ['runs-bbbb.js', 'plans-cccc.js']) {
    const dist = baseline();
    dist.sw!.precache = dist.sw!.precache.filter((one) => one !== name);
    const { ok, out } = runGate(dist);
    assert.equal(ok, false, name);
    assert.ok(
      failures(out).some((l) => l.includes(name.startsWith('runs') ? 'the Runs destination' : 'the Plans destination')),
      out,
    );
  }
});
