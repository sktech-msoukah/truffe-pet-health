import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { HAIKU, NOVA_2, NOVA_LITE, testEnv } from './fixtures.test-helpers.ts';
import { configVersionPin, readAiRuntimeConfig, resetAiConfigCache, settingsFor } from './read.ts';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' }));
const ddb = mockClient(client);
const warn = vi.fn();
const deps = (extra = {}) => ({
  client,
  tableName: 'main',
  env: testEnv(),
  logger: { warn },
  ...extra,
});

beforeEach(() => {
  ddb.reset();
  warn.mockReset();
  resetAiConfigCache();
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('readAiRuntimeConfig', () => {
  it('[FR-196] an absent item reads as the deploy defaults at version 0', async () => {
    ddb.on(GetCommand).resolves({});
    const cfg = await readAiRuntimeConfig({ consistent: true }, deps());
    expect(cfg).toMatchObject({
      version: 0,
      activeModelId: NOVA_LITE,
      effectiveModelId: NOVA_LITE,
      monthlyImportQuota: 20,
      spendCapMicroUsd: 200_000,
      spendCapMaxMicroUsd: 200_000,
      fileLimits: { maxFiles: 10, maxPages: 30 },
    });
    expect(cfg.approvedModelIds).toEqual([NOVA_LITE, NOVA_2]);
    expect(configVersionPin(cfg)).toBeUndefined();
    const input = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(input).toMatchObject({
      TableName: 'main',
      Key: { PK: 'CONFIG#ai', SK: 'CURRENT' },
      ConsistentRead: true,
    });
  });

  it('[FR-196] the stored item wins; unknown attributes are ignored; absent ones default', async () => {
    ddb.on(GetCommand).resolves({
      Item: {
        PK: 'CONFIG#ai',
        SK: 'CURRENT',
        activeModelId: NOVA_2,
        monthlyImportQuota: 30,
        spendCapMicroUsd: 150_000,
        modelSettings: { [NOVA_2]: { maxOutputTokens: 3000, temperature: 0, timeoutSeconds: 60 } },
        version: 5,
        updatedBy: 'staff',
        legacyThing: 'x',
      },
    });
    const cfg = await readAiRuntimeConfig({ consistent: true }, deps());
    expect(cfg).toMatchObject({
      version: 5,
      activeModelId: NOVA_2,
      effectiveModelId: NOVA_2,
      monthlyImportQuota: 30,
      spendCapMicroUsd: 150_000,
      fileLimits: { maxFiles: 10, maxPages: 30 },
    });
    expect(settingsFor(cfg, NOVA_2).maxOutputTokens).toBe(3000);
    expect(settingsFor(cfg, NOVA_LITE)).toEqual({
      maxOutputTokens: 2000,
      temperature: 0,
      timeoutSeconds: 60,
    });
    expect(configVersionPin(cfg)).toBe('cfg-v5');
    expect(cfg).not.toHaveProperty('legacyThing');
  });

  it('[FR-198] an active model removed from the deploy list falls back and logs AiConfigActiveModelInvalid', async () => {
    ddb.on(GetCommand).resolves({
      Item: { activeModelId: 'eu.gone.model-v1:0', version: 2 },
    });
    const cfg = await readAiRuntimeConfig({ consistent: true }, deps());
    expect(cfg.activeModelId).toBe('eu.gone.model-v1:0');
    expect(cfg.effectiveModelId).toBe(NOVA_LITE);
    expect(warn).toHaveBeenCalledWith(
      'AiConfigActiveModelInvalid',
      expect.objectContaining({ event: 'AiConfigActiveModelInvalid' }),
    );
  });

  it('[FR-198] CR-10: AiConfigActiveModelInvalid is logged once per (version, activeModelId)', async () => {
    ddb.on(GetCommand).resolves({ Item: { activeModelId: 'eu.gone.model-v1:0', version: 2 } });
    warn.mockClear();
    await readAiRuntimeConfig({ consistent: true }, deps());
    await readAiRuntimeConfig({ consistent: true }, deps());
    expect(warn).toHaveBeenCalledTimes(1);
    ddb.on(GetCommand).resolves({ Item: { activeModelId: 'eu.gone.model-v1:0', version: 3 } });
    await readAiRuntimeConfig({ consistent: true }, deps());
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('[NFR-027] prod ignores synthetic approvals', async () => {
    ddb.on(GetCommand).resolves({});
    const cfg = await readAiRuntimeConfig(
      { consistent: true },
      deps({ env: testEnv({ APP_ENV: 'prod' }) }),
    );
    expect(cfg.approvedModelIds).toEqual([]);
    expect(cfg.allowedModels.map((m) => m.modelId)).toContain(HAIKU);
  });

  it('[FR-196] invalid stored attributes read as defaults', async () => {
    ddb.on(GetCommand).resolves({
      Item: { monthlyImportQuota: 99999, fileLimits: { maxFiles: 50, maxPages: 1 }, version: 'x' },
    });
    const cfg = await readAiRuntimeConfig({ consistent: false }, deps());
    expect(cfg).toMatchObject({
      version: 0,
      monthlyImportQuota: 20,
      fileLimits: { maxFiles: 10, maxPages: 30 },
    });
  });

  it('[NFR-027] reads are never cached without cacheMs; the worker cache honours its window', async () => {
    ddb.on(GetCommand).resolves({ Item: { monthlyImportQuota: 25, version: 1 } });
    await readAiRuntimeConfig({ consistent: true }, deps());
    await readAiRuntimeConfig({ consistent: true }, deps());
    expect(ddb.commandCalls(GetCommand)).toHaveLength(2);
    ddb.resetHistory();
    let t = 1000;
    await readAiRuntimeConfig({ consistent: false, cacheMs: 60_000 }, deps({ now: () => t }));
    t += 30_000;
    await readAiRuntimeConfig({ consistent: false, cacheMs: 60_000 }, deps({ now: () => t }));
    expect(ddb.commandCalls(GetCommand)).toHaveLength(1);
    t += 40_000;
    await readAiRuntimeConfig({ consistent: false, cacheMs: 60_000 }, deps({ now: () => t }));
    expect(ddb.commandCalls(GetCommand)).toHaveLength(2);
  });

  it('[FR-196] without AI_DEFAULTS it falls back to the 007 env vars', async () => {
    ddb.on(GetCommand).resolves({});
    const cfg = await readAiRuntimeConfig(
      { consistent: true },
      deps({ env: { AI_DEFAULT_MODEL_ID: NOVA_2, IMPORTS_MONTHLY_QUOTA: '500' } }),
    );
    expect(cfg).toMatchObject({
      activeModelId: NOVA_2,
      effectiveModelId: NOVA_2,
      monthlyImportQuota: 500,
    });
  });
});
