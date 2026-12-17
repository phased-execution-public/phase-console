/**
 * Every first argument a `phase-console.mjs` dispatches on, read out of its
 * source: every `args[0] === '…'`, every `[…].includes(args[0])`, and the
 * FLAG_VERBS and WORD_VERBS tables. One reader for the two suites that hold the
 * bin to its verbs — `cli-dispatch.test.ts` (the wrapper hands each one over)
 * and `cli-verb-flags.test.ts` (`--help` names each one, steady-console phase
 * 12, N-50) — so the two can never read different lists.
 */
export function verbsOf(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/args\[0\] === '([^']+)'/g)) out.add(m[1]);
  for (const m of src.matchAll(/\[([^\]]*)\]\.includes\(args\[0\]\)/g)) {
    for (const w of m[1].matchAll(/'([^']+)'/g)) out.add(w[1]);
  }
  for (const m of src.matchAll(/const (?:FLAG_VERBS|WORD_VERBS) = \{([\s\S]*?)\};/g)) {
    for (const k of m[1].matchAll(/(?:^|[\s,{])'?([a-z-]+)'?\s*:/g)) out.add(k[1]);
  }
  return [...out].sort();
}
