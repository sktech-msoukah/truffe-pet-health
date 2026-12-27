import { copyFileSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { OWNER_NAME } from '../../tests/fixtures/imports/owner-strings.ts';
import {
  DEFAULT_MAX_USD,
  BENCHMARK_REGION,
  DEFAULT_MODELS,
  createBenchmarkBedrockClient,
  defaultDeps,
  estimateCost,
  main,
  parseArgs,
  runBenchmark,
  type Deps,
  type Report,
} from './run.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '../../tests/fixtures/imports');
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ai-bench-'));
  copyFileSync(join(fixtures, 'passport-legacy-rabies.png'), join(dir, 'rabies.png'));
  copyFileSync(join(fixtures, 'owner-page.png'), join(dir, 'owner.png'));
  const truth = {
    version: 1,
    documents: [
      {
        file: 'rabies.png',
        language: 'fr',
        tags: ['passport_legacy'],
        records: [
          {
            recordType: 'rabies_vaccination',
            fields: {
              product: 'Vaxirab Demo',
              manufacturer: 'Demolab',
              batch: 'DEMO-RB-0001',
              date: '2024-05-10',
              validFrom: '2024-05-10',
              validUntil: '2027-05-09',
              vetName: 'Dr. Demo Veterinarian',
              clinicName: 'Demo Vet Clinic',
            },
          },
        ],
      },
      { file: 'owner.png', language: 'fr', ownerStrings: [OWNER_NAME], records: [] },
    ],
  };
  writeFileSync(join(dir, 'ground-truth.json'), JSON.stringify(truth));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Deps whose real-mode hooks fail the test when touched: nothing may reach Bedrock, SSM or the AWS CLI. */
function guardedDeps(overrides: Partial<Deps> = {}): { deps: Deps; lines: string[] } {
  const lines: string[] = [];
  const base = defaultDeps();
  const deps: Deps = {
    ...base,
    log: (l) => lines.push(l),
    now: () => new Date('2026-12-27T10:00:00Z'),
    env: {},
    readWindowValue: vi.fn(() => Promise.reject(new Error('window must not be read'))),
    createBedrockExtractor: vi.fn(() => {
      throw new Error('a Bedrock extractor must not be created');
    }),
    ...overrides,
  };
  return { deps, lines };
}

describe('[NFR-026] benchmark harness, dry run with the fake extractor', () => {
  it('[NFR-026] scores the fixtures without network and reports zero cost', async () => {
    const { deps, lines } = guardedDeps();
    const outPath = join(dir, 'report.json');
    const report = await runBenchmark(
      parseArgs(['--docs', dir, '--dry-run', '--out', outPath]),
      deps,
    );
    expect(report.dryRun).toBe(true);
    expect(report.models).toHaveLength(1);
    const m = report.models[0];
    expect(m?.processor).toBe('fake');
    expect(m?.score.costMicroUsd).toBe(0);
    expect(m?.score.documents).toBe(2);
    expect(m?.score.keyExpected).toBe(4);
    expect(m?.score.keyFound).toBe(4);
    expect(m?.score.highConfidencePrecision).toBe(1);
    expect(m?.score.ownerLeaksRaw).toBe(0);
    expect(m?.score.ownerLeaksStored).toBe(0);
    // Two documents are fewer than the 30 of NFR-026: the gates cannot pass.
    expect(m?.gatesPass).toBe(false);
    expect(m?.gates.find((g) => g.name === 'documents')?.pass).toBe(false);
    expect(deps.readWindowValue).not.toHaveBeenCalled();
    expect(deps.createBedrockExtractor).not.toHaveBeenCalled();
    const saved = JSON.parse(readFileSync(outPath, 'utf8')) as Report;
    expect(saved.models[0]?.modelId).toBe(m?.modelId);
    expect(lines.join('\n')).not.toContain('Vaxirab');
  });

  it('[NFR-026] --dry-run wins over --confirm-cost: no real client, no window read', async () => {
    const { deps } = guardedDeps();
    const report = await runBenchmark(
      parseArgs(['--docs', dir, '--dry-run', '--confirm-cost']),
      deps,
    );
    expect(report.dryRun).toBe(true);
    expect(deps.createBedrockExtractor).not.toHaveBeenCalled();
    expect(deps.readWindowValue).not.toHaveBeenCalled();
  });
});

describe('[SEC-007-06] [NFR-017] the harness pins its Bedrock client to eu-west-1', () => {
  it('builds the client with the pinned region and one attempt; nothing is sent', async () => {
    const saved = { region: process.env.AWS_REGION, def: process.env.AWS_DEFAULT_REGION };
    process.env.AWS_REGION = 'us-east-1';
    process.env.AWS_DEFAULT_REGION = 'us-east-1';
    try {
      const client = createBenchmarkBedrockClient();
      expect(BENCHMARK_REGION).toBe('eu-west-1');
      expect(await client.config.region()).toBe('eu-west-1');
      expect(await client.config.maxAttempts()).toBe(1);
      expect(defaultDeps().createBedrockExtractor(DEFAULT_MODELS).processor).toBe('amazon-bedrock');
    } finally {
      if (saved.region === undefined) delete process.env.AWS_REGION;
      else process.env.AWS_REGION = saved.region;
      if (saved.def === undefined) delete process.env.AWS_DEFAULT_REGION;
      else process.env.AWS_DEFAULT_REGION = saved.def;
    }
  });
});

describe('[NFR-026] real mode refuses before any client exists', () => {
  it('[NFR-026] exits 2 without --confirm-cost', async () => {
    const { deps, lines } = guardedDeps();
    expect(await main(['--docs', dir], deps)).toBe(2);
    expect(lines.join('\n')).toContain('--confirm-cost');
    expect(deps.readWindowValue).not.toHaveBeenCalled();
    expect(deps.createBedrockExtractor).not.toHaveBeenCalled();
  });

  it('[NFR-026] exits 3 when the printed estimate is above --max-usd', async () => {
    const { deps, lines } = guardedDeps();
    expect(await main(['--docs', dir, '--confirm-cost', '--max-usd', '0.000001'], deps)).toBe(3);
    expect(lines.join('\n')).toContain('estimated worst-case cost');
    expect(deps.readWindowValue).not.toHaveBeenCalled();
    expect(deps.createBedrockExtractor).not.toHaveBeenCalled();
  });

  it('[NFR-026] exits 4 when the dev window is closed, expired or too far', async () => {
    for (const value of [
      undefined,
      'fake',
      'bedrock-until:2026-12-27T09:00:00Z',
      'bedrock-until:2026-12-28T10:00:00Z',
    ]) {
      const { deps } = guardedDeps({ readWindowValue: vi.fn(() => Promise.resolve(value)) });
      expect(await main(['--docs', dir, '--confirm-cost'], deps)).toBe(4);
      expect(deps.createBedrockExtractor).not.toHaveBeenCalled();
    }
  });

  it('[NFR-026] exits 1 on a bad argument or a missing ground truth, before any client', async () => {
    const { deps } = guardedDeps();
    expect(await main(['--bogus'], deps)).toBe(1);
    expect(await main([], deps)).toBe(1);
    expect(await main(['--docs', join(dir, 'missing'), '--confirm-cost'], deps)).toBe(1);
    expect(deps.createBedrockExtractor).not.toHaveBeenCalled();
  });
});

describe('[NFR-031] estimate', () => {
  it('uses the R-05 prices and the default limit of 0.50 USD', () => {
    expect(DEFAULT_MAX_USD).toBe(0.5);
    const e = estimateCost(10, DEFAULT_MODELS);
    // Nova Lite per page: ceil((3000 * 69000 + 1500 * 276000) / 1e6) = 621 micro-USD
    expect(e.perModelMicroUsd['eu.amazon.nova-lite-v1:0']).toBe(6_210);
    expect(e.totalMicroUsd).toBe(Object.values(e.perModelMicroUsd).reduce((a, b) => a + b, 0));
  });
});
