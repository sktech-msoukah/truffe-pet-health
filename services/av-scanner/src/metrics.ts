// Powertools Metrics of the AV images [PLT-05] [PFR-009] [PFR-010] [NFR-029] (ADR-0009 §8).
// Namespace `Truffe/<env>/AV` (POWERTOOLS_METRICS_NAMESPACE set by the CDK, PFR-014).
// The service dimension is fixed to `av-scanner` for the scanner AND the updater, so the alarms of
// T037 match one dimension set: `ScanResult` {service, status}; `ScanDurationMs` and
// `DefinitionsAgeHours` {service}.
import { Metrics, MetricUnit } from '@aws-lambda-powertools/metrics';
import {
  AV_METRICS_SERVICE,
  AvMetric,
  SCAN_STATUS_DIMENSION,
  avNamespace,
} from '@truffe-pet-health/shared/events/av-metrics';
import type { ScanStatus } from '@truffe-pet-health/shared/events/scan-completed';

export { AV_METRICS_SERVICE, AvMetric, SCAN_STATUS_DIMENSION };

/** `POWERTOOLS_METRICS_NAMESPACE` (set by the CDK) or the namespace derived from `APP_ENV`. */
export function namespaceFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.POWERTOOLS_METRICS_NAMESPACE ?? avNamespace(env.APP_ENV ?? 'dev');
}

export const metrics: Metrics = new Metrics({
  namespace: namespaceFromEnv(),
  serviceName: AV_METRICS_SERVICE,
});

/**
 * One `ScanResult` (count 1, dimension status) and its `ScanDurationMs`. Self-test objects are
 * counted under `SelftestScanResult` instead, so the dev self-test never trips the infected alarm.
 */
export function recordScan(
  status: ScanStatus,
  durationMs: number,
  target: Metrics = metrics,
  selftest = false,
): void {
  const single = target.singleMetric();
  single.addDimension(SCAN_STATUS_DIMENSION, status);
  single.addMetric(
    selftest ? AvMetric.SELFTEST_SCAN_RESULT : AvMetric.SCAN_RESULT,
    MetricUnit.Count,
    1,
  );
  target.addMetric(
    AvMetric.SCAN_DURATION_MS,
    MetricUnit.Milliseconds,
    Math.max(0, Math.round(durationMs)),
  );
}

/** Age of the daily database build in hours (alarm > 48 h, missing data breaching). */
export function recordDefinitionsAge(ageHours: number, target: Metrics = metrics): void {
  target.addMetric(AvMetric.DEFINITIONS_AGE_HOURS, MetricUnit.NoUnit, Math.max(0, ageHours));
}

/** One failed updater run (freshclam error or timeout, invalid set); complements Lambda `Errors`. */
export function recordDefinitionsUpdateError(target: Metrics = metrics): void {
  target.addMetric(AvMetric.DEFINITIONS_UPDATE_ERRORS, MetricUnit.Count, 1);
}

/** Flushes the buffered metrics (EMF); call at the end of every invocation. */
export function flushMetrics(target: Metrics = metrics): void {
  target.publishStoredMetrics();
}
