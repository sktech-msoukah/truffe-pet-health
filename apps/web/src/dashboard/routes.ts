// Lazy route definitions of 005 dashboard [US-018] [US-019] [NFR-002]: the dashboard (`/app` index) is its own chunk,
// loaded on demand; nothing of it is in the entry bundle.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';

export async function loadDashboardPage(): Promise<ComponentType> {
  return (await import('./DashboardPage.tsx')).DashboardPage;
}

/** The `/app` index route. A fresh object per call: the router mutates `lazy`. */
export function createDashboardIndexRoute(): RouteObject {
  const handle: RouteHandle = { titleKey: 'nav.app' };
  return { index: true, handle, lazy: { Component: loadDashboardPage } };
}

/** Other child routes of `/app`. `/app/imports/new` moved to the 007 `imports` chunk (features/imports/routes.ts). */
export function createDashboardRoutes(): RouteObject[] {
  return [];
}
