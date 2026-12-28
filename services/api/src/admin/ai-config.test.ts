// Tests of GET/PUT /v1/admin/ai-config [US-067] [FR-196] [FR-197] [FR-198] [FR-194] (spec 008 CL-11, CL-14, plan D4).
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { AiConfigViewSchema } from '@truffe-pet-health/shared/api/ai-config';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HAIKU, NOVA_2, NOVA_LITE, testEnv } from '../ai-config/fixtures.test-helpers.ts';
import { resetAiConfigCache } from '../ai-config/read.ts';
import { captureLogs } from '../platform/middleware/log-capture.test-helpers.ts';
import { accessClaims, jwtEvent } from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { getAiConfig, putAiConfig } from './ai-config.ts';
import {
  CALLER,
  asStructured,
  auditPuts,
  bodyOf,
  freshWorld,
  installWorld,
  lambdaContext,
  type World,
} from './fixtures.test-helpers.ts';

interface Body {
  code: string;
  details: {
    issues: { path: (string | number)[]; code: string; params?: { min: number; max: number } }[];
    current: unknown;
  };
  activeModelId: string;
  effectiveModelId: string;
  warnings?: string[];
  spend: Record<string, unknown>;
  history: Record<string, unknown>[];
}

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
let world: World;
const getHandler = withPlatform(getAiConfig);
const putHandler = withPlatform(putAiConfig);
const PATH = '/v1/admin/ai-config';
const ENV_KEYS = ['APP_ENV', 'AI_ALLOWED_MODELS', 'AI_DEFAULTS'] as const;

const call = async (
  handler: ReturnType<typeof withPlatform>,
  options: { method: string; body?: unknown; ifMatch?: string; groups?: string },
) => {
  const res = asStructured(
    await handler(
      jwtEvent({
        method: options.method,
        path: PATH,
        claims: accessClaims({ 'cognito:groups': options.groups ?? '[admin]' }),
        ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
        ...(options.ifMatch !== undefined && { headers: { 'if-match': options.ifMatch } }),
      }),
      lambdaContext(),
    ),
  );
  return {
    status: res.statusCode,
    headers: res.headers,
    body: bodyOf(res) as Body,
  };
};

const update = (extra: Record<string, unknown> = {}) => ({
  activeModelId: NOVA_LITE,
  modelSettings: {},
  monthlyImportQuota: 30,
  spendCapUsd: 0.15,
  fileLimits: { maxFiles: 10, maxPages: 30 },
  reason: 'Raise the quota for the beta',
  ...extra,
});
const put = (body: unknown, ifMatch = '"v0"') => call(putHandler, { method: 'PUT', body, ifMatch });
const transacts = () => ddb.commandCalls(TransactWriteCommand);

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  world = freshWorld();
  world.callerGroups = ['admin'];
  installWorld(ddb, cognito, world);
  Object.assign(process.env, testEnv());
  resetAiConfigCache();
  ddb.on(QueryCommand).resolves({ Items: [] });
  // The transaction applies the CURRENT Put to the world, so the next strongly consistent read sees it.
  ddb
    .on(TransactWriteCommand)
    .callsFake((input: { TransactItems: { Put: { Item: Record<string, unknown> } }[] }) => {
      world.items.CURRENT = input.TransactItems[0]!.Put.Item;
      return {};
    });
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of ENV_KEYS) delete process.env[key];
  expectAllCommandsSafe(ddb);
});

describe('GET /v1/admin/ai-config', () => {
  it('[FR-196] [FR-197] returns the view of the deploy defaults at version 0 with ETag "v0"', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T10:00:00.000Z'));
    const r = await call(getHandler, { method: 'GET' });
    expect(r.status).toBe(200);
    expect(r.headers.etag).toBe('"v0"');
    const view = AiConfigViewSchema.parse(r.body);
    expect(view).toMatchObject({
      version: 0,
      activeModelId: NOVA_LITE,
      effectiveModelId: NOVA_LITE,
      monthlyImportQuota: 20,
      spendCapUsd: 0.2,
      bounds: { spendCapMaxUsd: 0.2 },
      fileLimits: { maxFiles: 10, maxPages: 30 },
      processor: { region: 'eu' },
      spend: { month: '2026-12', spentUsd: 0, percentOfCap: 0, aiPaused: false },
      history: [],
    });
    expect(view.warnings).toBeUndefined();
    expect(view.models.map((m) => m.modelId)).toEqual([NOVA_LITE, NOVA_2, HAIKU]);
    expect(view.models.find((m) => m.modelId === HAIKU)?.approval).toBeNull();
    expect(view.models.find((m) => m.modelId === NOVA_2)?.approval).toMatchObject({
      synthetic: true,
    });
    expect(view.models.find((m) => m.modelId === NOVA_LITE)).toMatchObject({
      active: true,
      isDeployDefault: true,
      settings: { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 },
    });
  });

  it('[FR-198] reads the configuration and the spend strongly consistent and the history eventually consistent', async () => {
    await call(getHandler, { method: 'GET' });
    const gets = ddb
      .commandCalls(GetCommand)
      .filter((c) =>
        ['CONFIG#ai', 'AISPEND'].some((p) => String(c.args[0].input.Key?.PK).startsWith(p)),
      );
    expect(gets).toHaveLength(2);
    expect(gets.every((c) => c.args[0].input.ConsistentRead === true)).toBe(true);
    const query = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(query).toMatchObject({
      ConsistentRead: false,
      ScanIndexForward: false,
      Limit: 20,
      ExpressionAttributeValues: { ':pk': 'CONFIG#ai', ':hist': 'HIST#' },
    });
  });

  it('[FR-198] [US-067] lists the history newest first with the contract names', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        {
          createdAt: '2026-12-20T09:00:00.000Z',
          by: CALLER,
          fromVersion: 3,
          toVersion: 4,
          changed: ['spendCapUsd', 'monthlyImportQuota'],
          reason: 'Cap for December',
        },
        { createdAt: 'broken' },
      ],
    });
    const r = await call(getHandler, { method: 'GET' });
    expect(r.body.history).toEqual([
      {
        changedAt: '2026-12-20T09:00:00.000Z',
        by: CALLER,
        fromVersion: 3,
        toVersion: 4,
        changed: ['spendCapUsd', 'monthlyImportQuota'],
        reason: 'Cap for December',
      },
    ]);
  });

  it('[FR-197] spend at the cap: paused, resumes on the first day of the next UTC month, thresholds shown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T10:00:00.000Z'));
    world.items.TOTAL = {
      spentMicroUsd: 200_000,
      alert80At: '2026-12-20T10:00:00.000Z',
      alert100At: '2026-12-27T10:00:00.000Z',
    };
    const r = await call(getHandler, { method: 'GET' });
    expect(r.body.spend).toEqual({
      month: '2026-12',
      spentUsd: 0.2,
      percentOfCap: 100,
      aiPaused: true,
      resumesOn: '2027-01-01',
      threshold80At: '2026-12-20T10:00:00.000Z',
      threshold100At: '2026-12-27T10:00:00.000Z',
    });
  });

  it('[FR-197] cap 0: paused at 100 percent without a resume date', async () => {
    world.items.CURRENT = { version: 2, spendCapMicroUsd: 0 };
    const r = await call(getHandler, { method: 'GET' });
    expect(r.headers.etag).toBe('"v2"');
    expect(r.body.spend).toMatchObject({ aiPaused: true, percentOfCap: 100 });
    expect(r.body.spend.resumesOn).toBeUndefined();
  });

  it('[FR-196] warns when the active model left the deployment or has no approval record (CL-14)', async () => {
    world.items.CURRENT = { version: 2, activeModelId: 'eu.removed.model-v1:0' };
    let r = await call(getHandler, { method: 'GET' });
    expect(r.body.activeModelId).toBe('eu.removed.model-v1:0');
    expect(r.body.effectiveModelId).toBe(NOVA_LITE);
    expect(r.body.warnings).toEqual(['active_model_not_deployed']);
    world.items.CURRENT = { version: 3, activeModelId: HAIKU };
    r = await call(getHandler, { method: 'GET' });
    expect(r.body.warnings).toEqual(['active_model_not_benchmarked']);
  });

  it('[FR-190] [FR-197] a support-only caller gets 404 and nothing is read', async () => {
    world.callerGroups = ['support'];
    const r = await call(getHandler, { method: 'GET', groups: '[support]' });
    expect(r.status).toBe(404);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });
});

describe('PUT /v1/admin/ai-config', () => {
  it('[FR-196] [FR-197] [FR-198] quota 30 + cap 0.15 + settings: 200, version +1, history first, audit written', async () => {
    const r = await put(
      update({
        modelSettings: {
          [NOVA_LITE]: { maxOutputTokens: 3000, temperature: 0.3, timeoutSeconds: 45 },
        },
      }),
    );
    expect(r.status).toBe(200);
    expect(r.headers.etag).toBe('"v1"');
    const view = AiConfigViewSchema.parse(r.body);
    expect(view).toMatchObject({ version: 1, monthlyImportQuota: 30, spendCapUsd: 0.15 });
    expect(view.models.find((m) => m.modelId === NOVA_LITE)?.settings).toEqual({
      maxOutputTokens: 3000,
      temperature: 0.3,
      timeoutSeconds: 45,
    });
    expect(view.history).toHaveLength(1);
    expect(view.history[0]).toMatchObject({
      by: CALLER,
      fromVersion: 0,
      toVersion: 1,
      reason: 'Raise the quota for the beta',
    });
    expect(view.history[0]!.changed).toEqual([
      'modelSettings',
      'monthlyImportQuota',
      'spendCapUsd',
    ]);
    expect(transacts()).toHaveLength(1);
    const items = transacts()[0]!.args[0].input.TransactItems!.map((t) => t.Put!);
    expect(items.map((i) => i.TableName)).toEqual(['main', 'main', 'audit']);
    expect(items[2]!.Item).toMatchObject({
      action: 'ai_config.updated',
      actorId: CALLER,
      actorRoles: ['admin'],
      targetType: 'config',
      targetId: 'ai',
    });
    expect(items[0]!.Item).toMatchObject({ monthlyImportQuota: 30, spendCapMicroUsd: 150_000 });
  });

  it('[NFR-011] applies the admin-ai-config-sub rate scope', async () => {
    await put(update());
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => String((c.args[0].input.Key as { PK: string }).PK));
    expect(scopes.some((pk) => pk.startsWith('RATE#admin-ai-config-sub#'))).toBe(true);
  });

  it('[FR-198] [FR-194] a missing reason is refused with 400 and nothing is written', async () => {
    const { reason: _reason, ...withoutReason } = update();
    const r = await put(withoutReason);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('VALIDATION_FAILED');
    expect(r.body.details.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: ['body', 'reason'] })]),
    );
    expect(transacts()).toHaveLength(0);
  });

  it('[FR-198] an If-Match header is required (400 on the header)', async () => {
    const r = await call(putHandler, { method: 'PUT', body: update() });
    expect(r.status).toBe(400);
    expect(r.body.details.issues[0]).toMatchObject({
      path: ['header', 'If-Match'],
      code: 'required',
    });
    expect(transacts()).toHaveLength(0);
  });

  it('[FR-196] switching to Haiku (no approval record) is refused: model_not_approved, nothing written', async () => {
    const r = await put(update({ activeModelId: HAIKU }));
    expect(r.status).toBe(400);
    expect(r.body.details.issues).toEqual([
      { path: ['body', 'activeModelId'], code: 'model_not_approved' },
    ]);
    expect(transacts()).toHaveLength(0);
  });

  it('[FR-197] out of bounds answers the min and max (raw body reaches the validator)', async () => {
    const r = await put(update({ fileLimits: { maxFiles: 50, maxPages: 30 } }));
    expect(r.status).toBe(400);
    expect(r.body.details.issues[0]).toMatchObject({
      code: 'out_of_bounds',
      params: { min: 1, max: 10 },
    });
    expect(transacts()).toHaveLength(0);
  });

  it('[FR-197] a body identical to the current configuration is refused with no_changes', async () => {
    const r = await put(update({ monthlyImportQuota: 20, spendCapUsd: 0.2 }));
    expect(r.status).toBe(400);
    expect(r.body.details.issues).toEqual([{ path: ['body'], code: 'no_changes' }]);
  });

  it('[FR-197] a malformed body is a 400 and nothing is written', async () => {
    const res = asStructured(
      await putHandler(
        jwtEvent({
          method: 'PUT',
          path: PATH,
          body: '{not json',
          headers: { 'if-match': '"v0"' },
          claims: accessClaims({ 'cognito:groups': '[admin]' }),
        }),
        lambdaContext(),
      ),
    );
    expect(res.statusCode).toBe(400);
    expect(transacts()).toHaveLength(0);
  });

  it('[FR-197] a stale If-Match answers 409 with the current view and overwrites nothing', async () => {
    world.items.CURRENT = { version: 4, monthlyImportQuota: 25 };
    const r = await put(update(), '"v3"');
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('VERSION_CONFLICT');
    expect(AiConfigViewSchema.parse(r.body.details.current)).toMatchObject({
      version: 4,
      monthlyImportQuota: 25,
    });
    expect(transacts()).toHaveLength(0);
  });

  it('[FR-197] a lost race (condition fails in the transaction) answers 409 with a fresh read', async () => {
    ddb.on(TransactWriteCommand).callsFake(() => {
      world.items.CURRENT = { version: 1, monthlyImportQuota: 50 };
      throw Object.assign(new Error('cancelled'), {
        name: 'TransactionCanceledException',
        CancellationReasons: [
          { Code: 'ConditionalCheckFailed' },
          { Code: 'None' },
          { Code: 'None' },
        ],
      });
    });
    const r = await put(update());
    expect(r.status).toBe(409);
    expect(r.body.details.current).toMatchObject({ version: 1, monthlyImportQuota: 50 });
    expect(auditPuts(ddb)).toHaveLength(0);
  });

  it('[FR-198] [NFR-014] an audit failure answers 503 with Retry-After and nothing is written', async () => {
    delete process.env.AUDIT_TABLE_NAME;
    const r = await put(update());
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(r.headers['retry-after']).toBeDefined();
    expect(transacts()).toHaveLength(0);
  });

  it('[NFR-014] CR-09: the 503 logs a data-free AuditWriteFailed event', async () => {
    delete process.env.AUDIT_TABLE_NAME;
    const logs = captureLogs();
    try {
      const r = await put(update({ reason: 'ZEBRASECRET reason' }));
      expect(r.status).toBe(503);
      const line = logs.lines().find((l) => l.event === 'AuditWriteFailed');
      expect(line).toMatchObject({ action: 'ai_config.update', errorName: 'AuditWriteError' });
      expect(Object.keys(line!).sort()).toEqual(
        expect.arrayContaining(['action', 'correlationId', 'errorName', 'event']),
      );
      expect(logs.raw()).not.toContain('ZEBRASECRET');
    } finally {
      logs.restore();
    }
  });

  it('[FR-198] the response puts the written history item first and never repeats it from the eventually consistent query', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        {
          createdAt: '2026-12-28T09:00:00.000Z',
          by: CALLER,
          fromVersion: 0,
          toVersion: 1,
          changed: ['monthlyImportQuota'],
          reason: 'already visible copy',
        },
      ],
    });
    const r = await put(update());
    expect(r.status).toBe(200);
    expect(r.body.history).toHaveLength(1);
    expect(r.body.history[0]).toMatchObject({
      toVersion: 1,
      reason: 'Raise the quota for the beta',
    });
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input.ConsistentRead).toBe(false);
  });

  it('[FR-198] a failing history read does not fail a saved change', async () => {
    ddb.on(QueryCommand).rejects(new Error('boom'));
    const r = await put(update());
    expect(r.status).toBe(200);
    expect(r.body.history).toHaveLength(1);
  });

  it('[FR-190] a support-only caller gets 404 on PUT and nothing is written', async () => {
    world.callerGroups = ['support'];
    const r = await call(putHandler, {
      method: 'PUT',
      body: update(),
      ifMatch: '"v0"',
      groups: '[support]',
    });
    expect(r.status).toBe(404);
    expect(transacts()).toHaveLength(0);
  });

  it('[FR-196] switching to an approved model (dev synthetic record) is accepted', async () => {
    const r = await put(update({ activeModelId: NOVA_2 }));
    expect(r.status).toBe(200);
    expect(r.body.activeModelId).toBe(NOVA_2);
  });
});
