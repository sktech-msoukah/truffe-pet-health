import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthFlowError, mapAuthError } from './errors.ts';

const amplify = vi.hoisted(() => ({
  signIn: vi.fn(),
  confirmSignIn: vi.fn(),
  confirmSignUp: vi.fn(),
  resetPassword: vi.fn(),
  confirmResetPassword: vi.fn(),
  signOut: vi.fn(),
  getCurrentUser: vi.fn(),
  fetchAuthSession: vi.fn(),
}));
vi.mock('aws-amplify/auth', () => amplify);

import {
  confirmPasswordReset,
  confirmSignUpCode,
  confirmTotpSignIn,
  getAccessToken,
  hasSession,
  requestPasswordReset,
  signInWithPassword,
  signOutThisDevice,
} from './session.ts';

function named(name: string): Error {
  const error = new Error('cognito message with private data');
  error.name = name;
  return error;
}

beforeEach(() => {
  Object.values(amplify).forEach((fn) => fn.mockReset());
});

describe('session wrappers', () => {
  it('[FR-004] [US-002] maps the CONFIRM_SIGN_UP next step', async () => {
    amplify.signIn.mockResolvedValue({ nextStep: { signInStep: 'CONFIRM_SIGN_UP' } });
    await expect(signInWithPassword('a@b.fr', 'pw')).resolves.toEqual({ step: 'CONFIRM_SIGN_UP' });
  });

  it('[US-003] [FR-007] signs in and reports DONE', async () => {
    amplify.signIn.mockResolvedValue({ nextStep: { signInStep: 'DONE' } });
    await expect(signInWithPassword('a@b.fr', 'pw')).resolves.toEqual({ step: 'DONE' });
    expect(amplify.signIn).toHaveBeenCalledWith({ username: 'a@b.fr', password: 'pw' });
  });

  it('[US-003] [FR-013] reports the TOTP challenge then confirms it', async () => {
    amplify.signIn.mockResolvedValue({
      nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE' },
    });
    await expect(signInWithPassword('a@b.fr', 'pw')).resolves.toEqual({
      step: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE',
    });
    amplify.confirmSignIn.mockResolvedValue({ nextStep: { signInStep: 'DONE' } });
    await expect(confirmTotpSignIn('123456')).resolves.toEqual({ step: 'DONE' });
    expect(amplify.confirmSignIn).toHaveBeenCalledWith({ challengeResponse: '123456' });
  });

  it('[US-003] [FR-008] maps UserLambdaValidationException to TOO_MANY_ATTEMPTS', async () => {
    const lockout = named('UserLambdaValidationException');
    lockout.message = 'PreAuthentication failed with error TOO_MANY_ATTEMPTS.';
    amplify.signIn.mockRejectedValue(lockout);
    const error = await signInWithPassword('a@b.fr', 'pw').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthFlowError);
    expect(error).toMatchObject({ code: 'TOO_MANY_ATTEMPTS', messageKey: 'tooManyAttempts' });
    expect((error as Error).message).not.toContain('private');
  });

  it('[US-004] [FR-009] other UserLambdaValidationException failures are generic, not a lockout (m10)', () => {
    expect(mapAuthError(named('UserLambdaValidationException')).messageKey).toBe('unknown');
  });

  it('[US-003] [FR-007] maps UserNotConfirmedException to the verify step', async () => {
    amplify.signIn.mockRejectedValue(named('UserNotConfirmedException'));
    await expect(signInWithPassword('a@b.fr', 'pw')).rejects.toMatchObject({
      code: 'USER_NOT_CONFIRMED',
      needsVerification: true,
    });
  });

  it('[US-003] [FR-007] gives the same message for wrong password and unknown user', () => {
    expect(mapAuthError(named('NotAuthorizedException')).messageKey).toBe('invalidCredentials');
    expect(mapAuthError(named('UserNotFoundException')).messageKey).toBe('invalidCredentials');
  });

  it('[US-003] [FR-007] treats an existing session as signed in', async () => {
    amplify.signIn.mockRejectedValue(named('UserAlreadyAuthenticatedException'));
    amplify.getCurrentUser.mockResolvedValue({ signInDetails: { loginId: 'A@b.fr' } });
    await expect(signInWithPassword('a@b.fr', 'pw')).resolves.toEqual({ step: 'DONE' });
  });

  it('[US-003] [FR-007] another account in the stored session: signs out then signs in again (m6)', async () => {
    amplify.signIn
      .mockRejectedValueOnce(named('UserAlreadyAuthenticatedException'))
      .mockResolvedValueOnce({ nextStep: { signInStep: 'DONE' } });
    amplify.getCurrentUser.mockResolvedValue({ signInDetails: { loginId: 'other@b.fr' } });
    amplify.signOut.mockResolvedValue(undefined);
    await expect(signInWithPassword('a@b.fr', 'pw')).resolves.toEqual({ step: 'DONE' });
    expect(amplify.signOut).toHaveBeenCalledTimes(1);
    expect(amplify.signIn).toHaveBeenCalledTimes(2);
  });

  it('[US-003] maps code, rate-limit, network and unknown errors', () => {
    expect(mapAuthError(named('CodeMismatchException')).messageKey).toBe('codeMismatch');
    expect(mapAuthError(named('ExpiredCodeException')).messageKey).toBe('codeExpired');
    expect(mapAuthError(named('LimitExceededException')).messageKey).toBe('rateLimited');
    expect(mapAuthError(named('NetworkError')).messageKey).toBe('network');
    expect(mapAuthError('boom').messageKey).toBe('unknown');
  });

  it('[US-003] wraps confirm sign-up and password reset calls', async () => {
    amplify.confirmSignUp.mockResolvedValue({});
    amplify.resetPassword.mockResolvedValue({});
    amplify.confirmResetPassword.mockResolvedValue(undefined);
    await confirmSignUpCode('a@b.fr', '123456');
    await requestPasswordReset('a@b.fr');
    await confirmPasswordReset('a@b.fr', '123456', 'NewPassword123');
    expect(amplify.confirmSignUp).toHaveBeenCalledWith({
      username: 'a@b.fr',
      confirmationCode: '123456',
    });
    expect(amplify.confirmResetPassword).toHaveBeenCalledWith({
      username: 'a@b.fr',
      confirmationCode: '123456',
      newPassword: 'NewPassword123',
    });
    amplify.confirmSignUp.mockRejectedValue(named('CodeMismatchException'));
    await expect(confirmSignUpCode('a@b.fr', '000000')).rejects.toMatchObject({
      code: 'CODE_MISMATCH',
    });
  });

  it('[FR-010] [US-005] signs out this device with Amplify signOut', async () => {
    amplify.signOut.mockResolvedValue(undefined);
    await signOutThisDevice();
    expect(amplify.signOut).toHaveBeenCalledTimes(1);
  });

  it('[FR-011] reads the session and the access token, null when signed out', async () => {
    amplify.fetchAuthSession.mockResolvedValue({
      tokens: { accessToken: { toString: () => 'tok' } },
    });
    await expect(hasSession()).resolves.toBe(true);
    await expect(getAccessToken(true)).resolves.toBe('tok');
    expect(amplify.fetchAuthSession).toHaveBeenLastCalledWith({ forceRefresh: true });
    amplify.fetchAuthSession.mockResolvedValue({});
    await expect(hasSession()).resolves.toBe(false);
    amplify.fetchAuthSession.mockRejectedValue(new Error('x'));
    await expect(getAccessToken()).resolves.toBeNull();
  });
});
