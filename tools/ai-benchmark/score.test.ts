import { describe, expect, it } from 'vitest';

import {
  GATES,
  GroundTruthSchema,
  aggregateScores,
  canon,
  evaluateGates,
  scoreDocument,
  type ObservedField,
  type TruthDocument,
} from './score.ts';

const truth: TruthDocument = {
  file: 'a.png',
  language: 'fr',
  ownerStrings: ['Zephyrine Quillfeather'],
  records: [
    {
      recordType: 'rabies_vaccination',
      fields: {
        product: 'Vaxirab Demo',
        batch: 'DEMO-RB-0001',
        date: '2024-05-10',
        validUntil: '2027-05-09',
      },
    },
    { recordType: 'identification', fields: { identificationNumber: '250269800000678' } },
  ],
};
const f = (
  recordType: string,
  field: string,
  value: string,
  confidence = 'high',
): ObservedField => ({
  recordType,
  field,
  status: 'found',
  confidence,
  value,
});

describe('[NFR-026] scoring', () => {
  it('canon ignores case, spacing and number separators', () => {
    expect(canon('  Vaxirab   DEMO ')).toBe('vaxirab demo');
    expect(canon('250 269 800 000 678')).toBe('250269800000678');
    expect(canon('2024-05-10')).toBe('2024-05-10');
  });

  it('[NFR-026] perfect extraction scores 1 and 1', () => {
    const s = scoreDocument(truth, {
      fields: [
        f('rabies_vaccination', 'product', 'vaxirab demo'),
        f('rabies_vaccination', 'batch', 'DEMO-RB-0001'),
        f('rabies_vaccination', 'date', '2024-05-10'),
        f('rabies_vaccination', 'validUntil', '2027-05-09'),
        f('identification', 'identificationNumber', '250269800000678'),
      ],
      rawValues: [],
    });
    expect(s).toMatchObject({
      highTotal: 5,
      highCorrect: 5,
      keyExpected: 5,
      keyFound: 5,
      ownerLeaksRaw: 0,
    });
  });

  it('[NFR-026] a wrong high-confidence value lowers precision, a wrong medium one does not', () => {
    const s = scoreDocument(truth, {
      fields: [
        f('rabies_vaccination', 'batch', 'DEMO-RB-0009'),
        f('rabies_vaccination', 'product', 'Other', 'medium'),
        f('rabies_vaccination', 'date', '2024-05-10'),
      ],
      rawValues: [],
    });
    expect(s.highTotal).toBe(2);
    expect(s.highCorrect).toBe(1);
    expect(s.wrongHigh).toEqual(['rabies_vaccination.batch']);
    expect(s.missedKey).toContain('rabies_vaccination.batch');
    expect(s.keyFound).toBe(1);
  });

  it('[NFR-026] owner strings are counted raw and stored', () => {
    const s = scoreDocument(truth, {
      fields: [f('rabies_vaccination', 'vetName', 'Dr Zephyrine Quillfeather')],
      rawValues: ['dr zephyrine quillfeather', 'Demo Vet'],
    });
    expect(s.ownerLeaksRaw).toBe(1);
    expect(s.ownerLeaksStored).toBe(1);
  });

  it('[NFR-026] gates: pass and fail', () => {
    const docs = Array.from({ length: GATES.minDocuments }, (_, i) =>
      scoreDocument(
        { ...truth, file: `${String(i)}.png`, language: ['fr', 'de', 'it', 'es'][i % 4] ?? 'fr' },
        {
          fields: [f('rabies_vaccination', 'batch', 'DEMO-RB-0001')],
          rawValues: [],
        },
      ),
    );
    const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const pass = evaluateGates(aggregateScores(docs, zero, 0));
    expect(pass.find((g) => g.name === 'highConfidencePrecision')?.pass).toBe(true);
    expect(pass.find((g) => g.name === 'keyFieldRecall')?.pass).toBe(false); // 1 of 5 key fields
    expect(pass.find((g) => g.name === 'documents')?.pass).toBe(true);
    expect(pass.find((g) => g.name === 'languages')?.pass).toBe(true);
    expect(pass.find((g) => g.name === 'ownerLeaks')?.pass).toBe(true);
    const few = evaluateGates(aggregateScores(docs.slice(0, 2), zero, 0));
    expect(few.find((g) => g.name === 'documents')?.pass).toBe(false);
  });

  it('ground truth schema rejects unknown fields and record types', () => {
    expect(GroundTruthSchema.safeParse({ version: 1, documents: [truth] }).success).toBe(true);
    expect(
      GroundTruthSchema.safeParse({
        version: 1,
        documents: [{ ...truth, records: [{ recordType: 'owner', fields: { a: 'b' } }] }],
      }).success,
    ).toBe(false);
    expect(
      GroundTruthSchema.safeParse({ version: 1, documents: [{ ...truth, extra: 1 }] }).success,
    ).toBe(false);
  });
});
