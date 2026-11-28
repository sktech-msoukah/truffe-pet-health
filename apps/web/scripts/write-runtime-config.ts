// Runtime config writer [PLT-02] [PLT-03] [PFR-023] [NFR-013] (plan D15).
//
// Reads the CDK outputs file written by `cdk deploy --outputs-file` (shape
// `{ "<StackName>": { "<OutputKey>": "value" } }`), maps the public outputs to the
// web runtime configuration, validates it with the strict `RuntimeConfigSchema`
// and writes `<distDir>/config.json`. Public identifiers only, never a secret.
//
// Usage (from apps/web, run by deploy.yml after `npm run build -w apps/web`):
//   APP_ENV=dev APP_VERSION=$GITHUB_SHA \
//     npm run write-config -w apps/web -- --outputs ../../cdk-outputs.json --dist dist
//
// Env: APP_ENV (fallback DEPLOY_ENV), APP_VERSION (fallback GITHUB_SHA).
// Defaults: --outputs <repo root>/cdk-outputs.json, --dist apps/web/dist.
// Exit codes: 0 written, 1 any error (missing/conflicting output, invalid value, I/O).
// Logs name the keys only, never the values.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  APP_REGION,
  RuntimeConfigSchema,
  type RuntimeConfig,
} from '@truffe-pet-health/shared/config/runtime-config';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_OUTPUTS_FILE = path.resolve(webDir, '..', '..', 'cdk-outputs.json');
export const DEFAULT_DIST_DIR = path.join(webDir, 'dist');
export const CONFIG_FILE_NAME = 'config.json';

/** CDK output keys read by the writer (stack outputs of Api, Auth and Web). */
export const REQUIRED_OUTPUT_KEYS = ['ApiUrl', 'UserPoolId', 'UserPoolClientId', 'WebUrl'] as const;

export type RequiredOutputKey = (typeof REQUIRED_OUTPUT_KEYS)[number];

export type CdkOutputs = Record<string, Record<string, unknown>>;

/** An error with a message safe to print (key names only). */
export class RuntimeConfigError extends Error {
  override name = 'RuntimeConfigError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates the `{ stack: { key: value } }` shape of the CDK outputs file. */
export function parseCdkOutputs(raw: string): CdkOutputs {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RuntimeConfigError('the CDK outputs file is not valid JSON');
  }
  if (!isRecord(parsed)) {
    throw new RuntimeConfigError('the CDK outputs file must be an object keyed by stack name');
  }
  const outputs: CdkOutputs = {};
  for (const [stack, stackOutputs] of Object.entries(parsed)) {
    if (!isRecord(stackOutputs)) {
      throw new RuntimeConfigError(`the outputs of stack "${stack}" must be an object`);
    }
    outputs[stack] = stackOutputs;
  }
  return outputs;
}

/**
 * Finds an output key across every stack. Fails when it is missing, empty, not a string,
 * or present in two stacks with different values.
 */
export function findOutput(outputs: CdkOutputs, key: string): string {
  const found: { stack: string; value: string }[] = [];
  for (const [stack, stackOutputs] of Object.entries(outputs)) {
    if (!Object.hasOwn(stackOutputs, key)) continue;
    const value = stackOutputs[key];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new RuntimeConfigError(
        `CDK output "${key}" in stack "${stack}" is empty or not a string`,
      );
    }
    found.push({ stack, value: value.trim() });
  }
  const first = found[0];
  if (first === undefined) {
    throw new RuntimeConfigError(`missing CDK output "${key}" (not found in any stack)`);
  }
  const conflict = found.find((entry) => entry.value !== first.value);
  if (conflict !== undefined) {
    throw new RuntimeConfigError(
      `conflicting CDK output "${key}": stacks "${first.stack}" and "${conflict.stack}" have different values`,
    );
  }
  return first.value;
}

/** Removes every trailing slash (the schema requires bare https origins). */
export function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

export interface BuildOptions {
  env: string | undefined;
  appVersion: string | undefined;
}

/** Maps the CDK outputs to a validated runtime configuration. */
export function buildRuntimeConfig(outputs: CdkOutputs, options: BuildOptions): RuntimeConfig {
  const missing = REQUIRED_OUTPUT_KEYS.filter(
    (key) => !Object.values(outputs).some((stackOutputs) => Object.hasOwn(stackOutputs, key)),
  );
  if (missing.length > 0) {
    throw new RuntimeConfigError(
      `missing CDK output${missing.length > 1 ? 's' : ''} ${missing.map((key) => `"${key}"`).join(', ')} (not found in any stack)`,
    );
  }
  if (options.env === undefined || options.env.trim() === '') {
    throw new RuntimeConfigError('APP_ENV (or DEPLOY_ENV) is not set');
  }
  if (options.appVersion === undefined || options.appVersion.trim() === '') {
    throw new RuntimeConfigError('APP_VERSION (or GITHUB_SHA) is not set');
  }

  const candidate = {
    env: options.env.trim(),
    region: APP_REGION,
    apiBaseUrl: stripTrailingSlashes(findOutput(outputs, 'ApiUrl')),
    webUrl: stripTrailingSlashes(findOutput(outputs, 'WebUrl')),
    cognito: {
      userPoolId: findOutput(outputs, 'UserPoolId'),
      userPoolClientId: findOutput(outputs, 'UserPoolClientId'),
    },
    appVersion: options.appVersion.trim(),
  };

  const result = RuntimeConfigSchema.safeParse(candidate);
  if (!result.success) {
    // Paths and Zod messages only: the values are never echoed.
    const fields = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new RuntimeConfigError(`invalid runtime config: ${fields}`);
  }
  return result.data;
}

export interface WriteOptions extends BuildOptions {
  outputsFile: string;
  distDir: string;
}

/** Reads the outputs file, builds the config and writes `<distDir>/config.json`. */
export async function writeRuntimeConfig(options: WriteOptions): Promise<string> {
  let raw: string;
  try {
    raw = await readFile(options.outputsFile, 'utf8');
  } catch {
    throw new RuntimeConfigError(`cannot read the CDK outputs file ${options.outputsFile}`);
  }
  const config = buildRuntimeConfig(parseCdkOutputs(raw), options);
  await mkdir(options.distDir, { recursive: true });
  const target = path.join(options.distDir, CONFIG_FILE_NAME);
  await writeFile(target, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return target;
}

/** CLI entry point. Returns the process exit code. */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        outputs: { type: 'string' },
        dist: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    });
    const target = await writeRuntimeConfig({
      outputsFile: path.resolve(values.outputs ?? DEFAULT_OUTPUTS_FILE),
      distDir: path.resolve(values.dist ?? DEFAULT_DIST_DIR),
      env: env.APP_ENV ?? env.DEPLOY_ENV,
      appVersion: env.APP_VERSION ?? env.GITHUB_SHA,
    });
    process.stdout.write(
      `write-runtime-config: wrote ${target} (keys: env, region, apiBaseUrl, webUrl, cognito.userPoolId, cognito.userPoolClientId, appVersion)\n`,
    );
    return 0;
  } catch (error) {
    const message =
      error instanceof RuntimeConfigError || error instanceof TypeError
        ? error.message
        : 'unexpected error while writing the runtime config';
    console.error(`write-runtime-config: ${message}`);
    return 1;
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  process.exitCode = await main();
}
