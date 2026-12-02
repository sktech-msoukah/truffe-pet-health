import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FAKE_CLAMD_PROCESS_SCRIPT,
  startFakeClamd,
  tempSocketPath,
  type FakeClamd,
} from '../test/fake-clamd.ts';
import {
  ClamdClient,
  clamdOptionsFromEnv,
  parseScanReply,
  parseVersion,
  verdictToScanStatus,
  type ClamdOptions,
} from './clamd-client.ts';
import { AvErrorCode, ClamdError } from './errors.ts';

const fakes: FakeClamd[] = [];
const clients: ClamdClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.stop();
  for (const fake of fakes.splice(0)) await fake.close();
  vi.restoreAllMocks();
});

function options(overrides: Partial<ClamdOptions>): ClamdOptions {
  const socketPath = overrides.socketPath ?? tempSocketPath();
  return {
    socketPath,
    command: process.execPath,
    // The fake binary listens on the socket path given as its first argument.
    args: ['-e', FAKE_CLAMD_PROCESS_SCRIPT, socketPath],
    chunkSize: 64 * 1024,
    timeoutMs: 2_000,
    startTimeoutMs: 10_000,
    pollIntervalMs: 50,
    ...overrides,
  };
}

/** Client bound to an in-process fake clamd; `start()` is a no-op (the fake is already up). */
async function connected(
  fakeOptions: Parameters<typeof startFakeClamd>[0] = {},
  overrides: Partial<ClamdOptions> = {},
): Promise<{ client: ClamdClient; fake: FakeClamd }> {
  const fake = await startFakeClamd(fakeOptions);
  fakes.push(fake);
  const client = new ClamdClient(options({ socketPath: fake.socketPath, ...overrides }));
  clients.push(client);
  vi.spyOn(client, 'start').mockResolvedValue();
  return { client, fake };
}

async function rejection(promise: Promise<unknown>): Promise<ClamdError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ClamdError);
  return error as ClamdError;
}

describe('[PLT-05] [PFR-009] clamd reply parsing (data-model §2.1)', () => {
  it('[PFR-009] maps `stream: OK` to clean', () => {
    const verdict = parseScanReply('stream: OK\0');
    expect(verdict).toEqual({ result: 'OK' });
    expect(verdictToScanStatus(verdict)).toBe('clean');
  });

  it('[PFR-009] maps `Eicar-Test-Signature FOUND` to infected with the signature', () => {
    const verdict = parseScanReply('stream: Eicar-Test-Signature FOUND\0');
    expect(verdict).toEqual({ result: 'FOUND', signature: 'Eicar-Test-Signature' });
    expect(verdictToScanStatus(verdict)).toBe('infected');
  });

  it('[PFR-009] strips the ExtendedDetectionInfo `(md5:size)` suffix', () => {
    expect(
      parseScanReply('stream: Eicar-Test-Signature(44d88612fea8a8f36de82e1278abb02f:68) FOUND'),
    ).toEqual({ result: 'FOUND', signature: 'Eicar-Test-Signature' });
  });

  it('[PFR-009] maps encrypted PDFs to infected (AlertEncrypted)', () => {
    expect(verdictToScanStatus(parseScanReply('stream: Heuristics.Encrypted.PDF FOUND'))).toBe(
      'infected',
    );
  });

  it('[PFR-009] maps Heuristics.Limits.Exceeded* to error', () => {
    const verdict = parseScanReply('stream: Heuristics.Limits.Exceeded.MaxFileSize FOUND');
    expect(verdictToScanStatus(verdict)).toBe('error');
  });

  it('[PFR-009] truncates signatures to the contract maximum (256)', () => {
    const verdict = parseScanReply(`stream: ${'A'.repeat(400)} FOUND`);
    expect(verdict.result === 'FOUND' && verdict.signature.length).toBe(256);
  });

  it('[PFR-009] throws CLAMD_ERROR on an `ERROR` reply (no tag)', () => {
    expect(() => parseScanReply('INSTREAM size limit exceeded. ERROR\0')).toThrow(
      expect.objectContaining({ code: AvErrorCode.CLAMD_ERROR }) as Error,
    );
  });

  it('[PFR-009] throws CLAMD_ERROR on an unexpected reply', () => {
    expect(() => parseScanReply('garbage')).toThrow(/unexpected reply/);
  });

  it('[PFR-009] parses VERSION into the scan-engine and scan-db tag values', () => {
    expect(parseVersion('ClamAV 1.5.5/27480/Thu Nov 27 09:00:00 2026\0')).toEqual({
      engine: 'clamav-1.5.5',
      dbVersion: 'daily-27480',
    });
    expect(parseVersion('ClamAV 1.5.5')).toEqual({ engine: 'clamav-1.5.5' });
    expect(() => parseVersion('nope')).toThrow(ClamdError);
  });

  it('[PFR-009] reads the socket and config file from the image env (Dockerfile)', () => {
    const fromEnv = clamdOptionsFromEnv({
      CLAMD_SOCKET: '/tmp/x.sock',
      CLAMD_CONFIG_FILE: '/var/task/config/clamd.conf',
    });
    expect(fromEnv.socketPath).toBe('/tmp/x.sock');
    expect(fromEnv.command).toBe('clamd');
    expect(fromEnv.args).toEqual(['--config-file=/var/task/config/clamd.conf']);
    expect(clamdOptionsFromEnv({}).socketPath).toBe('/tmp/clamd.sock');
  });
});

describe('[PLT-05] [PFR-009] INSTREAM over the local socket', () => {
  it('[PFR-009] answers clean for a clean stream', async () => {
    const { client, fake } = await connected();
    await expect(client.scan(Readable.from([Buffer.from('hello')]))).resolves.toEqual({
      result: 'OK',
    });
    expect(fake.requests[0]?.command).toBe('INSTREAM');
    expect(fake.requests[0]?.terminated).toBe(true);
  });

  it('[PFR-009] answers infected for the EICAR stream', async () => {
    const { client } = await connected();
    const verdict = await client.scan(Readable.from(['X5O!P%@AP...EICAR-STANDARD...']));
    expect(verdictToScanStatus(verdict)).toBe('infected');
  });

  it('[PFR-009] frames chunks of at most chunkSize bytes, then a zero-length terminator', async () => {
    const { client, fake } = await connected({}, { chunkSize: 1024 });
    const body = Buffer.alloc(2_500, 7);
    const tail = new Uint8Array([1, 2, 3]);
    await client.scan(Readable.from([body, tail]));
    const request = fake.requests[0];
    expect(request?.chunkSizes).toEqual([1024, 1024, 452, 3]);
    expect(request?.payload).toEqual(Buffer.concat([body, tail]));
    expect(request?.terminated).toBe(true);
  });

  it('[PFR-009] streams a large body with backpressure', async () => {
    const { client, fake } = await connected();
    const parts = Array.from({ length: 64 }, () => Buffer.alloc(256 * 1024, 1));
    await expect(client.scan(Readable.from(parts))).resolves.toEqual({ result: 'OK' });
    expect(fake.requests[0]?.payload.length).toBe(64 * 256 * 1024);
  });

  it('[PFR-009] rejects with CLAMD_ERROR when clamd answers `ERROR`', async () => {
    const { client } = await connected({ reply: () => 'stream: Can not open file ERROR' });
    const error = await rejection(client.scan(Readable.from(['x'])));
    expect(error.code).toBe(AvErrorCode.CLAMD_ERROR);
  });

  it('[PFR-009] keeps the clamd reply when clamd closes early (size limit)', async () => {
    const { client } = await connected(
      { reply: () => 'INSTREAM size limit exceeded. ERROR', replyAfterBytes: 1 },
      { chunkSize: 16 * 1024 },
    );
    const parts = Array.from({ length: 256 }, () => Buffer.alloc(64 * 1024, 2));
    const error = await rejection(client.scan(Readable.from(parts)));
    expect(error.code).toBe(AvErrorCode.CLAMD_ERROR);
    expect(error.message).toContain('size limit');
  });

  it('[PFR-009] releases the source stream when clamd closes early (CR-02)', async () => {
    const { client } = await connected(
      { reply: () => 'INSTREAM size limit exceeded. ERROR', replyAfterBytes: 1 },
      { chunkSize: 16 * 1024 },
    );
    const parts = Array.from({ length: 512 }, () => Buffer.alloc(64 * 1024, 2));
    const source = Readable.from(parts);
    const error = await rejection(client.scan(source));
    expect(error.code).toBe(AvErrorCode.CLAMD_ERROR);
    await vi.waitFor(() => {
      expect(source.destroyed).toBe(true);
    });
  });

  it('[PFR-009] times out when clamd never answers', async () => {
    const { client } = await connected({ reply: () => null }, { timeoutMs: 200 });
    const error = await rejection(client.scan(Readable.from(['x'])));
    expect(error.code).toBe(AvErrorCode.CLAMD_TIMEOUT);
  });

  it('[PFR-009] reports CLAMD_UNAVAILABLE when nothing listens', async () => {
    const client = new ClamdClient(options({}));
    vi.spyOn(client, 'start').mockResolvedValue();
    const error = await rejection(client.scan(Readable.from(['x'])));
    expect(error.code).toBe(AvErrorCode.CLAMD_UNAVAILABLE);
  });

  it('[PFR-009] surfaces the source stream error when the S3 body fails', async () => {
    const { client } = await connected({ reply: () => null });
    async function* failing(): AsyncGenerator<Buffer> {
      yield Buffer.from('a');
      await Promise.resolve();
      throw new Error('body failed');
    }
    await expect(client.scan(failing())).rejects.toThrow('body failed');
  });

  it('[PFR-009] rejects an empty reply as unexpected', async () => {
    const { client } = await connected({ reply: () => '' });
    const error = await rejection(client.scan(Readable.from(['x'])));
    expect(error.code).toBe(AvErrorCode.CLAMD_ERROR);
  });

  it('[PFR-009] rejects with CLAMD_UNAVAILABLE when clamd closes without a reply', async () => {
    const { client } = await connected({ reply: () => null, replyAfterBytes: 1 });
    const error = await rejection(client.scan(Readable.from(['x'])));
    expect(error.code).toBe(AvErrorCode.CLAMD_UNAVAILABLE);
  });

  it('[PFR-009] [PFR-010] VERSION, PING and RELOAD', async () => {
    const { client, fake } = await connected();
    await expect(client.ping()).resolves.toBe(true);
    await expect(client.version()).resolves.toEqual({
      engine: 'clamav-1.5.5',
      dbVersion: 'daily-27480',
    });
    await expect(client.reload()).resolves.toBeUndefined();
    expect(fake.requests.map((request) => request.command)).toEqual(['PING', 'VERSION', 'RELOAD']);
  });

  it('[PFR-010] rejects a refused RELOAD', async () => {
    const { client } = await connected({ reply: () => 'COMMAND READ TIMED OUT' });
    const error = await rejection(client.reload());
    expect(error.code).toBe(AvErrorCode.CLAMD_ERROR);
  });
});

describe('[PLT-05] [PFR-009] clamd process lifecycle (once per container)', () => {
  it('[PFR-009] starts clamd once and waits for the socket to answer PING', async () => {
    const client = new ClamdClient(options({}));
    clients.push(client);
    await Promise.all([client.start(), client.start()]);
    await expect(client.ping()).resolves.toBe(true);
    await client.start();
  });

  it('[PFR-009] fails with CLAMD_START_FAILED when clamd exits, then retries on the next call', async () => {
    const client = new ClamdClient(options({ args: ['-e', 'process.exit(3)'] }));
    clients.push(client);
    const error = await rejection(client.start());
    expect(error.code).toBe(AvErrorCode.CLAMD_START_FAILED);
    expect(error.message).toContain('exit code 3');
    await expect(client.start()).rejects.toBeInstanceOf(ClamdError);
  });

  it('[PFR-009] fails with CLAMD_START_FAILED when the binary is missing', async () => {
    const client = new ClamdClient(options({ command: 'truffe-no-such-clamd-binary', args: [] }));
    clients.push(client);
    const error = await rejection(client.start());
    expect(error.code).toBe(AvErrorCode.CLAMD_START_FAILED);
  });

  it('[PFR-009] fails with CLAMD_START_FAILED when the socket is not ready in time', async () => {
    const client = new ClamdClient(
      options({ args: ['-e', 'setTimeout(() => {}, 30000)'], startTimeoutMs: 300 }),
    );
    clients.push(client);
    const error = await rejection(client.start());
    expect(error.message).toContain('not ready in time');
  });
});

describe('[PLT-05] [PFR-009] clamd reply classification (gap cases)', () => {
  it.each([
    'Heuristics.Limits.Exceeded',
    'Heuristics.Limits.Exceeded.MaxRecursion',
    'Heuristics.Limits.Exceeded.MaxFiles',
    'Heuristics.Limits.Exceeded.MaxScanSize',
  ])('[PFR-009] maps %s to error, not infected', (signature) => {
    const verdict = parseScanReply(`stream: ${signature} FOUND\0`);
    expect(verdict).toEqual({ result: 'FOUND', signature });
    expect(verdictToScanStatus(verdict)).toBe('error');
  });

  it.each(['Heuristics.Encrypted.PDF', 'Heuristics.Encrypted.Zip', 'Heuristics.Encrypted.DOC'])(
    '[PFR-009] maps %s to infected',
    (signature) => {
      expect(verdictToScanStatus(parseScanReply(`stream: ${signature} FOUND\0`))).toBe('infected');
    },
  );

  it('[PFR-009] only a leading Heuristics.Limits.Exceeded prefix means error', () => {
    const verdict = parseScanReply('stream: Win.Test.Heuristics.Limits.Exceeded-1 FOUND');
    expect(verdictToScanStatus(verdict)).toBe('infected');
  });

  it('[PFR-009] strips the extended detection info from a limits signature too', () => {
    const verdict = parseScanReply(
      'stream: Heuristics.Limits.Exceeded.MaxFileSize(44d88612fea8a8f36de82e1278abb02f:10) FOUND',
    );
    expect(verdict).toEqual({
      result: 'FOUND',
      signature: 'Heuristics.Limits.Exceeded.MaxFileSize',
    });
  });

  it('[PFR-009] accepts a reply without the `stream:` prefix and with whitespace', () => {
    expect(parseScanReply('  OK \0')).toEqual({ result: 'OK' });
    expect(parseScanReply('Some.Sig FOUND')).toEqual({ result: 'FOUND', signature: 'Some.Sig' });
  });

  it('[PFR-009] caps the ERROR detail of the message at 200 characters', () => {
    let caught: unknown;
    try {
      parseScanReply(`${'x'.repeat(400)} ERROR`);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ClamdError);
    expect((caught as ClamdError).message.length).toBeLessThan(260);
  });

  it('[PFR-009] never maps an ERROR reply to a verdict (no tag is written)', () => {
    expect(() => parseScanReply('stream: Heuristics.Limits.Exceeded ERROR')).toThrow(ClamdError);
  });
});

describe('[PLT-05] [PFR-009] INSTREAM framing and replies (gap cases)', () => {
  it('[PFR-009] classifies an encrypted PDF reply over the socket as infected', async () => {
    const { client } = await connected({ reply: () => 'stream: Heuristics.Encrypted.PDF FOUND' });
    const verdict = await client.scan(Readable.from([Buffer.from('%PDF-1.7 /Encrypt')]));
    expect(verdictToScanStatus(verdict)).toBe('infected');
  });

  it('[PFR-009] classifies a limits reply over the socket as error', async () => {
    const { client } = await connected({
      reply: () => 'stream: Heuristics.Limits.Exceeded.MaxFileSize FOUND',
    });
    const verdict = await client.scan(Readable.from([Buffer.from('big')]));
    expect(verdictToScanStatus(verdict)).toBe('error');
  });

  it('[PFR-009] sends only the zero-length terminator for an empty stream', async () => {
    const { client, fake } = await connected();
    await expect(client.scan(Readable.from([]))).resolves.toEqual({ result: 'OK' });
    expect(fake.requests[0]?.chunkSizes).toEqual([]);
    expect(fake.requests[0]?.payload.length).toBe(0);
    expect(fake.requests[0]?.terminated).toBe(true);
  });

  it('[PFR-009] splits an exact multiple of chunkSize without an empty chunk', async () => {
    const { client, fake } = await connected({}, { chunkSize: 512 });
    await client.scan(Readable.from([Buffer.alloc(1024, 9)]));
    expect(fake.requests[0]?.chunkSizes).toEqual([512, 512]);
    expect(fake.requests[0]?.terminated).toBe(true);
  });

  it('[PFR-009] frames string chunks by their UTF-8 byte length', async () => {
    const { client, fake } = await connected();
    await client.scan(Readable.from(['héllo']));
    expect(fake.requests[0]?.chunkSizes).toEqual([6]);
    expect(fake.requests[0]?.payload.toString('utf8')).toBe('héllo');
  });

  it('[PFR-009] respects the byte offset of a Uint8Array view', async () => {
    const { client, fake } = await connected();
    const backing = new Uint8Array([9, 9, 1, 2, 3, 9]);
    await client.scan(Readable.from([backing.subarray(2, 5)]));
    expect([...(fake.requests[0]?.payload ?? [])]).toEqual([1, 2, 3]);
  });

  it('[PFR-009] opens a fresh connection per scan', async () => {
    const { client, fake } = await connected();
    await client.scan(Readable.from(['a']));
    await client.scan(Readable.from(['b']));
    expect(fake.requests.map((request) => request.command)).toEqual(['INSTREAM', 'INSTREAM']);
  });
});
