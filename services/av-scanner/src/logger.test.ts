import { describe, expect, it } from 'vitest';
import { AvErrorCode, ClamdError, DefinitionsMissingError } from './errors.ts';
import { KEY_HASH_LENGTH, hashKey, logger, objectLogRef } from './logger.ts';

describe('[PLT-05] [PFR-009] log hygiene (no object key in clear)', () => {
  it('[PFR-009] hashes S3 keys into a stable, fixed-length reference', () => {
    const key = 'uploads/0b1c2d3e-sub/photo.jpg';
    expect(hashKey(key)).toHaveLength(KEY_HASH_LENGTH);
    expect(hashKey(key)).toBe(hashKey(key));
    expect(hashKey(key)).not.toBe(hashKey(`${key}x`));
    expect(hashKey(key)).toMatch(/^[0-9a-f]+$/);
  });

  it('[PFR-009] builds a log-safe object reference without the key or version id', () => {
    const ref = objectLogRef({ bucket: 'b', key: 'uploads/sub/x', versionId: 'v1' });
    expect(ref).toEqual({ bucket: 'b', keyHash: hashKey('uploads/sub/x'), hasVersionId: true });
    expect(JSON.stringify(ref)).not.toContain('uploads/sub');
    expect(objectLogRef({ bucket: 'b', key: 'k' }).hasVersionId).toBe(false);
    expect(logger).toBeDefined();
  });

  it('[PFR-009] typed errors carry stable codes and their class name', () => {
    const missing = new DefinitionsMissingError();
    expect(missing.code).toBe(AvErrorCode.DEFINITIONS_MISSING);
    expect(missing.name).toBe('DefinitionsMissingError');
    expect(new ClamdError(AvErrorCode.CLAMD_TIMEOUT, 't').name).toBe('ClamdError');
  });
});
