// Merge of a proposal into an existing record [FR-141] (CL-21): only the absent attributes are filled.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../platform/errors.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('../../records/repository.ts', async (orig) => ({
  ...(await orig<object>()),
  getRecordItem: h.get,
}));
vi.mock('../../records/update.ts', () => ({ updateRecord: h.update }));

import { fillableFields, mergeProposalInto } from './merge.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const NOW = new Date('2026-12-26T09:00:00.000Z');
const ok = (value: string) => ({
  value,
  status: 'found',
  confidence: 'high',
  sources: [],
  requiresAck: false,
});
const proposal = {
  PK: 'IMPORT#I',
  SK: 'PROP#g1#rabies_vaccination#P1',
  recordType: 'rabies_vaccination',
  fields: {
    product: ok('Rabisin'),
    batch: ok('A123'),
    date: ok('2026-03-01'),
    validUntil: ok('2027-02-28'),
  },
  edited: {},
};
const existing = (over: Record<string, unknown> = {}) => ({
  ownerId: SUB,
  category: 'vaccination',
  date: '2026-03-01',
  product: 'Existing product',
  version: 4,
  ...over,
});
const run = () =>
  mergeProposalInto({ sub: SUB, petId: 'PET', recordId: 'REC', proposal, now: NOW });

beforeEach(() => {
  ddb.reset();
  h.get.mockReset();
  h.update.mockReset().mockResolvedValue({});
});

describe('mergeProposalInto (CL-21)', () => {
  it('[FR-141] fills only the attributes that are empty on the existing record and never overwrites', async () => {
    h.get.mockResolvedValue(existing());
    expect(await run()).toBe('REC');
    const arg = h.update.mock.calls[0]![0] as any;
    expect(arg.expectedVersion).toBe(4);
    expect(arg.body).toMatchObject({
      category: 'vaccination',
      batch: 'A123',
      validUntil: '2027-02-28',
    });
    expect(arg.body).not.toHaveProperty('product');
    expect(arg.body).not.toHaveProperty('date');
  });

  it('[FR-141] nothing to fill is no write at all', async () => {
    h.get.mockResolvedValue(
      existing({ batch: 'B', validUntil: '2028-01-01', valences: ['rabies'] }),
    );
    expect(await run()).toBe('REC');
    expect(h.update).not.toHaveBeenCalled();
  });

  it('[FR-141] a version race is retried once with a re-read, a second one fails', async () => {
    h.get.mockResolvedValueOnce(existing()).mockResolvedValueOnce(existing({ version: 5 }));
    h.update.mockRejectedValueOnce(new ConflictError()).mockResolvedValueOnce({});
    expect(await run()).toBe('REC');
    expect((h.update.mock.calls[1]![0] as any).expectedVersion).toBe(5);
    h.update.mockReset().mockRejectedValue(new ConflictError());
    h.get.mockResolvedValue(existing());
    await expect(run()).rejects.toBeInstanceOf(ConflictError);
  });

  it('[NFR-010] a record that is gone or owned by someone else gives undefined (the caller creates the record instead)', async () => {
    h.get.mockResolvedValue(undefined);
    expect(await run()).toBeUndefined();
    h.get.mockResolvedValue(existing({ ownerId: 'other' }));
    expect(await run()).toBeUndefined();
    expect(h.update).not.toHaveBeenCalled();
  });

  it('[FR-141] a record of another category is left as it is', async () => {
    h.get.mockResolvedValue(existing({ category: 'condition' }));
    expect(await run()).toBe('REC');
    expect(h.update).not.toHaveBeenCalled();
  });

  it('[FR-141] fillableFields ignores empty strings and empty arrays on the existing record', () => {
    const patch = fillableFields(
      { category: 'vaccination', batch: 'A', valences: ['rabies'], product: 'P' },
      { batch: '', valences: [], product: 'X' } as never,
    );
    expect(patch).toEqual({ batch: 'A', valences: ['rabies'] });
  });
});
