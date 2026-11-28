// Physical naming helpers (iam/README.md "What the infra code must respect" §1, tasks.md "Global
// rules for every infra task"). The IAM JSON policies scope by these prefixes, so every explicit
// physical name MUST come from here. [PFR-002] [NFR-013]
import type { ResolvedConfig } from '../config/index.ts';

/** The subset of the resolved config the naming helpers need (keeps them easy to test). */
export type NamingConfig = Pick<ResolvedConfig, 'project' | 'envName' | 'account' | 'stackPrefix'>;

/** Stack ids of the app, in the deployment order of plan D7. */
export const STACK_IDS = [
  'EdgeCert',
  'Foundation',
  'Web',
  'Data',
  'Messaging',
  'Auth',
  'Workflows',
  'Api',
  'Observability',
] as const;
export type StackId = (typeof STACK_IDS)[number];

/** Region of the CloudFront certificate stack (PFR-005); every other stack uses `config.region`. */
export const EDGE_REGION = 'us-east-1';

const NAME_SEGMENT = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const BUCKET_NAME_MAX = 63;

export class NamingError extends Error {
  public override readonly name = 'NamingError';
}

function checkSegment(kind: string, value: string): void {
  if (!NAME_SEGMENT.test(value)) {
    throw new NamingError(
      `Invalid ${kind} "${value}": use lower-case kebab-case segments (a-z, 0-9, single dashes).`,
    );
  }
}

/** `truffe-pet-health-<env>`: the prefix of every explicit physical name. */
export function namePrefix(config: NamingConfig): string {
  return `${config.project}-${config.envName}`;
}

/**
 * `truffe-pet-health-<env>-<name>`: Lambda functions, tables, queues (DLQs end with `-dlq`),
 * topics, rules, schedules, alarms, dashboards, budgets, the SES configuration set...
 */
export function resourceName(config: NamingConfig, name: string): string {
  checkSegment('resource name', name);
  return `${namePrefix(config)}-${name}`;
}

/** `truffe-pet-health-<env>-<name>-<account>` (S3 names are global, hence the account suffix). */
export function bucketName(config: NamingConfig, name: string): string {
  const value = `${resourceName(config, name)}-${config.account}`;
  if (value.length > BUCKET_NAME_MAX) {
    throw new NamingError(
      `Bucket name "${value}" has ${value.length} characters (S3 allows ${BUCKET_NAME_MAX}).`,
    );
  }
  return value;
}

/** `/aws/lambda/truffe-pet-health-<env>-<functionName>`, the log group of an app function. */
export function lambdaLogGroupName(config: NamingConfig, functionName: string): string {
  return `/aws/lambda/${resourceName(config, functionName)}`;
}

/**
 * `/truffe-pet-health/<env>/<segments...>`: log groups that are not Lambda logs (API access
 * logs, Step Functions logs).
 */
export function logGroupName(config: NamingConfig, ...segments: string[]): string {
  return envPath(config, 'log group', segments);
}

/** `/truffe-pet-health/<env>/<segments...>`, for example `ssmPath(c, 'data', 'main-table-name')`. */
export function ssmPath(config: NamingConfig, ...segments: string[]): string {
  return envPath(config, 'SSM path', segments);
}

function envPath(config: NamingConfig, kind: string, segments: string[]): string {
  if (segments.length === 0) throw new NamingError(`A ${kind} needs at least one segment.`);
  for (const segment of segments) checkSegment(`${kind} segment`, segment);
  return `/${config.project}/${config.envName}/${segments.join('/')}`;
}

/** `TruffePetHealth-<Env>-<Stack>` (PFR-002). */
export function stackName(config: NamingConfig, stack: StackId): string {
  return `${config.stackPrefix}-${stack}`;
}

/**
 * `arn:aws:iam::<account>:role/truffe-pet-health-<env>-<name>`: literal ARN of a role with an
 * explicit name (plan D11), usable in resource policies without cross-stack tokens.
 */
export function roleArn(config: NamingConfig, name: string): string {
  return `arn:aws:iam::${config.account}:role/${resourceName(config, name)}`;
}

/** `truffe-pet-health-<env>-app-permissions-boundary` (iam/README.md §3, PFR-002). */
export function permissionsBoundaryName(config: NamingConfig): string {
  return resourceName(config, 'app-permissions-boundary');
}
