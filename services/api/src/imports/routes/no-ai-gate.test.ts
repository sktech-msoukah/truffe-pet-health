// CL-03 route inventory [FR-148] [FR-149]: the quota and the AI pause apply to AI imports only. No manual-entry module
// (pets, records, reminders, documents, contacts, notifications, identity, account, platform) reads the runtime AI
// configuration or the allowance, so manual entry is never limited or paused.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', '..');
const MANUAL_ENTRY_DIRS = [
  'pets',
  'records',
  'reminders',
  'documents',
  'contacts',
  'notifications',
  'identity',
  'account',
  'platform',
];

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.ts') && !/\.test(-helpers)?\.ts$/.test(full) ? [full] : [];
  });

describe('CL-03: manual entry is not gated', () => {
  it('[FR-148] [FR-149] no manual-entry module imports ai-config/ or the import allowance', () => {
    const offenders = MANUAL_ENTRY_DIRS.flatMap((d) => sourceFiles(join(SRC, d))).filter((f) =>
      /from\s+['"][^'"]*(ai-config\/|imports\/allowance|\/allowance\.ts)/.test(
        readFileSync(f, 'utf8'),
      ),
    );
    expect(offenders).toEqual([]);
  });
});
