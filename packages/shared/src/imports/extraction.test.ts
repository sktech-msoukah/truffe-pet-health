import { describe, expect, it } from 'vitest';
import {
  EXTRACTION_FIELDS,
  EXTRACTION_LIMITS,
  EXTRACTION_TOOL_NAME,
  ExtractionPageSchema,
  ITEM_KINDS,
  PROMPT_VERSION,
  extractionToolSchema,
  isAllowedValue,
  normaliseBox,
  sanitiseExtraction,
} from './extraction.ts';

const found = (value: string, extra: object = {}) => ({
  status: 'found',
  value,
  confidence: 'high',
  ...extra,
});
const page = (fields: object, kind = 'rabies_vaccination') => ({
  docType: 'eu_passport_legacy',
  section: 'rabies_vaccination',
  items: [{ kind, fields }],
});
const codesOf = (input: unknown): string[] => {
  const r = ExtractionPageSchema.safeParse(input);
  if (r.success) return [];
  return r.error.issues.map((i) => (i as { params?: { code?: string } }).params?.code ?? i.code);
};

describe('[FR-128] extraction schema (CL-09)', () => {
  it('[FR-128] a valid rabies page parses with a box', () => {
    const r = ExtractionPageSchema.safeParse(
      page({
        product: found('Rabisin', { box: [0.1, 0.4, 0.4, 0.44] }),
        batch: { status: 'not_readable' },
        validUntil: { status: 'not_found' },
      }),
    );
    expect(r.success).toBe(true);
  });
  it('[FR-129] an `owner` field is unknown to the schema', () => {
    expect(ExtractionPageSchema.safeParse(page({ owner: found('Jane Doe') })).success).toBe(false);
    expect(ExtractionPageSchema.safeParse({ ...page({}), owner: 'x' }).success).toBe(false);
    expect(ExtractionPageSchema.safeParse(page({}, 'owner')).success).toBe(false);
    for (const kind of ITEM_KINDS) {
      for (const name of EXTRACTION_FIELDS[kind]) {
        expect(name).not.toMatch(/owner|address|phone|email|holder/i);
      }
    }
  });
  it('[FR-128] a value with a newline is refused, except dosageText', () => {
    expect(codesOf(page({ product: found('Rab\nisin') }))).toContain('invalid_characters');
    expect(
      ExtractionPageSchema.safeParse(
        page({ dosageText: found('1 comprimé\n2 fois par jour') }, 'prescription'),
      ).success,
    ).toBe(true);
  });
  it('[FR-128] a value of 121 characters is refused, 120 accepted, dosageText up to 500', () => {
    expect(codesOf(page({ product: found('a'.repeat(121)) }))).toContain('too_long');
    expect(ExtractionPageSchema.safeParse(page({ product: found('a'.repeat(120)) })).success).toBe(
      true,
    );
    expect(
      ExtractionPageSchema.safeParse(page({ dosageText: found('a'.repeat(500)) }, 'prescription'))
        .success,
    ).toBe(true);
    expect(codesOf(page({ dosageText: found('a'.repeat(501)) }, 'prescription'))).toContain(
      'too_long',
    );
  });
  it('[FR-128] characters outside the allow-list are refused', () => {
    expect(codesOf(page({ product: found('<script>') }))).toContain('invalid_characters');
    expect(isAllowedValue("Nobivac® 1/2 (L'été) #3 50% +°C & Co.")).toBe(false); // ® is not allowed
    expect(isAllowedValue("Nobivac 1/2 (L'été) #3 50% +°C & Co.; ok: 3,5-6")).toBe(true);
    expect(isAllowedValue('東京 クリニック')).toBe(true);
    expect(isAllowedValue('Zoë')).toBe(true);
    expect(isAllowedValue('Zoe\u0308')).toBe(true);
  });
  it('[NFR-016] [SEC-007-03] a URL is refused: "://" anywhere or a leading "www."', () => {
    expect(isAllowedValue('https://evil.example/x')).toBe(false);
    expect(isAllowedValue('see ftp://x')).toBe(false);
    expect(isAllowedValue('www.evil.example')).toBe(false);
    expect(isAllowedValue('  WWW.evil.example')).toBe(false);
    expect(isAllowedValue('Nobivac 1/2 (www ok)')).toBe(true);
    expect(codesOf(page({ product: found('https://evil.example') }))).toContain(
      'invalid_characters',
    );
  });
  it('[FR-131] found needs a value, an empty status carries none', () => {
    expect(codesOf(page({ product: { status: 'found' } }))).toContain('required');
    expect(codesOf(page({ product: { status: 'not_found', value: 'x' } }))).toContain(
      'invalid_characters',
    );
  });
  it('[FR-128] more than 12 items are refused', () => {
    const items = Array.from({ length: EXTRACTION_LIMITS.maxItemsPerPage + 1 }, () => ({
      kind: 'clinical_examination',
      fields: {},
    }));
    expect(ExtractionPageSchema.safeParse({ docType: 'vaccination_record', items }).success).toBe(
      false,
    );
  });
  it('[FR-127] doc types and sections are closed lists', () => {
    expect(ExtractionPageSchema.safeParse({ docType: 'bank_statement', items: [] }).success).toBe(
      false,
    );
    expect(
      ExtractionPageSchema.safeParse({ docType: 'passport_other', section: 'owner', items: [] })
        .success,
    ).toBe(true);
    expect(
      ExtractionPageSchema.safeParse({ docType: 'passport_other', section: 'x', items: [] })
        .success,
    ).toBe(false);
  });
  it('[FR-128] item kinds and the fields of CL-09', () => {
    expect([...ITEM_KINDS]).toEqual([
      'identification',
      'passport',
      'rabies_vaccination',
      'vaccination',
      'antiparasitic',
      'prescription',
      'clinical_examination',
    ]);
    expect(EXTRACTION_FIELDS.identification).toHaveLength(10);
    expect(EXTRACTION_FIELDS.rabies_vaccination).toEqual([
      'product',
      'manufacturer',
      'batch',
      'date',
      'validFrom',
      'validUntil',
      'vetName',
      'clinicName',
    ]);
    expect(EXTRACTION_FIELDS.antiparasitic).toContain('intervalText');
    expect(EXTRACTION_FIELDS.prescription).toEqual([
      'date',
      'prescriber',
      'clinicName',
      'medication',
      'dosageText',
      'frequencyText',
      'durationText',
    ]);
  });
});

describe('[NFR-016] Bedrock tool schema', () => {
  it('[NFR-016] is a JSON schema object without $schema, closed, with the item kinds', () => {
    const s = extractionToolSchema() as {
      type: string;
      properties: Record<string, unknown>;
      required: string[];
      $schema?: string;
      additionalProperties?: boolean;
    };
    expect(s.type).toBe('object');
    expect(s.$schema).toBeUndefined();
    expect(s.additionalProperties).toBe(false);
    expect(Object.keys(s.properties).sort()).toEqual(['docType', 'items', 'section']);
    expect(s.required).toEqual(expect.arrayContaining(['docType', 'items']));
    const text = JSON.stringify(s);
    for (const kind of ITEM_KINDS) expect(text).toContain(`"${kind}"`);
    expect(text).not.toMatch(/"owner[A-Za-z]*"s*:/); // the `owner` section is a classification value, not a field
    expect(JSON.parse(text)).toEqual(s);
  });
  it('[NFR-016] tool name and prompt version are pinned', () => {
    expect(EXTRACTION_TOOL_NAME).toBe('extract_page');
    expect(PROMPT_VERSION).toMatch(/^p\d+$/);
  });
});

describe('[FR-130] box (CL-11)', () => {
  it('[FR-130] keeps a valid box with 3 decimals', () => {
    expect(normaliseBox([0.11234, 0.4, 0.38888, 0.44])).toEqual([0.112, 0.4, 0.389, 0.44]);
  });
  it('[FR-130] drops a box out of range, inverted, empty or of the wrong length', () => {
    expect(normaliseBox([0.1, 0.1, 1.2, 0.5])).toBeUndefined();
    expect(normaliseBox([-0.1, 0.1, 0.2, 0.5])).toBeUndefined();
    expect(normaliseBox([0.5, 0.1, 0.2, 0.5])).toBeUndefined();
    expect(normaliseBox([0.1, 0.5, 0.2, 0.5])).toBeUndefined();
    expect(normaliseBox([0.1, 0.1, 0.2])).toBeUndefined();
    expect(normaliseBox([0.1, 0.1, Number.NaN, 0.5])).toBeUndefined();
    expect(normaliseBox(undefined)).toBeUndefined();
  });
});

describe('[NFR-016] sanitising raw model output', () => {
  it('[FR-129] an extra field and an unknown kind are dropped', () => {
    const r = sanitiseExtraction({
      docType: 'eu_passport_legacy',
      extra: 1,
      items: [
        {
          kind: 'rabies_vaccination',
          fields: { product: found('Rabisin'), owner: found('Jane Doe') },
        },
        { kind: 'owner_details', fields: { name: found('Jane') } },
        'junk',
        { fields: {} },
      ],
    });
    expect(r).toEqual({
      docType: 'eu_passport_legacy',
      items: [{ kind: 'rabies_vaccination', fields: { product: found('Rabisin') } }],
    });
    expect(JSON.stringify(r)).not.toContain('Jane');
  });
  it('[NFR-016] [SEC-007-03] a URL value is cleared to not_readable', () => {
    const r = sanitiseExtraction(
      page({
        product: found('https://evil.example/x'),
        batch: found('www.evil.example'),
        clinicName: found('Clinique Nord'),
      }),
    );
    expect(r?.items[0]?.fields).toEqual({
      product: { status: 'not_readable' },
      batch: { status: 'not_readable' },
      clinicName: found('Clinique Nord'),
    });
  });
  it('[FR-128] an over-long value is cleared to not_readable', () => {
    const r = sanitiseExtraction(page({ product: found('a'.repeat(121)), batch: found('A123') }));
    expect(r?.items[0]?.fields).toEqual({
      product: { status: 'not_readable' },
      batch: found('A123'),
    });
  });
  it('[FR-128] a value with a newline is flattened, with a disallowed character cleared, typographic marks folded', () => {
    const r = sanitiseExtraction(
      page({
        product: found('Rab\nisin'),
        batch: found('A<1>'),
        clinicName: found('L’Ours – Nord'),
      }),
    );
    expect(r?.items[0]?.fields).toEqual({
      product: found('Rab isin'),
      batch: { status: 'not_readable' },
      clinicName: found("L'Ours - Nord"),
    });
  });
  it('[FR-128] dosageText keeps its newlines', () => {
    const r = sanitiseExtraction(page({ dosageText: found('1 cp\r\nmatin') }, 'prescription'));
    expect(r?.items[0]?.fields).toEqual({ dosageText: found('1 cp\nmatin') });
  });
  it('[FR-131] found without a value becomes not_readable; statuses without value carry none', () => {
    const r = sanitiseExtraction(
      page({
        product: { status: 'found' },
        batch: { status: 'not_found', value: 'x', confidence: 'high' },
        date: { status: 'weird' },
        validUntil: 'x',
      }),
    );
    expect(r?.items[0]?.fields).toEqual({
      product: { status: 'not_readable' },
      batch: { status: 'not_found' },
    });
  });
  it('[FR-130] an invalid confidence and an invalid box are dropped, a valid box clamped', () => {
    const r = sanitiseExtraction(
      page({
        product: { status: 'found', value: 'A', confidence: 'certain', box: [0.1, 0.1, 0.3, 0.2] },
        batch: { status: 'found', value: 'B', confidence: 'low', box: [0.5, 0.5, 0.1, 0.1] },
        date: { status: 'found', value: 'C', box: 'x' },
        validUntil: { status: 'found', value: 'D', box: [0.11111, 0.2, 0.6, 0.9] },
      }),
    );
    expect(r?.items[0]?.fields).toEqual({
      product: { status: 'found', value: 'A', box: [0.1, 0.1, 0.3, 0.2] },
      batch: { status: 'found', value: 'B', confidence: 'low' },
      date: { status: 'found', value: 'C' },
      validUntil: { status: 'found', value: 'D', box: [0.111, 0.2, 0.6, 0.9] },
    });
  });
  it('[FR-128] items beyond 12 are dropped', () => {
    const items = Array.from({ length: 15 }, () => ({
      kind: 'clinical_examination',
      fields: { date: found('01/01/2026') },
    }));
    expect(sanitiseExtraction({ docType: 'vaccination_record', items })?.items).toHaveLength(12);
  });
  it('[NFR-016] an invalid page is undefined; missing items and fields default; an invalid section is dropped', () => {
    expect(sanitiseExtraction(null)).toBeUndefined();
    expect(sanitiseExtraction([])).toBeUndefined();
    expect(sanitiseExtraction({ docType: 'nope', items: [] })).toBeUndefined();
    expect(sanitiseExtraction({ docType: 'prescription' })).toEqual({
      docType: 'prescription',
      items: [],
    });
    expect(
      sanitiseExtraction({
        docType: 'prescription',
        section: 'zzz',
        items: [{ kind: 'passport' }],
      }),
    ).toEqual({
      docType: 'prescription',
      items: [{ kind: 'passport', fields: {} }],
    });
    expect(
      sanitiseExtraction({ docType: 'passport_other', section: 'owner', items: [] })?.section,
    ).toBe('owner');
  });
});
