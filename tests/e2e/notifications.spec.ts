// Notification centre and bell with mocked network [US-036] [FR-100] [NFR-022] [NFR-024]: the bell with its unread
// count in the accessible name, the centre (newest first, pagination, read one and all, link, unknown type,
// empty), FR and EN, axe (WCAG 2.1 A/AA) at 320 px and desktop (project matrix), and the R-10 screenshots.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/mock-cognito.ts';
import { todayBrussels } from './fixtures/pets-api.ts';
import { SHOT_WIDTHS, shot, signInWithReminders } from './fixtures/reminders-api.ts';
import { expectNoAxeViolations, expectNoHorizontalScroll } from './fixtures/screens.ts';

async function checkPage(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page, { pageStaysInUse: true });
}

test.describe('[US-036] [FR-100] bell', () => {
  test('[US-036] [FR-100] the bell announces the unread count and opens the centre', async ({
    page,
    backend,
  }) => {
    const { reminders } = await signInWithReminders(page, backend);
    reminders.addNotification();
    reminders.addNotification({ read: true });
    reminders.addNotification({
      titleKey: 'reminder.due',
      params: { petName: 'Miso', title: 'Worming tablet' },
    });
    await page.goto('/app');
    const bell = page.getByRole('link', { name: 'Notifications 2 unread' });
    await expect(bell).toBeVisible();
    await bell.click();
    await expect(page).toHaveURL(/\/app\/notifications$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  });

  test('[US-036] [FR-100] without unread notifications the bell has the plain name', async ({
    page,
    backend,
  }) => {
    const { reminders } = await signInWithReminders(page, backend);
    reminders.addNotification({ read: true });
    await page.goto('/app');
    await expect(page.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
    expect(reminders.callsTo('GET', /unread-count/).length).toBeGreaterThan(0);
  });
});

test.describe('[US-036] [FR-100] centre', () => {
  test('[US-036] [FR-100] lists the notifications, newest first, with their state in text', async ({
    page,
    backend,
  }) => {
    const { reminders } = await signInWithReminders(page, backend);
    reminders.addNotification();
    reminders.addNotification({
      type: 'reminder_followup',
      titleKey: 'reminder.followup',
      params: { petName: 'Miso', title: 'Worming tablet', dueDate: todayBrussels(-2) },
      read: true,
    });
    await page.goto('/app/notifications');
    await expect(page.getByText('2 notifications')).toHaveCount(0);
    await expect(page.getByText('1 unread notification')).toBeVisible();
    const rows = page.locator('.notif-item');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Rex: “Rabies booster” is due on');
    await expect(rows.nth(0)).toContainText('Unread');
    await expect(rows.nth(1)).toContainText('Miso: “Worming tablet” is overdue (due on');
    await expect(rows.nth(1)).toContainText('Read');
    await expect(rows.nth(0).getByRole('link', { name: 'Open' })).toHaveAttribute(
      'href',
      '/app/calendar',
    );
    await checkPage(page);
  });

  test('[US-036] [FR-100] marking one notification read updates the list and the bell', async ({
    page,
    backend,
  }) => {
    const { reminders } = await signInWithReminders(page, backend);
    reminders.addNotification();
    reminders.addNotification({
      titleKey: 'reminder.due',
      params: { petName: 'Miso', title: 'Worming tablet' },
    });
    await page.goto('/app/notifications');
    await expect(page.getByRole('link', { name: 'Notifications 2 unread' })).toBeVisible();
    await page.locator('.notif-item').first().getByRole('button', { name: 'Mark as read' }).click();
    await expect(page.getByText('1 unread notification')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Notifications 1 unread' })).toBeVisible();
    const posts = reminders.callsTo('POST', /\/v1\/notifications\/read/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ ids: [reminders.notifications[0]?.notificationId] });
  });

  test('[US-036] [FR-100] "Mark all as read" clears the unread count', async ({
    page,
    backend,
  }) => {
    const { reminders } = await signInWithReminders(page, backend);
    for (let i = 0; i < 3; i += 1) reminders.addNotification();
    await page.goto('/app/notifications');
    await page.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(page.getByText('All notifications are marked as read.')).toBeVisible();
    await expect(page.getByText('No unread notifications')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mark all as read' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
    expect(reminders.callsTo('POST', /\/read/)[0]?.body).toEqual({ all: true });
    await checkPage(page);
  });

  test('[US-036] [FR-100] the centre is paginated: "Show more" loads the next page', async ({
    page,
    backend,
  }) => {
    const { reminders } = await signInWithReminders(page, backend);
    reminders.notificationsPageSize = 3;
    for (let i = 0; i < 5; i += 1) reminders.addNotification({ read: true });
    await page.goto('/app/notifications');
    await expect(page.locator('.notif-item')).toHaveCount(3);
    await page.getByRole('button', { name: 'Show more' }).click();
    await expect(page.locator('.notif-item')).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  });

  test('[US-036] [FR-100] an unknown notification type shows a neutral text, never a raw key', async ({
    page,
    backend,
  }) => {
    const { reminders } = await signInWithReminders(page, backend);
    reminders.addNotification({
      type: 'future_type',
      titleKey: 'notifications.future.thing',
      params: {},
      link: null,
    });
    await page.goto('/app/notifications');
    await expect(page.locator('.notif-item')).toContainText('New notification');
    await expect(page.getByText('future.thing')).toHaveCount(0);
  });

  test('[US-036] [FR-100] an empty centre says so', async ({ page, backend }) => {
    await signInWithReminders(page, backend);
    await page.goto('/app/notifications');
    await expect(
      page.getByRole('heading', { level: 2, name: 'No notifications yet' }),
    ).toBeVisible();
    await checkPage(page);
  });
});

test.describe('[US-036] [NFR-022] [NFR-024] French', () => {
  test('[US-036] [NFR-022] the bell and the centre are in French and pass axe', async ({
    page,
    backend,
  }) => {
    const { reminders } = await signInWithReminders(page, backend, 'fr');
    reminders.addNotification();
    reminders.addNotification({ read: true });
    await page.goto('/app/notifications');
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Notifications 1 non lue/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tout marquer comme lu' })).toBeVisible();
    await checkPage(page);
  });
});

test.describe('[R-10] visual evidence', () => {
  test('[R-10] screenshots of the notification centre at 320, 768 and desktop', async ({
    page,
    backend,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'one browser takes the evidence');
    const { reminders } = await signInWithReminders(page, backend);
    reminders.notificationsPageSize = 10;
    reminders.addNotification();
    reminders.addNotification({
      titleKey: 'reminder.due',
      params: { petName: 'Miso', title: 'Worming tablet' },
    });
    reminders.addNotification({
      type: 'export_ready',
      titleKey: 'export.ready',
      params: {},
      link: '/app/settings/data',
      read: true,
    });
    await page.goto('/app/notifications');
    await expect(page.locator('.notif-item')).toHaveCount(3);
    for (const [label, width] of Object.entries(SHOT_WIDTHS)) {
      await shot(page, 'notification-centre', width, label);
    }
  });
});
