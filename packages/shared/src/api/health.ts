// GET /v1/health response [PLT-04] [PFR-013] [PFR-021].
// Mirrors components.schemas.HealthResponse of specs/000-platform-foundation/contracts/openapi.yaml.
import { z } from 'zod';
import { APP_VERSION_MAX_LENGTH, AppEnvSchema } from '../config/runtime-config.ts';

export const HEALTH_STATUS = 'ok';

export const SERVICE_NAME = 'truffe-pet-health';

export const HealthResponseSchema = z
  .object({
    status: z.literal(HEALTH_STATUS),
    service: z.literal(SERVICE_NAME),
    env: AppEnvSchema,
    /** Deployed commit SHA (APP_VERSION) or `local`. */
    version: z.string().min(1).max(APP_VERSION_MAX_LENGTH),
    time: z.iso.datetime({ offset: true }),
  })
  .strict();

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
