// Lazy route definitions of 005 dashboard [US-018] [US-019] [NFR-002]: the dashboard (`/app` index) and the import
// placeholder are their own chunks, loaded on demand; nothing of them is in the entry bundle.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';

export const DASHBOARD_PATHS = {
  importNew: 'imports/new',
} as const;

export async function loadDashboardPage(): Promise<ComponentType> {
  return (await import('./DashboardPage.tsx')).DashboardPage;
}
export async function loadImportComingSoon(): Promise<ComponentType> {
  return (await import('../pages/ImportComingSoon.tsx')).ImportComingSoon;
}

/** The `/app` index route. A fresh object per call: the router mutates `lazy`. */
export function createDashboardIndexRoute(): RouteObject {
  const handle: RouteHandle = { titleKey: 'nav.app' };
  return { index: true, handle, lazy: { Component: loadDashboardPage } };
}

/** Other child routes of `/app` (relative paths). */
export function createDashboardRoutes(): RouteObject[] {
  const handle: RouteHandle = { titleKey: 'dashboard:importSoon.title' };
  return [
    // OQ-13: the import entry point exists, the feature ships with 007.
    { path: DASHBOARD_PATHS.importNew, handle, lazy: { Component: loadImportComingSoon } },
  ];
}
