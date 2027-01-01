// Default `GET /v1/admin/metrics` answer of the e2e mock [US-070] [FR-206] (011 T025): synthetic figures, no personal
// data. Shape of `MetricsResponse` (contracts/openapi.yaml). Roles support, rules-editor and admin only.
const v = (value: number | null, reason?: string): Record<string, unknown> =>
  reason ? { value, reason } : { value };
const ratio = (num: number, den: number): Record<string, unknown> => ({
  numerator: num,
  denominator: den,
  value: den > 0 ? num / den : null,
});
const species = (d: number, c: number, f: number): Record<string, unknown> => ({
  dog: v(d),
  cat: v(c),
  ferret: v(f),
});

function month(m: string, k: number): Record<string, unknown> {
  return {
    month: m,
    signups: v(10 * k),
    verifiedUsers: v(8 * k),
    monthlyActiveUsers: v(6 * k),
    petsCreated: species(5 * k, 3 * k, k),
    imports: {
      submitted: v(20 * k),
      ready: v(18 * k),
      failed: v(2 * k),
      confirmed: v(15 * k),
      successRate: ratio(18 * k, 20 * k),
      failureRate: ratio(2 * k, 20 * k),
      medianSeconds: { upperBoundSeconds: 30 },
      p95Seconds: { upperBoundSeconds: 90 },
    },
    fieldEditRate: ratio(3 * k, 20 * k),
    remindersSent: { inapp: v(40 * k), email: v(null, 'email_disabled') },
    email: {
      sent: v(null, 'email_disabled'),
      bounces: v(null, 'email_disabled'),
      complaints: v(null, 'email_disabled'),
      bounceRate: { numerator: null, denominator: null, value: null, reason: 'email_disabled' },
      complaintRate: { numerator: null, denominator: null, value: null, reason: 'email_disabled' },
    },
    exportRequests: v(k),
    deletionRequests: v(0),
    travelChecks: { quick: v(4 * k), trip: v(2 * k), total: v(6 * k) },
  };
}

export function metricsResponse(requestedMonth: string | null): Record<string, unknown> {
  const m = requestedMonth ?? '2026-12';
  const [y, mo] = m.split('-').map(Number) as [number, number];
  const prev = new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7);
  const goal = (id: string, status: string): Record<string, unknown> => ({
    id,
    kind: 'ratio',
    month: m,
    ratio: ratio(7, 10),
    target: { comparator: 'gte', value: 0.6 },
    status,
  });
  return {
    month: m,
    previousMonth: prev,
    collectedFrom: '2026-10-01T00:00:00Z',
    collection: 'enabled',
    current: month(m, 2),
    previous: month(prev, 1),
    stock: {
      since: '2026-10-01T00:00:00Z',
      verifiedUsers: v(120),
      pets: species(70, 40, 10),
      usersWithTrip: v(12),
    },
    aiSpend: { month: m, spentUsd: 2, capUsd: 10, ratio: 0.2 },
    goals: [
      goal('G1', 'met'),
      goal('G2', 'not_met'),
      goal('G3', 'not_enough_data'),
      goal('G4', 'met'),
      goal('G5', 'met'),
      goal('G6', 'not_met'),
      { ...goal('G7', 'met'), kind: 'count', ratio: undefined, count: v(0), structural: 0 },
      goal('G8', 'not_enough_data'),
    ],
    benchmark: {
      modelId: 'eu.amazon.nova-2-lite-v1:0',
      reportRef: 'BENCH-2026-11',
      passedOn: '2026-11-20',
      synthetic: true,
    },
  };
}
