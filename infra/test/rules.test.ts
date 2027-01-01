// 009 rabies rules engine, infrastructure (T035): `api-rules` and its 9 routes, `rules-staleness-job`, the CD-1 schedule
// behind its flag, the exact role statements (iam-precheck section 1 to 3), the changes on `api-records` and
// `api-reminders`, the dashboard widget and the owner cost rules. Every grant a code path needs is asserted here.
// [FR-168] [FR-205] [NFR-011] [NFR-013] [NFR-031]
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { devConfig, prodConfig } from '../config/index.ts';
import { buildApp } from '../lib/app-builder.ts';
import {
  API_RULES_MEMORY_MB,
  API_RULES_TIMEOUT_SECONDS,
  PUBLIC_RULES_ROUTE_KEY,
  RULES_API_COGNITO_ACTIONS,
  RULES_API_LEADING_KEYS,
  RULES_API_MAIN_ACTIONS,
  RULES_API_SIDS,
  RULES_API_USER_LEADING_KEYS,
  RULES_EDITOR_GROUP,
  RULES_JOB_COGNITO_ACTIONS,
  RULES_JOB_LEADING_KEYS,
  RULES_JOB_MEMORY_MB,
  RULES_JOB_NOTIFICATION_ACTIONS,
  RULES_JOB_NOTIFICATION_LEADING_KEYS,
  RULES_JOB_RULES_ACTIONS,
  RULES_JOB_SIDS,
  RULES_JOB_TIMEOUT_SECONDS,
  RULES_ROUTES,
} from '../lib/constructs/rules.ts';
import { RECORDS_ROUTES } from '../lib/stacks/api-stack.ts';
import { synth, synthContext } from './helpers/synth.ts';

type Json = Record<string, unknown>;
interface Statement {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

const entries = (template: Template, type: string): [string, Json][] =>
  Object.entries(template.findResources(type) as Record<string, Json>);
const props = (r: Json): Json => r.Properties as Json;
const asArray = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
const actionsOf = (st: Statement): string[] => asArray(st.Action);

function flat(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(flat).join('');
  if (typeof value === 'object' && value !== null) {
    const obj = value as Json;
    if (obj.Ref === 'AWS::Partition') return 'aws';
    const join = obj['Fn::Join'];
    if (Array.isArray(join)) return (join[1] as unknown[]).map(flat).join(String(join[0]));
    return `<${Object.keys(obj)[0] ?? ''}>`;
  }
  return String(value);
}
const resourcesOf = (st: Statement): string[] => asArray(st.Resource).map(flat);

function functionNamed(template: Template, name: string): Json {
  const found = entries(template, 'AWS::Lambda::Function').filter(
    ([, r]) => props(r).FunctionName === name,
  );
  expect(found, name).toHaveLength(1);
  return props(found[0]![1]);
}
const roleIdOf = (fn: Json): string => (fn.Role as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0]!;
function statementsOf(template: Template, fn: Json): Statement[] {
  const roleId = roleIdOf(fn);
  return entries(template, 'AWS::IAM::Policy')
    .filter(([, p]) => JSON.stringify(props(p).Roles).includes(`"${roleId}"`))
    .flatMap(([, p]) => (props(p).PolicyDocument as { Statement: Statement[] }).Statement);
}
const env = (fn: Json): Record<string, string> =>
  (fn.Environment as { Variables?: Record<string, string> } | undefined)?.Variables ?? {};
const leadingCondition = (keys: readonly string[]): Json => ({
  'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...keys] },
  Null: { 'dynamodb:LeadingKeys': 'false' },
});

for (const mode of ['dev', 'prod'] as const) {
  const prefix = `truffe-pet-health-${mode}`;

  describe(`009 rules infrastructure, ${mode}`, () => {
    const result = synth({ env: mode, allowNoDomain: mode === 'prod' });
    const { config } = result;
    const api = result.template('Api');
    const rules = functionNamed(api, `${prefix}-api-rules`);
    const job = functionNamed(api, `${prefix}-rules-staleness-job`);
    const records = functionNamed(api, `${prefix}-api-records`);
    const reminders = functionNamed(api, `${prefix}-api-reminders`);
    const st = statementsOf(api, rules);
    const jobSt = statementsOf(api, job);
    const bySid = (list: Statement[], sid: string): Statement => {
      const found = list.filter((s) => s.Sid === sid);
      expect(found, sid).toHaveLength(1);
      return found[0]!;
    };

    // --- functions ------------------------------------------------------------------------------------
    it('[NFR-031] api-rules: 512 MB, 10 s, arm64, Node 22, active tracing, no concurrency setting, Powertools env', () => {
      expect(rules).toMatchObject({
        MemorySize: API_RULES_MEMORY_MB,
        Timeout: API_RULES_TIMEOUT_SECONDS,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
      });
      expect([API_RULES_MEMORY_MB, API_RULES_TIMEOUT_SECONDS]).toEqual([512, 10]);
      expect(rules.TracingConfig).toEqual({ Mode: 'Active' });
      expect(rules.ReservedConcurrentExecutions).toBeUndefined();
      expect(JSON.stringify(rules)).not.toContain('ProvisionedConcurrency');
      expect(env(rules).POWERTOOLS_SERVICE_NAME).toBe('api-rules');
    });

    it('[NFR-011] api-rules env: tables, user pool and pack id only; no clock override', () => {
      const e = env(rules);
      expect(Object.keys(e)).toEqual(
        expect.arrayContaining([
          'MAIN_TABLE_NAME',
          'AUDIT_TABLE_NAME',
          'USER_POOL_ID',
          'RULES_PACK_ID',
        ]),
      );
      expect(e.RULES_PACK_ID).toBe('eu-internal');
      expect(e.ALLOW_CLOCK_OVERRIDE).toBeUndefined();
    });

    it('[FR-205] rules-staleness-job: 256 MB, 60 s, arm64, env MAIN_TABLE_NAME, USER_POOL_ID, RULES_EDITOR_GROUP, RULES_PACK_ID, no concurrency', () => {
      expect(job).toMatchObject({
        MemorySize: RULES_JOB_MEMORY_MB,
        Timeout: RULES_JOB_TIMEOUT_SECONDS,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
      });
      expect([RULES_JOB_MEMORY_MB, RULES_JOB_TIMEOUT_SECONDS]).toEqual([256, 60]);
      expect(job.ReservedConcurrentExecutions).toBeUndefined();
      expect(JSON.stringify(job)).not.toContain('ProvisionedConcurrency');
      const e = env(job);
      expect(e).toMatchObject({ RULES_EDITOR_GROUP: 'rules-editor', RULES_PACK_ID: 'eu-internal' });
      expect(RULES_EDITOR_GROUP).toBe('rules-editor');
      expect(e.MAIN_TABLE_NAME).toBeDefined();
      expect(e.USER_POOL_ID).toBeDefined();
      expect(e.AUDIT_TABLE_NAME).toBeUndefined();
    });

    it('[NFR-013] ALLOW_CLOCK_OVERRIDE is set on the job in dev and absent in prod (never "false", never on api-rules)', () => {
      if (mode === 'dev') expect(env(job).ALLOW_CLOCK_OVERRIDE).toBe('true');
      else expect(Object.keys(env(job))).not.toContain('ALLOW_CLOCK_OVERRIDE');
      if (mode === 'prod') {
        for (const [, fn] of entries(api, 'AWS::Lambda::Function')) {
          expect(JSON.stringify(props(fn)), String(props(fn).FunctionName)).not.toContain(
            'ALLOW_CLOCK_OVERRIDE',
          );
        }
        expect(config.allowClockOverride).toBe(false);
      }
    });

    it('[NFR-020] both log groups keep 30 days', () => {
      for (const name of ['api-rules', 'rules-staleness-job']) {
        const group = entries(api, 'AWS::Logs::LogGroup').find(
          ([, g]) => props(g).LogGroupName === `/aws/lambda/${prefix}-${name}`,
        );
        expect(group, name).toBeDefined();
        expect(props(group![1]).RetentionInDays).toBe(30);
      }
    });

    // --- routes ------------------------------------------------------------------------------------
    it('[NFR-009] 9 rules routes: the public one has no authorizer, the 8 admin routes the JWT authorizer', () => {
      expect(RULES_ROUTES).toHaveLength(9);
      const routes = entries(api, 'AWS::ApiGatewayV2::Route').map(([, r]) => props(r));
      for (const { method, path } of RULES_ROUTES) {
        const found = routes.filter((r) => r.RouteKey === `${method} ${path}`);
        expect(found, `${method} ${path}`).toHaveLength(1);
        if (`${method} ${path}` === PUBLIC_RULES_ROUTE_KEY) {
          expect(found[0]!.AuthorizationType).toBe('NONE');
          expect(found[0]!.AuthorizerId).toBeUndefined();
        } else {
          expect(found[0]!.AuthorizationType).toBe('JWT');
          expect(found[0]!.AuthorizerId).toBeDefined();
        }
      }
      expect(RULES_ROUTES.filter((r) => r.public === true)).toHaveLength(1);
      const own = routes.filter((r) => /\/v1\/(admin|public)\/rules/.test(String(r.RouteKey)));
      expect(own).toHaveLength(9);
    });

    it('[NFR-011] the public route has the route throttle of config api.publicRulesThrottle (5 / 10), the stage default is untouched', () => {
      expect(config.api.publicRulesThrottle).toEqual({ rateLimit: 5, burstLimit: 10 });
      const stages = entries(api, 'AWS::ApiGatewayV2::Stage').map(([, s]) => props(s));
      expect(stages).toHaveLength(1);
      const settings = stages[0]!.RouteSettings as Record<string, Json>;
      expect(settings[PUBLIC_RULES_ROUTE_KEY]).toEqual({
        ThrottlingRateLimit: 5,
        ThrottlingBurstLimit: 10,
      });
      for (const { method, path } of RULES_ROUTES) {
        if (`${method} ${path}` !== PUBLIC_RULES_ROUTE_KEY) {
          expect(settings[`${method} ${path}`]).toBeUndefined();
        }
      }
    });

    // --- api-rules grants -------------------------------------------------------------------------
    it('[NFR-013] RulesAndRateItems: 5 item actions, table ARN only, LeadingKeys [RULES#*, RATE#*] plus the Null guard', () => {
      expect([...RULES_API_LEADING_KEYS]).toEqual(['RULES#*', 'RATE#*']);
      const main = bySid(st, RULES_API_SIDS.main);
      expect(actionsOf(main).sort()).toEqual([...RULES_API_MAIN_ACTIONS].sort());
      expect(resourcesOf(main)).toHaveLength(1);
      expect(resourcesOf(main)[0]).not.toContain('/index/');
      expect(main.Condition).toEqual(leadingCondition(RULES_API_LEADING_KEYS));
    });

    it('[NFR-013] UserProfileRead: GetItem only on USER#*, never a write on USER#', () => {
      expect([...RULES_API_USER_LEADING_KEYS]).toEqual(['USER#*']);
      const user = bySid(st, RULES_API_SIDS.user);
      expect(actionsOf(user)).toEqual(['dynamodb:GetItem']);
      expect(resourcesOf(user)).toHaveLength(1);
      expect(resourcesOf(user)[0]).not.toContain('/index/');
      expect(user.Condition).toEqual(leadingCondition(RULES_API_USER_LEADING_KEYS));
    });

    it('[NFR-013] AuditAppend: PutItem only, audit table ARN, no index, no Query, no condition', () => {
      const audit = bySid(st, RULES_API_SIDS.audit);
      expect(actionsOf(audit)).toEqual(['dynamodb:PutItem']);
      expect(audit.Condition).toBeUndefined();
      expect(resourcesOf(audit)).toHaveLength(1);
      expect(resourcesOf(audit)[0]).not.toContain('/index/');
      expect(JSON.stringify(audit.Resource)).toContain('Audit');
      expect(JSON.stringify(bySid(st, RULES_API_SIDS.main).Resource)).not.toContain('Audit');
    });

    it('[NFR-013] StaffGuard and RateLimitKey: 2 Cognito reads on the pool, the email-hmac-key parameter only', () => {
      const guard = bySid(st, RULES_API_SIDS.cognito);
      expect(actionsOf(guard).sort()).toEqual([...RULES_API_COGNITO_ACTIONS].sort());
      expect(resourcesOf(guard)).toHaveLength(1);
      const ssm = bySid(st, RULES_API_SIDS.ssm);
      expect(actionsOf(ssm)).toEqual(['ssm:GetParameter']);
      expect(resourcesOf(ssm)).toHaveLength(1);
      expect(resourcesOf(ssm)[0]).toMatch(
        /parameter\/truffe-pet-health\/(dev|prod)\/api\/email-hmac-key$/,
      );
      expect(resourcesOf(ssm)[0]).not.toContain('cursor-hmac-key');
    });

    it('[NFR-013] api-rules has exactly the 5 statements: no Batch*, ConditionCheckItem, Scan, S3, KMS, Bedrock, SES, ListUsersInGroup, index', () => {
      const allowed = st.filter((s) => s.Effect === 'Allow');
      const own = allowed.filter((s) => Object.values(RULES_API_SIDS).includes(s.Sid as never));
      expect(own).toHaveLength(5);
      const actions = allowed.flatMap(actionsOf);
      for (const banned of [
        'dynamodb:BatchGetItem',
        'dynamodb:BatchWriteItem',
        'dynamodb:ConditionCheckItem',
        'dynamodb:Scan',
        'cognito-idp:ListUsersInGroup',
      ]) {
        expect(actions, banned).not.toContain(banned);
      }
      expect(actions.some((a) => /^(s3|kms|bedrock|ses|lambda|states|sqs|sns):/.test(a))).toBe(
        false,
      );
      expect(allowed.flatMap(resourcesOf).some((r) => r.includes('/index/'))).toBe(false);
      // Writers on the main table: only the LeadingKeys-bound statement, plus the audit append.
      const writers = allowed.filter((s) =>
        actionsOf(s).some((a) => /dynamodb:(PutItem|UpdateItem|DeleteItem)/.test(a)),
      );
      expect(writers.map((s) => s.Sid).sort()).toEqual(
        [RULES_API_SIDS.audit, RULES_API_SIDS.main].sort(),
      );
    });

    // --- job grants ------------------------------------------------------------------------------------
    it('[FR-205] job RulesRead: GetItem and Query on RULES#* only, table ARN, Null guard', () => {
      expect([...RULES_JOB_LEADING_KEYS]).toEqual(['RULES#*']);
      const rd = bySid(jobSt, RULES_JOB_SIDS.rules);
      expect(actionsOf(rd).sort()).toEqual([...RULES_JOB_RULES_ACTIONS].sort());
      expect(resourcesOf(rd)[0]).not.toContain('/index/');
      expect(rd.Condition).toEqual(leadingCondition(RULES_JOB_LEADING_KEYS));
    });

    it('[FR-205] job NotificationWrite: PutItem and UpdateItem (TransactWriteItems Put/Update) on USER#* only, no Delete, no ConditionCheckItem', () => {
      expect([...RULES_JOB_NOTIFICATION_LEADING_KEYS]).toEqual(['USER#*']);
      const wr = bySid(jobSt, RULES_JOB_SIDS.notification);
      expect(actionsOf(wr).sort()).toEqual([...RULES_JOB_NOTIFICATION_ACTIONS].sort());
      expect(resourcesOf(wr)[0]).not.toContain('/index/');
      expect(wr.Condition).toEqual(leadingCondition(RULES_JOB_NOTIFICATION_LEADING_KEYS));
    });

    it('[FR-205] job ListRulesEditors: ListUsersInGroup on the user pool only; the job has no audit, S3, KMS, SSM, Bedrock or SES', () => {
      const ed = bySid(jobSt, RULES_JOB_SIDS.cognito);
      expect(actionsOf(ed)).toEqual([...RULES_JOB_COGNITO_ACTIONS]);
      expect(resourcesOf(ed)).toHaveLength(1);
      const allowed = jobSt.filter((s) => s.Effect === 'Allow');
      const own = allowed.filter((s) => Object.values(RULES_JOB_SIDS).includes(s.Sid as never));
      expect(own).toHaveLength(3);
      const actions = allowed.flatMap(actionsOf);
      expect(actions.some((a) => /^(s3|kms|bedrock|ses|ssm|lambda):/.test(a))).toBe(false);
      expect(actions).not.toContain('dynamodb:DeleteItem');
      expect(actions).not.toContain('dynamodb:ConditionCheckItem');
      expect(allowed.flatMap(resourcesOf).some((r) => r.includes('/index/'))).toBe(false);
      expect(JSON.stringify(allowed)).not.toContain('Audit');
    });

    it('[NFR-013] cognito-idp:ListUsersInGroup is granted to rules-staleness-job and to no other role of the app (T037)', () => {
      const holders = result.stackList.flatMap((s) => {
        const t = result.template(
          s.node.id.split('-').pop() as Parameters<typeof result.template>[0],
        );
        return entries(t, 'AWS::IAM::Policy')
          .filter(([, p]) => JSON.stringify(props(p).PolicyDocument).includes('ListUsersInGroup'))
          .map(([id]) => id);
      });
      expect(holders).toHaveLength(1);
      expect(holders[0]).toMatch(/^Rules/);
    });

    // --- api-records and api-reminders ------------------------------------------------------------------
    it('[FR-153] api-records: the rabies route is on the JWT authorizer, RULES_PACK_ID is set, the statement covers GetItem, BatchGetItem and Query on LSI2', () => {
      const route = entries(api, 'AWS::ApiGatewayV2::Route')
        .map(([, r]) => props(r))
        .filter((r) => r.RouteKey === 'GET /v1/pets/{petId}/rabies-status');
      expect(route).toHaveLength(1);
      expect(route[0]!.AuthorizationType).toBe('JWT');
      expect(RECORDS_ROUTES).toHaveLength(11);
      expect(env(records).RULES_PACK_ID).toBe('eu-internal');
      const stmt = statementsOf(api, records).filter(
        (s) =>
          actionsOf(s).includes('dynamodb:GetItem') &&
          actionsOf(s).includes('dynamodb:BatchGetItem'),
      );
      expect(stmt).toHaveLength(1);
      expect(actionsOf(stmt[0]!)).toContain('dynamodb:Query');
      expect(stmt[0]!.Condition).toBeUndefined();
      expect(resourcesOf(stmt[0]!).some((r) => r.endsWith('/index/LSI2'))).toBe(true);
    });

    it('[FR-154] api-reminders: RULES_PACK_ID, BatchGetItem on the table and index/LSI2 (dashboard rabies slots); LSI1 added by 010 (dashboard/calendar TRIP# ranges); no index/*', () => {
      expect(env(reminders).RULES_PACK_ID).toBe('eu-internal');
      const stmt = statementsOf(api, reminders).filter(
        (s) =>
          actionsOf(s).includes('dynamodb:BatchGetItem') && actionsOf(s).includes('dynamodb:Query'),
      );
      expect(stmt).toHaveLength(1);
      const res = resourcesOf(stmt[0]!);
      expect(res.some((r) => r.endsWith('/index/LSI2'))).toBe(true);
      expect(res.some((r) => r.endsWith('/index/GSI1'))).toBe(true);
      expect(res.some((r) => r.endsWith('/index/LSI1'))).toBe(true);
      expect(res.some((r) => r.endsWith('/index/*'))).toBe(false);
    });

    // --- schedule (CD-1) ---------------------------------------------------------------------------------
    it('[FR-205] CD-1: one schedule in the jobs group, rules-staleness-job as target, own role named per env, trust with SourceAccount and the group ARN', () => {
      const schedules = entries(api, 'AWS::Scheduler::Schedule');
      expect(schedules).toHaveLength(1);
      const sched = props(schedules[0]![1]);
      expect(sched).toMatchObject({
        Name: `${prefix}-rules-staleness`,
        GroupName: `${prefix}-jobs`,
        ScheduleExpression: `cron(${config.rules.stalenessSchedule.cron})`,
        ScheduleExpressionTimezone: config.rules.stalenessSchedule.timeZone,
        State: 'ENABLED',
      });
      expect((sched.Target as Json).RetryPolicy).toMatchObject({ MaximumRetryAttempts: 2 });
      expect(JSON.stringify((sched.Target as Json).Arn)).toContain('RulesJob');
      const role = entries(api, 'AWS::IAM::Role').filter(
        ([, r]) => props(r).RoleName === `${prefix}-rules-staleness-schedule-role`,
      );
      expect(role).toHaveLength(1);
      const trust = JSON.stringify(props(role[0]![1]).AssumeRolePolicyDocument);
      expect(trust).toContain('scheduler.amazonaws.com');
      expect(trust).toContain('aws:SourceAccount');
      expect(trust).toContain('aws:SourceArn');
      expect(trust).toContain(`schedule-group/${prefix}-jobs`);
      expect(String(props(role[0]![1]).RoleName).length).toBeLessThanOrEqual(64);
      // The role may only invoke the job.
      const policy = entries(api, 'AWS::IAM::Policy').find(([, p]) =>
        JSON.stringify(props(p).Roles).includes(role[0]![0]),
      );
      const doc = (props(policy![1]).PolicyDocument as { Statement: Statement[] }).Statement;
      expect(doc.flatMap(actionsOf)).toEqual(['lambda:InvokeFunction']);
      expect(JSON.stringify(doc)).toContain('RulesJob');
      expect(JSON.stringify(doc)).not.toContain('RulesFunction');
    });

    // --- dashboard and cost rules ------------------------------------------------------------------------
    it('[NFR-029] the operator dashboard has the rules Logs Insights widget (4 events), no new alarm', () => {
      const obs = result.template('Observability');
      const dash = entries(obs, 'AWS::CloudWatch::Dashboard');
      expect(dash).toHaveLength(1);
      const body = JSON.stringify(props(dash[0]![1]).DashboardBody);
      for (const event of [
        'RulesStalenessChecked',
        'RulesStaleNoRecipient',
        'RabiesEvaluationFailed',
        'RulesContentInvalid',
      ]) {
        expect(body).toContain(event);
      }
    });

    it('[NFR-031] the Rules construct creates only functions, log groups, IAM, routes, integrations, permissions and the schedule', () => {
      const allowedTypes = new Set([
        'AWS::Lambda::Function',
        'AWS::Lambda::Permission',
        'AWS::Lambda::EventInvokeConfig',
        'AWS::Logs::LogGroup',
        'AWS::IAM::Role',
        'AWS::IAM::Policy',
        'AWS::ApiGatewayV2::Route',
        'AWS::ApiGatewayV2::Integration',
        'AWS::Scheduler::Schedule',
      ]);
      const resources = api.toJSON().Resources as Record<string, { Type: string }>;
      const own = Object.entries(resources).filter(([id]) => /^Rules[A-Z]/.test(id));
      expect(own.length).toBeGreaterThan(0);
      for (const [id, r] of own) expect(allowedTypes.has(r.Type), `${id}: ${r.Type}`).toBe(true);
    });
  });
}

// --- owner cost rules versus 008 (CD-1 ON, CD-2 OFF) -----------------------------------------------------
/**
 * Counts of the 008 slice (HEAD before 009), over every stack of one synth. 009 adds exactly ONE schedule (CD-1) and
 * nothing else of these types: a new alarm, metric filter, state machine, event source mapping, queue or table fails here.
 */
const BASELINE_008 = {
  dev: { alarms: 12, metricFilters: 0, schedules: 3, stateMachines: 2, mappings: 1 },
  prod: { alarms: 12, metricFilters: 0, schedules: 3, stateMachines: 2, mappings: 1 },
} as const;

function counts(templates: Template[]): Record<string, number> {
  const count = (type: string): number =>
    templates.reduce((n, t) => n + entries(t, type).length, 0);
  return {
    alarms: count('AWS::CloudWatch::Alarm'),
    metricFilters: count('AWS::Logs::MetricFilter'),
    schedules: count('AWS::Scheduler::Schedule'),
    stateMachines: count('AWS::StepFunctions::StateMachine'),
    mappings: count('AWS::Lambda::EventSourceMapping'),
  };
}

describe('009 owner cost rules: no new standing-cost resource type except the CD-1 schedule', () => {
  for (const mode of ['dev', 'prod'] as const) {
    it(`[NFR-031] ${mode}: counts equal the 008 baseline plus exactly one schedule; no concurrency setting; no new queue, table, key or bucket`, () => {
      const result = synth({ env: mode, allowNoDomain: mode === 'prod' });
      const all = result.stackList.map((s) =>
        result.template(s.node.id.split('-').pop() as Parameters<typeof result.template>[0]),
      );
      // 010 adds one DynamoDB stream mapping (CD-1, trip-reevaluator; asserted in travel.test.ts), 011 a second one
      // (CD-1, metrics-aggregator; asserted in metrics.test.ts).
      expect(counts(all)).toEqual({ ...BASELINE_008[mode], schedules: 4, mappings: 3 });
      for (const t of all) {
        for (const [, fn] of entries(t, 'AWS::Lambda::Function')) {
          expect(
            props(fn).ReservedConcurrentExecutions,
            String(props(fn).FunctionName),
          ).toBeUndefined();
          expect(JSON.stringify(props(fn))).not.toContain('ProvisionedConcurrency');
        }
        expect(entries(t, 'AWS::Lambda::ProvisionedConcurrencyConfig')).toHaveLength(0);
        expect(entries(t, 'AWS::Lambda::Alias')).toHaveLength(0);
      }
      // 009 owns no resource of these types (its logical ids start with `Rules`).
      const own = result.stackList.flatMap((s) => {
        const t = result.template(
          s.node.id.split('-').pop() as Parameters<typeof result.template>[0],
        );
        return Object.entries(t.toJSON().Resources as Record<string, { Type: string }>)
          .filter(([id]) => /^Rules[A-Z]/.test(id))
          .map(([, r]) => r.Type);
      });
      for (const type of [
        'AWS::CloudWatch::Alarm',
        'AWS::Logs::MetricFilter',
        'AWS::SQS::Queue',
        'AWS::DynamoDB::Table',
        'AWS::DynamoDB::GlobalTable',
        'AWS::KMS::Key',
        'AWS::S3::Bucket',
        'AWS::StepFunctions::StateMachine',
        'AWS::Lambda::EventSourceMapping',
      ]) {
        expect(own, type).not.toContain(type);
      }
      expect(own.filter((t) => t === 'AWS::Scheduler::Schedule')).toHaveLength(1);
    });
  }

  it('[FR-205] CD-1 flag off: neither the schedule nor its role is created (the job and its grants stay)', () => {
    const flagOff = {
      dev: {
        ...devConfig,
        rules: {
          ...devConfig.rules,
          stalenessSchedule: { ...devConfig.rules.stalenessSchedule, enabled: false },
        },
      },
      prod: prodConfig,
    };
    const app = new App({ context: synthContext({ env: 'dev' }) });
    const built = buildApp(app, { processEnv: {}, envConfigs: flagOff });
    const t = Template.fromStack(built.stacks.api);
    expect(entries(t, 'AWS::Scheduler::Schedule')).toHaveLength(0);
    expect(
      entries(t, 'AWS::IAM::Role').filter(
        ([, r]) =>
          (props(r).RoleName as string | undefined)?.endsWith('rules-staleness-schedule-role') ===
          true,
      ),
    ).toHaveLength(0);
    expect(
      entries(t, 'AWS::Lambda::Function').filter(
        ([, f]) => props(f).FunctionName === 'truffe-pet-health-dev-rules-staleness-job',
      ),
    ).toHaveLength(1);
  });
});
