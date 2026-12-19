// Identity triggers construct (T041, plan D1, D7, D8): the five Cognito Lambda triggers of 001 and
// their least-privilege grants. [FR-003] [FR-008] [FR-009] [FR-011] [FR-013] [NFR-009] [NFR-015]
//
// - Functions `truffe-pet-health-<env>-cognito-{pre-signup,pre-auth,post-auth,post-confirmation,
//   custom-message}`: `AppFunction`, 512 MB / 5 s, arm64, explicit 30-day log group.
// - Grants only through `Table.grant` / `grantPrincipal`-style calls plus explicit ARNs (SSM, SES).
// - Cycle avoidance (plan D7): `UserPool.addTrigger` makes pool -> function. Nothing a function
//   depends on references the pool: the post-confirmation `AdminUserGlobalSignOut` permission is a
//   separate `iam.Policy` (policy -> pool), attached to the role but not a dependency of the function.
//   Triggers read the pool id from the event, never from an env var.
import { Duration, Stack } from 'aws-cdk-lib';
import { type Table } from 'aws-cdk-lib/aws-dynamodb';
import { Effect, Policy, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { type UserPool, UserPoolOperation } from 'aws-cdk-lib/aws-cognito';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { ssmPath } from '../naming.ts';
import { AppFunction } from './app-function.ts';

export const TRIGGER_NAMES = [
  'pre-signup',
  'pre-auth',
  'post-auth',
  'post-confirmation',
  'custom-message',
] as const;
export type TriggerName = (typeof TRIGGER_NAMES)[number];

export const TRIGGER_MEMORY_MB = 512;
export const TRIGGER_TIMEOUT = Duration.seconds(5);

const OPERATIONS: Readonly<Record<TriggerName, UserPoolOperation>> = {
  'pre-signup': UserPoolOperation.PRE_SIGN_UP,
  'pre-auth': UserPoolOperation.PRE_AUTHENTICATION,
  'post-auth': UserPoolOperation.POST_AUTHENTICATION,
  'post-confirmation': UserPoolOperation.POST_CONFIRMATION,
  'custom-message': UserPoolOperation.CUSTOM_MESSAGE,
};

/** Dynamo actions per trigger on the main table (plan.md Lambda table + .tmp/001-infra-needs.md). */
export const MAIN_TABLE_ACTIONS: Readonly<Record<TriggerName, readonly string[]>> = {
  'pre-signup': ['dynamodb:GetItem'],
  'pre-auth': ['dynamodb:UpdateItem'],
  'post-auth': ['dynamodb:UpdateItem', 'dynamodb:DeleteItem'],
  'post-confirmation': [
    'dynamodb:GetItem',
    'dynamodb:PutItem',
    'dynamodb:UpdateItem',
    'dynamodb:DeleteItem',
    'dynamodb:TransactWriteItems',
  ],
  'custom-message': ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
};
/** Triggers that write audit events. */
const AUDIT_WRITERS: readonly TriggerName[] = ['pre-auth', 'post-auth', 'post-confirmation'];
/** Triggers that compute the email HMAC (SSM SecureString `api/email-hmac-key`). */
const HMAC_USERS: readonly TriggerName[] = TRIGGER_NAMES;
/** Triggers that send security emails (SES). */
const MAILERS: readonly TriggerName[] = ['post-confirmation'];

export interface IdentityTriggersProps {
  readonly config: ResolvedConfig;
  readonly userPool: UserPool;
  readonly mainTable: Table;
  readonly auditTable: Table;
  /** SES identity ARN (undefined: no identity in this mode, no `ses:SendEmail` grant). */
  readonly sesIdentityArn: string | undefined;
  /** SES configuration set name. */
  readonly configurationSetName: string;
}

export class IdentityTriggers extends Construct {
  public readonly functions: Readonly<Record<TriggerName, AppFunction>>;
  /** Separate policy of post-confirmation (D7). */
  public readonly postConfirmationPoolPolicy: Policy;

  public constructor(scope: Construct, id: string, props: IdentityTriggersProps) {
    super(scope, id);
    const { config, userPool, mainTable, auditTable } = props;
    const stack = Stack.of(this);

    const hmacKeyArn = stack.formatArn({
      service: 'ssm',
      resource: 'parameter',
      resourceName: ssmPath(config, 'api', 'email-hmac-key').slice(1),
    });
    const fromEmailParam = ssmPath(config, 'messaging', 'from-email');
    const configSetParam = ssmPath(config, 'messaging', 'configuration-set-name');
    const messagingArns = [fromEmailParam, configSetParam].map((name) =>
      stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: name.slice(1) }),
    );
    const allowList = (config.emailAllowList ?? []).join(',');

    const functions = {} as Record<TriggerName, AppFunction>;
    for (const name of TRIGGER_NAMES) {
      const mailer = MAILERS.includes(name);
      const app = new AppFunction(this, `Fn-${name}`, {
        config,
        name: `cognito-${name}`,
        metricsContext: 'Identity',
        entry: `services/api/src/identity/triggers/${name}.ts`,
        memorySize: TRIGGER_MEMORY_MB,
        timeout: TRIGGER_TIMEOUT,
        description: `Cognito ${name} trigger (identity, 001).`,
        environment: {
          MAIN_TABLE_NAME: mainTable.tableName,
          ...(AUDIT_WRITERS.includes(name) && { AUDIT_TABLE_NAME: auditTable.tableName }),
          ...(mailer && {
            MESSAGING_FROM_EMAIL_PARAM: fromEmailParam,
            MESSAGING_CONFIGURATION_SET_PARAM: configSetParam,
            ...(allowList !== '' && { EMAIL_ALLOW_LIST: allowList }),
          }),
        },
      });
      functions[name] = app;
      const fn = app.fn;

      mainTable.grant(fn, ...MAIN_TABLE_ACTIONS[name]);
      if (AUDIT_WRITERS.includes(name)) auditTable.grant(fn, 'dynamodb:PutItem');
      if (HMAC_USERS.includes(name)) {
        fn.addToRolePolicy(
          new PolicyStatement({
            effect: Effect.ALLOW,
            actions: ['ssm:GetParameter'],
            resources: [hmacKeyArn],
          }),
        );
      }
      if (mailer) {
        fn.addToRolePolicy(
          new PolicyStatement({
            effect: Effect.ALLOW,
            actions: ['ssm:GetParameters'],
            resources: messagingArns,
          }),
        );
        if (props.sesIdentityArn !== undefined) {
          fn.addToRolePolicy(
            new PolicyStatement({
              effect: Effect.ALLOW,
              actions: ['ses:SendEmail'],
              resources: [
                props.sesIdentityArn,
                stack.formatArn({
                  service: 'ses',
                  resource: 'configuration-set',
                  resourceName: props.configurationSetName,
                }),
              ],
            }),
          );
        }
      }
    }
    this.functions = functions;

    // Cognito invokes the functions: `addTrigger` also adds the lambda:InvokeFunction permission for
    // cognito-idp.amazonaws.com with the pool ARN as source.
    for (const name of TRIGGER_NAMES) {
      userPool.addTrigger(OPERATIONS[name], functions[name].fn);
    }

    // D7: separate policy, so the role (and the function) never depend on the pool.
    this.postConfirmationPoolPolicy = new Policy(this, 'PostConfirmationPoolPolicy', {
      statements: [
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ['cognito-idp:AdminUserGlobalSignOut'],
          resources: [userPool.userPoolArn],
        }),
      ],
    });
    this.postConfirmationPoolPolicy.attachToRole(functions['post-confirmation'].fn.role!);
  }
}
