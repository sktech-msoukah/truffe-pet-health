// Lazy route definitions of 006 vet contacts [US-058] [NFR-002] (CL-24): list, form and detail are their own chunk
// (`contacts`), loaded on demand; `libphonenumber-js` stays inside it.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';

export const CONTACT_PATHS = {
  list: 'contacts',
  create: 'contacts/new',
  detail: 'contacts/:contactId',
  edit: 'contacts/:contactId/edit',
} as const;

export async function loadContactsPage(): Promise<ComponentType> {
  return (await import('./ContactsPage.tsx')).ContactsPage;
}
export async function loadContactFormPage(): Promise<ComponentType> {
  return (await import('./ContactFormPage.tsx')).ContactFormPage;
}
export async function loadContactDetailPage(): Promise<ComponentType> {
  return (await import('./ContactDetailPage.tsx')).ContactDetailPage;
}

const handle: RouteHandle = { titleKey: 'contacts:title' };

/** Child routes of `/app` (relative paths). Fresh objects per call: the router mutates `lazy`. */
export function createContactRoutes(): RouteObject[] {
  return [
    { path: CONTACT_PATHS.list, handle, lazy: { Component: loadContactsPage } },
    // Literal `new` ranks above `:contactId`.
    { path: CONTACT_PATHS.create, handle, lazy: { Component: loadContactFormPage } },
    { path: CONTACT_PATHS.detail, handle, lazy: { Component: loadContactDetailPage } },
    { path: CONTACT_PATHS.edit, handle, lazy: { Component: loadContactFormPage } },
  ];
}
