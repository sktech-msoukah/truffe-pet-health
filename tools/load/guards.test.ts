import { describe, expect, it } from 'vitest';

import {
  DEV_TABLE,
  GuardError,
  MAX_CONCURRENCY,
  MAX_TOTAL_SECONDS,
  assertDevTarget,
  parseOptions,
  type TargetInfo,
} from './guards.ts';

describe('parseOptions', () => {
  it('refuses without --env dev', () => {
    expect(() => parseOptions({})).toThrow(GuardError);
    expect(() => parseOptions({ env: 'prod' })).toThrow(/--env dev/);
  });
  it('applies the CL-22 defaults', () => {
    const o = parseOptions({ env: 'dev' });
    expect(o).toMatchObject({
      rate: 4,
      durationSec: 600,
      warmupSec: 120,
      concurrency: 4,
      imports: 3,
      uploads: 20,
      dryRun: false,
      allowSignup: false,
    });
  });
  it('enforces the hard caps', () => {
    expect(() => parseOptions({ env: 'dev', concurrency: String(MAX_CONCURRENCY + 1) })).toThrow();
    expect(() => parseOptions({ env: 'dev', concurrency: '0' })).toThrow();
    expect(() => parseOptions({ env: 'dev', rate: '6' })).toThrow();
    expect(() => parseOptions({ env: 'dev', duration: String(MAX_TOTAL_SECONDS) })).toThrow();
    expect(() => parseOptions({ env: 'dev', duration: '10', warmup: '0' })).not.toThrow();
    expect(() => parseOptions({ env: 'dev', 'timeout-ms': '60000' })).toThrow();
    expect(() => parseOptions({ env: 'dev', imports: '4' })).toThrow();
    expect(() => parseOptions({ env: 'dev', uploads: '21' })).toThrow();
    expect(() => parseOptions({ env: 'dev', 'write-share': '0.9' })).toThrow();
    expect(() => parseOptions({ env: 'dev', rate: 'abc' })).toThrow(/number/);
  });
  it('keeps the output inside the repository', () => {
    expect(() => parseOptions({ env: 'dev', out: '../x' })).toThrow();
    expect(() => parseOptions({ env: 'dev', out: 'C:/x' })).toThrow();
    expect(parseOptions({ env: 'dev', out: '.tmp/other' }).outDir).toBe('.tmp/other');
  });
});

describe('assertDevTarget', () => {
  const ok: TargetInfo = {
    apiUrl: 'https://abc123.execute-api.eu-west-1.amazonaws.com',
    region: 'eu-west-1',
    configEnv: 'dev',
    configApiBaseUrl: 'https://abc123.execute-api.eu-west-1.amazonaws.com/',
    tableName: DEV_TABLE,
  };
  it('accepts the dev stack', () => {
    expect(() => assertDevTarget(ok)).not.toThrow();
  });
  it.each([
    ['region', { region: 'us-east-1' }],
    ['http', { apiUrl: 'http://abc123.execute-api.eu-west-1.amazonaws.com' }],
    [
      'other host',
      { apiUrl: 'https://api.example.com', configApiBaseUrl: 'https://api.example.com' },
    ],
    ['prod table', { tableName: 'truffe-pet-health-prod-main' }],
    ['config env', { configEnv: 'prod' }],
    ['missing config env', { configEnv: undefined }],
    [
      'api not advertised by config',
      { configApiBaseUrl: 'https://zzz999.execute-api.eu-west-1.amazonaws.com' },
    ],
    ['no advertised api', { configApiBaseUrl: undefined }],
  ])('refuses: %s', (_n, over) => {
    expect(() => assertDevTarget({ ...ok, ...over })).toThrow(GuardError);
  });
});
