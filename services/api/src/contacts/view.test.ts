import { describe, expect, it } from 'vitest';
import { CONTACT_ID, PET_A, PET_B, makeContact } from './test-helpers.ts';
import { toContactView } from './view.ts';

describe('contact view', () => {
  it('[FR-174] exposes phoneE164, derives primaryForPetIds sorted and omits absent texts', () => {
    const v = toContactView(makeContact(), [PET_B, PET_A]);
    expect(v).toMatchObject({
      contactId: CONTACT_ID,
      phoneE164: '+33478000000',
      emergency: false,
      primaryForPetIds: [PET_A, PET_B],
      version: 1,
    });
    expect('notes' in v).toBe(false);
  });
});
