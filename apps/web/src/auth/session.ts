// Amplify Auth v6 wrappers [US-003] [US-005] [FR-007] [FR-010] [FR-011] [CL-17] [CL-18].
// Tokens stay inside Amplify (no token handling of our own). Every wrapper rethrows an
// `AuthFlowError` carrying an i18n key (see errors.ts).
import {
  confirmResetPassword as amplifyConfirmResetPassword,
  confirmSignIn as amplifyConfirmSignIn,
  confirmSignUp as amplifyConfirmSignUp,
  getCurrentUser,
  resetPassword as amplifyResetPassword,
  signIn as amplifySignIn,
} from 'aws-amplify/auth';
import { AuthFlowError, mapAuthError } from './errors.ts';
import { clearLocalSession, guarded } from './session-core.ts';

// Eager core (boot-time) functions live in session-core.ts; re-exported for convenience.
export { getAccessToken, hasSession, signOutThisDevice } from './session-core.ts';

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

/** Starts SRP sign-in. `UserNotConfirmedException` → `needsVerification` (verify step). */
export async function signInWithPassword(email: string, password: string): Promise<SignInResult> {
  const attempt = async (): Promise<SignInResult> => {
    const { nextStep } = await amplifySignIn({ username: email, password });
    return { step: toStep(nextStep.signInStep) };
  };
  try {
    return await attempt();
  } catch (error) {
    if (error instanceof Error && error.name === 'UserAlreadyAuthenticatedException') {
      // A session already exists (another tab). Same account: signed in. Another account: switch.
      try {
        const current = await getCurrentUser();
        const loginId = current.signInDetails?.loginId?.trim().toLowerCase();
        if (loginId === email.trim().toLowerCase()) return { step: 'DONE' };
        await clearLocalSession();
        return await attempt();
      } catch (retryError) {
        throw new AuthFlowError(mapAuthError(retryError));
      }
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
