// esbuild metafile bundle report per API function (T023, NFR-001, FU9-07, CL-25).
// Bundles every services/api/src/<context>/handler.ts with the same options as AppFunction (ESM, node22, minify,
// AWS SDK and native modules external), prints the size of index.mjs and the top inputs by bytes, and writes
// .tmp/bundle-report.json (+ one <name>.metafile.json per function). Nothing is deployed and nothing stays running.
//
// Usage: node infra/scripts/bundle-report.mjs [--top N] [--label before|after]
import { mkdirSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(ROOT, 'services', 'api', 'src');
const OUT = path.join(ROOT, '.tmp', 'bundle-report');
const BUDGET_BYTES = 1_000_000; // CL-25 (api-reports: 1_500_000)
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const TOP = Number(opt('--top', '8'));
const LABEL = opt('--label', 'current');

const entries = readdirSync(SRC, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(SRC, d.name, 'handler.ts')))
  .map((d) => ({ name: d.name, file: path.join(SRC, d.name, 'handler.ts') }));

mkdirSync(OUT, { recursive: true });
const rows = [];
for (const { name, file } of entries) {
  const outfile = path.join(OUT, name, 'index.mjs');
  const result = await build({
    entryPoints: [file],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    mainFields: ['module', 'main'],
    minify: true,
    sourcemap: false,
    external: ['@aws-sdk/*', 'pdfkit', 'sharp', 'pdfjs-dist', '@napi-rs/canvas'],
    banner: {
      js: "import { createRequire as __r } from 'node:module';const require = __r(import.meta.url);",
    },
    metafile: true,
    logLevel: 'error',
  });
  writeFileSync(path.join(OUT, `${name}.metafile.json`), JSON.stringify(result.metafile));
  const output = Object.values(result.metafile.outputs)[0];
  const byPackage = new Map();
  for (const [input, info] of Object.entries(output.inputs)) {
    const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input);
    const key = m ? m[1] : input.replace(/^(\.\.\/)+/, '');
    byPackage.set(key, (byPackage.get(key) ?? 0) + info.bytesInOutput);
  }
  const top = [...byPackage].sort((a, b) => b[1] - a[1]).slice(0, TOP);
  const bytes = output.bytes;
  const budget = name === 'reports' ? 1_500_000 : BUDGET_BYTES;
  rows.push({ name, bytes, budget, ok: bytes <= budget, top });
}
rows.sort((a, b) => b.bytes - a.bytes);
for (const r of rows) {
  console.log(
    `${r.ok ? 'OK  ' : 'OVER'} ${r.name.padEnd(14)} ${(r.bytes / 1e6).toFixed(3)} MB (budget ${(r.budget / 1e6).toFixed(1)})`,
  );
  for (const [k, v] of r.top) console.log(`       ${(v / 1e3).toFixed(1).padStart(8)} kB  ${k}`);
}
writeFileSync(
  path.join(ROOT, '.tmp', `bundle-report.${LABEL}.json`),
  JSON.stringify(rows, null, 2),
);
