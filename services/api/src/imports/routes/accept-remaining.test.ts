// `POST /v1/imports/{importId}/accept-remaining` [US-047] [FR-138] [FR-139] [FR-140] [NFR-010] [NFR-034] (CL-19, CL-20).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  IMPORT,
  OTHER_SUB,
  PROP1,
  PROP2,
  fileItem,
  groupItem,
  ifMatch,
  makeCall,
  metaItem,
  nonRateUpdates,
  petMeta,
  profile,
  proposalItem,
  serve,
  setupRouterTest,
  teardownRouterTest,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeCall(handler as never);
const URL = `/v1/imports/${IMPORT}/accept-remaining`;

const ok = (value: string) => ({
  value,
  status: 'found',
  confidence: 'high',
  sources: [],
  requiresAck: false,
});
const full = (over: Record<string, unknown> = {}) =>
  proposalItem({
    fields: {
      product: ok('Rabisin'),
      batch: ok('A123'),
      date: ok('2026-03-01'),
      validUntil: ok('2027-02-28'),
    },
    ...over,
  });
const second = (over: Record<string, unknown> = {}) =>
  full({ SK: `PROP#g1#rabies_vaccination#${PROP2}`, ...over });

const seed = (items: Record<string, unknown>[], metaOver: Record<string, unknown> = {}) => {
  serve(ddb, [
    profile(),
    petMeta(),
    metaItem({ groups: [groupItem()], ...metaOver }),
    fileItem(),
    ...items,
  ] as never);
  ddb.on(UpdateCommand).callsFake(() => ({ Attributes: { count: 1, version: 5 } }));
};
const post = (headers: Record<string, string> = ifMatch(4)) => call('POST', URL, { headers });
const proposalWrites = () =>
  nonRateUpdates(ddb).filter((u: any) => String(u.Key.SK).startsWith('PROP#')) as any[];

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('POST accept-remaining', () => {
  it('[FR-139] accepts every undecided proposal, leaves decided ones alone, and answers the review', async () => {
    seed([full(), second({ decision: 'rejected' })]);
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect((bodyOf(res) as any).proposals).toHaveLength(2);
    const writes = proposalWrites();
    expect(writes).toHaveLength(1);
    expect(writes[0].Key.SK).toContain(PROP1);
    expect(Object.values(writes[0].ExpressionAttributeValues)).toContain('accepted');
    expect(writes[0].ConditionExpression).toContain('#version = :v');
  });

  it('[FR-138] [FR-139] is refused 409 ACKNOWLEDGEMENT_REQUIRED { proposals } while a flag is unacknowledged, and writes nothing', async () => {
    seed([
      full({
        fields: {
          product: ok('R'),
          date: ok('2026-03-01'),
          validUntil: ok('2027-02-28'),
          batch: { status: 'not_readable', sources: [], requiresAck: true },
        },
      }),
      second(),
    ]);
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'ACKNOWLEDGEMENT_REQUIRED',
      details: { proposals: [PROP1] },
    });
    expect(nonRateUpdates(ddb)).toEqual([]);
  });

  it('[FR-140] is refused 400 VALIDATION_FAILED when a proposal does not validate, with the proposal id in the path', async () => {
    seed([full({ edited: { validUntil: '2026-02-01' } })]);
    const res = await post();
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        issues: [
          {
            path: ['proposals', PROP1, 'fields', 'validUntil'],
            code: 'valid_until_not_after_date',
          },
        ],
      },
    });
    expect(nonRateUpdates(ddb)).toEqual([]);
  });

  it('[NFR-034] a stale import version is 409 VERSION_CONFLICT; a confirming import is read-only', async () => {
    seed([full()]);
    const stale = await post(ifMatch(1));
    expect(stale.statusCode).toBe(409);
    expect(bodyOf(stale)).toMatchObject({ code: 'VERSION_CONFLICT' });
    seed([full()], { status: 'confirming' });
    const busy = await post();
    expect(bodyOf(busy)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'import_confirming' },
    });
    expect(nonRateUpdates(ddb)).toEqual([]);
  });

  it("[NFR-010] another user's import is 404 and a missing If-Match is 400", async () => {
    seed([full()], { ownerId: OTHER_SUB });
    expect((await post()).statusCode).toBe(404);
    seed([full()]);
    expect((await call('POST', URL)).statusCode).toBe(400);
  });
});
