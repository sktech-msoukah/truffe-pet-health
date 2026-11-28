// Data stack: tables (T021), buckets and malware-scan construct (T022+). Depends on Foundation and
// Web (plan D7). [PLT-06] [PFR-006] [NFR-007] [NFR-031]
import { CfnOutput } from 'aws-cdk-lib';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { ssmPath } from '../naming.ts';
import { Tables } from '../constructs/tables.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { FoundationStack } from './foundation-stack.ts';
import type { WebStack } from './web-stack.ts';

export interface DataStackProps extends AppStackProps {
  readonly foundation: FoundationStack;
  /** For the fallback CORS origin of the documents bucket (plan D7). */
  readonly web: WebStack;
}

/** One exported value: CfnOutput id = `outputId`, SSM String parameter `/<project>/<env>/data/<ssmName>`. */
interface DataExport {
  readonly outputId: string;
  readonly ssmName: string;
  readonly value: string;
  readonly description: string;
}

/** `TruffePetHealth-<Env>-Data`. */
export class DataStack extends AppStack {
  public readonly foundation: FoundationStack;
  public readonly web: WebStack;
  /** Main and audit tables (data-model §1). */
  public readonly tables: Tables;

  public constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    this.foundation = props.foundation;
    this.web = props.web;

    // --- Tables (T021, data-model §1) -------------------------------------------------------
    this.tables = new Tables(this, 'Tables', { config: this.config });
    this.exportValues([
      {
        outputId: 'MainTableName',
        ssmName: 'main-table-name',
        value: this.tables.main.tableName,
        description: 'Name of the main DynamoDB table.',
      },
      {
        outputId: 'MainTableArn',
        ssmName: 'main-table-arn',
        value: this.tables.main.tableArn,
        description: 'ARN of the main DynamoDB table.',
      },
      {
        outputId: 'MainTableStreamArn',
        ssmName: 'main-table-stream-arn',
        value: this.tables.mainStreamArn,
        description: 'Stream ARN (NEW_AND_OLD_IMAGES) of the main DynamoDB table.',
      },
      {
        outputId: 'AuditTableName',
        ssmName: 'audit-table-name',
        value: this.tables.audit.tableName,
        description: 'Name of the audit DynamoDB table.',
      },
    ]);

    // --- Buckets, malware scan (T022+): add below, reusing `exportValues` when needed. -------
  }

  /** Stack output (exact id) + SSM String parameter under `/truffe-pet-health/<env>/data/` (data-model §1.4). */
  protected exportValues(values: readonly DataExport[]): void {
    for (const { outputId, ssmName, value, description } of values) {
      new CfnOutput(this, outputId, { value, description });
      new StringParameter(this, `${outputId}Parameter`, {
        parameterName: ssmPath(this.config, 'data', ssmName),
        stringValue: value,
        description,
      });
    }
  }
}
