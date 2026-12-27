// AI contract tests per allowed model (T033) [NFR-016] [NFR-027] [FR-128] [FR-129].
// Replays hand-built Converse responses (`recordings/<modelId with ':' as '_'>/*.json`, `synthetic: true`) through
// BedrockExtractor with aws-sdk-client-mock. No network, no real Bedrock call. T043 replaces them with real recordings.
// Values are the fictional ones of the 007 fixtures.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, describe, expect, it } from 'vitest';
import { EXTRACTION_TOOL_NAME } from '@truffe-pet-health/shared/imports/extraction';
import { BedrockExtractor } from '../bedrock.ts';
import { ExtractorError, type ExtractContext, type ExtractPageInput } from '../extractor.ts';
import type { AllowedModel } from '../pricing.ts';

const prices = { input: 69_000, output: 276_000, cacheRead: 17_250, cacheWrite: 0 };
const MODELS: readonly AllowedModel[] = [
  {
    modelId: 'eu.amazon.nova-lite-v1:0',
    foundationModelId: 'amazon.nova-lite-v1:0',
    prices,
    supportsCachePoint: false,
    toolChoice: 'any',
  },
  {
    modelId: 'eu.amazon.nova-2-lite-v1:0',
    foundationModelId: 'amazon.nova-2-lite-v1:0',
    prices,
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

interface Recording {
  synthetic: boolean;
  modelId: string;
  kind: 'response' | 'error';
  response?: Record<string, unknown>;
  error?: { name: string; message: string; httpStatusCode: number };
}
const load = (modelId: string, name: string): Recording =>
  JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(`./recordings/${modelId.replace(/:/g, '_')}/${name}.json`, import.meta.url),
      ),
      'utf8',
    ),
  ) as Recording;

const input: ExtractPageInput = {
  image: new Uint8Array([1, 2, 3]),
  mime: 'image/webp',
  pageRef: { sourceSha256: 'a'.repeat(64), page: 1 },
};
const ctx = (modelId: string): ExtractContext => ({ modelId, timeoutMs: 60_000, correlationId: 'c-1' });

const mock = mockClient(BedrockRuntimeClient);
afterEach(() => mock.reset());

const make = (): BedrockExtractor =>
  new BedrockExtractor({ allowedModels: MODELS, client: new BedrockRuntimeClient({}) });

function replay(rec: Recording): void {
  if (rec.kind === 'error') {
    const e = rec.error!;
    mock
      .on(ConverseCommand)
      .rejects(
        Object.assign(new Error(e.message), {
          name: e.name,
          $metadata: { httpStatusCode: e.httpStatusCode },
        }),
      );
  } else {
    mock.on(ConverseCommand).resolves(rec.response as never);
  }
}

const productOf = (e: { items: readonly { fields: object }[] }): string | undefined =>
  (e.items[0]?.fields as { product?: { value?: string } } | undefined)?.product?.value;

const NAMES = ['valid-tool-use', 'tool-use-extra-field', 'max-tokens', 'no-tool-use', 'throttling'];

describe('[NFR-016] recordings are synthetic and complete', () => {
  for (const m of MODELS) {
    it(`${m.modelId}: all five recordings exist and are marked synthetic`, () => {
      for (const n of NAMES) {
        const rec = load(m.modelId, n);
        expect(rec.synthetic).toBe(true);
        expect(rec.modelId).toBe(m.modelId);
      }
    });
  }
});

describe('[NFR-016] [NFR-027] Converse contract per allowed model', () => {
  const normalised: unknown[] = [];

  for (const m of MODELS) {
    describe(m.modelId, () => {
      it('[FR-128] valid tool use gives the extraction and the token usage incl. cache tokens', async () => {
        const rec = load(m.modelId, 'valid-tool-use');
        replay(rec);
        const r = await make().extractPage(input, ctx(m.modelId));
        normalised.push(r.extraction);
        expect(r.extraction.docType).toBe('eu_passport_legacy');
        expect(r.extraction.section).toBe('rabies_vaccination');
        expect(productOf(r.extraction)).toBe('Vaxirab Demo');
        const u = (rec.response as { usage: Record<string, number> }).usage;
        expect(r.usage.inputTokens).toBe(u.inputTokens);
        expect(r.usage.outputTokens).toBe(u.outputTokens);
        if (m.supportsCachePoint) {
          expect(r.usage.cacheReadTokens).toBe(u.cacheReadInputTokens);
          expect(r.usage.cacheWriteTokens).toBe(u.cacheWriteInputTokens);
        } else {
          expect(r.usage).not.toHaveProperty('cacheReadTokens');
          expect(r.usage).not.toHaveProperty('cacheWriteTokens');
        }
      });

      it('[FR-129] extra fields in the tool input are dropped, text blocks before the tool use are ignored', async () => {
        replay(load(m.modelId, 'tool-use-extra-field'));
        const r = await make().extractPage(input, ctx(m.modelId));
        const json = JSON.stringify(r.extraction);
        expect(json).not.toContain('unexpected');
        expect(json).not.toContain('notInAllowList');
        expect(productOf(r.extraction)).toBe('Vaxirab Demo');
      });

      it('max_tokens stop is an invalid output', async () => {
        replay(load(m.modelId, 'max-tokens'));
        await expect(make().extractPage(input, ctx(m.modelId))).rejects.toMatchObject({
          kind: 'invalid',
          errorName: 'max_tokens',
        });
      });

      it('an answer without tool use is an invalid output', async () => {
        replay(load(m.modelId, 'no-tool-use'));
        await expect(make().extractPage(input, ctx(m.modelId))).rejects.toMatchObject({
          kind: 'invalid',
          errorName: 'NoToolUse',
        });
      });

      it('ThrottlingException is retryable and carries only the error name', async () => {
        replay(load(m.modelId, 'throttling'));
        const err = await make()
          .extractPage(input, ctx(m.modelId))
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ExtractorError);
        expect(err).toMatchObject({ kind: 'retryable', errorName: 'ThrottlingException' });
        expect((err as Error).message).not.toContain('Too many requests');
      });

      it('[NFR-027] toolChoice mode and cache point follow the model config', async () => {
        replay(load(m.modelId, 'valid-tool-use'));
        await make().extractPage(input, ctx(m.modelId));
        const sent = mock.commandCalls(ConverseCommand)[0]!.args[0].input;
        expect(sent.modelId).toBe(m.modelId);
        expect(sent.toolConfig?.toolChoice).toEqual(
          m.toolChoice === 'tool' ? { tool: { name: EXTRACTION_TOOL_NAME } } : { any: {} },
        );
        const hasCache = (sent.system ?? []).some((b) => 'cachePoint' in b);
        expect(hasCache).toBe(m.supportsCachePoint);
      });

      it('request shape matches the snapshot (tool schema, system prompt, image block)', () => {
        const req = make().buildRequest(m, input, m.modelId);
        expect(req).toMatchSnapshot();
      });
    });
  }

  it('[NFR-016] the same page gives the same normalised extraction across models', () => {
    expect(normalised).toHaveLength(MODELS.length);
    for (const n of normalised) expect(n).toEqual(normalised[0]);
  });

  it('[NFR-027] a model outside the allow-list or a non-eu. id is refused before any call', async () => {
    replay(load(MODELS[0]!.modelId, 'valid-tool-use'));
    await expect(make().extractPage(input, ctx('eu.amazon.nova-pro-v1:0'))).rejects.toMatchObject({
      kind: 'fatal',
    });
    await expect(make().extractPage(input, ctx('amazon.nova-lite-v1:0'))).rejects.toMatchObject({
      kind: 'fatal',
    });
    expect(mock.commandCalls(ConverseCommand)).toHaveLength(0);
  });
});
