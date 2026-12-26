import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
  SCAN_STATUSES,
  SCAN_TAG,
  SCANNED_PREFIXES,
  ScanCompletedDetailSchema,
  ScanCompletedEventSchema,
  ScanStatus,
  ENCRYPTED_PDF_SIGNATURE,
  ENCRYPTED_SIGNATURE_PREFIX,
  isEncryptedSignature,
  scanRejectionKind,
} from './scan-completed.ts';
import * as shared from '../index.ts';

interface JsonObjectSchema {
  required: string[];
  additionalProperties: boolean;
  properties: Record<string, { enum?: string[]; pattern?: string; maxLength?: number }>;
}

const contract = JSON.parse(
  readFileSync(
    new URL(
      '../../../../specs/000-platform-foundation/contracts/events/scan-completed.schema.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as JsonObjectSchema;

// Example of data-model.md §3.
const example = {
  source: 'truffe.av',
  'detail-type': 'ScanCompleted',
  detail: {
    env: 'dev',
    bucket: 'truffe-pet-health-dev-documents-000000000000',
    key: 'uploads/selftest/01JDZ0000000000000000000AA/eicar.txt',
    versionId: '3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY',
    status: 'infected',
    signature: 'Eicar-Test-Signature',
    engine: 'clamav-1.4.3',
    dbVersion: 'daily-27480',
    scannedAt: '2026-11-28T10:00:05Z',
  },
};
const detail = example.detail;
const cleanDetail: Record<string, unknown> = { ...detail, status: 'clean' };
delete cleanDetail.signature;

describe('ScanCompleted constants', () => {
  it('[PLT-05] [PFR-012] fixes the event source and detail-type', () => {
    expect(AV_EVENT_SOURCE).toBe('truffe.av');
    expect(SCAN_COMPLETED_DETAIL_TYPE).toBe('ScanCompleted');
  });

  it('[PLT-05] [PFR-021] defines the scan tags and statuses of data-model §2.1', () => {
    expect(SCAN_TAG).toEqual({ STATUS: 'scan-status', ENGINE: 'scan-engine', DB: 'scan-db' });
    expect(ScanStatus).toEqual({ CLEAN: 'clean', INFECTED: 'infected', ERROR: 'error' });
    expect(SCANNED_PREFIXES).toEqual(['uploads/', 'vault/']);
  });
});

describe('ScanCompletedDetailSchema', () => {
  it('[PLT-05] [PFR-012] accepts the data-model example (infected), error and clean details', () => {
    expect(ScanCompletedEventSchema.parse(example)).toEqual(example);
    expect(ScanCompletedDetailSchema.parse(cleanDetail)).toEqual(cleanDetail);
    const vaultError = {
      ...detail,
      env: 'prod',
      bucket: 'truffe-pet-health-prod-documents-123456789012',
      key: 'vault/u/abc/file.pdf',
      status: 'error',
      signature: 'Heuristics.Limits.Exceeded.MaxFileSize',
    };
    expect(ScanCompletedDetailSchema.parse(vaultError)).toEqual(vaultError);
    const noVersion = { ...cleanDetail };
    delete noVersion.versionId;
    expect(ScanCompletedDetailSchema.parse(noVersion)).toEqual(noVersion);
  });

  it('[PLT-05] [PFR-012] rejects a signature on a clean detail', () => {
    const result = ScanCompletedDetailSchema.safeParse({
      ...cleanDetail,
      signature: 'Eicar-Test-Signature',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['signature']);
  });

  it('[PLT-05] [PFR-012] rejects extra keys (.strict())', () => {
    expect(ScanCompletedDetailSchema.safeParse({ ...detail, userSub: 'abc' }).success).toBe(false);
  });

  it.each([
    ['env', 'staging'],
    ['bucket', 'someone-else-documents-000000000000'],
    ['bucket', 'truffe-pet-health-dev-av-definitions-000000000000'],
    ['bucket', 'truffe-pet-health-dev-documents-123'],
    ['key', 'renditions/a.pdf'],
    ['key', 'selftest/uploads/a.txt'],
    ['key', `uploads/${'a'.repeat(1024)}`],
    ['versionId', 'v'.repeat(1025)],
    ['status', 'pending'],
    ['signature', 's'.repeat(257)],
    ['engine', 'sophos-1.0'],
    ['dbVersion', 'daily-abc'],
    ['scannedAt', '28/11/2026'],
  ])('[PLT-05] [PFR-012] rejects an invalid %s (%s)', (field, value) => {
    expect(ScanCompletedDetailSchema.safeParse({ ...detail, [field]: value }).success).toBe(false);
  });

  it('[PFR-012] rejects a bucket of the other env (CF-1)', () => {
    const result = ScanCompletedDetailSchema.safeParse({
      ...detail,
      bucket: 'truffe-pet-health-prod-documents-000000000000',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['bucket']);
  });

  it.each(contract.required)('[PFR-012] requires %s', (field) => {
    const sample: Record<string, unknown> = { ...detail };
    delete sample[field];
    expect(ScanCompletedDetailSchema.safeParse(sample).success).toBe(false);
  });

  it('[PFR-012] rejects a foreign source or detail-type on the event', () => {
    expect(ScanCompletedEventSchema.safeParse({ ...example, source: 'truffe.other' }).success).toBe(
      false,
    );
    expect(ScanCompletedEventSchema.safeParse({ ...example, 'detail-type': 'Other' }).success).toBe(
      false,
    );
  });

  it('[PFR-012] [PFR-021] mirrors contracts/events/scan-completed.schema.json (required, enums, patterns)', () => {
    const zod = z.toJSONSchema(ScanCompletedDetailSchema) as unknown as JsonObjectSchema;
    expect([...zod.required].sort()).toEqual([...contract.required].sort());
    expect(Object.keys(zod.properties).sort()).toEqual(Object.keys(contract.properties).sort());
    expect(zod.additionalProperties).toBe(false);
    expect(zod.properties.env?.enum).toEqual(contract.properties.env?.enum);
    expect(zod.properties.status?.enum).toEqual(contract.properties.status?.enum);
    expect([...SCAN_STATUSES]).toEqual(contract.properties.status?.enum);
    for (const key of ['bucket', 'key', 'engine', 'dbVersion']) {
      // RegExp.source escapes '/', so compare normalised sources.
      expect(zod.properties[key]?.pattern).toBe(
        new RegExp(contract.properties[key]?.pattern ?? '').source,
      );
    }
    for (const key of ['key', 'versionId', 'signature']) {
      expect(zod.properties[key]?.maxLength).toBe(contract.properties[key]?.maxLength);
    }
  });

  it('[PFR-021] is exported from the package root', () => {
    expect(shared.ScanCompletedDetailSchema).toBe(ScanCompletedDetailSchema);
    expect(shared.AV_EVENT_SOURCE).toBe(AV_EVENT_SOURCE);
    expect(shared.SCAN_TAG).toBe(SCAN_TAG);
  });
});

describe('[US-042] [FR-119] [PFR-009] scanRejectionKind (R-17)', () => {
  it('exposes the clamd encrypted signature constants', () => {
    expect(ENCRYPTED_SIGNATURE_PREFIX).toBe('Heuristics.Encrypted.');
    expect(ENCRYPTED_PDF_SIGNATURE).toBe('Heuristics.Encrypted.PDF');
  });

  it.each([
    ['infected', 'Heuristics.Encrypted.PDF', 'encrypted_pdf'],
    ['infected', 'Heuristics.Encrypted.Zip', 'encrypted_other'],
    ['infected', 'Heuristics.Encrypted.DOC', 'encrypted_other'],
    ['infected', 'Eicar-Test-Signature', 'infected'],
    ['infected', undefined, 'infected'],
    ['clean', undefined, undefined],
    ['error', 'Heuristics.Encrypted.PDF', 'error'],
    ['error', undefined, 'error'],
  ] as const)('%s + %s -> %s', (status, signature, kind) => {
    expect(scanRejectionKind(status, signature)).toBe(kind);
  });

  it('isEncryptedSignature matches only the Encrypted prefix', () => {
    expect(isEncryptedSignature('Heuristics.Encrypted.Zip')).toBe(true);
    expect(isEncryptedSignature('Heuristics.Limits.Exceeded')).toBe(false);
    expect(isEncryptedSignature()).toBe(false);
  });

  it('is exported through the shared index', () => {
    expect(shared.scanRejectionKind).toBe(scanRejectionKind);
  });
});
