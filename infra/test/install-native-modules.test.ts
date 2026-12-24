// [NFR-031] CR2-02: the native-module install uses a lockfile subset cut from the root lockfile.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without types
import { lockSubset } from '../scripts/install-native-modules.mjs';

interface Lock {
  packages: Record<string, { version: string; integrity?: string }>;
}
const root = JSON.parse(
  readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'),
) as Lock;

describe('install-native-modules lock subset', () => {
  const subset = (lockSubset as (l: Lock, n: string[]) => Lock)(root, ['sharp']);
  it('pins sharp and its dependency closure to the root lockfile versions and integrity', () => {
    const keys = Object.keys(subset.packages).filter((k) => k !== '');
    expect(keys).toContain('node_modules/sharp');
    expect(keys).toContain('node_modules/detect-libc');
    expect(keys).toContain('node_modules/@img/colour');
    expect(keys.some((k) => k.endsWith('node_modules/semver'))).toBe(true);
    for (const k of keys) {
      expect(subset.packages[k]!.version).toBe(root.packages[k]!.version);
      expect(subset.packages[k]!.integrity).toBe(root.packages[k]!.integrity);
    }
    expect(keys.length).toBeLessThan(40);
  });
  it('throws for a module absent from the root lockfile', () => {
    expect(() => (lockSubset as (l: Lock, n: string[]) => Lock)(root, ['nope-xyz'])).toThrow();
  });
});
