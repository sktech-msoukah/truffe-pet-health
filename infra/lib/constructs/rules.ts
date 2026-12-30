// 009 rabies rules engine, infrastructure (T035): `api-rules` (9 routes), `rules-staleness-job` and the CD-1 schedule.
// [FR-168] [FR-205] [NFR-011] [NFR-013] [NFR-031]
//
// - `api-rules`: 512 MB / 10 s, 30-day log group (AppFunction), no reserved or provisioned concurrency (account limit 10).
//   8 admin routes on the JWT authorizer (the role is checked in code, 404 otherwise) and the public
//   `GET /v1/public/rules` with no authorizer and the `config.api.publicRulesThrottle` route throttle (set on the stage).
// - `rules-staleness-job`: 256 MB / 60 s, invoked once a day by ONE EventBridge Scheduler schedule (CD-1), own role
//   `truffe-pet-health-<env>-rules-staleness-schedule-role`. `rules.stalenessSchedule.enabled = false` creates neither
//   the schedule nor the role (the job and its grants stay, so it can still be invoked by hand).
// - Permissions only through exact `addToRolePolicy` statements (iam-precheck section 1 and 2): never `table.grant*Data`
//   (it adds `index/*`, `BatchWriteItem`, `ConditionCheckItem` and no LeadingKeys). The main table statements carry a
//   `dynamodb:LeadingKeys` allow-list and a `Null` guard, on the table ARN only (no index).
// - `TransactWriteItems` has no IAM action of its own: it is authorised by the per-item Put/Update/Delete actions.
//   No `ConditionCheckItem` (the code never uses a ConditionCheck entry), no `BatchGetItem`, no `Scan`.
// - No alarm, metric filter, state machine, queue, event source mapping, table or index (CD-2 OFF, owner cost rules).
import { Duration, Stack, TimeZone } from 'aws-cdk-lib';
import { HttpMethod, type HttpRoute } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Effect, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Schedule, ScheduleExpression, ScheduleGroup } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke as ScheduleLambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { JOBS_SCHEDULE_GROUP_NAME } from '../stacks/foundation-stack.ts';
import { resourceName, ssmPath } from '../naming.ts';
import type { ApiRoutes } from './api-routes.ts';
import { AppFunction } from './app-function.ts';

export const RULES_FUNCTION_NAME = 'api-rules';
export const RULES_JOB_FUNCTION_NAME = 'rules-staleness-job';
export const API_RULES_MEMORY_MB = 512;
export const API_RULES_TIMEOUT_SECONDS = 10;
export const RULES_JOB_MEMORY_MB = 256;
export const RULES_JOB_TIMEOUT_SECONDS = 60;
/** Cognito group of the rules editors the job notifies (the job default too). */
export const RULES_EDITOR_GROUP = 'rules-editor';

export const RULES_NAMES = {
  schedule: 'rules-staleness',
  scheduleRole: 'rules-staleness-schedule-role',
} as const;

/** Public route key (stage `RouteSettings` key and PUBLIC_ROUTES entry). */
export const PUBLIC_RULES_ROUTE_KEY = 'GET /v1/public/rules';

/** The 9 routes of `api-rules` (contracts/openapi.yaml of 009, services/api/src/rules/paths.ts). */
export const RULES_ROUTES: readonly { method: HttpMethod; path: string; public?: true }[] = [
  { method: HttpMethod.GET, path: '/v1/public/rules', public: true },
  { method: HttpMethod.GET, path: '/v1/admin/rules' },
  { method: HttpMethod.GET, path: '/v1/admin/rules/versions/{version}' },
  { method: HttpMethod.POST, path: '/v1/admin/rules/versions/{version}/verifications' },
  { method: HttpMethod.POST, path: '/v1/admin/rules/drafts' },
  { method: HttpMethod.PUT, path: '/v1/admin/rules/drafts/{version}' },
  { method: HttpMethod.DELETE, path: '/v1/admin/rules/drafts/{version}' },
  { method: HttpMethod.POST, path: '/v1/admin/rules/drafts/{version}/runs' },
  { method: HttpMethod.POST, path: '/v1/admin/rules/drafts/{version}/publish' },
];

/** Partitions `api-rules` reads and writes on the main table (rules items and rate-limit windows). */
export const RULES_API_LEADING_KEYS = ['RULES#*', 'RATE#*'] as const;
/** `api-rules` reads `USER#<sub>/PROFILE` (session guard, editor display names): by key only. */
export const RULES_API_USER_LEADING_KEYS = ['USER#*'] as const;
/** All item actions of `api-rules` on `RULES#*` and `RATE#*`: no Batch*, no ConditionCheckItem, no Scan. */
export const RULES_API_MAIN_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:Query',
] as const;
export const RULES_API_COGNITO_ACTIONS = [
  'cognito-idp:AdminGetUser',
  'cognito-idp:AdminListGroupsForUser',
] as const;

export const RULES_JOB_LEADING_KEYS = ['RULES#*'] as const;
export const RULES_JOB_NOTIFICATION_LEADING_KEYS = ['USER#*'] as const;
export const RULES_JOB_RULES_ACTIONS = ['dynamodb:GetItem', 'dynamodb:Query'] as const;
/** `writeNotification` is one TransactWriteItems: a Put (NOTIF) and an Update (COUNTERS) on `USER#<sub>`. */
export const RULES_JOB_NOTIFICATION_ACTIONS = ['dynamodb:PutItem', 'dynamodb:UpdateItem'] as const;
export const RULES_JOB_COGNITO_ACTIONS = ['cognito-idp:ListUsersInGroup'] as const;

/** Sids asserted by `infra/test/rules.test.ts`. */
export const RULES_API_SIDS = {
  main: 'RulesAndRateItems',
  user: 'UserProfileRead',
  audit: 'AuditAppend',
  cognito: 'StaffGuard',
  ssm: 'RateLimitKey',
} as const;
export const RULES_JOB_SIDS = {
  rules: 'RulesRead',
  notification: 'NotificationWrite',
  cognito: 'ListRulesEditors',
} as const;

export interface RulesProps {
  readonly config: ResolvedConfig;
  readonly routes: ApiRoutes;
  readonly mainTable: { readonly tableName: string; readonly tableArn: string };
  readonly auditTable: { readonly tableName: string; readonly tableArn: string };
  readonly userPool: { readonly userPoolId: string; readonly userPoolArn: string };
}

/** `api-rules`, `rules-staleness-job` and the optional CD-1 schedule (Api stack). */
export class Rules extends Construct {
  public readonly function: AppFunction;
  public readonly job: AppFunction;
  public readonly routes: readonly HttpRoute[];
  public readonly schedule: Schedule | undefined;
  public readonly scheduleRole: Role | undefined;

  public constructor(scope: Construct, id: string, props: RulesProps) {
    super(scope, id);
    const { config, mainTable, auditTable, userPool } = props;
    const stack = Stack.of(this);
    const ssmArn = (name: string): string =>
      stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: name.slice(1) });
    const leading = (keys: readonly string[]): Record<string, Record<string, unknown>> => ({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...keys] },
      Null: { 'dynamodb:LeadingKeys': 'false' },
    });
    const add = (
      fn: AppFunction,
      sid: string,
      actions: readonly string[],
      resources: string[],
      conditions?: Record<string, Record<string, unknown>>,
    ): void => {
      fn.fn.addToRolePolicy(
        new PolicyStatement({
          sid,
          effect: Effect.ALLOW,
          actions: [...actions],
          resources,
          ...(conditions && { conditions }),
        }),
      );
    };

    // --- api-rules ------------------------------------------------------------------------------
    this.function = new AppFunction(this, 'Function', {
      config,
      name: RULES_FUNCTION_NAME,
      metricsContext: 'Rules',
      entry: 'services/api/src/rules/handler.ts',
      memorySize: API_RULES_MEMORY_MB,
      timeout: Duration.seconds(API_RULES_TIMEOUT_SECONDS),
      description: 'Rules back office (8 routes) and the public rules page (009).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        AUDIT_TABLE_NAME: auditTable.tableName,
        USER_POOL_ID: userPool.userPoolId,
        RULES_PACK_ID: config.rules.packId,
      },
    });
    add(
      this.function,
      RULES_API_SIDS.main,
      RULES_API_MAIN_ACTIONS,
      [mainTable.tableArn],
      leading(RULES_API_LEADING_KEYS),
    );
    add(
      this.function,
      RULES_API_SIDS.user,
      ['dynamodb:GetItem'],
      [mainTable.tableArn],
      leading(RULES_API_USER_LEADING_KEYS),
    );
    // Append only (the audit item of every rules write, also inside the transactions).
    add(this.function, RULES_API_SIDS.audit, ['dynamodb:PutItem'], [auditTable.tableArn]);
    add(this.function, RULES_API_SIDS.cognito, RULES_API_COGNITO_ACTIONS, [userPool.userPoolArn]);
    // email-hmac-key: root of the rate-limit subject hash (`initRateLimitDeps`). No cursor key.
    add(
      this.function,
      RULES_API_SIDS.ssm,
      ['ssm:GetParameter'],
      [ssmArn(ssmPath(config, 'api', 'email-hmac-key'))],
    );

    const integration = new HttpLambdaIntegration('RulesIntegration', this.function.fn);
    this.routes = RULES_ROUTES.map(({ method, path, public: isPublic }) =>
      props.routes.addRoute({ method, path, integration, ...(isPublic && { public: true }) }),
    );

    // --- rules-staleness-job -----------------------------------------------------------------------
    this.job = new AppFunction(this, 'Job', {
      config,
      name: RULES_JOB_FUNCTION_NAME,
      metricsContext: 'Rules',
      entry: 'services/api/src/rules/staleness-job.ts',
      memorySize: RULES_JOB_MEMORY_MB,
      timeout: Duration.seconds(RULES_JOB_TIMEOUT_SECONDS),
      description:
        'Daily check of the rules due for re-verification; notifies the rules editors (009).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        USER_POOL_ID: userPool.userPoolId,
        RULES_EDITOR_GROUP,
        RULES_PACK_ID: config.rules.packId,
        // Dev only (the schema refuses `true` for prod): absent otherwise, never "false".
        ...(config.allowClockOverride && { ALLOW_CLOCK_OVERRIDE: 'true' }),
      },
    });
    // No `EventInvokeConfig`: the job is idempotent (dedupe keys), the default async retries are harmless and a
    // missed run is caught up by the next daily one.
    add(
      this.job,
      RULES_JOB_SIDS.rules,
      RULES_JOB_RULES_ACTIONS,
      [mainTable.tableArn],
      leading(RULES_JOB_LEADING_KEYS),
    );
    add(
      this.job,
      RULES_JOB_SIDS.notification,
      RULES_JOB_NOTIFICATION_ACTIONS,
      [mainTable.tableArn],
      leading(RULES_JOB_NOTIFICATION_LEADING_KEYS),
    );
    add(this.job, RULES_JOB_SIDS.cognito, RULES_JOB_COGNITO_ACTIONS, [userPool.userPoolArn]);

    // --- CD-1 schedule (flag), own role --------------------------------------------------------------
    const { stalenessSchedule } = config.rules;
    if (stalenessSchedule.enabled) {
      this.scheduleRole = new Role(this, 'ScheduleRole', {
        roleName: resourceName(config, RULES_NAMES.scheduleRole),
        assumedBy: new ServicePrincipal('scheduler.amazonaws.com', {
          // Confused-deputy guard: the SCHEDULE GROUP ARN, not a schedule ARN (AWS Scheduler docs).
          conditions: {
            StringEquals: {
              'aws:SourceAccount': config.account,
              'aws:SourceArn': stack.formatArn({
                service: 'scheduler',
                resource: 'schedule-group',
                resourceName: resourceName(config, JOBS_SCHEDULE_GROUP_NAME),
              }),
            },
          },
        }),
        description: 'EventBridge Scheduler role: invokes rules-staleness-job only.',
      });
      this.schedule = new Schedule(this, 'Schedule', {
        scheduleName: resourceName(config, RULES_NAMES.schedule),
        description: 'Daily rules staleness check (CD-1, FR-205).',
        scheduleGroup: ScheduleGroup.fromScheduleGroupName(
          this,
          'ScheduleGroup',
          resourceName(config, JOBS_SCHEDULE_GROUP_NAME),
        ),
        schedule: ScheduleExpression.expression(
          `cron(${stalenessSchedule.cron})`,
          TimeZone.of(stalenessSchedule.timeZone),
        ),
        target: new ScheduleLambdaInvoke(this.job.fn, {
          role: this.scheduleRole,
          retryAttempts: 2,
        }),
      });
    }
  }
}
