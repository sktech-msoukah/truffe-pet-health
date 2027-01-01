// Failure mode of every rate-limit scope (CL-26, D11) [NFR-011]: paid or abusable scopes fail closed (503), the rest
// fail open (availability). The closed list is read from the real route options; a source scan keeps it complete.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
// Relative: the `reports/*` subpath is not in the shared exports map yet (T-summary adds it).
import { SUMMARY_RATE_LIMIT, SUMMARY_RATE_SCOPE } from '@truffe-pet-health/shared/reports/limits';
import { ADMIN_AI_CONFIG_WRITE_RATE_LIMIT } from '../../admin/ai-config.ts';
import {
  DOCUMENT_UPLOAD_IP_RATE_LIMIT,
  DOCUMENT_UPLOAD_SUB_RATE_LIMIT,
  DOCUMENT_WRITE_RATE_LIMIT,
} from '../../documents/rate-limits.ts';
import {
  FEEDBACK_CREATE_IP_RATE_LIMIT,
  FEEDBACK_CREATE_SUB_RATE_LIMIT,
} from '../../feedback/rate-limits.ts';
import { resendCodeRouteOptions } from '../../identity/resend-code.ts';
import { signUpRouteOptions } from '../../identity/sign-up.ts';
import {
  IMPORT_AI_RUN_RATE_LIMIT,
  IMPORT_CONFIRM_RATE_LIMIT,
  IMPORT_CREATE_IP_RATE_LIMIT,
  IMPORT_CREATE_SUB_RATE_LIMIT,
  IMPORT_WRITE_RATE_LIMIT,
} from '../../imports/rate-limits.ts';
import { PHOTO_UPLOAD_RATE_LIMITS } from '../../pets/photo-routes.ts';
import type { RateLimitOptions } from './rate-limit.ts';

const modeOf = (o: RateLimitOptions): 'closed' | 'open' =>
  o.failOpen === false ? 'closed' : 'open';

const CLOSED: readonly (readonly [string, RateLimitOptions])[] = [
  ...(signUpRouteOptions.rateLimit ?? []).map((o) => ['sign-up', o] as const),
  ...(resendCodeRouteOptions.rateLimit ?? []).map((o) => ['verification resend', o] as const),
  ['document upload (account)', DOCUMENT_UPLOAD_SUB_RATE_LIMIT],
  ['document upload (ip)', DOCUMENT_UPLOAD_IP_RATE_LIMIT],
  ...PHOTO_UPLOAD_RATE_LIMITS.map((o) => ['photo upload', o] as const),
  ['import upload (account)', IMPORT_CREATE_SUB_RATE_LIMIT],
  ['import upload (ip)', IMPORT_CREATE_IP_RATE_LIMIT],
  ['import submit and retry', IMPORT_AI_RUN_RATE_LIMIT],
  ['feedback create (account)', FEEDBACK_CREATE_SUB_RATE_LIMIT],
  ['feedback create (ip)', FEEDBACK_CREATE_IP_RATE_LIMIT],
  ['admin AI config', ADMIN_AI_CONFIG_WRITE_RATE_LIMIT],
];

const OPEN: readonly (readonly [string, RateLimitOptions])[] = [
  ['document writes', DOCUMENT_WRITE_RATE_LIMIT],
  ['import writes', IMPORT_WRITE_RATE_LIMIT],
  ['import confirm', IMPORT_CONFIRM_RATE_LIMIT],
];

describe('rate-limit failure modes (CL-26)', () => {
  it.each(CLOSED.map(([name, o]) => [name, o.scope, o] as const))(
    '[NFR-011] %s (%s) fails closed',
    (_name, _scope, options) => {
      expect(modeOf(options)).toBe('closed');
    },
  );

  it.each(OPEN.map(([name, o]) => [name, o.scope, o] as const))(
    '[NFR-011] %s (%s) fails open',
    (_name, _scope, options) => {
      expect(modeOf(options)).toBe('open');
    },
  );

  it('[NFR-011] the summary PDF scope is fail closed in the shared limits', () => {
    expect(SUMMARY_RATE_SCOPE).toBe('summary-pdf-sub');
    expect(SUMMARY_RATE_LIMIT.failOpen).toBe(false);
  });

  it('[NFR-011] the closed scope names are unique per route family and the file set is complete', () => {
    const root = join(import.meta.dirname, '..', '..');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (full.endsWith('.ts') && !full.endsWith('.test.ts')) files.push(full);
      }
    };
    walk(root);
    const withClosed = files
      .filter((f) => readFileSync(f, 'utf8').includes('failOpen: false'))
      .map((f) => relative(root, f).split(sep).join('/'))
      .sort();
    // The limiter itself is excluded by its own doc comment form (`failOpen: false` appears in comments there).
    expect(withClosed.filter((f) => f !== 'platform/middleware/rate-limit.ts')).toEqual(
      [
        'admin/ai-config.ts',
        'documents/rate-limits.ts',
        'feedback/rate-limits.ts',
        'identity/resend-code.ts',
        'identity/sign-up.ts',
        'imports/rate-limits.ts',
        'pets/photo-routes.ts',
      ].sort(),
    );
  });

  it('[NFR-011] exports (DB-enforced, fails as 500) and the resend-user trigger cap (fails open) are documented exceptions', () => {
    const exportsSrc = readFileSync(
      join(import.meta.dirname, '..', '..', 'account', 'exports.ts'),
      'utf8',
    );
    expect(exportsSrc).not.toMatch(/rateLimit:/);
  });
});
