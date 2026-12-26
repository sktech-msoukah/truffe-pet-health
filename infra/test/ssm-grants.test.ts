// SSM grant assertions (004 plan D17, lesson of 003: the `api-pets` rate limit failed open on dev because its
// role lacked `api/email-hmac-key`) [NFR-011] [NFR-013].
// 1. The explicit grants of the 004 functions that hash with the email key.
// 2. A generic scan: every `AppFunction` whose entry (transitively, through relative imports) reaches the HMAC key
//    (`platform/secrets.ts` keyed exports, or the rate limiter wiring `rate-limit-deps.ts`) must hold `ssm:GetParameter` on `api/email-hmac-key`.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { AppFunction, REPO_ROOT } from '../lib/constructs/app-function.ts';
import { expectSsmRead, hasSsmRead } from './helpers/expect-ssm-read.ts';
import { synth } from './helpers/synth.ts';

const EMAIL_KEY = 'api/email-hmac-key';
const CURSOR_KEY = 'api/cursor-hmac-key';
const RATE_LIMIT_DEPS = resolve(
  REPO_ROOT,
  'services/api/src/platform/rate-limit-deps.ts',
).replaceAll('\\', '/');
/** Exports of platform/secrets.ts that read the SSM key (normaliseEmail and ipPrefix are pure). */
const KEYED_EXPORTS = ['emailHmac', 'subjectHash', 'deletionEvidenceHmac', 'unsubscribeHmac'];
const SECRETS_IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"][^'"]*\/secrets\.ts['"]/g;

/**
 * `true` when one of the files reaches the HMAC key: it imports a keyed export of platform/secrets.ts, or it wires the
 * rate limiter (`rate-limit-deps.ts`, which hashes the subject with the key). Importing the rate-limit middleware
 * alone (through the `withPlatform` barrel) reads nothing until a route sets `rateLimit`.
 */
export function usesEmailHmacKey(files: Set<string>): boolean {
  if (files.has(RATE_LIMIT_DEPS)) return true;
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const m of source.matchAll(SECRETS_IMPORT)) {
      const names = m[1]!.split(',').map(
        (n) =>
          n
            .trim()
            .replace(/^type\s+/, '')
            .split(/\s+as\s+/)[0]!,
      );
      if (names.some((n) => KEYED_EXPORTS.includes(n))) return true;
    }
  }
  return false;
}

const IMPORT = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

/** Resolves a relative specifier to an existing `.ts` file (the code imports with `.ts`), or undefined. */
function resolveImport(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.ts`, resolve(base, 'index.ts')]) {
    if (candidate.endsWith('.ts') && existsSync(candidate)) return candidate.replaceAll('\\', '/');
  }
  return undefined;
}

/** Files reachable from `entry` through relative imports (tests excluded). */
export function reachableFiles(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry.replaceAll('\\', '/')];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const m of source.matchAll(IMPORT)) {
      const target = resolveImport(file, m[1]!);
      if (target !== undefined && !target.endsWith('.test.ts')) queue.push(target);
    }
  }
  return seen;
}

describe('SSM grants (D17)', () => {
  const result = synth({ env: 'dev' });
  const templates = new Map<Stack, Template>();
  const templateOf = (stack: Stack): Template => {
    let t = templates.get(stack);
    if (t === undefined) {
      t = Template.fromStack(stack);
      templates.set(stack, t);
    }
    return t;
  };
  const functions = result.stackList.flatMap((stack) =>
    stack.node.findAll().filter((c): c is AppFunction => c instanceof AppFunction),
  );

  it('[NFR-011] api-reminders reads api/email-hmac-key and api/cursor-hmac-key', () => {
    const template = result.template('Api');
    expectSsmRead(template, 'truffe-pet-health-dev-api-reminders', EMAIL_KEY);
    expectSsmRead(template, 'truffe-pet-health-dev-api-reminders', CURSOR_KEY);
  });

  it('[NFR-011] api-records reads api/email-hmac-key and api/cursor-hmac-key', () => {
    const template = result.template('Api');
    expectSsmRead(template, 'truffe-pet-health-dev-api-records', EMAIL_KEY);
    expectSsmRead(template, 'truffe-pet-health-dev-api-records', CURSOR_KEY);
  });

  it('[NFR-011] api-documents reads api/email-hmac-key and api/cursor-hmac-key (006)', () => {
    const template = result.template('Api');
    expectSsmRead(template, 'truffe-pet-health-dev-api-documents', EMAIL_KEY);
    expectSsmRead(template, 'truffe-pet-health-dev-api-documents', CURSOR_KEY);
  });

  it('[NFR-011] api-contacts reads api/email-hmac-key only (006, no signed cursor)', () => {
    const template = result.template('Api');
    expectSsmRead(template, 'truffe-pet-health-dev-api-contacts', EMAIL_KEY);
    expect(hasSsmRead(template, 'truffe-pet-health-dev-api-contacts', CURSOR_KEY)).toBe(false);
  });

  it('[NFR-011] the helper fails on a role without the grant (api-platform has no SSM statement)', () => {
    expect(
      hasSsmRead(result.template('Api'), 'truffe-pet-health-dev-api-platform', EMAIL_KEY),
    ).toBe(false);
    expect(() =>
      expectSsmRead(result.template('Api'), 'truffe-pet-health-dev-api-platform', EMAIL_KEY),
    ).toThrow();
  });

  it('[NFR-011] the scan finds the app functions and the sensitive modules (sanity)', () => {
    expect(functions.length).toBeGreaterThan(10);
    const reminders = functions.find(
      (f) => f.functionName === 'truffe-pet-health-dev-api-reminders',
    );
    expect(reminders).toBeDefined();
    const reached = reachableFiles(reminders!.entryPath);
    expect(usesEmailHmacKey(reached)).toBe(true);
    const platform = functions.find((f) => f.functionName === 'truffe-pet-health-dev-api-platform');
    expect(usesEmailHmacKey(reachableFiles(platform!.entryPath))).toBe(false);
  });

  it('[NFR-011] [NFR-013] every function whose entry imports rate-limit or secrets has ssm:GetParameter on api/email-hmac-key', () => {
    const missing: string[] = [];
    const checked: string[] = [];
    for (const fn of functions) {
      const reached = reachableFiles(fn.entryPath);
      if (!usesEmailHmacKey(reached)) continue;
      checked.push(fn.functionName);
      if (!hasSsmRead(templateOf(Stack.of(fn)), fn.functionName, EMAIL_KEY)) {
        missing.push(fn.functionName);
      }
    }
    expect(checked.length).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });
});
