// Fake clamd for unit tests [PFR-009]: speaks the "z" command protocol over a local socket
// (a unix socket in the temp dir on Linux/macOS, a `\\.\pipe\` named pipe on Windows).
import { randomUUID } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface FakeClamdRequest {
  readonly command: string;
  /** Payload sizes of the INSTREAM chunks, in order (terminator excluded). */
  readonly chunkSizes: number[];
  payload: Buffer;
  /** The zero-length terminator was received. */
  terminated: boolean;
}

/** Reply to send (NUL appended), or `null` to stay silent. */
export type FakeReply = (request: FakeClamdRequest) => string | null;

export interface FakeClamdOptions {
  readonly reply?: FakeReply;
  /** Reply and close as soon as this many payload bytes were received (clamd size limit). */
  readonly replyAfterBytes?: number;
}

export interface FakeClamd {
  readonly socketPath: string;
  readonly requests: FakeClamdRequest[];
  close(): Promise<void>;
}

export function tempSocketPath(): string {
  const id = randomUUID();
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\truffe-clamd-${id}`
    : path.join(tmpdir(), `truffe-clamd-${id}.sock`);
}

export const defaultReply: FakeReply = (request) => {
  switch (request.command) {
    case 'PING':
      return 'PONG';
    case 'VERSION':
      return 'ClamAV 1.5.5/27480/Thu Nov 27 09:00:00 2026';
    case 'RELOAD':
      return 'RELOADING';
    case 'INSTREAM':
      return request.payload.includes('EICAR')
        ? 'stream: Eicar-Test-Signature FOUND'
        : 'stream: OK';
    default:
      return 'UNKNOWN COMMAND';
  }
};

function handle(socket: Socket, options: FakeClamdOptions, requests: FakeClamdRequest[]): void {
  const reply = options.reply ?? defaultReply;
  let buffer = Buffer.alloc(0);
  let request: FakeClamdRequest | undefined;
  let answered = false;
  const answer = (): void => {
    if (answered || request === undefined) return;
    answered = true;
    const text = reply(request);
    if (text !== null) socket.end(`${text}\0`);
  };
  socket.on('error', () => undefined);
  socket.on('data', (data: Buffer) => {
    buffer = Buffer.concat([buffer, data]);
    if (request === undefined) {
      const nul = buffer.indexOf(0);
      if (nul < 0) return;
      request = {
        command: buffer.subarray(1, nul).toString('utf8'),
        chunkSizes: [],
        payload: Buffer.alloc(0),
        terminated: false,
      };
      requests.push(request);
      buffer = buffer.subarray(nul + 1);
      if (request.command !== 'INSTREAM') {
        answer();
        return;
      }
    }
    while (!answered && buffer.length >= 4) {
      const length = buffer.readUInt32BE(0);
      if (length === 0) {
        request.terminated = true;
        answer();
        return;
      }
      if (buffer.length < 4 + length) return;
      request.chunkSizes.push(length);
      request.payload = Buffer.concat([request.payload, buffer.subarray(4, 4 + length)]);
      buffer = buffer.subarray(4 + length);
      if (
        options.replyAfterBytes !== undefined &&
        request.payload.length >= options.replyAfterBytes
      ) {
        answer();
        socket.destroySoon();
      }
    }
  });
}

export async function startFakeClamd(options: FakeClamdOptions = {}): Promise<FakeClamd> {
  const socketPath = tempSocketPath();
  const requests: FakeClamdRequest[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    handle(socket, options, requests);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  return {
    socketPath,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** Node one-liner used as a fake `clamd` binary: listens on argv[1] and answers PING. */
export const FAKE_CLAMD_PROCESS_SCRIPT = [
  "const net = require('node:net');",
  'const server = net.createServer((s) => { s.on("error", () => {}); s.on("data", () => s.end("PONG\\0")); });',
  'server.listen(process.argv[1]);',
  'process.on("SIGTERM", () => server.close(() => process.exit(0)));',
].join('\n');
