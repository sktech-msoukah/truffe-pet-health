/**
 * Ground truth of the synthetic benchmark set (011 T040) [NFR-026]. Derived from the same specs as the rendered documents.
 *
 *   npx tsx tools/ai-benchmark/make-truth.ts [--out .tmp/benchmark-set]
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { GroundTruthSchema, type GroundTruth } from './score.ts';
import { buildSpecs, type DocSpec } from './set-spec.ts';

export function buildTruth(specs: readonly DocSpec[] = buildSpecs()): GroundTruth {
  return GroundTruthSchema.parse({
    version: 1,
    documents: specs.map((s) => ({
      file: s.file,
      language: s.language,
      tags: s.tags,
      ...(s.ownerStrings.length > 0 ? { ownerStrings: s.ownerStrings } : {}),
      records: s.records,
    })),
  });
}

export async function writeTruth(outDir: string, specs?: readonly DocSpec[]): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const path = join(outDir, 'ground-truth.json');
  await writeFile(path, `${JSON.stringify(buildTruth(specs), null, 2)}\n`, 'utf8');
  return path;
}

export const outDirFromArgs = (argv: readonly string[]): string => {
  const i = argv.indexOf('--out');
  return resolve(
    i >= 0 && argv[i + 1] !== undefined ? (argv[i + 1] as string) : '.tmp/benchmark-set',
  );
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void writeTruth(outDirFromArgs(process.argv.slice(2))).then((path) => {
    console.log('ground truth written: ' + path);
  });
}
