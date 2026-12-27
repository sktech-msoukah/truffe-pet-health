// Pets construct (003 T030): doc-processor, scan-completed-photos rule, pets-failed, pet-purge worker and state
// machine, account-jobs access. [US-020] [US-022] [FR-055] [FR-056] [NFR-012] [NFR-013] [NFR-029] [NFR-031]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { nativeModulesCommands } from '../../lib/constructs/app-function.ts';
import { DOC_PROCESSOR_NODE_MODULES } from '../../lib/constructs/pets.ts';
import { synth } from '../helpers/synth.ts';

type Json = Record<string, unknown>;
interface Statement {
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: Record<string, unknown>;
}

const ACCOUNT = '000000000000';

function resourcesOf(template: Template, type: string): [string, Json][] {
  return Object.entries(template.findResources(type) as Record<string, Json>);
}

/** Statements of the IAM policies whose JSON mentions `marker` (a logical id fragment of the role). */
function statementsOf(template: Template, marker: string): Statement[] {
  return resourcesOf(template, 'AWS::IAM::Policy')
    .filter(([id]) => id.includes(marker))
    .flatMap(
      ([, p]) => ((p.Properties as Json).PolicyDocument as { Statement: Statement[] }).Statement,
    );
}

const actionsOf = (st: Statement): string[] => [st.Action].flat();
const text = (value: unknown): string => JSON.stringify(value);

for (const env of ['dev', 'prod'] as const) {
  describe(`Pets construct, ${env}`, () => {
    const result = synth({ env, allowNoDomain: env === 'prod' });
    const template = result.template('Workflows');
    const prefix = `truffe-pet-health-${env}`;

    it('[FR-056] [NFR-013] doc-processor: reserved role name with the boundary, 2,048 MB / 120 s / 1,024 MB, arm64 (006 R-1)', () => {
      template.hasResourceProperties('AWS::IAM::Role', {
        RoleName: `${prefix}-doc-processor-role`,
        PermissionsBoundary: Match.anyValue(),
      });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${prefix}-doc-processor`,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
        MemorySize: 2048,
        Timeout: 120,
        EphemeralStorage: { Size: 1024 },
        TracingConfig: { Mode: 'Active' },
        Role: { 'Fn::GetAtt': [Match.stringLikeRegexp('DocProcessorServiceRole'), 'Arn'] },
        Environment: {
          Variables: Match.objectLike({
            MAIN_TABLE_NAME: Match.anyValue(),
            DOCUMENTS_BUCKET: Match.anyValue(),
            APP_ENV: env,
          }),
        },
      });
      const roles = resourcesOf(template, 'AWS::IAM::Role').filter(
        ([, r]) => (r.Properties as Json).RoleName !== undefined,
      );
      expect(roles.map(([, r]) => (r.Properties as Json).RoleName)).toEqual([
        `${prefix}-doc-processor-role`,
        // 004 (T029): the sweep schedule role is the other reserved name in this stack
        `${prefix}-notification-sweep-schedule-role`,
      ]);
    });

    it('[FR-056] [NFR-012] rule scan-completed-photos: exact pattern, env-scoped, wildcard on uploads/*/photos/*', () => {
      template.hasResourceProperties('AWS::Events::Rule', {
        Name: `${prefix}-scan-completed-photos`,
        EventPattern: {
          source: ['truffe.av'],
          'detail-type': ['ScanCompleted'],
          detail: {
            env: [env],
            bucket: [`${prefix}-documents-${ACCOUNT}`],
            key: [{ wildcard: 'uploads/*/photos/*' }],
          },
        },
      });
    });

    it('[FR-116] [NFR-012] D24 rule scan-completed-documents: exact pattern on uploads/*/docs/*, env-scoped, disjoint from the photo rule', () => {
      template.hasResourceProperties('AWS::Events::Rule', {
        Name: `${prefix}-scan-completed-documents`,
        EventPattern: {
          source: ['truffe.av'],
          'detail-type': ['ScanCompleted'],
          detail: {
            env: [env],
            bucket: [`${prefix}-documents-${ACCOUNT}`],
            key: [{ wildcard: 'uploads/*/docs/*' }],
          },
        },
      });
      const rule = resourcesOf(template, 'AWS::Events::Rule').find(
        ([, r]) => (r.Properties as Json).Name === `${prefix}-scan-completed-documents`,
      )!;
      const targets = (rule[1].Properties as Json).Targets as Json[];
      expect(targets).toHaveLength(1);
      expect(targets[0]!.RetryPolicy).toEqual({
        MaximumRetryAttempts: 2,
        MaximumEventAgeInSeconds: 3600,
      });
      expect(text(targets[0]!.DeadLetterConfig)).toContain('PetsFailedQueue');
      expect(text(targets[0]!.Arn)).toContain('DocProcessor');
      // One Lambda permission per rule at most; both rules exist and no vault key can match either pattern.
      const keys = resourcesOf(template, 'AWS::Events::Rule')
        .map(([, r]) => text((r.Properties as Json).EventPattern ?? {}))
        .filter((p) => p.includes('"wildcard"'));
      expect(keys.filter((k) => k.includes('uploads/*/photos/*'))).toHaveLength(1);
      expect(keys.filter((k) => k.includes('uploads/*/docs/*'))).toHaveLength(1);
      expect(keys.some((k) => k.includes('vault'))).toBe(false);
    });

    it('[FR-116] R-05 doc-processor bundles sharp, pdfjs-dist and @napi-rs/canvas as arm64 native modules', () => {
      expect([...DOC_PROCESSOR_NODE_MODULES]).toEqual(['sharp', 'pdfjs-dist', '@napi-rs/canvas']);
      const commands = nativeModulesCommands('/out', DOC_PROCESSOR_NODE_MODULES);
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatch(/ sharp@[\d.]+ pdfjs-dist@[\d.]+ @napi-rs\/canvas@[\d.]+$/);
    });

    it('[NFR-031] rule target: doc-processor, 2 retries, 1 h max age, DLQ pets-failed', () => {
      const rule = resourcesOf(template, 'AWS::Events::Rule').find(
        ([, r]) => (r.Properties as Json).Name === `${prefix}-scan-completed-photos`,
      )!;
      const targets = (rule[1].Properties as Json).Targets as Json[];
      expect(targets).toHaveLength(1);
      expect(targets[0]!.RetryPolicy).toEqual({
        MaximumRetryAttempts: 2,
        MaximumEventAgeInSeconds: 3600,
      });
      expect(text(targets[0]!.DeadLetterConfig)).toContain('PetsFailedQueue');
      expect(text(targets[0]!.Arn)).toContain('DocProcessor');
    });

    it('[NFR-031] async invoke: 2 retries, on failure -> pets-failed; no event source mapping anywhere', () => {
      const configs = resourcesOf(template, 'AWS::Lambda::EventInvokeConfig').filter(([, c]) =>
        text(c).includes('DocProcessor'),
      );
      expect(configs).toHaveLength(1);
      expect((configs[0]![1].Properties as Json).MaximumRetryAttempts).toBe(2);
      // CR-13: 6 h max event age (decision recorded by the code review).
      expect((configs[0]![1].Properties as Json).MaximumEventAgeInSeconds).toBe(21600);
      expect(text((configs[0]![1].Properties as Json).DestinationConfig)).toContain(
        'PetsFailedQueue',
      );
      expect(resourcesOf(template, 'AWS::Lambda::EventSourceMapping')).toHaveLength(0);
    });

    it('[FR-055] [NFR-031] CR-08: pet-purge FAILED/TIMED_OUT/ABORTED executions reach pets-failed via an env-scoped rule', () => {
      const rule = resourcesOf(template, 'AWS::Events::Rule').find(
        ([, r]) => (r.Properties as Json).Name === `${prefix}-pet-purge-failed`,
      )!;
      const props = rule[1].Properties as Json;
      expect(props.EventPattern).toEqual({
        source: ['aws.states'],
        'detail-type': ['Step Functions Execution Status Change'],
        detail: {
          status: ['FAILED', 'TIMED_OUT', 'ABORTED'],
          stateMachineArn: [`arn:aws:states:eu-west-1:${ACCOUNT}:stateMachine:${prefix}-pet-purge`],
        },
      });
      const targets = props.Targets as Json[];
      expect(targets).toHaveLength(1);
      expect(text(targets[0]!.Arn)).toContain('PetsFailedQueue');
      expect(text(targets[0]!.InputTransformer)).toContain('$.detail.executionArn');
    });

    it('[NFR-029] [NFR-031] pets-failed: SSE-SQS, 14 days, TLS only, no consumer', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: `${prefix}-pets-failed`,
        SqsManagedSseEnabled: true,
        MessageRetentionPeriod: 14 * 24 * 3600,
      });
      const policy = resourcesOf(template, 'AWS::SQS::QueuePolicy').filter(([, p]) =>
        text(p).includes('PetsFailedQueue'),
      );
      expect(text(policy)).toContain('aws:SecureTransport');
    });

    it('[FR-055] pet-purge-worker: 512 MB / 60 s, env, grants exact (no index, no Scan, audit PutItem only)', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${prefix}-pet-purge-worker`,
        MemorySize: 512,
        Timeout: 60,
        Environment: {
          Variables: Match.objectLike({
            MAIN_TABLE_NAME: Match.anyValue(),
            AUDIT_TABLE_NAME: Match.anyValue(),
            DOCUMENTS_BUCKET: Match.anyValue(),
          }),
        },
      });
      const statements = statementsOf(template, 'PetsPurgeWorkerFunctionServiceRoleDefaultPolicy');
      const all = text(statements);
      expect(all).not.toMatch(/dynamodb:Scan|dynamodb:PartiQL|dynamodb:\*|s3:\*/);
      expect(all).not.toContain('/index/');
      const main = statements.find((st) => actionsOf(st).includes('dynamodb:BatchWriteItem'))!;
      expect(actionsOf(main).sort()).toEqual([
        'dynamodb:BatchWriteItem',
        'dynamodb:DeleteItem',
        'dynamodb:GetItem',
        'dynamodb:Query',
        'dynamodb:UpdateItem',
      ]);
      const audit = statements.filter((st) => actionsOf(st).includes('dynamodb:PutItem'));
      expect(audit).toHaveLength(1);
      expect(actionsOf(audit[0]!)).toEqual(['dynamodb:PutItem']);
      const list = statements.find((st) => actionsOf(st).includes('s3:ListBucketVersions'))!;
      expect(actionsOf(list).sort()).toEqual(['s3:ListBucket', 's3:ListBucketVersions']);
      expect(list.Condition).toEqual({ StringLike: { 's3:prefix': ['photos/*', 'uploads/*'] } });
      const del = statements.find((st) => actionsOf(st).includes('s3:DeleteObjectVersion'))!;
      expect(text(del.Resource)).toContain('/photos/*');
      expect(text(del.Resource)).toContain('/uploads/*/photos/*');
      expect(actionsOf(del).sort()).toEqual(['s3:DeleteObject', 's3:DeleteObjectVersion']);
      expect(del.Condition).toBeUndefined();
      expect(text(del.Resource)).not.toContain('/vault/*');
      expect(text(del.Resource)).not.toContain('/docs/*');
      // 006 documents unit (L-1): vault + docs staging, DeleteObject only (no DeleteObjectVersion; F-4 30-day expiry).
      const docDel = statements.find((st) => text(st.Resource).includes('/vault/*'))!;
      expect(actionsOf(docDel)).toEqual(['s3:DeleteObject']);
      expect(text(docDel.Resource)).toContain('/uploads/*/docs/*');
      expect(text(docDel.Resource)).not.toContain('/photos/');
      expect(docDel.Condition).toBeUndefined();
      expect(list.Resource).toBeDefined();
      expect(text(list.Resource)).not.toContain('vault');
    });

    it('[FR-056] [NFR-012] [NFR-013] doc-processor grants exact: tagged put on photos/*, staging read, KMS via S3, no Scan', () => {
      const statements = statementsOf(template, 'DocProcessorServiceRoleDefaultPolicy');
      expect(text(statements)).not.toMatch(/dynamodb:Scan|dynamodb:PartiQL|s3:\*|dynamodb:\*/);
      const table = statements.find((st) => actionsOf(st).includes('dynamodb:UpdateItem'))!;
      // 006: the vault commit is a transaction (Update, ConditionCheck, Put PDOC#/NOTIF#) and removes items.
      expect(actionsOf(table).sort()).toEqual([
        'dynamodb:ConditionCheckItem',
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
      ]);
      // [FR-056] F-3 (iam-reconciliation): vault commit and notifications never delete table items
      expect(actionsOf(table)).not.toContain('dynamodb:DeleteItem');
      expect(text(table.Resource)).not.toContain('/index/');
      const puts = statements.filter((st) => actionsOf(st).includes('s3:PutObject'));
      // photos/*, vault/* and (007) imports/*: never uploads/.
      expect(puts).toHaveLength(3);
      for (const put of puts) {
        expect(actionsOf(put).sort()).toEqual(['s3:PutObject', 's3:PutObjectTagging']);
        expect(put.Condition).toEqual({
          'ForAllValues:StringEquals': { 's3:RequestObjectTagKeys': ['scan-status'] },
        });
        expect(text(put.Resource)).not.toContain('uploads');
      }
      const photoPut = puts.find((st) => text(st.Resource).includes('/photos/*'))!;
      const vaultPut = puts.find((st) => text(st.Resource).includes('/vault/*'))!;
      const importsPut = puts.find((st) => text(st.Resource).includes('/imports/*'))!;
      expect(photoPut).toBeDefined();
      expect(vaultPut).toBeDefined();
      expect(importsPut).toBeDefined();
      expect(text(importsPut.Resource)).not.toContain('/vault/');
      expect(text(vaultPut.Resource)).not.toContain('/photos/');
      const staging = statements.find(
        (st) =>
          actionsOf(st).includes('s3:DeleteObjectVersion') &&
          text(st.Resource).includes('/photos/*'),
      )!;
      expect(actionsOf(staging).sort()).toEqual([
        's3:DeleteObject',
        's3:DeleteObjectVersion',
        's3:GetObject',
        's3:GetObjectVersion',
      ]);
      expect(text(staging.Resource)).toContain('uploads/*/photos/*');
      const renditions = statements.find(
        (st) =>
          actionsOf(st).length === 2 &&
          actionsOf(st).includes('s3:GetObject') &&
          actionsOf(st).includes('s3:DeleteObject'),
      )!;
      expect(text(renditions.Resource)).toContain('/photos/*');
      expect(text(renditions.Resource)).not.toContain('uploads');
      // 006 documents: staging read + clean-up on uploads/*/docs/* (with versions), vault delete only (no vault read).
      const docStaging = statements.find(
        (st) =>
          actionsOf(st).includes('s3:DeleteObjectVersion') &&
          text(st.Resource).includes('uploads/*/docs/*'),
      )!;
      expect(actionsOf(docStaging).sort()).toEqual([
        's3:DeleteObject',
        's3:DeleteObjectVersion',
        's3:GetObject',
        's3:GetObjectVersion',
      ]);
      expect(text(docStaging.Resource)).not.toContain('/photos/');
      const vaultDelete = statements.find(
        (st) =>
          actionsOf(st).join() === 's3:DeleteObject' && text(st.Resource).includes('/vault/*'),
      )!;
      expect(vaultDelete).toBeDefined();
      expect(vaultDelete.Condition).toBeUndefined();
      const vaultActions = statements
        .filter((st) => text(st.Resource).includes('/vault/'))
        .flatMap((st) => actionsOf(st))
        .sort();
      expect(vaultActions).toEqual(['s3:DeleteObject', 's3:PutObject', 's3:PutObjectTagging']);
      expect(text(statements)).not.toMatch(/ListBucket|BatchGetItem|BatchWriteItem|TransactWrite/);
      for (const st of statements.filter((s) => actionsOf(s).includes('kms:Decrypt'))) {
        expect(st.Condition).toEqual({
          StringEquals: { 'kms:ViaService': 's3.eu-west-1.amazonaws.com' },
        });
      }
      // 007: the only invoke is the import-worker (the imports branch triggers it after the last file is ready).
      const invokes = statements.filter((st) => actionsOf(st).includes('lambda:InvokeFunction'));
      expect(invokes).toHaveLength(1);
      expect(text(invokes[0]!.Resource)).toContain('-import-worker');
    });

    it('[FR-055] [NFR-029] pet-purge: Standard, 1 h, ERROR logs without execution data, X-Ray, log group 30 d', () => {
      const [, sm] = resourcesOf(template, 'AWS::StepFunctions::StateMachine').find(
        ([, r]) => (r.Properties as Json).StateMachineName === `${prefix}-pet-purge`,
      )!;
      const props = sm.Properties as Json;
      expect(props.StateMachineType).toBe('STANDARD');
      expect(props.TracingConfiguration).toEqual({ Enabled: true });
      expect(props.LoggingConfiguration).toMatchObject({
        Level: 'ERROR',
        IncludeExecutionData: false,
      });
      const definition = JSON.parse(
        JSON.stringify(
          (props.DefinitionString as Json)['Fn::Join'] ?? props.DefinitionString,
        ).replace(/\{\\"(Fn::GetAtt|Ref)\\":[^}]*\}/g, 'ARN'),
      ) as unknown;
      const def = (
        Array.isArray(definition) ? (definition as unknown[])[1] : definition
      ) as unknown[];
      const parsed = JSON.parse(def.map((p) => (typeof p === 'string' ? p : 'ARN')).join('')) as {
        TimeoutSeconds: number;
        StartAt: string;
        States: Record<string, Json>;
      };
      expect(parsed.TimeoutSeconds).toBe(3600);
      template.hasResourceProperties('AWS::Logs::LogGroup', {
        LogGroupName: `/truffe-pet-health/${env}/states/pet-purge`,
        RetentionInDays: 30,
      });

      // Units in order via their first state.
      const firstStates = ['notifications', 'documents', 'trips', 's3', 'partition', 'complete'];
      let index = -1;
      for (const unit of firstStates) {
        const at = Object.keys(parsed.States).indexOf(`${unit} start`);
        expect(at).toBeGreaterThan(index);
        index = at;
      }
      expect(parsed.StartAt).toBe('notifications start');
      expect(text(parsed.States)).toContain('"IntervalSeconds":2');
      expect(text(parsed.States)).toContain('"BackoffRate":2');
      // Every task catches to the failure notice, which sends {kind, petId, executionArn} then fails.
      const lambdaTasks = Object.values(parsed.States).filter(
        (s) => s.Type === 'Task' && s.Retry !== undefined,
      );
      expect(lambdaTasks).toHaveLength(12);
      for (const task of lambdaTasks) {
        expect(task.Catch).toEqual([
          { ErrorEquals: ['States.ALL'], ResultPath: '$.error', Next: 'Pet purge failed' },
        ]);
      }
      // CR2-03: no separate notification state; the FAILED status rule is the single path to pets-failed.
      expect(parsed.States['Notify failure']).toBeUndefined();
      expect(parsed.States['Pet purge failed']!.Type).toBe('Fail');
      // Loop cap: 200 iterations, then the failure notice.
      const check = parsed.States['s3 finished?'] as { Choices: Json[]; Default: string };
      expect(parsed.States['s3 start']).toMatchObject({ Result: { count: 1 } });
      expect(check.Choices).toHaveLength(2);
      expect(check.Choices[1]).toMatchObject({
        Variable: '$.iter.count',
        NumericGreaterThanEquals: 200,
        Next: 'Pet purge failed',
      });
    });

    it('[FR-055] [NFR-013] state machine role: invoke pet-purge-worker only, no SendMessage (CR2-03)', () => {
      const petsStatements = resourcesOf(template, 'AWS::IAM::Policy').filter(([id]) =>
        id.startsWith('PetsPurgeStateMachineRole'),
      );
      expect(petsStatements).toHaveLength(1);
      const all = (
        (petsStatements[0]![1].Properties as Json).PolicyDocument as { Statement: Statement[] }
      ).Statement;
      const invoke = all.filter((st) => actionsOf(st).includes('lambda:InvokeFunction'));
      expect(invoke).toHaveLength(1);
      expect(text(invoke[0]!.Resource)).toContain('PetsPurgeWorker');
      expect(all.some((st) => actionsOf(st).includes('sqs:SendMessage'))).toBe(false);
    });

    it('[FR-055] account-jobs: PET_PURGE_STATE_MACHINE_ARN, StartExecution and DescribeExecution on pet-purge', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `${prefix}-account-jobs`,
        Environment: {
          Variables: Match.objectLike({
            PET_PURGE_STATE_MACHINE_ARN: Match.anyValue(),
            ACCOUNT_PURGE_STATE_MACHINE_ARN: Match.anyValue(),
          }),
        },
      });
      const statements = statementsOf(template, 'AccountJobsFunctionServiceRoleDefaultPolicy');
      const start = statements.filter(
        (st) =>
          actionsOf(st).includes('states:StartExecution') &&
          text(st.Resource).includes('PetsPurgeStateMachine'),
      );
      expect(start).toHaveLength(1);
      const describe = statements.filter(
        (st) =>
          actionsOf(st).includes('states:DescribeExecution') &&
          text(st.Resource).includes('pet-purge'),
      );
      expect(describe).toHaveLength(1);
    });

    it('[NFR-012] scan gate untouched: the Workflows stack has no bucket policy; outputs for the runbook exist', () => {
      expect(resourcesOf(template, 'AWS::S3::BucketPolicy')).toHaveLength(0);
      for (const id of [
        'PetPurgeStateMachineArn',
        'DocProcessorFunctionName',
        'PetsFailedQueueUrl',
      ]) {
        expect(Object.keys(template.findOutputs(id))).toHaveLength(1);
      }
    });
  });
}
