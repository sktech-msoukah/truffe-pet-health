// [T011] [US-059] [FR-177] [FR-178] [FR-179] [NFR-022]: view model of the health summary (pure, no I/O).
// Red until T012 provides `./model.ts` (`buildSummaryModel`, types `SummaryData`, `SummaryModel`, ...).
import { describe, expect, it } from 'vitest';
import { formatDate, resources } from '@truffe-pet-health/shared/i18n';
import { SUMMARY_SECTIONS, type SummaryRequest } from '@truffe-pet-health/shared/api/reports';

import { buildSummaryModel, type SummaryModel, type SummarySectionModel } from './model.ts';
import {
  NOW,
  OWNER_NAME,
  OWNER_PHONE,
  PROPOSAL_PRODUCT,
  ZONE,
  archivedData,
  emptyData,
  fullData,
  hasHostileChars,
  hostileData,
  manyVisitsData,
} from './fixtures/summary-data.ts';

import { SUMMARY_LIMITS } from '@truffe-pet-health/shared/reports/limits';

const ALL = [...SUMMARY_SECTIONS];

function build(
  data = fullData(),
  request: Partial<SummaryRequest> = {},
  language: 'fr' | 'en' = 'en',
): SummaryModel {
  return buildSummaryModel(data, { language, sections: ALL, ...request }, { now: NOW });
}

function section(m: SummaryModel, id: string): SummarySectionModel {
  const s = m.sections.find((x) => x.id === id);
  if (!s) throw new Error(`section ${id} missing`);
  return s;
}

const cells = (s: SummarySectionModel): string => JSON.stringify(s.rows ?? []);
const fmt = (d: string, lang: 'fr' | 'en' = 'en'): string =>
  formatDate(d, lang, { timeZone: ZONE });

describe('buildSummaryModel: sections and order [FR-177]', () => {
  it('lists the seven sections in the FR-177 order with the catalogue titles', () => {
    const m = build();
    expect(m.sections.map((s) => s.id)).toEqual([...SUMMARY_SECTIONS]);
    expect(m.sections.map((s) => s.title)).toEqual(
      SUMMARY_SECTIONS.map((id) => resources.en.reports.sections[id]),
    );
  });

  it('keeps the FR-177 order whatever the order of the request, and only the chosen sections [FR-177, FR-178]', () => {
    const m = build(fullData(), { sections: ['contacts', 'vaccinations', 'conditions'] });
    expect(m.sections.map((s) => s.id)).toEqual(['conditions', 'vaccinations', 'contacts']);
    expect(JSON.stringify(m)).not.toContain('Border Collie');
  });

  it('puts identification first with species, breed, sex, birth date, chip and passport numbers', () => {
    const first = build().sections[0]!;
    expect(first.id).toBe('identification');
    const values = JSON.stringify(first.fields);
    for (const v of [
      'Rex',
      'Border Collie',
      '250269604000001',
      'FR-PASS-0042',
      fmt('2020-04-12'),
    ]) {
      expect(values).toContain(v);
    }
    const labels = (first.fields ?? []).map((f) => f.label);
    expect(labels).toContain(resources.en.reports.pdf.fields.identificationNumber);
    expect(labels).toContain(resources.en.reports.pdf.fields.passportNumber);
  });

  it('shows an approximate birth date as "about <year>"', () => {
    const d = fullData();
    d.pet.birthDate = { month: '2020-05', approximate: true };
    expect(JSON.stringify(build(d).sections[0]!.fields)).toContain('2020');
    expect(JSON.stringify(build(d).sections[0]!.fields)).not.toContain('2020-05-');
  });
});

describe('buildSummaryModel: header and footer data [FR-179] [CL-04]', () => {
  it('has the title, the generation date, time and zone, and the included sections', () => {
    const m = build(fullData(), { sections: ['vaccinations', 'contacts'] });
    expect(m.title).toBe('Health summary: Rex');
    expect(m.generatedLine).toContain(fmt('2027-01-01'));
    expect(m.generatedLine).toContain('10:04');
    expect(m.generatedLine).toContain(ZONE);
    expect(m.includedLine).toContain(resources.en.reports.sections.vaccinations);
    expect(m.includedLine).toContain(resources.en.reports.sections.contacts);
    expect(m.includedLine).not.toContain(resources.en.reports.sections.visits);
  });

  it('carries DISC-6 in the PDF language', () => {
    expect(build().disc6).toBe(resources.en.reports.pdf.disc6);
    expect(build(fullData(), {}, 'fr').disc6).toBe(resources.fr.reports.pdf.disc6);
  });

  it('is fully in the PDF language, independent of the interface [FR-178]', () => {
    const m = build(fullData(), {}, 'fr');
    expect(m.language).toBe('fr');
    expect(m.title).toBe('Résumé de santé : Rex');
    expect(m.sections.map((s) => s.title)).toEqual(
      SUMMARY_SECTIONS.map((id) => resources.fr.reports.sections[id]),
    );
    expect(m.generatedLine).toContain(fmt('2027-01-01', 'fr'));
    const vacc = section(m, 'vaccinations');
    expect(vacc.columns).toEqual(expect.arrayContaining([resources.fr.reports.pdf.fields.product]));
    expect(cells(vacc)).toContain('expiré le');
    expect(cells(vacc)).toContain('valide jusqu’au');
  });

  it('has no owner block unless requested, and then the typed name and phone [FR-177]', () => {
    expect(build().header.owner).toBeUndefined();
    expect(JSON.stringify(build())).not.toContain(OWNER_NAME);
    const m = build(fullData(), { owner: { name: OWNER_NAME, phone: OWNER_PHONE } });
    expect(m.header.owner).toMatchObject({ name: OWNER_NAME, phone: OWNER_PHONE });
  });

  it('[FR-177] prints the passport model in the identification section (en and fr)', () => {
    for (const lang of ['en', 'fr'] as const) {
      const fields = build(fullData(), {}, lang).sections[0]!.fields ?? [];
      const row = fields.find((x) => x.label === resources[lang].reports.pdf.fields.passportModel);
      expect(row?.value).toBe(resources[lang].pets.passport.models['legacy-577-2013']);
    }
  });

  it('[FR-177] the archived or deceased header carries the statusChangedAt date', () => {
    const d = archivedData('deceased');
    d.pet.statusChangedAt = '2027-03-05T10:00:00.000Z';
    expect(build(d).header.statusNote).toBe(
      resources.en.reports.pdf.deceasedOn.replace('{date}', fmt('2027-03-05T10:00:00.000Z')),
    );
    const r = archivedData('rehomed');
    r.pet.statusChangedAt = '2027-03-05T10:00:00.000Z';
    expect(build(r, {}, 'fr').header.statusNote).toContain(fmt('2027-03-05T10:00:00.000Z', 'fr'));
  });

  it('notes an archived or deceased pet in the header', () => {
    expect(build().header.statusNote).toBeUndefined();
    expect(build(archivedData('deceased')).header.statusNote).toBe(
      resources.en.reports.pdf.deceased,
    );
    expect(build(archivedData('rehomed')).header.statusNote).toBe(
      resources.en.reports.pdf.archived,
    );
  });
});

describe('buildSummaryModel: periods [FR-177]', () => {
  it('lists only the visit of today - 2 months with the default period (12 months)', () => {
    const v = section(build(), 'visits');
    expect(cells(v)).toContain('Annual check-up');
    expect(cells(v)).not.toContain('Limping');
  });

  it.each([
    [3, false],
    [6, false],
    [12, false],
    [24, true],
    ['all', true],
  ] as const)('period %s: old visit listed = %s', (period, listed) => {
    const v = section(build(fullData(), { visitsPeriodMonths: period }), 'visits');
    expect(cells(v).includes('Limping')).toBe(listed);
    expect(cells(v)).toContain('Annual check-up');
  });

  it('excludes planned (future) appointments', () => {
    const v = section(build(fullData(), { visitsPeriodMonths: 'all' }), 'visits');
    expect(cells(v)).not.toContain('FUTUREAPPOINTMENT');
  });

  it('lists visits newest first', () => {
    const v = section(build(fullData(), { visitsPeriodMonths: 'all' }), 'visits');
    const text = cells(v);
    expect(text.indexOf('Annual check-up')).toBeLessThan(text.indexOf('Limping'));
  });

  it('lists antiparasitics of the last 12 months only, whatever the visits period', () => {
    for (const visitsPeriodMonths of [3, 'all'] as const) {
      const a = section(build(fullData(), { visitsPeriodMonths }), 'antiparasitics');
      expect(cells(a)).toContain('Bravecto');
      expect(cells(a)).not.toContain('Milbemax');
    }
  });

  it('applies periods on the local date of the owner zone', () => {
    // 2027-01-01T23:30Z is already 2027-01-02 in Paris: a record on 2026-01-01 is then outside 12 months.
    const d = fullData();
    d.records = [
      {
        recordId: '01JDX5K8Q2N3V4W5X6Y7Z9AAAA',
        category: 'antiparasitic',
        date: '2026-01-02',
        type: 'external',
        product: 'EDGE',
        administeredBy: 'owner',
        origin: { type: 'manual' },
      },
    ];
    const at = (iso: string) =>
      buildSummaryModel(
        d,
        { language: 'en', sections: ['antiparasitics'] },
        { now: new Date(iso) },
      );
    expect(cells(at('2027-01-01T09:00:00Z').sections[0]!)).toContain('EDGE');
    expect(cells(at('2027-01-02T23:30:00Z').sections[0]!)).not.toContain('EDGE');
  });
});

describe('buildSummaryModel: vaccinations [FR-177] [CL-03]', () => {
  it('shows "expired on" or "valid until" from the recorded date, with words only, newest first', () => {
    const vacc = section(build(), 'vaccinations');
    const text = cells(vacc);
    expect(text).toContain(`expired on ${fmt('2026-12-31')}`);
    expect(text).toContain(`valid until ${fmt('2028-01-01')}`);
    expect(text).toContain('LOT-RAB-77');
    expect(text.indexOf('Nobivac DHP')).toBeLessThan(text.indexOf('Rabisin'));
  });

  it('states no legal travel status', () => {
    const text = JSON.stringify(section(build(), 'vaccinations')).toLowerCase();
    for (const w of ['legal', 'travel', 'compliant', 'valid for entry'])
      expect(text).not.toContain(w);
  });
});

describe('buildSummaryModel: courses and conditions [FR-177]', () => {
  it('lists the active course with its dosage as recorded, followed by DISC-5', () => {
    const c = section(build(), 'courses');
    expect(cells(c)).toContain('Metacam 1.5 mg/ml');
    expect(cells(c)).toContain('1 dose daily');
    expect(cells(c)).not.toContain('ENDEDCOURSE');
    expect(c.disclaimer).toBe(resources.en.reports.pdf.disc5);
  });

  it('does not carry DISC-5 on other sections', () => {
    for (const s of build().sections.filter((x) => x.id !== 'courses')) {
      expect(s.disclaimer).toBeUndefined();
    }
  });

  it('lists active allergies and conditions only', () => {
    const c = section(build(), 'conditions');
    expect(cells(c)).toContain('Chicken allergy');
    expect(cells(c)).not.toContain('RESOLVEDCONDITION');
  });
});

describe('buildSummaryModel: contacts [FR-177]', () => {
  it('lists the primary vet first, then the emergency contacts, and nothing else', () => {
    const c = section(build(), 'contacts');
    expect(c.rows).toHaveLength(2);
    expect(c.rows![0]![0]).toBe(resources.en.reports.pdf.contactRoles.primaryVet);
    expect(c.rows![1]![0]).toBe(resources.en.reports.pdf.contactRoles.emergency);
    expect(cells(c)).toContain('Clinique des Lilas');
    expect(cells(c)).toContain('Urgences Vétérinaires 24h');
    expect(cells(c)).not.toContain('NOTLISTEDCLINIC');
  });

  it('lists a contact that is both primary and emergency once', () => {
    const d = fullData();
    d.contacts[0]!.emergency = true;
    expect(section(build(d), 'contacts').rows).toHaveLength(2);
  });
});

describe('buildSummaryModel: no records [FR-177]', () => {
  it('keeps the identification and prints "No records" in every empty section', () => {
    const m = build(emptyData());
    expect(m.sections).toHaveLength(SUMMARY_SECTIONS.length);
    expect(m.sections[0]!.fields?.length).toBeGreaterThan(0);
    for (const s of m.sections.slice(1)) {
      expect(s.emptyText).toBe(resources.en.reports.pdf.noRecords);
      expect(s.rows ?? []).toHaveLength(0);
    }
  });

  it('does not carry the empty text on a populated section', () => {
    for (const s of build().sections) expect(s.emptyText).toBeUndefined();
  });
});

describe('buildSummaryModel: confirmed data only [FR-179] [CL-05]', () => {
  it('skips an ai-import record without confirmedBy and reports it', () => {
    const m = build();
    expect(JSON.stringify(m)).not.toContain(PROPOSAL_PRODUCT);
    expect(m.skippedRecordIds).toEqual(['01JDX5K8Q2N3V4W5X6Y7Z00013']);
  });

  it('keeps a confirmed ai-import record', () => {
    expect(cells(section(build(), 'vaccinations'))).toContain('CONFIRMEDIMPORTPRODUCT');
  });

  it('has no skipped id when everything is confirmed', () => {
    const d = fullData();
    d.records = d.records.filter((r) => r.recordId !== '01JDX5K8Q2N3V4W5X6Y7Z00013');
    expect(build(d).skippedRecordIds).toEqual([]);
  });
});

describe('buildSummaryModel: caps and sanitising [FR-177] [CL-06] [CL-07]', () => {
  it('caps a section at 200 rows and says how many are not shown', () => {
    const v = section(
      build(manyVisitsData(250), { visitsPeriodMonths: 'all', sections: ['visits'] }),
      'visits',
    );
    expect(v.rows).toHaveLength(SUMMARY_LIMITS.maxRowsPerSection);
    expect(v.moreNotShown).toContain('50');
    expect(cells(v)).toContain('Visit number 1"');
    expect(cells(v)).not.toContain('Visit number 201"');
  });

  it('has no "not shown" line under the cap', () => {
    expect(section(build(), 'visits').moreNotShown).toBeUndefined();
  });

  it('truncates long free text to 2,000 characters with an ellipsis', () => {
    const v = section(build(hostileData(), { visitsPeriodMonths: 'all' }), 'visits');
    const cell = v.rows!.flat().find((c) => c.includes('AAAA'))!;
    expect(cell).toBeDefined();
    expect(Array.from(cell).length).toBeLessThanOrEqual(SUMMARY_LIMITS.maxTextChars);
    expect(cell.endsWith('…')).toBe(true);
  });

  it('strips bidi, control and zero-width characters from every user text', () => {
    const json = JSON.stringify(build(hostileData(), { visitsPeriodMonths: 'all' }));
    expect(hasHostileChars(json)).toBe(false);
    expect(json).not.toMatch(/\\u202|\\u2066|\\u2069|\\u200b|\\u0007/i);
    expect(json).toContain('Bark');
  });
});
