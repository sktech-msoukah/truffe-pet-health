// Lazy route definitions of 010 travel readiness [FR-158] [NFR-022] (plan D13, CL-31): the trip screens are their own
// chunk and the `travel` catalogues are fetched by the route loaders; nothing of them is in the entry bundle.
import { createElement, type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';
import { loadTravelI18n } from './i18n.ts';
import type { TravelPlaceholderKey } from './TravelPlaceholder.tsx';

export const TRAVEL_PATHS = {
  list: 'trips',
  wizard: 'trips/new',
  check: 'trips/check',
  detail: 'trips/:tripId',
} as const;

/** Lazy loader of one trip screen: waits for the catalogues, then loads the screen chunk. */
export function loadTravelPage(page: TravelPlaceholderKey): () => Promise<ComponentType> {
  return async () => {
    await loadTravelI18n();
    if (page === 'wizard') {
      const { TripWizard } = await import('./TripWizard.tsx');
      return function TravelWizardRoute() {
        return createElement(TripWizard, { mode: 'plan' });
      };
    }
    if (page === 'check') {
      const { QuickCheckPage } = await import('./QuickCheckPage.tsx');
      return QuickCheckPage;
    }
    if (page === 'list') {
      const { TripsListPage } = await import('./TripsListPage.tsx');
      return TripsListPage;
    }
    if (page === 'detail') {
      const { TripDetailPage } = await import('./TripDetailPage.tsx');
      return TripDetailPage;
    }
    const { TravelPlaceholder } = await import('./TravelPlaceholder.tsx');
    return function TravelRoute() {
      return createElement(TravelPlaceholder, { page });
    };
  };
}

/** Child routes of `/app` for trips. A fresh array per call: the router mutates `lazy`. */
export function createTravelRoutes(): RouteObject[] {
  const handle: RouteHandle = { titleKey: 'nav.trips' };
  return (Object.keys(TRAVEL_PATHS) as TravelPlaceholderKey[]).map((page) => ({
    path: TRAVEL_PATHS[page],
    handle,
    lazy: { Component: loadTravelPage(page) },
  }));
}
