import { describe, expect, it } from 'vitest';

import { aggregate } from './index.ts';
import { matchPet } from './pet-match.ts';
import { baseContext, fixturePages } from './test-helpers.ts';

const REX = { petId: 'pet-rex', name: 'Rex' };
const MAX = { petId: 'pet-max', name: 'Max' };
const petsByNumber = new Map([
  ['250269800000678', REX],
  ['250269800000901', MAX],
]);

describe('pet match (CL-15)', () => {
  it('[FR-142] chip of another pet than the target: blocking mismatch with "Assign to Max"', () => {
    const m = matchPet({
      identificationNumber: '250269800000901',
      target: { ...REX, normalisedNumber: '250269800000678' },
      petsByNumber,
      groupCount: 1,
    });
    expect(m.mismatch).toEqual({
      targetPetId: 'pet-rex',
      extractedNumber: '250269800000901',
      options: ['assign_other', 'new_pet', 'confirm_correction'],
      assignTo: MAX,
    });
    expect(m.assignedPetId).toBeUndefined();
    expect(m.needsAssignment).toBe(true);
  });

  it('[FR-142] unknown chip: mismatch without "assign_other"', () => {
    const m = matchPet({
      identificationNumber: '250269800000111',
      target: { ...REX, normalisedNumber: '250269800000678' },
      petsByNumber,
      groupCount: 1,
    });
    expect(m.mismatch?.options).toEqual(['new_pet', 'confirm_correction']);
    expect(m.mismatch?.assignTo).toBeUndefined();
  });

  it('[FR-142] same number assigns to the target; a target without number never mismatches', () => {
    const same = matchPet({
      identificationNumber: '250269800000678',
      target: { ...REX, normalisedNumber: '250269800000678' },
      petsByNumber,
      groupCount: 2,
    });
    expect(same).toMatchObject({ assignedPetId: 'pet-rex', needsAssignment: false });
    const noNumber = matchPet({
      identificationNumber: '250269800000901',
      target: REX,
      petsByNumber,
      groupCount: 1,
    });
    expect(noNumber.mismatch).toBeUndefined();
    expect(noNumber.assignedPetId).toBe('pet-rex');
  });

  it('[FR-142] no target: the pet found by number is proposed, none means a new pet', () => {
    const m = matchPet({ identificationNumber: '250269800000901', petsByNumber, groupCount: 1 });
    expect(m).toMatchObject({ matchedPet: MAX, effectivePetId: 'pet-max', needsAssignment: true });
    const none = matchPet({ identificationNumber: '250269800000999', petsByNumber, groupCount: 1 });
    expect(none.matchedPet).toBeUndefined();
  });

  it('[FR-132] several groups need the user to assign a group without number', () => {
    expect(matchPet({ target: REX, groupCount: 2 }).needsAssignment).toBe(true);
    expect(matchPet({ target: REX, groupCount: 1 }).assignedPetId).toBe('pet-rex');
  });

  it('[FR-142] aggregate: chip ...901 on Rex gives a mismatch on the group', () => {
    const r = aggregate(fixturePages('passport-2-identification', 0), {
      ...baseContext,
      targetPet: { ...REX, normalisedNumber: '250269800000678' },
      petsByNumber,
    });
    expect(r.groups[0]?.petMatch.mismatch?.assignTo).toEqual(MAX);
  });
});
