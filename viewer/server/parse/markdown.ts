/**
 * Small markdown structure helpers shared by the plan and handoff parsers.
 * These split documents into addressable pieces; rendering happens in the
 * browser.
 */

export type Section = {
  /** Heading text with the `##` markers and surrounding whitespace removed. */
  title: string;
  level: number;
  /** Everything under the heading, up to the next heading of the same or higher level. */
  body: string;
  /** 0-based line index of the heading itself. */
  line: number;
};

/** Split on ATX headings of `level` (default 2 → `## `). */
export function sections(text: string, level = 2): Section[] {
  const marker = '#'.repeat(level);
  const lines = text.split('\n');
  const out: Section[] = [];
  let current: Section | null = null;
  let buffer: string[] = [];
  let inFence = false;

  const flush = () => {
    if (current) { current.body = buffer.join('\n').trim(); out.push(current); }
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;

    const heading = inFence ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading && heading[1].length <= level) {
      if (heading[1] === marker) { flush(); current = { title: heading[2].trim(), level, body: '', line: i }; }
      else { flush(); current = null; }
      continue;
    }
    if (current) buffer.push(line);
  }
  flush();
  return out;
}

/** First section whose title starts with `prefix` (case-insensitive). */
export function findSection(list: Section[], prefix: string): Section | undefined {
  const want = prefix.toLowerCase();
  return list.find((s) => s.title.toLowerCase().startsWith(want));
}

export type Bullet = {
  /** Bold label without the trailing colon, e.g. `Exit criteria`. */
  label: string;
  /** Markdown that followed the label, including any continuation lines. */
  body: string;
};

/**
 * Read `- **Label:** body` bullets out of a block, keeping continuation lines
 * (indented text, nested lists, numbered exit criteria) with their label.
 *
 * Indentation is the nesting signal. While a bullet is open, only a bullet at
 * column 0 starts a new field or closes the open one; an INDENTED bullet —
 * labelled or not — belongs to the open bullet's body. Plans written by LLM
 * sessions routinely nest a field's content as 2-space sub-bullets
 * (`- **Verification:**` over `  - \`cmd\``), and dropping those lines once
 * parked a whole run on "the plan states no verification" while the plan
 * plainly stated it. A nested bullet that carries its own bold label
 * (`  - **Verify in:** api`) is additionally emitted as an addressable bullet
 * of its own — same-line remainder only, it never accumulates continuations —
 * so `bullet(list, 'Verify in')` resolves no matter which level the author
 * chose. Bullets are pushed when opened, parents before their children:
 * `bullet()` is first-match-wins, so a top-level label shadows a nested one.
 */
export function labelledBullets(block: string): Bullet[] {
  const lines = block.split('\n');
  const out: Bullet[] = [];
  let current: Bullet | null = null;
  let inFence = false;

  const open = (label: string, body: string): Bullet => {
    const opened = { label: label.trim().replace(/:$/, ''), body: body.trim() };
    out.push(opened);
    return opened;
  };

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;

    const item = inFence ? null : /^(\s*)[-*]\s+(.*)$/.exec(line);
    const bold = item ? /^\*\*([^*]+?):?\*\*:?\s*(.*)$/.exec(item[2]) : null;
    const indent = item ? item[1].length : 0;

    // A labelled bullet at the top level opens a new field (with nothing open
    // yet, up to 3 spaces of indent still count as top level — CommonMark's
    // tolerance, kept for documents that indent everything).
    if (item && bold && (current ? indent === 0 : indent <= 3)) {
      current = open(bold[1], bold[2]);
      continue;
    }
    if (!current) continue;

    // An UNLABELLED bullet continues the open field, at any indent.
    //
    // It used to close the field at indent 0 and throw the line away — neither
    // kept in the parent's body nor emitted as a bullet of its own — so the
    // commonest way to write a list of commands,
    //
    //     - **Verification:**
    //     - `npm test`
    //     - `npm run lint`
    //
    // gave Verification an EMPTY body. The engine reads the same plan happily:
    // `_verification_reach` sets its flag on the Verification bullet and then
    // takes every backtick-carrying line to the end of the phase block, so F14
    // stayed quiet and validate.sh exited clean while the console's preflight
    // found nothing runnable and parked the phase at boarding — the two sides
    // disagreeing about a plan neither of them thought was malformed.
    //
    // A field now runs until the next LABELLED top-level bullet (or the end of
    // the block), which is the boundary the author actually wrote. That stays
    // narrower than the engine's reach-to-end-of-block, and deliberately so:
    // this reading is what the runner EXECUTES, so it must not swallow a later
    // field's commands the way F14's advisory scan safely can.
    if (item && bold) open(bold[1], bold[2]);
    current.body += (current.body ? '\n' : '') + line.replace(/^\s{0,2}/, '');
  }
  return out.map((b) => ({ ...b, body: b.body.trim() }));
}

/** Look up a bullet by label prefix (case-insensitive), first match wins. */
export function bullet(list: Bullet[], ...prefixes: string[]): string | undefined {
  for (const prefix of prefixes) {
    const want = prefix.toLowerCase();
    const hit = list.find((b) => b.label.toLowerCase().startsWith(want));
    if (hit) return hit.body;
  }
  return undefined;
}

/**
 * Look up a bullet whose label IS the word — or the word with a parenthetical
 * annotation, `Verification (90m)` — never a longer directive that merely
 * begins with it: `bullet()`'s prefix match took a `- **Verification tier:**`
 * bullet for the phase's whole `Verification` field whenever the tier bullet
 * came first, and the phase's real commands were silently dropped (#577).
 * Order inside the block does not matter.
 */
export function bulletExact(list: Bullet[], label: string): string | undefined {
  const want = label.trim().toLowerCase();
  const hit = list.find((b) => {
    const got = b.label.trim().toLowerCase();
    if (got === want) return true;
    const rest = got.startsWith(`${want} `) ? got.slice(want.length).trim() : null;
    return rest !== null && /^\([^)]*\)$/.test(rest);
  });
  return hit?.body;
}

export type Fence = { lang: string; code: string; line: number };

/** Every fenced code block in `text`, in order. */
export function fences(text: string): Fence[] {
  const lines = text.split('\n');
  const out: Fence[] = [];
  let open: { lang: string; line: number; buf: string[] } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(```|~~~)(.*)$/.exec(lines[i]);
    if (m) {
      if (open) { out.push({ lang: open.lang, code: open.buf.join('\n'), line: open.line }); open = null; }
      else open = { lang: m[2].trim(), line: i, buf: [] };
      continue;
    }
    if (open) open.buf.push(lines[i]);
  }
  if (open) out.push({ lang: open.lang, code: open.buf.join('\n'), line: open.line });
  return out;
}

export type TableRow = { cells: string[]; line: number };

/**
 * Pipe-table rows that appear after `heading`, stopping at the first
 * non-table line — the same scoping the engine uses so other tables in the
 * document can never be mistaken for the one we want.
 */
export function tableAfter(text: string, headingTest: (title: string) => boolean): TableRow[] {
  const lines = text.split('\n');
  const rows: TableRow[] = [];
  let scanning = false;
  let seen = false;

  for (let i = 0; i < lines.length; i++) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (heading) {
      if (headingTest(heading[2].trim())) { scanning = true; seen = false; continue; }
      if (scanning && seen) break;
      if (scanning) scanning = false;
      continue;
    }
    if (!scanning) continue;

    if (/^\s*\|/.test(lines[i])) {
      seen = true;
      const cells = lines[i].replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
      rows.push({ cells, line: i });
    } else if (seen) {
      break;
    }
  }
  return rows;
}

/** Drop markdown emphasis/code markers from a table cell. */
export function plainCell(cell: string): string {
  return cell.replace(/[*`]/g, '').trim();
}
