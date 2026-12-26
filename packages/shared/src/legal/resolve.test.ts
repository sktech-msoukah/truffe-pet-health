// Tests of the legal resolver (ADR-0018, CL-01 to CL-03) [FR-029] [FR-031] [FR-003].
import { afterEach, describe, expect, it } from 'vitest';
import { setManifestForTests, type LegalManifestEntry } from './manifest.ts';
import { currentVersion, isCurrent, pendingAcceptances, requiredSeq } from './resolve.ts';

const e = (
  docType: LegalManifestEntry['docType'],
  seq: number,
  effectiveAt: string,
  material = true,
): LegalManifestEntry => ({ docType, seq, versionLabel: String(seq), material, effectiveAt });

afterEach(() => setManifestForTests(undefined));

const NOW = new Date('2027-01-15T00:00:00Z');

describe('[FR-029] resolver on the real manifest', () => {
  it('[FR-003] seq 1 is current and required for terms, privacy and disc1', () => {
    for (const t of ['terms', 'privacy', 'disc1'] as const) {
      expect(currentVersion(t, NOW)?.seq).toBe(1);
      expect(requiredSeq(t, NOW)).toBe(1);
      expect(isCurrent(t, 1, NOW)).toBe(true);
      expect(isCurrent(t, 2, NOW)).toBe(false);
    }
  });

  it('[FR-029] nothing is effective before 2026-12-01', () => {
    const before = new Date('2026-11-30T23:59:59Z');
    expect(currentVersion('terms', before)).toBeUndefined();
    expect(requiredSeq('terms', before)).toBeUndefined();
    expect(pendingAcceptances({}, before)).toEqual([]);
  });

  it('[FR-031] a user with terms, privacy seq 1 but no disc1 has only disc1 pending', () => {
    expect(pendingAcceptances({ terms: { seq: 1 }, privacy: { seq: 1 } }, NOW)).toEqual([
      { docType: 'disc1', seq: 1 },
    ]);
    expect(
      pendingAcceptances({ terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } }, NOW),
    ).toEqual([]);
  });
});

describe('[FR-029] resolver with an overridden manifest', () => {
  it('[FR-029] a material seq 2 makes terms pending until accepted', () => {
    setManifestForTests([
      e('terms', 1, '2026-12-01T00:00:00Z'),
      e('terms', 2, '2027-01-10T00:00:00Z'),
      e('privacy', 1, '2026-12-01T00:00:00Z'),
    ]);
    expect(requiredSeq('terms', NOW)).toBe(2);
    expect(pendingAcceptances({ terms: { seq: 1 }, privacy: { seq: 1 } }, NOW)).toEqual([
      { docType: 'terms', seq: 2 },
    ]);
    expect(pendingAcceptances({ terms: { seq: 2 }, privacy: { seq: 1 } }, NOW)).toEqual([]);
  });

  it('[FR-029] a future effectiveAt is ignored', () => {
    setManifestForTests([
      e('terms', 1, '2026-12-01T00:00:00Z'),
      e('terms', 2, '2027-02-01T00:00:00Z'),
    ]);
    expect(currentVersion('terms', NOW)?.seq).toBe(1);
    expect(requiredSeq('terms', NOW)).toBe(1);
    expect(pendingAcceptances({ terms: { seq: 1 } }, NOW)).toEqual([]);
    expect(requiredSeq('terms', new Date('2027-02-01T00:00:00Z'))).toBe(2);
  });

  it('[FR-029] a non-material version is current but does not gate', () => {
    setManifestForTests([
      e('privacy', 1, '2026-12-01T00:00:00Z'),
      e('privacy', 2, '2027-01-10T00:00:00Z', false),
    ]);
    expect(currentVersion('privacy', NOW)?.seq).toBe(2);
    expect(requiredSeq('privacy', NOW)).toBe(1);
    expect(isCurrent('privacy', 2, NOW)).toBe(true);
    expect(pendingAcceptances({ privacy: { seq: 1 } }, NOW)).toEqual([]);
  });

  it('[FR-031] a missing consent counts as not accepted; non-acceptable types are never pending', () => {
    setManifestForTests([
      e('ai-disclaimer', 1, '2026-12-01T00:00:00Z'),
      e('disc1', 1, '2026-12-01T00:00:00Z'),
    ]);
    expect(pendingAcceptances({}, NOW)).toEqual([{ docType: 'disc1', seq: 1 }]);
  });

  it('[FR-124] disc2 is current but never a pending gate item (CL-03, D15)', () => {
    expect(currentVersion('disc2', NOW)?.seq).toBe(1);
    expect(pendingAcceptances({}, NOW).map((p) => p.docType)).not.toContain('disc2');
    expect(
      pendingAcceptances({ terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } }, NOW),
    ).toEqual([]);
  });
});
