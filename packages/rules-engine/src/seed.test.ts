// [FR-200] [FR-168] [NFR-028] The initial rules version 2026.1 parses with the strict schema and stays an unpublishable draft.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  normaliseFrenchTypography,
  RULE_CODES,
  RulesVersionContentSchema,
} from '@truffe-pet-health/shared/rules/version';
import { PETS_RULE_PARAMS } from '@truffe-pet-health/shared/pets/rule-params';

const raw: unknown = JSON.parse(
  readFileSync(new URL('../seed/eu-internal-2026.1.json', import.meta.url), 'utf8'),
);

describe('seed eu-internal 2026.1', () => {
  it('parses with RulesVersionContentSchema', () => {
    const r = RulesVersionContentSchema.safeParse(raw);
    expect(r.success, r.success ? '' : JSON.stringify(r.error.issues)).toBe(true);
  });

  it('has no lastVerified on any rule (unpublishable draft, OQ-2)', () => {
    const r = RulesVersionContentSchema.parse(raw);
    for (const code of RULE_CODES) expect(r.rules[code].lastVerified).toBeUndefined();
  });

  it('holds the A-05 values', () => {
    const r = RulesVersionContentSchema.parse(raw);
    expect(r.rules['RULE-RAB-3'].params.waitingDays).toBe(21);
    expect(r.rules['RULE-RAB-2'].params.minAgeDays).toBe(84);
    expect(r.rules['RULE-ECH-1'].params).toMatchObject({ minHours: 24, maxHours: 120 });
    expect(r.rules['RULE-NB-1'].params.maxAnimals).toBe(5);
    expect(r.coverage.destinations).toHaveLength(29);
  });

  it('[FR-200] [NFR-023] reads every French text in normalised typography (no-break spaces)', () => {
    const bad: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) node.forEach((n, i) => walk(n, `${path}[${i}]`));
      else if (node !== null && typeof node === 'object') {
        const o = node as Record<string, unknown>;
        if (typeof o.fr === 'string' && normaliseFrenchTypography(o.fr) !== o.fr) bad.push(path);
        for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
      }
    };
    walk(RulesVersionContentSchema.parse(raw), '$');
    expect(bad).toEqual([]);
  });

  it('[FR-049] [FR-050] [CL-31] keeps the parameters equal to the 003 provisional values', () => {
    const r = RulesVersionContentSchema.parse(raw);
    expect(r.rules['RULE-ID-1'].params.tattooCutoffDate).toBe(PETS_RULE_PARAMS.tattooCutoffDate);
    expect(r.rules['RULE-PSP-1'].params.transitionDate).toBe(
      PETS_RULE_PARAMS.passportTransitionDate,
    );
    expect(r.rules['RULE-PSP-1'].params.legacyAcceptedUntil).toBe(
      PETS_RULE_PARAMS.legacyPassportAcceptedUntil,
    );
  });
});
