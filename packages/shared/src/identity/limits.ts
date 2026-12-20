// Rate limits and timing constants of 001 (ADR-0012, CL-04, CL-06, CL-07) [NFR-009] [NFR-011].
const MINUTE = 60;
const HOUR = 60 * MINUTE;

export interface RateLimit {
  readonly limit: number;
  readonly windowSec: number;
}

export const IDENTITY_LIMITS = {
  /** Cognito sign-in lockout: 5 failed attempts lock the account for 15 minutes (FR-008). */
  lockout: { limit: 5, windowSec: 15 * MINUTE },
  /** Verification code resend (FR-004): per email and per IP prefix. */
  resendPerEmail: { limit: 5, windowSec: HOUR },
  resendPerIp: { limit: 20, windowSec: HOUR },
  /** Sign-up (FR-001): per IP prefix and per email. */
  signUpPerIp: { limit: 10, windowSec: HOUR },
  signUpPerEmail: { limit: 3, windowSec: HOUR },
  /** Per-account limits on sensitive routes. */
  changePassword: { limit: 5, windowSec: 15 * MINUTE },
  mfaDisable: { limit: 5, windowSec: 15 * MINUTE },
  /** Shared window of /v1/me/mfa/setup and /v1/me/mfa/enable (scope mfa-enable-sub). */
  mfaEnable: { limit: 5, windowSec: 15 * MINUTE },
  consents: { limit: 5, windowSec: 15 * MINUTE },
  signOutAll: { limit: 10, windowSec: HOUR },
} as const satisfies Record<string, RateLimit>;

/** Neutral public responses are sent no earlier than this after the request started (CL-04). */
export const NEUTRAL_RESPONSE_FLOOR_MS = 1000;
