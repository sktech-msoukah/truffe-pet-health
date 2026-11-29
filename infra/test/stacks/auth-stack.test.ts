// Auth stack assertions (T049): PFR-016 user pool settings, groups, web client, callback/logout
// URLs per env, email per mode, prod protection, outputs. [PLT-04] [PLT-09] [PFR-016] [NFR-009]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  CALLBACK_PATH,
  clientUrls,
  LOCAL_DEV_ORIGIN,
  USER_GROUPS,
} from '../../lib/stacks/auth-stack.ts';
import { synth, TEST_DOMAIN } from '../helpers/synth.ts';

type Env = 'dev' | 'prod';
type Json = Record<string, unknown>;

function onlyResource(template: Template, type: string): Json {
  const found = template.findResources(type);
  const keys = Object.keys(found);
  expect(keys).toHaveLength(1);
  return found[keys[0]!] as Json;
}

function userPool(template: Template): Json {
  return onlyResource(template, 'AWS::Cognito::UserPool');
}

function userPoolProps(template: Template): Json {
  return userPool(template).Properties as Json;
}

function clientProps(template: Template): Json {
  return onlyResource(template, 'AWS::Cognito::UserPoolClient').Properties as Json;
}

function outputValue(template: Template, id: string): unknown {
  const outputs = template.findOutputs(id);
  const keys = Object.keys(outputs);
  expect(keys).toHaveLength(1);
  return (outputs[keys[0]!] as { Value: unknown }).Value;
}

/** Shared PFR-016 assertions, run for every env and mode. */
function commonSuite(template: Template, env: Env): void {
  it('[PFR-016] [NFR-009] names the pool truffe-pet-health-<env>-users on the Essentials plan', () => {
    template.resourceCountIs('AWS::Cognito::UserPool', 1);
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      UserPoolName: `truffe-pet-health-${env}-users`,
      UserPoolTier: 'ESSENTIALS',
    });
  });

  it('[PFR-016] [NFR-009] has the password policy: min 12, digits required, nothing else', () => {
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      Policies: {
        PasswordPolicy: Match.objectLike({
          MinimumLength: 12,
          RequireNumbers: true,
          RequireLowercase: false,
          RequireUppercase: false,
          RequireSymbols: false,
        }),
      },
    });
  });

  it('[PFR-016] signs in with the email as a case-insensitive username', () => {
    const props = userPoolProps(template);
    expect(props.UsernameAttributes).toEqual(['email']);
    expect(props.AliasAttributes).toBeUndefined();
    expect(props.UsernameConfiguration).toEqual({ CaseSensitive: false });
  });

  it('[PFR-016] enables self sign-up and verifies the email by code', () => {
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: false },
      AutoVerifiedAttributes: ['email'],
      VerificationMessageTemplate: Match.objectLike({ DefaultEmailOption: 'CONFIRM_WITH_CODE' }),
    });
  });

  it('[PFR-016] keeps the original email until the new one is verified', () => {
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      UserAttributeUpdateSettings: { AttributesRequireVerificationBeforeUpdate: ['email'] },
    });
  });

  it('[PFR-016] [NFR-009] has MFA OPTIONAL with TOTP (software token) only', () => {
    const props = userPoolProps(template);
    expect(props.MfaConfiguration).toBe('OPTIONAL');
    expect(props.EnabledMfas).toEqual(['SOFTWARE_TOKEN_MFA']);
    expect(props.SmsConfiguration).toBeUndefined();
  });

  it('[PFR-016] recovers accounts by verified email only', () => {
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      AccountRecoverySetting: {
        RecoveryMechanisms: [{ Name: 'verified_email', Priority: 1 }],
      },
    });
  });

  it('[PFR-016] has no Lambda trigger in 000 and no advanced security add-on', () => {
    const props = userPoolProps(template);
    expect(props.LambdaConfig).toBeUndefined();
    expect(props.UserPoolAddOns).toBeUndefined();
  });

  it('[PFR-016] creates the groups admin, support and rules-editor', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolGroup', USER_GROUPS.length);
    for (const name of ['admin', 'support', 'rules-editor']) {
      template.hasResourceProperties('AWS::Cognito::UserPoolGroup', {
        GroupName: name,
        UserPoolId: Match.anyValue(),
      });
    }
  });

  it('[PFR-016] [NFR-009] has one public web client without secret', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 1);
    const props = clientProps(template);
    expect(props.ClientName).toBe(`truffe-pet-health-${env}-web`);
    expect(props.GenerateSecret).toBe(false);
  });

  it('[PFR-016] [NFR-009] allows only the SRP and refresh-token auth flows', () => {
    const flows = clientProps(template).ExplicitAuthFlows as string[];
    expect([...flows].sort()).toEqual(['ALLOW_REFRESH_TOKEN_AUTH', 'ALLOW_USER_SRP_AUTH']);
  });

  it('[PFR-016] [NFR-009] prevents user existence errors', () => {
    expect(clientProps(template).PreventUserExistenceErrors).toBe('ENABLED');
  });

  it('[PFR-016] [NFR-009] has access/ID tokens of 60 min, refresh of 30 days and revocation on', () => {
    const props = clientProps(template);
    expect(props.AccessTokenValidity).toBe(60);
    expect(props.IdTokenValidity).toBe(60);
    expect(props.RefreshTokenValidity).toBe(43200);
    expect(props.TokenValidityUnits).toEqual({
      AccessToken: 'minutes',
      IdToken: 'minutes',
      RefreshToken: 'minutes',
    });
    expect(props.EnableTokenRevocation).toBe(true);
  });

  it('[PFR-016] [NFR-009] uses the OAuth code grant (PKCE, public client) with openid email profile', () => {
    const props = clientProps(template);
    expect(props.AllowedOAuthFlowsUserPoolClient).toBe(true);
    expect(props.AllowedOAuthFlows).toEqual(['code']);
    expect([...(props.AllowedOAuthScopes as string[])].sort()).toEqual([
      'email',
      'openid',
      'profile',
    ]);
    expect(props.SupportedIdentityProviders).toEqual(['COGNITO']);
  });

  it('[PFR-016] [PLT-04] outputs UserPoolId, UserPoolClientId and UserPoolArn', () => {
    const id = outputValue(template, 'UserPoolId') as { Ref: string };
    expect(Object.keys(template.findResources('AWS::Cognito::UserPool'))).toContain(id.Ref);
    const clientId = outputValue(template, 'UserPoolClientId') as { Ref: string };
    expect(Object.keys(template.findResources('AWS::Cognito::UserPoolClient'))).toContain(
      clientId.Ref,
    );
    const arn = outputValue(template, 'UserPoolArn') as { 'Fn::GetAtt': [string, string] };
    expect(arn['Fn::GetAtt'][1]).toBe('Arn');
  });
}

/** Serialises a CFN value so token-joined URLs can be compared as text. */
function text(value: unknown): string {
  return JSON.stringify(value);
}

describe('Auth stack, dev fallback mode', () => {
  const result = synth({ env: 'dev' });
  const template = result.template('Auth');

  commonSuite(template, 'dev');

  it('[PFR-016] [PLT-09] uses COGNITO_DEFAULT email in fallback mode', () => {
    const props = userPoolProps(template);
    expect(props.EmailConfiguration).toEqual({ EmailSendingAccount: 'COGNITO_DEFAULT' });
  });

  it('[PFR-016] [PLT-09] keeps COGNITO_DEFAULT even when fallbackFromEmail is set', () => {
    const withFallback = synth({
      env: 'dev',
      context: { fallbackFromEmail: 'sender@example.com' },
    }).template('Auth');
    expect(userPoolProps(withFallback).EmailConfiguration).toEqual({
      EmailSendingAccount: 'COGNITO_DEFAULT',
    });
  });

  it('[PFR-016] [PLT-09] builds the callback/logout URLs from the CloudFront domain of the Web stack plus localhost in dev', () => {
    const props = clientProps(template);
    const callbacks = props.CallbackURLs as unknown[];
    const logouts = props.LogoutURLs as unknown[];
    expect(callbacks).toHaveLength(2);
    expect(logouts).toHaveLength(2);
    expect(callbacks).toContain(`${LOCAL_DEV_ORIGIN}${CALLBACK_PATH}`);
    expect(logouts).toContain(`${LOCAL_DEV_ORIGIN}/`);
    const remote = text(callbacks.find((url) => typeof url !== 'string'));
    expect(remote).toContain('https://');
    expect(remote).toContain('/auth/callback');
    expect(remote).toContain('TruffePetHealth-Dev-Web');
    const remoteLogout = text(logouts.find((url) => typeof url !== 'string'));
    expect(remoteLogout).toContain('TruffePetHealth-Dev-Web');
  });

  it('[PFR-016] is deletable in dev (no deletion protection, DESTROY)', () => {
    const pool = userPool(template);
    expect((pool.Properties as Json).DeletionProtection).toBe('INACTIVE');
    expect(pool.DeletionPolicy).toBe('Delete');
  });
});

describe('Auth stack, prod with allowNoDomain', () => {
  const result = synth({ env: 'prod', allowNoDomain: true });
  const template = result.template('Auth');

  commonSuite(template, 'prod');

  it('[PFR-016] [PLT-09] uses COGNITO_DEFAULT email without a domain', () => {
    expect(userPoolProps(template).EmailConfiguration).toEqual({
      EmailSendingAccount: 'COGNITO_DEFAULT',
    });
  });

  it('[PFR-016] [NFR-009] has no localhost callback or logout URL in prod', () => {
    const props = clientProps(template);
    const urls = [...(props.CallbackURLs as unknown[]), ...(props.LogoutURLs as unknown[])];
    expect(urls).toHaveLength(2);
    expect(text(urls)).not.toContain('localhost');
    expect(text(props.CallbackURLs)).toContain('/auth/callback');
    expect(text(urls)).toContain('TruffePetHealth-Prod-Web');
  });

  it('[PFR-016] protects the prod pool: deletion protection ACTIVE and RETAIN', () => {
    const pool = userPool(template);
    expect((pool.Properties as Json).DeletionProtection).toBe('ACTIVE');
    expect(pool.DeletionPolicy).toBe('Retain');
    expect(pool.UpdateReplacePolicy).toBe('Retain');
  });
});

describe('Auth stack, dev domain mode', () => {
  const result = synth({ env: 'dev', domain: true });
  const template = result.template('Auth');
  const mailDomain = `dev.${TEST_DOMAIN.name}`;

  commonSuite(template, 'dev');

  it('[PFR-016] [PLT-09] sends through SES from no-reply@<mail domain> with the env configuration set', () => {
    const config = userPoolProps(template).EmailConfiguration as Json;
    expect(config.EmailSendingAccount).toBe('DEVELOPER');
    expect(config.From).toBe(`Truffe dev <no-reply@${mailDomain}>`);
    expect(config.ConfigurationSet).toBe('truffe-pet-health-dev-default');
    expect(text(config.SourceArn)).toContain(`:ses:eu-west-1:`);
    expect(text(config.SourceArn)).toContain(`identity/${mailDomain}`);
    expect(result.stacks.auth.sendsWithSes).toBe(true);
  });

  it('[PFR-016] [PLT-09] uses literal https://dev.<domain> callback/logout URLs plus localhost', () => {
    const props = clientProps(template);
    expect(props.CallbackURLs).toEqual([
      `https://${mailDomain}/auth/callback`,
      `${LOCAL_DEV_ORIGIN}/auth/callback`,
    ]);
    expect(props.LogoutURLs).toEqual([`https://${mailDomain}/`, `${LOCAL_DEV_ORIGIN}/`]);
  });
});

describe('Auth stack, prod domain mode', () => {
  const result = synth({ env: 'prod', domain: true });
  const template = result.template('Auth');
  const config = userPoolProps(template).EmailConfiguration as Json;

  commonSuite(template, 'prod');

  it('[PFR-016] [PLT-09] sends through SES with the prod configuration set', () => {
    expect(config.EmailSendingAccount).toBe('DEVELOPER');
    expect(String(config.From)).toMatch(/<no-reply@[^>]+>/);
    expect(String(config.From)).not.toContain('dev.');
    expect(config.ConfigurationSet).toBe('truffe-pet-health-prod-default');
    expect(result.stacks.auth.sendsWithSes).toBe(true);
  });

  it('[PFR-016] [NFR-009] uses https callback/logout URLs of the app.<domain> host and no localhost', () => {
    const props = clientProps(template);
    expect(props.CallbackURLs).toEqual([`https://app.${TEST_DOMAIN.name}/auth/callback`]);
    expect(props.LogoutURLs).toEqual([`https://app.${TEST_DOMAIN.name}/`]);
  });

  it('[PFR-016] protects the prod pool: deletion protection ACTIVE and RETAIN', () => {
    const pool = userPool(template);
    expect((pool.Properties as Json).DeletionProtection).toBe('ACTIVE');
    expect(pool.DeletionPolicy).toBe('Retain');
  });
});

describe('Auth stack, invariants across modes', () => {
  it('[PFR-016] creates exactly the three groups admin, support and rules-editor', () => {
    const groups = synth({ env: 'dev' })
      .template('Auth')
      .findResources('AWS::Cognito::UserPoolGroup');
    const names = Object.values(groups)
      .map((g) => (g.Properties as Json).GroupName)
      .sort();
    expect(names).toEqual(['admin', 'rules-editor', 'support']);
  });

  it('[PFR-016] [NFR-009] never enables implicit or client-credentials OAuth flows, and has no client secret', () => {
    for (const template of [
      synth({ env: 'dev' }).template('Auth'),
      synth({ env: 'prod', allowNoDomain: true }).template('Auth'),
    ]) {
      const props = clientProps(template);
      expect(props.AllowedOAuthFlows).not.toContain('implicit');
      expect(props.AllowedOAuthFlows).not.toContain('client_credentials');
      expect(props.GenerateSecret).toBe(false);
      expect(props.ExplicitAuthFlows).not.toContain('ALLOW_USER_PASSWORD_AUTH');
      expect(props.ExplicitAuthFlows).not.toContain('ALLOW_ADMIN_USER_PASSWORD_AUTH');
    }
  });
});

describe('clientUrls', () => {
  it('[PFR-016] adds localhost in dev only', () => {
    expect(clientUrls({ envName: 'prod' }, 'https://app.example.org')).toEqual({
      callbackUrls: ['https://app.example.org/auth/callback'],
      logoutUrls: ['https://app.example.org/'],
    });
    expect(clientUrls({ envName: 'dev' }, 'https://dev.example.org').callbackUrls).toEqual([
      'https://dev.example.org/auth/callback',
      'http://localhost:5173/auth/callback',
    ]);
  });
});
