// [T005] [FR-178] [FR-179] [FR-206] [NFR-023]: the lazy `reports` catalogue and the metrics keys of `admin`:
// completeness, forbidden wording, French typography and the DISC-5 / DISC-6 copies of spec.md.
import { describe, expect, it } from 'vitest';

import { checkCatalogues, flattenCatalogue } from './check.ts';
import { DEFAULT_LANG, SUPPORTED_LANGS, resources } from './index.ts';

const FORBIDDEN = {
  en: [/guarantee/i, /certified/i, /legally (valid|binding)/i, /compliant/i],
  fr: [/garanti/i, /certifié/i, /légalement (valide|opposable)/i, /conforme/i],
} as const;

const NBSP = ' ';

describe('reports catalogue (T005)', () => {
  it('[NFR-023] is complete and valid in both languages', () => {
    expect(
      checkCatalogues(resources, { reference: DEFAULT_LANG, expectedLangs: SUPPORTED_LANGS }),
    ).toEqual([]);
  });

  it('[FR-179] DISC-5 and DISC-6 match spec.md', () => {
    expect(resources.fr.reports.pdf.disc6).toBe(
      'Document généré à partir des données saisies par le propriétaire. Ce n’est pas un document officiel et il ne remplace pas le passeport européen pour animaux de compagnie.',
    );
    expect(resources.en.reports.pdf.disc6).toBe(
      'Generated from owner-entered data. This is not an official document and does not replace the EU pet passport.',
    );
    expect(resources.fr.reports.pdf.disc5).toBe(
      'Posologie telle que prescrite par votre vétérinaire. Truffe ne vérifie ni ne calcule les doses.',
    );
    expect(resources.en.reports.pdf.disc5).toBe(
      'Dosage as prescribed by your vet. Truffe does not check or calculate doses.',
    );
  });

  it('[FR-178] [FR-206] has no forbidden wording and uses French typography', () => {
    for (const lang of ['fr', 'en'] as const) {
      for (const tree of [resources[lang].reports, resources[lang].admin.metrics]) {
        for (const [key, value] of flattenCatalogue(tree)) {
          const text = String(value);
          for (const pattern of FORBIDDEN[lang])
            expect(text, `${lang} ${key}`).not.toMatch(pattern);
          if (lang === 'fr') {
            expect(text, key).not.toMatch(/ [:;!?]/);
            expect(text, key).not.toMatch(/'/);
            expect(text, key).not.toMatch(new RegExp(`[^${NBSP}\s]%`.replace('[^', '(?<=\d)[^')));
          }
        }
      }
    }
  });
});
