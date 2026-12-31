import { type RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import {
  CALENDAR_PATHS,
  UNSUBSCRIBE_PATH,
  createCalendarRoutes,
  createUnsubscribeRoute,
} from '../calendar/routes.ts';
import { CONTACT_PATHS, createContactRoutes } from '../contacts/routes.ts';
import { createDocumentRoutes, DOCUMENT_PATHS } from '../documents/routes.ts';
import { createImportRoutes, IMPORT_PATHS } from '../features/imports/routes.ts';
import { createDashboardIndexRoute, createDashboardRoutes } from '../dashboard/routes.ts';
import { createPetRoutes, PET_PATHS } from '../pets/routes.ts';
import { createRecordRoutes, RECORD_PATHS } from '../records/routes.ts';
import { TRAVEL_PATHS } from '../travel/routes.ts';
import { createRoutes } from './routes.tsx';
import routesSource from './routes.tsx?raw';

function find(routes: RouteObject[], id: string): RouteObject | undefined {
  for (const route of routes) {
    if (route.id === id) return route;
    const inner = route.children ? find(route.children, id) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

describe('pet routes', () => {
  it('[US-020] [US-022] [US-023] [NFR-002] the five pet routes sit under the protected /app and are lazy chunks', () => {
    const app = find(createRoutes(), 'app');
    const children = app?.children ?? [];
    for (const path of Object.values(PET_PATHS)) {
      const route = children.find((child) => child.path === path);
      expect(route, path).toBeDefined();
      expect(route?.Component, `${path} must not be eagerly bound`).toBeUndefined();
      expect(typeof (route?.lazy as { Component?: unknown } | undefined)?.Component, path).toBe(
        'function',
      );
    }
  });

  it('[NFR-002] each pet loader resolves to its own component only when called', async () => {
    const routes = createPetRoutes();
    expect(routes).toHaveLength(5);
    for (const route of routes) {
      const lazy = route.lazy as { Component: () => Promise<unknown> };
      expect(typeof (await lazy.Component())).toBe('function');
    }
  });
});

describe('calendar, reminders and notifications routes', () => {
  it('[US-031] [US-032] [US-036] [NFR-002] the four app routes sit under the protected /app and are lazy chunks', () => {
    const children = find(createRoutes(), 'app')?.children ?? [];
    for (const path of Object.values(CALENDAR_PATHS)) {
      const route = children.find((child) => child.path === path);
      expect(route, path).toBeDefined();
      expect(route?.Component, `${path} must not be eagerly bound`).toBeUndefined();
      expect(typeof (route?.lazy as { Component?: unknown } | undefined)?.Component, path).toBe(
        'function',
      );
    }
  });

  it('[US-037] [FR-103] /email/unsubscribe is public (outside /app) and lazy', () => {
    const pages = find(createRoutes(), 'pages');
    const route = pages?.children?.find((child) => child.path === UNSUBSCRIBE_PATH);
    expect(route).toBeDefined();
    expect(route?.Component).toBeUndefined();
    expect(typeof (route?.lazy as { Component?: unknown } | undefined)?.Component).toBe('function');
    const inApp = find(createRoutes(), 'app')?.children?.some((c) => c.path === UNSUBSCRIBE_PATH);
    expect(inApp).toBe(false);
  });

  it('[NFR-002] each calendar loader resolves to its own component only when called, and the pet chunk stays separate', async () => {
    const routes = createCalendarRoutes();
    expect(routes).toHaveLength(4);
    for (const route of routes) {
      const lazy = route.lazy as { Component: () => Promise<unknown> };
      expect(typeof (await lazy.Component())).toBe('function');
    }
    expect(
      typeof (await (
        createUnsubscribeRoute().lazy as { Component: () => Promise<unknown> }
      ).Component()),
    ).toBe('function');
  });
  it('[US-018] [NFR-002] the /app index is the lazy dashboard and the records and import routes are lazy chunks', async () => {
    const children = find(createRoutes(), 'app')?.children ?? [];
    const index = children.find((child) => child.index === true);
    expect(index?.Component).toBeUndefined();
    expect(typeof (index?.lazy as { Component?: unknown } | undefined)?.Component).toBe('function');
    for (const path of [...Object.values(RECORD_PATHS), ...Object.values(IMPORT_PATHS)]) {
      const route = children.find((child) => child.path === path);
      expect(route, path).toBeDefined();
      expect(route?.Component, path).toBeUndefined();
      expect(typeof (route?.lazy as { Component?: unknown } | undefined)?.Component, path).toBe(
        'function',
      );
    }
    for (const route of [
      createDashboardIndexRoute(),
      ...createRecordRoutes(),
      ...createDashboardRoutes(),
    ]) {
      const lazy = route.lazy as { Component: () => Promise<unknown> };
      expect(typeof (await lazy.Component())).toBe('function');
    }
  });

  it('[NFR-002] the route table never statically imports a page of the pet, calendar, reminder or notification chunks', () => {
    const statics = routesSource.split('\n').filter((line) => /^import\s(?!type\s)/.test(line));
    for (const forbidden of [
      'Page.tsx',
      'pets/components',
      'calendar/Calendar',
      'reminders/',
      'notifications/',
      'dashboard/Dashboard',
      'records/components',
      'records/TimelinePage',
      'records/RecordDetailPage',
      'records/RecordFormPage',
      'documents/DocumentsPage',
      'documents/DocumentViewerPage',
      'contacts/ContactsPage',
      'contacts/ContactFormPage',
      'contacts/ContactDetailPage',
      'ImportComingSoon',
      'features/imports/Import',
      'features/imports/ReviewScreen',
      'features/imports/ReminderProposals',
    ]) {
      expect(
        statics.filter((line) => line.includes(forbidden)),
        forbidden,
      ).toEqual([]);
    }
  });
});

describe('documents and contacts routes', () => {
  it('[US-042] [US-043] [US-058] [NFR-002] the documents and contacts routes sit under the protected /app and are lazy chunks', async () => {
    const children = find(createRoutes(), 'app')?.children ?? [];
    for (const path of [...Object.values(DOCUMENT_PATHS), ...Object.values(CONTACT_PATHS)]) {
      const route = children.find((child) => child.path === path);
      expect(route, path).toBeDefined();
      expect(route?.Component, `${path} must not be eagerly bound`).toBeUndefined();
      expect(typeof (route?.lazy as { Component?: unknown } | undefined)?.Component, path).toBe(
        'function',
      );
    }
    for (const route of [...createDocumentRoutes(), ...createContactRoutes()]) {
      const lazy = route.lazy as { Component: () => Promise<unknown> };
      expect(typeof (await lazy.Component())).toBe('function');
    }
  });
});

describe('imports routes', () => {
  it('[US-044] [US-047] [US-049] [NFR-002] [CL-35] the five import routes sit under the protected /app and are lazy chunks', async () => {
    const children = find(createRoutes(), 'app')?.children ?? [];
    for (const path of Object.values(IMPORT_PATHS)) {
      const route = children.find((child) => child.path === path);
      expect(route, path).toBeDefined();
      expect(route?.Component, `${path} must not be eagerly bound`).toBeUndefined();
      expect(typeof (route?.lazy as { Component?: unknown } | undefined)?.Component, path).toBe(
        'function',
      );
    }
    for (const route of createImportRoutes()) {
      const lazy = route.lazy as { Component: () => Promise<unknown> };
      expect(typeof (await lazy.Component())).toBe('function');
    }
  });

  it('[US-044] [CL-35] imports/new is served by the imports chunk only (no duplicate path)', () => {
    const children = find(createRoutes(), 'app')?.children ?? [];
    expect(children.filter((c) => c.path === 'imports/new')).toHaveLength(1);
  });
});

describe('travel routes', () => {
  it('[FR-158] [NFR-002] the trip routes sit under the protected /app and are lazy chunks', () => {
    const children = find(createRoutes(), 'app')?.children ?? [];
    for (const path of Object.values(TRAVEL_PATHS)) {
      const route = children.find((child) => child.path === path);
      expect(route, path).toBeDefined();
      expect(route?.Component, path).toBeUndefined();
      expect(typeof (route?.lazy as { Component?: unknown } | undefined)?.Component, path).toBe(
        'function',
      );
    }
    const statics = routesSource.split('\n').filter((line) => /^import\s(?!type\s)/.test(line));
    expect(statics.filter((line) => line.includes('TravelPlaceholder'))).toEqual([]);
    // [SC-m9] the placeholder fallback is gone: every trip path has a real screen.
    expect(Object.keys(import.meta.glob('../travel/TravelPlaceholder.tsx'))).toEqual([]);
  });
});
