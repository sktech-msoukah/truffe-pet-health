import { createHmac, hkdfSync } from 'node:crypto';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSecretsCache } from '../platform/secrets.ts';
import { buildEvidenceItem, deletionPseudoId, evidenceKey } from './evidence.ts';

const ROOT = 'test-root-key-material';
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const ssm = mockClient(SSMClient);

beforeEach(() => {
  vi.stubEnv('APP_ENV', 'dev');
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Name: 'x', Value: ROOT } });
  resetSecretsCache();
});

describe('deletion evidence', () => {
  it('[FR-027] the pseudonym is the HMAC of the sub with the HKDF subkey deletion-evidence', async () => {
    const key = Buffer.from(
      hkdfSync('sha256', Buffer.from(ROOT), Buffer.alloc(0), 'deletion-evidence', 32),
    );
    expect(await deletionPseudoId(SUB)).toBe(createHmac('sha256', key).update(SUB).digest('hex'));
  });

  it('[FR-027] a different sub gives a different pseudonym', async () => {
    const other = '0b5e0c1d-6c1b-4d3e-9f7a-2b1c3d4e5f60';
    expect(await deletionPseudoId(other)).not.toBe(await deletionPseudoId(SUB));
  });

  it('[FR-024] the requested item carries pendingSub, PURGEPENDING and a 3-year TTL, and no email', async () => {
    const requestedAt = new Date('2026-12-22T10:00:00.000Z');
    const item = await buildEvidenceItem({
      sub: SUB,
      trigger: 'inactivity',
      deletionId: '01JFA2B3C4D5E6F7G8H9J0K1L2',
      requestedAt,
    });
    const hmac = await deletionPseudoId(SUB);
    expect(item).toMatchObject({
      ...evidenceKey(hmac),
      PK: `DELETION#${hmac}`,
      SK: 'EVIDENCE',
      entityType: 'DeletionEvidence',
      requestedAt: '2026-12-22T10:00:00.000Z',
      trigger: 'inactivity',
      deletionId: '01JFA2B3C4D5E6F7G8H9J0K1L2',
      pendingSub: SUB,
      GSI2PK: 'PURGEPENDING',
      GSI2SK: `2026-12-22T10:00:00.000Z#${hmac}`,
      expiresAt: Math.floor(requestedAt.getTime() / 1000) + 3 * 365 * 86_400,
    });
    expect(JSON.stringify(item)).not.toContain('@');
  });
});
