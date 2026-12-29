// Rabies facts of a pet (009 CL-04; data-model 009 section 2.6, AP-12, AP-61, AP-62) [FR-152] [FR-157] [NFR-004].
// Read-only: `META` (the caller's owner check or the dashboard's GSI1 copy), `IDENT` (SC), the rabies vaccinations
// through LSI2 (SC, all pages). No write command is ever issued here.
import { BatchGetCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type {
  BirthDateFact,
  IdentificationFact,
  OwnerRabiesClassification,
  RabiesFacts,
  VaccinationFact,
} from '@truffe-pet-health/rules-engine';
import { MAIN_INDEX, keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';

const MAX_QUERY_PAGES = 5;
const BATCH_GET_MAX = 100;
const BATCH_GET_ATTEMPTS = 3;
const CLASSIFICATIONS: readonly string[] = [
  'primary_single',
  'primary_dose_1',
  'primary_dose_2',
  'booster',
];

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** The `META` attributes the rabies facts need (a `loadOwnedPet` item, or a GSI1 pets-list item). */
export interface PetFactsMeta extends Record<string, unknown> {
  species?: unknown;
  birthDate?: unknown;
  birthDateApproximate?: unknown;
}

/** `birthDate` is stored as a string: a date, or a `YYYY-MM` month with `birthDateApproximate: true`. */
export function birthDateFact(meta: PetFactsMeta): BirthDateFact | null {
  const value = str(meta.birthDate);
  if (value === undefined) return null;
  return meta.birthDateApproximate === true ? { month: value, approximate: true } : value;
}

export function identificationFact(
  item: Record<string, unknown> | undefined,
): IdentificationFact | null {
  if (item === undefined) return null;
  const type = item.type;
  if (type !== 'microchip' && type !== 'tattoo') return null;
  return { type, date: str(item.date) ?? null };
}

/** A stored vaccination item (or LSI2 projection) as a fact; items without a date are dropped. */
export function vaccinationFact(item: Record<string, unknown>): VaccinationFact | null {
  const recordId = str(item.recordId);
  const date = str(item.date);
  if (recordId === undefined || date === undefined) return null;
  const classification = str(item.rabiesClassification);
  return {
    recordId,
    date,
    validFrom: str(item.validFrom),
    validUntil: str(item.validUntil),
    rabiesClassification:
      classification !== undefined && CLASSIFICATIONS.includes(classification)
        ? (classification as OwnerRabiesClassification)
        : undefined,
  };
}

/**
 * Facts from already-read parts: `vaccinations` are the vaccination items of the pet (the shared AP-49 query of the
 * health status passes every vaccination with `isRabies`; only the rabies ones are kept).
 */
export function buildRabiesFacts(
  meta: PetFactsMeta,
  ident: Record<string, unknown> | undefined,
  vaccinations: readonly Record<string, unknown>[],
): RabiesFacts {
  return {
    species: str(meta.species) ?? 'dog',
    birthDate: birthDateFact(meta),
    identification: identificationFact(ident),
    vaccinations: vaccinations
      .filter((v) => v.isRabies === undefined || v.isRabies === true)
      .map(vaccinationFact)
      .filter((v): v is VaccinationFact => v !== null),
  };
}

/** AP-12: rabies vaccinations of a pet, LSI2, SC, all pages (<= 200 records), extended projection. */
export async function queryRabiesVaccinations(petId: string): Promise<VaccinationFact[]> {
  const rows: VaccinationFact[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI2,
        KeyConditionExpression: 'PK = :pk AND begins_with(LSI2SK, :prefix)',
        FilterExpression: '#isRabies = :true',
        ProjectionExpression: '#recordId, #date, #validFrom, #validUntil, #rabiesClassification',
        ExpressionAttributeNames: {
          '#isRabies': 'isRabies',
          '#recordId': 'recordId',
          '#date': 'date',
          '#validFrom': 'validFrom',
          '#validUntil': 'validUntil',
          '#rabiesClassification': 'rabiesClassification',
        },
        ExpressionAttributeValues: {
          ':pk': keys.pet(petId).PK,
          ':prefix': 'REC#vaccination#',
          ':true': true,
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of out.Items ?? []) {
      const fact = vaccinationFact(item);
      if (fact !== null) rows.push(fact);
    }
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return rows;
  }
  throw new ServiceUnavailableError();
}

/** `GetItem PET#<petId>/IDENT`, SC. */
export async function getIdentification(petId: string): Promise<IdentificationFact | null> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.petIdentification(petId),
      ProjectionExpression: '#type, #date',
      ExpressionAttributeNames: { '#type': 'type', '#date': 'date' },
      ConsistentRead: true,
    }),
  );
  return identificationFact(out.Item);
}

/**
 * AP-62: the `IDENT` items of several pets with `BatchGetItem` (SC, chunks of 100, `UnprocessedKeys` retried).
 * A pet without an identification maps to `null`. Throws `ServiceUnavailableError` when keys stay unprocessed.
 */
export async function batchGetIdentifications(
  petIds: readonly string[],
): Promise<Map<string, IdentificationFact | null>> {
  const result = new Map<string, IdentificationFact | null>();
  const unique = [...new Set(petIds)];
  for (const id of unique) result.set(id, null);
  const table = mainTableName();
  for (let i = 0; i < unique.length; i += BATCH_GET_MAX) {
    let pending: Record<string, unknown>[] = unique
      .slice(i, i + BATCH_GET_MAX)
      .map((id) => ({ ...keys.petIdentification(id) }));
    for (let tryNo = 0; tryNo < BATCH_GET_ATTEMPTS && pending.length > 0; tryNo += 1) {
      const out = await getDocClient().send(
        new BatchGetCommand({
          RequestItems: {
            [table]: {
              Keys: pending,
              ConsistentRead: true,
              ProjectionExpression: '#pk, #type, #date',
              ExpressionAttributeNames: { '#pk': 'PK', '#type': 'type', '#date': 'date' },
            },
          },
        }),
      );
      for (const item of out.Responses?.[table] ?? []) {
        const pk = str(item.PK);
        if (pk !== undefined) result.set(pk.replace(/^PET#/, ''), identificationFact(item));
      }
      pending = (out.UnprocessedKeys?.[table]?.Keys as Record<string, unknown>[] | undefined) ?? [];
    }
    if (pending.length > 0) throw new ServiceUnavailableError();
  }
  return result;
}

/** AP-61: the facts of one pet whose `META` the caller already holds; `IDENT` and the query run in parallel (SC). */
export async function loadRabiesFacts(
  petId: string,
  meta: PetFactsMeta,
  ident?: IdentificationFact | null,
): Promise<RabiesFacts> {
  const [identification, vaccinations] = await Promise.all([
    ident === undefined ? getIdentification(petId) : Promise.resolve(ident),
    queryRabiesVaccinations(petId),
  ]);
  return {
    species: str(meta.species) ?? 'dog',
    birthDate: birthDateFact(meta),
    identification,
    vaccinations,
  };
}
