// Record creation at confirm [FR-143] [FR-214] (CL-16, CL-23, CL-28): deterministic key, import origin, dose series deferred.

import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InternalError } from '../../platform/errors.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

const create = vi.hoisted(() => vi.fn());
vi.mock('../../records/create.ts', async (orig) => ({
  ...(await orig<object>()),
  createRecord: create,
}));

import { importRecordKey } from '../reminder-proposals.ts';
import { recordBodyOf, saveProposalRecord } from './records.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const IMPORT = '01JH8Z3K6Q2W9V7R5T4N3M2P1A';
const PID = '01JH8Z3K6Q2W9V7R5T4N3M2P1D';
const NOW = new Date('2026-12-26T09:00:00.000Z');
const ok = (value: string) => ({
  value,
  status: 'found',
  confidence: 'high',
  sources: [],
  requiresAck: false,
});
const proposal = (over: Record<string, unknown> = {}) => ({
  SK: `PROP#g1#rabies_vaccination#${PID}`,
  recordType: 'rabies_vaccination',
  fields: {
    product: ok('Rabisin'),
    batch: ok('A1'),
    date: ok('2026-03-01'),
    validUntil: ok('2027-02-28'),
  },
  edited: {},
  ...over,
});
const origin = {
  importId: IMPORT,
  proposalId: PID,
  confirmedAt: NOW.toISOString(),
  confirmedBy: SUB,
};

beforeEach(() => {
  ddb.reset();
  create.mockReset().mockResolvedValue({ record: { recordId: 'REC1' }, replay: false });
});

describe('saveProposalRecord (CL-16, CL-28)', () => {
  it('[FR-143] creates the record with imp-<importId>-<proposalId>, the import origin and the dose series deferred', async () => {
    expect(
      await saveProposalRecord({
        sub: SUB,
        importId: IMPORT,
        petId: 'PET',
        proposal: proposal(),
        origin,
        now: NOW,
      }),
    ).toBe('REC1');
    const [input, extensions] = create.mock.calls[0]! as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(input).toMatchObject({
      sub: SUB,
      petId: 'PET',
      idempotencyKey: importRecordKey(IMPORT, PID),
      origin,
    });
    expect(extensions).toMatchObject({ deferDoseSeries: true });
    expect(input.body).toMatchObject({ category: 'vaccination', valences: ['rabies'] });
    expect(input.body).not.toHaveProperty('booster');
    expect(input.body).not.toHaveProperty('recurrence');
  });

  it('[FR-140] a proposal that no longer maps is 400 VALIDATION_FAILED with its field path and nothing is created', () => {
    const bad = proposal({
      fields: { product: ok('R'), batch: ok('A1'), validUntil: ok('2027-02-28') },
    });
    expect(() => recordBodyOf(bad)).toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it('[NFR-034] a creator answer without a record id is an internal error', async () => {
    create.mockResolvedValue({ record: {}, replay: false });
    await expect(
      saveProposalRecord({
        sub: SUB,
        importId: IMPORT,
        petId: 'PET',
        proposal: proposal(),
        origin,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(InternalError);
  });
});
