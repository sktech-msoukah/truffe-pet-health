// DISC-2 processor and region safeguard (spec 008 CL-16) [FR-199] [NFR-027] [NFR-033].
// The processor and the region are code, never runtime configuration: changing them forces a new `disc2` manifest entry.
// Pure TypeScript (no Node API).
import { sha256Hex } from '../model/keys.ts';

export interface AiProcessor {
  readonly id: string;
  readonly displayName: string;
  /** Region class shown to the user (`legal.regions.<region>`), not an AWS region name. */
  readonly region: string;
}

export const AI_PROCESSOR = {
  id: 'amazon-bedrock',
  displayName: 'Amazon Bedrock (Amazon Web Services)',
  region: 'eu',
} as const satisfies AiProcessor;

/** SHA-256 (hex) of `id|region`: the value carried by the `disc2` manifest entry parameters. */
export function processorFingerprint(
  processor: Pick<AiProcessor, 'id' | 'region'> = AI_PROCESSOR,
): string {
  return sha256Hex(`${processor.id}|${processor.region}`);
}
