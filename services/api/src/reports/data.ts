// Confirmed-data loader of the health summary (011, T012) [US-059] [FR-177] [FR-179] [CL-03 to CL-06] (AP-94).
// Indexes used (for the IAM of `api-reports`, T030): base table (`PET#/META`, `PET#/IDENT`, `PET#/PASSPORT#`,
// `USER#/PROFILE`), LSI2 (`REC#<category>#<date>#<id>` of a `PET#` partition) and LSI1 (`CONTACT#` of a `USER#`
// partition). Never GSI1, GSI2 or an `IMPORT#` partition (iam-precheck F-1). Strongly consistent, no `Scan`.
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { SummaryRequest } from '@truffe-pet-health/shared/api/reports';
import { DEFAULT_VISITS_PERIOD_MONTHS } from '@truffe-pet-health/shared/api/reports';
import {
  MAIN_INDEX,
  keys,
  pk,
  type HealthRecordCategory,
} from '@truffe-pet-health/shared/model/keys';
import { passportStatus } from '@truffe-pet-health/shared/pets/passport';
import { DateTime } from 'luxon';
import { listContactItems } from '../contacts/repository.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { DEFAULT_TIME_ZONE } from '../platform/owner-context.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import type { SummaryContactInput, SummaryData, SummaryRecordInput } from './model.ts';

const MAX_QUERY_PAGES = 10;
type Item = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

const validZone = (v: unknown): v is string => {
  if (typeof v !== 'string' || v === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
};

async function query(params: ConstructorParameters<typeof QueryCommand>[0]): Promise<Item[]> {
  const items: Item[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        ...params,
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

/** Categories to read for the chosen sections. */
function categoriesOf(sections: SummaryRequest['sections']): HealthRecordCategory[] {
  const out: HealthRecordCategory[] = [];
  if (sections.includes('vaccinations')) out.push('vaccination');
  if (sections.includes('antiparasitics')) out.push('antiparasitic');
  if (sections.includes('courses')) out.push('medication');
  if (sections.includes('visits')) out.push('visit');
  if (sections.includes('conditions')) out.push('condition');
  return out;
}

const toRecord = (i: Item): SummaryRecordInput => {
  const origin =
    i.origin === 'ai-import'
      ? {
          type: 'ai-import' as const,
          importId: str(i.importId),
          confirmedBy: str(i.confirmedBy),
          confirmedAt: str(i.confirmedAt),
        }
      : { type: 'manual' as const };
  return {
    recordId: String(i.recordId),
    category: i.category as SummaryRecordInput['category'],
    date: str(i.date),
    time: str(i.time),
    valences: Array.isArray(i.valences) ? i.valences.map(String) : undefined,
    otherLabel: str(i.otherLabel),
    product: str(i.product),
    batch: str(i.batch),
    validUntil: str(i.validUntil),
    type: str(i.type),
    administeredBy: str(i.administeredBy),
    status: str(i.status),
    visitType: str(i.visitType),
    reason: str(i.reason),
    clinic: str(i.clinic),
    vetName: str(i.vetName),
    medication: str(i.medication),
    dosageText: str(i.dosageText),
    start: str(i.start),
    end: i.end as SummaryRecordInput['end'],
    lastDay: str(i.lastDay),
    stoppedOn: str(i.stoppedOn),
    name: str(i.name),
    conditionType: str(i.conditionType),
    since: str(i.since),
    origin,
  };
};

/**
 * Loads what the summary prints. The pet must belong to `sub` and not be `deleting` (404 otherwise). A record whose
 * `origin` is `ai-import` without `confirmedBy` is still returned: the model skips and reports it (CL-05).
 */
export async function loadSummaryData(
  sub: string,
  petId: string,
  request: SummaryRequest,
  now: Date,
): Promise<SummaryData> {
  const meta = await loadOwnedPet(sub, petId);
  const doc = getDocClient();
  const table = mainTableName();

  const [profile, ident, passports] = await Promise.all([
    doc.send(
      new GetCommand({
        TableName: table,
        Key: keys.userProfile(sub),
        ProjectionExpression: '#tz',
        ExpressionAttributeNames: { '#tz': 'timeZone' },
        ConsistentRead: true,
      }),
    ),
    doc.send(
      new GetCommand({
        TableName: table,
        Key: keys.petIdentification(petId),
        ConsistentRead: true,
      }),
    ),
    query({
      TableName: table,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
      ExpressionAttributeValues: { ':pk': pk.pet(petId), ':p': 'PASSPORT#' },
      Limit: 1,
    }),
  ]);
  const zone = validZone(profile.Item?.timeZone) ? profile.Item.timeZone : DEFAULT_TIME_ZONE;
  const today = DateTime.fromJSDate(now, { zone }).toISODate() ?? '';
  const months = (m: number): string =>
    DateTime.fromISO(today, { zone: 'utc' }).minus({ months: m }).toISODate() ?? '';
  const period = request.visitsPeriodMonths ?? DEFAULT_VISITS_PERIOD_MONTHS;

  // Date range on the LSI2 sort key for antiparasitics (12 months) and visits (period); the model filters again.
  const lowerBound = (category: HealthRecordCategory): string | undefined =>
    category === 'antiparasitic'
      ? months(12)
      : category === 'visit' && period !== 'all'
        ? months(period)
        : undefined;

  const recordLists = await Promise.all(
    categoriesOf(request.sections).map((category) => {
      const from = lowerBound(category);
      return query({
        TableName: table,
        IndexName: MAIN_INDEX.LSI2,
        KeyConditionExpression:
          from === undefined
            ? 'PK = :pk AND begins_with(LSI2SK, :prefix)'
            : 'PK = :pk AND LSI2SK BETWEEN :lo AND :hi',
        ExpressionAttributeValues: {
          ':pk': pk.pet(petId),
          ...(from === undefined
            ? { ':prefix': `REC#${category}#` }
            : { ':lo': `REC#${category}#${from}`, ':hi': `REC#${category}#9999-99-99~` }),
        },
      });
    }),
  );

  const contacts: SummaryContactInput[] = request.sections.includes('contacts')
    ? (await listContactItems(sub)).map((c) => ({
        contactId: String(c.SK).replace(/^CONTACT#/, ''),
        clinicName: str(c.clinicName),
        vetName: str(c.vetName),
        phone: str(c.phone),
        email: str(c.email),
        address: str(c.address),
        emergency: c.emergency === true,
      }))
    : [];

  const birth = str(meta.birthDate);
  const passport = passports[0];
  return {
    zone,
    pet: {
      petId,
      name: String(meta.name),
      species: String(meta.species),
      breed: str(meta.breed),
      sex: str(meta.sex),
      neutered: typeof meta.neutered === 'boolean' ? meta.neutered : undefined,
      birthDate:
        birth === undefined
          ? undefined
          : meta.birthDateApproximate === true || birth.length === 7
            ? { month: birth.slice(0, 7), approximate: true }
            : { date: birth },
      colour: str(meta.colour),
      status: meta.status === 'deceased' || meta.status === 'rehomed' ? meta.status : 'active',
      statusChangedAt: str(meta.statusChangedAt),
    },
    identification:
      ident.Item === undefined
        ? undefined
        : {
            type: String(ident.Item.type),
            number: String(ident.Item.number),
            date: str(ident.Item.date),
          },
    passport:
      passport === undefined
        ? undefined
        : {
            number: String(passport.number),
            issueDate: str(passport.issueDate),
            model: passportStatus(
              {
                issueDate: str(passport.issueDate),
                modelOverride: passport.modelOverride === 'older-unknown' ? 'older-unknown' : null,
              },
              today,
            ).model,
          },
    records: recordLists.flat().map(toRecord),
    contacts,
    primaryVetContactId: str(meta.primaryVetContactId),
  };
}
