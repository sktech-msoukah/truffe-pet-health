// Tests of ExportArchiveSchema [US-010] [FR-020] [FR-021] [NFR-019].
import { describe, expect, it } from 'vitest';
import { ExportArchiveSchema } from './export-archive.ts';

const archive = {
  schemaVersion: 1,
  generatedAt: '2026-12-22T10:05:00Z',
  language: 'en',
  account: {
    userId: '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d', // Cognito GUID, not an RFC 9562 UUID
    email: 'claire@example.com',
    createdAt: '2026-12-20T09:01:00Z',
    status: 'active',
    mfaEnabled: false,
  },
  preferences: {
    displayName: 'Claire',
    language: 'en',
    timeZone: 'Europe/Dublin',
    homeCountry: 'IE',
  },
  consents: [
    {
      docType: 'terms',
      seq: 1,
      versionLabel: '1',
      lang: 'fr',
      source: 'sign-up',
      acceptedAt: '2026-12-20T09:00:00Z',
    },
  ],
  entities: {
    Pet: [],
    HealthRecord: [],
    Notification: [{ type: 'export-ready', channel: 'inapp' }],
  },
  files: [
    {
      entityType: 'Document',
      id: 'd1',
      path: 'files/Document/d1/passport.pdf',
      sizeBytes: 12,
      sha256: 'a'.repeat(64),
    },
  ],
};

describe('[FR-020] export archive schema', () => {
  it('[FR-020] accepts a valid archive, including an empty account', () => {
    expect(ExportArchiveSchema.parse(archive)).toEqual(archive);
    expect(
      ExportArchiveSchema.safeParse({ ...archive, entities: {}, files: [], consents: [] }).success,
    ).toBe(true);
  });
  it('[FR-020] accepts a real Cognito sub that is not an RFC 9562 UUID', () => {
    const a = {
      ...archive,
      account: { ...archive.account, userId: '4225a474-1091-7070-d53c-2952ad3366ca' },
    };
    expect(ExportArchiveSchema.safeParse(a).success).toBe(true);
  });
  it('[NFR-019] refuses internal attributes inside exported items', () => {
    for (const key of ['PK', 'SK', 'GSI1PK', 'entityType', 'version', 'expiresAt', 's3Key']) {
      const a = { ...archive, entities: { Pet: [{ name: 'Truffe', [key]: 'x' }] } };
      expect(ExportArchiveSchema.safeParse(a).success, key).toBe(false);
    }
  });
  it('[FR-020] entity names must be registered entity types', () => {
    expect(ExportArchiveSchema.safeParse({ ...archive, entities: { Spaceship: [] } }).success).toBe(
      false,
    );
  });
  it('[FR-020] refuses a wrong schemaVersion, an unsafe file path and a bad hash', () => {
    expect(ExportArchiveSchema.safeParse({ ...archive, schemaVersion: 2 }).success).toBe(false);
    const f = archive.files[0];
    expect(
      ExportArchiveSchema.safeParse({ ...archive, files: [{ ...f, path: '../x' }] }).success,
    ).toBe(false);
    expect(
      ExportArchiveSchema.safeParse({ ...archive, files: [{ ...f, sha256: 'zz' }] }).success,
    ).toBe(false);
  });
});
