// `GET /v1/imports/{importId}` and `GET /v1/imports` [US-044] [US-046] [FR-123] [FR-126] [FR-133] [FR-134] [NFR-010]
// (CL-01, CL-04, CL-26, CL-27, CL-29).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

vi.mock('../../platform/cursor.ts', () => ({
  encodeCursor: ({ q, k }: { q: string; k: unknown }) =>
    Promise.resolve(`cur:${q}:${JSON.stringify(k)}`),
  decodeCursor: (cursor: string) => Promise.resolve(JSON.parse(cursor.slice(cursor.indexOf('{')))),
}));

import { handler } from '../handler.ts';
import {
  CREATED_AT,
  FILE1,
  FILE2,
  IMPORT,
  OTHER_SUB,
  PET,
  PROP1,
  SUB,
  fileItem,
  groupItem,
  makeCall,
  metaItem,
  petMeta,
  profile,
  proposalItem,
  serve,
  setupRouterTest,
  teardownRouterTest,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeCall(handler as never);
const ONE = `/v1/imports/${IMPORT}`;

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  serve(ddb, [
    profile(),
    petMeta(),
    metaItem(),
    fileItem(),
    fileItem({
      SK: `FILE#${FILE2}`,
      index: 1,
      label: 'second.pdf',
      source: 'upload',
      pages: 1,
      pageSizes: [[1, 1]],
      status: 'failed',
      reason: 'password_protected',
    }),
  ]);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('GET /v1/imports/{importId}', () => {
  it('[FR-126] returns the import and each file with its status and reason, an ETag and no-store', async () => {
    const res = await call('GET', ONE);
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({ etag: '"v4"', 'cache-control': 'no-store' });
    const view = bodyOf(res) as any;
    expect(view).toMatchObject({
      importId: IMPORT,
      status: 'ready_for_review',
      fileCount: 1,
      pageCount: 2,
      keepOriginals: true,
      version: 4,
      processor: 'fake',
      target: { kind: 'pet', petId: PET },
    });
    expect(view.files.map((f: any) => [f.index, f.status, f.reason])).toEqual([
      [0, 'done', undefined],
      [1, 'failed', 'password_protected'],
    ]);
    expect(view.actions).toEqual(['review', 'discard']);
  });

  it("[FR-134] [US-046] `deletesOn` is the creation date + 30 days in the owner's time zone", async () => {
    const view = bodyOf(await call('GET', ONE)) as any;
    expect(view.deletesOn).toBe('2027-01-25');
  });

  it('[FR-134] a draft is deleted after 1 day', async () => {
    serve(ddb, [profile(), metaItem({ status: 'draft' }), fileItem({ status: 'uploading' })]);
    const view = bodyOf(await call('GET', ONE)) as any;
    expect(view.deletesOn).toBe('2026-12-27');
    expect(view.status).toBe('draft');
  });

  it('[FR-133] [US-046] a queued import with no progress for 20 minutes reads failed: processing_timeout, without any write', async () => {
    serve(ddb, [
      profile(),
      metaItem({ status: 'queued', lastProgressAt: '2026-12-26T08:30:00.000Z' }),
      fileItem({ status: 'queued' }),
    ]);
    const view = bodyOf(await call('GET', ONE)) as any;
    expect(view).toMatchObject({ status: 'failed', reason: 'processing_timeout' });
    expect(view.actions).toEqual(['retry', 'enter_manually', 'discard']);
    expect(ddb.commandCalls(QueryCommand).length).toBeGreaterThan(0);
  });

  it('[FR-132] the groups carry a derived label, their proposal count and the shared-target warning', async () => {
    serve(ddb, [
      profile(),
      metaItem({
        groups: [
          groupItem(),
          groupItem({
            groupId: 'g2',
            identity: { number: '250269800000901' },
            mismatch: {
              targetNumber: '250269800000678',
              documentNumber: '250269800000901',
              otherPetId: PET,
            },
          }),
          groupItem({
            groupId: 'g3',
            identity: 'unassigned',
            assignment: undefined,
            matchedPetId: undefined,
          }),
        ],
      }),
      fileItem(),
      proposalItem(),
      proposalItem({ SK: `PROP#g1#vaccination#${PROP1.slice(0, 25)}Z` }),
    ]);
    const view = bodyOf(await call('GET', ONE)) as any;
    expect(view.groups[0]).toMatchObject({
      groupId: 'g1',
      label: 'Pet 1 (chip …678)',
      proposalCount: 2,
      sharedTargetWarning: true,
      labelParams: { index: 1, chipSuffix: '678' },
    });
    expect(view.groups[1]).toMatchObject({
      label: 'Pet 2 (chip …901)',
      mismatch: { targetNumberSuffix: '678', documentNumberSuffix: '901', otherPetId: PET },
    });
    expect(view.groups[2]).toMatchObject({
      groupId: 'g3',
      label: 'Unassigned pages',
      proposalCount: 0,
    });
    // never the whole identification number
    expect(JSON.stringify(view)).not.toContain('250269800000678');
  });

  it("[NFR-010] another user's import is 404", async () => {
    serve(ddb, [profile(), metaItem({ ownerId: OTHER_SUB }), fileItem()]);
    const res = await call('GET', ONE);
    expect(res.statusCode).toBe(404);
  });

  it('[NFR-010] a missing, an expired and a discarded import are 404', async () => {
    serve(ddb, [profile()]);
    expect((await call('GET', ONE)).statusCode).toBe(404);
    serve(ddb, [profile(), metaItem({ expiresAt: 1 }), fileItem()]);
    expect((await call('GET', ONE)).statusCode).toBe(404);
    serve(ddb, [profile(), metaItem({ status: 'discarded', discardStep: 'children' }), fileItem()]);
    expect((await call('GET', ONE)).statusCode).toBe(404);
  });

  it('[NFR-010] a malformed import id is a 400 on the path', async () => {
    const res = await call('GET', '/v1/imports/not-an-id');
    expect(res.statusCode).toBe(400);
  });

  it('[FR-146] a confirmed import with a pending reminder proposal offers `reminders`', async () => {
    serve(ddb, [
      profile(),
      metaItem({ status: 'confirmed', confirmedAt: CREATED_AT }),
      fileItem(),
      { PK: `IMPORT#${IMPORT}`, SK: 'RPROP#01JH8Z3K6Q2W9V7R5T4N3M2P1F', decision: 'undecided' },
    ]);
    const view = bodyOf(await call('GET', ONE)) as any;
    expect(view.actions).toEqual(['reminders']);
    expect(view.deletesOn).toBeUndefined();
  });

  it('[FR-133] a partially completed import with a decided proposal can no longer be retried', async () => {
    serve(ddb, [
      profile(),
      metaItem({ status: 'partially_completed' }),
      fileItem(),
      proposalItem({ decision: 'accepted' }),
    ]);
    expect((bodyOf(await call('GET', ONE)) as any).actions as string[]).toEqual([
      'review',
      'discard',
    ]);
    serve(ddb, [
      profile(),
      metaItem({ status: 'partially_completed' }),
      fileItem(),
      proposalItem(),
    ]);
    expect((bodyOf(await call('GET', ONE)) as any).actions as string[]).toEqual([
      'review',
      'retry',
      'discard',
    ]);
  });
});

describe('GET /v1/imports', () => {
  const second = '01JH8Z3K6Q2W9V7R5T4N3M2P2A';
  const created2 = '2026-12-25T08:00:00.000Z';
  const items = () => [
    profile(),
    petMeta(),
    metaItem(),
    metaItem({
      PK: `IMPORT#${second}`,
      GSI1SK: `IMPORT#${created2}#${second}`,
      status: 'failed',
      reason: 'upload_missing',
      target: { kind: 'new_pet' },
      createdAt: created2,
    }),
    metaItem({
      PK: `IMPORT#01JH8Z3K6Q2W9V7R5T4N3M2P3A`,
      GSI1SK: `IMPORT#2026-12-24T08:00:00.000Z#01JH8Z3K6Q2W9V7R5T4N3M2P3A`,
      status: 'discarded',
    }),
    metaItem({
      PK: `IMPORT#01JH8Z3K6Q2W9V7R5T4N3M2P4A`,
      GSI1SK: `IMPORT#2026-12-23T08:00:00.000Z#01JH8Z3K6Q2W9V7R5T4N3M2P4A`,
      expiresAt: 5,
    }),
    // another user's import never appears in this user's partition
    metaItem({
      PK: 'IMPORT#01JH8Z3K6Q2W9V7R5T4N3M2P5A',
      GSI1PK: `USER#${OTHER_SUB}`,
      ownerId: OTHER_SUB,
    }),
  ];

  it("[FR-126] [FR-134] lists the caller's imports newest first with the pet name and the deletion date; hides tombstones and expired items", async () => {
    serve(ddb, items());
    const res = await call('GET', '/v1/imports');
    expect(res.statusCode).toBe(200);
    const page = bodyOf(res) as any;
    expect(page.items.map((i: any) => i.importId)).toEqual([IMPORT, second]);
    expect(page.items[0]).toMatchObject({
      status: 'ready_for_review',
      petId: PET,
      petName: 'Rex',
      fileCount: 1,
      pageCount: 2,
      deletesOn: '2027-01-25',
      notSaved: true,
    });
    expect(page.items[1]).toMatchObject({ status: 'failed', reason: 'upload_missing' });
    expect(page.items[1].petId).toBeUndefined();
    expect(page.nextCursor).toBeUndefined();
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input as any;
    expect(q).toMatchObject({ IndexName: 'GSI1', ScanIndexForward: false, Limit: 20 });
    expect(q.ExpressionAttributeValues).toMatchObject({
      ':pk': `USER#${SUB}`,
      ':prefix': 'IMPORT#',
    });
  });

  it('[NFR-010] never reveals the name of a pet owned by someone else', async () => {
    serve(ddb, [
      ...items().filter((i) => i.SK !== 'META' || i.PK !== `PET#${PET}`),
      petMeta({ ownerId: OTHER_SUB }),
    ]);
    const page = bodyOf(await call('GET', '/v1/imports')) as any;
    expect(page.items[0].petName).toBeUndefined();
    expect(page.items[0].petId).toBe(PET);
  });

  it('[FR-126] the cursor is signed and bound to the caller; `limit` is honoured', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [metaItem()],
      LastEvaluatedKey: {
        PK: `IMPORT#${IMPORT}`,
        SK: 'META',
        GSI1PK: `USER#${SUB}`,
        GSI1SK: `IMPORT#${CREATED_AT}#${IMPORT}`,
      },
    });
    const page = bodyOf(await call('GET', '/v1/imports', { query: { limit: '1' } })) as any;
    expect(page.nextCursor).toContain(`imports:list:${SUB}`);
    expect((ddb.commandCalls(QueryCommand)[0]!.args[0].input as any).Limit).toBe(1);
    await call('GET', '/v1/imports', { query: { cursor: page.nextCursor } });
    expect(
      (ddb.commandCalls(QueryCommand)[1]!.args[0].input as any).ExclusiveStartKey,
    ).toMatchObject({ GSI1PK: `USER#${SUB}` });
  });

  it('[FR-126] limit above 50 is a validation error', async () => {
    expect((await call('GET', '/v1/imports', { query: { limit: '51' } })).statusCode).toBe(400);
  });
});

void FILE1;
