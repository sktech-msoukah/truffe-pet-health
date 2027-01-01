// Lazy route of the health summary page of 011 [FR-177] [NFR-022]: its own chunk, the `reports` catalogue is
// registered by the loader.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';
import { loadReportsI18n } from './i18n.ts';

export const REPORTS_PATHS = { summary: 'pets/:petId/summary' } as const;

export function summaryPath(petId: string): string {
  return `/app/pets/${encodeURIComponent(petId)}/summary`;
}

export async function loadSummaryPage(): Promise<ComponentType> {
  await loadReportsI18n();
  return (await import('./SummaryPage.tsx')).SummaryPage;
}

/** Child routes of `/app` (relative). A fresh array per call: the router mutates `lazy`. */
export function createReportsRoutes(): RouteObject[] {
  const handle: RouteHandle = { titleKey: 'reports:form.title' };
  return [{ path: REPORTS_PATHS.summary, handle, lazy: { Component: loadSummaryPage } }];
}
