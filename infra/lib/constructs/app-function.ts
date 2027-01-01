// AppFunction: the only way to create a zip Lambda function in this app (PFR-014, architecture §5).
// NodejsFunction with Node.js 22.x on arm64, an ESM bundle (esbuild, minified, source maps, AWS SDK
// v3 external, `createRequire` banner for CommonJS dependencies), the explicit name
// `truffe-pet-health-<env>-<name>`, an explicit log group `/aws/lambda/<name>` with 30-day retention
// (no `logRetention` prop, so no `Custom::LogRetention`), JSON logs, active X-Ray tracing, no VPC,
// and the platform environment (`APP_ENV`, `APP_VERSION`, `POWERTOOLS_*`, `NODE_OPTIONS`).
// `appImageFunctionDefaults()` gives container-image functions the same name, log group, tracing
// and arm64 rules. [PLT-04] [PFR-014] [NFR-020] [NFR-029]
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Duration, type Size } from 'aws-cdk-lib';
import {
  ApplicationLogLevel,
  Architecture,
  LoggingFormat,
  Runtime,
  Tracing,
  type DockerImageFunctionProps,
} from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { ManagedPolicy, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { lambdaLogGroupName, NamingError, resourceName } from '../naming.ts';

/** Repository root (npm workspaces root): esbuild `projectRoot` and base of relative entries. */
export const REPO_ROOT: string = fileURLToPath(new URL('../../../', import.meta.url));

/** The root lockfile (`depsLockFilePath`): one lockfile for the whole monorepo (plan D1). */
export const ROOT_LOCKFILE: string = resolve(REPO_ROOT, 'package-lock.json');

/** Installs prebuilt linux-arm64 native modules into the bundle without Docker (T028, plan D5/R-1). */
export const NATIVE_MODULES_SCRIPT: string = fileURLToPath(
  new URL('../../scripts/install-native-modules.mjs', import.meta.url),
);

/** Exact version of `name` in the root lockfile (the version the unit tests ran against). */
export function lockedVersion(name: string, lockFile: string = ROOT_LOCKFILE): string {
  const lock = JSON.parse(readFileSync(lockFile, 'utf8')) as {
    packages?: Record<string, { version?: string }>;
  };
  const version = lock.packages?.[`node_modules/${name}`]?.version;
  if (version === undefined) {
    throw new NamingError(`nodeModules: "${name}" is not in ${lockFile}; run npm install.`);
  }
  return version;
}

/**
 * `afterBundling` hook commands for `nodeModules`: one portable `node` call (cmd on Windows, bash on
 * Linux) that installs `name@<locked version>` for linux/arm64/glibc into the asset and fails the
 * synth when the arm64 binary is missing. The CDK `nodeModules` mechanism (`npm ci` with a one-package
 * package.json and the root lockfile) cannot take `--os/--cpu` and is therefore not used.
 */
export function nativeModulesCommands(outputDir: string, modules: readonly string[]): string[] {
  if (modules.length === 0) return [];
  const specs = modules.map((name) => `${name}@${lockedVersion(name)}`);
  return [`node "${NATIVE_MODULES_SCRIPT}" "${outputDir}" ${specs.join(' ')}`];
}

/** Copies a folder into the asset (011: the PDF fonts of `api-reports`), one portable `node` call. */
export const COPY_ASSETS_SCRIPT: string = fileURLToPath(
  new URL('../../scripts/copy-assets.mjs', import.meta.url),
);

/** A folder copied into the bundle after esbuild: `from` absolute or relative to the repo root, `to` relative to the asset root. */
export interface AssetCopy {
  readonly from: string;
  readonly to: string;
}

/** `afterBundling` commands of `assetCopies` (quoted paths, forward slashes so that cmd and bash agree). */
export function assetCopyCommands(outputDir: string, copies: readonly AssetCopy[]): string[] {
  return copies.map(({ from, to }) => {
    const source = isAbsolute(from) ? from : resolve(REPO_ROOT, from);
    return `node "${COPY_ASSETS_SCRIPT}" "${source}" "${outputDir}/${to}"`;
  });
}

/** PFR-014 defaults for zip functions. */
export const APP_FUNCTION_DEFAULTS = {
  memorySize: 512,
  timeout: Duration.seconds(10),
} as const;

/**
 * ESM banner: esbuild ESM output has no `require`, `__filename` or `__dirname`, which some CommonJS
 * dependencies still use (the Emscripten loader of libheif-js reads `__dirname` at init: without it the
 * doc-processor failed every invocation on dev, T043). The aliases avoid clashing with bundled imports.
 */
export const ESM_REQUIRE_BANNER = [
  "import { createRequire as __appCreateRequire } from 'node:module';",
  "import { fileURLToPath as __appFileURLToPath } from 'node:url';",
  "import { dirname as __appDirname } from 'node:path';",
  'const require = __appCreateRequire(import.meta.url);',
  'const __filename = __appFileURLToPath(import.meta.url);',
  'const __dirname = __appDirname(__filename);',
].join('');

/** Variables owned by the construct; `environment` may not override them. */
export const RESERVED_ENV_VARS = [
  'APP_ENV',
  'APP_VERSION',
  'POWERTOOLS_SERVICE_NAME',
  'POWERTOOLS_METRICS_NAMESPACE',
  'POWERTOOLS_LOG_LEVEL',
  'NODE_OPTIONS',
] as const;

/** Retention by configured days (the schema pins 30 days, NFR-020). */
const LOG_RETENTION: Record<ResolvedConfig['logRetentionDays'], RetentionDays> = {
  30: RetentionDays.ONE_MONTH,
};

/** PascalCase segment of the metrics namespace `Truffe/<env>/<context>`, e.g. `Platform`, `AV`. */
const METRICS_CONTEXT = /^[A-Z][A-Za-z0-9]*$/;

/** The config subset the construct needs. */
export type AppFunctionConfig = Pick<
  ResolvedConfig,
  | 'project'
  | 'envName'
  | 'account'
  | 'stackPrefix'
  | 'appVersion'
  | 'logRetentionDays'
  | 'removalPolicy'
>;

/** Props shared by zip and image functions. */
export interface AppFunctionBaseProps {
  readonly config: AppFunctionConfig;
  /** Kebab-case name after the env prefix, e.g. `api-platform` -> `truffe-pet-health-<env>-api-platform`. */
  readonly name: string;
  /** Metrics namespace segment: `POWERTOOLS_METRICS_NAMESPACE=Truffe/<env>/<metricsContext>`. */
  readonly metricsContext: string;
  /** `POWERTOOLS_SERVICE_NAME`; defaults to `name`. */
  readonly serviceName?: string;
  /** Extra non-secret environment variables (cannot override `RESERVED_ENV_VARS`). */
  readonly environment?: Readonly<Record<string, string>>;
  readonly description?: string;
}

export interface AppFunctionProps extends AppFunctionBaseProps {
  /** Handler file: absolute, or relative to the repository root (e.g. `services/api/src/platform/handler.ts`). */
  readonly entry: string;
  /** Exported handler name. Default `handler`. */
  readonly handler?: string;
  /** Default 512 MB (PFR-014). */
  readonly memorySize?: number;
  /** Default 10 s (PFR-014); API routes must stay at or below 29 s. */
  readonly timeout?: Duration;
  readonly ephemeralStorageSize?: Size;
  /** Default `Tracing.ACTIVE`; the notification sweep passes through (CD-4). */
  readonly tracing?: Tracing;
  /**
   * Explicit physical role name `truffe-pet-health-<env>-<roleName>` (e.g. `doc-processor-role`),
   * for resource policies that name the role (000 D11). The role keeps the managed
   * AWSLambdaBasicExecutionRole and receives the env permissions boundary like every other role.
   */
  readonly roleName?: string;
  /**
   * Native modules kept out of the esbuild bundle and installed as linux-arm64 prebuilts into the asset
   * (e.g. `['sharp']`), at the version of the root lockfile. No Docker needed (plan D5, R-1).
   */
  readonly nodeModules?: readonly string[];
  /** Folders copied into the asset after bundling (e.g. `services/api/assets/fonts` -> `fonts`). */
  readonly assetCopies?: readonly AssetCopy[];
}

function checkMetricsContext(value: string): void {
  if (!METRICS_CONTEXT.test(value)) {
    throw new NamingError(
      `Invalid metrics context "${value}": use a PascalCase segment (e.g. "Platform", "AV").`,
    );
  }
}

/** Platform environment of every app function (PFR-014, NFR-029). */
export function appFunctionEnvironment(props: AppFunctionBaseProps): Record<string, string> {
  checkMetricsContext(props.metricsContext);
  const extra = props.environment ?? {};
  const clash = RESERVED_ENV_VARS.filter((key) => key in extra);
  if (clash.length > 0) {
    throw new NamingError(
      `Function "${props.name}": environment must not override ${clash.join(', ')}.`,
    );
  }
  return {
    ...extra,
    APP_ENV: props.config.envName,
    APP_VERSION: props.config.appVersion,
    POWERTOOLS_SERVICE_NAME: props.serviceName ?? props.name,
    POWERTOOLS_METRICS_NAMESPACE: `Truffe/${props.config.envName}/${props.metricsContext}`,
    POWERTOOLS_LOG_LEVEL: 'INFO',
    NODE_OPTIONS: '--enable-source-maps',
  };
}

/** Explicit log group `/aws/lambda/truffe-pet-health-<env>-<name>`, 30-day retention (NFR-020). */
export function createAppLogGroup(
  scope: Construct,
  id: string,
  config: AppFunctionConfig,
  name: string,
): LogGroup {
  return new LogGroup(scope, id, {
    logGroupName: lambdaLogGroupName(config, name),
    retention: LOG_RETENTION[config.logRetentionDays],
    removalPolicy: config.removalPolicy,
  });
}

/** Zip function of the app. Use `fn` for grants, integrations and event sources. */
export class AppFunction extends Construct {
  public readonly fn: NodejsFunction;
  public readonly logGroup: LogGroup;
  /** `truffe-pet-health-<env>-<name>`. */
  public readonly functionName: string;
  /** Absolute path of the handler entry (read by the D17 import scan of the SSM grant test). */
  public readonly entryPath: string;

  public constructor(scope: Construct, id: string, props: AppFunctionProps) {
    super(scope, id);
    this.functionName = resourceName(props.config, props.name);
    this.entryPath = isAbsolute(props.entry) ? props.entry : resolve(REPO_ROOT, props.entry);
    const environment = appFunctionEnvironment(props);
    this.logGroup = createAppLogGroup(this, 'LogGroup', props.config, props.name);

    // Same shape as the CDK default service role (id `ServiceRole`, so the nag registry paths match).
    const role =
      props.roleName === undefined
        ? undefined
        : new Role(this, 'ServiceRole', {
            roleName: resourceName(props.config, props.roleName),
            assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
            managedPolicies: [
              ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
            ],
          });
    const nodeModules = props.nodeModules ?? [];
    const assetCopies = props.assetCopies ?? [];

    this.fn = new NodejsFunction(this, 'Function', {
      functionName: this.functionName,
      ...(role !== undefined && { role }),
      ...(props.description !== undefined && { description: props.description }),
      entry: isAbsolute(props.entry) ? props.entry : resolve(REPO_ROOT, props.entry),
      handler: props.handler ?? 'handler',
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: props.memorySize ?? APP_FUNCTION_DEFAULTS.memorySize,
      timeout: props.timeout ?? APP_FUNCTION_DEFAULTS.timeout,
      ...(props.ephemeralStorageSize && { ephemeralStorageSize: props.ephemeralStorageSize }),
      logGroup: this.logGroup,
      loggingFormat: LoggingFormat.JSON,
      applicationLogLevelV2: ApplicationLogLevel.INFO,
      tracing: props.tracing ?? Tracing.ACTIVE,
      environment,
      projectRoot: REPO_ROOT,
      depsLockFilePath: ROOT_LOCKFILE,
      bundling: {
        format: OutputFormat.ESM,
        target: 'node22',
        mainFields: ['module', 'main'],
        minify: true,
        sourceMap: true,
        sourcesContent: false,
        externalModules: ['@aws-sdk/*', ...nodeModules],
        banner: ESM_REQUIRE_BANNER,
        ...((nodeModules.length > 0 || assetCopies.length > 0) && {
          commandHooks: {
            beforeBundling: () => [],
            beforeInstall: () => [],
            afterBundling: (_inputDir: string, outputDir: string) => [
              ...nativeModulesCommands(outputDir, nodeModules),
              ...assetCopyCommands(outputDir, assetCopies),
            ],
          },
        }),
      },
    });
  }
}

/** The PFR-014 props of a container-image function (memory, timeout and code stay with the caller). */
export type AppImageFunctionDefaults = Required<
  Pick<
    DockerImageFunctionProps,
    'functionName' | 'architecture' | 'tracing' | 'logGroup' | 'loggingFormat' | 'environment'
  >
> &
  Pick<DockerImageFunctionProps, 'description'>;

/**
 * Defaults of an image function (ClamAV scanner and updater, ADR-0009): explicit name, explicit
 * log group created in `scope` with id `<id>LogGroup`, arm64, active tracing, JSON logs and the
 * platform environment. Spread them into `new DockerImageFunction(...)`.
 * Their cdk-nag findings are acknowledged by the registry `infra/lib/nag-suppressions.ts` (T019).
 */
export function appImageFunctionDefaults(
  scope: Construct,
  id: string,
  props: AppFunctionBaseProps,
): AppImageFunctionDefaults {
  const environment = appFunctionEnvironment(props);
  return {
    functionName: resourceName(props.config, props.name),
    ...(props.description !== undefined && { description: props.description }),
    architecture: Architecture.ARM_64,
    tracing: Tracing.ACTIVE,
    logGroup: createAppLogGroup(scope, `${id}LogGroup`, props.config, props.name),
    loggingFormat: LoggingFormat.JSON,
    environment,
  };
}
