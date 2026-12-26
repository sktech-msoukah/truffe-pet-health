// [NFR-031] CR2-02: the native-module install uses a lockfile subset cut from the root lockfile.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without types
import { lockSubset, verify } from '../scripts/install-native-modules.mjs';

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

// 006 R-05: the doc-processor also needs pdfjs-dist (assets loaded by path) and the arm64 canvas addon.
describe('install-native-modules, 006 PDF rendering modules', () => {
  const lib = (l: Lock, n: string[]): Lock => (lockSubset as (l: Lock, n: string[]) => Lock)(l, n);
  it('cuts a subset with pdfjs-dist, @napi-rs/canvas and its linux arm64 gnu binary package, same versions and integrity', () => {
    const subset = lib(root, ['sharp', 'pdfjs-dist', '@napi-rs/canvas']);
    const keys = Object.keys(subset.packages).filter((k) => k !== '');
    expect(keys).toContain('node_modules/pdfjs-dist');
    expect(keys).toContain('node_modules/@napi-rs/canvas');
    expect(keys).toContain('node_modules/@napi-rs/canvas-linux-arm64-gnu');
    for (const k of keys) {
      expect(subset.packages[k]!.version).toBe(root.packages[k]!.version);
      expect(subset.packages[k]!.integrity).toBe(root.packages[k]!.integrity);
    }
  });

  const dirs: string[] = [];
  const build = (files: string[]): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nm-'));
    dirs.push(dir);
    for (const f of files) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), 'x');
    }
    return dir;
  };
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  const verifyFn = verify as (dir: string, names: string[]) => string[];
  const GOOD = [
    '@napi-rs/canvas-linux-arm64-gnu/skia.linux-arm64-gnu.node',
    'pdfjs-dist/legacy/build/pdf.mjs',
    'pdfjs-dist/legacy/build/pdf.worker.mjs',
    'pdfjs-dist/standard_fonts/FoxitDingbats.pfb',
    'pdfjs-dist/cmaps/78-EUC-H.bcmap',
    'pdfjs-dist/wasm/openjpeg.wasm',
  ];

  it('accepts a complete arm64 install', () => {
    expect(verifyFn(build(GOOD), ['pdfjs-dist', '@napi-rs/canvas'])).toEqual([]);
  });
  it('rejects a missing canvas .node, missing standard_fonts or missing worker', () => {
    expect(verifyFn(build(GOOD.slice(1)), ['@napi-rs/canvas'])).toHaveLength(1);
    expect(
      verifyFn(build(GOOD.filter((f) => !f.includes('standard_fonts'))), ['pdfjs-dist']),
    ).toHaveLength(1);
    expect(
      verifyFn(build(GOOD.filter((f) => !f.includes('pdf.worker'))), ['pdfjs-dist']),
    ).toHaveLength(1);
  });
  it.each([
    'win32-x64-msvc',
    'win32-arm64-msvc',
    'darwin-arm64',
    'darwin-x64',
    'android-arm64',
    'linux-x64-gnu',
    'linux-x64-musl',
    'linux-arm-gnueabihf',
    'linux-riscv64-gnu',
    'linux-arm64-musl',
  ])('rejects the foreign canvas package %s', (suffix) => {
    const dir = build([...GOOD, `@napi-rs/canvas-${suffix}/skia.${suffix}.node`]);
    const problems = verifyFn(dir, ['@napi-rs/canvas']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`@napi-rs/canvas-${suffix}`);
  });
});
