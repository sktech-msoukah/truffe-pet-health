// Fixtures of the reminder domain tests (not a test file): an in-memory view of the table behind the mocked
// DocumentClient, and builders of series and occurrence items.
import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { idFromKey } from '../platform/deterministic-id.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { setTransactSleep } from '../pets/common.ts';
import { buildOccurrenceItem, buildSeriesItem } from './series.ts';

export const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
export const OTHER_SUB = '7c0d1e2f-3a4b-4c5d-8e6f-0a1b2c3d4e5f';
export const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
export const SERIES = idFromKey(SUB, 'reminder', 'key-0123456789abcdef');
/** 11:00 in Paris: today is 2026-12-24 in the owner's zone, the current slot is 2026-12-24T10:00. */
export const NOW = new Date('2026-12-24T10:00:00.000Z');
export const NOW_ISO = NOW.toISOString();

export const occId = (seq: number, seriesId = SERIES): string =>
  `${PET}.${seriesId}.${String(seq).padStart(6, '0')}`;

export const ref = (
  seq: number,
  seriesId = SERIES,
): { petId: string; seriesId: string; seq: number } => ({ petId: PET, seriesId, seq });

export interface Db {
  profile: PlainItem;
  pet: PlainItem | undefined;
  /** Series items by series id. */
  series: Record<string, PlainItem>;
  /** Occurrence items by `<seriesId>#<seq>`. */
  occurrences: Record<string, PlainItem>;
  /** Pending notification entries (partial items: PK, SK). */
  entries: PlainItem[];
}

export const newDb = (): Db => ({
  profile: {
    PK: `USER#${SUB}`,
    SK: 'PROFILE',
    timeZone: 'Europe/Paris',
    notify: { sendTime: '09:00' },
  },
  pet: { PK: `PET#${PET}`, SK: 'META', ownerId: SUB, status: 'active' },
  series: {},
  occurrences: {},
  entries: [],
});

export const makeSeries = (over: Record<string, unknown> = {}): PlainItem => ({
  ...buildSeriesItem({
    sub: SUB,
    petId: PET,
    seriesId: SERIES,
    kind: 'reminder',
    title: 'Vermifuge',
    category: 'antiparasitic',
    anchorDate: '2026-12-01',
    recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
    repeatFrom: 'completion',
    leadDays: [7, 1],
    channels: ['inapp', 'email'],
    now: '2026-11-28T08:00:00.000Z',
  }),
  ...over,
});

export const makeOcc = (seq: number, over: Record<string, unknown> = {}): PlainItem => ({
  ...buildOccurrenceItem({
    sub: SUB,
    ref: ref(seq),
    title: 'Vermifuge',
    category: 'antiparasitic',
    dueDate: '2026-12-01',
    now: '2026-11-28T08:00:00.000Z',
  }),
  ...over,
});

const keyOf = (item: PlainItem): string => `${String(item.seriesId)}#${String(item.seq)}`;

/** Seeds one series with its occurrences. */
export const seed = (db: Db, series: PlainItem, ...occurrences: PlainItem[]): void => {
  db.series[String(series.SK).slice('RSER#'.length)] = series;
  for (const o of occurrences) db.occurrences[keyOf(o)] = o;
};

/** Installs the in-memory table behind the mocked DocumentClient. Writes resolve empty. */
export const installDb = (ddb: AwsClientStub<DynamoDBDocumentClient>, db: Db): void => {
  setTransactSleep(() => Promise.resolve());
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    const { PK, SK } = input.Key;
    if (SK === 'PROFILE') return { Item: db.profile };
    if (SK === 'META') return PK === `PET#${PET}` && db.pet !== undefined ? { Item: db.pet } : {};
    if (SK.startsWith('RSER#')) return { Item: db.series[SK.slice('RSER#'.length)] };
    if (SK.startsWith('OCC#')) {
      const [, seriesId, seq] = SK.split('#');
      return { Item: db.occurrences[`${String(seriesId)}#${Number(seq)}`] };
    }
    return {};
  });
  ddb
    .on(BatchGetCommand)
    .callsFake((input: { RequestItems: Record<string, { Keys: PlainItem[] }> }) => {
      const found: PlainItem[] = [];
      for (const spec of Object.values(input.RequestItems)) {
        for (const key of spec.Keys) {
          const hit = db.series[String(key.SK).slice('RSER#'.length)];
          if (hit !== undefined && hit.PK === key.PK) found.push(hit);
        }
      }
      return { Responses: { main: found } };
    });
  ddb
    .on(QueryCommand)
    .callsFake(
      (input: {
        IndexName?: string;
        KeyConditionExpression: string;
        ExpressionAttributeValues: Record<string, string>;
        Select?: string;
      }) => {
        const values = input.ExpressionAttributeValues;
        const prefix = values[':prefix'];
        if (input.IndexName === 'GSI1') {
          if (prefix === 'PET#') return { Items: [{ GSI1SK: `PET#active#${PET}` }] };
          if (prefix === 'RSER#')
            return { Items: Object.values(db.series).filter((s) => s.state === 'active') };
          return { Items: [] };
        }
        if (prefix?.startsWith('NE#') === true) {
          return { Items: db.entries.filter((e) => String(e.SK).startsWith(prefix)) };
        }
        if (prefix === 'RSER#') return { Items: Object.values(db.series) };
        if (prefix?.startsWith('OCC#') === true) {
          const seriesId = prefix.split('#')[1];
          return {
            Items: Object.values(db.occurrences)
              .filter((o) => o.seriesId === seriesId)
              .sort((a, b) => Number(b.seq) - Number(a.seq)),
          };
        }
        if (values[':lo']?.startsWith('OCC#') === true) {
          const [, seriesId, lo] = String(values[':lo']).split('#');
          const items = Object.values(db.occurrences).filter(
            (o) => o.seriesId === seriesId && Number(o.seq) >= Number(lo),
          );
          if (input.Select === 'COUNT') return { Count: items.length };
          return { Items: items.filter((o) => o.state === 'pending') };
        }
        return { Items: [] };
      },
    );
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(DeleteCommand).resolves({});
  ddb.on(BatchWriteCommand).resolves({});
};

export const cancelled = (reasons: { Code: string; Item?: Record<string, unknown> }[]): Error =>
  Object.assign(new Error('cancelled'), {
    name: 'TransactionCanceledException',
    CancellationReasons: reasons,
  });

/** Wire format of a plain item (strings and numbers only), as DynamoDB returns condition-failure items. */
export const wire = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [
      k,
      typeof v === 'number' ? { N: String(v) } : { S: String(v) },
    ]),
  );

export const OK = { Code: 'None' };
export const FAILED = { Code: 'ConditionalCheckFailed' };

export const conditionFailed = (item?: Record<string, unknown>): Error =>
  Object.assign(new Error('conditional'), {
    name: 'ConditionalCheckFailedException',
    ...(item === undefined ? {} : { Item: wire(item) }),
  });

// ---------------------------------------------------------------------------
// Dose series (005 CL-09)
// ---------------------------------------------------------------------------

export const RECORD_ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
export const DOSE_SERIES = idFromKey(SUB, 'dose', 'dose-key-0123456789abcdef');
export const doseOccId = (seq: number): string => occId(seq, DOSE_SERIES);
export const doseRef = (seq: number): { petId: string; seriesId: string; seq: number } =>
  ref(seq, DOSE_SERIES);

/**
 * A course of 2 doses a day (08:00 and 20:00, Europe/Paris) from 2026-12-20 to 2026-12-31. At NOW (2026-12-24 11:00
 * in Paris) the current dose is seq 10 (the 20:00 dose of 2026-12-24).
 */
export const makeDoseSeries = (over: Record<string, unknown> = {}): PlainItem => ({
  ...buildSeriesItem({
    sub: SUB,
    petId: PET,
    seriesId: DOSE_SERIES,
    kind: 'dose',
    title: 'Amoxicilline',
    category: 'medication',
    anchorDate: '2026-12-20',
    recurrence: { type: 'none' },
    repeatFrom: 'due',
    leadDays: [0],
    channels: ['inapp'],
    sourceRecordId: RECORD_ID,
    now: '2026-12-19T08:00:00.000Z',
  }),
  managedBy: 'record',
  dosageText: '  1 comprimé matin et soir\n',
  doseSchedule: { kind: 'times', times: ['08:00', '20:00'] },
  courseStart: '2026-12-20',
  courseEnd: '2026-12-31',
  currentSeq: 10,
  ...over,
});

export const makeDoseOcc = (
  seq: number,
  dueDate: string,
  dueTime: string,
  over: Record<string, unknown> = {},
): PlainItem => ({
  ...buildOccurrenceItem({
    sub: SUB,
    ref: doseRef(seq),
    title: 'Amoxicilline',
    category: 'medication',
    dueDate,
    dueTime,
    now: '2026-12-24T07:00:00.000Z',
  }),
  ...over,
});

/** The seeded fixture: the course of `makeDoseSeries` with its pending current dose. */
export const seedDose = (db: Db, seriesOver: Record<string, unknown> = {}): void => {
  seed(db, makeDoseSeries(seriesOver), makeDoseOcc(10, '2026-12-24', '20:00'));
};
