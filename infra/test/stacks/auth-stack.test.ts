// Auth stack assertions (T049): PFR-016 user pool settings, groups, web client, callback/logout
// URLs per env, email per mode, prod protection, outputs. [PLT-04] [PLT-09] [PFR-016] [NFR-009]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { TRIGGER_NAMES } from '../../lib/constructs/identity-triggers.ts';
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

function clientsByName(template: Template): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const r of Object.values(template.findResources('AWS::Cognito::UserPoolClient'))) {
    const props = r.Properties as Json;
    out[String(props.ClientName).replace(/^truffe-pet-health-(dev|prod)-/, '')] = props;
  }
  return out;
}

/** The public web client (name ends with -web). */
function clientProps(template: Template): Json {
  return clientsByName(template).web!;
}

function serverClientProps(template: Template): Json {
  return clientsByName(template).server!;
}

/** Provider functions created by CDK in the Auth stack (none today). */
function customResourceFunctions(template: Template): number {
  return Object.values(template.findResources('AWS::Lambda::Function')).filter(
    (r) => !JSON.stringify((r.Properties as Json).FunctionName ?? '').includes('-cognito-'),
  ).length;
}

function outputValue(template: Template, id: string): unknown {
  const outputs = template.findOutputs(id);
  const keys = Object.keys(outputs);
  expect(keys).toHaveLength(1);
  return (outputs[keys[0]!] as { Value: unknown }).Value;
}

/** Shared PFR-016 assertions, run for every env and mode. */
function commonSuite(template: Template, env: Env): void {
  it('[PFR-016] [NFR-009] names the pool truffe-pet-health-<env>-users on the Essentials plan (001 D1, T082)', () => {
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

  it('[PFR-016] has no advanced security add-on and no SMS configuration', () => {
    const props = userPoolProps(template);
    expect(props.UserPoolAddOns).toBeUndefined();
    expect(props.SmsConfiguration).toBeUndefined();
    expect(props.DeviceConfiguration).toBeUndefined();
  });

  it('[FR-003] [FR-008] [FR-009] [NFR-009] attaches the 6 identity triggers (pre-token V2) on the Essentials pool', () => {
    const config = userPoolProps(template).LambdaConfig as Record<string, unknown>;
    expect(Object.keys(config).sort()).toEqual([
      'CustomMessage',
      'PostAuthentication',
      'PostConfirmation',
      'PreAuthentication',
      'PreSignUp',
      'PreTokenGenerationConfig',
    ]);
    const preToken = config.PreTokenGenerationConfig as Record<string, unknown>;
    expect(preToken.LambdaVersion).toBe('V2_0');
    expect(text(preToken.LambdaArn)).toContain('Fnpretoken');
    const fnArns = Object.values(config).map((v) => text(v));
    for (const name of TRIGGER_NAMES) {
      expect(fnArns.some((a) => a.includes(`Fn${name.replace(/-/g, '')}`))).toBe(true);
    }
    template.resourceCountIs('AWS::Lambda::Function', 6 + customResourceFunctions(template));
    for (const name of TRIGGER_NAMES) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `truffe-pet-health-${env}-cognito-${name}`,
        MemorySize: name === 'pre-token' ? 256 : 512,
        Timeout: 5,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
      });
      template.hasResourceProperties('AWS::Logs::LogGroup', {
        LogGroupName: `/aws/lambda/truffe-pet-health-${env}-cognito-${name}`,
        RetentionInDays: 30,
      });
    }
  });

  it('[FR-003] lets only cognito-idp.amazonaws.com invoke each trigger, from the pool ARN', () => {
    const perms = Object.values(template.findResources('AWS::Lambda::Permission')).filter(
      (r) => (r.Properties as Json).Principal === 'cognito-idp.amazonaws.com',
    );
    expect(perms).toHaveLength(6);
    for (const perm of perms) {
      const p = perm.Properties as Json;
      expect(p.Action).toBe('lambda:InvokeFunction');
      expect(text(p.SourceArn)).toContain('UserPool');
    }
  });

  it('[NFR-013] gives every trigger role the permissions boundary', () => {
    const roles = Object.values(template.findResources('AWS::IAM::Role'));
    expect(roles.length).toBeGreaterThanOrEqual(6);
    for (const role of roles) expect((role.Properties as Json).PermissionsBoundary).toBeDefined();
  });

  it('[FR-003] [D7] grants AdminUserGlobalSignOut to post-confirmation by a separate policy on the pool ARN only', () => {
    const policies = Object.entries(template.findResources('AWS::IAM::Policy')).filter(([, r]) =>
      text(r).includes('cognito-idp:AdminUserGlobalSignOut'),
    );
    expect(policies).toHaveLength(1);
    const [logicalId, policy] = policies[0]!;
    expect(logicalId).toContain('PostConfirmationPoolPolicy');
    expect(text((policy.Properties as Json).Roles)).toContain('Fnpostconfirmation');
    const statements = ((policy.Properties as Json).PolicyDocument as { Statement: Json[] })
      .Statement;
    expect(statements).toHaveLength(1);
    expect(text(statements[0]!.Resource)).toContain('Arn');
    expect(text(statements[0]!.Resource)).not.toContain('*');
    // No other policy may grant a Cognito admin action to a trigger.
    for (const [id, r] of Object.entries(template.findResources('AWS::IAM::Policy'))) {
      if (id !== logicalId) expect(text(r)).not.toContain('cognito-idp:');
    }
  });

  it('[FR-003] [NFR-015] passes tables and SSM parameter names to the triggers, with no secret', () => {
    const fns = Object.values(template.findResources('AWS::Lambda::Function')).filter((r) =>
      JSON.stringify((r.Properties as Json).FunctionName ?? '').includes('-cognito-'),
    );
    expect(fns).toHaveLength(6);
    for (const fn of fns) {
      const vars = (((fn.Properties as Json).Environment as Json).Variables ?? {}) as Json;
      if (String((fn.Properties as Json).FunctionName).endsWith('pre-token')) {
        expect(vars.SERVER_CLIENT_ID_PARAM).toBe(`/truffe-pet-health/${env}/auth/server-client-id`);
        expect(vars.MAIN_TABLE_NAME).toBeUndefined();
      } else {
        expect(vars.MAIN_TABLE_NAME).toBeDefined();
        if (String((fn.Properties as Json).FunctionName).endsWith('post-auth')) {
          expect(vars.SERVER_CLIENT_ID_PARAM).toBe(
            `/truffe-pet-health/${env}/auth/server-client-id`,
          );
          expect(text(template.findResources('AWS::IAM::Policy'))).toContain(
            'parameter/truffe-pet-health/' + env + '/auth/server-client-id',
          );
        } else {
          expect(vars.SERVER_CLIENT_ID_PARAM).toBeUndefined();
        }
      }
      expect(vars.USER_POOL_ID).toBeUndefined();
    }
    const pc = fns.find((r) =>
      String((r.Properties as Json).FunctionName).endsWith('post-confirmation'),
    )!;
    const vars = ((pc.Properties as Json).Environment as { Variables: Json }).Variables;
    expect(vars.AUDIT_TABLE_NAME).toBeDefined();
    expect(vars.MESSAGING_FROM_EMAIL_PARAM).toBe(`/truffe-pet-health/${env}/messaging/from-email`);
    expect(vars.MESSAGING_CONFIGURATION_SET_PARAM).toBe(
      `/truffe-pet-health/${env}/messaging/configuration-set-name`,
    );
  });

  it('[FR-013] [NFR-015] stores the server client id in a String SSM parameter (no KMS), read by pre-token only', () => {
    const name = `/truffe-pet-health/${env}/auth/server-client-id`;
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: name,
      Type: 'String',
      Value: { Ref: Match.stringLikeRegexp('ServerClient') },
    });
    const server = outputValue(template, 'ServerClientId') as { Ref: string };
    const param = Object.values(template.findResources('AWS::SSM::Parameter')).find(
      (r) => (r.Properties as Json).Name === name,
    )!;
    expect(((param.Properties as Json).Value as { Ref: string }).Ref).toBe(server.Ref);
    const readers = Object.values(template.findResources('AWS::IAM::Policy')).filter((r) =>
      text(r).includes('auth/server-client-id'),
    );
    // pre-token and post-auth (skips activity/audit for the server client) only.
    expect(readers).toHaveLength(2);
    const preToken = readers.find((r) => text(r).includes('Fnpretoken'))!;
    expect(readers.some((r) => text(r).includes('Fnpostauth'))).toBe(true);
    expect(text(preToken.Properties)).toContain('ssm:GetParameter');
    expect(text(preToken.Properties)).not.toContain('dynamodb');
  });

  it('[FR-003] [T082] post-confirmation has GetItem/PutItem but no TransactWriteItems (not an IAM action)', () => {
    const all = JSON.stringify(template.toJSON());
    expect(all).not.toContain('TransactWriteItems');
    const pc = Object.entries(template.findResources('AWS::IAM::Policy')).filter(([id]) =>
      id.includes('Fnpostconfirmation'),
    );
    expect(pc.length).toBeGreaterThan(0);
    expect(pc.map(([, r]) => text(r)).join(' ')).toContain('dynamodb:GetItem');
  });

  it('[NFR-031] no Cognito add-on or threat protection (extra cost): Essentials only', () => {
    const props = userPoolProps(template);
    expect(props.UserPoolTier).toBe('ESSENTIALS');
    expect(props.UserPoolAddOns).toBeUndefined();
    template.resourceCountIs('AWS::Cognito::UserPoolRiskConfigurationAttachment', 0);
  });

  it('[NFR-009] [NFR-015] has a server client with ADMIN_USER_PASSWORD_AUTH only, no secret, no OAuth', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 2);
    const props = serverClientProps(template);
    expect(props.ClientName).toBe(`truffe-pet-health-${env}-server`);
    expect(props.GenerateSecret).toBe(false);
    expect([...(props.ExplicitAuthFlows as string[])].sort()).toEqual([
      'ALLOW_ADMIN_USER_PASSWORD_AUTH',
      'ALLOW_REFRESH_TOKEN_AUTH',
    ]);
    expect(props.PreventUserExistenceErrors).toBe('ENABLED');
    expect(props.EnableTokenRevocation).toBe(true);
    expect(props.AccessTokenValidity).toBe(5);
    expect(props.IdTokenValidity).toBe(5);
    expect(props.RefreshTokenValidity).toBe(60);
    expect(props.TokenValidityUnits).toEqual({
      AccessToken: 'minutes',
      IdToken: 'minutes',
      RefreshToken: 'minutes',
    });
    expect(props.AllowedOAuthFlowsUserPoolClient).not.toBe(true);
    expect(props.AllowedOAuthFlows).toBeUndefined();
    expect(props.CallbackURLs).toBeUndefined();
  });

  it('[NFR-009] [FR-003] ASVS F-1: write set is the required email plus locale (Cognito rule), never email_verified; read set is minimal', () => {
    for (const r of Object.values(template.findResources('AWS::Cognito::UserPoolClient'))) {
      const props = r.Properties as Record<string, string[]>;
      // Cognito rejects a client that cannot write a required attribute; self-service writes are blocked by the
      // pre-token V2 scope-down instead (F-2).
      expect([...(props.WriteAttributes ?? [])].sort()).toEqual(['email', 'locale']);
      expect(props.WriteAttributes).not.toContain('email_verified');
      expect([...(props.ReadAttributes ?? [])].sort()).toEqual([
        'email',
        'email_verified',
        'locale',
      ]);
    }
  });

  it('[PLT-04] outputs ServerClientId (not UserPoolClientId, which stays the web client)', () => {
    const server = outputValue(template, 'ServerClientId') as { Ref: string };
    const web = outputValue(template, 'UserPoolClientId') as { Ref: string };
    expect(server.Ref).not.toBe(web.Ref);
  });

  it('[FR-001] keeps the 000 schema and username configuration (no pool replacement)', () => {
    const props = userPoolProps(template);
    expect(props.UsernameAttributes).toEqual(['email']);
    expect(props.UsernameConfiguration).toEqual({ CaseSensitive: false });
    expect(props.Schema).toEqual([
      {
        Name: 'email',
        Required: true,
        Mutable: true,
      },
    ]);
    expect(props.UserPoolName).toBe(`truffe-pet-health-${env}-users`);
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

  it('[PFR-016] [NFR-009] has a public web client without secret', () => {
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
    const webLogicalId = Object.entries(
      template.findResources('AWS::Cognito::UserPoolClient'),
    ).find(([, r]) => String((r.Properties as Json).ClientName).endsWith('-web'))![0];
    expect(clientId.Ref).toBe(webLogicalId);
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

describe('Auth stack, 001 wiring (plan D7, D8)', () => {
  it('[NFR-009] depends on Data and no stack Data depends on references Auth (no cycle)', () => {
    const { stacks, template } = synth({ env: 'dev' });
    expect(stacks.auth.dependencies).toContain(stacks.data);
    expect(stacks.data.dependencies).not.toContain(stacks.auth);
    expect(JSON.stringify(template('Data'))).not.toContain('TruffePetHealth-Dev-Auth');
  });

  it('[FR-003] keeps the pool schema to the email standard attribute only', () => {
    const props = userPoolProps(synth({ env: 'dev' }).template('Auth'));
    expect(props.Schema).toEqual([{ Name: 'email', Required: true, Mutable: true }]);
  });

  it('[FR-003] grants ses:SendEmail to post-confirmation only, scoped to identity and configuration set (domain mode)', () => {
    const template = synth({ env: 'dev', domain: true }).template('Auth');
    const withSes = Object.entries(template.findResources('AWS::IAM::Policy')).filter(([, r]) =>
      text(r).includes('ses:SendEmail'),
    );
    expect(withSes).toHaveLength(1);
    expect(withSes[0]![0]).toContain('postconfirmation');
    expect(text(withSes[0]![1])).toContain('configuration-set/truffe-pet-health-dev-default');
    expect(text(withSes[0]![1])).not.toMatch(/"ses:SendEmail"[^]*"Resource":"\*"/);
  });
});
