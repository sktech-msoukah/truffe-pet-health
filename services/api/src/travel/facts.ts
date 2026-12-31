// Travel facts of <= 10 pets (spec 010 CL-06, CL-07, CL-08; D7; data-model 010 AP-74, T002 F-16, F-18) [FR-160]
// [FR-164] [FR-167] [NFR-004] [NFR-010]. Read-only, strongly consistent, confirmed data only (manual records and
// confirmed imports: proposals are never records). No write command is ever issued here.
//   loadOwnedPets    one BatchGetItem for `META` + `IDENT`, ownership (`ownerId`, `status != deleting`) per pet.
//   loadPetFacts     per pet: passport (003 helper), rabies vaccinations (009 AP-12), echinococcus treatments (LSI2).
//   loadTravelFacts  both, with a concurrency of 5. A pet that is missing, not the caller's or `deleting` gives the
//                    typed `pet_unavailable` (F-16), never an exception: the API answers 404, the worker skips.
// Logs carry ids and codes only (CL-29).
import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { DateTime, IANAZone } from 'luxon';
import { parseInstant, type TravelPetFacts } from '@truffe-pet-health/rules-engine';
import { MAIN_INDEX, keys } from '@truffe-pet-health/shared/model/keys';
import { passportStatus } from '@truffe-pet-health/shared/pets/passport';
import { addDays, isValidZone } from '@truffe-pet-health/shared/time/zone';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { getPassportItem } from '../pets/passport.ts';
import {
  birthDateFact,
  identificationFact,
  queryRabiesVaccinations,
} from '../rules/rabies-facts.ts';

/** Pets read at a time (CL-08). */
export const FACTS_CONCURRENCY = 5;
const BATCH_GET_ATTEMPTS = 3;
const MAX_QUERY_PAGES = 5;
const HOURS_PER_DAY = 86_400_000 / 3_600_000;

type Item = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

// ---------------------------------------------------------------------------
// Local wall-clock time to instant (CL-06, CL-07)
// ---------------------------------------------------------------------------

export interface LocalInstant {
  /** Epoch milliseconds. For a nonexistent local time: the instant Luxon gives (the gap is skipped forward). */
  ms: number;
  /** The local time does not exist in the zone (spring-forward gap). */
  nonexistent: boolean;
  /** The local time happens twice (fall-back overlap): `ms` is the earlier instant. */
  ambiguous: boolean;
}

/**
 * `date` `YYYY-MM-DD` + `time` `HH:MM` as wall-clock time in `zone`. Candidates are the instants whose own offset in
 * the zone equals the offset used, taken from the offsets one day before and after: none = nonexistent time,
 * two = ambiguous time, and the earlier one wins (CL-06, OQ-12). Luxon alone would pick the later one of an ambiguous
 * time (`DateTime.fromISO`), which is why the engine receives an explicit offset (see `evaluate.ts`).
 */
export function resolveLocalInstant(date: string, time: string, zone: string): LocalInstant {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const z = IANAZone.create(zone);
  const day = 86_400_000;
  const candidates = new Set<number>();
  for (const probe of [wall - day, wall + day]) {
    const offset = z.offset(probe);
    const ms = wall - offset * 60_000;
    if (z.offset(ms) === offset) candidates.add(ms);
  }
  if (candidates.size === 0) {
    // Nonexistent: Luxon moves the wall clock forward by the length of the gap.
    const shifted = DateTime.fromObject(
      { year: y, month: mo, day: d, hour: h, minute: mi },
      { zone },
    );
    return { ms: shifted.toMillis(), nonexistent: true, ambiguous: false };
  }
  const sorted = [...candidates].sort((a, b) => a - b);
  return { ms: sorted[0]!, nonexistent: false, ambiguous: sorted.length > 1 };
}

/** UTC instant `...Z` without milliseconds, the format of the engine's own instants. */
export const toZInstant = (ms: number): string =>
  DateTime.fromMillis(ms, { zone: 'utc' }).toISO({ suppressMilliseconds: true })!;

// ---------------------------------------------------------------------------
// Pets: ownership
// ---------------------------------------------------------------------------

export interface LoadedPet {
  petId: string;
  /** `META` as stored. */
  meta: Item;
  ident: Item | undefined;
}

/** What the trip view shows of a pet (never stored, never logged). */
export interface PetSummary {
  petId: string;
  name: string;
  species: string;
  status: 'active' | 'archived';
}

export type PetUnavailableReason = 'missing' | 'not_owner' | 'deleting';
/** F-16: typed outcome instead of an exception. */
export interface PetUnavailable {
  status: 'pet_unavailable';
  petId: string;
  reason: PetUnavailableReason;
}

export const summaryOf = (pet: LoadedPet): PetSummary => ({
  petId: pet.petId,
  name: str(pet.meta.name) ?? '',
  species: str(pet.meta.species) ?? 'dog',
  status: pet.meta.status === 'active' ? 'active' : 'archived',
});

async function batchGetPetItems(petIds: readonly string[]): Promise<Item[]> {
  const table = mainTableName();
  let pending: Item[] = petIds.flatMap((id) => [
    { ...keys.pet(id) },
    { ...keys.petIdentification(id) },
  ]);
  const found: Item[] = [];
  for (let attempt = 0; attempt < BATCH_GET_ATTEMPTS && pending.length > 0; attempt += 1) {
    const out = await getDocClient().send(
      new BatchGetCommand({ RequestItems: { [table]: { Keys: pending, ConsistentRead: true } } }),
    );
    found.push(...(out.Responses?.[table] ?? []));
    pending = (out.UnprocessedKeys?.[table]?.Keys as Item[] | undefined) ?? [];
  }
  if (pending.length > 0) throw new ServiceUnavailableError();
  return found;
}

/**
 * AP-74 first half: `META` + `IDENT` of every pet in one `BatchGetItem` (SC), in the order of `petIds`. The first pet
 * that is missing, not owned by `sub` or `deleting` makes the whole answer `pet_unavailable` (no partial result).
 */
export async function loadOwnedPets(
  sub: string,
  petIds: readonly string[],
): Promise<{ status: 'ok'; pets: LoadedPet[] } | PetUnavailable> {
  const items = await batchGetPetItems(petIds);
  const pets: LoadedPet[] = [];
  for (const petId of petIds) {
    const pk = keys.pet(petId).PK;
    const meta = items.find((i) => i.PK === pk && i.SK === 'META');
    const reason: PetUnavailableReason | undefined =
      meta === undefined
        ? 'missing'
        : meta.ownerId !== sub
          ? 'not_owner'
          : meta.status === 'deleting'
            ? 'deleting'
            : undefined;
    if (reason !== undefined || meta === undefined) {
      logger.info('TravelPetUnavailable', { event: 'TravelPetUnavailable', petId, reason });
      return { status: 'pet_unavailable', petId, reason: reason ?? 'missing' };
    }
    pets.push({
      petId,
      meta,
      ident: items.find((i) => i.PK === pk && i.SK === 'IDENT'),
    });
  }
  return { status: 'ok', pets };
}

// ---------------------------------------------------------------------------
// Per-pet facts
// ---------------------------------------------------------------------------

/** Run `fn` over `items` with at most `limit` in flight; results keep the order of `items`. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export type EchinococcusTreatmentFact = TravelPetFacts['echinococcusTreatments'][number];

/**
 * AP-74 echinococcus treatments: LSI2 `REC#antiparasitic#<entryDate - ceil(maxHours in days) - 2 days>` to the day after
 * the entry date (a record zone ahead of the destination zone can date a treatment one day later), `type =
 * echinococcus`, SC. `administeredAt` = the record `date` + `time` in the stored `zone` (F-18: the API `timeZone`),
 * else the profile zone (records saved without a time zone). A record without a time cannot give hours: it is skipped.
 */
export async function queryEchinococcusTreatments(
  petId: string,
  entryDate: string,
  maxHours: number,
  profileZone: string,
): Promise<EchinococcusTreatmentFact[]> {
  const from = addDays(entryDate, -(Math.ceil(maxHours / HOURS_PER_DAY) + 2));
  const to = addDays(entryDate, 1);
  const rows: EchinococcusTreatmentFact[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI2,
        KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to',
        FilterExpression: '#type = :ech',
        ProjectionExpression: '#date, #time, #zone, #by',
        ExpressionAttributeNames: {
          '#pk': 'PK',
          '#sk': 'LSI2SK',
          '#type': 'type',
          '#date': 'date',
          '#time': 'time',
          '#zone': 'zone',
          '#by': 'administeredBy',
        },
        ExpressionAttributeValues: {
          ':pk': keys.pet(petId).PK,
          ':from': `REC#antiparasitic#${from}`,
          ':to': `REC#antiparasitic#${to}#~`,
          ':ech': 'echinococcus',
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const record of out.Items ?? []) {
      const date = str(record.date);
      const time = str(record.time);
      if (date === undefined || time === undefined) continue;
      const stored = str(record.zone);
      const zone = stored !== undefined && isValidZone(stored) ? stored : profileZone;
      // An explicit offset (`Z`), through the engine's parser (CR-10).
      const administeredAt = toZInstant(
        parseInstant(toZInstant(resolveLocalInstant(date, time, zone).ms)).toMillis(),
      );
      rows.push({ administeredAt, byVet: record.administeredBy === 'vet' });
    }
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return rows;
  }
  throw new ServiceUnavailableError();
}

export interface PetFactsOptions {
  /** Local entry date in the destination zone. */
  entryDate: string;
  /** The owner's current zone (fallback of a treatment without a stored zone). */
  profileZone: string;
  /** RULE-ECH-1 `maxHours` of the version used (never a literal here). */
  maxHours: number;
  /** Europe/Paris today (only used to read the passport model). */
  today: string;
}

/** Passport as the engine reads it: the model of 003 (`passportStatus`, with the user override) and the issue date. */
async function passportFact(petId: string, today: string): Promise<TravelPetFacts['passport']> {
  const item = await getPassportItem(petId, true);
  if (item === undefined) return null;
  const issueDate = str(item.issueDate);
  const model = passportStatus(
    {
      issueDate,
      modelOverride: item.modelOverride === 'older-unknown' ? 'older-unknown' : null,
    },
    today,
  ).model;
  return { model, ...(issueDate === undefined ? {} : { issuedOn: issueDate }) };
}

/** AP-74 second half for one pet: passport, rabies vaccinations and treatments in parallel (SC). */
export async function loadPetFacts(
  pet: LoadedPet,
  options: PetFactsOptions,
): Promise<TravelPetFacts> {
  const [passport, vaccinations, echinococcusTreatments] = await Promise.all([
    passportFact(pet.petId, options.today),
    queryRabiesVaccinations(pet.petId),
    queryEchinococcusTreatments(
      pet.petId,
      options.entryDate,
      options.maxHours,
      options.profileZone,
    ),
  ]);
  const category = pet.meta.frenchCategory;
  return {
    petId: pet.petId,
    species: (str(pet.meta.species) ?? 'dog') as TravelPetFacts['species'],
    birthDate: birthDateFact(pet.meta),
    identification: identificationFact(pet.ident),
    vaccinations: vaccinations,
    passport,
    echinococcusTreatments,
    ...(category === 1 || category === 2 ? { frenchCategory: category } : {}),
  };
}

/** The `TravelPetFacts` of pets whose per-pet queries are not needed (not covered): species only. */
export function liteFacts(pet: LoadedPet): TravelPetFacts {
  return {
    petId: pet.petId,
    species: (str(pet.meta.species) ?? 'dog') as TravelPetFacts['species'],
    birthDate: birthDateFact(pet.meta),
    identification: identificationFact(pet.ident),
    vaccinations: [],
    passport: null,
    echinococcusTreatments: [],
  };
}

/** Facts of already-owned pets, at most `FACTS_CONCURRENCY` pets at a time. */
export const loadFactsFor = (
  pets: readonly LoadedPet[],
  options: PetFactsOptions,
): Promise<TravelPetFacts[]> => mapLimit(pets, FACTS_CONCURRENCY, (p) => loadPetFacts(p, options));

/** AP-74 whole: ownership, then the facts of every pet. */
export async function loadTravelFacts(
  sub: string,
  petIds: readonly string[],
  options: PetFactsOptions,
): Promise<{ status: 'ok'; pets: TravelPetFacts[]; summaries: PetSummary[] } | PetUnavailable> {
  const owned = await loadOwnedPets(sub, petIds);
  if (owned.status !== 'ok') return owned;
  const pets = await loadFactsFor(owned.pets, options);
  return { status: 'ok', pets, summaries: owned.pets.map(summaryOf) };
}
