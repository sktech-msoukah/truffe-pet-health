// [FR-090] [FR-091] [FR-096] [FR-083] [FR-103] Plan D19: every custom refine of 004 carries `params.code`, and each code
// is a contract ValidationIssue code. The platform validator (services/api .../validate.ts wireCode) sends
// `params.code` when it matches /^[a-z][a-z0-9_]{0,63}$/ and the raw Zod code ("custom") otherwise.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  CalendarQuerySchema,
  DoneInputSchema,
  OccurrenceEditSchema,
  REMINDER_ISSUE_CODES,
  ReminderCreateSchema,
  SkipInputSchema,
} from './reminders.ts';
import * as contactsModule from './contacts.ts';
import * as documentsModule from './documents.ts';
import * as importsModule from './imports.ts';
import { MarkReadInputSchema, UnsubscribeQuerySchema } from './notifications.ts';

// ValidationIssue.code of contracts/openapi.yaml (004 list) plus the codes reused from 003 and small extensions.
const CONTRACT_CODES = [
  'required',
  'too_long',
  'invalid_characters',
  'out_of_range',
  'duplicate_lead',
  'lead_exceeds_interval',
  'ends_before_start',
  'inapp_required',
  'date_in_future',
  'range_too_large',
  'range_inverted',
  'no_changes',
  'field_not_allowed_for_scope',
  'invalid_token',
];
const EXTENSIONS = ['invalid_date', 'duplicate_channel', 'duplicate_id', 'too_many_overrides'];

const wire = (issue: z.core.$ZodIssue): string => {
  if (issue.code !== 'custom') return issue.code;
  const c = (issue.params as { code?: unknown } | undefined)?.code;
  return typeof c === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(c) ? c : issue.code;
};

const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const base = {
  petId: PET,
  title: 'T',
  category: 'other',
  dueDate: '2026-12-01',
  recurrence: { type: 'none' },
  leadDays: [] as number[],
};
const every = (ends: unknown, n = 1, unit = 'week') => ({ type: 'every', every: n, unit, ends });

interface Case {
  name: string;
  schema: z.ZodType;
  input: unknown;
  expect: string;
}
const CASES: Case[] = [
  {
    name: 'missing title',
    schema: ReminderCreateSchema,
    input: { ...base, title: undefined },
    expect: 'required',
  },
  {
    name: 'blank title',
    schema: ReminderCreateSchema,
    input: { ...base, title: ' ' },
    expect: 'required',
  },
  {
    name: 'long title',
    schema: ReminderCreateSchema,
    input: { ...base, title: 'x'.repeat(121) },
    expect: 'too_long',
  },
  {
    name: 'control char',
    schema: ReminderCreateSchema,
    input: { ...base, title: 'a\u0001' },
    expect: 'invalid_characters',
  },
  {
    name: 'long notes',
    schema: ReminderCreateSchema,
    input: { ...base, notes: 'x'.repeat(2001) },
    expect: 'too_long',
  },
  {
    name: 'bad date',
    schema: ReminderCreateSchema,
    input: { ...base, dueDate: '2026-02-30' },
    expect: 'invalid_date',
  },
  {
    name: 'duplicate lead',
    schema: ReminderCreateSchema,
    input: { ...base, leadDays: [1, 1] },
    expect: 'duplicate_lead',
  },
  {
    name: 'no inapp',
    schema: ReminderCreateSchema,
    input: { ...base, channels: ['email'] },
    expect: 'inapp_required',
  },
  {
    name: 'duplicate channel',
    schema: ReminderCreateSchema,
    input: { ...base, channels: ['inapp', 'inapp'] },
    expect: 'duplicate_channel',
  },
  {
    name: 'every range',
    schema: ReminderCreateSchema,
    input: { ...base, recurrence: every({ type: 'never' }, 400, 'day') },
    expect: 'out_of_range',
  },
  {
    name: 'count range',
    schema: ReminderCreateSchema,
    input: { ...base, recurrence: every({ type: 'after', count: 0 }) },
    expect: 'out_of_range',
  },
  {
    name: 'ends before start',
    schema: ReminderCreateSchema,
    input: { ...base, recurrence: every({ type: 'on', date: '2026-01-01' }) },
    expect: 'ends_before_start',
  },
  {
    name: 'lead vs interval',
    schema: ReminderCreateSchema,
    input: { ...base, leadDays: [7], recurrence: every({ type: 'never' }) },
    expect: 'lead_exceeds_interval',
  },
  {
    name: 'no changes',
    schema: OccurrenceEditSchema,
    input: { scope: 'this', changes: {} },
    expect: 'no_changes',
  },
  {
    name: 'field not allowed',
    schema: OccurrenceEditSchema,
    input: { scope: 'this', changes: { category: 'other' } },
    expect: 'field_not_allowed_for_scope',
  },
  {
    name: 'following ends before start',
    schema: OccurrenceEditSchema,
    input: {
      scope: 'following',
      changes: { dueDate: '2026-02-01', recurrence: every({ type: 'on', date: '2026-01-01' }) },
    },
    expect: 'ends_before_start',
  },
  {
    name: 'following lead vs interval',
    schema: OccurrenceEditSchema,
    input: { scope: 'following', changes: { leadDays: [7], recurrence: every({ type: 'never' }) } },
    expect: 'lead_exceeds_interval',
  },
  {
    name: 'following range',
    schema: OccurrenceEditSchema,
    input: { scope: 'following', changes: { recurrence: every({ type: 'never' }, 99) } },
    expect: 'out_of_range',
  },
  {
    name: 'done bad date',
    schema: DoneInputSchema,
    input: { completedOn: '2026-00-10' },
    expect: 'invalid_date',
  },
  {
    name: 'skip reason',
    schema: SkipInputSchema,
    input: { reason: 'x'.repeat(201) },
    expect: 'too_long',
  },
  {
    name: 'range inverted',
    schema: CalendarQuerySchema,
    input: { from: '2026-12-02', to: '2026-12-01' },
    expect: 'range_inverted',
  },
  {
    name: 'range too large',
    schema: CalendarQuerySchema,
    input: { from: '2026-01-01', to: '2026-12-01' },
    expect: 'range_too_large',
  },
  {
    name: 'bad token',
    schema: UnsubscribeQuerySchema,
    input: { t: 'nope' },
    expect: 'invalid_token',
  },
  {
    name: 'duplicate ids',
    schema: MarkReadInputSchema,
    input: { ids: [PET, PET] },
    expect: 'duplicate_id',
  },
];

describe('[FR-090] [FR-091] [FR-096] [FR-083] [FR-103] contract issue codes reach the wire (D19)', () => {
  for (const c of CASES) {
    it(`[FR-090] ${c.name} gives the code \`${c.expect}\``, () => {
      const r = c.schema.safeParse(c.input);
      expect(r.success).toBe(false);
      const codes = r.error!.issues.map(wire);
      expect(codes).toContain(c.expect);
      expect(codes).not.toContain('custom'); // no custom issue falls back to the raw code
    });
  }

  it('[FR-090] REMINDER_ISSUE_CODES is exactly the contract list plus the documented extensions', () => {
    expect([...REMINDER_ISSUE_CODES].sort()).toEqual([...CONTRACT_CODES, ...EXTENSIONS].sort());
  });

  it('[FR-090] every contract code is exercised by a case', () => {
    const exercised = new Set(CASES.map((c) => c.expect));
    // `date_in_future` is decided by the service (it needs today): covered by the completedOnIssue test
    for (const code of CONTRACT_CODES.filter((x) => x !== 'date_in_future')) {
      expect(exercised.has(code), code).toBe(true);
    }
  });

  it('[FR-090] source check: every refine and addIssue of the 004 schemas names a known code', () => {
    const known = new Set<string>(REMINDER_ISSUE_CODES);
    for (const file of ['reminders.ts', 'notifications.ts']) {
      const src = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      expect(src.match(/\.(refine|superRefine)\(/g)?.length ?? 0, file).toBeGreaterThan(0);
      for (const m of src.matchAll(/addIssue\(\s*ctx,\s*'([a-z_]+)'/g))
        expect(known.has(m[1]!), m[1]).toBe(true);
      for (const m of src.matchAll(/code\('([a-z_]+)'\)/g))
        expect(known.has(m[1]!), m[1]).toBe(true);
      for (const m of src.matchAll(/params: \{ code: '([a-z_]+)' \}/g))
        expect(known.has(m[1]!), m[1]).toBe(true);
    }
  });
});

// 005: every custom refine of records.ts carries `params.code` that is a ValidationIssue code of the 005 contract.
describe('[FR-062] [FR-070] 005 record issue codes reach the wire (D19)', () => {
  const med = {
    category: 'medication',
    medication: 'M',
    dosageText: 'd',
    schedule: { kind: 'times', times: ['08:00', '08:10'] },
    start: '2026-03-01',
    end: { type: 'until', date: '2026-02-01' },
  };
  const cases: [string, unknown, string][] = [
    [
      'dup valence',
      { category: 'vaccination', date: '2026-03-01', valences: ['lyme', 'lyme'] },
      'duplicate_valence',
    ],
    [
      'from before date',
      { category: 'vaccination', date: '2026-03-01', valences: ['lyme'], validFrom: '2026-01-01' },
      'valid_from_before_date',
    ],
    ['times too close', med, 'times_too_close'],
    ['end before start', med, 'end_before_start'],
    ['bad category', { categories: 'zzz' }, 'invalid_category'],
  ];
  for (const [name, input, expected] of cases) {
    it(`[FR-062] ${name} gives \`${expected}\``, async () => {
      const m = await import('./records.ts');
      const schema = name === 'bad category' ? m.TimelineQuerySchema : m.RecordCreateSchema;
      const r = schema.safeParse(input);
      expect(r.success).toBe(false);
      const wired = r.error!.issues.map(wire);
      expect(wired).toContain(expected);
      expect(wired).not.toContain('custom');
    });
  }

  it('[FR-062] source check: every code named in records.ts is in RECORD_ISSUE_CODES', async () => {
    const m = await import('./records.ts');
    const known = new Set<string>(m.RECORD_ISSUE_CODES);
    const src = readFileSync(new URL('./records.ts', import.meta.url), 'utf8');
    for (const re of [/addIssue\(\s*ctx,\s*'([a-z_]+)'/g, /code\('([a-z_]+)'\)/g]) {
      for (const x of src.matchAll(re)) expect(known.has(x[1]!), x[1]).toBe(true);
    }
  });
});

// 006: every custom refine of documents.ts and contacts.ts carries `params.code` that is a ValidationIssue code of the
// 006 contract, and no custom issue falls back to the raw code.
describe('[FR-114] [FR-115] [FR-174] 006 issue codes reach the wire (D19)', () => {
  const ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
  const file = {
    mime: 'application/pdf',
    sizeBytes: 1,
    title: 'T',
    docType: 'other',
    petIds: [] as string[],
  };
  const cases: [string, 'documents' | 'contacts', string, unknown, string][] = [
    [
      'empty file',
      'documents',
      'UploadRequestSchema',
      { files: [{ ...file, sizeBytes: 0 }] },
      'empty_file',
    ],
    [
      'file too large',
      'documents',
      'UploadRequestSchema',
      { files: [{ ...file, sizeBytes: 10_485_761 }] },
      'file_too_large',
    ],
    [
      'too many files',
      'documents',
      'UploadRequestSchema',
      { files: Array.from({ length: 11 }, () => file) },
      'too_many_files',
    ],
    [
      'duplicate pet',
      'documents',
      'UploadRequestSchema',
      { files: [{ ...file, petIds: [ID, ID] }] },
      'duplicate_pet',
    ],
    ['invalid type', 'documents', 'ListDocumentsQuerySchema', { types: 'zzz' }, 'invalid_type'],
    [
      'ids exclusive',
      'documents',
      'ListDocumentsQuerySchema',
      { ids: ID, petId: ID },
      'ids_exclusive',
    ],
    ['patch empty', 'documents', 'DocumentPatchSchema', {}, 'no_changes'],
    [
      'bad doc date',
      'documents',
      'UploadRequestSchema',
      { files: [{ ...file, docDate: '2026-02-30' }] },
      'invalid_date',
    ],
    [
      'old doc date',
      'documents',
      'UploadRequestSchema',
      { files: [{ ...file, docDate: '1970-01-01' }] },
      'out_of_range',
    ],
    ['name required', 'contacts', 'ContactCreateSchema', {}, 'name_required'],
    [
      'invalid phone',
      'contacts',
      'ContactCreateSchema',
      { clinicName: 'C', phone: '12' },
      'invalid_phone',
    ],
    [
      'invalid email',
      'contacts',
      'ContactCreateSchema',
      { clinicName: 'C', email: 'x' },
      'invalid_email',
    ],
    [
      'invalid url',
      'contacts',
      'ContactCreateSchema',
      { clinicName: 'C', website: 'ftp://x.io' },
      'invalid_url',
    ],
    ['contact patch empty', 'contacts', 'ContactPatchSchema', {}, 'no_changes'],
  ];
  for (const [name, mod, schemaName, input, expected] of cases) {
    it(`[FR-115] ${name} gives \`${expected}\``, () => {
      const m = (mod === 'documents' ? documentsModule : contactsModule) as unknown as Record<
        string,
        z.ZodType
      >;
      const r = m[schemaName]!.safeParse(input);
      expect(r.success).toBe(false);
      const wired = r.error!.issues.map(wire);
      expect(wired).toContain(expected);
      expect(wired).not.toContain('custom');
    });
  }

  it('[FR-115] source check: every code named in documents.ts and contacts.ts is a known issue code', () => {
    const known = new Set<string>([
      ...documentsModule.DOCUMENT_ISSUE_CODES,
      ...contactsModule.CONTACT_ISSUE_CODES,
    ]);
    for (const file of ['documents.ts', 'contacts.ts']) {
      const src = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      expect(src.match(/\.(refine|superRefine)\(/g)?.length ?? 0, file).toBeGreaterThan(0);
      for (const re of [/addIssue\(\s*ctx,\s*'([a-z_]+)'/g, /code\('([a-z_]+)'\)/g]) {
        for (const x of src.matchAll(re)) expect(known.has(x[1]!), x[1]).toBe(true);
      }
    }
  });
});

describe('[FR-123] [FR-138] [FR-143] 007 import issue codes reach the wire (D19)', () => {
  const ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
  const png = { mime: 'image/png', sizeBytes: 10 };
  const cases: [string, z.ZodType, unknown, string][] = [
    ['no source', importsModule.ImportCreateSchema, { target: { kind: 'new_pet' } }, 'no_files'],
    [
      '11 sources',
      importsModule.ImportCreateSchema,
      { target: { kind: 'new_pet' }, files: Array(10).fill(png), vaultDocIds: [ID] },
      'too_many_files',
    ],
    [
      '31 pages',
      importsModule.ImportCreateSchema,
      {
        target: { kind: 'new_pet' },
        files: [
          { ...png, mime: 'application/pdf', estimatedPages: 20 },
          { ...png, mime: 'application/pdf', estimatedPages: 11 },
        ],
      },
      'too_many_pages',
    ],
    [
      'duplicate vault doc',
      importsModule.ImportCreateSchema,
      { target: { kind: 'new_pet' }, vaultDocIds: [ID, ID] },
      'duplicate_document',
    ],
    [
      'file too large',
      importsModule.ImportCreateSchema,
      { target: { kind: 'new_pet' }, files: [{ ...png, sizeBytes: 10485761 }] },
      'file_too_large',
    ],
    [
      'empty file',
      importsModule.ImportCreateSchema,
      { target: { kind: 'new_pet' }, files: [{ ...png, sizeBytes: 0 }] },
      'empty_file',
    ],
    [
      'unsupported type',
      importsModule.ImportCreateSchema,
      { target: { kind: 'new_pet' }, files: [{ mime: 'text/plain', sizeBytes: 1 }] },
      'unsupported_type',
    ],
    ['import patch empty', importsModule.ImportPatchSchema, {}, 'no_changes'],
    ['proposal patch empty', importsModule.ProposalPatchSchema, {}, 'no_changes'],
    ['disc3 false', importsModule.ConfirmRequestSchema, { disc3: false }, 'disc3_required'],
  ];
  for (const [name, schema, input, expected] of cases) {
    it(`[FR-123] ${name} gives \`${expected}\``, () => {
      const r = schema.safeParse(input);
      expect(r.success).toBe(false);
      const wired = r.error!.issues.map(wire);
      expect(wired).toContain(expected);
      expect(wired).not.toContain('custom');
    });
  }

  it('[FR-123] source check: every refine of imports.ts names its code', () => {
    const src = readFileSync(new URL('./imports.ts', import.meta.url), 'utf8');
    expect(src.match(/\.(refine|superRefine|custom)\(/g)?.length ?? 0).toBeGreaterThan(0);
    const allowed = new Set([
      'no_files',
      'too_many_files',
      'too_many_pages',
      'duplicate_document',
      'file_too_large',
      'empty_file',
      'unsupported_type',
      'disc3_required',
      'no_changes',
      'out_of_range',
    ]);
    for (const x of src.matchAll(/code\('([a-z_0-9]+)'\)/g))
      expect(allowed.has(x[1]!), x[1]).toBe(true);
  });
});

// 008: every custom refine of ai/config.ts, api/ai-config.ts and api/feedback.ts carries `params.code`, and each code is a
// contract ValidationIssue code.
import { AiConfigDocumentSchema } from '../ai/config.ts';
import { AiConfigUpdateSchema } from './ai-config.ts';
import { FeedbackCreateSchema } from './feedback.ts';
import { GOVERNANCE_ISSUE_CODES } from './errors.ts';

describe('[FR-197] [FR-211] 008 refine codes', () => {
  const doc = {
    activeModelId: 'eu.amazon.nova-2-lite-v1:0',
    modelSettings: {},
    monthlyImportQuota: 0,
    spendCapMicroUsd: 5,
    fileLimits: { maxFiles: 11, maxPages: 31 },
  };
  it('[FR-197] out_of_bounds is a contract code on every bounded field', () => {
    const r = AiConfigDocumentSchema.safeParse(doc);
    const wired = r.error!.issues.map(wire);
    expect(wired).toEqual(['out_of_bounds', 'out_of_bounds', 'out_of_bounds', 'out_of_bounds']);
    expect(GOVERNANCE_ISSUE_CODES).toContain('out_of_bounds');
  });
  it('[FR-197] update body: no `custom` code reaches the wire', () => {
    const r = AiConfigUpdateSchema.safeParse({ ...doc, spendCapUsd: 0.015, reason: 'abc' });
    expect(r.error!.issues.map(wire)).not.toContain('custom');
  });
  it('[FR-211] feedback text too_big and too_small keep their Zod code names', () => {
    const big = FeedbackCreateSchema.safeParse({ category: 'bug', text: 'a'.repeat(2001) });
    expect(big.error!.issues.map(wire)).toEqual(['too_big']);
    const small = FeedbackCreateSchema.safeParse({ category: 'bug', text: ' ' });
    expect(small.error!.issues.map(wire)).toEqual(['too_small']);
  });
  it('[FR-197] source check: every refine of the 008 schemas names its code', () => {
    for (const f of ['../ai/config.ts', './ai-config.ts', './feedback.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      const addIssues = src.match(/ctx\.addIssue\(/g)?.length ?? 0;
      const withCode = src.match(/params: \{ code: '[a-z_]+'/g)?.length ?? 0;
      expect(withCode, f).toBeGreaterThanOrEqual(addIssues);
      expect(src.match(/\.refine\(/g), f).toBeNull();
    }
  });
});

describe('[FR-200] [FR-201] 009 refine codes', () => {
  const CONTRACT_009 = [
    'out_of_range',
    'out_of_bounds',
    'unknown_rule',
    'missing_rule',
    'unknown_country',
    'missing_zone',
    'invalid_zone',
    'missing_translation',
    'invalid_characters',
    'invalid_link',
    'date_order',
    'not_verified',
    'justification_required',
    'no_changes',
    'invalid_date',
    'too_small',
    'too_big',
    'duplicate_id',
  ];
  it('[FR-200] source check: every fail() of rules/version.ts names a contract code', () => {
    const src = readFileSync(new URL('../rules/version.ts', import.meta.url), 'utf8');
    const used = [...src.matchAll(/fail\(\s*ctx,\s*'([a-z_]+)'/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(8);
    for (const c of used) expect(CONTRACT_009, String(c)).toContain(c);
    expect(src.match(/\.refine\(/g)).toBeNull();
  });
  it('[FR-201] source check: every addIssue of api/rules.ts names its code', () => {
    const src = readFileSync(new URL('./rules.ts', import.meta.url), 'utf8');
    const addIssues = src.match(/ctx\.addIssue\(/g)?.length ?? 0;
    const withCode = src.match(/params: \{ code: '[a-z_]+'/g)?.length ?? 0;
    expect(addIssues).toBeGreaterThan(0);
    expect(withCode).toBeGreaterThanOrEqual(addIssues);
    expect(src.match(/\.refine\(/g)).toBeNull();
  });
});
