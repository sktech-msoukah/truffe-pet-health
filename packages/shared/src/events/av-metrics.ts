// CloudWatch metric contract of the AV images [PLT-05] [PFR-009] [PFR-010] [PFR-019] [NFR-029].
// Single source of truth shared by services/av-scanner (emitter) and infra (alarms, dashboard), so a
// rename can never silently detach an alarm from its metric (an alarm on a missing metric with
// NOT_BREACHING never fires).

/** Powertools `service` dimension, shared by the scanner AND the definitions updater. */
export const AV_METRICS_SERVICE = 'av-scanner';

export const AvMetric = {
  /** Count, dimensions {service, status}. Real uploads only (self-test objects excluded). */
  SCAN_RESULT: 'ScanResult',
  /** Count, dimensions {service, status}: scans of the dev self-test objects (no alarm). */
  SELFTEST_SCAN_RESULT: 'SelftestScanResult',
  SCAN_DURATION_MS: 'ScanDurationMs',
  DEFINITIONS_AGE_HOURS: 'DefinitionsAgeHours',
  DEFINITIONS_UPDATE_ERRORS: 'DefinitionsUpdateErrors',
} as const;

export type AvMetricName = (typeof AvMetric)[keyof typeof AvMetric];

/** Dimension of `ScanResult` carrying `clean` | `infected` | `error`. */
export const SCAN_STATUS_DIMENSION = 'status';

/** CloudWatch namespace of the AV metrics for one environment (`dev` | `prod`). */
export function avNamespace(envName: string): string {
  return `Truffe/${envName}/AV`;
}

/** Prefix of the dev self-test objects (data-model §2.2): scanned, but never counted as uploads. */
export const SELFTEST_PREFIX = 'uploads/selftest/';

/** Largest object clamd accepts (`StreamMaxLength` / `MaxFileSize` of config/clamd.conf), in bytes. */
export const AV_MAX_OBJECT_BYTES = 25 * 1024 * 1024;
