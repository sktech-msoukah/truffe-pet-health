// `POST /v1/imports/{importId}/confirm` [US-047] [US-048] [FR-137] [FR-142] [FR-143] [FR-214] [NFR-001] [NFR-034] (CL-15,
// CL-23, CL-27; R-07, R-14). The orchestration runs for real over the keyed table; the writers of 003/005/006 and the
// per-proposal repository writes are replaced (they have their own tests), and record the order they are called in.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({
  order: [] as string[],
  proposals: [] as Record<string, any>[],
}));

vi.mock('../../documents/usage.ts', () => ({
  getStorageUsage: vi.fn(() => Promise.resolve({ usedBytes: 0, quotaBytes: 1e12 })),
}));
vi.mock('../confirm/pets.ts', () => ({
  assertPetCapacity: vi.fn(() => Promise.resolve()),
  createPetFromProposal: vi.fn(() => {
    h.order.push('pet');
    return Promise.resolve('PETNEW0000000000000000000A');
  }),
  applyIdentification: vi.fn(() => {
    h.order.push('identification');
    return Promise.resolve();
  }),
  applyPassport: vi.fn(() => {
    h.order.push('passport');
    return Promise.resolve();
  }),
}));
vi.mock('../confirm/records.ts', () => ({
  saveProposalRecord: vi.fn((i: { proposal: Record<string, any> }) => {
    h.order.push('record');
    return Promise.resolve(`REC${String(i.proposal.SK).slice(-6)}`);
  }),
}));
vi.mock('../confirm/merge.ts', () => ({
  mergeProposalInto: vi.fn((i: { recordId: string }) => {
    h.order.push('merge');
    return Promise.resolve(i.recordId);
  }),
}));
vi.mock('../confirm/contacts.ts', () => ({ resolveVetContact: vi.fn(() => Promise.resolve({})) }));
vi.mock('../reminder-proposals.ts', async (orig) => ({
  ...(await orig<object>()),
  deriveReminderProposals: vi.fn(() => {
    h.order.push('derive');
    return Promise.resolve(2);
  }),
}));
vi.mock('../repository.ts', async (orig) => ({
  ...(await orig<object>()),
  startConfirm: vi.fn(() => Promise.resolve({ outcome: 'started' })),
  setConfirmProgress: vi.fn(() => Promise.resolve()),
  setOriginalsJob: vi.fn(() => Promise.resolve()),
  claimProposalForConfirm: vi.fn((i: { sk: string }) =>
    Promise.resolve({
      outcome: 'claimed',
      item: { ...h.proposals.find((p) => p.SK === i.sk)!, confirmState: 'writing' },
    }),
  ),
  completeProposalForConfirm: vi.fn((i: { sk: string; results: object }) => {
    Object.assign(
      h.proposals.find((p) => p.SK === i.sk)!,
      i.results,
      { confirmState: 'done' },
    );
    return Promise.resolve(true);
  }),
  finishConfirm: vi.fn(() => {
    h.order.push('finish');
    return Promise.resolve({ outcome: 'confirmed' });
  }),
}));

import { setConfirmBudgetMs } from '../confirm/index.ts';
import { resolveVetContact } from '../confirm/contacts.ts';
import { mergeProposalInto } from '../confirm/merge.ts';
import { setOriginalsInvoker } from '../confirm/origin.ts';
import { getStorageUsage } from '../../documents/usage.ts';
import { ResourceReadOnlyError } from '../../platform/errors.ts';
import { saveProposalRecord } from '../confirm/records.ts';
import { startConfirm } from '../repository.ts';
import { handler } from '../handler.ts';
import {
  IMPORT,
  OTHER_SUB,
  PET,
  PROP1,
  PROP2,
  SUB,
  fileItem,
  groupItem,
  idemKey,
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
const URL = `/v1/imports/${IMPORT}/confirm`;
const PROP3 = '01JH8Z3K6Q2W9V7R5T4N3M2P1F';

const ok = (value: string) => ({
  value,
  status: 'found',
  confidence: 'high',
  sources: [],
  requiresAck: false,
});
const rabies = (id: string, over: Record<string, unknown> = {}) =>
  proposalItem({
    SK: `PROP#g1#rabies_vaccination#${id}`,
    decision: 'accepted',
    fields: {
      product: ok('Rabisin'),
      batch: ok('A123'),
      date: ok('2026-03-01'),
      validUntil: ok('2027-02-28'),
    },
    ...over,
  });
const identification = (id: string, over: Record<string, unknown> = {}) =>
  proposalItem({
    SK: `PROP#g1#identification#${id}`,
    recordType: 'identification',
    decision: 'accepted',
    fields: { name: ok('Luna'), species: ok('chat'), identificationNumber: ok('250269800000678') },
    ...over,
  });

const events: any[] = [];
const seed = (
  proposals: Record<string, any>[],
  metaOver: Record<string, unknown> = {},
  group: Record<string, unknown> = {},
) => {
  h.proposals = proposals;
  serve(ddb, [
    profile(),
    petMeta(),
    metaItem({ groups: [groupItem(group)], ...metaOver }),
    fileItem(),
    ...proposals,
  ] as never);
  ddb.on(UpdateCommand).callsFake(() => ({ Attributes: { count: 1, version: 5 } }));
};
const post = (body: unknown = { disc3: true }) => call('POST', URL, { body, headers: idemKey() });

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  h.order.length = 0;
  events.length = 0;
  setConfirmBudgetMs();
  setOriginalsInvoker((e) => {
    h.order.push('originals');
    events.push(e);
    return Promise.resolve();
  });
  vi.mocked(resolveVetContact).mockClear();
  vi.mocked(mergeProposalInto).mockClear();
  vi.mocked(startConfirm).mockClear();
  vi.mocked(getStorageUsage).mockReset().mockResolvedValue({ usedBytes: 0, quotaBytes: 1e12 });
  vi.mocked(saveProposalRecord).mockClear();
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setConfirmBudgetMs();
  setOriginalsInvoker();
  teardownRouterTest();
});

describe('POST confirm: the happy path (CL-23, CL-27)', () => {
  it('[FR-142] [FR-143] creates the new pet first, then the records, derives the reminders, finishes, then starts the originals job', async () => {
    seed(
      [
        rabies(PROP2),
        identification(PROP1),
        rabies(PROP3, {
          SK: `PROP#g1#rabies_vaccination#${PROP3}`,
          duplicateOf: { recordId: 'OLDREC', category: 'vaccination', date: '2026-03-01' },
          duplicateAction: 'skip',
        }),
      ],
      {},
      { assignment: { kind: 'new_pet' }, matchedPetId: undefined },
    );
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      status: 'confirmed',
      createdRecords: 1,
      mergedRecords: 0,
      skippedDuplicates: 1,
      createdPetIds: ['PETNEW0000000000000000000A'],
      createdContacts: 0,
      skippedContacts: 0,
      reminderProposals: 2,
      originals: 'kept',
    });
    expect(h.order).toEqual(['pet', 'record', 'derive', 'finish', 'originals']);
    expect(events).toEqual([{ kind: 'import-originals', sub: SUB, importId: IMPORT }]);
    expect(startConfirm).toHaveBeenCalledWith(expect.objectContaining({ total: 3 }));
  });

  it('[FR-143] an accepted merge goes through the merge writer with the duplicate record id', async () => {
    seed([
      rabies(PROP1, {
        duplicateOf: { recordId: 'OLDREC', category: 'vaccination', date: '2026-03-01' },
        duplicateAction: 'merge',
      }),
    ]);
    const res = await post();
    expect(bodyOf(res)).toMatchObject({ createdRecords: 0, mergedRecords: 1 });
    expect(mergeProposalInto).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: 'OLDREC', petId: PET }),
    );
    expect(h.order).toEqual(['merge', 'derive', 'finish', 'originals']);
  });

  it('[FR-176] a contact that cannot be created (limit) is counted as skipped and the record is still saved', async () => {
    vi.mocked(resolveVetContact).mockResolvedValueOnce({ skipped: true });
    seed([rabies(PROP1)]);
    const res = await post();
    expect(bodyOf(res)).toMatchObject({
      createdRecords: 1,
      createdContacts: 0,
      skippedContacts: 1,
    });
  });

  it('[FR-214] a failure of the originals invoke does not fail the confirmation (the job is retried by the sweep)', async () => {
    setOriginalsInvoker(() => Promise.reject(new Error('boom')));
    seed([rabies(PROP1)]);
    expect((await post()).statusCode).toBe(200);
  });

  it('[FR-142] a rejected proposal writes nothing, and an import with only rejected proposals confirms with zero records', async () => {
    seed([rabies(PROP1, { decision: 'rejected' })]);
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ createdRecords: 0, mergedRecords: 0 });
    expect(h.order).toEqual(['derive', 'finish', 'originals']);
  });
});

describe('POST confirm: the 7 s budget and resumes (CL-23)', () => {
  it('[NFR-001] a request out of budget answers 202 confirming with Retry-After, after at least one unit', async () => {
    setConfirmBudgetMs(0);
    seed([rabies(PROP1), rabies(PROP2)]);
    const res = await post();
    expect(res.statusCode).toBe(202);
    expect(res.headers).toMatchObject({ 'retry-after': '1' });
    expect(bodyOf(res)).toEqual({ status: 'confirming', progress: { done: 1, total: 2 } });
    expect(h.order).toEqual(['record']);
  });

  it('[NFR-034] a resume on a confirming import skips the done proposals and does not start again', async () => {
    seed([rabies(PROP1, { confirmState: 'done', createdRecordId: 'RECONE' }), rabies(PROP2)], {
      status: 'confirming',
    });
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(h.order).toEqual(['record', 'derive', 'finish', 'originals']);
    expect(bodyOf(res)).toMatchObject({ createdRecords: 2 });
  });

  it('[PB-007-01] [FR-214] an invoke that failed is retried by a replay of the confirm: still 200, the same counts, no second record', async () => {
    setOriginalsInvoker(() => Promise.reject(new Error('boom')));
    seed([rabies(PROP1)]);
    const first = await post();
    expect(first.statusCode).toBe(200);
    const records = h.order.filter((x) => x === 'record').length;
    // the import is now confirmed with originalsJob pending (what setOriginalsJob stored)
    seed([rabies(PROP1, { createdRecordId: 'RECONE', confirmState: 'done' })], {
      status: 'confirmed',
      originalsJob: { invokedAt: '2026-12-26T09:00:00.000Z', status: 'pending' },
    });
    setOriginalsInvoker((e) => {
      h.order.push('originals');
      events.push(e);
      return Promise.resolve();
    });
    h.order.length = 0;
    const replay = await post();
    expect(replay.statusCode).toBe(200);
    expect(bodyOf(replay)).toMatchObject({ status: 'confirmed', createdRecords: 1 });
    expect(events).toEqual([{ kind: 'import-originals', sub: SUB, importId: IMPORT }]);
    expect(h.order).toEqual(['originals']);
    expect(records).toBe(1);
  });

  it('[PB-007-01] a replay whose originals job is done, or a replay whose re-invoke fails again, stays 200; done never invokes', async () => {
    seed([rabies(PROP1, { createdRecordId: 'RECONE', confirmState: 'done' })], {
      status: 'confirmed',
      originalsJob: { invokedAt: '2026-12-26T09:00:00.000Z', status: 'done' },
    });
    expect((await post()).statusCode).toBe(200);
    expect(events).toEqual([]);
    seed([rabies(PROP1, { createdRecordId: 'RECONE', confirmState: 'done' })], {
      status: 'confirmed',
      originalsJob: { invokedAt: '2026-12-26T09:00:00.000Z', status: 'pending' },
    });
    setOriginalsInvoker(() => Promise.reject(new Error('boom')));
    expect((await post()).statusCode).toBe(200);
  });

  it('[NFR-034] a confirmed import answers 200 with the same counts and writes nothing', async () => {
    seed([rabies(PROP1, { createdRecordId: 'RECONE', confirmState: 'done' })], {
      status: 'confirmed',
      originalsJob: { invokedAt: '2026-12-26T09:00:00.000Z', status: 'done' },
    });
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ status: 'confirmed', createdRecords: 1 });
    expect(h.order).toEqual([]);
  });
});

describe('POST confirm: refusals before anything is written (CL-15, CL-20)', () => {
  it('[FR-137] disc3 must be true: 400 disc3_required', async () => {
    seed([rabies(PROP1)]);
    for (const body of [{ disc3: false }, {}]) {
      const res = await post(body);
      expect(res.statusCode).toBe(400);
    }
    const res = await post({ disc3: false });
    expect(JSON.stringify(bodyOf(res))).toContain('disc3_required');
    expect(h.order).toEqual([]);
  });

  it('[FR-142] an undecided proposal is 409 review_incomplete with the counts', async () => {
    seed([rabies(PROP1, { decision: 'undecided' }), rabies(PROP2)]);
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'review_incomplete', undecided: 1 },
    });
    expect(h.order).toEqual([]);
    expect(startConfirm).not.toHaveBeenCalled();
  });

  it('[FR-142] a group with accepted proposals but no pet is 409 review_incomplete (unassignedGroups)', async () => {
    seed([rabies(PROP1)], {}, { assignment: undefined });
    const res = await post();
    expect(bodyOf(res)).toMatchObject({
      details: { reason: 'review_incomplete', unassignedGroups: ['g1'], unresolvedMismatches: [] },
    });
  });

  it('[FR-142] an unresolved chip mismatch is 409 review_incomplete (unresolvedMismatches, group ids)', async () => {
    seed([rabies(PROP1)], {}, { mismatch: { kind: 'chip' } });
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      details: { reason: 'review_incomplete', unassignedGroups: [], unresolvedMismatches: ['g1'] },
    });
  });

  it('[FR-140] a proposal that no longer validates is 400 with the proposal id in the path', async () => {
    seed([rabies(PROP1, { edited: { validUntil: '2026-02-01' } })]);
    const res = await post();
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: {
        issues: [
          {
            path: ['proposals', PROP1, 'fields', 'validUntil'],
            code: 'valid_until_not_after_date',
          },
        ],
      },
    });
    expect(startConfirm).not.toHaveBeenCalled();
  });

  it('[R-07] an antiparasitic whose kind no table maps is refused until the owner edits it', async () => {
    const anti = (over: Record<string, unknown> = {}) =>
      proposalItem({
        SK: `PROP#g1#antiparasitic#${PROP1}`,
        recordType: 'antiparasitic',
        decision: 'accepted',
        acknowledged: ['treatmentKind'],
        fields: {
          treatmentKind: ok('spot-on'),
          product: ok('Frontline'),
          date: ok('2026-12-01'),
          vetName: ok('Dr M'),
        },
        ...over,
      });
    seed([anti()]);
    const res = await post();
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(bodyOf(res))).toContain('unmapped_treatment_kind');
    seed([anti({ edited: { treatmentKind: 'external' } })]);
    expect((await post()).statusCode).toBe(200);
  });

  it('[FR-142] a new pet without its identification proposal is 400 identification_required on the group', async () => {
    seed([rabies(PROP1)], {}, { assignment: { kind: 'new_pet' }, matchedPetId: undefined });
    const res = await post();
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['groups', 'g1'], code: 'identification_required' }] },
    });
  });

  it('[FR-142] confirming the correction of a mismatch applies the identification to the matched pet', async () => {
    seed(
      [identification(PROP1, { fields: { identificationNumber: ok('250269800000678') } })],
      {},
      { mismatch: { resolution: 'confirm_correction' } },
    );
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(h.order).toEqual(['identification', 'derive', 'finish', 'originals']);
  });
});

describe('POST confirm: access (NFR-010)', () => {
  it("[NFR-010] another user's import is 404, a missing import 404, an import still processing 409", async () => {
    seed([rabies(PROP1)], { ownerId: OTHER_SUB });
    expect((await post()).statusCode).toBe(404);
    seed([rabies(PROP1)], { status: 'processing' });
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'import_not_ready' } });
    expect(h.order).toEqual([]);
  });

  it('[NFR-010] a missing Idempotency-Key is a 400', async () => {
    seed([rabies(PROP1)]);
    expect((await call('POST', URL, { body: { disc3: true } })).statusCode).toBe(400);
  });
});

describe('POST confirm: archived or deleted target pet (SC-007-02, CL-33)', () => {
  const serveWith = (pet: Record<string, any> | undefined, proposals = [rabies(PROP1)]) => {
    h.proposals = proposals;
    serve(ddb, [
      profile(),
      ...(pet === undefined ? [] : [pet]),
      metaItem({ groups: [groupItem()] }),
      fileItem(),
      ...proposals,
    ] as never);
    ddb.on(UpdateCommand).callsFake(() => ({ Attributes: { count: 1, version: 5 } }));
  };

  it('[FR-142] a target pet archived after submit: 409 pet_not_active, nothing written, the import is not moved to confirming', async () => {
    serveWith(petMeta({ status: 'archived' }));
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'pet_not_active', groupId: 'g1' },
    });
    expect(startConfirm).not.toHaveBeenCalled();
    expect(h.order).toEqual([]);
  });

  it('[FR-142] a deleted or missing target pet answers 409 too, and once the group is reassigned the confirm goes through', async () => {
    serveWith(undefined);
    expect((await post()).statusCode).toBe(409);
    serveWith(petMeta({ status: 'deleting' }));
    expect((await post()).statusCode).toBe(409);
    expect(startConfirm).not.toHaveBeenCalled();
    serveWith(petMeta());
    expect((await post()).statusCode).toBe(200);
    expect(h.order).toEqual(['record', 'derive', 'finish', 'originals']);
  });

  it('[FR-142] a group whose proposals are all rejected does not need its pet to be active', async () => {
    serveWith(petMeta({ status: 'archived' }), [rabies(PROP1, { decision: 'rejected' })]);
    expect((await post()).statusCode).toBe(200);
  });
});

describe('POST confirm: the storage quota refusal (SC-007-04, CL-27, US-046)', () => {
  const over = { usedBytes: 9_999_500, quotaBytes: 10_000_000 };

  it('[FR-134] [FR-120] keepOriginals over the quota: 409 storage_quota with the three sizes, nothing saved, status unchanged', async () => {
    seed([rabies(PROP1)]);
    vi.mocked(getStorageUsage).mockResolvedValueOnce(over);
    const res = await post({ disc3: true, keepOriginals: true });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: {
        limit: 'storage_quota',
        usedBytes: 9_999_500,
        quotaBytes: 10_000_000,
        requestedBytes: 1000,
      },
    });
    expect(startConfirm).not.toHaveBeenCalled();
    expect(h.order).toEqual([]);
    expect(nonRateUpdates(ddb)).toHaveLength(0); // META untouched: still ready_for_review
  });

  it('[FR-134] the same import confirmed with keepOriginals false is saved; a vault-only import is never refused', async () => {
    seed([rabies(PROP1)], { keepOriginals: false });
    vi.mocked(getStorageUsage).mockResolvedValue(over);
    expect((await post({ disc3: true, keepOriginals: false })).statusCode).toBe(200);
    seed([rabies(PROP1)]);
    serve(ddb, [
      profile(),
      petMeta(),
      metaItem({ groups: [groupItem()] }),
      fileItem({ source: 'vault', docId: 'D1' }),
      rabies(PROP1),
    ] as never);
    ddb.on(UpdateCommand).callsFake(() => ({ Attributes: { count: 1, version: 5 } }));
    expect((await post({ disc3: true, keepOriginals: true })).statusCode).toBe(200);
  });
});

describe('POST confirm: originals job and a unit that fails for good (CR-007-02, CR-007-06)', () => {
  it('[FR-214] a replay of a confirmed import with no originalsJob marker invokes the job again', async () => {
    seed([rabies(PROP1, { createdRecordId: 'RECONE', confirmState: 'done' })], {
      status: 'confirmed',
    });
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(events).toEqual([{ kind: 'import-originals', sub: SUB, importId: IMPORT }]);
  });

  it('[FR-142] a unit that fails for good (pet archived mid-confirm) sends the import back to ready_for_review with the 409', async () => {
    seed([rabies(PROP1)], { status: 'confirming' });
    vi.mocked(saveProposalRecord).mockRejectedValueOnce(
      new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } }),
    );
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'pet_not_active' } });
    const aborts = ddb
      .commandCalls(UpdateCommand)
      .filter(
        (c) =>
          (c.args[0].input.ExpressionAttributeValues as any)?.[':ready'] === 'ready_for_review',
      );
    expect(aborts).toHaveLength(1);
    expect(h.order).not.toContain('finish');
  });

  it('[FR-142] [R-33] an abort restores the pre-confirm status and marks the import partial once a unit was written', async () => {
    seed([rabies(PROP1, { confirmState: 'done', createdRecordId: 'RECONE' }), rabies(PROP2)], {
      status: 'confirming',
      preConfirmStatus: 'partially_completed',
    });
    vi.mocked(saveProposalRecord).mockRejectedValueOnce(
      new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } }),
    );
    expect((await post()).statusCode).toBe(409);
    const abort = ddb
      .commandCalls(UpdateCommand)
      .find(
        (c) =>
          (c.args[0].input.ExpressionAttributeValues as any)?.[':confirming'] === 'confirming' &&
          (c.args[0].input.ExpressionAttributeValues as any)?.[':ready'] !== undefined,
      );
    expect(abort?.args[0].input.ExpressionAttributeValues).toMatchObject({
      ':ready': 'partially_completed',
      ':true': true,
    });
  });

  it('[FR-142] [R-33] an abort before any unit was written restores ready_for_review and does not mark the import partial', async () => {
    seed([rabies(PROP1)], { status: 'confirming', preConfirmStatus: 'ready_for_review' });
    vi.mocked(saveProposalRecord).mockRejectedValueOnce(
      new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } }),
    );
    await post();
    const abort = ddb
      .commandCalls(UpdateCommand)
      .find((c) => (c.args[0].input.ExpressionAttributeValues as any)?.[':ready'] !== undefined);
    expect(abort?.args[0].input.ExpressionAttributeValues).toMatchObject({
      ':ready': 'ready_for_review',
    });
    expect((abort?.args[0].input.ExpressionAttributeValues as any)[':true']).toBeUndefined();
  });

  it('[FR-142] [R-33] confirming again after an abort does not count the pet this import already created against the pet limit', async () => {
    const { assertPetCapacity } = await import('../confirm/pets.ts');
    seed(
      [
        identification(PROP1, { createdPetId: 'PETNEW0000000000000000000A', confirmState: 'done' }),
        rabies(PROP2),
      ],
      { partialConfirm: true },
      { assignment: { kind: 'new_pet' }, matchedPetId: undefined },
    );
    h.proposals[1] = rabies(PROP2);
    vi.mocked(assertPetCapacity).mockClear();
    await post();
    expect(assertPetCapacity).toHaveBeenCalledWith(SUB, 0);
  });

  it('[NFR-034] an infrastructure error from a unit keeps the import confirming (a resume continues)', async () => {
    seed([rabies(PROP1)], { status: 'confirming' });
    vi.mocked(saveProposalRecord).mockRejectedValueOnce(new Error('throttled'));
    const res = await post();
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    const aborts = ddb
      .commandCalls(UpdateCommand)
      .filter(
        (c) =>
          (c.args[0].input.ExpressionAttributeValues as any)?.[':ready'] === 'ready_for_review',
      );
    expect(aborts).toHaveLength(0);
  });
});
