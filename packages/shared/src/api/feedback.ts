// Feedback and support inbox routes (008) [FR-211] [FR-212] [NFR-020].
// Mirrors components.schemas of specs/008-ai-governance-feedback/contracts/openapi.yaml. Every refine sets `params.code`.
import { z } from 'zod';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_FIELD_PATTERN,
  FEEDBACK_GENERAL_CATEGORIES,
  FEEDBACK_LIMITS,
  FEEDBACK_SCREEN_PATTERN,
  FEEDBACK_STATUSES,
  countCodePoints,
  sanitiseFeedbackText,
} from '../feedback/limits.ts';
import { UserIdSchema } from './admin.ts';
import { Id26Schema, InstantSchema } from './pets.ts';

export const FeedbackCategorySchema = z.enum(FEEDBACK_CATEGORIES);
export const FeedbackStatusSchema = z.enum(FEEDBACK_STATUSES);

/**
 * 1 to 2,000 code points after control-character removal and trim. Empty gives `too_small`, over the limit gives
 * `too_big` with `params.maximum = 2000`.
 */
export const FeedbackTextSchema = z
  .string()
  .transform(sanitiseFeedbackText)
  .pipe(
    z.string().superRefine((v, ctx) => {
      const n = countCodePoints(v);
      if (n < FEEDBACK_LIMITS.textMin) {
        ctx.addIssue({
          code: 'custom',
          message: 'too_small',
          params: { code: 'too_small', minimum: FEEDBACK_LIMITS.textMin },
        });
      } else if (n > FEEDBACK_LIMITS.textMax) {
        ctx.addIssue({
          code: 'custom',
          message: 'too_big',
          params: { code: 'too_big', maximum: FEEDBACK_LIMITS.textMax },
        });
      }
    }),
  );

export const FeedbackContextSchema = z.strictObject({
  screen: z.string().regex(FEEDBACK_SCREEN_PATTERN).optional(),
});

export const FeedbackImportRefInputSchema = z.strictObject({
  importId: Id26Schema,
  proposalId: Id26Schema,
  field: z.string().regex(FEEDBACK_FIELD_PATTERN),
  allowPage: z.boolean(),
});
export type FeedbackImportRefInput = z.infer<typeof FeedbackImportRefInputSchema>;

/** `extraction_problem` requires `importRef` and is the only category that accepts it. */
export const FeedbackCreateSchema = z.discriminatedUnion('category', [
  z.strictObject({
    category: z.enum(FEEDBACK_GENERAL_CATEGORIES),
    text: FeedbackTextSchema,
    context: FeedbackContextSchema.optional(),
  }),
  z.strictObject({
    category: z.literal('extraction_problem'),
    text: FeedbackTextSchema,
    context: FeedbackContextSchema.optional(),
    importRef: FeedbackImportRefInputSchema,
  }),
]);
export type FeedbackCreate = z.infer<typeof FeedbackCreateSchema>;

export const FeedbackCreatedSchema = z.strictObject({
  feedbackId: Id26Schema,
  category: FeedbackCategorySchema,
  status: z.literal('open'),
  createdAt: InstantSchema,
  pagePermissionUntil: InstantSchema.optional(),
});
export type FeedbackCreated = z.infer<typeof FeedbackCreatedSchema>;

export const PagePermissionSchema = z.strictObject({
  state: z.enum(['none', 'active', 'ended']),
  until: InstantSchema.optional(),
});
export type PagePermission = z.infer<typeof PagePermissionSchema>;

export const FeedbackSummarySchema = z.strictObject({
  userId: UserIdSchema,
  feedbackId: Id26Schema,
  category: FeedbackCategorySchema,
  status: FeedbackStatusSchema,
  createdAt: InstantSchema,
  resolvedAt: InstantSchema.optional(),
  textPreview: z.string().max(FEEDBACK_LIMITS.previewMax),
  hasImportRef: z.boolean().optional(),
  pagePermission: PagePermissionSchema,
});
export type FeedbackSummary = z.infer<typeof FeedbackSummarySchema>;

export const FeedbackDetailSchema = z.strictObject({
  userId: UserIdSchema,
  feedbackId: Id26Schema,
  category: FeedbackCategorySchema,
  status: FeedbackStatusSchema,
  createdAt: InstantSchema,
  resolvedAt: InstantSchema.optional(),
  resolvedBy: UserIdSchema.optional(),
  text: FeedbackTextSchema,
  context: FeedbackContextSchema.optional(),
  importRef: z
    .strictObject({
      importId: Id26Schema,
      proposalId: Id26Schema,
      field: z.string(),
      page: z.number().int().min(1).max(30),
    })
    .optional(),
  pagePermission: PagePermissionSchema,
  canResolve: z.boolean().optional(),
  canViewPage: z.boolean().optional(),
  version: z.number().int().min(1),
});
export type FeedbackDetail = z.infer<typeof FeedbackDetailSchema>;

export const FeedbackPageSchema = z.strictObject({
  items: z.array(FeedbackSummarySchema).max(FEEDBACK_LIMITS.listMax),
  nextCursor: z.string().optional(),
});
export type FeedbackPage = z.infer<typeof FeedbackPageSchema>;

export const FeedbackPageUrlSchema = z.strictObject({
  url: z.url(),
  expiresAt: InstantSchema,
});
export type FeedbackPageUrl = z.infer<typeof FeedbackPageUrlSchema>;

export const FeedbackListQuerySchema = z.strictObject({
  status: FeedbackStatusSchema.default('open'),
  category: FeedbackCategorySchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(FEEDBACK_LIMITS.listMax)
    .default(FEEDBACK_LIMITS.listDefault),
  cursor: z.string().max(FEEDBACK_LIMITS.cursorMax).optional(),
});
export type FeedbackListQuery = z.infer<typeof FeedbackListQuerySchema>;

export const FeedbackParamsSchema = z.strictObject({
  userId: UserIdSchema,
  feedbackId: Id26Schema,
});
export type FeedbackParams = z.infer<typeof FeedbackParamsSchema>;
