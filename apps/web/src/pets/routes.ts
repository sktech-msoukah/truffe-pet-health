// Lazy route definitions of 003 [US-020] [US-022] [US-023] [NFR-002]: every pet screen is its own chunk
// (`pets`), loaded on demand; nothing of it is in the entry bundle.
import { type ComponentType } from 'react';
import { type RouteObject } from 'react-router';
import { type RouteHandle } from '../app/page-title.ts';

export const PET_PATHS = {
  list: 'pets',
  create: 'pets/new',
  profile: 'pets/:petId',
  edit: 'pets/:petId/edit',
  weight: 'pets/:petId/weight',
} as const;

export async function loadPetList(): Promise<ComponentType> {
  return (await import('./PetListPage.tsx')).PetListPage;
}
export async function loadPetForm(): Promise<ComponentType> {
  return (await import('./PetFormPage.tsx')).PetFormPage;
}
export async function loadPetProfile(): Promise<ComponentType> {
  return (await import('./PetProfilePage.tsx')).PetProfilePage;
}
export async function loadWeightPage(): Promise<ComponentType> {
  return (await import('./WeightPage.tsx')).WeightPage;
}

const handle: RouteHandle = { titleKey: 'nav.pets' };

/** Child routes of `/app` (relative paths). Fresh objects per call: the router mutates `lazy`. */
export function createPetRoutes(): RouteObject[] {
  return [
    { path: PET_PATHS.list, handle, lazy: { Component: loadPetList } },
    // Literal `new` ranks above `:petId`.
    { path: PET_PATHS.create, handle, lazy: { Component: loadPetForm } },
    { path: PET_PATHS.profile, handle, lazy: { Component: loadPetProfile } },
    { path: PET_PATHS.edit, handle, lazy: { Component: loadPetForm } },
    { path: PET_PATHS.weight, handle, lazy: { Component: loadWeightPage } },
  ];
}
