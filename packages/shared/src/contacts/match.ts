// Vet contact matching for the AI import (CL-18, consumed by 007) [FR-176]. Pure, no I/O.
import { normaliseName } from '../model/keys.ts';

export const GENERIC_VET_WORDS: ReadonlySet<string> = new Set([
  'clinique',
  'clinic',
  'cabinet',
  'centre',
  'center',
  'veterinaire',
  'veterinary',
  'vet',
  'dr',
  'docteur',
  'doctor',
  'du',
  'de',
  'des',
  'la',
  'le',
  'les',
  'the',
]);

export interface VetMatchInput {
  clinicName?: string | undefined;
  vetName?: string | undefined;
}

export interface VetMatchContact {
  contactId: string;
  clinicName?: string | undefined;
  vetName?: string | undefined;
}

export type VetMatchResult =
  | { kind: 'match'; contactId: string }
  | { kind: 'candidates'; contactIds: string[] }
  | { kind: 'none' };

/** Normalised words of a name without the generic words (`normaliseName`: NFKD, accents, case, punctuation). */
export function nameTokens(name: string | undefined): Set<string> {
  if (name === undefined) return new Set();
  const normalised = normaliseName(name);
  if (normalised === '_') return new Set();
  return new Set(normalised.split(' ').filter((t) => t.length > 0 && !GENERIC_VET_WORDS.has(t)));
}

function isSubset(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0) return false;
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

function equal(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && isSubset(a, b);
}

function union(a: Set<string>, b: Set<string>): Set<string> {
  return new Set([...a, ...b]);
}

/**
 * Compares the input names with the contacts. A contact is an exact match when the token set of an input
 * name (clinic, vet, or both together) equals one of the contact's (clinic, vet, or both together), and a
 * loose match when it is a non-empty subset. Exactly one exact match wins; else exactly one loose match
 * wins; several of either give `candidates`.
 */
export function matchVetContact(input: VetMatchInput, contacts: VetMatchContact[]): VetMatchResult {
  const inClinic = nameTokens(input.clinicName);
  const inVet = nameTokens(input.vetName);
  const inputs = [inClinic, inVet, union(inClinic, inVet)].filter((s) => s.size > 0);
  if (inputs.length === 0) return { kind: 'none' };

  const exact: string[] = [];
  const loose: string[] = [];
  for (const c of contacts) {
    const cClinic = nameTokens(c.clinicName);
    const cVet = nameTokens(c.vetName);
    const targets = [cClinic, cVet, union(cClinic, cVet)].filter((s) => s.size > 0);
    let isExact = false;
    let isLoose = false;
    for (const i of inputs) {
      for (const t of targets) {
        if (equal(i, t)) isExact = true;
        else if (isSubset(i, t)) isLoose = true;
      }
    }
    if (isExact) exact.push(c.contactId);
    else if (isLoose) loose.push(c.contactId);
  }
  const pick = exact.length > 0 ? exact : loose;
  if (pick.length === 0) return { kind: 'none' };
  const first = pick[0];
  if (pick.length === 1 && first !== undefined) return { kind: 'match', contactId: first };
  return { kind: 'candidates', contactIds: pick };
}
