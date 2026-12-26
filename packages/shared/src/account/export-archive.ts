// Export archive contract: `data.json` of the GDPR export (data-model.md section 4) [FR-020] [FR-021] [NFR-019].
import { z } from 'zod';
import { LangSchema } from '../api/auth.ts';
import { ENTITY_TYPES } from '../model/keys.ts';

export const EXPORT_ARCHIVE_SCHEMA_VERSION = 1;

/** Internal attributes removed from every exported item. */
export const EXPORT_STRIPPED_ATTRIBUTES = [
  'PK',
  'SK',
  'GSI1PK',
  'GSI1SK',
  'GSI2PK',
  'GSI2SK',
  'LSI1SK',
  'LSI2SK',
  'entityType',
  'version',
  'materialisedSeqs',
  'expiresAt',
  's3Key',
  // 005 (CL-12): normalised search copy of the record texts; derived data, the texts themselves are exported.
  'searchText',
  // 006 (data-model §9): processing and delete bookkeeping of a Document, not user data.
  'stagingVersionId',
  'deleteStep',
  'processingStartedAt',
  'thumbKey',
] as const;

const entityTypeNames: ReadonlySet<string> = new Set(ENTITY_TYPES);
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(EXPORT_STRIPPED_ATTRIBUTES);

const ExportItemSchema = z
  .record(z.string(), z.unknown())
  .refine((item) => !Object.keys(item).some((k) => FORBIDDEN_KEYS.has(k)), {
    error: 'internal_attribute',
  });

export const ExportArchiveSchema = z.strictObject({
  schemaVersion: z.literal(EXPORT_ARCHIVE_SCHEMA_VERSION),
  generatedAt: z.iso.datetime({ offset: true }),
  language: LangSchema,
  account: z.strictObject({
    userId: z.guid(),
    email: z.string().max(254),
    createdAt: z.iso.datetime({ offset: true }),
    status: z.enum(['active', 'disabled', 'deleting']),
    mfaEnabled: z.boolean(),
  }),
  preferences: z.record(z.string(), z.unknown()),
  consents: z.array(
    z.strictObject({
      docType: z.enum(['terms', 'privacy', 'disc1', 'disc2', 'age15']),
      seq: z.number().int().min(0),
      versionLabel: z.string().optional(),
      lang: LangSchema.optional(),
      source: z.string().optional(),
      acceptedAt: z.iso.datetime({ offset: true }),
    }),
  ),
  /** Every `exported: true` entity type of the registry (empty arrays included). */
  entities: z
    .record(z.string(), z.array(ExportItemSchema))
    .refine((e) => Object.keys(e).every((k) => entityTypeNames.has(k)), {
      error: 'unknown_entity_type',
    }),
  files: z.array(
    z.strictObject({
      entityType: z.string(),
      id: z.string(),
      path: z.string().regex(/^files\//),
      sizeBytes: z.number().int().min(0),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  ),
});
export type ExportArchive = z.infer<typeof ExportArchiveSchema>;
