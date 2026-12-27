import { describe, expect, it } from 'vitest';
import { ExtractorError, type ExtractContext, type ExtractPageInput } from './extractor.ts';
import { FakePageExtractor, loadFixtureSet } from './fake.ts';
import { retryExtraction } from './retry.ts';

const sha = (name: string): string => {
  const set = loadFixtureSet();
  const found = Object.entries(set).find(([, f]) => f.file === name);
  if (!found) throw new Error(`no fixture ${name}`);
  return found[0];
};
const ctx: ExtractContext = {
  modelId: 'eu.amazon.nova-lite-v1:0',
  timeoutMs: 60_000,
  correlationId: 'c1',
};
const input = (sourceSha256: string, page = 1): ExtractPageInput => ({
  image: new Uint8Array([1]),
  mime: 'image/webp',
  pageRef: { sourceSha256, page },
});

describe('[NFR-016] FakePageExtractor', () => {
  it('[FR-133] returns the fixture extraction with zero usage', async () => {
    const r = await new FakePageExtractor().extractPage(
      input(sha('passport-legacy-rabies.png')),
      ctx,
    );
    expect(r.extraction.items.length).toBeGreaterThan(0);
    expect(r.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('[NFR-016] unknown file gives other_or_unreadable', async () => {
    const r = await new FakePageExtractor().extractPage(input('0'.repeat(64)), ctx);
    expect(r.extraction).toEqual({ docType: 'other_or_unreadable', items: [] });
  });

  it('[NFR-016] a scripted "ServiceUnavailable x 4" gives 4 attempts then failure', async () => {
    const fake = new FakePageExtractor();
    const sleep = (): Promise<void> => Promise.resolve();
    await expect(
      retryExtraction(() => fake.extractPage(input(sha('always-unavailable.png')), ctx), { sleep }),
    ).rejects.toMatchObject({ kind: 'retryable', attempts: 4 });
  });

  it('[NFR-016] the scripted failures restart for each import on a warm extractor instance', async () => {
    const fake = new FakePageExtractor();
    const sleep = (): Promise<void> => Promise.resolve();
    const source = sha('always-unavailable.png');
    const run = (importId: string) =>
      retryExtraction(() => fake.extractPage(input(source), { ...ctx, importId }), { sleep });
    await expect(run('import-a')).rejects.toMatchObject({ kind: 'retryable', attempts: 4 });
    await expect(run('import-b')).rejects.toMatchObject({ kind: 'retryable', attempts: 4 });
  });

  it('[NFR-016] "malformed once" fails the first call only, then returns the extraction', async () => {
    const fake = new FakePageExtractor();
    const sleep = (): Promise<void> => Promise.resolve();
    const first = fake.extractPage(input(sha('prompt-injection.png')), ctx);
    await expect(first).rejects.toBeInstanceOf(ExtractorError);
    fake.reset();
    const r = await retryExtraction(
      () => fake.extractPage(input(sha('prompt-injection.png')), ctx),
      { sleep },
    );
    expect(r.attempts).toBe(2);
    expect(r.value.extraction.docType).toBe('vaccination_record');
  });

  it('[NFR-016] a fixture that breaks the schema is rejected as invalid', async () => {
    const fake = new FakePageExtractor({
      aa: { file: 'x', pages: [{ page: 1, extraction: { docType: 'nope', items: [] } }] },
    });
    await expect(fake.extractPage(input('aa'), ctx)).rejects.toMatchObject({ kind: 'invalid' });
  });
});
