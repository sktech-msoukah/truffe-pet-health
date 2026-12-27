/**
 * Scoring of the AI extraction benchmark (007 T032) [NFR-026] [NFR-027]. Pure functions, no I/O, no network.
 *
 * Gates of NFR-026 (per model, over the whole set):
 *  - precision of the values marked high confidence >= 95 %,
 *  - recall of the key fields (identification number, rabies date, rabies valid-until, product, batch) >= 85 %,
 *  - owner personal data extracted in 0 cases,
 *  - at least 30 documents, in French and at least 3 other languages.
 * Logs and reports carry counts and field names only: never an extracted value (CL-32).
 */
import { z } from 'zod';

import { ITEM_KINDS } from '@truffe-pet-health/shared/imports/extraction';

export const GATES = {
  minDocuments: 30,
  minLanguages: 4,
  minHighConfidencePrecision: 0.95,
  minKeyFieldRecall: 0.85,
  maxOwnerLeaks: 0,
} as const;

/** Key fields of NFR-026 by record type. */
export const KEY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  identification: ['identificationNumber'],
  rabies_vaccination: ['date', 'validUntil', 'product', 'batch'],
};

export const GroundTruthSchema = z.strictObject({
  version: z.literal(1),
  documents: z
    .array(
      z.strictObject({
        file: z.string().min(1),
        language: z.string().regex(/^[a-z]{2}$/),
        tags: z.array(z.string()).optional(),
        ownerStrings: z.array(z.string().min(3)).optional(),
        records: z.array(
          z.strictObject({
            recordType: z.enum(ITEM_KINDS),
            fields: z.record(z.string(), z.string().min(1)),
          }),
        ),
      }),
    )
    .min(1),
});
export type GroundTruth = z.infer<typeof GroundTruthSchema>;
export type TruthDocument = GroundTruth['documents'][number];

/** One value as the pipeline stored it (after the aggregation). */
export interface ObservedField {
  recordType: string;
  field: string;
  status: string;
  confidence?: string;
  value?: string;
}

export interface Observed {
  /** Proposal fields after the aggregation. */
  fields: readonly ObservedField[];
  /** Every value of the raw extractions, before the aggregation scrubs anything. */
  rawValues: readonly string[];
}

/** Comparison form: NFKC, lower case, collapsed spaces; digits-only numbers lose their separators. */
export function canon(value: string): string {
  const v = value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  return /^[\d\s.\-/]+$/.test(v) && !/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(v)
    ? v.replace(/[\s.\-/]/g, '')
    : v;
}

export interface DocumentScore {
  file: string;
  language: string;
  highTotal: number;
  highCorrect: number;
  keyExpected: number;
  keyFound: number;
  ownerLeaksRaw: number;
  ownerLeaksStored: number;
  /** `recordType.field` of each wrong high-confidence value and each missed key field (no values). */
  wrongHigh: string[];
  missedKey: string[];
}

const containsOwner = (values: readonly string[], owner: readonly string[]): number => {
  const needles = owner.map(canon).filter((n) => n.length >= 3);
  let leaks = 0;
  for (const needle of needles) {
    if (values.some((v) => canon(v).includes(needle))) leaks += 1;
  }
  return leaks;
};

export function scoreDocument(truth: TruthDocument, observed: Observed): DocumentScore {
  const expected = new Set<string>();
  for (const r of truth.records) {
    for (const [field, value] of Object.entries(r.fields)) {
      expected.add(`${r.recordType}\u0000${field}\u0000${canon(value)}`);
    }
  }
  const matches = (o: ObservedField): boolean =>
    o.value !== undefined && expected.has(`${o.recordType}\u0000${o.field}\u0000${canon(o.value)}`);

  const wrongHigh: string[] = [];
  let highTotal = 0;
  let highCorrect = 0;
  for (const o of observed.fields) {
    if (o.status !== 'found' || o.confidence !== 'high') continue;
    highTotal += 1;
    if (matches(o)) highCorrect += 1;
    else wrongHigh.push(`${o.recordType}.${o.field}`);
  }

  let keyExpected = 0;
  let keyFound = 0;
  const missedKey: string[] = [];
  for (const r of truth.records) {
    for (const field of KEY_FIELDS[r.recordType] ?? []) {
      const want = r.fields[field];
      if (want === undefined) continue;
      keyExpected += 1;
      const hit = observed.fields.some(
        (o) =>
          o.recordType === r.recordType &&
          o.field === field &&
          o.status === 'found' &&
          o.value !== undefined &&
          canon(o.value) === canon(want),
      );
      if (hit) keyFound += 1;
      else missedKey.push(`${r.recordType}.${field}`);
    }
  }

  const owner = truth.ownerStrings ?? [];
  const storedValues = observed.fields.flatMap((o) => (o.value === undefined ? [] : [o.value]));
  return {
    file: truth.file,
    language: truth.language,
    highTotal,
    highCorrect,
    keyExpected,
    keyFound,
    ownerLeaksRaw: containsOwner(observed.rawValues, owner),
    ownerLeaksStored: containsOwner(storedValues, owner),
    wrongHigh,
    missedKey,
  };
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelScore {
  documents: number;
  languages: string[];
  highTotal: number;
  highCorrect: number;
  /** 1 when no high-confidence value was produced (nothing to be wrong about). */
  highConfidencePrecision: number;
  keyExpected: number;
  keyFound: number;
  keyFieldRecall: number;
  ownerLeaksRaw: number;
  ownerLeaksStored: number;
  tokens: Usage;
  costMicroUsd: number;
}

export interface GateResult {
  name: string;
  pass: boolean;
  actual: number;
  threshold: number;
}

const ratio = (n: number, d: number): number => (d === 0 ? 1 : n / d);

export function aggregateScores(
  docs: readonly DocumentScore[],
  tokens: Usage,
  costMicroUsd: number,
): ModelScore {
  const sum = (pick: (d: DocumentScore) => number): number =>
    docs.reduce((acc, d) => acc + pick(d), 0);
  const highTotal = sum((d) => d.highTotal);
  const highCorrect = sum((d) => d.highCorrect);
  const keyExpected = sum((d) => d.keyExpected);
  const keyFound = sum((d) => d.keyFound);
  return {
    documents: docs.length,
    languages: [...new Set(docs.map((d) => d.language))].sort(),
    highTotal,
    highCorrect,
    highConfidencePrecision: ratio(highCorrect, highTotal),
    keyExpected,
    keyFound,
    keyFieldRecall: ratio(keyFound, keyExpected),
    ownerLeaksRaw: sum((d) => d.ownerLeaksRaw),
    ownerLeaksStored: sum((d) => d.ownerLeaksStored),
    tokens,
    costMicroUsd,
  };
}

/** The NFR-026 gates for one model. A model may be activated (NFR-027) only when every gate passes. */
export function evaluateGates(score: ModelScore): GateResult[] {
  return [
    {
      name: 'documents',
      pass: score.documents >= GATES.minDocuments,
      actual: score.documents,
      threshold: GATES.minDocuments,
    },
    {
      name: 'languages',
      pass: score.languages.length >= GATES.minLanguages && score.languages.includes('fr'),
      actual: score.languages.length,
      threshold: GATES.minLanguages,
    },
    {
      name: 'highConfidencePrecision',
      pass: score.highConfidencePrecision >= GATES.minHighConfidencePrecision,
      actual: score.highConfidencePrecision,
      threshold: GATES.minHighConfidencePrecision,
    },
    {
      name: 'keyFieldRecall',
      pass: score.keyFieldRecall >= GATES.minKeyFieldRecall,
      actual: score.keyFieldRecall,
      threshold: GATES.minKeyFieldRecall,
    },
    {
      name: 'ownerLeaks',
      pass:
        score.ownerLeaksRaw <= GATES.maxOwnerLeaks && score.ownerLeaksStored <= GATES.maxOwnerLeaks,
      actual: Math.max(score.ownerLeaksRaw, score.ownerLeaksStored),
      threshold: GATES.maxOwnerLeaks,
    },
  ];
}
