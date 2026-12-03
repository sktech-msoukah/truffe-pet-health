/**
 * Bundles the AV scanner handlers with the local esbuild (plan D6, PFR-003): no Docker.
 *
 * Used by `npm run build -w services/av-scanner` and by the CDK malware-scan construct
 * (T036), which calls `bundleAvScanner()` at synth time only when
 * `Stack.of(this).bundlingRequired`. The Dockerfile then copies `dist/` into the image.
 *
 * The output is synchronous (`buildSync`) because CDK constructs cannot await.
 */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

/** Root of the `services/av-scanner` package (the Docker build context). */
export const AV_SCANNER_DIR: string = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

/** Default output directory, copied into the image by the Dockerfile. */
export const AV_SCANNER_DIST_DIR: string = path.join(AV_SCANNER_DIR, 'dist');

/**
 * Handlers that run inside the container image (ADR-0009). Each becomes `dist/<name>.mjs`,
 * referenced by the image command as `<name>.handler`.
 * `selftest-handler` is deliberately NOT listed: it is a zip Lambda bundled by
 * `NodejsFunction` (plan D13, T032), never part of the image.
 */
export const IMAGE_HANDLERS = ['scan-handler', 'update-handler'] as const;
export type ImageHandler = (typeof IMAGE_HANDLERS)[number];

/**
 * Handlers of this package excluded from the image bundle (plan D13, T032): the dev-only
 * self-test is a zip Lambda built by the infra `av-selftest` construct (T038) with `NodejsFunction`
 * from `src/selftest-handler.ts`.
 */
export const EXCLUDED_HANDLERS = ['selftest-handler'] as const;

export interface BundleResult {
  /** Absolute output directory. */
  readonly outDir: string;
  /** Absolute paths of the emitted `.mjs` bundles, in `IMAGE_HANDLERS` order. */
  readonly files: readonly string[];
}

// ESM bundles may contain CommonJS dependencies (AWS SDK internals) that call `require`.
const ESM_REQUIRE_SHIM =
  "import { createRequire as __avCreateRequire } from 'node:module';" +
  'const require = __avCreateRequire(import.meta.url);';

/**
 * Bundles every image handler into `outDir` (cleaned first). Everything is bundled,
 * AWS SDK v3 included: the ClamAV base image has no Lambda-provided SDK.
 */
export function bundleAvScanner(outDir: string = AV_SCANNER_DIST_DIR): BundleResult {
  const absOutDir = path.resolve(outDir);
  rmSync(absOutDir, { recursive: true, force: true });

  const entryPoints = IMAGE_HANDLERS.map((name) => ({
    in: path.join(AV_SCANNER_DIR, 'src', `${name}.ts`),
    out: name,
  }));

  const result = buildSync({
    absWorkingDir: AV_SCANNER_DIR,
    entryPoints,
    outdir: absOutDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    splitting: false,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    mainFields: ['module', 'main'],
    conditions: ['import', 'node'],
    minify: true,
    sourcemap: 'external',
    sourcesContent: false,
    legalComments: 'none',
    treeShaking: true,
    banner: { js: ESM_REQUIRE_SHIM },
    logLevel: 'warning',
  });

  if (result.errors.length > 0) {
    throw new Error(`av-scanner bundle failed with ${String(result.errors.length)} error(s)`);
  }

  return {
    outDir: absOutDir,
    files: IMAGE_HANDLERS.map((name) => path.join(absOutDir, `${name}.mjs`)),
  };
}

// CLI: `tsx scripts/bundle.ts [outDir]`.
const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(invokedPath)).href
) {
  const { files } = bundleAvScanner(process.argv[2] ?? AV_SCANNER_DIST_DIR);
  for (const file of files) {
    console.warn(`bundled ${path.relative(AV_SCANNER_DIR, file)}`);
  }
}
