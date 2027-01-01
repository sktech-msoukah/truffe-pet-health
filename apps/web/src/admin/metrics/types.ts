import type { MetricsResponse } from '@truffe-pet-health/shared/api/metrics';
export type { MetricsResponse };
export type DurationPercentile = MetricsResponse['current']['imports']['medianSeconds'];
