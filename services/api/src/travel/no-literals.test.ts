// Legal-content guard of 010 (tasks "Legal content", T013): no rule value, date or country code of the pack is written in
// the travel service. Values come from the published rules version.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = new URL('./', import.meta.url);
const sources = (): { name: string; text: string }[] =>
  readdirSync(DIR, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes('test-helpers'))
    .map((name) => ({ name, text: readFileSync(new URL(name, DIR), 'utf8') }));

describe('literal rule values', () => {
  it('[FR-169] no source file under services/api/src/travel carries 24, 120, 2028-01-01, "FI", "IE", "MT" or "NO"', () => {
    const forbidden = [
      /\b24\b/,
      /\b120\b/,
      /2028-01-01/,
      /['"]FI['"]/,
      /['"]IE['"]/,
      /['"]MT['"]/,
      /['"]NO['"]/,
    ];
    const hits = sources().flatMap(({ name, text }) =>
      text
        .split('\n')
        .flatMap((line, i) =>
          forbidden.filter((re) => re.test(line)).map((re) => `${name}:${i + 1} ${re}`),
        ),
    );
    expect(hits).toEqual([]);
  });

  it('[NFR-014] no source file imports a Bedrock or SES client', () => {
    const hits = sources().filter(({ text }) =>
      /client-bedrock|client-ses|client-sesv2/.test(text),
    );
    expect(hits.map((h) => h.name)).toEqual([]);
  });
});
