// @vitest-environment node
// Runtime config writer tests [PLT-02] [PLT-03] [PFR-023] [NFR-013].
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { RuntimeConfigSchema } from '@truffe-pet-health/shared/config/runtime-config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIG_FILE_NAME,
  buildRuntimeConfig,
  main,
  stripTrailingSlashes,
  type CdkOutputs,
} from './write-runtime-config';

const execFileAsync = promisify(execFile);
const scriptPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'write-runtime-config.ts',
);

const USER_POOL_ID = 'eu-west-1_AbC123xyz';
const CLIENT_ID = 'a1b2c3d4e5f6g7h8i9j0k1l2m3';

function sampleOutputs(): CdkOutputs {
  return {
    'TruffePetHealth-Dev-Api': { ApiUrl: 'https://abc123.execute-api.eu-west-1.amazonaws.com/' },
    'TruffePetHealth-Dev-Auth': { UserPoolId: USER_POOL_ID, UserPoolClientId: CLIENT_ID },
    'TruffePetHealth-Dev-Web': {
      WebUrl: 'https://d111111abcdef8.cloudfront.net',
      WebBucketName: 'truffe-pet-health-dev-web-123456789012',
      DistributionId: 'E2EXAMPLE',
    },
  };
}

const ENV = { APP_ENV: 'dev', APP_VERSION: '0123456789abcdef0123456789abcdef01234567' };

describe('write-runtime-config', () => {
  let dir: string;
  let outputsFile: string;
  let distDir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tph-runtime-config-'));
    outputsFile = path.join(dir, 'cdk-outputs.json');
    distDir = path.join(dir, 'dist-out');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writeOutputs(outputs: unknown): Promise<void> {
    await writeFile(outputsFile, JSON.stringify(outputs), 'utf8');
  }

  async function readConfig(): Promise<unknown> {
    return JSON.parse(await readFile(path.join(distDir, CONFIG_FILE_NAME), 'utf8')) as unknown;
  }

  it('[PLT-02] [PFR-023] [NFR-013] maps sample outputs from several stacks to a valid config.json', async () => {
    await writeOutputs(sampleOutputs());

    const code = await main(['--outputs', outputsFile, '--dist', distDir], ENV);

    expect(code).toBe(0);
    const config = await readConfig();
    expect(RuntimeConfigSchema.parse(config)).toEqual({
      env: 'dev',
      region: 'eu-west-1',
      apiBaseUrl: 'https://abc123.execute-api.eu-west-1.amazonaws.com',
      webUrl: 'https://d111111abcdef8.cloudfront.net',
      cognito: { userPoolId: USER_POOL_ID, userPoolClientId: CLIENT_ID },
      appVersion: ENV.APP_VERSION,
    });
    // Public ids only: deployment outputs such as the bucket or distribution never leak.
    expect(Object.keys(config as object).sort()).toEqual(
      ['apiBaseUrl', 'appVersion', 'cognito', 'env', 'region', 'webUrl'].sort(),
    );
  });

  it('[PLT-02] [PFR-023] writes config.json into the given dist dir and creates it', async () => {
    await writeOutputs(sampleOutputs());
    const nested = path.join(distDir, 'nested');
    distDir = nested;

    expect(await main(['--outputs', outputsFile, '--dist', nested], ENV)).toBe(0);

    await expect(readFile(path.join(nested, CONFIG_FILE_NAME), 'utf8')).resolves.toContain(
      '"region": "eu-west-1"',
    );
  });

  it('[PLT-02] [PFR-023] a missing output exits 1 with a message naming the key', async () => {
    const outputs = sampleOutputs();
    delete outputs['TruffePetHealth-Dev-Auth']!.UserPoolClientId;
    await writeOutputs(outputs);
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const code = await main(['--outputs', outputsFile, '--dist', distDir], ENV);

    expect(code).toBe(1);
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining('missing CDK output "UserPoolClientId"'),
    );
    await expect(readFile(path.join(distDir, CONFIG_FILE_NAME), 'utf8')).rejects.toThrow();
  });

  it('[PLT-02] [PFR-023] the CLI process exits 1 on a missing output', async () => {
    const outputs = sampleOutputs();
    delete outputs['TruffePetHealth-Dev-Api']!.ApiUrl;
    await writeOutputs(outputs);

    const run = execFileAsync(
      process.execPath,
      ['--import', 'tsx', scriptPath, '--outputs', outputsFile, '--dist', distDir],
      { env: { ...process.env, ...ENV } },
    );

    await expect(run).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('missing CDK output "ApiUrl"') as unknown,
    });
  }, 30_000);

  it('[PLT-02] [PFR-023] a key present in two stacks with different values is a conflict', () => {
    const outputs = sampleOutputs();
    outputs['TruffePetHealth-Dev-Web']!.ApiUrl = 'https://other.example.com';

    expect(() => buildRuntimeConfig(outputs, { env: 'dev', appVersion: 'abc' })).toThrow(
      /conflicting CDK output "ApiUrl": stacks "TruffePetHealth-Dev-Api" and "TruffePetHealth-Dev-Web"/,
    );
  });

  it('[PLT-02] [PFR-023] a key duplicated with the same value is accepted', () => {
    const outputs = sampleOutputs();
    outputs['TruffePetHealth-Dev-Web']!.UserPoolId = USER_POOL_ID;

    expect(buildRuntimeConfig(outputs, { env: 'dev', appVersion: 'abc' }).cognito.userPoolId).toBe(
      USER_POOL_ID,
    );
  });

  it('[PLT-03] [PFR-023] strips trailing slashes from the API and web URLs', () => {
    const outputs = sampleOutputs();
    outputs['TruffePetHealth-Dev-Api']!.ApiUrl = 'https://api.example.com///';
    outputs['TruffePetHealth-Dev-Web']!.WebUrl = 'https://dev.example.com/';

    const config = buildRuntimeConfig(outputs, { env: 'dev', appVersion: 'abc' });

    expect(config.apiBaseUrl).toBe('https://api.example.com');
    expect(config.webUrl).toBe('https://dev.example.com');
    expect(stripTrailingSlashes('https://x.example.com')).toBe('https://x.example.com');
  });

  it.each([
    ['apiBaseUrl', { 'TruffePetHealth-Dev-Api': { ApiUrl: 'http://insecure.example.com' } }],
    ['apiBaseUrl', { 'TruffePetHealth-Dev-Api': { ApiUrl: 'https://api.example.com/v1' } }],
    ['cognito.userPoolId', { 'TruffePetHealth-Dev-Auth': { UserPoolId: 'us-east-1_Abc' } }],
    ['cognito.userPoolClientId', { 'TruffePetHealth-Dev-Auth': { UserPoolClientId: 'SHORT' } }],
  ] as [string, CdkOutputs][])(
    '[NFR-013] [PFR-023] schema validation rejects a bad %s',
    (field, override) => {
      const outputs = sampleOutputs();
      for (const [stack, values] of Object.entries(override)) {
        outputs[stack] = { ...outputs[stack], ...values };
      }

      expect(() => buildRuntimeConfig(outputs, { env: 'dev', appVersion: 'abc' })).toThrow(
        new RegExp(`invalid runtime config: .*${field.replace('.', '\\.')}`),
      );
    },
  );

  it('[NFR-013] [PFR-023] rejects an unknown env and a missing app version without echoing values', async () => {
    expect(() =>
      buildRuntimeConfig(sampleOutputs(), { env: 'staging', appVersion: 'abc' }),
    ).toThrow(/invalid runtime config: env/);
    expect(() =>
      buildRuntimeConfig(sampleOutputs(), { env: 'dev', appVersion: undefined }),
    ).toThrow(/APP_VERSION/);

    const outputs = sampleOutputs();
    outputs['TruffePetHealth-Dev-Auth']!.UserPoolClientId = 'NOT-A-VALID-CLIENT-ID';
    await writeOutputs(outputs);
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await main(['--outputs', outputsFile, '--dist', distDir], ENV)).toBe(1);
    const logged = stderr.mock.calls.flat().join('\n');
    expect(logged).toContain('cognito.userPoolClientId');
    expect(logged).not.toContain('NOT-A-VALID-CLIENT-ID');
  });

  it('[PFR-023] rejects a malformed outputs file', async () => {
    await writeFile(outputsFile, '{ not json', 'utf8');
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await main(['--outputs', outputsFile, '--dist', distDir], ENV)).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('not valid JSON'));
  });
});
