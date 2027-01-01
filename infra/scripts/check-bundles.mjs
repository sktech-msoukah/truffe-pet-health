// Bundle import check (T031, NFR-002, NFR-006, NFR-032; lesson of 003: `__dirname is not defined` at init).
// After `cdk synth`, imports the entry file of every synthesized Node.js Lambda asset in a pure Node ESM
// process, as the Lambda runtime does, and fails on any init-time crash (CJS globals in an ESM bundle,
// a missing dynamic require, a native module that does not load, a top-level throw) or on a hang.
//
// - Catches IMPORT-TIME errors only (module init); it never invokes the handler, so runtime logic bugs
//   are out of scope.
// - Only assets referenced by the current `*.template.json` are checked: stale asset folders left in
//   cdk.out by earlier synths are never visited (run `cdk synth` into a clean cdk.out to also drop
//   stale templates).
// - Assets come from `cdk.out/*.template.json` (AWS::Lambda::Function with an asset path and a nodejs runtime).
// - One child process per bundle (`--child <file>`): a crash or hang is isolated, 60 s each, then killed.
// - The child gets a clean environment: stub region, fake credentials, no instance metadata, and every
//   AWS endpoint redirected to a closed local port, so nothing can reach AWS. Literal function env values
//   from the template are passed, unresolved references become "stub".
// - The handler export is checked after the import (it must be a function).
// - REQUIRED_MARKERS (T043 regression): a bare side-effect import is tree-shaken by esbuild when the package says
//   `sideEffects: false`, so a listener can silently vanish from a bundle while its unit tests stay green. Each marker
//   string is the listener id exported by the listener module; the bundle of the named function must contain it.
//
// Usage: node scripts/check-bundles.mjs [cdkOutDir]   (default: infra/cdk.out)
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TIMEOUT_MS = 60_000;
const CONCURRENCY = 4;
const DEAD_ENDPOINT = 'http://127.0.0.1:9';

// 007 (R-12): the 12 fake-extractor fixtures are imported statically (fixtures-static.ts) so the import-worker bundle
// needs no file access. Each value is the `file` field of one fixture JSON, which esbuild inlines into the bundle.
export const IMPORT_WORKER_FIXTURE_MARKERS = [
  'always-unavailable.png',
  'blurred-page.png',
  'handwritten-date.png',
  'owner-page.png',
  'pages-21.pdf',
  'passport-2-identification.png',
  'passport-legacy-identification.png',
  'passport-legacy-rabies.png',
  'prescription-2p.pdf',
  'prompt-injection.png',
  'rabies-no-valid-until.png',
  'stamped-batch.png',
];

/** Function name suffix -> marker strings that must be present in its bundle (FR-054, FR-098, FR-099, FR-104, 006, 007). */
export const REQUIRED_MARKERS = {
  '-api-account': ['reminders.preferences-listener'],
  '-api-pets': ['reminders.pet-status-listener'],
  // 009 (T036): the rabies evaluator module (packages/rules-engine/src/rabies/evaluate.ts) registers its marker at load.
  '-api-records': ['records.hooks-registered', 'rules-engine.evaluate-rabies'],
  '-api-reminders': ['rules-engine.evaluate-rabies'],
  '-api-documents': ['documents.hooks-registered'],
  '-api-contacts': ['contacts.hooks-registered'],
  '-pet-purge-worker': ['documents.pet-purge-unit', 'travel.pet-purge-unit'],
  '-notification-sweep': ['notifications.dose-chain-hook'],
  // 007 (R-12): returned by registerImportRoutes(), registerExtractors() and registerDocProcessorBranches().
  '-api-imports': ['imports.routes-registered'],
  '-import-worker': ['imports.extractors-registered', ...IMPORT_WORKER_FIXTURE_MARKERS],
  '-doc-processor': ['doc-processor.branches-registered'],
  // 008 (T026): `registerFeedbackRoutes()` runs at module load (explicit registration, feedback/handler.ts).
  '-api-feedback': ['feedback.routes-registered'],
  // 008 (T026): the 2 routes GET and PUT /v1/admin/ai-config share one path literal in the route table
  // (admin/handler.ts AI_CONFIG_PATH); method literals are not checked because minification may quote them differently.
  // 011 (T030): GET /v1/admin/metrics joins the same route table.
  '-api-admin': ['/v1/admin/ai-config', '/v1/admin/metrics'],
  // 011 (T030): `registerReportsRoutes()` and `registerMetricsAggregator()` run at module load.
  '-api-reports': ['reports.routes-registered'],
  '-metrics-aggregator': ['metrics.aggregator-registered'],
  // 009 (T035/T036): explicit registrations returned at module load by registerRulesRoutes() and registerStalenessJob().
  // The 68 bundled reference cases make `-api-rules` ~3.3 MB: check-bundles has no size limit (it only imports the entry).
  '-api-rules': ['rules.routes-registered'],
  '-rules-staleness-job': ['rules.staleness-registered'],
  // 010 (T031): `registerTravelRoutes()` runs at module load (travel/handler.ts); the reevaluator registers at load and
  // its bundle must keep the travel rule evaluator (packages/rules-engine/src/travel/evaluate.ts registers its marker).
  '-api-travel': ['travel.routes-registered'],
  '-trip-reevaluator': ['travel.reevaluator-registered', 'rules-engine.evaluate-travel'],
};

// 006 doc-processor (R-5, plan D5): pdf.js (legacy build, loaded by path) and the arm64 canvas addon are native or
// file-based and must ship as files next to the bundle, never inlined by esbuild.
export const DOC_PROCESSOR_SUFFIX = '-doc-processor';
export const DOC_PROCESSOR_FILES = [
  'node_modules/pdfjs-dist/legacy/build/pdf.mjs',
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
  'node_modules/pdfjs-dist/standard_fonts',
];
export const DOC_PROCESSOR_CANVAS_DIR = 'node_modules/@napi-rs/canvas-linux-arm64-gnu';
// Dynamic-import specifiers that must stay in the bundle (external), and library-internal strings that must not.
export const DOC_PROCESSOR_EXTERNAL_IMPORTS = [
  'pdfjs-dist/legacy/build/pdf.mjs',
  '@napi-rs/canvas',
];
export const DOC_PROCESSOR_INLINED_MARKERS = [
  'GlobalWorkerOptions',
  '@napi-rs/canvas-linux-arm64-gnu',
];

// CL-25 size budgets of the entry file `index.mjs`, in MiB (1 MiB = 1,048,576 bytes; decision 2027-01-01).
// Every API bundle is <= 1.0 MiB; the documented MVP exceptions below are the only larger budgets.
// doc-processor (native image function) is outside the API budget and is not size-checked here.
export const MIB = 1_048_576;
export const DEFAULT_API_BUDGET_MIB = 1.0;
export const SIZE_BUDGET_MIB = {
  '-api-reports': 1.5,
  '-api-imports': 1.3,
  '-api-account': 1.25,
  '-account-jobs': 1.25,
};
export const SIZE_EXEMPT_SUFFIXES = [DOC_PROCESSOR_SUFFIX];

/** Size budget in bytes of one function's entry file, or undefined when the function has no size budget. */
export function sizeBudgetBytes(functionName) {
  if (!functionName) return undefined;
  if (SIZE_EXEMPT_SUFFIXES.some((s) => functionName.endsWith(s))) return undefined;
  const exact = Object.entries(SIZE_BUDGET_MIB).find(([suffix]) => functionName.endsWith(suffix));
  if (exact) return Math.round(exact[1] * MIB);
  if (functionName.includes('-api-')) return Math.round(DEFAULT_API_BUDGET_MIB * MIB);
  return undefined;
}

/** Size problem of one entry file (undefined when it fits its budget or has none). */
export function sizeProblem(functionName, bytes) {
  const budget = sizeBudgetBytes(functionName);
  if (budget === undefined || bytes <= budget) return undefined;
  return `index.mjs is ${bytes} B (${(bytes / MIB).toFixed(3)} MiB), over its ${budget} B (${(budget / MIB).toFixed(2)} MiB) budget`;
}

/** Problems of a doc-processor asset folder (empty when the asset is complete and nothing is inlined). */
export function docProcessorAssetProblems(dir, source) {
  const problems = [];
  for (const rel of DOC_PROCESSOR_FILES) {
    if (!existsSync(path.join(dir, rel))) problems.push(`missing ${rel}`);
  }
  const canvasDir = path.join(dir, DOC_PROCESSOR_CANVAS_DIR);
  const nodeFiles = existsSync(canvasDir)
    ? readdirSync(canvasDir).filter((f) => f.endsWith('.node'))
    : [];
  if (nodeFiles.length === 0) problems.push(`missing ${DOC_PROCESSOR_CANVAS_DIR}/*.node`);
  for (const spec of DOC_PROCESSOR_EXTERNAL_IMPORTS) {
    if (!source.includes(spec)) problems.push(`bundle does not import "${spec}" externally`);
  }
  for (const marker of DOC_PROCESSOR_INLINED_MARKERS) {
    if (source.includes(marker)) problems.push(`bundle inlines "${marker}" (must be external)`);
  }
  return problems;
}

async function child(file, handlerName) {
  const mod = await import(pathToFileURL(file).href);
  if (typeof mod[handlerName] !== 'function') {
    throw new Error(
      `export "${handlerName}" is not a function (found: ${typeof mod[handlerName]})`,
    );
  }
}

const functionNames = new Map(); // asset dir -> literal function name

/** Missing marker strings of one bundle file (empty when the function has no requirement). */
export function missingMarkers(functionName, source) {
  const missing = [];
  for (const [suffix, markers] of Object.entries(REQUIRED_MARKERS)) {
    if (!functionName?.endsWith(suffix)) continue;
    for (const marker of markers) if (!source.includes(marker)) missing.push(marker);
  }
  return missing;
}

function collect(cdkOut) {
  const found = new Map(); // asset dir -> { handler, env, owners[] }
  const templates = readdirSync(cdkOut).filter((f) => f.endsWith('.template.json'));
  for (const name of templates) {
    const template = JSON.parse(readFileSync(path.join(cdkOut, name), 'utf8'));
    for (const [id, res] of Object.entries(template.Resources ?? {})) {
      if (res.Type !== 'AWS::Lambda::Function') continue;
      const assetPath = res.Metadata?.['aws:asset:path'];
      const props = res.Properties ?? {};
      if (!assetPath || !String(props.Runtime ?? '').startsWith('nodejs')) continue;
      const dir = path.join(cdkOut, assetPath);
      const env = {};
      for (const [k, v] of Object.entries(props.Environment?.Variables ?? {})) {
        env[k] = typeof v === 'string' ? v : 'stub';
      }
      const owner = `${name.replace(/\.template\.json$/, '')}/${id}`;
      if (typeof props.FunctionName === 'string') functionNames.set(dir, props.FunctionName);
      const entry = found.get(dir) ?? {
        handler: props.Handler ?? 'index.handler',
        env,
        owners: [],
      };
      entry.owners.push(owner);
      found.set(dir, entry);
    }
  }
  return found;
}

function runChild(dir, entry) {
  const [base, exportName = 'handler'] = [
    entry.handler.slice(0, entry.handler.lastIndexOf('.')),
    entry.handler.slice(entry.handler.lastIndexOf('.') + 1),
  ];
  const label = entry.owners.join(', ');
  const file = path.join(dir, `${base}.mjs`);
  if (!existsSync(file)) {
    // CDK framework providers (S3 auto-delete, Trigger, ...) ship CommonJS `index.js` / `__entrypoint__.js`:
    // not our bundles. Our NodejsFunction output is always `<name>.mjs`; a missing one is a failure.
    const cjs = ['.js', '.cjs'].some(
      (e) =>
        existsSync(path.join(dir, base + e)) || existsSync(path.join(dir, '__entrypoint__' + e)),
    );
    return Promise.resolve(
      cjs
        ? { label, ok: true, skipped: true, detail: 'skipped (CommonJS CDK framework provider)' }
        : { label, ok: false, detail: `entry ${base}.mjs not found in ${dir}` },
    );
  }
  const env = {
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...entry.env,
    AWS_REGION: 'eu-west-1',
    AWS_DEFAULT_REGION: 'eu-west-1',
    AWS_ACCESS_KEY_ID: 'AKIAFAKEFAKEFAKEFAKE',
    AWS_SECRET_ACCESS_KEY: 'fake-secret-access-key-for-import-check',
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_ENDPOINT_URL: DEAD_ENDPOINT,
    AWS_LAMBDA_FUNCTION_NAME: 'bundle-import-check',
    AWS_LAMBDA_FUNCTION_VERSION: '$LATEST',
    AWS_EXECUTION_ENV: 'AWS_Lambda_nodejs22.x',
    LAMBDA_TASK_ROOT: dir,
    NODE_ENV: 'production',
    POWERTOOLS_DEV: 'false',
    POWERTOOLS_METRICS_NAMESPACE: 'bundle-import-check',
  };
  const fnName = functionNames.get(dir);
  const source = readFileSync(file, 'utf8');
  const missing = missingMarkers(fnName, source);
  if (missing.length > 0) {
    return Promise.resolve({
      label,
      ok: false,
      detail: `bundle lacks required marker(s) ${missing.join(', ')}: a listener was tree-shaken (bare side-effect import)`,
    });
  }
  const size = statSync(file).size;
  const tooBig = sizeProblem(fnName, size);
  if (tooBig) return Promise.resolve({ label, ok: false, detail: tooBig });
  const sizeNote = `${(size / MIB).toFixed(3)} MiB`;
  if (fnName?.endsWith(DOC_PROCESSOR_SUFFIX)) {
    const problems = docProcessorAssetProblems(dir, source);
    if (problems.length > 0) {
      return Promise.resolve({
        label,
        ok: false,
        detail: `doc-processor asset incomplete: ${problems.join('; ')}`,
      });
    }
  }
  const started = Date.now();
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [import.meta.filename, '--child', file, exportName], {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    proc.stdout.on('data', (d) => (out += d));
    proc.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve({
        label,
        ok: false,
        detail: `timeout after ${TIMEOUT_MS / 1000}s (hang at import)\n${out}`,
      });
    }, TIMEOUT_MS);
    proc.on('error', (e) => {
      clearTimeout(timer);
      resolve({ label, ok: false, detail: `spawn error: ${e.message}` });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const ms = Date.now() - started;
      resolve(
        code === 0
          ? { label, ok: true, detail: `${ms} ms, ${sizeNote}` }
          : {
              label,
              ok: false,
              detail: `exit ${code}\n${out.trim().split('\n').slice(0, 15).join('\n')}`,
            },
      );
    });
  });
}

async function main() {
  const cdkOut = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..', 'cdk.out'));
  if (!existsSync(cdkOut)) {
    console.error(`check-bundles: ${cdkOut} not found. Run "cdk synth" first.`);
    process.exit(2);
  }
  const found = collect(cdkOut);
  if (found.size === 0) {
    console.error(
      'check-bundles: no Node.js Lambda asset found in the templates (is asset metadata disabled?).',
    );
    process.exit(2);
  }
  console.log(`check-bundles: ${found.size} bundle(s) in ${cdkOut}`);
  const queue = [...found.entries()];
  const results = [];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const r = await runChild(next[0], next[1]);
        console.log(
          `${r.skipped ? 'skip  ' : r.ok ? 'ok    ' : 'FAILED'} ${r.label} (${path.basename(next[0])})${r.ok ? ` ${r.detail}` : ''}`,
        );
        if (!r.ok) console.log(r.detail.replace(/^/gm, '        '));
        results.push(r);
      }
    }),
  );
  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    console.error(
      `check-bundles: ${failed.length} of ${results.length} bundle(s) failed to import.`,
    );
    process.exit(1);
  }
  console.log(`check-bundles: all ${results.length} bundle(s) import cleanly.`);
}

// Importing this module (unit tests) must not run the check: main() only runs when the file is the entry point.
const isEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename;
if (process.argv[2] === '--child') {
  child(process.argv[3], process.argv[4]).then(
    () => process.exit(0),
    (e) => {
      console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
      process.exit(1);
    },
  );
} else if (isEntry) {
  await main();
}
