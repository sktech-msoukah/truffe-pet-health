// 008 AI governance and feedback, infrastructure (T025): `api-feedback` and its 5 routes, the exact role statements
// (iam-precheck F-1..F-4), the `api-admin` and `api-imports` changes, the AI env on the three AI readers, the dashboard
// widget and the owner cost rules. Every grant a code path needs is asserted here (D21).
// [US-050] [US-067] [US-072] [FR-196] [FR-199] [FR-212] [NFR-011] [NFR-013] [NFR-017] [NFR-031]
import { type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  API_FEEDBACK_MEMORY_MB,
  API_FEEDBACK_TIMEOUT_SECONDS,
  FEEDBACK_COGNITO_ACTIONS,
  FEEDBACK_LEADING_KEYS,
  FEEDBACK_READ_ACTIONS,
  FEEDBACK_WRITE_ACTIONS,
  FEEDBACK_WRITE_LEADING_KEYS,
  FEEDBACK_ROUTES,
  FEEDBACK_SIDS,
} from '../lib/constructs/feedback.ts';
import { aiDefaultsEnv, allowedModelsEnv, IMPORTS_ROUTES } from '../lib/constructs/imports.ts';
import { ADMIN_LEADING_KEYS, ADMIN_ROUTES } from '../lib/stacks/api-stack.ts';
import { synth } from './helpers/synth.ts';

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

/** Functions that may read `vault/*` or `imports/*` objects: 006 and 007 owners plus the FR-212 exception. */
const EXPECTED_PAGE_READERS = [
  'api-documents',
  'api-feedback',
  'api-imports',
  'doc-processor',
  'export-worker',
  'import-worker',
];

for (const mode of ['dev', 'prod'] as const) {
  const prefix = `truffe-pet-health-${mode}`;

  describe(`008 governance and feedback infrastructure, ${mode}`, () => {
    const result = synth({ env: mode, allowNoDomain: mode === 'prod' });
    const { config } = result;
    const api = result.template('Api');
    const workflows = result.template('Workflows');
    const feedback = functionNamed(api, `${prefix}-api-feedback`);
    const admin = functionNamed(api, `${prefix}-api-admin`);
    const imports = functionNamed(api, `${prefix}-api-imports`);
    const worker = functionNamed(workflows, `${prefix}-import-worker`);
    const st = statementsOf(api, feedback);
    const bySid = (sid: string): Statement => {
      const found = st.filter((s) => s.Sid === sid);
      expect(found, sid).toHaveLength(1);
      return found[0]!;
    };
    const allowed = st.filter((s) => s.Effect === 'Allow');

    // --- api-feedback: function ---------------------------------------------------------------------
    it('[NFR-031] api-feedback: 512 MB, 10 s, arm64, Node 22, active tracing, no reserved concurrency, explicit name, Powertools env', () => {
      expect(feedback).toMatchObject({
        MemorySize: API_FEEDBACK_MEMORY_MB,
        Timeout: API_FEEDBACK_TIMEOUT_SECONDS,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
      });
      expect(API_FEEDBACK_MEMORY_MB).toBe(512);
      expect(API_FEEDBACK_TIMEOUT_SECONDS).toBe(10);
      expect(feedback.TracingConfig).toEqual({ Mode: 'Active' });
      expect(feedback.ReservedConcurrentExecutions).toBeUndefined();
      expect(JSON.stringify(feedback)).not.toContain('ProvisionedConcurrency');
      expect(env(feedback)).toMatchObject({ APP_ENV: mode });
      expect(env(feedback).POWERTOOLS_SERVICE_NAME).toBe('api-feedback');
    });

    it('[NFR-011] api-feedback env: tables, documents bucket and user pool; no secret, no AI env', () => {
      const e = env(feedback);
      expect(Object.keys(e)).toEqual(
        expect.arrayContaining([
          'MAIN_TABLE_NAME',
          'AUDIT_TABLE_NAME',
          'DOCUMENTS_BUCKET',
          'USER_POOL_ID',
        ]),
      );
      expect(e.AI_DEFAULTS).toBeUndefined();
      expect(e.AI_ALLOWED_MODELS).toBeUndefined();
    });

    it('[NFR-020] api-feedback log group keeps 30 days', () => {
      const group = entries(api, 'AWS::Logs::LogGroup').find(
        ([, g]) => props(g).LogGroupName === `/aws/lambda/${prefix}-api-feedback`,
      );
      expect(group).toBeDefined();
      expect(props(group![1]).RetentionInDays).toBe(30);
    });

    it('[NFR-009] the 5 feedback routes exist once, each on the JWT authorizer, and nothing else lives under /v1/feedback or /v1/admin/feedback', () => {
      expect(FEEDBACK_ROUTES).toHaveLength(5);
      const routes = entries(api, 'AWS::ApiGatewayV2::Route').map(([, r]) => props(r));
      for (const { method, path } of FEEDBACK_ROUTES) {
        const found = routes.filter((r) => r.RouteKey === `${method} ${path}`);
        expect(found, `${method} ${path}`).toHaveLength(1);
        expect(found[0]!.AuthorizationType).toBe('JWT');
        expect(found[0]!.AuthorizerId).toBeDefined();
      }
      const own = routes.filter((r) => /\/v1\/(admin\/)?feedback/.test(String(r.RouteKey)));
      expect(own).toHaveLength(5);
    });

    // --- api-feedback: grants (F-1, F-2) ------------------------------------------------------------
    it('[NFR-013] F-1: main reads = exact actions, table ARN only, LeadingKeys [USER#*, IMPORT#*, RATE#*] plus the Null guard', () => {
      expect([...FEEDBACK_LEADING_KEYS]).toEqual(['USER#*', 'IMPORT#*', 'RATE#*']);
      const main = bySid(FEEDBACK_SIDS.main);
      expect(actionsOf(main).sort()).toEqual([...FEEDBACK_READ_ACTIONS].sort());
      expect(resourcesOf(main)).toHaveLength(1);
      expect(resourcesOf(main)[0]).not.toContain('/index/');
      expect(main.Condition).toEqual({
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...FEEDBACK_LEADING_KEYS] },
        Null: { 'dynamodb:LeadingKeys': 'false' },
      });
    });

    it('[NFR-013] L-1: main writes (PutItem, UpdateItem) never include IMPORT#*; Null guard kept; table ARN only', () => {
      expect([...FEEDBACK_WRITE_LEADING_KEYS]).toEqual(['USER#*', 'RATE#*']);
      const writes = bySid(FEEDBACK_SIDS.mainWrite);
      expect(actionsOf(writes).sort()).toEqual([...FEEDBACK_WRITE_ACTIONS].sort());
      expect(resourcesOf(writes)).toHaveLength(1);
      expect(resourcesOf(writes)[0]).not.toContain('/index/');
      expect(writes.Condition).toEqual({
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...FEEDBACK_WRITE_LEADING_KEYS] },
        Null: { 'dynamodb:LeadingKeys': 'false' },
      });
      expect(JSON.stringify(writes)).not.toContain('IMPORT#');
      // No other statement grants a write on the main table.
      const writers = allowed.filter((s) =>
        actionsOf(s).some((a) => /dynamodb:(PutItem|UpdateItem)/.test(a)),
      );
      expect(writers.map((s) => s.Sid).sort()).toEqual(
        [FEEDBACK_SIDS.audit, FEEDBACK_SIDS.mainWrite].sort(),
      );
    });

    it('[NFR-013] F-2: GSI2 Query only, on index/GSI2 only, no condition (KEYS_ONLY index)', () => {
      const gsi = bySid(FEEDBACK_SIDS.gsi2);
      expect(actionsOf(gsi)).toEqual(['dynamodb:Query']);
      expect(gsi.Condition).toBeUndefined();
      expect(resourcesOf(gsi)).toHaveLength(1);
      expect(resourcesOf(gsi)[0]).toMatch(/\/index\/GSI2$/);
    });

    it('[NFR-013] [FR-194] audit statement: PutItem only, on the audit table ARN, no index, no Query', () => {
      const audit = bySid(FEEDBACK_SIDS.audit);
      expect(actionsOf(audit)).toEqual(['dynamodb:PutItem']);
      expect(audit.Condition).toBeUndefined();
      expect(resourcesOf(audit)).toHaveLength(1);
      expect(resourcesOf(audit)[0]).not.toContain('/index/');
      // The audit ARN is not the main table ARN.
      expect(JSON.stringify(audit.Resource)).toContain('Audit');
      expect(JSON.stringify(bySid(FEEDBACK_SIDS.main).Resource)).not.toContain('Audit');
    });

    it('[FR-212] [NFR-013] S3: GetObject on imports/*/pages/* and vault/*/pages/* of the documents bucket, nothing else', () => {
      const pages = bySid(FEEDBACK_SIDS.pages);
      expect(actionsOf(pages)).toEqual(['s3:GetObject']);
      expect(pages.Condition).toBeUndefined();
      const resources = resourcesOf(pages);
      expect(resources).toHaveLength(2);
      expect(resources.map((r) => r.replace(/^.*?\//, ''))).toEqual([
        'imports/*/pages/*',
        'vault/*/pages/*',
      ]);
      // Only the s3 statement of the role.
      const s3 = allowed.filter((s) => actionsOf(s).some((a) => a.startsWith('s3:')));
      expect(s3).toHaveLength(1);
    });

    it('[NFR-013] KMS: Decrypt only, user-content key, ViaService s3.<region>', () => {
      const kms = bySid(FEEDBACK_SIDS.kms);
      expect(actionsOf(kms)).toEqual(['kms:Decrypt']);
      expect(kms.Condition).toEqual({
        StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` },
      });
      expect(resourcesOf(kms)).toHaveLength(1);
    });

    it('[NFR-011] SSM: GetParameter on cursor-hmac-key and email-hmac-key only', () => {
      const ssm = bySid(FEEDBACK_SIDS.ssm);
      expect(actionsOf(ssm)).toEqual(['ssm:GetParameter']);
      expect(resourcesOf(ssm).map((r) => r.replace(/^.*parameter/, ''))).toEqual([
        `/truffe-pet-health/${mode}/api/cursor-hmac-key`,
        `/truffe-pet-health/${mode}/api/email-hmac-key`,
      ]);
    });

    it('[NFR-013] staff guard: Cognito AdminGetUser and AdminListGroupsForUser on the user pool only', () => {
      const cognito = bySid(FEEDBACK_SIDS.cognito);
      expect(actionsOf(cognito).sort()).toEqual([...FEEDBACK_COGNITO_ACTIONS].sort());
      expect(resourcesOf(cognito)).toHaveLength(1);
    });

    it('[NFR-013] F-2 negatives: no PutObject*, tagging, DeleteObject, ListBucket, Bedrock, SES, Scan, DeleteItem, BatchWrite, Condition check, invoke, states', () => {
      const actions = allowed.flatMap(actionsOf);
      const banned = [
        /^s3:(PutObject|Delete|ListBucket|ListAllMyBuckets|GetObjectVersion|GetObjectTagging|PutObjectTagging)/,
        /^s3:\*$/,
        /^bedrock:/,
        /^ses:/,
        /^dynamodb:(Scan|DeleteItem|BatchWriteItem|ConditionCheckItem|PartiQL|\*)/,
        /^kms:(GenerateDataKey|Encrypt|\*|ReEncrypt)/,
        /^lambda:/,
        /^states:/,
        /^sqs:/,
        /^events:/,
        /^cognito-idp:Admin(Add|Remove|Disable|Enable|Set|Delete|Update|Initiate|Respond|UserGlobal)/,
      ];
      for (const action of actions) {
        for (const re of banned) expect(action, action).not.toMatch(re);
      }
      // Whatever is not one of the 7 documented statements is a platform statement (X-Ray, logs).
      const documented = Object.values(FEEDBACK_SIDS);
      for (const s of allowed.filter((x) => !documented.includes(x.Sid as never))) {
        expect(actionsOf(s).every((a) => a.startsWith('xray:') || a.startsWith('logs:'))).toBe(
          true,
        );
      }
      // DynamoDB Query and PutItem never reach pet, config, spend or deletion partitions: the only unconditioned
      // DynamoDB statements are the GSI2 query and the audit put.
      const unconditioned = allowed.filter(
        (s) => s.Condition === undefined && actionsOf(s).some((a) => a.startsWith('dynamodb:')),
      );
      expect(unconditioned.map((s) => s.Sid).sort()).toEqual(
        [FEEDBACK_SIDS.audit, FEEDBACK_SIDS.gsi2].sort(),
      );
    });

    it('[NFR-013] every role keeps the permissions boundary (api-feedback included)', () => {
      const role = entries(api, 'AWS::IAM::Role').find(([id]) => id === roleIdOf(feedback));
      expect(role).toBeDefined();
      expect(props(role![1]).PermissionsBoundary).toBeDefined();
    });

    // --- F-4: the FR-212 exception is unique -------------------------------------------------------------
    it('[FR-212] F-4: only api-feedback gains s3:GetObject on pages/*; no staff-facing role reads vault/* or imports/*; bucket policy has no PrincipalArn exemption', () => {
      const adminStatements = statementsOf(api, admin);
      expect(
        adminStatements.filter(
          (s) => s.Effect === 'Allow' && actionsOf(s).some((a) => /^(s3:Get|kms:Decrypt)/.test(a)),
        ),
      ).toHaveLength(0);
      // Roles that read page renditions of vault/* or imports/*: the 006/007 owners and api-feedback, no one else.
      const readers = new Set<string>();
      for (const template of [api, workflows]) {
        const roleToFn = new Map(
          entries(template, 'AWS::Lambda::Function').map(([, f]) => [
            roleIdOf(props(f)),
            String(props(f).FunctionName).replace(`${prefix}-`, ''),
          ]),
        );
        for (const [, policy] of entries(template, 'AWS::IAM::Policy')) {
          const doc = (props(policy).PolicyDocument as { Statement: Statement[] }).Statement;
          const reads = doc.some(
            (s) =>
              s.Effect === 'Allow' &&
              actionsOf(s).includes('s3:GetObject') &&
              resourcesOf(s).some((r) => /\/(vault|imports)\//.test(r)),
          );
          if (!reads) continue;
          for (const role of asArray(
            (props(policy).Roles as { Ref: string }[]).map((r) => r.Ref),
          )) {
            const name = roleToFn.get(role);
            if (name !== undefined) readers.add(name);
          }
        }
      }
      expect([...readers].sort()).toEqual(EXPECTED_PAGE_READERS);
      const data = result.template('Data');
      for (const [, policy] of entries(data, 'AWS::S3::BucketPolicy')) {
        // The scan gate exempts the scanner and doc-processor roles only (006/007); api-feedback is never an exemption.
        const body = JSON.stringify(props(policy));
        expect(body).not.toMatch(/feedback/i);
        for (const st of (props(policy).PolicyDocument as { Statement: Statement[] }).Statement) {
          if (JSON.stringify(st.Condition ?? {}).includes('aws:PrincipalArn')) {
            expect(JSON.stringify(st.Condition)).toMatch(/scanner|doc-processor|av-scan/i);
          }
        }
      }
    });

    // --- api-admin (F-3) ---------------------------------------------------------------------------------
    it('[FR-196] [FR-191] F-3 (011 FU8-04): api-admin write LeadingKeys no longer hold AISPEND#* (read-only statement); no Bedrock, S3 or documents KMS; 15 routes on the JWT authorizer', () => {
      expect([...ADMIN_LEADING_KEYS]).toEqual(['USER#*', 'DELETION#*', 'RATE#*', 'CONFIG#*']);
      const statements = statementsOf(api, admin);
      const conditioned = statements.filter(
        (s) => s.Condition?.['ForAllValues:StringLike'] !== undefined && s.Sid === undefined,
      );
      expect(conditioned).toHaveLength(1);
      expect(conditioned[0]!.Condition).toEqual({
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...ADMIN_LEADING_KEYS] },
        Null: { 'dynamodb:LeadingKeys': 'false' },
      });
      const actions = statements.flatMap(actionsOf);
      expect(actions.some((a) => /^(bedrock|s3|kms):/.test(a))).toBe(false);
      expect(actions).not.toContain('dynamodb:DeleteItem');
      expect(actions).not.toContain('dynamodb:TransactWriteItems');
      expect(ADMIN_ROUTES).toHaveLength(15);
      const routes = entries(api, 'AWS::ApiGatewayV2::Route').map(([, r]) => props(r));
      for (const key of ['GET /v1/admin/ai-config', 'PUT /v1/admin/ai-config']) {
        const found = routes.filter((r) => r.RouteKey === key);
        expect(found, key).toHaveLength(1);
        expect(found[0]!.AuthorizationType).toBe('JWT');
      }
      // The audit statement stays append and read only (the boundary denies Update/Delete/BatchWrite on it).
      const auditStatements = statements.filter((s) =>
        JSON.stringify(s.Resource).includes('Audit'),
      );
      for (const s of auditStatements) {
        expect(actionsOf(s).some((a) => /Update|Delete|BatchWrite/.test(a))).toBe(false);
      }
    });

    // --- api-imports ------------------------------------------------------------------------------------
    it('[US-050] [FR-148] GET /v1/me/import-allowance is on api-imports and the JWT authorizer; the item actions need no new grant', () => {
      expect(IMPORTS_ROUTES.map((r) => `${r.method} ${r.path}`)).toContain(
        'GET /v1/me/import-allowance',
      );
      const route = entries(api, 'AWS::ApiGatewayV2::Route')
        .map(([, r]) => props(r))
        .filter((r) => r.RouteKey === 'GET /v1/me/import-allowance');
      expect(route).toHaveLength(1);
      expect(route[0]!.AuthorizationType).toBe('JWT');
      const reads = statementsOf(api, imports).filter(
        (s) =>
          s.Effect === 'Allow' &&
          actionsOf(s).includes('dynamodb:GetItem') &&
          s.Condition === undefined,
      );
      expect(reads.length).toBeGreaterThan(0);
    });

    // --- AI env on the three readers (T010) --------------------------------------------------------------
    it('[FR-196] [FR-197] AI_DEFAULTS, AI_ALLOWED_MODELS and APP_ENV are present and identical on api-imports, api-admin and import-worker', () => {
      const defaults = aiDefaultsEnv(config);
      expect(JSON.parse(defaults)).toEqual({
        defaultModelId: config.ai.defaultModelId,
        monthlyImportQuota: config.imports.monthlyImportQuota,
        spendCapMicroUsd: config.ai.spendCapDefaultMicroUsd,
        spendCapMaxMicroUsd: config.ai.spendCapMaxMicroUsd,
        fileLimits: { maxFiles: 10, maxPages: 30 },
      });
      for (const fn of [imports, admin, worker]) {
        const e = env(fn);
        expect(e.AI_DEFAULTS, String(fn.FunctionName)).toBe(defaults);
        expect(e.AI_ALLOWED_MODELS, String(fn.FunctionName)).toBe(allowedModelsEnv(config.ai));
        expect(e.APP_ENV, String(fn.FunctionName)).toBe(mode);
      }
    });

    it('[NFR-027] [NFR-017] AI_ALLOWED_MODELS matches the IAM narrowing list (profiles and foundation models) and keeps the benchmark records', () => {
      const models = JSON.parse(env(worker).AI_ALLOWED_MODELS!) as {
        modelId: string;
        foundationModelId: string;
        benchmark?: unknown;
      }[];
      expect(models).toEqual(JSON.parse(JSON.stringify(config.ai.allowedModels)));
      expect(models.some((m) => m.benchmark !== undefined)).toBe(
        config.ai.allowedModels.some((m) => m.benchmark !== undefined),
      );
      const bedrock = statementsOf(workflows, worker).filter((s) =>
        actionsOf(s).includes('bedrock:InvokeModel'),
      );
      const arns = bedrock.flatMap(resourcesOf).join('\n');
      for (const m of models) {
        expect(arns).toContain(m.modelId);
        expect(arns).toContain(m.foundationModelId);
      }
      // api-imports and api-admin read the list but never call Bedrock.
      for (const fn of [imports, admin]) {
        expect(
          statementsOf(api, fn).some((s) => actionsOf(s).some((a) => a.startsWith('bedrock:'))),
        ).toBe(false);
      }
    });

    // --- dashboard and cost rules ---------------------------------------------------------------------------
    it('[NFR-029] the operator dashboard has the AI governance Logs Insights widget', () => {
      const obs = result.template('Observability');
      const dash = entries(obs, 'AWS::CloudWatch::Dashboard');
      expect(dash).toHaveLength(1);
      const body = JSON.stringify(props(dash[0]![1]).DashboardBody);
      expect(body).toContain('AiSpendThresholdCrossed');
      expect(body).toContain('AiConfigActiveModelInvalid');
    });
  });
}

// --- owner cost rules versus 007 (CD-1, CD-2 OFF) ---------------------------------------------------------
/**
 * Counts of the 007 slice (HEAD before 008), over every stack of one synth: 008 adds none of these (owner cost rules,
 * CD-1 and CD-2 are OFF). A new alarm, metric filter, schedule, state machine or event source mapping fails here.
 */
const BASELINE_007 = {
  dev: { alarms: 12, metricFilters: 0, schedules: 3, stateMachines: 2, mappings: 1 },
  prod: { alarms: 12, metricFilters: 0, schedules: 3, stateMachines: 2, mappings: 1 },
} as const;

describe('008 owner cost rules: no new alarm, metric filter, schedule, state machine, event source mapping or concurrency', () => {
  for (const mode of ['dev', 'prod'] as const) {
    it(`[NFR-031] ${mode}: counts equal the 007 baseline; no 008 resource of those types; no concurrency setting`, () => {
      const result = synth({ env: mode, allowNoDomain: mode === 'prod' });
      const all = result.stackList.map((s) =>
        result.template(s.node.id.split('-').pop() as Parameters<typeof result.template>[0]),
      );
      const count = (type: string): number => all.reduce((n, t) => n + entries(t, type).length, 0);
      const counts = {
        alarms: count('AWS::CloudWatch::Alarm'),
        metricFilters: count('AWS::Logs::MetricFilter'),
        schedules: count('AWS::Scheduler::Schedule'),
        stateMachines: count('AWS::StepFunctions::StateMachine'),
        mappings: count('AWS::Lambda::EventSourceMapping'),
      };
      // 009 adds exactly one schedule (CD-1, `rules-staleness`, asserted in rules.test.ts); nothing else of these types.
      expect(counts).toEqual({
        ...BASELINE_007[mode],
        schedules: BASELINE_007[mode].schedules + 1,
        // 010 adds one DynamoDB stream mapping (CD-1, trip-reevaluator; asserted in travel.test.ts), 011 a second one
        // (CD-1, metrics-aggregator; asserted in metrics.test.ts).
        mappings: BASELINE_007[mode].mappings + 2,
      });
      for (const t of all) {
        for (const type of [
          'AWS::CloudWatch::Alarm',
          'AWS::Logs::MetricFilter',
          'AWS::Scheduler::Schedule',
          'AWS::StepFunctions::StateMachine',
        ]) {
          for (const [, r] of entries(t, type)) {
            expect(JSON.stringify(r), type).not.toMatch(/feedback|ai-config|AiSpend|AiConfig/i);
          }
        }
        for (const [, fn] of entries(t, 'AWS::Lambda::Function')) {
          expect(
            props(fn).ReservedConcurrentExecutions,
            String(props(fn).FunctionName),
          ).toBeUndefined();
          expect(JSON.stringify(props(fn))).not.toContain('ProvisionedConcurrency');
        }
        expect(entries(t, 'AWS::Lambda::Alias')).toHaveLength(0);
        expect(entries(t, 'AWS::Lambda::ProvisionedConcurrencyConfig')).toHaveLength(0);
      }
    });
  }
});
