// Page extractor contract of 007 (CL-31, D6, D7, D8) [NFR-016] [NFR-017] [NFR-027] [FR-133].
// Two implementations: FakePageExtractor (fake.ts) and BedrockExtractor (bedrock.ts, T011).
// Nothing here logs or carries extracted values, labels, S3 keys or model output (CL-32).
import type { ExtractionPage } from '@truffe-pet-health/shared/imports/extraction';

/** Value of `META.processor`, pinned at submit. */
export const PROCESSORS = ['fake', 'amazon-bedrock'] as const;
export type Processor = (typeof PROCESSORS)[number];

/**
 * Failure kinds (D8).
 *  - retryable: throttling, 5xx, model not ready, network. Retried up to 3 times with backoff (retry.ts).
 *  - timeout: client timeout or ModelTimeoutException. Page fails `ai_timeout`, not retried.
 *  - invalid: no tool use, `max_tokens`, unusable output. Retried once. Page fails `ai_invalid_output`.
 *  - fatal: configuration error (Validation, AccessDenied, ResourceNotFound, refused model id). Page fails
 *    `ai_unavailable` at once.
 */
export const EXTRACTOR_ERROR_KINDS = ['retryable', 'timeout', 'invalid', 'fatal'] as const;
export type ExtractorErrorKind = (typeof EXTRACTOR_ERROR_KINDS)[number];

/** Page failure codes (limits.ts `ai_*` reasons). */
export type ExtractorFailureCode = 'ai_unavailable' | 'ai_timeout' | 'ai_invalid_output';

export class ExtractorError extends Error {
  readonly kind: ExtractorErrorKind;
  /** Provider error name only (e.g. `ThrottlingException`), never a message with content. */
  readonly errorName: string;
  /** Attempts made when the retry helper gave up (set by `retryExtraction`). */
  attempts = 1;
  /** The retry helper would have retried this error but the run was aborted (CR-007-26). */
  cutShort = false;

  constructor(kind: ExtractorErrorKind, errorName: string) {
    super(`extractor ${kind}: ${errorName}`);
    this.name = 'ExtractorError';
    this.kind = kind;
    this.errorName = errorName;
  }
}

/** Maps a final extractor error to the page failure code stored on `PAGE#` / `FILE#` (D8). */
export const failureCodeOf = (kind: ExtractorErrorKind): ExtractorFailureCode =>
  kind === 'timeout' ? 'ai_timeout' : kind === 'invalid' ? 'ai_invalid_output' : 'ai_unavailable';

export interface PageRef {
  /** `FILE#.sourceSha256` of the uploaded source file (the key of the fake fixtures). */
  sourceSha256: string;
  /** 1-based page number within the source file. */
  page: number;
}

export interface ExtractPageInput {
  /** The page image sent to the model (WebP bytes). */
  image: Uint8Array;
  mime: 'image/webp' | 'image/png' | 'image/jpeg';
  pageRef: PageRef;
}

export interface ExtractContext {
  /** Pinned `META.modelId` (an `eu.` inference profile id of `ai.allowedModels`). */
  modelId: string;
  timeoutMs: number;
  correlationId: string;
  /** The import the page belongs to (keys the fake extractor's scripted attempt counters). */
  importId?: string;
  /** Pinned `META.modelSettings` (008 CL-07). Absent: the 007 request (2,000 tokens, temperature 0). */
  maxOutputTokens?: number;
  temperature?: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  /** Tokens read from the prompt cache (billed at the `cacheRead` price). */
  cacheReadTokens?: number;
  /** Tokens written to the prompt cache (billed at the `cacheWrite` price). */
  cacheWriteTokens?: number;
}

export interface ExtractionResult {
  /** Already validated with the CL-09 schema and caps. */
  extraction: ExtractionPage;
  usage: TokenUsage;
}

export interface PageExtractor {
  readonly processor: Processor;
  extractPage(input: ExtractPageInput, context: ExtractContext): Promise<ExtractionResult>;
}

/** Factory registered per processor (D6). */
export type ExtractorFactory = () => PageExtractor;
