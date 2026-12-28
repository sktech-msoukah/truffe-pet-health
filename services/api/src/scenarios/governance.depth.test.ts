// Depth suite T028, governance part [US-050] [US-067] [FR-148] [FR-149] [FR-196] [FR-197] [FR-198] [NFR-027]: the REAL admin
// configuration routes, the import routes and the worker over ONE in-memory table (007 scenario world), the injected clock
// and a billing fake extractor. Never Bedrock, never AWS.
//   SC-008-004 a switch between submit and worker run; SC-008-002 PUT then immediate create; cap reached with an import in
//   progress; 80 % then 100 % markers; month rollover (UTC spend, owner-zone quota); support reset; active model removed from
//   the deployed list; R-01 (unedited PUT with the default settings of every model).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- untyped response bodies and in-memory table rows of the scenario helpers */
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateAiConfigUpdate } from '../ai-config/validate.ts';
import { readAiRuntimeConfig } from '../ai-config/read.ts';
import { recordSpendAndMark } from '../imports/ai/spend.ts';
import * as W from '../imports/scenarios/world.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import * as D from './depth-world.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let world: W.World;

beforeEach(() => {
  world = W.createWorld(ddb, s3);
  W.seedBasics(world);
  D.applyEnv();
  D.installStaff();
});
afterEach(() => {
  D.restoreEnv();
  W.disposeWorld();
  expectAllCommandsSafe(ddb);
});

const IMG = 'passport-legacy-rabies.png' as const;

/** create -> upload -> scan -> submit of one image (the worker is NOT run). */
async function submitted(sub = W.SUB): Promise<string> {
  const created = await W.createImport(
    [W.fixtureFile(IMG)],
    { kind: 'pet', petId: W.PET },
    { sub },
  );
  await W.uploadAndScan(world, created, sub);
  const res = await W.submit(created.importId, { sub });
  expect(res.statusCode).toBe(200);
  return created.importId;
}

const allowance = async (sub = W.SUB): Promise<any> => {
  const res = await W.api('GET', '/v1/me/import-allowance', { sub });
  expect(res.statusCode).toBe(200);
  return res.body;
};

const createStatus = async (sub = W.SUB): Promise<W.ApiResult> =>
  W.api('POST', '/v1/imports', {
    sub,
    body: {
      target: { kind: 'pet', petId: W.PET },
      files: [{ mime: 'image/png', sizeBytes: 1000, label: 'p.png' }],
    },
    headers: W.idem(),
  });

const spendItem = (month = '2026-12') => {
  const k = keys.aiSpend(month);
  return world.table.get(k.PK, k.SK) as Record<string, any> | undefined;
};

describe('[SC-008-004] [US-067] [FR-196] the model is pinned at submit', () => {
  it('a switch between submit and the worker run: the import keeps model A and its settings, the next one uses B', async () => {
    const a = await submitted();
    expect(W.meta(world, a)).toMatchObject({
      modelId: D.NOVA_LITE,
      modelSettings: { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 },
    });
    const put = await D.putConfig(0, {
      activeModelId: D.NOVA_2,
      modelSettings: {
        [D.NOVA_2]: { maxOutputTokens: 3000, temperature: 0.2, timeoutSeconds: 45 },
      },
      reason: 'Switch to Nova 2 Lite',
    });
    expect(put.statusCode).toBe(200);
    expect(put.body).toMatchObject({ version: 1, activeModelId: D.NOVA_2 });

    const exA = D.billingExtractor(1_000);
    await W.runWorker(world, undefined, { extractor: exA, env: D.workerEnv() });
    expect(exA.contexts.length).toBeGreaterThan(0);
    for (const c of exA.contexts) {
      expect(c).toMatchObject({ modelId: D.NOVA_LITE, maxOutputTokens: 2000, temperature: 0 });
    }
    expect(W.meta(world, a)).toMatchObject({ status: 'ready_for_review', modelId: D.NOVA_LITE });

    const b = await submitted();
    expect(W.meta(world, b)).toMatchObject({
      modelId: D.NOVA_2,
      configVersion: 'cfg-v1',
      modelSettings: { maxOutputTokens: 3000, temperature: 0.2, timeoutSeconds: 45 },
    });
    const exB = D.billingExtractor(2_000);
    await W.runWorker(world, undefined, { extractor: exB, env: D.workerEnv() });
    for (const c of exB.contexts) {
      expect(c).toMatchObject({ modelId: D.NOVA_2, maxOutputTokens: 3000, temperature: 0.2 });
      expect(c.timeoutMs).toBe(45_000);
    }
    // The spend counter keeps both models apart.
    const spend = spendItem()!;
    expect(spend[`usd:${D.NOVA_LITE}`]).toBe(1_000);
    expect(spend[`usd:${D.NOVA_2}`]).toBe(2_000);
    expect(spend.spentMicroUsd).toBe(3_000);
    // The audit entry of the switch exists once.
    expect(D.auditEntries(world, 'ai_config.updated')).toHaveLength(1);
  });

  it('[CL-14] the active model removed from the deployed list: the deploy default is pinned, the view warns, the stored model stays', async () => {
    expect((await D.putConfig(0, { activeModelId: D.NOVA_2 })).statusCode).toBe(200);
    // A new deploy without Nova 2 Lite.
    D.setEnv({ models: D.ALL_MODELS.filter((m) => m.modelId !== D.NOVA_2) });
    const id = await submitted();
    expect(W.meta(world, id)).toMatchObject({ modelId: D.NOVA_LITE });
    const view = await D.getConfig();
    expect(view.body).toMatchObject({
      activeModelId: D.NOVA_2,
      effectiveModelId: D.NOVA_LITE,
      warnings: ['active_model_not_deployed'],
    });
    const stored = world.table.get('CONFIG#ai', 'CURRENT');
    expect(stored?.activeModelId).toBe(D.NOVA_2);
  });

  it('[CL-10] an unapproved model is refused and nothing is written', async () => {
    const res = await D.putConfig(0, { activeModelId: D.HAIKU });
    expect(res.statusCode).toBe(400);
    expect(res.body.details.issues).toEqual([
      { path: ['body', 'activeModelId'], code: 'model_not_approved' },
    ]);
    expect(world.table.get('CONFIG#ai', 'CURRENT')).toBeUndefined();
    expect(D.auditEntries(world, 'ai_config.updated')).toHaveLength(0);
  });

  it('a stale If-Match answers 409 with the current view and writes nothing', async () => {
    expect((await D.putConfig(0, { monthlyImportQuota: 25 })).statusCode).toBe(200);
    const stale = await D.putConfig(0, { monthlyImportQuota: 26 });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.details.current).toMatchObject({ version: 1, monthlyImportQuota: 25 });
    expect(D.auditEntries(world, 'ai_config.updated')).toHaveLength(1);
  });
});

describe('[SC-008-002] [US-050] [FR-148] [FR-197] a save applies to the very next request', () => {
  it('quota, cap and file limits take effect at once on allowance, create and submit', async () => {
    expect((await allowance()).monthlyQuota).toBe(20);
    const put = await D.putConfig(0, {
      monthlyImportQuota: 1,
      spendCapUsd: 0.05,
      fileLimits: { maxFiles: 2, maxPages: 5 },
    });
    expect(put.statusCode).toBe(200);
    expect(await allowance()).toMatchObject({
      monthlyQuota: 1,
      remaining: 1,
      aiPaused: false,
      limits: { maxFiles: 2, maxPages: 5 },
    });
    // Limits: 3 files refused.
    const three = await W.api('POST', '/v1/imports', {
      body: {
        target: { kind: 'pet', petId: W.PET },
        files: [1, 2, 3].map((n) => ({
          mime: 'image/png',
          sizeBytes: 1000,
          label: `p${String(n)}.png`,
        })),
      },
      headers: W.idem(),
    });
    expect(three.statusCode).toBeGreaterThanOrEqual(400);
    expect(three.statusCode).toBeLessThan(500);
    expect((await createStatus()).statusCode).toBe(201);

    // One import consumes the quota of 1.
    await submitted();
    expect(await allowance()).toMatchObject({ monthlyQuota: 1, used: 1, remaining: 0 });
    const refused = await createStatus();
    expect(refused.statusCode).toBe(409);
    expect(refused.body.details).toMatchObject({
      limit: 'monthly_imports',
      max: 1,
      used: 1,
      resetsOn: '2027-01-01',
    });

    // Raised: the next create is accepted without any wait.
    expect((await D.putConfig(1, { monthlyImportQuota: 5, spendCapUsd: 0.05 })).statusCode).toBe(
      200,
    );
    expect((await createStatus()).statusCode).toBe(201);

    // Cap 0: paused at once, for create and the manual-free allowance read alike.
    expect((await D.putConfig(2, { monthlyImportQuota: 5, spendCapUsd: 0 })).statusCode).toBe(200);
    const paused = await allowance();
    expect(paused).toMatchObject({ aiPaused: true, pause: { reason: 'spend_cap' } });
    expect(paused.pause.resumesOn).toBeUndefined();
    const blocked = await createStatus();
    expect(blocked.statusCode).toBe(409);
    expect(blocked.body.details).toMatchObject({ limit: 'ai_spend_cap' });
  });

  it('a user other than the one who saved sees the same allowance (global pause for every user)', async () => {
    expect((await D.putConfig(0, { spendCapUsd: 0 })).statusCode).toBe(200);
    W.seedProfile(world, {}, W.OTHER_SUB);
    expect((await allowance(W.OTHER_SUB)).aiPaused).toBe(true);
    expect((await allowance(W.SUB)).aiPaused).toBe(true);
  });
});

describe('[CL-04] [FR-149] the spend cap', () => {
  it('cap reached with an import in progress: it completes, new creates and submits are refused until the next UTC month', async () => {
    const inProgress = await submitted();
    const draft = await W.createImport([W.fixtureFile(IMG)]);
    await W.uploadAndScan(world, draft);

    // Another import spends the whole cap (100,000 micro-USD).
    const other = await submitted();
    expect(W.meta(world, other)?.status).toBe('queued');
    await W.runWorker(
      world,
      world.workerInvocations.find((e) => e.importId === other),
      {
        extractor: D.billingExtractor(100_000),
        env: D.workerEnv(),
      },
    );
    expect(spendItem()).toMatchObject({ spentMicroUsd: 100_000 });

    // The queued import finishes its work (a billed page does not stop at the pause).
    await W.runWorker(world, undefined, { extractor: D.billingExtractor(500), env: D.workerEnv() });
    expect(W.meta(world, inProgress)?.status).toBe('ready_for_review');

    const a = await allowance();
    expect(a).toMatchObject({
      aiPaused: true,
      pause: { reason: 'spend_cap', resumesOn: '2027-01-01' },
    });
    const create = await createStatus();
    expect(create.statusCode).toBe(409);
    expect(create.body.details).toEqual(
      expect.objectContaining({ limit: 'ai_spend_cap', resumesOn: '2027-01-01' }),
    );
    // A draft kept before the pause cannot start either, and stays a draft.
    const sub = await W.submit(draft.importId);
    expect(sub.statusCode).toBe(409);
    expect(sub.body.details).toMatchObject({ limit: 'ai_spend_cap' });
    expect(W.meta(world, draft.importId)?.status).toBe('draft');

    // The admin cap raise lifts the pause at once (the cap is read strongly consistent).
    expect((await D.putConfig(0, { spendCapUsd: 0.2 })).statusCode).toBe(200);
    expect((await allowance()).aiPaused).toBe(false);
    expect((await W.submit(draft.importId)).statusCode).toBe(200);
  });

  it('spend crossing 80 % then 100 %: one marker each, never re-set by later runs', async () => {
    const run = (cost: number) =>
      recordSpendAndMark(
        { month: '2026-12', modelId: D.NOVA_LITE, costMicroUsd: cost, pagesBilled: 1 },
        100_000,
        { now: () => world.clock.now.getTime() },
      );
    await run(70_000);
    expect(spendItem()?.alert80At).toBeUndefined();
    await run(10_000); // 80,000: exactly 80 %
    const at80 = spendItem()!.alert80At as string;
    expect(at80).toBe(world.clock.now.toISOString());
    expect(spendItem()?.alert100At).toBeUndefined();
    world.clock.advance(3_600_000);
    await run(10_000); // 90,000
    expect(spendItem()).toMatchObject({ alert80At: at80 });
    expect(spendItem()?.alert100At).toBeUndefined();
    await run(10_000); // 100,000
    const at100 = spendItem()!.alert100At as string;
    expect(at100).toBe(world.clock.now.toISOString());
    expect(spendItem()!.alert80At).toBe(at80);
    world.clock.advance(60_000);
    const before = world.log.length;
    await run(5_000);
    expect(spendItem()).toMatchObject({
      alert80At: at80,
      alert100At: at100,
      spentMicroUsd: 105_000,
    });
    // Only the ADD ran: no marker attempt for an already set marker.
    expect(world.log.slice(before).filter((c) => c.kind === 'Update')).toHaveLength(1);

    // The admin view shows the thresholds and the pause.
    const view = await D.getConfig();
    expect(view.body.spend).toMatchObject({
      month: '2026-12',
      aiPaused: true,
      threshold80At: at80,
      threshold100At: at100,
    });
  });

  it('two runs crossing 80 % at the same time set the marker once', async () => {
    const run = (cost: number) =>
      recordSpendAndMark(
        { month: '2026-12', modelId: D.NOVA_LITE, costMicroUsd: cost, pagesBilled: 1 },
        100_000,
        { now: () => world.clock.now.getTime() },
      );
    world.jitter(11);
    await Promise.all([run(45_000), run(45_000)]);
    const item = spendItem()!;
    expect(item.spentMicroUsd).toBe(90_000);
    expect(typeof item.alert80At).toBe('string');
    expect(item.alert100At).toBeUndefined();
    const markerUpdates = world.log.filter(
      (c) => c.kind === 'Update' && String((c.input as any).UpdateExpression).startsWith('SET #m'),
    );
    expect(markerUpdates.length).toBeGreaterThanOrEqual(1);
    expect(markerUpdates.length).toBeLessThanOrEqual(2);
  });

  it('a worker run records its own spend and the markers from the cap read at that moment', async () => {
    await submitted();
    await W.runWorker(world, undefined, {
      extractor: D.billingExtractor(85_000),
      env: D.workerEnv(),
    });
    expect(spendItem()).toMatchObject({ spentMicroUsd: 85_000 });
    expect(typeof spendItem()?.alert80At).toBe('string');
    expect(spendItem()?.alert100At).toBeUndefined();
  });
});

describe('[FR-148] month rollover: the spend month is UTC, the quota month is the owner zone', () => {
  const seedSpend = (month: string, spent: number) =>
    world.table.put({
      ...keys.aiSpend(month),
      entityType: 'AiSpend',
      spentMicroUsd: spent,
    });
  const seedQuota = (month: string, counted: number, sub = W.SUB) =>
    world.table.put({
      ...keys.aiQuotaUsage(sub, month),
      entityType: 'AiQuotaUsage',
      importsCounted: counted,
      importsCommitted: counted,
      pages: counted,
    });

  it('Europe/Paris on 31 December 23:30 UTC: new quota month, December spend still pauses until 1 January 00:00 UTC', async () => {
    world.clock.set(new Date('2026-12-31T23:30:00.000Z'));
    seedQuota('2026-12', 20);
    seedSpend('2026-12', 100_000);
    const a = await allowance();
    // Paris is already in January: nothing used there, reset on 1 February.
    expect(a).toMatchObject({ used: 0, remaining: 20, resetsOn: '2027-02-01' });
    expect(a).toMatchObject({
      aiPaused: true,
      pause: { reason: 'spend_cap', resumesOn: '2027-01-01' },
    });
    world.clock.set(new Date('2027-01-01T00:00:00.000Z'));
    expect(await allowance()).toMatchObject({ aiPaused: false, pause: null, used: 0 });
    // The December spend item is untouched, January starts at zero.
    expect(spendItem('2026-12')?.spentMicroUsd).toBe(100_000);
    expect(spendItem('2027-01')).toBeUndefined();
  });

  it('America/Los_Angeles at 1 January 03:00 UTC: still the December quota, already the January spend', async () => {
    world.table.put({
      ...world.table.get(`USER#${W.SUB}`, 'PROFILE')!,
      timeZone: 'America/Los_Angeles',
    });
    seedQuota('2026-12', 20);
    seedSpend('2026-12', 100_000);
    world.clock.set(new Date('2027-01-01T03:00:00.000Z'));
    const a = await allowance();
    expect(a).toMatchObject({ used: 20, remaining: 0, resetsOn: '2027-01-01', aiPaused: false });
    const refused = await createStatus();
    expect(refused.statusCode).toBe(409);
    expect(refused.body.details).toMatchObject({
      limit: 'monthly_imports',
      resetsOn: '2027-01-01',
    });
    world.clock.set(new Date('2027-01-01T08:00:00.000Z')); // midnight in Los Angeles
    expect(await allowance()).toMatchObject({ used: 0, remaining: 20, resetsOn: '2027-02-01' });
  });
});

describe('[FR-148] [FR-192] support quota reset then allowance', () => {
  it('a reset of the owner quota is visible at once; the audit entry and the user stay otherwise untouched', async () => {
    world.table.put({
      ...keys.aiQuotaUsage(W.SUB, '2026-12'),
      entityType: 'AiQuotaUsage',
      importsCounted: 20,
      importsCommitted: 20,
      pages: 20,
    });
    expect(await allowance()).toMatchObject({ used: 20, remaining: 0 });
    expect((await createStatus()).statusCode).toBe(409);

    const reset = await D.admin('POST', `/v1/admin/users/${W.SUB}/quota-reset`, {
      sub: D.STAFF_A,
      body: { reason: 'Support case 4711' },
    });
    expect(reset.statusCode).toBe(200);
    expect(await allowance()).toMatchObject({ used: 0, remaining: 20, monthlyQuota: 20 });
    expect((await createStatus()).statusCode).toBe(201);
    expect(D.auditEntries(world, 'support.quota.reset')).toHaveLength(1);

    // The reset uses the configured quota afterwards (a lowered quota applies to the reset month).
    expect((await D.putConfig(0, { monthlyImportQuota: 3 })).statusCode).toBe(200);
    expect(await allowance()).toMatchObject({ monthlyQuota: 3, remaining: 3 });
  });
});

describe('[R-01] unedited PUT with the default settings of every model', () => {
  const defaults = { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 };
  const allModels = () =>
    Object.fromEntries([D.NOVA_LITE, D.NOVA_2, D.HAIKU].map((id) => [id, { ...defaults }]));

  // defaults, so the document is unchanged and the contract answer is 400 `no_changes` (settings compare by effective value).
  // `modelSettings` map ({}), not the effective settings, so it reports `modelSettings` as changed instead (R-01 confirmed).
  it('returns 400 no_changes through the route (R-01)', async () => {
    const res = await D.putConfig(0, { modelSettings: allModels(), spendCapUsd: 0.1 });
    expect(res.statusCode).toBe(400);
    expect(res.body.details.issues).toEqual([{ path: ['body'], code: 'no_changes' }]);
  });

  it('pure validation: the same body against the v0 configuration is no_changes (R-01)', async () => {
    const current = await readAiRuntimeConfig({ consistent: true });
    expect(() =>
      validateAiConfigUpdate(
        {
          activeModelId: D.NOVA_LITE,
          modelSettings: allModels(),
          monthlyImportQuota: 20,
          spendCapUsd: 0.1,
          fileLimits: { maxFiles: 10, maxPages: 30 },
          reason: 'Unedited save',
        },
        current,
      ),
    ).toThrow(/VALIDATION|validation/i);
  });

  it('an unedited save with an EMPTY modelSettings after a save is no_changes (the web must send only stored entries)', async () => {
    expect((await D.putConfig(0, { monthlyImportQuota: 25 })).statusCode).toBe(200);
    const again = await D.putConfig(1, { monthlyImportQuota: 25 });
    expect(again.statusCode).toBe(400);
    expect(again.body.details.issues).toEqual([{ path: ['body'], code: 'no_changes' }]);
  });
});
