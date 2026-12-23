import { describe, expect, it } from 'vitest';
import { PETS_DEFAULTS, PETS_LIMITS, PETS_RATE_SCOPES } from './limits.ts';
import { PetsAuditAction } from './audit-actions.ts';
import { AUDIT_ACTIONS, isAuditAction } from '../identity/audit-actions.ts';

describe('[FR-057] [NFR-011] [NFR-014] limits, rate scopes and audit actions of 003', () => {
  it('[FR-057] defaults', () => {
    expect(PETS_DEFAULTS.maxActivePets).toBe(20);
    expect(PETS_DEFAULTS.maxWeightEntriesPerPet).toBe(1000);
  });
  it('[NFR-011] rate limits of data-model 2.8', () => {
    expect(PETS_LIMITS.photoPerAccount).toEqual({ limit: 20, windowSec: 3600 });
    expect(PETS_LIMITS.photoPerIp).toEqual({ limit: 60, windowSec: 3600 });
    expect(PETS_LIMITS.createPerAccount).toEqual({ limit: 30, windowSec: 3600 });
    expect(PETS_LIMITS.weightPerAccount).toEqual({ limit: 120, windowSec: 3600 });
    expect(PETS_RATE_SCOPES).toEqual({
      photoPerAccount: 'pet-photo-sub',
      photoPerIp: 'pet-photo-ip',
      createPerAccount: 'pet-create-sub',
      weightPerAccount: 'pet-weight-sub',
    });
  });
  it('[NFR-014] audit actions are merged into AuditAction', () => {
    expect(Object.values(PetsAuditAction)).toEqual([
      'pets.pet.deletion.requested',
      'pets.pet.deleted',
    ]);
    for (const a of Object.values(PetsAuditAction)) {
      expect(isAuditAction(a)).toBe(true);
      expect(AUDIT_ACTIONS).toContain(a);
    }
  });
});
