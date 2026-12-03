import { Metrics } from '@aws-lambda-powertools/metrics';
import { describe, expect, it, vi } from 'vitest';
import {
  AV_METRICS_SERVICE,
  AvMetric,
  namespaceFromEnv,
  flushMetrics,
  metrics,
  recordDefinitionsAge,
  recordScan,
} from './metrics.ts';

function target(): { metrics: Metrics; single: { addDimension: unknown; addMetric: unknown } } {
  const instance = new Metrics({ namespace: 'Truffe/dev/AV', serviceName: AV_METRICS_SERVICE });
  const single = { addDimension: vi.fn(), addMetric: vi.fn() };
  vi.spyOn(instance, 'singleMetric').mockReturnValue(single as unknown as Metrics);
  return { metrics: instance, single };
}

describe('[PLT-05] [PFR-009] [PFR-010] AV metrics (Truffe/<env>/AV)', () => {
  it('[PFR-009] uses the Truffe/<env>/AV namespace', () => {
    expect(namespaceFromEnv({ POWERTOOLS_METRICS_NAMESPACE: 'Truffe/prod/AV' })).toBe(
      'Truffe/prod/AV',
    );
    expect(namespaceFromEnv({ APP_ENV: 'prod' })).toBe('Truffe/prod/AV');
    expect(namespaceFromEnv({})).toBe('Truffe/dev/AV');
    expect(metrics).toBeInstanceOf(Metrics);
  });

  it('[PFR-009] records ScanResult by status and ScanDurationMs', () => {
    const { metrics: m, single } = target();
    const add = vi.spyOn(m, 'addMetric');
    recordScan('infected', 1234.6, m);
    expect(single.addDimension).toHaveBeenCalledWith('status', 'infected');
    expect(single.addMetric).toHaveBeenCalledWith(AvMetric.SCAN_RESULT, 'Count', 1);
    expect(add).toHaveBeenCalledWith(AvMetric.SCAN_DURATION_MS, 'Milliseconds', 1235);
    recordScan('clean', -5, m);
    expect(add).toHaveBeenLastCalledWith(AvMetric.SCAN_DURATION_MS, 'Milliseconds', 0);
  });

  it('[PFR-010] records DefinitionsAgeHours and flushes', () => {
    const { metrics: m } = target();
    const add = vi.spyOn(m, 'addMetric');
    const publish = vi.spyOn(m, 'publishStoredMetrics').mockImplementation(() => m);
    recordDefinitionsAge(5.5, m);
    recordDefinitionsAge(-1, m);
    expect(add).toHaveBeenNthCalledWith(1, AvMetric.DEFINITIONS_AGE_HOURS, 'None', 5.5);
    expect(add).toHaveBeenNthCalledWith(2, AvMetric.DEFINITIONS_AGE_HOURS, 'None', 0);
    flushMetrics(m);
    expect(publish).toHaveBeenCalledOnce();
  });
});
