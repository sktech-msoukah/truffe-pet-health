// [FR-062] [FR-063] [FR-065] [FR-067] [FR-068] [FR-070] [FR-073] [FR-074] [FR-077] [FR-080] [FR-082] record schemas.
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  CompleteAppointmentInputSchema,
  DeleteRecordQuerySchema,
  DosesQuerySchema,
  HealthStatusSchema,
  RecordCreateSchema,
  RecordPatchSchema,
  RecordViewSchema,
  StopCourseInputSchema,
  TimelinePageSchema,
  TimelineQuerySchema,
} from './records.ts';
import { HEALTH_RECORD_CATEGORIES } from '../model/keys.ts';
import { RECORD_LIMITS, RECORD_TEXT_MAX } from '../records/limits.ts';
import { ALL_VACCINE_VALENCES } from '../records/valences.ts';
import { MAX_DOSES_PER_DAY, MIN_DOSE_SPACING_MINUTES } from '../time/doses.ts';
import { DoseScheduleSchema } from './reminders.ts';
import { RecordCategorySchema, ValenceSchema } from './records.ts';

const wire = (issue: z.core.$ZodIssue): string =>
  issue.code === 'custom'
    ? ((issue.params as { code?: string } | undefined)?.code ?? 'custom')
    : issue.code;
const codes = (schema: z.ZodType, input: unknown): string[] => {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map(wire);
};

const vacc = { category: 'vaccination', date: '2026-03-01', valences: ['rabies'] };
const med = {
  category: 'medication',
  medication: 'Metacam',
  dosageText: '  0,5 ml\n matin  ',
  schedule: { kind: 'times', times: ['08:00', '20:00'] },
  start: '2026-03-01',
  end: { type: 'days', count: 10 },
};

describe('[FR-062] vaccination create', () => {
  it('[FR-062] accepts a minimal vaccination', () => {
    expect(RecordCreateSchema.safeParse(vacc).success).toBe(true);
  });
  it('[FR-062] missing valences and date give `required`', () => {
    expect(codes(RecordCreateSchema, { category: 'vaccination' })).toEqual([
      'required',
      'required',
    ]);
  });
  it('[FR-062] duplicate valences', () => {
    expect(codes(RecordCreateSchema, { ...vacc, valences: ['rabies', 'rabies'] })).toContain(
      'duplicate_valence',
    );
  });
  it('[FR-063] validity ordering codes', () => {
    expect(codes(RecordCreateSchema, { ...vacc, validFrom: '2026-02-01' })).toContain(
      'valid_from_before_date',
    );
    expect(codes(RecordCreateSchema, { ...vacc, validUntil: '2026-03-01' })).toContain(
      'valid_until_not_after_date',
    );
    expect(
      codes(RecordCreateSchema, { ...vacc, validFrom: '2026-03-05', validUntil: '2026-03-05' }),
    ).toContain('valid_until_not_after_valid_from');
  });
  it('[FR-062] classification only with rabies', () => {
    expect(
      codes(RecordCreateSchema, { ...vacc, valences: ['lyme'], rabiesClassification: 'booster' }),
    ).toContain('classification_not_rabies');
    expect(RecordCreateSchema.safeParse({ ...vacc, rabiesClassification: null }).success).toBe(
      true,
    );
  });
  it('[FR-065] booster needs validUntil', () => {
    const booster = { title: 'Rappel', dueDate: '2027-03-01', leadDays: [7] };
    expect(codes(RecordCreateSchema, { ...vacc, booster })).toContain(
      'booster_without_valid_until',
    );
    expect(
      RecordCreateSchema.safeParse({ ...vacc, validUntil: '2027-03-01', booster }).success,
    ).toBe(true);
    expect(RecordCreateSchema.safeParse({ ...vacc, booster: null }).success).toBe(true);
  });
  it('[FR-062] unknown keys are refused', () => {
    expect(codes(RecordCreateSchema, { ...vacc, unknownField: 'x' })).toContain(
      'unrecognized_keys',
    );
  });
});

describe('[FR-067] [FR-068] antiparasitic create', () => {
  const base = {
    category: 'antiparasitic',
    date: '2026-03-01',
    type: 'internal',
    administeredBy: 'owner',
  };
  it('[FR-067] accepts internal without vet data', () => {
    expect(RecordCreateSchema.safeParse(base).success).toBe(true);
  });
  it('[FR-067] echinococcus requires time, vetName and clinic', () => {
    const r = RecordCreateSchema.safeParse({ ...base, type: 'echinococcus' });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path.join('.'))).toEqual(['time', 'vetName', 'clinic']);
  });
  it('[FR-068] recurrence needs a reminder and no default', () => {
    expect(
      codes(RecordCreateSchema, { ...base, recurrence: { every: 3, unit: 'months' } }),
    ).toEqual(['required']);
  });
  it('[FR-068] recurrence ranges per unit and lead_exceeds_interval', () => {
    const reminder = { title: 'Vermifuge', leadDays: [7] };
    expect(
      codes(RecordCreateSchema, { ...base, recurrence: { every: 53, unit: 'weeks' }, reminder }),
    ).toContain('out_of_range');
    expect(
      codes(RecordCreateSchema, { ...base, recurrence: { every: 366, unit: 'days' }, reminder }),
    ).toEqual([]);
    expect(
      codes(RecordCreateSchema, { ...base, recurrence: { every: 7, unit: 'days' }, reminder }),
    ).toContain('lead_exceeds_interval');
  });
});

describe('[FR-070] [FR-073] [FR-074] medication create', () => {
  it('[FR-073] keeps dosageText byte for byte', () => {
    const r = RecordCreateSchema.safeParse(med);
    expect(r.success).toBe(true);
    expect((r.data as { dosageText: string }).dosageText).toBe('  0,5 ml\n matin  ');
  });
  it('[FR-073] dosageText is required, at most 500 characters', () => {
    expect(codes(RecordCreateSchema, { ...med, dosageText: undefined })).toEqual(['required']);
    expect(codes(RecordCreateSchema, { ...med, dosageText: '' })).toEqual(['required']);
    expect(codes(RecordCreateSchema, { ...med, dosageText: 'x'.repeat(501) })).toEqual([
      'too_long',
    ]);
  });
  it('[FR-070] end before start', () => {
    expect(
      codes(RecordCreateSchema, { ...med, end: { type: 'until', date: '2026-02-01' } }),
    ).toContain('end_before_start');
  });
  it('[FR-070] course end variants', () => {
    expect(RecordCreateSchema.safeParse({ ...med, end: { type: 'ongoing' } }).success).toBe(true);
    expect(codes(RecordCreateSchema, { ...med, end: { type: 'days', count: 366 } })).toContain(
      'out_of_range',
    );
  });
  it('[FR-070] schedule rules', () => {
    expect(codes(DoseScheduleSchema, { kind: 'times', times: ['08:00', '08:20'] })).toEqual([
      'times_too_close',
    ]);
    expect(codes(DoseScheduleSchema, { kind: 'times', times: ['00:10', '23:50'] })).toEqual([
      'times_too_close',
    ]);
    expect(codes(DoseScheduleSchema, { kind: 'times', times: ['08:00', '08:30'] })).toEqual([]);
    const thirteen = Array.from({ length: 13 }, (_, i) => `${String(i).padStart(2, '0')}:00`);
    expect(codes(DoseScheduleSchema, { kind: 'times', times: thirteen })).toEqual([
      'too_many_doses_per_day',
    ]);
    expect(
      codes(DoseScheduleSchema, { kind: 'every_hours', every: 1, firstTime: '08:00' }),
    ).toEqual(['out_of_range']);
    expect(
      codes(DoseScheduleSchema, { kind: 'every_hours', every: 8, firstTime: '08:00' }),
    ).toEqual([]);
    expect(codes(DoseScheduleSchema, { kind: 'weekdays', days: [8], times: ['08:00'] })).toEqual([
      'out_of_range',
    ]);
    expect(codes(DoseScheduleSchema, { kind: 'weekdays', days: [1, 3], times: ['08:00'] })).toEqual(
      [],
    );
  });
});

describe('[FR-077] visit and condition create', () => {
  it('[FR-077] planned visit needs a time', () => {
    const v = { category: 'visit', status: 'planned', date: '2026-04-01', visitType: 'check_up' };
    expect(codes(RecordCreateSchema, v)).toEqual(['required']);
    expect(
      RecordCreateSchema.safeParse({ ...v, time: '10:00', reminder: { leadDays: [1] } }).success,
    ).toBe(true);
    expect(RecordCreateSchema.safeParse({ ...v, status: 'completed' }).success).toBe(true);
  });
  it('[FR-078] condition defaults to active, since may be partial', () => {
    const c = {
      category: 'condition',
      name: 'Allergie',
      conditionType: 'allergy',
      since: '2024-05',
    };
    const r = RecordCreateSchema.safeParse(c);
    expect(r.success).toBe(true);
    expect((r.data as { status: string }).status).toBe('active');
    expect(RecordCreateSchema.safeParse({ ...c, since: '2024' }).success).toBe(true);
    expect(codes(RecordCreateSchema, { ...c, since: '2024-13' })).toEqual(['invalid_date']);
  });
  it('[FR-078] blank name is required', () => {
    expect(
      codes(RecordCreateSchema, { category: 'condition', name: '  ', conditionType: 'other' }),
    ).toEqual(['required']);
  });
  it('[FR-082] too long notes', () => {
    expect(codes(RecordCreateSchema, { ...vacc, notes: 'x'.repeat(2001) })).toEqual(['too_long']);
  });
});

describe('[FR-062] [FR-070] control characters in free texts (S-2, CL-02)', () => {
  it('[FR-062] notes with NUL or ESC are refused as invalid_characters', () => {
    expect(codes(RecordCreateSchema, { ...vacc, notes: 'a\u0000\u001b[31mb' })).toEqual([
      'invalid_characters',
    ]);
  });
  it('[FR-062] line breaks and tabs stay accepted', () => {
    const r = RecordCreateSchema.safeParse({ ...vacc, notes: 'line1\nline2\r\n\tx' });
    expect(r.success).toBe(true);
    expect((r.data as { notes: string }).notes).toBe('line1\nline2\r\n\tx');
  });
  it('[FR-077] visit reason with BEL is refused, also on patch', () => {
    const v = { category: 'visit', status: 'completed', date: '2026-04-01', visitType: 'check_up' };
    expect(codes(RecordCreateSchema, { ...v, reason: 'a\u0007' })).toEqual(['invalid_characters']);
    expect(codes(RecordPatchSchema, { category: 'visit', reason: 'a\u0007' })).toEqual([
      'invalid_characters',
    ]);
    expect(RecordCreateSchema.safeParse({ ...v, reason: 'line1\nline2' }).success).toBe(true);
  });
  it('[FR-074] stop reason with NUL is refused', () => {
    expect(codes(StopCourseInputSchema, { stoppedOn: '2026-03-05', reason: '\u0000' })).toEqual([
      'invalid_characters',
    ]);
  });
  it('[FR-073] dosageText: control characters refused, line breaks kept byte for byte', () => {
    expect(codes(RecordCreateSchema, { ...med, dosageText: '1 ml\u0000' })).toEqual([
      'invalid_characters',
    ]);
    expect(codes(RecordCreateSchema, { ...med, dosageText: 'a\tb' })).toEqual([
      'invalid_characters',
    ]);
    expect(RecordCreateSchema.safeParse({ ...med, dosageText: ' a\r\nb ' }).success).toBe(true);
  });
});

describe('[FR-082] [FR-213] patch', () => {
  it('[FR-082] needs category and at least one field', () => {
    expect(codes(RecordPatchSchema, { category: 'visit' })).toEqual(['no_changes']);
    expect(RecordPatchSchema.safeParse({ category: 'visit', notes: 'x' }).success).toBe(true);
    expect(RecordPatchSchema.safeParse({ notes: 'x' }).success).toBe(false);
  });
  it('[FR-082] cross-field rules apply when both fields are present', () => {
    expect(
      codes(RecordPatchSchema, {
        category: 'vaccination',
        validUntil: '2026-01-01',
        date: '2026-02-01',
      }),
    ).toContain('valid_until_not_after_date');
    expect(
      RecordPatchSchema.safeParse({ category: 'vaccination', validUntil: '2026-01-01' }).success,
    ).toBe(true);
  });
  it('[FR-082] category-specific fields only', () => {
    expect(RecordPatchSchema.safeParse({ category: 'visit', medication: 'x' }).success).toBe(false);
  });
  it('[FR-082] R-16: null clears an optional field, per category', () => {
    const ok = (body: Record<string, unknown>) => RecordPatchSchema.safeParse(body).success;
    expect(ok({ category: 'vaccination', validUntil: null, validFrom: null, batch: null })).toBe(
      true,
    );
    expect(ok({ category: 'vaccination', rabiesClassification: null, notes: null })).toBe(true);
    expect(ok({ category: 'antiparasitic', time: null, product: null, vetName: null })).toBe(true);
    expect(ok({ category: 'medication', route: null, prescriber: null, notes: null })).toBe(true);
    expect(ok({ category: 'visit', time: null, reason: null, clinic: null })).toBe(true);
    expect(ok({ category: 'condition', since: null, resolvedOn: null, notes: null })).toBe(true);
  });
  it('[FR-082] R-16: null is a change, and cross-field refines treat it as absent', () => {
    expect(codes(RecordPatchSchema, { category: 'visit', time: null })).toEqual([]);
    expect(
      codes(RecordPatchSchema, {
        category: 'vaccination',
        date: '2026-02-01',
        validUntil: null,
        validFrom: null,
      }),
    ).toEqual([]);
  });
  it('[FR-082] R-16: required fields stay non-null and create refuses null', () => {
    const ok = (body: Record<string, unknown>) => RecordPatchSchema.safeParse(body).success;
    expect(ok({ category: 'vaccination', date: null })).toBe(false);
    expect(ok({ category: 'vaccination', valences: null })).toBe(false);
    expect(ok({ category: 'medication', dosageText: null })).toBe(false);
    expect(ok({ category: 'medication', end: null })).toBe(false);
    expect(ok({ category: 'visit', visitType: null })).toBe(false);
    expect(ok({ category: 'condition', name: null })).toBe(false);
    expect(RecordCreateSchema.safeParse({ ...vacc, validUntil: null }).success).toBe(false);
  });
  it('[FR-074] medication patch keeps dosageText verbatim', () => {
    const r = RecordPatchSchema.safeParse({ category: 'medication', dosageText: ' 1 ' });
    expect((r.data as { dosageText: string }).dosageText).toBe(' 1 ');
  });
});

describe('[FR-074] [FR-077] actions and queries', () => {
  it('[FR-074] stop input', () => {
    expect(StopCourseInputSchema.safeParse({ stoppedOn: '2026-03-05' }).success).toBe(true);
    expect(codes(StopCourseInputSchema, {})).toEqual(['required']);
    expect(
      codes(StopCourseInputSchema, { stoppedOn: '2026-03-05', reason: 'x'.repeat(201) }),
    ).toEqual(['too_long']);
  });
  it('[FR-077] complete appointment input', () => {
    expect(
      CompleteAppointmentInputSchema.safeParse({ date: '2026-04-01', visitType: 'check_up' })
        .success,
    ).toBe(true);
    expect(codes(CompleteAppointmentInputSchema, { date: '2026-04-01' })).toEqual(['required']);
  });
  it('[FR-082] delete query', () => {
    expect(DeleteRecordQuerySchema.safeParse({}).success).toBe(true);
    expect(DeleteRecordQuerySchema.safeParse({ reminders: 'keep' }).success).toBe(true);
    expect(DeleteRecordQuerySchema.safeParse({ reminders: 'x' }).success).toBe(false);
  });
  it('[FR-080] timeline query defaults, categories, range', () => {
    const r = TimelineQuerySchema.parse({ categories: 'visit,condition' });
    expect(r.limit).toBe(50);
    expect(r.categories).toEqual(['visit', 'condition']);
    expect(codes(TimelineQuerySchema, { categories: 'visit,foo' })).toEqual(['invalid_category']);
    expect(codes(TimelineQuerySchema, { categories: 'visit,visit' })).toEqual([
      'duplicate_category',
    ]);
    expect(codes(TimelineQuerySchema, { from: '2026-02-01', to: '2026-01-01' })).toEqual([
      'range_inverted',
    ]);
    expect(TimelineQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(TimelineQuerySchema.safeParse({ q: '' }).success).toBe(false);
    expect(TimelineQuerySchema.parse({ limit: '10' }).limit).toBe(10);
  });
  it('[FR-071] doses query range', () => {
    expect(DosesQuerySchema.safeParse({ from: '2026-01-01', to: '2026-04-03' }).success).toBe(true);
    expect(codes(DosesQuerySchema, { from: '2026-01-01', to: '2026-04-04' })).toEqual([
      'range_too_large',
    ]);
    expect(codes(DosesQuerySchema, { from: '2026-01-02', to: '2026-01-01' })).toEqual([
      'range_inverted',
    ]);
  });
});

describe('[FR-063] [FR-078] [FR-080] responses', () => {
  const view = {
    recordId: '01JDX5K8Q2N3V4W5X6Y7Z8A9BC',
    petId: '01JDX5K8Q2N3V4W5X6Y7Z8A9BD',
    category: 'vaccination',
    date: '2026-03-01',
    origin: { type: 'manual' },
    documents: [],
    linkedReminders: [],
    warnings: [],
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    version: 1,
    valences: ['rabies'],
  };
  it('[FR-063] RecordView keeps category fields', () => {
    const r = RecordViewSchema.safeParse(view);
    expect(r.success).toBe(true);
    expect((r.data as Record<string, unknown>).valences).toEqual(['rabies']);
  });
  it('[FR-080] timeline page', () => {
    expect(
      TimelinePageSchema.safeParse({
        items: [
          {
            recordId: view.recordId,
            category: 'visit',
            date: '2026-03-01',
            title: 'x',
            origin: 'manual',
            hasReminder: false,
            updatedAt: view.updatedAt,
            version: 1,
          },
        ],
      }).success,
    ).toBe(true);
  });
  it('[FR-078] health status with the rabies slot (widened by 009)', () => {
    expect(
      HealthStatusSchema.safeParse({
        today: '2026-03-01',
        vaccinations: [],
        conditions: [],
        courses: [],
        rabies: { status: 'unknown', future: 1 },
      }).success,
    ).toBe(true);
    expect(
      HealthStatusSchema.safeParse({
        today: '2026-03-01',
        vaccinations: [],
        conditions: [],
        courses: [],
        rabies: { status: 'valid' },
      }).success,
    ).toBe(true); // 009 widens the slot (CL-11)
  });
});

describe('[FR-062] single sources of the record constants', () => {
  it('[FR-062] category enum is HEALTH_RECORD_CATEGORIES', () => {
    expect(RecordCategorySchema.options).toEqual([...HEALTH_RECORD_CATEGORIES]);
  });
  it('[FR-062] Valence enum equals the species-derived list and the contract enum', () => {
    expect(ValenceSchema.options).toEqual([...ALL_VACCINE_VALENCES]);
    // contracts/openapi.yaml components.schemas.Valence
    expect([...ALL_VACCINE_VALENCES].sort()).toEqual(
      [
        'rabies',
        'distemper',
        'hepatitis',
        'parvovirus',
        'leptospirosis',
        'parainfluenza',
        'kennel_cough',
        'lyme',
        'leishmaniasis',
        'panleukopenia',
        'calicivirus',
        'herpesvirus',
        'feline_leukaemia',
        'chlamydia',
        'other',
      ].sort(),
    );
    expect(ALL_VACCINE_VALENCES.at(-1)).toBe('other');
  });
  it('[FR-070] dose limits come from time/doses.ts', () => {
    expect(MAX_DOSES_PER_DAY).toBe(12);
    expect(MIN_DOSE_SPACING_MINUTES).toBe(30);
    const thirteen = Array.from({ length: 13 }, (_, i) => `${String(i).padStart(2, '0')}:00`);
    expect(codes(DoseScheduleSchema, { kind: 'times', times: thirteen })).toEqual([
      'too_many_doses_per_day',
    ]);
  });
  it('[FR-062] text limits come from records/limits.ts', () => {
    expect(RECORD_TEXT_MAX.shortText).toBe(120);
    for (const k of [
      'product',
      'manufacturer',
      'medication',
      'prescriber',
      'vetName',
      'clinic',
      'conditionName',
    ] as const) {
      expect(RECORD_TEXT_MAX[k]).toBe(RECORD_TEXT_MAX.shortText);
    }
    expect(RECORD_LIMITS.courseDaysMax).toBe(365);
    expect(codes(RecordCreateSchema, { ...vacc, product: 'x'.repeat(121) })).toEqual(['too_long']);
  });
});

describe('[FR-070] [FR-074] course length bound (T002 A2)', () => {
  it('[FR-070] an until course lasts at most 365 days on create', () => {
    // 2026-03-01 + 364 days = 2027-02-28: 365 days, accepted
    expect(
      RecordCreateSchema.safeParse({ ...med, end: { type: 'until', date: '2027-02-28' } }).success,
    ).toBe(true);
    expect(
      codes(RecordCreateSchema, { ...med, end: { type: 'until', date: '2027-03-01' } }),
    ).toEqual(['out_of_range']);
  });
  it('[FR-074] the bound applies to an end edit that carries start, and an end-only edit passes the schema', () => {
    const patch = {
      category: 'medication',
      start: '2026-03-01',
      end: { type: 'until', date: '2027-03-01' },
    };
    expect(codes(RecordPatchSchema, patch)).toEqual(['out_of_range']);
    expect(
      RecordPatchSchema.safeParse({ ...patch, end: { type: 'until', date: '2027-02-28' } }).success,
    ).toBe(true);
    expect(
      codes(RecordPatchSchema, {
        category: 'medication',
        start: '2026-03-01',
        end: { type: 'until', date: '2026-02-01' },
      }),
    ).toEqual(['end_before_start']);
    expect(
      RecordPatchSchema.safeParse({
        category: 'medication',
        end: { type: 'until', date: '2030-01-01' },
      }).success,
    ).toBe(true);
  });
  it('[FR-070] a medication record has no own date: it is derived from start by the service', () => {
    expect(RecordCreateSchema.safeParse({ ...med, date: '2026-03-02' }).success).toBe(false);
    expect(
      RecordPatchSchema.safeParse({ category: 'medication', date: '2026-03-02' }).success,
    ).toBe(false);
  });
});

// 006: additive changes [FR-117] [FR-176].
describe('[FR-176] vetContactId on records', () => {
  const CONTACT = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
  const bodies = [
    { category: 'vaccination', date: '2026-03-01', valences: ['lyme'] },
    { category: 'antiparasitic', date: '2026-03-01', type: 'internal', administeredBy: 'owner' },
    {
      category: 'medication',
      medication: 'M',
      dosageText: 'd',
      schedule: { kind: 'times', times: ['08:00'] },
      start: '2026-03-01',
      end: { type: 'ongoing' },
    },
    { category: 'visit', status: 'completed', date: '2026-03-01', visitType: 'check_up' },
  ];
  for (const b of bodies) {
    it(`[FR-176] ${b.category}: create accepts vetContactId, rejects a malformed id`, () => {
      expect(RecordCreateSchema.safeParse({ ...b, vetContactId: CONTACT }).success).toBe(true);
      expect(RecordCreateSchema.safeParse({ ...b, vetContactId: 'x' }).success).toBe(false);
      expect(RecordCreateSchema.safeParse(b).success).toBe(true);
    });
    it(`[FR-176] ${b.category}: patch accepts vetContactId and null to clear`, () => {
      expect(
        RecordPatchSchema.safeParse({ category: b.category, vetContactId: CONTACT }).success,
      ).toBe(true);
      expect(
        RecordPatchSchema.safeParse({ category: b.category, vetContactId: null }).success,
      ).toBe(true);
    });
  }
  it('[FR-176] a condition has no vet contact', () => {
    expect(
      RecordCreateSchema.safeParse({
        category: 'condition',
        name: 'N',
        conditionType: 'allergy',
        vetContactId: CONTACT,
      }).success,
    ).toBe(false);
  });
});

describe('[FR-117] RecordView documents (006)', () => {
  const ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
  const NOW = '2026-12-26T10:00:00Z';
  const view = {
    recordId: ID,
    petId: ID,
    category: 'visit',
    date: '2026-03-01',
    origin: { type: 'manual' },
    documents: [] as unknown[],
    linkedReminders: [],
    warnings: [],
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  it('[FR-117] 005 payloads with `documents: []` and `{ docId }` items still parse', () => {
    expect(RecordViewSchema.safeParse(view).success).toBe(true);
    expect(RecordViewSchema.safeParse({ ...view, documents: [{ docId: ID }] }).success).toBe(true);
  });
  it('[FR-117] documents carry the summary and vetContact is optional', () => {
    const r = RecordViewSchema.safeParse({
      ...view,
      documents: [{ docId: ID, title: 'T', docType: 'invoice', status: 'available', pages: 2 }],
      vetContact: { contactId: ID, clinicName: 'C', emergency: false },
    });
    expect(r.success).toBe(true);
  });
});

describe('[FR-143] 007 origin additions (optional)', () => {
  it('[FR-143] 005 origins still parse; ai-import origin carries confirmedBy, editedFields, sourcePage', async () => {
    const { OriginSchema } = await import('./records.ts');
    expect(OriginSchema.safeParse({ type: 'manual' }).success).toBe(true);
    expect(
      OriginSchema.safeParse({
        type: 'ai-import',
        importId: '01JDX5K8Q2N3V4W5X6Y7Z8A9BC',
        confirmedBy: 'sub-1',
        editedFields: ['date'],
        sourcePage: 2,
      }).success,
    ).toBe(true);
    expect(OriginSchema.safeParse({ type: 'ai-import', sourcePage: 21 }).success).toBe(false);
  });
});

describe('[FR-154] [FR-042] 009 widened rabies slot (CL-11)', () => {
  const health = (rabies: unknown) =>
    HealthStatusSchema.safeParse({
      today: '2026-03-01',
      vaccinations: [],
      conditions: [],
      courses: [],
      rabies,
    });
  it('[FR-154] the 005 payload { status: unknown } still parses', () => {
    expect(health({ status: 'unknown' }).success).toBe(true);
  });
  it('[FR-154] the five statuses and the new optional fields parse', () => {
    for (const status of ['valid', 'not_yet_valid', 'expired', 'invalid', 'unknown'])
      expect(health({ status }).success, status).toBe(true);
    expect(
      health({
        status: 'valid',
        validFrom: '2026-03-22',
        validUntil: '2027-02-28',
        daysLeft: 92,
        endedOn: '2026-01-01',
        failedRule: 'RULE-RAB-3',
        missing: ['valid_until'],
        rulesVersion: '2026.1',
        stale: false,
      }).success,
    ).toBe(true);
  });
  it('[FR-154] an unknown status or a bad field is refused', () => {
    expect(health({ status: 'maybe' }).success).toBe(false);
    expect(health({ status: 'valid', daysLeft: -1 }).success).toBe(false);
    expect(health({ status: 'valid', failedRule: 'RULE-X' }).success).toBe(false);
    expect(health({ status: 'unknown', missing: ['rules_unavailable'] }).success).toBe(true);
  });
});
