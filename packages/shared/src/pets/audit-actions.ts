// Audit actions of 003 (data-model.md section 2.9) [NFR-014]. Merged into `AuditAction` (identity/audit-actions.ts).
export const PetsAuditAction = {
  PET_DELETION_REQUESTED: 'pets.pet.deletion.requested',
  PET_DELETED: 'pets.pet.deleted',
} as const;
