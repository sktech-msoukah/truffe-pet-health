import { describe, expect, it } from 'vitest';
import {
  EMPTY_VALUES,
  boosterOf,
  buildCreateBody,
  buildPatchBody,
  fieldOfPath,
  recurrenceLeadOptions,
  validateCreate,
  validatePatch,
  type FormContext,
  type FormValues,
} from './form-model.ts';

const ctx: FormContext = {
  today: '2026-06-01',
  defaultLeadDays: [7, 0],
  boosterTitle: () => 'Booster',
  reminderTitle: () => 'Reminder',
};
const base = (patch: Partial<FormValues>): FormValues => ({ ...EMPTY_VALUES, ...patch });

describe('form-model', () => {
  it('[FR-065] booster follows CL-05 defaults', () => {
    const future = boosterOf(base({ valences: ['rabies'], validUntil: '2026-09-01' }), ctx);
    expect(future).toMatchObject({ enabled: true, leadDays: [60, 30, 7], dueDate: '2026-09-01' });
    const passed = boosterOf(base({ valences: ['distemper'], validUntil: '2026-05-01' }), ctx);
    expect(passed).toMatchObject({ enabled: false, passed: true, leadDays: [30, 7] });
    expect(boosterOf(base({ valences: ['distemper'] }), ctx).available).toBe(false);
  });

  it('[FR-068] recurrence leads are limited to the interval and nothing is suggested', () => {
    expect(recurrenceLeadOptions(base({ every: '3', unit: 'days' }))).toEqual([0, 1]);
    const body = buildCreateBody(
      base({
        category: 'antiparasitic',
        date: '2026-05-01',
        type: 'internal',
        administeredBy: 'owner',
      }),
      ctx,
      { hideSeries: false },
    );
    expect(body).not.toHaveProperty('recurrence');
  });

  it('[FR-073] never trims the dosage', () => {
    const body = buildCreateBody(
      base({ category: 'medication', medication: ' X ', dosageText: '  1/2  cp\n' }),
      ctx,
      { hideSeries: false },
    );
    expect(body.dosageText).toBe('  1/2  cp\n');
    expect(body.medication).toBe(' X ');
  });

  it('[FR-069] the echinococcus rules are validated by the shared schema', () => {
    const result = validateCreate(
      base({
        category: 'antiparasitic',
        date: '2026-05-01',
        type: 'echinococcus',
        administeredBy: 'owner',
      }),
      ctx,
      { hideSeries: false },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((i) => i.field).sort()).toEqual(['clinic', 'time', 'vetName']);
      expect(result.issues.every((i) => i.code === 'required')).toBe(true);
    }
  });

  it('[CL-18] hideSeries drops the booster and the recurrence', () => {
    const v = base({ valences: ['rabies'], date: '2026-05-01', validUntil: '2026-09-01' });
    expect(buildCreateBody(v, ctx, { hideSeries: false })).toHaveProperty('booster');
    expect(buildCreateBody(v, ctx, { hideSeries: true })).not.toHaveProperty('booster');
  });

  it('[FU9-01] [FR-065] [FR-154] save-time default: the rabies booster is on, due on the future valid-until, leads 60/30/7', () => {
    const v = base({
      category: 'vaccination',
      valences: ['rabies'],
      date: '2026-05-01',
      validUntil: '2027-05-01',
    });
    expect(boosterOf(v, ctx)).toMatchObject({
      available: true,
      enabled: true,
      passed: false,
      dueDate: '2027-05-01',
      leadDays: [60, 30, 7],
    });
    expect(buildCreateBody(v, ctx, { hideSeries: false }).booster).toEqual({
      title: 'Booster',
      dueDate: '2027-05-01',
      leadDays: [60, 30, 7],
    });
  });

  it('[FR-213] a patch carries only the changed fields and clears emptied texts', () => {
    const initial = base({
      category: 'vaccination',
      date: '2026-05-01',
      valences: ['distemper'],
      product: 'A',
      batch: 'B1',
    });
    const edited = { ...initial, product: 'C', batch: '' };
    expect(buildPatchBody(edited, initial)).toEqual({
      category: 'vaccination',
      product: 'C',
      batch: null,
    });
  });

  it('[FR-213] R-16: clearing validUntil or time sends null, an untouched empty field is not sent', () => {
    const vaccination = base({
      category: 'vaccination',
      date: '2026-05-01',
      valences: ['distemper'],
      validUntil: '2027-05-01',
    });
    expect(buildPatchBody({ ...vaccination, validUntil: '' }, vaccination)).toEqual({
      category: 'vaccination',
      validUntil: null,
    });
    const antiparasitic = base({
      category: 'antiparasitic',
      date: '2026-05-01',
      type: 'internal',
      administeredBy: 'owner',
      time: '09:30',
    });
    const cleared = buildPatchBody({ ...antiparasitic, time: '', notes: '' }, antiparasitic);
    expect(cleared).toEqual({ category: 'antiparasitic', time: null });
    expect(validatePatch({ ...antiparasitic, time: '' }, antiparasitic)).toEqual({
      ok: true,
      body: { category: 'antiparasitic', time: null },
    });
    const visit = base({
      category: 'visit',
      date: '2026-05-01',
      visitType: 'check_up',
      reason: 'r',
    });
    expect(buildPatchBody({ ...visit, reason: '' }, visit)).toEqual({
      category: 'visit',
      reason: null,
    });
  });

  it('maps server issue paths to fields', () => {
    expect(fieldOfPath('end.date', 'medication')).toBe('endDate');
    expect(fieldOfPath('schedule.times.1', 'medication')).toBe('times');
    expect(fieldOfPath(['reminder', 'leadDays'], 'visit')).toBe('appointmentLeadDays');
    expect(fieldOfPath('reminder.leadDays', 'antiparasitic')).toBe('reminderLeadDays');
    expect(fieldOfPath('status', 'condition')).toBe('conditionStatus');
    expect(fieldOfPath('whatever', 'visit')).toBe('form');
  });

  describe('antiparasitic time zone [FR-068]', () => {
    const echino = (patch: Partial<FormValues> = {}): FormValues =>
      base({
        category: 'antiparasitic',
        date: '2026-05-01',
        type: 'echinococcus',
        administeredBy: 'vet',
        time: '10:00',
        vetName: 'Dr X',
        clinic: 'C',
        ...patch,
      });

    it('sends the zone only for echinococcus with a time', () => {
      const opts = { hideSeries: false };
      expect(buildCreateBody(echino({ timeZone: 'Asia/Tokyo' }), ctx, opts).timeZone).toBe(
        'Asia/Tokyo',
      );
      expect(buildCreateBody(echino(), ctx, opts)).not.toHaveProperty('timeZone');
      expect(
        buildCreateBody(echino({ timeZone: 'Asia/Tokyo', time: '' }), ctx, opts),
      ).not.toHaveProperty('timeZone');
      expect(
        buildCreateBody(echino({ timeZone: 'Asia/Tokyo', type: 'tick' }), ctx, opts),
      ).not.toHaveProperty('timeZone');
    });

    it('patch: null reverts to the profile zone, unchanged is omitted', () => {
      const initial = echino({ timeZone: 'Asia/Tokyo' });
      expect(buildPatchBody(echino({ timeZone: '' }), initial).timeZone).toBeNull();
      expect(buildPatchBody({ ...initial }, initial)).not.toHaveProperty('timeZone');
      expect(buildPatchBody(echino({ timeZone: 'America/Lima' }), initial).timeZone).toBe(
        'America/Lima',
      );
      expect(buildPatchBody(echino(), echino())).not.toHaveProperty('timeZone');
    });

    it('validates with the shared schemas', () => {
      expect(
        validateCreate(echino({ timeZone: 'Asia/Tokyo' }), ctx, { hideSeries: false }).ok,
      ).toBe(true);
      expect(validatePatch(echino({ timeZone: '' }), echino({ timeZone: 'Asia/Tokyo' })).ok).toBe(
        true,
      );
    });
  });
});
