import { describe, expect, it } from 'vitest';
import { ENGINE_MAJOR, ENGINE_VERSION } from './index.ts';

describe('rules-engine', () => {
  it('[FR-152] exposes the engine version and its major number', () => {
    expect(ENGINE_VERSION).toBe('1.1.0');
    expect(ENGINE_MAJOR).toBe(1);
    expect(ENGINE_VERSION.startsWith(`${ENGINE_MAJOR}.`)).toBe(true);
  });
});
