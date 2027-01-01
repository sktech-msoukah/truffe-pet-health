// 011 health summary PDF, infrastructure (T030, CD-2): `api-reports` with `POST /v1/pets/{petId}/summary`.
// [FR-177] [FR-180] [NFR-013] [NFR-029] [NFR-031]
//
// - 1,024 MB / 15 s (12 s render budget + data load), 30-day log group (AppFunction), no reserved or provisioned
//   concurrency. The response is a base64 PDF of at most 4 MB (about 5.4 MB encoded, under the 6 MB Lambda limit).
// - PDFKit is bundled by esbuild (pure JavaScript; `nodeModules` would run the sharp-only native installer for nothing).
//   The vendored Noto Sans files (`services/api/assets/fonts`, OFL) are copied next to the handler as `fonts/` by an
//   afterBundling hook (`assetCopies`); `OFL.txt` travels with them. Two library data files are copied too (see
//   REPORTS_LIBRARY_DATA): without them the bundled PDFKit fails at run time (ENOENT `data.trie`).
// - Permissions only through exact `addToRolePolicy` statements (iam-precheck section 1): never `table.grant*Data` (it
//   adds `index/*`, no LeadingKeys). F-1 / CL-05: no GSI1, no GSI2, no `IMPORT#` leading key. Leading keys `USER#*` and
//   `PET#*` for reads, `RATE#*` for the rate-limit `UpdateItem` only. The route is not public: JWT authorizer.
import { Duration, Stack } from 'aws-cdk-lib';
import { HttpMethod, type HttpRoute } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import type { Table } from 'aws-cdk-lib/aws-dynamodb';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import type { ResolvedConfig } from '../../config/index.ts';
import { ssmPath } from '../naming.ts';
import type { ApiRoutes } from './api-routes.ts';
import { AppFunction } from './app-function.ts';

export const REPORTS_FUNCTION_NAME = 'api-reports';
export const REPORTS_MEMORY_MB = 1024;
export const REPORTS_TIMEOUT_SECONDS = 15;
export const REPORTS_ROUTE = { method: HttpMethod.POST, path: '/v1/pets/{petId}/summary' } as const;
export const REPORTS_ROUTE_KEY = 'POST /v1/pets/{petId}/summary';
/** Vendored fonts (Noto Sans 400 and 700, OFL.txt) copied to `<asset>/fonts`. */
export const REPORTS_FONTS = { from: 'services/api/assets/fonts', to: 'fonts' } as const;
/**
 * Data files that bundled libraries read next to the bundle at run time (proved by rendering from the bundle):
 * `unicode-properties/data.trie` (fontkit, read through `import.meta.url`), PDFKit's `data/` (the sRGB ICC profile) and
 * PDFKit's `standard-fonts/` (the default Helvetica, loaded at construction).
 */
export const REPORTS_LIBRARY_DATA = [
  { from: 'node_modules/unicode-properties/data.trie', to: 'data.trie' },
  { from: 'node_modules/pdfkit/js/data', to: 'data' },
  // The document constructor loads the default standard font (Helvetica) with `require('./standard-fonts/...')`.
  { from: 'node_modules/pdfkit/js/standard-fonts', to: 'standard-fonts' },
] as const;

export const REPORTS_READ_ACTIONS = ['dynamodb:GetItem', 'dynamodb:Query'] as const;
export const REPORTS_READ_LEADING_KEYS = ['USER#*', 'PET#*'] as const;
/** LSI2: `REC#<category>` of a pet partition. LSI1: `CONTACT#` of a user partition. No GSI (F-1). */
export const REPORTS_INDEXES = [MAIN_INDEX.LSI1, MAIN_INDEX.LSI2] as const;
export const REPORTS_RATE_LEADING_KEYS = ['RATE#*'] as const;

/** Sids asserted by `infra/test/reports.test.ts`. */
export const REPORTS_SIDS = {
  read: 'ReportsRead',
  rate: 'ReportsRate',
  ssm: 'HmacKey',
} as const;

export interface ReportsProps {
  readonly config: ResolvedConfig;
  readonly routes: ApiRoutes;
  readonly mainTable: Table;
}

/** `api-reports` and its route (Api stack). The route exists only when `config.reports.enabled`. */
export class Reports extends Construct {
  public readonly function: AppFunction;
  public readonly routes: readonly HttpRoute[];

  public constructor(scope: Construct, id: string, props: ReportsProps) {
    super(scope, id);
    const { config, mainTable } = props;
    const tableArn = mainTable.tableArn;
    const leading = (keys: readonly string[]): Record<string, Record<string, unknown>> => ({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...keys] },
      Null: { 'dynamodb:LeadingKeys': 'false' },
    });

    this.function = new AppFunction(this, 'Function', {
      config,
      name: REPORTS_FUNCTION_NAME,
      metricsContext: 'Reports',
      entry: 'services/api/src/reports/handler.ts',
      memorySize: REPORTS_MEMORY_MB,
      timeout: Duration.seconds(REPORTS_TIMEOUT_SECONDS),
      description: 'Health summary PDF of a pet, generated on demand and never stored (011).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        // Non-secret config read by the handler (fail-closed rate limit, CL-26). Validated 1-100 in config/schema.ts.
        SUMMARY_RATE_LIMIT_PER_HOUR: String(config.reports.rateLimitPerHour),
      },
      assetCopies: [REPORTS_FONTS, ...REPORTS_LIBRARY_DATA],
    });
    const fn = this.function.fn;
    fn.addToRolePolicy(
      new PolicyStatement({
        sid: REPORTS_SIDS.read,
        effect: Effect.ALLOW,
        actions: [...REPORTS_READ_ACTIONS],
        resources: [tableArn, ...REPORTS_INDEXES.map((index) => `${tableArn}/index/${index}`)],
        conditions: leading(REPORTS_READ_LEADING_KEYS),
      }),
    );
    // The rate limiter (`summary-pdf-sub`) is the only write: UpdateItem on RATE# of the main table.
    fn.addToRolePolicy(
      new PolicyStatement({
        sid: REPORTS_SIDS.rate,
        effect: Effect.ALLOW,
        actions: ['dynamodb:UpdateItem'],
        resources: [tableArn],
        conditions: leading(REPORTS_RATE_LEADING_KEYS),
      }),
    );
    fn.addToRolePolicy(
      new PolicyStatement({
        sid: REPORTS_SIDS.ssm,
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        resources: [
          Stack.of(this).formatArn({
            service: 'ssm',
            resource: 'parameter',
            resourceName: ssmPath(config, 'api', 'email-hmac-key').slice(1),
          }),
        ],
      }),
    );

    const integration = new HttpLambdaIntegration('ReportsIntegration', fn);
    this.routes = config.reports.enabled
      ? [props.routes.addRoute({ ...REPORTS_ROUTE, integration })]
      : [];
  }
}
