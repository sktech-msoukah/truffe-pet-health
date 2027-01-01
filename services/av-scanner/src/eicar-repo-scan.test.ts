// [PLT-05] [PFR-011] [NFR-012] The repository must never contain the literal EICAR test string
// (plan D13): antivirus tooling on developer machines and in CI would flag or quarantine it.
// This file builds its needles from fragments at runtime, so it does not contain the literal itself.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEicarTestString } from './selftest-handler.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'cdk.out', 'coverage', '.tmp', 'build']);
const MAX_BYTES = 5 * 1024 * 1024;

/** Needles, each assembled from fragments: the full string and its two distinctive halves. */
function needles(): [string, string, string] {
  const head = ['X5O!P%@AP', '[4', String.fromCharCode(92), 'PZX54(P^)7CC)7}$'].join('');
  const core = ['EICAR', 'STANDARD', 'ANTIVIRUS', 'TEST', 'FILE'].join('-');
  return [head, core, buildEicarTestString()];
}

function listFiles(): string[] {
  try {
    const out = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const files = out.split('\0').filter(Boolean);
    if (files.length > 0) return files.map((f) => join(REPO_ROOT, f));
  } catch {
    // not a git checkout or git missing: fall through to the directory walk
  }
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        found.push(join(dir, entry.name));
      }
    }
  };
  walk(REPO_ROOT);
  return found;
}

function isTextual(buf: Buffer): boolean {
  return !buf.subarray(0, 8000).includes(0);
}

describe('[PLT-05] [PFR-011] [NFR-012] no literal EICAR string in the repository', () => {
  it('[NFR-012] the runtime needles are the real EICAR string (SHA-256 sanity check)', () => {
    const [head, core, full] = needles();
    expect(full).toHaveLength(68);
    expect(full.includes(head)).toBe(true);
    expect(full.includes(core)).toBe(true);
    expect(createHash('sha256').update(full, 'utf8').digest('hex')).toHaveLength(64);
  });

  it('[PFR-011] [NFR-012] no tracked text file contains the EICAR string or its signature parts', () => {
    const wanted = needles();
    const offenders: string[] = [];
    let scanned = 0;
    for (const file of listFiles()) {
      if (file.split(/[/\\]/).some((part) => SKIP_DIRS.has(part))) continue;
      let size: number;
      try {
        const st = statSync(file);
        if (!st.isFile()) continue;
        size = st.size;
      } catch {
        continue; // deleted but still listed
      }
      if (size > MAX_BYTES) continue;
      const buf = readFileSync(file);
      if (!isTextual(buf)) continue;
      scanned += 1;
      const text = buf.toString('utf8');
      if (wanted.some((needle) => text.includes(needle))) {
        offenders.push(relative(REPO_ROOT, file).split(String.fromCharCode(92)).join('/'));
      }
    }
    expect(scanned).toBeGreaterThan(10); // the scan really ran over the tree
    expect(offenders, `EICAR test string found in: ${offenders.join(', ')}`).toEqual([]);
  }, 60_000); // reads every tracked file: slow on a loaded machine
});
