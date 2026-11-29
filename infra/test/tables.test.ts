// Tables tests (T023): gap coverage on top of test/stacks/data-stack.test.ts (T021).
// Covers what T021 does not: prod main key/index/projection/TTL parity, attribute types,
// dev/prod index parity and per-env capacity-mode exclusivity.
// [PLT-06] [PFR-006] [NFR-007] [NFR-031]
import { ATTR, MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import type { Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { synth } from './helpers/synth.ts';

interface CfnTable {
  readonly Properties: Record<string, unknown>;
}
interface Gsi {
  readonly IndexName: string;
  readonly KeySchema: unknown;
  readonly Projection: { readonly ProjectionType: string };
}

function tables(template: Template): CfnTable[] {
  return Object.values(template.findResources('AWS::DynamoDB::Table')) as CfnTable[];
}

function byName(template: Template, suffix: string): CfnTable {
  const found = tables(template).find((t) => String(t.Properties.TableName).endsWith(suffix));
  if (!found) throw new Error(`Table *${suffix} not found`);
  return found;
}

function keySchema(pk: string, sk: string): unknown {
  return [
    { AttributeName: pk, KeyType: 'HASH' },
    { AttributeName: sk, KeyType: 'RANGE' },
  ];
}

function indexShape(table: CfnTable): unknown {
  return {
    lsi: table.Properties.LocalSecondaryIndexes,
    gsi: ((table.Properties.GlobalSecondaryIndexes ?? []) as Gsi[]).map((g) => ({
      IndexName: g.IndexName,
      KeySchema: g.KeySchema,
      Projection: g.Projection,
    })),
    key: table.Properties.KeySchema,
    ttl: table.Properties.TimeToLiveSpecification,
    stream: table.Properties.StreamSpecification,
  };
}

describe('Tables (T023 gaps)', () => {
  let dev: Template;
  let prod: Template;

  beforeAll(() => {
    dev = synth({ env: 'dev' }).template('Data');
    prod = synth({ env: 'prod', allowNoDomain: true }).template('Data');
  });

  it('[PFR-006] prod main: PK/SK, GSI1 ALL, GSI2 KEYS_ONLY, LSI1/LSI2 ALL, TTL', () => {
    const main = byName(prod, '-main');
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
    const gsis = (main.Properties.GlobalSecondaryIndexes as Gsi[]).map((g) => [
      g.IndexName,
      g.KeySchema,
      g.Projection,
    ]);
    expect(gsis).toEqual([
      [MAIN_INDEX.GSI1, keySchema(ATTR.GSI1PK, ATTR.GSI1SK), { ProjectionType: 'ALL' }],
      [MAIN_INDEX.GSI2, keySchema(ATTR.GSI2PK, ATTR.GSI2SK), { ProjectionType: 'KEYS_ONLY' }],
    ]);
    expect(main.Properties.TimeToLiveSpecification).toEqual({
      AttributeName: ATTR.TTL,
      Enabled: true,
    });
  });

  it('[PFR-006] [NFR-007] key schema, indexes, TTL and stream are identical in dev and prod', () => {
    for (const suffix of ['-main', '-audit']) {
      expect(indexShape(byName(prod, suffix))).toEqual(indexShape(byName(dev, suffix)));
    }
  });

  it('[PFR-006] every key attribute is a String (S)', () => {
    for (const template of [dev, prod]) {
      for (const t of tables(template)) {
        const defs = t.Properties.AttributeDefinitions as {
          AttributeName: string;
          AttributeType: string;
        }[];
        expect(defs.length).toBeGreaterThan(0);
        for (const d of defs) expect(d.AttributeType).toBe('S');
      }
    }
  });

  it('[NFR-031] dev total provisioned capacity never exceeds the free tier (<= 25/25)', () => {
    let read = 0;
    let write = 0;
    for (const t of tables(dev)) {
      const gsis = (t.Properties.GlobalSecondaryIndexes ?? []) as {
        ProvisionedThroughput?: { ReadCapacityUnits: number; WriteCapacityUnits: number };
      }[];
      const all = [
        t.Properties.ProvisionedThroughput as {
          ReadCapacityUnits: number;
          WriteCapacityUnits: number;
        },
        ...gsis.map((g) => g.ProvisionedThroughput),
      ];
      for (const p of all) {
        expect(p).toBeDefined();
        read += p?.ReadCapacityUnits ?? 0;
        write += p?.WriteCapacityUnits ?? 0;
      }
    }
    expect(read).toBeLessThanOrEqual(25);
    expect(write).toBeLessThanOrEqual(25);
  });

  it('[NFR-031] prod has no provisioned capacity and no auto scaling anywhere', () => {
    for (const t of tables(prod)) {
      expect(t.Properties.ProvisionedThroughput).toBeUndefined();
      for (const g of (t.Properties.GlobalSecondaryIndexes ?? []) as {
        ProvisionedThroughput?: unknown;
      }[]) {
        expect(g.ProvisionedThroughput).toBeUndefined();
      }
    }
    const result = synth({ env: 'prod', allowNoDomain: true });
    for (const template of Object.values(result.templates)) {
      const res = (template.toJSON() as { Resources?: Record<string, { Type: string }> }).Resources;
      const types = Object.values(res ?? {}).map((r) => r.Type);
      expect(types.filter((x) => x.startsWith('AWS::ApplicationAutoScaling::'))).toEqual([]);
    }
  });
});
