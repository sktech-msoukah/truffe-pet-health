import type * as Secrets from './secrets.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hmac = vi.hoisted(() =>
  vi.fn((kind: string, value: string) => Promise.resolve(`${kind}|${value}`)),
);
const setDefaults = vi.hoisted(() => vi.fn());

vi.mock('./secrets.ts', async (orig) => ({
  ...(await orig<typeof Secrets>()),
  subjectHash: hmac,
}));
vi.mock('./middleware/rate-limit.ts', () => ({ setDefaultRateLimitDeps: setDefaults }));

import { initRateLimitDeps, rateLimitSubjectHash } from './rate-limit-deps.ts';

beforeEach(() => {
  vi.stubEnv('MAIN_TABLE_NAME', 'main-table');
});

describe('rate-limit deps bridge', () => {
  it('[NFR-011] normalises each subject kind before hashing with the rate-subject subkey', async () => {
    await expect(rateLimitSubjectHash('ip', '203.0.113.77')).resolves.toBe(
      'rate-subject|203.0.113.0/24',
    );
    await expect(rateLimitSubjectHash('email', '  Foo@Example.COM ')).resolves.toBe(
      'rate-subject|foo@example.com',
    );
    await expect(rateLimitSubjectHash('sub', 'abc')).resolves.toBe('rate-subject|abc');
  });

  it('[NFR-011] initRateLimitDeps is idempotent and wires client, table and hash', () => {
    initRateLimitDeps();
    initRateLimitDeps();
    expect(setDefaults).toHaveBeenCalledTimes(1);
    const factory = setDefaults.mock.calls[0]?.[0] as () => {
      tableName: string;
      subjectHash: unknown;
    };
    const deps = factory();
    expect(deps.tableName).toBe('main-table');
    expect(deps.subjectHash).toBe(rateLimitSubjectHash);
  });
});
