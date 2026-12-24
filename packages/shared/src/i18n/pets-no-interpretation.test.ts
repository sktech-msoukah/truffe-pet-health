// [FR-061] [US-023] [NFR-023] CL-16: the weight screens never interpret a weight.
import { describe, expect, it } from 'vitest';

import { flattenCatalogue } from './check.ts';
import { resources, SUPPORTED_LANGS } from './index.ts';

const FORBIDDEN: Record<'fr' | 'en', RegExp> = {
  en: /\b(healthy|unhealthy|overweight|underweight|ideal|target|obese|obesity|normal|too (?:heavy|thin|fat))\b/i,
  fr: /\b(sain|saine|en bonne santé|surpoids|obèse|obésité|maigre|maigreur|insuffisance pondérale|idéal|idéale|objectif|cible|normal|normale|trop (?:gros|maigre|lourd))\b/i,
};

describe('pets.weight catalogue (FR-061, CL-16)', () => {
  it('[FR-061] [US-023] pets.weight.* keys contain no interpretation word in FR and EN', () => {
    for (const lang of SUPPORTED_LANGS) {
      const flat = flattenCatalogue(resources[lang].pets.weight);
      expect(flat.size).toBeGreaterThan(0);
      for (const [key, value] of flat) {
        expect(String(value), `${lang} pets.weight.${key}`).not.toMatch(FORBIDDEN[lang]);
      }
    }
  });
});
