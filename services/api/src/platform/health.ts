// GET /v1/health [PLT-04] [PFR-013]: public, shallow liveness document (no dependency call).
// Contract: components.schemas.HealthResponse `{ status, service, env, version, time }`.
import {
  HEALTH_STATUS,
  HealthResponseSchema,
  SERVICE_NAME,
  type HealthResponse,
} from '@truffe-pet-health/shared/api/health';
import { ok, parseResponseBody } from './http.ts';
import { route } from './middleware/index.ts';

export interface HealthInput {
  /** `APP_ENV` (set by the CDK per function). */
  env: string | undefined;
  /** `APP_VERSION` (deployed commit SHA), `local` when absent. */
  version: string | undefined;
  now: Date;
}

/** Builds the health document and checks it against the shared schema (a mismatch is a 500). */
export const buildHealth = ({ env, version, now }: HealthInput): HealthResponse =>
  parseResponseBody(HealthResponseSchema, {
    status: HEALTH_STATUS,
    service: SERVICE_NAME,
    env,
    version: version === undefined || version === '' ? 'local' : version,
    time: now.toISOString(),
  });

/** Public route (`PUBLIC_ROUTES`): no auth context, no input. */
export const getHealth = route({ public: true }, ({ correlationId }) =>
  ok(
    buildHealth({
      env: process.env.APP_ENV,
      version: process.env.APP_VERSION,
      now: new Date(),
    }),
    { correlationId },
  ),
);
