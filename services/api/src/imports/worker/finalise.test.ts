// Tests of the worker finalise (D10, D22) [US-044] [US-045] [US-046] [FR-126] [FR-127] [FR-128] [FR-133]: the I/O around the
// aggregation (target pet, pets by chip, candidates, contacts) and the stored shapes.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/consistent-type-imports -- untyped mock inputs and vi.mock factories */
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import type { Group, Proposal } from '../aggregate/index.ts';
import type { ClaimedRun } from './claim.ts';
import { finaliseFailed, finaliseRun, proposalItem, storedGroup } from './finalise.ts';
import { file, fileIdOf, IMPORT_ID, NOW, resetStore, store, SUB } from './fake-store.ts';

vi.mock('../repository.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repository.ts')>()),
  ...(await import('./fake-store.ts')).storeFunctions,
}));

const ddb = mockClient(DynamoDBDocumentClient);
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const PET_2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
const IDENT = '1eda43b5df81c5e8146821d0327a3b17716d59c58a54ab3b44141a4462bcee05'; // chip ...678
const RABIES = '9b9eef14559c3db839dfba2b33a04ae254094345b79c01f8458c49692d991426';

beforeEach(() => {
  ddb.reset();
  ddb.onAnyCommand().resolves({});
  process.env.MAIN_TABLE_NAME = 'main';
});
afterEach(() => expectAllCommandsSafe(ddb));

function claimed(files: any[], meta: any = {}): ClaimedRun {
  resetStore(files, { status: 'processing', workerRequestId: 'rid-1', ...meta });
  return { importId: IMPORT_ID, sub: SUB, requestId: 'rid-1', continuation: 0, meta: { ...store().meta }, files };
}
function checkpoint(f: any, page: number, extraction: any): void {
  const id = fileIdOf(f);
  store().pages.set(`PAGE#${id}#00${page}`, {
    SK: `PAGE#${id}#00${page}`,
    fileId: id,
    page,
    outcome: 'done',
    docType: extraction.docType,
    section: extraction.section,
    items: extraction.items,
    extractedAt: NOW.toISOString(),
  });
}
const found = (value: string): any => ({ status: 'found', value, confidence: 'high' });
const identification = (number: string): any => ({
  docType: 'eu_passport_legacy',
  section: 'identification',
  items: [{ kind: 'identification', fields: { name: found('Mimosa'), identificationType: found('Transponder'), identificationNumber: found(number) } }],
});

describe('[US-048] aggregation context', () => {
  it('[US-048] [FR-142] a chip on the target pet that differs from the document is a stored mismatch (no label stored)', async () => {
    const f = file(0, IDENT);
    const run = claimed([f], { target: { kind: 'pet', petId: PET } });
    checkpoint(f, 1, identification('250269800000678'));
    ddb.on(GetCommand, { Key: { PK: `PET#${PET}`, SK: 'META' } }).resolves({ Item: { ownerId: SUB, status: 'active', name: 'Rex' } });
    ddb.on(GetCommand, { Key: { PK: `PET#${PET}`, SK: 'IDENT' } }).resolves({ Item: { normalisedNumber: '250269800000901' } });
    const out = await finaliseRun(run, { now: () => NOW });
    expect(out.outcome).toBe('ready_for_review');
    const [group] = store().meta.groups as any[];
    expect(group.mismatch).toEqual({ targetNumber: '250269800000901', documentNumber: '250269800000678' });
    expect(group.identity.number).toBe('250269800000678');
    expect(group.label).toBeUndefined();
    expect(group.assignment).toBeUndefined();
  });

  it('[US-048] [FR-142] a pet found by the chip is proposed (matchedPetId) and its records feed the duplicate check', async () => {
    const f = file(0, IDENT);
    const run = claimed([f], { target: { kind: 'new_pet' } });
    checkpoint(f, 1, identification('250269800000678'));
    ddb.on(QueryCommand, { IndexName: 'GSI1' }).resolves({ Items: [{ GSI1SK: `CHIP#250269800000678#${PET_2}` }] });
    ddb.on(BatchGetCommand).resolves({ Responses: { main: [{ PK: `PET#${PET_2}`, ownerId: SUB, status: 'active', name: 'Max' }] } });
    ddb.on(QueryCommand, { IndexName: 'LSI2' }).resolves({ Items: [{ LSI2SK: 'REC#vaccination#2026-03-01#01JG', product: 'X' }] });
    await finaliseRun(run, { now: () => NOW });
    const lsi2 = ddb.commandCalls(QueryCommand).map((c) => c.args[0].input as any).filter((i) => i.IndexName === 'LSI2');
    expect(lsi2).toHaveLength(1);
    expect(lsi2[0].ExpressionAttributeValues[':pk']).toBe(`PET#${PET_2}`);
    expect(lsi2[0].ConsistentRead).toBe(true);
  });

  it('[FR-143] [FR-176] the contacts of the owner are read for the vet match', async () => {
    const f = file(0, RABIES);
    const run = claimed([f]);
    checkpoint(f, 1, {
      docType: 'eu_passport_legacy',
      section: 'rabies_vaccination',
      items: [{ kind: 'rabies_vaccination', fields: { product: found('Vaxirab Demo'), date: found('10.05.2024'), clinicName: found('Demo Vet Clinic') } }],
    });
    ddb.on(QueryCommand, { IndexName: 'LSI1' }).resolves({ Items: [{ entityType: 'VetContact', contactId: 'C1', clinicName: 'Demo Vet Clinic' }] });
    await finaliseRun(run, { now: () => NOW });
    const proposal = [...store().proposals.values()][0]!;
    expect(proposal.vetMatch).toMatchObject({ kind: 'match', contactIds: ['C1'] });
  });
});

describe('[FR-127] stored shapes', () => {
  const group = (over: Partial<Group['petMatch']> = {}): Group => ({
    groupId: 'g1',
    identity: 'number',
    identificationNumber: '250269800000678',
    name: 'Mimosa',
    petMatch: { needsAssignment: true, ...over },
  });

  it('[FR-127] a group is stored with identity, assignment, matched pet and mismatch, never a label', () => {
    expect(storedGroup(group({ assignedPetId: PET, needsAssignment: false }), false, undefined)).toEqual({
      groupId: 'g1',
      identity: { number: '250269800000678', name: 'Mimosa' },
      assignment: { kind: 'pet', petId: PET },
    });
    expect(storedGroup(group(), true, undefined).assignment).toEqual({ kind: 'new_pet' });
    expect(storedGroup(group({ matchedPet: { petId: PET_2, name: 'Max' } }), true, undefined)).toMatchObject({
      matchedPetId: PET_2,
    });
    expect((storedGroup(group({ matchedPet: { petId: PET_2, name: 'Max' } }), true, undefined) as any).assignment).toBeUndefined();
    expect(storedGroup(group(), false, undefined).assignment).toBeUndefined();
  });

  it('[FR-128] a proposal item is undecided with nothing acknowledged or edited and no stored body', () => {
    const proposal = {
      proposalId: 'P1',
      groupId: 'g1',
      recordType: 'rabies_vaccination',
      fields: {},
      decision: 'undecided',
      acknowledged: [],
      edited: {},
      version: 1,
    } as unknown as Proposal;
    const item = proposalItem(IMPORT_ID, proposal, 1_800_000_000);
    expect(item).toMatchObject({
      PK: `IMPORT#${IMPORT_ID}`,
      SK: 'PROP#g1#rabies_vaccination#P1',
      entityType: 'ExtractionProposal',
      decision: 'undecided',
      acknowledged: [],
      version: 1,
      expiresAt: 1_800_000_000,
    });
    expect(item.body).toBeUndefined();
  });
});

describe('[CR-007-03] [US-046] a retry keeps the owner work', () => {
  const rabiesPage = (batch: string, date: string): any => ({
    docType: 'eu_passport_legacy',
    section: 'rabies_vaccination',
    items: [{ kind: 'rabies_vaccination', fields: { product: found('Vaxirab'), batch: found(batch), date: found(date), validUntil: found('2027-03-01') } }],
  });

  it('[CR-007-03] partial import, owner edits / acknowledges / assigns, retry reads the failed page: choices kept, new proposals added', async () => {
    const f = file(0, RABIES, 2);
    const first = claimed([f]);
    checkpoint(f, 1, rabiesPage('B111', '2026-03-01'));
    expect((await finaliseRun(first, { now: () => NOW })).outcome).toBe('partially_completed');
    const [firstKey, firstItem] = [...store().proposals.entries()][0]!;
    expect(store().proposals.size).toBe(1);

    // The owner works on the partial result.
    store().proposals.set(firstKey, { ...firstItem, edited: { product: 'Vaxirab Duo' }, acknowledged: ['batch'], decision: 'accepted', version: 4 });
    const groups = (store().meta.groups as any[]).map((g) => ({ ...g, assignment: { kind: 'pet', petId: PET } }));
    store().meta.groups = groups;

    // Retry: the failed page now succeeds.
    store().meta.status = 'processing';
    store().meta.workerRequestId = 'rid-2';
    checkpoint(f, 2, rabiesPage('B222', '2025-03-01'));
    const second: ClaimedRun = { ...first, requestId: 'rid-2', meta: { ...store().meta } };
    const out = await finaliseRun(second, { now: () => NOW });
    expect(out.outcome).toBe('ready_for_review');

    const kept = store().proposals.get(firstKey)!;
    expect(kept).toMatchObject({ edited: { product: 'Vaxirab Duo' }, acknowledged: ['batch'], decision: 'accepted' });
    expect(store().proposals.size).toBe(2); // the new page's proposal is present
    const other = [...store().proposals.values()].find((p) => p.SK !== firstKey)!;
    expect(other).toMatchObject({ decision: 'undecided' });
    const after = store().meta.groups as any[];
    expect(after.find((g) => g.groupId === groups[0].groupId)?.assignment).toEqual({ kind: 'pet', petId: PET });
  });

  it('[CR-007-03] a stored proposal with owner work that the re-run no longer produces is kept, not dropped', async () => {
    const f = file(0, RABIES);
    const run = claimed([f]);
    checkpoint(f, 1, rabiesPage('B111', '2026-03-01'));
    store().proposals.set('PROP#G#rabies_vaccination#OLD', {
      PK: 'IMPORT#x', SK: 'PROP#G#rabies_vaccination#OLD', groupId: 'G', decision: 'undecided', edited: { product: 'Mine' }, acknowledged: [],
    });
    await finaliseRun(run, { now: () => NOW });
    expect(store().proposals.get('PROP#G#rabies_vaccination#OLD')).toMatchObject({ edited: { product: 'Mine' } });
    expect(store().proposals.size).toBe(2);
  });
});

describe('[FR-126] finalise outcomes', () => {
  it('[FR-126] failing with a reason releases the quota; a repeat after the commit is a no-op', async () => {
    const run = claimed([file(0, RABIES)]);
    expect((await finaliseFailed(run, 'too_many_pages', { now: () => NOW })).outcome).toBe('failed');
    expect(store().quota.counted).toBe(0);
    expect((await finaliseFailed(run, 'too_many_pages', { now: () => NOW })).outcome).toBe('not_current');
    expect(store().quota.counted).toBe(0);
  });

  it('[FR-126] a retried import already committed adds only the pages extracted after the last readyAt', async () => {
    const a = file(0, RABIES);
    const b = file(1, RABIES);
    const run = claimed([a, b], { quotaCommitted: true, readyAt: '2026-12-26T09:30:00.000Z' });
    const ex = {
      docType: 'eu_passport_legacy',
      section: 'rabies_vaccination',
      items: [{ kind: 'rabies_vaccination', fields: { product: found('Vaxirab Demo'), date: found('10.05.2024') } }],
    };
    checkpoint(a, 1, ex);
    checkpoint(b, 1, ex);
    store().pages.get(`PAGE#${fileIdOf(a)}#001`)!.extractedAt = '2026-12-26T09:00:00.000Z';
    store().quota.committed = 1;
    await finaliseRun(run, { now: () => NOW });
    expect(store().quota.committed).toBe(1);
    expect(store().quota.pages).toBe(1);
  });

  it('[FR-126] a page that decodes but is refused by the aggregation is failed ai_invalid_output and its file is failed', async () => {
    const f = file(0, RABIES);
    const run = claimed([f]);
    checkpoint(f, 1, { docType: 'eu_passport_legacy', section: 'rabies_vaccination', items: [{ kind: 'rabies_vaccination', fields: { unknown_field: found('x') } }] });
    const out = await finaliseRun(run, { now: () => NOW });
    expect(out.outcome).toBe('failed');
    expect(out.pagesFailed).toBe(1);
    const updates = ddb.commandCalls((await import('@aws-sdk/lib-dynamodb')).UpdateCommand).map((c) => c.args[0].input as any);
    expect(updates.some((u) => u.UpdateExpression.includes('REMOVE #items'))).toBe(true);
  });
});
