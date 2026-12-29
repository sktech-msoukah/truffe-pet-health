// Health status of a pet (005-C, CL-06, CL-11, CL-19; data-model §10.3 and T002 A10) [FR-066] [FR-078] [FR-080] [NFR-001].
// One read of each part, no `Scan`:
//   vaccinations  LSI2 `REC#vaccination#` -> shared `vaccinationStatus` (latest vaccination per valence)
//   conditions    LSI2 `REC#condition#`, active only, ordered per CL-11 (this module is in the FR-079 allow-list:
//                 it reads condition fields, and never combines them with medications or vaccinations)
//   courses       LSI2 `BETWEEN REC#medication#<today-365d> AND REC#medication#~` (bounded courses start inside the window),
//                 plus `Query GSI1 begins_with RSER#<petId>#` (active series of the pet: next dose, and the old `ongoing`
//                 courses whose record is read with `BatchGetItem`). `course` comes from `buildCourseStatus`
//                 (the series read here replaces the two extra reads of `courseStatusFor`).
//   rabies        009 CL-11: the same vaccination query (+ `validFrom`, `rabiesClassification`, `isRabies`, data-model 009
//                 AP-49) plus `GetItem IDENT` feed the rules engine for today; a failure gives `{ status: 'unknown' }`
// Logs: ids and counts only, never names or dosage (CL-21).
import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { HealthStatus } from '@truffe-pet-health/shared/api/records';
import { MAIN_INDEX, keys, pk } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { addLocalDays } from '@truffe-pet-health/shared/reminders/limits';
import { normaliseSearch } from '@truffe-pet-health/shared/records/search';
import { vaccinationStatus } from '@truffe-pet-health/shared/records/vaccination-status';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import type { PetMetaItem } from '../platform/ownership.ts';
import { buildRabiesFacts, getIdentification } from '../rules/rabies-facts.ts';
import { evaluateFacts } from '../rules/rabies-status.ts';
import { toRabiesSlot, unknownSlot } from '../rules/view.ts';
import { buildCourseStatus } from './courses.ts';
import { readRecordOwnerContext } from './repository.ts';

const MAX_QUERY_PAGES = 5;
const BATCH_GET_MAX = 100;
const BATCH_GET_ATTEMPTS = 3;
/** The medication window of A10: bounded courses last at most 365 days and `date = start`. */
export const MEDICATION_WINDOW_DAYS = 365;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

const asStrings = (value: unknown): string[] =>
  value instanceof Set
    ? [...(value as Set<string>)].filter((v): v is string => typeof v === 'string')
    : Array.isArray(value)
      ? value.filter((v): v is string => typeof v === 'string')
      : [];

/** Projection helper: every attribute goes through `ExpressionAttributeNames` (`#p0`, `#p1`, ...). */
function projection(attributes: readonly string[]): {
  ProjectionExpression: string;
  names: Record<string, string>;
} {
  const names: Record<string, string> = {};
  const refs = attributes.map((attr, i) => {
    names[`#p${i}`] = attr;
    return `#p${i}`;
  });
  return { ProjectionExpression: refs.join(', '), names };
}

/** Every page of an LSI2 range of the pet (a pet holds a few hundred records at most). */
async function queryLsi2(
  petId: string,
  condition: { expression: string; values: Record<string, unknown> },
  attributes: readonly string[],
): Promise<PlainItem[]> {
  const projected = projection(attributes);
  const items: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI2,
        KeyConditionExpression: condition.expression,
        ProjectionExpression: projected.ProjectionExpression,
        ExpressionAttributeNames: { '#sort': 'LSI2SK', ...projected.names },
        ExpressionAttributeValues: { ':pk': keys.pet(petId).PK, ...condition.values },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return items;
  }
  throw new ServiceUnavailableError();
}

// ---------------------------------------------------------------------------
// Vaccinations
// ---------------------------------------------------------------------------

/** The vaccination items of the pet (the shared AP-49 query): vaccination status and rabies facts read the same rows. */
async function queryVaccinations(petId: string): Promise<PlainItem[]> {
  return queryLsi2(
    petId,
    {
      expression: 'PK = :pk AND begins_with(#sort, :prefix)',
      values: { ':prefix': 'REC#vaccination#' },
    },
    [
      'recordId',
      'date',
      'valences',
      'otherLabel',
      'validUntil',
      'validFrom',
      'rabiesClassification',
      'isRabies',
    ],
  );
}

function toVaccinations(
  items: readonly PlainItem[],
  species: string,
  today: string,
): HealthStatus['vaccinations'] {
  return vaccinationStatus(
    items.map((item) => ({
      recordId: String(item.recordId),
      date: String(item.date),
      valences: asStrings(item.valences),
      otherLabel: str(item.otherLabel),
      validUntil: str(item.validUntil),
    })),
    species,
    today,
  );
}

/** The rabies slot for today (CL-11). Isolated failure: `{ status: 'unknown' }`, logged by id only. */
async function readRabiesSlot(
  petId: string,
  meta: PetMetaItem | { species: string },
  items: readonly PlainItem[],
  today: string,
  now: Date,
): Promise<HealthStatus['rabies']> {
  try {
    const ident = await getIdentification(petId);
    const facts = buildRabiesFacts(
      meta,
      ident === null ? undefined : { type: ident.type, date: ident.date ?? undefined },
      items,
    );
    const { evaluation } = await evaluateFacts(facts, today, { now: () => now });
    return toRabiesSlot(evaluation);
  } catch (err) {
    logger.error('RabiesEvaluationFailed', {
      petId,
      error: err instanceof Error ? err.name : 'unknown',
    });
    return unknownSlot();
  }
}

// ---------------------------------------------------------------------------
// Conditions (CL-11): active only, allergies first
// ---------------------------------------------------------------------------

const CONDITION_ORDER = ['allergy', 'intolerance', 'chronic', 'other'];

async function readConditions(petId: string): Promise<HealthStatus['conditions']> {
  const items = await queryLsi2(
    petId,
    {
      expression: 'PK = :pk AND begins_with(#sort, :prefix)',
      values: { ':prefix': 'REC#condition#' },
    },
    ['recordId', 'name', 'conditionType', 'since', 'status'],
  );
  const rank = (type: unknown): number => {
    const i = CONDITION_ORDER.indexOf(String(type));
    return i === -1 ? CONDITION_ORDER.length : i;
  };
  return items
    .filter((item) => item.status !== 'resolved')
    .sort(
      (a, b) =>
        rank(a.conditionType) - rank(b.conditionType) ||
        normaliseSearch(String(a.name)).localeCompare(normaliseSearch(String(b.name))) ||
        String(a.recordId).localeCompare(String(b.recordId)),
    )
    .map((item) => {
      const since = str(item.since);
      return {
        recordId: String(item.recordId),
        name: String(item.name),
        conditionType: item.conditionType as HealthStatus['conditions'][number]['conditionType'],
        ...(since === undefined ? {} : { since }),
      };
    });
}

// ---------------------------------------------------------------------------
// Courses in progress (A10)
// ---------------------------------------------------------------------------

/** Active dose series of the pet (GSI1 is sparse: only series that can still produce a dose; <= a few). */
async function readActiveDoseSeries(sub: string, petId: string): Promise<PlainItem[]> {
  const series: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.GSI1,
        KeyConditionExpression: '#gpk = :pk AND begins_with(#gsk, :prefix)',
        FilterExpression: '#kind = :dose',
        ExpressionAttributeNames: { '#gpk': 'GSI1PK', '#gsk': 'GSI1SK', '#kind': 'kind' },
        ExpressionAttributeValues: {
          ':pk': pk.user(sub),
          ':prefix': `RSER#${petId}#`,
          ':dose': 'dose',
        },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    series.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return series.filter((s) => s.state === 'active');
  }
  throw new ServiceUnavailableError();
}

const COURSE_FIELDS = [
  'recordId',
  'petId',
  'medication',
  'dosageText',
  'date',
  'lastDay',
  'stoppedOn',
  'stopReason',
  'doseSeriesId',
] as const;

/** The records of old `ongoing` courses (outside the window), by `BatchGetItem` (<= 100 keys per call, retried). */
async function batchGetCourses(petId: string, recordIds: readonly string[]): Promise<PlainItem[]> {
  const table = mainTableName();
  const projected = projection(COURSE_FIELDS);
  const found: PlainItem[] = [];
  for (let i = 0; i < recordIds.length; i += BATCH_GET_MAX) {
    let pending: Record<string, unknown>[] = recordIds
      .slice(i, i + BATCH_GET_MAX)
      .map((id) => ({ ...keys.healthRecord(petId, id) }));
    for (let attempt = 0; attempt < BATCH_GET_ATTEMPTS && pending.length > 0; attempt += 1) {
      const out = await getDocClient().send(
        new BatchGetCommand({
          RequestItems: {
            [table]: {
              Keys: pending,
              ConsistentRead: true,
              ProjectionExpression: projected.ProjectionExpression,
              ExpressionAttributeNames: projected.names,
            },
          },
        }),
      );
      found.push(...(out.Responses?.[table] ?? []));
      pending = out.UnprocessedKeys?.[table]?.Keys ?? [];
    }
    if (pending.length > 0) throw new ServiceUnavailableError();
  }
  return found;
}

async function readCourses(
  sub: string,
  petId: string,
  today: string,
): Promise<HealthStatus['courses']> {
  const windowStart = addLocalDays(today, -MEDICATION_WINDOW_DAYS);
  const [windowItems, series] = await Promise.all([
    queryLsi2(
      petId,
      {
        expression: 'PK = :pk AND #sort BETWEEN :lo AND :hi',
        values: { ':lo': `REC#medication#${windowStart}`, ':hi': 'REC#medication#~' },
      },
      COURSE_FIELDS,
    ),
    readActiveDoseSeries(sub, petId),
  ]);
  const seriesById = new Map(series.map((s) => [String(s.SK).slice('RSER#'.length), s]));
  const inWindow = new Set(windowItems.map((item) => String(item.recordId)));
  const outside = [
    ...new Set(
      series
        .map((s) => str(s.sourceRecordId))
        .filter((id): id is string => id !== undefined && !inWindow.has(id)),
    ),
  ];
  const records = [
    ...windowItems,
    ...(outside.length === 0 ? [] : await batchGetCourses(petId, outside)),
  ];

  const courses = records
    .filter((item) => item.category === undefined || item.category === 'medication')
    .map((item) => {
      const seriesId = str(item.doseSeriesId);
      const course = buildCourseStatus(
        item,
        seriesId === undefined ? undefined : seriesById.get(seriesId),
        today,
      );
      return { item, course };
    })
    .filter(({ course }) => course.state === 'active');
  courses.sort(
    (a, b) =>
      (a.course.nextDose?.dueDate ?? '9999-12-31').localeCompare(
        b.course.nextDose?.dueDate ?? '9999-12-31',
      ) ||
      String(a.item.date).localeCompare(String(b.item.date)) ||
      String(a.item.recordId).localeCompare(String(b.item.recordId)),
  );
  return courses.map(({ item, course }) => ({
    recordId: String(item.recordId),
    medication: String(item.medication),
    dosageText: String(item.dosageText),
    course,
  }));
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

export interface HealthStatusInput {
  sub: string;
  petId: string;
  /** Species of the pet, from `loadOwnedPet` (the caller owns the check). */
  species: string;
  /** The owner-checked `META` (birth date for the rabies slot); without it only the species is known. */
  pet?: PetMetaItem | undefined;
  now?: Date | undefined;
}

/** `GET /v1/pets/{petId}/health-status`. The pet must already be verified as owned by the caller. */
export async function getHealthStatus(input: HealthStatusInput): Promise<HealthStatus> {
  const { sub, petId } = input;
  const owner = await readRecordOwnerContext(sub);
  const now = input.now ?? new Date();
  const today = todayInZone(owner.timeZone, now);
  const [vaccinationItems, conditions, courses] = await Promise.all([
    queryVaccinations(petId),
    readConditions(petId),
    readCourses(sub, petId, today),
  ]);
  const vaccinations = toVaccinations(vaccinationItems, input.species, today);
  const rabies = await readRabiesSlot(
    petId,
    input.pet ?? { species: input.species },
    vaccinationItems,
    today,
    now,
  );
  logger.debug('records.healthStatus', {
    petId,
    vaccinations: vaccinations.length,
    conditions: conditions.length,
    courses: courses.length,
  });
  return { today, vaccinations, conditions, courses, rabies };
}
