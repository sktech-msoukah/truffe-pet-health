// Pet matching (CL-15) [FR-142]: a group with an identification number is matched to the caller's pets.
import type { MatchPet, MismatchOption, PetMatch, TargetPet } from './types.ts';

export interface PetMatchInput {
  /** Normalised identification number of the group, when it has one. */
  identificationNumber?: string | undefined;
  /** Pet the import targets. */
  target?: TargetPet | undefined;
  /** Active pets of the caller by normalised number. */
  petsByNumber?: ReadonlyMap<string, MatchPet> | undefined;
  /** Number of groups of the import (a lone group follows the target). */
  groupCount: number;
}

/**
 * Rules: the group's number is looked up among the caller's active pets (`matchedPet`, proposed). With a target:
 * a different stored number is a blocking mismatch ("Assign to <matched>", new pet, confirm the correction); the
 * same number, or a target without number, assigns the group to the target; a group without number follows the
 * target only when it is the only group. Several groups need the user's assignment otherwise.
 */
export function matchPet(input: PetMatchInput): PetMatch {
  const n = input.identificationNumber;
  const matchedPet = n === undefined ? undefined : input.petsByNumber?.get(n);
  const target = input.target;
  const result: PetMatch = { needsAssignment: true };
  if (matchedPet !== undefined) result.matchedPet = matchedPet;

  if (target === undefined) {
    if (matchedPet !== undefined) result.effectivePetId = matchedPet.petId;
    return result;
  }

  if (n !== undefined) {
    const stored = target.normalisedNumber;
    if (stored !== undefined && stored !== n) {
      const options: MismatchOption[] = [];
      if (matchedPet !== undefined && matchedPet.petId !== target.petId)
        options.push('assign_other');
      options.push('new_pet', 'confirm_correction');
      const mismatch: NonNullable<PetMatch['mismatch']> = {
        targetPetId: target.petId,
        extractedNumber: n,
        options,
      };
      if (matchedPet !== undefined && matchedPet.petId !== target.petId)
        mismatch.assignTo = matchedPet;
      result.mismatch = mismatch;
      if (matchedPet !== undefined) result.effectivePetId = matchedPet.petId;
      return result;
    }
    if (stored === n || (stored === undefined && input.groupCount === 1)) {
      result.assignedPetId = target.petId;
      result.effectivePetId = target.petId;
      result.needsAssignment = false;
      return result;
    }
    if (matchedPet !== undefined) result.effectivePetId = matchedPet.petId;
    return result;
  }

  if (input.groupCount === 1) {
    result.assignedPetId = target.petId;
    result.effectivePetId = target.petId;
    result.needsAssignment = false;
  }
  return result;
}
