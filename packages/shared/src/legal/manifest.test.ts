// Integrity tests of the legal manifest (ADR-0018) [FR-028] [FR-029] [FR-031] [NFR-023] [NFR-033].
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AI_PROCESSOR, processorFingerprint } from '../ai/processor.ts';
import {
  ACCEPTABLE_DOC_TYPES,
  LEGAL_DOC_TYPES,
  LEGAL_MANIFEST,
  type LegalLang,
} from './manifest.ts';

const dir = dirname(fileURLToPath(import.meta.url));
const sha = (path: string): string =>
  createHash('sha256')
    .update(readFileSync(resolve(dir, path), 'utf8').replace(/\r\n/g, '\n'))
    .digest('hex');

/** Frozen list of published versions: an entry may be added, never removed or changed. */
const FROZEN: readonly { docType: string; seq: number; effectiveAt: string; hashes?: string }[] = [
  { docType: 'terms', seq: 1, effectiveAt: '2026-12-01T00:00:00Z' },
  { docType: 'privacy', seq: 1, effectiveAt: '2026-12-01T00:00:00Z' },
  { docType: 'ai-disclaimer', seq: 1, effectiveAt: '2026-12-01T00:00:00Z' },
  { docType: 'legal-notice', seq: 1, effectiveAt: '2026-12-01T00:00:00Z' },
  { docType: 'accessibility', seq: 1, effectiveAt: '2026-12-01T00:00:00Z' },
  { docType: 'disc1', seq: 1, effectiveAt: '2026-12-01T00:00:00Z' },
  { docType: 'disc2', seq: 1, effectiveAt: '2026-12-01T00:00:00Z' },
];

describe('[FR-028] [NFR-033] legal manifest', () => {
  it('[FR-028] every type has seq 1 and every markdown type has FR and EN files', () => {
    for (const type of LEGAL_DOC_TYPES) {
      const seq1 = LEGAL_MANIFEST.find((e) => e.docType === type && e.seq === 1);
      expect(seq1, type).toBeDefined();
      if (type === 'disc1' || type === 'disc2') {
        expect(seq1?.catalogueKey).toBe(`legal.${type}`);
        expect(seq1?.files).toBeUndefined();
      } else {
        for (const lang of ['fr', 'en'] as LegalLang[]) {
          const f = seq1?.files?.[lang];
          expect(f?.path, `${type} ${lang}`).toMatch(
            new RegExp(`^content/${lang}/${type}\\.v1\\.md$`),
          );
        }
      }
    }
  });

  it('[FR-028] SHA-256 of every listed file matches the manifest (published text is immutable)', () => {
    for (const e of LEGAL_MANIFEST) {
      for (const f of Object.values(e.files ?? {})) {
        expect(existsSync(resolve(dir, f.path)), f.path).toBe(true);
        expect(sha(f.path), f.path).toBe(f.sha256);
      }
    }
  });

  it('[FR-029] manifest is append-only against the frozen list', () => {
    for (const frozen of FROZEN) {
      const e = LEGAL_MANIFEST.find((m) => m.docType === frozen.docType && m.seq === frozen.seq);
      expect(e, `${frozen.docType}#${frozen.seq} removed`).toBeDefined();
      expect(e?.effectiveAt).toBe(frozen.effectiveAt);
    }
  });

  it('[FR-029] seq is unique per type and starts at 1 without gaps', () => {
    for (const type of LEGAL_DOC_TYPES) {
      const seqs = LEGAL_MANIFEST.filter((e) => e.docType === type)
        .map((e) => e.seq)
        .sort((a, b) => a - b);
      expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    }
  });

  it('[FR-031] seq 1 entries are material and effective 2026-12-01', () => {
    for (const e of LEGAL_MANIFEST.filter((m) => m.seq === 1)) {
      expect(e.material).toBe(true);
      expect(e.effectiveAt).toBe('2026-12-01T00:00:00Z');
    }
  });

  it('[FR-124] disc2 seq 1 carries the Bedrock processor parameter and is acceptable', () => {
    const d = LEGAL_MANIFEST.find((m) => m.docType === 'disc2' && m.seq === 1);
    expect(d?.catalogueKey).toBe('legal.disc2');
    expect(d?.params).toEqual({
      processor: 'Amazon Bedrock (Amazon Web Services)',
      region: 'eu',
    });
    expect(ACCEPTABLE_DOC_TYPES).toContain('disc2');
  });

  it('[FR-199] [NFR-033] the latest disc2 fingerprint equals the code processor (CL-16)', () => {
    const latest = LEGAL_MANIFEST.filter((m) => m.docType === 'disc2').sort(
      (a, b) => b.seq - a.seq,
    )[0];
    expect(latest?.processorFingerprint).toBe(processorFingerprint(AI_PROCESSOR));
    expect(latest?.params).toEqual({
      processor: AI_PROCESSOR.displayName,
      region: AI_PROCESSOR.region,
    });
  });

  it('[FR-199] [NFR-027] changing the processor region without a new disc2 entry fails the invariant', () => {
    const latest = LEGAL_MANIFEST.filter((m) => m.docType === 'disc2').at(-1);
    const changed = { ...AI_PROCESSOR, region: 'us' };
    expect(latest?.processorFingerprint).not.toBe(processorFingerprint(changed));
    const other = { ...AI_PROCESSOR, id: 'other-processor' };
    expect(latest?.processorFingerprint).not.toBe(processorFingerprint(other));
  });
});
