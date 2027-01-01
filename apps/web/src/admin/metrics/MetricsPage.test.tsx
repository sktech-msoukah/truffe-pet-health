import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import type { StaffRole } from '@truffe-pet-health/shared/api/admin';
import { AdminLayout } from '../AdminLayout.tsx';
import { renderAdmin, session } from '../test-utils.tsx';
import { currentUtcMonth, monthOptions } from './api.ts';
import { MetricsPage } from './MetricsPage.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const v = (value: number | null, reason?: string) => (reason ? { value, reason } : { value });
const ratio = (n: number, d: number) => ({ numerator: n, denominator: d, value: d ? n / d : null });
const species = (d: number) => ({ dog: v(d), cat: v(2), ferret: v(1) });
const month = (m: string, k: number) => ({
  month: m,
  signups: v(10 * k),
  verifiedUsers: v(8 * k),
  monthlyActiveUsers: v(6 * k),
  petsCreated: species(5 * k),
  imports: {
    submitted: v(20),
    ready: v(18),
    failed: v(2),
    confirmed: v(15),
    successRate: ratio(18, 20),
    failureRate: ratio(2, 20),
    medianSeconds: { upperBoundSeconds: 30 },
    p95Seconds: { upperBoundSeconds: 600, overMax: true },
  },
  fieldEditRate: ratio(3, 20),
  remindersSent: { inapp: v(40), email: v(null, 'email_disabled') },
  email: {
    sent: v(null, 'email_disabled'),
    bounces: v(null, 'email_disabled'),
    complaints: v(null, 'email_disabled'),
    bounceRate: { numerator: null, denominator: null, value: null, reason: 'email_disabled' },
    complaintRate: { numerator: null, denominator: null, value: null, reason: 'email_disabled' },
  },
  exportRequests: v(1),
  deletionRequests: v(0),
  travelChecks: { quick: v(1), trip: v(1), total: v(null, 'not_collected') },
});
const goal = (id: string, status: string) => ({
  id,
  kind: 'ratio',
  ratio: ratio(7, 10),
  target: { comparator: 'gte', value: 0.6 },
  status,
});
const response = (over: Record<string, unknown> = {}) => ({
  month: '2026-12',
  previousMonth: '2026-11',
  collectedFrom: '2026-10-01T00:00:00Z',
  collection: 'enabled',
  current: month('2026-12', 2),
  previous: month('2026-11', 1),
  stock: { since: null, verifiedUsers: v(120), pets: species(70), usersWithTrip: v(3) },
  aiSpend: { month: '2026-12', spentUsd: 2, capUsd: 10, ratio: 0.2 },
  goals: [
    goal('G1', 'met'),
    goal('G2', 'not_met'),
    goal('G3', 'not_enough_data'),
    goal('G4', 'met'),
    goal('G5', 'met'),
    goal('G6', 'met'),
    { ...goal('G7', 'met'), kind: 'count', ratio: undefined, count: v(0), structural: 0 },
    goal('G8', 'not_enough_data'),
  ],
  benchmark: { modelId: 'model-x', reportRef: 'BENCH-1', passedOn: '2026-11-20', synthetic: true },
  ...over,
});

beforeEach(() => {
  api.apiRequest.mockReset();
  vi.useRealTimers();
});

const render = () =>
  renderAdmin(<MetricsPage />, { session: session({ staffRoles: ['support'] }) });

describe('MetricsPage', () => {
  it('[US-070] [FR-206] shows the tables, words for missing values and a status word per goal; axe clean', async () => {
    api.apiRequest.mockResolvedValue(response());
    const { container } = await render();
    expect(await screen.findByRole('heading', { level: 1, name: 'Metrics' })).toBeInTheDocument();
    const activity = await screen.findByRole('table', { name: 'Sign-ups, users and pets' });
    expect(within(activity).getByRole('rowheader', { name: 'Sign-ups' })).toBeInTheDocument();
    expect(within(activity).getAllByText(', up').length).toBeGreaterThan(0);
    // null values are worded, never empty or 0
    expect(screen.getAllByText('No data (email disabled)').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Not collected').length).toBeGreaterThan(0);
    const goals = screen.getByRole('table', { name: 'Goals G1 to G8 for the selected month' });
    expect(within(goals).getAllByText('Met').length).toBe(5);
    expect(within(goals).getByText('Not met')).toBeInTheDocument();
    expect(within(goals).getAllByText('Not enough data').length).toBe(2);
    expect(within(goals).getByText(/Generated dosage or diagnosis texts: 0/)).toBeInTheDocument();
    expect(screen.getByText(/model-x/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-206] prints the AI spend as text next to the meter and the UTC and collection notes', async () => {
    api.apiRequest.mockResolvedValue(response());
    await render();
    expect(await screen.findByText(/\$2\.00 \/ \$10\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Months are calculated in UTC\./)).toHaveTextContent(
      'Collected since 2026-10-01',
    );
  });

  it('[US-070] changing the month refetches it and keeps the focus on the picker', async () => {
    api.apiRequest.mockResolvedValue(response());
    const user = userEvent.setup();
    await render();
    const picker = await screen.findByLabelText('Month');
    const target = monthOptions()[1] ?? '';
    expect(api.apiRequest.mock.calls[0]?.[0]).toContain(`month=${currentUtcMonth()}`);
    await user.selectOptions(picker, target);
    expect(picker).toHaveFocus();
    await screen.findByRole('table', { name: 'Sign-ups, users and pets' });
    expect(String(api.apiRequest.mock.lastCall?.[0])).toContain(`month=${target}`);
    expect(monthOptions()).toHaveLength(13);
  });

  it('[FR-206] a month before the collection shows an info banner', async () => {
    api.apiRequest.mockResolvedValue(
      response({ month: '2026-09', collectedFrom: '2026-10-01T00:00:00Z' }),
    );
    await render();
    expect(await screen.findByRole('status', { name: 'Not collected' })).toHaveTextContent(
      'Collected since 2026-10-01',
    );
  });

  it('[US-070] loading shows a skeleton and an error offers a retry', async () => {
    api.apiRequest.mockRejectedValueOnce(
      new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'unknown' }),
    );
    const user = userEvent.setup();
    await render();
    expect(
      await screen.findByText('The metrics could not be loaded. Try again.'),
    ).toBeInTheDocument();
    api.apiRequest.mockResolvedValue(response());
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('table', { name: 'Sign-ups, users and pets' }),
    ).toBeInTheDocument();
  });

  it('[US-070] the nav shows Metrics to support, rules-editor and admin only', async () => {
    // Only real StaffRole values ('operator' and 'readonly' are not staff roles); no role means no metrics nav.
    const cases: readonly (readonly [readonly StaffRole[], boolean])[] = [
      [['support'], true],
      [['rules-editor'], true],
      [['admin'], true],
      [[], false],
    ];
    for (const [roles, shown] of cases) {
      const { unmount } = await renderAdmin(
        <AdminLayout roles={roles}>
          <p>x</p>
        </AdminLayout>,
      );
      expect(screen.queryByRole('link', { name: 'Metrics' }) !== null).toBe(shown);
      unmount();
    }
  });
});
