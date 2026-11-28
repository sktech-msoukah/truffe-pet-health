// Cross-schema unit tests for the shared contracts [PLT-04] [PLT-05] [PFR-021] [NFR-013].
// Per-schema cases live next to each schema; this file only holds what spans schemas
// (strictness of every contract object) and the prefix/bucket boundary cases not covered there.
import { describe, expect, it } from 'vitest';
import {
  ApiErrorSchema,
  HealthResponseSchema,
  RuntimeConfigSchema,
  ScanCompletedDetailSchema,
  WhoAmIResponseSchema,
} from './index.ts';

const samples = {
  health: {
    schema: HealthResponseSchema,
    value: {
      status: 'ok',
      service: 'truffe-pet-health',
      env: 'dev',
      version: '7c00e30',
      time: '2026-11-28T10:00:00Z',
    },
  },
  whoami: {
    schema: WhoAmIResponseSchema,
    value: { sub: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e', groups: ['admin'], tokenUse: 'access' },
  },
  error: { schema: ApiErrorSchema, value: { code: 'NOT_FOUND', message: 'errors.notFound' } },
  runtimeConfig: {
    schema: RuntimeConfigSchema,
    value: {
      env: 'dev',
      region: 'eu-west-1',
      apiBaseUrl: 'https://api.dev.example.org',
      webUrl: 'https://dev.example.org',
      cognito: {
        userPoolId: 'eu-west-1_AbC123xyz',
        userPoolClientId: '1a2b3c4d5e6f7g8h9i0j1k2l3m',
      },
      appVersion: '7c00e30',
    },
  },
  scanCompleted: {
    schema: ScanCompletedDetailSchema,
    value: {
      env: 'dev',
      bucket: 'truffe-pet-health-dev-documents-000000000000',
      key: 'uploads/a/b.pdf',
      status: 'clean',
      engine: 'clamav-1.4.3',
      dbVersion: 'daily-27480',
      scannedAt: '2026-11-28T10:00:05Z',
    },
  },
} as const;

describe('contract schemas (cross-schema)', () => {
  it.each(Object.entries(samples))(
    '[PLT-04] [PLT-05] [PFR-021] %s accepts its example and rejects an extra key',
    (_name, { schema, value }) => {
      expect(schema.safeParse(value).success).toBe(true);
      expect(schema.safeParse({ ...value, clientSecret: 's3cr3t' }).success).toBe(false);
    },
  );

  it('[NFR-013] the runtime config never accepts secret-looking keys at any level', () => {
    const { value } = samples.runtimeConfig;
    for (const key of ['clientSecret', 'client_secret', 'secret', 'apiKey', 'password', 'token']) {
      expect(RuntimeConfigSchema.safeParse({ ...value, [key]: 'x' }).success).toBe(false);
      expect(
        RuntimeConfigSchema.safeParse({ ...value, cognito: { ...value.cognito, [key]: 'x' } })
          .success,
      ).toBe(false);
    }
  });

  it('[PFR-012] ScanCompleted accepts both scanned prefixes', () => {
    const { value } = samples.scanCompleted;
    for (const key of ['uploads/x', 'vault/x/y.pdf']) {
      expect(ScanCompletedDetailSchema.safeParse({ ...value, key }).success).toBe(true);
    }
  });

  it.each(['uploads', 'vault', '/uploads/a', 'Uploads/a', '../uploads/a', 'x/vault/a', ''])(
    '[PFR-012] [NFR-012] ScanCompleted rejects key %j outside uploads/ and vault/',
    (key) => {
      expect(
        ScanCompletedDetailSchema.safeParse({ ...samples.scanCompleted.value, key }).success,
      ).toBe(false);
    },
  );

  it.each([
    'truffe-pet-health-dev-documents-0000000000000',
    'truffe-pet-health-dev-documents-00000000000',
    'truffe-pet-health-dev-documents-000000000000-extra',
    'prefix-truffe-pet-health-dev-documents-000000000000',
    'truffe-pet-health-dev-documents-',
    'Truffe-Pet-Health-dev-documents-000000000000',
  ])('[PFR-012] [NFR-012] ScanCompleted rejects foreign bucket %j', (bucket) => {
    expect(
      ScanCompletedDetailSchema.safeParse({ ...samples.scanCompleted.value, bucket }).success,
    ).toBe(false);
  });

  it('[PFR-012] ScanCompleted rejects an empty-string signature on clean but accepts none', () => {
    const { value } = samples.scanCompleted;
    expect(ScanCompletedDetailSchema.safeParse({ ...value, signature: '' }).success).toBe(false);
    expect(ScanCompletedDetailSchema.safeParse(value).success).toBe(true);
  });
});
