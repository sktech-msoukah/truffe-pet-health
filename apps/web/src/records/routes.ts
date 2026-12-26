// Lazy route definitions of 005 records [US-024..US-030] [NFR-002]: the timeline, the record detail and the record
// form are their own chunks (`records`), loaded on demand; nothing of them is in the entry bundle.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';

export const RECORD_PATHS = {
  timeline: 'pets/:petId/records',
  create: 'pets/:petId/records/new',
  detail: 'pets/:petId/records/:recordId',
  edit: 'pets/:petId/records/:recordId/edit',
} as const;

export async function loadTimelinePage(): Promise<ComponentType> {
  return (await import('./TimelinePage.tsx')).TimelinePage;
}
export async function loadRecordDetailPage(): Promise<ComponentType> {
  return (await import('./RecordDetailPage.tsx')).RecordDetailPage;
}
export async function loadRecordFormPage(): Promise<ComponentType> {
  return (await import('./RecordFormPage.tsx')).RecordFormPage;
}

const handle: RouteHandle = { titleKey: 'records:title' };

/** Child routes of `/app` (relative paths). Fresh objects per call: the router mutates `lazy`. */
export function createRecordRoutes(): RouteObject[] {
  return [
    { path: RECORD_PATHS.timeline, handle, lazy: { Component: loadTimelinePage } },
    // Literal `new` ranks above `:recordId`.
    { path: RECORD_PATHS.create, handle, lazy: { Component: loadRecordFormPage } },
    { path: RECORD_PATHS.detail, handle, lazy: { Component: loadRecordDetailPage } },
    { path: RECORD_PATHS.edit, handle, lazy: { Component: loadRecordFormPage } },
  ];
}
