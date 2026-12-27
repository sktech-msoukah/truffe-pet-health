import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseExtractorMode, resetModeCache, resolveProcessor } from './mode.ts';

const NOW = Date.parse('2026-12-26T10:00:00Z');
beforeEach(() => resetModeCache());

describe('[NFR-017] extractor mode', () => {
  it('opens Bedrock for a future window of at most 2 h', () => {
    expect(parseExtractorMode('bedrock-until:2026-12-26T11:00:00Z', NOW)).toBe('amazon-bedrock');
    expect(parseExtractorMode('bedrock-until:2026-12-26T12:00:00Z', NOW)).toBe('amazon-bedrock');
  });
  it('a window in the past, beyond 2 h, malformed or another value means fake', () => {
    for (const raw of [
      'bedrock-until:2026-12-26T09:00:00Z',
      'bedrock-until:2026-12-26T12:00:01Z',
      'bedrock-until:soon',
      'bedrock-until:',
      'bedrock',
      'fake',
      undefined,
    ])
      expect(parseExtractorMode(raw, NOW)).toBe('fake');
  });
  it('prod is always amazon-bedrock and never reads the parameter', async () => {
    const readParameter = vi.fn();
    expect(await resolveProcessor({ env: 'prod', readParameter, now: () => NOW })).toBe(
      'amazon-bedrock',
    );
    expect(readParameter).not.toHaveBeenCalled();
  });
  it('[SEC-007-02] ENV_NAME cannot override APP_ENV: prod stays pinned to amazon-bedrock', async () => {
    const readParameter = vi.fn();
    const saved = { app: process.env.APP_ENV, name: process.env.ENV_NAME };
    process.env.APP_ENV = 'prod';
    process.env.ENV_NAME = 'dev';
    try {
      resetModeCache();
      expect(await resolveProcessor({ readParameter, now: () => NOW })).toBe('amazon-bedrock');
      expect(readParameter).not.toHaveBeenCalled();
    } finally {
      if (saved.app === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = saved.app;
      if (saved.name === undefined) delete process.env.ENV_NAME;
      else process.env.ENV_NAME = saved.name;
    }
  });
  it('dev reads the parameter, caches 30 s, and falls back to fake on error', async () => {
    const readParameter = vi.fn().mockResolvedValue('bedrock-until:2026-12-26T11:00:00Z');
    const deps = { env: 'dev', parameterName: '/p', readParameter };
    expect(await resolveProcessor({ ...deps, now: () => NOW })).toBe('amazon-bedrock');
    expect(await resolveProcessor({ ...deps, now: () => NOW + 29_000 })).toBe('amazon-bedrock');
    expect(readParameter).toHaveBeenCalledTimes(1);
    readParameter.mockRejectedValue(new Error('denied'));
    expect(await resolveProcessor({ ...deps, now: () => NOW + 31_000 })).toBe('fake');
    expect(readParameter).toHaveBeenCalledTimes(2);
  });
  it('dev without a parameter name is fake', async () => {
    expect(await resolveProcessor({ env: 'dev', parameterName: '', now: () => NOW })).toBe('fake');
  });
});
