import { createHmac, hkdfSync } from 'node:crypto';
import { mockClient } from 'aws-sdk-client-mock';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { getDocClient, resetDocClient } from './ddb.js';
import {
  emailHmac,
  hmacKeyParameterName,
  ipPrefix,
  normaliseEmail,
  resetSecretsCache,
  subjectHash,
} from './secrets.js';

const ROOT = 'test-root-key-material';
const sub = (label: string) =>
  Buffer.from(hkdfSync('sha256', Buffer.from(ROOT), Buffer.alloc(0), label, 32));
const ssm = mockClient(SSMClient);

beforeEach(() => {
  vi.stubEnv('APP_ENV', 'dev');
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Name: 'x', Value: ROOT } });
  resetSecretsCache();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('[FR-005] normaliseEmail', () => {
  it('[FR-005] trims, lower-cases and NFC-normalises', () => {
    expect(normaliseEmail('  Jo.Doe@Example.COM ')).toBe('jo.doe@example.com');
    expect(normaliseEmail('cafe\u0301@x.fr')).toBe('caf\u00e9@x.fr');
  });
});

describe('[FR-005] [NFR-011] emailHmac / subjectHash', () => {
  it('[FR-005] reads the decrypted SSM parameter of the environment', async () => {
    await emailHmac('a@b.fr');
    expect(hmacKeyParameterName()).toBe('/truffe-pet-health/dev/api/email-hmac-key');
    const input = ssm.commandCalls(GetParameterCommand)[0]?.args[0].input;
    expect(input).toEqual({
      Name: '/truffe-pet-health/dev/api/email-hmac-key',
      WithDecryption: true,
    });
  });

  it('[FR-005] computes hex HMAC-SHA-256 with the email-lookup HKDF subkey over the normalised email', async () => {
    const expected = createHmac('sha256', sub('email-lookup'))
      .update('jo@example.com')
      .digest('hex');
    expect(await emailHmac(' Jo@Example.com ')).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });

  it('[NFR-011] uses distinct subkeys: subjectHash differs from emailHmac for the same input', async () => {
    const expected = createHmac('sha256', sub('rate-subject'))
      .update('ip:1.2.3.0/24')
      .digest('hex');
    expect(await subjectHash('ip', '1.2.3.0/24')).toBe(expected);
    expect(await subjectHash('email', 'x')).not.toBe(await emailHmac('x'));
    expect(await subjectHash('ip', 'x')).not.toBe(await subjectHash('email', 'x'));
  });

  it('[NFR-011] caches the key for 5 minutes then reloads', async () => {
    vi.useFakeTimers();
    await emailHmac('a@b.fr');
    await subjectHash('ip', 'x');
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(1);
    vi.advanceTimersByTime(301_000);
    await emailHmac('a@b.fr');
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(2);
  });

  it('[NFR-011] does not cache a failed load', async () => {
    ssm.reset();
    ssm
      .on(GetParameterCommand)
      .rejectsOnce(new Error('throttled'))
      .resolves({ Parameter: { Value: ROOT } });
    await expect(emailHmac('a@b.fr')).rejects.toThrow();
    await expect(emailHmac('a@b.fr')).resolves.toMatch(/^[0-9a-f]{64}$/);
  });

  it('[NFR-011] fails when APP_ENV is missing', () => {
    vi.stubEnv('APP_ENV', '');
    expect(() => hmacKeyParameterName()).toThrow(/APP_ENV/);
  });
});

describe('[FR-008] [NFR-013] ipPrefix', () => {
  it.each([
    ['203.0.113.77', '203.0.113.0/24'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::ffff:198.51.100.9', '198.51.100.0/24'],
    ['not-an-ip', 'unknown'],
  ])('[FR-008] %s -> %s', (ip, expected) => {
    expect(ipPrefix(ip)).toBe(expected);
  });
});

describe('[NFR-011] DocumentClient singleton', () => {
  it('[NFR-011] returns one DocumentClient that removes undefined values', () => {
    resetDocClient();
    const client = getDocClient();
    expect(client).toBeInstanceOf(DynamoDBDocumentClient);
    expect(getDocClient()).toBe(client);
    expect(client.config.translateConfig?.marshallOptions?.removeUndefinedValues).toBe(true);
  });
});
