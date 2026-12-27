// `GET /v1/imports/{importId}/review` [US-047] [FR-130] [FR-136] [FR-137] [FR-138] [FR-139] [FR-140] [NFR-010] (CL-11,
// CL-16 to CL-19). The handler goes through the real router and platform chain; the table is the keyed view of `serve`.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import {
  DynamoDBDocumentClient,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { ImportReviewSchema } from '@truffe-pet-health/shared/api/imports';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  FILE1,
  IMPORT,
  OTHER_SUB,
  PET,
  PROP1,
  PROP2,
  fileItem,
  groupItem,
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
const REVIEW = `/v1/imports/${IMPORT}/review`;

const page = (n: number, over: Record<string, unknown> = {}) => ({
  PK: `IMPORT#${IMPORT}`,
  SK: `PAGE#${FILE1}#00${n}`,
  fileId: FILE1,
  page: n,
  outcome: 'done',
  docType: 'vaccination_record',
  section: 'rabies_vaccination',
  items: [],
  ...over,
});

const ok = (value: string, confidence = 'high') => ({
  value,
  status: 'found',
  confidence,
  sources: [],
  requiresAck: false,
});
/** A rabies proposal with its four key fields found (CL-19: a missing key field is flagged). */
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

const base = (metaOver: Record<string, unknown> = {}, extra: Record<string, unknown>[] = []) => [
  profile(),
  petMeta(),
  metaItem({ groups: [groupItem()], ...metaOver }),
  fileItem(),
  page(1),
  page(2, { docType: 'other_or_unreadable', section: undefined }),
  full(),
  ...extra,
];

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  serve(ddb, base());
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('GET /v1/imports/{importId}/review', () => {
  it('[FR-136] answers the import, the pages with their sizes, the proposals and the summary, valid against the contract', async () => {
    const res = await call('GET', REVIEW);
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({ etag: '"v4"', 'cache-control': 'no-store' });
    const review = bodyOf(res) as any;
    expect(ImportReviewSchema.safeParse(review).success).toBe(true);
    expect(review.import).toMatchObject({ importId: IMPORT, status: 'ready_for_review' });
    expect(review.pages).toEqual([
      {
        fileId: FILE1,
        page: 1,
        docType: 'vaccination_record',
        section: 'rabies_vaccination',
        width: 1200,
        height: 1568,
        outcome: 'done',
      },
      {
        fileId: FILE1,
        page: 2,
        docType: 'other_or_unreadable',
        width: 1200,
        height: 1568,
        outcome: 'done',
      },
    ]);
    expect(review.proposals).toHaveLength(1);
    expect(review.proposals[0]).toMatchObject({
      proposalId: PROP1,
      groupId: 'g1',
      recordType: 'rabies_vaccination',
      decision: 'undecided',
      version: 1,
      canAccept: true,
    });
    expect(review.proposals[0].fields.product).toMatchObject({
      value: 'Rabisin',
      status: 'found',
      confidence: 'high',
      requiresAck: false,
      acknowledged: false,
      edited: false,
    });
    expect(review.summary).toEqual({
      undecided: 1,
      unacknowledgedFlags: 0,
      canAcceptAllRemaining: true,
      canConfirm: false,
    });
  });

  it('[FR-137] reading the review writes nothing: nothing is saved before the confirmation', async () => {
    await call('GET', REVIEW);
    expect(nonRateUpdates(ddb)).toEqual([]);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
    expect(
      ddb
        .commandCalls(UpdateCommand)
        .filter(
          (c) =>
            !String((c.args[0].input as any).Key.PK).startsWith('IMPORT#') &&
            !String((c.args[0].input as any).Key.PK).startsWith('USER#'),
        ),
    ).toEqual([]);
  });

  it('[FR-138] [FR-139] a flagged field must be acknowledged: the proposal cannot be accepted and "accept all remaining" is off', async () => {
    serve(
      ddb,
      base({}, [
        full({
          fields: {
            product: ok('Rabisin'),
            date: ok('2026-03-01'),
            validUntil: ok('2027-02-28'),
            batch: { status: 'not_readable', sources: [], requiresAck: true },
          },
        }),
      ]),
    );
    const review = bodyOf(await call('GET', REVIEW)) as any;
    expect(review.proposals[0].fields.batch).toMatchObject({
      status: 'not_readable',
      requiresAck: true,
      acknowledged: false,
    });
    expect(review.proposals[0].canAccept).toBe(false);
    expect(review.summary).toMatchObject({ unacknowledgedFlags: 1, canAcceptAllRemaining: false });
  });

  it('[FR-140] a proposal that fails the manual-entry validation carries its issues on fields.<name> and cannot be accepted', async () => {
    serve(
      ddb,
      base({}, [
        full({
          fields: {
            product: ok('Rabisin'),
            batch: ok('A123'),
            date: ok('2026-03-01'),
            validUntil: ok('2026-02-01'),
          },
        }),
      ]),
    );
    const review = bodyOf(await call('GET', REVIEW)) as any;
    expect(review.proposals[0].validationIssues).toContainEqual({
      path: ['fields', 'validUntil'],
      code: 'valid_until_not_after_date',
    });
    expect(review.proposals[0].canAccept).toBe(false);
    expect(review.summary.canAcceptAllRemaining).toBe(false);
  });

  it('[FR-138] an edit replaces the value, counts as acknowledged and is marked edited', async () => {
    serve(
      ddb,
      base({}, [
        full({
          fields: {
            product: { ...ok('Rabisin', 'low'), requiresAck: true },
            batch: ok('A123'),
            date: ok('2026-03-01'),
            validUntil: ok('2027-02-28'),
          },
          edited: { product: 'Rabisin 2' },
        }),
      ]),
    );
    const field = (bodyOf(await call('GET', REVIEW)) as any).proposals[0].fields.product;
    expect(field).toMatchObject({
      value: 'Rabisin 2',
      edited: true,
      acknowledged: true,
      requiresAck: true,
    });
    expect(field).not.toHaveProperty('confidence');
  });

  it('[FR-142] [FR-143] canConfirm needs every proposal decided, every group assigned and every mismatch resolved', async () => {
    const decided = (over: Record<string, unknown> = {}) => full({ decision: 'accepted', ...over });
    serve(ddb, [
      profile(),
      petMeta(),
      metaItem({ groups: [groupItem({ assignment: undefined })] }),
      fileItem(),
      decided(),
    ]);
    expect((bodyOf(await call('GET', REVIEW)) as any).summary).toMatchObject({
      undecided: 0,
      canConfirm: false,
    });
    serve(ddb, [profile(), petMeta(), metaItem({ groups: [groupItem()] }), fileItem(), decided()]);
    expect((bodyOf(await call('GET', REVIEW)) as any).summary).toMatchObject({
      undecided: 0,
      canConfirm: true,
    });
  });

  it('[FR-141] a duplicate shows its record, its default action and the results of a confirmed proposal', async () => {
    serve(
      ddb,
      base({ status: 'confirmed' }, [
        proposalItem({
          SK: `PROP#g1#rabies_vaccination#${PROP2}`,
          decision: 'accepted',
          duplicateOf: { recordId: PROP1, category: 'vaccination', date: '2026-03-01' },
          duplicateAction: 'skip',
          skippedReason: 'duplicate_skipped',
          confirmState: 'done',
        }),
      ]),
    );
    const review = bodyOf(await call('GET', REVIEW)) as any;
    const dup = review.proposals.find((p: any) => p.proposalId === PROP2);
    expect(dup).toMatchObject({
      duplicateOf: { recordId: PROP1, date: '2026-03-01' },
      duplicateAction: 'skip',
      result: { skippedReason: 'duplicate_skipped' },
    });
  });

  it('[NFR-010] an import that is not ready yet is 409 RESOURCE_READ_ONLY import_not_ready', async () => {
    serve(ddb, base({ status: 'processing' }));
    const res = await call('GET', REVIEW);
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'import_not_ready' },
    });
  });

  it("[NFR-010] [FR-126] another user's import and a missing one are 404", async () => {
    serve(ddb, base({ ownerId: OTHER_SUB }));
    expect((await call('GET', REVIEW)).statusCode).toBe(404);
    serve(ddb, [profile(), petMeta()]);
    expect((await call('GET', REVIEW)).statusCode).toBe(404);
  });

  it('[NFR-010] a malformed import id is a 400 validation error', async () => {
    expect((await call('GET', '/v1/imports/not-an-id/review')).statusCode).toBe(400);
  });

  it('[FR-141] the pet species of the group is read uncached for the validation (an assigned pet that is gone does not break the review)', async () => {
    serve(ddb, [
      profile(),
      metaItem({ groups: [groupItem({ assignment: { kind: 'pet', petId: PET } })] }),
      fileItem(),
      proposalItem(),
    ]);
    const res = await call('GET', REVIEW);
    expect(res.statusCode).toBe(200);
  });
});
