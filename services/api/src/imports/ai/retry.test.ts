import { describe, expect, it, vi } from 'vitest';
import { ExtractorError } from './extractor.ts';
import { retryExtraction } from './retry.ts';

describe('[NFR-027] retry', () => {
  it('backs off 1 / 4 / 10 s with full jitter, then succeeds', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    let n = 0;
    const r = await retryExtraction(
      () => {
        n += 1;
        if (n < 4) throw new ExtractorError('retryable', 'ThrottlingException');
        return Promise.resolve('ok');
      },
      { sleep, random: () => 0.5 },
    );
    expect(r).toEqual({ value: 'ok', attempts: 4 });
    expect(sleep.mock.calls.map((c: unknown[]) => c[0] as number)).toEqual([500, 2_000, 5_000]);
  });
  it('[CR-007-04] an aborted signal ends the retries: no backoff, the last error is thrown', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    const controller = new AbortController();
    let n = 0;
    await expect(
      retryExtraction(
        () => {
          n += 1;
          controller.abort();
          throw new ExtractorError('retryable', 'ThrottlingException');
        },
        { sleep, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ kind: 'retryable', attempts: 1 });
    expect(n).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });
  it('gives up after 3 retries', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new ExtractorError('retryable', 'ServiceUnavailableException'));
    await expect(retryExtraction(fn, { sleep: () => Promise.resolve() })).rejects.toMatchObject({
      attempts: 4,
    });
    expect(fn).toHaveBeenCalledTimes(4);
  });
  it('retries invalid output once only', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new ExtractorError('invalid', 'MalformedOutput'));
    await expect(retryExtraction(fn, { sleep: () => Promise.resolve() })).rejects.toMatchObject({
      kind: 'invalid',
      attempts: 2,
    });
  });
  it('never retries timeout or fatal, and wraps unknown errors as fatal', async () => {
    for (const e of [
      new ExtractorError('timeout', 'ModelTimeoutException'),
      new ExtractorError('fatal', 'AccessDeniedException'),
    ]) {
      const fn = vi.fn<() => Promise<string>>().mockRejectedValue(e);
      await expect(retryExtraction(fn)).rejects.toMatchObject({ attempts: 1 });
      expect(fn).toHaveBeenCalledTimes(1);
    }
    await expect(retryExtraction(() => Promise.reject(new TypeError('x')))).rejects.toMatchObject({
      kind: 'fatal',
    });
  });
});
