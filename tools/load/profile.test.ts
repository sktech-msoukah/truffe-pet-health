import { describe, expect, it } from 'vitest';

import {
  IMPORT_DURATION_ROUTE,
  analyseCapacity,
  availableConcurrency,
  budgetVerdict,
  buildReport,
  classStats,
  detectCold,
  percentile,
  percentiles,
  routeStats,
  totals,
  type Sample,
} from './profile.ts';

const s = (over: Partial<Sample> & Pick<Sample, 'route' | 'ms' | 'startedAtMs'>): Sample => ({
  cls: 'read',
  phase: 'measure',
  status: 200,
  ...over,
});

describe('percentile (nearest rank)', () => {
  it('returns 0 for an empty list', () => {
    expect(percentile([], 95)).toBe(0);
  });
  it('p50/p95/p99 of 1..100', () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(v, 50)).toBe(50);
    expect(percentile(v, 95)).toBe(95);
    expect(percentile(v, 99)).toBe(99);
    expect(percentile(v, 100)).toBe(100);
  });
  it('does not depend on the input order and handles one value', () => {
    expect(percentile([9, 1, 5], 50)).toBe(5);
    expect(percentile([7], 99)).toBe(7);
  });
  it('percentiles() adds n, max and mean', () => {
    const p = percentiles([10, 20, 30, 40]);
    expect(p).toMatchObject({ n: 4, max: 40, mean: 25, p50: 20 });
  });
});

describe('routeStats', () => {
  it('counts 2xx, 429, 5xx, other 4xx and failures; times only 2xx; ignores warm-up and cleanup', () => {
    const rows: Sample[] = [
      s({ route: 'A', ms: 100, startedAtMs: 0, phase: 'warmup' }),
      s({ route: 'A', ms: 100, startedAtMs: 1000 }),
      s({ route: 'A', ms: 200, startedAtMs: 2000 }),
      s({ route: 'A', ms: 5, startedAtMs: 3000, status: 429 }),
      s({ route: 'A', ms: 900, startedAtMs: 4000, status: 503 }),
      s({ route: 'A', ms: 50, startedAtMs: 5000, status: 404 }),
      s({ route: 'A', ms: 15000, startedAtMs: 6000, status: 0 }),
      s({ route: 'A', ms: 1, startedAtMs: 7000, phase: 'cleanup', status: 204 }),
    ];
    const [a] = routeStats(rows);
    expect(a).toMatchObject({
      route: 'A',
      requests: 6,
      ok: 2,
      throttles: 1,
      serverErrors: 1,
      clientErrors: 1,
      failures: 1,
    });
    expect(a?.warm.n).toBe(2);
    expect(a?.warm.p95).toBe(200);
    expect(totals(routeStats(rows))).toMatchObject({ requests: 6, throttles: 1, serverErrors: 1 });
  });
});

describe('detectCold', () => {
  const warmRows = (route: string, from: number, n: number, ms = 100): Sample[] =>
    Array.from({ length: n }, (_, i) => s({ route, ms, startedAtMs: from + i * 1000 }));

  it('flags a slow first request of a route', () => {
    const rows = [s({ route: 'A', ms: 1800, startedAtMs: 0 }), ...warmRows('A', 1000, 20)];
    expect([...detectCold(rows)]).toEqual([0]);
  });
  it('does not flag a first request that is as fast as the others', () => {
    const rows = [s({ route: 'A', ms: 120, startedAtMs: 0 }), ...warmRows('A', 1000, 20)];
    expect(detectCold(rows).size).toBe(0);
  });
  it('flags a slow request after an idle gap of 5 minutes, not a slow one in the middle of traffic', () => {
    const rows = [
      ...warmRows('A', 0, 10),
      s({ route: 'A', ms: 1500, startedAtMs: 10_000 + 6 * 60_000 }),
      s({ route: 'A', ms: 1500, startedAtMs: 10_000 + 6 * 60_000 + 1000 }),
      ...warmRows('A', 10_000 + 6 * 60_000 + 2000, 5),
    ];
    const cold = [...detectCold(rows)];
    expect(cold).toEqual([10]);
  });
  it('keeps routes apart', () => {
    const rows = [
      s({ route: 'A', ms: 2000, startedAtMs: 0 }),
      ...warmRows('A', 500, 10),
      s({ route: 'B', ms: 100, startedAtMs: 0 }),
      ...warmRows('B', 500, 10),
    ];
    expect(detectCold(rows).size).toBe(1);
  });
  it('honours a cold header and excludes cold samples from the warm percentiles', () => {
    const rows = [
      ...warmRows('A', 0, 10),
      s({ route: 'A', ms: 3000, startedAtMs: 20_000, coldHeader: true }),
    ];
    const [a] = routeStats(rows);
    expect(a?.coldStarts).toBe(1);
    expect(a?.all.max).toBe(3000);
    expect(a?.warm.max).toBe(100);
  });
  it('the warm-up absorbs the first request, so the measured phase shows none', () => {
    const rows = [
      s({ route: 'A', ms: 2000, startedAtMs: 0, phase: 'warmup' }),
      ...warmRows('A', 1000, 10),
    ];
    const [a] = routeStats(rows);
    expect(a?.coldStarts).toBe(0);
    expect(buildReport(rows, { startedAt: 'x', measureMs: 10_000 }).coldStartsWarmup).toBe(1);
  });
});

describe('budgetVerdict (LA-08)', () => {
  const many = (cls: 'read' | 'write', ms: number, n: number): Sample[] =>
    Array.from({ length: n }, (_, i) =>
      s({ route: `${cls}-r`, cls, ms: ms + (i % 5), startedAtMs: 1000 + i * 500 }),
    );
  it('passes at 400 / 800 ms and fails above, excluding upload-class routes', () => {
    const ok = budgetVerdict([...many('read', 390, 40), ...many('write', 790, 40)]);
    expect(ok.reads.pass).toBe(true);
    expect(ok.writes.pass).toBe(true);
    const bad = budgetVerdict([
      ...many('read', 450, 40),
      ...many('write', 100, 40),
      s({ route: 'POST /v1/documents/uploads', cls: 'upload', ms: 905, startedAtMs: 1 }),
    ]);
    expect(bad.reads.pass).toBe(false);
    expect(bad.writes.pass).toBe(true);
  });
  it('fails a class with no sample', () => {
    expect(budgetVerdict([]).reads.pass).toBe(false);
    expect(classStats([], 'write').n).toBe(0);
  });
});

describe('analyseCapacity', () => {
  const base = {
    measuredRps: 4,
    meanMs: 120,
    p95Ms: 300,
    writeShare: 0.3,
    accountConcurrency: 10,
    reservedConcurrency: 1,
    scale: 10,
    importsTarget: 50,
    importDurationsMs: [20_000, 30_000, 40_000],
    pagesPerImport: 3,
    invocationsPerImportInParallel: 3,
  };
  it("applies Little's law and the available concurrency", () => {
    expect(availableConcurrency(10, 1)).toBe(9);
    expect(availableConcurrency(10, 20)).toBe(0);
    const a = analyseCapacity(base);
    expect(a.api.concurrencyNow).toBe(0.48);
    expect(a.api.concurrencyScaled).toBe(4.8);
    expect(a.api.concurrencyScaledP95).toBe(12);
    expect(a.api.available).toBe(9);
    expect(a.api.verdict).toBe('tight');
    expect(a.api.scaledWritesPerSecond).toBe(12);
  });
  it('says fits / exceeds at the extremes and checks the table WCU', () => {
    expect(analyseCapacity({ ...base, meanMs: 40, p95Ms: 60 }).api.verdict).toBe('fits');
    expect(analyseCapacity({ ...base, meanMs: 400, p95Ms: 900 }).api.verdict).toBe('exceeds');
    expect(analyseCapacity({ ...base, tableWcu: 8 }).api.tableWcuVerdict).toBe('exceeds');
    expect(analyseCapacity({ ...base, tableWcu: 25 }).api.tableWcuVerdict).toBe('fits');
  });
  it('50 imports: waves, duration and the no-data case', () => {
    const a = analyseCapacity(base);
    expect(a.imports).toMatchObject({
      slotsDemanded: 150,
      available: 9,
      waves: 17,
      meanDurationMs: 30_000,
      estimatedCompletionMs: 510_000,
      verdict: 'queues',
    });
    expect(analyseCapacity({ ...base, importDurationsMs: [] }).imports.verdict).toBe('no-data');
    expect(
      analyseCapacity({ ...base, importsTarget: 2, invocationsPerImportInParallel: 1 }).imports
        .verdict,
    ).toBe('fits');
    expect(
      analyseCapacity({ ...base, reservedConcurrency: 10 }).imports.estimatedCompletionMs,
    ).toBe(-1);
  });
});

describe('buildReport', () => {
  it('derives the rate, the write share and the import durations from the samples', () => {
    const rows: Sample[] = [];
    for (let i = 0; i < 40; i += 1)
      rows.push(s({ route: 'R', ms: 100, startedAtMs: 1000 + i * 250 }));
    for (let i = 0; i < 10; i += 1)
      rows.push(s({ route: 'W', cls: 'write', ms: 200, startedAtMs: 1100 + i * 250 }));
    rows.push({
      route: IMPORT_DURATION_ROUTE,
      cls: 'import',
      phase: 'measure',
      status: 200,
      ms: 25_000,
      startedAtMs: 5000,
    });
    rows.push(s({ route: 'GET /v1/imports/{id}', cls: 'poll', ms: 30, startedAtMs: 6000 }));
    const rep = buildReport(rows, { startedAt: 't', measureMs: 10_000, scale: 10 });
    expect(rep.capacity.imports.meanDurationMs).toBe(25_000);
    expect(rep.capacity.api.scaledWritesPerSecond).toBeCloseTo((10 / 50) * 5 * 10, 1);
    expect(rep.budgets.reads.pass).toBe(true);
    expect(rep.totals.requests).toBe(50);
    expect(rep.coldStartMethod).toContain('No client-visible marker');
  });
});
