// GET /v1/platform/whoami response [PLT-04] [PFR-013] [PFR-021].
// Mirrors components.schemas.WhoAmIResponse of specs/000-platform-foundation/contracts/openapi.yaml.
import { z } from 'zod';

/** Cognito groups known to the API (contract enum, in contract order). */
export const STAFF_GROUPS = ['admin', 'support', 'rules-editor'] as const;

export const StaffGroupSchema = z.enum(STAFF_GROUPS);

export type StaffGroup = z.infer<typeof StaffGroupSchema>;

export const TOKEN_USE_ACCESS = 'access';

export const WhoAmIResponseSchema = z
  .object({
    sub: z.guid(), // Cognito sub: GUID shape, not always an RFC 9562 UUID
    groups: z.array(StaffGroupSchema).refine((groups) => new Set(groups).size === groups.length, {
      message: 'groups must be unique',
    }),
    tokenUse: z.literal(TOKEN_USE_ACCESS),
  })
  .strict();

export type WhoAmIResponse = z.infer<typeof WhoAmIResponseSchema>;
