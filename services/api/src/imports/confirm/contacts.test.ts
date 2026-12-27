// Vet contacts at confirm [FR-176] (CL-22): created only when ticked, with a deterministic key; the limit keeps the record.

import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LimitReachedError } from '../../platform/errors.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

const create = vi.hoisted(() => vi.fn());
vi.mock('../../contacts/service.ts', () => ({ createContact: create }));

import { contactKeyOf, resolveVetContact } from './contacts.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const IMPORT = '01JH8Z3K6Q2W9V7R5T4N3M2P1A';
const NOW = new Date('2026-12-26T09:00:00.000Z');
const proposal = (vetMatch: Record<string, unknown> | undefined) => ({
  SK: 'PROP#g1#rabies_vaccination#P1',
  ...(vetMatch === undefined ? {} : { vetMatch }),
});
const run = (p: Record<string, unknown>) =>
  resolveVetContact({ sub: SUB, importId: IMPORT, proposal: p, now: NOW });

beforeEach(() => {
  ddb.reset();
  create.mockReset().mockResolvedValue({ contact: { contactId: 'C1' } });
});

describe('resolveVetContact (CL-22)', () => {
  it('[FR-176] a chosen existing contact is only linked, nothing is created', async () => {
    expect(
      await run(
        proposal({
          kind: 'candidates',
          contactIds: ['C9'],
          chosenContactId: 'C9',
          createContact: false,
        }),
      ),
    ).toEqual({ vetContactId: 'C9' });
    expect(create).not.toHaveBeenCalled();
  });

  it('[FR-176] without the "add as a new contact" tick nothing is created', async () => {
    expect(
      await run(proposal({ kind: 'none', createContact: false, names: { vetName: 'Dr M' } })),
    ).toEqual({});
    expect(await run(proposal(undefined))).toEqual({});
    expect(create).not.toHaveBeenCalled();
  });

  it('[FR-176] a ticked contact is created through the 006 service with the deterministic key and linked', async () => {
    const result = await run(
      proposal({
        kind: 'none',
        createContact: true,
        names: { vetName: 'Dr Martin', clinicName: 'Clinique du Parc' },
      }),
    );
    expect(result).toEqual({ vetContactId: 'C1', createdContactId: 'C1' });
    expect(create).toHaveBeenCalledWith(
      SUB,
      { vetName: 'Dr Martin', clinicName: 'Clinique du Parc' },
      expect.objectContaining({
        idempotencyKey: contactKeyOf(IMPORT, 'Dr Martin', 'Clinique du Parc'),
      }),
    );
  });

  it('[FR-176] the key ignores case, accents and punctuation so two proposals with the same names give one contact', () => {
    expect(contactKeyOf(IMPORT, 'Dr. Martin', 'Clinique du Parc')).toBe(
      contactKeyOf(IMPORT, 'dr martin', 'CLINIQUE DU PÂRC'),
    );
    expect(contactKeyOf(IMPORT, 'Dr Martin', undefined)).toMatch(
      /^imp-01JH8Z3K6Q2W9V7R5T4N3M2P1A-vet-[0-9a-f]{8}$/,
    );
  });

  it('[FR-176] the contacts limit keeps the record: skipped, no contact id', async () => {
    create.mockRejectedValue(new LimitReachedError({ details: { limit: 'contacts' } }));
    expect(
      await run(proposal({ kind: 'none', createContact: true, names: { vetName: 'Dr M' } })),
    ).toEqual({ skipped: true });
  });

  it('[FR-176] another error is not swallowed, and a ticked match without names creates nothing', async () => {
    create.mockRejectedValue(new Error('boom'));
    await expect(
      run(proposal({ kind: 'none', createContact: true, names: { vetName: 'Dr M' } })),
    ).rejects.toThrow('boom');
    create.mockClear();
    expect(await run(proposal({ kind: 'none', createContact: true, names: {} }))).toEqual({});
    expect(create).not.toHaveBeenCalled();
  });
});
