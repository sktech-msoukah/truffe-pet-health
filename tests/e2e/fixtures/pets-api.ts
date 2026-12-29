// Network mocks for the 003 e2e [US-020..US-023] [FR-039] [FR-048..FR-061] [NFR-022] [NFR-024]: pets,
// identification, passport, status, deletion, photo upload and weights. Installed after the 001 backend
// and the 002 overlay (a route registered later runs first); anything it does not handle falls back.
// Nothing leaves the machine. Responses mirror contracts/openapi.yaml (the web client validates them
// with the strict shared schemas, so a drift fails the tests).
import { deflateSync } from 'node:zlib';
import type { Page, Route } from '@playwright/test';
import type { AccountApi } from './account-api.ts';
import { API_ORIGIN, type Lang, type MockBackend } from './mock-cognito.ts';
import { signInAs, type SignedIn } from './screens.ts';
import { installContactsApi } from './contacts-api.ts';
import { installDocumentsApi } from './documents-api.ts';
import { installImportsApi } from './imports-api.ts';
import { RABIES_STATUS_PATH, defaultRabiesStatus } from './rules-api.ts';
import { installHealthApi } from './health-api.ts';

export type PetSpecies = 'dog' | 'cat' | 'ferret';
export type PetStatus = 'active' | 'deceased' | 'rehomed';

export interface IdentificationDoc {
  type: 'microchip' | 'tattoo';
  number: string;
  date?: string | null;
  location?: string | null;
  legible?: boolean | null;
  normalisedNumber: string;
  version: number;
  updatedAt: string;
}

export interface PassportDoc {
  passportId: string;
  number: string;
  issueDate?: string | null;
  issuingVet?: string | null;
  country?: string | null;
  modelOverride?: 'older-unknown' | null;
  version: number;
  updatedAt: string;
}

export interface PhotoDoc {
  photoId: string;
  rev: number;
  crop?: { left: number; top: number; size: number };
  thumbUrl: string;
  displayUrl: string;
  sourceUrl: string;
  sourceWidth: number;
  sourceHeight: number;
  urlsExpireAt: string;
}

export interface PetDoc {
  petId: string;
  name: string;
  species: PetSpecies;
  status: PetStatus;
  statusChangedAt?: string;
  sex?: 'male' | 'female' | 'unknown' | null;
  neutered?: boolean | null;
  birthDate?: { date: string } | { month: string; approximate: true } | null;
  breed?: string | null;
  colour?: string | null;
  notes?: string | null;
  frenchCategory?: 'none' | 'cat1' | 'cat2' | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  identification?: IdentificationDoc;
  passport?: PassportDoc;
  photo?: PhotoDoc;
  /** 006: the pet's primary vet (`PetProfile.primaryVetContactId`). */
  primaryVetContactId?: string;
}

export interface WeightDoc {
  weightId: string;
  date: string;
  kg: number;
  note?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

export interface PetsApi {
  pets: PetDoc[];
  weights: Map<string, WeightDoc[]>;
  maxActivePets: number;
  maxWeights: number;
  /** Next `PATCH /v1/pets/{id}` answers 409 VERSION_CONFLICT even with a fresh `If-Match`. */
  conflictNext: boolean;
  calls: RecordedCall[];
  /** Photo upload slots requested (body of `POST .../photo/uploads`). */
  photoSlots: unknown[];
  /** Bytes POSTed to the storage URL. */
  storagePosts: number;
  addPet: (partial: Partial<PetDoc> & { name: string; species: PetSpecies }) => PetDoc;
  addWeights: (
    petId: string,
    entries: { date: string; kg: number; note?: string }[],
  ) => WeightDoc[];
  /** Another device changed the pet: version +1 and the given fields. */
  changeElsewhere: (petId: string, patch: Partial<PetDoc>) => void;
  callsTo: (method: string, pathPattern: RegExp) => RecordedCall[];
}

export const STORAGE_ORIGIN =
  'https://truffe-pet-health-dev-documents-000000000000.s3.eu-west-1.amazonaws.com';
export const STORAGE_UPLOAD_URL = `${STORAGE_ORIGIN}/`;

const NOW = Date.now();
const ISO_NOW = new Date(NOW).toISOString();

/** 26-character Crockford id (digits and letters without I L O U). */
function ulid(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(26 - prefix.length, '0')}`;
}

/** Today in the account time zone (YYYY-MM-DD), the zone the web app uses for weights. */
export function todayBrussels(offsetDays = 0): string {
  const date = new Date(NOW + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Brussels',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

// ---------------------------------------------------------------------------- PNG fixture

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A valid, decodable RGB PNG (a flat truffle-brown picture), no file on disk. */
export function makePng(width = 64, height = 48): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x6b)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------- derived values

const digits = (value: string): string => value.replace(/[^0-9A-Za-z]/g, '').toUpperCase();

function tattooEu(
  date: string | null | undefined,
  legible: boolean | null | undefined,
): 'accepted' | 'accepted_if_legible' | 'not_accepted' | 'date_needed' {
  if (!date) return 'date_needed';
  if (date >= '2011-07-03') return 'not_accepted';
  return legible === true ? 'accepted' : 'accepted_if_legible';
}

function identificationStatus(id: IdentificationDoc): Record<string, unknown> {
  if (id.type === 'microchip') return { isoCompliant: /^[0-9]{15}$/.test(id.normalisedNumber) };
  return { isoCompliant: false, tattooEu: tattooEu(id.date, id.legible) };
}

function passportStatus(passport: PassportDoc): Record<string, unknown> {
  if (passport.modelOverride === 'older-unknown') {
    return {
      model: 'older-unknown',
      modelDerived: false,
      acceptance: 'undetermined',
      provisional: true,
    };
  }
  return {
    model: 'legacy-577-2013',
    modelDerived: true,
    acceptance: 'accepted_transitional',
    until: '2027-07-20',
    provisional: true,
  };
}

/** Installs the 003 routes on a page whose 001 backend and 002 overlay are already installed. */
export async function installPetsApi(page: Page, account: AccountApi): Promise<PetsApi> {
  let counter = 0;
  const nextId = (prefix: string): string => ulid(prefix, (counter += 1));
  const state: PetsApi = {
    pets: [],
    weights: new Map(),
    maxActivePets: 20,
    maxWeights: 1000,
    conflictNext: false,
    calls: [],
    photoSlots: [],
    storagePosts: 0,
    addPet: (partial) => {
      const pet: PetDoc = {
        petId: nextId('01P'),
        status: 'active',
        createdAt: ISO_NOW,
        updatedAt: ISO_NOW,
        version: 1,
        ...partial,
      };
      state.pets.push(pet);
      return pet;
    },
    addWeights: (petId, entries) => {
      const list = state.weights.get(petId) ?? [];
      const added = entries.map<WeightDoc>((e) => ({
        weightId: nextId('01W'),
        date: e.date,
        kg: e.kg,
        ...(e.note === undefined ? {} : { note: e.note }),
        version: 1,
        createdAt: ISO_NOW,
        updatedAt: ISO_NOW,
      }));
      state.weights.set(petId, [...list, ...added]);
      return added;
    },
    changeElsewhere: (petId, patch) => {
      const pet = state.pets.find((p) => p.petId === petId);
      if (!pet) throw new Error(`unknown pet ${petId}`);
      Object.assign(pet, patch, { version: pet.version + 1, updatedAt: new Date().toISOString() });
    },
    callsTo: (method, pattern) =>
      state.calls.filter((c) => c.method === method && pattern.test(c.path)),
  };

  const activeCount = (): number => state.pets.filter((p) => p.status === 'active').length;
  const frenchApplicable = (pet: PetDoc): boolean =>
    pet.species === 'dog' && account.preferences.homeCountry === 'FR';

  const photoView = (photo: PhotoDoc): Record<string, unknown> => ({ ...photo });

  const detail = (pet: PetDoc): Record<string, unknown> => ({
    pet: {
      petId: pet.petId,
      name: pet.name,
      species: pet.species,
      status: pet.status,
      ...(pet.statusChangedAt ? { statusChangedAt: pet.statusChangedAt } : {}),
      ...(pet.sex === undefined ? {} : { sex: pet.sex }),
      ...(pet.neutered === undefined ? {} : { neutered: pet.neutered }),
      ...(pet.birthDate === undefined ? {} : { birthDate: pet.birthDate }),
      ...(pet.breed === undefined ? {} : { breed: pet.breed }),
      ...(pet.colour === undefined ? {} : { colour: pet.colour }),
      ...(pet.notes === undefined ? {} : { notes: pet.notes }),
      ...(pet.frenchCategory === undefined ? {} : { frenchCategory: pet.frenchCategory }),
      ...(pet.primaryVetContactId ? { primaryVetContactId: pet.primaryVetContactId } : {}),
      createdAt: pet.createdAt,
      updatedAt: pet.updatedAt,
      version: pet.version,
    },
    ...(pet.identification ? { identification: pet.identification } : {}),
    ...(pet.passport ? { passport: pet.passport } : {}),
    ...(pet.photo ? { photo: photoView(pet.photo) } : {}),
    derived: {
      frenchCategoryApplicable: frenchApplicable(pet),
      readOnly: pet.status !== 'active',
      ...(pet.identification ? { identification: identificationStatus(pet.identification) } : {}),
      ...(pet.passport ? { passport: passportStatus(pet.passport) } : {}),
    },
    warnings: [],
  });

  const summary = (pet: PetDoc): Record<string, unknown> => ({
    petId: pet.petId,
    name: pet.name,
    species: pet.species,
    status: pet.status,
    ...(pet.statusChangedAt ? { statusChangedAt: pet.statusChangedAt } : {}),
    ...(pet.photo ? { thumbUrl: pet.photo.thumbUrl } : {}),
    updatedAt: pet.updatedAt,
  });

  const versionOf = (header: string | undefined): number =>
    Number(String(header ?? '').replace(/[^0-9]/g, ''));

  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    let body: Record<string, unknown> = {};
    try {
      body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
    } catch {
      body = {};
    }
    state.calls.push({ method, path: path + url.search, body, headers: request.headers() });
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id',
      vary: 'origin',
    };
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    const empty = (status = 204): Promise<void> => route.fulfill({ status, headers: cors });
    const error = (
      status: number,
      code: string,
      key: string,
      details?: Record<string, unknown>,
    ): Promise<void> =>
      json(status, { code, message: `errors.${key}`, ...(details ? { details } : {}) });
    const limitReached = (): Promise<void> =>
      error(409, 'LIMIT_REACHED', 'limitReached', {
        limit: 'active_pets',
        max: state.maxActivePets,
      });

    // 009: the rabies status is `unknown` / `rules_unavailable` by default (rules-api.ts).
    const rabies = RABIES_STATUS_PATH.exec(path);
    if (rabies && method === 'GET') {
      return json(
        200,
        defaultRabiesStatus(decodeURIComponent(rabies[1] ?? ''), url.searchParams.get('date')),
      );
    }

    // ------------------------------------------------------------ collection
    if (path === '/v1/pets' && method === 'GET') {
      const view = url.searchParams.get('view') ?? 'active';
      const rows = state.pets.filter((p) => (view === 'active') === (p.status === 'active'));
      const size = 2;
      const start = Number(url.searchParams.get('cursor') ?? 0);
      const items = view === 'archived' ? rows.slice(start, start + size) : rows;
      const next = view === 'archived' && start + size < rows.length ? String(start + size) : null;
      return json(200, {
        items: items.map(summary),
        ...(next ? { nextCursor: next } : {}),
        limits: { activePets: activeCount(), maxActivePets: state.maxActivePets },
      });
    }
    if (path === '/v1/pets' && method === 'POST') {
      if (activeCount() >= state.maxActivePets) return limitReached();
      const now = new Date().toISOString();
      const { identification, passport, ...profile } = body as Partial<PetDoc> & {
        identification?: Partial<IdentificationDoc>;
        passport?: Partial<PassportDoc>;
      };
      const pet = state.addPet({
        ...(profile as { name: string; species: PetSpecies }),
        createdAt: now,
        updatedAt: now,
      });
      if (identification?.number && identification.type) {
        pet.identification = {
          ...identification,
          normalisedNumber: digits(identification.number),
          version: 1,
          updatedAt: now,
        };
      }
      if (passport?.number) {
        pet.passport = {
          ...passport,
          passportId: nextId('01Q'),
          version: 1,
          updatedAt: now,
        };
      }
      return json(201, detail(pet));
    }
    if (path === '/v1/pets/identification-check' && method === 'POST') {
      const normalised = digits(typeof body.number === 'string' ? body.number : '');
      const duplicates = state.pets
        .filter(
          (p) => p.petId !== body.excludePetId && p.identification?.normalisedNumber === normalised,
        )
        .map((p) => ({ petId: p.petId, name: p.name }));
      return json(200, {
        normalised,
        isoCompliant: body.type === 'microchip' && /^[0-9]{15}$/.test(normalised),
        duplicates,
      });
    }

    // ------------------------------------------------------------ one pet
    const match = /^\/v1\/pets\/([^/]+)(?:\/(.+))?$/.exec(path);
    if (!match) return route.fallback();
    const petId = decodeURIComponent(match[1] ?? '');
    const rest = match[2] ?? '';
    const pet = state.pets.find((p) => p.petId === petId);
    if (!pet) return error(404, 'NOT_FOUND', 'notFound');
    const stale = (): boolean => versionOf(request.headers()['if-match']) !== pet.version;
    const readOnly = (): boolean => pet.status !== 'active';
    const touch = (): void => {
      pet.version += 1;
      pet.updatedAt = new Date().toISOString();
    };

    if (rest === '') {
      if (method === 'GET') return json(200, detail(pet));
      if (method === 'PATCH') {
        if (readOnly()) return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly');
        if (state.conflictNext || stale()) {
          state.conflictNext = false;
          return error(409, 'VERSION_CONFLICT', 'versionConflict', { current: detail(pet) });
        }
        Object.assign(pet, body);
        touch();
        return json(200, detail(pet));
      }
    }

    if (rest === 'status' && method === 'POST') {
      if (stale()) return error(409, 'VERSION_CONFLICT', 'versionConflict');
      const status = body.status as PetStatus;
      if (status === 'active' && activeCount() >= state.maxActivePets) return limitReached();
      pet.status = status;
      if (status === 'active') delete pet.statusChangedAt;
      else pet.statusChangedAt = new Date().toISOString();
      touch();
      return json(200, detail(pet));
    }

    if (rest === 'deletion' && method === 'POST') {
      if (body.confirmName !== pet.name) return error(400, 'VALIDATION_FAILED', 'validation');
      state.pets = state.pets.filter((p) => p.petId !== petId);
      return json(202, { petId, status: 'deleting' });
    }

    if (rest === 'identification') {
      if (readOnly()) return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly');
      if (method === 'PUT') {
        if (
          pet.identification &&
          versionOf(request.headers()['if-match']) !== pet.identification.version
        )
          return error(409, 'VERSION_CONFLICT', 'versionConflict');
        const now = new Date().toISOString();
        const input = body as Partial<IdentificationDoc>;
        pet.identification = {
          ...(input as IdentificationDoc),
          normalisedNumber: digits(String(input.number ?? '')),
          version: (pet.identification?.version ?? 0) + 1,
          updatedAt: now,
        };
        return json(200, {
          identification: pet.identification,
          status: identificationStatus(pet.identification),
          warnings: [],
        });
      }
      if (method === 'DELETE') {
        delete pet.identification;
        return empty();
      }
    }

    if (rest === 'passport') {
      if (readOnly()) return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly');
      if (method === 'PUT') {
        if (pet.passport && versionOf(request.headers()['if-match']) !== pet.passport.version)
          return error(409, 'VERSION_CONFLICT', 'versionConflict');
        pet.passport = {
          ...(body as Partial<PassportDoc>),
          passportId: pet.passport?.passportId ?? nextId('01Q'),
          version: (pet.passport?.version ?? 0) + 1,
          updatedAt: new Date().toISOString(),
        } as PassportDoc;
        return json(200, { passport: pet.passport, status: passportStatus(pet.passport) });
      }
      if (method === 'DELETE') {
        delete pet.passport;
        return empty();
      }
    }

    // ------------------------------------------------------------ photo
    if (rest === 'photo/uploads' && method === 'POST') {
      state.photoSlots.push(body);
      const photoId = nextId('01H');
      pending.set(photoId, body.crop as PhotoDoc['crop']);
      return json(201, {
        photoId,
        upload: { url: STORAGE_UPLOAD_URL, fields: { key: `pets/${petId}/${photoId}` } },
        expiresAt: new Date(NOW + 900_000).toISOString(),
      });
    }
    const status = /^photo\/uploads\/([^/]+)$/.exec(rest);
    if (status && method === 'GET') {
      const photoId = decodeURIComponent(status[1] ?? '');
      const crop = pending.get(photoId);
      const photo: PhotoDoc = {
        photoId,
        rev: 1,
        ...(crop ? { crop } : {}),
        thumbUrl: `${STORAGE_ORIGIN}/thumb-${photoId}.png`,
        displayUrl: `${STORAGE_ORIGIN}/display-${photoId}.png`,
        sourceUrl: `${STORAGE_ORIGIN}/source-${photoId}.png`,
        sourceWidth: 64,
        sourceHeight: 48,
        urlsExpireAt: new Date(NOW + 3_600_000).toISOString(),
      };
      pet.photo = photo;
      touch();
      return json(200, { photoId, status: 'ready', photo: photoView(photo) });
    }
    if (rest === 'photo' && method === 'DELETE') {
      delete pet.photo;
      touch();
      return empty();
    }

    // ------------------------------------------------------------ weights
    if (rest === 'weights' && method === 'GET') {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      const all = state.weights.get(petId) ?? [];
      const items = all.filter((w) => (!from || w.date >= from) && (!to || w.date <= to));
      return json(200, {
        items,
        count: all.length,
        max: state.maxWeights,
        readOnly: readOnly(),
      });
    }
    if (rest === 'weights' && method === 'POST') {
      if (readOnly()) return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly');
      const all = state.weights.get(petId) ?? [];
      if (all.length >= state.maxWeights) {
        return error(409, 'LIMIT_REACHED', 'limitReached', {
          limit: 'weights',
          max: state.maxWeights,
        });
      }
      const [added] = state.addWeights(petId, [
        {
          date: String(body.date),
          kg: Number(body.kg),
          ...(typeof body.note === 'string' ? { note: body.note } : {}),
        },
      ]);
      return json(201, added);
    }
    const weight = /^weights\/([^/]+)$/.exec(rest);
    if (weight) {
      const weightId = decodeURIComponent(weight[1] ?? '');
      const list = state.weights.get(petId) ?? [];
      const entry = list.find((w) => w.weightId === weightId);
      if (!entry) return error(404, 'NOT_FOUND', 'notFound');
      if (readOnly()) return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly');
      if (versionOf(request.headers()['if-match']) !== entry.version)
        return error(409, 'VERSION_CONFLICT', 'versionConflict');
      if (method === 'PUT') {
        entry.date = String(body.date);
        entry.kg = Number(body.kg);
        if (typeof body.note === 'string') entry.note = body.note;
        else delete entry.note;
        entry.version += 1;
        entry.updatedAt = new Date().toISOString();
        return json(200, entry);
      }
      if (method === 'DELETE') {
        state.weights.set(
          petId,
          list.filter((w) => w.weightId !== weightId),
        );
        return empty();
      }
    }
    return error(404, 'NOT_FOUND', 'notFound');
  };

  const pending = new Map<string, PhotoDoc['crop']>();

  await page.route(new RegExp(`^${API_ORIGIN.replace(/[.]/g, '\\.')}/v1/pets`), handle);
  // The bucket: presigned POST (`fields` then `file`) and the processed images (img-src allows it).
  await page.route(`${STORAGE_ORIGIN}/**`, (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      state.storagePosts += 1;
      return route.fulfill({
        status: 204,
        headers: { 'access-control-allow-origin': request.headers().origin ?? '*' },
      });
    }
    return route.fulfill({ status: 200, contentType: 'image/png', body: makePng(64, 48) });
  });
  return state;
}

export interface SignedInWithPets extends SignedIn {
  pets: PetsApi;
}

/** Signs in through the real UI (001/002 mocks) and installs the 003 routes before any pet page. */
export async function signInWithPets(
  page: Page,
  backend: MockBackend,
  lang: Lang = 'en',
): Promise<SignedInWithPets> {
  const signedIn = await signInAs(page, backend, {}, lang);
  const pets = await installPetsApi(page, signedIn.api);
  // The pets overlay answers 404 to unknown sub-paths: the 005 defaults must be registered after it.
  await installHealthApi(page);
  await installDocumentsApi(page);
  await installContactsApi(page);
  await installImportsApi(page);
  return { ...signedIn, pets };
}
