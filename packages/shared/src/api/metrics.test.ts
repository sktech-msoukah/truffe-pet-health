import { describe, expect, it } from 'vitest';
import { MetricsQuerySchema, MetricsResponseSchema, MonthMetricsSchema } from './metrics.ts';

const mv = { value: 1 };
const nr = { numerator: null, denominator: null, value: null, reason: 'not_collected' as const };
const month = (m: string) => ({
  month: m,
  signups: mv,
  verifiedUsers: mv,
  monthlyActiveUsers: mv,
  petsCreated: { dog: mv, cat: mv, ferret: mv },
  imports: {
    submitted: mv,
    ready: mv,
    failed: mv,
    confirmed: mv,
    successRate: nr,
    failureRate: nr,
    medianSeconds: { upperBoundSeconds: 45, overMax: false },
    p95Seconds: { upperBoundSeconds: null },
  },
  fieldEditRate: nr,
  remindersSent: { inapp: mv, email: { value: null, reason: 'email_disabled' as const } },
  email: { sent: mv, bounces: mv, complaints: mv, bounceRate: nr, complaintRate: nr },
  exportRequests: mv,
  deletionRequests: mv,
  travelChecks: { quick: mv, trip: mv, total: mv },
});
const goal = (id: string) => ({
  id,
  kind: 'ratio',
  ratio: nr,
  target: { comparator: 'gte', value: 0.6 },
  status: 'not_enough_data',
});
const response = {
  month: '2027-02',
  previousMonth: '2027-01',
  collectedFrom: '2027-01-10T10:02:11Z',
  collection: 'enabled',
  current: month('2027-02'),
  previous: month('2027-01'),
  stock: {
    since: null,
    verifiedUsers: mv,
    pets: { dog: mv, cat: mv, ferret: mv },
    usersWithTrip: mv,
  },
  aiSpend: { month: '2027-02', spentUsd: 0.41, capUsd: 10, ratio: 0.041 },
  goals: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8'].map(goal),
  benchmark: null,
};

describe('[FR-206] metrics schemas', () => {
  it('[FR-206] query month is optional and strict', () => {
    expect(MetricsQuerySchema.safeParse({}).success).toBe(true);
    expect(MetricsQuerySchema.safeParse({ month: '2027-02' }).success).toBe(true);
    expect(MetricsQuerySchema.safeParse({ month: '2027-13' }).success).toBe(false);
    expect(MetricsQuerySchema.safeParse({ month: '2027-02', x: 1 }).success).toBe(false);
  });
  it('[FR-206] parses a full response', () => {
    expect(MetricsResponseSchema.safeParse(response).success).toBe(true);
    expect(MonthMetricsSchema.safeParse(response.current).success).toBe(true);
  });
  it('[NFR-021] rejects extra keys (no personal data) and wrong goal count', () => {
    expect(MetricsResponseSchema.safeParse({ ...response, email: 'a@b.c' }).success).toBe(false);
    expect(
      MetricsResponseSchema.safeParse({ ...response, goals: response.goals.slice(1) }).success,
    ).toBe(false);
    expect(
      MetricsResponseSchema.safeParse({
        ...response,
        goals: response.goals.map((g) => ({ ...g, id: 'G9' })),
      }).success,
    ).toBe(false);
  });
});
