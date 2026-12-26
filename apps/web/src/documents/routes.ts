// Lazy route definitions of 006 documents [US-042] [US-043] [NFR-002] (CL-24): the vault and the viewer are their own
// chunk (`documents`), loaded on demand; nothing of them is in the entry bundle.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';

export const DOCUMENT_PATHS = {
  list: 'documents',
  detail: 'documents/:docId',
} as const;

export async function loadDocumentsPage(): Promise<ComponentType> {
  return (await import('./DocumentsPage.tsx')).DocumentsPage;
}
export async function loadDocumentViewerPage(): Promise<ComponentType> {
  return (await import('./DocumentViewerPage.tsx')).DocumentViewerPage;
}

const handle: RouteHandle = { titleKey: 'documents:title' };

/** Child routes of `/app` (relative paths). Fresh objects per call: the router mutates `lazy`. */
export function createDocumentRoutes(): RouteObject[] {
  return [
    { path: DOCUMENT_PATHS.list, handle, lazy: { Component: loadDocumentsPage } },
    { path: DOCUMENT_PATHS.detail, handle, lazy: { Component: loadDocumentViewerPage } },
  ];
}
