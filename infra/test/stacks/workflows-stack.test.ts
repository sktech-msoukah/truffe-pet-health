// Workflows stack assertions (T039): the ScanCompleted log rule (exact name and env/bucket
// pattern), its CloudWatch Logs target, the log group (30 days, removal policy per env) and the
// EventBridge -> Logs resource policy scoped to the rule. [PLT-05] [PFR-012] [NFR-020]
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
} from '@truffe-pet-health/shared/events/scan-completed';
import type { CfnBucket } from 'aws-cdk-lib/aws-s3';
import type { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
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
    const [logGroupId, logGroup] = only(template, 'AWS::Logs::LogGroup');
    const [policyId, resourcePolicy] = only(template, 'AWS::Logs::ResourcePolicy');
    const [, rule] = only(template, 'AWS::Events::Rule');

    it(`[PLT-05] [PFR-012] creates exactly one rule, ${ruleName}, on the default bus`, () => {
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
      template.resourceCountIs('AWS::Lambda::Function', 0);
      template.resourceCountIs('AWS::IAM::Role', 0);
    });
  });
}

describe('Workflows stack, dev and prod isolation', () => {
  const patternOf = (env: 'dev' | 'prod'): { detail: { env: string[]; bucket: string[] } } => {
    const template = synth({ env, allowNoDomain: env === 'prod' }).template('Workflows');
    const [, rule] = only(template, 'AWS::Events::Rule');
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
