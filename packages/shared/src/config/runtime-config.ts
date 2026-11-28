// Web runtime configuration served as /config.json [PFR-020] [PFR-021] [NFR-013].
// Mirrors specs/000-platform-foundation/contracts/runtime-config.schema.json. Strict at every level:
// public identifiers only, any unknown key (for example a client secret) is rejected.
import { z } from 'zod';

/** Deployment environments (OpenAPI `components.schemas.Env`). */
export const APP_ENVS = ['dev', 'prod'] as const;

export const AppEnvSchema = z.enum(APP_ENVS);

export type AppEnv = z.infer<typeof AppEnvSchema>;

/** The only AWS region of the application (ADR-0016). */
export const APP_REGION = 'eu-west-1';

/** An https origin without path and without trailing slash. */
export const HTTPS_ORIGIN_PATTERN = /^https:\/\/[^/]+$/;

export const COGNITO_USER_POOL_ID_PATTERN = /^eu-west-1_[A-Za-z0-9]+$/;

export const COGNITO_CLIENT_ID_PATTERN = /^[a-z0-9]{20,40}$/;

/** Maximum length of an application version (commit SHA or `local`). */
export const APP_VERSION_MAX_LENGTH = 64;

const HttpsOriginSchema = z.url({ protocol: /^https$/ }).regex(HTTPS_ORIGIN_PATTERN);

export const RuntimeConfigSchema = z
  .object({
    env: AppEnvSchema,
    region: z.literal(APP_REGION),
    /** Origin of the API without trailing slash and without /v1. */
    apiBaseUrl: HttpsOriginSchema,
    webUrl: HttpsOriginSchema,
    cognito: z
      .object({
        userPoolId: z.string().regex(COGNITO_USER_POOL_ID_PATTERN),
        userPoolClientId: z.string().regex(COGNITO_CLIENT_ID_PATTERN),
      })
      .strict(),
    appVersion: z.string().min(1).max(APP_VERSION_MAX_LENGTH),
  })
  .strict();

export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;
