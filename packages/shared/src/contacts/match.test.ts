import { describe, expect, it } from 'vitest';
import { matchVetContact, nameTokens } from './match.ts';

const PARC = { contactId: 'C1', clinicName: 'Clinique du Parc', vetName: 'Dr Martin' };
const OTHER = { contactId: 'C2', clinicName: 'Cabinet Vétérinaire Saint-Roch' };

describe('matchVetContact', () => {
  it('[US-058] "Clinique du Parc" matches', () => {
    expect(matchVetContact({ clinicName: 'Clinique du Parc' }, [PARC, OTHER])).toEqual({
      kind: 'match',
      contactId: 'C1',
    });
  });
  it('[US-058] "CLINIQUE DU PARC - Dr Martin" matches', () => {
    expect(matchVetContact({ clinicName: 'CLINIQUE DU PARC - Dr Martin' }, [PARC, OTHER])).toEqual({
      kind: 'match',
      contactId: 'C1',
    });
  });
  it('[US-058] "Clinique des Lilas" has no match', () => {
    expect(matchVetContact({ clinicName: 'Clinique des Lilas' }, [PARC, OTHER])).toEqual({
      kind: 'none',
    });
  });
  it('[FR-176] two candidates when several contacts qualify', () => {
    const a = { contactId: 'A', clinicName: 'Clinique du Parc Nord' };
    const b = { contactId: 'B', clinicName: 'Cabinet du Parc Sud' };
    expect(matchVetContact({ clinicName: 'Parc' }, [a, b])).toEqual({
      kind: 'candidates',
      contactIds: ['A', 'B'],
    });
  });
  it('[FR-176] an exact match wins over a looser one', () => {
    const a = { contactId: 'A', clinicName: 'Clinique du Parc' };
    const b = { contactId: 'B', clinicName: 'Clinique du Parc Nord' };
    expect(matchVetContact({ clinicName: 'Parc' }, [a, b])).toEqual({
      kind: 'match',
      contactId: 'A',
    });
  });
  it('[FR-176] matches by vet name and ignores accents and case', () => {
    expect(matchVetContact({ vetName: 'DOCTEUR MARTIN' }, [PARC, OTHER])).toEqual({
      kind: 'match',
      contactId: 'C1',
    });
    expect(
      matchVetContact({ clinicName: 'cabinet veterinaire saint roch' }, [PARC, OTHER]),
    ).toEqual({
      kind: 'match',
      contactId: 'C2',
    });
  });
  it('[FR-176] only generic words or empty input gives none', () => {
    expect(matchVetContact({ clinicName: 'Clinique du' }, [PARC])).toEqual({ kind: 'none' });
    expect(matchVetContact({}, [PARC])).toEqual({ kind: 'none' });
    expect(matchVetContact({ clinicName: 'Parc' }, [])).toEqual({ kind: 'none' });
  });
  it('nameTokens drops generic words', () => {
    expect([...nameTokens('Clinique du Parc - Dr Martin')].sort()).toEqual(['martin', 'parc']);
  });
});
