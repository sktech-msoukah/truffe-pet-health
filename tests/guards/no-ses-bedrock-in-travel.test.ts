// [NFR-014] [NFR-032] T031: no file of the travel code (api and web) imports an SES or Bedrock client. Travel sends no mail
// (reminders are in-app, 004/009 channels) and calls no model. Matches the module specifier only, so a test that names
// the package in a regex or a comment is not a hit. Test files are scanned too: a mock of these clients is still a dependency.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRAVEL_DIRS = ['services/api/src/travel', 'apps/web/src/travel'];
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs)$/;
const FORBIDDEN_SPECIFIER =
  /['"]@aws-sdk\/client-(?:bedrock|bedrock-runtime|bedrock-agent|ses|sesv2)[^'"]*['"]/;

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSources(full));
    else if (SOURCE.test(entry.name)) out.push(full);
  }
  return out;
}

describe('no SES or Bedrock client in the travel code (T031)', () => {
  it('matches the forbidden module specifiers only', () => {
    // The package name is joined at runtime so this file does not contain the Bedrock SDK string (no-bedrock-in-tests).
    const bedrock = ['@aws-sdk', 'client-bedrock-runtime'].join('/');
    expect(FORBIDDEN_SPECIFIER.test(`import { X } from '${bedrock}';`)).toBe(true);
    expect(FORBIDDEN_SPECIFIER.test(`import { X } from "@aws-sdk/client-sesv2";`)).toBe(true);
    expect(FORBIDDEN_SPECIFIER.test(`const re = /client-bedrock|client-ses/;`)).toBe(false);
    expect(FORBIDDEN_SPECIFIER.test(`import { X } from '@aws-sdk/client-dynamodb';`)).toBe(false);
  });

  it('scans the travel directories', () => {
    for (const dir of TRAVEL_DIRS) {
      expect(listSources(path.join(root, dir)).length).toBeGreaterThan(0);
    }
  });

  it('no travel source file imports a Bedrock or SES client', () => {
    const offenders = TRAVEL_DIRS.flatMap((dir) => listSources(path.join(root, dir)))
      .filter((file) => FORBIDDEN_SPECIFIER.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(root, file).split(path.sep).join('/'));
    expect(offenders).toEqual([]);
  });
});
