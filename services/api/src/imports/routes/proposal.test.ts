// `PATCH /v1/imports/{importId}/proposals/{proposalId}` [US-047] [US-048] [FR-138] [FR-139] [FR-140] [FR-141] [FR-144]
// [FR-176] [NFR-010] [NFR-034] (CL-19 to CL-22, CL-24).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  IMPORT,
  OTHER_SUB,
  PET,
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
const ONE = `/v1/imports/${IMPORT}/proposals/${PROP1}`;
const CONTACT = '01JH8Z3K6Q2W9V7R5T4N3M2P7A';
const CONTACT2 = '01JH8Z3K6Q2W9V7R5T4N3M2P7B';

const ok = (value: string, over: Record<string, unknown> = {}) => ({
  value,
  status: 'found',
  confidence: 'high',
  sources: [],
  requiresAck: false,
  ...over,
});
/** Rabies proposal with its four key fields; the batch is not readable (flagged) unless overridden. */
const proposal = (over: Record<string, unknown> = {}) =>
  proposalItem({
    fields: {
      product: ok('Rabisin'),
      batch: { status: 'not_readable', sources: [], requiresAck: true },
      date: ok('2026-03-01'),
      validUntil: ok('2027-02-28'),
    },
    ...over,
  });

const patch = (b: unknown, headers: Record<string, string> = ifMatch(1)) =>
  call('PATCH', ONE, { body: b, headers });
const propUpdate = () =>
  nonRateUpdates(ddb).find((u) => String(u.Key.SK).startsWith('PROP#')) as any;

const seed = (p = proposal(), metaOver: Record<string, unknown> = {}) => {
  serve(ddb, [
    profile(),
    petMeta(),
    metaItem({ groups: [groupItem()], ...metaOver }),
    fileItem(),
    p,
    proposalItem({ SK: `PROP#g1#vaccination#${PROP2}` }),
  ]);
  ddb
    .on(UpdateCommand)
    .callsFake((input: { Key: { PK: string } }) =>
      input.Key.PK.startsWith('IMPORT#')
        ? { Attributes: { ...p, version: 2 } }
        : { Attributes: { count: 1 } },
    );
};

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  seed();
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('PATCH proposal: autosave (CL-24)', () => {
  it('[FR-144] ticking "Checked" saves the acknowledgement at once with the proposal version, and answers the view with its ETag', async () => {
    const res = await patch({ acknowledge: ['batch'] });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v2"');
    expect((bodyOf(res) as any).proposalId).toBe(PROP1);
    const u = propUpdate();
    expect(u.ConditionExpression).toContain('#version = :v');
    expect(u.ExpressionAttributeValues[':v']).toBe(1);
    expect(Object.values(u.ExpressionAttributeValues)).toContainEqual(['batch']);
  });

  it('[FR-138] an edit is stored under edited.<field> through aliases; a null edit clears the value (stored empty)', async () => {
    await patch({ edits: { batch: 'A123', product: null } });
    const u = propUpdate();
    expect(Object.values(u.ExpressionAttributeNames)).toEqual(
      expect.arrayContaining(['edited', 'batch', 'product']),
    );
    expect(Object.values(u.ExpressionAttributeValues)).toEqual(
      expect.arrayContaining(['A123', '']),
    );
  });

  it('[FR-144] a stale proposal version is 409 VERSION_CONFLICT with the current proposal and nothing is written', async () => {
    const res = await patch({ acknowledge: ['batch'] }, ifMatch(7));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { proposalId: PROP1, version: 1 } },
    });
    expect(propUpdate()).toBeUndefined();
  });

  it('[FR-144] a version lost between the read and the write is a conflict with the stored proposal', async () => {
    ddb.on(UpdateCommand).callsFake(() => {
      throw conditionFailedError({ ...proposal(), version: 2 });
    });
    const res = await patch({ acknowledge: ['batch'] });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 2 } },
    });
  });

  it('[NFR-034] a late autosave after the confirm claimed the proposal is 409 RESOURCE_READ_ONLY import_confirming', async () => {
    const store = serve(ddb, [
      profile(),
      petMeta(),
      metaItem({ groups: [groupItem()] }),
      fileItem(),
      proposal(),
    ]);
    ddb.on(UpdateCommand).callsFake(() => {
      // the confirm claims the import between the read and the write
      const key = [...store.keys()].find((k) => k.includes('META') && k.includes('IMPORT#'))!;
      store.set(key, { ...store.get(key)!, status: 'confirming' });
      throw conditionFailedError({ ...proposal(), version: 2, confirmState: 'writing' });
    });
    const res = await patch({ acknowledge: ['batch'] });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'import_confirming' },
    });
  });

  it('[NFR-034] once the import is confirming every proposal patch is refused before any write', async () => {
    seed(proposal(), { status: 'confirming' });
    const res = await patch({ acknowledge: ['batch'] });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'import_confirming' } });
    expect(propUpdate()).toBeUndefined();
  });
});

describe('PATCH proposal: written proposals (R-33)', () => {
  it('[NFR-034] a proposal already written by an aborted confirm is refused 409 proposal_written, before any write', async () => {
    seed(proposal({ confirmState: 'done', createdRecordId: 'REC1', version: 3 }));
    const res = await patch({ acknowledge: ['batch'] }, ifMatch(3));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'proposal_written' },
    });
    expect(propUpdate()).toBeUndefined();
  });
});

describe('PATCH proposal: decisions (CL-19, CL-20)', () => {
  it('[FR-138] [FR-139] accept is refused 409 ACKNOWLEDGEMENT_REQUIRED { fields } while a flagged field is neither ticked nor edited', async () => {
    const res = await patch({ decision: 'accepted' });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'ACKNOWLEDGEMENT_REQUIRED',
      details: { fields: ['batch'] },
    });
    expect(propUpdate()).toBeUndefined();
  });

  it('[FR-138] ticking the flag in the same request lets the accept through and records the decision time', async () => {
    const res = await patch({ decision: 'accepted', acknowledge: ['batch'] });
    expect(res.statusCode).toBe(200);
    const u = propUpdate();
    expect(Object.values(u.ExpressionAttributeValues)).toContain('accepted');
    expect(Object.values(u.ExpressionAttributeNames)).toContain('decidedAt');
  });

  it('[FR-138] an edit counts as acknowledged: edit then accept in one request', async () => {
    const res = await patch({ decision: 'accepted', edits: { batch: 'A123' } });
    expect(res.statusCode).toBe(200);
  });

  it('[FR-140] accept with a valid-until before the date is 400 VALIDATION_FAILED on fields.validUntil and keeps the proposal undecided', async () => {
    const res = await patch({
      decision: 'accepted',
      acknowledge: ['batch'],
      edits: { validUntil: '2026-02-01' },
    });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: ['fields', 'validUntil'], code: 'valid_until_not_after_date' }] },
    });
    expect(propUpdate()).toBeUndefined();
  });

  it('[FR-138] reject is always allowed, flagged fields or not, and does not run the validation', async () => {
    const res = await patch({ decision: 'rejected' });
    expect(res.statusCode).toBe(200);
    expect(Object.values(propUpdate().ExpressionAttributeValues)).toContain('rejected');
  });

  it('[FR-138] putting a proposal back to undecided removes its decision time', async () => {
    seed(proposal({ decision: 'accepted' }));
    await patch({ decision: 'undecided' });
    expect(propUpdate().UpdateExpression).toMatch(/REMOVE/);
  });

  it('[FR-138] editing an accepted proposal sends it back to undecided (it is validated again when accepted)', async () => {
    seed(proposal({ decision: 'accepted' }));
    await patch({ edits: { batch: 'B2' } });
    expect(Object.values(propUpdate().ExpressionAttributeValues)).toContain('undecided');
  });
});

describe('PATCH proposal: duplicates, vet contact, identification (CL-21, CL-22, CL-15)', () => {
  it('[FR-141] the duplicate action is stored on a proposal that has a duplicate; without one it is 400 no_duplicate', async () => {
    const res = await patch({ duplicateAction: 'merge' });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['body', 'duplicateAction'], code: 'no_duplicate' }] },
    });
    seed(
      proposal({
        duplicateOf: { recordId: PROP2, category: 'vaccination', date: '2026-03-01' },
        duplicateAction: 'skip',
      }),
    );
    expect((await patch({ duplicateAction: 'merge' })).statusCode).toBe(200);
    expect(Object.values(propUpdate().ExpressionAttributeValues)).toContain('merge');
  });

  it('[FR-176] a chosen contact must be one of the candidates; "none" and "create a contact" are stored on the vet match', async () => {
    seed(
      proposal({
        vetMatch: {
          kind: 'candidates',
          contactIds: [CONTACT],
          createContact: false,
          names: { clinicName: 'Clinique du Parc' },
        },
      }),
    );
    const bad = await patch({ vetContact: { chosenContactId: CONTACT2 } });
    expect(bad.statusCode).toBe(400);
    expect(bodyOf(bad)).toMatchObject({ details: { issues: [{ code: 'unknown_contact' }] } });
    expect((await patch({ vetContact: { chosenContactId: CONTACT } })).statusCode).toBe(200);
    expect(Object.values(propUpdate().ExpressionAttributeValues)).toContainEqual(
      expect.objectContaining({
        kind: 'candidates',
        chosenContactId: CONTACT,
        createContact: false,
      }),
    );
    ddb.resetHistory();
    expect(
      (await patch({ vetContact: { chosenContactId: null, createContact: true } })).statusCode,
    ).toBe(200);
    expect(Object.values(propUpdate().ExpressionAttributeValues)).toContainEqual(
      expect.objectContaining({ chosenContactId: null, createContact: true }),
    );
  });

  it('[FR-176] a vet contact choice on a proposal without a vet match is 400', async () => {
    const res = await patch({ vetContact: { createContact: true } });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({ details: { issues: [{ code: 'no_vet_match' }] } });
  });

  it('[FR-142] "use the document value" is kept only on an identification proposal and for its own fields', async () => {
    expect((await patch({ useDocumentValue: ['name'] })).statusCode).toBe(400);
    seed(
      proposalItem({
        SK: `PROP#g1#identification#${PROP1}`,
        recordType: 'identification',
        fields: {
          name: ok('Rex'),
          species: ok('chien'),
          identificationNumber: ok('250269800000678'),
        },
      }),
    );
    expect((await patch({ useDocumentValue: ['name'] })).statusCode).toBe(200);
    expect(Object.values(propUpdate().ExpressionAttributeValues)).toContainEqual(['name']);
    expect((await patch({ useDocumentValue: ['nope'] })).statusCode).toBe(400);
  });
});

describe('PATCH proposal: request and ownership (NFR-010)', () => {
  it('[NFR-010] a field name outside the record type is 400 unknown_field and never reaches an expression', async () => {
    const res = await patch({ edits: { 'a#b': 'x' } });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['body', 'edits', 0], code: 'unknown_field' }] },
    });
    expect((await patch({ acknowledge: ['owner'] })).statusCode).toBe(400);
    expect(propUpdate()).toBeUndefined();
  });

  it('[NFR-010] the body must change something, and an unknown key is refused', async () => {
    expect((await patch({})).statusCode).toBe(400);
    expect((await patch({ decision: 'accepted', owner: 'x' })).statusCode).toBe(400);
  });

  it('[FR-144] a missing If-Match is a 400 on the header', async () => {
    const res = await call('PATCH', ONE, { body: { acknowledge: ['batch'] } });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['header', 'If-Match'], code: 'required' }] },
    });
  });

  it("[NFR-010] another user's import and an unknown proposal are 404", async () => {
    seed(proposal(), { ownerId: OTHER_SUB });
    expect((await patch({ acknowledge: ['batch'] })).statusCode).toBe(404);
    seed();
    const missing = await call(
      'PATCH',
      `/v1/imports/${IMPORT}/proposals/01JH8Z3K6Q2W9V7R5T4N3M2P9Z`,
      {
        body: { acknowledge: ['batch'] },
        headers: ifMatch(1),
      },
    );
    expect(missing.statusCode).toBe(404);
  });

  it('[FR-126] an import that is not in review is read-only', async () => {
    seed(proposal(), { status: 'processing' });
    const res = await patch({ acknowledge: ['batch'] });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'import_not_ready' } });
  });

  it('[FR-142] the species of the target pet feeds the validation (a valence that the species cannot have is refused)', async () => {
    seed(
      proposalItem({
        SK: `PROP#g1#vaccination#${PROP1}`,
        recordType: 'vaccination',
        fields: {
          valencesText: ok('Lyme'),
          product: ok('P'),
          batch: ok('B'),
          date: ok('2026-03-01'),
          validUntil: ok('2027-03-01'),
        },
      }),
      { groups: [groupItem({ assignment: { kind: 'pet', petId: PET } })] },
    );
    expect((await patch({ decision: 'accepted' })).statusCode).toBe(200);
  });
});
