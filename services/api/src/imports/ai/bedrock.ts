// BedrockExtractor (D7, D8, D9) [NFR-016] [NFR-017] [NFR-027] [FR-128] [FR-129] [FR-130] [FR-131].
// One `ConverseCommand` per page through the pinned `eu.` inference profile, one forced tool, temperature 0.
// No retry here (retry.ts does it). Never logs the prompt, the image or the model output: ids, model, tokens,
// stop reason and latency only. Needs only `bedrock:InvokeModel` (Converse is authorised by InvokeModel).
import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type ConverseCommandInput,
  type ConverseCommandOutput,
  type SystemContentBlock,
  type ToolChoice,
} from '@aws-sdk/client-bedrock-runtime';
import {
  EXTRACTION_TOOL_NAME,
  extractionToolSchema,
  sanitiseExtraction,
} from '@truffe-pet-health/shared/imports/extraction';
import { logger } from '../../platform/logger.ts';
import {
  ExtractorError,
  type ExtractContext,
  type ExtractionResult,
  type ExtractPageInput,
  type PageExtractor,
  type Processor,
  type TokenUsage,
} from './extractor.ts';
import { findModel, type AllowedModel } from './pricing.ts';
import { SYSTEM_PROMPT, USER_INSTRUCTION } from './prompt.ts';
import { registerExtractor } from './registry.ts';

export const MAX_OUTPUT_TOKENS = 2_000;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const ALLOWED_MODELS_ENV = 'AI_ALLOWED_MODELS';

const RETRYABLE_NAMES = new Set([
  'ThrottlingException',
  'ServiceUnavailableException',
  'InternalServerException',
  'ModelNotReadyException',
  'ModelErrorException',
  'ModelStreamErrorException',
  'ServiceQuotaExceededException',
  'TimeoutError',
  'RequestTimeout',
  'NetworkingError',
]);
const TIMEOUT_NAMES = new Set(['ModelTimeoutException', 'AbortError']);
const FATAL_NAMES = new Set([
  'ValidationException',
  'AccessDeniedException',
  'ResourceNotFoundException',
  'UnrecognizedClientException',
  'ExpiredTokenException',
]);

const FORMATS = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpeg' } as const;

/** Maps a provider error to the D8 kind. Only the error name is kept. Unknown names are retried (bounded). */
export function mapProviderError(err: unknown): ExtractorError {
  if (err instanceof ExtractorError) return err;
  const raw = (err as { name?: unknown } | null)?.name;
  const name = typeof raw === 'string' && /^[A-Za-z0-9_.]{1,80}$/.test(raw) ? raw : 'UnknownError';
  if (TIMEOUT_NAMES.has(name)) return new ExtractorError('timeout', name);
  if (FATAL_NAMES.has(name)) return new ExtractorError('fatal', name);
  if (RETRYABLE_NAMES.has(name)) return new ExtractorError('retryable', name);
  const status = (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata
    ?.httpStatusCode;
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) {
    return new ExtractorError('fatal', name);
  }
  return new ExtractorError('retryable', name);
}

/**
 * The Bedrock runtime client of the extractor. `maxAttempts: 1`: the D8 budget (`ai/retry.ts`, 4 attempts per page) is the
 * only retry policy, so the SDK's standard retries (3 attempts inside each of ours) never multiply it (CR-007-05).
 * Creating a client makes no call. `region` is pinned by the owner-run benchmark (SEC-007-06).
 */
export const createBedrockClient = (region?: string): BedrockRuntimeClient =>
  new BedrockRuntimeClient({ maxAttempts: 1, ...(region !== undefined && { region }) });

export interface BedrockExtractorOptions {
  /** `ai.allowedModels` (the IAM source). Default: JSON in the `AI_ALLOWED_MODELS` env var (set by CDK). */
  allowedModels?: readonly AllowedModel[];
  client?: BedrockRuntimeClient;
}

function allowedModelsFromEnv(env: NodeJS.ProcessEnv = process.env): readonly AllowedModel[] {
  const raw = env[ALLOWED_MODELS_ENV];
  if (raw === undefined || raw === '') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AllowedModel[]) : [];
  } catch {
    return [];
  }
}

const num = (n: number | undefined): number => (Number.isFinite(n) && (n ?? 0) > 0 ? (n ?? 0) : 0);

export class BedrockExtractor implements PageExtractor {
  readonly processor: Processor = 'amazon-bedrock';
  private readonly options: BedrockExtractorOptions;
  private client: BedrockRuntimeClient | undefined;

  constructor(options: BedrockExtractorOptions = {}) {
    this.options = options;
    this.client = options.client;
  }

  /** Builds the Converse request. Exported for contract snapshots (T033). */
  buildRequest(
    model: AllowedModel,
    input: ExtractPageInput,
    modelId: string,
    settings: { maxOutputTokens?: number; temperature?: number } = {},
  ): ConverseCommandInput {
    const system: SystemContentBlock[] = [{ text: SYSTEM_PROMPT }];
    if (model.supportsCachePoint) system.push({ cachePoint: { type: 'default' } });
    const toolChoice: ToolChoice =
      model.toolChoice === 'tool' ? { tool: { name: EXTRACTION_TOOL_NAME } } : { any: {} };
    const content: ContentBlock[] = [
      { image: { format: FORMATS[input.mime], source: { bytes: input.image } } },
      { text: USER_INSTRUCTION },
    ];
    return {
      modelId,
      system,
      messages: [{ role: 'user', content }],
      inferenceConfig: {
        temperature: settings.temperature ?? 0,
        maxTokens: settings.maxOutputTokens ?? MAX_OUTPUT_TOKENS,
      },
      toolConfig: {
        tools: [
          {
            toolSpec: {
              name: EXTRACTION_TOOL_NAME,
              description: 'Report the structured content of the page.',
              inputSchema: { json: extractionToolSchema() as never },
            },
          },
        ],
        toolChoice,
      },
    };
  }

  async extractPage(input: ExtractPageInput, context: ExtractContext): Promise<ExtractionResult> {
    const models = this.options.allowedModels ?? allowedModelsFromEnv();
    const model = context.modelId.startsWith('eu.')
      ? findModel(models, context.modelId)
      : undefined;
    if (model === undefined) throw new ExtractorError('fatal', 'ModelNotAllowed');

    const command = new ConverseCommand(
      this.buildRequest(model, input, context.modelId, {
        ...(context.maxOutputTokens !== undefined && { maxOutputTokens: context.maxOutputTokens }),
        ...(context.temperature !== undefined && { temperature: context.temperature }),
      }),
    );
    const client = (this.client ??= createBedrockClient());
    const timeoutMs = context.timeoutMs > 0 ? context.timeoutMs : DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const aborted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ExtractorError('timeout', 'AbortError'));
      }, timeoutMs);
    });
    const started = Date.now();
    let out: ConverseCommandOutput;
    try {
      out = await Promise.race([client.send(command, { abortSignal: controller.signal }), aborted]);
    } catch (err) {
      const mapped = mapProviderError(err);
      logger.warn('imports.bedrock.failed', {
        correlationId: context.correlationId,
        modelId: context.modelId,
        kind: mapped.kind,
        errorName: mapped.errorName,
        latencyMs: Date.now() - started,
      });
      throw mapped;
    } finally {
      clearTimeout(timer);
    }

    const usage: TokenUsage = {
      inputTokens: num(out.usage?.inputTokens),
      outputTokens: num(out.usage?.outputTokens),
    };
    const cacheRead = num(out.usage?.cacheReadInputTokens);
    const cacheWrite = num(out.usage?.cacheWriteInputTokens);
    if (cacheRead > 0) usage.cacheReadTokens = cacheRead;
    if (cacheWrite > 0) usage.cacheWriteTokens = cacheWrite;
    logger.info('imports.bedrock.done', {
      correlationId: context.correlationId,
      modelId: context.modelId,
      stopReason: out.stopReason,
      latencyMs: Date.now() - started,
      ...usage,
    });

    if (out.stopReason === 'max_tokens') throw new ExtractorError('invalid', 'max_tokens');
    const toolUse = out.output?.message?.content?.find(
      (b) => b.toolUse?.name === EXTRACTION_TOOL_NAME,
    )?.toolUse;
    if (toolUse === undefined) throw new ExtractorError('invalid', 'NoToolUse');
    const extraction = sanitiseExtraction(toolUse.input);
    if (extraction === undefined) throw new ExtractorError('invalid', 'InvalidOutput');
    return { extraction, usage };
  }
}

/** Registers the Bedrock extractor (D6). Called explicitly by the worker entry (T017). */
export function registerBedrockExtractor(options: BedrockExtractorOptions = {}): void {
  registerExtractor('amazon-bedrock', () => new BedrockExtractor(options));
}
