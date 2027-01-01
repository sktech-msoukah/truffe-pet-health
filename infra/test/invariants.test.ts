// Cross-cutting invariants (T026) over EVERY stack and EVERY resource of the dev, prod
// (`allowNoDomain`) and dev-domain synths. Nothing is looked up by name: the tests iterate all
// templates, so a future stack or resource is covered automatically. This file is the single
// source of the "permissions boundary on every role" test (moved from web-stack.test.ts).
// [PLT-01] [PLT-06] [PFR-002] [PFR-003] [PFR-012] [PFR-014] [NFR-013] [NFR-017] [NFR-020] [NFR-031]
import { CfnResource, TagManager } from 'aws-cdk-lib';
import { Annotations, Match, type Template } from 'aws-cdk-lib/assertions';
import { CfnRule } from 'aws-cdk-lib/aws-events';
import { describe, expect, it } from 'vitest';
import { appTags } from '../lib/app-builder.ts';
import { assertEnvScopedPattern, EnvScopedRule } from '../lib/constructs/env-scoped-rule.ts';
import { EDGE_REGION, STACK_IDS, type StackId } from '../lib/naming.ts';
import {
  HEALTH_ROUTE_KEY,
  RESEND_CODE_ROUTE_KEY,
  SIGN_UP_ROUTE_KEY,
  UNSUBSCRIBE_ROUTE_KEY,
} from '../lib/stacks/api-stack.ts';
import { PUBLIC_RULES_ROUTE_KEY } from '../lib/constructs/rules.ts';
import { synth, type SynthOptions, type SynthResult } from './helpers/synth.ts';

const ACCOUNT = '000000000000';

/** `TruffePetHealth-Dev-Web` -> `Web`. */
function stackIdOf(stack: { node: { id: string } }): StackId {
  const id = stack.node.id.split('-').pop();
  const found = STACK_IDS.find((s) => s === id);
  if (found === undefined) throw new Error(`Unknown stack ${stack.node.id}`);
  return found;
}

interface Mode {
  readonly name: string;
  readonly env: 'dev' | 'prod';
  readonly options: SynthOptions;
}

const MODES: readonly Mode[] = [
  { name: 'dev', env: 'dev', options: { env: 'dev' } },
  { name: 'prod (allowNoDomain)', env: 'prod', options: { env: 'prod', allowNoDomain: true } },
  { name: 'dev-domain', env: 'dev', options: { env: 'dev', domain: true } },
  {
    // Strong references force CDK's late-created cross-region export roles (created in `prepare`).
    name: 'dev-domain, strong cross-stack references',
    env: 'dev',
    options: {
      env: 'dev',
      domain: true,
      context: { '@aws-cdk/core:defaultCrossStackReferences': 'strong' },
    },
  },
];

interface Res {
  readonly Type: string;
  readonly Properties?: Record<string, unknown>;
}
interface Entry {
  readonly stackId: string;
  readonly logicalId: string;
  readonly res: Res;
}

function resourcesOf(template: Template): [string, Res][] {
  const json = template.toJSON() as { Resources?: Record<string, Res> };
  return Object.entries(json.Resources ?? {});
}

function allResources(result: SynthResult): Entry[] {
  const out: Entry[] = [];
  for (const [stackId, template] of Object.entries(result.templates)) {
    for (const [logicalId, res] of resourcesOf(template)) out.push({ stackId, logicalId, res });
  }
  return out;
}

const ofType = (entries: Entry[], ...types: string[]): Entry[] =>
  entries.filter((e) => types.includes(e.res.Type));
const where = (e: Entry): string => `${e.stackId}/${e.logicalId} (${e.res.Type})`;
const text = (value: unknown): string => JSON.stringify(value) ?? '';
function prop(e: Entry, ...path: string[]): unknown {
  let current: unknown = e.res.Properties;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Every IAM-style policy statement found anywhere in a resource (identity or resource policy). */
function statementsOf(value: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const record = node as Record<string, unknown>;
    const statement = record.Statement;
    if (Array.isArray(statement)) {
      for (const s of statement) {
        if (typeof s === 'object' && s !== null && 'Effect' in s) {
          found.push(s as Record<string, unknown>);
        }
      }
    }
    Object.values(record).forEach(walk);
  };
  walk(value);
  return found;
}

function asList(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.map((v) => text(v));
}

const NAME_PATH: Record<string, string[]> = {
  'AWS::Lambda::Function': ['FunctionName'],
  'AWS::DynamoDB::Table': ['TableName'],
  'AWS::SQS::Queue': ['QueueName'],
  'AWS::SNS::Topic': ['TopicName'],
  'AWS::Events::Rule': ['Name'],
  'AWS::Scheduler::Schedule': ['Name'],
  'AWS::Scheduler::ScheduleGroup': ['Name'],
  'AWS::CloudWatch::Alarm': ['AlarmName'],
  'AWS::CloudWatch::CompositeAlarm': ['AlarmName'],
  'AWS::CloudWatch::Dashboard': ['DashboardName'],
  'AWS::Budgets::Budget': ['Budget', 'BudgetName'],
  'AWS::StepFunctions::StateMachine': ['StateMachineName'],
  'AWS::SES::ConfigurationSet': ['Name'],
  'AWS::S3::Bucket': ['BucketName'],
  'AWS::KMS::Alias': ['AliasName'],
};

describe.each(MODES)('invariants: $name', ({ name, env, options }) => {
  const result = synth(options);
  const entries = allResources(result);
  const prefix = `truffe-pet-health-${env}-`;
  const config = result.config;

  it('sanity: every stack synthesised and has resources', () => {
    expect(result.stackList.length).toBeGreaterThan(0);
    expect(entries.length).toBeGreaterThan(0);
  });

  it('[NFR-013] [PFR-002] every AWS::IAM::Role (incl. CDK custom-resource provider roles) has the env permissions boundary', () => {
    const boundary = `:iam::${ACCOUNT}:policy/truffe-pet-health-${env}-app-permissions-boundary`;
    const roles = ofType(entries, 'AWS::IAM::Role');
    // prod (fallback) has no role yet (Api/Observability are empty); dev always has some.
    if (env === 'dev') expect(roles.length).toBeGreaterThan(0);
    for (const role of roles) {
      expect(text(prop(role, 'PermissionsBoundary')), where(role)).toContain(boundary);
    }
    if (env === 'dev') {
      expect(roles.map((r) => `${r.stackId}/${r.logicalId}`)).toContain(
        'Web/CustomS3AutoDeleteObjectsCustomResourceProviderRole3B1BD092',
      );
    }
    if (name.endsWith('strong cross-stack references')) {
      expect(
        roles.filter((r) => r.logicalId.startsWith('CustomCrossRegionExportWriter')),
      ).toHaveLength(1);
      expect(
        roles.filter((r) => r.logicalId.startsWith('CustomCrossRegionExportReader')),
      ).toHaveLength(1);
    }
  });

  it('[PFR-002] [NFR-013] the 4 mandatory tags on every taggable resource and every stack', () => {
    const expected = appTags(config);
    expect(Object.keys(expected)).toHaveLength(4);
    let checked = 0;
    for (const stack of result.stackList) {
      const stackTags = stack.tags.tagValues();
      for (const [k, v] of Object.entries(expected)) {
        expect(stackTags[k], `stack ${stack.node.id} tag ${k}`).toBe(v);
      }
      const json = result.templates[stackIdOf(stack)]?.toJSON() as
        { Resources?: Record<string, Res> } | undefined;
      for (const child of stack.node.findAll()) {
        if (!CfnResource.isCfnResource(child)) continue;
        if (!(TagManager.isTaggable(child) || TagManager.isTaggableV2(child))) continue;
        const logicalId = stack.resolve(child.logicalId) as string;
        const res = json?.Resources?.[logicalId];
        if (res === undefined) continue;
        // `Tags` (list or map) or a service-specific key such as Cognito's `UserPoolTags`.
        const tagKey = Object.keys(res.Properties ?? {}).find((k) => k.endsWith('Tags'));
        const raw = tagKey === undefined ? undefined : res.Properties?.[tagKey];
        const rendered: Record<string, unknown> = {};
        if (Array.isArray(raw)) {
          for (const t of raw as { Key?: string; Value?: unknown }[]) {
            if (t.Key !== undefined) rendered[t.Key] = t.Value;
          }
        } else if (typeof raw === 'object' && raw !== null) {
          Object.assign(rendered, raw);
        }
        for (const [k, v] of Object.entries(expected)) {
          expect(rendered[k], `${stack.node.id}/${logicalId} (${res.Type}) tag ${k}`).toBe(v);
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('[PFR-005] [NFR-017] all stacks are in eu-west-1, except EdgeCert (us-east-1)', () => {
    for (const stack of result.stackList) {
      const expectedRegion = stackIdOf(stack) === 'EdgeCert' ? EDGE_REGION : 'eu-west-1';
      expect(stack.region, stack.node.id).toBe(expectedRegion);
      expect(stack.account, stack.node.id).toBe(ACCOUNT);
    }
    expect(config.region).toBe('eu-west-1');
  });

  it('[NFR-031] no VPC/NAT/EC2 resource (AWS::EC2::*): serverless only, no fixed cost', () => {
    expect(entries.filter((e) => e.res.Type.startsWith('AWS::EC2::')).map(where)).toEqual([]);
    expect(
      entries.filter((e) => /^AWS::(ElasticLoadBalancing|ECS|EKS|RDS)/.test(e.res.Type)).map(where),
    ).toEqual([]);
  });

  it('[NFR-020] [PFR-014] [SC-004] every AWS::Logs::LogGroup keeps 30 days and no Custom::LogRetention exists', () => {
    const groups = ofType(entries, 'AWS::Logs::LogGroup');
    expect(groups.length).toBeGreaterThan(0);
    for (const g of groups) expect(prop(g, 'RetentionInDays'), where(g)).toBe(30);
    expect(entries.filter((e) => e.res.Type.includes('LogRetention')).map(where)).toEqual([]);
    expect(entries.filter((e) => e.logicalId.startsWith('LogRetention')).map(where)).toEqual([]);
  });

  it('[PFR-014] every Lambda is arm64', () => {
    const fns = ofType(entries, 'AWS::Lambda::Function');
    if (env === 'dev') expect(fns.length).toBeGreaterThan(0);
    for (const f of fns) expect(prop(f, 'Architectures'), where(f)).toEqual(['arm64']);
  });

  it('[PFR-014] every Lambda is named truffe-pet-health-<env>-* or generated by CloudFormation (stack-prefixed)', () => {
    for (const f of ofType(entries, 'AWS::Lambda::Function')) {
      const fname = prop(f, 'FunctionName');
      if (fname !== undefined) expect(text(fname), where(f)).toContain(`"${prefix}`);
    }
  });

  it('[PFR-002] [NFR-013] explicit physical names carry the truffe-pet-health-<env>- prefix', () => {
    // A missing name is acceptable only where CloudFormation then generates one that starts with
    // the stack name (covered by the IAM policies, iam/README.md section 1).
    const mayBeGenerated = new Set(['AWS::Lambda::Function', 'AWS::S3::Bucket']);
    let checked = 0;
    for (const e of entries) {
      const path = NAME_PATH[e.res.Type];
      if (path === undefined) continue;
      const value = prop(e, ...path);
      if (value === undefined) {
        expect(mayBeGenerated.has(e.res.Type), `${where(e)} has no explicit name`).toBe(true);
        continue;
      }
      const wanted = e.res.Type === 'AWS::KMS::Alias' ? `alias/${prefix}` : prefix;
      expect(text(value), where(e)).toContain(`"${wanted}`);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
    for (const g of ofType(entries, 'AWS::Logs::LogGroup')) {
      const n = text(prop(g, 'LogGroupName'));
      if (n === undefined || n === '') continue;
      expect(
        n.includes(`"/aws/lambda/${prefix}`) || n.includes(`"/truffe-pet-health/${env}/`),
        where(g),
      ).toBe(true);
    }
    for (const r of ofType(entries, 'AWS::IAM::Role')) {
      const n = prop(r, 'RoleName');
      if (n !== undefined) expect(text(n), where(r)).toContain(`"${prefix}`);
    }
  });

  it('[NFR-013] [SC-002] no IAM or resource-policy statement allows dynamodb:Scan, PartiQL, dynamodb:* or Action "*"', () => {
    let statements = 0;
    for (const e of entries) {
      for (const s of statementsOf(e.res.Properties)) {
        if (s.Effect !== 'Allow') continue;
        statements += 1;
        for (const action of asList(s.Action)) {
          const a = action.replace(/"/g, '').toLowerCase();
          expect(a, `${where(e)} action ${a}`).not.toBe('*');
          expect(a, where(e)).not.toBe('dynamodb:*');
          expect(a, where(e)).not.toBe('dynamodb:scan');
          expect(a.startsWith('dynamodb:partiql'), where(e)).toBe(false);
        }
        expect(s.NotAction, where(e)).toBeUndefined();
      }
    }
    expect(statements).toBeGreaterThan(0);
  });

  it('[PFR-012] every AWS::Events::Rule is env-scoped on the shared default bus (CF-1, EnvScopedRule)', () => {
    const rules = ofType(entries, 'AWS::Events::Rule');
    for (const r of rules) {
      expect(prop(r, 'ScheduleExpression'), `${where(r)}: use Scheduler`).toBeUndefined();
      expect(prop(r, 'EventBusName'), `${where(r)} must use the default bus`).toBeUndefined();
      expect(text(prop(r, 'Name')), where(r)).toContain(`"${prefix}`);
    }
    let constructs = 0;
    for (const stack of result.stackList) {
      for (const child of stack.node.findAll()) {
        if (!(child instanceof CfnRule)) continue;
        const parent = child.node.scope;
        expect(parent instanceof EnvScopedRule, `${child.node.path} must be an EnvScopedRule`).toBe(
          true,
        );
        const rule = parent as EnvScopedRule;
        const resolved: unknown = stack.resolve(child.eventPattern);
        const ruleName = String(stack.resolve(child.name));
        expect(() => {
          assertEnvScopedPattern(config, ruleName, resolved, rule.envField);
        }).not.toThrow();
        constructs += 1;
      }
    }
    expect(constructs).toBe(rules.length);
  });

  it('[PFR-002] every Scheduler schedule, alarm, budget, queue and topic has an explicit env-prefixed name', () => {
    const types = [
      'AWS::Scheduler::Schedule',
      'AWS::Scheduler::ScheduleGroup',
      'AWS::CloudWatch::Alarm',
      'AWS::Budgets::Budget',
      'AWS::SQS::Queue',
      'AWS::SNS::Topic',
    ];
    for (const e of ofType(entries, ...types)) {
      const path = NAME_PATH[e.res.Type] ?? [];
      const value = prop(e, ...path);
      expect(value, `${where(e)} needs an explicit name`).toBeDefined();
      expect(text(value), where(e)).toContain(`"${prefix}`);
    }
  });

  it('[PFR-002] [NFR-013] no string of the other env appears in any template', () => {
    const other = env === 'dev' ? 'prod' : 'dev';
    const cap = other.charAt(0).toUpperCase() + other.slice(1);
    const needles = [
      `truffe-pet-health-${other}`,
      `/truffe-pet-health/${other}/`,
      `TruffePetHealth-${cap}`,
      `Truffe/${other}`,
      `tph${other}`,
    ];
    for (const [stackId, template] of Object.entries(result.templates)) {
      const body = JSON.stringify(template.toJSON());
      for (const needle of needles) {
        expect(body.includes(needle), `${stackId} contains ${needle}`).toBe(false);
      }
    }
  });

  it('[PFR-007] [NFR-009] no public S3: every bucket blocks public access, enforces TLS and never grants "*" Allow', () => {
    const buckets = ofType(entries, 'AWS::S3::Bucket');
    expect(buckets.length).toBeGreaterThan(0);
    const policies = ofType(entries, 'AWS::S3::BucketPolicy');
    for (const b of buckets) {
      expect(prop(b, 'PublicAccessBlockConfiguration'), where(b)).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
      expect(prop(b, 'WebsiteConfiguration'), where(b)).toBeUndefined();
      expect(prop(b, 'AccessControl'), where(b)).not.toBe('PublicRead');
      const policy = policies.find(
        (p) =>
          b.stackId === p.stackId && text(prop(p, 'Bucket')).includes(`"Ref":"${b.logicalId}"`),
      );
      expect(policy, `${where(b)} has no bucket policy (enforceSSL)`).toBeDefined();
      const ssl = statementsOf(policy?.res.Properties).some(
        (s) =>
          s.Effect === 'Deny' &&
          text(s.Condition).includes('"aws:SecureTransport":"false"') &&
          asList(s.Action).some((a) => a.includes('s3:*')),
      );
      expect(ssl, `${where(b)} must deny non-TLS requests`).toBe(true);
    }
    for (const p of policies) {
      for (const s of statementsOf(p.res.Properties)) {
        if (s.Effect !== 'Allow') continue;
        const principal = text(s.Principal);
        expect(principal === '"*"' || principal.includes('"AWS":"*"'), where(p)).toBe(false);
      }
    }
  });

  it('[NFR-013] no secret in Lambda environment variables (names, literals or dynamic references)', () => {
    const sensitiveName =
      /(SECRET|PASSWORD|PASSWD|TOKEN|PRIVATE_?KEY|API_?KEY|ACCESS_?KEY|CREDENTIAL)/i;
    const safeSuffix = /(_ARN|_NAME|_PARAM|_PARAMETER|_PATH|_ID)$/i;
    const literalSecret = /(AKIA[0-9A-Z]{16}|-----BEGIN|\{\{resolve:(secretsmanager|ssm-secure))/;
    for (const f of ofType(entries, 'AWS::Lambda::Function')) {
      const vars = (prop(f, 'Environment', 'Variables') ?? {}) as Record<string, unknown>;
      for (const [k, v] of Object.entries(vars)) {
        expect(
          sensitiveName.test(k) && !safeSuffix.test(k),
          `${where(f)} env var ${k} looks like a secret`,
        ).toBe(false);
        expect(literalSecret.test(text(v)), `${where(f)} env var ${k} holds a secret`).toBe(false);
      }
    }
  });

  it('[NFR-031] [PFR-006] [SC-005] DynamoDB: no auto scaling anywhere; dev stays within the 25 RCU / 25 WCU free tier', () => {
    expect(
      entries.filter((e) => e.res.Type.startsWith('AWS::ApplicationAutoScaling::')).map(where),
    ).toEqual([]);
    if (env !== 'dev') return;
    const tables = ofType(entries, 'AWS::DynamoDB::Table');
    expect(tables.length).toBeGreaterThan(0);
    let rcu = 0;
    let wcu = 0;
    const add = (e: Entry, pt: unknown): void => {
      const t = pt as { ReadCapacityUnits?: number; WriteCapacityUnits?: number } | undefined;
      expect(t, `${where(e)} must be provisioned (on-demand is billed)`).toBeDefined();
      rcu += t?.ReadCapacityUnits ?? 0;
      wcu += t?.WriteCapacityUnits ?? 0;
    };
    for (const t of tables) {
      expect(prop(t, 'BillingMode'), where(t)).not.toBe('PAY_PER_REQUEST');
      add(t, prop(t, 'ProvisionedThroughput'));
      const gsis = (prop(t, 'GlobalSecondaryIndexes') ?? []) as {
        ProvisionedThroughput?: unknown;
      }[];
      for (const g of gsis) add(t, g.ProvisionedThroughput);
    }
    expect(rcu).toBeLessThanOrEqual(25);
    expect(wcu).toBeLessThanOrEqual(25);
  });

  it('[NFR-009] [PFR-013] public route allow-list: only the 5 listed routes have AuthorizationType NONE, dev has exactly those', () => {
    const publicKeys = [
      HEALTH_ROUTE_KEY,
      SIGN_UP_ROUTE_KEY,
      RESEND_CODE_ROUTE_KEY,
      UNSUBSCRIBE_ROUTE_KEY,
      PUBLIC_RULES_ROUTE_KEY,
    ].sort();
    const routes = ofType(entries, 'AWS::ApiGatewayV2::Route');
    const publicRoutes = routes
      .filter((r) => prop(r, 'AuthorizationType') === 'NONE')
      .map((r) => String(prop(r, 'RouteKey')));
    for (const key of publicRoutes) expect(publicKeys, `public route ${key}`).toContain(key);
    if (env === 'dev') expect([...publicRoutes].sort()).toEqual(publicKeys);
    for (const r of routes) {
      if (prop(r, 'AuthorizationType') !== 'NONE') {
        expect(prop(r, 'AuthorizationType'), where(r)).toBe('JWT');
      }
    }
  });

  it('[NFR-009] [NFR-013] [PFR-016] every Cognito user pool: ESSENTIALS tier (V2 pre-token trigger), MFA OPTIONAL with TOTP only, no SMS, no advanced security add-on', () => {
    const pools = ofType(entries, 'AWS::Cognito::UserPool');
    if (env === 'dev') expect(pools.length).toBeGreaterThan(0);
    for (const p of pools) {
      expect(prop(p, 'UserPoolTier'), where(p)).toBe('ESSENTIALS');
      expect(prop(p, 'MfaConfiguration'), where(p)).toBe('OPTIONAL');
      expect(prop(p, 'EnabledMfas') ?? [], where(p)).toEqual(['SOFTWARE_TOKEN_MFA']);
      expect(prop(p, 'SmsConfiguration'), where(p)).toBeUndefined();
      // Advanced security / threat protection (Plus) would cost per MAU: never.
      expect(prop(p, 'UserPoolAddOns'), where(p)).toBeUndefined();
      const lc = prop(p, 'LambdaConfig') as Record<string, unknown> | undefined;
      expect(
        (lc?.PreTokenGenerationConfig as { LambdaVersion?: string } | undefined)?.LambdaVersion,
        where(p),
      ).toBe('V2_0');
    }
  });

  it('[NFR-031] [NFR-009] no AWS::WAFv2::* resource (no fixed-cost WAF web ACL)', () => {
    expect(entries.filter((e) => e.res.Type.startsWith('AWS::WAFv2::')).map(where)).toEqual([]);
  });

  it('[NFR-009] every truffe-pet-health-<env>-cognito-* Lambda has timeout <= 5 s', () => {
    const fns = ofType(entries, 'AWS::Lambda::Function').filter((f) =>
      text(prop(f, 'FunctionName')).includes(`"truffe-pet-health-${env}-cognito-`),
    );
    if (env === 'dev') expect(fns.length).toBeGreaterThan(0);
    for (const f of fns) {
      expect(prop(f, 'Timeout') as number, where(f)).toBeLessThanOrEqual(5);
    }
  });

  it('[PLT-01] [NFR-013] cdk-nag: no unsuppressed error annotation on any stack', () => {
    for (const stack of result.stackList) {
      const errors = Annotations.fromStack(stack).findError('*', Match.anyValue());
      expect(
        errors.map((e) => `${e.id}: ${text(e.entry.data)}`),
        stack.node.id,
      ).toEqual([]);
    }
  });
});

// --- 010 owner cost rules (SC-010-006) ---------------------------------------------------------------------
// Baseline of the 009 slice: every stack together. 010 adds exactly ONE DynamoDB event source mapping (CD-1, the main
// table stream) and one queue (trip-reevaluation-failed, no consumer). Nothing else of these types.
const BASELINE_009 = {
  alarms: 12,
  schedules: 4,
  sqsMappings: 1,
  ddbMappings: 0,
  queues: undefined,
} as const;

describe.each(['dev', 'prod'] as const)(
  '010 travel: standing-cost invariants (SC-010-006), %s',
  (mode) => {
    const result = synth({ env: mode, allowNoDomain: mode === 'prod' });
    const all = allResources(result);
    const mappings = ofType(all, 'AWS::Lambda::EventSourceMapping');
    const isDdb = (e: Entry): boolean => text(prop(e, 'EventSourceArn')).includes('StreamArn');
    const tripQueue = (e: Entry): boolean =>
      text(prop(e, 'QueueName')).includes('trip-reevaluation-failed');

    it('exactly one new DynamoDB event source mapping, on the stream, with the CD-1 settings and 4 filters', () => {
      // 011 adds the second stream consumer (metrics-aggregator, asserted in metrics.test.ts): select by failure queue.
      const ddb = mappings
        .filter(isDdb)
        .filter((e) => text(prop(e, 'DestinationConfig')).includes('TripReevaluationFailedQueue'));
      expect(ddb).toHaveLength(1);
      expect(mappings.length - mappings.filter(isDdb).length).toBe(BASELINE_009.sqsMappings);
      const e = ddb[0]!;
      expect(prop(e, 'BatchSize')).toBe(50);
      expect(prop(e, 'MaximumBatchingWindowInSeconds')).toBe(5);
      expect(prop(e, 'ParallelizationFactor')).toBe(1);
      expect(prop(e, 'BisectBatchOnFunctionError')).toBe(true);
      expect(prop(e, 'MaximumRetryAttempts')).toBe(5);
      expect(prop(e, 'MaximumRecordAgeInSeconds')).toBe(86_400);
      expect(prop(e, 'FunctionResponseTypes')).toEqual(['ReportBatchItemFailures']);
      expect(prop(e, 'FilterCriteria', 'Filters') as unknown[]).toHaveLength(4);
    });

    it('no new CloudWatch alarm, no Scheduler schedule beyond 009, no SQS event source mapping beyond 007', () => {
      expect(ofType(all, 'AWS::CloudWatch::Alarm')).toHaveLength(BASELINE_009.alarms);
      expect(ofType(all, 'AWS::Scheduler::Schedule')).toHaveLength(BASELINE_009.schedules);
      expect(
        mappings.filter(
          (e) => !isDdb(e) && text(prop(e, 'EventSourceArn')).includes('trip-reevaluation'),
        ),
      ).toEqual([]);
      expect(ofType(all, 'AWS::Logs::MetricFilter')).toHaveLength(0);
    });

    it('the only new queue is trip-reevaluation-failed (SSE-SQS, 14 days, no consumer); no mapping reads it', () => {
      const queues = ofType(all, 'AWS::SQS::Queue').filter(tripQueue);
      expect(queues).toHaveLength(1);
      expect(prop(queues[0]!, 'SqsManagedSseEnabled')).toBe(true);
      expect(prop(queues[0]!, 'MessageRetentionPeriod')).toBe(1_209_600);
      for (const m of mappings)
        expect(text(prop(m, 'EventSourceArn'))).not.toContain('TripReevaluationFailed');
    });

    it('the travel functions have no reserved or provisioned concurrency; no alias, no custom metric namespace policy', () => {
      for (const f of ofType(all, 'AWS::Lambda::Function')) {
        expect(prop(f, 'ReservedConcurrentExecutions'), where(f)).toBeUndefined();
      }
      expect(ofType(all, 'AWS::Lambda::ProvisionedConcurrencyConfig')).toHaveLength(0);
      expect(ofType(all, 'AWS::Lambda::Alias')).toHaveLength(0);
    });
  },
);
