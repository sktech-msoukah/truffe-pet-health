import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// [NFR-012] [NFR-031] [NFR-032] T028: no test calls the real Bedrock. A test file that imports
// `@aws-sdk/client-bedrock-runtime` must mock it (aws-sdk-client-mock `mockClient(` or `vi.mock(`).
// Allowed unmocked: tests/acceptance/imports/bedrock.acceptance.test.ts (owner-gated, RUN_BEDROCK) and tools/ai-benchmark/
// (owner-run harness, refuses real mode without --confirm-cost and an open dev window).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SDK = '@aws-sdk/client-bedrock-runtime';
const SKIP_DIRS = new Set([
  'node_modules',
  'cdk.out',
  'dist',
  'build',
  'coverage',
  '.git',
  '.tmp',
  '.claude',
  '.specify',
  'test-results',
  'playwright-report',
]);
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|cts|js|mjs)$/;
const ALLOWED = [
  'tests/acceptance/imports/bedrock.acceptance.test.ts',
  'tests/guards/no-bedrock-in-tests.test.ts',
];
const ALLOWED_PREFIXES = ['tools/ai-benchmark/'];

export function listTestFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) listTestFiles(path.join(dir, entry.name), out);
    } else if (TEST_FILE.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

/** True when the source imports the Bedrock SDK and neither mocks the client nor module. */
export function importsBedrockUnmocked(source: string): boolean {
  if (!source.includes(SDK)) return false;
  const mocked =
    /\bmockClient\s*\(/.test(source) ||
    /\bvi\.mock\s*\(\s*['"]@aws-sdk\/client-bedrock-runtime['"]/.test(source);
  return !mocked;
}

describe('no real Bedrock in tests (T028)', () => {
  it('classifies sources', () => {
    expect(importsBedrockUnmocked(`import { X } from '${SDK}';`)).toBe(true);
    expect(importsBedrockUnmocked(`import { X } from '${SDK}'; mockClient(X);`)).toBe(false);
    expect(importsBedrockUnmocked(`vi.mock('${SDK}'); import '${SDK}';`)).toBe(false);
    expect(importsBedrockUnmocked('import x from "other";')).toBe(false);
  });

  it('scans test files', () => {
    expect(listTestFiles(root).length).toBeGreaterThan(50);
  });

  it('no test file outside the allowed ones imports the Bedrock SDK unmocked', () => {
    const offenders = listTestFiles(root)
      .map((f) => path.relative(root, f).split(path.sep).join('/'))
      .filter((rel) => !ALLOWED.includes(rel) && !ALLOWED_PREFIXES.some((p) => rel.startsWith(p)))
      .filter((rel) => importsBedrockUnmocked(readFileSync(path.join(root, rel), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
