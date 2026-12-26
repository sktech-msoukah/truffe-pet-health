// Network mock of the 006 vet contacts [US-058] [FR-174]: `/v1/contacts*` and `/v1/pets/:id/primary-vet`. The default
// answer is the empty list (no contact), so every older spec keeps working. A spec that needs data installs its own
// `installContactsApi(page)` after sign-in (the later route wins) and fills `contacts`, or answers writes through
// `onWrite`. Install it AFTER the 003 pets overlay (it answers 404 to unknown sub-paths of `/v1/pets`). Synthetic data
// only.
import type { Page, Route } from '@playwright/test';
import { API_ORIGIN } from './mock-cognito.ts';

export interface ContactsWrite {
  method: string;
  path: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface ContactsWriteAnswer {
  status: number;
  /** Omit for 204. */
  body?: unknown;
}

export interface ContactsApi {
  /** `ContactView` by contact id (default: none). */
  contacts: Map<string, Record<string, unknown>>;
  /** Answers POST/PATCH/PUT/DELETE. Return `undefined` to let the request fall through. */
  onWrite?: (write: ContactsWrite) => ContactsWriteAnswer | undefined;
  calls: { method: string; path: string }[];
  writes: ContactsWrite[];
}

const CONTACTS_PATH = /^\/v1\/contacts(?:\/([^/]+))?$/;
const PRIMARY_PATH = /^\/v1\/pets\/([^/]+)\/primary-vet$/;

export async function installContactsApi(page: Page): Promise<ContactsApi> {
  const state: ContactsApi = { contacts: new Map(), calls: [], writes: [] };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const contacts = CONTACTS_PATH.exec(url.pathname);
    const primary = PRIMARY_PATH.exec(url.pathname);
    if (!contacts && !primary) return route.fallback();
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag',
      vary: 'origin',
    };
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    if (method !== 'GET') {
      if (!state.onWrite) return route.fallback();
      let body: Record<string, unknown> = {};
      try {
        body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
      } catch {
        body = {};
      }
      const write: ContactsWrite = { method, path: url.pathname, body, headers: request.headers() };
      const answer = state.onWrite(write);
      if (!answer) return route.fallback();
      state.writes.push(write);
      if (answer.body === undefined) return route.fulfill({ status: answer.status, headers: cors });
      return json(answer.status, answer.body);
    }
    state.calls.push({ method, path: url.pathname });
    if (contacts && !contacts[1]) return json(200, { items: [...state.contacts.values()] });
    const id = contacts?.[1];
    if (id && state.contacts.has(id)) return json(200, state.contacts.get(id));
    return json(404, { code: 'NOT_FOUND', message: 'errors.notFound' });
  };
  await page.route(
    new RegExp(`^${API_ORIGIN.replace(/[.]/g, '[.]')}/v1/(contacts|pets/[^/]+/primary-vet)`),
    handle,
  );
  return state;
}

// ---------------------------------------------------------------------------- builders (synthetic data)

const STAMP = '2026-12-20T10:00:00Z';

/** 26-character contact id (Crockford alphabet): `01JCCC...` + two digits. */
export const cid = (n: number): string => `01JCCCCCCCCCCCCCCCCCCCCC${String(n).padStart(2, '0')}`;

/** A `ContactView` (strict schema): a clinic with a Lyon number, an email and a two-line address. */
export function contactView(
  n: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    contactId: cid(n),
    clinicName: `Clinique ${String(n)}`,
    vetName: 'Dr Martin',
    phone: '04 78 00 00 00',
    phoneE164: '+33478000000',
    email: 'contact@clinique.example.com',
    address: '12 rue des Lilas\n69003 Lyon',
    emergency: false,
    primaryForPetIds: [],
    createdAt: STAMP,
    updatedAt: STAMP,
    version: 1,
    ...extra,
  };
}

/** French numbers only (the specs' home country): "04 78 12 34 56" and "+33 4 78 12 34 56" give +33478123456. */
function e164(phone: string): string | undefined {
  const digits = phone.replace(/[^0-9]/g, '');
  if (phone.trim().startsWith('+')) return `+${digits}`;
  return digits.startsWith('0') ? `+33${digits.slice(1)}` : undefined;
}

/** Puts contacts into the mock (the list and the detail answer from the same map). */
export function addContacts(api: ContactsApi, ...views: Record<string, unknown>[]): void {
  for (const view of views) api.contacts.set(String(view.contactId), view);
}

export interface ContactsHarness {
  /** Called when a primary vet is set (`contactId`) or cleared (`null`) for a pet. */
  onPrimary?: (petId: string, contactId: string | null) => void;
  /** Bodies of the creations, in order. */
  creates: Record<string, unknown>[];
}

/**
 * Makes the mock behave like the service: POST creates (201), PATCH merges and bumps the version, DELETE removes,
 * PUT `/primary-vet` moves the primary vet (one per pet) and answers with the pet and its contact. Specs that need a
 * different answer (409, 422, 503) set `api.onWrite` themselves, or wrap the one installed here.
 */
export function acceptContacts(
  api: ContactsApi,
  firstNumber = 50,
  harness: ContactsHarness = { creates: [] },
): ContactsHarness {
  let next = firstNumber;
  api.onWrite = (write) => {
    const m = /^\/v1\/contacts(?:\/([^/]+))?$/.exec(write.path);
    const primary = /^\/v1\/pets\/([^/]+)\/primary-vet$/.exec(write.path);
    if (primary && write.method === 'PUT') {
      const petId = decodeURIComponent(primary[1] ?? '');
      const contactId = write.body.contactId;
      const target =
        contactId === null
          ? null
          : typeof contactId === 'string'
            ? contactId
            : JSON.stringify(contactId);
      for (const [id, view] of api.contacts) {
        const pets = (view.primaryForPetIds as string[]).filter((p) => p !== petId);
        api.contacts.set(id, {
          ...view,
          primaryForPetIds: id === target ? [...pets, petId] : pets,
        });
      }
      harness.onPrimary?.(petId, target);
      return {
        status: 200,
        body: { petId, ...(target ? { primaryVetContactId: target } : {}) },
      };
    }
    if (m && !m[1] && write.method === 'POST') {
      harness.creates.push(write.body);
      const view = contactView(next, {
        clinicName: undefined,
        vetName: undefined,
        phone: undefined,
        phoneE164: undefined,
        email: undefined,
        address: undefined,
        emergency: false,
        primaryForPetIds: [],
        ...write.body,
      });
      if (typeof write.body.phone === 'string') view.phoneE164 = e164(write.body.phone);
      next += 1;
      api.contacts.set(String(view.contactId), view);
      for (const petId of (write.body.primaryForPetIds as string[] | undefined) ?? [])
        harness.onPrimary?.(petId, String(view.contactId));
      return { status: 201, body: view };
    }
    const id = m?.[1];
    const current = id ? api.contacts.get(id) : undefined;
    if (id && current && write.method === 'PATCH') {
      const patch = Object.fromEntries(Object.entries(write.body).filter(([, v]) => v !== null));
      const cleared = Object.entries(write.body)
        .filter(([, v]) => v === null)
        .map(([k]) => k);
      const view: Record<string, unknown> = {
        ...current,
        ...patch,
        version: Number(current.version) + 1,
      };
      if (typeof patch.phone === 'string') view.phoneE164 = e164(patch.phone);
      for (const key of cleared) delete view[key];
      if (cleared.includes('phone')) delete view.phoneE164;
      api.contacts.set(id, view);
      return { status: 200, body: view };
    }
    if (id && current && write.method === 'DELETE') {
      api.contacts.delete(id);
      return { status: 204 };
    }
    return undefined;
  };
  return harness;
}
