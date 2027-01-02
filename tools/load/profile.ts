/**
 * Load profile maths (011 T044, LA-08, CL-22, NFR-008, NFR-001). Pure functions, no I/O.
 *
 * Input: the raw samples written by run.ts. Output: p50/p95/p99 per route, throttle (429) and 5xx counts,
 * cold-start detection, and the inputs of the 10x / 50-concurrent-imports capacity analysis.
 *
 * Latency rules (documented in README.md):
 *  - Only samples of the `measure` phase count. `warmup` and `cleanup` samples are kept in the raw file only.
 *  - Percentiles use successful answers (2xx). A 429 or a 5xx is usually much faster or slower than a real answer and
 *    would distort the figure, so they are counted, not timed. Other 4xx are counted as `clientErrors`.
 *  - Percentiles are nearest-rank (same as `p95` in tests/acceptance/identity/helpers.ts).
 *  - NFR-001 figures ("excluding cold starts") drop the samples flagged as cold (see `detectCold`).
 */

export type Phase = 'setup' | 'warmup' | 'measure' | 'cleanup';
/**
 * read / write: the CL-22 mix (budgets apply). upload: the upload and import flows (POST /v1/documents/uploads, S3 POST,
 * POST /v1/imports, submit). poll: status polls of imports and documents (not budgeted). import: the one synthetic sample
 * per import (route IMPORT_DURATION_ROUTE), whose `ms` is submit to terminal status.
 */
export type RouteClass = 'read' | 'write' | 'upload' | 'poll' | 'import';

export const IMPORT_DURATION_ROUTE = 'IMPORT submit-to-terminal';

export interface Sample {
  /** Stable route label without ids, e.g. `GET /v1/dashboard`. */
  readonly route: string;
  readonly cls: RouteClass;
  readonly phase: Phase;
  /** HTTP status, or 0 when the request failed before an answer (timeout, network). */
  readonly status: number;
  /** Client-side latency in ms (time to the end of the body). */
  readonly ms: number;
  /** Start time, ms since the start of the run. */
  readonly startedAtMs: number;
  /** True when the server said so in a response header (`x-cold-start: 1` or similar), if it ever does. */
  readonly coldHeader?: boolean;
}

export interface RouteStats {
  readonly route: string;
  readonly cls: RouteClass;
  /** All samples of the route in the measure phase. */
  readonly requests: number;
  /** 2xx answers. */
  readonly ok: number;
  readonly throttles: number;
  readonly serverErrors: number;
  readonly clientErrors: number;
  /** status 0: timeout or network error. */
  readonly failures: number;
  readonly coldStarts: number;
  /** Percentiles over 2xx answers, cold starts included. */
  readonly all: Percentiles;
  /** Percentiles over 2xx answers, cold starts excluded (the NFR-001 figure). */
  readonly warm: Percentiles;
}

export interface Percentiles {
  readonly n: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly mean: number;
}

export const EMPTY_PERCENTILES: Percentiles = { n: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };

/** Nearest-rank percentile of an unsorted list (0 for an empty list). `p` in 0..100. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] ?? 0;
}

export function percentiles(values: readonly number[]): Percentiles {
  if (values.length === 0) return EMPTY_PERCENTILES;
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    n: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    max: Math.max(...values),
    mean: sum / values.length,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Cold starts
// ---------------------------------------------------------------------------------------------------------

export interface ColdOptions {
  /** A request after this much idle time on the same route is a cold candidate. Default 5 min. */
  readonly idleGapMs?: number;
  /** A candidate is cold when it is slower than factor x the warm median. Default 3. */
  readonly factor?: number;
  /** ... and at least this many ms slower than the warm median. Default 400. */
  readonly minExtraMs?: number;
}

/**
 * Cold-start detection. API Gateway and Lambda expose no cold-start marker to the client, so it is inferred:
 *  1. if a sample carries `coldHeader`, it is cold;
 *  2. otherwise a sample is a CANDIDATE when it is the first 2xx of its route in the run (the warm-up is included
 *     for this purpose) or follows an idle gap of at least `idleGapMs` on that route;
 *  3. a candidate is cold when it is slower than max(factor x warm median, warm median + minExtraMs), the warm
 *     median being the median of the non-candidate 2xx samples of the same route.
 * Returns the indexes (in the given array) of the cold samples. It is a heuristic: the report states it.
 */
export function detectCold(samples: readonly Sample[], opts: ColdOptions = {}): Set<number> {
  const idleGapMs = opts.idleGapMs ?? 5 * 60_000;
  const factor = opts.factor ?? 3;
  const minExtraMs = opts.minExtraMs ?? 400;
  const cold = new Set<number>();
  const byRoute = new Map<string, number[]>();
  samples.forEach((s, i) => {
    if (s.phase === 'cleanup' || s.phase === 'setup') return;
    const list = byRoute.get(s.route) ?? [];
    list.push(i);
    byRoute.set(s.route, list);
  });
  for (const indexes of byRoute.values()) {
    const ordered = [...indexes].sort(
      (a, b) => (samples[a]?.startedAtMs ?? 0) - (samples[b]?.startedAtMs ?? 0),
    );
    const candidates = new Set<number>();
    let last: number | undefined;
    let seenOk = false;
    for (const i of ordered) {
      const s = samples[i];
      if (s === undefined) continue;
      if (s.coldHeader === true) cold.add(i);
      const ok = s.status >= 200 && s.status < 300;
      if (ok && !seenOk) {
        candidates.add(i);
        seenOk = true;
      } else if (last !== undefined && s.startedAtMs - last >= idleGapMs) {
        candidates.add(i);
      }
      last = s.startedAtMs;
    }
    const warmMs = ordered
      .filter((i) => !candidates.has(i) && !cold.has(i))
      .map((i) => samples[i])
      .filter((s): s is Sample => s !== undefined && s.status >= 200 && s.status < 300)
      .map((s) => s.ms);
    if (warmMs.length === 0) continue;
    const median = percentile(warmMs, 50);
    const threshold = Math.max(median * factor, median + minExtraMs);
    for (const i of candidates) {
      const s = samples[i];
      if (s !== undefined && s.status >= 200 && s.status < 300 && s.ms > threshold) cold.add(i);
    }
  }
  return cold;
}

// ---------------------------------------------------------------------------------------------------------
// Per-route statistics
// ---------------------------------------------------------------------------------------------------------

export function routeStats(samples: readonly Sample[], opts: ColdOptions = {}): RouteStats[] {
  const cold = detectCold(samples, opts);
  const groups = new Map<string, { cls: RouteClass; idx: number[] }>();
  samples.forEach((s, i) => {
    if (s.phase !== 'measure') return;
    const g = groups.get(s.route) ?? { cls: s.cls, idx: [] };
    g.idx.push(i);
    groups.set(s.route, g);
  });
  const out: RouteStats[] = [];
  for (const [route, g] of groups) {
    const rows = g.idx.map((i) => ({ s: samples[i]!, cold: cold.has(i) }));
    const ok = rows.filter((r) => r.s.status >= 200 && r.s.status < 300);
    out.push({
      route,
      cls: g.cls,
      requests: rows.length,
      ok: ok.length,
      throttles: rows.filter((r) => r.s.status === 429).length,
      serverErrors: rows.filter((r) => r.s.status >= 500).length,
      clientErrors: rows.filter((r) => r.s.status >= 400 && r.s.status < 500 && r.s.status !== 429)
        .length,
      failures: rows.filter((r) => r.s.status === 0).length,
      coldStarts: rows.filter((r) => r.cold).length,
      all: percentiles(ok.map((r) => r.s.ms)),
      warm: percentiles(ok.filter((r) => !r.cold).map((r) => r.s.ms)),
    });
  }
  return out.sort((a, b) => (a.route < b.route ? -1 : 1));
}

/** Percentiles of a whole class (reads, writes, uploads, imports), warm 2xx answers of the measure phase. */
export function classStats(
  samples: readonly Sample[],
  cls: RouteClass,
  opts: ColdOptions = {},
): Percentiles {
  const cold = detectCold(samples, opts);
  const ms: number[] = [];
  samples.forEach((s, i) => {
    if (s.phase === 'measure' && s.cls === cls && s.status >= 200 && s.status < 300 && !cold.has(i))
      ms.push(s.ms);
  });
  return percentiles(ms);
}

export interface Totals {
  readonly requests: number;
  readonly throttles: number;
  readonly serverErrors: number;
  readonly clientErrors: number;
  readonly failures: number;
  readonly coldStarts: number;
}

export function totals(stats: readonly RouteStats[]): Totals {
  const sum = (f: (s: RouteStats) => number): number => stats.reduce((a, s) => a + f(s), 0);
  return {
    requests: sum((s) => s.requests),
    throttles: sum((s) => s.throttles),
    serverErrors: sum((s) => s.serverErrors),
    clientErrors: sum((s) => s.clientErrors),
    failures: sum((s) => s.failures),
    coldStarts: sum((s) => s.coldStarts),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Budgets (SC of LA-08)
// ---------------------------------------------------------------------------------------------------------

export const READ_P95_BUDGET_MS = 400;
export const WRITE_P95_BUDGET_MS = 800;

export interface BudgetVerdict {
  readonly reads: { p95: number; budget: number; n: number; pass: boolean };
  readonly writes: { p95: number; budget: number; n: number; pass: boolean };
}

/** LA-08: reads <= 400 ms p95 and writes <= 800 ms p95, cold starts excluded. A class with no sample fails. */
export function budgetVerdict(samples: readonly Sample[], opts: ColdOptions = {}): BudgetVerdict {
  const r = classStats(samples, 'read', opts);
  const w = classStats(samples, 'write', opts);
  return {
    reads: {
      p95: r.p95,
      budget: READ_P95_BUDGET_MS,
      n: r.n,
      pass: r.n > 0 && r.p95 <= READ_P95_BUDGET_MS,
    },
    writes: {
      p95: w.p95,
      budget: WRITE_P95_BUDGET_MS,
      n: w.n,
      pass: w.n > 0 && w.p95 <= WRITE_P95_BUDGET_MS,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Capacity analysis inputs (10x and 50 concurrent imports), by analysis only
// ---------------------------------------------------------------------------------------------------------

export interface CapacityInput {
  /** Measured request rate of the measure phase (answered requests per second). */
  readonly measuredRps: number;
  /** Mean and p95 latency over all routes (2xx, ms). */
  readonly meanMs: number;
  readonly p95Ms: number;
  /** Measured share of writes among requests (0..1). */
  readonly writeShare: number;
  /** Account Lambda concurrency limit (10, shared with prod) and what is already taken by other consumers. */
  readonly accountConcurrency: number;
  readonly reservedConcurrency: number;
  /** Scale factor of the month-12 peak (10 = 10,000 MAU). */
  readonly scale: number;
  /** Import figures: count to analyse (50), measured submit-to-terminal durations (ms), pages per import. */
  readonly importsTarget: number;
  readonly importDurationsMs: readonly number[];
  readonly pagesPerImport: number;
  /** Lambda invocations of one import that can run at the same time (upper bound = pages; 1 = serial worker). */
  readonly invocationsPerImportInParallel: number;
  /** Provisioned write capacity of the table in the run, when known (dev: 8 WCU); omitted for on-demand. */
  readonly tableWcu?: number;
}

export interface CapacityAnalysis {
  readonly api: {
    /** Little's law: in-flight requests = arrival rate x latency. */
    readonly concurrencyNow: number;
    readonly concurrencyNowP95: number;
    readonly concurrencyScaled: number;
    readonly concurrencyScaledP95: number;
    readonly available: number;
    readonly verdict: 'fits' | 'tight' | 'exceeds';
    /** Estimated DynamoDB write capacity units per second at scale, 1 WCU per write item (upper bound, 1 KB items). */
    readonly scaledWritesPerSecond: number;
    readonly tableWcuVerdict?: 'fits' | 'exceeds';
  };
  readonly imports: {
    readonly target: number;
    readonly meanDurationMs: number;
    readonly p95DurationMs: number;
    readonly slotsDemanded: number;
    readonly available: number;
    /** Waves needed when only `available` invocations can run at once. */
    readonly waves: number;
    readonly estimatedCompletionMs: number;
    readonly verdict: 'fits' | 'queues' | 'no-data';
  };
  readonly assumptions: readonly string[];
}

/** Lambda concurrency left for the app: limit minus what other consumers hold (never below 0). */
export function availableConcurrency(limit: number, reserved: number): number {
  return Math.max(0, limit - reserved);
}

export function analyseCapacity(input: CapacityInput): CapacityAnalysis {
  const available = availableConcurrency(input.accountConcurrency, input.reservedConcurrency);
  const now = input.measuredRps * (input.meanMs / 1000);
  const nowP95 = input.measuredRps * (input.p95Ms / 1000);
  const scaled = now * input.scale;
  const scaledP95 = nowP95 * input.scale;
  const apiVerdict: 'fits' | 'tight' | 'exceeds' =
    scaledP95 <= available * 0.7 ? 'fits' : scaled <= available ? 'tight' : 'exceeds';
  const scaledWrites = input.measuredRps * input.writeShare * input.scale;
  const durations = input.importDurationsMs;
  const meanDur =
    durations.length === 0 ? 0 : durations.reduce((a, b) => a + b, 0) / durations.length;
  const p95Dur = percentile(durations, 95);
  const slots = input.importsTarget * Math.max(1, input.invocationsPerImportInParallel);
  const waves = available === 0 ? Number.POSITIVE_INFINITY : Math.ceil(slots / available);
  const importVerdict: 'fits' | 'queues' | 'no-data' =
    durations.length === 0 ? 'no-data' : slots <= available ? 'fits' : 'queues';
  return {
    api: {
      concurrencyNow: round(now),
      concurrencyNowP95: round(nowP95),
      concurrencyScaled: round(scaled),
      concurrencyScaledP95: round(scaledP95),
      available,
      verdict: apiVerdict,
      scaledWritesPerSecond: round(scaledWrites),
      ...(input.tableWcu === undefined
        ? {}
        : {
            tableWcuVerdict:
              scaledWrites <= input.tableWcu ? ('fits' as const) : ('exceeds' as const),
          }),
    },
    imports: {
      target: input.importsTarget,
      meanDurationMs: Math.round(meanDur),
      p95DurationMs: Math.round(p95Dur),
      slotsDemanded: slots,
      available,
      waves,
      estimatedCompletionMs: Number.isFinite(waves) ? Math.round(waves * meanDur) : -1,
      verdict: importVerdict,
    },
    assumptions: [
      "Little's law: in-flight requests = request rate x latency. Client latency includes the network, so it over-states the Lambda duration (conservative).",
      `Account Lambda concurrency ${input.accountConcurrency}, of which ${input.reservedConcurrency} is held by other consumers (aggregator poller); prod shares the same limit (no reserved concurrency).`,
      'Scale is linear: no caching, no batching, same read/write mix. API Gateway and DynamoDB on-demand maxima are far above these rates and are not the limit.',
      'Writes cost 1 WCU per item (items under 1 KB): an upper bound for the table check.',
      `An import runs up to ${input.invocationsPerImportInParallel} invocation(s) at once (one per page worst case); imports beyond the available slots wait in the queue (waves x mean duration). Retries (the 007 worker retry model) multiply the demand and are not simulated.`,
      'A quota increase of the account Lambda concurrency (FU6-05) changes `accountConcurrency` and is the lever for both verdicts.',
    ],
  };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------------------------------------
// Whole report
// ---------------------------------------------------------------------------------------------------------

export interface RunMeta {
  readonly startedAt: string;
  /** Measure phase length in ms (for the achieved request rate). */
  readonly measureMs: number;
  readonly accountConcurrency?: number;
  readonly reservedConcurrency?: number;
  readonly scale?: number;
  readonly importsTarget?: number;
  readonly pagesPerImport?: number;
  readonly tableWcu?: number;
}

export interface ProfileReport {
  readonly meta: RunMeta;
  readonly routes: RouteStats[];
  readonly totals: Totals;
  readonly budgets: BudgetVerdict;
  readonly capacity: CapacityAnalysis;
  /** Cold starts detected during the warm-up (not in the measured figures). */
  readonly coldStartsWarmup: number;
  readonly coldStartMethod: string;
}

export const COLD_START_METHOD =
  'No client-visible marker exists. A sample is a cold candidate when it is the first 2xx of its route or follows a gap of 5 minutes or more on that route; it is cold when slower than max(3 x warm median, warm median + 400 ms). An x-cold-start response header, if one is ever added, overrides the heuristic.';

/** Builds the full report from raw samples (import durations come from samples with cls `import`). */
export function buildReport(samples: readonly Sample[], meta: RunMeta): ProfileReport {
  const routes = routeStats(samples);
  const apiStats = routes.filter((r) => r.cls === 'read' || r.cls === 'write');
  const measured = samples.filter(
    (s) => s.phase === 'measure' && (s.cls === 'read' || s.cls === 'write'),
  );
  const okMs = measured.filter((s) => s.status >= 200 && s.status < 300).map((s) => s.ms);
  const writes = measured.filter((s) => s.cls === 'write').length;
  const importDurations = samples
    .filter((s) => s.route === IMPORT_DURATION_ROUTE && s.status >= 200 && s.status < 300)
    .map((s) => s.ms);
  const seconds = Math.max(1, meta.measureMs / 1000);
  const capacity = analyseCapacity({
    measuredRps: measured.filter((s) => s.status !== 0).length / seconds,
    meanMs: okMs.length === 0 ? 0 : okMs.reduce((a, b) => a + b, 0) / okMs.length,
    p95Ms: percentile(okMs, 95),
    writeShare: measured.length === 0 ? 0 : writes / measured.length,
    accountConcurrency: meta.accountConcurrency ?? 10,
    reservedConcurrency: meta.reservedConcurrency ?? 1,
    scale: meta.scale ?? 10,
    importsTarget: meta.importsTarget ?? 50,
    importDurationsMs: importDurations,
    pagesPerImport: meta.pagesPerImport ?? 3,
    invocationsPerImportInParallel: meta.pagesPerImport ?? 3,
    ...(meta.tableWcu === undefined ? {} : { tableWcu: meta.tableWcu }),
  });
  const coldSet = detectCold(samples);
  let coldWarm = 0;
  for (const i of coldSet) if (samples[i]?.phase === 'warmup') coldWarm += 1;
  return {
    meta,
    coldStartsWarmup: coldWarm,
    routes,
    totals: totals(apiStats),
    budgets: budgetVerdict(samples),
    capacity,
    coldStartMethod: COLD_START_METHOD,
  };
}
