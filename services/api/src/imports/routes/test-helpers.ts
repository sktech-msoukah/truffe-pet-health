// Fixtures of the import route tests (not a test file): ids, stored items, a small keyed view of the table behind the
// mocked DocumentClient (`GetItem`, `BatchGetItem` and the partition / GSI1 / LSI2 `Query` shapes the routes use) and the
// request helper going through the real router and platform middleware chain.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { AwsClientStub } from 'aws-sdk-client-mock';
import { vi } from 'vitest';
import { setTransactSleep } from '../../pets/common.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { resetDocClient } from '../../platform/ddb.ts';
import {
  asStructured,
  jwtEvent,
  lambdaContext,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../../platform/middleware/session-guard.ts';
import { setImportWorkerInvoker } from '../trigger.ts';
import { setImportsClock } from './common.ts';

export {
  OTHER_SUB,
  SUB,
  PET_ID as PET,
  PET_ID_2 as PET2,
  canceled,
  conditionFailedError,
  petMeta,
} from '../../pets/test-helpers.ts';
export { DOC, DOC2, docItem } from '../../documents/test-helpers.ts';

export const IMPORT = '01JH8Z3K6Q2W9V7R5T4N3M2P1A';
export const FILE1 = '01JH8Z3K6Q2W9V7R5T4N3M2P1B';
export const FILE2 = '01JH8Z3K6Q2W9V7R5T4N3M2P1C';
export const PROP1 = '01JH8Z3K6Q2W9V7R5T4N3M2P1D';
export const PROP2 = '01JH8Z3K6Q2W9V7R5T4N3M2P1E';
export const KEY = 'key-0123456789abcdef';
/** 10:00 in Paris, 2026-12-26. */
export const NOW = new Date('2026-12-26T09:00:00.000Z');
export const CREATED_AT = '2026-12-26T08:00:00.000Z';

const SUBJECT = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const PET_ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';

/** The caller's profile (DISC-2 accepted unless overridden). */
export const profile = (over: Record<string, unknown> = {}): PlainItem => ({
  PK: `USER#${SUBJECT}`,
  SK: 'PROFILE',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  language: 'en',
  consents: { disc2: { seq: 1, at: '2026-12-01T10:00:00.000Z' } },
  ...over,
});

export const metaItem = (over: Record<string, unknown> = {}): PlainItem => ({
  PK: `IMPORT#${IMPORT}`,
  SK: 'META',
  entityType: 'Import',
  ownerId: SUBJECT,
  GSI1PK: `USER#${SUBJECT}`,
  GSI1SK: `IMPORT#${CREATED_AT}#${IMPORT}`,
  target: { kind: 'pet', petId: PET_ID },
  status: 'ready_for_review',
  fileCount: 1,
  filesPending: 0,
  pageCount: 2,
  keepOriginals: true,
  requestHash: 'h',
  processor: 'fake',
  modelId: 'eu.amazon.nova-lite-v1:0',
  quotaMonth: '2026-12',
  quotaCommitted: true,
  createdAt: CREATED_AT,
  submittedAt: CREATED_AT,
  readyAt: '2026-12-26T08:05:00.000Z',
  lastProgressAt: '2026-12-26T08:05:00.000Z',
  expiresAt: Math.floor(NOW.getTime() / 1000) + 29 * 86_400,
  version: 4,
  ...over,
});

export const fileItem = (over: Record<string, unknown> = {}): PlainItem => ({
  PK: `IMPORT#${IMPORT}`,
  SK: `FILE#${FILE1}`,
  entityType: 'ImportFile',
  index: 0,
  source: 'upload',
  label: 'ZEBRALABEL.jpg',
  declaredMime: 'image/jpeg',
  declaredSize: 1000,
  mime: 'image/webp',
  pages: 2,
  pageSizes: [
    [1200, 1568],
    [1200, 1568],
  ],
  status: 'done',
  expiresAt: Math.floor(NOW.getTime() / 1000) + 29 * 86_400,
  ...over,
});

export const proposalItem = (over: Record<string, unknown> = {}): PlainItem => ({
  PK: `IMPORT#${IMPORT}`,
  SK: `PROP#g1#rabies_vaccination#${PROP1}`,
  entityType: 'ExtractionProposal',
  groupId: 'g1',
  recordType: 'rabies_vaccination',
  fields: {
    product: {
      value: 'Rabisin',
      status: 'found',
      confidence: 'high',
      sources: [],
      requiresAck: false,
    },
    date: {
      value: '2026-03-01',
      status: 'found',
      confidence: 'high',
      sources: [],
      requiresAck: false,
    },
  },
  decision: 'undecided',
  acknowledged: [],
  edited: {},
  version: 1,
  ...over,
});

export const groupItem = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  groupId: 'g1',
  identity: { number: '250269800000678' },
  assignment: { kind: 'pet', petId: PET_ID },
  matchedPetId: PET_ID,
  ...over,
});

const keyOf = (item: Record<string, unknown>): string => `${String(item.PK)}|${String(item.SK)}`;

/**
 * Serves the mocked table from `items`: `GetItem`, `BatchGetItem`, `Query` on a partition (`SK` prefix or between), on GSI1
 * (`begins_with` of `GSI1SK`) and on LSI2. A missing key gives no item. `Update` and `TransactWrite` resolve by default.
 */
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
  ddb
    .on(QueryCommand)
    .callsFake(
      (input: { IndexName?: string; ExpressionAttributeValues: Record<string, string> }) => {
        const v = input.ExpressionAttributeValues;
        const all = [...store.values()];
        if (input.IndexName === 'GSI1') {
          const prefix = v[':prefix'] ?? '';
          const rows = all
            .filter((i) => i.GSI1PK === v[':pk'] && String(i.GSI1SK).startsWith(prefix))
            .sort((a, b) => String(b.GSI1SK).localeCompare(String(a.GSI1SK)));
          return { Items: rows };
        }
        if (input.IndexName === 'LSI2') {
          const prefix = v[':prefix'] ?? '';
          return {
            Items: all.filter(
              (i) =>
                i.PK === v[':pk'] && typeof i.LSI2SK === 'string' && i.LSI2SK.startsWith(prefix),
            ),
          };
        }
        const rows = all.filter((i) => {
          if (i.PK !== v[':pk']) return false;
          const sk = String(i.SK);
          if (v[':prefix'] !== undefined) return sk.startsWith(v[':prefix']);
          if (v[':from'] !== undefined && v[':to'] !== undefined) {
            return sk >= v[':from'] && sk <= v[':to'];
          }
          return true;
        });
        return { Items: rows.sort((a, b) => String(a.SK).localeCompare(String(b.SK))) };
      },
    );
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(TransactWriteCommand).resolves({});
  return store;
};

/** Standard environment of a router test: env, clocks, session guard, rate-limit deps, trigger invoker. */
export const setupRouterTest = (): { invoker: ReturnType<typeof vi.fn> } => {
  resetDocClient();
  clearSessionCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  setImportsClock(() => NOW);
  setTransactSleep(() => Promise.resolve());
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  process.env.IMPORT_WORKER_FUNCTION_NAME = 'import-worker';
  setDefaultProfileReader(() =>
    Promise.resolve({
      status: 'active',
      tokensValidAfter: '1970-01-01T00:00:00.000Z',
      consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
    }),
  );
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  const invoker = vi.fn().mockResolvedValue(undefined);
  setImportWorkerInvoker(invoker);
  return { invoker };
};

export const teardownRouterTest = (): void => {
  setImportsClock(undefined);
  setImportWorkerInvoker(undefined);
  vi.useRealTimers();
};

export interface CallOptions {
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
}

/** Calls a handler through the real platform chain (JWT claims, session guard, validation, rate limits). */
export const makeCall =
  (handler: (event: never, context: never) => Promise<unknown>) =>
  (
    method: string,
    path: string,
    opts: CallOptions = {},
  ): Promise<ReturnType<typeof asStructured>> =>
    handler(
      jwtEvent({
        method,
        path,
        headers: opts.headers ?? {},
        ...(opts.query !== undefined && { queryStringParameters: opts.query }),
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      }) as never,
      lambdaContext() as never,
    ).then(asStructured);

export const ifMatch = (v: number): Record<string, string> => ({ 'if-match': `"v${v}"` });
export const idemKey = (key = KEY): Record<string, string> => ({ 'idempotency-key': key });

/** The `UpdateCommand`s that are not rate-limit counters. */
export const nonRateUpdates = (
  ddb: AwsClientStub<DynamoDBDocumentClient>,
): { Key: { PK: string; SK: string }; UpdateExpression: string; [k: string]: unknown }[] =>
  ddb
    .commandCalls(UpdateCommand)
    .map((c) => c.args[0].input as never)
    .filter(
      (i: { Key: { PK: string } }) =>
        i.Key.PK.startsWith('IMPORT#') || i.Key.PK.startsWith('USER#'),
    );

/** `CONFIG#ai/CURRENT` as stored by 008 T016 (only the given attributes). */
export const aiConfigItem = (over: Record<string, unknown> = {}): PlainItem => ({
  PK: 'CONFIG#ai',
  SK: 'CURRENT',
  entityType: 'AiConfig',
  version: 3,
  ...over,
});

/** `AISPEND#<utc month>/TOTAL` (micro-USD spent). */
export const spendItem = (spentMicroUsd: number, month = '2026-12'): PlainItem => ({
  PK: `AISPEND#${month}`,
  SK: 'TOTAL',
  spentMicroUsd,
});

/** `USER#<sub>/QUOTA#<month>` with `importsCounted`. */
export const quotaItem = (importsCounted: number, month = '2026-12'): PlainItem => ({
  PK: `USER#${SUBJECT}`,
  SK: `QUOTA#${month}`,
  importsCounted,
});
