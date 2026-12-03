// Fake freshclam for unit tests [PFR-010]: a plain ES module run by the current Node.js binary
// (`process.execPath <script> <behaviour.json> ...freshclam args`), so `spawn` needs no shell on
// Windows or Linux. The behaviour file is rewritten by each test; every call is recorded.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface FakeFreshclamBehaviour {
  /** Output of `--version`. */
  readonly version?: string;
  /** Exit code of an update run (0 updated, 1 up to date, other values are errors). */
  readonly exitCode?: number;
  /** Exit code of `--version`. */
  readonly versionExitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
  /** Files written into `--datadir` (latin1 content). */
  readonly write?: Readonly<Record<string, string>>;
  /** Files removed from `--datadir`. */
  readonly remove?: readonly string[];
  /** Never exits (the updater must kill it on timeout). */
  readonly hang?: boolean;
}

export interface FakeFreshclam {
  /** `{ command, prefixArgs }` for `UpdaterOptions.freshclam`. */
  readonly freshclam: { readonly command: string; readonly prefixArgs: readonly string[] };
  set(behaviour: FakeFreshclamBehaviour): Promise<void>;
  /** Argument lists of every call, in order. */
  calls(): Promise<string[][]>;
  close(): Promise<void>;
}

const SCRIPT = `
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [, , behaviourFile, callsFile, ...args] = process.argv;
const b = JSON.parse(readFileSync(behaviourFile, 'utf8'));
appendFileSync(callsFile, JSON.stringify(args) + '\\n');
if (args.includes('--version')) {
  process.stdout.write((b.version ?? 'ClamAV 1.5.5/27480/Sat Nov 28 07:00:00 2026') + '\\n');
  process.exit(b.versionExitCode ?? 0);
}
const datadir = (args.find((a) => a.startsWith('--datadir=')) ?? '').slice('--datadir='.length);
if (b.hang) {
  setInterval(() => {}, 1000);
} else {
  for (const [name, content] of Object.entries(b.write ?? {}))
    writeFileSync(path.join(datadir, name), Buffer.from(content, 'latin1'));
  for (const name of b.remove ?? []) rmSync(path.join(datadir, name), { force: true });
  if (b.stdout) process.stdout.write(b.stdout);
  if (b.stderr) process.stderr.write(b.stderr);
  process.exitCode = b.exitCode ?? 0;
}
`;

export async function createFakeFreshclam(): Promise<FakeFreshclam> {
  const dir = path.join(tmpdir(), `truffe-fake-freshclam-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const script = path.join(dir, 'freshclam.mjs');
  const behaviourFile = path.join(dir, 'behaviour.json');
  const callsFile = path.join(dir, 'calls.jsonl');
  await writeFile(script, SCRIPT, 'utf8');
  await writeFile(behaviourFile, '{}', 'utf8');
  await writeFile(callsFile, '', 'utf8');
  return {
    freshclam: { command: process.execPath, prefixArgs: [script, behaviourFile, callsFile] },
    set: (behaviour) => writeFile(behaviourFile, JSON.stringify(behaviour), 'utf8'),
    calls: async () =>
      (await readFile(callsFile, 'utf8'))
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as string[]),
    close: () => rm(dir, { recursive: true, force: true }),
  };
}

/** A 512-byte `ClamAV-VDB:` header followed by `payload` (latin1 string). */
export function cvd(options: {
  readonly version: number;
  /** Unix seconds; `0` forces the build-time text field to be parsed. */
  readonly stime: number;
  readonly buildTime?: string;
  readonly payload?: string;
}): string {
  const header = [
    'ClamAV-VDB',
    options.buildTime ?? '28 Nov 2026 07-00 +0000',
    String(options.version),
    '2095678',
    '90',
    'X',
    'X',
    'raynman',
    String(options.stime),
  ].join(':');
  return header.padEnd(512, ' ') + (options.payload ?? 'payload');
}
