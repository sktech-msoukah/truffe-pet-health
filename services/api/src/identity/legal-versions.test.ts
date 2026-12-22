// Tests of legal-versions.ts (ADR-0018: manifest source, interface of 001 D11) [FR-003] [FR-029].
import { setManifestForTests } from '@truffe-pet-health/shared/legal/manifest';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearLegalVersionCache,
  getCurrentLegalVersion,
  getCurrentLegalVersions,
} from './legal-versions.ts';

afterEach(() => setManifestForTests(undefined));

const AFTER = Date.parse('2027-01-15T00:00:00Z');

describe('legal-versions', () => {
  it('[FR-003] returns seq 1 of the manifest in the requested language', async () => {
    expect(await getCurrentLegalVersion('terms', 'fr', AFTER)).toEqual({
      seq: 1,
      versionLabel: '1',
      lang: 'fr',
    });
  });

  it('[FR-029] follows a newer effective manifest entry without any cache', async () => {
    setManifestForTests([
      {
        docType: 'privacy',
        seq: 1,
        versionLabel: '1',
        material: true,
        effectiveAt: '2026-12-01T00:00:00Z',
      },
      {
        docType: 'privacy',
        seq: 2,
        versionLabel: '2',
        material: true,
        effectiveAt: '2027-01-01T00:00:00Z',
      },
    ]);
    clearLegalVersionCache();
    expect(await getCurrentLegalVersion('privacy', 'en', AFTER)).toEqual({
      seq: 2,
      versionLabel: '2',
      lang: 'en',
    });
  });

  it('[FR-003] falls back to baseline seq 1 when nothing is effective yet', async () => {
    expect(await getCurrentLegalVersion('terms', 'en', Date.parse('2026-01-01T00:00:00Z'))).toEqual(
      {
        seq: 1,
        versionLabel: '1',
        lang: 'en',
      },
    );
  });

  it('[FR-003] getCurrentLegalVersions resolves terms and privacy together', async () => {
    const v = await getCurrentLegalVersions('en', AFTER);
    expect(v.terms).toEqual({ seq: 1, versionLabel: '1', lang: 'en' });
    expect(v.privacy).toEqual({ seq: 1, versionLabel: '1', lang: 'en' });
  });
});
