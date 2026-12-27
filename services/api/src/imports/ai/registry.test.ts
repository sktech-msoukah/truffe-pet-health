import { afterEach, describe, expect, it } from 'vitest';
import { FakePageExtractor } from './fake.ts';
import {
  EXTRACTORS_REGISTERED_MARKER,
  getExtractor,
  registerExtractors,
  resetExtractorRegistry,
} from './registry.ts';

afterEach(() => resetExtractorRegistry());

describe('[NFR-027] extractor registry', () => {
  it('returns the marker and resolves the fake in dev', () => {
    expect(registerExtractors()).toBe(EXTRACTORS_REGISTERED_MARKER);
    expect(getExtractor('fake', { APP_ENV: 'dev' })).toBeInstanceOf(FakePageExtractor);
  });
  it('[NFR-016] refuses fake when APP_ENV is prod', () => {
    registerExtractors();
    expect(() => getExtractor('fake', { APP_ENV: 'prod' })).toThrow(/prod/);
  });
  it('[NFR-016] [SEC-007-02] ENV_NAME cannot override APP_ENV: prod still refuses fake', () => {
    registerExtractors();
    expect(() => getExtractor('fake', { APP_ENV: 'prod', ENV_NAME: 'dev' })).toThrow(/prod/);
    expect(getExtractor('fake', { APP_ENV: 'dev', ENV_NAME: 'prod' })).toBeInstanceOf(
      FakePageExtractor,
    );
  });
  it('refuses a processor that is not registered', () => {
    registerExtractors();
    expect(() => getExtractor('amazon-bedrock', { APP_ENV: 'dev' })).toThrow(/No extractor/);
  });
});
