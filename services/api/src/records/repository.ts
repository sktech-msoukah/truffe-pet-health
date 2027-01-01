// Health record repository (data-model 005-A, AP-13 refined; CL-01, CL-14, CL-15) [FR-062] [FR-082] [FR-213] [NFR-034].
// Every DynamoDB access of the record domain lives here: keys, LSI keys, `searchText`, version conditions,
// `ReturnValuesOnConditionCheckFailure: ALL_OLD`. Condition-failure items are read only through
// `platform/ddb-errors.ts`. No `Scan`. Every attribute name of every expression goes through
// `ExpressionAttributeNames`. Logs: ids and counts, never record texts (CL-21).
import { DeleteCommand, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  DEFAULT_LANG,
  isSupportedLang,
  type SupportedLang,
} from '@truffe-pet-health/shared/i18n/langs';
import {
  MAIN_INDEX,
  keys,
  lsi1,
  lsi2,
  type HealthRecordCategory,
} from '@truffe-pet-health/shared/model/keys';
import { buildSearchText, type SearchableRecord } from '@truffe-pet-health/shared/records/search';
import { isConditionFailed, transact } from '../pets/common.ts';
import {
  cancellationReasons,
  conditionFailedItem,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  NotFoundError,
  ResourceReadOnlyError,
  ServiceUnavailableError,
} from '../platform/errors.ts';
import { DEFAULT_TIME_ZONE } from '../platform/owner-context.ts';

/** A stored `HealthRecord` item (unmarshalled). */
export type RecordItem = PlainItem;

const MAX_QUERY_PAGES = 5;

// ---------------------------------------------------------------------------
// Owner context (zone and account language), never cached
// ---------------------------------------------------------------------------

export interface RecordOwnerContext {
  timeZone: string;
  /** `profile.language`: the language of every text rendered by the server (R-4). */
  language: SupportedLang;
}

const validZone = (value: unknown): value is string => {
  if (typeof value !== 'string' || value === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/** `GetItem USER#<sub>/PROFILE` projected on the zone and the language (strongly consistent, never cached). */
export async function readRecordOwnerContext(sub: string): Promise<RecordOwnerContext> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ProjectionExpression: '#tz, #lang',
      ExpressionAttributeNames: { '#tz': 'timeZone', '#lang': 'language' },
      ConsistentRead: true,
    }),
  );
  const item = out.Item as { timeZone?: unknown; language?: unknown } | undefined;
  return {
    timeZone: validZone(item?.timeZone) ? item.timeZone : DEFAULT_TIME_ZONE,
    language: isSupportedLang(item?.language) ? item.language : DEFAULT_LANG,
  };
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

/** Table and index keys of a record (`LSI1SK`, `LSI2SK` follow `date`). */
export function recordKeys(
  petId: string,
  recordId: string,
  category: HealthRecordCategory,
  date: string,
): { PK: string; SK: string; LSI1SK: string; LSI2SK: string } {
  return {
    ...keys.healthRecord(petId, recordId),
    ...lsi1.recordByDate(date, recordId),
    ...lsi2.recordByCategory(category, date, recordId),
  };
}

/** The attributes that feed `searchText` (CL-12), read from a stored or to-be-stored record. */
export function searchableOf(record: Record<string, unknown>): SearchableRecord {
  const s = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  return {
    product: s(record.product),
    manufacturer: s(record.manufacturer),
    batch: s(record.batch),
    medication: s(record.medication),
    dosageText: s(record.dosageText),
    prescriber: s(record.prescriber),
    reason: s(record.reason),
    name: s(record.name),
    vetName: s(record.vetName),
    clinic: s(record.clinic),
    notes: s(record.notes),
  };
}

/** `searchText` of a record, or undefined (attribute absent, T002 A1: never an empty string). */
export const searchTextOf = (record: Record<string, unknown>): string | undefined =>
  buildSearchText(searchableOf(record));

export interface NewRecordInput {
  sub: string;
  petId: string;
  recordId: string;
  category: HealthRecordCategory;
  /** `YYYY-MM-DD` (medication: `start`, set by the service, T002 A2). */
  date: string;
  /** Category attributes (already cleaned: no empty strings, no undefined). */
  attributes: Record<string, unknown>;
  reminderSeriesId?: string | undefined;
  doseSeriesId?: string | undefined;
  /** ISO instant. */
  now: string;
}

const withoutUndefined = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** The item written by `putRecord` (version 1, `origin = manual`). */
export function buildRecordItem(input: NewRecordInput): RecordItem {
  const searchText = searchTextOf(input.attributes);
  return withoutUndefined({
    ...recordKeys(input.petId, input.recordId, input.category, input.date),
    entityType: 'HealthRecord',
    ownerId: input.sub,
    petId: input.petId,
    recordId: input.recordId,
    category: input.category,
    date: input.date,
    ...input.attributes,
    searchText,
    origin: 'manual',
    reminderSeriesId: input.reminderSeriesId,
    doseSeriesId: input.doseSeriesId,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  });
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function getRecordItem(
  petId: string,
  recordId: string,
  consistent = true,
): Promise<RecordItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.healthRecord(petId, recordId),
      ConsistentRead: consistent,
    }),
  );
  return out.Item;
}

/** The record of this pet owned by `sub`; a missing item, another owner or another pet is `NotFoundError` (CL-01). */
export async function getOwnedRecordItem(
  sub: string,
  petId: string,
  recordId: string,
  consistent = true,
): Promise<RecordItem> {
  const item = await getRecordItem(petId, recordId, consistent);
  if (item?.ownerId !== sub || item.entityType !== 'HealthRecord') throw new NotFoundError();
  return item;
}

export interface RabiesVaccinationRow {
  recordId: string;
  date: string;
  validUntil?: string | undefined;
}

/** Rabies vaccinations of a pet for the computed classification (LSI2 `REC#vaccination#`, `isRabies`; <= 200). */
export async function listRabiesVaccinations(petId: string): Promise<RabiesVaccinationRow[]> {
  const rows: RabiesVaccinationRow[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI2,
        KeyConditionExpression: 'PK = :pk AND begins_with(LSI2SK, :prefix)',
        FilterExpression: '#isRabies = :true',
        ProjectionExpression: '#recordId, #date, #validUntil',
        ExpressionAttributeNames: {
          '#isRabies': 'isRabies',
          '#recordId': 'recordId',
          '#date': 'date',
          '#validUntil': 'validUntil',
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
      rows.push({
        recordId: String(item.recordId),
        date: String(item.date),
        validUntil: typeof item.validUntil === 'string' ? item.validUntil : undefined,
      });
    }
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return rows;
  }
  throw new ServiceUnavailableError();
}

// ---------------------------------------------------------------------------
// Create (005-A, step 1 of the two-step write, plan D5)
// ---------------------------------------------------------------------------

export type PutRecordResult = { replay: false } | { replay: true; item: RecordItem };

/**
 * `TransactWriteItems` [ConditionCheck `META` (`ownerId = :sub AND #status = :active`), Put `REC`
 * (`attribute_not_exists(PK)`)], both with `ALL_OLD`. A `REC` that exists for the same owner is a **replay**
 * (it wins over every other reason, 003 F-10): the stored item is returned and the caller re-runs the linked steps.
 * A failed `META` check is 404 (another owner, missing, `deleting`) or 409 `pet_not_active`.
 */
export async function putRecord(input: {
  sub: string;
  petId: string;
  item: RecordItem;
}): Promise<PutRecordResult> {
  const { sub, petId, item } = input;
  try {
    await transact([
      {
        ConditionCheck: {
          TableName: mainTableName(),
          Key: keys.pet(petId),
          ConditionExpression: '#ownerId = :sub AND #status = :active',
          ExpressionAttributeNames: { '#ownerId': 'ownerId', '#status': 'status' },
          ExpressionAttributeValues: { ':sub': sub, ':active': 'active' },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Put: {
          TableName: mainTableName(),
          Item: item,
          ConditionExpression: 'attribute_not_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
    ]);
    return { replay: false };
  } catch (err) {
    const [metaReason, recordReason] = cancellationReasons(err);
    if (recordReason?.code === 'ConditionalCheckFailed' && recordReason.item !== undefined) {
      if (recordReason.item.ownerId !== sub) throw new NotFoundError();
      return { replay: true, item: recordReason.item };
    }
    if (metaReason?.code === 'ConditionalCheckFailed') {
      const meta = metaReason.item;
      if (meta?.ownerId !== sub || meta.status === 'deleting') throw new NotFoundError();
      throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Update and delete (AP-13 refined, FR-213)
// ---------------------------------------------------------------------------

/** Version mismatch of an update or a delete: `current` is the stored item (`ALL_OLD`), mapped to 409 by the service. */
export class RecordVersionConflict extends Error {
  readonly current: RecordItem;
  constructor(current: RecordItem) {
    super('record version conflict');
    this.name = 'RecordVersionConflict';
    this.current = current;
  }
}

/** Maps a failed `ownerId`/`version` condition: no item or another owner is 404, else the conflict with the item. */
function mapConditionFailure(err: unknown, sub: string): never {
  if (!isConditionFailed(err)) throw err;
  const current = conditionFailedItem(err);
  if (current?.ownerId !== sub) throw new NotFoundError();
  throw new RecordVersionConflict(current);
}

const RECORD_CONDITION = 'attribute_exists(PK) AND #ownerId = :sub AND #version = :expected';

export interface UpdateRecordInput {
  sub: string;
  petId: string;
  recordId: string;
  expectedVersion: number;
  /** Attributes to set (`LSI1SK`, `LSI2SK`, `searchText` included when they change). */
  set: Record<string, unknown>;
  /** Attributes to remove. */
  remove?: readonly string[];
  /** ISO instant. */
  now: string;
}

interface UpdateParts {
  UpdateExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues: Record<string, unknown>;
}

/** `SET ..., #version = #version + :one, #updatedAt` (+ `REMOVE`) of an update of a record. */
function updateParts(input: UpdateRecordInput): UpdateParts {
  const names: Record<string, string> = {
    '#ownerId': 'ownerId',
    '#version': 'version',
    '#updatedAt': 'updatedAt',
  };
  const values: Record<string, unknown> = {
    ':sub': input.sub,
    ':expected': input.expectedVersion,
    ':one': 1,
    ':now': input.now,
  };
  const sets = ['#version = #version + :one', '#updatedAt = :now'];
  let n = 0;
  for (const [attr, value] of Object.entries(input.set)) {
    if (value === undefined) continue;
    names[`#f${n}`] = attr;
    values[`:f${n}`] = value;
    sets.push(`#f${n} = :f${n}`);
    n += 1;
  }
  const removes: string[] = [];
  for (const attr of input.remove ?? []) {
    names[`#f${n}`] = attr;
    removes.push(`#f${n}`);
    n += 1;
  }
  return {
    UpdateExpression: `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''}`,
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
}

/**
 * `UpdateItem ... ConditionExpression #version = :expected AND #ownerId = :sub`,
 * `SET ..., #version = #version + :one, #updatedAt`, `ReturnValues: ALL_NEW`.
 * Throws `NotFoundError` or `RecordVersionConflict`.
 */
export async function updateRecordItem(input: UpdateRecordInput): Promise<RecordItem> {
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.healthRecord(input.petId, input.recordId),
        ...updateParts(input),
        ConditionExpression: RECORD_CONDITION,
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return out.Attributes as RecordItem;
  } catch (err) {
    return mapConditionFailure(err, input.sub);
  }
}

type TransactItem = NonNullable<Parameters<typeof transact>[0]>[number];

/**
 * The same update as a `TransactWriteItems` item (T014: the record and its dose or appointment series change together).
 * `requireStatus` adds `#status = :requiredStatus` (complete and cancel need a `planned` visit). A failed condition is
 * mapped by the caller with `recordFailureOf` (first reasons of the cancellation).
 */
export function recordUpdateTransactItem(
  input: UpdateRecordInput & { requireStatus?: string },
): TransactItem {
  const parts = updateParts(input);
  const names = { ...parts.ExpressionAttributeNames };
  const values = { ...parts.ExpressionAttributeValues };
  let condition = RECORD_CONDITION;
  if (input.requireStatus !== undefined) {
    names['#reqStatus'] = 'status';
    values[':requiredStatus'] = input.requireStatus;
    condition += ' AND #reqStatus = :requiredStatus';
  }
  return {
    Update: {
      TableName: mainTableName(),
      Key: keys.healthRecord(input.petId, input.recordId),
      UpdateExpression: parts.UpdateExpression,
      ConditionExpression: condition,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    },
  };
}

/** The record as it is after an `UpdateItem` (a transaction does not return it): same set, remove and version bump. */
export function applyRecordUpdate(
  stored: RecordItem,
  set: Record<string, unknown>,
  remove: readonly string[],
  nowIso: string,
): RecordItem {
  const out: RecordItem = {
    ...stored,
    ...set,
    updatedAt: nowIso,
    version: Number(stored.version) + 1,
  };
  for (const name of remove) delete out[name];
  return out;
}

/** A failed record item of a transaction: no item or another owner is 404, else `RecordVersionConflict` with the item. */
export function recordFailureOf(reason: { item?: RecordItem | undefined }, sub: string): never {
  const current = reason.item;
  if (current?.ownerId !== sub) throw new NotFoundError();
  throw new RecordVersionConflict(current);
}

/** The version matched but a link was written after the clean-up (`docLinkCount > 0`, 006-R, T002). */
export class RecordLinksPending extends Error {
  constructor() {
    super('record has links');
    this.name = 'RecordLinksPending';
  }
}

/**
 * `DeleteItem` conditioned on the owner, the version and (006-R, T002) `docLinkCount` 0 or absent: a document linked
 * after the link clean-up (linking does not bump the version) fails the delete with `RecordLinksPending` instead of
 * leaving an orphan link pair. A version mismatch stays a `RecordVersionConflict`.
 */
export async function deleteRecordItem(input: {
  sub: string;
  petId: string;
  recordId: string;
  expectedVersion: number;
}): Promise<void> {
  try {
    await getDocClient().send(
      new DeleteCommand({
        TableName: mainTableName(),
        Key: keys.healthRecord(input.petId, input.recordId),
        ConditionExpression: `${RECORD_CONDITION} AND (attribute_not_exists(#docLinkCount) OR #docLinkCount <= :zero)`,
        ExpressionAttributeNames: {
          '#ownerId': 'ownerId',
          '#version': 'version',
          '#docLinkCount': 'docLinkCount',
        },
        ExpressionAttributeValues: {
          ':sub': input.sub,
          ':expected': input.expectedVersion,
          ':zero': 0,
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
  } catch (err) {
    if (isConditionFailed(err)) {
      const current = conditionFailedItem(err);
      if (
        current?.ownerId === input.sub &&
        current.version === input.expectedVersion &&
        typeof current.docLinkCount === 'number' &&
        current.docLinkCount > 0
      ) {
        throw new RecordLinksPending();
      }
    }
    mapConditionFailure(err, input.sub);
  }
}
