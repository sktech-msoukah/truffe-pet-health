// Public auth routes (001) [US-001] [US-002] [FR-001] [FR-002] [FR-003] [FR-004] [FR-006].
// Mirrors components.schemas of specs/001-identity-access-i18n-pwa/contracts/openapi.yaml.
import { z } from 'zod';
import { SUPPORTED_LANGS } from '../i18n/index.ts';

/** Issue message used when a password breaks the FR-002 rule (CL-05). */
export const PASSWORD_RULE_ISSUE = 'password_rule';
/** Issue message used when a consent literal is not `true` (FR-003). */
export const REQUIRED_ISSUE = 'required';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;
export const EMAIL_MAX_LENGTH = 254;
export const TIME_ZONE_MAX_LENGTH = 64;
export const DEFAULT_TIME_ZONE = 'Europe/Paris';

/**
 * Length 12 to 256 code points, at least one Unicode letter and one ASCII digit 0-9 (the pool policy `requireDigits`
 * rejects other Unicode digits), no leading or trailing whitespace (Cognito refuses it) (CL-05).
 */
const PASSWORD_PATTERN = new RegExp(
  `^(?=\\S)(?=.*\\p{L})(?=.*[0-9])(?=.*\\S$).{${PASSWORD_MIN_LENGTH},${PASSWORD_MAX_LENGTH}}$`,
  'su',
);

/** Never logged or echoed. Every rule failure yields the single issue message `password_rule`. */
export const PasswordSchema = z.string().refine((value) => PASSWORD_PATTERN.test(value), {
  error: PASSWORD_RULE_ISSUE,
  params: { code: PASSWORD_RULE_ISSUE },
});

/** Trimmed and lower-cased (the server normalises again with NFC before hashing). */
export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().min(3).max(EMAIL_MAX_LENGTH));

export const LangSchema = z.enum(SUPPORTED_LANGS);

const TIME_ZONE_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

let knownZones: ReadonlySet<string> | undefined;
function supportedZones(): ReadonlySet<string> {
  if (knownZones === undefined) {
    try {
      knownZones = new Set(Intl.supportedValuesOf('timeZone'));
    } catch {
      knownZones = new Set();
    }
  }
  return knownZones;
}

/** IANA zone: in `Intl.supportedValuesOf('timeZone')`, else accepted by `Intl.DateTimeFormat` (UTC, aliases). */
export function isValidTimeZone(value: string): boolean {
  if (value.length === 0 || value.length > TIME_ZONE_MAX_LENGTH || !TIME_ZONE_SHAPE.test(value)) {
    return false;
  }
  if (supportedZones().has(value)) return true;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const TimeZoneSchema = z
  .string()
  .max(TIME_ZONE_MAX_LENGTH)
  .refine(isValidTimeZone, { error: 'invalid_time_zone' });

export const mustBeTrue = z.literal(true, { error: REQUIRED_ISSUE });

/** POST /v1/auth/sign-up body. */
export const SignUpRequestSchema = z.strictObject({
  email: EmailSchema,
  password: PasswordSchema,
  acceptTerms: mustBeTrue,
  acceptPrivacy: mustBeTrue,
  ageConfirmed: mustBeTrue,
  locale: LangSchema,
  timeZone: TimeZoneSchema.optional(),
});
export type SignUpRequest = z.infer<typeof SignUpRequestSchema>;

/**
 * Payload of the async `identity-signup-replay` invocation (D19, CL-03 amendment). Carries the password: never log it,
 * never persist it (no destination, no DLQ).
 */
export const SignUpReplayEventSchema = z.strictObject({
  email: EmailSchema,
  password: PasswordSchema,
  locale: LangSchema,
  timeZone: TimeZoneSchema.optional(),
  nonce: z.string().min(1).max(128),
});
export type SignUpReplayEvent = z.infer<typeof SignUpReplayEventSchema>;

export const SIGN_UP_PENDING_STATUS = 'verification_pending';
export const SignUpAcceptedSchema = z.strictObject({ status: z.literal(SIGN_UP_PENDING_STATUS) });
export type SignUpAccepted = z.infer<typeof SignUpAcceptedSchema>;

/** POST /v1/auth/resend-code body. */
export const ResendCodeRequestSchema = z.strictObject({
  email: EmailSchema,
  locale: LangSchema.optional(),
});
export type ResendCodeRequest = z.infer<typeof ResendCodeRequestSchema>;

export const RESEND_ACCEPTED_STATUS = 'code_sent_if_pending';
export const ResendAcceptedSchema = z.strictObject({ status: z.literal(RESEND_ACCEPTED_STATUS) });
export type ResendAccepted = z.infer<typeof ResendAcceptedSchema>;
