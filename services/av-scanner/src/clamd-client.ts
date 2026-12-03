// Minimal clamd client [PLT-05] [PFR-009] (ADR-0009 §4, data-model §2.1).
// Own code instead of the npm `clamscan` package (last release 2.4.0 in Oct 2024, CommonJS, types
// only via @types/clamscan, does not manage the clamd process, folds clamd `ERROR` replies into
// generic exceptions, no chunk-size control). Protocol: clamd(8) "z" commands, NUL-terminated.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ScanStatus,
  SCAN_SIGNATURE_MAX_LENGTH,
} from '@truffe-pet-health/shared/events/scan-completed';
import { AvErrorCode, ClamdError } from './errors.ts';

export interface ClamdOptions {
  /** Unix socket (`LocalSocket` of clamd.conf) or, in tests on Windows, a `\\.\pipe\` path. */
  readonly socketPath: string;
  readonly command: string;
  readonly args: readonly string[];
  /** Maximum payload of one INSTREAM chunk (bytes). */
  readonly chunkSize: number;
  /** Idle timeout of one socket exchange. */
  readonly timeoutMs: number;
  /** Maximum wait for the socket after the start (definitions load ≈ 20-40 s). */
  readonly startTimeoutMs: number;
  readonly pollIntervalMs: number;
}

export function clamdOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ClamdOptions {
  return {
    socketPath: env.CLAMD_SOCKET ?? '/tmp/clamd.sock',
    command: 'clamd',
    args: [`--config-file=${env.CLAMD_CONFIG_FILE ?? '/var/task/config/clamd.conf'}`],
    chunkSize: 64 * 1024,
    timeoutMs: 60_000,
    startTimeoutMs: 90_000,
    pollIntervalMs: 250,
  };
}

export type ClamdVerdict =
  { readonly result: 'OK' } | { readonly result: 'FOUND'; readonly signature: string };

export interface ClamdVersion {
  /** `clamav-<engine version>` (tag `scan-engine`). */
  readonly engine: string;
  /** `daily-<version>` of the loaded databases (tag `scan-db`), absent when clamd reports none. */
  readonly dbVersion?: string;
}

/** Parses an INSTREAM reply. `ERROR` or anything unexpected throws `ClamdError` (no tag, data-model §2.1). */
export function parseScanReply(raw: string): ClamdVerdict {
  const reply = raw.replaceAll('\0', '').trim();
  const body = reply.replace(/^stream:\s*/, '');
  if (body === 'OK') return { result: 'OK' };
  const found = /^(.+) FOUND$/.exec(body)?.[1];
  if (found !== undefined) {
    // ExtendedDetectionInfo appends `(<md5>:<size>)`: keep the signature name only.
    const signature = found.replace(/\([0-9a-f]+:\d+\)$/i, '').trim();
    return { result: 'FOUND', signature: signature.slice(0, SCAN_SIGNATURE_MAX_LENGTH) };
  }
  const detail = body.endsWith('ERROR') ? body.slice(0, 200) : 'unexpected reply';
  throw new ClamdError(AvErrorCode.CLAMD_ERROR, `clamd scan failed: ${detail}`);
}

/** data-model §2.1: OK → clean, `Heuristics.Limits.Exceeded*` → error, other FOUND → infected. */
export function verdictToScanStatus(verdict: ClamdVerdict): ScanStatus {
  if (verdict.result === 'OK') return ScanStatus.CLEAN;
  return verdict.signature.startsWith('Heuristics.Limits.Exceeded')
    ? ScanStatus.ERROR
    : ScanStatus.INFECTED;
}

/** Parses `ClamAV 1.5.5/27480/Thu Nov 27 09:00:00 2026`. */
export function parseVersion(raw: string): ClamdVersion {
  const match = /^ClamAV ([^/\s]+)(?:\/(\d+))?/.exec(raw.replaceAll('\0', '').trim());
  if (match?.[1] === undefined)
    throw new ClamdError(AvErrorCode.CLAMD_ERROR, 'unexpected VERSION reply');
  return match[2] === undefined
    ? { engine: `clamav-${match[1]}` }
    : { engine: `clamav-${match[1]}`, dbVersion: `daily-${match[2]}` };
}

type ChunkSource = AsyncIterable<Uint8Array | string>;

export class ClamdClient {
  private starting: Promise<void> | undefined;
  private child: ChildProcess | undefined;

  constructor(private readonly options: ClamdOptions = clamdOptionsFromEnv()) {}

  /** Starts clamd once per container and resolves when it answers PING. Retried after a failure. */
  start(): Promise<void> {
    this.starting ??= this.launch().catch((error: unknown) => {
      this.starting = undefined;
      throw error;
    });
    return this.starting;
  }

  /** Stops the clamd process started by this client (tests, shutdown). */
  stop(): void {
    this.child?.kill();
    this.child = undefined;
    this.starting = undefined;
  }

  async ping(): Promise<boolean> {
    return (await this.command('PING')).startsWith('PONG');
  }

  async version(): Promise<ClamdVersion> {
    return parseVersion(await this.command('VERSION'));
  }

  /** Reloads the databases after a definitions refresh (blocks scans until loaded). */
  async reload(): Promise<void> {
    const reply = await this.command('RELOAD');
    if (!reply.startsWith('RELOADING'))
      throw new ClamdError(AvErrorCode.CLAMD_ERROR, 'RELOAD refused');
  }

  /** Streams `source` to clamd with INSTREAM (4-byte big-endian length per chunk, 0 to end). */
  async scan(source: ChunkSource): Promise<ClamdVerdict> {
    await this.start();
    const { chunkSize } = this.options;
    return parseScanReply(
      await this.exchange(async (socket) => {
        await write(socket, Buffer.from('zINSTREAM\0'));
        for await (const chunk of source) {
          const buffer =
            typeof chunk === 'string'
              ? Buffer.from(chunk)
              : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          for (let offset = 0; offset < buffer.length; offset += chunkSize) {
            const part = buffer.subarray(offset, offset + chunkSize);
            const length = Buffer.alloc(4);
            length.writeUInt32BE(part.length);
            await write(socket, Buffer.concat([length, part]));
          }
        }
        await write(socket, Buffer.alloc(4));
      }),
    );
  }

  private async command(name: 'PING' | 'VERSION' | 'RELOAD'): Promise<string> {
    const reply = await this.exchange((socket) => write(socket, Buffer.from(`z${name}\0`)));
    return reply.replaceAll('\0', '').trim();
  }

  private async launch(): Promise<void> {
    const { command, args, startTimeoutMs, pollIntervalMs } = this.options;
    let exited: ClamdError | undefined;
    const child = spawn(command, [...args], { stdio: ['ignore', 'inherit', 'inherit'] });
    const onExit = (reason: string): void => {
      exited = new ClamdError(AvErrorCode.CLAMD_START_FAILED, `clamd stopped (${reason})`);
      if (this.child === child) this.stop();
    };
    child.once('error', (error: NodeJS.ErrnoException) => onExit(error.code ?? 'spawn error'));
    child.once('exit', (code, signal) => onExit(signal ?? `exit code ${String(code)}`));
    this.child = child;
    const deadline = Date.now() + startTimeoutMs;
    for (;;) {
      if (exited) throw exited;
      if (await this.ping().catch(() => false)) return;
      if (Date.now() >= deadline) {
        child.kill();
        throw new ClamdError(AvErrorCode.CLAMD_START_FAILED, 'clamd socket not ready in time');
      }
      await sleep(pollIntervalMs);
    }
  }

  /** One connection: `send` writes the request, the reply is read until clamd closes or sends NUL. */
  private exchange(send: (socket: Socket) => Promise<void>): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let failure: ClamdError | undefined;
      let sendError: unknown;
      const socket = connect({ path: this.options.socketPath });
      socket.setTimeout(this.options.timeoutMs, () => {
        failure ??= new ClamdError(AvErrorCode.CLAMD_TIMEOUT, 'clamd did not answer in time');
        socket.destroy();
      });
      socket.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        if (chunk.includes(0)) socket.end();
      });
      socket.on('error', (error: NodeJS.ErrnoException) => {
        failure ??= new ClamdError(
          AvErrorCode.CLAMD_UNAVAILABLE,
          `clamd socket error (${error.code ?? 'unknown'})`,
        );
      });
      socket.on('close', () => {
        const reply = Buffer.concat(chunks).toString('utf8');
        // clamd may close early (e.g. size limit) after answering: its reply wins over our write error.
        if (reply.includes('\0') || (reply.length > 0 && failure === undefined)) resolve(reply);
        else if (failure !== undefined) reject(failure);
        else if (sendError instanceof Error) reject(sendError);
        else reject(new ClamdError(AvErrorCode.CLAMD_UNAVAILABLE, 'clamd closed without a reply'));
      });
      socket.once('connect', () => {
        send(socket).catch((error: unknown) => {
          sendError = error; // e.g. the S3 body failed: surfaced as-is when clamd did not answer
          socket.destroy();
        });
      });
    });
  }
}

async function write(socket: Socket, data: Buffer): Promise<void> {
  if (socket.destroyed) throw new ClamdError(AvErrorCode.CLAMD_UNAVAILABLE, 'clamd socket closed');
  if (socket.write(data)) return;
  // Wake up on `close` too: clamd may answer and close early (size limit, timeout), and `drain`
  // would then never fire, leaving the source stream blocked forever (CR-02).
  const ac = new AbortController();
  try {
    await Promise.race([
      once(socket, 'drain', { signal: ac.signal }),
      once(socket, 'close', { signal: ac.signal }).then(() => {
        throw new ClamdError(AvErrorCode.CLAMD_UNAVAILABLE, 'clamd socket closed');
      }),
    ]);
  } finally {
    ac.abort();
  }
}

/** Container-wide client (created once, outside the handlers). */
export const clamd: ClamdClient = new ClamdClient();
