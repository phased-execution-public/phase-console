/**
 * The suite ledger — a `node --test` reporter that writes, per test file, how
 * many top-level tests the file ENQUEUED, how many FINISHED (passed, failed,
 * skipped or todo) and how many it DECLARED (counted with the TypeScript parser
 * from the file's own text, `-` when the parser does not resolve or a pattern
 * flag selects a subset), one TSV line each:
 *
 *   <file, relative to the cwd>\t<enqueued>\t<finished>\t<declared>
 *
 * Why it exists (#339): `node --test` reports a file whose process stops part
 * way — a `process.exit`, a crash the runner reads as a clean exit — as green,
 * and the run ends `fail 0` with the file's later tests simply never named. A
 * file that ran to its end finishes every test it enqueued; one that stopped
 * does not, and one that stopped before it reported anything shows only the
 * runner's own stand-in for the file (a test named after the file's path),
 * which counts as nothing here.
 *
 * So the reporter does not only write: when the stream ends it names every file
 * with a gap on stderr (`suite gap: …`, the words `scripts/gates.sh`'s own
 * check prints) and sets the run's exit code to 1, so a file that stops part way
 * never reads green — in `npm test` (`viewer/package.json`), in every
 * `node --test` the release gate runs, and in every §Verification node line the
 * console runs, where it arrives through `NODE_OPTIONS` (measured-console phase
 * 7, the audit's C6; `runner/verify.ts` `ledgerNodeOptions`). The gate's
 * server-suite stage still compares the ledger with the files it PLANNED, the
 * one gap a reporter cannot see: a file that never started at all.
 *
 * It lives under `server/` because the console ships it — the packages carry no
 * `test/` — and `test/suite-ledger.mjs` re-exports it for the suites' own use.
 *
 * Used beside the spec reporter: `--test-reporter=spec
 * --test-reporter-destination=stdout --test-reporter=<this file>
 * --test-reporter-destination=<ledger>`.
 */
import { relative } from 'node:path';
import { readFileSync } from 'node:fs';

/** The runner's stand-in for a whole file is named after the file's own path. */
const standsForFile = (data) =>
  Boolean(data.file) && (data.name === data.file || data.file.endsWith(`/${data.name}`));

/** One line per file that did not report in full, in the gate's own words. */
export function ledgerGaps(rows) {
  const gaps = [];
  for (const [file, row] of rows) {
    if (row.enqueued === 0) gaps.push(`suite gap: ${file} reported none of its own tests — it stopped before it began`);
    else if (row.finished < row.enqueued) {
      gaps.push(`suite gap: ${file} stopped part way — ${row.finished} of ${row.enqueued} tests reported`);
    }
  }
  return gaps;
}

/* ------------------------------------------------------------------ *
 * The registration counter (steady-console phase 33, N-40): a test
 * registered after a top-level `await` that follows a registration never
 * runs under `--test-force-exit` — once the earlier tests finish, the
 * runner force-exits the suspended module and the later registrations are
 * never reached. The ledger now names that gap, so the file cannot hide it.
 *
 * The TypeScript parser is loaded lazily: a checkout resolves `typescript`;
 * a shipped package carries no compiler and the check reads `null` there.
 * ------------------------------------------------------------------ */

/** `typescript`, once — null when the module does not resolve (a package). */
let tsLoad = null;
let tsAsked = false;
const loadTypescript = () => {
  if (!tsAsked) {
    tsAsked = true;
    tsLoad = import('typescript').then((m) => m.default ?? m).catch(() => null);
  }
  return tsLoad;
};

/** The `.skip`/`.todo`/`.only` shorthands, which also register. */
const REGISTRATION_PROPERTIES = new Set(['skip', 'todo', 'only']);

/** The four registering functions; `after`/`before`/`mock` import beside them but register nothing. */
const REGISTRATION_NAMES = new Set(['test', 'it', 'describe', 'suite']);

/**
 * The names the file imports from `node:test` and what each one is: one of the
 * four registering functions (under any alias), or a namespace import whose
 * property form is used. `after`, `before` and the rest register nothing.
 */
function testNamesOf(ts, source) {
  const names = new Map();
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const spec = stmt.moduleSpecifier;
    if (!spec || spec.text !== 'node:test') continue;
    const clause = stmt.importClause;
    if (!clause) continue;
    if (clause.name) names.set(clause.name.text, 'test');
    if (clause.namedBindings) {
      if (ts.isNamespaceImport(clause.namedBindings)) names.set(clause.namedBindings.name.text, 'namespace');
      else for (const el of clause.namedBindings.elements) {
        const imported = el.propertyName?.text ?? el.name.text;
        if (REGISTRATION_NAMES.has(imported)) names.set(el.name.text, imported);
      }
    }
  }
  return names;
}

/** Whether a top-level statement calls a registering name — or its `.skip`/`.todo`/`.only`. */
function isRegistration(ts, names, stmt) {
  if (!ts.isExpressionStatement(stmt)) return false;
  const expr = stmt.expression;
  if (!ts.isCallExpression(expr)) return false;
  const callee = expr.expression;
  if (ts.isIdentifier(callee) && REGISTRATION_NAMES.has(names.get(callee.text))) return true;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return false;
  const base = names.get(callee.expression.text);
  if (base === 'namespace') return REGISTRATION_NAMES.has(callee.name.text);
  return REGISTRATION_NAMES.has(base) && REGISTRATION_PROPERTIES.has(callee.name.text);
}

/** Whether a top-level statement suspends the module on an await of its own (nested functions' don't count). */
function hasTopLevelAwait(ts, node) {
  let found = false;
  const visit = (n) => {
    if (found) return;
    if (ts.isAwaitExpression(n) || (ts.isForOfStatement(n) && n.awaitModifier)) { found = true; return; }
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n)
      || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) return;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** Parses the text once, per the two counters below. */
async function parseSource(text) {
  const ts = await loadTypescript();
  if (!ts) return null;
  return { ts, source: ts.createSourceFile('suite-ledger-file', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS) };
}

/**
 * How many top-level tests the file DECLARES — the statements that call a name
 * the file imports from `node:test` (`test`, `it`, `describe`, `suite`, under
 * any alias, or their `.skip`, `.todo` and `.only`). `null` when `typescript`
 * does not resolve, as in a package, or the file imports nothing from `node:test`
 * is `0`.
 */
export async function declaredTopLevelTests(text) {
  const parsed = await parseSource(text);
  if (!parsed) return null;
  const { ts, source } = parsed;
  const names = testNamesOf(ts, source);
  if (!names.size) return 0;
  let count = 0;
  for (const stmt of source.statements) if (isRegistration(ts, names, stmt)) count += 1;
  return count;
}

/**
 * The registration statements that follow a top-level `await` that itself
 * follows a registration — the shape `--test-force-exit` loses. Line numbers,
 * empty for a file without the shape; `null` when `typescript` does not resolve.
 */
export async function lateRegistrations(text) {
  const parsed = await parseSource(text);
  if (!parsed) return null;
  const { ts, source } = parsed;
  const names = testNamesOf(ts, source);
  if (!names.size) return [];
  let saw = false;
  let afterAwait = false;
  const late = [];
  for (const stmt of source.statements) {
    if (isRegistration(ts, names, stmt)) {
      if (afterAwait) late.push(ts.getLineAndCharacterOfPosition(source, stmt.getStart(source)).line + 1);
      saw = true;
    } else if (saw && hasTopLevelAwait(ts, stmt)) {
      afterAwait = true;
    }
  }
  return late;
}

/** The declared counts per reported file; null when the check is skipped or the parser is missing. */
async function declaredOf(rows) {
  // A pattern selects a subset on purpose: declared > enqueued then, and the gap would lie.
  if (['--test-name-pattern', '--test-skip-pattern', '--test-only'].some((flag) => process.argv.includes(flag))) return null;
  const ts = await loadTypescript();
  if (!ts) return null;
  const declared = new Map();
  for (const [file, row] of rows) {
    let text;
    try { text = readFileSync(row.abs, 'utf8'); } catch { continue; }
    const count = await declaredTopLevelTests(text);
    if (count === null) return null;
    declared.set(file, count);
  }
  return declared;
}

export default async function* suiteLedger(source) {
  /** @type {Map<string, { enqueued: number, finished: number, abs: string }>} */
  const files = new Map();
  const of = (file) => {
    const key = relative(process.cwd(), file);
    if (!files.has(key)) files.set(key, { enqueued: 0, finished: 0, abs: file });
    return files.get(key);
  };
  for await (const event of source) {
    const data = event.data;
    if (!data?.file || data.nesting !== 0) continue;
    const row = of(data.file);
    if (standsForFile(data)) continue;
    if (event.type === 'test:enqueue') row.enqueued += 1;
    else if (event.type === 'test:pass' || event.type === 'test:fail') row.finished += 1;
  }
  const rows = [...files].sort(([a], [b]) => a.localeCompare(b));
  const declared = await declaredOf(rows);
  for (const [file, row] of rows) yield `${file}\t${row.enqueued}\t${row.finished}\t${declared?.get(file) ?? '-'}\n`;
  const gaps = ledgerGaps(rows);
  const declaredGaps = [];
  if (declared) {
    for (const [file, row] of rows) {
      const count = declared.get(file);
      if (count !== undefined && row.enqueued > 0 && count > row.enqueued) {
        declaredGaps.push(`suite gap: ${file} declares ${count} top-level tests and reported ${row.enqueued} — a test registered after a top-level await never ran under --test-force-exit`);
      }
    }
  }
  const all = [...gaps, ...declaredGaps];
  if (all.length) {
    process.stderr.write(`${all.join('\n')}\n${all.length} file(s) did not report in full: the suite is NOT green\n`);
    process.exitCode = 1;
  }
}
