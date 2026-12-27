// Fixtures of the reminder proposal tests (not a test file): an in-memory table behind the mocked DocumentClient that
// answers Get, Query (table and LSI1), BatchWrite and the conditional Updates of `RPROP#` and records.
import {
  BatchWriteCommand,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { conditionFailedError, SUB } from '../pets/test-helpers.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';

export { SUB };
export const OTHER_SUB = '7c0d1e2f-3a4b-4c5d-8e6f-0a1b2c3d4e5f';
export const IMPORT = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
export const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
export const NOW = new Date('2026-12-26T10:00:00.000Z');
export const TODAY = '2026-12-26';

export type Store = Map<string, PlainItem>;
const k = (PK: string, SK: string): string => `${PK}|${SK}`;
export const put = (store: Store, item: PlainItem): void => {
  store.set(k(String(item.PK), String(item.SK)), item);
};
export const at = (store: Store, key: { PK: string; SK: string }): PlainItem | undefined =>
  store.get(k(key.PK, key.SK));

export const importMeta = (over: Record<string, unknown> = {}): PlainItem => ({
  ...keys.import(IMPORT),
  entityType: 'Import',
  ownerId: SUB,
  status: 'confirming',
  groups: [{ groupId: 'g1', assignment: { kind: 'pet', petId: PET } }],
  version: 5,
  ...over,
});

export const profile = (over: Record<string, unknown> = {}): PlainItem => ({
  ...keys.userProfile(SUB),
  timeZone: 'Europe/Paris',
  language: 'en',
  notify: { defaultLeadDays: [7, 0] },
  ...over,
});

export const pet = (): PlainItem => ({ ...keys.pet(PET), ownerId: SUB, status: 'active' });

export const recordId = (n: number): string => idFromKey(SUB, 'record', `imp-${IMPORT}-p${n}`);
const proposalIdOfN = (n: number): string => idFromKey(SUB, 'proposal', `p${n}`);
export const PROPOSAL = proposalIdOfN;

export const savedRecord = (
  n: number,
  category: string,
  over: Record<string, unknown> = {},
): PlainItem => ({
  ...keys.healthRecord(PET, recordId(n)),
  entityType: 'HealthRecord',
  ownerId: SUB,
  petId: PET,
  recordId: recordId(n),
  category,
  date: '2026-12-20',
  version: 1,
  ...over,
});

/** A decided `PROP#` whose record was created. */
export const acceptedProposal = (
  n: number,
  recordType: string,
  fields: Record<string, unknown> = {},
  over: Record<string, unknown> = {},
): PlainItem => ({
  ...keys.import(IMPORT),
  SK: `PROP#g1#${recordType}#${proposalIdOfN(n)}`,
  entityType: 'ExtractionProposal',
  groupId: 'g1',
  recordType,
  fields,
  decision: 'accepted',
  edited: {},
  createdRecordId: recordId(n),
  confirmState: 'done',
  version: 3,
  ...over,
});

const found = (value: string): Record<string, unknown> => ({
  status: 'found',
  value,
  sources: [],
  requiresAck: false,
});
export const field = found;

export const series = (seriesId: string, over: Record<string, unknown> = {}): PlainItem => ({
  ...keys.reminderSeries(PET, seriesId),
  entityType: 'ReminderSeries',
  ownerId: SUB,
  petId: PET,
  kind: 'reminder',
  state: 'active',
  title: 'Rage',
  category: 'vaccination',
  currentSeq: 1,
  version: 2,
  ...over,
});

export const occurrence = (
  seriesId: string,
  dueDate: string,
  over: Record<string, unknown> = {},
): PlainItem => ({
  ...keys.reminderOccurrence({ petId: PET, seriesId, seq: 1 }),
  LSI1SK: `OCC#${dueDate}#${seriesId}#000001`,
  entityType: 'ReminderOccurrence',
  ownerId: SUB,
  petId: PET,
  seriesId,
  seq: 1,
  title: 'Rage',
  category: 'vaccination',
  dueDate,
  state: 'pending',
  version: 4,
  ...over,
});

const NAME_VALUE = /(#\w+) = (:\w+)/g;

/** Installs the table; `failUpdates` lets a test make the next conditional updates fail with a given current item. */
export function installFake(ddb: AwsClientStub<DynamoDBDocumentClient>, store: Store): void {
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    const item = at(store, input.Key);
    return item === undefined ? {} : { Item: item };
  });
  ddb
    .on(QueryCommand)
    .callsFake(
      (input: {
        IndexName?: string;
        ExpressionAttributeValues: Record<string, string>;
        FilterExpression?: string;
      }) => {
        const v = input.ExpressionAttributeValues;
        const all = [...store.values()];
        if (input.IndexName === 'LSI1') {
          return {
            Items: all.filter(
              (i) =>
                i.PK === v[':pk'] &&
                typeof i.LSI1SK === 'string' &&
                i.LSI1SK >= v[':lo']! &&
                i.LSI1SK <= v[':hi']! &&
                i.state === v[':pending'] &&
                i.category === v[':category'],
            ),
          };
        }
        return {
          Items: all
            .filter((i) => i.PK === v[':pk'] && String(i.SK).startsWith(v[':prefix'] ?? ''))
            .sort((a, b) => String(a.SK).localeCompare(String(b.SK))),
        };
      },
    );
  ddb.on(BatchWriteCommand).callsFake((input: { RequestItems: Record<string, unknown[]> }) => {
    for (const requests of Object.values(input.RequestItems)) {
      for (const r of requests as { PutRequest?: { Item: PlainItem } }[]) {
        if (r.PutRequest !== undefined) put(store, r.PutRequest.Item);
      }
    }
    return {};
  });
  ddb.on(TransactWriteCommand).resolves({});
  ddb
    .on(UpdateCommand)
    .callsFake(
      (input: {
        Key: { PK: string; SK: string };
        UpdateExpression: string;
        ConditionExpression?: string;
        ExpressionAttributeNames: Record<string, string>;
        ExpressionAttributeValues: Record<string, unknown>;
      }) => {
        const current = at(store, input.Key);
        const v = input.ExpressionAttributeValues;
        if (current === undefined) throw conditionFailedError();
        const wantVersion = (v[':v'] ?? v[':expected']) as number | undefined;
        if (wantVersion !== undefined && current.version !== wantVersion) {
          throw conditionFailedError(current);
        }
        if (v[':decision'] !== undefined && current.decision !== v[':decision']) {
          throw conditionFailedError(current);
        }
        const next: PlainItem = { ...current };
        const setPart = input.UpdateExpression.split(' ADD ')[0]!;
        for (const [, name, value] of setPart.matchAll(NAME_VALUE)) {
          const attr = input.ExpressionAttributeNames[name!]!;
          if (attr === 'version') continue;
          next[attr] = v[value!];
        }
        next.version = Number(current.version) + 1;
        put(store, next);
        return { Attributes: next };
      },
    );
}
