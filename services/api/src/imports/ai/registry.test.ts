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
    expect(getExtractor('fake', { ENV_NAME: 'dev' })).toBeInstanceOf(FakePageExtractor);
  });
  it('[NFR-016] refuses fake when ENV_NAME is prod', () => {
    registerExtractors();
    expect(() => getExtractor('fake', { ENV_NAME: 'prod' })).toThrow(/prod/);
  });
  it('refuses a processor that is not registered', () => {
    registerExtractors();
    expect(() => getExtractor('amazon-bedrock', { ENV_NAME: 'dev' })).toThrow(/No extractor/);
  });
});
