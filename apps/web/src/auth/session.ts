// Amplify Auth v6 wrappers [US-003] [US-005] [FR-007] [FR-010] [FR-011] [CL-17] [CL-18].
// Tokens stay inside Amplify (no token handling of our own). Every wrapper rethrows an
// `AuthFlowError` carrying an i18n key (see errors.ts).
import {
  confirmResetPassword as amplifyConfirmResetPassword,
  confirmSignIn as amplifyConfirmSignIn,
  confirmSignUp as amplifyConfirmSignUp,
  fetchAuthSession,
  resetPassword as amplifyResetPassword,
  signIn as amplifySignIn,
  signOut as amplifySignOut,
} from 'aws-amplify/auth';
import { AuthFlowError, mapAuthError } from './errors.ts';

/** Next step after a sign-in call (subset of Amplify sign-in steps used by the app). */
export type SignInStep =
  | 'DONE'
  | 'CONFIRM_SIGN_IN_WITH_TOTP_CODE'
  | 'CONFIRM_SIGN_IN_WITH_SMS_CODE'
  | 'CONFIRM_SIGN_UP'
  | 'OTHER';

export interface SignInResult {
  step: SignInStep;
}

function toStep(step: string): SignInStep {
  if (step === 'DONE') return 'DONE';
  if (step === 'CONFIRM_SIGN_IN_WITH_TOTP_CODE') return step;
  if (step === 'CONFIRM_SIGN_IN_WITH_SMS_CODE') return step;
  // Amplify v6 returns (does not throw) this step for an unverified account [FR-004].
  if (step === 'CONFIRM_SIGN_UP') return step;
  return 'OTHER';
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new AuthFlowError(mapAuthError(error));
  }
}

/** Starts SRP sign-in. `UserNotConfirmedException` → `needsVerification` (verify step). */
export async function signInWithPassword(email: string, password: string): Promise<SignInResult> {
  try {
    const { nextStep } = await amplifySignIn({ username: email, password });
    return { step: toStep(nextStep.signInStep) };
  } catch (error) {
    // A session already exists (another tab): treat it as signed in.
    if (error instanceof Error && error.name === 'UserAlreadyAuthenticatedException') {
      return { step: 'DONE' };
    }
    throw new AuthFlowError(mapAuthError(error));
  }
}

/** Answers the TOTP challenge (FR-013). */
export function confirmTotpSignIn(code: string): Promise<SignInResult> {
  return guarded(async () => {
    const { nextStep } = await amplifyConfirmSignIn({ challengeResponse: code });
    return { step: toStep(nextStep.signInStep) };
  });
}

/** Confirms the sign-up e-mail code (US-002). */
export function confirmSignUpCode(email: string, code: string): Promise<void> {
  return guarded(async () => {
    await amplifyConfirmSignUp({ username: email, confirmationCode: code });
  });
}

/** Sends the reset code; callers show a neutral message whatever the outcome (FR-009). */
export function requestPasswordReset(email: string): Promise<void> {
  return guarded(async () => {
    await amplifyResetPassword({ username: email });
  });
}

export function confirmPasswordReset(
  email: string,
  code: string,
  newPassword: string,
): Promise<void> {
  return guarded(async () => {
    await amplifyConfirmResetPassword({
      username: email,
      confirmationCode: code,
      newPassword,
    });
  });
}

/** Signs out this device: local tokens removed, refresh token revoked (CL-17). */
export function signOutThisDevice(): Promise<void> {
  return guarded(() => amplifySignOut());
}

/** Local sign-out after `POST /v1/me/sign-out-all` (CL-17). Global revoke is server side. */
export function signOutLocal(): Promise<void> {
  return guarded(() => amplifySignOut());
}

/** True when Amplify holds a usable session (refreshes tokens when needed, FR-011). */
export async function hasSession(): Promise<boolean> {
  try {
    const session = await fetchAuthSession();
    return session.tokens?.accessToken !== undefined;
  } catch {
    return false;
  }
}

/** Current access token (refreshed by Amplify), or null when signed out. */
export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  try {
    const session = await fetchAuthSession({ forceRefresh });
    return session.tokens?.accessToken?.toString() ?? null;
  } catch {
    return null;
  }
}
