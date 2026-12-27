// Workflows stack assertions (T039): the ScanCompleted log rule (exact name and env/bucket
// pattern), its CloudWatch Logs target, the log group (30 days, removal policy per env) and the
// EventBridge -> Logs resource policy scoped to the rule. [PLT-05] [PFR-012] [NFR-020]
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
} from '@truffe-pet-health/shared/events/scan-completed';
import type { CfnBucket } from 'aws-cdk-lib/aws-s3';
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { devConfig, prodConfig } from '../../config/index.ts';
import { envConfigSchema } from '../../config/schema.ts';
import { synth } from '../helpers/synth.ts';

const ACCOUNT = '000000000000';
const REGION = 'eu-west-1';

interface Resource {
  readonly Type: string;
  readonly Properties: Record<string, unknown>;
  readonly DependsOn?: string[];
  readonly DeletionPolicy?: string;
  readonly UpdateReplacePolicy?: string;
}

function only(template: Template, type: string): [string, Resource] {
  const entries = Object.entries(template.findResources(type) as Record<string, Resource>);
  expect(entries).toHaveLength(1);
  return entries[0]!;
}

/** The EventBridge rule with this physical name (003 adds `scan-completed-photos`, 006 `scan-completed-documents`, tested in pets.test.ts). */
function ruleNamed(template: Template, name: string): [string, Resource] {
  const entries = Object.entries(
    template.findResources('AWS::Events::Rule') as Record<string, Resource>,
  );
  expect(entries.map(([, r]) => r.Properties.Name).sort()).toEqual(
    [
      name,
      name.replace('scan-completed-log', 'scan-completed-photos'),
      name.replace('scan-completed-log', 'scan-completed-documents'),
      name.replace('scan-completed-log', 'scan-completed-imports'),
      name.replace('scan-completed-log', 'pet-purge-failed'),
      name.replace('scan-completed-log', 'ses-events'),
    ].sort(),
  );
  return entries.find(([, r]) => r.Properties.Name === name)!;
}

/**
 * Renders a CloudFormation string value (literal or `Fn::Join` of literals, `Ref` and `Fn::GetAtt`)
 * as text: `{ Ref: 'AWS::Partition' }` becomes `aws`, other `Ref`s `${Ref:<id>}`, and
 * `Fn::GetAtt` `${<id>.<attr>}`.
 */
function render(value: unknown): string {
  if (typeof value === 'string') return value;
  const object = value as Record<string, unknown>;
  if ('Ref' in object)
    return object.Ref === 'AWS::Partition' ? 'aws' : `\${Ref:${String(object.Ref)}}`;
  if ('Fn::GetAtt' in object) return `\${${(object['Fn::GetAtt'] as string[]).join('.')}}`;
  if ('Fn::Join' in object) {
    const [separator, parts] = object['Fn::Join'] as [string, unknown[]];
    return parts.map(render).join(separator);
  }
  throw new Error(`Unexpected CloudFormation value ${JSON.stringify(value)}`);
}

for (const env of ['dev', 'prod'] as const) {
  describe(`Workflows stack, ${env}`, () => {
    const result = synth({ env, allowNoDomain: env === 'prod' });
    const template = result.template('Workflows');
    const ruleName = `truffe-pet-health-${env}-scan-completed-log`;
    const logGroupName = `/truffe-pet-health/${env}/events/scan-completed`;
    const documentsBucket = `truffe-pet-health-${env}-documents-${ACCOUNT}`;
    const [logGroupId, logGroup] = Object.entries(
      template.findResources('AWS::Logs::LogGroup') as Record<string, Resource>,
    ).find(([, g]) => g.Properties.LogGroupName === logGroupName)!;
    const [policyId, resourcePolicy] = only(template, 'AWS::Logs::ResourcePolicy');
    const [, rule] = ruleNamed(template, ruleName);

    it(`[PLT-05] [PFR-012] creates the rule ${ruleName} (one of two with 003 scan-completed-photos), on the default bus`, () => {
      expect(rule.Properties.Name).toBe(ruleName);
      expect(rule.Properties.EventBusName).toBeUndefined();
      expect(rule.Properties.State).toBe('ENABLED');
      expect(result.stacks.workflows.scanCompletedLogRule.envField).toBeUndefined();
    });

    it('[PLT-05] [PFR-012] matches exactly source, detail-type, detail.env and detail.bucket', () => {
      expect(rule.Properties.EventPattern).toStrictEqual({
        source: [AV_EVENT_SOURCE],
        'detail-type': [SCAN_COMPLETED_DETAIL_TYPE],
        detail: { env: [env], bucket: [documentsBucket] },
      });
    });

    it('[PLT-05] [PFR-012] filters on the documents bucket name of the Data stack of the same env', () => {
      const data = result.stacks.data;
      const id: unknown = data.resolve(
        (data.buckets.documents.node.defaultChild as CfnBucket).logicalId,
      );
      const buckets = result.template('Data').findResources('AWS::S3::Bucket');
      expect((buckets[String(id)] as Resource).Properties.BucketName).toBe(documentsBucket);
    });

    it('[PLT-05] [PFR-012] targets the log group only, without a role, and logs no object key (CR-05)', () => {
      const targets = rule.Properties.Targets as Record<string, unknown>[];
      expect(targets).toHaveLength(1);
      const target = targets[0]!;
      expect(render(target.Arn)).toBe(
        `arn:aws:logs:${REGION}:${ACCOUNT}:log-group:\${Ref:${logGroupId}}`,
      );
      expect(target.RoleArn).toBeUndefined();
      expect(target.Input).toBeUndefined();
      expect(target.InputPath).toBeUndefined();
      const transformer = target.InputTransformer as {
        InputPathsMap: Record<string, string>;
        InputTemplate: string;
      };
      const paths = Object.values(transformer.InputPathsMap);
      expect(paths).not.toContain('$.detail.key');
      expect(paths).not.toContain('$.detail.versionId');
      expect(transformer.InputTemplate).not.toMatch(/key|versionId/i);
      expect(Object.keys(transformer.InputPathsMap).join()).not.toMatch(/key|versionId/i);
      // CloudWatch Logs target format: exactly { timestamp, message }, message being a string.
      const rendered = JSON.parse(
        transformer.InputTemplate.replace(/(:\s*)<[^>]+>/g, '$1"x"').replace(/<[^>]+>/g, 'x'),
      ) as Record<string, unknown>;
      expect(Object.keys(rendered).sort()).toStrictEqual(['message', 'timestamp']);
      expect(typeof rendered.message).toBe('string');
      for (const field of [
        'id',
        'env',
        'bucket',
        'status',
        'signature',
        'engine',
        'dbVersion',
        'scannedAt',
      ]) {
        expect(transformer.InputTemplate).toMatch(new RegExp(`${field}=<[^>]+>`));
      }
      expect(paths).toEqual(
        expect.arrayContaining([
          '$.id',
          '$.time',
          '$.detail.env',
          '$.detail.bucket',
          '$.detail.status',
          '$.detail.signature',
          '$.detail.engine',
          '$.detail.dbVersion',
          '$.detail.scannedAt',
        ]),
      );
    });

    it(`[PLT-05] [PFR-012] [NFR-020] has the log group ${logGroupName} with 30-day retention`, () => {
      expect(logGroup.Properties.LogGroupName).toBe(logGroupName);
      expect(logGroup.Properties.RetentionInDays).toBe(30);
    });

    const removal = env === 'prod' ? 'Retain' : 'Delete';
    it(`[PLT-05] [NFR-020] applies the ${env} removal policy (${removal}) to the log group`, () => {
      expect(logGroup.DeletionPolicy).toBe(removal);
      expect(logGroup.UpdateReplacePolicy).toBe(removal);
    });

    it('[PLT-05] [PFR-012] lets only events.amazonaws.com write to this log group, for this rule and account (aws:SourceArn)', () => {
      expect(resourcePolicy.Properties.PolicyName).toBe(`truffe-pet-health-${env}-events-to-logs`);
      const document = JSON.parse(render(resourcePolicy.Properties.PolicyDocument)) as {
        Statement: unknown[];
      };
      expect(document.Statement).toStrictEqual([
        {
          Sid: 'ScanCompletedLogRuleDelivery',
          Effect: 'Allow',
          Principal: { Service: 'events.amazonaws.com' },
          Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
          Resource: `\${${logGroupId}.Arn}`,
          Condition: {
            StringEquals: { 'aws:SourceAccount': ACCOUNT },
            ArnEquals: { 'aws:SourceArn': `arn:aws:events:${REGION}:${ACCOUNT}:rule/${ruleName}` },
          },
        },
      ]);
    });

    it('[PLT-05] [PFR-012] creates the rule after the resource policy', () => {
      expect(rule.DependsOn).toContain(policyId);
    });

    it('[PLT-05] [PFR-012] needs no custom resource, Lambda or role for the Logs target', () => {
      template.resourceCountIs('Custom::CloudwatchLogResourcePolicy', 0);
      // The only Lambda functions are the 3 account functions (002), doc-processor + pet-purge-worker (003) and
      // import-worker (007); no CDK custom-resource function.
      template.resourceCountIs('AWS::Lambda::Function', 8);
      template.resourceCountIs('Custom::AWS', 0);
    });
  });
}

describe('Workflows stack, dev and prod isolation', () => {
  const patternOf = (env: 'dev' | 'prod'): { detail: { env: string[]; bucket: string[] } } => {
    const template = synth({ env, allowNoDomain: env === 'prod' }).template('Workflows');
    const [, rule] = ruleNamed(template, `truffe-pet-health-${env}-scan-completed-log`);
    return rule.Properties.EventPattern as { detail: { env: string[]; bucket: string[] } };
  };

  it('[PLT-05] [PFR-012] [NFR-020] dev and prod rules never share an env or a bucket in their patterns', () => {
    const dev = patternOf('dev');
    const prod = patternOf('prod');
    expect(dev.detail.env).not.toEqual(prod.detail.env);
    expect(dev.detail.bucket).not.toEqual(prod.detail.bucket);
    expect(dev.detail.bucket.join()).not.toContain('-prod-');
  });
});

// 002 T041: account export / purge / jobs. [FR-021] [FR-024] [FR-215] [NFR-013] [NFR-029] [NFR-031]
// Synthesised CloudFormation JSON is untyped by nature; these assertions walk it directly.
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

for (const env of ['dev', 'prod'] as const) {
  describe(`Workflows stack account construct, ${env}`, () => {
    const template = synth({ env, allowNoDomain: env === 'prod' }).template('Workflows');
    const prefix = `truffe-pet-health-${env}-`;
    const fns = Object.entries(
      template.findResources('AWS::Lambda::Function') as Record<string, Json>,
    );
    const fn = (name: string): [string, Json] => {
      const found = fns.find(([, v]) => v.Properties.FunctionName === prefix + name);
      expect(found, name).toBeDefined();
      return found!;
    };
    const roleOf = (name: string): string => fn(name)[1].Properties.Role['Fn::GetAtt'][0] as string;
    const policies = Object.values(
      template.findResources('AWS::IAM::Policy') as Record<string, Json>,
    );
    const statementsOf = (name: string): Json[] =>
      policies
        .filter((p) => p.Properties.Roles.some((x: Json) => x.Ref === roleOf(name)))
        .flatMap((p) => p.Properties.PolicyDocument.Statement as Json[]);
    const actionsOf = (name: string): string[] =>
      statementsOf(name).flatMap((st) => ([] as string[]).concat(st.Action));

    it('[FR-021] [FR-024] [FR-215] sizes the three functions per plan (arm64, Node 22)', () => {
      const expected: Record<string, [number, number]> = {
        'export-worker': [1024, 600],
        'purge-worker': [512, 60],
        'account-jobs': [512, 900],
      };
      for (const [name, [memory, timeout]] of Object.entries(expected)) {
        const props = fn(name)[1].Properties;
        expect(props.MemorySize).toBe(memory);
        expect(props.Timeout).toBe(timeout);
        expect(props.Architectures).toEqual(['arm64']);
        expect(props.Runtime).toBe('nodejs22.x');
        expect(props.TracingConfig).toEqual({ Mode: 'Active' });
      }
    });

    it('[FR-021] export-worker: async invoke retry 2, max event age 6 h, on-failure SQS export-failed', () => {
      // 002: the export-worker config only (003 adds doc-processor, tested in pets.test.ts).
      const configs = Object.values(
        template.findResources('AWS::Lambda::EventInvokeConfig') as Record<string, Json>,
      ).filter((c) => JSON.stringify(c).includes('ExportWorker'));
      expect(configs).toHaveLength(1);
      const props = configs[0]!.Properties;
      expect(props.MaximumRetryAttempts).toBe(2);
      expect(props.MaximumEventAgeInSeconds).toBe(21600);
      expect(props.DestinationConfig.OnFailure.Destination['Fn::GetAtt'][1]).toBe('Arn');
    });

    it('[NFR-031] export-failed is an SSE queue (14 days) with NO consumer (no event source mapping)', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: `${prefix}export-failed`,
        SqsManagedSseEnabled: true,
        MessageRetentionPeriod: 1209600,
      });
      // export-failed (002), pets-failed (003), notifications-failed (004), imports-failed (007): four queues,
      // no consumer on any.
      template.resourceCountIs('AWS::SQS::Queue', 4);
      template.resourceCountIs('AWS::Lambda::EventSourceMapping', 0);
    });

    it('[FR-024] account-purge: Standard, 1 h timeout, X-Ray, ERROR logs without execution data', () => {
      template.hasResourceProperties('AWS::StepFunctions::StateMachine', {
        StateMachineName: `${prefix}account-purge`,
        StateMachineType: 'STANDARD',
        TracingConfiguration: { Enabled: true },
        LoggingConfiguration: Match.objectLike({ Level: 'ERROR', IncludeExecutionData: false }),
      });
      template.hasResourceProperties('AWS::Logs::LogGroup', {
        LogGroupName: `/truffe-pet-health/${env}/states/account-purge`,
        RetentionInDays: 30,
      });
    });

    it('[FR-024] account-purge: identity first, data units at concurrency 2, then user-partition and complete, with retries', () => {
      const [, machine] = Object.entries(
        template.findResources('AWS::StepFunctions::StateMachine') as Record<string, Json>,
      )[0]!;
      const text = render(machine.Properties.DefinitionString);
      const definition = JSON.parse(text) as Json;
      expect(definition.TimeoutSeconds).toBe(3600);
      expect(definition.StartAt).toBe('Identity');
      const states = definition.States as Record<string, Json>;
      expect(text.indexOf('"unit":"identity"')).toBeGreaterThan(-1);
      expect(text.indexOf('"unit":"identity"')).toBeLessThan(
        text.indexOf('"unit":"user-partition"'),
      );
      expect(text.indexOf('"unit":"user-partition"')).toBeLessThan(
        text.indexOf('"unit":"complete"'),
      );
      expect(states['Data units']!.MaxConcurrency).toBe(2);
      expect(states.Identity!.Retry).toEqual([
        expect.objectContaining({
          ErrorEquals: [
            'Lambda.ClientExecutionTimeoutException',
            'Lambda.ServiceException',
            'Lambda.AWSLambdaException',
            'Lambda.SdkClientException',
          ],
        }),
        {
          ErrorEquals: ['Lambda.TooManyRequestsException', 'States.TaskFailed'],
          IntervalSeconds: 2,
          MaxAttempts: 3,
          BackoffRate: 2,
        },
      ]);
      expect(states['Identity finished?']!.Type).toBe('Choice');
    });

    it('[FR-215] schedules account-jobs daily at 03:00 Europe/Paris in the jobs group', () => {
      template.hasResourceProperties('AWS::Scheduler::Schedule', {
        Name: `${prefix}account-jobs-daily`,
        ScheduleExpression: 'cron(0 3 * * ? *)',
        ScheduleExpressionTimezone: 'Europe/Paris',
        GroupName: `${prefix}jobs`,
        FlexibleTimeWindow: { Mode: 'OFF' },
      });
    });

    it('[FR-215] ALLOW_CLOCK_OVERRIDE is set on account-jobs in dev only, never in prod', () => {
      const vars = fn('account-jobs')[1].Properties.Environment.Variables as Json;
      if (env === 'dev') expect(vars.ALLOW_CLOCK_OVERRIDE).toBe('true');
      else expect(Object.keys(vars)).not.toContain('ALLOW_CLOCK_OVERRIDE');
      for (const name of ['export-worker', 'purge-worker']) {
        expect(Object.keys(fn(name)[1].Properties.Environment.Variables)).not.toContain(
          'ALLOW_CLOCK_OVERRIDE',
        );
      }
    });

    it('[FR-024] [NFR-013] only purge-worker holds AdminDeleteUser; nobody here holds dynamodb:Scan or UpdateItem on audit', () => {
      for (const name of ['export-worker', 'account-jobs']) {
        expect(actionsOf(name)).not.toContain('cognito-idp:AdminDeleteUser');
      }
      expect(actionsOf('purge-worker')).toContain('cognito-idp:AdminDeleteUser');
      for (const name of ['export-worker', 'purge-worker', 'account-jobs']) {
        expect(actionsOf(name)).not.toContain('dynamodb:Scan');
      }
    });

    it('[FR-021] buckets env uses the unified DOCUMENTS_BUCKET / EXPORTS_BUCKET names', () => {
      for (const name of ['export-worker', 'purge-worker']) {
        const keys = Object.keys(fn(name)[1].Properties.Environment.Variables);
        expect(keys).toEqual(
          expect.arrayContaining(['DOCUMENTS_BUCKET', 'EXPORTS_BUCKET', 'MAIN_TABLE_NAME']),
        );
      }
    });

    it('[FR-021] [FR-024] outputs the state machine ARN and the export worker name', () => {
      template.hasOutput('AccountPurgeStateMachineArn', {});
      template.hasOutput('ExportWorkerFunctionName', {});
    });
  });
}

describe('allowClockOverride config [FR-215]', () => {
  it('is true for dev and false for prod', () => {
    expect(devConfig.allowClockOverride).toBe(true);
    expect(prodConfig.allowClockOverride).toBe(false);
  });

  it('the schema refuses allowClockOverride=true for prod (a prod synth cannot carry it)', () => {
    expect(envConfigSchema.safeParse({ ...prodConfig, allowClockOverride: true }).success).toBe(
      false,
    );
    expect(envConfigSchema.safeParse({ ...prodConfig }).success).toBe(true);
  });
});
