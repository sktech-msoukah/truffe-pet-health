import { createHmac, hkdfSync } from 'node:crypto';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSecretsCache } from '../platform/secrets.ts';
import { signUnsubscribeToken, verifyUnsubscribeToken } from './unsubscribe-token.ts';

const ROOT = 'test-root-key-material';
const ssm = mockClient(SSMClient);

beforeEach(() => {
  vi.stubEnv('APP_ENV', 'dev');
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Name: 'x', Value: ROOT } });
  resetSecretsCache();
});
afterEach(() => vi.unstubAllEnvs());

describe('[FR-103] unsubscribe token (CL-20)', () => {
  it('[FR-103] signs base64url(JSON).base64url(HMAC) with the HKDF subkey `unsubscribe`', async () => {
    const token = await signUnsubscribeToken('sub-1', new Date('2027-01-01T00:00:00Z'));
    const [payload, sig] = token.split('.') as [string, string];
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({
      v: 1,
      sub: 'sub-1',
      p: 'reminders',
      iat: 1798761600,
    });
    const key = Buffer.from(
      hkdfSync('sha256', Buffer.from(ROOT), Buffer.alloc(0), 'unsubscribe', 32),
    );
    expect(sig).toBe(createHmac('sha256', key).update(payload).digest('base64url'));
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });

  it('[FR-103] round-trips the claims and has no expiry', async () => {
    const token = await signUnsubscribeToken('sub-1', new Date('2020-01-01T00:00:00Z'));
    await expect(verifyUnsubscribeToken(token)).resolves.toEqual({ sub: 'sub-1', iat: 1577836800 });
  });

  it('[FR-103] rejects a tampered payload or signature', async () => {
    const token = await signUnsubscribeToken('sub-1');
    const [payload, sig] = token.split('.') as [string, string];
    const other = (await signUnsubscribeToken('sub-2')).split('.')[0]!;
    await expect(verifyUnsubscribeToken(`${other}.${sig}`)).resolves.toBeUndefined();
    await expect(
      verifyUnsubscribeToken(`${payload}.${sig.slice(0, -2)}AA`),
    ).resolves.toBeUndefined();
  });

  it('[FR-103] rejects a token signed with another root key (rotation)', async () => {
    const token = await signUnsubscribeToken('sub-1');
    ssm.reset();
    ssm.on(GetParameterCommand).resolves({ Parameter: { Name: 'x', Value: 'rotated' } });
    resetSecretsCache();
    await expect(verifyUnsubscribeToken(token)).resolves.toBeUndefined();
  });

  it.each(['', 'abc', 'a.b.c', 'a+b.c/d', '.', `${'a'.repeat(2000)}.x`])(
    '[FR-103] rejects malformed token %#',
    async (bad) => {
      await expect(verifyUnsubscribeToken(bad)).resolves.toBeUndefined();
    },
  );

  it('[FR-103] rejects a correctly signed payload with the wrong shape', async () => {
    const { unsubscribeHmac } = await import('../platform/secrets.ts');
    const forge = async (obj: unknown): Promise<string> => {
      const payload = Buffer.from(JSON.stringify(obj)).toString('base64url');
      return `${payload}.${(await unsubscribeHmac(payload)).toString('base64url')}`;
    };
    await expect(
      verifyUnsubscribeToken(await forge({ v: 2, sub: 's', p: 'reminders', iat: 1 })),
    ).resolves.toBeUndefined();
    await expect(
      verifyUnsubscribeToken(await forge({ v: 1, sub: 's', p: 'other', iat: 1 })),
    ).resolves.toBeUndefined();
    await expect(
      verifyUnsubscribeToken(await forge({ v: 1, sub: '', p: 'reminders', iat: 1 })),
    ).resolves.toBeUndefined();
    await expect(
      verifyUnsubscribeToken(await forge({ v: 1, sub: 's', p: 'reminders' })),
    ).resolves.toBeUndefined();
    await expect(verifyUnsubscribeToken(await forge('not-an-object'))).resolves.toBeUndefined();
  });
});
