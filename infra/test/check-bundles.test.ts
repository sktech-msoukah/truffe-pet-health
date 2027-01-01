// [NFR-032] [NFR-012] T023: unit tests of the bundle import check (marker map, doc-processor asset completeness).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// @ts-expect-error plain .mjs script without types
import * as checkBundles from '../scripts/check-bundles.mjs';
import { afterAll, describe, expect, it } from 'vitest';

interface CheckBundles {
  REQUIRED_MARKERS: Record<string, string[]>;
  missingMarkers: (functionName: string | undefined, source: string) => string[];
  docProcessorAssetProblems: (dir: string, source: string) => string[];
}
const {
  REQUIRED_MARKERS: markers,
  missingMarkers,
  docProcessorAssetProblems,
} = checkBundles as unknown as CheckBundles;

describe('check-bundles REQUIRED_MARKERS (006)', () => {
  it('asserts the documents and contacts hook registrations and the purge unit', () => {
    expect(markers['-api-documents']).toEqual(['documents.hooks-registered']);
    expect(markers['-api-contacts']).toEqual(['contacts.hooks-registered']);
    expect(markers['-pet-purge-worker']).toEqual([
      'documents.pet-purge-unit',
      'travel.pet-purge-unit',
    ]);
  });

  it('asserts the 010 travel routes, the reevaluator and the travel rule evaluator markers (T031)', () => {
    expect(markers['-api-travel']).toEqual(['travel.routes-registered']);
    expect(markers['-trip-reevaluator']).toEqual([
      'travel.reevaluator-registered',
      'rules-engine.evaluate-travel',
    ]);
    expect(missingMarkers('truffe-pet-health-dev-trip-reevaluator', 'x')).toEqual([
      'travel.reevaluator-registered',
      'rules-engine.evaluate-travel',
    ]);
    expect(
      missingMarkers('truffe-pet-health-dev-pet-purge-worker', "'documents.pet-purge-unit'"),
    ).toEqual(['travel.pet-purge-unit']);
  });

  it('asserts the 009 rules registrations and the rabies evaluator marker (T036)', () => {
    expect(markers['-api-rules']).toEqual(['rules.routes-registered']);
    expect(markers['-rules-staleness-job']).toEqual(['rules.staleness-registered']);
    expect(markers['-api-records']).toContain('rules-engine.evaluate-rabies');
    expect(markers['-api-reminders']).toEqual(['rules-engine.evaluate-rabies']);
  });

  it('keeps the 003/004/005 markers', () => {
    expect(markers['-api-records']).toContain('records.hooks-registered');
    expect(markers['-api-account']).toEqual(['reminders.preferences-listener']);
    expect(markers['-notification-sweep']).toEqual(['notifications.dose-chain-hook']);
  });

  it('reports a missing marker and accepts a present one', () => {
    const fn = 'truffe-pet-health-dev-api-documents';
    expect(missingMarkers(fn, 'x = 1')).toEqual(['documents.hooks-registered']);
    expect(missingMarkers(fn, "return 'documents.hooks-registered'")).toEqual([]);
    expect(missingMarkers('truffe-pet-health-dev-cognito-pre-auth', 'x')).toEqual([]);
  });
});

describe('check-bundles REQUIRED_MARKERS (007 R-12)', () => {
  it('asserts the imports route, extractor and doc-processor branch registrations', () => {
    expect(markers['-api-imports']).toEqual(['imports.routes-registered']);
    expect(markers['-import-worker']).toContain('imports.extractors-registered');
    expect(markers['-doc-processor']).toEqual(['doc-processor.branches-registered']);
  });

  it('requires the 12 static fixtures in the import-worker bundle', () => {
    const fn = 'truffe-pet-health-dev-import-worker';
    const missing = missingMarkers(fn, "'imports.extractors-registered'");
    expect(missing).toHaveLength(12);
    expect(missing).toContain('owner-page.png');
  });
});

describe('check-bundles doc-processor asset (006 R-5)', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  const build = (files: string[]): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cb-'));
    dirs.push(dir);
    for (const f of files) {
      if (f.endsWith('/')) {
        mkdirSync(path.join(dir, f), { recursive: true });
        continue;
      }
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), 'x');
    }
    return dir;
  };

  const COMPLETE = [
    'node_modules/pdfjs-dist/legacy/build/pdf.mjs',
    'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    'node_modules/pdfjs-dist/standard_fonts/',
    'node_modules/@napi-rs/canvas-linux-arm64-gnu/skia.linux-arm64-gnu.node',
  ];
  const SOURCE = 'import("pdfjs-dist/legacy/build/pdf.mjs");import("@napi-rs/canvas");const x = 1;';

  it('passes a complete asset with external pdf.js and canvas', () => {
    expect(docProcessorAssetProblems(build(COMPLETE), SOURCE)).toEqual([]);
  });

  it('fails when a file is missing (worker, fonts, arm64 addon)', () => {
    for (const drop of [
      'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
      'node_modules/pdfjs-dist/standard_fonts/',
      'node_modules/@napi-rs/canvas-linux-arm64-gnu/skia.linux-arm64-gnu.node',
    ]) {
      const problems: string[] = docProcessorAssetProblems(
        build(COMPLETE.filter((f) => f !== drop)),
        SOURCE,
      );
      expect(problems.length).toBeGreaterThan(0);
    }
  });

  it('fails when pdf.js or the canvas package is inlined', () => {
    const dir = build(COMPLETE);
    const inlined = `${SOURCE} var GlobalWorkerOptions = {};`;
    expect(docProcessorAssetProblems(dir, inlined).join('\n')).toMatch(
      /inlines "GlobalWorkerOptions"/,
    );
    const canvasInlined = `${SOURCE} require("@napi-rs/canvas-linux-arm64-gnu");`;
    expect(docProcessorAssetProblems(dir, canvasInlined).join('\n')).toMatch(
      /inlines "@napi-rs\/canvas-linux-arm64-gnu"/,
    );
  });

  it('fails when the bundle does not import the externals', () => {
    expect(docProcessorAssetProblems(build(COMPLETE), 'const x = 1;').length).toBe(2);
  });
});

// [NFR-001] [CL-25] T024: per-function size budgets in MiB (1 MiB = 1,048,576 bytes).
describe('check-bundles size budgets (011 T024, CL-25)', () => {
  const MIB = 1_048_576;
  const api = 'truffe-pet-health-dev-api-pets';
  const { sizeBudgetBytes, sizeProblem } = checkBundles as unknown as {
    sizeBudgetBytes: (fn: string | undefined) => number | undefined;
    sizeProblem: (fn: string | undefined, bytes: number) => string | undefined;
  };

  it('budgets every API bundle at 1.0 MiB, with the documented exceptions', () => {
    expect(sizeBudgetBytes(api)).toBe(MIB);
    expect(sizeBudgetBytes('truffe-pet-health-dev-api-reports')).toBe(Math.round(1.5 * MIB));
    expect(sizeBudgetBytes('truffe-pet-health-dev-api-imports')).toBe(Math.round(1.3 * MIB));
    expect(sizeBudgetBytes('truffe-pet-health-dev-api-account')).toBe(Math.round(1.25 * MIB));
    expect(sizeBudgetBytes('truffe-pet-health-dev-account-jobs')).toBe(Math.round(1.25 * MIB));
  });

  it('leaves doc-processor and the non-API workers outside the size budget', () => {
    expect(sizeBudgetBytes('truffe-pet-health-dev-doc-processor')).toBeUndefined();
    expect(sizeBudgetBytes('truffe-pet-health-dev-export-worker')).toBeUndefined();
    expect(sizeBudgetBytes(undefined)).toBeUndefined();
  });

  it('accepts a bundle at its budget and reports one over it', () => {
    expect(sizeProblem(api, MIB)).toBeUndefined();
    expect(sizeProblem(api, MIB + 1)).toMatch(/over its/);
    expect(
      sizeProblem('truffe-pet-health-dev-api-reports', Math.round(1.46 * MIB)),
    ).toBeUndefined();
    expect(sizeProblem('truffe-pet-health-dev-doc-processor', 10 * MIB)).toBeUndefined();
  });
});
