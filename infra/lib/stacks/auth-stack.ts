// Auth stack: Cognito user pool, groups, web client (T049). Depends on Messaging and Web (plan D7).
// [PLT-04] [PLT-09] [PFR-016] [NFR-009]
//
// User pool skeleton of PFR-016 / architecture §6.1 / ADR-0010. 000 sets the pool settings only;
// the triggers (pre sign-up, pre/post auth, post confirmation, custom message) come with 001.
// - Email: `withSES` from `no-reply@<mailDomain>` with the env's configuration set in domain mode
//   (ADR-0014 §4), `COGNITO_DEFAULT` otherwise (ADR-0014 §6), even when `fallbackFromEmail` is set
//   (that identity is for the app emails, not Cognito).
// - Callback/logout URLs: `<web origin>/auth/callback` and `<web origin>/`. The web origin comes
//   from the Web stack: a literal `https://<webHost>` in domain mode, the CloudFront domain (weak
//   cross-stack reference) in fallback mode. `http://localhost:5173` is added in dev only.
// - OAuth code + PKCE: the client is public (no secret) with the code grant only (no implicit, no
//   client credentials). Cognito has no 'require PKCE' switch: a public client cannot redeem a code
//   without the PKCE verifier it started with. Not used by the MVP UI (SRP), kept for a later
//   managed or social login (ADR-0010).
import { CfnOutput, Duration } from 'aws-cdk-lib';
import {
  AccountRecovery,
  ClientAttributes,
  FeaturePlan,
  Mfa,
  OAuthScope,
  UserPool,
  type UserPoolClient,
  UserPoolClientIdentityProvider,
  UserPoolEmail,
  type UserPoolGroup,
  VerificationEmailStyle,
} from 'aws-cdk-lib/aws-cognito';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { resourceName, ssmPath } from '../naming.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';
import { IdentityTriggers } from '../constructs/identity-triggers.ts';
import type { DataStack } from './data-stack.ts';
import type { MessagingStack } from './messaging-stack.ts';
import type { WebStack } from './web-stack.ts';

export interface AuthStackProps extends AppStackProps {
  /** Tables of the identity triggers (001 plan D8: Auth depends on Data, never the reverse). */
  readonly data: DataStack;
  /** SES identity and configuration set for `UserPoolEmail.withSES` (domain mode). */
  readonly messaging: MessagingStack;
  /** For the callback/logout URLs (plan D7). */
  readonly web: WebStack;
}

/** Cognito groups of the roles matrix (architecture §6.1); a user can be in several. */
export const USER_GROUPS = ['admin', 'support', 'rules-editor'] as const;
export type UserGroup = (typeof USER_GROUPS)[number];

const GROUP_DESCRIPTIONS: Readonly<Record<UserGroup, string>> = {
  admin: 'Back-office administrators (TOTP MFA enforced by the API, FR-014).',
  support: 'Support staff (TOTP MFA enforced by the API, FR-014).',
  'rules-editor': 'Editors of the travel rules packs (TOTP MFA enforced by the API, FR-014).',
};

/** Vite dev server origin, allowed as callback/logout origin in dev only (PFR-016). */
export const LOCAL_DEV_ORIGIN = 'http://localhost:5173';
/** Path of the OAuth callback in the web app. */
export const CALLBACK_PATH = '/auth/callback';

export const PASSWORD_MIN_LENGTH = 12;
export const TOKEN_VALIDITY = {
  access: Duration.minutes(60),
  id: Duration.minutes(60),
  refresh: Duration.days(30),
} as const;

/**
 * Attributes an app client may read/write (ASVS F-1). Cognito requires every app client to have write
 * access to the pool's required attributes ("Invalid write attributes specified while creating a client"),
 * so `email` must stay writable. Self-service UpdateUserAttributes is still impossible: the pre-token V2
 * trigger removes `aws.cognito.signin.user.admin` from every access token except the server client's (F-2,
 * ADR-0010 amendment 2), and the server client's tokens are revoked right after use. `email_verified` is
 * never writable; nothing trusts `locale` for security (PROFILE.language wins).
 */
export const CLIENT_READ_ATTRIBUTES = new ClientAttributes().withStandardAttributes({
  email: true,
  emailVerified: true,
  locale: true,
});
export const CLIENT_WRITE_ATTRIBUTES = new ClientAttributes().withStandardAttributes({
  email: true,
  locale: true,
});

/** Callback and logout URLs of the web client for a web origin (no trailing slash). */
export function clientUrls(
  config: Pick<ResolvedConfig, 'envName'>,
  webOrigin: string,
): { readonly callbackUrls: string[]; readonly logoutUrls: string[] } {
  const origins = config.envName === 'dev' ? [webOrigin, LOCAL_DEV_ORIGIN] : [webOrigin];
  return {
    callbackUrls: origins.map((origin) => `${origin}${CALLBACK_PATH}`),
    logoutUrls: origins.map((origin) => `${origin}/`),
  };
}

/** `TruffePetHealth-<Env>-Auth`: user pool `truffe-pet-health-<env>-users`, groups, web client. */
export class AuthStack extends AppStack {
  public readonly data: DataStack;
  public readonly messaging: MessagingStack;
  public readonly web: WebStack;
  public readonly userPool: UserPool;
  /** Public client `truffe-pet-health-<env>-web` (JWT authorizer audience, PFR-013). */
  public readonly webClient: UserPoolClient;
  /** Server-side client `truffe-pet-health-<env>-server` (api-identity only, never in config.json). */
  public readonly serverClient: UserPoolClient;
  /** SSM parameter holding the server client id (read by the pre-token trigger). */
  public readonly serverClientIdParameter: StringParameter;
  /** The six Cognito triggers (001). */
  public readonly triggers: IdentityTriggers;
  public readonly groups: Readonly<Record<UserGroup, UserPoolGroup>>;
  /** True when Cognito sends through SES (domain mode). */
  public readonly sendsWithSes: boolean;

  public constructor(scope: Construct, id: string, props: AuthStackProps) {
    super(scope, id, props);
    this.data = props.data;
    this.messaging = props.messaging;
    this.web = props.web;
    const { config } = this;

    const email = this.emailSettings(config);
    this.sendsWithSes = email !== undefined;

    // --- User pool (PFR-016, architecture §6.1) -------------------------------------------
    this.userPool = new UserPool(this, 'UserPool', {
      userPoolName: resourceName(config, 'users'),
      // Essentials (001 plan D1, amendment 2): the pre-token V2 trigger needs it; in-place, no
      // replacement. No threat protection / advanced security add-on (extra cost).
      featurePlan: FeaturePlan.ESSENTIALS,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      standardAttributes: { email: { required: true, mutable: true } },
      selfSignUpEnabled: true,
      autoVerify: { email: true },
      userVerification: { emailStyle: VerificationEmailStyle.CODE },
      keepOriginal: { email: true },
      passwordPolicy: {
        minLength: PASSWORD_MIN_LENGTH,
        requireDigits: true,
        requireLowercase: false,
        requireUppercase: false,
        requireSymbols: false,
      },
      mfa: Mfa.OPTIONAL,
      mfaSecondFactor: { sms: false, otp: true, email: false },
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      email: email ?? UserPoolEmail.withCognito(),
      deletionProtection: config.deletionProtection,
      removalPolicy: config.removalPolicy,
    });

    // --- Groups -------------------------------------------------------------------------------
    const groups = {} as Record<UserGroup, UserPoolGroup>;
    for (const name of USER_GROUPS) {
      groups[name] = this.userPool.addGroup(`Group-${name}`, {
        groupName: name,
        description: GROUP_DESCRIPTIONS[name],
      });
    }
    this.groups = groups;

    // --- Web client (public) -----------------------------------------------------------------
    const { callbackUrls, logoutUrls } = clientUrls(config, props.web.webOrigin);
    this.webClient = this.userPool.addClient('WebClient', {
      userPoolClientName: resourceName(config, 'web'),
      generateSecret: false,
      // ALLOW_USER_SRP_AUTH + ALLOW_REFRESH_TOKEN_AUTH (CDK adds the refresh flow).
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
      accessTokenValidity: TOKEN_VALIDITY.access,
      idTokenValidity: TOKEN_VALIDITY.id,
      refreshTokenValidity: TOKEN_VALIDITY.refresh,
      enableTokenRevocation: true,
      readAttributes: CLIENT_READ_ATTRIBUTES,
      writeAttributes: CLIENT_WRITE_ATTRIBUTES,
      supportedIdentityProviders: [UserPoolClientIdentityProvider.COGNITO],
      oAuth: {
        flows: { authorizationCodeGrant: true, implicitCodeGrant: false, clientCredentials: false },
        scopes: [OAuthScope.OPENID, OAuthScope.EMAIL, OAuthScope.PROFILE],
        callbackUrls,
        logoutUrls,
      },
    });

    // --- Server client (001 plan D1): ADMIN_USER_PASSWORD_AUTH only, no secret, no OAuth -------
    // CDK always adds ALLOW_REFRESH_TOKEN_AUTH. Not exported to config.json (ServerClientId output
    // is read by the Api stack and deploy tooling only).
    this.serverClient = this.userPool.addClient('ServerClient', {
      userPoolClientName: resourceName(config, 'server'),
      generateSecret: false,
      authFlows: { adminUserPassword: true },
      disableOAuth: true,
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.minutes(5),
      idTokenValidity: Duration.minutes(5),
      refreshTokenValidity: Duration.minutes(60),
      enableTokenRevocation: true,
      readAttributes: CLIENT_READ_ATTRIBUTES,
      writeAttributes: CLIENT_WRITE_ATTRIBUTES,
    });

    // --- Triggers (001 plan D7): pool -> functions only, see identity-triggers.ts --------------
    this.triggers = new IdentityTriggers(this, 'Triggers', {
      config,
      userPool: this.userPool,
      mainTable: props.data.tables.main,
      auditTable: props.data.tables.audit,
      sesIdentityArn: props.messaging.emailIdentity?.emailIdentityArn,
      configurationSetName: props.messaging.configurationSetName,
    });

    // --- Server client id for the pre-token trigger (T082) -------------------------------------
    // The trigger reads it by name at runtime (SSM): pool -> function, so the function cannot hold the
    // client id itself without a pool -> function -> client -> pool cycle. Plain String, no KMS.
    this.serverClientIdParameter = new StringParameter(this, 'ServerClientIdParameter', {
      parameterName: ssmPath(config, 'auth', 'server-client-id'),
      stringValue: this.serverClient.userPoolClientId,
      description: 'Server app client id read by the pre-token-generation trigger (scope-down).',
    });

    // --- Outputs (runtime config of apps/web, Api stack) --------------------------------------
    new CfnOutput(this, 'UserPoolId', {
      description: 'Cognito user pool id (web runtime config cognito.userPoolId).',
      value: this.userPool.userPoolId,
    });
    new CfnOutput(this, 'UserPoolClientId', {
      description: 'Public web client id (web runtime config, JWT authorizer audience).',
      value: this.webClient.userPoolClientId,
    });
    new CfnOutput(this, 'ServerClientId', {
      description: 'Server app client id (api-identity only, not in the web runtime config).',
      value: this.serverClient.userPoolClientId,
    });
    new CfnOutput(this, 'UserPoolArn', {
      description: 'Cognito user pool ARN.',
      value: this.userPool.userPoolArn,
    });
  }

  /** `withSES` in domain mode (ADR-0014 §4); undefined means `COGNITO_DEFAULT`. */
  private emailSettings(config: ResolvedConfig): UserPoolEmail | undefined {
    if (!config.domainMode) return undefined;
    const sender = this.messaging.sender;
    if (sender?.verifiedDomain === undefined) {
      throw new Error(
        'Domain mode needs the Messaging domain identity for Cognito withSES (ADR-0014 §4).',
      );
    }
    return UserPoolEmail.withSES({
      fromEmail: sender.fromEmail,
      fromName: sender.fromName,
      sesRegion: config.region,
      sesVerifiedDomain: sender.verifiedDomain,
      configurationSetName: this.messaging.configurationSetName,
    });
  }
}
