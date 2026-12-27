// `PATCH /v1/imports/{importId}` [US-048] [FR-132] [FR-134] [FR-141] [FR-142] [FR-144] [NFR-010] [NFR-011] (CL-14, CL-15, CL-24).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/non-nullable-type-assertion-style, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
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
  PET2,
  PROP1,
  PROP2,
  conditionFailedError,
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
const ONE = `/v1/imports/${IMPORT}`;
const patch = (b: unknown, headers: Record<string, string> = ifMatch(4)) =>
  call('PATCH', ONE, { body: b, headers });

const mismatchGroup = () =>
  groupItem({
    groupId: 'g2',
    identity: { number: '250269800000901' },
    matchedPetId: PET2,
    assignment: undefined,
    mismatch: {
      targetNumber: '250269800000678',
      documentNumber: '250269800000901',
      otherPetId: PET2,
    },
  });
const pet2 = () => petMeta({ PK: `PET#${PET2}`, name: 'Max' });
const rec = (over: Record<string, unknown> = {}) => ({
  PK: `PET#${PET2}`,
  SK: 'REC#01JH8Z3K6Q2W9V7R5T4N3M2P9A',
  LSI2SK: 'REC#vaccination#2026-03-01#01JH8Z3K6Q2W9V7R5T4N3M2P9A',
  recordId: '01JH8Z3K6Q2W9V7R5T4N3M2P9A',
  category: 'vaccination',
  date: '2026-03-01',
  product: 'Rabisin',
  ...over,
});

const base = (metaOver: Record<string, unknown> = {}, extra: Record<string, unknown>[] = []) => [
  profile(),
  petMeta(),
  pet2(),
  metaItem({ groups: [groupItem(), mismatchGroup()], ...metaOver }),
  fileItem(),
  proposalItem({ groupId: 'g2', SK: `PROP#g2#rabies_vaccination#${PROP2}` }),
  rec(),
  ...extra,
];

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  serve(ddb, base());
  ddb
    .on(UpdateCommand)
    .callsFake((input: { Key: { PK: string } }) =>
      input.Key.PK.startsWith('IMPORT#')
        ? { Attributes: { ...metaItem({ groups: [], version: 5 }), keepOriginals: false } }
        : { Attributes: { count: 1 } },
    );
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('PATCH /v1/imports/{importId}', () => {
  it('[FR-134] sets keepOriginals with the expected version and a stored-status condition; answers the new view with its ETag', async () => {
    const res = await patch({ keepOriginals: false });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v5"');
    expect((bodyOf(res) as any).keepOriginals).toBe(false);
    const u = nonRateUpdates(ddb).find((x) => x.Key.SK === 'META') as any;
    expect(u.ConditionExpression).toContain('#version = :v');
    expect(u.ExpressionAttributeValues[':v']).toBe(4);
    expect(Object.values(u.ExpressionAttributeValues)).toContain('ready_for_review');
    expect(Object.values(u.ExpressionAttributeValues)).toContain('partially_completed');
  });

  it("[FR-132] assigning a group to another pet checks that pet is the caller's and active, and stores the assignment without a label", async () => {
    const res = await patch({
      groups: [{ groupId: 'g1', assignment: { kind: 'pet', petId: PET2 } }],
    });
    expect(res.statusCode).toBe(200);
    const u = nonRateUpdates(ddb).find((x) => x.Key.SK === 'META') as any;
    const groups = Object.values(u.ExpressionAttributeValues).find((v) =>
      Array.isArray(v),
    ) as any[];
    expect(groups[0]).toMatchObject({ groupId: 'g1', assignment: { kind: 'pet', petId: PET2 } });
    expect(groups[0].label).toBeUndefined();
  });

  it('[FR-141] [US-048] reassigning a group re-runs its duplicate check against the new pet: a matching record sets duplicateOf with the default action skip', async () => {
    await patch({ groups: [{ groupId: 'g2', assignment: { kind: 'pet', petId: PET2 } }] });
    const u = nonRateUpdates(ddb).find((x) => String(x.Key.SK).startsWith('PROP#')) as any;
    expect(u.Key.SK).toBe(`PROP#g2#rabies_vaccination#${PROP2}`);
    expect(u.ConditionExpression).toContain('#version = :v');
    expect(Object.values(u.ExpressionAttributeValues)).toContainEqual({
      recordId: '01JH8Z3K6Q2W9V7R5T4N3M2P9A',
      category: 'vaccination',
      date: '2026-03-01',
    });
    expect(Object.values(u.ExpressionAttributeValues)).toContain('skip');
  });

  it('[FR-141] CR-007-22: an owner assignment is marked assignedBy owner', async () => {
    await patch({ groups: [{ groupId: 'g1', assignment: { kind: 'pet', petId: PET2 } }] });
    const u = nonRateUpdates(ddb).find((x) => x.Key.SK === 'META') as any;
    const groups = Object.values(u.ExpressionAttributeValues).find((v) =>
      Array.isArray(v),
    ) as any[];
    expect(groups[0]).toMatchObject({ groupId: 'g1', assignedBy: 'owner' });
  });

  it('[FR-141] CR-007-24: a written proposal of a reassigned group is left alone (its decision is final)', async () => {
    serve(
      ddb,
      base({}, [
        proposalItem({
          SK: `PROP#g1#rabies_vaccination#${PROP1}`,
          decision: 'accepted',
          confirmState: 'done',
          createdRecordId: 'REC1',
          version: 3,
          duplicateOf: { recordId: 'old', category: 'vaccination', date: '2026-03-01' },
        }),
      ]),
    );
    ddb
      .on(UpdateCommand)
      .callsFake((input: { Key: { PK: string } }) =>
        input.Key.PK.startsWith('IMPORT#')
          ? { Attributes: metaItem({ version: 5 }) }
          : { Attributes: { count: 1 } },
      );
    await patch({ groups: [{ groupId: 'g1', assignment: { kind: 'new_pet' } }] });
    expect(nonRateUpdates(ddb).some((x) => String(x.Key.SK).startsWith('PROP#g1#'))).toBe(false);
  });

  it('[FR-141] a group moved to a new pet loses the duplicate it had (a decided proposal returns to undecided)', async () => {
    serve(
      ddb,
      base({}, [
        proposalItem({
          SK: `PROP#g1#rabies_vaccination#${PROP1}`,
          decision: 'accepted',
          version: 3,
          duplicateOf: { recordId: 'old', category: 'vaccination', date: '2026-03-01' },
          duplicateAction: 'skip',
        }),
      ]),
    );
    ddb
      .on(UpdateCommand)
      .callsFake((input: { Key: { PK: string } }) =>
        input.Key.PK.startsWith('IMPORT#')
          ? { Attributes: metaItem({ version: 5 }) }
          : { Attributes: { count: 1 } },
      );
    await patch({ groups: [{ groupId: 'g1', assignment: { kind: 'new_pet' } }] });
    const u = nonRateUpdates(ddb).find(
      (x) => x.Key.SK === `PROP#g1#rabies_vaccination#${PROP1}`,
    ) as any;
    expect(u.UpdateExpression).toMatch(/REMOVE/);
    expect(Object.values(u.ExpressionAttributeNames)).toEqual(
      expect.arrayContaining(['duplicateOf', 'duplicateAction', 'decidedAt']),
    );
    expect(Object.values(u.ExpressionAttributeValues)).toContain('undecided');
    expect(u.ExpressionAttributeValues[':v']).toBe(3);
  });

  it('[FR-142] [US-048] a mismatch resolved with `assign_other` assigns the group to the matched pet; `new_pet` and `confirm_correction` follow the CL-15 rules', async () => {
    await patch({ groups: [{ groupId: 'g2', resolution: 'assign_other' }] });
    let u = nonRateUpdates(ddb).find((x) => x.Key.SK === 'META') as any;
    let groups = Object.values(u.ExpressionAttributeValues).find((v) => Array.isArray(v)) as any[];
    expect(groups[1]).toMatchObject({
      assignment: { kind: 'pet', petId: PET2 },
      mismatch: { resolution: 'assign_other' },
    });

    ddb.resetHistory();
    await patch({ groups: [{ groupId: 'g2', resolution: 'new_pet' }] });
    u = nonRateUpdates(ddb).find((x) => x.Key.SK === 'META') as any;
    groups = Object.values(u.ExpressionAttributeValues).find((v) => Array.isArray(v)) as any[];
    expect(groups[1].assignment).toEqual({ kind: 'new_pet' });

    ddb.resetHistory();
    await patch({ groups: [{ groupId: 'g2', resolution: 'confirm_correction' }] });
    u = nonRateUpdates(ddb).find((x) => x.Key.SK === 'META') as any;
    groups = Object.values(u.ExpressionAttributeValues).find((v) => Array.isArray(v)) as any[];
    expect(groups[1].assignment).toEqual({ kind: 'pet', petId: PET });
  });

  it('[FR-142] a resolution on a group without a mismatch and an unknown group are validation errors', async () => {
    const res = await patch({
      groups: [
        { groupId: 'g1', resolution: 'new_pet' },
        { groupId: 'g9', assignment: { kind: 'new_pet' } },
      ],
    });
    expect(res.statusCode).toBe(400);
    const issues = (bodyOf(res) as any).details.issues;
    expect(issues).toContainEqual({
      path: ['body', 'groups', 0, 'resolution'],
      code: 'no_mismatch',
    });
    expect(issues).toContainEqual({
      path: ['body', 'groups', 1, 'groupId'],
      code: 'unknown_group',
    });
    expect(nonRateUpdates(ddb)).toHaveLength(0);
  });

  it("[NFR-010] assigning a group to another user's pet is 404; to a pet that is not active is 409", async () => {
    serve(
      ddb,
      base().map((i) =>
        i.PK === `PET#${PET2}` && i.SK === 'META'
          ? petMeta({ PK: `PET#${PET2}`, ownerId: OTHER_SUB })
          : i,
      ),
    );
    expect(
      (await patch({ groups: [{ groupId: 'g1', assignment: { kind: 'pet', petId: PET2 } }] }))
        .statusCode,
    ).toBe(404);
    serve(
      ddb,
      base().map((i) =>
        i.PK === `PET#${PET2}` && i.SK === 'META'
          ? petMeta({ PK: `PET#${PET2}`, status: 'deceased' })
          : i,
      ),
    );
    const res = await patch({
      groups: [{ groupId: 'g1', assignment: { kind: 'pet', petId: PET2 } }],
    });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'pet_not_active' } });
  });

  it("[NFR-010] another user's import is 404", async () => {
    serve(ddb, base({ ownerId: OTHER_SUB }));
    expect((await patch({ keepOriginals: false })).statusCode).toBe(404);
  });

  it('[FR-144] a stale If-Match is 409 VERSION_CONFLICT with the current view; nothing is written', async () => {
    const res = await patch({ keepOriginals: false }, ifMatch(3));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { importId: IMPORT, version: 4 } },
    });
    expect(nonRateUpdates(ddb)).toHaveLength(0);
  });

  it('[FR-144] a version that changes between the read and the write is a 409 VERSION_CONFLICT', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => {
      if (input.Key.PK.startsWith('IMPORT#')) throw conditionFailedError(metaItem({ version: 5 }));
      return { Attributes: { count: 1 } };
    });
    const res = await patch({ keepOriginals: false });
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as any).code).toBe('VERSION_CONFLICT');
  });

  it('[FR-144] If-Match is required (400 on the header) and an empty patch is refused', async () => {
    const res = await patch({ keepOriginals: false }, {});
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues).toContainEqual({
      path: ['header', 'If-Match'],
      code: 'required',
    });
    expect((await patch({})).statusCode).toBe(400);
  });

  it('[FR-143] a draft or processing import is 409 import_not_ready; a confirming one 409 import_confirming; a confirmed one import_confirmed', async () => {
    for (const [status, reason] of [
      ['draft', 'import_not_ready'],
      ['processing', 'import_not_ready'],
      ['confirming', 'import_confirming'],
      ['confirmed', 'import_confirmed'],
    ] as const) {
      serve(ddb, base({ status }));
      const res = await patch({ keepOriginals: false });
      expect(res.statusCode).toBe(409);
      expect(bodyOf(res)).toMatchObject({ code: 'RESOURCE_READ_ONLY', details: { reason } });
    }
  });

  it('[NFR-011] writes consume the imports-write-sub scope', async () => {
    await patch({ keepOriginals: true });
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => (c.args[0].input.Key as any).PK as string);
    expect(scopes.some((s) => s.includes('imports-write-sub'))).toBe(true);
  });
});

void FILE1;
