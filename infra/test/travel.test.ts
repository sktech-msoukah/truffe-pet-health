// 010 travel readiness infrastructure (T030): `api-travel`, `trip-reevaluator`, the CD-1 stream mapping, the async
// config, the failure queue, the exact role statements (iam-precheck sections 1 to 3), the api-reminders LSI1 grant,
// the pet-purge-worker coverage and the dashboard widget. Every grant a code path needs is asserted here.
// [NFR-004] [NFR-013] [NFR-020] [NFR-031]
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { devConfig, prodConfig } from '../config/index.ts';
import { buildApp } from '../lib/app-builder.ts';
import {
  API_TRAVEL_MEMORY_MB,
  API_TRAVEL_TIMEOUT_SECONDS,
  REEVALUATOR_GSI2_ACTIONS,
  REEVALUATOR_LEADING_KEYS,
  REEVALUATOR_MAIN_ACTIONS,
  REEVALUATOR_MEMORY_MB,
  REEVALUATOR_SIDS,
  REEVALUATOR_TIMEOUT_SECONDS,
  TRAVEL_API_LEADING_KEYS,
  TRAVEL_API_MAIN_ACTIONS,
  TRAVEL_API_SIDS,
  TRAVEL_ROUTES,
  TRAVEL_RULES_LEADING_KEYS,
  TRAVEL_RULES_READ_ACTIONS,
} from '../lib/constructs/travel.ts';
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
    if (obj.Ref === 'AWS::Region') return 'REGION';
    if (obj.Ref === 'AWS::AccountId') return 'ACCOUNT';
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
const bySid = (list: Statement[], sid: string): Statement => {
  const found = list.filter((s) => s.Sid === sid);
  expect(found, sid).toHaveLength(1);
  return found[0]!;
};

for (const mode of ['dev', 'prod'] as const) {
  const prefix = `truffe-pet-health-${mode}`;

  describe(`010 travel infrastructure, ${mode}`, () => {
    const result = synth({ env: mode, allowNoDomain: mode === 'prod' });
    const api = result.template('Api');
    const travel = functionNamed(api, `${prefix}-api-travel`);
    const reev = functionNamed(api, `${prefix}-trip-reevaluator`);
    const reminders = functionNamed(api, `${prefix}-api-reminders`);
    const travelSt = statementsOf(api, travel);
    const reevSt = statementsOf(api, reev);
    const tableArn = (s: Statement): string[] => resourcesOf(s);

    it('[NFR-004] api-travel: 512 MB, 10 s, arm64, Node 22, active tracing, no concurrency, env', () => {
      expect(travel).toMatchObject({
        MemorySize: API_TRAVEL_MEMORY_MB,
        Timeout: API_TRAVEL_TIMEOUT_SECONDS,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
      });
      expect([API_TRAVEL_MEMORY_MB, API_TRAVEL_TIMEOUT_SECONDS]).toEqual([512, 10]);
      expect(travel.TracingConfig).toEqual({ Mode: 'Active' });
      expect(travel.ReservedConcurrentExecutions).toBeUndefined();
      expect(env(travel).POWERTOOLS_SERVICE_NAME).toBe('api-travel');
      expect(env(travel).RULES_PACK_ID).toBe(result.config.rules.packId);
      expect(Object.keys(env(travel))).toContain('MAIN_TABLE_NAME');
    });

    it('[NFR-004] trip-reevaluator: 512 MB, 300 s, arm64, no concurrency, env from config travel.*', () => {
      expect(reev).toMatchObject({
        MemorySize: REEVALUATOR_MEMORY_MB,
        Timeout: REEVALUATOR_TIMEOUT_SECONDS,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
      });
      expect([REEVALUATOR_MEMORY_MB, REEVALUATOR_TIMEOUT_SECONDS]).toEqual([512, 300]);
      expect(reev.ReservedConcurrentExecutions).toBeUndefined();
      expect(JSON.stringify(reev)).not.toContain('ProvisionedConcurrency');
      const e = env(reev);
      expect(e.TRIP_REEVALUATOR_FUNCTION_NAME).toBe(`${prefix}-trip-reevaluator`);
      expect(e.FANOUT_CHUNK).toBe(String(result.config.travel.fanout.chunkTrips));
      expect(e.FANOUT_BUDGET_SECONDS).toBe(String(result.config.travel.fanout.budgetSeconds));
      expect(e.RULES_PACK_ID).toBe(result.config.rules.packId);
      expect(e.POWERTOOLS_SERVICE_NAME).toBe('trip-reevaluator');
    });

    it('[NFR-020] 30-day log groups for both functions', () => {
      for (const name of ['api-travel', 'trip-reevaluator']) {
        const groups = entries(api, 'AWS::Logs::LogGroup').filter(
          ([, g]) => props(g).LogGroupName === `/aws/lambda/${prefix}-${name}`,
        );
        expect(groups, name).toHaveLength(1);
        expect(props(groups[0]![1]).RetentionInDays).toBe(30);
      }
    });

    it('[FR-164] the 9 routes of api-travel are all on the JWT authorizer', () => {
      expect(TRAVEL_ROUTES).toHaveLength(9);
      const routes = entries(api, 'AWS::ApiGatewayV2::Route').map(([, r]) => props(r));
      for (const { method, path } of TRAVEL_ROUTES) {
        const found = routes.filter((r) => r.RouteKey === `${method} ${path}`);
        expect(found, `${method} ${path}`).toHaveLength(1);
        expect(found[0]!.AuthorizationType).toBe('JWT');
      }
    });

    it('[NFR-013] api-travel main table statement: exact actions, table + LSI1 + LSI2 literal ARNs, LeadingKeys', () => {
      const st = bySid(travelSt, TRAVEL_API_SIDS.main);
      expect(actionsOf(st).sort()).toEqual([...TRAVEL_API_MAIN_ACTIONS].sort());
      expect(actionsOf(st)).not.toContain('dynamodb:Scan');
      expect(st.Condition).toEqual(leadingCondition(TRAVEL_API_LEADING_KEYS));
      const res = tableArn(st);
      expect(res).toHaveLength(3);
      expect(res.filter((r) => r.endsWith('/index/LSI1'))).toHaveLength(1);
      expect(res.filter((r) => r.endsWith('/index/LSI2'))).toHaveLength(1);
      expect(res.some((r) => r.includes('/index/*') || r.includes('GSI'))).toBe(false);
      expect(JSON.stringify(st.Condition)).not.toContain('RULES#');
    });

    it('[NFR-013] api-travel reads RULES#* read-only; HMAC keys; nothing else', () => {
      const rules = bySid(travelSt, TRAVEL_API_SIDS.rules);
      expect(actionsOf(rules).sort()).toEqual([...TRAVEL_RULES_READ_ACTIONS].sort());
      expect(rules.Condition).toEqual(leadingCondition(TRAVEL_RULES_LEADING_KEYS));
      const ssm = bySid(travelSt, TRAVEL_API_SIDS.ssm);
      expect(actionsOf(ssm)).toEqual(['ssm:GetParameter']);
      expect(resourcesOf(ssm).sort()).toEqual([
        `arn:aws:ssm:eu-west-1:000000000000:parameter/truffe-pet-health/${mode}/api/cursor-hmac-key`,
        `arn:aws:ssm:eu-west-1:000000000000:parameter/truffe-pet-health/${mode}/api/email-hmac-key`,
      ]);
      const all = travelSt.flatMap(actionsOf);
      for (const forbidden of [
        'lambda:',
        'sqs:',
        's3:',
        'kms:',
        'cognito',
        'bedrock',
        'ses:',
        'dynamodb:Scan',
      ]) {
        expect(
          all.filter((a) => a.startsWith(forbidden)),
          forbidden,
        ).toEqual([]);
      }
      // No GSI access, no audit table.
      expect(JSON.stringify(travelSt)).not.toContain('GSI');
    });

    it('[NFR-013] trip-reevaluator main statement: exact actions, LSI2 literal (no LSI1: T032 F-4), USER#/PET# only; RULES# read-only', () => {
      const st = bySid(reevSt, REEVALUATOR_SIDS.main);
      expect(actionsOf(st).sort()).toEqual([...REEVALUATOR_MAIN_ACTIONS].sort());
      expect(st.Condition).toEqual(leadingCondition(REEVALUATOR_LEADING_KEYS));
      expect(resourcesOf(st).some((r) => r.includes('/index/*') || r.includes('GSI'))).toBe(false);
      expect(resourcesOf(st)).toHaveLength(2);
      expect(resourcesOf(st).some((r) => r.endsWith('/index/LSI1'))).toBe(false);
      const rules = bySid(reevSt, REEVALUATOR_SIDS.rules);
      expect(actionsOf(rules).sort()).toEqual([...TRAVEL_RULES_READ_ACTIONS].sort());
      expect(rules.Condition).toEqual(leadingCondition(TRAVEL_RULES_LEADING_KEYS));
    });

    it('[NFR-013] trip-reevaluator: GSI2 Query only, on the literal index ARN', () => {
      const st = bySid(reevSt, REEVALUATOR_SIDS.gsi2);
      expect(actionsOf(st)).toEqual([...REEVALUATOR_GSI2_ACTIONS]);
      expect(resourcesOf(st)).toHaveLength(1);
      expect(resourcesOf(st)[0]).toMatch(/\/index\/GSI2$/);
      expect(st.Condition).toBeUndefined();
    });

    it('[NFR-013] trip-reevaluator self-invoke: lambda:InvokeFunction on its own literal ARN only (no token, no wildcard)', () => {
      const invokes = reevSt.filter((s) => actionsOf(s).includes('lambda:InvokeFunction'));
      expect(invokes).toHaveLength(1);
      expect(invokes[0]!.Sid).toBe(REEVALUATOR_SIDS.selfInvoke);
      expect(actionsOf(invokes[0]!)).toEqual(['lambda:InvokeFunction']);
      expect(resourcesOf(invokes[0]!)).toEqual([
        `arn:aws:lambda:eu-west-1:000000000000:function:${prefix}-trip-reevaluator`,
      ]);
      // api-travel never invokes anything.
      expect(travelSt.flatMap(actionsOf).filter((a) => a.startsWith('lambda:'))).toEqual([]);
    });

    it('[NFR-013] trip-reevaluator stream read through the mapping grant; SQS SendMessage on the failure queue only', () => {
      const all = reevSt.flatMap(actionsOf);
      for (const a of [
        'dynamodb:DescribeStream',
        'dynamodb:GetRecords',
        'dynamodb:GetShardIterator',
        'dynamodb:ListStreams',
      ]) {
        expect(all, a).toContain(a);
      }
      const sqs = reevSt.filter((s) => actionsOf(s).some((a) => a.startsWith('sqs:')));
      expect(sqs).toHaveLength(1);
      expect(actionsOf(sqs[0]!).sort()).toEqual(
        ['sqs:GetQueueAttributes', 'sqs:GetQueueUrl', 'sqs:SendMessage'].sort(),
      );
      expect(JSON.stringify(sqs[0]!.Resource)).toContain('TripReevaluationFailedQueue');
      expect(all.filter((a) => /s3:|kms:|cognito|bedrock|ses:|dynamodb:Scan/.test(a))).toEqual([]);
      expect(JSON.stringify(reevSt)).not.toContain('"*"index');
    });

    it('[NFR-004] the failure queue: SSE-SQS, 14 days, enforceSSL policy, explicit name, no consumer', () => {
      const queues = entries(api, 'AWS::SQS::Queue').filter(
        ([, q]) => props(q).QueueName === `${prefix}-trip-reevaluation-failed`,
      );
      expect(queues).toHaveLength(1);
      const q = props(queues[0]![1]);
      expect(q.SqsManagedSseEnabled).toBe(true);
      expect(q.MessageRetentionPeriod).toBe(14 * 24 * 3600);
      const policies = entries(api, 'AWS::SQS::QueuePolicy');
      expect(JSON.stringify(policies)).toContain('aws:SecureTransport');
      // No mapping reads the queue.
      for (const [id, m] of entries(api, 'AWS::Lambda::EventSourceMapping')) {
        expect(JSON.stringify(props(m).EventSourceArn), id).not.toContain('TripReevaluationFailed');
      }
    });

    it('[NFR-004] CD-1 mapping: settings, 4 filters (notExists on principalId), on-failure queue, DependsOn the default policy', () => {
      // 011 adds the second stream consumer (metrics-aggregator): select the re-evaluator mapping by its failure queue.
      const maps = entries(api, 'AWS::Lambda::EventSourceMapping').filter(([, m]) =>
        JSON.stringify(props(m).DestinationConfig).includes('TripReevaluationFailedQueue'),
      );
      expect(maps).toHaveLength(1);
      const [id, m] = maps[0]!;
      const p = props(m);
      expect(p).toMatchObject({
        BatchSize: 50,
        MaximumBatchingWindowInSeconds: 5,
        ParallelizationFactor: 1,
        BisectBatchOnFunctionError: true,
        MaximumRetryAttempts: 5,
        MaximumRecordAgeInSeconds: 86_400,
        StartingPosition: 'LATEST',
        FunctionResponseTypes: ['ReportBatchItemFailures'],
      });
      expect(JSON.stringify(p.EventSourceArn)).toContain('StreamArn');
      expect(JSON.stringify(p.DestinationConfig)).toContain('TripReevaluationFailedQueue');
      const filters = (p.FilterCriteria as { Filters: { Pattern: string }[] }).Filters.map(
        (f) => JSON.parse(f.Pattern) as Json,
      );
      expect(filters).toHaveLength(4);
      const classes = (f: Json, image: 'NewImage' | 'OldImage'): unknown =>
        ((f.dynamodb as Json)[image] as Json | undefined)?.entityType;
      expect(filters[0]).toEqual({
        eventName: ['INSERT', 'MODIFY'],
        dynamodb: { NewImage: { entityType: { S: ['PetIdentification', 'Passport', 'Pet'] } } },
      });
      expect(filters[1]).toEqual({
        eventName: ['INSERT', 'MODIFY'],
        dynamodb: {
          NewImage: {
            entityType: { S: ['HealthRecord'] },
            category: { S: ['vaccination', 'antiparasitic'] },
          },
        },
      });
      expect(filters[2]).toEqual({
        eventName: ['REMOVE'],
        userIdentity: { principalId: [{ exists: false }] },
        dynamodb: {
          OldImage: { entityType: { S: ['PetIdentification', 'Passport', 'HealthRecord'] } },
        },
      });
      expect(filters[3]).toEqual({
        eventName: ['MODIFY'],
        dynamodb: { NewImage: { entityType: { S: ['RulesCatalog'] } } },
      });
      expect(classes(filters[3]!, 'NewImage')).toEqual({ S: ['RulesCatalog'] });
      // DependsOn the role's default policy (first create must not fail the role check).
      const deps = asArray(m.DependsOn as string | string[] | undefined);
      const policyIds = entries(api, 'AWS::IAM::Policy')
        .filter(([, pol]) => JSON.stringify(props(pol).Roles).includes(`"${roleIdOf(reev)}"`))
        .map(([pid]) => pid);
      expect(policyIds.length).toBeGreaterThan(0);
      for (const pid of policyIds) expect(deps, `${id} DependsOn ${pid}`).toContain(pid);
    });

    it('[NFR-004] async invoke config of the reevaluator: 2 retries, 6 h, on-failure queue; no other new config', () => {
      const cfgs = entries(api, 'AWS::Lambda::EventInvokeConfig').filter(([, c]) =>
        String(props(c).FunctionName ? JSON.stringify(props(c).FunctionName) : '').includes(
          'TravelReevaluator',
        ),
      );
      expect(cfgs).toHaveLength(1);
      const p = props(cfgs[0]![1]);
      expect(p.MaximumRetryAttempts).toBe(2);
      expect(p.MaximumEventAgeInSeconds).toBe(6 * 3600);
      expect(JSON.stringify(p.DestinationConfig)).toContain('TripReevaluationFailedQueue');
    });

    it('[NFR-013] api-reminders gains Query on index/LSI1 (and keeps GSI1 + LSI2), never index/*', () => {
      const st = statementsOf(api, reminders).filter(
        (s) =>
          actionsOf(s).includes('dynamodb:Query') &&
          resourcesOf(s).some((r) => r.includes('/index/')),
      );
      expect(st.length).toBeGreaterThan(0);
      const res = st.flatMap(resourcesOf);
      for (const idx of ['GSI1', 'LSI1', 'LSI2']) {
        expect(
          res.filter((r) => r.endsWith(`/index/${idx}`)),
          idx,
        ).toHaveLength(1);
      }
      expect(res.some((r) => r.endsWith('/index/*') || r.endsWith('GSI2'))).toBe(false);
    });

    it('[NFR-031] one Logs Insights widget lists the 5 travel events; no travel alarm', () => {
      const obs = result.template('Observability');
      const dash = entries(obs, 'AWS::CloudWatch::Dashboard');
      expect(dash).toHaveLength(1);
      const body = JSON.stringify(props(dash[0]![1]).DashboardBody);
      for (const event of [
        'TripReevaluated',
        'TripFanoutProgress',
        'TripReevaluationFailed',
        'TravelCheckFailed',
        'DashboardTripsFailed',
      ]) {
        expect(body).toContain(event);
      }
      const alarms = result.stackList.flatMap((s) =>
        entries(
          result.template(s.node.id.split('-').pop() as Parameters<typeof result.template>[0]),
          'AWS::CloudWatch::Alarm',
        ),
      );
      expect(JSON.stringify(alarms)).not.toMatch(/api-travel|trip-reevaluat|TripReevaluation/);
    });

    it('[NFR-013] pet-purge-worker already covers USER# and PET# writes (no index, no LeadingKeys): unchanged', () => {
      const workflows = result.template('Workflows');
      const purge = functionNamed(workflows, `${prefix}-pet-purge-worker`);
      const st = statementsOf(workflows, purge).find(
        (s) =>
          actionsOf(s).includes('dynamodb:BatchWriteItem') &&
          actionsOf(s).includes('dynamodb:Query'),
      );
      expect(st).toBeDefined();
      for (const a of ['dynamodb:GetItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem']) {
        expect(actionsOf(st!)).toContain(a);
      }
      expect(st!.Condition).toBeUndefined();
      expect(resourcesOf(st!).some((r) => r.includes('/index/'))).toBe(false);
    });

    it('[NFR-031] the Travel construct creates only functions, logs, IAM, routes, the queue, the mapping and the async config', () => {
      const allowed = new Set([
        'AWS::Lambda::Function',
        'AWS::Lambda::Permission',
        'AWS::Lambda::EventInvokeConfig',
        'AWS::Lambda::EventSourceMapping',
        'AWS::Logs::LogGroup',
        'AWS::IAM::Role',
        'AWS::IAM::Policy',
        'AWS::ApiGatewayV2::Route',
        'AWS::ApiGatewayV2::Integration',
        'AWS::SQS::Queue',
        'AWS::SQS::QueuePolicy',
      ]);
      const resources = api.toJSON().Resources as Record<string, { Type: string }>;
      const own = Object.entries(resources).filter(([id]) => /^Travel[A-Z]/.test(id));
      expect(own.length).toBeGreaterThan(0);
      for (const [id, r] of own) expect(allowed.has(r.Type), `${id}: ${r.Type}`).toBe(true);
    });
  });
}

describe('010 CD-1 flag off: no stream mapping, the function and the queue stay', () => {
  it('travel.reevaluator.enabled = false creates no event source mapping on the stream', () => {
    const flagOff = {
      dev: {
        ...devConfig,
        travel: {
          ...devConfig.travel,
          reevaluator: { ...devConfig.travel.reevaluator, enabled: false as const },
        },
      },
      prod: prodConfig,
    };
    const app = new App({ context: synthContext({ env: 'dev' }) });
    const built = buildApp(app, { processEnv: {}, envConfigs: flagOff });
    const t = Template.fromStack(built.stacks.api);
    expect(
      entries(t, 'AWS::Lambda::EventSourceMapping').filter(([, m]) =>
        JSON.stringify(props(m).DestinationConfig).includes('TripReevaluationFailedQueue'),
      ),
    ).toHaveLength(0);
    expect(
      entries(t, 'AWS::Lambda::Function').filter(
        ([, f]) => props(f).FunctionName === 'truffe-pet-health-dev-trip-reevaluator',
      ),
    ).toHaveLength(1);
    expect(entries(t, 'AWS::SQS::Queue').map(([, q]) => props(q).QueueName)).toContain(
      'truffe-pet-health-dev-trip-reevaluation-failed',
    );
  });
});
