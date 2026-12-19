// Tests of cognito.ts: exception mapping and command inputs [FR-003] [FR-034].
import {
  AdminUpdateUserAttributesCommand,
  AdminUserGlobalSignOutCommand,
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  ConfirmForgotPasswordCommand,
  ConfirmSignUpCommand,
  ForgotPasswordCommand,
  ResendConfirmationCodeCommand,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  InvalidCredentialsError,
  RateLimitedError,
  ValidationError,
} from '../platform/errors.ts';
import {
  UsernameExistsError,
  adminUserGlobalSignOut,
  changePassword,
  confirmForgotPassword,
  confirmSignUp,
  forgotPassword,
  mapCognitoError,
  resendConfirmationCode,
  setCognitoLocale,
  signUp,
} from './cognito.ts';

const cognito = mockClient(CognitoIdentityProviderClient);

const named = (name: string): Error => Object.assign(new Error(name), { name });

beforeEach(() => cognito.reset());

describe('mapCognitoError', () => {
  it('[FR-003] maps UsernameExistsException to UsernameExistsError', () => {
    expect(mapCognitoError(named('UsernameExistsException'))).toBeInstanceOf(UsernameExistsError);
  });
  it('[FR-003] maps NotAuthorizedException to InvalidCredentialsError', () => {
    expect(mapCognitoError(named('NotAuthorizedException'))).toBeInstanceOf(InvalidCredentialsError);
  });
  it('[FR-003] maps CodeMismatchException and ExpiredCodeException to ValidationError with a reason', () => {
    const a = mapCognitoError(named('CodeMismatchException')) as ValidationError;
    const b = mapCognitoError(named('ExpiredCodeException')) as ValidationError;
    expect(a).toBeInstanceOf(ValidationError);
    expect(a.details).toEqual({ reason: 'CODE_MISMATCH' });
    expect(b.details).toEqual({ reason: 'CODE_EXPIRED' });
  });
  it('[FR-004] maps LimitExceededException to RateLimitedError', () => {
    expect(mapCognitoError(named('LimitExceededException'))).toBeInstanceOf(RateLimitedError);
  });
  it('[FR-003] maps UserLambdaValidationException to ValidationError', () => {
    const e = mapCognitoError(named('UserLambdaValidationException')) as ValidationError;
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.details).toEqual({ reason: 'REQUEST_REJECTED' });
  });
  it('[FR-003] leaves unknown errors untouched', () => {
    const e = named('InternalErrorException');
    expect(mapCognitoError(e)).toBe(e);
    expect(mapCognitoError('x')).toBe('x');
  });
});

describe('commands', () => {
  it('[FR-003] signUp sends email, locale and client metadata, returns the sub', async () => {
    cognito.on(SignUpCommand).resolves({ UserSub: 'sub-1' });
    const r = await signUp({
      clientId: 'cid',
      email: 'a@b.fr',
      password: 'pw',
      language: 'en',
      clientMetadata: { nonce: 'n' },
    });
    expect(r).toEqual({ sub: 'sub-1' });
    expect(cognito.commandCalls(SignUpCommand)[0]?.args[0].input).toMatchObject({
      ClientId: 'cid',
      Username: 'a@b.fr',
      UserAttributes: [
        { Name: 'email', Value: 'a@b.fr' },
        { Name: 'locale', Value: 'en' },
      ],
      ClientMetadata: { nonce: 'n' },
    });
  });

  it('[FR-003] signUp surfaces a duplicate account as UsernameExistsError', async () => {
    cognito.on(SignUpCommand).rejects(named('UsernameExistsException'));
    await expect(
      signUp({ clientId: 'c', email: 'a@b.fr', password: 'p', language: 'fr' }),
    ).rejects.toBeInstanceOf(UsernameExistsError);
  });

  it('[FR-003] signUp without metadata and without UserSub', async () => {
    cognito.on(SignUpCommand).resolves({});
    const r = await signUp({ clientId: 'c', email: 'a@b.fr', password: 'p', language: 'fr' });
    expect(r.sub).toBe('');
    expect(cognito.commandCalls(SignUpCommand)[0]?.args[0].input.ClientMetadata).toBeUndefined();
  });

  it('[FR-004] confirm / resend / forgot / confirm-forgot send the expected inputs', async () => {
    cognito.on(ConfirmSignUpCommand).resolves({});
    cognito.on(ResendConfirmationCodeCommand).resolves({});
    cognito.on(ForgotPasswordCommand).resolves({});
    cognito.on(ConfirmForgotPasswordCommand).resolves({});
    await confirmSignUp('c', 'e', '123456');
    await resendConfirmationCode('c', 'e');
    await forgotPassword('c', 'e');
    await confirmForgotPassword('c', 'e', '654321', 'np');
    expect(cognito.commandCalls(ConfirmSignUpCommand)[0]?.args[0].input).toEqual({
      ClientId: 'c',
      Username: 'e',
      ConfirmationCode: '123456',
    });
    expect(cognito.commandCalls(ResendConfirmationCodeCommand)[0]?.args[0].input).toEqual({
      ClientId: 'c',
      Username: 'e',
    });
    expect(cognito.commandCalls(ForgotPasswordCommand)).toHaveLength(1);
    expect(cognito.commandCalls(ConfirmForgotPasswordCommand)[0]?.args[0].input).toMatchObject({
      ConfirmationCode: '654321',
      Password: 'np',
    });
  });

  it('[FR-004] a wrong code is mapped on confirmSignUp', async () => {
    cognito.on(ConfirmSignUpCommand).rejects(named('CodeMismatchException'));
    await expect(confirmSignUp('c', 'e', '0')).rejects.toBeInstanceOf(ValidationError);
  });

  it('[FR-012] changePassword maps a wrong current password to InvalidCredentialsError', async () => {
    cognito.on(ChangePasswordCommand).rejects(named('NotAuthorizedException'));
    await expect(changePassword('tok', 'old', 'new')).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  it('[FR-012] changePassword sends the three values', async () => {
    cognito.on(ChangePasswordCommand).resolves({});
    await changePassword('tok', 'old', 'new');
    expect(cognito.commandCalls(ChangePasswordCommand)[0]?.args[0].input).toEqual({
      AccessToken: 'tok',
      PreviousPassword: 'old',
      ProposedPassword: 'new',
    });
  });

  it('[FR-009] adminUserGlobalSignOut targets the pool and user', async () => {
    cognito.on(AdminUserGlobalSignOutCommand).resolves({});
    await adminUserGlobalSignOut('pool', 'sub');
    expect(cognito.commandCalls(AdminUserGlobalSignOutCommand)[0]?.args[0].input).toEqual({
      UserPoolId: 'pool',
      Username: 'sub',
    });
  });

  it('[FR-034] setCognitoLocale writes the locale attribute', async () => {
    cognito.on(AdminUpdateUserAttributesCommand).resolves({});
    await setCognitoLocale('pool', 'sub', 'fr');
    expect(cognito.commandCalls(AdminUpdateUserAttributesCommand)[0]?.args[0].input.UserAttributes).toEqual([
      { Name: 'locale', Value: 'fr' },
    ]);
  });
});
