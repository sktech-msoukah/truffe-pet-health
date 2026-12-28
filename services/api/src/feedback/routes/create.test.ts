// `POST /v1/feedback` [US-072] [FR-211] [NFR-010] [NFR-011] [NFR-014] (CL-17, CL-18, CL-19; D10, D11).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs and bodies */
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { conditionFailedError } from '../../imports/routes/test-helpers.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  FILE1,
  IMPORT,
  KEY,
  NOW,
  PROP1,
  SUB,
  fileItem,
  idemKey,
  makeFeedbackCall,
  metaItem,
  profile,
  proposalItem,
  serveFeedback,
  setupFeedbackTest,
  teardownFeedbackTest,
} from '../test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeFeedbackCall(handler);
const FEEDBACK_ID = idFromKey(SUB, 'feedback', KEY);
const puts = () =>
  ddb
    .commandCalls(PutCommand)
    .map((c) => c.args[0].input)
    .filter((i) => i.TableName === 'main');

const withSource = (page = 2) =>
  proposalItem({
    fields: {
      product: {
        value: 'Rabisin',
        status: 'found',
        confidence: 'high',
        sources: [{ fileId: FILE1, page }],
      },
      batch: { value: 'A1238', status: 'found', confidence: 'low', sources: [] },
    },
  });

const REPORT = (over: Record<string, unknown> = {}) => ({
  category: 'extraction_problem',
  text: 'Le numero de lot est A123B, pas A1238',
  importRef: { importId: IMPORT, proposalId: PROP1, field: 'product', allowPage: false, ...over },
});

beforeEach(() => {
  ddb.reset();
  setupFeedbackTest();
  serveFeedback(ddb, [profile(), metaItem(), fileItem(), withSource()]);
  ddb.on(PutCommand).resolves({});
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownFeedbackTest();
});

describe('POST /v1/feedback', () => {
  it('[FR-211] creates a general report: 201, GSI2 keys with the category, version 1, no import reference', async () => {
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: {
        category: 'idea',
        text: '  Exporter le calendrier  ',
        context: { screen: '/app/calendar' },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(bodyOf(res)).toEqual({
      feedbackId: FEEDBACK_ID,
      category: 'idea',
      status: 'open',
      createdAt: NOW.toISOString(),
    });
    expect(puts()).toHaveLength(1);
    const input = puts()[0] as any;
    expect(input.ConditionExpression).toBe('attribute_not_exists(#pk)');
    expect(input.Item).toMatchObject({
      PK: `USER#${SUB}`,
      SK: `FEEDBACK#${FEEDBACK_ID}`,
      GSI2PK: 'FEEDBACK#open',
      GSI2SK: `${NOW.toISOString()}#idea#${SUB}#${FEEDBACK_ID}`,
      category: 'idea',
      text: 'Exporter le calendrier',
      context: { screen: '/app/calendar' },
      status: 'open',
      version: 1,
    });
    expect(input.Item.importRef).toBeUndefined();
    expect(input.Item.pagePermissionUntil).toBeUndefined();
    expect(input.Item.requestHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('[FR-211] [NFR-011] a staff account may send feedback too', async () => {
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      claimGroups: ['admin', 'support'],
      body: { category: 'bug', text: 'broken' },
    });
    expect(res.statusCode).toBe(201);
  });

  it('[FR-211] 2,500 characters answer 400 too_big with maximum 2,000 and write nothing', async () => {
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'bug', text: 'x'.repeat(2500) },
    });
    expect(res.statusCode).toBe(400);
    const issue = (bodyOf(res) as any).details.issues[0];
    expect(issue.code).toBe('too_big');
    expect(issue.params).toEqual({ maximum: 2000 });
    expect(puts()).toHaveLength(0);
  });

  it('[FR-211] counts code points: 2,000 emoji are accepted, an empty text after trim is too_small', async () => {
    const ok = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'other', text: '😀'.repeat(2000) },
    });
    expect(ok.statusCode).toBe(201);
    const empty = await call('POST', '/v1/feedback', {
      headers: idemKey('key-other-0123456789'),
      body: { category: 'other', text: ' \u0000 \n ' },
    });
    expect(empty.statusCode).toBe(400);
    expect((bodyOf(empty) as any).details.issues[0].code).toBe('too_small');
  });

  it('[FR-211] rejects an unknown category, a general report with an import reference and a report without one', async () => {
    for (const body of [
      { category: 'praise', text: 'x' },
      { category: 'bug', text: 'x', importRef: REPORT().importRef },
      { category: 'extraction_problem', text: 'x' },
      {
        category: 'bug',
        text: 'x',
        context: { screen: '/app/pets/01JH8Z3K6Q2W9V7R5T4N3M2P1A?x=1' },
      },
    ]) {
      const res = await call('POST', '/v1/feedback', { headers: idemKey(), body });
      expect(res.statusCode).toBe(400);
    }
    expect(puts()).toHaveLength(0);
  });

  it('[FR-211] a missing Idempotency-Key is a 400 on the header', async () => {
    const res = await call('POST', '/v1/feedback', { body: { category: 'bug', text: 'x' } });
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as any).details.issues[0].path).toEqual(['header', 'Idempotency-Key']);
  });

  it('[NFR-034] the same key and body is a 200 replay of the stored report, nothing written twice', async () => {
    const stored = {
      PK: `USER#${SUB}`,
      SK: `FEEDBACK#${FEEDBACK_ID}`,
      entityType: 'Feedback',
      category: 'idea',
      createdAt: '2026-12-26T08:00:00.000Z',
      status: 'open',
      version: 1,
    };
    const first = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: 'Exporter' },
    });
    const hash = (puts()[0] as any).Item.requestHash as string;
    expect(first.statusCode).toBe(201);
    serveFeedback(ddb, [profile(), { ...stored, requestHash: hash }]);
    ddb.on(PutCommand).resolves({});
    const replay = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: 'Exporter' },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect((bodyOf(replay) as any).createdAt).toBe('2026-12-26T08:00:00.000Z');
    expect(puts()).toHaveLength(1);
  });

  it('[NFR-034] the same key with another body is 409 idempotency_key_reused', async () => {
    serveFeedback(ddb, [
      profile(),
      {
        PK: `USER#${SUB}`,
        SK: `FEEDBACK#${FEEDBACK_ID}`,
        entityType: 'Feedback',
        category: 'idea',
        createdAt: NOW.toISOString(),
        requestHash: 'another',
        version: 1,
      },
    ]);
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: 'Different' },
    });
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as any).details.reason).toBe('idempotency_key_reused');
  });

  it('[NFR-034] a lost race on the conditional put is decided by the stored item (replay or 409)', async () => {
    ddb.on(PutCommand).rejects(conditionFailedError({ requestHash: 'another' }));
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: 'Race' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('[NFR-011] over 10 per hour per account: 429 with Retry-After, nothing written', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('feedback-create-sub') ? 11 : 1 },
    }));
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: 'Again' },
    });
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(puts()).toHaveLength(0);
  });

  it('[NFR-011] over 30 per hour per IP is a 429 too', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('feedback-create-ip') ? 31 : 1 },
    }));
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: 'Again' },
    });
    expect(res.statusCode).toBe(429);
  });

  it('[NFR-011] a replay is answered before the rate limit', async () => {
    serveFeedback(ddb, [
      profile(),
      {
        PK: `USER#${SUB}`,
        SK: `FEEDBACK#${FEEDBACK_ID}`,
        entityType: 'Feedback',
        category: 'idea',
        createdAt: NOW.toISOString(),
        requestHash: 'x',
        version: 1,
      },
    ]);
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 99 } });
    // the stored hash differs, so this is 409; a matching hash is covered above. The limiter must not run first.
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: 'Different' },
    });
    expect(res.statusCode).toBe(409);
  });
});

describe('POST /v1/feedback, extraction-problem report', () => {
  it('[FR-211] allowPage false: stores the server-chosen reference and no pagePermissionUntil', async () => {
    const res = await call('POST', '/v1/feedback', { headers: idemKey(), body: REPORT() });
    expect(res.statusCode).toBe(201);
    expect((bodyOf(res) as any).pagePermissionUntil).toBeUndefined();
    const item = (puts()[0] as any).Item;
    expect(item.category).toBe('extraction_problem');
    expect(item.GSI2SK).toContain('#extraction_problem#');
    expect(item.importRef).toEqual({
      importId: IMPORT,
      proposalId: PROP1,
      field: 'product',
      fileId: FILE1,
      page: 2,
      source: 'upload',
    });
    expect(item.pagePermissionUntil).toBeUndefined();
  });

  it('[FR-211] allowPage true: pagePermissionUntil is createdAt + 30 days', async () => {
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: REPORT({ allowPage: true }),
    });
    expect(res.statusCode).toBe(201);
    const until = (bodyOf(res) as any).pagePermissionUntil as string;
    expect(Date.parse(until) - NOW.getTime()).toBe(30 * 86_400_000);
    expect((puts()[0] as any).Item.pagePermissionUntil).toBe(until);
  });

  it('[FR-211] the page comes from the proposal, not from the client: the first source when the field has none', async () => {
    const res = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: REPORT({ field: 'batch' }),
    });
    expect(res.statusCode).toBe(201);
    expect((puts()[0] as any).Item.importRef).toMatchObject({ fileId: FILE1, page: 2 });
  });

  it('[FR-211] a vault source stores source vault and the docId', async () => {
    serveFeedback(ddb, [
      profile(),
      metaItem(),
      fileItem({ source: 'vault', docId: '3H4J5K6M7N8P9Q0R1S2T3V4W5X' }),
      withSource(1),
    ]);
    const res = await call('POST', '/v1/feedback', { headers: idemKey(), body: REPORT() });
    expect(res.statusCode).toBe(201);
    expect((puts()[0] as any).Item.importRef).toMatchObject({
      source: 'vault',
      docId: '3H4J5K6M7N8P9Q0R1S2T3V4W5X',
      page: 1,
    });
  });

  it("[FR-211] [NFR-009] another user's import is 404 and nothing is written", async () => {
    serveFeedback(ddb, [
      profile(),
      metaItem({ ownerId: '0b5e1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b' }),
      fileItem(),
      withSource(),
    ]);
    const res = await call('POST', '/v1/feedback', { headers: idemKey(), body: REPORT() });
    expect(res.statusCode).toBe(404);
    expect(puts()).toHaveLength(0);
  });

  it('[FR-211] an import without proposals is 409 RESOURCE_READ_ONLY import_not_ready', async () => {
    serveFeedback(ddb, [profile(), metaItem({ status: 'processing' }), fileItem(), withSource()]);
    const res = await call('POST', '/v1/feedback', { headers: idemKey(), body: REPORT() });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'import_not_ready' },
    });
    expect(puts()).toHaveLength(0);
  });

  it('[FR-211] an unknown proposal is 404 and an unknown field is 400 unknown_field', async () => {
    const missing = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: REPORT({ proposalId: '01JH8Z3K6Q2W9V7R5T4N3M2P9Z' }),
    });
    expect(missing.statusCode).toBe(404);
    const unknown = await call('POST', '/v1/feedback', {
      headers: idemKey('key-field-0123456789'),
      body: REPORT({ field: 'colour' }),
    });
    expect(unknown.statusCode).toBe(400);
    expect((bodyOf(unknown) as any).details.issues[0]).toMatchObject({
      path: ['body', 'importRef', 'field'],
      code: 'unknown_field',
    });
    expect(puts()).toHaveLength(0);
  });

  it('[FR-211] a report on a discarded import is 404', async () => {
    serveFeedback(ddb, [profile(), metaItem({ status: 'discarded' }), fileItem(), withSource()]);
    const res = await call('POST', '/v1/feedback', { headers: idemKey(), body: REPORT() });
    expect(res.statusCode).toBe(404);
  });
});
