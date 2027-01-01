// Fixtures of the health summary tests (T011) [US-059] [FR-177] [FR-178] [FR-179].
// `SummaryData` is the input of `buildSummaryModel` (services/api/src/reports/model.ts): the confirmed data
// loaded by `data.ts` (T012), already joined (record items as stored, contacts of the owner).
import type { SummaryContactInput, SummaryData, SummaryRecordInput } from '../model.ts';

/** 2027-01-01 10:04 in Europe/Paris. */
export const NOW = new Date('2027-01-01T09:04:00Z');
export const ZONE = 'Europe/Paris';
export const TODAY = '2027-01-01';

/** A value that only exists in an unconfirmed (import proposal) record: it must never reach the PDF (FR-179). */
export const PROPOSAL_PRODUCT = 'ZZPROPOSALPRODUCT-9931';

const ID = (n: number): string => `01JDX5K8Q2N3V4W5X6Y7Z${String(n).padStart(5, '0')}`.slice(0, 26);
const manual = { type: 'manual' } as const;

export const OWNER_NAME = 'Léa Martin';
export const OWNER_PHONE = '+33 6 12 34 56 78';

export function fullRecords(): SummaryRecordInput[] {
  return [
    {
      recordId: ID(1),
      category: 'vaccination',
      date: '2026-03-10',
      valences: ['rabies'],
      product: 'Rabisin',
      batch: 'LOT-RAB-77',
      validUntil: '2026-12-31', // yesterday: expired
      origin: manual,
    },
    {
      recordId: ID(2),
      category: 'vaccination',
      date: '2026-06-15',
      valences: ['distemper', 'parvovirus'],
      product: 'Nobivac DHP',
      validUntil: '2028-01-01', // next year: valid
      origin: manual,
    },
    // Antiparasitics at -11 and -13 months.
    {
      recordId: ID(3),
      category: 'antiparasitic',
      date: '2026-02-01',
      type: 'external',
      product: 'Bravecto',
      administeredBy: 'owner',
      origin: manual,
    },
    {
      recordId: ID(4),
      category: 'antiparasitic',
      date: '2025-12-01',
      type: 'internal',
      product: 'Milbemax',
      administeredBy: 'vet',
      origin: manual,
    },
    // Visits at -2 and -14 months, and a planned one in the future (never listed).
    {
      recordId: ID(5),
      category: 'visit',
      status: 'completed',
      visitType: 'check_up',
      date: '2026-11-01',
      reason: 'Annual check-up',
      clinic: 'Clinique des Lilas',
      origin: manual,
    },
    {
      recordId: ID(6),
      category: 'visit',
      status: 'completed',
      visitType: 'consultation',
      date: '2025-11-01',
      reason: 'Limping on the left paw',
      clinic: 'Clinique du Parc',
      origin: manual,
    },
    {
      recordId: ID(7),
      category: 'visit',
      status: 'planned',
      visitType: 'check_up',
      date: '2027-02-10',
      time: '10:00',
      reason: 'FUTUREAPPOINTMENT',
      origin: manual,
    },
    // Active course with its dosage, and an ended one.
    {
      recordId: ID(8),
      category: 'medication',
      medication: 'Metacam 1.5 mg/ml',
      dosageText: '1 dose daily',
      start: '2026-12-20',
      end: { type: 'ongoing' },
      origin: manual,
    },
    {
      recordId: ID(9),
      category: 'medication',
      medication: 'ENDEDCOURSE',
      dosageText: '2 tablets',
      start: '2026-01-01',
      end: { type: 'until', date: '2026-01-10' },
      origin: manual,
    },
    // Allergy (active) and a resolved condition.
    {
      recordId: ID(10),
      category: 'condition',
      name: 'Chicken allergy',
      conditionType: 'allergy',
      status: 'active',
      since: '2024-05',
      origin: manual,
    },
    {
      recordId: ID(11),
      category: 'condition',
      name: 'RESOLVEDCONDITION',
      conditionType: 'other',
      status: 'resolved',
      origin: manual,
    },
    // Confirmed import record (confirmedBy present): included.
    {
      recordId: ID(12),
      category: 'vaccination',
      date: '2026-09-01',
      valences: ['leptospirosis'],
      product: 'CONFIRMEDIMPORTPRODUCT',
      validUntil: '2027-09-01',
      origin: {
        type: 'ai-import',
        importId: ID(90),
        confirmedBy: 'sub-1',
        confirmedAt: '2026-09-02T08:00:00Z',
      },
    },
    // Unconfirmed ai-import record (CL-05 guard): skipped and reported.
    {
      recordId: ID(13),
      category: 'vaccination',
      date: '2026-10-01',
      valences: ['rabies'],
      product: PROPOSAL_PRODUCT,
      validUntil: '2027-10-01',
      origin: { type: 'ai-import', importId: ID(91) },
    },
  ];
}

export function fullContacts(): SummaryContactInput[] {
  return [
    {
      contactId: ID(50),
      clinicName: 'Clinique des Lilas',
      vetName: 'Dr Camille Roux',
      phone: '+33 1 40 00 00 01',
      email: 'lilas@example.test',
      address: '12 rue des Lilas, 75020 Paris',
      emergency: false,
    },
    {
      contactId: ID(51),
      clinicName: 'Urgences Vétérinaires 24h',
      phone: '+33 1 40 00 00 99',
      address: '1 avenue de la Gare, 75019 Paris',
      emergency: true,
    },
    {
      // Neither primary nor emergency: never listed.
      contactId: ID(52),
      clinicName: 'NOTLISTEDCLINIC',
      emergency: false,
    },
  ];
}

/** A pet with every section populated. */
export function fullData(): SummaryData {
  return {
    zone: ZONE,
    pet: {
      petId: ID(100),
      name: 'Rex',
      species: 'dog',
      breed: 'Border Collie',
      sex: 'male',
      neutered: true,
      birthDate: { date: '2020-04-12' },
      colour: 'Black and white',
      status: 'active',
    },
    identification: { type: 'microchip', number: '250269604000001', date: '2020-06-01' },
    passport: { number: 'FR-PASS-0042', issueDate: '2020-07-01', model: 'legacy-577-2013' },
    records: fullRecords(),
    contacts: fullContacts(),
    primaryVetContactId: ID(50),
  };
}

/** A pet with no records, contacts or passport. */
export function emptyData(): SummaryData {
  return {
    zone: ZONE,
    pet: { petId: ID(101), name: 'Mia', species: 'cat', sex: 'female', status: 'active' },
    identification: { type: 'microchip', number: '250269604000002' },
    records: [],
    contacts: [],
  };
}

export function archivedData(status: 'deceased' | 'rehomed'): SummaryData {
  const d = fullData();
  return { ...d, pet: { ...d.pet, status } };
}

/** Bidi and control characters, zero-width and a very long text in free-text fields. */
const U = (...codes: number[]): string => String.fromCodePoint(...codes);
export const RLO = U(0x202e);
export const BEL = U(0x07);
export const ZWSP = U(0x200b);
export const HOSTILE_REASON = `Bark${RLO}evil${U(0x2066)}x${U(0x2069)} ${BEL}bell${ZWSP}ringer ${'A'.repeat(5_000)}`;

/** True when the text still holds a bidi override or isolate, a zero-width space or a C0 control character. */
export function hasHostileChars(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0x200b) return true;
    if (c < 0x20 && c !== 0x0a && c !== 0x09) return true;
  }
  return false;
}

export function hostileData(): SummaryData {
  const d = fullData();
  return {
    ...d,
    pet: { ...d.pet, name: `Re${RLO}x${BEL}` },
    records: [
      ...d.records,
      {
        recordId: ID(20),
        category: 'visit',
        status: 'completed',
        visitType: 'other',
        date: '2026-12-01',
        reason: HOSTILE_REASON,
        clinic: `Clinic${ZWSP}${RLO}`,
        origin: manual,
      },
    ],
  };
}

/** 250 completed visits (one per day, newest 2026-12-31), for the row cap. */
export function manyVisitsData(count = 250): SummaryData {
  const d = emptyData();
  const start = Date.UTC(2026, 11, 31);
  const records: SummaryRecordInput[] = Array.from({ length: count }, (_, i) => {
    const date = new Date(start - i * 86_400_000).toISOString().slice(0, 10);
    return {
      recordId: ID(1000 + i),
      category: 'visit',
      status: 'completed',
      visitType: 'check_up',
      date,
      reason: `Visit number ${i + 1}`,
      clinic: 'Clinique des Lilas',
      origin: manual,
    };
  });
  return { ...d, records };
}
