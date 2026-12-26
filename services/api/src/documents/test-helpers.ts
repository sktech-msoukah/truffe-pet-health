// Fixtures of the documents domain tests (not a test file): ids, a stored document and a tiny keyed view of the table
// behind the mocked DocumentClient (`GetItem` and `BatchGetItem` answer from it).
import { BatchGetCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import type { PlainItem } from '../platform/ddb-errors.ts';

export {
  PET_ID as PET,
  PET_ID_2 as PET2,
  SUB,
  OTHER_SUB,
  canceled,
  conditionFailedError,
  petMeta,
} from '../pets/test-helpers.ts';

export const DOC = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
export const DOC2 = '9Z8Y7X6W5V4T3S2R1Q0P9N8M7K';
export const REC = '7K2M3N4P5Q6R7S8T9V0W1X2Y3Z';
export const REC2 = '7K2M3N4P5Q6R7S8T9V0W1X2Y4A';
/** 10:00 in Paris, 2026-12-26. */
export const NOW = new Date('2026-12-26T09:00:00.000Z');

const SUBJECT = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';

/** An `available` document of the test account (one pet, one page, no link). */
export const docItem = (over: Record<string, unknown> = {}): PlainItem => ({
  PK: `USER#${SUBJECT}`,
  SK: `DOC#${DOC}`,
  LSI1SK: `DOC#2026-03-14#${DOC}`,
  entityType: 'Document',
  ownerId: SUBJECT,
  docId: DOC,
  title: 'Attestation',
  docType: 'insurance_certificate',
  docDate: '2026-03-14',
  sortDate: '2026-03-14',
  createdLocalDate: '2026-12-01',
  petIds: ['01JDX5K8Q2N3V4W5X6Y7Z8A9BC'],
  status: 'available',
  declaredMime: 'image/heic',
  declaredSize: 2000,
  mime: 'image/jpeg',
  sizeBytes: 1500,
  pages: 2,
  pageSizes: [
    [1200, 1600],
    [1200, 1600],
  ],
  s3Key: `vault/${SUBJECT}/${DOC}/original`,
  thumbKey: `vault/${SUBJECT}/${DOC}/thumb.webp`,
  linkCount: 0,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:40.000Z',
  version: 3,
  ...over,
});

export const recordItem = (recordId = REC, over: Record<string, unknown> = {}): PlainItem => ({
  PK: 'PET#01JDX5K8Q2N3V4W5X6Y7Z8A9BC',
  SK: `REC#${recordId}`,
  entityType: 'HealthRecord',
  ownerId: SUBJECT,
  recordId,
  petId: '01JDX5K8Q2N3V4W5X6Y7Z8A9BC',
  category: 'vaccination',
  date: '2026-03-01',
  product: 'Nobivac',
  valences: ['rabies'],
  version: 1,
  ...over,
});

export const keyOf = (item: Record<string, unknown>): string =>
  `${String(item.PK)}|${String(item.SK)}`;

/** `GetItem` and `BatchGetItem` answer from `items` (a missing key gives no item). */
export const serve = (
  ddb: AwsClientStub<DynamoDBDocumentClient>,
  items: readonly PlainItem[],
): Map<string, PlainItem> => {
  const store = new Map(items.map((i) => [keyOf(i), i]));
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => ({
    Item: store.get(keyOf(input.Key)),
  }));
  ddb
    .on(BatchGetCommand)
    .callsFake(
      (input: { RequestItems: Record<string, { Keys: { PK: string; SK: string }[] }> }) => {
        const out: Record<string, PlainItem[]> = {};
        for (const [table, req] of Object.entries(input.RequestItems)) {
          out[table] = req.Keys.flatMap((k) => {
            const item = store.get(keyOf(k));
            return item === undefined ? [] : [item];
          });
        }
        return { Responses: out };
      },
    );
  return store;
};

export const profile = (over: Record<string, unknown> = {}): PlainItem => ({
  PK: `USER#${SUBJECT}`,
  SK: 'PROFILE',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  language: 'en',
  ...over,
});

export const counters = (over: Record<string, unknown> = {}): PlainItem => ({
  PK: `USER#${SUBJECT}`,
  SK: 'COUNTERS',
  storageBytesUsed: 0,
  ...over,
});
