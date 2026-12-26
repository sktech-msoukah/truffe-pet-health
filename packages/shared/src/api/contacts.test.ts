// [FR-174] [FR-175] [FR-176] contact schemas of 006.
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  ContactCreateSchema,
  ContactListSchema,
  ContactPatchSchema,
  ContactViewSchema,
  PrimaryVetRequestSchema,
  RecordVetContactSchema,
} from './contacts.ts';

const wire = (issue: z.core.$ZodIssue): string =>
  issue.code === 'custom'
    ? ((issue.params as { code?: string } | undefined)?.code ?? 'custom')
    : issue.code;
const codes = (schema: z.ZodType, input: unknown): string[] => {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map(wire);
};
const ID = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const NOW = '2026-12-26T10:00:00Z';

describe('[FR-174] create', () => {
  it('[FR-174] accepts a clinic only, defaults emergency to false, trims', () => {
    const r = ContactCreateSchema.safeParse({ clinicName: '  Clinique du Parc ' });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.clinicName).toBe('Clinique du Parc');
      expect(r.data.emergency).toBe(false);
    }
  });
  it('[FR-174] a vet name alone is enough; none gives name_required', () => {
    expect(ContactCreateSchema.safeParse({ vetName: 'Dr Martin' }).success).toBe(true);
    expect(codes(ContactCreateSchema, {})).toContain('name_required');
    expect(codes(ContactCreateSchema, { clinicName: '   ', phone: '0478000000' })).toContain(
      'name_required',
    );
  });
  it('[FR-174] full contact with primary pets', () => {
    const r = ContactCreateSchema.safeParse({
      clinicName: 'C',
      phone: '04 78 00 00 00',
      email: 'vet@example.fr',
      address: '1 rue X\n69000 Lyon',
      website: 'https://clinique.example',
      notes: 'a\nb',
      emergency: true,
      primaryForPetIds: [ID],
    });
    expect(r.success).toBe(true);
  });
  it('[FR-174] a local number valid only outside France passes the schema (the service decides, R-07)', () => {
    // 8 digits: possible in BE, not in FR.
    expect(ContactCreateSchema.safeParse({ clinicName: 'C', phone: '2 123 45 67' }).success).toBe(
      true,
    );
    expect(
      ContactCreateSchema.safeParse({ clinicName: 'C', phone: '+32 2 123 45 67' }).success,
    ).toBe(true);
  });
  it('[FR-175] invalid phone, email and website', () => {
    expect(codes(ContactCreateSchema, { clinicName: 'C', phone: '12' })).toContain('invalid_phone');
    expect(codes(ContactCreateSchema, { clinicName: 'C', phone: 'abc def' })).toContain(
      'invalid_phone',
    );
    expect(codes(ContactCreateSchema, { clinicName: 'C', phone: '1234' })).toContain(
      'invalid_phone',
    );
    expect(codes(ContactCreateSchema, { clinicName: 'C', phone: '1'.repeat(16) })).toContain(
      'invalid_phone',
    );
    expect(codes(ContactCreateSchema, { clinicName: 'C', email: 'nope' })).toContain(
      'invalid_email',
    );
    for (const email of [
      'a@b.com?subject=x&body=y',
      'a?b@c.com',
      'a&b@c.com',
      'a#b@c.com',
      'a%40b@c.com',
      'a@b.com#frag',
    ]) {
      expect(codes(ContactCreateSchema, { clinicName: 'C', email })).toContain('invalid_email');
    }
    expect(
      ContactCreateSchema.safeParse({ clinicName: 'C', email: 'jo.o+x@clinic.example' }).success,
    ).toBe(true);
    expect(codes(ContactCreateSchema, { clinicName: 'C', website: 'ftp://x.example' })).toContain(
      'invalid_url',
    );
    expect(
      codes(ContactCreateSchema, { clinicName: 'C', website: 'javascript:alert(1)' }),
    ).toContain('invalid_url');
  });
  it('[FR-174] length and control characters', () => {
    expect(codes(ContactCreateSchema, { clinicName: 'x'.repeat(121) })).toContain('too_long');
    expect(codes(ContactCreateSchema, { clinicName: 'a\nb' })).toContain('invalid_characters');
    expect(codes(ContactCreateSchema, { clinicName: 'C', notes: 'x'.repeat(2001) })).toContain(
      'too_long',
    );
    expect(codes(ContactCreateSchema, { clinicName: 'C', address: 'a\u0001' })).toContain(
      'invalid_characters',
    );
  });
  it('[FR-174] primaryForPetIds: more than 20 and duplicates', () => {
    const many = Array.from(
      { length: 21 },
      (_, i) => `01JDX5K8Q2N3V4W5X6Y7Z8A9${String(i).padStart(2, '0')}`,
    );
    expect(codes(ContactCreateSchema, { clinicName: 'C', primaryForPetIds: many })).toContain(
      'too_many_pets',
    );
    expect(codes(ContactCreateSchema, { clinicName: 'C', primaryForPetIds: [ID, ID] })).toContain(
      'duplicate_pet',
    );
  });
  it('[FR-174] refuses unknown keys', () => {
    expect(ContactCreateSchema.safeParse({ clinicName: 'C', userId: ID }).success).toBe(false);
  });
});

describe('[FR-174] patch', () => {
  it('[FR-174] needs a field; null clears; empty text clears', () => {
    expect(codes(ContactPatchSchema, {})).toContain('no_changes');
    const r = ContactPatchSchema.safeParse({ phone: null, email: '', emergency: true });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.phone).toBeNull();
      expect(r.data.email).toBeNull();
    }
  });
  it('[FR-174] clearing both names gives name_required', () => {
    expect(codes(ContactPatchSchema, { clinicName: null, vetName: null })).toContain(
      'name_required',
    );
    expect(ContactPatchSchema.safeParse({ clinicName: null }).success).toBe(true);
  });
  it('[FR-174] primaryForPetIds replaces the set (empty allowed)', () => {
    expect(ContactPatchSchema.safeParse({ primaryForPetIds: [] }).success).toBe(true);
  });
  it('[FR-175] invalid values are refused with their codes', () => {
    expect(codes(ContactPatchSchema, { phone: '1' })).toContain('invalid_phone');
    expect(codes(ContactPatchSchema, { website: 'x' })).toContain('invalid_url');
  });
});

describe('[FR-174] [FR-176] responses and primary vet', () => {
  const view = {
    contactId: ID,
    clinicName: 'C',
    phoneE164: '+33478000000',
    emergency: false,
    primaryForPetIds: [],
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  it('[FR-174] view and list', () => {
    expect(ContactViewSchema.safeParse(view).success).toBe(true);
    expect(ContactViewSchema.safeParse({ ...view, phoneE164: '0478' }).success).toBe(false);
    expect(ContactListSchema.safeParse({ items: [view] }).success).toBe(true);
    expect(
      ContactListSchema.safeParse({ items: Array.from({ length: 101 }, () => view) }).success,
    ).toBe(false);
  });
  it('[FR-174] primary vet request: id or null, never absent', () => {
    expect(PrimaryVetRequestSchema.safeParse({ contactId: ID }).success).toBe(true);
    expect(PrimaryVetRequestSchema.safeParse({ contactId: null }).success).toBe(true);
    expect(PrimaryVetRequestSchema.safeParse({}).success).toBe(false);
  });
  it('[FR-176] record vet contact summary', () => {
    expect(RecordVetContactSchema.safeParse({ contactId: ID, emergency: true }).success).toBe(true);
    expect(RecordVetContactSchema.safeParse({ contactId: ID }).success).toBe(false);
  });
});
