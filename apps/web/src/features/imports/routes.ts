// Lazy route definitions of 007 AI import [US-044] [US-047] [US-049] [NFR-002] (CL-35): every import screen is part
// of one chunk (`imports`), loaded on demand; nothing of it is in the entry bundle. No new navigation entry (CL-02).
// The screens are written by T023 (list, wizard, status), T024 (review) and T025 (reminders); until a screen exists its
// loader resolves to a stand-in (the 005 "coming soon" page for the wizard, the not-found page otherwise), so the route
// table and the chunk boundary are stable and `/app/imports/new` keeps working.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../../app/page-title.ts';
import { NotFound } from '../../app/NotFound.tsx';

export const IMPORT_PATHS = {
  list: 'imports',
  wizard: 'imports/new',
  status: 'imports/:importId',
  review: 'imports/:importId/review',
  reminders: 'imports/:importId/reminders',
} as const;

type ScreenName =
  'ImportList' | 'ImportWizard' | 'ImportStatus' | 'ReviewScreen' | 'ReminderProposals';

// One glob of the whole import folder keeps a single `imports` chunk and tolerates a screen that is not written yet.
const SCREENS = import.meta.glob<Record<string, ComponentType>>(
  './{ImportList,ImportWizard,ImportStatus,ReviewScreen,ReminderProposals}.tsx',
);

/** Lazy loader of one import screen (chunk `imports`); a stand-in is served until the screen exists. */
export function loadImportScreen(name: ScreenName): () => Promise<ComponentType> {
  return async () => {
    const load = SCREENS[`./${name}.tsx`];
    const component = load ? (await load())[name] : undefined;
    if (component) return component;
    if (name === 'ImportWizard')
      return (await import('../../pages/ImportComingSoon.tsx')).ImportComingSoon;
    return NotFound;
  };
}

const handle = (titleKey: RouteHandle['titleKey']): RouteHandle => ({ titleKey });

/** Child routes of `/app` (relative paths). Fresh objects per call: the router mutates `lazy`. */
export function createImportRoutes(): RouteObject[] {
  return [
    {
      path: IMPORT_PATHS.list,
      handle: handle('imports:title'),
      lazy: { Component: loadImportScreen('ImportList') },
    },
    {
      path: IMPORT_PATHS.wizard,
      handle: handle('imports:wizard.title'),
      lazy: { Component: loadImportScreen('ImportWizard') },
    },
    {
      path: IMPORT_PATHS.status,
      handle: handle('imports:title'),
      lazy: { Component: loadImportScreen('ImportStatus') },
    },
    {
      path: IMPORT_PATHS.review,
      handle: handle('imports:review.title'),
      lazy: { Component: loadImportScreen('ReviewScreen') },
    },
    {
      path: IMPORT_PATHS.reminders,
      handle: handle('imports:reminders.title'),
      lazy: { Component: loadImportScreen('ReminderProposals') },
    },
  ];
}
