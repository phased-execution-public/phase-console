/**
 * Per-phase overrides — what ONE phase runs as, when the run's answer is wrong
 * for it.
 *
 * Three things can decide what a phase runs as, and this table says which did:
 * a choice made here, the plan's own `**Model:**` / `**Effort:**` bullets, and
 * the run's default. The plan's bullets show as the *inherited* value, and
 * choosing something overrules them for this run only — per field, so setting
 * a model does not discard an effort the plan asked for. `tools` and
 * `permissionMode` ride the same row (`PhaseOptions`, filtered by
 * `phaseOptions()` in the route), so a plan's tool list has a surface that can
 * set one.
 *
 * ## Two shapes
 *
 * Seven columns of form controls is a matrix on a desk and nothing at all on a
 * phone, where it is a table wider than the screen. Below the shell breakpoint
 * the same controls stack into one group per phase. Every control is written
 * ONCE, in the helpers inside `PerPhase`, and the two shapes only arrange them
 * — a second copy of a tri-state select is how one shape ends up storing
 * `false` and the other deleting the key.
 */

import { useState, type ReactNode } from 'react';
import { Button, Input, Mono } from '@/ui';
import { Checkbox } from '@/ui/checkbox';
import { Disclosure } from '@/ui/disclosure';
import { NativeSelect } from '@/ui/native-select';
import { TBody, TD, TH, THead, TR, Table, TableWrap, stickyHeadCell } from '@/ui/table';
import { useTableFit } from '@/ui/grid/layout';
import { cn } from '@/lib/cn';
import { usePhone } from '@/lib/media';
import { COMPACTION_MODES, COMPACTION_WINDOW_MAX, COMPACTION_WINDOW_MIN } from '@shared/run-settings.js';
import { EFFORTS } from './model/defaults';
import { SkillPicker } from './skill-picker';
import { McpPicker } from './mcp-picker';
import { PERMISSION_MODE_LABELS, PHASE_PERMISSION_MODES } from './model/modes';
import {
  SOURCE_LABEL,
  choiceNotes,
  phaseChoice,
  planChoice,
  type ChoiceField,
  type PhaseChoice,
} from './model/phase-choices';
import type { AccountView, McpServerView, PhaseOptions, PhaseView, SkillInfo } from '@/data/api';

/** How each compaction arm reads in a phase's own select (console-token-usage C1). */
const PHASE_COMPACTION_WORDS: Readonly<Record<(typeof COMPACTION_MODES)[number], string>> = {
  native: 'the CLI, at the window here (or the run’s)',
  auto: 'the CLI, at its own window',
  console: 'the console’s checkpoints',
  alternate: 'alternate — the CLI on odd phases',
};

/** One phase's model control — a select in the free edition, the catalog picker in Pro (one-pool phase 11). */
type PhaseModelProps = {
  phase: number;
  value: string;
  placeholder: string;
  models: readonly string[];
  disabled?: boolean | undefined;
  onChange: (next: string) => void;
};
const PHASE_MODEL: { current: (props: PhaseModelProps) => ReactNode } = {
  current: ({ phase, value, placeholder, models, disabled, onChange }) => (
    <>
      <label className="sr-only" htmlFor={`model-${phase}`}>
        Model for phase {phase}
      </label>
      <NativeSelect
        id={`model-${phase}`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full max-w-full text-meta"
      >
        <option value="">{placeholder}</option>
        {models.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </NativeSelect>
    </>
  ),
};

export function PerPhase({
  planPhases,
  overrides,
  runModel,
  runEffort,
  models,
  skills,
  runSkills = [],
  servers = [],
  runMcp = [],
  runMode = '',
  disabled,
  onChange,
}: {
  planPhases: PhaseView[];
  overrides: Record<string, PhaseOptions>;
  runModel: string;
  runEffort: string;
  /** The model names to offer — the server's own list, via RunSetup. */
  models: readonly string[];
  /** The run's default permission mode (Safety) — '' when the launch says none. */
  runMode?: string;
  skills: SkillInfo[];
  /** What the run gives every phase — what the Skip box turns off for one. */
  runSkills?: string[];
  /** The registry, so a phase can attach one the run did not. */
  servers?: McpServerView[];
  /** What the RUN attaches — what `skip run's` would drop for this phase. */
  runMcp?: string[];
  /** The console's accounts, so a phase can name its own (one-pool phase 11). */
  accounts?: AccountView[];
  disabled?: boolean;
  onChange: (next: Record<string, PhaseOptions>) => void;
}) {
  const { wrapRef, tableRef, overflows, measured } = useTableFit();
  // Sticky only where sticky can work — see the wrapper below — and only once
  // the box has actually answered, because until then the wrapper scrolls.
  const head = !overflows && measured ? stickyHeadCell : undefined;
  const phone = usePhone();
  const [skillsFor, setSkillsFor] = useState<number | null>(null);
  const [mcpFor, setMcpFor] = useState<number | null>(null);
  const [moreFor, setMoreFor] = useState<number | null>(null);
  // Phase, Title, Model, Effort, More, plus whichever optional columns render.
  const columns = 5 + (skills.length ? 1 : 0) + (servers.length ? 1 : 0);
  if (!planPhases.length) return null;

  const set = (phase: number, key: keyof PhaseOptions, value: string | string[] | boolean) => {
    const key2 = String(phase);
    const next: Record<string, PhaseOptions> = { ...overrides, [key2]: { ...(overrides[key2] ?? {}) } };
    // `false` clears for the same reason `''` and `[]` do: it is this control's
    // way of saying "no choice here", and a stored `false` would show as an
    // override on a row where nothing was chosen.
    if (value && (!Array.isArray(value) || value.length)) {
      (next[key2] as Record<string, unknown>)[key] = value;
    } else {
      delete (next[key2] as Record<string, unknown>)[key];
    }
    if (!Object.keys(next[key2]).length) delete next[key2];
    onChange(next);
  };

  /**
   * `set` for a TRI-STATE boolean. Its sibling deletes on `false` — correct for
   * every field where false means "no choice" — but `autoApprove: false` IS a
   * choice ("ask me in this phase") that must beat a plan or global true, so
   * both booleans are stored and only `undefined` clears back to inherit. A
   * phase's compaction window rides it too (console-token-usage C1): a number
   * is a choice and only an emptied box clears.
   */
  const setTri = (phase: number, key: keyof PhaseOptions, value: boolean | number | undefined) => {
    const key2 = String(phase);
    const next: Record<string, PhaseOptions> = { ...overrides, [key2]: { ...(overrides[key2] ?? {}) } };
    if (value === undefined) delete (next[key2] as Record<string, unknown>)[key];
    else (next[key2] as Record<string, unknown>)[key] = value;
    if (!Object.keys(next[key2]).length) delete next[key2];
    onChange(next);
  };

  /* ---- the controls, written once and arranged twice ---- */

  const runDefault = (field: ChoiceField) => (field === 'model' ? runModel : runEffort);

  /** A resolved choice as words: the value and the level that answered. */
  const choiceLabel = (choice: PhaseChoice) =>
    choice.value && choice.source ? `${choice.value} (${SOURCE_LABEL[choice.source]})` : 'machine default';

  /** What a phase would run as with nothing chosen here — the empty option's label. */
  const inherited = (p: PhaseView) => ({
    model: choiceLabel(phaseChoice(p, {}, 'model', runModel)),
    effort: choiceLabel(phaseChoice(p, {}, 'effort', runEffort)),
  });

  /**
   * What the phase WILL run as, and which level said so — under its select, on
   * both shapes. Resolved by the runner's own function, so this line and the
   * boarding cannot disagree.
   */
  const runsAs = (p: PhaseView, own: PhaseOptions, field: ChoiceField) => {
    const choice = phaseChoice(p, own, field, runDefault(field));
    return (
      <span
        data-testid={`runs-as-${field}-${p.phase}`}
        className="mt-0.5 block truncate text-meta text-ink-muted"
      >
        runs {choice.value ?? 'on the machine default'}
        {choice.source ? ` (${SOURCE_LABEL[choice.source]})` : ''}
      </span>
    );
  };

  // The kit's select wears the shared control class — the thumb floor on a
  // coarse pointer, and the `min-w-0` that stops it sizing to its widest
  // option — and fills the column it sits in.
  const modelSelect = (p: PhaseView, own: PhaseOptions) => (
    <>
      {PHASE_MODEL.current({
        phase: p.phase,
        value: own.model ?? '',
        placeholder: inherited(p).model,
        models,
        disabled,
        onChange: (next) => set(p.phase, 'model', next),
      })}
      {runsAs(p, own, 'model')}
    </>
  );

  const effortSelect = (p: PhaseView, own: PhaseOptions) => (
    <>
      <label className="sr-only" htmlFor={`effort-${p.phase}`}>
        Effort for phase {p.phase}
      </label>
      <NativeSelect
        id={`effort-${p.phase}`}
        value={own.effort ?? ''}
        disabled={disabled}
        onChange={(e) => set(p.phase, 'effort', e.target.value)}
        className="w-full max-w-full text-meta"
      >
        <option value="">{inherited(p).effort}</option>
        {EFFORTS.filter(Boolean).map((e) => (
          <option key={e} value={e}>
            {e}
          </option>
        ))}
      </NativeSelect>
      {runsAs(p, own, 'effort')}
    </>
  );

  /** The `add`/`N extra` trigger both list columns use. */
  const listTrigger = (p: PhaseView, open: boolean, onToggle: () => void, chosen: number, what: string) => (
    <Button
      size="sm"
      disabled={disabled}
      aria-expanded={open}
      aria-label={`${what} for phase ${p.phase}`}
      onClick={onToggle}
      className="tnum"
    >
      {chosen ? `${chosen} extra` : 'add'}
    </Button>
  );

  /**
   * "Run this phase without the run's own X." The kit's `Checkbox`, not a
   * native one: it draws a 16px box with the thumb floor as a transparent
   * inset, so the same control is pressable with a finger without becoming a
   * 44px square in a dense matrix.
   */
  const skipBox = (p: PhaseView, key: 'skillsOff' | 'mcpOff', on: boolean, title: string) => (
    <label className="flex items-center gap-1.5 text-meta text-ink-muted" title={title}>
      <Checkbox
        checked={on}
        disabled={disabled}
        onCheckedChange={(next) => set(p.phase, key, next === true)}
        aria-label={`Phase ${p.phase}: skip the run's ${key === 'skillsOff' ? 'skills' : 'MCP servers'}`}
      />
      skip run&rsquo;s
    </label>
  );

  const skillsCell = (p: PhaseView, own: PhaseOptions) => (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {listTrigger(
        p,
        skillsFor === p.phase,
        () => setSkillsFor(skillsFor === p.phase ? null : p.phase),
        own.skills?.length ?? 0,
        'Extra skills',
      )}
      {/* Only where there is something to skip. A checkbox that turns off an
          empty list is a control that cannot do anything, offered on every row. */}
      {runSkills.length > 0 &&
        skipBox(
          p,
          'skillsOff',
          Boolean(own.skillsOff),
          `Run phase ${p.phase} without the run's skills (${runSkills.join(', ')}). ` +
            'Extras chosen here still apply.',
        )}
    </div>
  );

  const mcpCell = (p: PhaseView, own: PhaseOptions) => (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {listTrigger(
        p,
        mcpFor === p.phase,
        () => setMcpFor(mcpFor === p.phase ? null : p.phase),
        own.mcpServers?.length ?? 0,
        'Extra MCP servers',
      )}
      {runMcp.length > 0 &&
        skipBox(
          p,
          'mcpOff',
          Boolean(own.mcpOff),
          `Run phase ${p.phase} without the run's MCP servers (${runMcp.join(', ')}). ` +
            "The plan's own still apply, and so do extras chosen here.",
        )}
    </div>
  );

  const moreTrigger = (p: PhaseView, own: PhaseOptions) => (
    <Button
      size="sm"
      disabled={disabled}
      aria-expanded={moreFor === p.phase}
      aria-label={`More for phase ${p.phase}`}
      onClick={() => setMoreFor(moreFor === p.phase ? null : p.phase)}
      title="Plugin kinds, permission mode, tool list, compaction, claude.ai connectors, accounts and pool policy for this phase alone."
    >
      {own.plugins?.length ||
      own.permissionMode ||
      own.tools?.length ||
      own.autoApprove != null ||
      own.compaction ||
      own.compactionWindow != null ||
      own.claudeAiConnectors != null ||
      ownPool(own)
        ? 'set'
        : 'add'}
    </Button>
  );

  const skillsPanel = (p: PhaseView, own: PhaseOptions) => (
    <SkillPicker
      label={`Extra skills for phase ${p.phase} only`}
      skills={skills}
      chosen={own.skills ?? []}
      disabled={disabled}
      onChange={(next) => set(p.phase, 'skills', next)}
    />
  );

  const mcpPanel = (p: PhaseView, own: PhaseOptions) => (
    <div className="flex min-w-0 flex-col gap-2">
      <McpPicker
        label={`Extra MCP servers for phase ${p.phase} only`}
        servers={servers}
        chosen={own.mcpServers ?? []}
        onChange={(next) => set(p.phase, 'mcpServers', next)}
      />
      {/* Inside the expansion rather than as a column: this is the ONE level
          that can overrule a plan saying `require`, so it belongs where
          somebody is already thinking about this phase's servers — not as a
          per-row control easy to change in bulk. */}
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-meta">
        <span className="text-ink-muted">If one will not connect, in phase {p.phase} only</span>
        <NativeSelect
          value={own.mcpPolicy ?? ''}
          disabled={disabled}
          onChange={(e) => set(p.phase, 'mcpPolicy', e.target.value)}
          className="max-w-full text-meta"
        >
          <option value="">inherit (plan, then run)</option>
          <option value="continue">run the phase without it</option>
          <option value="require">park the phase</option>
        </NativeSelect>
      </label>
    </div>
  );


  const morePanel = (p: PhaseView, own: PhaseOptions) => (
    <div className="flex min-w-0 flex-col gap-2">
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-meta">
        <span className="text-ink-muted">Permission mode for phase {p.phase} only</span>
        <NativeSelect
          value={own.permissionMode ?? ''}
          disabled={disabled}
          onChange={(e) => set(p.phase, 'permissionMode', e.target.value)}
          className="max-w-full text-meta"
        >
          <option value="">inherit (the run&rsquo;s profile)</option>
          {PHASE_PERMISSION_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {PERMISSION_MODE_LABELS[mode]}
            </option>
          ))}
        </NativeSelect>
      </label>
      {/* The mode this phase will ACTUALLY start in, and which level said so —
          the runner's own order (`resolvePermissionMode`): this phase's choice
          here, then the plan's (the phase's bullet, then its line), then the
          run's default. */}
      <p className="text-meta text-ink-muted" data-testid={`phase-mode-source-${p.phase}`}>
        {phaseModeSource(p, own, runMode)}
      </p>
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-meta">
        <span className="text-ink-muted">Auto-grant approvals in phase {p.phase} only</span>
        <NativeSelect
          value={own.autoApprove == null ? '' : own.autoApprove ? 'on' : 'off'}
          disabled={disabled}
          onChange={(e) =>
            setTri(p.phase, 'autoApprove', e.target.value === '' ? undefined : e.target.value === 'on')
          }
          className="max-w-full text-meta"
        >
          <option value="">inherit (the plan&rsquo;s policy, then the console&rsquo;s)</option>
          <option value="on">auto-grant — ask-list cards answer themselves</option>
          <option value="off">ask me — every card waits for a person</option>
        </NativeSelect>
      </label>
      {/* Who compacts this phase's sessions, and at what window — the most
          specific of the runner's five levels (`resolveCompaction`,
          console-token-usage C1): over the phase's plan bullet, the plan's
          line and the run's word. A window alone is the CLI at that window. */}
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-meta">
        <span className="text-ink-muted">Compaction in phase {p.phase} only</span>
        <NativeSelect
          aria-label={`Compaction for phase ${p.phase}`}
          value={own.compaction ?? ''}
          disabled={disabled}
          onChange={(e) => set(p.phase, 'compaction', e.target.value)}
          className="max-w-full text-meta"
        >
          <option value="">
            inherit (the phase&rsquo;s bullet, the plan&rsquo;s line, the run&rsquo;s word)
          </option>
          {COMPACTION_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {PHASE_COMPACTION_WORDS[mode]}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-meta">
        <span className="text-ink-muted">The CLI compacts phase {p.phase} at (tokens)</span>
        <Input
          type="number"
          inputMode="numeric"
          min={COMPACTION_WINDOW_MIN}
          max={COMPACTION_WINDOW_MAX}
          step={10000}
          aria-label={`Compact at (tokens) for phase ${p.phase}`}
          value={own.compactionWindow ?? ''}
          disabled={disabled}
          placeholder="inherit"
          onChange={(e) => {
            const tokens = Number(e.target.value);
            setTri(
              p.phase,
              'compactionWindow',
              e.target.value.trim() === '' || !Number.isFinite(tokens) ? undefined : tokens,
            );
          }}
          className="max-w-40 text-meta"
        />
      </label>
      {/* The account's claude.ai connectors in this phase alone (console-token-usage
          C2): a tri-state like the auto-grant above — "keep them out here" must
          beat a run that lets them in. */}
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-meta">
        <span className="text-ink-muted">claude.ai connectors in phase {p.phase} only</span>
        <NativeSelect
          aria-label={`claude.ai connectors for phase ${p.phase}`}
          value={own.claudeAiConnectors == null ? '' : own.claudeAiConnectors ? 'on' : 'off'}
          disabled={disabled}
          onChange={(e) =>
            setTri(p.phase, 'claudeAiConnectors', e.target.value === '' ? undefined : e.target.value === 'on')
          }
          className="max-w-full text-meta"
        >
          <option value="">inherit (the run&rsquo;s switch)</option>
          <option value="on">load them — the account&rsquo;s connectors ride this phase</option>
          <option value="off">keep them out of this phase</option>
        </NativeSelect>
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-meta">
        <span className="text-ink-muted">Tools for phase {p.phase} only</span>
        <Input
          type="text"
          value={(own.tools ?? []).join(', ')}
          disabled={disabled}
          placeholder="Read, Edit, Bash"
          aria-label={`Tools for phase ${p.phase}`}
          onChange={(e) =>
            set(
              p.phase,
              'tools',
              e.target.value
                .split(',')
                .map((name) => name.trim())
                .filter(Boolean),
            )
          }
          className="max-w-md text-meta"
        />
        <span className="max-w-(--measure) text-ink-muted">
          Comma separated, empty inherits. The CLI&rsquo;s <Mono value="--tools" /> list. Naming any turns
          every other tool OFF for this phase, so a phase told only &ldquo;Read&rdquo; cannot write — useful
          for a review, and a way to strand a build phase.
        </span>
      </label>
    </div>
  );


  /** Whichever panels this phase has open, in the order the columns are in. */
  const panelsFor = (p: PhaseView, own: PhaseOptions): { key: string; node: ReactNode }[] =>
    [
      skillsFor === p.phase ? { key: 'skills', node: skillsPanel(p, own) } : null,
      mcpFor === p.phase ? { key: 'mcp', node: mcpPanel(p, own) } : null,
      moreFor === p.phase ? { key: 'more', node: morePanel(p, own) } : null,
    ].filter(Boolean) as { key: string; node: ReactNode }[];

  const count = Object.keys(overrides).length;
  // Phases whose plan names a model or an effort of its own: the line may not
  // say every phase inherits the run while the plan asks for something.
  const planned = planPhases.filter((p) => planChoice(p, 'model') || planChoice(p, 'effort')).length;
  const notes = choiceNotes(planPhases, overrides, { model: runModel, effort: runEffort });
  const differing = new Set(notes.map((note) => note.phase)).size;

  // The fold's own line, drawn open and folded alike.
  const summary = (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-start">
      <span className="text-body font-medium text-ink">Per phase</span>
      {count ? (
        <span className="tnum text-ink">{count} overridden</span>
      ) : planned ? (
        <span className="tnum">
          {planned} {planned === 1 ? 'phase follows' : 'phases follow'} the plan's own model or effort
        </span>
      ) : (
        <span>every phase inherits the run's model and effort</span>
      )}
      {/* On the fold's line, because the fold starts closed: a warning nobody
          opens the table to find is not a warning. Ink, never amber — it
          holds nothing; it says where to look. */}
      {differing > 0 && (
        <span className="tnum text-ink">
          plan and run differ on {differing} {differing === 1 ? 'phase' : 'phases'}
        </span>
      )}
    </span>
  );

  return (
    <Disclosure
      className="min-w-0"
      label={summary}
      openLabel={summary}
      bodyClassName="flex min-w-0 flex-col gap-3 pt-2"
    >
      {notes.length > 0 && (
        <ul
          aria-label="Where the plan and this run differ"
          className="flex flex-col gap-1 text-meta text-ink"
        >
          {notes.map((note) => (
            <li key={`${note.phase}-${note.field}`}>{note.text}</li>
          ))}
        </ul>
      )}
      {phone ? (
        // One group per phase, a hairline between them: the same controls,
        // stacked, at a size a thumb can hit.
        <ul className="flex min-w-0 flex-col divide-y divide-rule">
          {planPhases.map((p) => {
            const own = overrides[String(p.phase)] ?? {};
            const panels = panelsFor(p, own);
            return (
              <li
                key={p.phase}
                className={cn('flex min-w-0 flex-col gap-2 py-3', p.state === 'done' && 'text-ink-muted')}
              >
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 text-meta text-ink-muted tnum">P{p.phase}</span>
                  <span className="min-w-0 flex-1 truncate text-body" title={p.title}>
                    {p.title}
                  </span>
                  {p.state === 'done' && <span className="shrink-0 text-meta">done</span>}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="text-meta text-ink-muted">Model</span>
                    {modelSelect(p, own)}
                  </span>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="text-meta text-ink-muted">Effort</span>
                    {effortSelect(p, own)}
                  </span>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
                  {skills.length > 0 && skillsCell(p, own)}
                  {servers.length > 0 && mcpCell(p, own)}
                  {moreTrigger(p, own)}
                </div>
                {panels.map((panel) => (
                  <div key={panel.key} className="min-w-0 border-t border-rule pt-2">
                    {panel.node}
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      ) : (
        /* Sticky is only true on the branch that does NOT scroll: a header
           inside an overflow-x wrapper can stick to nothing, so the two are
           one decision (`ui/table.tsx`). */
        <TableWrap ref={wrapRef} scrolls={overflows || !measured}>
          {/* hand-rolled because: every cell is a live form control bound to
              one phase's overrides, and the phone shape above is a list of
              labelled fields rather than a card list — a select folded into a
              record's fold is a control the reader cannot see is set. The
              grid (`ui/grid`) and its card list both assume a cell is
              something to read. */}
          <Table ref={tableRef} fixed aria-label="Per-phase overrides">
            {/* Form controls, so the tracks are what the CONTROLS need rather
                than what a title happens to be — a select that shrinks to fit
                a column is a select nobody can read the options in. Title
                takes what is left, and truncates: under a fixed layout a title
                that will not wrap escapes its column instead of widening it. */}
            <THead>
              <TR>
                <TH scope="col" className={cn('w-16', head)}>
                  Phase
                </TH>
                <TH scope="col" className={head}>
                  Title
                </TH>
                <TH scope="col" className={cn('w-36', head)}>
                  Model
                </TH>
                <TH scope="col" className={cn('w-32', head)}>
                  Effort
                </TH>
                {skills.length > 0 && (
                  <TH scope="col" className={cn('w-32', head)}>
                    Skills
                  </TH>
                )}
                {servers.length > 0 && (
                  <TH scope="col" className={cn('w-32', head)}>
                    MCP
                  </TH>
                )}
                <TH scope="col" className={cn('w-20', head)}>
                  More
                </TH>
              </TR>
            </THead>
            <TBody>
              {planPhases.map((p) => {
                const own = overrides[String(p.phase)] ?? {};
                return [
                  <TR key={p.phase} className={p.state === 'done' ? 'text-ink-muted' : undefined}>
                    <TD className="tnum">{p.phase}</TD>
                    <TD className="text-meta">
                      {/* `done` rides inside the truncating line, so a long
                          title clips the pair rather than pushing past its
                          column. */}
                      <span className="block truncate" title={p.title}>
                        {p.title}
                        {p.state === 'done' && <span className="ms-2 text-ink-muted">done</span>}
                      </span>
                    </TD>
                    <TD>{modelSelect(p, own)}</TD>
                    <TD>{effortSelect(p, own)}</TD>
                    {skills.length > 0 && <TD>{skillsCell(p, own)}</TD>}
                    {servers.length > 0 && <TD>{mcpCell(p, own)}</TD>}
                    <TD>{moreTrigger(p, own)}</TD>
                  </TR>,
                  ...panelsFor(p, own).map((panel) => (
                    <TR key={`${p.phase}-${panel.key}`}>
                      <TD colSpan={columns}>{panel.node}</TD>
                    </TR>
                  )),
                ];
              })}
            </TBody>
          </Table>
        </TableWrap>
      )}
      <p className="max-w-(--measure) text-meta text-ink-muted">
        A phase already running keeps what it started with — these apply to phases that have not begun.
        Clearing a row hands it back to the plan, or to the run's own default.
      </p>
    </Disclosure>
  );
}

/** A plan bullet's first word, when it is a CLI permission mode. */
function bulletMode(p: PhaseView): string | undefined {
  const body = p.bullets?.find((b) => /^permission mode$/i.test(b.label.trim()))?.body ?? '';
  const word = /^\W*([A-Za-z]+)/.exec(body)?.[1];
  return word && (PHASE_PERMISSION_MODES as readonly string[]).includes(word) ? word : undefined;
}

/** Where phase `p`'s permission mode comes from, in the runner's order — one sentence. */
export function phaseModeSource(p: PhaseView, own: PhaseOptions, runMode: string): string {
  const name = (mode: string) => PERMISSION_MODE_LABELS[mode] ?? mode;
  if (own.permissionMode) return `Starts in ${name(own.permissionMode)} — chosen here for this phase.`;
  const planned = bulletMode(p);
  if (planned) return `Starts in ${name(planned)} — the plan asks for it on this phase.`;
  return runMode
    ? `Starts in the plan’s mode when its Permission mode line names one, else ${name(runMode)} — this run’s default.`
    : 'Starts in the plan’s mode when its Permission mode line names one, else accept edits.';
}

/** Does a phase name accounts or a pool policy of its own? Always no in the free edition. */
function ownPool(own: PhaseOptions): boolean {
  const said = { pool: false, own };
  return said.pool;
}
