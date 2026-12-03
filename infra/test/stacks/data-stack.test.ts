// Data stack tables (T021): keys, indexes, capacity and protection per env, outputs and SSM.
// [PLT-06] [PFR-006] [NFR-007] [NFR-031]
import { ATTR, AUDIT_INDEX, MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { synth } from '../helpers/synth.ts';

const MAIN = 'truffe-pet-health-dev-main';
const AUDIT = 'truffe-pet-health-dev-audit';
const PROD_MAIN = 'truffe-pet-health-prod-main';
const PROD_AUDIT = 'truffe-pet-health-prod-audit';

interface CfnResource {
  readonly Type: string;
  readonly Properties: Record<string, unknown>;
  readonly DeletionPolicy?: string;
  readonly UpdateReplacePolicy?: string;
}
interface Throughput {
  readonly ReadCapacityUnits?: number;
  readonly WriteCapacityUnits?: number;
}
interface OnDemand {
  readonly MaxReadRequestUnits?: number;
  readonly MaxWriteRequestUnits?: number;
}
interface Gsi {
  readonly IndexName: string;
  readonly KeySchema: unknown;
  readonly Projection: { readonly ProjectionType: string };
  readonly ProvisionedThroughput?: Throughput;
  readonly OnDemandThroughput?: OnDemand;
}

function tables(template: Template): Record<string, CfnResource> {
  return template.findResources('AWS::DynamoDB::Table') as Record<string, CfnResource>;
}

function tableByName(template: Template, name: string): CfnResource {
  const found = Object.values(tables(template)).find((t) => t.Properties.TableName === name);
  if (!found) throw new Error(`Table ${name} not found`);
  return found;
}

function gsis(table: CfnResource): Gsi[] {
  return (table.Properties.GlobalSecondaryIndexes ?? []) as Gsi[];
}

function keySchema(pk: string, sk: string): unknown {
  return [
    { AttributeName: pk, KeyType: 'HASH' },
    { AttributeName: sk, KeyType: 'RANGE' },
  ];
}

describe('Data stack tables', () => {
  let dev: Template;
  let prod: Template;

  beforeAll(() => {
    dev = synth({ env: 'dev' }).template('Data');
    prod = synth({ env: 'prod', allowNoDomain: true }).template('Data');
  });

  describe('[PFR-006] keys and indexes (both envs)', () => {
    it('[PLT-06] [PFR-006] creates exactly the main and audit tables with explicit names', () => {
      dev.resourceCountIs('AWS::DynamoDB::Table', 2);
      prod.resourceCountIs('AWS::DynamoDB::Table', 2);
      const devNames = Object.values(tables(dev)).map((t) => t.Properties.TableName);
      const prodNames = Object.values(tables(prod)).map((t) => t.Properties.TableName);
      expect(devNames.sort()).toEqual([AUDIT, MAIN]);
      expect(prodNames.sort()).toEqual([PROD_AUDIT, PROD_MAIN]);
    });

    it('[PFR-006] main table: PK/SK, LSI1/LSI2 ALL, GSI1 ALL, GSI2 KEYS_ONLY, TTL, stream', () => {
      const main = tableByName(dev, MAIN);
      expect(main.Properties.KeySchema).toEqual(keySchema(ATTR.PK, ATTR.SK));
      expect(main.Properties.LocalSecondaryIndexes).toEqual([
        {
          IndexName: MAIN_INDEX.LSI1,
          KeySchema: keySchema(ATTR.PK, ATTR.LSI1SK),
          Projection: { ProjectionType: 'ALL' },
        },
        {
          IndexName: MAIN_INDEX.LSI2,
          KeySchema: keySchema(ATTR.PK, ATTR.LSI2SK),
          Projection: { ProjectionType: 'ALL' },
        },
      ]);
      const indexes = gsis(main).map((g) => ({
        IndexName: g.IndexName,
        KeySchema: g.KeySchema,
        Projection: g.Projection,
      }));
      expect(indexes).toEqual([
        {
          IndexName: MAIN_INDEX.GSI1,
          KeySchema: keySchema(ATTR.GSI1PK, ATTR.GSI1SK),
          Projection: { ProjectionType: 'ALL' },
        },
        {
          IndexName: MAIN_INDEX.GSI2,
          KeySchema: keySchema(ATTR.GSI2PK, ATTR.GSI2SK),
          Projection: { ProjectionType: 'KEYS_ONLY' },
        },
      ]);
      expect(main.Properties.TimeToLiveSpecification).toEqual({
        AttributeName: ATTR.TTL,
        Enabled: true,
      });
      expect(main.Properties.StreamSpecification).toEqual({
        StreamViewType: 'NEW_AND_OLD_IMAGES',
      });
      const attrs = (main.Properties.AttributeDefinitions as { AttributeName: string }[])
        .map((a) => a.AttributeName)
        .sort();
      expect(attrs).toEqual(
        [
          ATTR.PK,
          ATTR.SK,
          ATTR.LSI1SK,
          ATTR.LSI2SK,
          ATTR.GSI1PK,
          ATTR.GSI1SK,
          ATTR.GSI2PK,
          ATTR.GSI2SK,
        ].sort(),
      );
    });

    it('[PFR-006] audit table: PK/SK, GSI1/GSI2 ALL, TTL, no stream, no LSI', () => {
      for (const [template, name] of [
        [dev, AUDIT],
        [prod, PROD_AUDIT],
      ] as const) {
        const audit = tableByName(template, name);
        expect(audit.Properties.KeySchema).toEqual(keySchema(ATTR.PK, ATTR.SK));
        expect(audit.Properties.LocalSecondaryIndexes).toBeUndefined();
        expect(audit.Properties.StreamSpecification).toBeUndefined();
        expect(audit.Properties.TimeToLiveSpecification).toEqual({
          AttributeName: ATTR.TTL,
          Enabled: true,
        });
        expect(gsis(audit).map((g) => [g.IndexName, g.KeySchema, g.Projection])).toEqual([
          [AUDIT_INDEX.BY_ACTOR, keySchema(ATTR.GSI1PK, ATTR.GSI1SK), { ProjectionType: 'ALL' }],
          [AUDIT_INDEX.BY_TARGET, keySchema(ATTR.GSI2PK, ATTR.GSI2SK), { ProjectionType: 'ALL' }],
        ]);
      }
    });

    it('[PFR-006] prod main keeps the same LSIs and the stream', () => {
      const main = tableByName(prod, PROD_MAIN);
      expect(main.Properties.LocalSecondaryIndexes).toHaveLength(2);
      expect(main.Properties.StreamSpecification).toEqual({
        StreamViewType: 'NEW_AND_OLD_IMAGES',
      });
    });

    it('[PFR-006] uses the AWS owned key (no SSESpecification)', () => {
      for (const t of [...Object.values(tables(dev)), ...Object.values(tables(prod))]) {
        expect(t.Properties.SSESpecification).toBeUndefined();
      }
    });
  });

  describe('[NFR-031] dev: fixed provisioned capacity inside the free tier', () => {
    it('[PFR-006] [NFR-031] PROVISIONED with the exact capacities of data-model §13', () => {
      const main = tableByName(dev, MAIN);
      const audit = tableByName(dev, AUDIT);
      // CloudFormation defaults BillingMode to PROVISIONED; CDK omits it in that case.
      for (const t of [main, audit]) {
        expect([undefined, 'PROVISIONED']).toContain(t.Properties.BillingMode);
      }
      expect(main.Properties.ProvisionedThroughput).toEqual({
        ReadCapacityUnits: 11,
        WriteCapacityUnits: 8,
      });
      expect(gsis(main).map((g) => [g.IndexName, g.ProvisionedThroughput])).toEqual([
        [MAIN_INDEX.GSI1, { ReadCapacityUnits: 6, WriteCapacityUnits: 5 }],
        [MAIN_INDEX.GSI2, { ReadCapacityUnits: 3, WriteCapacityUnits: 3 }],
      ]);
      expect(audit.Properties.ProvisionedThroughput).toEqual({
        ReadCapacityUnits: 2,
        WriteCapacityUnits: 3,
      });
      expect(gsis(audit).map((g) => [g.IndexName, g.ProvisionedThroughput])).toEqual([
        [AUDIT_INDEX.BY_ACTOR, { ReadCapacityUnits: 1, WriteCapacityUnits: 3 }],
        [AUDIT_INDEX.BY_TARGET, { ReadCapacityUnits: 2, WriteCapacityUnits: 3 }],
      ]);
      for (const t of [main, audit]) {
        expect(t.Properties.OnDemandThroughput).toBeUndefined();
        for (const g of gsis(t)) expect(g.OnDemandThroughput).toBeUndefined();
      }
    });

    it('[NFR-031] total provisioned capacity computed from the template is <= 25 RCU / 25 WCU', () => {
      let read = 0;
      let write = 0;
      for (const t of Object.values(tables(dev))) {
        const all = [
          t.Properties.ProvisionedThroughput as Throughput,
          ...gsis(t).map((g) => g.ProvisionedThroughput ?? {}),
        ];
        for (const p of all) {
          read += p.ReadCapacityUnits ?? 0;
          write += p.WriteCapacityUnits ?? 0;
        }
      }
      expect(read).toBe(25);
      expect(write).toBe(25);
    });

    it('[NFR-031] creates no Application Auto Scaling resource in any stack', () => {
      const result = synth({ env: 'dev' });
      for (const template of Object.values(result.templates)) {
        const resources = (template.toJSON() as { Resources?: Record<string, CfnResource> })
          .Resources;
        const types = Object.values(resources ?? {}).map((r) => r.Type);
        expect(types.filter((t) => t.startsWith('AWS::ApplicationAutoScaling::'))).toEqual([]);
      }
    });

    it('[NFR-007] PITR off, no deletion protection, DESTROY', () => {
      for (const t of Object.values(tables(dev))) {
        expect(t.Properties.PointInTimeRecoverySpecification).toEqual({
          PointInTimeRecoveryEnabled: false,
        });
        expect(t.Properties.DeletionProtectionEnabled).toBe(false);
        expect(t.DeletionPolicy).toBe('Delete');
        expect(t.UpdateReplacePolicy).toBe('Delete');
      }
    });
  });

  describe('[NFR-007] prod: on-demand with guards and full protection', () => {
    it('[PFR-006] [NFR-031] PAY_PER_REQUEST with max throughput on the table and every GSI', () => {
      const expected: Record<string, OnDemand> = {
        [PROD_MAIN]: { MaxReadRequestUnits: 2000, MaxWriteRequestUnits: 1000 },
        [PROD_AUDIT]: { MaxReadRequestUnits: 500, MaxWriteRequestUnits: 500 },
      };
      for (const [name, max] of Object.entries(expected)) {
        const t = tableByName(prod, name);
        expect(t.Properties.BillingMode).toBe('PAY_PER_REQUEST');
        expect(t.Properties.ProvisionedThroughput).toBeUndefined();
        expect(t.Properties.OnDemandThroughput).toEqual(max);
        expect(gsis(t)).toHaveLength(2);
        for (const g of gsis(t)) {
          expect(g.OnDemandThroughput).toEqual(max);
          expect(g.ProvisionedThroughput).toBeUndefined();
        }
      }
    });

    it('[NFR-007] PITR 35 days, deletion protection, RETAIN', () => {
      for (const t of Object.values(tables(prod))) {
        expect(t.Properties.PointInTimeRecoverySpecification).toEqual({
          PointInTimeRecoveryEnabled: true,
          RecoveryPeriodInDays: 35,
        });
        expect(t.Properties.DeletionProtectionEnabled).toBe(true);
        expect(t.DeletionPolicy).toBe('Retain');
        expect(t.UpdateReplacePolicy).toBe('Retain');
      }
    });
  });

  describe('[PFR-006] outputs and SSM String parameters (data-model §1.4)', () => {
    const exportsOf = (env: 'dev' | 'prod'): [string, string, string, string][] => [
      ['MainTableName', `/truffe-pet-health/${env}/data/main-table-name`, 'Main', 'Ref'],
      ['MainTableArn', `/truffe-pet-health/${env}/data/main-table-arn`, 'Main', 'Arn'],
      [
        'MainTableStreamArn',
        `/truffe-pet-health/${env}/data/main-table-stream-arn`,
        'Main',
        'StreamArn',
      ],
      ['AuditTableName', `/truffe-pet-health/${env}/data/audit-table-name`, 'Audit', 'Ref'],
    ];

    for (const env of ['dev', 'prod'] as const) {
      it(`[PFR-006] ${env}: exact output ids and SSM parameters bound to the tables`, () => {
        const template = env === 'dev' ? dev : prod;
        const outputs = template.toJSON().Outputs as Record<string, { Value: unknown }>;
        // 4 table parameters + 3 bucket parameters (T022, asserted in test/constructs/buckets.test.ts).
        template.resourceCountIs('AWS::SSM::Parameter', 7);
        const logicalIds = Object.fromEntries(
          Object.entries(tables(template)).map(([id, t]) => [
            String(t.Properties.TableName).endsWith('-main') ? 'Main' : 'Audit',
            id,
          ]),
        );
        for (const [outputId, path, table, attr] of exportsOf(env)) {
          const tableId = logicalIds[table];
          const value = attr === 'Ref' ? { Ref: tableId } : { 'Fn::GetAtt': [tableId, attr] };
          expect(outputs[outputId]?.Value).toEqual(value);
          template.hasResourceProperties('AWS::SSM::Parameter', {
            Name: path,
            Type: 'String',
            Value: value,
          });
        }
      });
    }

    it('[PFR-006] parameters are String (never SecureString) and under /data/', () => {
      const params = dev.findResources('AWS::SSM::Parameter', {
        Properties: { Type: Match.not('String') },
      });
      expect(Object.keys(params)).toEqual([]);
    });
  });
});
