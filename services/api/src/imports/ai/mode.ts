// Extractor mode (D17, CL-31) [NFR-017] [NFR-027]. prod always uses `amazon-bedrock`. dev uses `fake` unless the SSM
// String parameter holds `bedrock-until:<ISO instant>` in the future and at most 2 hours ahead; anything else
// (missing, expired, malformed, too far, read error) means `fake`. Cached 30 s. This module never opens a window.
import { getParameter } from '@aws-lambda-powertools/parameters/ssm';
import type { Processor } from './extractor.ts';

export const MODE_CACHE_MS = 30_000;
export const MAX_WINDOW_MS = 2 * 3_600_000;
const PREFIX = 'bedrock-until:';

/** Pure parser: the processor a raw parameter value means at `nowMs`. */
export function parseExtractorMode(raw: string | undefined, nowMs: number): Processor {
  if (!raw?.startsWith(PREFIX)) return 'fake';
  const iso = raw.slice(PREFIX.length).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(iso))
    return 'fake';
  const until = Date.parse(iso);
  if (!Number.isFinite(until)) return 'fake';
  return until > nowMs && until - nowMs <= MAX_WINDOW_MS ? 'amazon-bedrock' : 'fake';
}

export interface ModeDeps {
  env?: string;
  parameterName?: string;
  readParameter?: (name: string) => Promise<string | undefined>;
  now?: () => number;
}

let cache: { processor: Processor; at: number } | undefined;

const defaultRead = async (name: string): Promise<string | undefined> =>
  (await getParameter(name, { maxAge: 0 })) ?? undefined;

/** The processor to pin on a new import. */
export async function resolveProcessor(deps: ModeDeps = {}): Promise<Processor> {
  const env = deps.env ?? process.env.ENV_NAME ?? process.env.APP_ENV;
  if (env === 'prod') return 'amazon-bedrock';
  const now = (deps.now ?? Date.now)();
  if (cache !== undefined && now - cache.at < MODE_CACHE_MS) return cache.processor;
  const name = deps.parameterName ?? process.env.EXTRACTOR_MODE_PARAMETER;
  let processor: Processor = 'fake';
  if (name !== undefined && name !== '') {
    try {
      processor = parseExtractorMode(await (deps.readParameter ?? defaultRead)(name), now);
    } catch {
      processor = 'fake';
    }
  }
  cache = { processor, at: now };
  return processor;
}

/** Test helper. */
export function resetModeCache(): void {
  cache = undefined;
}
