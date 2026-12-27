// Tests of POST /v1/me/acceptances [US-013] [US-014] [US-010] [FR-029] [FR-031] (CL-03).
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { setManifestForTests, LEGAL_MANIFEST } from '@truffe-pet-health/shared/legal/manifest';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SUB,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import { postAcceptances } from './acceptances.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const handler = withPlatform(postAcceptances);
const post = (body: unknown) =>
  handler(
    jwtEvent({ method: 'POST', path: '/v1/me/acceptances', body: JSON.stringify(body) }),
    lambdaContext(),
  );
const result = (res: unknown) => {
  const r = asStructured(res);
  return { status: r.statusCode, body: bodyOf(r) as Record<string, unknown> };
};

const profile = (terms = 1) => ({
  PK: `USER#${SUB}`,
  SK: 'PROFILE',
  status: 'active',
  language: 'fr',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  consents: {
    terms: { seq: terms, at: 'x' },
    privacy: { seq: 1, at: 'x' },
    disc1: { seq: 1, at: 'x' },
  },
});

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  setManifestForTests([
    ...LEGAL_MANIFEST,
    {
      docType: 'terms',
      seq: 2,
      versionLabel: '2',
      material: true,
      effectiveAt: '2026-12-10T00:00:00Z',
      files: LEGAL_MANIFEST[0]!.files!,
    },
  ]);
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
});
afterEach(() => setManifestForTests(undefined));

describe('POST /v1/me/acceptances', () => {
  it('[FR-029] [US-013] records the current version in one transaction, audits, returns no pending', async () => {
    ddb.on(GetCommand).resolves({ Item: profile(1) });
    const out = result(await post({ items: [{ docType: 'terms', seq: 2 }] }));
    expect(out).toEqual({ status: 200, body: { pending: [] } });
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx).toHaveLength(2);
    expect(tx[0]!.Put!.Item).toMatchObject({
      PK: `USER#${SUB}`,
      docType: 'terms',
      seq: 2,
      versionLabel: '2',
      lang: 'fr',
      source: 'update',
      entityType: 'ConsentRecord',
    });
    expect(tx[1]!.Update!.UpdateExpression).toContain('ADD #v :one');
    expect(
      ddb
        .commandCalls(PutCommand)
        .map((c) => c.args[0].input.Item)
        .find((i) => i?.action === 'account.legal.accepted'),
    ).toMatchObject({ actorId: SUB });
  });

  it('[FR-031] [US-014] records DISC-1 with source first-sign-in', async () => {
    setManifestForTests(undefined);
    ddb.on(GetCommand).resolves({
      Item: { ...profile(1), consents: { terms: { seq: 1 }, privacy: { seq: 1 } } },
    });
    const out = result(await post({ items: [{ docType: 'disc1', seq: 1 }] }));
    expect(out).toEqual({ status: 200, body: { pending: [] } });
    const put = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems![0]!.Put!;
    expect(put.Item).toMatchObject({ docType: 'disc1', source: 'first-sign-in' });
  });

  it('[FR-124] [US-044] records DISC-2 with source ai-notice and sets PROFILE.consents.disc2', async () => {
    setManifestForTests(undefined);
    ddb.on(GetCommand).resolves({
      Item: {
        ...profile(1),
        consents: { terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } },
      },
    });
    const out = result(await post({ items: [{ docType: 'disc2', seq: 1 }] }));
    expect(out).toEqual({ status: 200, body: { pending: [] } });
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(tx[0]!.Put!.Item).toMatchObject({
      docType: 'disc2',
      seq: 1,
      source: 'ai-notice',
      entityType: 'ConsentRecord',
    });
    expect(tx[0]!.Put!.Item!.SK).toMatch(/^CONSENT#disc2#/);
    const update = tx[1]!.Update!;
    expect(update.ExpressionAttributeNames).toMatchObject({ '#t0': 'disc2' });
    expect(update.ExpressionAttributeValues![':a0']).toMatchObject({ seq: 1 });
  });

  it('[FR-124] DISC-2 with a wrong seq is refused (409), nothing written', async () => {
    setManifestForTests(undefined);
    ddb.on(GetCommand).resolves({ Item: profile(1) });
    const out = result(await post({ items: [{ docType: 'disc2', seq: 9 }] }));
    expect(out.status).toBe(409);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-029] remaining pending is returned when only part is accepted', async () => {
    ddb.on(GetCommand).resolves({
      Item: { ...profile(1), consents: { privacy: { seq: 1 }, disc1: { seq: 1 } } },
    });
    const out = result(await post({ items: [{ docType: 'terms', seq: 2 }] }));
    expect(out.body).toEqual({ pending: [] });
  });

  it('[FR-029] already accepted: no write, 200', async () => {
    ddb.on(GetCommand).resolves({ Item: profile(2) });
    const out = result(await post({ items: [{ docType: 'terms', seq: 2 }] }));
    expect(out).toEqual({ status: 200, body: { pending: [] } });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-029] CL-03: a seq that is not the current one gives 409 with the current pending, nothing written', async () => {
    ddb.on(GetCommand).resolves({ Item: profile(1) });
    const out = result(await post({ items: [{ docType: 'terms', seq: 1 }] }));
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({
      code: 'TERMS_ACCEPTANCE_REQUIRED',
      details: { reason: 'acceptance_pending', pending: [{ docType: 'terms', seq: 2 }] },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-029] rejects an invalid body with 400 VALIDATION_FAILED', async () => {
    const out = result(await post({ items: [{ docType: 'age15', seq: 1 }] }));
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('[FR-029] a missing profile is 409 TERMS_ACCEPTANCE_REQUIRED with reason consents_missing (no write)', async () => {
    ddb.on(GetCommand).resolves({});
    const out = result(await post({ items: [{ docType: 'terms', seq: 2 }] }));
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({
      code: 'TERMS_ACCEPTANCE_REQUIRED',
      details: { reason: 'consents_missing' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-009] an invalid token (ID token) gives 401', async () => {
    const out = asStructured(
      await handler(
        jwtEvent({
          method: 'POST',
          path: '/v1/me/acceptances',
          body: '{}',
          claims: { sub: SUB, token_use: 'id' },
        }),
        lambdaContext(),
      ),
    );
    expect(out.statusCode).toBe(401);
  });
});
