import { describe, expect, it } from 'vitest';
import * as shared from '../index.ts';
import {
  AV_MAX_OBJECT_BYTES,
  AV_METRICS_SERVICE,
  AvMetric,
  SCAN_STATUS_DIMENSION,
  SELFTEST_PREFIX,
  avNamespace,
} from './av-metrics.ts';

describe('[PLT-05] [PFR-019] AV metric contract (CR-12)', () => {
  it('[PFR-019] builds the Truffe/<env>/AV namespace', () => {
    expect(avNamespace('dev')).toBe('Truffe/dev/AV');
    expect(avNamespace('prod')).toBe('Truffe/prod/AV');
  });

  it('[PFR-019] pins the metric names the alarms and the dashboard depend on', () => {
    expect(AV_METRICS_SERVICE).toBe('av-scanner');
    expect(SCAN_STATUS_DIMENSION).toBe('status');
    expect(AvMetric).toEqual({
      SCAN_RESULT: 'ScanResult',
      SELFTEST_SCAN_RESULT: 'SelftestScanResult',
      SCAN_DURATION_MS: 'ScanDurationMs',
      DEFINITIONS_AGE_HOURS: 'DefinitionsAgeHours',
      DEFINITIONS_UPDATE_ERRORS: 'DefinitionsUpdateErrors',
    });
  });

  it('[PFR-011] keeps the self-test prefix inside the scanned uploads/ prefix', () => {
    expect(SELFTEST_PREFIX).toBe('uploads/selftest/');
    expect(SELFTEST_PREFIX.startsWith(shared.SCANNED_PREFIXES[0])).toBe(true);
  });

  it('[PFR-009] matches the clamd StreamMaxLength of 25 MB and is exported from the package', () => {
    expect(AV_MAX_OBJECT_BYTES).toBe(25 * 1024 * 1024);
    expect(shared.AvMetric).toBe(AvMetric);
  });
});
