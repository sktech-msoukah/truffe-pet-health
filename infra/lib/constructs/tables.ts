// DynamoDB tables of the platform: `truffe-pet-health-<env>-main` and `truffe-pet-health-<env>-audit`
// (specs/000-platform-foundation/data-model.md §1, docs/architecture/data-model.md §13/§15,
// ADR-0002 orchestrator note, plan D9). Classic `dynamodb.Table` in both envs: dev is fixed
// provisioned with no auto scaling (0 scalable targets, 0 alarms), prod is on-demand with the
// max-throughput guards on the table and every GSI. Attribute and index names come from `keys.ts`.
// [PLT-06] [PFR-006] [NFR-007] [NFR-031]
import { ATTR, AUDIT_INDEX, MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import {
  AttributeType,
  BillingMode,
  ProjectionType,
  StreamViewType,
  Table,
  type GlobalSecondaryIndexProps,
  type PointInTimeRecoverySpecification,
  type TableProps,
} from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { resourceName } from '../naming.ts';

/** Short names of the tables (`truffe-pet-health-<env>-<name>`); IAM policies scope by them. */
export const TABLE_NAMES = { main: 'main', audit: 'audit' } as const;
export type TableKey = keyof typeof TABLE_NAMES;

type DynamoConfig = ResolvedConfig['dynamo'];

/** Per-index throughput settings of one table, derived from the env config. */
interface TableThroughput {
  readonly base: Partial<TableProps>;
  readonly gsi1: Partial<GlobalSecondaryIndexProps>;
  readonly gsi2: Partial<GlobalSecondaryIndexProps>;
}

/**
 * dev: `PROVISIONED` with the fixed capacities of data-model §13 (LSIs share the base capacity).
 * prod: `PAY_PER_REQUEST` with `maxRead/WriteRequestUnits` on the table and on each GSI.
 */
export function tableThroughput(dynamo: DynamoConfig, table: TableKey): TableThroughput {
  if (dynamo.billing === 'provisioned') {
    const units = dynamo[table];
    return {
      base: {
        billingMode: BillingMode.PROVISIONED,
        readCapacity: units.base.read,
        writeCapacity: units.base.write,
      },
      gsi1: { readCapacity: units.gsi1.read, writeCapacity: units.gsi1.write },
      gsi2: { readCapacity: units.gsi2.read, writeCapacity: units.gsi2.write },
    };
  }
  const max = dynamo[table];
  return {
    base: {
      billingMode: BillingMode.PAY_PER_REQUEST,
      maxReadRequestUnits: max.base.maxRead,
      maxWriteRequestUnits: max.base.maxWrite,
    },
    gsi1: { maxReadRequestUnits: max.gsi1.maxRead, maxWriteRequestUnits: max.gsi1.maxWrite },
    gsi2: { maxReadRequestUnits: max.gsi2.maxRead, maxWriteRequestUnits: max.gsi2.maxWrite },
  };
}

function pitrSpecification(config: ResolvedConfig): PointInTimeRecoverySpecification {
  return config.pitr.enabled
    ? { pointInTimeRecoveryEnabled: true, recoveryPeriodInDays: config.pitr.recoveryPeriodInDays }
    : { pointInTimeRecoveryEnabled: false };
}

/** Props shared by both tables: keys, TTL, protection per env, AWS owned encryption (default). */
function commonProps(config: ResolvedConfig, table: TableKey): TableProps {
  return {
    tableName: resourceName(config, TABLE_NAMES[table]),
    partitionKey: { name: ATTR.PK, type: AttributeType.STRING },
    sortKey: { name: ATTR.SK, type: AttributeType.STRING },
    timeToLiveAttribute: ATTR.TTL,
    pointInTimeRecoverySpecification: pitrSpecification(config),
    deletionProtection: config.deletionProtection,
    removalPolicy: config.removalPolicy,
    ...tableThroughput(config.dynamo, table).base,
  };
}

export interface TablesProps {
  readonly config: ResolvedConfig;
}

/** Main and audit tables. No auto scaling is ever attached (ADR-0002 orchestrator note). */
export class Tables extends Construct {
  /** `truffe-pet-health-<env>-main`: LSI1, LSI2, GSI1, GSI2, TTL, stream NEW_AND_OLD_IMAGES. */
  public readonly main: Table;
  /** `truffe-pet-health-<env>-audit`: GSI1 (by actor), GSI2 (by target), TTL, no stream. */
  public readonly audit: Table;

  public constructor(scope: Construct, id: string, props: TablesProps) {
    super(scope, id);
    const { config } = props;

    // LSIs must exist at creation and can never be added later (data-model §3, §16).
    const mainThroughput = tableThroughput(config.dynamo, 'main');
    this.main = new Table(this, 'Main', {
      ...commonProps(config, 'main'),
      stream: StreamViewType.NEW_AND_OLD_IMAGES,
    });
    this.main.addLocalSecondaryIndex({
      indexName: MAIN_INDEX.LSI1,
      sortKey: { name: ATTR.LSI1SK, type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });
    this.main.addLocalSecondaryIndex({
      indexName: MAIN_INDEX.LSI2,
      sortKey: { name: ATTR.LSI2SK, type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });
    this.main.addGlobalSecondaryIndex({
      indexName: MAIN_INDEX.GSI1,
      partitionKey: { name: ATTR.GSI1PK, type: AttributeType.STRING },
      sortKey: { name: ATTR.GSI1SK, type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
      ...mainThroughput.gsi1,
    });
    this.main.addGlobalSecondaryIndex({
      indexName: MAIN_INDEX.GSI2,
      partitionKey: { name: ATTR.GSI2PK, type: AttributeType.STRING },
      sortKey: { name: ATTR.GSI2SK, type: AttributeType.STRING },
      projectionType: ProjectionType.KEYS_ONLY,
      ...mainThroughput.gsi2,
    });

    const auditThroughput = tableThroughput(config.dynamo, 'audit');
    this.audit = new Table(this, 'Audit', commonProps(config, 'audit'));
    this.audit.addGlobalSecondaryIndex({
      indexName: AUDIT_INDEX.BY_ACTOR,
      partitionKey: { name: ATTR.GSI1PK, type: AttributeType.STRING },
      sortKey: { name: ATTR.GSI1SK, type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
      ...auditThroughput.gsi1,
    });
    this.audit.addGlobalSecondaryIndex({
      indexName: AUDIT_INDEX.BY_TARGET,
      partitionKey: { name: ATTR.GSI2PK, type: AttributeType.STRING },
      sortKey: { name: ATTR.GSI2SK, type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
      ...auditThroughput.gsi2,
    });

    // AwsSolutions-DDB3 (dev PITR off) is acknowledged in infra/lib/nag-suppressions.ts (T019).
  }

  /** Stream ARN of the main table (always defined: the stream is part of the construct). */
  public get mainStreamArn(): string {
    const arn = this.main.tableStreamArn;
    if (arn === undefined) throw new Error('The main table has no stream (data-model §1.1).');
    return arn;
  }
}
