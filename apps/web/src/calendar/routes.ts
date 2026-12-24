// Lazy route definitions of 004 [US-031] [US-032] [US-036] [US-039] [NFR-002]: the calendar, the reminder form
// and the notification centre are their own chunks (`calendar`, `reminders`, `notifications`), loaded on demand;
// nothing of them is in the entry bundle. The unsubscribe page is public (outside `/app`).
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';

export const CALENDAR_PATHS = {
  calendar: 'calendar',
  reminderNew: 'reminders/new',
  reminderEdit: 'reminders/:seriesId/edit',
  notifications: 'notifications',
} as const;

export const UNSUBSCRIBE_PATH = 'email/unsubscribe';

export async function loadCalendarPage(): Promise<ComponentType> {
  return (await import('./CalendarPage.tsx')).CalendarPage;
}
export async function loadReminderForm(): Promise<ComponentType> {
  return (await import('../reminders/ReminderFormPage.tsx')).ReminderFormPage;
}
export async function loadNotificationCentre(): Promise<ComponentType> {
  return (await import('../notifications/NotificationCentrePage.tsx')).NotificationCentrePage;
}
export async function loadUnsubscribePage(): Promise<ComponentType> {
  return (await import('../pages/UnsubscribePage.tsx')).UnsubscribePage;
}

const handle = (titleKey: RouteHandle['titleKey']): RouteHandle => ({ titleKey });

/** Child routes of `/app` (relative paths). Fresh objects per call: the router mutates `lazy`. */
export function createCalendarRoutes(): RouteObject[] {
  return [
    {
      path: CALENDAR_PATHS.calendar,
      handle: handle('nav.calendar'),
      lazy: { Component: loadCalendarPage },
    },
    // Literal `new` ranks above `:seriesId/edit`.
    {
      path: CALENDAR_PATHS.reminderNew,
      handle: handle('nav.calendar'),
      lazy: { Component: loadReminderForm },
    },
    {
      path: CALENDAR_PATHS.reminderEdit,
      handle: handle('nav.calendar'),
      lazy: { Component: loadReminderForm },
    },
    {
      path: CALENDAR_PATHS.notifications,
      handle: handle('nav.notifications'),
      lazy: { Component: loadNotificationCentre },
    },
  ];
}

/** Public route `/email/unsubscribe` (no auth, token in the URL fragment). */
export function createUnsubscribeRoute(): RouteObject {
  return {
    path: UNSUBSCRIBE_PATH,
    handle: handle('notifications:unsubscribe.title'),
    lazy: { Component: loadUnsubscribePage },
  };
}
