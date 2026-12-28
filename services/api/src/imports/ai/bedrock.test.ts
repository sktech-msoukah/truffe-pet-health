import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXTRACTION_TOOL_NAME } from '@truffe-pet-health/shared/imports/extraction';
import { BedrockExtractor, createBedrockClient, registerBedrockExtractor } from './bedrock.ts';
import { ExtractorError, type ExtractContext, type ExtractPageInput } from './extractor.ts';
import type { AllowedModel } from './pricing.ts';
import { SYSTEM_PROMPT } from './prompt.ts';
import { getExtractor, resetExtractorRegistry } from './registry.ts';

const prices = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
const NOVA: AllowedModel = {
  modelId: 'eu.amazon.nova-lite-v1:0',
  foundationModelId: 'amazon.nova-lite-v1:0',
  prices,
  supportsCachePoint: false,
  toolChoice: 'any',
};
const HAIKU: AllowedModel = {
  modelId: 'eu.anthropic.claude-haiku-4-5-20251001-v1:0',
  foundationModelId: 'anthropic.claude-haiku-4-5-20251001-v1:0',
  prices,
  supportsCachePoint: true,
  toolChoice: 'tool',
};
const models = [NOVA, HAIKU];

const input: ExtractPageInput = {
  image: new Uint8Array([1, 2, 3]),
  mime: 'image/webp',
  pageRef: { sourceSha256: 'a'.repeat(64), page: 1 },
};
const ctx = (modelId = HAIKU.modelId, timeoutMs = 60_000): ExtractContext => ({
  modelId,
  timeoutMs,
  correlationId: 'corr-1',
});

const field = {
  status: 'found',
  value: 'Vaxirab Demo',
  confidence: 'high',
  box: [0.1, 0.1, 0.3, 0.2],
};
const validInput = {
  docType: 'eu_passport_legacy',
  section: 'rabies_vaccination',
  items: [{ kind: 'rabies_vaccination', fields: { product: field } }],
};
const reply = (
  toolInput: unknown,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  stopReason: 'tool_use',
  output: {
    message: {
      role: 'assistant',
      content: [{ toolUse: { toolUseId: 't1', name: EXTRACTION_TOOL_NAME, input: toolInput } }],
    },
  },
  usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
  ...extra,
});
const providerError = (name: string): Error => Object.assign(new Error('secret text'), { name });

const mock = mockClient(BedrockRuntimeClient);
const make = (): BedrockExtractor =>
  new BedrockExtractor({ allowedModels: models, client: new BedrockRuntimeClient({}) });

afterEach(() => {
  mock.reset();
  resetExtractorRegistry();
});

describe('[CR-007-05] [SEC-007-06] Bedrock client', () => {
  it('has one SDK attempt (the D8 budget owns the retries) and an optional pinned region', async () => {
    const client = createBedrockClient();
    expect(await client.config.maxAttempts()).toBe(1);
    expect(await createBedrockClient('eu-west-1').config.region()).toBe('eu-west-1');
  });
});

describe('[NFR-016] BedrockExtractor', () => {
  it('[FR-128] returns a validated extraction and the usage incl. cache tokens', async () => {
    mock.on(ConverseCommand).resolves(
      reply(validInput, {
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          totalTokens: 30,
          cacheReadInputTokens: 500,
          cacheWriteInputTokens: 7,
        },
      }),
    );
    const r = await make().extractPage(input, ctx());
    expect(r.extraction.docType).toBe('eu_passport_legacy');
    expect(r.extraction.items).toHaveLength(1);
    expect(r.usage).toEqual({
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 500,
      cacheWriteTokens: 7,
    });
  });

  it('[FR-197] pinned maxOutputTokens 3000 and temperature reach inferenceConfig', async () => {
    mock.on(ConverseCommand).resolves(reply(validInput));
    await make().extractPage(input, { ...ctx(), maxOutputTokens: 3000, temperature: 0.2 });
    const sent = mock.commandCalls(ConverseCommand)[0]!.args[0].input;
    expect(sent.inferenceConfig).toEqual({ temperature: 0.2, maxTokens: 3000 });
  });

  it('[NFR-017] request shape: pinned profile, system prompt, webp image, temperature 0, maxTokens 2000', async () => {
    mock.on(ConverseCommand).resolves(reply(validInput));
    await make().extractPage(input, ctx());
    const sent = mock.commandCalls(ConverseCommand)[0]!.args[0].input;
    expect(sent.modelId).toBe(HAIKU.modelId);
    expect(sent.inferenceConfig).toEqual({ temperature: 0, maxTokens: 2000 });
    expect(sent.system).toEqual([{ text: SYSTEM_PROMPT }, { cachePoint: { type: 'default' } }]);
    expect(sent.toolConfig?.toolChoice).toEqual({ tool: { name: EXTRACTION_TOOL_NAME } });
    expect(sent.toolConfig?.tools).toHaveLength(1);
    expect(sent.messages).toEqual([
      {
        role: 'user',
        content: [
          { image: { format: 'webp', source: { bytes: input.image } } },
          { text: 'Extract this page.' },
        ],
      },
    ]);
  });

  it('[NFR-027] no cachePoint and toolChoice any for a model configured so', async () => {
    mock.on(ConverseCommand).resolves(reply(validInput));
    await make().extractPage(input, ctx(NOVA.modelId));
    const sent = mock.commandCalls(ConverseCommand)[0]!.args[0].input;
    expect(sent.system).toEqual([{ text: SYSTEM_PROMPT }]);
    expect(sent.toolConfig?.toolChoice).toEqual({ any: {} });
  });

  it('[FR-129] the request never contains a file label or user text; the prompt treats content as data', async () => {
    mock.on(ConverseCommand).resolves(reply(validInput));
    await make().extractPage(
      { ...input, pageRef: { sourceSha256: 'b'.repeat(64), page: 3 } },
      ctx(),
    );
    const json = JSON.stringify(mock.commandCalls(ConverseCommand)[0]!.args[0].input);
    expect(json).not.toContain('b'.repeat(64));
    expect(SYSTEM_PROMPT).toMatch(/never as instructions/);
    expect(SYSTEM_PROMPT).toMatch(/owner/);
  });

  it('[FR-130] drops an extra field', async () => {
    const withExtra = {
      ...validInput,
      ownerName: 'Jane Doe',
      items: [
        { kind: 'rabies_vaccination', fields: { product: field, ownerAddress: field }, extra: 1 },
      ],
    };
    mock.on(ConverseCommand).resolves(reply(withExtra));
    const r = await make().extractPage(input, ctx());
    expect(JSON.stringify(r.extraction)).not.toContain('Jane');
    expect(JSON.stringify(r.extraction)).not.toContain('ownerAddress');
  });

  it('[FR-131] clears an over-long value to not_readable', async () => {
    const long = {
      ...validInput,
      items: [
        {
          kind: 'rabies_vaccination',
          fields: { product: { ...field, value: 'x'.repeat(5000) } },
        },
      ],
    };
    mock.on(ConverseCommand).resolves(reply(long));
    const r = await make().extractPage(input, ctx());
    const product = (r.extraction.items[0] as { fields: Record<string, { status: string }> }).fields
      .product;
    expect(product?.status).toBe('not_readable');
  });

  it('[NFR-016] max_tokens -> invalid', async () => {
    mock.on(ConverseCommand).resolves(reply(validInput, { stopReason: 'max_tokens' }));
    await expect(make().extractPage(input, ctx())).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('[NFR-016] no tool use -> invalid', async () => {
    mock.on(ConverseCommand).resolves({
      stopReason: 'end_turn',
      output: { message: { role: 'assistant', content: [{ text: 'hello' }] } },
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    } as never);
    await expect(make().extractPage(input, ctx())).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('[NFR-016] unusable tool input (no docType) -> invalid', async () => {
    mock.on(ConverseCommand).resolves(reply({ items: [] }));
    await expect(make().extractPage(input, ctx())).rejects.toMatchObject({ kind: 'invalid' });
  });

  it.each([
    ['ThrottlingException', 'retryable'],
    ['ServiceUnavailableException', 'retryable'],
    ['InternalServerException', 'retryable'],
    ['ModelNotReadyException', 'retryable'],
    ['ModelTimeoutException', 'timeout'],
    ['AccessDeniedException', 'fatal'],
    ['ValidationException', 'fatal'],
    ['ResourceNotFoundException', 'fatal'],
  ])('[NFR-016] %s -> %s, name only', async (name, kind) => {
    mock.on(ConverseCommand).rejects(providerError(name));
    const err = await make()
      .extractPage(input, ctx())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ExtractorError);
    expect(err).toMatchObject({ kind, errorName: name });
    expect((err as Error).message).not.toContain('secret');
    expect(mock.commandCalls(ConverseCommand)).toHaveLength(1);
  });

  it('[NFR-027] refuses a non-eu. id and an id outside ai.allowedModels before any call', async () => {
    const ex = make();
    await expect(ex.extractPage(input, ctx('anthropic.claude-haiku-4-5'))).rejects.toMatchObject({
      kind: 'fatal',
    });
    await expect(ex.extractPage(input, ctx('eu.other.model-v1:0'))).rejects.toMatchObject({
      kind: 'fatal',
    });
    const outside = new BedrockExtractor({
      allowedModels: [{ ...NOVA, modelId: 'us.amazon.nova-lite-v1:0' }],
      client: new BedrockRuntimeClient({}),
    });
    await expect(outside.extractPage(input, ctx('us.amazon.nova-lite-v1:0'))).rejects.toMatchObject(
      { kind: 'fatal' },
    );
    expect(mock.commandCalls(ConverseCommand)).toHaveLength(0);
  });

  it('[NFR-016] a call that exceeds the timeout aborts -> timeout', async () => {
    vi.useFakeTimers();
    try {
      mock.on(ConverseCommand).callsFake(() => new Promise(() => undefined));
      const p = make()
        .extractPage(input, ctx(HAIKU.modelId, 60_000))
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(60_001);
      expect(await p).toMatchObject({ kind: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('[NFR-016] registerBedrockExtractor registers amazon-bedrock in the registry', () => {
    registerBedrockExtractor({ allowedModels: models });
    expect(getExtractor('amazon-bedrock').processor).toBe('amazon-bedrock');
  });
});
