/**
 * AI extraction benchmark harness (007 T032) [NFR-026] [NFR-027]. Owner-gated: feature 011 runs it, never CI, never an agent.
 *
 *   npx tsx tools/ai-benchmark/run.ts --docs <folder> --dry-run                  fake extractor, no network, no cost
 *   npx tsx tools/ai-benchmark/run.ts --docs <folder> --confirm-cost [--max-usd 0.50] [--models <id,id>]
 *
 * Real mode (Amazon Bedrock, eu.* inference profiles) runs only when ALL of these hold, checked in this order and before
 * any Bedrock client exists:
 *   1. `--confirm-cost` is present (exit 2 otherwise),
 *   2. the printed worst-case estimate is at most `--max-usd` (default 0.50; exit 3 otherwise),
 *   3. the dev window is open: the SSM parameter `/truffe-pet-health/dev/imports/extractor-mode` holds
 *      `bedrock-until:<future instant, at most 2 h ahead>` (exit 4 otherwise). The harness never opens the window.
 * The running cost is also capped by `--max-usd` (exit 5, partial report). `--dry-run` always wins over the other flags.
 *
 * It reuses the pipeline: the doc-processor preparation (sniff, sanitiseImage, openPdf), `BedrockExtractor` or
 * `FakePageExtractor`, the same retry policy, and the pure `aggregate()`. Output carries counts, field names, tokens and
 * costs only, never an extracted value (CL-32).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { openPdf } from '../../services/api/src/doc-processor/pdf.ts';
import { sniffDocument } from '../../services/api/src/doc-processor/sniff.ts';
import { sanitiseImage } from '../../services/api/src/doc-processor/vault-image.ts';
import { aggregate, type PageInput } from '../../services/api/src/imports/aggregate/index.ts';
import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import {
  BedrockExtractor,
  createBedrockClient,
} from '../../services/api/src/imports/ai/bedrock.ts';
import {
  ExtractorError,
  type PageExtractor,
  type TokenUsage,
} from '../../services/api/src/imports/ai/extractor.ts';
import { FakePageExtractor } from '../../services/api/src/imports/ai/fake.ts';
import { parseExtractorMode } from '../../services/api/src/imports/ai/mode.ts';
import {
  computeCostMicroUsd,
  type AllowedModel,
} from '../../services/api/src/imports/ai/pricing.ts';
import { retryExtraction } from '../../services/api/src/imports/ai/retry.ts';

import {
  GroundTruthSchema,
  aggregateScores,
  evaluateGates,
  scoreDocument,
  type DocumentScore,
  type GateResult,
  type GroundTruth,
  type ModelScore,
  type Observed,
  type ObservedField,
  type TruthDocument,
  type Usage,
} from './score.ts';

export const DEFAULT_MAX_USD = 0.5;
export const EXTRACTOR_MODE_PARAMETER = '/truffe-pet-health/dev/imports/extractor-mode';
export const BENCHMARK_REGION = 'eu-west-1';
/** Worst-case tokens per page used for the estimate (image + fixed prompt in, tool output out). Deliberately high. */
export const ESTIMATE_INPUT_TOKENS = 3_000;
export const ESTIMATE_OUTPUT_TOKENS = 1_500;
const PAGE_TIMEOUT_MS = 60_000;

/** R-05 prices (eu-west-1, `eu.` profiles), integer micro-USD per 1M tokens. Override with --models-file or AI_ALLOWED_MODELS. */
export const DEFAULT_MODELS: readonly AllowedModel[] = [
  {
    modelId: 'eu.amazon.nova-lite-v1:0',
    foundationModelId: 'amazon.nova-lite-v1:0',
    prices: { input: 69_000, output: 276_000, cacheRead: 17_250, cacheWrite: 0 },
    supportsCachePoint: false,
    toolChoice: 'any',
  },
  {
    modelId: 'eu.amazon.nova-2-lite-v1:0',
    foundationModelId: 'amazon.nova-2-lite-v1:0',
    prices: { input: 374_000, output: 3_157_000, cacheRead: 93_500, cacheWrite: 0 },
    supportsCachePoint: true,
    toolChoice: 'any',
  },
  {
    modelId: 'eu.anthropic.claude-haiku-4-5-20251001-v1:0',
    foundationModelId: 'anthropic.claude-haiku-4-5-20251001-v1:0',
    prices: { input: 1_100_000, output: 5_500_000, cacheRead: 110_000, cacheWrite: 1_375_000 },
    supportsCachePoint: true,
    toolChoice: 'tool',
  },
];

export class HarnessExit extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = 'HarnessExit';
    this.code = code;
  }
}
const EXIT = { usage: 1, noConfirm: 2, overBudget: 3, windowClosed: 4, budgetExceeded: 5 } as const;

export interface Options {
  docs: string;
  truth?: string;
  models?: string[];
  modelsFile?: string;
  dryRun: boolean;
  confirmCost: boolean;
  maxUsd: number;
  out?: string;
}

export function parseArgs(argv: readonly string[]): Options {
  const opts: Options = { docs: '', dryRun: false, confirmCost: false, maxUsd: DEFAULT_MAX_USD };
  const value = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--'))
      throw new HarnessExit(EXIT.usage, `${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    switch (arg) {
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--confirm-cost':
        opts.confirmCost = true;
        break;
      case '--docs':
        opts.docs = value(i, arg);
        i += 1;
        break;
      case '--truth':
        opts.truth = value(i, arg);
        i += 1;
        break;
      case '--models':
        opts.models = value(i, arg).split(',').filter(Boolean);
        i += 1;
        break;
      case '--models-file':
        opts.modelsFile = value(i, arg);
        i += 1;
        break;
      case '--out':
        opts.out = value(i, arg);
        i += 1;
        break;
      case '--max-usd': {
        const n = Number(value(i, arg));
        if (!Number.isFinite(n) || n <= 0)
          throw new HarnessExit(EXIT.usage, '--max-usd must be a positive number');
        opts.maxUsd = n;
        i += 1;
        break;
      }
      default:
        throw new HarnessExit(EXIT.usage, `unknown argument ${arg}`);
    }
  }
  if (opts.docs === '') throw new HarnessExit(EXIT.usage, '--docs <folder> is required');
  return opts;
}

export interface PreparedPage {
  sourceSha256: string;
  page: number;
  image: Buffer;
}
export interface PreparedDocument {
  truth: TruthDocument;
  pages: PreparedPage[];
}

/** The pipeline preparation: sniff, then sanitise an image (WebP, 2,048 px) or render a PDF (WebP, 1,600 px, <= 20 pages). */
export async function prepareDocument(
  truth: TruthDocument,
  bytes: Buffer,
): Promise<PreparedDocument> {
  const sourceSha256 = createHash('sha256').update(bytes).digest('hex');
  const sniffed = await sniffDocument(bytes);
  if (sniffed.kind === 'image') {
    const { page } = await sanitiseImage(bytes);
    return { truth, pages: [{ sourceSha256, page: 1, image: page }] };
  }
  const pdf = await openPdf(bytes);
  try {
    const pages: PreparedPage[] = [];
    for (let n = 1; n <= pdf.pageCount; n += 1) {
      pages.push({ sourceSha256, page: n, image: await pdf.renderPage(n) });
    }
    return { truth, pages };
  } finally {
    await pdf.destroy();
  }
}

export interface Estimate {
  pages: number;
  perModelMicroUsd: Record<string, number>;
  totalMicroUsd: number;
}

/** Worst-case cost of one pass of every page through every model, in micro-USD. */
export function estimateCost(pages: number, models: readonly AllowedModel[]): Estimate {
  const perModelMicroUsd: Record<string, number> = {};
  let total = 0;
  for (const m of models) {
    const cost =
      pages *
      computeCostMicroUsd(
        { inputTokens: ESTIMATE_INPUT_TOKENS, outputTokens: ESTIMATE_OUTPUT_TOKENS },
        m.prices,
      );
    perModelMicroUsd[m.modelId] = cost;
    total += cost;
  }
  return { pages, perModelMicroUsd, totalMicroUsd: total };
}

const usd = (micro: number): string => (micro / 1_000_000).toFixed(4);

export interface ModelReport {
  modelId: string;
  processor: 'fake' | 'amazon-bedrock';
  score: ModelScore;
  gates: GateResult[];
  gatesPass: boolean;
  pagesFailed: number;
  stoppedOnBudget: boolean;
  /** Documents with a wrong high-confidence value or a missed key field: file and `recordType.field` only. */
  findings: { file: string; wrongHigh: string[]; missedKey: string[] }[];
}
export interface Report {
  dryRun: boolean;
  generatedAt: string;
  maxUsd: number;
  estimateMicroUsd: number;
  models: ModelReport[];
}

export interface Deps {
  log: (line: string) => void;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** Raw value of the extractor-mode parameter, or undefined. Default: `aws ssm get-parameter` (read only). */
  readWindowValue: () => Promise<string | undefined>;
  /** Real extractor factory, called only after every guard passed. */
  createBedrockExtractor: (models: readonly AllowedModel[]) => PageExtractor;
  createFakeExtractor: () => PageExtractor;
  readFile: (path: string) => Promise<Buffer>;
  writeFile: (path: string, data: string) => Promise<void>;
  env: NodeJS.ProcessEnv;
}

const readWindowWithAwsCli = (): Promise<string | undefined> =>
  new Promise((resolveValue) => {
    execFile(
      'aws',
      [
        'ssm',
        'get-parameter',
        '--name',
        EXTRACTOR_MODE_PARAMETER,
        '--region',
        BENCHMARK_REGION,
        '--query',
        'Parameter.Value',
        '--output',
        'text',
      ],
      { timeout: 20_000, windowsHide: true },
      (error, stdout) => resolveValue(error ? undefined : stdout.trim()),
    );
  });

/** The harness runs with the owner's credentials: its Bedrock client is pinned to eu-west-1, whatever the profile says. */
export const createBenchmarkBedrockClient = (): BedrockRuntimeClient =>
  createBedrockClient(BENCHMARK_REGION);

export const defaultDeps = (): Deps => ({
  log: (line) => process.stdout.write(line + String.fromCharCode(10)),
  now: () => new Date(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  readWindowValue: readWindowWithAwsCli,
  createBedrockExtractor: (models) =>
    new BedrockExtractor({ allowedModels: models, client: createBenchmarkBedrockClient() }),
  createFakeExtractor: () => new FakePageExtractor(),
  readFile: (path) => readFile(path),
  writeFile: (path, data) => writeFile(path, data, 'utf8'),
  env: process.env,
});

async function loadModels(opts: Options, deps: Deps): Promise<AllowedModel[]> {
  let all: readonly AllowedModel[] = DEFAULT_MODELS;
  const raw =
    opts.modelsFile !== undefined
      ? (await deps.readFile(opts.modelsFile)).toString('utf8')
      : deps.env.AI_ALLOWED_MODELS;
  if (raw !== undefined && raw !== '') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('empty');
      all = parsed as AllowedModel[];
    } catch {
      throw new HarnessExit(
        EXIT.usage,
        'the models list is not a JSON array of ai.allowedModels entries',
      );
    }
  }
  const wanted = opts.models;
  if (wanted === undefined) return [...all];
  const picked = all.filter((m) => wanted.includes(m.modelId));
  if (picked.length !== wanted.length) {
    throw new HarnessExit(EXIT.usage, 'a model passed to --models is not in the allow-list');
  }
  return picked;
}

const valuesOf = (pages: readonly { items: readonly { fields: object }[] }[]): string[] =>
  pages.flatMap((p) =>
    p.items.flatMap((item) =>
      Object.values(item.fields).flatMap((f: { value?: string } | undefined) =>
        f?.value === undefined ? [] : [f.value],
      ),
    ),
  );

async function runModel(
  extractor: PageExtractor,
  model: AllowedModel,
  docs: readonly PreparedDocument[],
  deps: Deps,
  budgetMicroUsd: number | undefined,
): Promise<ModelReport> {
  const tokens: Usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  let cost = 0;
  let pagesFailed = 0;
  let stopped = false;
  const scores: DocumentScore[] = [];

  for (const [docIndex, doc] of docs.entries()) {
    const inputs: PageInput[] = [];
    const rawPages: { items: { fields: object }[] }[] = [];
    for (const page of doc.pages) {
      if (budgetMicroUsd !== undefined && cost > budgetMicroUsd) {
        stopped = true;
        break;
      }
      try {
        const { value } = await retryExtraction(
          () =>
            extractor.extractPage(
              {
                image: page.image,
                mime: 'image/webp',
                pageRef: { sourceSha256: page.sourceSha256, page: page.page },
              },
              {
                modelId: model.modelId,
                timeoutMs: PAGE_TIMEOUT_MS,
                correlationId: `bench-${String(docIndex)}-${String(page.page)}`,
              },
            ),
          { sleep: deps.sleep },
        );
        const u: TokenUsage = value.usage;
        tokens.inputTokens += u.inputTokens;
        tokens.outputTokens += u.outputTokens;
        tokens.cacheReadTokens += u.cacheReadTokens ?? 0;
        tokens.cacheWriteTokens += u.cacheWriteTokens ?? 0;
        cost += computeCostMicroUsd(u, model.prices);
        inputs.push({
          fileId: String(docIndex),
          fileOrder: docIndex,
          page: page.page,
          extraction: value.extraction,
        });
        rawPages.push(value.extraction);
      } catch (error) {
        if (!(error instanceof ExtractorError)) throw error;
        pagesFailed += 1;
      }
    }
    const result = aggregate(inputs, { now: deps.now(), sub: 'benchmark', importId: 'benchmark' });
    const fields: ObservedField[] = result.proposals.flatMap((p) =>
      Object.entries(p.fields).map(([field, f]) => ({
        recordType: p.recordType,
        field,
        status: f.status,
        ...(f.confidence !== undefined && { confidence: f.confidence }),
        ...(f.value !== undefined && { value: f.value }),
      })),
    );
    const observed: Observed = { fields, rawValues: valuesOf(rawPages) };
    scores.push(scoreDocument(doc.truth, observed));
    if (stopped) break;
  }

  const score = aggregateScores(scores, tokens, cost);
  const gates = evaluateGates(score);
  return {
    modelId: model.modelId,
    processor: extractor.processor,
    score,
    gates,
    gatesPass: !stopped && gates.every((g) => g.pass),
    pagesFailed,
    stoppedOnBudget: stopped,
    findings: scores
      .filter((s) => s.wrongHigh.length > 0 || s.missedKey.length > 0)
      .map((s) => ({ file: s.file, wrongHigh: s.wrongHigh, missedKey: s.missedKey })),
  };
}

/** Runs the harness. Returns the report; throws `HarnessExit` for every refusal (the CLI maps it to the exit code). */
export async function runBenchmark(opts: Options, deps: Deps = defaultDeps()): Promise<Report> {
  const real = !opts.dryRun;
  if (real && !opts.confirmCost) {
    throw new HarnessExit(
      EXIT.noConfirm,
      'refused: real mode needs --confirm-cost (or use --dry-run). No client was created.',
    );
  }

  const docsDir = resolve(opts.docs);
  const truthPath = opts.truth ?? join(docsDir, 'ground-truth.json');
  let truth: GroundTruth;
  try {
    truth = GroundTruthSchema.parse(JSON.parse((await deps.readFile(truthPath)).toString('utf8')));
  } catch {
    throw new HarnessExit(
      EXIT.usage,
      'ground truth is missing or does not match ground-truth.schema.json',
    );
  }
  const models = await loadModels(opts, deps);

  const docs: PreparedDocument[] = [];
  for (const t of truth.documents) {
    try {
      docs.push(await prepareDocument(t, await deps.readFile(join(docsDir, t.file))));
    } catch {
      throw new HarnessExit(EXIT.usage, `document ${t.file} cannot be read or prepared`);
    }
  }
  const pageCount = docs.reduce((n, d) => n + d.pages.length, 0);
  deps.log(`documents: ${String(docs.length)}, pages: ${String(pageCount)}`);

  const estimate = estimateCost(pageCount, models);
  const reports: ModelReport[] = [];

  if (!real) {
    deps.log('dry run: fake extractor, no network, cost 0');
    const extractor = deps.createFakeExtractor();
    for (const model of models.slice(0, 1)) {
      reports.push(
        await runModel(extractor, { ...model, modelId: model.modelId }, docs, deps, undefined),
      );
    }
  } else {
    deps.log(
      `estimated worst-case cost: ${usd(estimate.totalMicroUsd)} USD (limit ${opts.maxUsd.toFixed(2)} USD)`,
    );
    for (const m of models)
      deps.log(`  ${m.modelId}: ${usd(estimate.perModelMicroUsd[m.modelId] ?? 0)} USD`);
    const maxMicro = Math.round(opts.maxUsd * 1_000_000);
    if (estimate.totalMicroUsd > maxMicro) {
      throw new HarnessExit(
        EXIT.overBudget,
        'refused: the estimate is above --max-usd. No client was created.',
      );
    }
    const windowValue = await deps.readWindowValue();
    if (parseExtractorMode(windowValue, deps.now().getTime()) !== 'amazon-bedrock') {
      throw new HarnessExit(
        EXIT.windowClosed,
        'refused: the dev Bedrock window is not open. No client was created.',
      );
    }
    const extractor = deps.createBedrockExtractor(models);
    let spent = 0;
    for (const model of models) {
      const report = await runModel(extractor, model, docs, deps, maxMicro - spent);
      spent += report.score.costMicroUsd;
      reports.push(report);
      if (report.stoppedOnBudget) break;
    }
  }

  const report: Report = {
    dryRun: !real,
    generatedAt: deps.now().toISOString(),
    maxUsd: opts.maxUsd,
    estimateMicroUsd: estimate.totalMicroUsd,
    models: reports,
  };
  for (const m of reports) {
    deps.log(
      `${m.modelId} [${m.processor}] precision=${m.score.highConfidencePrecision.toFixed(3)} keyRecall=${m.score.keyFieldRecall.toFixed(3)} ` +
        `ownerLeaks=${String(m.score.ownerLeaksRaw)}/${String(m.score.ownerLeaksStored)} tokens=${String(m.score.tokens.inputTokens)}/${String(m.score.tokens.outputTokens)} ` +
        `cost=${usd(m.score.costMicroUsd)} USD gates=${m.gatesPass ? 'PASS' : 'FAIL'}`,
    );
  }
  if (opts.out !== undefined)
    await deps.writeFile(opts.out, `${JSON.stringify(report, null, 2)}\n`);
  if (reports.some((m) => m.stoppedOnBudget)) {
    throw new HarnessExit(
      EXIT.budgetExceeded,
      'stopped: the running cost reached --max-usd (partial report written)',
    );
  }
  return report;
}

/** CLI entry. Returns the process exit code. */
export async function main(argv: readonly string[], deps: Deps = defaultDeps()): Promise<number> {
  try {
    await runBenchmark(parseArgs(argv), deps);
    return 0;
  } catch (error) {
    if (error instanceof HarnessExit) {
      deps.log(error.message);
      return error.code;
    }
    deps.log(`failed: ${error instanceof Error ? error.name : 'UnknownError'}`);
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
