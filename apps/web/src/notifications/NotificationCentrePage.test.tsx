import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderApp } from './notifications-test-utils.tsx';

interface Init {
  method?: string;
  body?: unknown;
}
const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, init?: Init) => Promise<unknown>>(),
}));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { NotificationCentrePage } from './NotificationCentrePage.tsx';

const ID1 = '01HZZZZZZZZZZZZZZZZZZZZZZ1';
const ID2 = '01HZZZZZZZZZZZZZZZZZZZZZZ2';
const item = (id: string, read: boolean, extra: Record<string, unknown> = {}): unknown => ({
  notificationId: id,
  type: 'security_password_changed',
  titleKey: 'security.passwordChanged',
  params: {},
  read,
  createdAt: '2026-03-01T10:00:00Z',
  ...extra,
});

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('NotificationCentrePage', () => {
  it('[US-036] [FR-100] lists notifications, marks one read and updates the list', async () => {
    const user = userEvent.setup();
    let read = false;
    api.apiRequest.mockImplementation((path, init) => {
      if (path === '/v1/notifications/read') {
        read = true;
        return Promise.resolve({ unread: 0 });
      }
      void init;
      return Promise.resolve({
        items: [item(ID1, read, { link: '/app/settings/security' }), item(ID2, true)],
        nextCursor: null,
        unread: read ? 0 : 1,
      });
    });
    const { container } = await renderApp(<NotificationCentrePage />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
    expect(await screen.findAllByText('Your password was changed')).toHaveLength(2);
    expect(screen.getByText('1 unread notification')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute(
      'href',
      '/app/settings/security',
    );
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Mark as read' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Mark as read' })).not.toBeInTheDocument();
    });
    const call = api.apiRequest.mock.calls.find(([p]) => p === '/v1/notifications/read');
    expect(call?.[1]?.body).toEqual({ ids: [ID1] });
  });

  it('[US-036] [FR-100] marks all as read and confirms', async () => {
    const user = userEvent.setup();
    let read = false;
    api.apiRequest.mockImplementation((path) => {
      if (path === '/v1/notifications/read') {
        read = true;
        return Promise.resolve({ unread: 0 });
      }
      return Promise.resolve({ items: [item(ID1, read)], nextCursor: null, unread: read ? 0 : 1 });
    });
    await renderApp(<NotificationCentrePage />);
    await user.click(await screen.findByRole('button', { name: 'Mark all as read' }));
    expect(await screen.findByText('All notifications are marked as read.')).toBeInTheDocument();
    const call = api.apiRequest.mock.calls.find(([p]) => p === '/v1/notifications/read');
    expect(call?.[1]?.body).toEqual({ all: true });
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
  });

  it('[US-036] [FR-100] shows the empty state', async () => {
    api.apiRequest.mockResolvedValue({ items: [], nextCursor: null, unread: 0 });
    await renderApp(<NotificationCentrePage />);
    expect(await screen.findByText('No notifications yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
  });

  it('[US-036] [FR-100] shows an error with a retry, and an unknown type as a neutral text', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockRejectedValueOnce(new Error('boom'));
    api.apiRequest.mockResolvedValue({
      items: [item(ID1, true, { type: 'future', titleKey: 'future.unheard' })],
      nextCursor: null,
      unread: 0,
    });
    await renderApp(<NotificationCentrePage />);
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('New notification')).toBeInTheDocument();
  });

  it('[US-036] [FR-100] reports a failed mark-read', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockImplementation((path) =>
      path === '/v1/notifications/read'
        ? Promise.reject(new Error('x'))
        : Promise.resolve({ items: [item(ID1, false)], nextCursor: null, unread: 1 }),
    );
    await renderApp(<NotificationCentrePage />);
    await user.click(await screen.findByRole('button', { name: 'Mark as read' }));
    expect(await screen.findByText('Notifications could not be updated. Try again.')).toBeVisible();
  });

  it('[FR-073] [US-027] a dose notification shows the dosage verbatim with DISC-5; axe clean', async () => {
    api.apiRequest.mockResolvedValue({
      items: [
        item(ID1, false, {
          type: 'dose',
          titleKey: 'notifications.dose.due',
          params: {
            petName: 'Rex',
            title: 'Amoxicillin',
            dosageText: '1/2 tablet, morning',
            dueDate: '2026-12-25',
            dueTime: '08:00',
          },
        }),
      ],
      nextCursor: null,
      unread: 1,
    });
    const { container } = await renderApp(<NotificationCentrePage />);
    expect(await screen.findByText(/1\/2 tablet, morning/)).toBeInTheDocument();
    expect(
      screen.getByText(
        'Dosage as prescribed by your vet. Truffe does not check or calculate doses.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Dosage notice' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('NotificationCentrePage rules_stale (009)', () => {
  const staleItem = (count: number, rules: string): unknown =>
    item(ID1, false, {
      type: 'rules_stale',
      titleKey: 'notifications.rulesStale.title',
      params: { count, rules, version: '2026.1' },
      link: '/admin/rules',
    });

  it('[US-069] [FR-205] shows the plural title, the rules with their version and a link to the rules', async () => {
    api.apiRequest.mockResolvedValue({
      items: [staleItem(2, 'RULE-ECH-1, RULE-NB-1')],
      nextCursor: null,
      unread: 1,
    });
    const { container } = await renderApp(<NotificationCentrePage />);
    expect(await screen.findByText('2 rules to re-verify')).toBeInTheDocument();
    expect(
      screen.getByText(
        'These rules have not been verified for 6 months or more (version 2026.1): RULE-ECH-1, RULE-NB-1',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the rules' })).toHaveAttribute(
      'href',
      '/admin/rules',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-069] [FR-205] uses the singular forms for one stale rule', async () => {
    api.apiRequest.mockResolvedValue({
      items: [staleItem(1, 'RULE-ECH-1')],
      nextCursor: null,
      unread: 1,
    });
    await renderApp(<NotificationCentrePage />);
    expect(await screen.findByText('1 rule to re-verify')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This rule has not been verified for 6 months or more (version 2026.1): RULE-ECH-1',
      ),
    ).toBeInTheDocument();
  });
});

describe('NotificationCentrePage trips (010)', () => {
  const TRIP = '01HZZZZZZZZZZZZZZZZZZZZZT1';

  it('[US-054] [FR-164] renders trip_result_changed from its codes, with the destination, both results and a link to the trip', async () => {
    api.apiRequest.mockResolvedValue({
      items: [
        item(ID1, false, {
          type: 'trip_result_changed',
          titleKey: 'trip_result_changed.title',
          params: {
            tripId: TRIP,
            destination: 'IE',
            from: 'pass',
            to: 'action_needed',
            reasonItem: 'echinococcus',
          },
          link: `/app/travel/${TRIP}`,
        }),
      ],
      nextCursor: null,
      unread: 1,
    });
    const { container } = await renderApp(<NotificationCentrePage />);
    expect(await screen.findByText('Trip to Ireland: the result changed')).toBeInTheDocument();
    expect(
      await screen.findByText('From “Appears ready” to “Action needed”. Echinococcus treatment'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the trip' })).toHaveAttribute(
      'href',
      `/app/trips/${TRIP}`,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-172] shows the readiness line on a trip reminder', async () => {
    api.apiRequest.mockResolvedValue({
      items: [
        item(ID1, false, {
          type: 'reminder_due',
          titleKey: 'security.passwordChanged',
          params: { readiness: 'cannot_determine' },
        }),
      ],
      nextCursor: null,
      unread: 1,
    });
    await renderApp(<NotificationCentrePage />);
    expect(
      await screen.findByText('Current result for this trip: Cannot determine.'),
    ).toBeInTheDocument();
  });
});
