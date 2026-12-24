import { type RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createPetRoutes, PET_PATHS } from '../pets/routes.ts';
import { createRoutes } from './routes.tsx';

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
