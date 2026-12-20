// TOTP enrolment on the server endpoints [US-006] [FR-013] [NFR-021] [CL-09] [CL-20]. The QR code is
// rendered locally (no network call, CSP `img-src data:`); the secret comes from `POST /v1/me/mfa/setup`.
import {
  MfaSetupResponseSchema,
  MfaStateResponseSchema,
  type MfaStateResponse,
} from '@truffe-pet-health/shared/api/me';
import { fetchAuthSession } from 'aws-amplify/auth';
import QRCode from 'qrcode';
import { apiRequest } from '../../api/client.ts';

export interface TotpSetup {
  /** Base32 secret for manual entry. */
  secret: string;
  /** `data:image/svg+xml` URL of the QR code. */
  qrDataUrl: string;
}

/** Issuer shown in the authenticator app: `Truffe` (prod) or `Truffe dev`. */
export function totpIssuer(env: 'dev' | 'prod' | undefined): string {
  return env === 'dev' ? 'Truffe dev' : 'Truffe';
}

/** `otpauth://totp/<issuer>:<email>?secret=<secret>&issuer=<issuer>`, built locally. */
export function buildOtpauthUri(issuer: string, email: string | undefined, secret: string): string {
  const label = email
    ? `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`
    : encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}`;
}

async function emailFromIdToken(): Promise<string | undefined> {
  try {
    const email = (await fetchAuthSession()).tokens?.idToken?.payload.email;
    return typeof email === 'string' ? email : undefined;
  } catch {
    return undefined;
  }
}

/** `POST /v1/me/mfa/setup` (password step) then a local SVG QR of the otpauth URI. */
export async function startSetup(password: string, issuer: string): Promise<TotpSetup> {
  const { secretCode } = await apiRequest('/v1/me/mfa/setup', {
    method: 'POST',
    body: { password },
    schema: MfaSetupResponseSchema,
  });
  const uri = buildOtpauthUri(issuer, await emailFromIdToken(), secretCode);
  const svg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  return { secret: secretCode, qrDataUrl: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` };
}

/** `POST /v1/me/mfa/enable`: verifies the first code and enables MFA server side. */
export function enable(password: string, code: string): Promise<MfaStateResponse> {
  return apiRequest('/v1/me/mfa/enable', {
    method: 'POST',
    body: { password, code },
    schema: MfaStateResponseSchema,
  });
}
