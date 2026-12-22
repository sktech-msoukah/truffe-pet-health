import { describe, expect, it } from 'vitest';
import { emailDateTime } from './email-date.ts';

describe('emailDateTime', () => {
  const at = new Date('2026-12-28T23:30:00.000Z');

  it('[FR-019] shows the date and time in the profile zone and language, not UTC', () => {
    expect(emailDateTime(at, 'fr', 'Europe/Paris')).toBe('29/12/2026 00:30');
    expect(emailDateTime(at, 'en', 'Pacific/Auckland')).toBe('29 Dec 2026 12:30');
  });

  it('[FR-019] falls back to Europe/Paris on a missing or invalid zone', () => {
    expect(emailDateTime(at, 'fr', undefined)).toBe('29/12/2026 00:30');
    expect(emailDateTime(at, 'fr', 'Not/AZone')).toBe('29/12/2026 00:30');
  });
});
