// Data stack: tables (T021), buckets (T022) and malware-scan construct (T036+). Depends on
// Foundation and Web (plan D7). [PLT-06] [PFR-006] [PFR-007] [NFR-007] [NFR-009] [NFR-020] [NFR-031]
import { CfnOutput } from 'aws-cdk-lib';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { ssmPath } from '../naming.ts';
import { Buckets } from '../constructs/buckets.ts';
import { MalwareScan } from '../constructs/malware-scan.ts';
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
  /** Documents, exports and av-definitions buckets (PFR-007). */
  public readonly buckets: Buckets;
  /** ClamAV scanner, updater, scan queue and scan gate (T036, PFR-009 to PFR-011). */
  public readonly malwareScan: MalwareScan;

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

    // --- Buckets (T022, PFR-007) -------------------------------------------------------------
    this.buckets = new Buckets(this, 'Buckets', {
      config: this.config,
      userContentKey: this.foundation.userContentKey,
      corsOrigins: this.documentsCorsOrigins(),
    });
    this.exportValues([
      {
        outputId: 'DocumentsBucketName',
        ssmName: 'documents-bucket-name',
        value: this.buckets.documents.bucketName,
        description: 'Name of the documents bucket (uploads/, vault/, photos/).',
      },
      {
        outputId: 'ExportsBucketName',
        ssmName: 'exports-bucket-name',
        value: this.buckets.exports.bucketName,
        description: 'Name of the exports bucket (exports/, summaries/).',
      },
      {
        outputId: 'AvDefinitionsBucketName',
        ssmName: 'av-definitions-bucket-name',
        value: this.buckets.avDefinitions.bucketName,
        description: 'Name of the ClamAV definitions bucket.',
      },
    ]);

    // --- Malware scan (T036, PFR-009 to PFR-011, ADR-0009) -----------------------------------
    this.malwareScan = new MalwareScan(this, 'MalwareScan', {
      config: this.config,
      documents: this.buckets.documents,
      avDefinitions: this.buckets.avDefinitions,
      userContentKey: this.foundation.userContentKey,
      alarmTopic: this.foundation.alarmTopic,
    });
    if (this.malwareScan.selftest !== undefined) {
      // Dev only (plan D13): invoked by deploy.yml after each dev deploy. Output only, no SSM.
      new CfnOutput(this, 'AvSelftestFunctionName', {
        value: this.malwareScan.selftest.functionName,
        description: 'Name of the dev-only AV self-test function (plan D13).',
      });
    }
  }

  /**
   * CORS origins of the documents bucket (PFR-007): the env's web origin from the Web stack
   * (`https://<webHost>` in domain mode, the CloudFront domain in fallback mode, plan D7) plus the
   * env's extra origins (`http://localhost:5173` in dev only).
   */
  private documentsCorsOrigins(): string[] {
    return [this.web.webOrigin, ...this.config.extraCorsOrigins];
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
