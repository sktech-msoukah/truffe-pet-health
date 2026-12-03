// Runs the infra test suite in two sequential vitest invocations (PFR-003, spec-review-iter-3 M-major).
//
// `test/docker-free.test.ts` synthesises with esbuild bundling, and `bundleAvScanner()` deletes and
// rebuilds `services/av-scanner/dist`. The other infra files fingerprint that folder in parallel
// (`DockerImageCode.fromImageAsset`), so running both in one parallel pass can make data-stack.test.ts
// fail with ENOENT. Here the parallel suite runs first, excluding that file, and the file runs alone after.
//
// Extra CLI args (for example `--coverage`) are forwarded to BOTH invocations, which a plain
// `vitest run ... && vitest run ...` script would not do.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const DOCKER_FREE = 'test/docker-free.test.ts';
const require = createRequire(import.meta.url);
const vitestEntry = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const extraArgs = process.argv.slice(2);

function runVitest(args) {
  const result = spawnSync(process.execPath, [vitestEntry, 'run', ...args, ...extraArgs], {
    stdio: 'inherit',
    cwd: path.resolve(import.meta.dirname, '..'),
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

const parallelStatus = runVitest(['--exclude', DOCKER_FREE]);
if (parallelStatus !== 0) process.exit(parallelStatus);

const dockerFreeStatus = runVitest([DOCKER_FREE]);
process.exit(dockerFreeStatus);
