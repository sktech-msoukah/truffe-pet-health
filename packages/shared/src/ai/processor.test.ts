import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AI_PROCESSOR, processorFingerprint } from './processor.ts';

describe('[FR-199] DISC-2 processor safeguard (CL-16)', () => {
  it('[FR-199] the processor is Amazon Bedrock in the eu region class', () => {
    expect(AI_PROCESSOR).toEqual({
      id: 'amazon-bedrock',
      displayName: 'Amazon Bedrock (Amazon Web Services)',
      region: 'eu',
    });
  });
  it('[FR-199] the fingerprint is the stable SHA-256 of `id|region`', () => {
    const expected = createHash('sha256').update('amazon-bedrock|eu').digest('hex');
    expect(processorFingerprint()).toBe(expected);
    expect(processorFingerprint()).toBe(processorFingerprint(AI_PROCESSOR));
  });
  it('[FR-199] changing the processor or the region changes the fingerprint', () => {
    expect(processorFingerprint({ id: 'other', region: 'eu' })).not.toBe(processorFingerprint());
    expect(processorFingerprint({ id: 'amazon-bedrock', region: 'us' })).not.toBe(
      processorFingerprint(),
    );
  });
});
