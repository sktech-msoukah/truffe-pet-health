// 007 AI import and review, infrastructure (T027, ADR-0019): api-imports and its 14 routes, import-worker, the
// Bedrock statements, imports-failed, the scan-completed-imports rule, the doc-processor and purge grants, the
// extractor-mode parameter and the owner cost rules. Every grant a code path needs is asserted here (D21).
// [NFR-003] [NFR-011] [NFR-012] [NFR-013] [NFR-017] [NFR-027] [NFR-031] [NFR-035] [FR-123] [FR-133]
import { type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { devConfig, prodConfig } from '../config/index.ts';
import { envConfigSchema } from '../config/schema.ts';
import {
  aiConfigVersion,
  allowedModelsEnv,
  API_IMPORTS_TABLE_ACTIONS,
  BEDROCK_SIDS,
  IMPORT_CREATE_ROUTE_KEY,
  IMPORT_STAGING_KEY_WILDCARD,
  IMPORTS_ROUTES,
} from '../lib/constructs/imports.ts';
import { synth } from './helpers/synth.ts';

type Json = Record<string, unknown>;
interface Statement {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

const ACCOUNT = '000000000000';
const entries = (template: Template, type: string): [string, Json][] =>
  Object.entries(template.findResources(type) as Record<string, Json>);
const props = (r: Json): Json => r.Properties as Json;
const asArray = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

/** A template value as one comparable string: `Fn::Join` is flattened, any other intrinsic becomes `<Name>`. */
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
/** Resources of a statement as flat strings; a leading intrinsic (the bucket or table ARN) becomes `<ref>`. */
const resourcesOf = (st: Statement): string[] => asArray(st.Resource).map(flat);
const actionsOf = (st: Statement): string[] => asArray(st.Action);

function functionNamed(template: Template, name: string): Json {
  const found = entries(template, 'AWS::Lambda::Function').filter(
    ([, r]) => props(r).FunctionName === name,
  );
  expect(found, name).toHaveLength(1);
  return props(found[0]![1]);
}

function roleIdOf(fn: Json): string {
  return (fn.Role as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0]!;
}

/** Statements of the inline policies attached to the role of `fn`. */
function statementsOfRole(template: Template, roleId: string): Statement[] {
  return entries(template, 'AWS::IAM::Policy')
    .filter(([, p]) => JSON.stringify(props(p).Roles).includes(`"${roleId}"`))
    .flatMap(([, p]) => (props(p).PolicyDocument as { Statement: Statement[] }).Statement);
}

const statementsOf = (template: Template, fn: Json): Statement[] =>
  statementsOfRole(template, roleIdOf(fn));

const env = (fn: Json): Record<string, string> =>
  (fn.Environment as { Variables?: Record<string, string> } | undefined)?.Variables ?? {};

/** Statements granting `action` (exact or `service:*`/prefix wildcards are not used by the app roles). */
const granting = (statements: Statement[], action: string): Statement[] =>
  statements.filter((st) => st.Effect === 'Allow' && actionsOf(st).includes(action));

/** IAM resource wildcard -> RegExp. */
function iamGlob(pattern: string): RegExp {
  const body = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${body}$`);
}

for (const mode of ['dev', 'prod', 'dev-domain'] as const) {
  const envName = mode === 'prod' ? 'prod' : 'dev';
  const config = mode === 'prod' ? prodConfig : devConfig;
  const prefix = `truffe-pet-health-${envName}`;

  describe(`007 imports infrastructure, ${mode}`, () => {
    const result = synth({
      env: envName,
      allowNoDomain: mode === 'prod',
      ...(mode === 'dev-domain' && { domain: true }),
    });
    const workflows = result.template('Workflows');
    const api = result.template('Api');
    const apiFn = functionNamed(api, `${prefix}-api-imports`);
    const worker = functionNamed(workflows, `${prefix}-import-worker`);
    const docProcessor = functionNamed(workflows, `${prefix}-doc-processor`);
    const apiStatements = statementsOf(api, apiFn);
    const workerStatements = statementsOf(workflows, worker);
    const docStatements = statementsOf(workflows, docProcessor);
    const allTemplates = result.stackList.map(
      (s) =>
        [
          s.node.id,
          result.template(s.node.id.split('-').pop() as Parameters<typeof result.template>[0]),
        ] as const,
    );

    // --- api-imports -----------------------------------------------------------------------------
    it('[NFR-003] api-imports: 1,024 MB, 15 s, arm64, active tracing, no reserved concurrency', () => {
      expect(apiFn).toMatchObject({ MemorySize: 1024, Timeout: 15, Architectures: ['arm64'] });
      expect(apiFn.TracingConfig).toEqual({ Mode: 'Active' });
      expect(apiFn.ReservedConcurrentExecutions).toBeUndefined();
    });

    it('[NFR-009] [FR-123] all 15 import routes exist (14 of 007 + GET /v1/me/import-allowance of 008), each on the JWT authorizer, with the api-imports integration', () => {
      expect(IMPORTS_ROUTES).toHaveLength(15);
      const routes = entries(api, 'AWS::ApiGatewayV2::Route').map(([, r]) => props(r));
      for (const { method, path } of IMPORTS_ROUTES) {
        const found = routes.filter((r) => r.RouteKey === `${method} ${path}`);
        expect(found, `${method} ${path}`).toHaveLength(1);
        expect(found[0]!.AuthorizationType).toBe('JWT');
        expect(found[0]!.AuthorizerId).toBeDefined();
      }
      // No import route outside the list, and none without the authorizer.
      const importRoutes = routes.filter((r) => String(r.RouteKey).includes(' /v1/imports'));
      expect(importRoutes).toHaveLength(14);
      expect(importRoutes.every((r) => r.AuthorizationType === 'JWT')).toBe(true);
    });

    it('[NFR-011] POST /v1/imports has the route throttle rate 2 / burst 5; the stage default is untouched', () => {
      const stage = props(entries(api, 'AWS::ApiGatewayV2::Stage')[0]![1]);
      const settings = stage.RouteSettings as Record<string, Json>;
      expect(settings[IMPORT_CREATE_ROUTE_KEY]).toEqual({
        ThrottlingRateLimit: 2,
        ThrottlingBurstLimit: 5,
      });
      expect(Object.keys(settings).filter((k) => k.includes('/v1/imports'))).toEqual([
        IMPORT_CREATE_ROUTE_KEY,
      ]);
      expect(stage.DefaultRouteSettings).toEqual({
        ThrottlingRateLimit: config.apiThrottle.rateLimit,
        ThrottlingBurstLimit: config.apiThrottle.burstLimit,
      });
    });

    it('[NFR-027] api-imports environment: only the variables the code reads', () => {
      const e = env(apiFn);
      const expected = [
        'MAIN_TABLE_NAME',
        'DOCUMENTS_BUCKET',
        'IMPORT_WORKER_FUNCTION_NAME',
        'DOC_PROCESSOR_FUNCTION_NAME',
        'IMPORTS_MONTHLY_QUOTA',
        'AI_DEFAULT_MODEL_ID',
        'AI_CONFIG_VERSION',
        'AI_DEFAULTS', // 008 T010: deploy defaults of CONFIG#ai
        'AI_ALLOWED_MODELS', // 008: approval flags for the allowance and the admin view
        ...(envName === 'dev' ? ['EXTRACTOR_MODE_PARAMETER'] : []),
        'APP_ENV',
        'APP_VERSION',
        'POWERTOOLS_SERVICE_NAME',
        'POWERTOOLS_METRICS_NAMESPACE',
        'POWERTOOLS_LOG_LEVEL',
        'NODE_OPTIONS',
      ];
      expect(Object.keys(e).sort()).toEqual([...expected].sort());
      expect(e.IMPORT_WORKER_FUNCTION_NAME).toBe(`${prefix}-import-worker`);
      expect(e.DOC_PROCESSOR_FUNCTION_NAME).toBe(`${prefix}-doc-processor`);
      expect(e.IMPORTS_MONTHLY_QUOTA).toBe(envName === 'prod' ? '20' : '500');
      expect(e.AI_DEFAULT_MODEL_ID).toBe('eu.amazon.nova-lite-v1:0');
      expect(e.AI_CONFIG_VERSION).toBe(aiConfigVersion(config.ai));
      if (envName === 'dev') {
        expect(e.EXTRACTOR_MODE_PARAMETER).toBe('/truffe-pet-health/dev/imports/extractor-mode');
      }
    });

    it('[NFR-013] api-imports DynamoDB: item actions on the table and exactly GSI1, LSI1, LSI2; no Scan', () => {
      const ddb = apiStatements.filter((st) =>
        actionsOf(st).some((a) => a.startsWith('dynamodb:')),
      );
      expect(ddb).toHaveLength(1);
      expect([...actionsOf(ddb[0]!)].sort()).toEqual([...API_IMPORTS_TABLE_ACTIONS].sort());
      const suffixes = resourcesOf(ddb[0]!).map((r) => r.replace(/^<[^>]+>/, ''));
      expect(suffixes.sort()).toEqual(['', '/index/GSI1', '/index/LSI1', '/index/LSI2'].sort());
      expect(actionsOf(ddb[0]!).some((a) => /Scan|PartiQL|\*/.test(a))).toBe(false);
    });

    it('[NFR-012] [R-06] api-imports S3: presigned POST on uploads/*/imports/*, GET imports/* and vault/*/pages/*, delete, list with prefix, no PutObject on imports/*', () => {
      const keyOf = (st: Statement): string[] =>
        resourcesOf(st).map((r) => r.replace(/^<[^>]+>/, ''));
      const put = granting(apiStatements, 's3:PutObject');
      expect(put).toHaveLength(1);
      expect(keyOf(put[0]!)).toEqual(['/uploads/*/imports/*']);
      const get = granting(apiStatements, 's3:GetObject');
      expect(get).toHaveLength(1);
      expect(keyOf(get[0]!).sort()).toEqual(['/imports/*', '/vault/*/pages/*']);
      const del = granting(apiStatements, 's3:DeleteObject');
      expect(del).toHaveLength(1);
      expect(keyOf(del[0]!).sort()).toEqual(['/imports/*', '/uploads/*/imports/*']);
      // DeleteObjects without a version id: no DeleteObjectVersion, no tagging, no GetObjectVersion.
      for (const action of [
        's3:DeleteObjectVersion',
        's3:PutObjectTagging',
        's3:GetObjectVersion',
      ]) {
        expect(granting(apiStatements, action), action).toHaveLength(0);
      }
      const list = granting(apiStatements, 's3:ListBucket');
      expect(list).toHaveLength(1);
      expect(list[0]!.Condition).toEqual({ StringLike: { 's3:prefix': ['uploads/*/imports/*'] } });
      expect(keyOf(list[0]!)).toEqual(['']);
      // The api role never matches a key under imports/ for a write.
      const sample = '/imports/sub/imp/file/pages/1.webp';
      for (const st of granting(apiStatements, 's3:PutObject')) {
        expect(resourcesOf(st).some((r) => iamGlob(r.replace(/^<[^>]+>/, '')).test(sample))).toBe(
          false,
        );
      }
    });

    it('[ADR-0013] api-imports KMS: GenerateDataKey and Decrypt through S3 only', () => {
      const kms = apiStatements.filter((st) => actionsOf(st).some((a) => a.startsWith('kms:')));
      expect(kms).toHaveLength(1);
      expect([...actionsOf(kms[0]!)].sort()).toEqual(['kms:Decrypt', 'kms:GenerateDataKey']);
      expect(kms[0]!.Condition).toEqual({
        StringEquals: { 'kms:ViaService': 's3.eu-west-1.amazonaws.com' },
      });
    });

    it('[NFR-013] api-imports SSM: the two HMAC keys, and the extractor-mode parameter in dev only', () => {
      const ssm = granting(apiStatements, 'ssm:GetParameter');
      expect(ssm).toHaveLength(1);
      const names = resourcesOf(ssm[0]!).map((r) =>
        r.slice(r.indexOf(':parameter') + ':parameter'.length),
      );
      expect(names.sort()).toEqual(
        [
          `/truffe-pet-health/${envName}/api/cursor-hmac-key`,
          `/truffe-pet-health/${envName}/api/email-hmac-key`,
          ...(envName === 'dev' ? ['/truffe-pet-health/dev/imports/extractor-mode'] : []),
        ].sort(),
      );
      expect(granting(apiStatements, 'ssm:GetParameters')).toHaveLength(0);
    });

    it('[ADR-0019] api-imports may invoke only import-worker and doc-processor; no Bedrock, no states, no SQS, no SES', () => {
      const invoke = granting(apiStatements, 'lambda:InvokeFunction');
      expect(invoke).toHaveLength(1);
      expect(
        resourcesOf(invoke[0]!)
          .map((r) => r.slice(r.indexOf(':function:')))
          .sort(),
      ).toEqual([`:function:${prefix}-doc-processor`, `:function:${prefix}-import-worker`]);
      const actions = apiStatements.flatMap(actionsOf);
      expect(
        actions.filter((a) => /^(bedrock|states|sqs|ses|cognito-idp|aws-marketplace):/.test(a)),
      ).toEqual([]);
    });

    // --- import-worker ---------------------------------------------------------------------------------
    it('[NFR-001] import-worker: 512 MB, 900 s, arm64, active tracing, no reserved concurrency', () => {
      expect(worker).toMatchObject({
        MemorySize: config.imports.workerMemoryMb,
        Timeout: 900,
        Architectures: ['arm64'],
      });
      expect(worker.TracingConfig).toEqual({ Mode: 'Active' });
      expect(worker.ReservedConcurrentExecutions).toBeUndefined();
    });

    it('[ADR-0019] import-worker async config: retry 2, max event age 6 h, on-failure imports-failed', () => {
      const configs = entries(workflows, 'AWS::Lambda::EventInvokeConfig').filter(([, c]) =>
        JSON.stringify(props(c).FunctionName).includes('"Ref"'),
      );
      const mine = configs.filter(([, c]) => JSON.stringify(c).includes('ImportsWorker'));
      expect(mine).toHaveLength(1);
      const cfg = props(mine[0]![1]);
      expect(cfg.MaximumRetryAttempts).toBe(2);
      expect(cfg.MaximumEventAgeInSeconds).toBe(21_600);
      expect(JSON.stringify(cfg.DestinationConfig)).toContain('ImportsImportsFailedQueue');
      expect((cfg.DestinationConfig as { OnSuccess?: unknown }).OnSuccess).toBeUndefined();
    });

    it('[R-10] [NFR-027] import-worker environment: the variables the code reads; AI_ALLOWED_MODELS = ai.allowedModels', () => {
      const e = env(worker);
      const expected = [
        'MAIN_TABLE_NAME',
        'DOCUMENTS_BUCKET',
        'IMPORT_WORKER_FUNCTION_NAME',
        'AI_ALLOWED_MODELS',
        'AI_DEFAULTS',
        'AI_SPEND_GUARD_MICRO_USD',
        'IMPORT_PAGE_CONCURRENCY',
        'WEB_BASE_URL',
        ...(mode === 'dev-domain'
          ? [
              'USER_POOL_ID',
              'MESSAGING_FROM_EMAIL_PARAM',
              'MESSAGING_CONFIGURATION_SET_PARAM',
              'EMAIL_ALLOW_LIST',
            ]
          : []),
        'APP_ENV',
        'APP_VERSION',
        'POWERTOOLS_SERVICE_NAME',
        'POWERTOOLS_METRICS_NAMESPACE',
        'POWERTOOLS_LOG_LEVEL',
        'NODE_OPTIONS',
      ];
      expect(Object.keys(e).sort()).toEqual([...expected].sort());
      expect(e.IMPORT_WORKER_FUNCTION_NAME).toBe(`${prefix}-import-worker`);
      expect(e.AI_SPEND_GUARD_MICRO_USD).toBe(envName === 'prod' ? '25000000' : '250000');
      expect(e.IMPORT_PAGE_CONCURRENCY).toBe(envName === 'prod' ? '3' : '2');
      expect(e.AI_ALLOWED_MODELS).toBe(allowedModelsEnv(config.ai));
      expect(JSON.parse(e.AI_ALLOWED_MODELS ?? '[]')).toEqual(config.ai.allowedModels);
      // The extractor mode is read by api-imports only: no parameter name and no grant on the worker.
      expect(e.EXTRACTOR_MODE_PARAMETER).toBeUndefined();
    });

    it('[NFR-013] import-worker DynamoDB: item actions on the table, GSI1, LSI1, LSI2 only; no Scan, no DeleteItem', () => {
      const ddb = workerStatements.filter((st) =>
        actionsOf(st).some((a) => a.startsWith('dynamodb:')),
      );
      expect(ddb).toHaveLength(1);
      expect([...actionsOf(ddb[0]!)].sort()).toEqual(
        [
          'dynamodb:BatchGetItem',
          'dynamodb:BatchWriteItem',
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:Query',
          'dynamodb:UpdateItem',
        ].sort(),
      );
      const suffixes = resourcesOf(ddb[0]!).map((r) => r.replace(/^<[^>]+>/, ''));
      expect(suffixes.sort()).toEqual(['', '/index/GSI1', '/index/LSI1', '/index/LSI2'].sort());
    });

    it('[NFR-012] import-worker S3 and KMS: GetObject on imports/* and vault/*/pages/*, Decrypt via S3; no write, no list', () => {
      const get = granting(workerStatements, 's3:GetObject');
      expect(get).toHaveLength(1);
      expect(
        resourcesOf(get[0]!)
          .map((r) => r.replace(/^<[^>]+>/, ''))
          .sort(),
      ).toEqual(['/imports/*', '/vault/*/pages/*']);
      const s3 = workerStatements.flatMap(actionsOf).filter((a) => a.startsWith('s3:'));
      expect(s3).toEqual(['s3:GetObject']);
      const kms = workerStatements.filter((st) => actionsOf(st).some((a) => a.startsWith('kms:')));
      expect(kms).toHaveLength(1);
      expect(actionsOf(kms[0]!)).toEqual(['kms:Decrypt']);
      expect(kms[0]!.Condition).toEqual({
        StringEquals: { 'kms:ViaService': 's3.eu-west-1.amazonaws.com' },
      });
    });

    it('[ADR-0019] import-worker may invoke only itself (literal ARN) and may send to imports-failed', () => {
      const invoke = granting(workerStatements, 'lambda:InvokeFunction');
      expect(invoke).toHaveLength(1);
      const arns = resourcesOf(invoke[0]!);
      expect(arns).toHaveLength(1);
      expect(arns[0]).toContain(`:function:${prefix}-import-worker`);
      expect(arns[0]).toBe(`arn:aws:lambda:eu-west-1:${ACCOUNT}:function:${prefix}-import-worker`);
      const send = granting(workerStatements, 'sqs:SendMessage');
      expect(send).toHaveLength(1);
      expect(JSON.stringify(send[0]!.Resource)).toContain('ImportsImportsFailedQueue');
    });

    it('[NFR-017] [T006] Bedrock: the two statements of iam-precheck §2, built from ai.allowedModels', () => {
      const profiles = config.ai.allowedModels.map(
        (m) => `arn:aws:bedrock:eu-west-1:${ACCOUNT}:inference-profile/${m.modelId}`,
      );
      expect(profiles).toEqual([
        `arn:aws:bedrock:eu-west-1:${ACCOUNT}:inference-profile/eu.amazon.nova-lite-v1:0`,
        `arn:aws:bedrock:eu-west-1:${ACCOUNT}:inference-profile/eu.amazon.nova-2-lite-v1:0`,
        `arn:aws:bedrock:eu-west-1:${ACCOUNT}:inference-profile/eu.anthropic.claude-haiku-4-5-20251001-v1:0`,
      ]);
      const models = config.ai.allowedModels.flatMap((m) =>
        config.ai.eeaRegions.map(
          (r) => `arn:aws:bedrock:${r}::foundation-model/${m.foundationModelId}`,
        ),
      );
      const bedrock = workerStatements.filter((st) =>
        actionsOf(st).some((a) => a.startsWith('bedrock:')),
      );
      expect(bedrock).toHaveLength(2);
      const byId = (sid: string): Statement => bedrock.find((st) => st.Sid === sid)!;
      const p = byId(BEDROCK_SIDS.profiles);
      const m = byId(BEDROCK_SIDS.models);
      for (const st of [p, m]) {
        expect(st.Effect).toBe('Allow');
        expect(st.Action).toBe('bedrock:InvokeModel');
      }
      expect(resourcesOf(p)).toEqual(profiles);
      expect(p.Condition).toBeUndefined();
      expect(resourcesOf(m)).toEqual(models);
      expect(Object.keys(m.Condition ?? {})).toEqual(['ArnLike']);
      expect(Object.keys(m.Condition?.ArnLike ?? {})).toEqual(['bedrock:InferenceProfileArn']);
      expect(asArray(m.Condition?.ArnLike?.['bedrock:InferenceProfileArn']).map(flat)).toEqual(
        profiles,
      );
      // The IAM list and AI_ALLOWED_MODELS come from the same config: same ids, same order (R-10).
      const fromEnv = JSON.parse(env(worker).AI_ALLOWED_MODELS ?? '[]') as { modelId: string }[];
      expect(profiles.map((a) => a.split('inference-profile/')[1])).toEqual(
        fromEnv.map((x) => x.modelId),
      );
      // The default model is one of the allowed ones.
      expect(config.ai.allowedModels.map((x) => x.modelId)).toContain(config.ai.defaultModelId);
    });

    it('[NFR-017] [SEC-007-01] foundation-model ARNs: exact EEA list, no eu-* wildcard, no London or Zurich', () => {
      const m = workerStatements.find((st) => st.Sid === BEDROCK_SIDS.models)!;
      const arns = resourcesOf(m);
      const regions = [
        'eu-west-1',
        'eu-west-3',
        'eu-central-1',
        'eu-north-1',
        'eu-south-1',
        'eu-south-2',
      ];
      expect([...config.ai.eeaRegions]).toEqual(regions);
      expect(arns).toHaveLength(config.ai.allowedModels.length * regions.length);
      for (const a of arns) {
        expect(a).not.toContain('*');
        expect(a).not.toContain('eu-west-2');
        expect(a).not.toContain('eu-central-2');
        expect(regions).toContain(a.split(':')[3]);
      }
      expect(JSON.stringify(m)).not.toMatch(/eu-\*/);
      for (const mod of config.ai.allowedModels) {
        const own = arns.filter((a) => a.endsWith(`foundation-model/${mod.foundationModelId}`));
        expect(own.map((a) => a.split(':')[3])).toEqual(regions);
      }
      // Policy size stays far below the 10,240-character inline limit of a role.
      expect(JSON.stringify(m).length).toBeLessThan(3000);
    });

    it('[NFR-017] no bedrock: action in any role of any stack except import-worker (and none on api-imports)', () => {
      const workerRole = roleIdOf(worker);
      for (const [, template] of allTemplates) {
        for (const [, policy] of entries(template, 'AWS::IAM::Policy')) {
          const document = props(policy).PolicyDocument as { Statement: Statement[] };
          const hasBedrock = document.Statement.some((st) =>
            actionsOf(st).some((a) => a.startsWith('bedrock:') || a === '*' || a === 'bedrock*'),
          );
          if (!hasBedrock) continue;
          expect(JSON.stringify(props(policy).Roles)).toContain(`"${workerRole}"`);
        }
        for (const [, role] of entries(template, 'AWS::IAM::Role')) {
          expect(JSON.stringify(props(role).Policies ?? [])).not.toContain('bedrock:');
        }
      }
      expect(apiStatements.flatMap(actionsOf).some((a) => a.startsWith('bedrock:'))).toBe(false);
    });

    it('[R-06] [NFR-012] only doc-processor can PutObject on imports/*: no other role allows a write to an imports/ key', () => {
      const docRole = roleIdOf(docProcessor);
      const sample = ['/imports/sub/imp/file/original', '/imports/sub/imp/file/pages/1.webp'];
      let checked = 0;
      for (const [, template] of allTemplates) {
        for (const [, policy] of entries(template, 'AWS::IAM::Policy')) {
          const roles = JSON.stringify(props(policy).Roles);
          const document = props(policy).PolicyDocument as { Statement: Statement[] };
          for (const st of document.Statement) {
            if (st.Effect !== 'Allow') continue;
            const writes = actionsOf(st).some(
              (a) => a === '*' || /^s3:(\*|Put\*|PutObject\*?|PutObjectTagging)$/.test(a),
            );
            if (!writes) continue;
            checked += 1;
            const reaches = resourcesOf(st).some((r) => {
              const key = r.replace(/^<[^>]+>/, '');
              return key.startsWith('/') && sample.some((k) => iamGlob(key).test(k));
            });
            if (reaches) expect(roles).toContain(`"${docRole}"`);
          }
        }
      }
      expect(checked).toBeGreaterThan(3);
      // The doc-processor itself may write imports/* only with the scan-status tag key.
      const put = granting(docStatements, 's3:PutObject').filter((st) =>
        resourcesOf(st).some((r) => r.endsWith('/imports/*')),
      );
      expect(put).toHaveLength(1);
      expect(actionsOf(put[0]!).sort()).toEqual(['s3:PutObject', 's3:PutObjectTagging']);
      expect(put[0]!.Condition).toEqual({
        'ForAllValues:StringEquals': { 's3:RequestObjectTagKeys': ['scan-status'] },
      });
    });

    // --- doc-processor ---------------------------------------------------------------------------------
    it('[ADR-0019] doc-processor: size unchanged, the 007 grants, the worker name; the function-level destination stays pets-failed (R-12)', () => {
      expect(docProcessor).toMatchObject({ MemorySize: 2048, Timeout: 120 });
      expect(env(docProcessor).IMPORT_WORKER_FUNCTION_NAME).toBe(`${prefix}-import-worker`);
      const staging = docStatements.filter((st) =>
        resourcesOf(st).some((r) => r.endsWith('/uploads/*/imports/*')),
      );
      expect(staging).toHaveLength(1);
      expect(actionsOf(staging[0]!).sort()).toEqual([
        's3:DeleteObject',
        's3:DeleteObjectVersion',
        's3:GetObject',
        's3:GetObjectVersion',
      ]);
      const outputs = docStatements.filter(
        (st) =>
          st.Condition === undefined &&
          resourcesOf(st).length === 1 &&
          resourcesOf(st)[0]!.replace(/^<[^>]+>/, '') === '/imports/*',
      );
      expect(outputs).toHaveLength(1);
      expect(actionsOf(outputs[0]!).sort()).toEqual(['s3:DeleteObject', 's3:GetObject']);
      const query = granting(docStatements, 'dynamodb:Query');
      expect(query).toHaveLength(1);
      expect(resourcesOf(query[0]!).map((r) => r.replace(/^<[^>]+>/, ''))).toEqual(['']);
      const invoke = granting(docStatements, 'lambda:InvokeFunction');
      expect(invoke).toHaveLength(1);
      expect(resourcesOf(invoke[0]!)[0]).toContain(`:function:${prefix}-import-worker`);
      // One asynchronous config per function: the existing pets-failed destination.
      const doc = entries(workflows, 'AWS::Lambda::EventInvokeConfig').filter(([, c]) =>
        JSON.stringify(c).includes('PetsDocProcessor'),
      );
      expect(doc).toHaveLength(1);
      expect(JSON.stringify(props(doc[0]![1]).DestinationConfig)).toContain('PetsFailedQueue');
    });

    // --- imports-failed and the rule -----------------------------------------------------------------
    it('[ADR-0019] imports-failed: SSE-SQS, 14 days, TLS only, no consumer, policy for the rule only', () => {
      const queues = entries(workflows, 'AWS::SQS::Queue').filter(
        ([, q]) => props(q).QueueName === `${prefix}-imports-failed`,
      );
      expect(queues).toHaveLength(1);
      const [queueId, queue] = queues[0]!;
      expect(props(queue)).toMatchObject({
        SqsManagedSseEnabled: true,
        MessageRetentionPeriod: 1_209_600,
      });
      const policies = entries(workflows, 'AWS::SQS::QueuePolicy').filter(([, p]) =>
        JSON.stringify(props(p).Queues).includes(queueId),
      );
      expect(policies).toHaveLength(1);
      const statements = (props(policies[0]![1]).PolicyDocument as { Statement: Statement[] })
        .Statement;
      const events = statements.filter(
        (st) =>
          JSON.stringify((st as unknown as Json).Principal) ===
          '{"Service":"events.amazonaws.com"}',
      );
      expect(events).toHaveLength(1);
      expect(events[0]!.Action).toBe('sqs:SendMessage');
      expect(JSON.stringify(events[0]!.Condition)).toContain('ScanCompletedImportsRule');
      // No event source mapping consumes it (nor anything else in this stack or the Api stack).
      // (010 adds one DynamoDB stream mapping to the Api stack: it never reads this queue.)
      for (const template of [workflows, api]) {
        for (const [, m] of entries(template, 'AWS::Lambda::EventSourceMapping')) {
          expect(JSON.stringify(props(m).EventSourceArn)).not.toContain('ImportsFailed');
        }
      }
    });

    it('[PFR-012] [NFR-012] rule scan-completed-imports: exact pattern, env-scoped, retry 2 / 1 h, DLQ imports-failed', () => {
      const rule = entries(workflows, 'AWS::Events::Rule').filter(
        ([, r]) => props(r).Name === `${prefix}-scan-completed-imports`,
      );
      expect(rule).toHaveLength(1);
      const properties = props(rule[0]![1]);
      expect(properties.EventPattern).toEqual({
        source: ['truffe.av'],
        'detail-type': ['ScanCompleted'],
        detail: {
          env: [envName],
          bucket: [`${prefix}-documents-${ACCOUNT}`],
          key: [{ wildcard: IMPORT_STAGING_KEY_WILDCARD }],
        },
      });
      const targets = properties.Targets as Json[];
      expect(targets).toHaveLength(1);
      expect(targets[0]!.RetryPolicy).toEqual({
        MaximumRetryAttempts: 2,
        MaximumEventAgeInSeconds: 3600,
      });
      expect(JSON.stringify(targets[0]!.DeadLetterConfig)).toContain('ImportsImportsFailedQueue');
      expect(JSON.stringify(targets[0]!.Arn)).toContain('DocProcessor');
    });

    it('[PFR-012] the imports rule pattern does not overlap the photo and document rules (one rule per key)', () => {
      const wildcards = entries(workflows, 'AWS::Events::Rule')
        .map(([, r]) => props(r))
        .flatMap((r) => {
          const key = (r.EventPattern as { detail?: { key?: { wildcard?: string }[] } } | undefined)
            ?.detail?.key;
          return (key ?? []).map((k) => ({ name: String(r.Name), wildcard: k.wildcard ?? '' }));
        });
      expect(wildcards.map((w) => w.wildcard).sort()).toEqual([
        'uploads/*/docs/*',
        'uploads/*/imports/*',
        'uploads/*/photos/*',
      ]);
      for (const key of [
        'uploads/sub/photos/pet/photo',
        'uploads/sub/docs/doc',
        'uploads/sub/imports/imp/file',
        'uploads/sub/imports/imp/photos/x',
        'uploads/sub/docs/imports/x',
      ]) {
        const matching = wildcards.filter((w) => iamGlob(w.wildcard).test(key));
        // `uploads/<sub>/imports/<id>/photos/x` and `.../docs/imports/x` are crafted collisions: sub ids hold no `/`.
        const [first] = key.split('/').slice(2, 3);
        const expected = first === 'photos' || first === 'docs' || first === 'imports' ? 1 : 0;
        expect(matching.length, key).toBeGreaterThanOrEqual(expected);
      }
      for (const key of [
        'uploads/sub/photos/pet/photo',
        'uploads/sub/docs/doc',
        'uploads/sub/imports/imp/file',
      ]) {
        const segment = key.split('/')[2]!;
        const matching = wildcards.filter((w) => w.wildcard.split('/')[2] === segment);
        expect(matching, key).toHaveLength(1);
      }
    });

    // --- cost rules ------------------------------------------------------------------------------------
    it('[NFR-031] owner cost rules: no reserved concurrency, state machine, event source mapping or alarm added by 007', () => {
      for (const [, template] of allTemplates) {
        for (const [, fn] of entries(template, 'AWS::Lambda::Function')) {
          expect(
            props(fn).ReservedConcurrentExecutions,
            String(props(fn).FunctionName),
          ).toBeUndefined();
        }
        expect(entries(template, 'AWS::Lambda::Alias')).toHaveLength(0);
        for (const [, fn] of entries(template, 'AWS::Lambda::Function')) {
          expect(JSON.stringify(props(fn))).not.toContain('ProvisionedConcurrency');
        }
        for (const [, machine] of entries(template, 'AWS::StepFunctions::StateMachine')) {
          expect(String(props(machine).StateMachineName)).not.toContain('import');
        }
        for (const [, alarm] of entries(template, 'AWS::CloudWatch::Alarm')) {
          expect(JSON.stringify(props(alarm))).not.toMatch(/import/i);
        }
        for (const [, schedule] of entries(template, 'AWS::Scheduler::Schedule')) {
          expect(JSON.stringify(props(schedule))).not.toMatch(/import/i);
        }
      }
      // Only the 000 scan queue feeds a function through an SQS event source mapping (Data stack); 010 adds one
      // DynamoDB stream mapping (travel.test.ts).
      const mappings = allTemplates
        .flatMap(([, t]) => entries(t, 'AWS::Lambda::EventSourceMapping'))
        .filter(([, m]) => !JSON.stringify(props(m).EventSourceArn).includes('StreamArn'));
      expect(mappings).toHaveLength(1);
      expect(JSON.stringify(mappings[0])).toContain('ScannerSqsEventSource');
      // No custom metric (CD-4): the `Truffe/<env>/Imports` namespace is only an env variable, never read by an
      // alarm or a dashboard widget.
      expect(JSON.stringify(result.template('Observability').toJSON())).not.toContain(
        `Truffe/${envName}/Imports`,
      );
    });

    it('[NFR-031] [NFR-017] SES stays off: worker has no SES, Cognito or messaging grant unless a sender exists', () => {
      const actions = workerStatements.flatMap(actionsOf);
      const sender = mode === 'dev-domain';
      expect(actions.includes('ses:SendEmail')).toBe(sender);
      expect(actions.includes('cognito-idp:AdminGetUser')).toBe(sender);
      expect(actions.includes('ssm:GetParameters')).toBe(sender);
      expect(actions.includes('ssm:GetParameter')).toBe(false);
      expect(env(worker).MESSAGING_FROM_EMAIL_PARAM === undefined).toBe(!sender);
      expect(env(worker).USER_POOL_ID === undefined).toBe(!sender);
    });

    // --- purge worker, extractor mode, outputs, dashboard -------------------------------------------------
    it('[CL-33] account purge-worker: imports/ listed and deleted with the other document prefixes', () => {
      const purge = functionNamed(workflows, `${prefix}-purge-worker`);
      const statements = statementsOf(workflows, purge);
      const list = statements.filter(
        (st) =>
          actionsOf(st).includes('s3:ListBucketVersions') &&
          JSON.stringify(st.Condition).includes('vault/*'),
      );
      expect(list).toHaveLength(1);
      expect(list[0]!.Condition).toEqual({
        StringLike: { 's3:prefix': ['vault/*', 'uploads/*', 'photos/*', 'imports/*'] },
      });
      const del = statements.filter(
        (st) =>
          actionsOf(st).includes('s3:DeleteObjectVersion') &&
          resourcesOf(st).some((r) => r.endsWith('/vault/*')),
      );
      expect(del).toHaveLength(1);
      expect(resourcesOf(del[0]!).map((r) => r.replace(/^<[^>]+>/, ''))).toEqual([
        '/vault/*',
        '/uploads/*',
        '/photos/*',
        '/imports/*',
      ]);
      // Imports are found through GSI1 of the owner: the table grant covers its indexes.
      expect(JSON.stringify(statements)).toContain('/index/*');
    });

    it('[NFR-017] extractor-mode parameter: dev only, String, template value fake; prod has none', () => {
      const parameters = allTemplates.flatMap(([, t]) =>
        entries(t, 'AWS::SSM::Parameter').filter(([, p]) =>
          String(props(p).Name).includes('extractor-mode'),
        ),
      );
      if (envName === 'prod') {
        expect(parameters).toHaveLength(0);
        for (const [, template] of allTemplates) {
          expect(JSON.stringify(template.toJSON())).not.toContain('extractor-mode');
        }
        return;
      }
      expect(parameters).toHaveLength(1);
      expect(props(parameters[0]![1])).toMatchObject({
        Name: '/truffe-pet-health/dev/imports/extractor-mode',
        Type: 'String',
        Value: 'fake',
      });
      expect(config.imports.extractorModeParameter).toBe(String(props(parameters[0]![1]).Name));
    });

    it('[NFR-029] outputs: ImportWorkerFunctionName, ImportsFailedQueueUrl, ExtractorModeParameterName (dev), ImportsApiFunctionName', () => {
      const out = (template: Template): string[] =>
        Object.keys((template.toJSON() as { Outputs?: Json }).Outputs ?? {});
      expect(out(workflows)).toEqual(
        expect.arrayContaining(['ImportWorkerFunctionName', 'ImportsFailedQueueUrl']),
      );
      expect(out(workflows).includes('ExtractorModeParameterName')).toBe(envName === 'dev');
      expect(out(api)).toContain('ImportsApiFunctionName');
      expect(out(api)).toContain('ApiUrl');
    });

    it('[NFR-029] operator dashboard: one Logs Insights widget on the import-worker log group, no new alarm', () => {
      const dashboards = entries(result.template('Observability'), 'AWS::CloudWatch::Dashboard');
      expect(dashboards).toHaveLength(1);
      const body = JSON.stringify(props(dashboards[0]![1]).DashboardBody);
      expect(body).toContain('ImportFinished');
      expect(body).toContain('ImportsWorkerLogGroup');
    });

    it('[PFR-002] names: every explicit 007 name carries the env prefix', () => {
      const names = [
        ...entries(workflows, 'AWS::SQS::Queue').map(([, q]) => String(props(q).QueueName)),
        ...entries(workflows, 'AWS::Events::Rule').map(([, r]) => String(props(r).Name)),
        ...entries(workflows, 'AWS::Lambda::Function').map(([, f]) =>
          String(props(f).FunctionName),
        ),
        ...entries(workflows, 'AWS::Logs::LogGroup').map(([, g]) => String(props(g).LogGroupName)),
      ].filter((n) => n.includes('import'));
      expect(names.length).toBeGreaterThanOrEqual(4);
      for (const name of names) {
        expect(name.startsWith(prefix) || name.startsWith(`/aws/lambda/${prefix}`), name).toBe(
          true,
        );
      }
    });
  });
}

describe('007 deploy config (ai, imports)', () => {
  const base = devConfig;

  it('[CD-1] [CD-3] dev: Nova Lite default, spend guard 250,000 micro-USD; prod 25,000,000 (CD-3)', () => {
    expect(devConfig.ai.defaultModelId).toBe('eu.amazon.nova-lite-v1:0');
    expect(devConfig.ai.spendGuardMicroUsd).toBe(250_000);
    expect(prodConfig.ai.defaultModelId).toBe('eu.amazon.nova-lite-v1:0');
    expect(prodConfig.ai.spendGuardMicroUsd).toBe(25_000_000);
    // same models and prices; only the dev synthetic benchmark records differ (008 CL-10)
    const strip = (l: typeof devConfig.ai.allowedModels) =>
      l.map(({ benchmark: _b, ...rest }) => rest);
    expect(strip(devConfig.ai.allowedModels)).toEqual(strip(prodConfig.ai.allowedModels));
    expect(devConfig.ai.allowedModels).toHaveLength(3);
  });

  it('[T006] the three profiles and their prices (integer micro-USD per 1M tokens)', () => {
    expect(
      devConfig.ai.allowedModels.map((m) => [m.modelId, m.prices.input, m.prices.output]),
    ).toEqual([
      ['eu.amazon.nova-lite-v1:0', 69_000, 276_000],
      ['eu.amazon.nova-2-lite-v1:0', 374_000, 3_157_000],
      ['eu.anthropic.claude-haiku-4-5-20251001-v1:0', 1_100_000, 5_500_000],
    ]);
  });

  it('[NFR-027] the schema refuses a default model outside the allow-list, a non-eu profile and a prod extractor parameter', () => {
    expect(
      envConfigSchema.safeParse({ ...base, ai: { ...base.ai, defaultModelId: 'eu.other:0' } })
        .success,
    ).toBe(false);
    const nonEu = { ...base.ai.allowedModels[0]!, modelId: 'us.amazon.nova-lite-v1:0' };
    expect(
      envConfigSchema.safeParse({
        ...base,
        ai: { ...base.ai, allowedModels: [nonEu], defaultModelId: nonEu.modelId },
      }).success,
    ).toBe(false);
    expect(
      envConfigSchema.safeParse({
        ...prodConfig,
        imports: { ...prodConfig.imports, extractorModeParameter: '/x/y' },
      }).success,
    ).toBe(false);
    expect(envConfigSchema.safeParse(devConfig).success).toBe(true);
    expect(envConfigSchema.safeParse(prodConfig).success).toBe(true);
  });

  it('[NFR-017] [SEC-007-01] the schema refuses non-EEA, wildcard, duplicate and empty ai.eeaRegions', () => {
    for (const eeaRegions of [
      ['eu-west-1', 'eu-west-2'],
      ['eu-central-2'],
      ['eu-*'],
      ['us-east-1'],
      ['eu-west-1', 'eu-west-1'],
      [],
    ]) {
      expect(envConfigSchema.safeParse({ ...base, ai: { ...base.ai, eeaRegions } }).success).toBe(
        false,
      );
    }
    expect(devConfig.ai.eeaRegions).toEqual(prodConfig.ai.eeaRegions);
  });

  it('[NFR-027] the config hash changes when the ai block changes', () => {
    expect(aiConfigVersion(devConfig.ai)).toMatch(/^[0-9a-f]{12}$/);
    expect(aiConfigVersion(devConfig.ai)).not.toBe(aiConfigVersion(prodConfig.ai));
  });
});
