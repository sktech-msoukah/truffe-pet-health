// Amplify v6 TOTP enrolment wrappers [US-006] [FR-013] [NFR-021]. The QR code is rendered locally
// (no network call, CSP `img-src data:`); the secret never leaves the browser except to Cognito.
import { fetchUserAttributes, setUpTOTP, updateMFAPreference, verifyTOTPSetup } from 'aws-amplify/auth';
import QRCode from 'qrcode';
import { AuthFlowError, mapAuthError } from '../../auth/errors.ts';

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

/** Starts enrolment: `setUpTOTP`, then a local SVG QR of `getSetupUri(issuer, email)`. */
export async function beginTotpSetup(issuer: string): Promise<TotpSetup> {
  try {
    const details = await setUpTOTP();
    let email: string | undefined;
    try {
      email = (await fetchUserAttributes()).email;
    } catch {
      email = undefined;
    }
    const uri = details.getSetupUri(issuer, email).toString();
    const svg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { secret: details.sharedSecret, qrDataUrl: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` };
  } catch (error) {
    throw new AuthFlowError(mapAuthError(error));
  }
}

/** Verifies the first code, then makes TOTP the preferred MFA method. */
export async function finishTotpSetup(code: string): Promise<void> {
  try {
    await verifyTOTPSetup({ code });
    await updateMFAPreference({ totp: 'PREFERRED' });
  } catch (error) {
    const wrongCode = error instanceof Error && error.name === 'EnableSoftwareTokenMFAException';
    throw new AuthFlowError(wrongCode ? mapAuthError(Object.assign(new Error('code'), { name: 'CodeMismatchException' })) : mapAuthError(error));
  }
}
