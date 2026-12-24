// [FR-106] [US-039]: transactional emails ignore reminder preferences. No source file of the transactional paths
// (mailer, templates, Cognito triggers, password, MFA, sign-out, email change, export) reads `emailReminders`.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const srcRoot = join(import.meta.dirname, '..', '..');
const identityRoot = join(srcRoot, 'identity');
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : [];
  });

describe('[FR-106] transactional emails do not depend on notify.emailReminders', () => {
  const files = [
    ...sources(identityRoot),
    join(srcRoot, 'account', 'email-change.ts'),
    join(srcRoot, 'account', 'export-worker.ts'),
  ];

  it('scans the identity sources and the account transactional call sites', () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((f) => f.endsWith('mailer.ts'))).toBe(true);
  });

  it.each(files.map((f) => [f.slice(srcRoot.length)] as const))(
    '%s never reads emailReminders',
    (rel) => {
      expect(readFileSync(join(srcRoot, rel), 'utf8')).not.toMatch(/emailReminders/);
    },
  );
});
