/**
 * Two facts about this process that node does not hand over as a number.
 *
 * Both are optional on purpose. A build that cannot answer reports `undefined`
 * and its gauge simply does not emit — because "no handle count available" and
 * "no handles open" are different facts, and a metric that cannot tell them
 * apart is worse than one that is absent.
 */

import { cpus } from 'node:os';
import { PerformanceObserver, constants as perfConstants, monitorEventLoopDelay } from 'node:perf_hooks';

import { log } from './log.ts';

/**
 * The window event-loop delay is reported over (control-tower phase 56, #75).
 *
 * The gauge used to be the histogram's MEAN since boot — and a mean since
 * boot cannot show a stall: the 4.6-minute silence of 2026-09-22 12:11Z was
 * one sample among days of healthy ones. So the histogram is rotated on this
 * clock and read as the last complete window's max and p99.
 */
export const LOOP_DELAY_WINDOW_MS = 60_000;

/** A window whose max is at least this long is a stall worth a log line. */
export const LOOP_STALL_WARN_MS = 1_000;

/** The ticker that measures each gap, and rotates the window (steady-console phase 6, N-55). */
export const PROBE_TICK_MS = 1_000;

/** One GC pause this long is a line of its own, `process.gc-pause`. */
export const GC_PAUSE_WARN_MS = 1_000;

/** A gap is a sleep when it matches the window's max by this much… */
const SUSPEND_MATCH = 0.9;
/** …and the process, and the machine across its cores, counted under this share of it. */
const SUSPEND_CPU_SHARE = 0.1;

/** The part of node's `IntervalHistogram` a window reads — nanoseconds. */
export type DelayHistogram = {
  readonly max: number;
  readonly mean: number;
  percentile(p: number): number;
  reset(): void;
};

/** One window's figures, in seconds. */
export type LoopDelayReading = {
  maxSeconds: number;
  p99Seconds: number;
  meanSeconds: number;
  /** How long the window ran — at least `LOOP_DELAY_WINDOW_MS` once one has closed. */
  windowMs: number;
  /** The longest gap between the probe's ticks in the window, ms (0 when no tick landed). */
  gapMs: number;
  /** What this process burned across that gap, ms. */
  cpuMs: number;
  /** What the machine's cores counted across that gap — idle included, summed over every core — ms. */
  machineMs: number;
  /** GC pauses summed over the window, and the longest, ms. */
  gcMs: number;
  gcMaxMs: number;
  /** The window's max delay was the machine asleep, not this loop stuck. */
  suspend: boolean;
};

/** Cumulative CPU counters: this process's, and the machine's with its core count. */
export type MachineCpu = { ms: number; cores: number };
/** Pauses taken since the last read. */
export type GcWindow = { ms: number; maxMs: number };

/** The process's CPU, ms, since it started. */
const processCpuMs = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

/** Every core's counted time (user, nice, sys, idle, irq), summed, ms, and how many cores. */
const machineCpu = (): MachineCpu => {
  const all = cpus();
  let ms = 0;
  for (const { times } of all) ms += times.user + times.nice + times.sys + times.idle + times.irq;
  return { ms, cores: all.length };
};

/** GC pauses summed, and the longest — read and emptied by whoever owns the window. */
export class GcTally {
  private ms = 0;
  private count = 0;
  private maxMs = 0;

  add(ms: number): void {
    this.ms += ms;
    this.count += 1;
    if (ms > this.maxMs) this.maxMs = ms;
  }

  take(): { ms: number; count: number; maxMs: number } {
    const taken = { ms: Math.round(this.ms), count: this.count, maxMs: Math.round(this.maxMs) };
    this.ms = 0; this.count = 0; this.maxMs = 0;
    return taken;
  }
}

/** The loop window's pauses, and the health sampler's (a different clock, so a different tally). */
const windowGc = new GcTally();
const sampleGc = new GcTally();

/** GC pause time since the last call — what `sampleHealth` writes as the `gc` measure. */
export function takeGcSample(): { ms: number; count: number; maxMs: number } {
  return sampleGc.take();
}

/**
 * One GC pause: summed into both windows, and — when it alone was a second or more — a line of its
 * own, because a pause that long is a stall the loop-delay window would otherwise blame on nobody.
 */
export function noteGcPause(ms: number, kind: string): void {
  windowGc.add(ms);
  sampleGc.add(ms);
  if (ms >= GC_PAUSE_WARN_MS) log.warn('process.gc-pause', { ms: Math.round(ms), kind });
}

/** The longest tick gap of a window, with what each counter said across it. */
type Gap = { gapMs: number; cpuMs: number; machineMs: number; cores: number };
const NO_GAP: Gap = { gapMs: 0, cpuMs: 0, machineMs: 0, cores: 1 };

/**
 * A delay histogram read in windows, each told apart as a stall or a sleep.
 *
 * Why the CPU is read across the LONGEST GAP between ticks, not across the window (steady-console
 * phase 6, N-55): a busy hub burns about 13 CPU-seconds a minute, which would hide a 30 s sleep in
 * a window-wide ratio. And why the MACHINE's counters as well as the process's (N-65): a block on a
 * synchronous child (`spawnSync`, `execFileSync`) burns no CPU in this process while the machine is
 * awake — it is a stall, never a suspend. A sleep is the one gap across which neither counted: the
 * hub's 492 s, 276 s and 530 s "stalls" matched the power log to the second.
 *
 * `tick()` is called every `PROBE_TICK_MS`; `reading()` answers the last COMPLETE
 * window — so a stall stays visible for a whole window after it ended rather
 * than being averaged away — and the window still running until one closes.
 */
export class LoopDelayWindow {
  private readonly histogram: DelayHistogram;
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly onClose: (reading: LoopDelayReading) => void;
  private readonly cpu: () => number;
  private readonly machine: () => MachineCpu;
  private readonly gc: () => GcWindow;
  private since: number;
  private last: LoopDelayReading | null = null;
  private tickedAt: number;
  private tickCpu: number;
  private tickMachine: number;
  private longest: Gap = NO_GAP;
  private deferred = false;

  constructor(
    histogram: DelayHistogram,
    options: {
      now?: () => number;
      windowMs?: number;
      onClose?: (reading: LoopDelayReading) => void;
      /** The process's cumulative CPU, ms. */
      cpu?: () => number;
      /** The machine's cumulative CPU over every core, ms, with the core count. */
      machine?: () => MachineCpu;
      /** The window's GC pauses, read and emptied at close. */
      gc?: () => GcWindow;
    } = {},
  ) {
    this.histogram = histogram;
    this.now = options.now ?? Date.now;
    this.cpu = options.cpu ?? processCpuMs;
    this.machine = options.machine ?? machineCpu;
    this.gc = options.gc ?? (() => windowGc.take());
    this.windowMs = options.windowMs ?? LOOP_DELAY_WINDOW_MS;
    this.onClose = options.onClose ?? (() => undefined);
    this.since = this.now();
    this.tickedAt = this.since;
    this.tickCpu = this.cpu();
    this.tickMachine = this.machine().ms;
  }

  /** One tick of the probe's clock: keep the window's longest gap with the CPU each counter counted across it. */
  tick(): void {
    const at = this.now();
    const cpu = this.cpu();
    const machine = this.machine();
    const gapMs = at - this.tickedAt;
    if (gapMs > this.longest.gapMs) {
      this.longest = {
        gapMs, cores: Math.max(1, machine.cores),
        cpuMs: Math.max(0, cpu - this.tickCpu), machineMs: Math.max(0, machine.ms - this.tickMachine),
      };
    }
    this.tickedAt = at;
    this.tickCpu = cpu;
    this.tickMachine = machine.ms;
  }

  /** Close the running window if it has run its length. Idempotent inside a window. */
  rotate(): void {
    const at = this.now();
    if (at - this.since < this.windowMs) return;
    // The tick that saw a long gap can run before the histogram's own timer has taken the sample the
    // gap caused (both are overdue after a sleep): close one tick later, once, so they meet.
    if (!this.deferred && this.longest.gapMs > this.histogram.max / 1e6 + 2 * PROBE_TICK_MS) {
      this.deferred = true;
      return;
    }
    this.deferred = false;
    const closed = this.current(at);
    this.histogram.reset();
    this.since = at;
    const gc = this.gc();
    const gap = this.longest;
    this.longest = NO_GAP;
    if (!closed) return;
    closed.gcMs = Math.round(gc.ms);
    closed.gcMaxMs = Math.round(gc.maxMs);
    closed.gapMs = gap.gapMs;
    closed.cpuMs = Math.round(gap.cpuMs);
    closed.machineMs = Math.round(gap.machineMs);
    closed.suspend = isSuspend(closed.maxSeconds * 1000, gap);
    this.last = closed;
    this.onClose(closed);
  }

  reading(): LoopDelayReading | undefined {
    this.rotate();
    return this.last ?? this.current(this.now()) ?? undefined;
  }

  /** The running window, or null when it holds no sample yet. */
  private current(at: number): LoopDelayReading | null {
    const { max, mean } = this.histogram;
    if (!Number.isFinite(mean) || !Number.isFinite(max) || max <= 0) return null;
    return {
      maxSeconds: max / 1e9,
      p99Seconds: this.histogram.percentile(99) / 1e9,
      meanSeconds: mean / 1e9,
      windowMs: at - this.since,
      gapMs: 0, cpuMs: 0, machineMs: 0, gcMs: 0, gcMaxMs: 0, suspend: false,
    };
  }
}

/** The window's max is matched by a gap across which the process and the machine's cores both counted next to nothing. */
function isSuspend(maxMs: number, gap: Gap): boolean {
  if (maxMs < LOOP_STALL_WARN_MS || gap.gapMs < SUSPEND_MATCH * maxMs) return false;
  return gap.cpuMs < SUSPEND_CPU_SHARE * gap.gapMs && gap.machineMs < SUSPEND_CPU_SHARE * gap.gapMs * gap.cores;
}

/** A closed window as its log line: `process.suspend` (info) or `process.loop-stall` (warn); a quiet window writes nothing. */
export function reportWindow(reading: LoopDelayReading): void {
  const maxMs = Math.round(reading.maxSeconds * 1000);
  if (maxMs < LOOP_STALL_WARN_MS) return;
  const fields = {
    maxMs,
    p99Ms: Math.round(reading.p99Seconds * 1000),
    windowMs: reading.windowMs,
    gapMs: reading.gapMs,
    cpuMs: reading.cpuMs,
    machineMs: reading.machineMs,
    gcMs: reading.gcMs,
    gcMaxMs: reading.gcMaxMs,
  };
  if (reading.suspend) log.info('process.suspend', fields);
  else log.warn('process.loop-stall', fields);
}

/** `entry.detail.kind` (node 20+) or `entry.kind`, named. */
function gcKindOf(entry: { kind?: number; detail?: { kind?: number } }): string {
  const kind = entry.detail?.kind ?? entry.kind;
  const c = perfConstants;
  if (kind === c.NODE_PERFORMANCE_GC_MAJOR) return 'major';
  if (kind === c.NODE_PERFORMANCE_GC_MINOR) return 'minor';
  if (kind === c.NODE_PERFORMANCE_GC_INCREMENTAL) return 'incremental';
  if (kind === c.NODE_PERFORMANCE_GC_WEAKCB) return 'weakcb';
  return 'unknown';
}

/**
 * Every GC pause as it happens — observing holds no handle open.
 *
 * The single-type form, `type: 'gc'`, and never the `entryTypes` list: the two deliver the same
 * entries, but a list of string literals is an argv to `test/never-push.test.ts` (in a comment
 * too), and `gc` is a git verb it bans in every server file.
 */
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) noteGcPause(entry.duration, gcKindOf(entry as never));
  }).observe({ type: 'gc' });
} catch {
  /* a build without gc entries reports no pauses — absent, never zero is for the sampler to say */
}

/**
 * The live histogram, started once.
 *
 * Sampled continuously rather than measured per scrape: a `setTimeout` round
 * trip taken at scrape time measures the moment the scrape ran, which is the
 * one moment the loop is certainly busy with the scrape. The monitor holds no
 * handle that keeps the process alive; the rotation clock is unref'd.
 */
const loopDelay = (() => {
  try {
    const monitor = monitorEventLoopDelay({ resolution: 20 });
    monitor.enable();
    const window = new LoopDelayWindow(monitor, {
      onClose: reportWindow,
    });
    // One clock: the gap to the last tick is measured, then the window closes if it has run its length.
    setInterval(() => { window.tick(); window.rotate(); }, PROBE_TICK_MS).unref();
    return window;
  } catch {
    return null;
  }
})();

/** The last complete window's delay, or `undefined` where node cannot measure it. */
export function eventLoopDelay(): LoopDelayReading | undefined {
  return loopDelay?.reading();
}

/** The window's MEAN — what the original gauge reported, now over the window. */
export function eventLoopDelaySeconds(): number | undefined {
  return eventLoopDelay()?.meanSeconds;
}

export function activeHandles(): number | undefined {
  const get = (process as unknown as { _getActiveHandles?: () => unknown[] })._getActiveHandles;
  if (typeof get !== 'function') return undefined;
  try {
    return get.call(process).length;
  } catch {
    return undefined;
  }
}
